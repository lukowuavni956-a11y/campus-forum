// src/pages/api/auth/password-sms/change.ts
// POST { code, newPassword }：校验已绑定手机号收到的验证码后修改登录密码（无需原密码）
// 成功后其他设备下线，当前设备获得新 Token（与 /api/auth/change-password 行为一致）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import {
  authenticateActiveUser,
  enforceSameOriginWrite,
  hashPasswordAsync,
  setAuthCookie,
  signToken,
  verifyPasswordAsync
} from '@server/auth';
import { enforceAntiScraper } from '@server/rateLimit';
import { isPhoneBindingConfigured } from '@server/phone';
import { checkPhoneSecurityCooldown } from '@server/phoneBinding';
import { getSmsProvider } from '@server/sms';
import { verifyAndConsumeCode } from '@server/smsCode';
import { validateNewPassword } from '@server/passwordChange';
import type { VerifyResult } from '@server/smsCode';

class SamePasswordError extends Error {}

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
    return res.status(503).json({ success: false, error: '短信验证功能暂未开放', code: 'PHONE_BINDING_DISABLED' });
  }

  try {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;
    const { user } = auth;

    if (!user.phone_hash) {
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

    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!/^\d{6}$/.test(code)) {
      return res.status(400).json({ success: false, error: '请输入 6 位数字验证码', code: 'VALIDATION_FAILED' });
    }

    const newPassword = req.body?.newPassword;
    const pwdError = validateNewPassword(newPassword);
    if (pwdError) {
      return res.status(400).json({ success: false, error: pwdError, code: 'VALIDATION_FAILED' });
    }

    const db = getDb();
    // 事务外并行异步执行非阻塞 scrypt（固定同时计算比对与新哈希，避免事件循环阻塞与时序侧信道）；
    // 事务内严格先核对并消费验证码，再依据 isSameAsOld 决定是否抛哨兵回滚，确保未提供正确验证码前绝不泄露原密码是否一致。
    const [isSameAsOld, nextPasswordHash] = await Promise.all([
      verifyPasswordAsync(newPassword, user.password_salt, user.password_hash),
      hashPasswordAsync(newPassword)
    ]);

    let outcome: { verify: VerifyResult; session: { token: string; tokenVersion: number } | null };
    try {
      outcome = db.transaction(() => {
        const verify = verifyAndConsumeCode(db, {
          phoneHash: user.phone_hash as string,
          uid: user.uid,
          purpose: 'reset_password',
          code
        });
        if (!verify.ok) return { verify, session: null };
        if (isSameAsOld) {
          throw new SamePasswordError();
        }
        const now = Date.now();
        const nextTokenVersion = (user.token_version ?? 1) + 1;
        db.prepare(`
          UPDATE users
          SET password_hash = ?, password_salt = ?, token_version = ?, updated_at = ?
          WHERE uid = ?
        `).run(nextPasswordHash.hash, nextPasswordHash.salt, nextTokenVersion, now, user.uid);
        const token = signToken(
          {
            uid: user.uid,
            account: user.account,
            grade: user.grade,
            className: user.class_name,
            stage: 'full',
            tokenVersion: nextTokenVersion
          },
          30 * 86400
        );
        return { verify, session: { token, tokenVersion: nextTokenVersion } };
      })();
    } catch (err) {
      if (err instanceof SamePasswordError) {
        return res.status(400).json({ success: false, error: '新密码不能与原密码相同', code: 'SAME_PASSWORD' });
      }
      throw err;
    }

    if (!outcome.verify.ok) {
      return res.status(400).json({
        success: false,
        error: outcome.verify.error,
        code: outcome.verify.code,
        remainingAttempts: outcome.verify.remainingAttempts
      });
    }

    setAuthCookie(res, outcome.session!.token, req);

    return res.status(200).json({
      success: true,
      token: outcome.session!.token,
      tokenVersion: outcome.session!.tokenVersion,
      message: '密码修改成功，除当前设备外的所有其他登录设备已强制下线'
    });
  } catch (error) {
    console.error('Password SMS change error:', error);
    return res.status(500).json({ success: false, error: '修改密码失败，请稍后重试', code: 'INTERNAL_SERVER_ERROR' });
  }
}
