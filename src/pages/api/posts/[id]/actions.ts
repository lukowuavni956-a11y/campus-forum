// src/pages/api/posts/[id]/actions.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser, authenticateActiveUser } from '@server/auth';
import { getTweetById, canViewerSeeTweetChain } from '@server/dao/tweetDao';
import { findUserByUid } from '@server/dao/userDao';
import {
  toggleLike,
  toggleRepost,
  toggleBookmark,
  recordView,
  incrementViewOnly
} from '@server/dao/interactionDao';
import { getDb } from '@server/db';
import { invalidateFeedCache } from '@server/cache';
import { isTweetHiddenForYhf } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const { id } = req.query;
  const tweetId = Array.isArray(id) ? id[0] : id;

  if (!tweetId) {
    return res.status(400).json({ success: false, error: '缺少帖子 ID', code: 'VALIDATION_FAILED' });
  }

  // 1. 验证目标帖子存在
  const tweet = getTweetById(tweetId);
  if (!tweet || isTweetHiddenForYhf(tweet)) {
    return res.status(404).json({ success: false, error: '帖子不存在或已被删除', code: 'POST_NOT_FOUND' });
  }

  const session = getAuthenticatedUser(req);
  const author = findUserByUid(tweet.author_id);
  const viewer = session?.uid ? findUserByUid(session.uid) || null : null;
  if (!canViewerSeeTweetChain(tweet, author, viewer)) {
    return res.status(403).json({
      success: false,
      error: '您无权访问或互动该局部可见帖子',
      code: 'FORBIDDEN'
    });
  }

  const { action, type, active } = req.body || {};

  // 2. 浏览量特殊处理 (游客亦可调用)
  if (action === 'view' || type === 'VIEW') {
    if (session?.uid) {
      recordView(session.uid, tweetId);
    } else {
      incrementViewOnly(tweetId);
    }

    const updated = getTweetById(tweetId)!;
    return res.status(200).json({
      success: true,
      tweetId,
      action: 'view',
      counts: {
        likes: updated.like_count,
        reposts: updated.repost_count,
        replies: updated.reply_count,
        views: updated.view_count,
        bookmarks: updated.bookmark_count
      },
      stats: {
        likes: updated.like_count,
        reposts: updated.repost_count,
        replies: updated.reply_count,
        views: updated.view_count,
        bookmarks: updated.bookmark_count
      }
    });
  }

  // 3. 点赞/转发/收藏必须登录且未被封禁
  const auth = authenticateActiveUser(req, res);
  if (!auth) return;

  const userId = auth.session.uid;
  let targetAction = action;

  // 4. 执行原子互动变更
  if (action === 'like' || action === 'unlike' || type === 'LIKE') {
    const explicitActive = action === 'like' ? true : action === 'unlike' ? false : active;
    toggleLike(userId, tweetId, explicitActive);
    targetAction = 'like';
  } else if (action === 'repost' || action === 'unrepost' || type === 'REPOST') {
    const explicitActive = action === 'repost' ? true : action === 'unrepost' ? false : active;
    toggleRepost(userId, tweetId, explicitActive);
    targetAction = 'repost';
  } else if (action === 'bookmark' || action === 'unbookmark' || type === 'BOOKMARK') {
    const explicitActive = action === 'bookmark' ? true : action === 'unbookmark' ? false : active;
    toggleBookmark(userId, tweetId, explicitActive);
    targetAction = 'bookmark';
  } else {
    return res.status(400).json({ success: false, error: '未知的互动动作', code: 'INVALID_ACTION' });
  }

  // 5. 提取最新计数与用户最新状态
  const updatedTweet = getTweetById(tweetId)!;
  const db = getDb();
  const interactions = db.prepare('SELECT type FROM interactions WHERE user_id = ? AND tweet_id = ?').all(userId, tweetId) as { type: string }[];
  const userInteractions = {
    liked: interactions.some((i) => i.type === 'LIKE'),
    reposted: interactions.some((i) => i.type === 'REPOST'),
    bookmarked: interactions.some((i) => i.type === 'BOOKMARK')
  };

  const counts = {
    likes: updatedTweet.like_count,
    reposts: updatedTweet.repost_count,
    replies: updatedTweet.reply_count,
    views: updatedTweet.view_count,
    bookmarks: updatedTweet.bookmark_count
  };

  invalidateFeedCache();

  return res.status(200).json({
    success: true,
    tweetId,
    action: targetAction,
    counts,
    stats: counts,
    userInteractions
  });
}
