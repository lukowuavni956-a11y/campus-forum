// src/lib/server/announcementStore.ts
// 公告 / 弹窗 / 已读状态 / 首页置顶帖子的数据操作（不含权限与事务，由 API 层负责）
import type Database from 'better-sqlite3';
import { isTweetIdHiddenForYhf } from './yhfFilter';

type Db = Pick<Database.Database, 'prepare'>;

export const ANNOUNCEMENT_TITLE_MAX = 100;
export const ANNOUNCEMENT_CONTENT_MAX = 5000;
export const ANNOUNCEMENT_IMAGES_MAX = 4;
export const PINNED_POSTS_MAX = 3;
/** 从未打开过公告页的用户，只把最近 30 天的公告算作未读，避免新用户一注册就看到大量未读 */
export const UNREAD_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
/** 网页可以直接显示的图片格式（不含 heic/heif，多数浏览器无法显示） */
export const ANNOUNCEMENT_IMAGE_EXT_REGEX = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
/** 置顶公告版本标识格式：公告ID:版本号（置顶时间与更新时间的较大值） */
export const PIN_KEY_REGEX = /^\d+:\d+$/;
export const SEEN_PINNED_KEYS_MAX = 60;

export interface AnnouncementRow {
  id: number;
  title: string;
  content: string;
  images: string;
  author_uid: string;
  is_pinned: number;
  pinned_at: number | null;
  is_popup: number;
  popup_at: number | null;
  created_at: number;
  updated_at: number;
  author_account?: string | null;
  author_nickname?: string | null;
  author_avatar?: string | null;
}

export interface AnnouncementDTO {
  id: number;
  title: string;
  content: string;
  images: string[];
  authorUid: string;
  author: { account: string; nickname: string; avatar: string };
  isPinned: boolean;
  isPopup: boolean;
  /** 置顶版本标识：公告ID:max(置顶时间,更新时间)；看过并刷新后不再在首页置顶重复展示，重新置顶或编辑后会再次展示 */
  pinKey: string | null;
  /** 弹窗版本标识：公告ID:设为弹窗的时间；重新设为弹窗后会再次弹出 */
  popupKey: string | null;
  createdAt: number;
  updatedAt: number;
}

const SELECT_WITH_AUTHOR = `
  SELECT a.*, u.account AS author_account, u.nickname AS author_nickname, u.avatar_url AS author_avatar
  FROM announcements a
  LEFT JOIN users u ON u.uid = a.author_uid
`;

export function popupKeyOf(row: Pick<AnnouncementRow, 'id' | 'is_popup' | 'popup_at'>): string | null {
  return row.is_popup === 1 && row.popup_at ? `${row.id}:${row.popup_at}` : null;
}

export function pinKeyOf(
  row: Pick<AnnouncementRow, 'id' | 'is_pinned' | 'pinned_at' | 'updated_at'>
): string | null {
  if (row.is_pinned !== 1) return null;
  const ver = Math.max(Number(row.pinned_at || 0), Number(row.updated_at || 0));
  return ver > 0 ? `${row.id}:${ver}` : `${row.id}:0`;
}

export function toAnnouncementDTO(row: AnnouncementRow): AnnouncementDTO {
  let images: string[] = [];
  try {
    const parsed = JSON.parse(row.images || '[]');
    if (Array.isArray(parsed)) images = parsed.filter((s) => typeof s === 'string');
  } catch {
    images = [];
  }
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    images,
    authorUid: row.author_uid,
    author: {
      account: row.author_account || row.author_uid,
      nickname: row.author_nickname || row.author_account || '管理员',
      avatar: row.author_avatar || '/assets/avatars/default.png'
    },
    isPinned: row.is_pinned === 1,
    isPopup: row.is_popup === 1,
    pinKey: pinKeyOf(row),
    popupKey: popupKeyOf(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * 校验并规范化公告输入。images 只允许本站上传路径（/uploads/...），防止外链与脚本注入。
 */
export function validateAnnouncementInput(input: {
  title: unknown;
  content: unknown;
  images: unknown;
}): { ok: true; title: string; content: string; images: string[] } | { ok: false; error: string } {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) return { ok: false, error: '公告标题不能为空' };
  if (title.length > ANNOUNCEMENT_TITLE_MAX) {
    return { ok: false, error: `公告标题不能超过 ${ANNOUNCEMENT_TITLE_MAX} 个字` };
  }

  const content = typeof input.content === 'string' ? input.content.replace(/\r\n/g, '\n').trim() : '';
  if (content.length > ANNOUNCEMENT_CONTENT_MAX) {
    return { ok: false, error: `公告正文不能超过 ${ANNOUNCEMENT_CONTENT_MAX} 个字` };
  }

  const rawImages = input.images === undefined || input.images === null ? [] : input.images;
  if (!Array.isArray(rawImages)) return { ok: false, error: '图片参数格式不正确' };
  if (rawImages.length > ANNOUNCEMENT_IMAGES_MAX) {
    return { ok: false, error: `最多上传 ${ANNOUNCEMENT_IMAGES_MAX} 张图片` };
  }
  const images: string[] = [];
  for (const img of rawImages) {
    if (
      typeof img !== 'string' ||
      !img.startsWith('/uploads/') ||
      img.length > 300 ||
      img.includes('..') ||
      /[\s<>"'\\?#]/.test(img)
    ) {
      return { ok: false, error: '图片地址不合法，请重新上传' };
    }
    if (!ANNOUNCEMENT_IMAGE_EXT_REGEX.test(img)) {
      return { ok: false, error: '只支持 jpg、png、gif、webp 格式的图片' };
    }
    images.push(img);
  }

  if (!content && images.length === 0) return { ok: false, error: '公告正文和图片不能都为空' };
  return { ok: true, title, content, images };
}

// ---------------- 公告 CRUD ----------------

export function createAnnouncement(
  db: Db,
  input: { title: string; content: string; images: string[]; authorUid: string; now?: number }
): number {
  const now = input.now ?? Date.now();
  const info = db
    .prepare(
      `INSERT INTO announcements (title, content, images, author_uid, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(input.title, input.content, JSON.stringify(input.images), input.authorUid, now, now);
  return Number(info.lastInsertRowid);
}

export function getAnnouncementRow(db: Db, id: number): AnnouncementRow | null {
  const row = db.prepare(`${SELECT_WITH_AUTHOR} WHERE a.id = ? LIMIT 1`).get(id) as AnnouncementRow | undefined;
  return row || null;
}

export function updateAnnouncement(
  db: Db,
  id: number,
  input: { title: string; content: string; images: string[]; now?: number }
): boolean {
  const now = input.now ?? Date.now();
  const info = db
    .prepare('UPDATE announcements SET title = ?, content = ?, images = ?, updated_at = ? WHERE id = ?')
    .run(input.title, input.content, JSON.stringify(input.images), now, id);
  return Number(info.changes) > 0;
}

export function deleteAnnouncement(db: Db, id: number): boolean {
  const info = db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
  return Number(info.changes) > 0;
}

/** 列表：置顶在前（按置顶时间倒序），其余按发布时间倒序 */
export function listAnnouncements(
  db: Db,
  opts: { limit?: number; offset?: number } = {}
): { items: AnnouncementDTO[]; total: number } {
  const limit = Math.max(1, Math.min(opts.limit ?? 20, 50));
  const offset = Math.max(0, opts.offset ?? 0);
  const rows = db
    .prepare(
      `${SELECT_WITH_AUTHOR}
       ORDER BY a.is_pinned DESC, a.pinned_at DESC, a.created_at DESC, a.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(limit, offset) as AnnouncementRow[];
  const total = Number((db.prepare('SELECT COUNT(*) AS n FROM announcements').get() as { n: number }).n || 0);
  return { items: rows.map(toAnnouncementDTO), total };
}

export function setAnnouncementPinned(db: Db, id: number, pinned: boolean, now = Date.now()): boolean {
  const info = db
    .prepare('UPDATE announcements SET is_pinned = ?, pinned_at = ? WHERE id = ?')
    .run(pinned ? 1 : 0, pinned ? now : null, id);
  return Number(info.changes) > 0;
}

/** 帖子信息流顶部显示的置顶公告（按置顶时间倒序，最多 limit 条；支持过滤当前用户已看过的置顶版本） */
export const FEED_PINNED_ANNOUNCEMENTS_MAX = 3;
export function listPinnedAnnouncements(
  db: Db,
  limit = FEED_PINNED_ANNOUNCEMENTS_MAX,
  excludePinKeys?: ReadonlySet<string>
): AnnouncementDTO[] {
  const clampLimit = Math.max(1, Math.min(limit, 10));
  const rows = db
    .prepare(
      `${SELECT_WITH_AUTHOR}
       WHERE a.is_pinned = 1
       ORDER BY a.pinned_at DESC, a.id DESC
       LIMIT 50`
    )
    .all() as AnnouncementRow[];
  const result: AnnouncementDTO[] = [];
  for (const row of rows) {
    const dto = toAnnouncementDTO(row);
    if (excludePinKeys && dto.pinKey && excludePinKeys.has(dto.pinKey)) {
      continue;
    }
    result.push(dto);
    if (result.length >= clampLimit) break;
  }
  return result;
}

/**
 * 设为 / 取消弹窗。设为弹窗时先取消其他公告的弹窗（同一时间只有一个，唯一索引兜底）。
 * 调用方应在事务中执行。
 */
export function setAnnouncementPopup(db: Db, id: number, popup: boolean, now = Date.now()): boolean {
  if (popup) {
    db.prepare('UPDATE announcements SET is_popup = 0, popup_at = NULL WHERE is_popup = 1 AND id != ?').run(id);
  }
  const info = db
    .prepare('UPDATE announcements SET is_popup = ?, popup_at = ? WHERE id = ?')
    .run(popup ? 1 : 0, popup ? now : null, id);
  return Number(info.changes) > 0;
}

/**
 * 编辑公告后的弹窗处理（仅对当前正在弹窗的公告生效）：
 * - 管理员编辑：刷新弹窗时间，popupKey 改变，已关闭过的用户会再次看到修改后的内容
 * - 子管理员编辑：取消弹窗，需管理员重新设置（子管理员无权向全站推送弹窗）
 * 返回实际执行的动作
 */
export function applyPopupAfterEdit(
  db: Db,
  id: number,
  editorIsFullAdmin: boolean,
  now = Date.now()
): 'repopped' | 'cancelled' | 'none' {
  const row = db.prepare('SELECT is_popup FROM announcements WHERE id = ?').get(id) as
    | { is_popup: number }
    | undefined;
  if (!row || row.is_popup !== 1) return 'none';
  if (editorIsFullAdmin) {
    db.prepare('UPDATE announcements SET popup_at = ? WHERE id = ? AND is_popup = 1').run(now, id);
    return 'repopped';
  }
  db.prepare('UPDATE announcements SET is_popup = 0, popup_at = NULL WHERE id = ?').run(id);
  return 'cancelled';
}

export function getActivePopup(db: Db): AnnouncementDTO | null {
  const row = db
    .prepare(`${SELECT_WITH_AUTHOR} WHERE a.is_popup = 1 ORDER BY a.popup_at DESC LIMIT 1`)
    .get() as AnnouncementRow | undefined;
  return row ? toAnnouncementDTO(row) : null;
}

// ---------------- 用户阅读 / 弹窗 / 已看置顶状态 ----------------

function parseSeenPinnedKeys(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((k): k is string => typeof k === 'string' && PIN_KEY_REGEX.test(k));
  } catch {
    return [];
  }
}

export function getUserAnnouncementState(
  db: Db,
  uid: string
): { lastReadAt: number; dismissedPopupKey: string | null } {
  const row = db
    .prepare('SELECT last_read_at, dismissed_popup_key FROM announcement_user_state WHERE uid = ?')
    .get(uid) as { last_read_at: number; dismissed_popup_key: string | null } | undefined;
  return { lastReadAt: row?.last_read_at ?? 0, dismissedPopupKey: row?.dismissed_popup_key ?? null };
}

export function getSeenPinnedAnnouncementKeys(db: Db, uid: string): Set<string> {
  const row = db
    .prepare('SELECT seen_pinned_keys FROM announcement_user_state WHERE uid = ?')
    .get(uid) as { seen_pinned_keys?: string | null } | undefined;
  return new Set(parseSeenPinnedKeys(row?.seen_pinned_keys));
}

export function markPinnedAnnouncementsSeen(
  db: Db,
  uid: string,
  pinKeys: string[],
  now = Date.now()
): void {
  const incoming = pinKeys.filter((k) => typeof k === 'string' && PIN_KEY_REGEX.test(k));
  if (incoming.length === 0) return;
  const existingRow = db
    .prepare('SELECT seen_pinned_keys FROM announcement_user_state WHERE uid = ?')
    .get(uid) as { seen_pinned_keys?: string | null } | undefined;
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const k of [...parseSeenPinnedKeys(existingRow?.seen_pinned_keys), ...incoming]) {
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(k);
    }
  }
  const capped =
    merged.length > SEEN_PINNED_KEYS_MAX
      ? merged.slice(merged.length - SEEN_PINNED_KEYS_MAX)
      : merged;
  db.prepare(
    `INSERT INTO announcement_user_state (uid, last_read_at, seen_pinned_keys, updated_at)
     VALUES (?, 0, ?, ?)
     ON CONFLICT(uid) DO UPDATE SET
       seen_pinned_keys = excluded.seen_pinned_keys,
       updated_at = excluded.updated_at`
  ).run(uid, JSON.stringify(capped), now);
}

export function markAnnouncementsRead(db: Db, uid: string, now = Date.now()): void {
  db.prepare(
    `INSERT INTO announcement_user_state (uid, last_read_at, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(uid) DO UPDATE SET last_read_at = excluded.last_read_at, updated_at = excluded.updated_at`
  ).run(uid, now, now);
}

export function dismissPopup(db: Db, uid: string, popupKey: string, now = Date.now()): void {
  db.prepare(
    `INSERT INTO announcement_user_state (uid, last_read_at, dismissed_popup_key, updated_at) VALUES (?, 0, ?, ?)
     ON CONFLICT(uid) DO UPDATE SET dismissed_popup_key = excluded.dismissed_popup_key, updated_at = excluded.updated_at`
  ).run(uid, popupKey, now);
}

export function countUnreadAnnouncements(db: Db, lastReadAt: number, now = Date.now()): number {
  // 从未打开过公告页（lastReadAt = 0）的用户只统计最近 30 天
  const since = lastReadAt > 0 ? lastReadAt : now - UNREAD_LOOKBACK_MS;
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM announcements WHERE created_at > ?')
    .get(since) as { n: number } | undefined;
  return Number(row?.n || 0);
}

// ---------------- 首页置顶帖子 ----------------

export function listPinnedPostIds(db: Db): string[] {
  return (
    db.prepare('SELECT tweet_id FROM pinned_posts ORDER BY pinned_at DESC').all() as { tweet_id: string }[]
  ).map((r) => r.tweet_id);
}

export function isPostPinned(db: Db, tweetId: string): boolean {
  return Boolean(db.prepare('SELECT 1 FROM pinned_posts WHERE tweet_id = ?').get(tweetId));
}

export type PinPostResult = { ok: true } | { ok: false; code: 'ALREADY_PINNED' | 'PIN_LIMIT_REACHED' };

export function pinPost(db: Db, tweetId: string, byUid: string, now = Date.now()): PinPostResult {
  if (isPostPinned(db, tweetId)) return { ok: false, code: 'ALREADY_PINNED' };
  const pinnedRows = db
    .prepare(
      `SELECT p.tweet_id
       FROM pinned_posts p
       INNER JOIN tweets t ON t.id = p.tweet_id
       WHERE t.parent_id IS NULL`
    )
    .all() as { tweet_id: string }[];
  const activeVisibleCount = pinnedRows.filter((r) => !isTweetIdHiddenForYhf(r.tweet_id, db)).length;
  if (activeVisibleCount >= PINNED_POSTS_MAX) return { ok: false, code: 'PIN_LIMIT_REACHED' };
  db.prepare('INSERT INTO pinned_posts (tweet_id, pinned_by, pinned_at) VALUES (?, ?, ?)').run(tweetId, byUid, now);
  return { ok: true };
}

export function unpinPost(db: Db, tweetId: string): boolean {
  const info = db.prepare('DELETE FROM pinned_posts WHERE tweet_id = ?').run(tweetId);
  return Number(info.changes) > 0;
}
