// src/pages/api/pinned-posts.ts
// GET：帖子信息流顶部的置顶内容
//   announcements：置顶公告（最多 3 条，作者为公告发布人；当前用户已看过的置顶版本在刷新后不再重复返回）
//   posts：首页置顶帖子（最多 3 条）。逐条校验可见范围，已删除 / 作者被封禁 / 当前用户无权查看的帖子不返回
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { getAuthenticatedUser } from '@server/auth';
import { findUserByUid } from '@server/dao/userDao';
import { canViewerSeeTweet, getTweetById, maskTweetToDTO } from '@server/dao/tweetDao';
import { getBatchInteractions } from '@server/dao/interactionDao';
import { isTweetHiddenForYhf } from '@server/yhfFilter';
import {
  FEED_PINNED_ANNOUNCEMENTS_MAX,
  getSeenPinnedAnnouncementKeys,
  listPinnedAnnouncements,
  listPinnedPostIds,
  markPinnedAnnouncementsSeen,
  PIN_KEY_REGEX
} from '@server/announcementStore';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }
  res.setHeader('Cache-Control', 'no-store');

  try {
    const db = getDb();
    const session = getAuthenticatedUser(req, { skipActivityTouch: true, res });
    const viewer = session?.uid ? findUserByUid(session.uid) || null : null;
    const ids = listPinnedPostIds(db);
    const interactionMap = session?.uid && ids.length ? getBatchInteractions(session.uid, ids) : null;

    const posts = [];
    for (const id of ids) {
      const tweet = getTweetById(id);
      if (!tweet || tweet.parent_id || isTweetHiddenForYhf(tweet, db)) continue;
      const author = findUserByUid(tweet.author_id) || null;
      if (author?.is_banned === 1) continue;
      if (!canViewerSeeTweet(tweet, author, viewer)) continue;
      const interactions = interactionMap?.get(id) || { liked: false, reposted: false, bookmarked: false };
      posts.push({ ...maskTweetToDTO(tweet, author, interactions, 'zh', undefined, session?.uid), isHomePinned: true });
    }

    const seenSet = session?.uid ? getSeenPinnedAnnouncementKeys(db, session.uid) : new Set<string>();
    const headerUid = typeof req.headers['x-seen-pinned-uid'] === 'string' ? req.headers['x-seen-pinned-uid'] : '';
    const headerRaw =
      typeof req.headers['x-seen-pinned-announcements'] === 'string'
        ? req.headers['x-seen-pinned-announcements']
        : '';
    if (headerRaw && headerUid === (session?.uid || 'guest')) {
      const headerKeys = headerRaw
        .split(',')
        .map((s) => s.trim())
        .filter((k) => PIN_KEY_REGEX.test(k))
        .slice(0, 60);
      const missingInDb: string[] = [];
      for (const k of headerKeys) {
        if (!seenSet.has(k)) {
          seenSet.add(k);
          missingInDb.push(k);
        }
      }
      if (session?.uid && missingInDb.length > 0) {
        markPinnedAnnouncementsSeen(db, session.uid, missingInDb);
      }
    }

    return res.status(200).json({
      success: true,
      posts,
      announcements: listPinnedAnnouncements(db, FEED_PINNED_ANNOUNCEMENTS_MAX, seenSet)
    });
  } catch (error) {
    console.error('Pinned posts error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
