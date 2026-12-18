const crypto = require('crypto');
const https  = require('https');
const http   = require('http');
const { URLSearchParams } = require('url');

// ── AES-128-CBC-PKCS7 암호화 (그룹웨어 로그인용) ──────────────────────
function aesEncrypt(keyHex, ivHex, plaintext) {
  const key    = Buffer.from(keyHex, 'hex');
  const iv     = Buffer.from(ivHex,  'hex');
  const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
  const enc    = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return encodeURIComponent(enc.toString('base64'));
}

// ── 쿠키 맵 병합 헬퍼 ────────────────────────────────────────────────
function mergeCookies(existing, setCookieHeaders) {
  const map = {};
  existing.split('; ').filter(Boolean).forEach(c => {
    const eq = c.indexOf('=');
    if (eq > 0) map[c.slice(0, eq)] = c.slice(eq + 1);
  });
  (setCookieHeaders || []).forEach(c => {
    const part = c.split(';')[0].trim();
    const eq   = part.indexOf('=');
    if (eq > 0) map[part.slice(0, eq)] = part.slice(eq + 1);
  });
  return Object.entries(map).map(([k, v]) => `${k}=${v}`).join('; ');
}

// ── 단순 HTTP/HTTPS 요청 ──────────────────────────────────────────────
function rawReq(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const parsed  = new URL(url);
    const isHttps = parsed.protocol === 'https:';
    const lib     = isHttps ? https : http;
    const reqOpts = {
      hostname : parsed.hostname,
      port     : parsed.port || (isHttps ? 443 : 80),
      path     : parsed.pathname + parsed.search,
      method   : opts.method || 'GET',
      headers  : {
        'User-Agent': 'Mozilla/5.0',
        'Accept'    : 'text/html,application/json,*/*',
        ...(opts.headers || {}),
      },
    };
    if (opts.body) reqOpts.headers['Content-Length'] = Buffer.byteLength(opts.body);

    const r = lib.request(reqOpts, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    r.on('error', reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

// ── 리다이렉트 추적 + 쿠키 누적 요청 ────────────────────────────────
async function req(url, opts = {}, cookieJar = '') {
  let currentUrl    = url;
  let currentMethod = opts.method || 'GET';
  let currentBody   = opts.body;
  let currentHdrs   = opts.headers || {};
  let jar           = cookieJar;

  for (let i = 0; i < 8; i++) {
    const headers = { ...currentHdrs };
    if (jar) headers['Cookie'] = jar;

    const res = await rawReq(currentUrl, { method: currentMethod, headers, body: currentBody });
    jar = mergeCookies(jar, res.headers['set-cookie']);

    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      let loc = res.headers.location;
      if (!loc.startsWith('http')) {
        const p = new URL(currentUrl);
        loc = `${p.protocol}//${p.host}${loc}`;
      }
      currentUrl    = loc;
      currentMethod = (res.status === 307 || res.status === 308) ? currentMethod : 'GET';
      currentBody   = currentMethod === 'GET' ? undefined : currentBody;
      currentHdrs   = { 'Referer': currentUrl };
      continue;
    }

    return { status: res.status, headers: res.headers, body: res.body, jar };
  }
  throw new Error('리다이렉트 한계 초과');
}

// ── 그룹웨어 로그인 → 웹메일 세션 획득 ─────────────────────────────
async function getWebmailSession() {
  const GW   = 'http://gw.ssautotech.co.kr/groupware';
  const WM   = 'http://webmail.ssautotech.co.kr';
  const USER = process.env.GW_USER || 'ass';
  const PASS = process.env.GW_PASS || 'whflq123!';

  // 0. 로그인 페이지 → 초기 세션 쿠키
  const loginPage = await req(`${GW}/login.php`);
  let jar = loginPage.jar;

  // 1. 암호화 키 발급
  const kRes  = await rawReq(`${GW}/login.php?mode=get_encrypt_key`, { headers: { 'Cookie': jar } });
  jar = mergeCookies(jar, kRes.headers['set-cookie']);
  const kData = JSON.parse(kRes.body);

  const encId = aesEncrypt(kData.key, kData.iv, USER);
  const encPw = aesEncrypt(kData.key, kData.iv, PASS);

  // 2. cafe24ssl 경유 login_key 취득
  const authObj    = JSON.stringify({ gw_user_id: encId, gw_user_pw: encPw });
  const authString = encodeURIComponent(authObj);
  const params     = `auth_mode=encrypt&auth_callbackName=encryptSubmit_Complete&auth_string=${authString}`;
  const b64Token   = Buffer.from(encodeURIComponent(params)).toString('base64').replace(/\+/g, '%2b');
  const sslUrl     = `https://login2.cafe24ssl.com/crypt/AuthSSLManager.php?token=${b64Token}&com=1&id=cNJS&dummy=${Date.now()}`;
  const sslRes     = await rawReq(sslUrl);
  const lkMatch    = sslRes.body.match(/encryptSubmit_Complete\(['"](.+?)['"]\)/);
  if (!lkMatch) throw new Error('login_key 취득 실패');
  const loginKey = lkMatch[1];

  // 3. 그룹웨어 로그인 POST → 리다이렉트 추적하여 세션 쿠키 수집
  const loginBody = new URLSearchParams({ login_key: loginKey }).toString();
  const loginRes  = await req(
    `${GW}/login.php?mode=loginAct`,
    {
      method : 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Referer': `${GW}/login.php` },
      body   : loginBody,
    },
    jar
  );
  jar = loginRes.jar;
  if (!jar) throw new Error('그룹웨어 로그인 실패 — 세션 없음');

  // 4. AutoLogin → SSO URL 취득
  const ssoUri  = encodeURIComponent(`${WM}/user/mail/main.php?is_gw=true`);
  const ssoPage = await rawReq(
    `${GW}/AutoLogin/request_front.php?uri=${ssoUri}&type=front`,
    { headers: { 'Cookie': jar, 'Referer': `${GW}/index.php` } }
  );
  const ssoMatch = ssoPage.body.match(/location\.replace\("([^"]+)"\)/);
  if (!ssoMatch) throw new Error('SSO URL 취득 실패');
  const ssoUrl = ssoMatch[1];

  // 5. 웹메일 SSO 로그인 → WMSESSION 획득 (리다이렉트 추적)
  const wmRes  = await req(ssoUrl, { headers: { 'Referer': `${GW}/index.php` } }, jar);
  const wmJar  = wmRes.jar;
  if (!wmJar) throw new Error('웹메일 세션 획득 실패');

  return wmJar;
}

// ── 웹메일 API로 메일 발송 ────────────────────────────────────────────
async function sendViaWebmail(wmCookie, to, subject, htmlBody) {
  const WM     = 'http://webmail.ssautotech.co.kr';
  const tid    = Date.now();
  const apiUrl = `${WM}/api/webmail/0.2/FrontSendMails.php?reqAdmin=ssautotech&reqUser=${process.env.GW_USER || 'ass'}&tId=${tid}`;
  const toList = Array.isArray(to) ? to.join(',') : to;

  const postBody = new URLSearchParams({
    to               : toList,
    cc               : '',
    bcc              : '',
    subject          : subject,
    body             : htmlBody,
    html_flag        : 'Y',
    receive_flag     : 'Y',
    bodyIncoding     : 'html',
    sent_save        : 'Y',
    each_flag        : '',
    reserve_flag     : 'N',
    bigfileQId       : '',
    attachedFilesName: '',
    attachedFilesPath: '',
    attachedFilesType: '',
    activeXFileInfo  : '',
  }).toString();

  const result = await rawReq(apiUrl, {
    method : 'POST',
    headers: {
      'Content-Type'     : 'application/x-www-form-urlencoded; charset=UTF-8',
      'Cookie'           : wmCookie,
      'Referer'          : `${WM}/user/mail/main.php?page=write`,
      'X-Requested-With' : 'XMLHttpRequest',
      'Accept'           : 'application/json, */*',
    },
    body: postBody,
  });

  const json = JSON.parse(result.body);
  if (json.code !== '0000') throw new Error(`발송 실패 code=${json.code} msg=${json.msg||''}`);
  return json.data;
}

// ── Vercel 핸들러 ──────────────────────────────────────────────────────
module.exports = async function handler(req2, res) {
  res.setHeader('Access-Control-Allow-Origin',  '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req2.method === 'OPTIONS') return res.status(200).end();
  if (req2.method !== 'POST')   return res.status(405).json({ error: 'Method not allowed' });

  const { to, subject, html } = req2.body || {};
  if (!to || !subject || !html) {
    return res.status(400).json({ error: 'to, subject, html 필드가 필요합니다.' });
  }

  try {
    const wmCookie = await getWebmailSession();
    const data     = await sendViaWebmail(wmCookie, to, subject, html);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('[send-email]', err.message);
    return res.status(500).json({ error: err.message });
  }
};
