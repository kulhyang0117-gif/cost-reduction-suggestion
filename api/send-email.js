const http   = require('http');
const { URLSearchParams } = require('url');

// ── 간단한 HTTP 요청 ──────────────────────────────────────────────────
function req(opts, body) {
  return new Promise(function(resolve, reject) {
    const r = http.request(opts, function(res) {
      let data = '';
      res.on('data', function(c) { data += c; });
      res.on('end', function() { resolve({ status: res.statusCode, headers: res.headers, body: data }); });
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

// ── 웹메일 직접 로그인 → WMSESSION 획득 ─────────────────────────────
async function getWebmailSession() {
  const WM   = 'webmail.ssautotech.co.kr';
  const USER = process.env.GW_USER || 'ass';
  const PASS = process.env.GW_PASS || 'whflq123!';

  // 1. intro.php → 초기 WMSESSION + csrf_token
  const r1 = await req({ hostname: WM, port: 80, path: '/intro.php', method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0' } });
  const initCookie = (r1.headers['set-cookie'] || []).map(function(c) { return c.split(';')[0]; }).join('; ');
  const tokenM = r1.body.match(/name=['"]csrf_token['"][^>]*value=['"]([^'"]+)['"]/);
  if (!tokenM) throw new Error('csrf_token 취득 실패');
  const csrfToken = tokenM[1];

  // 2. crypto/encrypt.php → 암호화된 폼 필드 취득
  const encBody = new URLSearchParams({
    loginType: 'user', rTarget: 'parent',
    url: 'http://' + WM + '/login.php',
    csrf_token: csrfToken, mail: USER, password: PASS,
    adminId: 'ssautotech', emailId: '', isReseller: 'hosting', enctoken: '',
  }).toString();
  const r2 = await req({
    hostname: WM, port: 80, path: '/crypto/encrypt.php', method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(encBody),
      'Cookie': initCookie, 'Referer': 'http://' + WM + '/intro.php', 'User-Agent': 'Mozilla/5.0',
    },
  }, encBody);
  const fields = {};
  (r2.body.match(/<input[^>]+>/gi) || []).forEach(function(inp) {
    const nm = inp.match(/name=['"]([^'"]+)['"]/);
    const vl = inp.match(/value=['"]([^'"]*)['"]/);
    if (nm) fields[nm[1]] = vl ? vl[1] : '';
  });
  if (!fields.mail) throw new Error('encrypt.php 처리 실패 — 필드 없음');

  // 3. login.php → WMSESSION 인증 완료
  const loginBody = new URLSearchParams(fields).toString();
  const r3 = await req({
    hostname: WM, port: 80, path: '/login.php', method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(loginBody),
      'Cookie': initCookie, 'Referer': 'http://' + WM + '/intro.php', 'User-Agent': 'Mozilla/5.0',
    },
  }, loginBody);
  const loginData = JSON.parse(r3.body);
  if (!loginData.redirect) throw new Error('웹메일 로그인 실패: ' + r3.body);

  return initCookie; // intro.php에서 발급된 세션이 login.php에서 인증됨
}

// ── 웹메일 API로 메일 발송 ────────────────────────────────────────────
async function sendViaWebmail(wmCookie, to, subject, htmlBody) {
  const WM  = 'webmail.ssautotech.co.kr';
  const tid = Date.now();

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

  const result = await req({
    hostname: WM, port: 80,
    path: '/api/webmail/0.2/FrontSendMails.php?reqAdmin=ssautotech&reqUser=' + (process.env.GW_USER || 'ass') + '&tId=' + tid,
    method: 'POST',
    headers: {
      'Content-Type'     : 'application/x-www-form-urlencoded; charset=UTF-8',
      'Content-Length'   : Buffer.byteLength(postBody),
      'Cookie'           : wmCookie,
      'Referer'          : 'http://' + WM + '/user/mail/main.php?page=write',
      'X-Requested-With' : 'XMLHttpRequest',
      'Accept'           : 'application/json, */*',
      'User-Agent'       : 'Mozilla/5.0',
    },
  }, postBody);

  const json = JSON.parse(result.body);
  if (json.code !== '0000') throw new Error('발송 실패 code=' + json.code);
  return json.data;
}

// ── Vercel 핸들러 ──────────────────────────────────────────────────────
module.exports = async function handler(req2, res) {
  res.setHeader('Access-Control-Allow-Origin',  '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req2.method === 'OPTIONS') return res.status(200).end();
  if (req2.method !== 'POST')   return res.status(405).json({ error: 'Method not allowed' });

  let body = req2.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch(e) { body = {}; } }
  const { to, subject, html } = body || {};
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
