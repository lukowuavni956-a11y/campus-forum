// src/pages/api/users/[id]/posts.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser } from '@server/auth';
import { findUserByAccountOrUid, findUserByUid, findUsersMapByUids } from '@server/dao/userDao';
import { listTimelineTweets, maskTweetToDTO, canViewerSeeTweetChain } from '@server/dao/tweetDao';
import { getBatchInteractions } from '@server/dao/interactionDao';
import { getDb } from '@server/db';
import { enforceAntiScraper } from '@server/rateLimit';
import {
  isYhfBotHidden,
  isYhfIdentifier,
  isYhfUserLike,
  buildExcludeYhfTweetSql,
  isTweetHiddenForYhf
} from '@server/yhfFilter';
import type { TweetEntity } from '@server/types/db';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const { id } = req.query;
  const userIdentifier = Array.isArray(id) ? id[0] : id;

  if (!userIdentifier) {
    return res.status(400).json({ success: false, error: '缺少用户标识符' });
  }

  if (!enforceAntiScraper(req, res, { category: 'profile', resourceId: userIdentifier })) {
    return;
  }

  if (isYhfBotHidden() && isYhfIdentifier(userIdentifier)) {
    return res.status(404).json({ success: false, error: '用户不存在' });
  }

  const user = findUserByAccountOrUid(userIdentifier);
  if (!user || (isYhfBotHidden() && isYhfUserLike(user))) {
    return res.status(404).json({ success: false, error: '用户不存在' });
  }

  const type = ((req.query.type as string) || 'posts').toLowerCase();
  const cursor = req.query.cursor ? parseInt(req.query.cursor as string) : undefined;
  const limit = Math.min(parseInt(req.query.limit as string) || 30, 40);

  const session = getAuthenticatedUser(req);
  const viewerUid = session?.uid || '';
  const viewer = viewerUid ? findUserByUid(viewerUid) : null;
  const isSelf = !!(viewerUid && viewerUid === user.uid);
  const db = getDb();

  // 1. 喜欢列表 (Likes)
  if (type === 'likes') {
    if (!isSelf && user.hide_likes === 1) {
      return res.status(200).json({ hidden: true, posts: [] });
    }
    const rows = db
      .prepare(
        `
      SELECT t.* FROM interactions i
      JOIN tweets t ON i.tweet_id = t.id
      WHERE i.user_id = ? AND i.type = 'LIKE'
        AND ${buildExcludeYhfTweetSql('t')}
      ORDER BY i.created_at DESC
      LIMIT ?
    `
      )
      .all(user.uid, limit) as TweetEntity[];

    const authorMap = findUsersMapByUids(Array.from(new Set(rows.map((t) => t.author_id))));
    const visibleRows = rows.filter(
      (t) => !isTweetHiddenForYhf(t, db) && canViewerSeeTweetChain(t, authorMap.get(t.author_id) || null, viewer)
    );
    const interactionMap = getBatchInteractions(viewerUid, visibleRows.map((t) => t.id));
    const formatted = visibleRows.map((t) => {
      const author = authorMap.get(t.author_id) || null;
      const interactions = interactionMap.get(t.id) || {
        liked: isSelf ? true : false,
        reposted: false,
        bookmarked: false
      };
      return maskTweetToDTO(t, author, interactions, 'zh', undefined, viewerUid);
    });

    return res.status(200).json(formatted);
  }

  // 2. 收藏列表 (Bookmarks)
  if (type === 'bookmarks') {
    if (!isSelf && user.hide_bookmarks === 1) {
      return res.status(200).json({ hidden: true, posts: [] });
    }
    const rows = db
      .prepare(
        `
      SELECT t.* FROM interactions i
      JOIN tweets t ON i.tweet_id = t.id
      WHERE i.user_id = ? AND i.type = 'BOOKMARK'
        AND ${buildExcludeYhfTweetSql('t')}
      ORDER BY i.created_at DESC
      LIMIT ?
    `
      )
      .all(user.uid, limit) as TweetEntity[];

    const authorMap = findUsersMapByUids(Array.from(new Set(rows.map((t) => t.author_id))));
    const visibleRows = rows.filter(
      (t) => !isTweetHiddenForYhf(t, db) && canViewerSeeTweetChain(t, authorMap.get(t.author_id) || null, viewer)
    );
    const interactionMap = getBatchInteractions(viewerUid, visibleRows.map((t) => t.id));
    const formatted = visibleRows.map((t) => {
      const author = authorMap.get(t.author_id) || null;
      const interactions = interactionMap.get(t.id) || {
        liked: false,
        reposted: false,
        bookmarked: isSelf ? true : false
      };
      return maskTweetToDTO(t, author, interactions, 'zh', undefined, viewerUid);
    });

    return res.status(200).json(formatted);
  }

  // 3. 媒体列表 (Media)
  if (type === 'media') {
    const anonClause = !isSelf ? 'AND is_anonymous = 0' : '';
    const rows = db
      .prepare(
        `
      SELECT * FROM tweets
      WHERE author_id = ?
        AND images IS NOT NULL
        AND images != '[]'
        AND images != ''
        AND ${buildExcludeYhfTweetSql('tweets')}
        ${anonClause}
      ORDER BY created_at DESC
      LIMIT ?
    `
      )
      .all(user.uid, limit) as TweetEntity[];

    const visibleRows = rows.filter(
      (t) => !isTweetHiddenForYhf(t, db) && canViewerSeeTweetChain(t, user, viewer)
    );
    const interactionMap = getBatchInteractions(viewerUid, visibleRows.map((t) => t.id));
    const formatted = visibleRows.map((t) => {
      const interactions = interactionMap.get(t.id) || {
        liked: false,
        reposted: false,
        bookmarked: false
      };
      return maskTweetToDTO(t, user, interactions, 'zh', undefined, viewerUid);
    });

    return res.status(200).json(formatted);
  }

  // 4. 帖子或帖子及回复 (posts / with_replies)
  const onlyTopLevel = type === 'with_replies' ? false : true;
  const tweets = listTimelineTweets({
    authorId: user.uid,
    cursor,
    limit,
    onlyTopLevel,
    excludeAnonymous: !isSelf
  }).filter((t) => !isTweetHiddenForYhf(t, db) && canViewerSeeTweetChain(t, user, viewer));

  const interactionMap = getBatchInteractions(viewerUid, tweets.map((t) => t.id));

  const formatted = tweets.map((t) => {
    const interactions = interactionMap.get(t.id) || {
      liked: false,
      reposted: false,
      bookmarked: false
    };
    return maskTweetToDTO(t, user, interactions, 'zh', undefined, viewerUid);
  });

  return res.status(200).json(formatted);
}
