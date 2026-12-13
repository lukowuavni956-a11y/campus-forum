// src/pages/api/users/phone/bind.ts
// POST { phone, code, currentPassword? }：首次绑定免输密码；换绑已有手机号时强制校验当前登录密码
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { authenticateActiveUser, enforceSameOriginWrite, verifyPassword } from '@server/auth';
import { checkRateLimit, enforceAntiScraper, resetRateLimit } from '@server/rateLimit';
import { hashPhone, isPhoneBindingConfigured, normalizeCnMobile } from '@server/phone';
import { getSmsProvider } from '@server/sms';
import { bindPhoneToUser } from '@server/phoneBinding';
import { verifyAndConsumeCode } from '@server/smsCode';
import type { BindResult } from '@server/phoneBinding';
import type { VerifyResult } from '@server/smsCode';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  if (!enforceSameOriginWrite(req, res, { allowBearerWithoutCookie: true })) {
    return;
  }

  if (!enforceAntiScraper(req, res, { category: 'auth', maxPerMinute: 15 })) {
    return;
  }

  if (!isPhoneBindingConfigured() || !getSmsProvider()) {
    return res.status(503).json({ success: false, error: '手机号绑定功能暂未开放', code: 'PHONE_BINDING_DISABLED' });
  }

  try {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;
    const { user } = auth;

    const phone = normalizeCnMobile(req.body?.phone);
    if (!phone) {
      return res.status(400).json({ success: false, error: '请输入正确的 11 位中国大陆手机号', code: 'INVALID_PHONE' });
    }
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!/^\d{6}$/.test(code)) {
      return res.status(400).json({ success: false, error: '请输入 6 位数字验证码', code: 'VALIDATION_FAILED' });
    }

    const phoneHash = hashPhone(phone);
    const existingHash = typeof user.phone_hash === 'string' ? user.phone_hash.trim() : '';
    if (existingHash && existingHash === phoneHash) {
      return res.status(400).json({ success: false, error: '该手机号已绑定到当前账号', code: 'PHONE_ALREADY_BOUND_SELF' });
    }

    if (existingHash) {
      const currentPassword =
        typeof req.body?.currentPassword === 'string'
          ? req.body.currentPassword
          : typeof req.body?.password === 'string'
          ? req.body.password
          : '';
      if (!currentPassword) {
        return res.status(400).json({
          success: false,
          error: '更换已绑定手机号必须输入当前登录密码',
          code: 'PASSWORD_REQUIRED'
        });
      }
      const rateKey = `phone_pwd_${user.uid}`;
      const rate = checkRateLimit(rateKey, 8, 5 * 60 * 1000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        return res.status(429).json({
          success: false,
          error: `密码尝试过于频繁，请 ${rate.retryAfterSeconds} 秒后再试`,
          code: 'TOO_MANY_REQUESTS'
        });
      }
      if (!verifyPassword(currentPassword, user.password_salt, user.password_hash)) {
        return res.status(400).json({
          success: false,
          error: '当前登录密码不正确',
          code: 'INVALID_PASSWORD'
        });
      }
      resetRateLimit(rateKey);
    }

    const db = getDb();
    const outcome = db.transaction((): { verify?: VerifyResult; bind?: BindResult; raceNeedsPassword?: boolean } => {
      const latestUser = db
        .prepare('SELECT phone_hash FROM users WHERE uid = ? LIMIT 1')
        .get(user.uid) as { phone_hash?: string | null } | undefined;
      const latestHash = typeof latestUser?.phone_hash === 'string' ? latestUser.phone_hash.trim() : '';
      if (latestHash && !existingHash) {
        return { raceNeedsPassword: true };
      }
      const verify = verifyAndConsumeCode(db, { phoneHash, uid: user.uid, purpose: 'bind', code });
      if (!verify.ok) return { verify };
      return { verify, bind: bindPhoneToUser(db, { uid: user.uid, phone, phoneHash }) };
    })();

    if (outcome.raceNeedsPassword) {
      return res.status(400).json({
        success: false,
        error: '当前账号已绑定手机号，更换手机号必须输入当前登录密码',
        code: 'PASSWORD_REQUIRED'
      });
    }

    if (!outcome.verify || !outcome.verify.ok) {
      return res.status(400).json({
        success: false,
        error: outcome.verify?.error || '验证码校验失败',
        code: outcome.verify?.code || 'INVALID_CODE',
        remainingAttempts: outcome.verify?.remainingAttempts
      });
    }

    const bind = outcome.bind!;
    if (!bind.ok) {
      if (bind.code === 'PHONE_TAKEN') {
        return res.status(409).json({ success: false, error: '该手机号已被其他账号绑定', code: 'PHONE_TAKEN' });
      }
      return res.status(404).json({ success: false, error: '当前登录用户不存在', code: 'USER_NOT_FOUND' });
    }

    return res.status(200).json({
      success: true,
      changed: Boolean(existingHash),
      ...bind.info,
      message: existingHash
        ? '手机号已更换（当期已用额度保持累计，不会重置）'
        : '手机号绑定成功，已解锁 Campus Study 与Campus VPN 客户端'
    });
  } catch (error) {
    console.error('Phone bind error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
