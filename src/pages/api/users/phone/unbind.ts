// src/pages/api/users/phone/unbind.ts
// POST { password }：校验登录密码后解绑手机号（彻底清除加密号码）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { authenticateActiveUser, enforceSameOriginWrite, verifyPassword } from '@server/auth';
import { checkRateLimit, enforceAntiScraper, resetRateLimit } from '@server/rateLimit';
import { unbindPhoneFromUser } from '@server/phoneBinding';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  if (!enforceSameOriginWrite(req, res, { allowBearerWithoutCookie: true })) {
    return;
  }

  if (!enforceAntiScraper(req, res, { category: 'auth', maxPerMinute: 10 })) {
    return;
  }

  try {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;
    const { user } = auth;

    if (!user.phone_hash) {
      return res.status(400).json({ success: false, error: '当前账号未绑定手机号', code: 'PHONE_NOT_BOUND' });
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password) {
      return res.status(400).json({ success: false, error: '请输入登录密码', code: 'PASSWORD_REQUIRED' });
    }

    // 与绑定接口共用同一个按用户的密码尝试计数（IP 可伪造，不能作为限流依据）
    const rateKey = `phone_pwd_${user.uid}`;
    const rate = checkRateLimit(rateKey, 8, 5 * 60 * 1000);
    if (!rate.allowed) {
      return res.status(429).json({
        success: false,
        error: `密码尝试过于频繁，请 ${rate.retryAfterSeconds} 秒后再试`,
        code: 'TOO_MANY_REQUESTS'
      });
    }
    if (!verifyPassword(password, user.password_salt, user.password_hash)) {
      return res.status(400).json({ success: false, error: '登录密码不正确', code: 'INVALID_PASSWORD' });
    }
    resetRateLimit(rateKey);

    unbindPhoneFromUser(getDb(), user.uid);

    return res.status(200).json({
      success: true,
      phoneBound: false,
      phoneMasked: null,
      phoneBoundAt: null,
      message: '手机号已解绑'
    });
  } catch (error) {
    console.error('Phone unbind error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
