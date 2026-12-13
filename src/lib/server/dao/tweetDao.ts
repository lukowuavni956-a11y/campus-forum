// src/lib/server/dao/tweetDao.ts
import crypto from 'crypto';
import { getDb, runTransaction } from '../db';
import type { TweetEntity, CreateTweetDTO, SanitizedTweetDTO, UserEntity } from '../types/db';
import { findUserByUid, resolveUserVerification } from './userDao';
import { findActiveBanForIp, findActiveBanForDevice, isLoopbackIp, normalizeIp } from '../ipBan';
import { normalizeSpkiBase64 } from '../e2eeAutoVault';
import { computeFingerprint } from './messageDao';
import {
  YHF_BOT_UID,
  isYhfBotHidden,
  isYhfIdentifier,
  buildExcludeYhfTweetSql,
  isTweetHiddenForYhf,
  isTweetIdHiddenForYhf
} from '../yhfFilter';

/**
 * 生成轻量全局帖子 ID
 */
export function generateTweetId(): string {
  return `tw_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * 创建帖子（支持主贴、回复贴、引用转发、匿名发帖与局部可见范围）
 */
export function createTweet(dto: CreateTweetDTO): TweetEntity {
  const id = dto.id || generateTweetId();
  const now = Date.now();
  const isAnon = dto.isAnonymous ? 1 : 0;
  const imagesJson = JSON.stringify(dto.images || []);
  const validChannels = ['recommend', 'campus_news', 'make_friends', 'confession_wall'];
  const channel = dto.channel && validChannels.includes(dto.channel) ? dto.channel : 'recommend';
  const visibility = dto.visibility || 'public';
  const allowedUidsJson = JSON.stringify(Array.isArray(dto.allowedUids) ? dto.allowedUids : []);
  const cleanAuthorIp =
    dto.authorIp && !isLoopbackIp(dto.authorIp) ? normalizeIp(dto.authorIp) : null;
  const cleanAuthorDid = dto.authorDeviceId ? String(dto.authorDeviceId).trim().toLowerCase() : null;
  const cleanAuthorHw = dto.authorHwFp ? String(dto.authorHwFp).trim().toLowerCase() : null;

  // 自动从正文中提取 #话题# 或 #话题 标签
  const extractedTags = new Set<string>(dto.tags || []);
  if (dto.text) {
    const hashMatches = dto.text.match(/#([^\s#]{1,24})#?/g);
    if (hashMatches) {
      for (const m of hashMatches) {
        const clean = m.replace(/^#+|#+$/g, '').trim();
        if (clean) extractedTags.add(clean);
      }
    }
  }
  const tagsJson = JSON.stringify(Array.from(extractedTags));

  return runTransaction((dbInstance) => {
    let anonPubKey = dto.anonPublicKey ? normalizeSpkiBase64(dto.anonPublicKey) || null : null;
    if (isAnon && anonPubKey) {
      const u = dbInstance
        .prepare('SELECT public_key FROM users WHERE uid = ?')
        .get(dto.authorId) as { public_key: string } | undefined;
      const realNorm = normalizeSpkiBase64(u?.public_key || '');
      if (realNorm && anonPubKey === realNorm) {
        anonPubKey = null;
      }
    }
    if (!isAnon) {
      anonPubKey = null;
    }

    // 1. 插入帖子主记录
    const stmt = dbInstance.prepare(`
      INSERT INTO tweets (
        id, author_id, author_ip, author_device_id, author_hw_fp, is_anonymous, anon_e2ee_public_key,
        text, images, parent_id, quote_id, tags, channel, visibility, allowed_uids, created_at, updated_at
      ) VALUES (
        @id, @author_id, @author_ip, @author_device_id, @author_hw_fp, @is_anonymous, @anon_e2ee_public_key,
        @text, @images, @parent_id, @quote_id, @tags, @channel, @visibility, @allowed_uids, @created_at, @updated_at
      )
    `);

    stmt.run({
      id,
      author_id: dto.authorId,
      author_ip: cleanAuthorIp,
      author_device_id: cleanAuthorDid,
      author_hw_fp: cleanAuthorHw,
      is_anonymous: isAnon,
      anon_e2ee_public_key: anonPubKey,
      text: dto.text || null,
      images: imagesJson,
      parent_id: dto.parentId || null,
      quote_id: dto.quoteId || null,
      tags: tagsJson,
      channel,
      visibility,
      allowed_uids: allowedUidsJson,
      created_at: now,
      updated_at: now
    });

    // 2. 递增用户发帖数
    dbInstance.prepare('UPDATE users SET tweets_count = tweets_count + 1 WHERE uid = ?').run(dto.authorId);

    // 3. 若为回复帖子（含二次回复/楼中楼），递归递增父链上的 reply_count（最多向上追溯 50 层）
    if (dto.parentId) {
      let currParentId: string | null = dto.parentId;
      let hops = 0;
      const visited = new Set<string>();
      while (currParentId && hops < 50 && !visited.has(currParentId)) {
        visited.add(currParentId);
        dbInstance
          .prepare('UPDATE tweets SET reply_count = reply_count + 1 WHERE id = ?')
          .run(currParentId);
        const parentRow = dbInstance
          .prepare('SELECT parent_id FROM tweets WHERE id = ? LIMIT 1')
          .get(currParentId) as { parent_id: string | null } | undefined;
        currParentId = parentRow?.parent_id || null;
        hops++;
      }
    }

    // 4. 若为引用转发，递增原贴 repost_count
    if (dto.quoteId) {
      dbInstance.prepare('UPDATE tweets SET repost_count = repost_count + 1 WHERE id = ?').run(dto.quoteId);
    }

    // 5. 若包含公开话题标签，同步更新 trends 热门表
    if (visibility === 'public' && extractedTags.size > 0) {
      for (const tag of Array.from(extractedTags)) {
        const topicName = `#${tag}#`;
        dbInstance.prepare(`
          INSERT INTO trends (name, category, tweet_count, score, updated_at)
          VALUES (?, '校园热议', 1, 10.0, ?)
          ON CONFLICT(name) DO UPDATE SET
            tweet_count = tweet_count + 1,
            score = score + 5.0,
            updated_at = excluded.updated_at
        `).run(topicName, now);
      }
    }

    // 6. 返回新创建的帖子实体
    return getTweetById(id)!;
  });
}

/**
 * 校验当前访问者是否有权查看该局部可见帖子
 */
export function canViewerSeeTweet(
  tweet: TweetEntity,
  author: UserEntity | null,
  viewer: UserEntity | null,
  viewerFollowsAuthor?: boolean
): boolean {
  const vis = tweet.visibility || 'public';
  if (vis === 'public') return true;

  // 作者本人或超级管理员始终可见
  if (
    viewer &&
    (viewer.uid === tweet.author_id ||
      viewer.is_admin === 1 ||
      viewer.account?.toLowerCase() === 'admin' ||
      viewer.uid === '10000001')
  ) {
    return true;
  }

  // 子管理员仅对管理端强制锁定（visibility_locked = 1）的帖子可见，便于复核或恢复，严禁窥探普通用户自行设置的私密内容
  if (
    viewer &&
    viewer.is_sub_admin === 1 &&
    viewer.is_banned !== 1 &&
    tweet.visibility_locked === 1
  ) {
    return true;
  }

  // 未登录访客不可见任何非公开帖子
  if (!viewer) return false;

  if (vis === 'self') {
    return false;
  }

  if (vis === 'same_grade') {
    return Boolean(author?.grade && viewer.grade && author.grade === viewer.grade);
  }

  if (vis === 'same_class') {
    return Boolean(author?.class_name && viewer.class_name && author.class_name === viewer.class_name);
  }

  if (vis === 'followers') {
    if (typeof viewerFollowsAuthor === 'boolean') {
      return viewerFollowsAuthor;
    }
    const db = getDb();
    const row = db
      .prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ? LIMIT 1')
      .get(viewer.uid, tweet.author_id);
    return Boolean(row);
  }

  if (vis === 'custom') {
    try {
      const allowed: string[] = JSON.parse(tweet.allowed_uids || '[]');
      return Array.isArray(allowed) && allowed.includes(viewer.uid);
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * 校验当前访问者是否有权查看该帖子及其完整父级祖先链（防止非公开/锁定主帖下的公开回复泄露）
 */
export function canViewerSeeTweetChain(
  tweet: TweetEntity,
  author: UserEntity | null,
  viewer: UserEntity | null,
  options?: {
    viewerFollowsAuthor?: boolean;
    checkQuote?: boolean;
  }
): boolean {
  if (!canViewerSeeTweet(tweet, author, viewer, options?.viewerFollowsAuthor)) {
    return false;
  }

  if (tweet.parent_id) {
    const visited = new Set<string>([tweet.id]);
    let currParentId: string | null = tweet.parent_id;
    let hops = 0;
    while (currParentId && hops < 50 && !visited.has(currParentId)) {
      visited.add(currParentId);
      const anc = getTweetById(currParentId);
      if (!anc) {
        return false;
      }
      const ancAuthor = findUserByUid(anc.author_id);
      if (!canViewerSeeTweet(anc, ancAuthor, viewer)) {
        return false;
      }
      currParentId = anc.parent_id || null;
      hops++;
    }
  }

  if (options?.checkQuote && tweet.quote_id) {
    const quoted = getTweetById(tweet.quote_id);
    if (!quoted) {
      return false;
    }
    const quotedAuthor = findUserByUid(quoted.author_id);
    if (!canViewerSeeTweetChain(quoted, quotedAuthor, viewer, { checkQuote: false })) {
      return false;
    }
  }

  return true;
}

/**
 * 根据父帖及祖先链可见性收敛新评论/回复的落库可见范围，禁止对非公开主帖生成宽松的 'public' 评论
 */
export function resolveReplyVisibilityFromParent(
  parentTweet: TweetEntity,
  replierUid: string,
  requestedVisibility?: string,
  requestedAllowedUids?: string[]
): { visibility: string; allowedUids: string[] } {
  const validVisibilities = ['public', 'followers', 'same_grade', 'same_class', 'custom', 'self'];
  const safeReqVis =
    requestedVisibility && validVisibilities.includes(requestedVisibility)
      ? requestedVisibility
      : 'public';
  const safeReqAllowed = Array.isArray(requestedAllowedUids)
    ? requestedAllowedUids.map(String).filter(Boolean)
    : [];

  // 收集当前父帖及其完整祖先链
  const chain: TweetEntity[] = [parentTweet];
  const visited = new Set<string>([parentTweet.id]);
  let currParentId: string | null = parentTweet.parent_id;
  let hops = 0;
  while (currParentId && hops < 50 && !visited.has(currParentId)) {
    visited.add(currParentId);
    const anc = getTweetById(currParentId);
    if (!anc) break;
    chain.push(anc);
    currParentId = anc.parent_id || null;
    hops++;
  }

  // 查找链上最严格的非公开限制节点（优先级: self > custom > same_class/same_grade/followers > 未知枚举）
  let governing: TweetEntity | null = null;
  for (const node of chain) {
    const v = node.visibility || 'public';
    if (v === 'public') continue;
    if (v === 'self') {
      governing = node;
      break;
    }
    if (!governing) {
      governing = node;
    } else if (v === 'custom' && (governing.visibility || 'public') !== 'custom') {
      governing = node;
    }
  }

  if (!governing) {
    return { visibility: safeReqVis, allowedUids: safeReqAllowed };
  }

  if (safeReqVis === 'self') {
    return { visibility: 'self', allowedUids: [] };
  }

  const govVis = governing.visibility || 'public';
  if (govVis === 'self') {
    if (replierUid && replierUid === governing.author_id) {
      return { visibility: 'self', allowedUids: [] };
    }
    return {
      visibility: 'custom',
      allowedUids: Array.from(new Set([governing.author_id, replierUid].filter(Boolean)))
    };
  }

  if (govVis === 'custom') {
    let baseAllowed: string[] = [];
    try {
      const parsed = JSON.parse(governing.allowed_uids || '[]');
      if (Array.isArray(parsed)) {
        baseAllowed = parsed.map(String).filter(Boolean);
      }
    } catch {
      baseAllowed = [];
    }
    return {
      visibility: 'custom',
      allowedUids: Array.from(
        new Set([governing.author_id, replierUid, ...baseAllowed].filter(Boolean))
      )
    };
  }

  if (govVis === 'followers' || govVis === 'same_grade' || govVis === 'same_class') {
    return { visibility: govVis, allowedUids: [] };
  }

  // 未知枚举兜底收敛为最严格仅自己可见
  return { visibility: 'self', allowedUids: [] };
}

/**
 * 按 ID 获取单条帖子原始实体
 */
export function getTweetById(id: string): TweetEntity | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM tweets WHERE id = ? LIMIT 1').get(id);
  return (row as TweetEntity) || null;
}

/**
 * 获取时间线帖子列表（游标分页 + 关键词搜索）
 */
export function listTimelineTweets(options: {
  cursor?: number;
  limit?: number;
  authorId?: string;
  viewerUid?: string;
  channel?: string;
  followingUids?: string[];
  onlyTopLevel?: boolean;
  excludeAnonymous?: boolean;
  searchQuery?: string;
}): TweetEntity[] {
  const db = getDb();
  const limit = Math.min(options.limit || 50, 2000);
  const conditions: string[] = [];
  const params: Record<string, unknown> = { limit };

  if (isYhfBotHidden()) {
    conditions.push(buildExcludeYhfTweetSql('tweets'));
  }

  if (options.cursor) {
    conditions.push('created_at < @cursor');
    params.cursor = options.cursor;
  }

  if (options.onlyTopLevel) {
    conditions.push('parent_id IS NULL');
  }

  if (options.channel && options.channel !== 'recommend') {
    conditions.push('channel = @channel');
    params.channel = options.channel;
  }

  if (options.authorId) {
    conditions.push('author_id = @authorId');
    params.authorId = options.authorId;
  }

  const forceExcludeAnonymous = Boolean(
    options.excludeAnonymous ||
      (options.authorId && options.authorId !== options.viewerUid) ||
      options.followingUids !== undefined
  );
  if (forceExcludeAnonymous) {
    conditions.push('is_anonymous = 0');
  }

  if (options.searchQuery && options.searchQuery.trim()) {
    const cleanQ = options.searchQuery.trim().replace(/^[@#]+|#+$/g, '').trim();
    if (cleanQ) {
      conditions.push(`(
        text LIKE @searchLike
        OR tags LIKE @searchLike
        OR (
          is_anonymous = 0
          AND author_id IN (
            SELECT uid FROM users
            WHERE nickname LIKE @searchLike
               OR account LIKE @searchLike
               OR uid LIKE @searchLike
               OR class_name LIKE @searchLike
               OR grade LIKE @searchLike
          )
        )
      )`);
      params.searchLike = `%${cleanQ}%`;
    }
  }

  if (options.followingUids !== undefined) {
    if (options.followingUids.length === 0) {
      // 关注列表为空，直接返回空数组
      return [];
    }
    const placeholders = options.followingUids.map((_, i) => `@f_${i}`).join(', ');
    conditions.push(`author_id IN (${placeholders})`);
    options.followingUids.forEach((uid, i) => {
      params[`f_${i}`] = uid;
    });
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sql = `SELECT * FROM tweets ${whereClause} ORDER BY created_at DESC LIMIT @limit`;

  return db.prepare(sql).all(params) as TweetEntity[];
}

/**
 * 获取帖子回复列表
 */
export function listReplies(parentId: string, cursor?: number, limit = 20): TweetEntity[] {
  const db = getDb();
  const params: Record<string, unknown> = { parentId, limit };
  let cursorClause = '';

  if (cursor) {
    cursorClause = 'AND created_at < @cursor';
    params.cursor = cursor;
  }

  const yhfClause = isYhfBotHidden() ? `AND ${buildExcludeYhfTweetSql('tweets')}` : '';

  const sql = `
    SELECT * FROM tweets 
    WHERE parent_id = @parentId ${cursorClause} ${yhfClause}
    ORDER BY created_at ASC 
    LIMIT @limit
  `;

  return db.prepare(sql).all(params) as TweetEntity[];
}

/**
 * 批量递归查询一组一级评论下的所有二次/多次子回复（楼中楼）
 */
export function listSubRepliesForComments(
  commentIds: string[]
): (TweetEntity & { root_comment_id: string })[] {
  if (!Array.isArray(commentIds) || commentIds.length === 0) return [];
  const db = getDb();
  const placeholders = commentIds.map(() => '?').join(', ');
  const yhfHidden = isYhfBotHidden();
  const yhfBaseFilter = yhfHidden ? `AND ${buildExcludeYhfTweetSql('t')}` : '';
  const yhfChildFilter = yhfHidden ? `AND ${buildExcludeYhfTweetSql('c')}` : '';
  const sql = `
    WITH RECURSIVE sub_tree AS (
      SELECT t.*, t.parent_id AS root_comment_id, 1 AS depth
      FROM tweets t
      WHERE t.parent_id IN (${placeholders}) ${yhfBaseFilter}
      UNION ALL
      SELECT c.*, st.root_comment_id, st.depth + 1
      FROM tweets c
      INNER JOIN sub_tree st ON c.parent_id = st.id
      WHERE st.depth < 50 ${yhfChildFilter}
    )
    SELECT * FROM sub_tree
    ORDER BY created_at ASC
  `;
  const rows = db.prepare(sql).all(...commentIds) as (TweetEntity & { root_comment_id: string })[];
  return yhfHidden ? rows.filter((r) => !isTweetHiddenForYhf(r, db)) : rows;
}

/**
 * 生产级级联删帖删评事务闭环
 * 1. 递归级联清除所有子孙评论及其互动，并同步扣减各子评论作者发帖数
 * 2. 清除目标帖子的所有互动 (LIKE, REPOST, BOOKMARK, VIEW)
 * 3. 原子扣减当前帖子作者发帖数 (防下溢)
 * 4. 若为回复评论，递归原子同步扣减父链上各帖子的 reply_count
 * 5. 若为引用转发，原子同步扣减原帖 repost_count
 * 6. 物理删除帖子记录
 */
export function atomicCascadeDeleteTweet(
  tweetId: string,
  requesterUid?: string,
  isAdmin = false
): { success: boolean; errorCode?: string; errorMessage?: string } {
  return runTransaction((db) => {
    const tweet = db.prepare('SELECT * FROM tweets WHERE id = ? LIMIT 1').get(tweetId) as TweetEntity | undefined;
    if (!tweet) {
      return { success: false, errorCode: 'POST_NOT_FOUND', errorMessage: '帖子不存在或已被删除' };
    }

    // 权限校验：非管理员只能删除本人内容
    if (!isAdmin && requesterUid && tweet.author_id !== requesterUid) {
      return { success: false, errorCode: 'FORBIDDEN', errorMessage: '无权删除他人帖子或评论' };
    }

    // 1. 递归获取其所有子孙评论（含二次/多次回复），维护各子评论作者的 tweets_count
    const descendants = db
      .prepare(`
        WITH RECURSIVE desc_tree AS (
          SELECT id, author_id, 1 AS depth FROM tweets WHERE parent_id = ?
          UNION ALL
          SELECT t.id, t.author_id, dt.depth + 1
          FROM tweets t
          INNER JOIN desc_tree dt ON t.parent_id = dt.id
          WHERE dt.depth < 50
        )
        SELECT id, author_id FROM desc_tree
      `)
      .all(tweetId) as { id: string; author_id: string }[];

    for (const child of descendants) {
      db.prepare('UPDATE users SET tweets_count = MAX(0, tweets_count - 1) WHERE uid = ?').run(child.author_id);
      db.prepare('DELETE FROM interactions WHERE tweet_id = ?').run(child.id);
      db.prepare('DELETE FROM tweets WHERE id = ?').run(child.id);
    }

    // 2. 清除当前帖子本体的所有互动记录 (LIKE, REPOST, BOOKMARK, VIEW)
    db.prepare('DELETE FROM interactions WHERE tweet_id = ?').run(tweetId);

    // 3. 原子扣减当前帖子作者发帖数 (防下溢)
    db.prepare('UPDATE users SET tweets_count = MAX(0, tweets_count - 1) WHERE uid = ?').run(tweet.author_id);

    // 4. 若当前帖子属于回复评论，递归向上扣减父链上各帖子的 reply_count
    const totalRemovedReplies = 1 + descendants.length;
    if (tweet.parent_id) {
      let currParentId: string | null = tweet.parent_id;
      let hops = 0;
      const visited = new Set<string>();
      while (currParentId && hops < 50 && !visited.has(currParentId)) {
        visited.add(currParentId);
        const parentRow = db
          .prepare('SELECT parent_id FROM tweets WHERE id = ? LIMIT 1')
          .get(currParentId) as { parent_id: string | null } | undefined;
        db.prepare('UPDATE tweets SET reply_count = MAX(0, reply_count - ?) WHERE id = ?').run(
          totalRemovedReplies,
          currParentId
        );
        currParentId = parentRow?.parent_id || null;
        hops++;
      }
    }

    // 5. 若当前帖子属于引用转发，原子同步扣减原帖 repost_count
    if (tweet.quote_id) {
      db.prepare('UPDATE tweets SET repost_count = MAX(0, repost_count - 1) WHERE id = ?').run(tweet.quote_id);
    }

    // 6. 物理删除当前帖子本体
    const result = db.prepare('DELETE FROM tweets WHERE id = ?').run(tweetId);
    if (result.changes === 0) {
      return { success: false, errorCode: 'DELETE_FAILED', errorMessage: '数据库物理删除执行失败' };
    }

    return { success: true };
  });
}

/**
 * 删除帖子（级联扣减父贴与用户计数）
 */
export function deleteTweet(id: string, requesterUid: string): boolean {
  return atomicCascadeDeleteTweet(id, requesterUid, false).success;
}

/**
 * 帖子安全脱敏过滤器（Anonymous Mode 核心保护）
 * 1. 匿名帖子：物理剥离真实 author_id/account/nickname/avatar，注入虚拟匿名展示身份；
 * 2. 端到端加密公钥保留：下发有效 recipientPublicKey，支持直接发起匿名 E2EE 聊天；
 * 3. 互动状态注入：绑定当前访问用户的点赞/转发/收藏状态。
 */
export function maskTweetToDTO(
  tweet: TweetEntity,
  author: UserEntity | null,
  interactions = { liked: false, reposted: false, bookmarked: false },
  locale: 'zh' | 'en' = 'zh',
  rankScore?: number,
  viewerUid?: string,
  parentAuthorMap?: Map<string, { is_anonymous?: number; account?: string; nickname?: string }>
): SanitizedTweetDTO {
  let parsedImages: string[] = [];
  try {
    parsedImages = JSON.parse(tweet.images || '[]');
  } catch {
    parsedImages = [];
  }

  const isOwner = Boolean(viewerUid && viewerUid === tweet.author_id);

  const stats = {
    likes: tweet.like_count,
    reposts: tweet.repost_count,
    replies: tweet.reply_count,
    views: tweet.view_count,
    bookmarks: tweet.bookmark_count
  };

  let parentInfo: { id: string; username: string; name?: string } | null = null;
  if (tweet.parent_id) {
    const yhfHidden = isYhfBotHidden();
    const cachedParent = parentAuthorMap?.get(tweet.parent_id);
    if (cachedParent) {
      if (yhfHidden && (isYhfIdentifier(cachedParent.account) || isTweetIdHiddenForYhf(tweet.parent_id))) {
        parentInfo = null;
      } else {
        parentInfo = {
          id: tweet.parent_id,
          username: cachedParent.is_anonymous === 1 ? 'anonymous' : cachedParent.account || 'user',
          name:
            cachedParent.is_anonymous === 1
              ? '匿名用户'
              : cachedParent.nickname || cachedParent.account || '用户'
        };
      }
    } else {
      try {
        const db = getDb();
        if (yhfHidden && isTweetIdHiddenForYhf(tweet.parent_id, db)) {
          parentInfo = null;
        } else {
          const pRow = db
            .prepare(
              'SELECT t.is_anonymous, t.author_id, u.account, u.nickname FROM tweets t LEFT JOIN users u ON t.author_id = u.uid WHERE t.id = ? LIMIT 1'
            )
            .get(tweet.parent_id) as
            | { is_anonymous?: number; author_id?: string; account?: string; nickname?: string }
            | undefined;
          if (yhfHidden && (pRow?.author_id === YHF_BOT_UID || isYhfIdentifier(pRow?.account))) {
            parentInfo = null;
          } else {
            parentInfo = {
              id: tweet.parent_id,
              username: pRow?.is_anonymous === 1 ? 'anonymous' : pRow?.account || 'user',
              name: pRow?.is_anonymous === 1 ? '匿名用户' : pRow?.nickname || pRow?.account || '用户'
            };
          }
        }
      } catch {
        parentInfo = { id: tweet.parent_id, username: 'user' };
      }
    }
  }

  if (tweet.is_anonymous === 1) {
    const anonNickname = locale === 'zh' ? '匿名用户' : 'Anonymous';
    const liveAuthorPub = normalizeSpkiBase64(author ? author.public_key : '');
    const rawSnapAnonPub = normalizeSpkiBase64(tweet.anon_e2ee_public_key);
    const dedicatedAnonPub =
      rawSnapAnonPub && rawSnapAnonPub !== liveAuthorPub ? rawSnapAnonPub : '';
    const recipientPublicKey = isOwner ? dedicatedAnonPub : '';
    const publicKeyFingerprint =
      isOwner && recipientPublicKey ? computeFingerprint(recipientPublicKey) : '';

    const anonAuthor = {
      id: 'anon',
      uid: 'anon',
      account: 'anonymous',
      name: anonNickname,
      nickname: anonNickname,
      nameZh: '匿名同学',
      username: 'anonymous',
      bio: '',
      avatar: '/assets/avatars/anonymous.png',
      avatarUrl: '/assets/avatars/anonymous.png',
      photoURL: '/assets/avatars/anonymous.png',
      verified: false,
      verifiedType: null,
      following: [] as string[],
      followers: [] as string[],
      followersCount: 0,
      followingCount: 0,
      recipientPublicKey,
      author_public_key: recipientPublicKey,
      authorPublicKey: recipientPublicKey,
      author_public_key_fingerprint: publicKeyFingerprint,
      authorPublicKeyFingerprint: publicKeyFingerprint
    };

    return {
      id: tweet.id,
      text: tweet.text,
      images: parsedImages,
      createdAt: tweet.created_at,
      createdBy: 'anon',
      isAnonymous: true,
      isOwner,
      channel: tweet.channel || 'recommend',
      visibility: tweet.visibility || 'public',
      visibilityLocked: Boolean(tweet.visibility_locked === 1),
      author: anonAuthor,
      user: anonAuthor,
      recipientPublicKey,
      author_public_key: recipientPublicKey,
      authorPublicKey: recipientPublicKey,
      author_public_key_fingerprint: publicKeyFingerprint,
      authorPublicKeyFingerprint: publicKeyFingerprint,
      replyCount: tweet.reply_count,
      repliesCount: tweet.reply_count,
      userReplies: tweet.reply_count,
      repostCount: tweet.repost_count,
      repostsCount: tweet.repost_count,
      userRetweets: interactions.reposted ? ['me'] : [],
      likeCount: tweet.like_count,
      likesCount: tweet.like_count,
      userLikes: interactions.liked ? ['me'] : [],
      viewCount: tweet.view_count,
      viewsCount: tweet.view_count,
      bookmarkCount: tweet.bookmark_count,
      stats,
      userInteractions: interactions,
      parent: parentInfo,
      rankScore,
      trafficMultiplier: tweet.traffic_multiplier != null ? Number(tweet.traffic_multiplier) : 1.0,
      authorIsMuted: isOwner ? Boolean(author?.is_muted === 1) : false,
      authorIsBanned: isOwner ? Boolean(author?.is_banned === 1) : false
    };
  }

  // 实名发布帖子
  const recipientPublicKey = author ? author.public_key : '';
  const publicKeyFingerprint = author ? author.public_key_fingerprint : '';
  const authorVer = resolveUserVerification(author);

  let safeFollowersCount = author?.followers_count ?? 0;
  let safeFollowingCount = author?.following_count ?? 0;
  if (author && isYhfBotHidden() && (safeFollowersCount > 0 || safeFollowingCount > 0)) {
    try {
      const db = getDb();
      if (
        safeFollowersCount > 0 &&
        db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ? LIMIT 1').get(YHF_BOT_UID, author.uid)
      ) {
        safeFollowersCount = Math.max(0, safeFollowersCount - 1);
      }
      if (
        safeFollowingCount > 0 &&
        db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ? LIMIT 1').get(author.uid, YHF_BOT_UID)
      ) {
        safeFollowingCount = Math.max(0, safeFollowingCount - 1);
      }
    } catch {}
  }

  const realAuthor = {
    id: author ? author.uid : 'deleted',
    uid: author ? author.uid : '00000000',
    account: author ? author.account : 'ghost',
    name: author ? author.nickname : 'Unknown User',
    nickname: author ? author.nickname : 'Unknown User',
    nameZh: author ? author.nickname : 'Unknown User',
    username: author ? author.account : 'ghost',
    bio: author?.bio || '',
    avatar: author ? author.avatar_url : '/assets/avatars/default.png',
    avatarUrl: author ? author.avatar_url : '/assets/avatars/default.png',
    photoURL: author ? author.avatar_url : '/assets/avatars/default.png',
    coverPhotoURL: author?.banner_url || null,
    verified: authorVer.verified,
    verifiedType: authorVer.verifiedType,
    following: [] as string[],
    followers: [] as string[],
    followersCount: safeFollowersCount,
    followingCount: safeFollowingCount,
    grade: author?.grade,
    className: author?.class_name,
    recipientPublicKey,
    author_public_key: recipientPublicKey,
    authorPublicKey: recipientPublicKey,
    author_public_key_fingerprint: publicKeyFingerprint,
    authorPublicKeyFingerprint: publicKeyFingerprint
  };

  return {
    id: tweet.id,
    text: tweet.text,
    images: parsedImages,
    createdAt: tweet.created_at,
    createdBy: author ? author.uid : tweet.author_id,
    isAnonymous: false,
    isOwner,
    channel: tweet.channel || 'recommend',
    visibility: tweet.visibility || 'public',
    visibilityLocked: Boolean(tweet.visibility_locked === 1),
    author: realAuthor,
    user: realAuthor,
    recipientPublicKey,
    author_public_key: recipientPublicKey,
    authorPublicKey: recipientPublicKey,
    author_public_key_fingerprint: publicKeyFingerprint,
    authorPublicKeyFingerprint: publicKeyFingerprint,
    replyCount: tweet.reply_count,
    repliesCount: tweet.reply_count,
    userReplies: tweet.reply_count,
    repostCount: tweet.repost_count,
    repostsCount: tweet.repost_count,
    userRetweets: interactions.reposted ? ['me'] : [],
    likeCount: tweet.like_count,
    likesCount: tweet.like_count,
    userLikes: interactions.liked ? ['me'] : [],
    viewCount: tweet.view_count,
    viewsCount: tweet.view_count,
    bookmarkCount: tweet.bookmark_count,
    stats,
    userInteractions: interactions,
    parent: parentInfo,
    rankScore,
    trafficMultiplier: tweet.traffic_multiplier != null ? Number(tweet.traffic_multiplier) : 1.0,
    authorIsMuted: Boolean(author?.is_muted === 1),
    authorIsBanned: Boolean(author?.is_banned === 1),
    authorIsSubAdmin: (() => {
      if (
        !viewerUid ||
        !(
          author?.is_sub_admin === 1 &&
          !(
            author?.is_admin === 1 ||
            author?.account?.toLowerCase() === 'admin' ||
            author?.uid === '10000001'
          )
        )
      ) {
        return false;
      }
      if (viewerUid === '10000001') return true;
      try {
        const db = getDb();
        const vRow = db
          .prepare('SELECT is_admin, is_sub_admin, account FROM users WHERE uid = ? LIMIT 1')
          .get(viewerUid) as
          | { is_admin?: number; is_sub_admin?: number; account?: string }
          | undefined;
        return Boolean(
          vRow &&
            (vRow.is_admin === 1 ||
              vRow.is_sub_admin === 1 ||
              String(vRow.account || '').toLowerCase() === 'admin')
        );
      } catch {
        return false;
      }
    })()
  };
}

/**
 * 推荐打分数学模型（对齐 R4 规范并联动管理员流量调控 R7）
 */
export function calculateHybridScore(
  tweet: TweetEntity,
  author: UserEntity | null,
  viewer?: UserEntity | null,
  isFollowed = false,
  authorRankIndex = 1
): number {
  let engagement = 1.0 * tweet.like_count + 2.0 * tweet.repost_count + 3.5 * tweet.reply_count + 0.05 * tweet.view_count;

  // 冷启动探索机制：对 2 小时内发布的新帖子给予时效保底分，确保新内容能够进入推荐流曝光
  const deltaHours = Math.max(0, (Date.now() - tweet.created_at) / 3600000);
  if (deltaHours < 2) {
    engagement += 15.0 * (1 - deltaHours / 2);
  }
  // 本人新发帖即时置顶保障：30 分钟内本人发布的帖子获得高优可见分，刷新页面依然排在顶部
  if (viewer && author && viewer.uid === author.uid && deltaHours < 0.5) {
    engagement += 500.0 * (1 - deltaHours / 0.5);
  }

  const isAnon = tweet.is_anonymous === 1;
  const isSameClass =
    !isAnon &&
    viewer &&
    author &&
    viewer.class_name &&
    author.class_name &&
    viewer.class_name === author.class_name;
  const isSameGrade =
    !isAnon && viewer && author && viewer.grade && author.grade && viewer.grade === author.grade;

  const alphaFollow = !isAnon && isFollowed ? 0.6 : 0.0;
  const betaClass = isSameClass ? 0.5 : 0.0;
  const gammaGrade = isSameGrade ? 0.25 : 0.0;
  const affinity = 1.0 + alphaFollow + betaClass + gammaGrade;

  const lambda = Math.LN2 / 12; // 12-hour half life
  const timeDecay = Math.max(Math.exp(-lambda * deltaHours), 0.0001);
  const diversity = Math.pow(0.6, Math.max(0, authorRankIndex - 1));

  // 流量调控倍率 (默认 1.0，推流 5x/10x，限流 0.1x)
  const trafficMult = tweet.traffic_multiplier != null ? Number(tweet.traffic_multiplier) : 1.0;

  return engagement * affinity * timeDecay * diversity * trafficMult;
}

export interface AdminTweetMetricsPatch {
  trafficMultiplier?: number;
  likeCount?: number;
  viewCount?: number;
  bookmarkCount?: number;
  repostCount?: number;
  replyCount?: number;
}

/**
 * 管理员更新帖子流量倍率
 */
export function updateTrafficMultiplier(id: string, multiplier: number): boolean {
  const db = getDb();
  const info = db.prepare('UPDATE tweets SET traffic_multiplier = ?, updated_at = ? WHERE id = ?').run(
    multiplier,
    Date.now(),
    id
  );
  return info.changes > 0;
}

/**
 * 更新已发布帖子的可见范围与指定可见同学 UID 列表（支持管理端强制锁定仅自己可见）
 */
export function updateTweetVisibility(
  id: string,
  visibility: string,
  allowedUids?: string[],
  options?: {
    lockVisibility?: boolean;
    lockedByUid?: string | null;
  }
): TweetEntity | null {
  const db = getDb();
  const current = getTweetById(id);
  if (!current) return null;

  const validVisibilities = ['public', 'followers', 'same_grade', 'same_class', 'custom', 'self'];
  const safeVisibility = validVisibilities.includes(visibility) ? visibility : 'public';
  const allowedUidsJson =
    safeVisibility === 'custom' && Array.isArray(allowedUids)
      ? JSON.stringify(allowedUids.map(String))
      : '[]';

  const nextLocked =
    options?.lockVisibility !== undefined
      ? options.lockVisibility
        ? 1
        : 0
      : safeVisibility === 'self'
      ? current.visibility_locked ?? 0
      : 0;
  const nextLockedBy =
    nextLocked === 1
      ? options?.lockedByUid !== undefined
        ? options.lockedByUid
        : current.visibility_locked_by ?? null
      : null;

  db.prepare(
    'UPDATE tweets SET visibility = ?, allowed_uids = ?, visibility_locked = ?, visibility_locked_by = ?, updated_at = ? WHERE id = ?'
  ).run(safeVisibility, allowedUidsJson, nextLocked, nextLockedBy, Date.now(), id);

  return getTweetById(id);
}

/**
 * 管理员批量修改帖子的点赞数、浏览量(流量)、收藏数、转发数、评论数与流量倍率
 */
export function updateTweetAdminMetrics(id: string, patch: AdminTweetMetricsPatch): TweetEntity | null {
  const db = getDb();
  const current = getTweetById(id);
  if (!current) return null;

  const nextMult =
    patch.trafficMultiplier !== undefined && !isNaN(Number(patch.trafficMultiplier))
      ? Math.max(0.01, Math.min(1000, Number(patch.trafficMultiplier)))
      : current.traffic_multiplier != null
      ? Number(current.traffic_multiplier)
      : 1.0;

  const nextLikes =
    patch.likeCount !== undefined && !isNaN(Number(patch.likeCount))
      ? Math.max(0, Math.floor(Number(patch.likeCount)))
      : current.like_count;

  const nextViews =
    patch.viewCount !== undefined && !isNaN(Number(patch.viewCount))
      ? Math.max(0, Math.floor(Number(patch.viewCount)))
      : current.view_count;

  const nextBookmarks =
    patch.bookmarkCount !== undefined && !isNaN(Number(patch.bookmarkCount))
      ? Math.max(0, Math.floor(Number(patch.bookmarkCount)))
      : current.bookmark_count;

  const nextReposts =
    patch.repostCount !== undefined && !isNaN(Number(patch.repostCount))
      ? Math.max(0, Math.floor(Number(patch.repostCount)))
      : current.repost_count;

  const nextReplies =
    patch.replyCount !== undefined && !isNaN(Number(patch.replyCount))
      ? Math.max(0, Math.floor(Number(patch.replyCount)))
      : current.reply_count;

  db.prepare(
    `UPDATE tweets
     SET traffic_multiplier = ?,
         like_count = ?,
         view_count = ?,
         bookmark_count = ?,
         repost_count = ?,
         reply_count = ?,
         updated_at = ?
     WHERE id = ?`
  ).run(
    nextMult,
    nextLikes,
    nextViews,
    nextBookmarks,
    nextReposts,
    nextReplies,
    Date.now(),
    id
  );

  return getTweetById(id);
}

/**
 * 管理员权限强力删帖（支持匿名帖与他人帖）
 */
export function adminDeleteTweet(id: string): boolean {
  return atomicCascadeDeleteTweet(id, undefined, true).success;
}

/**
 * 管理端分页检索全站帖子（超管包含匿名穿透与 IP；子管理员自动对匿名身份与用户 IP 脱敏）
 */
export function listPostsForAdmin(options: {
  query?: string;
  page?: number;
  limit?: number;
  forSubAdmin?: boolean;
}): {
  posts: Array<{
    id: string;
    text: string | null;
    parentId: string | null;
    isReply: boolean;
    isAnonymous: boolean;
    visibility: string;
    visibilityLocked: boolean;
    realAuthorUid: string;
    authorNickname: string;
    authorIp: string | null;
    ipBanned: boolean;
    authorIsMuted: boolean;
    authorIsBanned: boolean;
    authorIsAdmin: boolean;
    authorIsSubAdmin: boolean;
    authorTrafficWeight: number;
    trafficMultiplier: number;
    likeCount: number;
    replyCount: number;
    repostCount: number;
    viewCount: number;
    bookmarkCount: number;
    createdAt: number;
  }>;
  total: number;
} {
  const db = getDb();
  const page = Math.max(1, options.page || 1);
  const limit = Math.max(1, Math.min(options.limit || 500, 1000));
  const offset = (page - 1) * limit;
  const forSubAdmin = Boolean(options.forSubAdmin);

  const conditions: string[] = [];
  const params: Record<string, unknown> = { limit, offset };

  if (isYhfBotHidden()) {
    conditions.push(buildExcludeYhfTweetSql('t'));
  }

  if (forSubAdmin) {
    // 子管理员不可在后台窥探普通用户自行发布的非公开私密帖（仅可查看公开帖或被管理端锁定的帖子）
    conditions.push("(COALESCE(t.visibility, 'public') = 'public' OR COALESCE(t.visibility_locked, 0) = 1)");
  }

  if (options.query && options.query.trim()) {
    const q = `%${options.query.trim()}%`;
    if (forSubAdmin) {
      // 子管理员搜索不允许通过真实 UID/IP 反向枚举匿名发帖人
      conditions.push(
        '(t.id LIKE @q OR t.text LIKE @q OR (t.is_anonymous = 0 AND (t.author_id LIKE @q OR u.nickname LIKE @q OR u.account LIKE @q)))'
      );
    } else {
      conditions.push(
        '(t.id LIKE @q OR t.text LIKE @q OR t.author_id LIKE @q OR t.author_ip LIKE @q OR t.author_device_id LIKE @q OR t.author_hw_fp LIKE @q OR u.nickname LIKE @q OR u.account LIKE @q OR u.register_ip LIKE @q OR u.last_ip LIKE @q)'
      );
    }
    params.q = q;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countRow = db.prepare(`
    SELECT COUNT(*) as count 
    FROM tweets t
    LEFT JOIN users u ON t.author_id = u.uid
    ${whereClause}
  `).get(params) as { count: number };
  const total = countRow ? countRow.count : 0;

  const rows = db.prepare(`
    SELECT 
      t.id,
      t.text,
      t.parent_id,
      t.is_anonymous,
      t.visibility,
      t.visibility_locked,
      t.author_id,
      t.author_ip,
      t.author_device_id,
      t.author_hw_fp,
      t.traffic_multiplier,
      t.like_count,
      t.reply_count,
      t.repost_count,
      t.view_count,
      t.bookmark_count,
      t.created_at,
      u.nickname as author_nickname,
      u.account as author_account,
      u.register_ip as author_register_ip,
      u.last_ip as author_last_ip,
      u.register_device_id as author_register_did,
      u.last_device_id as author_last_did,
      u.hw_fingerprint as author_user_hw,
      u.is_admin as author_is_admin,
      u.is_sub_admin as author_is_sub_admin,
      u.is_muted as author_is_muted,
      u.is_banned as author_is_banned,
      COALESCE(u.traffic_weight, 1.0) as author_traffic_weight
    FROM tweets t
    LEFT JOIN users u ON t.author_id = u.uid
    ${whereClause}
    ORDER BY t.created_at DESC
    LIMIT @limit OFFSET @offset
  `).all(params) as any[];

  const posts = rows.map((r) => {
    const isAnon = r.is_anonymous === 1;
    const effectiveIp = r.author_ip || r.author_last_ip || r.author_register_ip || null;
    const effectiveDid = r.author_device_id || r.author_last_did || r.author_register_did || null;
    const effectiveHw = r.author_hw_fp || r.author_user_hw || null;
    const isIpOrDevBanned = forSubAdmin
      ? false
      : Boolean(
          (effectiveIp && findActiveBanForIp(effectiveIp, { includeSharedProtect: true })) ||
            findActiveBanForDevice({ deviceId: effectiveDid, hwFp: effectiveHw })
        );
    const authorIsAdmin = Boolean(
      r.author_is_admin === 1 ||
        String(r.author_account || '').toLowerCase() === 'admin' ||
        r.author_id === '10000001'
    );
    const authorIsSubAdmin = Boolean(!authorIsAdmin && r.author_is_sub_admin === 1);

    const hideAnonAuthorMeta = forSubAdmin && isAnon;

    return {
      id: r.id,
      text: r.text,
      parentId: r.parent_id || null,
      isReply: Boolean(r.parent_id),
      isAnonymous: isAnon,
      visibility: r.visibility || 'public',
      visibilityLocked: r.visibility_locked === 1,
      realAuthorUid: hideAnonAuthorMeta ? 'anon' : r.author_id,
      authorNickname:
        hideAnonAuthorMeta ? '匿名用户' : r.author_nickname || r.author_account || 'Unknown',
      authorIp: forSubAdmin ? null : effectiveIp,
      ipBanned: isIpOrDevBanned,
      authorIsMuted: hideAnonAuthorMeta ? false : r.author_is_muted === 1,
      authorIsBanned: hideAnonAuthorMeta ? false : r.author_is_banned === 1,
      authorIsAdmin: hideAnonAuthorMeta ? false : authorIsAdmin,
      authorIsSubAdmin: hideAnonAuthorMeta ? false : authorIsSubAdmin,
      authorTrafficWeight: hideAnonAuthorMeta
        ? 1.0
        : r.author_traffic_weight != null
          ? Number(r.author_traffic_weight)
          : 1.0,
      trafficMultiplier: r.traffic_multiplier != null ? Number(r.traffic_multiplier) : 1.0,
      likeCount: r.like_count ?? 0,
      replyCount: r.reply_count ?? 0,
      repostCount: r.repost_count ?? 0,
      viewCount: r.view_count ?? 0,
      bookmarkCount: r.bookmark_count ?? 0,
      createdAt: r.created_at
    };
  });

  return { posts, total };
}

/**
 * 获取帖子与流量看板统计（仅统计顶层主帖，避免将评论回复混入主帖计数）
 */
export function getAdminPostStats(): { totalPosts: number; boostedPosts: number; throttledPosts: number } {
  const db = getDb();
  const yhfClause = isYhfBotHidden() ? `AND ${buildExcludeYhfTweetSql('tweets')}` : '';
  const total = (db.prepare(`SELECT COUNT(*) as count FROM tweets WHERE parent_id IS NULL ${yhfClause}`).get() as { count: number }).count;
  const boosted = (db.prepare(`SELECT COUNT(*) as count FROM tweets WHERE parent_id IS NULL AND traffic_multiplier > 1.0 ${yhfClause}`).get() as { count: number }).count;
  const throttled = (db.prepare(`SELECT COUNT(*) as count FROM tweets WHERE parent_id IS NULL AND traffic_multiplier < 1.0 ${yhfClause}`).get() as { count: number }).count;
  return { totalPosts: total, boostedPosts: boosted, throttledPosts: throttled };
}


