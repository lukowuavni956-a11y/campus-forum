// src/lib/server/dao/interactionDao.ts
import { getDb, runTransaction } from '../db';
import type { InteractionType } from '../types/db';

export interface ToggleResult {
  active: boolean;
  count: number;
}

/**
 * 通用原子互动切换/设值辅助函数
 * 当 targetActive 给出时为幂等设值，未给出时为状态翻转
 */
export function setInteraction(
  userId: string,
  tweetId: string,
  type: InteractionType,
  countColumn: 'like_count' | 'repost_count' | 'bookmark_count',
  targetActive?: boolean
): ToggleResult {
  return runTransaction((db) => {
    // 1. 检查记录是否存在
    const existing = db.prepare(`
      SELECT id FROM interactions 
      WHERE user_id = ? AND tweet_id = ? AND type = ? 
      LIMIT 1
    `).get(userId, tweetId, type);

    let active = !!existing;

    if (targetActive !== undefined) {
      if (targetActive && !existing) {
        // 激活且目前不存在
        db.prepare(`
          INSERT OR IGNORE INTO interactions (user_id, tweet_id, type, created_at)
          VALUES (?, ?, ?, ?)
        `).run(userId, tweetId, type, Date.now());

        db.prepare(`
          UPDATE tweets 
          SET ${countColumn} = ${countColumn} + 1 
          WHERE id = ?
        `).run(tweetId);

        active = true;
      } else if (!targetActive && existing) {
        // 取消且目前存在
        db.prepare(`
          DELETE FROM interactions 
          WHERE user_id = ? AND tweet_id = ? AND type = ?
        `).run(userId, tweetId, type);

        db.prepare(`
          UPDATE tweets 
          SET ${countColumn} = MAX(0, ${countColumn} - 1) 
          WHERE id = ?
        `).run(tweetId);

        active = false;
      }
      // targetActive === true 且已存在，或 targetActive === false 且不存在：幂等保持
    } else {
      // 翻转逻辑
      if (existing) {
        db.prepare(`
          DELETE FROM interactions 
          WHERE user_id = ? AND tweet_id = ? AND type = ?
        `).run(userId, tweetId, type);

        db.prepare(`
          UPDATE tweets 
          SET ${countColumn} = MAX(0, ${countColumn} - 1) 
          WHERE id = ?
        `).run(tweetId);

        active = false;
      } else {
        db.prepare(`
          INSERT INTO interactions (user_id, tweet_id, type, created_at)
          VALUES (?, ?, ?, ?)
        `).run(userId, tweetId, type, Date.now());

        db.prepare(`
          UPDATE tweets 
          SET ${countColumn} = ${countColumn} + 1 
          WHERE id = ?
        `).run(tweetId);

        active = true;
      }
    }

    // 2. 同步写入已深度互动曝光标记 (clicked = 1)，避免推荐流反复推荐已点赞/收藏过的旧帖
    if (active) {
      const nowTs = Date.now();
      db.prepare(`
        INSERT INTO feed_impressions (user_id, tweet_id, seen_count, first_seen_at, last_seen_at, clicked)
        VALUES (?, ?, 1, ?, ?, 1)
        ON CONFLICT(user_id, tweet_id) DO UPDATE SET
          last_seen_at = MAX(feed_impressions.last_seen_at, excluded.last_seen_at),
          clicked = 1
      `).run(userId, tweetId, nowTs, nowTs);
    }

    // 3. 查询最新计数
    const row = db.prepare(`SELECT ${countColumn} FROM tweets WHERE id = ?`).get(tweetId) as Record<string, number> | undefined;
    const currentCount = row ? row[countColumn] : 0;

    return { active, count: currentCount };
  });
}

/**
 * 点赞/取消点赞原子操作
 */
export function toggleLike(userId: string, tweetId: string, active?: boolean): ToggleResult {
  return setInteraction(userId, tweetId, 'LIKE', 'like_count', active);
}

/**
 * 转发/取消转发原子操作
 */
export function toggleRepost(userId: string, tweetId: string, active?: boolean): ToggleResult {
  return setInteraction(userId, tweetId, 'REPOST', 'repost_count', active);
}

/**
 * 收藏/取消收藏原子操作
 */
export function toggleBookmark(userId: string, tweetId: string, active?: boolean): ToggleResult {
  return setInteraction(userId, tweetId, 'BOOKMARK', 'bookmark_count', active);
}

/**
 * 记录帖子浏览（去重式原子增量 + 标记推荐曝光已点击）
 */
export function recordView(userId: string, tweetId: string): void {
  const now = Date.now();
  runTransaction((dbInstance) => {
    const res = dbInstance.prepare(`
      INSERT OR IGNORE INTO interactions (user_id, tweet_id, type, created_at)
      VALUES (?, ?, 'VIEW', ?)
    `).run(userId, tweetId, now);

    if (res.changes > 0) {
      dbInstance.prepare('UPDATE tweets SET view_count = view_count + 1 WHERE id = ?').run(tweetId);
    }

    dbInstance.prepare(`
      INSERT INTO feed_impressions (user_id, tweet_id, seen_count, first_seen_at, last_seen_at, clicked)
      VALUES (?, ?, 1, ?, ?, 1)
      ON CONFLICT(user_id, tweet_id) DO UPDATE SET
        seen_count = CASE
          WHEN excluded.last_seen_at - feed_impressions.last_seen_at > 8000
          THEN MIN(99, feed_impressions.seen_count + 1)
          ELSE feed_impressions.seen_count
        END,
        last_seen_at = MAX(feed_impressions.last_seen_at, excluded.last_seen_at),
        clicked = 1
    `).run(userId, tweetId, now, now);
  });
}

/**
 * 匿名帖子访客浏览直接计数
 */
export function incrementViewOnly(tweetId: string): void {
  const db = getDb();
  db.prepare('UPDATE tweets SET view_count = view_count + 1 WHERE id = ?').run(tweetId);
}

/**
 * 批量获取用户针对一组帖子的交互状态（O(1) 字典查找，杜绝 N+1 查询）
 */
export function getBatchInteractions(
  userId: string,
  tweetIds: string[]
): Map<string, { liked: boolean; reposted: boolean; bookmarked: boolean }> {
  const resultMap = new Map<string, { liked: boolean; reposted: boolean; bookmarked: boolean }>();
  if (!userId || tweetIds.length === 0) return resultMap;

  const db = getDb();
  tweetIds.forEach((id) => resultMap.set(id, { liked: false, reposted: false, bookmarked: false }));

  const chunkSize = 500;
  for (let i = 0; i < tweetIds.length; i += chunkSize) {
    const chunk = tweetIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(', ');
    const sql = `
      SELECT tweet_id, type 
      FROM interactions 
      WHERE user_id = ? AND tweet_id IN (${placeholders})
    `;

    const rows = db.prepare(sql).all(userId, ...chunk) as { tweet_id: string; type: InteractionType }[];
    for (const row of rows) {
      const state = resultMap.get(row.tweet_id);
      if (state) {
        if (row.type === 'LIKE') state.liked = true;
        if (row.type === 'REPOST') state.reposted = true;
        if (row.type === 'BOOKMARK') state.bookmarked = true;
      }
    }
  }

  return resultMap;
}

export interface FeedImpressionRecord {
  seenCount: number;
  firstSeenAt: number;
  lastSeenAt: number;
  clicked: boolean;
}

/**
 * 批量记录信息流视口真实曝光与点击（单事务微秒级写入，8秒内防抖去重）
 */
export function recordBatchImpressions(
  userId: string,
  tweetIds: string[],
  clickedIds: string[] = []
): void {
  if (!userId) return;
  const cleanSeen = Array.from(
    new Set(
      tweetIds
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter((id) => id.length > 0 && id.length <= 64)
    )
  ).slice(0, 100);

  const cleanClickedSet = new Set(
    clickedIds
      .map((id) => (typeof id === 'string' ? id.trim() : ''))
      .filter((id) => id.length > 0 && id.length <= 64)
  );
  for (const cid of cleanClickedSet) {
    if (!cleanSeen.includes(cid) && cleanSeen.length < 120) {
      cleanSeen.push(cid);
    }
  }

  if (cleanSeen.length === 0) return;

  const now = Date.now();
  try {
    runTransaction((db) => {
      const upsertImpression = db.prepare(`
        INSERT INTO feed_impressions (user_id, tweet_id, seen_count, first_seen_at, last_seen_at, clicked)
        VALUES (?, ?, 1, ?, ?, ?)
        ON CONFLICT(user_id, tweet_id) DO UPDATE SET
          seen_count = CASE
            WHEN excluded.last_seen_at - feed_impressions.last_seen_at > 8000
            THEN MIN(99, feed_impressions.seen_count + 1)
            ELSE feed_impressions.seen_count
          END,
          last_seen_at = MAX(feed_impressions.last_seen_at, excluded.last_seen_at),
          clicked = MAX(feed_impressions.clicked, excluded.clicked)
      `);

      const insertViewOnce = db.prepare(`
        INSERT OR IGNORE INTO interactions (user_id, tweet_id, type, created_at)
        VALUES (?, ?, 'VIEW', ?)
      `);
      const incTweetView = db.prepare('UPDATE tweets SET view_count = view_count + 1 WHERE id = ?');

      for (const tid of cleanSeen) {
        const isClicked = cleanClickedSet.has(tid) ? 1 : 0;
        upsertImpression.run(userId, tid, now, now, isClicked);
        const vRes = insertViewOnce.run(userId, tid, now);
        if (vRes.changes > 0) {
          incTweetView.run(tid);
        }
      }
    });
  } catch {
    // 忽略瞬时锁竞争，不影响信息流主请求
  }
}

/**
 * 获取用户已曝光/已读帖子字典（支持按会话起始时间快照过滤，保证下拉分页偏移稳定不跳变）
 */
export function getUserFeedImpressions(
  userId: string,
  maxFirstSeenAt?: number
): Map<string, FeedImpressionRecord> {
  const map = new Map<string, FeedImpressionRecord>();
  if (!userId) return map;

  try {
    const db = getDb();
    const rows =
      typeof maxFirstSeenAt === 'number' && maxFirstSeenAt > 0
        ? (db
            .prepare(
              `
              SELECT tweet_id, seen_count, first_seen_at, last_seen_at, clicked
              FROM feed_impressions
              WHERE user_id = ? AND first_seen_at <= ?
              ORDER BY last_seen_at DESC
              LIMIT 1600
            `
            )
            .all(userId, maxFirstSeenAt) as {
            tweet_id: string;
            seen_count: number;
            first_seen_at: number;
            last_seen_at: number;
            clicked: number;
          }[])
        : (db
            .prepare(
              `
              SELECT tweet_id, seen_count, first_seen_at, last_seen_at, clicked
              FROM feed_impressions
              WHERE user_id = ?
              ORDER BY last_seen_at DESC
              LIMIT 1600
            `
            )
            .all(userId) as {
            tweet_id: string;
            seen_count: number;
            first_seen_at: number;
            last_seen_at: number;
            clicked: number;
          }[]);

    for (const r of rows) {
      map.set(r.tweet_id, {
        seenCount: r.seen_count || 1,
        firstSeenAt: r.first_seen_at,
        lastSeenAt: r.last_seen_at,
        clicked: r.clicked === 1
      });
    }
  } catch {
    // 表尚未初始化时安全降级为空字典
  }

  return map;
}

export interface UserInterestProfile {
  authorWeights: Map<string, number>;
  channelWeights: Map<string, number>;
}

/**
 * 提取用户近期正向兴趣画像（点赞/收藏/转发过的作者与频道偏好）
 */
export function getUserInterestProfile(userId: string): UserInterestProfile {
  const authorWeights = new Map<string, number>();
  const channelWeights = new Map<string, number>();
  if (!userId) return { authorWeights, channelWeights };

  try {
    const db = getDb();
    const rows = db
      .prepare(
        `
        SELECT i.type, t.author_id, t.channel, t.is_anonymous
        FROM interactions i
        JOIN tweets t ON t.id = i.tweet_id
        WHERE i.user_id = ? AND i.type IN ('LIKE', 'BOOKMARK', 'REPOST')
        ORDER BY i.created_at DESC
        LIMIT 80
      `
      )
      .all(userId) as {
      type: string;
      author_id: string;
      channel?: string;
      is_anonymous?: number;
    }[];

    for (const r of rows) {
      const w = r.type === 'BOOKMARK' ? 1.5 : r.type === 'REPOST' ? 1.6 : 1.0;
      if (r.author_id && r.author_id !== userId && r.is_anonymous !== 1) {
        authorWeights.set(r.author_id, Math.min(4.0, (authorWeights.get(r.author_id) || 0) + w));
      }
      if (r.channel && r.channel !== 'recommend') {
        channelWeights.set(r.channel, Math.min(4.0, (channelWeights.get(r.channel) || 0) + w * 0.5));
      }
    }
  } catch {
    // 忽略画像提取异常
  }

  return { authorWeights, channelWeights };
}
