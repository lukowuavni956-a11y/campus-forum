// src/pages/api/bookmarks/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser, authenticateActiveUser } from '@server/auth';
import { toggleBookmark, getBatchInteractions } from '@server/dao/interactionDao';
import { getTweetById, maskTweetToDTO, canViewerSeeTweetChain } from '@server/dao/tweetDao';
import { findUserByUid } from '@server/dao/userDao';
import { getDb } from '@server/db';
import { buildExcludeYhfTweetSql, isTweetHiddenForYhf } from '@server/yhfFilter';
import type { TweetEntity } from '@server/types/db';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === 'POST' || req.method === 'DELETE') {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;
    const { session, user } = auth;
    const { tweetId } = req.body || {};
    if (!tweetId) return res.status(400).json({ success: false, error: '缺少 tweetId' });
    if (req.method === 'POST') {
      const target = getTweetById(tweetId);
      if (!target || isTweetHiddenForYhf(target)) {
        return res.status(404).json({ success: false, error: '帖子不存在' });
      }
      const author = findUserByUid(target.author_id);
      if (!canViewerSeeTweetChain(target, author, user)) {
        return res.status(403).json({ success: false, error: '无权收藏该局部可见帖子' });
      }
    }
    const result = toggleBookmark(session.uid, tweetId, req.method === 'POST');
    return res.status(200).json({ success: true, ...result });
  }

  const session = getAuthenticatedUser(req);
  if (!session || !session.uid) {
    return res.status(401).json({ success: false, error: '请先登录' });
  }

  if (req.method === 'GET') {
    const db = getDb();
    const viewer = findUserByUid(session.uid);
    const rows = db.prepare(`
      SELECT t.* FROM interactions i
      JOIN tweets t ON i.tweet_id = t.id
      WHERE i.user_id = ? AND i.type = 'BOOKMARK'
        AND ${buildExcludeYhfTweetSql('t')}
      ORDER BY i.created_at DESC
    `).all(session.uid) as TweetEntity[];

    const visibleRows = rows.filter(
      (t) => !isTweetHiddenForYhf(t, db) && canViewerSeeTweetChain(t, findUserByUid(t.author_id), viewer)
    );
    const interactionMap = getBatchInteractions(session.uid, visibleRows.map((r) => r.id));
    const sanitized = visibleRows.map((t) => {
      const author = findUserByUid(t.author_id);
      const interactions = interactionMap.get(t.id) || { liked: false, reposted: false, bookmarked: true };
      return maskTweetToDTO(t, author, interactions, 'zh', undefined, session.uid);
    });

    return res.status(200).json(sanitized);
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}

