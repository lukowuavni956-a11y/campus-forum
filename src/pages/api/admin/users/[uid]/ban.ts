// src/pages/api/admin/users/[uid]/ban.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin, isProtectedAdminUser, isSystemBotAccount } from '@server/adminAuth';
import { setBanStatus, setMuteStatus, findUserByAccountOrUid } from '@server/dao/userDao';
import { getTweetById } from '@server/dao/tweetDao';
import { invalidateFeedCache } from '@server/cache';
import { purgePostsByUserUids } from '@server/ipBan';
import {
  isYhfBotHidden,
  isYhfIdentifier,
  isYhfUserLike,
  isTweetHiddenForYhf
} from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  const queryUid = req.query.uid || req.query.id;
  const { isBanned, tweetId, deletePosts = false } = req.body || {};

  const yhfHidden = isYhfBotHidden();
  let targetUid = Array.isArray(queryUid) ? queryUid[0] : queryUid;

  if (tweetId) {
    const tweet = getTweetById(tweetId);
    if (yhfHidden && isTweetHiddenForYhf(tweet)) {
      return res.status(404).json({ success: false, error: '目标用户不存在', code: 'USER_NOT_FOUND' });
    }
    if (tweet && tweet.author_id) {
      targetUid = tweet.author_id;
    }
  }

  if (!targetUid) {
    return res.status(400).json({ success: false, error: '缺少目标用户 UID 或帖子 ID', code: 'VALIDATION_FAILED' });
  }

  if (yhfHidden && isYhfIdentifier(targetUid)) {
    return res.status(404).json({ success: false, error: '目标用户不存在', code: 'USER_NOT_FOUND' });
  }

  const targetUser = findUserByAccountOrUid(targetUid);
  if (!targetUser || (yhfHidden && isYhfUserLike(targetUser))) {
    return res.status(404).json({ success: false, error: '目标用户不存在', code: 'USER_NOT_FOUND' });
  }

  if (isBanned && (isProtectedAdminUser(targetUser) || isSystemBotAccount(targetUser))) {
    return res.status(403).json({
      success: false,
      error: '禁止对系统超级管理员或官方智能体执行封禁操作',
      code: 'OPERATION_DENIED'
    });
  }

  setBanStatus(targetUser.uid, !!isBanned);
  let deletedPostsCount = 0;
  // 解封账号时同步清除禁言状态，确保账号彻底恢复正常权限
  if (!isBanned) {
    setMuteStatus(targetUser.uid, false);
  } else if (deletePosts) {
    deletedPostsCount = purgePostsByUserUids([targetUser.uid]);
  }

  invalidateFeedCache();

  return res.status(200).json({
    success: true,
    uid: targetUser.uid,
    isBanned: !!isBanned,
    isMuted: !isBanned ? false : Boolean(targetUser.is_muted),
    deletedPostsCount,
    message: isBanned
      ? deletePosts
        ? `已封禁账号并清理其 ${deletedPostsCount} 条动态/评论`
        : '用户账号已被立即封禁'
      : '已成功解除该账号的封禁与限制'
  });
}

