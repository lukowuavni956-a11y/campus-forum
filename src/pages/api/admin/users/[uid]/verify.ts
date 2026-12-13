// src/pages/api/admin/users/[uid]/verify.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin, isProtectedAdminUser, isSystemBotAccount } from '@server/adminAuth';
import { findUserByUid, setUserVerification } from '@server/dao/userDao';
import { invalidateFeedCache } from '@server/cache';

const BADGE_NAMES: Record<string, string> = {
  blue: '蓝V认证',
  black: '黑V认证',
  gold: '金V认证'
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Method Not Allowed',
      code: 'METHOD_NOT_ALLOWED'
    });
  }

  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  const rawUid = req.query.uid;
  const uid = Array.isArray(rawUid) ? rawUid[0] : rawUid;
  if (!uid) {
    return res.status(400).json({ success: false, error: '缺少目标用户 UID' });
  }

  const targetUser = findUserByUid(uid);
  if (!targetUser) {
    return res.status(404).json({ success: false, error: '目标用户不存在' });
  }

  if (
    (isProtectedAdminUser(targetUser) && targetUser.uid !== adminAuth.user.uid) ||
    isSystemBotAccount(targetUser)
  ) {
    return res.status(403).json({
      success: false,
      error: '禁止修改其他系统管理员或官方系统账号的认证标识',
      code: 'OPERATION_DENIED'
    });
  }

  const rawType = req.body?.verifiedType;
  const normalizedType =
    rawType === 'blue' || rawType === 'black' || rawType === 'gold'
      ? rawType
      : 'none';

  setUserVerification(uid, normalizedType);
  invalidateFeedCache();

  const verifiedType = normalizedType === 'none' ? null : normalizedType;
  const verified = Boolean(verifiedType);

  return res.status(200).json({
    success: true,
    uid,
    verified,
    verifiedType,
    message: verifiedType
      ? `已为 @${targetUser.account} 颁发${BADGE_NAMES[verifiedType]}`
      : `已撤销 @${targetUser.account} 的认证标识`
  });
}
