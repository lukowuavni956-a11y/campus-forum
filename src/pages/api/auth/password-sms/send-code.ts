// src/pages/api/auth/password-sms/send-code.ts
// POST：向当前账号已绑定的手机号发送「修改登录密码」验证码（无需传入手机号）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { authenticateActiveUser, enforceSameOriginWrite } from '@server/auth';
import { enforceAntiScraper, getClientIp } from '@server/rateLimit';
import { decryptPhone, isPhoneBindingConfigured } from '@server/phone';
import { checkPhoneSecurityCooldown } from '@server/phoneBinding';
import { formatSmsFailureUserMessage, getSmsProvider } from '@server/sms';
import {
  checkSendAllowed,
  createCode,
  discardCode,
  SMS_CODE_TTL_MS,
  SMS_RESEND_COOLDOWN_MS
} from '@server/smsCode';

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

  const provider = getSmsProvider();
  if (!isPhoneBindingConfigured() || !provider) {
    return res.status(503).json({ success: false, error: '短信验证功能暂未开放', code: 'PHONE_BINDING_DISABLED' });
  }

  try {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;
    const { user } = auth;

    if (!user.phone_hash || !user.phone_enc) {
      return res.status(400).json({ success: false, error: '当前账号未绑定手机号，请先绑定', code: 'PHONE_NOT_BOUND' });
    }

    const cooldownCheck = checkPhoneSecurityCooldown(user);
    if (!cooldownCheck.allowed) {
      res.setHeader('Retry-After', String(cooldownCheck.retryAfterSeconds));
      return res.status(403).json({
        success: false,
        error: cooldownCheck.error,
        code: 'PHONE_SECURITY_COOLDOWN',
        retryAfterSeconds: cooldownCheck.retryAfterSeconds
      });
    }

    const phone = decryptPhone(user.phone_enc);
    if (!phone) {
      console.error(`[password-sms] 手机号解密失败 uid=${user.uid}（PHONE_ENC_KEY 是否被更换？）`);
      return res.status(500).json({ success: false, error: '读取绑定手机号失败，请联系管理员', code: 'PHONE_DECRYPT_FAILED' });
    }

    const db = getDb();
    const ip = getClientIp(req);
    const check = checkSendAllowed(db, { phoneHash: user.phone_hash, uid: user.uid, ip });
    if (!check.allowed) {
      res.setHeader('Retry-After', String(check.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: check.error,
        code: check.code,
        retryAfterSeconds: check.retryAfterSeconds
      });
    }

    const issued = createCode(db, { phoneHash: user.phone_hash, uid: user.uid, ip, purpose: 'reset_password' });
    const ttlMinutes = Math.round(SMS_CODE_TTL_MS / 60000);
    const result = await provider.sendVerificationCode(phone, issued.code, ttlMinutes);

    if (!result.ok) {
      discardCode(db, issued.id);
      console.error(`[password-sms] 短信发送失败 uid=${user.uid} provider=${provider.name}: ${result.error}`);
      const isAdminUser = Boolean(user.is_admin) || user.uid === '10000001';
      return res.status(502).json({
        success: false,
        error: formatSmsFailureUserMessage(result.error, isAdminUser),
        code: 'SMS_SEND_FAILED'
      });
    }

    return res.status(200).json({
      success: true,
      phoneMasked: user.phone_masked || null,
      cooldownSeconds: Math.round(SMS_RESEND_COOLDOWN_MS / 1000),
      expiresInSeconds: Math.round(SMS_CODE_TTL_MS / 1000)
    });
  } catch (error) {
    console.error('Password SMS send-code error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
