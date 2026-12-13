// src/pages/api/admin/posts/[id]/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin, isProtectedAdminUser, isSystemBotAccount } from '@server/adminAuth';
import { adminDeleteTweet, getTweetById } from '@server/dao/tweetDao';
import { findUserByUid } from '@server/dao/userDao';
import { isOfficialAiBotUid } from '@server/seed';
import { invalidateFeedCache } from '@server/cache';
import { isTweetHiddenForYhf } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const { id } = req.query;
  const tweetId = Array.isArray(id) ? id[0] : id;

  if (!tweetId) {
    return res.status(400).json({ success: false, error: '缺少帖子 ID', code: 'VALIDATION_FAILED' });
  }

  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  if (req.method === 'DELETE') {
    const tweet = getTweetById(tweetId);
    if (!tweet || isTweetHiddenForYhf(tweet)) {
      return res.status(404).json({ success: false, error: '帖子不存在或已被删除', code: 'POST_NOT_FOUND' });
    }

    const author = findUserByUid(tweet.author_id);
    if (
      tweet.author_id !== adminAuth.user.uid &&
      (isProtectedAdminUser(author) ||
        isSystemBotAccount(author) ||
        tweet.author_id === '10000001' ||
        isOfficialAiBotUid(tweet.author_id))
    ) {
      return res.status(403).json({
        success: false,
        error: '禁止删除其他系统管理员或官方系统账号发布的帖子',
        code: 'OPERATION_DENIED'
      });
    }

    const deleted = adminDeleteTweet(tweetId);
    if (!deleted) {
      return res.status(500).json({ success: false, error: '删除帖子失败', code: 'INTERNAL_SERVER_ERROR' });
    }

    invalidateFeedCache();

    return res.status(200).json({
      success: true,
      id: tweetId,
      message: '帖子已由管理员成功清除'
    });
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
}
