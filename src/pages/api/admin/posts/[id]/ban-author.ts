// src/pages/api/admin/posts/[id]/ban-author.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin, isProtectedAdminUser, isSystemBotAccount } from '@server/adminAuth';
import { getTweetById } from '@server/dao/tweetDao';
import { findUserByUid, setBanStatus } from '@server/dao/userDao';
import { invalidateFeedCache } from '@server/cache';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  const { id } = req.query;
  const tweetId = Array.isArray(id) ? id[0] : id;
  if (!tweetId) {
    return res.status(400).json({ success: false, error: '缺少目标帖子 ID', code: 'VALIDATION_FAILED' });
  }
  const { isBanned = true } = req.body || {};

  const tweet = getTweetById(tweetId);
  if (!tweet) {
    return res.status(404).json({ success: false, error: '帖子不存在或已被删除', code: 'POST_NOT_FOUND' });
  }

  const realAuthorUid = tweet.author_id;
  const realAuthor = findUserByUid(realAuthorUid);
  if (!realAuthor) {
    return res.status(404).json({ success: false, error: '帖子作者不存在', code: 'USER_NOT_FOUND' });
  }

  // 严禁对超级管理员（含所有 is_admin=1）或官方系统智能体执行惩戒
  if (isProtectedAdminUser(realAuthor) || isSystemBotAccount(realAuthor)) {
    return res.status(403).json({
      success: false,
      error: '禁止对系统超级管理员或官方智能体执行封禁',
      code: 'OPERATION_DENIED'
    });
  }

  const updated = setBanStatus(realAuthorUid, !!isBanned);
  if (!updated) {
    return res.status(500).json({ success: false, error: '更新封禁状态失败', code: 'INTERNAL_SERVER_ERROR' });
  }

  invalidateFeedCache();

  return res.status(200).json({
    success: true,
    tweetId,
    targetUid: realAuthorUid,
    isBanned: !!isBanned,
    message: isBanned ? '已成功对该帖子底层作者执行穿透封禁' : '已解除该帖子底层作者封禁'
  });
}
