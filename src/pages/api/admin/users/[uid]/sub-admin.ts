// src/pages/api/admin/users/[uid]/sub-admin.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin, isFullAdminUser, isSystemBotAccount } from '@server/adminAuth';
import { findUserByAccountOrUid, setSubAdminStatus } from '@server/dao/userDao';
import { recordSubAdminAuditLog } from '@server/dao/subAdminAuditDao';
import { invalidateFeedCache } from '@server/cache';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res
      .status(405)
      .json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  // 严格仅限超级管理员赋予或撤销子管理员身份
  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  const queryUid = req.query.uid || req.query.id;
  const targetIdentifier = Array.isArray(queryUid) ? queryUid[0] : queryUid;
  if (!targetIdentifier) {
    return res
      .status(400)
      .json({ success: false, error: '缺少目标用户 UID 或账号', code: 'VALIDATION_FAILED' });
  }

  const targetUser = findUserByAccountOrUid(targetIdentifier);
  if (!targetUser) {
    return res
      .status(404)
      .json({ success: false, error: '目标用户不存在', code: 'USER_NOT_FOUND' });
  }

  if (isFullAdminUser(targetUser)) {
    return res.status(400).json({
      success: false,
      error: '该账号本身已是超级管理员，无需设置子管理员',
      code: 'OPERATION_DENIED'
    });
  }

  if (isSystemBotAccount(targetUser)) {
    return res.status(400).json({
      success: false,
      error: '系统内置智能体账号不可设为子管理员',
      code: 'OPERATION_DENIED'
    });
  }

  const nextSubAdmin = Boolean(req.body?.isSubAdmin);
  if (nextSubAdmin && targetUser.is_banned === 1) {
    return res.status(400).json({
      success: false,
      error: '处于封禁状态的账号无法被赋予子管理员权限，请先解封',
      code: 'OPERATION_DENIED'
    });
  }

  setSubAdminStatus(targetUser.uid, nextSubAdmin);
  recordSubAdminAuditLog({
    operator: adminAuth.user,
    actionType: nextSubAdmin ? 'GRANT_SUB_ADMIN' : 'REVOKE_SUB_ADMIN',
    actionLabel: nextSubAdmin
      ? `赋予 @${targetUser.account} 子管理员权限`
      : `撤销 @${targetUser.account} 的子管理员权限`,
    targetAuthorUid: targetUser.uid,
    detailText: nextSubAdmin ? '由总管理员授权启用子管理员身份' : '由总管理员收回子管理员身份'
  });
  invalidateFeedCache();

  return res.status(200).json({
    success: true,
    uid: targetUser.uid,
    account: targetUser.account,
    isSubAdmin: nextSubAdmin,
    message: nextSubAdmin
      ? `已赋予 @${targetUser.account} 子管理员权限`
      : `已撤销 @${targetUser.account} 的子管理员权限`
  });
}
