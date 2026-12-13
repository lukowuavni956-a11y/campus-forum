// src/lib/server/clubsCore.ts
import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getDb, runTransaction } from './db';
import {
  ClubHttpError,
  ROLE_RANK,
  normalizeClubRole,
  isFormalMemberRole,
  hasMinClubRole,
  resolveClubByKey,
  getViewerMembership,
  sanitizeClubUrlOrThrow
} from './clubsAuth';
import type { ClubRow } from './clubsAuth';
import {
  hydrateAuthorsAndAffiliations,
  serializeClubSummary,
  serializeClubMember,
  safeParseJsonArray,
  toAuthorBrief
} from './clubsSerializer';
import type { RawMemberJoinRow, RawPublicUserRow } from './clubsSerializer';
import {
  PRESET_CLUB_CATEGORIES,
  MAX_CLUB_CATEGORY_LENGTH,
  getClubCategoryLabel,
  matchPresetClubCategory
} from '@lib/clubs/i18n';
import type {
  ClubAuthorBriefDTO,
  ClubCategory,
  CampusDivision,
  RecruitingStatus,
  ClubStatus,
  ClubMemberRole,
  ClubSummaryDTO,
  ClubDetailDTO,
  ClubInviteCodeDTO,
  ClubManagementDashboardDTO,
  ClubMemberDTO,
  ClubApplicationDTO,
  ClubApplicationStatus
} from '@lib/clubs/types';

export const RESERVED_CLUB_SLUGS = [
  'admin',
  'manage',
  'api',
  'new',
  'feed',
  'applications',
  'posts',
  'albums',
  'events',
  'announcements',
  'questions',
  'unread-popups',
  'join-by-code',
  'public-feed'
] as const;

const RESERVED_SLUG_SET = new Set<string>(RESERVED_CLUB_SLUGS);

export const INVITE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

const VALID_PRESET_CATEGORIES = new Set<string>(PRESET_CLUB_CATEGORIES);

const CATEGORY_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/;

const VALID_DIVISIONS = new Set<CampusDivision>(['HIGH', 'INTL', 'ALL']);

const VALID_RECRUITING = new Set<RecruitingStatus>(['OPEN', 'CLOSED']);

const VALID_STATUSES = new Set<ClubStatus>(['UNCLAIMED', 'ACTIVE', 'ARCHIVED']);

export function normalizeCategory(raw: unknown): ClubCategory {
  if (typeof raw !== 'string') {
    throw new ClubHttpError(
      400,
      'INVALID_CATEGORY',
      `请填写有效的社团分类（1–${MAX_CLUB_CATEGORY_LENGTH} 个字符）`
    );
  }
  if (CATEGORY_CONTROL_CHAR_RE.test(raw)) {
    throw new ClubHttpError(
      400,
      'INVALID_CATEGORY',
      '社团分类名称不可包含控制字符或换行符'
    );
  }
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned || cleaned.length > MAX_CLUB_CATEGORY_LENGTH) {
    throw new ClubHttpError(
      400,
      'INVALID_CATEGORY',
      `社团分类不能为空且长度不超过 ${MAX_CLUB_CATEGORY_LENGTH} 个字符`
    );
  }
  const matchedPreset = matchPresetClubCategory(cleaned);
  return matchedPreset ?? cleaned;
}

function normalizeDivision(raw: unknown): CampusDivision {
  const s = String(raw || 'ALL').trim().toUpperCase() as CampusDivision;
  if (!VALID_DIVISIONS.has(s)) {
    throw new ClubHttpError(400, 'INVALID_DIVISION', '请选择有效的所属学部');
  }
  return s;
}

function normalizeHexColor(raw: unknown, fallback = '#1D9BF0'): string {
  const s = String(raw || '').trim();
  if (!s) return fallback;
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    const [, r, g, b] = s;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  throw new ClubHttpError(400, 'INVALID_BADGE_COLOR', '主题色必须为合法的 Hex 颜色（如 #1D9BF0）');
}

function slugifyAscii(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function generateUniqueClubSlug(
  db: Database.Database,
  options: { explicitSlug?: string | null; nameEn?: string | null; name: string }
): string {
  if (options.explicitSlug && options.explicitSlug.trim()) {
    const cleaned = slugifyAscii(options.explicitSlug.trim());
    if (cleaned.length < 2) {
      throw new ClubHttpError(
        400,
        'INVALID_CLUB_SLUG',
        '社团英文标识仅支持字母、数字与连字符，且长度不少于 2 个字符'
      );
    }
    if (RESERVED_SLUG_SET.has(cleaned)) {
      throw new ClubHttpError(
        400,
        'RESERVED_CLUB_SLUG',
        '该社团标识为系统保留词，请更换其他英文标识'
      );
    }
    const exists = db
      .prepare('SELECT 1 FROM clubs WHERE slug = ? COLLATE NOCASE LIMIT 1')
      .get(cleaned);
    if (exists) {
      throw new ClubHttpError(409, 'SLUG_ALREADY_TAKEN', '该社团英文标识已被占用，请更换');
    }
    return cleaned;
  }

  let base = slugifyAscii(options.nameEn || '') || slugifyAscii(options.name || '');
  if (!base || base.length < 2 || /^\d+$/.test(base) || RESERVED_SLUG_SET.has(base)) {
    base = `club-${crypto.randomBytes(3).toString('hex')}`;
  }

  let candidate = base;
  let attempt = 1;
  while (
    RESERVED_SLUG_SET.has(candidate) ||
    /^\d+$/.test(candidate) ||
    db.prepare('SELECT 1 FROM clubs WHERE slug = ? COLLATE NOCASE LIMIT 1').get(candidate)
  ) {
    attempt += 1;
    const suffix = attempt <= 10 ? String(attempt) : crypto.randomBytes(2).toString('hex');
    candidate = `${base.slice(0, 42)}-${suffix}`;
  }
  return candidate;
}

export function recalcClubCounts(
  db: Database.Database,
  clubId: number
): { memberCount: number; followerCount: number } {
  const memRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM club_memberships
       WHERE club_id = ?
         AND member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER')`
    )
    .get(clubId) as { cnt: number };

  const folRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM club_memberships
       WHERE club_id = ?
         AND is_following = 1`
    )
    .get(clubId) as { cnt: number };

  const memberCount = Number(memRow?.cnt) || 0;
  const followerCount = Number(folRow?.cnt) || 0;
  db.prepare('UPDATE clubs SET member_count = ?, follower_count = ? WHERE id = ?').run(
    memberCount,
    followerCount,
    clubId
  );
  return { memberCount, followerCount };
}

function requireClubRow(db: Database.Database, clubKey: string | number): ClubRow {
  const row = resolveClubByKey(db, clubKey);
  if (!row) {
    throw new ClubHttpError(404, 'CLUB_NOT_FOUND', '未找到对应的社团');
  }
  return row;
}

export function listClubsDirectory(params: {
  viewerUid?: string | null;
  q?: string;
  campusDivision?: string;
  category?: string;
  recruitingOnly?: boolean;
  sort?: 'hot' | 'latest' | 'members';
}): {
  clubs: ClubSummaryDTO[];
  myJoinedClubs: ClubSummaryDTO[];
  customCategories: string[];
} {
  const db = getDb();
  const viewerUid = params.viewerUid?.trim() || null;

  const whereClauses: string[] = ["c.status IN ('ACTIVE', 'UNCLAIMED')"];
  const sqlArgs: Array<string | number> = [];

  const q = String(params.q || '').trim();
  if (q) {
    const like = `%${q}%`;
    const qLower = q.toLowerCase();
    const searchableCodes: readonly ClubCategory[] = [
      ...PRESET_CLUB_CATEGORIES,
      'GENERAL'
    ];
    const matchedPresets = searchableCodes.filter((code) => {
      const zh = getClubCategoryLabel(code, true).toLowerCase();
      const en = getClubCategoryLabel(code, false).toLowerCase();
      return zh.includes(qLower) || en.includes(qLower);
    });
    if (matchedPresets.length > 0) {
      const presetPlaceholders = matchedPresets.map(() => '?').join(', ');
      whereClauses.push(
        `(c.name LIKE ? OR COALESCE(c.name_en, '') LIKE ? OR c.slug LIKE ? OR c.bio LIKE ? OR c.category LIKE ? OR UPPER(TRIM(c.category)) IN (${presetPlaceholders}))`
      );
      sqlArgs.push(like, like, like, like, like, ...matchedPresets);
    } else {
      whereClauses.push(
        "(c.name LIKE ? OR COALESCE(c.name_en, '') LIKE ? OR c.slug LIKE ? OR c.bio LIKE ? OR c.category LIKE ?)"
      );
      sqlArgs.push(like, like, like, like, like);
    }
  }

  const div = String(params.campusDivision || '').trim().toUpperCase();
  if (div && VALID_DIVISIONS.has(div as CampusDivision)) {
    whereClauses.push('c.campus_division = ?');
    sqlArgs.push(div);
  }

  const rawCat = String(params.category || '')
    .trim()
    .replace(/\s+/g, ' ');
  const upperCat = rawCat.toUpperCase();
  if (rawCat && upperCat !== 'ALL_CAT' && upperCat !== 'ALL') {
    const matchedPreset = matchPresetClubCategory(rawCat);
    if (matchedPreset) {
      const zhAlias = getClubCategoryLabel(matchedPreset, true).toUpperCase();
      const enAlias = getClubCategoryLabel(matchedPreset, false).toUpperCase();
      whereClauses.push('UPPER(TRIM(c.category)) IN (?, ?, ?)');
      sqlArgs.push(matchedPreset, zhAlias, enAlias);
    } else {
      whereClauses.push('TRIM(c.category) = ? COLLATE NOCASE');
      sqlArgs.push(rawCat);
    }
  }

  if (params.recruitingOnly) {
    whereClauses.push("c.recruiting_status = 'OPEN'");
  }

  let orderBy = "(CASE WHEN c.status = 'ACTIVE' THEN 0 ELSE 1 END) ASC, (c.member_count * 3 + c.follower_count) DESC, c.updated_at DESC";
  if (params.sort === 'latest') {
    orderBy = 'c.updated_at DESC, c.id DESC';
  } else if (params.sort === 'members') {
    orderBy = 'c.member_count DESC, c.follower_count DESC, c.id DESC';
  }

  const clubRows = db
    .prepare(`SELECT c.* FROM clubs c WHERE ${whereClauses.join(' AND ')} ORDER BY ${orderBy}`)
    .all(...sqlArgs) as ClubRow[];

  const relationMap = new Map<number, { isFollowing: boolean; memberRole: ClubMemberRole }>();
  const unreadPopupClubSet = new Set<number>();

  if (viewerUid) {
    const relRows = db
      .prepare('SELECT club_id, is_following, member_role FROM club_memberships WHERE user_id = ?')
      .all(viewerUid) as Array<{ club_id: number; is_following: number; member_role: string }>;
    for (const r of relRows) {
      relationMap.set(r.club_id, {
        isFollowing: r.is_following === 1,
        memberRole: normalizeClubRole(r.member_role)
      });
    }

    const unreadRows = db
      .prepare(
        `SELECT DISTINCT a.club_id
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
           )`
      )
      .all(viewerUid, viewerUid) as Array<{ club_id: number }>;
    for (const u of unreadRows) {
      unreadPopupClubSet.add(u.club_id);
    }
  }

  const clubs = clubRows.map((row) => {
    const rel = relationMap.get(row.id) ?? { isFollowing: false, memberRole: 'NONE' as const };
    return serializeClubSummary(row, {
      ...rel,
      hasUnreadPopup: unreadPopupClubSet.has(row.id)
    });
  });

  let myJoinedClubs: ClubSummaryDTO[] = [];
  if (viewerUid) {
    const joinedRows = db
      .prepare(
        `SELECT c.*, m.is_following, m.member_role
         FROM club_memberships m
         INNER JOIN clubs c ON c.id = m.club_id
         WHERE m.user_id = ?
           AND m.member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER')
           AND c.status = 'ACTIVE'
         ORDER BY
           CASE m.member_role
             WHEN 'LEADER' THEN 5
             WHEN 'VICE_LEADER' THEN 4
             WHEN 'OFFICER' THEN 3
             WHEN 'MEMBER' THEN 2
             ELSE 0
           END DESC,
           m.joined_at DESC,
           c.id DESC`
      )
      .all(viewerUid) as Array<ClubRow & { is_following: number; member_role: string }>;

    myJoinedClubs = joinedRows.map((row) =>
      serializeClubSummary(row, {
        isFollowing: row.is_following === 1,
        memberRole: normalizeClubRole(row.member_role),
        hasUnreadPopup: unreadPopupClubSet.has(row.id)
      })
    );
  }

  const catRows = db
    .prepare(
      `SELECT TRIM(category) AS cat, COUNT(*) AS cnt, MIN(id) AS first_id
       FROM clubs
       WHERE status IN ('ACTIVE', 'UNCLAIMED')
         AND TRIM(category) != ''
       GROUP BY TRIM(category)`
    )
    .all() as Array<{ cat: string; cnt: number; first_id: number }>;

  const customBuckets = new Map<
    string,
    { label: string; totalCnt: number; bestCnt: number; bestFirstId: number; minFirstId: number }
  >();
  for (const r of catRows) {
    const cleaned = String(r.cat || '')
      .trim()
      .replace(/\s+/g, ' ');
    if (!cleaned) continue;
    if (
      VALID_PRESET_CATEGORIES.has(cleaned.toUpperCase()) ||
      matchPresetClubCategory(cleaned) !== null
    ) {
      continue;
    }
    const asciiFoldKey = cleaned.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
    const cnt = Number(r.cnt) || 0;
    const firstId = Number(r.first_id) || 0;
    const existing = customBuckets.get(asciiFoldKey);
    if (!existing) {
      customBuckets.set(asciiFoldKey, {
        label: cleaned,
        totalCnt: cnt,
        bestCnt: cnt,
        bestFirstId: firstId,
        minFirstId: firstId
      });
    } else {
      existing.totalCnt += cnt;
      if (firstId < existing.minFirstId) {
        existing.minFirstId = firstId;
      }
      if (
        cnt > existing.bestCnt ||
        (cnt === existing.bestCnt && firstId < existing.bestFirstId)
      ) {
        existing.label = cleaned;
        existing.bestCnt = cnt;
        existing.bestFirstId = firstId;
      }
    }
  }

  const customCategories = Array.from(customBuckets.values())
    .sort((a, b) => b.totalCnt - a.totalCnt || a.minFirstId - b.minFirstId)
    .map((b) => b.label);

  return { clubs, myJoinedClubs, customCategories };
}

export function getClubDetail(params: {
  clubKey: string | number;
  viewerUid?: string | null;
  isSysAdmin?: boolean;
}): ClubDetailDTO {
  const db = getDb();
  const row = requireClubRow(db, params.clubKey);
  const viewerUid = params.viewerUid?.trim() || null;
  const isSysAdmin = Boolean(params.isSysAdmin);

  if (row.status === 'ARCHIVED' && !isSysAdmin) {
    throw new ClubHttpError(404, 'CLUB_ARCHIVED', '该社团已归档，当前暂不对外开放');
  }

  const viewerRel = getViewerMembership(db, row.id, viewerUid);
  let hasUnreadPopup = false;
  if (viewerUid && isFormalMemberRole(viewerRel.memberRole)) {
    const unreadHit = db
      .prepare(
        `SELECT 1 FROM club_announcements a
         WHERE a.club_id = ?
           AND a.is_popup = 1
           AND NOT EXISTS (
             SELECT 1 FROM club_announcement_reads r
             WHERE r.announcement_id = a.id AND r.user_id = ?
           )
         LIMIT 1`
      )
      .get(row.id, viewerUid);
    hasUnreadPopup = Boolean(unreadHit);
  }

  const leaderRows = db
    .prepare(
      `SELECT user_id, member_role, title_label
       FROM club_memberships
       WHERE club_id = ?
         AND member_role IN ('LEADER', 'VICE_LEADER')
       ORDER BY CASE member_role WHEN 'LEADER' THEN 2 ELSE 1 END DESC, joined_at ASC`
    )
    .all(row.id) as Array<{ user_id: string; member_role: string; title_label: string | null }>;

  const uidsToHydrate = [
    ...(row.owner_user_id ? [row.owner_user_id] : []),
    ...leaderRows.map((l) => l.user_id)
  ];
  const hydrated = hydrateAuthorsAndAffiliations(db, uidsToHydrate, row.id);

  const summary = serializeClubSummary(row, {
    ...viewerRel,
    hasUnreadPopup
  });

  return {
    ...summary,
    owner: row.owner_user_id ? hydrated.get(row.owner_user_id)?.author ?? null : null,
    leaders: leaderRows.map((l) => ({
      user: hydrated.get(l.user_id)?.author ?? toAuthorBrief(null, l.user_id),
      memberRole: l.member_role === 'LEADER' ? 'LEADER' : 'VICE_LEADER',
      titleLabel: l.title_label ?? null
    })),
    viewerCanManage: hasMinClubRole(viewerRel.memberRole, 'OFFICER', isSysAdmin),
    viewerCanPostAsClub: hasMinClubRole(viewerRel.memberRole, 'VICE_LEADER', isSysAdmin)
  };
}

export function updateClubInfo(params: {
  clubKey: string | number;
  actorUid: string;
  isSysAdmin?: boolean;
  patch: Partial<
    Pick<
      ClubDetailDTO,
      | 'name'
      | 'nameEn'
      | 'category'
      | 'campusDivision'
      | 'recruitingStatus'
      | 'avatarUrl'
      | 'bannerUrl'
      | 'bio'
      | 'scheduleInfo'
      | 'locationInfo'
      | 'joinGuide'
      | 'featuredQuote'
      | 'badgeColor'
    >
  >;
}): ClubDetailDTO {
  const db = getDb();
  const club = requireClubRow(db, params.clubKey);
  const isSysAdmin = Boolean(params.isSysAdmin);
  const actorRel = getViewerMembership(db, club.id, params.actorUid);

  if (!hasMinClubRole(actorRel.memberRole, 'VICE_LEADER', isSysAdmin)) {
    throw new ClubHttpError(403, 'FORBIDDEN_CLUB_EDIT', '仅社团长、副社长或系统管理员可编辑社团资料');
  }
  if (club.status === 'ARCHIVED' && !isSysAdmin) {
    throw new ClubHttpError(400, 'CLUB_ARCHIVED', '已归档社团无法修改资料');
  }

  const p = params.patch || {};
  const nextName = p.name !== undefined ? String(p.name).trim() : club.name;
  if (!nextName || nextName.length > 100) {
    throw new ClubHttpError(400, 'INVALID_CLUB_NAME', '社团名称不能为空且不超过 100 个字符');
  }

  const nextNameEn =
    p.nameEn !== undefined ? (String(p.nameEn || '').trim().slice(0, 120) || null) : club.name_en;
  const nextCategory =
    p.category !== undefined ? normalizeCategory(p.category) : club.category;
  const nextDivision =
    p.campusDivision !== undefined ? normalizeDivision(p.campusDivision) : club.campus_division;
  const nextRecruiting =
    p.recruitingStatus !== undefined
      ? (() => {
          const s = String(p.recruitingStatus).trim().toUpperCase() as RecruitingStatus;
          if (!VALID_RECRUITING.has(s)) {
            throw new ClubHttpError(400, 'INVALID_RECRUITING_STATUS', '无效的招新状态');
          }
          return s;
        })()
      : club.recruiting_status;

  const nextAvatar =
    p.avatarUrl !== undefined
      ? sanitizeClubUrlOrThrow(p.avatarUrl, { maxLength: 1024 })
      : club.avatar_url;
  const nextBanner =
    p.bannerUrl !== undefined
      ? sanitizeClubUrlOrThrow(p.bannerUrl, { maxLength: 1024 })
      : club.banner_url;
  const nextBio = p.bio !== undefined ? String(p.bio || '').trim().slice(0, 2000) : club.bio;
  const nextSchedule =
    p.scheduleInfo !== undefined
      ? String(p.scheduleInfo || '').trim().slice(0, 160) || null
      : club.schedule_info;
  const nextLocation =
    p.locationInfo !== undefined
      ? String(p.locationInfo || '').trim().slice(0, 160) || null
      : club.location_info;
  const nextJoinGuide =
    p.joinGuide !== undefined
      ? String(p.joinGuide || '').trim().slice(0, 500) || null
      : club.join_guide;
  const nextQuote =
    p.featuredQuote !== undefined
      ? String(p.featuredQuote || '').trim().slice(0, 300) || null
      : club.featured_quote;
  const nextBadgeColor =
    p.badgeColor !== undefined
      ? normalizeHexColor(p.badgeColor, club.badge_color)
      : club.badge_color;

  db.prepare(
    `UPDATE clubs
     SET name = ?,
         name_en = ?,
         category = ?,
         campus_division = ?,
         recruiting_status = ?,
         avatar_url = ?,
         banner_url = ?,
         bio = ?,
         schedule_info = ?,
         location_info = ?,
         join_guide = ?,
         featured_quote = ?,
         badge_color = ?,
         updated_at = ?
     WHERE id = ?`
  ).run(
    nextName,
    nextNameEn,
    nextCategory,
    nextDivision,
    nextRecruiting,
    nextAvatar,
    nextBanner,
    nextBio,
    nextSchedule,
    nextLocation,
    nextJoinGuide,
    nextQuote,
    nextBadgeColor,
    Date.now(),
    club.id
  );

  return getClubDetail({
    clubKey: club.id,
    viewerUid: params.actorUid,
    isSysAdmin
  });
}

function serializeApplicationRow(
  row: {
    id: number;
    applicant_user_id: string;
    target_club_id: number | null;
    target_club_slug?: string | null;
    club_name: string;
    name_en: string | null;
    campus_division: CampusDivision;
    category: ClubCategory;
    avatar_url: string | null;
    bio: string;
    schedule_info: string | null;
    location_info: string | null;
    contact_note: string;
    proof_images: string;
    status: string;
    reviewer_id: string | null;
    review_remark: string | null;
    created_at: number;
    reviewed_at: number | null;
  },
  applicantBrief: ClubApplicationDTO['applicant']
): ClubApplicationDTO {
  return {
    id: row.id,
    applicantUserId: row.applicant_user_id,
    applicant: applicantBrief,
    targetClubId: row.target_club_id ?? null,
    targetClubSlug: row.target_club_slug ?? null,
    clubName: row.club_name,
    nameEn: row.name_en ?? null,
    campusDivision: row.campus_division,
    category:
      (typeof row.category === 'string' && row.category.trim().replace(/\s+/g, ' ')) ||
      'OTHER',
    avatarUrl: row.avatar_url ?? null,
    bio: row.bio || '',
    scheduleInfo: row.schedule_info ?? null,
    locationInfo: row.location_info ?? null,
    contactNote: row.contact_note,
    proofImages: safeParseJsonArray(row.proof_images),
    status: (row.status as ClubApplicationStatus) || 'PENDING',
    reviewerId: row.reviewer_id ?? null,
    reviewRemark: row.review_remark ?? null,
    createdAt: Number(row.created_at) || 0,
    reviewedAt: row.reviewed_at ? Number(row.reviewed_at) : null
  };
}

export function submitClubApplication(params: {
  applicantUid: string;
  targetClubId?: number | null;
  clubName: string;
  nameEn?: string | null;
  campusDivision: CampusDivision;
  category: ClubCategory;
  avatarUrl?: string | null;
  bio?: string;
  scheduleInfo?: string | null;
  locationInfo?: string | null;
  contactNote: string;
  proofImages: string[];
}): ClubApplicationDTO {
  const db = getDb();
  const applicantUid = String(params.applicantUid || '').trim();
  if (!applicantUid) {
    throw new ClubHttpError(401, 'UNAUTHORIZED', '请先登录后再提交申请');
  }

  let targetClub: ClubRow | null = null;
  if (params.targetClubId !== undefined && params.targetClubId !== null) {
    const targetId = Number(params.targetClubId);
    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      throw new ClubHttpError(400, 'INVALID_TARGET_CLUB', '无效的目标认领社团');
    }
    targetClub = requireClubRow(db, targetId);
    if (targetClub.status !== 'UNCLAIMED') {
      throw new ClubHttpError(409, 'CLUB_ALREADY_CLAIMED', '该社团当前并非待认领状态');
    }
    const dupPending = db
      .prepare(
        `SELECT 1 FROM club_applications
         WHERE applicant_user_id = ? AND target_club_id = ? AND status = 'PENDING'
         LIMIT 1`
      )
      .get(applicantUid, targetClub.id);
    if (dupPending) {
      throw new ClubHttpError(
        400,
        'DUPLICATE_PENDING_CLAIM',
        '您已提交过该社团的认领申请，请等待管理员核验'
      );
    }
  }

  const clubName = String(params.clubName || targetClub?.name || '').trim();
  if (!clubName || clubName.length > 100) {
    throw new ClubHttpError(400, 'INVALID_CLUB_NAME', '请填写 1–100 字以内的社团中文名称');
  }

  const contactNote = String(params.contactNote || '').trim();
  if (!contactNote || contactNote.length > 200) {
    throw new ClubHttpError(400, 'CONTACT_NOTE_REQUIRED', '请填写班级实名与联系方式供管理员核验');
  }

  const proofImages: string[] = [];
  for (const item of params.proofImages || []) {
    if (proofImages.length >= 9) break;
    if (item === null || item === undefined) continue;
    const safe = sanitizeClubUrlOrThrow(item, { maxLength: 1024 });
    if (safe) proofImages.push(safe);
  }

  const rawCategory =
    params.category !== undefined && params.category !== null
      ? params.category
      : targetClub?.category;
  const category = normalizeCategory(rawCategory);
  const rawDivision =
    params.campusDivision !== undefined && params.campusDivision !== null
      ? params.campusDivision
      : targetClub?.campus_division;
  const campusDivision = normalizeDivision(rawDivision);
  const nameEn =
    String(params.nameEn ?? targetClub?.name_en ?? '').trim().slice(0, 120) || null;
  const avatarUrl =
    params.avatarUrl !== undefined
      ? sanitizeClubUrlOrThrow(params.avatarUrl, { maxLength: 1024 })
      : (targetClub?.avatar_url ? sanitizeClubUrlOrThrow(targetClub.avatar_url, { maxLength: 1024 }) : null);
  const bio = String(params.bio ?? targetClub?.bio ?? '').trim().slice(0, 2000);
  const scheduleInfo =
    String(params.scheduleInfo ?? targetClub?.schedule_info ?? '').trim().slice(0, 160) || null;
  const locationInfo =
    String(params.locationInfo ?? targetClub?.location_info ?? '').trim().slice(0, 160) || null;

  const now = Date.now();
  const info = db
    .prepare(
      `INSERT INTO club_applications (
         applicant_user_id, target_club_id, club_name, name_en, campus_division, category,
         avatar_url, bio, schedule_info, location_info, contact_note, proof_images, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`
    )
    .run(
      applicantUid,
      targetClub ? targetClub.id : null,
      clubName,
      nameEn,
      campusDivision,
      category,
      avatarUrl,
      bio,
      scheduleInfo,
      locationInfo,
      contactNote,
      JSON.stringify(proofImages),
      now
    );

  const appId = Number(info.lastInsertRowid);
  const inserted = db
    .prepare(
      `SELECT a.*, c.slug AS target_club_slug
       FROM club_applications a
       LEFT JOIN clubs c ON c.id = a.target_club_id
       WHERE a.id = ?`
    )
    .get(appId) as any;

  const hydrated = hydrateAuthorsAndAffiliations(db, [applicantUid]);
  return serializeApplicationRow(inserted, hydrated.get(applicantUid)?.author ?? null);
}

export function listMyClubApplications(applicantUid: string): ClubApplicationDTO[] {
  const db = getDb();
  const cleanUid = String(applicantUid || '').trim();
  if (!cleanUid) return [];
  const rows = db
    .prepare(
      `SELECT a.*, c.slug AS target_club_slug
       FROM club_applications a
       LEFT JOIN clubs c ON c.id = a.target_club_id
       WHERE a.applicant_user_id = ?
       ORDER BY a.created_at DESC, a.id DESC`
    )
    .all(cleanUid) as any[];
  if (rows.length === 0) return [];
  const hydrated = hydrateAuthorsAndAffiliations(db, [cleanUid]);
  const brief = hydrated.get(cleanUid)?.author ?? null;
  return rows.map((r) => serializeApplicationRow(r, brief));
}

export function listAdminClubApplications(params: {
  status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';
}): ClubApplicationDTO[] {
  const db = getDb();
  const status = String(params.status || 'ALL').trim().toUpperCase();
  const hasStatusFilter =
    status === 'PENDING' || status === 'APPROVED' || status === 'REJECTED';

  const rows = (
    hasStatusFilter
      ? db
          .prepare(
            `SELECT a.*, c.slug AS target_club_slug
             FROM club_applications a
             LEFT JOIN clubs c ON c.id = a.target_club_id
             WHERE a.status = ?
             ORDER BY a.created_at DESC, a.id DESC`
          )
          .all(status)
      : db
          .prepare(
            `SELECT a.*, c.slug AS target_club_slug
             FROM club_applications a
             LEFT JOIN clubs c ON c.id = a.target_club_id
             ORDER BY CASE a.status WHEN 'PENDING' THEN 0 ELSE 1 END ASC, a.created_at DESC, a.id DESC`
          )
          .all()
  ) as any[];

  const uids = rows.map((r) => String(r.applicant_user_id));
  const hydrated = hydrateAuthorsAndAffiliations(db, uids);

  return rows.map((r) =>
    serializeApplicationRow(r, hydrated.get(r.applicant_user_id)?.author ?? null)
  );
}

export function reviewClubApplication(params: {
  applicationId: number;
  reviewerUid: string;
  decision: 'APPROVE' | 'REJECT';
  remark?: string;
  slugOverride?: string;
}): { application: ClubApplicationDTO; club: ClubDetailDTO | null } {
  const decision = String(params.decision || '').trim().toUpperCase();
  if (decision !== 'APPROVE' && decision !== 'REJECT') {
    throw new ClubHttpError(400, 'INVALID_DECISION', '审批决策必须为 APPROVE 或 REJECT');
  }

  const { appId, createdOrClaimedClubId } = runTransaction((db) => {
    const appRow = db
      .prepare('SELECT * FROM club_applications WHERE id = ? LIMIT 1')
      .get(Number(params.applicationId)) as any;

    if (!appRow) {
      throw new ClubHttpError(404, 'APPLICATION_NOT_FOUND', '未找到该入驻/认领申请单');
    }

    // 若为种子社团认领单且审批动作为 APPROVE，优先检查目标社团是否已被认领（即使本单已被级联置为 REJECTED）
    if (appRow.target_club_id && decision === 'APPROVE') {
      const targetClub = db
        .prepare('SELECT * FROM clubs WHERE id = ? LIMIT 1')
        .get(appRow.target_club_id) as ClubRow | undefined;
      if (!targetClub) {
        throw new ClubHttpError(404, 'TARGET_CLUB_NOT_FOUND', '目标待认领社团不存在');
      }
      if (targetClub.status !== 'UNCLAIMED') {
        throw new ClubHttpError(
          409,
          'CLUB_ALREADY_CLAIMED',
          '该预建社团已由其他申请人认领激活，无法重复通过'
        );
      }
    }

    if (appRow.status !== 'PENDING') {
      throw new ClubHttpError(
        409,
        'APPLICATION_ALREADY_REVIEWED',
        '该申请单已完成审批，请勿重复操作'
      );
    }

    const now = Date.now();
    const remark = String(params.remark || '').trim().slice(0, 255) || null;

    if (decision === 'REJECT') {
      db.prepare(
        `UPDATE club_applications
         SET status = 'REJECTED', reviewer_id = ?, review_remark = ?, reviewed_at = ?
         WHERE id = ?`
      ).run(params.reviewerUid, remark, now, appRow.id);
      return { appId: appRow.id as number, createdOrClaimedClubId: null as number | null };
    }

    const cleanedAppCat = String(appRow.category ?? '')
      .trim()
      .replace(/\s+/g, ' ');
    const safeAppCat = cleanedAppCat
      ? (matchPresetClubCategory(cleanedAppCat) ?? cleanedAppCat.slice(0, MAX_CLUB_CATEGORY_LENGTH))
      : '';

    let finalClubId: number;
    if (appRow.target_club_id) {
      const targetClub = db
        .prepare('SELECT * FROM clubs WHERE id = ? LIMIT 1')
        .get(appRow.target_club_id) as ClubRow;

      db.prepare(
        `UPDATE clubs
         SET status = 'ACTIVE',
             owner_user_id = ?,
             name = COALESCE(NULLIF(?, ''), name),
             name_en = COALESCE(?, name_en),
             category = COALESCE(NULLIF(?, ''), category),
             campus_division = COALESCE(NULLIF(?, ''), campus_division),
             avatar_url = COALESCE(?, avatar_url),
             bio = CASE WHEN ? != '' THEN ? ELSE bio END,
             schedule_info = COALESCE(?, schedule_info),
             location_info = COALESCE(?, location_info),
             updated_at = ?
         WHERE id = ?`
      ).run(
        appRow.applicant_user_id,
        appRow.club_name,
        appRow.name_en,
        safeAppCat,
        appRow.campus_division || '',
        appRow.avatar_url,
        appRow.bio || '',
        appRow.bio || '',
        appRow.schedule_info,
        appRow.location_info,
        now,
        targetClub.id
      );

      finalClubId = targetClub.id;

      // 自动驳回针对同一 target_club_id 的其余挂起认领申请
      db.prepare(
        `UPDATE club_applications
         SET status = 'REJECTED',
             reviewer_id = ?,
             review_remark = '该社团已由核验通过的社长完成认领',
             reviewed_at = ?
         WHERE target_club_id = ?
           AND id != ?
           AND status = 'PENDING'`
      ).run(params.reviewerUid, now, targetClub.id, appRow.id);
    } else {
      const slug = generateUniqueClubSlug(db, {
        explicitSlug: params.slugOverride,
        nameEn: appRow.name_en,
        name: appRow.club_name
      });

      const insertRes = db
        .prepare(
          `INSERT INTO clubs (
             slug, name, name_en, category, campus_division, recruiting_status,
             avatar_url, bio, schedule_info, location_info, owner_user_id,
             badge_color, status, member_count, follower_count, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?, ?, '#1D9BF0', 'ACTIVE', 0, 0, ?, ?)`
        )
        .run(
          slug,
          appRow.club_name,
          appRow.name_en,
          safeAppCat || 'OTHER',
          appRow.campus_division || 'ALL',
          appRow.avatar_url,
          appRow.bio || '',
          appRow.schedule_info,
          appRow.location_info,
          appRow.applicant_user_id,
          now,
          now
        );
      finalClubId = Number(insertRes.lastInsertRowid);
    }

    // 绑定申请人为 LEADER 并置 is_following = 1
    db.prepare(
      `INSERT INTO club_memberships (
         club_id, user_id, is_following, member_role, real_name_note, title_label, joined_via, joined_at, created_at, updated_at
       ) VALUES (?, ?, 1, 'LEADER', ?, '社团长', 'ADMIN', ?, ?, ?)
       ON CONFLICT(club_id, user_id) DO UPDATE SET
         is_following = 1,
         member_role = 'LEADER',
         real_name_note = COALESCE(excluded.real_name_note, club_memberships.real_name_note),
         title_label = COALESCE(club_memberships.title_label, '社团长'),
         joined_via = 'ADMIN',
         joined_at = COALESCE(club_memberships.joined_at, excluded.joined_at),
         updated_at = excluded.updated_at`
    ).run(finalClubId, appRow.applicant_user_id, appRow.contact_note, now, now, now);

    recalcClubCounts(db, finalClubId);

    db.prepare(
      `UPDATE club_applications
       SET status = 'APPROVED', reviewer_id = ?, review_remark = ?, reviewed_at = ?
       WHERE id = ?`
    ).run(params.reviewerUid, remark, now, appRow.id);

    return { appId: appRow.id as number, createdOrClaimedClubId: finalClubId };
  });

  const db = getDb();
  const updatedAppRow = db
    .prepare(
      `SELECT a.*, c.slug AS target_club_slug
       FROM club_applications a
       LEFT JOIN clubs c ON c.id = a.target_club_id
       WHERE a.id = ?`
    )
    .get(appId) as any;
  const hydrated = hydrateAuthorsAndAffiliations(db, [updatedAppRow.applicant_user_id]);
  const application = serializeApplicationRow(
    updatedAppRow,
    hydrated.get(updatedAppRow.applicant_user_id)?.author ?? null
  );

  const club = createdOrClaimedClubId
    ? getClubDetail({
        clubKey: createdOrClaimedClubId,
        viewerUid: params.reviewerUid,
        isSysAdmin: true
      })
    : null;

  return { application, club };
}

export function seedUnclaimedClub(params: {
  adminUid: string;
  name: string;
  nameEn?: string | null;
  slug?: string;
  category: ClubCategory;
  campusDivision: CampusDivision;
  avatarUrl?: string | null;
  bannerUrl?: string | null;
  bio?: string;
  scheduleInfo?: string | null;
  locationInfo?: string | null;
  badgeColor?: string;
  customBadgeUrl?: string | null;
}): ClubDetailDTO {
  const name = String(params.name || '').trim();
  if (!name || name.length > 100) {
    throw new ClubHttpError(400, 'INVALID_CLUB_NAME', '请填写有效的预创建社团名称');
  }
  const category = normalizeCategory(params.category);
  const campusDivision = normalizeDivision(params.campusDivision);
  const badgeColor = normalizeHexColor(params.badgeColor, '#1D9BF0');

  const safeAvatarUrl = sanitizeClubUrlOrThrow(params.avatarUrl, { maxLength: 1024 });
  const safeBannerUrl = sanitizeClubUrlOrThrow(params.bannerUrl, { maxLength: 1024 });
  const safeCustomBadgeUrl = sanitizeClubUrlOrThrow(params.customBadgeUrl, { maxLength: 1024 });

  const newClubId = runTransaction((db) => {
    const slug = generateUniqueClubSlug(db, {
      explicitSlug: params.slug,
      nameEn: params.nameEn,
      name
    });
    const now = Date.now();
    const res = db
      .prepare(
        `INSERT INTO clubs (
           slug, name, name_en, category, campus_division, recruiting_status,
           avatar_url, banner_url, bio, schedule_info, location_info,
           owner_user_id, custom_badge_url, badge_color, status, member_count, follower_count, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?, ?, NULL, ?, ?, 'UNCLAIMED', 0, 0, ?, ?)`
      )
      .run(
        slug,
        name,
        String(params.nameEn || '').trim().slice(0, 120) || null,
        category,
        campusDivision,
        safeAvatarUrl,
        safeBannerUrl,
        String(params.bio || '').trim().slice(0, 2000),
        String(params.scheduleInfo || '').trim().slice(0, 160) || null,
        String(params.locationInfo || '').trim().slice(0, 160) || null,
        safeCustomBadgeUrl,
        badgeColor,
        now,
        now
      );
    return Number(res.lastInsertRowid);
  });

  return getClubDetail({
    clubKey: newClubId,
    viewerUid: params.adminUid,
    isSysAdmin: true
  });
}

export function listAdminAllClubs(): Array<
  ClubSummaryDTO & { ownerUserId: string | null; owner: ClubAuthorBriefDTO | null }
> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM clubs
       ORDER BY
         CASE status WHEN 'ACTIVE' THEN 0 WHEN 'UNCLAIMED' THEN 1 ELSE 2 END ASC,
         id DESC`
    )
    .all() as ClubRow[];
  const ownerUids = rows
    .map((r) => r.owner_user_id)
    .filter((u): u is string => Boolean(u));
  const hydrated = hydrateAuthorsAndAffiliations(db, ownerUids);
  return rows.map((r) => ({
    ...serializeClubSummary(r, { isFollowing: false, memberRole: 'NONE' }),
    ownerUserId: r.owner_user_id ?? null,
    owner: r.owner_user_id ? hydrated.get(r.owner_user_id)?.author ?? null : null
  }));
}

export function adminUpdateClubGovernance(params: {
  clubId: number;
  adminUid: string;
  patch: {
    customBadgeUrl?: string | null;
    badgeColor?: string;
    status?: ClubStatus;
    ownerUserId?: string | null;
  };
}): ClubDetailDTO {
  runTransaction((db) => {
    const club = requireClubRow(db, params.clubId);
    const p = params.patch || {};
    const now = Date.now();

    const nextBadgeUrl =
      p.customBadgeUrl !== undefined
        ? sanitizeClubUrlOrThrow(p.customBadgeUrl, { maxLength: 1024 })
        : club.custom_badge_url;
    const nextBadgeColor =
      p.badgeColor !== undefined
        ? normalizeHexColor(p.badgeColor, club.badge_color)
        : club.badge_color;
    const nextStatus =
      p.status !== undefined
        ? (() => {
            const s = String(p.status).trim().toUpperCase() as ClubStatus;
            if (!VALID_STATUSES.has(s)) {
              throw new ClubHttpError(400, 'INVALID_CLUB_STATUS', '无效的社团状态');
            }
            return s;
          })()
        : club.status;

    let nextOwnerUid = club.owner_user_id;
    if (p.ownerUserId !== undefined) {
      const candidateOwner = String(p.ownerUserId || '').trim() || null;
      if (candidateOwner) {
        const userExists = db
          .prepare('SELECT uid FROM users WHERE uid = ? LIMIT 1')
          .get(candidateOwner) as { uid: string } | undefined;
        if (!userExists) {
          throw new ClubHttpError(404, 'OWNER_USER_NOT_FOUND', '指定的继任社长 UID 不存在');
        }
        // 将本社旧 LEADER 降为 VICE_LEADER，并将新社长设为 LEADER
        db.prepare(
          `UPDATE club_memberships
           SET member_role = 'VICE_LEADER', updated_at = ?
           WHERE club_id = ? AND member_role = 'LEADER' AND user_id != ?`
        ).run(now, club.id, candidateOwner);

        db.prepare(
          `INSERT INTO club_memberships (
             club_id, user_id, is_following, member_role, title_label, joined_via, joined_at, created_at, updated_at
           ) VALUES (?, ?, 1, 'LEADER', '社团长', 'ADMIN', ?, ?, ?)
           ON CONFLICT(club_id, user_id) DO UPDATE SET
             is_following = 1,
             member_role = 'LEADER',
             joined_via = COALESCE(club_memberships.joined_via, 'ADMIN'),
             joined_at = COALESCE(club_memberships.joined_at, excluded.joined_at),
             updated_at = excluded.updated_at`
        ).run(club.id, candidateOwner, now, now, now);
      } else {
        db.prepare(
          `UPDATE club_memberships
           SET member_role = 'VICE_LEADER', updated_at = ?
           WHERE club_id = ? AND member_role = 'LEADER'`
        ).run(now, club.id);
      }
      nextOwnerUid = candidateOwner;
    }

    if (nextStatus === 'UNCLAIMED') {
      nextOwnerUid = null;
      db.prepare(
        `UPDATE club_memberships
         SET member_role = 'VICE_LEADER', updated_at = ?
         WHERE club_id = ? AND member_role = 'LEADER'`
      ).run(now, club.id);
    }

    db.prepare(
      `UPDATE clubs
       SET custom_badge_url = ?,
           badge_color = ?,
           status = ?,
           owner_user_id = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(nextBadgeUrl, nextBadgeColor, nextStatus, nextOwnerUid, now, club.id);

    recalcClubCounts(db, club.id);
  });

  return getClubDetail({
    clubKey: params.clubId,
    viewerUid: params.adminUid,
    isSysAdmin: true
  });
}

export function toggleFollowClub(params: {
  clubKey: string | number;
  userId: string;
  follow?: boolean;
}): { isFollowing: boolean; followerCount: number; memberRole: ClubMemberRole } {
  return runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    const existing = db
      .prepare(
        'SELECT is_following, member_role FROM club_memberships WHERE club_id = ? AND user_id = ? LIMIT 1'
      )
      .get(club.id, params.userId) as
      | { is_following: number; member_role: string }
      | undefined;

    const currentFollow = existing ? existing.is_following === 1 : false;
    const nextFollow = typeof params.follow === 'boolean' ? params.follow : !currentFollow;

    if (club.status === 'ARCHIVED' && nextFollow) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '已归档社团不支持新增关注');
    }

    const now = Date.now();
    if (!existing) {
      db.prepare(
        `INSERT INTO club_memberships (
           club_id, user_id, is_following, member_role, created_at, updated_at
         ) VALUES (?, ?, ?, 'NONE', ?, ?)`
      ).run(club.id, params.userId, nextFollow ? 1 : 0, now, now);
    } else {
      db.prepare(
        `UPDATE club_memberships
         SET is_following = ?, updated_at = ?
         WHERE club_id = ? AND user_id = ?`
      ).run(nextFollow ? 1 : 0, now, club.id, params.userId);
    }

    const counts = recalcClubCounts(db, club.id);
    return {
      isFollowing: nextFollow,
      followerCount: counts.followerCount,
      memberRole: existing ? normalizeClubRole(existing.member_role) : 'NONE'
    };
  });
}

function serializeInviteCodeRow(row: {
  id: number;
  club_id: number;
  code: string;
  max_uses: number | null;
  used_count: number;
  expires_at: number | null;
  is_active: number;
  created_by: string;
  created_at: number;
}): ClubInviteCodeDTO {
  return {
    id: row.id,
    clubId: row.club_id,
    code: row.code,
    maxUses: row.max_uses !== null && row.max_uses !== undefined ? Number(row.max_uses) : null,
    usedCount: Number(row.used_count) || 0,
    expiresAt: row.expires_at ? Number(row.expires_at) : null,
    isActive: row.is_active === 1,
    createdBy: row.created_by,
    createdAt: Number(row.created_at) || 0
  };
}

function generateRandomInviteCode(db: Database.Database): string {
  for (let attempt = 0; attempt < 30; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += INVITE_CODE_ALPHABET[crypto.randomInt(0, INVITE_CODE_ALPHABET.length)];
    }
    const exists = db
      .prepare('SELECT 1 FROM club_invite_codes WHERE code = ? COLLATE NOCASE LIMIT 1')
      .get(code);
    if (!exists) return code;
  }
  throw new ClubHttpError(500, 'INVITE_CODE_GENERATION_FAILED', '生成邀请口令失败，请重试');
}

export function createOrResetInviteCode(params: {
  clubKey: string | number;
  actorUid: string;
  isSysAdmin?: boolean;
  maxUses?: number | null;
  expiresAt?: number | null;
  revokeOnly?: boolean;
}): ClubInviteCodeDTO | null {
  return runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    const isSysAdmin = Boolean(params.isSysAdmin);
    const actorRel = getViewerMembership(db, club.id, params.actorUid);

    if (!hasMinClubRole(actorRel.memberRole, 'VICE_LEADER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_INVITE_CODE', '仅社团长或副社长可生成或重置入团口令');
    }
    if (club.status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法变更入团口令');
    }

    if (params.revokeOnly) {
      db.prepare('UPDATE club_invite_codes SET is_active = 0 WHERE club_id = ? AND is_active = 1').run(
        club.id
      );
      return null;
    }

    if (club.status !== 'ACTIVE') {
      throw new ClubHttpError(400, 'CLUB_NOT_ACTIVE', '仅正常运营中的社团可生成入团口令');
    }

    let maxUses: number | null = null;
    if (params.maxUses !== undefined && params.maxUses !== null) {
      const n = Number(params.maxUses);
      if (!Number.isSafeInteger(n) || n < 1) {
        throw new ClubHttpError(400, 'INVALID_MAX_USES', '口令使用人数上限必须为大于等于 1 的整数，或留空代表不限人数');
      }
      maxUses = n;
    }

    let expiresAt: number | null = null;
    if (params.expiresAt !== undefined && params.expiresAt !== null) {
      const ts = Number(params.expiresAt);
      if (!Number.isFinite(ts) || ts <= Date.now()) {
        throw new ClubHttpError(400, 'INVALID_EXPIRES_AT', '口令过期时间必须晚于当前时间，或留空代表长期有效');
      }
      expiresAt = Math.round(ts);
    }

    db.prepare('UPDATE club_invite_codes SET is_active = 0 WHERE club_id = ? AND is_active = 1').run(
      club.id
    );

    const code = generateRandomInviteCode(db);
    const now = Date.now();
    const res = db
      .prepare(
        `INSERT INTO club_invite_codes (
           club_id, code, max_uses, used_count, expires_at, is_active, created_by, created_at
         ) VALUES (?, ?, ?, 0, ?, 1, ?, ?)`
      )
      .run(club.id, code, maxUses, expiresAt, params.actorUid, now);

    const row = db
      .prepare('SELECT * FROM club_invite_codes WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as any;
    return serializeInviteCodeRow(row);
  });
}

export function getActiveInviteCode(params: {
  clubKey: string | number;
  actorUid: string;
  isSysAdmin?: boolean;
}): ClubInviteCodeDTO | null {
  const db = getDb();
  const club = requireClubRow(db, params.clubKey);
  const actorRel = getViewerMembership(db, club.id, params.actorUid);
  if (!hasMinClubRole(actorRel.memberRole, 'OFFICER', Boolean(params.isSysAdmin))) {
    throw new ClubHttpError(403, 'FORBIDDEN_INVITE_CODE', '无权查看本社团邀请口令');
  }
  const row = db
    .prepare(
      `SELECT * FROM club_invite_codes
       WHERE club_id = ? AND is_active = 1
       ORDER BY id DESC
       LIMIT 1`
    )
    .get(club.id) as any;
  return row ? serializeInviteCodeRow(row) : null;
}

export function joinClubByInviteCode(params: {
  code: string;
  userId: string;
  realNameNote?: string | null;
}): { club: ClubDetailDTO; alreadyMember: boolean } {
  const normalizedCode = String(params.code || '')
    .replace(/\s+/g, '')
    .toUpperCase();

  if (normalizedCode.length !== 6) {
    throw new ClubHttpError(400, 'INVALID_INVITE_CODE', '请输入有效的 6 位社团邀请口令');
  }

  const cleanRealName = String(params.realNameNote || '').trim().slice(0, 100) || null;

  const { clubId, alreadyMember } = runTransaction((db) => {
    const codeRow = db
      .prepare(
        'SELECT * FROM club_invite_codes WHERE code = ? COLLATE NOCASE AND is_active = 1 LIMIT 1'
      )
      .get(normalizedCode) as any;

    if (!codeRow) {
      throw new ClubHttpError(400, 'INVALID_INVITE_CODE', '邀请口令无效或已被社长重置');
    }

    const club = requireClubRow(db, codeRow.club_id);
    if (club.status !== 'ACTIVE') {
      throw new ClubHttpError(400, 'CLUB_NOT_ACTIVE', '该社团当前未处于开放状态，无法入团');
    }

    const now = Date.now();
    if (codeRow.expires_at !== null && Number(codeRow.expires_at) <= now) {
      throw new ClubHttpError(400, 'INVITE_CODE_EXPIRED', '该邀请口令已过有效期');
    }

    const existing = db
      .prepare('SELECT * FROM club_memberships WHERE club_id = ? AND user_id = ? LIMIT 1')
      .get(club.id, params.userId) as RawMemberJoinRow | undefined;

    if (existing && isFormalMemberRole(normalizeClubRole(existing.member_role))) {
      return { clubId: club.id, alreadyMember: true };
    }

    if (codeRow.max_uses !== null && Number(codeRow.used_count) >= Number(codeRow.max_uses)) {
      throw new ClubHttpError(400, 'INVITE_CODE_EXHAUSTED', '该邀请口令的使用名额已满');
    }

    db.prepare('UPDATE club_invite_codes SET used_count = used_count + 1 WHERE id = ?').run(
      codeRow.id
    );

    db.prepare(
      `INSERT INTO club_memberships (
         club_id, user_id, is_following, member_role, real_name_note, joined_via, joined_at, created_at, updated_at
       ) VALUES (?, ?, 1, 'MEMBER', ?, 'INVITE_CODE', ?, ?, ?)
       ON CONFLICT(club_id, user_id) DO UPDATE SET
         is_following = 1,
         member_role = 'MEMBER',
         apply_reason = NULL,
         real_name_note = COALESCE(excluded.real_name_note, club_memberships.real_name_note),
         joined_via = 'INVITE_CODE',
         joined_at = excluded.joined_at,
         updated_at = excluded.updated_at`
    ).run(club.id, params.userId, cleanRealName, now, now, now);

    db.prepare('UPDATE clubs SET updated_at = ? WHERE id = ?').run(now, club.id);
    recalcClubCounts(db, club.id);

    return { clubId: club.id, alreadyMember: false };
  });

  return {
    club: getClubDetail({ clubKey: clubId, viewerUid: params.userId }),
    alreadyMember
  };
}

export function applyToJoinClub(params: {
  clubKey: string | number;
  userId: string;
  realNameNote: string;
  applyReason?: string;
}): { status: 'PENDING'; memberRole: 'PENDING' } {
  const realNameNote = String(params.realNameNote || '').trim().slice(0, 100);
  if (!realNameNote) {
    throw new ClubHttpError(
      400,
      'REAL_NAME_NOTE_REQUIRED',
      '请填写班级与实名备注（仅本社副社长及社长可见）'
    );
  }
  const applyReason = String(params.applyReason || '').trim().slice(0, 255) || null;

  return runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    if (club.status === 'UNCLAIMED') {
      throw new ClubHttpError(
        400,
        'CLUB_UNCLAIMED',
        '该社团尚待社长认领，请先关注或点击申请认领'
      );
    }
    if (club.status !== 'ACTIVE') {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '该社团已归档，暂不支持入团申请');
    }
    if (club.recruiting_status === 'CLOSED') {
      throw new ClubHttpError(
        400,
        'RECRUITING_CLOSED',
        '该社团当前暂未开放线上填表招新，您可凭 6 位邀请口令加入或先关注社团'
      );
    }

    const existing = db
      .prepare('SELECT * FROM club_memberships WHERE club_id = ? AND user_id = ? LIMIT 1')
      .get(club.id, params.userId) as RawMemberJoinRow | undefined;

    if (existing && isFormalMemberRole(normalizeClubRole(existing.member_role))) {
      throw new ClubHttpError(400, 'ALREADY_MEMBER', '您已是该社团正式成员');
    }

    const now = Date.now();
    db.prepare(
      `INSERT INTO club_memberships (
         club_id, user_id, is_following, member_role, apply_reason, real_name_note, created_at, updated_at
       ) VALUES (?, ?, 0, 'PENDING', ?, ?, ?, ?)
       ON CONFLICT(club_id, user_id) DO UPDATE SET
         member_role = 'PENDING',
         apply_reason = excluded.apply_reason,
         real_name_note = excluded.real_name_note,
         updated_at = excluded.updated_at`
    ).run(club.id, params.userId, applyReason, realNameNote, now, now);

    recalcClubCounts(db, club.id);
    return { status: 'PENDING', memberRole: 'PENDING' };
  });
}

export function listClubMembersAndApplicants(params: {
  clubKey: string | number;
  viewerUid?: string | null;
  isSysAdmin?: boolean;
  q?: string;
  roleFilter?: string;
}): {
  members: ClubMemberDTO[];
  pendingApplicants: ClubMemberDTO[];
  canManageMembers: boolean;
} {
  const db = getDb();
  const club = requireClubRow(db, params.clubKey);
  const isSysAdmin = Boolean(params.isSysAdmin);
  if (club.status === 'ARCHIVED' && !isSysAdmin) {
    throw new ClubHttpError(404, 'CLUB_ARCHIVED', '该社团已归档');
  }

  const viewerRel = getViewerMembership(db, club.id, params.viewerUid);
  const canManageMembers = hasMinClubRole(viewerRel.memberRole, 'VICE_LEADER', isSysAdmin);

  const whereParts = [
    'm.club_id = ?',
    "m.member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER')"
  ];
  const args: Array<string | number> = [club.id];

  const roleFilter = String(params.roleFilter || '').trim().toUpperCase();
  if (
    roleFilter === 'MEMBER' ||
    roleFilter === 'OFFICER' ||
    roleFilter === 'VICE_LEADER' ||
    roleFilter === 'LEADER'
  ) {
    whereParts.push('m.member_role = ?');
    args.push(roleFilter);
  }

  const q = String(params.q || '').trim();
  if (q) {
    const like = `%${q}%`;
    if (canManageMembers) {
      whereParts.push(
        '(u.nickname LIKE ? OR u.account LIKE ? OR COALESCE(m.title_label, \'\') LIKE ? OR COALESCE(m.real_name_note, \'\') LIKE ?)'
      );
      args.push(like, like, like, like);
    } else {
      whereParts.push(
        '(u.nickname LIKE ? OR u.account LIKE ? OR COALESCE(m.title_label, \'\') LIKE ?)'
      );
      args.push(like, like, like);
    }
  }

  const memberRows = db
    .prepare(
      `SELECT m.*, u.account, u.nickname, u.avatar_url, u.verified, u.verified_type, u.is_admin
       FROM club_memberships m
       INNER JOIN users u ON u.uid = m.user_id
       WHERE ${whereParts.join(' AND ')}
       ORDER BY
         CASE m.member_role
           WHEN 'LEADER' THEN 5
           WHEN 'VICE_LEADER' THEN 4
           WHEN 'OFFICER' THEN 3
           WHEN 'MEMBER' THEN 2
           ELSE 0
         END DESC,
         COALESCE(m.joined_at, m.created_at) ASC`
    )
    .all(...args) as RawMemberJoinRow[];

  let pendingRows: RawMemberJoinRow[] = [];
  if (canManageMembers) {
    pendingRows = db
      .prepare(
        `SELECT m.*, u.account, u.nickname, u.avatar_url, u.verified, u.verified_type, u.is_admin
         FROM club_memberships m
         INNER JOIN users u ON u.uid = m.user_id
         WHERE m.club_id = ? AND m.member_role = 'PENDING'
         ORDER BY m.updated_at DESC, m.id DESC`
      )
      .all(club.id) as RawMemberJoinRow[];
  }

  const allUids = [
    ...memberRows.map((r) => r.user_id),
    ...pendingRows.map((r) => r.user_id)
  ];
  const hydrated = hydrateAuthorsAndAffiliations(db, allUids, club.id);

  return {
    members: memberRows.map((r) =>
      serializeClubMember(r, {
        canViewRealName: canManageMembers,
        affiliation: hydrated.get(r.user_id)?.affiliation ?? null
      })
    ),
    pendingApplicants: pendingRows.map((r) =>
      serializeClubMember(r, {
        canViewRealName: true,
        affiliation: hydrated.get(r.user_id)?.affiliation ?? null
      })
    ),
    canManageMembers
  };
}

export function updateClubMember(params: {
  clubKey: string | number;
  actorUid: string;
  isSysAdmin?: boolean;
  targetUid: string;
  action: 'APPROVE' | 'REJECT' | 'SET_ROLE' | 'SET_TITLE' | 'SET_REAL_NAME_NOTE' | 'REMOVE';
  memberRole?: 'MEMBER' | 'OFFICER' | 'VICE_LEADER';
  titleLabel?: string | null;
  realNameNote?: string | null;
}): void {
  runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    const isSysAdmin = Boolean(params.isSysAdmin);
    const actorRel = getViewerMembership(db, club.id, params.actorUid);

    if (!hasMinClubRole(actorRel.memberRole, 'VICE_LEADER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_MEMBER_MANAGE', '仅社团长、副社长或超管可执行成员管理');
    }
    if (club.status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法变更成员状态');
    }

    const targetRow = db
      .prepare('SELECT * FROM club_memberships WHERE club_id = ? AND user_id = ? LIMIT 1')
      .get(club.id, params.targetUid) as RawMemberJoinRow | undefined;

    if (!targetRow) {
      throw new ClubHttpError(404, 'MEMBER_RECORD_NOT_FOUND', '未找到该成员记录');
    }

    const targetCurrentRole = normalizeClubRole(targetRow.member_role);
    const now = Date.now();

    if (params.action === 'APPROVE') {
      if (targetCurrentRole !== 'PENDING') {
        throw new ClubHttpError(400, 'NOT_PENDING_APPLICANT', '该用户不在待审批入团队列中');
      }
      db.prepare(
        `UPDATE club_memberships
         SET member_role = 'MEMBER',
             is_following = 1,
             joined_via = 'APPLY',
             joined_at = ?,
             updated_at = ?
         WHERE club_id = ? AND user_id = ?`
      ).run(now, now, club.id, params.targetUid);
      recalcClubCounts(db, club.id);
      return;
    }

    if (params.action === 'REJECT') {
      if (targetCurrentRole !== 'PENDING') {
        throw new ClubHttpError(400, 'NOT_PENDING_APPLICANT', '该用户不在待审批入团队列中');
      }
      db.prepare(
        `UPDATE club_memberships
         SET member_role = 'NONE',
             apply_reason = NULL,
             updated_at = ?
         WHERE club_id = ? AND user_id = ?`
      ).run(now, club.id, params.targetUid);
      recalcClubCounts(db, club.id);
      return;
    }

    if (!isFormalMemberRole(targetCurrentRole)) {
      throw new ClubHttpError(400, 'TARGET_NOT_FORMAL_MEMBER', '目标用户不是本社团正式成员');
    }

    const isSelf = params.actorUid === params.targetUid;

    // 权限层级防护：非超管时，副社长不可对社长或另一位副社长执行操作
    if (!isSysAdmin && actorRel.memberRole === 'VICE_LEADER') {
      if (
        targetCurrentRole === 'LEADER' ||
        (targetCurrentRole === 'VICE_LEADER' && !isSelf) ||
        (params.action === 'REMOVE' && isSelf)
      ) {
        throw new ClubHttpError(
          403,
          'INSUFFICIENT_ROLE_HIERARCHY',
          '副社长无权变更或移除社长及其他副社长'
        );
      }
    }

    if (params.action === 'SET_ROLE') {
      if (targetCurrentRole === 'LEADER') {
        throw new ClubHttpError(
          403,
          'CANNOT_DEMOTE_LEADER_DIRECTLY',
          '变更社长请使用社长换届移交功能'
        );
      }
      const nextRole = String(params.memberRole || '').trim().toUpperCase();
      if (nextRole !== 'MEMBER' && nextRole !== 'OFFICER' && nextRole !== 'VICE_LEADER') {
        throw new ClubHttpError(400, 'INVALID_TARGET_ROLE', '目标职务仅支持 MEMBER / OFFICER / VICE_LEADER');
      }
      if (nextRole === 'VICE_LEADER' && !isSysAdmin && actorRel.memberRole !== 'LEADER') {
        throw new ClubHttpError(403, 'ONLY_LEADER_CAN_APPOINT_VICE', '仅社团长可任命或调整副社长职务');
      }
      if (targetCurrentRole === 'VICE_LEADER' && !isSysAdmin && actorRel.memberRole !== 'LEADER') {
        throw new ClubHttpError(403, 'ONLY_LEADER_CAN_APPOINT_VICE', '仅社团长可调整副社长职务');
      }
      db.prepare(
        `UPDATE club_memberships SET member_role = ?, updated_at = ? WHERE club_id = ? AND user_id = ?`
      ).run(nextRole, now, club.id, params.targetUid);
      recalcClubCounts(db, club.id);
      return;
    }

    if (params.action === 'SET_TITLE') {
      const nextTitle = String(params.titleLabel || '').trim().slice(0, 40) || null;
      db.prepare(
        `UPDATE club_memberships SET title_label = ?, updated_at = ? WHERE club_id = ? AND user_id = ?`
      ).run(nextTitle, now, club.id, params.targetUid);
      return;
    }

    if (params.action === 'SET_REAL_NAME_NOTE') {
      const nextNote = String(params.realNameNote || '').trim().slice(0, 100) || null;
      db.prepare(
        `UPDATE club_memberships SET real_name_note = ?, updated_at = ? WHERE club_id = ? AND user_id = ?`
      ).run(nextNote, now, club.id, params.targetUid);
      return;
    }

    if (params.action === 'REMOVE') {
      if (targetCurrentRole === 'LEADER') {
        throw new ClubHttpError(403, 'CANNOT_REMOVE_LEADER', '无法直接移除现任社团长，请先执行换届移交');
      }
      db.prepare(
        `UPDATE club_memberships
         SET member_role = 'NONE',
             title_label = NULL,
             apply_reason = NULL,
             joined_via = NULL,
             joined_at = NULL,
             updated_at = ?
         WHERE club_id = ? AND user_id = ?`
      ).run(now, club.id, params.targetUid);
      recalcClubCounts(db, club.id);
      return;
    }

    throw new ClubHttpError(400, 'INVALID_MEMBER_ACTION', '不支持的成员管理操作');
  });
}

export function batchReviewJoinApplicants(params: {
  clubKey: string | number;
  actorUid: string;
  isSysAdmin?: boolean;
  targetUids: string[];
  decision: 'APPROVE' | 'REJECT';
}): { processedCount: number } {
  const decision = String(params.decision || '').trim().toUpperCase();
  if (decision !== 'APPROVE' && decision !== 'REJECT') {
    throw new ClubHttpError(400, 'INVALID_DECISION', '批量审批操作必须为 APPROVE 或 REJECT');
  }
  const cleanUids = Array.from(
    new Set((params.targetUids || []).map((u) => String(u || '').trim()).filter(Boolean))
  );
  if (cleanUids.length === 0) {
    return { processedCount: 0 };
  }

  return runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    const isSysAdmin = Boolean(params.isSysAdmin);
    const actorRel = getViewerMembership(db, club.id, params.actorUid);
    if (!hasMinClubRole(actorRel.memberRole, 'VICE_LEADER', isSysAdmin)) {
      throw new ClubHttpError(403, 'FORBIDDEN_BATCH_REVIEW', '仅社团长或副社长可批量审批入团申请');
    }
    if (club.status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法批量审批入团申请');
    }

    const now = Date.now();
    const placeholders = cleanUids.map(() => '?').join(',');
    let changes = 0;

    if (decision === 'APPROVE') {
      const res = db
        .prepare(
          `UPDATE club_memberships
           SET member_role = 'MEMBER',
               is_following = 1,
               joined_via = 'APPLY',
               joined_at = ?,
               updated_at = ?
           WHERE club_id = ?
             AND member_role = 'PENDING'
             AND user_id IN (${placeholders})`
        )
        .run(now, now, club.id, ...cleanUids);
      changes = res.changes;
    } else {
      const res = db
        .prepare(
          `UPDATE club_memberships
           SET member_role = 'NONE',
               apply_reason = NULL,
               updated_at = ?
           WHERE club_id = ?
             AND member_role = 'PENDING'
             AND user_id IN (${placeholders})`
        )
        .run(now, club.id, ...cleanUids);
      changes = res.changes;
    }

    recalcClubCounts(db, club.id);
    return { processedCount: changes };
  });
}

export function leaveClub(params: {
  clubKey: string | number;
  userId: string;
}): { isFollowing: boolean; memberRole: 'NONE'; memberCount: number; followerCount: number } {
  return runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    const existing = db
      .prepare('SELECT * FROM club_memberships WHERE club_id = ? AND user_id = ? LIMIT 1')
      .get(club.id, params.userId) as RawMemberJoinRow | undefined;

    const currentRole = existing ? normalizeClubRole(existing.member_role) : 'NONE';
    if (currentRole === 'NONE') {
      throw new ClubHttpError(400, 'NOT_A_MEMBER', '您当前并非该社团成员');
    }
    if (currentRole === 'LEADER') {
      throw new ClubHttpError(
        400,
        'LEADER_MUST_TRANSFER',
        '社团长退出社团前必须先将社长职务移交给本社另一名正式成员'
      );
    }

    const now = Date.now();
    db.prepare(
      `UPDATE club_memberships
       SET member_role = 'NONE',
           title_label = NULL,
           apply_reason = NULL,
           joined_via = NULL,
           joined_at = NULL,
           updated_at = ?
       WHERE club_id = ? AND user_id = ?`
    ).run(now, club.id, params.userId);

    const counts = recalcClubCounts(db, club.id);
    return {
      isFollowing: existing ? existing.is_following === 1 : false,
      memberRole: 'NONE',
      memberCount: counts.memberCount,
      followerCount: counts.followerCount
    };
  });
}

export function transferClubLeadership(params: {
  clubKey: string | number;
  actorUid: string;
  isSysAdmin?: boolean;
  targetUid: string;
}): { newLeaderUid: string } {
  return runTransaction((db) => {
    const club = requireClubRow(db, params.clubKey);
    const isSysAdmin = Boolean(params.isSysAdmin);
    const actorRel = getViewerMembership(db, club.id, params.actorUid);

    if (!isSysAdmin && actorRel.memberRole !== 'LEADER') {
      throw new ClubHttpError(403, 'ONLY_LEADER_CAN_TRANSFER', '仅现任社团长或系统管理员可执行换届移交');
    }
    if (club.status === 'ARCHIVED' && !isSysAdmin) {
      throw new ClubHttpError(400, 'CLUB_ARCHIVED', '归档社团无法执行换届移交');
    }

    const targetUid = String(params.targetUid || '').trim();
    if (!targetUid) {
      throw new ClubHttpError(400, 'INVALID_TRANSFER_TARGET', '请选择有效的继任社长');
    }

    const targetMembership = db
      .prepare('SELECT * FROM club_memberships WHERE club_id = ? AND user_id = ? LIMIT 1')
      .get(club.id, targetUid) as RawMemberJoinRow | undefined;

    const targetRole = targetMembership ? normalizeClubRole(targetMembership.member_role) : 'NONE';
    if (targetRole === 'LEADER') {
      throw new ClubHttpError(400, 'ALREADY_LEADER', '该成员已是现任社团长');
    }
    if (!isFormalMemberRole(targetRole)) {
      throw new ClubHttpError(
        400,
        'INVALID_TRANSFER_TARGET',
        '继任社长必须是本社团现有正式成员（社员、干事或副社长）'
      );
    }

    const now = Date.now();
    // 原社长自动转为副社长
    db.prepare(
      `UPDATE club_memberships
       SET member_role = 'VICE_LEADER',
           title_label = CASE WHEN title_label = '社团长' THEN '前任社长' ELSE title_label END,
           updated_at = ?
       WHERE club_id = ? AND member_role = 'LEADER'`
    ).run(now, club.id);

    // 继任者升为社长并确保关注开启
    db.prepare(
      `UPDATE club_memberships
       SET member_role = 'LEADER',
           is_following = 1,
           title_label = COALESCE(title_label, '社团长'),
           updated_at = ?
       WHERE club_id = ? AND user_id = ?`
    ).run(now, club.id, targetUid);

    db.prepare('UPDATE clubs SET owner_user_id = ?, updated_at = ? WHERE id = ?').run(
      targetUid,
      now,
      club.id
    );

    recalcClubCounts(db, club.id);
    return { newLeaderUid: targetUid };
  });
}

export function getClubManagementDashboard(params: {
  clubKey: string | number;
  actorUid: string;
  isSysAdmin?: boolean;
}): ClubManagementDashboardDTO {
  const db = getDb();
  const clubRow = requireClubRow(db, params.clubKey);
  const isSysAdmin = Boolean(params.isSysAdmin);
  const actorRel = getViewerMembership(db, clubRow.id, params.actorUid);

  if (!hasMinClubRole(actorRel.memberRole, 'OFFICER', isSysAdmin)) {
    throw new ClubHttpError(
      403,
      'FORBIDDEN_CLUB_DASHBOARD',
      '仅社团骨干干事及以上干部可访问社团管理工作台'
    );
  }

  const clubDetail = getClubDetail({
    clubKey: clubRow.id,
    viewerUid: params.actorUid,
    isSysAdmin
  });

  const pendingApplicantRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM club_memberships WHERE club_id = ? AND member_role = 'PENDING'"
    )
    .get(clubRow.id) as { cnt: number };

  const pendingQuestionRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM club_questions WHERE club_id = ? AND status = 'PENDING'"
    )
    .get(clubRow.id) as { cnt: number };

  const activeEventRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM club_events WHERE club_id = ? AND status IN ('UPCOMING', 'ONGOING')"
    )
    .get(clubRow.id) as { cnt: number };

  const albumCountRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM club_albums WHERE club_id = ?')
    .get(clubRow.id) as { cnt: number };

  const postCountRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM club_posts WHERE club_id = ?')
    .get(clubRow.id) as { cnt: number };

  const latestPopup = db
    .prepare(
      `SELECT id, title, ack_count
       FROM club_announcements
       WHERE club_id = ? AND is_popup = 1
       ORDER BY created_at DESC, id DESC
       LIMIT 1`
    )
    .get(clubRow.id) as { id: number; title: string; ack_count: number } | undefined;

  let latestPopupAckCount = 0;
  let latestPopupAckRate: number | null = null;
  const totalMembers = clubDetail.memberCount;

  if (latestPopup) {
    // 统计当前正式成员中已确认该强提醒的人数，确保确认率处于 0..100%
    const validAckRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM club_announcement_reads r
         INNER JOIN club_memberships m
           ON m.club_id = ?
          AND m.user_id = r.user_id
          AND m.member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER')
         WHERE r.announcement_id = ?`
      )
      .get(clubRow.id, latestPopup.id) as { cnt: number };
    latestPopupAckCount = Number(validAckRow?.cnt) || 0;
    latestPopupAckRate =
      totalMembers > 0 ? Math.min(100, Math.round((latestPopupAckCount / totalMembers) * 100)) : 100;
  }

  const activeInviteCode = getActiveInviteCode({
    clubKey: clubRow.id,
    actorUid: params.actorUid,
    isSysAdmin
  });

  return {
    club: clubDetail,
    stats: {
      memberCount: clubDetail.memberCount,
      followerCount: clubDetail.followerCount,
      pendingApplicantCount: Number(pendingApplicantRow?.cnt) || 0,
      pendingQuestionCount: Number(pendingQuestionRow?.cnt) || 0,
      activeEventCount: Number(activeEventRow?.cnt) || 0,
      albumCount: Number(albumCountRow?.cnt) || 0,
      postCount: Number(postCountRow?.cnt) || 0,
      latestPopupAckRate,
      latestPopupAckCount,
      latestPopupTotalMembers: totalMembers,
      latestPopupTitle: latestPopup ? latestPopup.title : null
    },
    activeInviteCode
  };
}
