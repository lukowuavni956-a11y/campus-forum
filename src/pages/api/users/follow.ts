// src/pages/api/users/follow.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { setFollowStatus } from '@server/dao/userDao';
import { invalidateFeedCache } from '@server/cache';
import { isYhfBotHidden, isYhfIdentifier } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const auth = authenticateActiveUser(req, res);
  if (!auth) return;
  const { session } = auth;

  const { targetUserId, action } = req.body || {};
  if (!targetUserId) {
    return res.status(400).json({ success: false, error: '缺少目标用户 ID', code: 'VALIDATION_FAILED' });
  }
  if (isYhfBotHidden() && isYhfIdentifier(String(targetUserId))) {
    return res.status(404).json({ success: false, error: '用户不存在', code: 'USER_NOT_FOUND' });
  }

  const isFollow = action === 'follow';
  setFollowStatus(session.uid, targetUserId, isFollow);

  invalidateFeedCache();

  return res.status(200).json({ success: true, isFollowing: isFollow });
}
