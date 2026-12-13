// src/pages/api/admin/users/[uid]/reset-password.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin, isProtectedAdminUser, isSystemBotAccount } from '@server/adminAuth';
import { adminResetUserPassword, findUserByAccountOrUid } from '@server/dao/userDao';
import { signToken, setAuthCookie } from '@server/auth';
import { resetLoginRateLimitsForUser } from '@server/rateLimit';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res
      .status(405)
      .json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  const queryUid = req.query.uid || req.query.id;
  const targetUid = Array.isArray(queryUid) ? queryUid[0] : queryUid;

  if (!targetUid) {
    return res
      .status(400)
      .json({ success: false, error: '缺少目标用户 UID', code: 'VALIDATION_FAILED' });
  }

  const rawPassword = req.body?.newPassword;
  if (typeof rawPassword !== 'string') {
    return res
      .status(400)
      .json({ success: false, error: '请输入要设置的新密码', code: 'VALIDATION_FAILED' });
  }

  const newPassword = rawPassword.trim();
  if (newPassword.length < 6 || newPassword.length > 64) {
    return res.status(400).json({
      success: false,
      error: '新密码长度需在 6 至 64 个字符之间',
      code: 'VALIDATION_FAILED'
    });
  }

  const targetUser = findUserByAccountOrUid(targetUid);
  if (!targetUser) {
    return res
      .status(404)
      .json({ success: false, error: '目标用户不存在', code: 'USER_NOT_FOUND' });
  }

  if (
    isSystemBotAccount(targetUser) ||
    (isProtectedAdminUser(targetUser) && targetUser.uid !== adminAuth.user.uid)
  ) {
    return res.status(403).json({
      success: false,
      error: '禁止重置官方智能体或其他超级管理员账号的密码',
      code: 'OPERATION_DENIED'
    });
  }

  const updated = adminResetUserPassword(targetUser.uid, newPassword);
  if (!updated) {
    return res
      .status(404)
      .json({ success: false, error: '重置失败，目标用户不存在', code: 'USER_NOT_FOUND' });
  }

  // 清除该账号此前可能因密码输错触发的登录频控锁
  resetLoginRateLimitsForUser(updated.account, updated.uid);

  // 若管理员重置的是自己当前登录的账号密码，则为其重新签发最新 tokenVersion 的 Cookie，避免将自己踢下线
  let newToken: string | undefined;
  if (adminAuth.user.uid === updated.uid) {
    newToken = signToken(
      {
        uid: updated.uid,
        account: updated.account,
        grade: updated.grade,
        className: updated.className,
        stage: 'full',
        tokenVersion: updated.nextTokenVersion
      },
      30 * 86400
    );
    setAuthCookie(res, newToken, req);
  }

  return res.status(200).json({
    success: true,
    uid: updated.uid,
    account: updated.account,
    token: newToken,
    message: `已成功将账号 @${updated.account} 的密码重置，其原有已登录设备已强制下线`
  });
}
