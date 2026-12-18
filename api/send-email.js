const nodemailer = require('nodemailer');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { toEmail, toName, tmpPw } = req.body;
  if (!toEmail || !toName || !tmpPw) {
    return res.status(400).json({ error: '필수 항목 누락' });
  }

  const transporter = nodemailer.createTransport({
    host: 'mail.ssautotech.co.kr',
    port: 587,
    secure: false,
    auth: {
      user: 'ass',
      pass: 'whflq123!'
    },
    tls: { rejectUnauthorized: false }
  });

  try {
    await transporter.sendMail({
      from: '"신성오토텍 원가절감팀" <ass@ssautotech.co.kr>',
      to: toEmail,
      subject: '[신성오토텍] 원가절감 제안제도 임시 비밀번호 안내',
      html: `
        <div style="font-family:'맑은 고딕',sans-serif;max-width:480px;margin:0 auto;padding:30px 24px;border:1px solid #e0e6ed;border-radius:10px;">
          <div style="background:#1a3a5c;padding:16px 20px;border-radius:8px 8px 0 0;margin:-30px -24px 24px;">
            <h2 style="color:#fff;margin:0;font-size:16px;">신성오토텍 원가절감 제안제도</h2>
          </div>
          <p style="font-size:14px;color:#333;">안녕하세요, <strong>${toName}</strong> 님.</p>
          <p style="font-size:14px;color:#333;">관리자에 의해 비밀번호가 초기화되었습니다.<br>아래 임시 비밀번호로 로그인 후 반드시 비밀번호를 변경해 주세요.</p>
          <div style="background:#f0f5fa;border-left:4px solid #c0392b;padding:16px 20px;margin:20px 0;border-radius:0 6px 6px 0;">
            <div style="font-size:12px;color:#888;margin-bottom:4px;">임시 비밀번호</div>
            <div style="font-size:28px;font-weight:700;color:#c0392b;letter-spacing:4px;">${tmpPw}</div>
          </div>
          <p style="font-size:12px;color:#aaa;margin-top:24px;border-top:1px solid #eee;padding-top:14px;">본 메일은 발신 전용입니다. 문의사항은 관리자에게 연락하세요.</p>
        </div>
      `
    });

    res.status(200).json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
