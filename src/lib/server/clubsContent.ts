// src/lib/server/clubsContent.ts
import type Database from 'better-sqlite3';
import { getDb, runTransaction } from './db';
import {
  ClubHttpError,
  resolveClubByKey,
  getViewerMembership,
  isFormalMemberRole,
  hasMinClubRole,
  normalizeClubRole,
  sanitizeClubUrlOrThrow
} from './clubsAuth';
import type { ClubRow } from './clubsAuth';
import {
  hydrateAuthorsAndAffiliations,
  safeParseJsonArray,
  serializeClubQuestion,
  toAuthorBrief
} from './clubsSerializer';
import type { RawQuestionRow } from './clubsSerializer';
import type {
  ClubVisibility,
  ClubEventStatus,
  ClubRsvpStatus,
  ClubQuestionStatus,
  ClubPostDTO,
  ClubCommentDTO,
  ClubAlbumDTO,
  ClubEventDTO,
  ClubRsvpDTO,
  ClubQuestionDTO,
  ClubAnnouncementDTO,
  ClubReceiptMemberItemDTO,
  ClubReceiptSummaryDTO,
  UnreadPopupItemDTO
} from '@lib/clubs/types';

interface RawPostRow {
  id: number;
  club_id: number;
  author_user_id: string;
  post_as_club: number;
  visibility: string;
  content: string;
  media_urls: string | null;
  is_featured: number;
  like_count: number;
  comment_count: number;
  created_at: number;
  club_slug: string;
  club_name: string;
  club_name_en: string | null;
  club_avatar_url: string | null;
  club_custom_badge_url: string | null;
  club_badge_color: string;
  club_status: string;
}

interface RawAlbumRow {
  id: number;
  club_id: number;
  title: string;
  description: string | null;
  cover_url: string;
  media_urls: string;
  like_count: number;
  sort_order: number;
  created_by: string;
  created_at: number;
}

interface RawEventRow {
  id: number;
  club_id: number;
  creator_id: string;
  title: string;
  description: string;
  cover_url: string | null;
  location: string;
  start_time: number;
  end_time: number;
  visibility: string;
  max_participants: number | null;
  participant_count: number;
  status: string;
  created_at: number;
}

interface RawAnnouncementRow {
  id: number;
  club_id: number;
  author_id: string;
  title: string;
  content: string;
  event_time: string | null;
  event_location: string | null;
  is_popup: number;
  is_pinned: number;
  ack_count: number;
  created_at: number;
}

function requireClubRow(db: Database.Database, clubKey: string | number): ClubRow {
  const club = resolveClubByKey(db, clubKey);
  if (!club) {
    throw new ClubHttpError(404, 'CLUB_NOT_FOUND', '未找到对应的社团');
  }
  return club;
}

function normalizeVisibility(raw?: string | null): ClubVisibility {
  const v = String(raw || 'PUBLIC').trim().toUpperCase();
  if (v === 'MEMBERS_ONLY') return 'MEMBERS_ONLY';
  if (v === 'PUBLIC') return 'PUBLIC';
  throw new ClubHttpError(400, 'INVALID_VISIBILITY', '无效的可见范围');
}

function sanitizeMediaUrls(urls?: unknown, maxCount = 18): string[] {
  if (!Array.isArray(urls)) return [];
  const out: string[] = [];
  for (const item of urls) {
    if (out.length >= maxCount) break;
    if (item === null || item === undefined) continue;
    if (typeof item !== 'string') {
      throw new ClubHttpError(400, 'INVALID_MEDIA_URL', '媒体链接格式无效');
    }
    const safe = sanitizeClubUrlOrThrow(item, { maxLength: 1024 });
    if (safe) {
      out.push(safe);
    }
  }
  return out;
}

function serializePostRows(
  db: Database.Database,
  rows: RawPostRow[],
  viewerUid: string | null,
  isSysAdmin: boolean
): ClubPostDTO[] {
  if (rows.length === 0) return [];

  const postIds = rows.map((r) => r.id);
  const authorUids = rows.map((r) => r.author_user_id);

  // 如果全部动态来自同一个社团，传入 contextClubId 以确保优先展示本社头衔
  const distinctClubs = Array.from(new Set(rows.map((r) => r.club_id)));
  const singleClubId = distinctClubs.length === 1 ? distinctClubs[0] : undefined;
  const hydrated = hydrateAuthorsAndAffiliations(db, authorUids, singleClubId);

  const likedPostIds = new Set<number>();
  const viewerClubRoles = new Map<number, ReturnType<typeof normalizeClubRole>>();

  if (viewerUid) {
    const pPlaceholders = postIds.map(() => '?').join(',');
    const likeRows = db
      .prepare(
        `SELECT post_id FROM club_post_likes WHERE user_id = ? AND post_id IN (${pPlaceholders})`
      )
      .all(viewerUid, ...postIds) as Array<{ post_id: number }>;
    for (const lr of likeRows) {
      likedPostIds.add(lr.post_id);
    }

    const cPlaceholders = distinctClubs.map(() => '?').join(',');
    const memRows = db
      .prepare(
        `SELECT club_id, member_role FROM club_memberships WHERE user_id = ? AND club_id IN (${cPlaceholders})`
      )
      .all(viewerUid, ...distinctClubs) as Array<{ club_id: number; member_role: string }>;
    for (const mr of memRows) {
      viewerClubRoles.set(mr.club_id, normalizeClubRole(mr.member_role));
    }
  }

  // 若多社团混排（如公共广场），针对每个动态单独检查作者在该动态所属社团的精确职务徽章
  let perClubAffMap: Map<string, { role: ReturnType<typeof normalizeClubRole>; titleLabel: string | null }> | null =
    null;
  if (!singleClubId) {
    perClubAffMap = new Map();
    const cPlaceholders = distinctClubs.map(() => '?').join(',');
    const uPlaceholders = Array.from(new Set(authorUids))
      .map(() => '?')
      .join(',');
    const affRows = db
      .prepare(
        `SELECT club_id, user_id, member_role, title_label
         FROM club_memberships
         WHERE club_id IN (${cPlaceholders})
           AND user_id IN (${uPlaceholders})
           AND member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER')`
      )
      .all(...distinctClubs, ...Array.from(new Set(authorUids))) as Array<{
      club_id: number;
      user_id: string;
      member_role: string;
      title_label: string | null;
    }>;
    for (const ar of affRows) {
      perClubAffMap.set(`${ar.club_id}:${ar.user_id}`, {
        role: normalizeClubRole(ar.member_role),
        titleLabel: ar.title_label ?? null
      });
    }
  }

  return rows.map((row) => {
    const h = hydrated.get(row.author_user_id);
    const viewerRoleInClub = viewerClubRoles.get(row.club_id) ?? 'NONE';
    const canManage =
      Boolean(viewerUid && viewerUid === row.author_user_id) ||
      hasMinClubRole(viewerRoleInClub, 'OFFICER', isSysAdmin);

    let affiliation = h?.affiliation ?? null;
    if (perClubAffMap) {
      const exact = perClubAffMap.get(`${row.club_id}:${row.author_user_id}`);
      if (exact) {
        affiliation = {
          clubId: row.club_id,
          slug: row.club_slug,
          name: row.club_name,
          nameEn: row.club_name_en ?? null,
          avatarUrl: row.club_avatar_url ?? null,
          customBadgeUrl: row.club_custom_badge_url ?? null,
          badgeColor: row.club_badge_color || '#1D9BF0',
          memberRole: exact.role,
          titleLabel: exact.titleLabel
        };
      }
    }

    return {
      id: row.id,
      clubId: row.club_id,
      club: {
        id: row.club_id,
        slug: row.club_slug,
        name: row.club_name,
        nameEn: row.club_name_en ?? null,
        avatarUrl: row.club_avatar_url ?? null,
        customBadgeUrl: row.club_custom_badge_url ?? null,
        badgeColor: row.club_badge_color || '#1D9BF0'
      },
      authorUserId: row.author_user_id,
      author: h?.author ?? toAuthorBrief(null, row.author_user_id),
      authorAffiliation: affiliation,
      postAsClub: row.post_as_club === 1,
      visibility: row.visibility === 'MEMBERS_ONLY' ? 'MEMBERS_ONLY' : 'PUBLIC',
      content: row.content,
      mediaUrls: safeParseJsonArray(row.media_urls),
      isFeatured: row.is_featured === 1,
      likeCount: Number(row.like_count) || 0,
      commentCount: Number(row.comment_count) || 0,
      viewerLiked: likedPostIds.has(row.id),
      canManage,
      createdAt: Number(row.created_at) || 0
    };
  });
}

function getSinglePostDto(
  db: Database.Database,
  postId: number,
  viewerUid: string | null,
  isSysAdmin = false
): ClubPostDTO {
  const row = db
    .prepare(
      `SELECT
         p.*,
         c.slug AS club_slug,
         c.name AS club_name,
         c.name_en AS club_name_en,
         c.avatar_url AS club_avatar_url,
         c.custom_badge_url AS club_custom_badge_url,
         c.badge_color AS club_badge_color,
         c.status AS club_status
       FROM club_posts p
       INNER JOIN clubs c ON c.id = p.club_id
       WHERE p.id = ?
       LIMIT 1`
    )
    .get(postId) as RawPostRow | undefined;
  if (!row) {
    throw new ClubHttpError(404, 'POST_NOT_FOUND', '未找到该社团动态');
  }
  return serializePostRows(db, [row], viewerUid, isSysAdmin)[0];
}

// =========================================================================
// 1. 全校社团动态广场 & 单社团动态流 & 点赞评论
// =========================================================================

export function listPublicSquareFeed(params: {
  filter?: 'all' | 'following' | 'featured';
  viewerUid?: string | null;
  isSysAdmin?: boolean;
  cursor?: number | null;
  limit?: number;
}): { items: ClubPostDTO[]; nextCursor: number | null } {
  const db = getDb();
  const viewerUid = params.viewerUid?.trim() || null;
  const isSysAdmin = Boolean(params.isSysAdmin);
  const filter = params.filter || 'all';
  const limit = Math.min(Math.max(Number(params.limit) || 20, 1), 50);

  if (filter === 'following' && !viewerUid) {
    return { items: [], nextCursor: null };
  }

  const where: string[] = ["p.visibility = 'PUBLIC'", "c.status = 'ACTIVE'"];
  const sqlArgs: Array<string | number> = [];

  if (filter === 'featured') {
    where.push('p.is_featured = 1');
  } else if (filter === 'following' && viewerUid) {
    where.push(
      `EXISTS (
         SELECT 1 FROM club_memberships mf
         WHERE mf.club_id = p.club_id
           AND mf.user_id = ?
           AND (mf.is_following = 1 OR mf.member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER'))
       )`
    );
    sqlArgs.push(viewerUid);
  }

  const cursor = Number(params.cursor);
  if (Number.isInteger(cursor) && cursor > 0) {
    where.push('p.id < ?');
    sqlArgs.push(cursor);
  }

  const rows = db
    .prepare(
      `SELECT
         p.*,
         c.slug AS club_slug,
         c.name AS club_name,
         c.name_en AS club_name_en,
         c.avatar_url AS club_avatar_url,
         c.custom_badge_url AS club_custom_badge_url,
         c.badge_color AS club_badge_color,
         c.status AS club_status
       FROM club_posts p
       INNER JOIN clubs c ON c.id = p.club_id
       WHERE ${where.join(' AND ')}
       ORDER BY p.id DESC
       LIMIT ?`
    )
    .all(...sqlArgs, limit + 1) as RawPostRow[];

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = serializePostRows(db, pageRows, viewerUid, isSysAdmin);
  const nextCursor = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null;

  return { items, nextCursor };
}

export function listClubPosts(params: {
  clubKey: string | number;
  filter?: 'public' | 'featured' | 'internal' | 'all_manage';
  viewerUid?: string | null;
  isSysAdmin?: boolean;
  cursor?: number | null;
  limit?: number;
}): { items: ClubPostDTO[]; nextCursor: number | null } {
  const db = getDb();
  const club = requireClubRow(db, params.clubKey);
  const viewerUid = params.viewerUid?.trim() || null;
  const isSysAdmin = Boolean(params.isSysAdmin);

  if (club.status === 'ARCHIVED' && !isSysAdmin) {
    throw new ClubHttpError(404, 'CLUB_ARCHIVED', '该社团已归档');
  }

  const rel = getViewerMembership(db, club.id, viewerUid);
  const filter = params.filter || 'public';
  const limit = Math.min(Math.max(Number(params.limit) || 20, 1), 50);

  if (filter === 'internal') {
    if (!isFormalMemberRole(rel.memberRole) && !isSysAdmin) {
      throw new ClubHttpError(403, 'FORBIDDEN_MEMBERS_ONLY', '仅本社正式成员可查看内部专属动态');
    }
  } else if (filter === 'all_manage') {
    if (!hasMinClubRole(rel.memberRole, 'OFFICER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_MANAGE_POSTS', '仅社团干事及以上可管理全部动态');
    }
  }

  const where: string[] = ['p.club_id = ?'];
  const sqlArgs: Array<string | number> = [club.id];

  if (filter === 'public') {
    where.push("p.visibility = 'PUBLIC'");
  } else if (filter === 'featured') {
    where.push("p.visibility = 'PUBLIC'", 'p.is_featured = 1');
  } else if (filter === 'internal') {
    where.push("p.visibility = 'MEMBERS_ONLY'");
  }

  const cursor = Number(params.cursor);
  const hasCursor = Number.isInteger(cursor) && cursor > 0;
  if (hasCursor) {
    if (filter === 'public') {
      const cursorRow = db
        .prepare('SELECT is_featured FROM club_posts WHERE id = ? AND club_id = ? LIMIT 1')
        .get(cursor, club.id) as { is_featured: number } | undefined;
      if (cursorRow) {
        const cf = cursorRow.is_featured === 1 ? 1 : 0;
        where.push('(p.is_featured < ? OR (p.is_featured = ? AND p.id < ?))');
        sqlArgs.push(cf, cf, cursor);
      } else {
        where.push('p.id < ?');
        sqlArgs.push(cursor);
      }
    } else {
      where.push('p.id < ?');
      sqlArgs.push(cursor);
    }
  }

  const orderBy = filter === 'public' ? 'p.is_featured DESC, p.id DESC' : 'p.id DESC';

  const rows = db
    .prepare(
      `SELECT
         p.*,
         c.slug AS club_slug,
         c.name AS club_name,
         c.name_en AS club_name_en,
         c.avatar_url AS club_avatar_url,
         c.custom_badge_url AS club_custom_badge_url,
         c.badge_color AS club_badge_color,
         c.status AS club_status
       FROM club_posts p
       INNER JOIN clubs c ON c.id = p.club_id
       WHERE ${where.join(' AND ')}
       ORDER BY ${orderBy}
       LIMIT ?`
    )
    .all(...sqlArgs, limit + 1) as RawPostRow[];

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = serializePostRows(db, pageRows, viewerUid, isSysAdmin);
  const nextCursor = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null;

  return { items, nextCursor };
}

export function createClubPost(params: {
  clubKey: string | number;
  authorUid: string;
  isSysAdmin?: boolean;
  postAsClub?: boolean;
  visibility?: ClubVisibility;
  content: string;
  mediaUrls?: string[];
}): ClubPostDTO {
  const content = String(params.content || '').trim();
  const mediaUrls = sanitizeMediaUrls(params.mediaUrls, 9);
  if (!content && mediaUrls.length === 0) {
    throw new ClubHttpError(400, 'EMPTY_POST_CONTENT', '动态正文或配图至少填写一项');
  }
  if (content.length > 4000) {
    throw new ClubHttpError(400, 'POST_TOO_LONG', '动态正文不可超过 4000 字');
  }

  const visibility = normalizeVisibility(params.visibility);
  const postAsClub = Boolean(params.postAsClub);
  const isSysAdmin = Boolean(params.isSysAdmin);

  const postId = runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    if (club.status !== 'ACTIVE') {
      throw new ClubHttpError(400, 'CLUB_NOT_ACTIVE', '当前社团未激活，无法发布动态');
    }
    const rel = getViewerMembership(db, club.id, params.authorUid);
    if (!isFormalMemberRole(rel.memberRole) && !isSysAdmin) {
      throw new ClubHttpError(403, 'FORBIDDEN_NOT_MEMBER', '仅本社正式成员可在社团内发布动态');
    }
    if (postAsClub && !hasMinClubRole(rel.memberRole, 'VICE_LEADER', isSysAdmin)) {
      throw new ClubHttpError(
        403,
        'FORBIDDEN_POST_AS_CLUB',
        '仅社团长或副社长可以社团官方名义发布动态'
      );
    }

    const now = Date.now();
    const res = db
      .prepare(
        `INSERT INTO club_posts (
           club_id, author_user_id, post_as_club, visibility, content, media_urls,
           is_featured, like_count, comment_count, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`
      )
      .run(
        club.id,
        params.authorUid,
        postAsClub ? 1 : 0,
        visibility,
        content,
        JSON.stringify(mediaUrls),
        now
      );

    db.prepare('UPDATE clubs SET updated_at = ? WHERE id = ?').run(now, club.id);
    return Number(res.lastInsertRowid);
  });

  const db = getDb();
  return getSinglePostDto(db, postId, params.authorUid, isSysAdmin);
}

export function toggleFeatureClubPost(params: {
  postId: number;
  actorUid: string;
  isSysAdmin?: boolean;
  isFeatured?: boolean;
}): ClubPostDTO {
  const isSysAdmin = Boolean(params.isSysAdmin);
  runTransaction((db) => {
    const post = db
      .prepare(
        `SELECT p.id, p.club_id, p.is_featured, c.status AS club_status
         FROM club_posts p
         INNER JOIN clubs c ON c.id = p.club_id
         WHERE p.id = ?
         LIMIT 1`
      )
      .get(params.postId) as
      | { id: number; club_id: number; is_featured: number; club_status: string }
      | undefined;
    if (!post) {
      throw new ClubHttpError(404, 'POST_NOT_FOUND', '未找到该社团动态');
    }
    const rel = getViewerMembership(db, post.club_id, params.actorUid);
    if (!hasMinClubRole(rel.memberRole, 'OFFICER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_FEATURE_POST', '仅社团干事及以上可置顶精选动态');
    }
    if (post.club_status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法修改动态置顶状态');
    }

    const nextVal =
      typeof params.isFeatured === 'boolean'
        ? params.isFeatured
          ? 1
          : 0
        : post.is_featured === 1
        ? 0
        : 1;
    db.prepare('UPDATE club_posts SET is_featured = ? WHERE id = ?').run(nextVal, post.id);
  });

  const db = getDb();
  return getSinglePostDto(db, params.postId, params.actorUid, isSysAdmin);
}

export function deleteClubPost(params: {
  postId: number;
  actorUid: string;
  isSysAdmin?: boolean;
}): { deleted: true; postId: number } {
  const isSysAdmin = Boolean(params.isSysAdmin);
  runTransaction((db) => {
    const post = db
      .prepare(
        `SELECT p.id, p.club_id, p.author_user_id, c.status AS club_status
         FROM club_posts p
         INNER JOIN clubs c ON c.id = p.club_id
         WHERE p.id = ?
         LIMIT 1`
      )
      .get(params.postId) as
      | { id: number; club_id: number; author_user_id: string; club_status: string }
      | undefined;
    if (!post) {
      throw new ClubHttpError(404, 'POST_NOT_FOUND', '未找到该社团动态');
    }
    const rel = getViewerMembership(db, post.club_id, params.actorUid);
    const canDelete =
      post.author_user_id === params.actorUid ||
      hasMinClubRole(rel.memberRole, 'OFFICER', isSysAdmin);
    if (!canDelete) {
      throw new ClubHttpError(403, 'FORBIDDEN_DELETE_POST', '无权删除该社团动态');
    }
    if (post.club_status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法删除动态');
    }
    db.prepare('DELETE FROM club_post_likes WHERE post_id = ?').run(post.id);
    db.prepare('DELETE FROM club_post_comments WHERE post_id = ?').run(post.id);
    db.prepare('DELETE FROM club_posts WHERE id = ?').run(post.id);
  });
  return { deleted: true, postId: params.postId };
}

function assertPostAccessForViewer(
  db: Database.Database,
  postId: number,
  viewerUid: string | null,
  isSysAdmin: boolean
): { id: number; club_id: number; visibility: string; club_status: string } {
  const post = db
    .prepare(
      `SELECT p.id, p.club_id, p.visibility, c.status AS club_status
       FROM club_posts p
       INNER JOIN clubs c ON c.id = p.club_id
       WHERE p.id = ?
       LIMIT 1`
    )
    .get(postId) as
    | { id: number; club_id: number; visibility: string; club_status: string }
    | undefined;
  if (!post) {
    throw new ClubHttpError(404, 'POST_NOT_FOUND', '未找到该社团动态');
  }
  if (post.club_status === 'ARCHIVED' && !isSysAdmin) {
    throw new ClubHttpError(404, 'CLUB_ARCHIVED', '所属社团已归档');
  }
  if (post.visibility === 'MEMBERS_ONLY') {
    const rel = getViewerMembership(db, post.club_id, viewerUid);
    if (!isFormalMemberRole(rel.memberRole) && !isSysAdmin) {
      throw new ClubHttpError(403, 'FORBIDDEN_MEMBERS_ONLY', '仅本社正式成员可访问或互动内部专属动态');
    }
  }
  return post;
}

export function toggleLikeClubPost(params: {
  postId: number;
  userId: string;
  isSysAdmin?: boolean;
}): { liked: boolean; likeCount: number } {
  const isSysAdmin = Boolean(params.isSysAdmin);
  return runTransaction((db) => {
    const post = assertPostAccessForViewer(db, params.postId, params.userId, isSysAdmin);
    const existing = db
      .prepare('SELECT 1 FROM club_post_likes WHERE post_id = ? AND user_id = ? LIMIT 1')
      .get(post.id, params.userId);

    let liked = false;
    if (existing) {
      db.prepare('DELETE FROM club_post_likes WHERE post_id = ? AND user_id = ?').run(
        post.id,
        params.userId
      );
      liked = false;
    } else {
      db.prepare(
        'INSERT INTO club_post_likes (post_id, user_id, created_at) VALUES (?, ?, ?)'
      ).run(post.id, params.userId, Date.now());
      liked = true;
    }

    const row = db
      .prepare('SELECT COUNT(*) AS cnt FROM club_post_likes WHERE post_id = ?')
      .get(post.id) as { cnt: number };
    const likeCount = Number(row?.cnt) || 0;
    db.prepare('UPDATE club_posts SET like_count = ? WHERE id = ?').run(likeCount, post.id);

    return { liked, likeCount };
  });
}

export function listClubPostComments(params: {
  postId: number;
  viewerUid?: string | null;
  isSysAdmin?: boolean;
}): ClubCommentDTO[] {
  const db = getDb();
  const viewerUid = params.viewerUid?.trim() || null;
  const isSysAdmin = Boolean(params.isSysAdmin);
  const post = assertPostAccessForViewer(db, params.postId, viewerUid, isSysAdmin);

  const rows = db
    .prepare(
      `SELECT id, post_id, author_user_id, content, created_at
       FROM club_post_comments
       WHERE post_id = ?
       ORDER BY id ASC`
    )
    .all(post.id) as Array<{
    id: number;
    post_id: number;
    author_user_id: string;
    content: string;
    created_at: number;
  }>;

  if (rows.length === 0) return [];
  const hydrated = hydrateAuthorsAndAffiliations(
    db,
    rows.map((r) => r.author_user_id),
    post.club_id
  );

  return rows.map((r) => {
    const h = hydrated.get(r.author_user_id);
    return {
      id: r.id,
      postId: r.post_id,
      authorUserId: r.author_user_id,
      author: h?.author ?? toAuthorBrief(null, r.author_user_id),
      authorAffiliation: h?.affiliation ?? null,
      content: r.content,
      createdAt: Number(r.created_at) || 0
    };
  });
}

export function createClubPostComment(params: {
  postId: number;
  authorUid: string;
  isSysAdmin?: boolean;
  content: string;
}): ClubCommentDTO {
  const content = String(params.content || '').trim();
  if (!content || content.length > 1000) {
    throw new ClubHttpError(400, 'INVALID_COMMENT_CONTENT', '评论内容不能为空且不超过 1000 字');
  }
  const isSysAdmin = Boolean(params.isSysAdmin);

  const { commentId, clubId, createdAt } = runTransaction((db) => {
    const post = assertPostAccessForViewer(db, params.postId, params.authorUid, isSysAdmin);
    if (post.club_status !== 'ACTIVE') {
      throw new ClubHttpError(400, 'CLUB_NOT_ACTIVE', '当前社团未激活，无法发表评论');
    }
    const now = Date.now();
    const res = db
      .prepare(
        'INSERT INTO club_post_comments (post_id, author_user_id, content, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(post.id, params.authorUid, content, now);

    const cntRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM club_post_comments WHERE post_id = ?')
      .get(post.id) as { cnt: number };
    db.prepare('UPDATE club_posts SET comment_count = ? WHERE id = ?').run(
      Number(cntRow?.cnt) || 0,
      post.id
    );

    return { commentId: Number(res.lastInsertRowid), clubId: post.club_id, createdAt: now };
  });

  const db = getDb();
  const hydrated = hydrateAuthorsAndAffiliations(db, [params.authorUid], clubId);
  const h = hydrated.get(params.authorUid);

  return {
    id: commentId,
    postId: params.postId,
    authorUserId: params.authorUid,
    author: h?.author ?? toAuthorBrief(null, params.authorUid),
    authorAffiliation: h?.affiliation ?? null,
    content,
    createdAt
  };
}

// =========================================================================
// 2. 置顶精选作品画廊（零配额限制）
// =========================================================================

function serializeAlbumRows(
  db: Database.Database,
  rows: RawAlbumRow[],
  viewerUid: string | null
): ClubAlbumDTO[] {
  if (rows.length === 0) return [];
  const likedSet = new Set<number>();
  if (viewerUid) {
    const placeholders = rows.map(() => '?').join(',');
    const likeRows = db
      .prepare(
        `SELECT album_id FROM club_album_likes WHERE user_id = ? AND album_id IN (${placeholders})`
      )
      .all(viewerUid, ...rows.map((r) => r.id)) as Array<{ album_id: number }>;
    for (const lr of likeRows) {
      likedSet.add(lr.album_id);
    }
  }

  return rows.map((r) => {
    const mediaUrls = safeParseJsonArray(r.media_urls);
    return {
      id: r.id,
      clubId: r.club_id,
      title: r.title,
      description: r.description ?? null,
      coverUrl: r.cover_url || mediaUrls[0] || '',
      mediaUrls,
      likeCount: Number(r.like_count) || 0,
      viewerLiked: likedSet.has(r.id),
      sortOrder: Number(r.sort_order) || 0,
      createdBy: r.created_by,
      createdAt: Number(r.created_at) || 0
    };
  });
}

export function listClubAlbums(params: {
  clubKey: string | number;
  viewerUid?: string | null;
  isSysAdmin?: boolean;
}): ClubAlbumDTO[] {
  const db = getDb();
  const club = requireClubRow(db, params.clubKey);
  if (club.status === 'ARCHIVED' && !params.isSysAdmin) {
    throw new ClubHttpError(404, 'CLUB_ARCHIVED', '该社团已归档');
  }
  const rows = db
    .prepare(
      `SELECT * FROM club_albums
       WHERE club_id = ?
       ORDER BY sort_order ASC, id DESC`
    )
    .all(club.id) as RawAlbumRow[];
  return serializeAlbumRows(db, rows, params.viewerUid?.trim() || null);
}

export function createClubAlbum(params: {
  clubKey: string | number;
  actorUid: string;
  isSysAdmin?: boolean;
  title: string;
  description?: string | null;
  coverUrl?: string | null;
  mediaUrls: string[];
  sortOrder?: number;
}): ClubAlbumDTO {
  const title = String(params.title || '').trim();
  if (!title || title.length > 80) {
    throw new ClubHttpError(400, 'INVALID_ALBUM_TITLE', '作品集标题不能为空且不超过 80 字');
  }
  const mediaUrls = sanitizeMediaUrls(params.mediaUrls, 30);
  const explicitCover = sanitizeClubUrlOrThrow(params.coverUrl, { maxLength: 1024 }) || '';
  const coverUrl = explicitCover || mediaUrls[0] || '';
  if (!coverUrl) {
    throw new ClubHttpError(400, 'ALBUM_MEDIA_REQUIRED', '作品集至少需要上传一张封面或作品图片');
  }
  const finalMediaUrls = mediaUrls.length > 0 ? mediaUrls : [coverUrl];
  const sortOrder = Number.isFinite(Number(params.sortOrder)) ? Math.trunc(Number(params.sortOrder)) : 0;
  const isSysAdmin = Boolean(params.isSysAdmin);

  const albumId = runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    const rel = getViewerMembership(db, club.id, params.actorUid);
    if (!hasMinClubRole(rel.memberRole, 'OFFICER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_CREATE_ALBUM', '仅社团干事及以上可创建精选作品集');
    }
    if (club.status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法新增作品集');
    }

    const now = Date.now();
    const res = db
      .prepare(
        `INSERT INTO club_albums (
           club_id, title, description, cover_url, media_urls, like_count, sort_order, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`
      )
      .run(
        club.id,
        title,
        String(params.description || '').trim().slice(0, 400) || null,
        coverUrl,
        JSON.stringify(finalMediaUrls),
        sortOrder,
        params.actorUid,
        now
      );
    return Number(res.lastInsertRowid);
  });

  const db = getDb();
  const row = db.prepare('SELECT * FROM club_albums WHERE id = ?').get(albumId) as RawAlbumRow;
  return serializeAlbumRows(db, [row], params.actorUid)[0];
}

export function updateClubAlbum(params: {
  clubKey?: string | number;
  albumId: number;
  actorUid: string;
  isSysAdmin?: boolean;
  patch: {
    title?: string;
    description?: string | null;
    coverUrl?: string;
    mediaUrls?: string[];
    sortOrder?: number;
  };
}): ClubAlbumDTO {
  const isSysAdmin = Boolean(params.isSysAdmin);
  runTransaction((db) => {
    const album = db
      .prepare('SELECT * FROM club_albums WHERE id = ? LIMIT 1')
      .get(params.albumId) as RawAlbumRow | undefined;
    if (!album) {
      throw new ClubHttpError(404, 'ALBUM_NOT_FOUND', '未找到该作品集');
    }
    const club =
      params.clubKey !== undefined && String(params.clubKey).trim() !== ''
        ? requireClubRow(db, params.clubKey)
        : requireClubRow(db, album.club_id);
    if (club.id !== album.club_id) {
      throw new ClubHttpError(404, 'ALBUM_NOT_FOUND', '该作品集不属于当前社团');
    }
    const rel = getViewerMembership(db, album.club_id, params.actorUid);
    if (!hasMinClubRole(rel.memberRole, 'OFFICER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_UPDATE_ALBUM', '仅社团干事及以上可编辑精选作品集');
    }
    if (club.status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法修改作品集');
    }

    const p = params.patch || {};
    const nextTitle = p.title !== undefined ? String(p.title).trim() : album.title;
    if (!nextTitle || nextTitle.length > 80) {
      throw new ClubHttpError(400, 'INVALID_ALBUM_TITLE', '作品集标题不能为空且不超过 80 字');
    }
    const nextDesc =
      p.description !== undefined
        ? String(p.description || '').trim().slice(0, 400) || null
        : album.description;
    const nextMedia =
      p.mediaUrls !== undefined
        ? sanitizeMediaUrls(p.mediaUrls, 30)
        : safeParseJsonArray(album.media_urls);
    const nextCover =
      p.coverUrl !== undefined
        ? sanitizeClubUrlOrThrow(p.coverUrl, { maxLength: 1024 }) || nextMedia[0] || album.cover_url
        : album.cover_url;
    const nextSort =
      p.sortOrder !== undefined && Number.isFinite(Number(p.sortOrder))
        ? Math.trunc(Number(p.sortOrder))
        : album.sort_order;

    db.prepare(
      `UPDATE club_albums
       SET title = ?, description = ?, cover_url = ?, media_urls = ?, sort_order = ?
       WHERE id = ?`
    ).run(
      nextTitle,
      nextDesc,
      nextCover,
      JSON.stringify(nextMedia.length > 0 ? nextMedia : [nextCover]),
      nextSort,
      album.id
    );
  });

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM club_albums WHERE id = ?')
    .get(params.albumId) as RawAlbumRow;
  return serializeAlbumRows(db, [row], params.actorUid)[0];
}

export function deleteClubAlbum(params: {
  clubKey?: string | number;
  albumId: number;
  actorUid: string;
  isSysAdmin?: boolean;
}): { deleted: true; albumId: number } {
  const isSysAdmin = Boolean(params.isSysAdmin);
  runTransaction((db) => {
    const album = db
      .prepare('SELECT id, club_id FROM club_albums WHERE id = ? LIMIT 1')
      .get(params.albumId) as { id: number; club_id: number } | undefined;
    if (!album) {
      throw new ClubHttpError(404, 'ALBUM_NOT_FOUND', '未找到该作品集');
    }
    const club =
      params.clubKey !== undefined && String(params.clubKey).trim() !== ''
        ? requireClubRow(db, params.clubKey)
        : requireClubRow(db, album.club_id);
    if (club.id !== album.club_id) {
      throw new ClubHttpError(404, 'ALBUM_NOT_FOUND', '该作品集不属于当前社团');
    }
    const rel = getViewerMembership(db, album.club_id, params.actorUid);
    if (!hasMinClubRole(rel.memberRole, 'OFFICER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_DELETE_ALBUM', '仅社团干事及以上可删除精选作品集');
    }
    if (club.status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法删除作品集');
    }
    db.prepare('DELETE FROM club_album_likes WHERE album_id = ?').run(album.id);
    db.prepare('DELETE FROM club_albums WHERE id = ?').run(album.id);
  });
  return { deleted: true, albumId: params.albumId };
}

export function toggleLikeClubAlbum(params: {
  albumId: number;
  userId: string;
}): { liked: boolean; likeCount: number } {
  return runTransaction((db) => {
    const album = db
      .prepare(
        `SELECT a.id, c.status AS club_status
         FROM club_albums a
         INNER JOIN clubs c ON c.id = a.club_id
         WHERE a.id = ?
         LIMIT 1`
      )
      .get(params.albumId) as { id: number; club_status: string } | undefined;
    if (!album) {
      throw new ClubHttpError(404, 'ALBUM_NOT_FOUND', '未找到该作品集');
    }
    if (album.club_status === 'ARCHIVED') {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法互动');
    }

    const existing = db
      .prepare('SELECT 1 FROM club_album_likes WHERE album_id = ? AND user_id = ? LIMIT 1')
      .get(album.id, params.userId);
    let liked = false;
    if (existing) {
      db.prepare('DELETE FROM club_album_likes WHERE album_id = ? AND user_id = ?').run(
        album.id,
        params.userId
      );
      liked = false;
    } else {
      db.prepare(
        'INSERT INTO club_album_likes (album_id, user_id, created_at) VALUES (?, ?, ?)'
      ).run(album.id, params.userId, Date.now());
      liked = true;
    }

    const row = db
      .prepare('SELECT COUNT(*) AS cnt FROM club_album_likes WHERE album_id = ?')
      .get(album.id) as { cnt: number };
    const likeCount = Number(row?.cnt) || 0;
    db.prepare('UPDATE club_albums SET like_count = ? WHERE id = ?').run(likeCount, album.id);
    return { liked, likeCount };
  });
}

// =========================================================================
// 3. 社团活动排期、名额报名与签到核销
// =========================================================================

const VALID_EVENT_STATUS = new Set<ClubEventStatus>(['UPCOMING', 'ONGOING', 'ENDED', 'CANCELLED']);

function serializeEventRows(
  db: Database.Database,
  rows: RawEventRow[],
  viewerUid: string | null
): ClubEventDTO[] {
  if (rows.length === 0) return [];
  const creatorUids = rows.map((r) => r.creator_id);
  const hydrated = hydrateAuthorsAndAffiliations(db, creatorUids);

  const rsvpMap = new Map<number, ClubRsvpStatus>();
  if (viewerUid) {
    const placeholders = rows.map(() => '?').join(',');
    const rsvpRows = db
      .prepare(
        `SELECT event_id, status FROM club_event_rsvps
         WHERE user_id = ? AND event_id IN (${placeholders})`
      )
      .all(viewerUid, ...rows.map((r) => r.id)) as Array<{ event_id: number; status: string }>;
    for (const rr of rsvpRows) {
      if (rr.status === 'GOING' || rr.status === 'CANCELLED' || rr.status === 'CHECKED_IN') {
        rsvpMap.set(rr.event_id, rr.status);
      }
    }
  }

  return rows.map((r) => ({
    id: r.id,
    clubId: r.club_id,
    creatorId: r.creator_id,
    creator: hydrated.get(r.creator_id)?.author ?? null,
    title: r.title,
    description: r.description || '',
    coverUrl: r.cover_url ?? null,
    location: r.location,
    startTime: Number(r.start_time) || 0,
    endTime: Number(r.end_time) || 0,
    visibility: r.visibility === 'MEMBERS_ONLY' ? 'MEMBERS_ONLY' : 'PUBLIC',
    maxParticipants: r.max_participants !== null ? Number(r.max_participants) : null,
    participantCount: Number(r.participant_count) || 0,
    status: VALID_EVENT_STATUS.has(r.status as ClubEventStatus)
      ? (r.status as ClubEventStatus)
      : 'UPCOMING',
    viewerRsvpStatus: rsvpMap.get(r.id) ?? null,
    createdAt: Number(r.created_at) || 0
  }));
}

export function listClubEvents(params: {
  clubKey: string | number;
  viewerUid?: string | null;
  isSysAdmin?: boolean;
}): ClubEventDTO[] {
  const db = getDb();
  const club = requireClubRow(db, params.clubKey);
  const viewerUid = params.viewerUid?.trim() || null;
  const isSysAdmin = Boolean(params.isSysAdmin);

  if (club.status === 'ARCHIVED' && !isSysAdmin) {
    throw new ClubHttpError(404, 'CLUB_ARCHIVED', '该社团已归档');
  }

  const rel = getViewerMembership(db, club.id, viewerUid);
  const canSeeInternal = isFormalMemberRole(rel.memberRole) || isSysAdmin;

  const where = canSeeInternal
    ? 'club_id = ?'
    : "club_id = ? AND visibility = 'PUBLIC'";

  const rows = db
    .prepare(
      `SELECT * FROM club_events
       WHERE ${where}
       ORDER BY
         CASE status
           WHEN 'ONGOING' THEN 0
           WHEN 'UPCOMING' THEN 1
           WHEN 'ENDED' THEN 2
           ELSE 3
         END ASC,
         start_time ASC,
         id DESC`
    )
    .all(club.id) as RawEventRow[];

  return serializeEventRows(db, rows, viewerUid);
}

export function createClubEvent(params: {
  clubKey: string | number;
  actorUid: string;
  isSysAdmin?: boolean;
  title: string;
  description?: string;
  coverUrl?: string | null;
  location: string;
  startTime: number;
  endTime: number;
  visibility?: ClubVisibility;
  maxParticipants?: number | null;
}): ClubEventDTO {
  const title = String(params.title || '').trim();
  const location = String(params.location || '').trim();
  if (!title || title.length > 100) {
    throw new ClubHttpError(400, 'INVALID_EVENT_TITLE', '活动标题不能为空且不超过 100 字');
  }
  if (!location || location.length > 160) {
    throw new ClubHttpError(400, 'INVALID_EVENT_LOCATION', '活动地点不能为空且不超过 160 字');
  }

  const startTime = Number(params.startTime);
  const endTime = Number(params.endTime);
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime < startTime) {
    throw new ClubHttpError(400, 'INVALID_EVENT_TIME', '请填写合理的活动起止时间');
  }

  const visibility = normalizeVisibility(params.visibility);
  let maxParticipants: number | null = null;
  if (
    params.maxParticipants !== undefined &&
    params.maxParticipants !== null &&
    String(params.maxParticipants) !== ''
  ) {
    const m = Math.trunc(Number(params.maxParticipants));
    if (!Number.isFinite(m) || m < 1) {
      throw new ClubHttpError(400, 'INVALID_MAX_PARTICIPANTS', '报名人数上限必须大于等于 1 或留空表示不限');
    }
    maxParticipants = m;
  }

  const safeCoverUrl = sanitizeClubUrlOrThrow(params.coverUrl, { maxLength: 1024 });

  const isSysAdmin = Boolean(params.isSysAdmin);
  const eventId = runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    if (club.status !== 'ACTIVE') {
      throw new ClubHttpError(400, 'CLUB_NOT_ACTIVE', '社团未激活，无法发起活动');
    }
    const rel = getViewerMembership(db, club.id, params.actorUid);
    if (!hasMinClubRole(rel.memberRole, 'OFFICER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_CREATE_EVENT', '仅社团干事及以上可发起活动');
    }

    const now = Date.now();
    const res = db
      .prepare(
        `INSERT INTO club_events (
           club_id, creator_id, title, description, cover_url, location,
           start_time, end_time, visibility, max_participants, participant_count, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'UPCOMING', ?)`
      )
      .run(
        club.id,
        params.actorUid,
        title,
        String(params.description || '').trim().slice(0, 3000),
        safeCoverUrl,
        location,
        Math.trunc(startTime),
        Math.trunc(endTime),
        visibility,
        maxParticipants,
        now
      );
    return Number(res.lastInsertRowid);
  });

  const db = getDb();
  const row = db.prepare('SELECT * FROM club_events WHERE id = ?').get(eventId) as RawEventRow;
  return serializeEventRows(db, [row], params.actorUid)[0];
}

export function updateClubEvent(params: {
  clubKey?: string | number;
  eventId: number;
  actorUid: string;
  isSysAdmin?: boolean;
  patch: Partial<{
    title: string;
    description: string;
    coverUrl: string | null;
    location: string;
    startTime: number;
    endTime: number;
    visibility: ClubVisibility;
    maxParticipants: number | null;
    status: ClubEventStatus;
  }>;
}): ClubEventDTO {
  const isSysAdmin = Boolean(params.isSysAdmin);
  runTransaction((db) => {
    const ev = db
      .prepare('SELECT * FROM club_events WHERE id = ? LIMIT 1')
      .get(params.eventId) as RawEventRow | undefined;
    if (!ev) {
      throw new ClubHttpError(404, 'EVENT_NOT_FOUND', '未找到该活动');
    }
    const club =
      params.clubKey !== undefined && String(params.clubKey).trim() !== ''
        ? requireClubRow(db, params.clubKey)
        : requireClubRow(db, ev.club_id);
    if (club.id !== ev.club_id) {
      throw new ClubHttpError(404, 'EVENT_NOT_FOUND', '该活动不属于当前社团');
    }
    const rel = getViewerMembership(db, ev.club_id, params.actorUid);
    if (!hasMinClubRole(rel.memberRole, 'OFFICER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_UPDATE_EVENT', '仅社团干事及以上可修改活动');
    }
    if (club.status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法修改活动');
    }

    const p = params.patch || {};
    const nextTitle = p.title !== undefined ? String(p.title).trim() : ev.title;
    if (!nextTitle || nextTitle.length > 100) {
      throw new ClubHttpError(400, 'INVALID_EVENT_TITLE', '活动标题不能为空且不超过 100 字');
    }
    const nextDesc =
      p.description !== undefined
        ? String(p.description || '').trim().slice(0, 3000)
        : ev.description;
    const nextCover =
      p.coverUrl !== undefined
        ? sanitizeClubUrlOrThrow(p.coverUrl, { maxLength: 1024 })
        : ev.cover_url;
    const nextLoc = p.location !== undefined ? String(p.location).trim() : ev.location;
    if (!nextLoc || nextLoc.length > 160) {
      throw new ClubHttpError(400, 'INVALID_EVENT_LOCATION', '活动地点不能为空且不超过 160 字');
    }
    const nextStart = p.startTime !== undefined ? Math.trunc(Number(p.startTime)) : ev.start_time;
    const nextEnd = p.endTime !== undefined ? Math.trunc(Number(p.endTime)) : ev.end_time;
    if (!Number.isFinite(nextStart) || !Number.isFinite(nextEnd) || nextEnd < nextStart) {
      throw new ClubHttpError(400, 'INVALID_EVENT_TIME', '活动结束时间不能早于开始时间');
    }
    const nextVis =
      p.visibility !== undefined
        ? normalizeVisibility(p.visibility)
        : (ev.visibility as ClubVisibility);
    let nextMax = ev.max_participants;
    if (p.maxParticipants !== undefined) {
      if (p.maxParticipants === null || String(p.maxParticipants) === '') {
        nextMax = null;
      } else {
        const m = Math.trunc(Number(p.maxParticipants));
        if (!Number.isFinite(m) || m < 1) {
          throw new ClubHttpError(400, 'INVALID_MAX_PARTICIPANTS', '无效的报名人数上限');
        }
        nextMax = m;
      }
    }
    let nextStatus = ev.status as ClubEventStatus;
    if (p.status !== undefined) {
      const s = String(p.status).trim().toUpperCase() as ClubEventStatus;
      if (!VALID_EVENT_STATUS.has(s)) {
        throw new ClubHttpError(400, 'INVALID_EVENT_STATUS', '无效的活动状态');
      }
      nextStatus = s;
    }

    db.prepare(
      `UPDATE club_events
       SET title = ?, description = ?, cover_url = ?, location = ?,
           start_time = ?, end_time = ?, visibility = ?, max_participants = ?, status = ?
       WHERE id = ?`
    ).run(
      nextTitle,
      nextDesc,
      nextCover,
      nextLoc,
      nextStart,
      nextEnd,
      nextVis,
      nextMax,
      nextStatus,
      ev.id
    );
  });

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM club_events WHERE id = ?')
    .get(params.eventId) as RawEventRow;
  return serializeEventRows(db, [row], params.actorUid)[0];
}

export function rsvpClubEvent(params: {
  eventId: number;
  userId: string;
  isSysAdmin?: boolean;
  action: 'JOIN' | 'CANCEL';
  note?: string | null;
}): ClubEventDTO {
  const isSysAdmin = Boolean(params.isSysAdmin);
  runTransaction((db) => {
    const ev = db
      .prepare(
        `SELECT e.*, c.status AS club_status
         FROM club_events e
         INNER JOIN clubs c ON c.id = e.club_id
         WHERE e.id = ?
         LIMIT 1`
      )
      .get(params.eventId) as (RawEventRow & { club_status: string }) | undefined;
    if (!ev) {
      throw new ClubHttpError(404, 'EVENT_NOT_FOUND', '未找到该社团活动');
    }
    if (ev.club_status !== 'ACTIVE') {
      throw new ClubHttpError(400, 'CLUB_NOT_ACTIVE', '社团当前未激活');
    }

    if (ev.visibility === 'MEMBERS_ONLY') {
      const rel = getViewerMembership(db, ev.club_id, params.userId);
      if (!isFormalMemberRole(rel.memberRole) && !isSysAdmin) {
        throw new ClubHttpError(403, 'FORBIDDEN_MEMBERS_ONLY', '该活动仅限本社正式成员报名参加');
      }
    }

    const existing = db
      .prepare('SELECT id, status FROM club_event_rsvps WHERE event_id = ? AND user_id = ? LIMIT 1')
      .get(ev.id, params.userId) as { id: number; status: string } | undefined;

    if (params.action === 'CANCEL') {
      if (existing && existing.status !== 'CANCELLED') {
        db.prepare("UPDATE club_event_rsvps SET status = 'CANCELLED' WHERE id = ?").run(
          existing.id
        );
      }
    } else {
      if (ev.status === 'ENDED' || ev.status === 'CANCELLED') {
        throw new ClubHttpError(400, 'EVENT_CLOSED', '该活动已结束或已取消，停止报名');
      }
      const alreadyActive =
        existing && (existing.status === 'GOING' || existing.status === 'CHECKED_IN');
      if (!alreadyActive && ev.max_participants !== null) {
        const cntRow = db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM club_event_rsvps WHERE event_id = ? AND status IN ('GOING', 'CHECKED_IN')"
          )
          .get(ev.id) as { cnt: number };
        if ((Number(cntRow?.cnt) || 0) >= ev.max_participants) {
          throw new ClubHttpError(400, 'EVENT_FULL', '当前活动报名名额已满');
        }
      }

      const cleanNote = String(params.note || '').trim().slice(0, 200) || null;
      const now = Date.now();
      if (!existing) {
        db.prepare(
          `INSERT INTO club_event_rsvps (event_id, user_id, note, status, checked_in_at, created_at)
           VALUES (?, ?, ?, 'GOING', NULL, ?)`
        ).run(ev.id, params.userId, cleanNote, now);
      } else if (existing.status === 'CANCELLED') {
        db.prepare(
          `UPDATE club_event_rsvps
           SET status = 'GOING', note = COALESCE(?, note), checked_in_at = NULL
           WHERE id = ?`
        ).run(cleanNote, existing.id);
      }
    }

    const activeRow = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM club_event_rsvps WHERE event_id = ? AND status IN ('GOING', 'CHECKED_IN')"
      )
      .get(ev.id) as { cnt: number };
    db.prepare('UPDATE club_events SET participant_count = ? WHERE id = ?').run(
      Number(activeRow?.cnt) || 0,
      ev.id
    );
  });

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM club_events WHERE id = ?')
    .get(params.eventId) as RawEventRow;
  return serializeEventRows(db, [row], params.userId)[0];
}

export function listClubEventRsvps(params: {
  eventId: number;
  actorUid: string;
  isSysAdmin?: boolean;
}): ClubRsvpDTO[] {
  const db = getDb();
  const isSysAdmin = Boolean(params.isSysAdmin);
  const ev = db
    .prepare('SELECT id, club_id FROM club_events WHERE id = ? LIMIT 1')
    .get(params.eventId) as { id: number; club_id: number } | undefined;
  if (!ev) {
    throw new ClubHttpError(404, 'EVENT_NOT_FOUND', '未找到该社团活动');
  }

  const actorRel = getViewerMembership(db, ev.club_id, params.actorUid);
  if (!hasMinClubRole(actorRel.memberRole, 'OFFICER', isSysAdmin)) {
    throw new ClubHttpError(403, 'FORBIDDEN_VIEW_RSVPS', '仅社团干事及以上可查看活动报名名单');
  }
  const canViewRealName = hasMinClubRole(actorRel.memberRole, 'VICE_LEADER', isSysAdmin);

  const rows = db
    .prepare(
      `SELECT
         r.id, r.event_id, r.user_id, r.note, r.status, r.checked_in_at, r.created_at,
         m.real_name_note
       FROM club_event_rsvps r
       LEFT JOIN club_memberships m
         ON m.club_id = ? AND m.user_id = r.user_id
       WHERE r.event_id = ?
         AND r.status IN ('GOING', 'CHECKED_IN')
       ORDER BY
         CASE r.status WHEN 'CHECKED_IN' THEN 1 ELSE 0 END ASC,
         r.created_at ASC`
    )
    .all(ev.club_id, ev.id) as Array<{
    id: number;
    event_id: number;
    user_id: string;
    note: string | null;
    status: string;
    checked_in_at: number | null;
    created_at: number;
    real_name_note: string | null;
  }>;

  if (rows.length === 0) return [];
  const hydrated = hydrateAuthorsAndAffiliations(
    db,
    rows.map((r) => r.user_id),
    ev.club_id
  );

  return rows.map((r) => {
    const dto: ClubRsvpDTO = {
      id: r.id,
      eventId: r.event_id,
      userId: r.user_id,
      note: r.note ?? null,
      status: r.status === 'CHECKED_IN' ? 'CHECKED_IN' : 'GOING',
      checkedInAt: r.checked_in_at ?? null,
      createdAt: Number(r.created_at) || 0,
      user: hydrated.get(r.user_id)?.author ?? toAuthorBrief(null, r.user_id)
    };
    if (canViewRealName) {
      dto.realNameNote = r.real_name_note ?? null;
    }
    return dto;
  });
}

export function checkinClubEventRsvp(params: {
  eventId: number;
  actorUid: string;
  targetUid: string;
  isSysAdmin?: boolean;
  undo?: boolean;
}): ClubRsvpDTO {
  const isSysAdmin = Boolean(params.isSysAdmin);
  runTransaction((db) => {
    const ev = db
      .prepare(
        `SELECT e.id, e.club_id, c.status AS club_status
         FROM club_events e
         INNER JOIN clubs c ON c.id = e.club_id
         WHERE e.id = ?
         LIMIT 1`
      )
      .get(params.eventId) as { id: number; club_id: number; club_status: string } | undefined;
    if (!ev) {
      throw new ClubHttpError(404, 'EVENT_NOT_FOUND', '未找到该社团活动');
    }
    const actorRel = getViewerMembership(db, ev.club_id, params.actorUid);
    if (!hasMinClubRole(actorRel.memberRole, 'OFFICER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_CHECKIN', '仅社团干事及以上可执行活动签到核销');
    }
    if (ev.club_status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法执行签到核销');
    }

    const rsvp = db
      .prepare(
        "SELECT id FROM club_event_rsvps WHERE event_id = ? AND user_id = ? AND status IN ('GOING', 'CHECKED_IN') LIMIT 1"
      )
      .get(ev.id, params.targetUid) as { id: number } | undefined;
    if (!rsvp) {
      throw new ClubHttpError(404, 'RSVP_NOT_FOUND', '该用户尚未报名本次活动');
    }

    if (params.undo) {
      db.prepare(
        "UPDATE club_event_rsvps SET status = 'GOING', checked_in_at = NULL WHERE id = ?"
      ).run(rsvp.id);
    } else {
      db.prepare(
        "UPDATE club_event_rsvps SET status = 'CHECKED_IN', checked_in_at = ? WHERE id = ?"
      ).run(Date.now(), rsvp.id);
    }
  });

  const allRsvps = listClubEventRsvps({
    eventId: params.eventId,
    actorUid: params.actorUid,
    isSysAdmin
  });
  const found = allRsvps.find((r) => r.userId === params.targetUid);
  if (!found) {
    throw new ClubHttpError(404, 'RSVP_NOT_FOUND', '核销记录读取失败');
  }
  return found;
}

// =========================================================================
// 4. 公开/匿名招新问答 (Q&A)
// =========================================================================

export function listClubQuestions(params: {
  clubKey: string | number;
  viewerUid?: string | null;
  isSysAdmin?: boolean;
  includeHiddenForManage?: boolean;
}): ClubQuestionDTO[] {
  const db = getDb();
  const club = requireClubRow(db, params.clubKey);
  const viewerUid = params.viewerUid?.trim() || null;
  const isSysAdmin = Boolean(params.isSysAdmin);

  if (club.status === 'ARCHIVED' && !isSysAdmin) {
    throw new ClubHttpError(404, 'CLUB_ARCHIVED', '该社团已归档');
  }

  const rel = getViewerMembership(db, club.id, viewerUid);
  const isOfficerPlus = hasMinClubRole(rel.memberRole, 'OFFICER', isSysAdmin);

  let rows: RawQuestionRow[];
  if (isOfficerPlus) {
    const statusClause = params.includeHiddenForManage
      ? "status IN ('PENDING', 'ANSWERED', 'HIDDEN')"
      : "status IN ('PENDING', 'ANSWERED')";
    rows = db
      .prepare(
        `SELECT * FROM club_questions
         WHERE club_id = ? AND ${statusClause}
         ORDER BY is_pinned DESC, CASE status WHEN 'PENDING' THEN 0 ELSE 1 END ASC, id DESC`
      )
      .all(club.id) as RawQuestionRow[];
  } else if (viewerUid) {
    rows = db
      .prepare(
        `SELECT * FROM club_questions
         WHERE club_id = ?
           AND (status = 'ANSWERED' OR (status = 'PENDING' AND asker_id = ?))
         ORDER BY is_pinned DESC, id DESC`
      )
      .all(club.id, viewerUid) as RawQuestionRow[];
  } else {
    rows = db
      .prepare(
        `SELECT * FROM club_questions
         WHERE club_id = ? AND status = 'ANSWERED'
         ORDER BY is_pinned DESC, id DESC`
      )
      .all(club.id) as RawQuestionRow[];
  }

  if (rows.length === 0) return [];

  const uidsToHydrate: string[] = [];
  for (const r of rows) {
    if (r.answered_by) uidsToHydrate.push(r.answered_by);
    if (r.is_anonymous === 0 || isSysAdmin) {
      uidsToHydrate.push(r.asker_id);
    }
  }
  const hydrated = hydrateAuthorsAndAffiliations(db, uidsToHydrate, club.id);

  return rows.map((r) =>
    serializeClubQuestion(r, {
      askerBrief: hydrated.get(r.asker_id)?.author ?? null,
      askerAffiliation: hydrated.get(r.asker_id)?.affiliation ?? null,
      answererBrief: r.answered_by ? hydrated.get(r.answered_by)?.author ?? null : null,
      isSysAdmin
    })
  );
}

export function createClubQuestion(params: {
  clubKey: string | number;
  askerUid: string;
  isAnonymous?: boolean;
  question: string;
}): ClubQuestionDTO {
  const questionText = String(params.question || '').trim();
  if (!questionText || questionText.length > 800) {
    throw new ClubHttpError(400, 'INVALID_QUESTION', '提问内容不能为空且不超过 800 字');
  }
  const isAnonymous = Boolean(params.isAnonymous);

  const { qId, clubId } = runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    if (club.status !== 'ACTIVE') {
      throw new ClubHttpError(400, 'CLUB_NOT_ACTIVE', '当前社团未激活，暂不接受提问');
    }
    const now = Date.now();
    const res = db
      .prepare(
        `INSERT INTO club_questions (
           club_id, asker_id, is_anonymous, question, answer, answered_by, is_pinned, status, created_at, answered_at
         ) VALUES (?, ?, ?, ?, NULL, NULL, 0, 'PENDING', ?, NULL)`
      )
      .run(club.id, params.askerUid, isAnonymous ? 1 : 0, questionText, now);
    return { qId: Number(res.lastInsertRowid), clubId: club.id };
  });

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM club_questions WHERE id = ?')
    .get(qId) as RawQuestionRow;
  const hydrated = isAnonymous
    ? new Map()
    : hydrateAuthorsAndAffiliations(db, [params.askerUid], clubId);

  return serializeClubQuestion(row, {
    askerBrief: hydrated.get(params.askerUid)?.author ?? null,
    askerAffiliation: hydrated.get(params.askerUid)?.affiliation ?? null,
    answererBrief: null,
    isSysAdmin: false
  });
}

export function answerOrManageClubQuestion(params: {
  clubKey?: string | number;
  questionId: number;
  actorUid: string;
  isSysAdmin?: boolean;
  answer?: string;
  isPinned?: boolean;
  status?: ClubQuestionStatus;
}): ClubQuestionDTO {
  const isSysAdmin = Boolean(params.isSysAdmin);
  const clubId = runTransaction((db) => {
    const q = db
      .prepare('SELECT * FROM club_questions WHERE id = ? LIMIT 1')
      .get(params.questionId) as RawQuestionRow | undefined;
    if (!q) {
      throw new ClubHttpError(404, 'QUESTION_NOT_FOUND', '未找到该招新提问');
    }
    const club =
      params.clubKey !== undefined && String(params.clubKey).trim() !== ''
        ? requireClubRow(db, params.clubKey)
        : requireClubRow(db, q.club_id);
    if (club.id !== q.club_id) {
      throw new ClubHttpError(404, 'QUESTION_NOT_FOUND', '该提问不属于当前社团');
    }
    const rel = getViewerMembership(db, q.club_id, params.actorUid);
    if (!hasMinClubRole(rel.memberRole, 'OFFICER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_ANSWER_QUESTION', '仅社团干事及以上可回复或管理招新提问');
    }
    if (club.status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法回复或修改提问');
    }

    let nextAnswer = q.answer;
    let nextAnsweredBy = q.answered_by;
    let nextAnsweredAt = q.answered_at;
    let nextStatus = q.status as ClubQuestionStatus;

    if (params.answer !== undefined) {
      const trimmed = String(params.answer || '').trim();
      if (!trimmed || trimmed.length > 2000) {
        throw new ClubHttpError(400, 'INVALID_ANSWER', '回复内容不能为空且不超过 2000 字');
      }
      nextAnswer = trimmed;
      nextAnsweredBy = params.actorUid;
      nextAnsweredAt = Date.now();
      nextStatus = 'ANSWERED';
    }

    if (params.status !== undefined) {
      const s = String(params.status).trim().toUpperCase() as ClubQuestionStatus;
      if (s !== 'PENDING' && s !== 'ANSWERED' && s !== 'HIDDEN') {
        throw new ClubHttpError(400, 'INVALID_QUESTION_STATUS', '无效的提问状态');
      }
      nextStatus = s;
    }

    const nextPinned =
      typeof params.isPinned === 'boolean' ? (params.isPinned ? 1 : 0) : q.is_pinned;

    db.prepare(
      `UPDATE club_questions
       SET answer = ?, answered_by = ?, is_pinned = ?, status = ?, answered_at = ?
       WHERE id = ?`
    ).run(nextAnswer, nextAnsweredBy, nextPinned, nextStatus, nextAnsweredAt, q.id);

    return q.club_id;
  });

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM club_questions WHERE id = ?')
    .get(params.questionId) as RawQuestionRow;
  const uids: string[] = [];
  if (row.answered_by) uids.push(row.answered_by);
  if (row.is_anonymous === 0 || isSysAdmin) uids.push(row.asker_id);
  const hydrated = hydrateAuthorsAndAffiliations(db, uids, clubId);

  return serializeClubQuestion(row, {
    askerBrief: hydrated.get(row.asker_id)?.author ?? null,
    askerAffiliation: hydrated.get(row.asker_id)?.affiliation ?? null,
    answererBrief: row.answered_by ? hydrated.get(row.answered_by)?.author ?? null : null,
    isSysAdmin
  });
}

// =========================================================================
// 5. 社团内部专属通知、强提醒弹窗与已读/未读回执
// =========================================================================

function countClubFormalMembers(db: Database.Database, clubId: number): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM club_memberships
       WHERE club_id = ? AND member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER')`
    )
    .get(clubId) as { cnt: number };
  return Number(row?.cnt) || 0;
}

export function listClubAnnouncements(params: {
  clubKey: string | number;
  viewerUid: string;
  isSysAdmin?: boolean;
}): ClubAnnouncementDTO[] {
  const db = getDb();
  const club = requireClubRow(db, params.clubKey);
  const isSysAdmin = Boolean(params.isSysAdmin);
  if (club.status === 'ARCHIVED' && !isSysAdmin) {
    throw new ClubHttpError(404, 'CLUB_ARCHIVED', '该社团已归档');
  }
  const rel = getViewerMembership(db, club.id, params.viewerUid);

  if (!isFormalMemberRole(rel.memberRole) && !isSysAdmin) {
    throw new ClubHttpError(403, 'FORBIDDEN_MEMBERS_ONLY', '仅本社正式成员可查看内部通知');
  }

  const rows = db
    .prepare(
      `SELECT * FROM club_announcements
       WHERE club_id = ?
       ORDER BY is_pinned DESC, id DESC`
    )
    .all(club.id) as RawAnnouncementRow[];
  if (rows.length === 0) return [];

  const totalMembers = countClubFormalMembers(db, club.id);
  const hydrated = hydrateAuthorsAndAffiliations(
    db,
    rows.map((r) => r.author_id),
    club.id
  );

  const annIds = rows.map((r) => r.id);
  const annPlaceholders = annIds.map(() => '?').join(',');
  const liveAckMap = new Map<number, number>();
  const liveAckRows = db
    .prepare(
      `SELECT r.announcement_id, COUNT(*) AS cnt
       FROM club_announcement_reads r
       INNER JOIN club_memberships m
         ON m.club_id = ?
        AND m.user_id = r.user_id
        AND m.member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER')
       WHERE r.announcement_id IN (${annPlaceholders})
       GROUP BY r.announcement_id`
    )
    .all(club.id, ...annIds) as Array<{ announcement_id: number; cnt: number }>;
  for (const lar of liveAckRows) {
    liveAckMap.set(lar.announcement_id, Number(lar.cnt) || 0);
  }

  const ackedIds = new Set<number>();
  if (params.viewerUid) {
    const readRows = db
      .prepare(
        `SELECT announcement_id FROM club_announcement_reads
         WHERE user_id = ? AND announcement_id IN (${annPlaceholders})`
      )
      .all(params.viewerUid, ...annIds) as Array<{ announcement_id: number }>;
    for (const rr of readRows) {
      ackedIds.add(rr.announcement_id);
    }
  }

  return rows.map((r) => ({
    id: r.id,
    clubId: r.club_id,
    authorId: r.author_id,
    author: hydrated.get(r.author_id)?.author ?? null,
    title: r.title,
    content: r.content,
    eventTime: r.event_time ?? null,
    eventLocation: r.event_location ?? null,
    isPopup: r.is_popup === 1,
    isPinned: r.is_pinned === 1,
    ackCount: liveAckMap.get(r.id) ?? 0,
    totalMembers,
    viewerAcked: ackedIds.has(r.id),
    createdAt: Number(r.created_at) || 0
  }));
}

export function createClubAnnouncement(params: {
  clubKey: string | number;
  actorUid: string;
  isSysAdmin?: boolean;
  title: string;
  content: string;
  eventTime?: string | null;
  eventLocation?: string | null;
  isPopup?: boolean;
  isPinned?: boolean;
}): ClubAnnouncementDTO {
  const title = String(params.title || '').trim();
  const content = String(params.content || '').trim();
  if (!title || title.length > 100) {
    throw new ClubHttpError(400, 'INVALID_ANNOUNCEMENT_TITLE', '通知标题不能为空且不超过 100 字');
  }
  if (!content || content.length > 3000) {
    throw new ClubHttpError(400, 'INVALID_ANNOUNCEMENT_CONTENT', '通知内容不能为空且不超过 3000 字');
  }

  const isSysAdmin = Boolean(params.isSysAdmin);
  const { annId, clubId } = runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    if (club.status !== 'ACTIVE') {
      throw new ClubHttpError(400, 'CLUB_NOT_ACTIVE', '社团未激活，无法发布内部通知');
    }
    const rel = getViewerMembership(db, club.id, params.actorUid);
    if (!hasMinClubRole(rel.memberRole, 'VICE_LEADER', isSysAdmin)) {
      throw new ClubHttpError(
        403,
        'FORBIDDEN_CREATE_ANNOUNCEMENT',
        '仅社团长或副社长可向全体社员发布内部通知'
      );
    }

    const now = Date.now();
    const res = db
      .prepare(
        `INSERT INTO club_announcements (
           club_id, author_id, title, content, event_time, event_location,
           is_popup, is_pinned, ack_count, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        club.id,
        params.actorUid,
        title,
        content,
        String(params.eventTime || '').trim().slice(0, 120) || null,
        String(params.eventLocation || '').trim().slice(0, 160) || null,
        params.isPopup ? 1 : 0,
        params.isPinned ? 1 : 0,
        now
      );
    return { annId: Number(res.lastInsertRowid), clubId: club.id };
  });

  const list = listClubAnnouncements({
    clubKey: clubId,
    viewerUid: params.actorUid,
    isSysAdmin: true
  });
  const created = list.find((a) => a.id === annId);
  if (!created) {
    throw new ClubHttpError(500, 'ANNOUNCEMENT_CREATE_ERROR', '内部通知创建后读取失败');
  }
  return created;
}

export function ackClubAnnouncement(params: {
  announcementId: number;
  userId: string;
  isSysAdmin?: boolean;
}): { announcementId: number; ackCount: number; viewerAcked: true } {
  const isSysAdmin = Boolean(params.isSysAdmin);
  return runTransaction((db) => {
    const ann = db
      .prepare(
        `SELECT a.id, a.club_id, c.status AS club_status
         FROM club_announcements a
         INNER JOIN clubs c ON c.id = a.club_id
         WHERE a.id = ?
         LIMIT 1`
      )
      .get(params.announcementId) as
      | { id: number; club_id: number; club_status: string }
      | undefined;
    if (!ann) {
      throw new ClubHttpError(404, 'ANNOUNCEMENT_NOT_FOUND', '未找到该内部通知');
    }
    const rel = getViewerMembership(db, ann.club_id, params.userId);
    if (!isFormalMemberRole(rel.memberRole) && !isSysAdmin) {
      throw new ClubHttpError(403, 'FORBIDDEN_MEMBERS_ONLY', '仅本社正式成员可签署内部通知回执');
    }
    if (ann.club_status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法签署回执');
    }

    db.prepare(
      'INSERT OR IGNORE INTO club_announcement_reads (announcement_id, user_id, read_at) VALUES (?, ?, ?)'
    ).run(ann.id, params.userId, Date.now());

    // 统计当前正式社员中的已读人数并回写 ack_count
    const cntRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM club_announcement_reads r
         INNER JOIN club_memberships m
           ON m.club_id = ?
          AND m.user_id = r.user_id
          AND m.member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER')
         WHERE r.announcement_id = ?`
      )
      .get(ann.club_id, ann.id) as { cnt: number };
    const ackCount = Number(cntRow?.cnt) || 0;
    db.prepare('UPDATE club_announcements SET ack_count = ? WHERE id = ?').run(ackCount, ann.id);

    return {
      announcementId: ann.id,
      ackCount,
      viewerAcked: true
    };
  });
}

export function getClubAnnouncementReceipts(params: {
  announcementId: number;
  actorUid: string;
  isSysAdmin?: boolean;
}): ClubReceiptSummaryDTO {
  const db = getDb();
  const isSysAdmin = Boolean(params.isSysAdmin);
  const ann = db
    .prepare('SELECT id, club_id, title FROM club_announcements WHERE id = ? LIMIT 1')
    .get(params.announcementId) as { id: number; club_id: number; title: string } | undefined;
  if (!ann) {
    throw new ClubHttpError(404, 'ANNOUNCEMENT_NOT_FOUND', '未找到该内部通知');
  }

  const actorRel = getViewerMembership(db, ann.club_id, params.actorUid);
  if (!hasMinClubRole(actorRel.memberRole, 'OFFICER', isSysAdmin)) {
    throw new ClubHttpError(403, 'FORBIDDEN_VIEW_RECEIPTS', '仅社团干事及以上可查阅通知回执明细');
  }
  const canViewRealName = hasMinClubRole(actorRel.memberRole, 'VICE_LEADER', isSysAdmin);

  const memberRows = db
    .prepare(
      `SELECT
         m.user_id,
         m.member_role,
         m.title_label,
         m.real_name_note,
         r.read_at
       FROM club_memberships m
       LEFT JOIN club_announcement_reads r
         ON r.announcement_id = ? AND r.user_id = m.user_id
       WHERE m.club_id = ?
         AND m.member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER')
       ORDER BY
         CASE m.member_role
           WHEN 'LEADER' THEN 4
           WHEN 'VICE_LEADER' THEN 3
           WHEN 'OFFICER' THEN 2
           ELSE 1
         END DESC,
         m.id ASC`
    )
    .all(ann.id, ann.club_id) as Array<{
    user_id: string;
    member_role: string;
    title_label: string | null;
    real_name_note: string | null;
    read_at: number | null;
  }>;

  const hydrated = hydrateAuthorsAndAffiliations(
    db,
    memberRows.map((m) => m.user_id),
    ann.club_id
  );

  const readMembers: ClubReceiptMemberItemDTO[] = [];
  const unreadMembers: ClubReceiptMemberItemDTO[] = [];

  for (const m of memberRows) {
    const item: ClubReceiptMemberItemDTO = {
      userId: m.user_id,
      memberRole: normalizeClubRole(m.member_role),
      titleLabel: m.title_label ?? null,
      realNameNote: canViewRealName ? m.real_name_note ?? null : null,
      readAt: m.read_at ?? null,
      user: hydrated.get(m.user_id)?.author ?? toAuthorBrief(null, m.user_id)
    };
    if (m.read_at) {
      readMembers.push(item);
    } else {
      unreadMembers.push(item);
    }
  }

  return {
    announcementId: ann.id,
    clubId: ann.club_id,
    title: ann.title,
    ackCount: readMembers.length,
    totalMembers: memberRows.length,
    readMembers,
    unreadMembers
  };
}

export function listUnreadPopupAnnouncements(params: {
  userId: string;
  clubKey?: string | number;
}): UnreadPopupItemDTO[] {
  const userId = String(params.userId || '').trim();
  if (!userId) return [];

  const db = getDb();
  let filterClubId: number | null = null;
  if (params.clubKey !== undefined && String(params.clubKey).trim() !== '') {
    const targetClub = resolveClubByKey(db, params.clubKey);
    if (!targetClub) return [];
    filterClubId = targetClub.id;
  }

  const sqlArgs: Array<string | number> = [userId, userId];
  let clubFilterSql = '';
  if (filterClubId !== null) {
    clubFilterSql = 'AND a.club_id = ?';
    sqlArgs.push(filterClubId);
  }

  const rows = db
    .prepare(
      `SELECT
         a.id AS announcement_id,
         a.club_id,
         c.slug AS club_slug,
         c.name AS club_name,
         c.avatar_url AS club_avatar_url,
         c.custom_badge_url AS club_custom_badge_url,
         c.badge_color AS club_badge_color,
         a.title,
         a.content,
         a.event_time,
         a.event_location,
         a.created_at
       FROM club_announcements a
       INNER JOIN club_memberships m
         ON m.club_id = a.club_id
        AND m.user_id = ?
        AND m.member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER')
       INNER JOIN clubs c
         ON c.id = a.club_id
        AND c.status = 'ACTIVE'
       WHERE a.is_popup = 1
         AND NOT EXISTS (
           SELECT 1 FROM club_announcement_reads r
           WHERE r.announcement_id = a.id AND r.user_id = ?
         )
         ${clubFilterSql}
       ORDER BY a.id ASC`
    )
    .all(...sqlArgs) as Array<{
    announcement_id: number;
    club_id: number;
    club_slug: string;
    club_name: string;
    club_avatar_url: string | null;
    club_custom_badge_url: string | null;
    club_badge_color: string;
    title: string;
    content: string;
    event_time: string | null;
    event_location: string | null;
    created_at: number;
  }>;

  return rows.map((r) => ({
    announcementId: r.announcement_id,
    clubId: r.club_id,
    clubSlug: r.club_slug,
    clubName: r.club_name,
    clubAvatarUrl: r.club_avatar_url ?? null,
    clubCustomBadgeUrl: r.club_custom_badge_url ?? null,
    clubBadgeColor: r.club_badge_color || '#1D9BF0',
    title: r.title,
    content: r.content,
    eventTime: r.event_time ?? null,
    eventLocation: r.event_location ?? null,
    createdAt: Number(r.created_at) || 0
  }));
}
