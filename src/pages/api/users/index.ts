// src/pages/api/users/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser, resolveUserVerification } from '@server/auth';
import { getDb } from '@server/db';
import { ensureAiBotAccounts, JW_BOT_UID, YHF_BOT_UID } from '@server/seed';
import {
  isYhfBotHidden,
  buildExcludeYhfUserSql
} from '@server/yhfFilter';
import { enforceAntiScraper, getClientIp } from '@server/rateLimit';
import type { UserEntity } from '@server/types/db';

const MAX_QUERY_LENGTH = 40;
const MAX_RESULTS_LIMIT = 20;
const USER_SEARCH_WINDOW_MS = 60_000;
const USER_SEARCH_AUTH_MAX_PER_MIN = 30;
const USER_SEARCH_ANON_MAX_PER_MIN = 18;
const MAX_SEARCH_BUCKET_ENTRIES = 4096;

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;
const HAS_CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const JUNK_PUNCT_WILDCARD_RE = /[%_*?\\/\s.,;:!~`'"^$()[\]{}|<>+=-]/g;

const USER_SEARCH_SELECT_COLS = `
  u.uid,
  u.account,
  u.nickname,
  u.bio,
  u.avatar_url,
  u.banner_url,
  u.grade,
  u.class_name,
  u.verified,
  u.verified_type,
  u.is_admin,
  u.followers_count,
  u.following_count,
  u.created_at
`;

type SearchBucketStore = Map<string, number[]>;

function getBoundedSearchBuckets(): SearchBucketStore {
  const g = globalThis as unknown as { __xcampusUserSearchBuckets?: SearchBucketStore };
  if (!g.__xcampusUserSearchBuckets) {
    g.__xcampusUserSearchBuckets = new Map<string, number[]>();
  }
  return g.__xcampusUserSearchBuckets;
}

function consumeBoundedSearchRate(
  bucketKey: string,
  maxPerWindow: number,
  windowMs = USER_SEARCH_WINDOW_MS,
  now = Date.now()
): { allowed: boolean; retryAfterSeconds: number } {
  const store = getBoundedSearchBuckets();
  const cutoff = now - windowMs;

  if (store.size >= MAX_SEARCH_BUCKET_ENTRIES) {
    for (const [k, stamps] of store.entries()) {
      const fresh = stamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        store.delete(k);
      } else {
        store.set(k, fresh);
      }
    }
    while (store.size >= MAX_SEARCH_BUCKET_ENTRIES) {
      const oldestKey = store.keys().next().value;
      if (oldestKey === undefined) break;
      store.delete(oldestKey);
    }
  }

  const prev = store.get(bucketKey) || [];
  const active = prev.filter((ts) => ts > cutoff);
  if (active.length >= maxPerWindow) {
    store.set(bucketKey, active);
    const oldest = active[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  active.push(now);
  // 刷新插入顺序以近似 LRU 淘汰
  store.delete(bucketKey);
  store.set(bucketKey, active);
  return { allowed: true, retryAfterSeconds: 0 };
}

function escapeSqlLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  if (
    !enforceAntiScraper(req, res, {
      category: 'search',
      bucketKey: 'users_search',
      maxPerMinute: 40
    })
  ) {
    return;
  }

  try {
    const rawQInput = typeof req.query.q === 'string' ? req.query.q : '';
    const sanitizedRawQ = rawQInput.replace(CONTROL_CHARS_RE, '').trim();

    if (sanitizedRawQ.length > MAX_QUERY_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `搜索关键词不能超过 ${MAX_QUERY_LENGTH} 个字符`,
        code: 'QUERY_TOO_LONG',
        users: []
      });
    }

    const session = getAuthenticatedUser(req);
    const currentUid = session?.uid || '';
    const clientIp = getClientIp(req);

    // 有界每用户 / 未登录每 IP 滑动窗口读限流（防止跨代理单账号或高并发 CC 压垮 SQLite）
    const actorRate = currentUid
      ? consumeBoundedSearchRate(`uid:${currentUid}`, USER_SEARCH_AUTH_MAX_PER_MIN)
      : consumeBoundedSearchRate(`ip:${clientIp}`, USER_SEARCH_ANON_MAX_PER_MIN);
    if (!actorRate.allowed) {
      res.setHeader('Retry-After', String(actorRate.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: `搜索用户过于频繁，请 ${actorRate.retryAfterSeconds} 秒后再试`,
        code: 'RATE_LIMITED',
        retryAfterSeconds: actorRate.retryAfterSeconds,
        users: []
      });
    }

    const cleanQ = sanitizedRawQ.replace(/^[@#]+/, '').trim();
    const isMention = req.query.mention === '1';
    const limit = Math.min(Math.max(parseInt(req.query.limit as string, 10) || 15, 1), MAX_RESULTS_LIMIT);

    // 拦截纯通配符/符号垃圾查询（如 %%% / ___ / @@@）及非提及单字符 ASCII 泛扫，零 DB 扫描直接返回空集
    if (sanitizedRawQ.length > 0) {
      if (!cleanQ) {
        return res.status(200).json({ success: true, users: [] });
      }
      const meaningful = cleanQ.replace(JUNK_PUNCT_WILDCARD_RE, '');
      if (meaningful.length === 0) {
        return res.status(200).json({ success: true, users: [] });
      }
      if (!isMention && cleanQ.length < 2 && !HAS_CJK_RE.test(cleanQ)) {
        return res.status(200).json({ success: true, users: [] });
      }
    }

    const db = getDb();
    ensureAiBotAccounts(db);

    const yhfHidden = isYhfBotHidden();
    const yhfFilterU = buildExcludeYhfUserSql('u');

    const followingSet = new Set<string>();
    const followerSet = new Set<string>();
    if (currentUid) {
      const followRows = db
        .prepare('SELECT following_id FROM follows WHERE follower_id = ?')
        .all(currentUid) as { following_id: string }[];
      for (const r of followRows) {
        if (yhfHidden && r.following_id === YHF_BOT_UID) continue;
        followingSet.add(r.following_id);
      }

      const fanRows = db
        .prepare('SELECT follower_id FROM follows WHERE following_id = ?')
        .all(currentUid) as { follower_id: string }[];
      for (const r of fanRows) {
        if (yhfHidden && r.follower_id === YHF_BOT_UID) continue;
        followerSet.add(r.follower_id);
      }
    }

    let rows: UserEntity[] = [];

    if (!cleanQ) {
      if (isMention && currentUid) {
        // @ 提及空查询：置顶校园 AI 助手 @jw，其次优先展示互相关注、已关注与粉丝同学
        rows = db
          .prepare(
            `SELECT ${USER_SEARCH_SELECT_COLS} FROM users u
             WHERE u.is_banned = 0 AND u.uid != @currentUid AND ${yhfFilterU}
             ORDER BY
               CASE
                 WHEN u.uid = '${JW_BOT_UID}' OR LOWER(u.account) = 'jw' THEN -2
                 ${yhfHidden ? '' : `WHEN u.uid = '${YHF_BOT_UID}' OR LOWER(u.account) = 'yhf' THEN -1`}
                 WHEN EXISTS (SELECT 1 FROM follows f1 WHERE f1.follower_id = @currentUid AND f1.following_id = u.uid)
                  AND EXISTS (SELECT 1 FROM follows f2 WHERE f2.follower_id = u.uid AND f2.following_id = @currentUid) THEN 0
                 WHEN EXISTS (SELECT 1 FROM follows f1 WHERE f1.follower_id = @currentUid AND f1.following_id = u.uid) THEN 1
                 WHEN EXISTS (SELECT 1 FROM follows f2 WHERE f2.follower_id = u.uid AND f2.following_id = @currentUid) THEN 2
                 ELSE 3
               END ASC,
               u.followers_count DESC,
               u.created_at DESC
             LIMIT @limit`
          )
          .all({ currentUid, limit }) as UserEntity[];
      }

      if (rows.length === 0) {
        rows = db
          .prepare(
            `SELECT ${USER_SEARCH_SELECT_COLS} FROM users u
             WHERE u.is_banned = 0 AND ${yhfFilterU}
             ORDER BY CASE
                        WHEN u.uid = '${JW_BOT_UID}' OR LOWER(u.account) = 'jw' THEN 0
                        ${yhfHidden ? '' : `WHEN u.uid = '${YHF_BOT_UID}' OR LOWER(u.account) = 'yhf' THEN 1`}
                        ELSE 2
                      END ASC,
                      u.followers_count DESC, u.created_at DESC
             LIMIT ?`
          )
          .all(limit) as UserEntity[];
      }
    } else {
      const escapedQ = escapeSqlLikePattern(cleanQ);
      const likePattern = `%${escapedQ}%`;
      const prefixPattern = `${escapedQ}%`;
      const isExactUid = /^\d{8}$/.test(cleanQ);
      const isAllDigits = /^\d+$/.test(cleanQ);
      const hasFollowings = Boolean(currentUid && followingSet.size > 0);

      let whereMatchSql: string;
      if (isExactUid) {
        // 8 位纯数字直走索引查找，避免全表扫描
        whereMatchSql = `(
          u.uid = @exact
          OR u.account = @exact
          OR u.account LIKE @prefixPattern ESCAPE '\\' COLLATE NOCASE
        )`;
      } else if (isMention && cleanQ.length === 1 && !HAS_CJK_RE.test(cleanQ)) {
        // @ 单字母补全（如 @j -> @jw）仅做前缀匹配
        whereMatchSql = `(
          u.account LIKE @prefixPattern ESCAPE '\\' COLLATE NOCASE
          OR u.nickname LIKE @prefixPattern ESCAPE '\\' COLLATE NOCASE
        )`;
      } else if (isMention) {
        // @ 提及仅检索身份字段（account / nickname），不扫描 bio / grade / class_name
        whereMatchSql = `(
          u.account LIKE @likePattern ESCAPE '\\' COLLATE NOCASE
          OR u.nickname LIKE @likePattern ESCAPE '\\' COLLATE NOCASE
          ${isAllDigits ? 'OR u.uid = @exact' : ''}
        )`;
      } else if (isAllDigits) {
        // 纯数字检索（如学号前缀/年级/班级编号）不扫描 bio 与 uid 中间子串
        whereMatchSql = `(
          u.uid = @exact
          OR u.account LIKE @prefixPattern ESCAPE '\\' COLLATE NOCASE
          OR u.nickname LIKE @likePattern ESCAPE '\\' COLLATE NOCASE
          OR u.grade LIKE @prefixPattern ESCAPE '\\'
          OR u.class_name LIKE @likePattern ESCAPE '\\' COLLATE NOCASE
        )`;
      } else if (cleanQ.length === 1) {
        // 单汉字搜索（如姓氏）仅匹配 nickname / account，避免扫描 6 列
        whereMatchSql = `(
          u.nickname LIKE @likePattern ESCAPE '\\' COLLATE NOCASE
          OR u.account LIKE @likePattern ESCAPE '\\' COLLATE NOCASE
        )`;
      } else {
        // 常规关键词搜索：仅匹配核心 4 列（nickname / account / grade / class_name），移除高成本 bio 与 uid 子串全表扫描
        whereMatchSql = `(
          u.nickname LIKE @likePattern ESCAPE '\\' COLLATE NOCASE
          OR u.account LIKE @likePattern ESCAPE '\\' COLLATE NOCASE
          OR u.grade LIKE @likePattern ESCAPE '\\' COLLATE NOCASE
          OR u.class_name LIKE @likePattern ESCAPE '\\' COLLATE NOCASE
        )`;
      }

      const orderFollowBoostSql = hasFollowings
        ? `WHEN EXISTS (
             SELECT 1 FROM follows f1 WHERE f1.follower_id = @currentUid AND f1.following_id = u.uid
           ) AND (u.nickname LIKE @prefixPattern ESCAPE '\\' COLLATE NOCASE OR u.account LIKE @prefixPattern ESCAPE '\\' COLLATE NOCASE) THEN 1
           WHEN u.nickname LIKE @prefixPattern ESCAPE '\\' COLLATE NOCASE OR u.account LIKE @prefixPattern ESCAPE '\\' COLLATE NOCASE THEN 2
           WHEN EXISTS (
             SELECT 1 FROM follows f1 WHERE f1.follower_id = @currentUid AND f1.following_id = u.uid
           ) THEN 3`
        : `WHEN u.nickname LIKE @prefixPattern ESCAPE '\\' COLLATE NOCASE OR u.account LIKE @prefixPattern ESCAPE '\\' COLLATE NOCASE THEN 1`;

      rows = db
        .prepare(
          `SELECT ${USER_SEARCH_SELECT_COLS} FROM users u
           WHERE u.is_banned = 0
             AND ${yhfFilterU}
             AND ${whereMatchSql}
           ORDER BY
             CASE
               WHEN u.nickname = @exact OR u.account = @exact OR u.uid = @exact THEN 0
               ${orderFollowBoostSql}
               ELSE 4
             END ASC,
             u.followers_count DESC,
             u.created_at DESC
           LIMIT @limit`
        )
        .all({
          likePattern,
          prefixPattern,
          exact: cleanQ,
          currentUid,
          limit
        }) as UserEntity[];
    }

    const checkYhfFanStmt = yhfHidden
      ? db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ? LIMIT 1')
      : null;
    const checkYhfOutStmt = yhfHidden
      ? db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ? LIMIT 1')
      : null;

    const users = rows.map((u) => {
      const isFollowing = followingSet.has(u.uid);
      const followsMe = followerSet.has(u.uid);
      const yhfFanDelta = checkYhfFanStmt && checkYhfFanStmt.get(YHF_BOT_UID, u.uid) ? 1 : 0;
      const yhfOutDelta = checkYhfOutStmt && checkYhfOutStmt.get(u.uid, YHF_BOT_UID) ? 1 : 0;
      return {
        id: u.uid,
        uid: u.uid,
        name: u.nickname,
        nickname: u.nickname,
        username: u.account,
        account: u.account,
        bio: u.bio || '',
        avatarUrl: u.avatar_url || '/assets/avatars/default.png',
        photoURL: u.avatar_url || '/assets/avatars/default.png',
        avatar: u.avatar_url || '/assets/avatars/default.png',
        coverPhotoURL: u.banner_url || null,
        grade: u.grade || '',
        className: u.class_name || '',
        verified: resolveUserVerification(u).verified,
        verifiedType: resolveUserVerification(u).verifiedType,
        followersCount: Math.max(0, (u.followers_count ?? 0) - yhfFanDelta),
        followingCount: Math.max(0, (u.following_count ?? 0) - yhfOutDelta),
        isFollowing,
        followsMe,
        isMutual: isFollowing && followsMe,
        followers: [],
        following: []
      };
    });

    return res.status(200).json({
      success: true,
      users
    });
  } catch (error) {
    console.error('User search error:', error);
    return res.status(500).json({
      success: false,
      error: '搜索用户失败',
      code: 'INTERNAL_SERVER_ERROR'
    });
  }
}
