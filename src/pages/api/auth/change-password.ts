// src/pages/api/auth/change-password.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import {
  authenticateActiveUser,
  verifyPasswordAsync,
  hashPasswordAsync,
  signToken,
  setAuthCookie
} from '@server/auth';
import { getClientIp, checkRateLimit, resetRateLimit } from '@server/rateLimit';
import { validateNewPassword } from '@server/passwordChange';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Method Not Allowed',
      code: 'METHOD_NOT_ALLOWED'
    });
  }

  try {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;
    const { user } = auth;

    const rateKey = `chg_pwd_${getClientIp(req)}_${user.uid}`;
    const rateStatus = checkRateLimit(rateKey, 8, 5 * 60 * 1000);
    if (!rateStatus.allowed) {
      return res.status(429).json({
        success: false,
        error: `密码修改尝试过于频繁，请 ${rateStatus.retryAfterSeconds} 秒后再试`,
        code: 'TOO_MANY_REQUESTS'
      });
    }

    const { oldPassword, newPassword } = req.body || {};

    if (!oldPassword || typeof oldPassword !== 'string') {
      return res.status(400).json({
        success: false,
        error: '请输入当前原密码',
        code: 'VALIDATION_FAILED'
      });
    }

    const pwdErr = validateNewPassword(newPassword);
    if (pwdErr) {
      return res.status(400).json({
        success: false,
        error: pwdErr,
        code: 'VALIDATION_FAILED'
      });
    }

    const isOldValid = await verifyPasswordAsync(oldPassword, user.password_salt, user.password_hash);
    if (!isOldValid) {
      return res.status(400).json({
        success: false,
        error: '原密码不正确，请重新输入',
        code: 'INVALID_OLD_PASSWORD'
      });
    }

    resetRateLimit(rateKey);

    if (oldPassword === newPassword) {
      return res.status(400).json({
        success: false,
        error: '新密码不能与原密码相同',
        code: 'SAME_PASSWORD'
      });
    }

    const { hash, salt } = await hashPasswordAsync(newPassword);
    const nextTokenVersion = (user.token_version ?? 1) + 1;
    const now = Date.now();

    const db = getDb();
    db.prepare(`
      UPDATE users
      SET password_hash = ?, password_salt = ?, token_version = ?, updated_at = ?
      WHERE uid = ?
    `).run(hash, salt, nextTokenVersion, now, user.uid);

    // 为当前正在修改密码的设备重新签发最新 tokenVersion 的新会话，使其保持在线，而其他旧版本设备立即失效下线
    const newToken = signToken(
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

    setAuthCookie(res, newToken, req);

    return res.status(200).json({
      success: true,
      token: newToken,
      tokenVersion: nextTokenVersion,
      message: '密码修改成功，除当前设备外的所有其他登录设备已强制下线'
    });
  } catch (error: any) {
    console.error('Change password error:', error);
    return res.status(500).json({
      success: false,
      error: '修改密码失败，请稍后重试',
      code: 'INTERNAL_SERVER_ERROR'
    });
  }
}
