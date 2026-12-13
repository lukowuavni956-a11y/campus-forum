// src/lib/server/clubsSerializer.ts
import type Database from 'better-sqlite3';
import { resolveUserVerification } from './auth';
import { ROLE_RANK, normalizeClubRole, isFormalMemberRole } from './clubsAuth';
import type { ClubRow } from './clubsAuth';
import type {
  ClubAuthorBriefDTO,
  ClubAffiliationBadgeDTO,
  ClubSummaryDTO,
  ClubMemberDTO,
  ClubQuestionDTO,
  ClubMemberRole,
  ClubQuestionStatus
} from '@lib/clubs/types';

export interface RawPublicUserRow {
  uid: string;
  account: string;
  nickname: string;
  avatar_url: string | null;
  verified?: number | null;
  verified_type?: string | null;
  is_admin?: number | null;
}

export interface RawMemberJoinRow {
  id: number;
  club_id: number;
  user_id: string;
  is_following: number;
  member_role: string;
  apply_reason: string | null;
  real_name_note: string | null;
  title_label: string | null;
  joined_via: string | null;
  joined_at: number | null;
  created_at: number;
  updated_at?: number;
  account?: string;
  nickname?: string;
  avatar_url?: string | null;
  verified?: number | null;
  verified_type?: string | null;
  is_admin?: number | null;
}

export interface RawQuestionRow {
  id: number;
  club_id: number;
  asker_id: string;
  is_anonymous: number;
  question: string;
  answer: string | null;
  answered_by: string | null;
  is_pinned: number;
  status: string;
  created_at: number;
  answered_at: number | null;
}

export function safeParseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((s) => s.length > 0);
  } catch {
    return [];
  }
}

export function toAuthorBrief(row: RawPublicUserRow | null | undefined, fallbackUid = ''): ClubAuthorBriefDTO {
  if (!row) {
    return {
      uid: fallbackUid,
      account: fallbackUid || 'unknown',
      nickname: '校园用户',
      avatarUrl: '/assets/avatars/default.png',
      verified: false,
      verifiedType: null
    };
  }
  const ver = resolveUserVerification(row);
  return {
    uid: row.uid,
    account: row.account,
    nickname: row.nickname || row.account || row.uid,
    avatarUrl: row.avatar_url || '/assets/avatars/default.png',
    verified: ver.verified,
    verifiedType: ver.verifiedType
  };
}

export function hydrateAuthorsAndAffiliations(
  db: Database.Database,
  userIds: string[],
  contextClubId?: number
): Map<string, { author: ClubAuthorBriefDTO; affiliation: ClubAffiliationBadgeDTO | null }> {
  const uniqueUids = Array.from(
    new Set((userIds || []).map((id) => String(id || '').trim()).filter(Boolean))
  );
  const result = new Map<
    string,
    { author: ClubAuthorBriefDTO; affiliation: ClubAffiliationBadgeDTO | null }
  >();
  if (uniqueUids.length === 0) return result;

  const placeholders = uniqueUids.map(() => '?').join(',');
  const userRows = db
    .prepare(
      `SELECT uid, account, nickname, avatar_url, verified, verified_type, is_admin
       FROM users
       WHERE uid IN (${placeholders})`
    )
    .all(...uniqueUids) as RawPublicUserRow[];

  const userMap = new Map<string, ClubAuthorBriefDTO>();
  for (const r of userRows) {
    userMap.set(r.uid, toAuthorBrief(r));
  }

  // 批量查询这些用户在所有 ACTIVE 社团中的正式成员身份
  const membershipRows = db
    .prepare(
      `SELECT
         m.user_id,
         m.club_id,
         m.member_role,
         m.title_label,
         m.joined_at,
         c.slug,
         c.name,
         c.name_en,
         c.avatar_url,
         c.custom_badge_url,
         c.badge_color
       FROM club_memberships m
       INNER JOIN clubs c ON c.id = m.club_id
       WHERE m.user_id IN (${placeholders})
         AND m.member_role IN ('MEMBER', 'OFFICER', 'VICE_LEADER', 'LEADER')
         AND c.status = 'ACTIVE'`
    )
    .all(...uniqueUids) as Array<{
    user_id: string;
    club_id: number;
    member_role: string;
    title_label: string | null;
    joined_at: number | null;
    slug: string;
    name: string;
    name_en: string | null;
    avatar_url: string | null;
    custom_badge_url: string | null;
    badge_color: string;
  }>;

  const bestAffiliationMap = new Map<
    string,
    { rankScore: number; badge: ClubAffiliationBadgeDTO }
  >();

  for (const m of membershipRows) {
    const role = normalizeClubRole(m.member_role);
    if (!isFormalMemberRole(role)) continue;
    // 若指定了 contextClubId 且该用户属于此社团，给予最高优先级权重 (+100)
    const contextBonus =
      typeof contextClubId === 'number' && m.club_id === contextClubId ? 100 : 0;
    const score = contextBonus + ROLE_RANK[role] * 10;

    const existing = bestAffiliationMap.get(m.user_id);
    if (!existing || score > existing.rankScore) {
      bestAffiliationMap.set(m.user_id, {
        rankScore: score,
        badge: {
          clubId: m.club_id,
          slug: m.slug,
          name: m.name,
          nameEn: m.name_en ?? null,
          avatarUrl: m.avatar_url ?? null,
          customBadgeUrl: m.custom_badge_url ?? null,
          badgeColor: m.badge_color || '#1D9BF0',
          memberRole: role,
          titleLabel: m.title_label ?? null
        }
      });
    }
  }

  for (const uid of uniqueUids) {
    result.set(uid, {
      author: userMap.get(uid) ?? toAuthorBrief(null, uid),
      affiliation: bestAffiliationMap.get(uid)?.badge ?? null
    });
  }

  return result;
}

export function serializeClubSummary(
  row: ClubRow,
  viewerRelation: {
    isFollowing: boolean;
    memberRole: ClubMemberRole;
    hasUnreadPopup?: boolean;
  }
): ClubSummaryDTO {
  const normalizedCat =
    typeof row.category === 'string' ? row.category.trim().replace(/\s+/g, ' ') : '';
  const dto: ClubSummaryDTO = {
    id: row.id,
    slug: row.slug,
    name: row.name,
    nameEn: row.name_en ?? null,
    category: normalizedCat || 'OTHER',
    campusDivision: row.campus_division,
    recruitingStatus: row.recruiting_status,
    avatarUrl: row.avatar_url ?? null,
    bannerUrl: row.banner_url ?? null,
    bio: row.bio || '',
    scheduleInfo: row.schedule_info ?? null,
    locationInfo: row.location_info ?? null,
    joinGuide: row.join_guide ?? null,
    featuredQuote: row.featured_quote ?? null,
    ownerUserId: row.owner_user_id ?? null,
    customBadgeUrl: row.custom_badge_url ?? null,
    badgeColor: row.badge_color || '#1D9BF0',
    status: row.status,
    memberCount: Number(row.member_count) || 0,
    followerCount: Number(row.follower_count) || 0,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    viewerIsFollowing: Boolean(viewerRelation.isFollowing),
    viewerRole: normalizeClubRole(viewerRelation.memberRole)
  };
  if (typeof viewerRelation.hasUnreadPopup === 'boolean') {
    dto.hasUnreadPopup = viewerRelation.hasUnreadPopup;
  }
  return dto;
}

export function serializeClubMember(
  row: RawMemberJoinRow,
  options: {
    canViewRealName: boolean;
    affiliation: ClubAffiliationBadgeDTO | null;
  }
): ClubMemberDTO {
  const userBrief = toAuthorBrief(
    row.account
      ? {
          uid: row.user_id,
          account: row.account,
          nickname: row.nickname || row.account,
          avatar_url: row.avatar_url ?? null,
          verified: row.verified ?? 0,
          verified_type: row.verified_type ?? null,
          is_admin: row.is_admin ?? 0
        }
      : null,
    row.user_id
  );

  const dto: ClubMemberDTO = {
    id: row.id,
    clubId: row.club_id,
    userId: row.user_id,
    isFollowing: row.is_following === 1,
    memberRole: normalizeClubRole(row.member_role),
    titleLabel: row.title_label ?? null,
    joinedVia: row.joined_via ?? null,
    joinedAt: row.joined_at ?? null,
    createdAt: Number(row.created_at) || 0,
    user: userBrief,
    affiliation: options.affiliation
  };

  // 安全红线：非本社副社长/社长/超管视角，物理不挂载 realNameNote 与 applyReason 键
  if (options.canViewRealName) {
    dto.realNameNote = row.real_name_note ?? null;
    dto.applyReason = row.apply_reason ?? null;
  }

  return dto;
}

export function serializeClubQuestion(
  row: RawQuestionRow,
  options: {
    askerBrief: ClubAuthorBriefDTO | null;
    askerAffiliation?: ClubAffiliationBadgeDTO | null;
    answererBrief: ClubAuthorBriefDTO | null;
    isSysAdmin: boolean;
  }
): ClubQuestionDTO {
  const isAnon = row.is_anonymous === 1;
  // 安全红线：is_anonymous = 1 时对非系统管理员彻底剥离 askerId 与 asker 对象
  const hideAsker = isAnon && !options.isSysAdmin;

  return {
    id: row.id,
    clubId: row.club_id,
    askerId: hideAsker ? null : row.asker_id,
    asker: hideAsker ? null : options.askerBrief,
    askerAffiliation: hideAsker ? null : options.askerAffiliation ?? null,
    isAnonymous: isAnon,
    question: row.question,
    answer: row.answer ?? null,
    answeredBy: row.answered_by ?? null,
    answerer: row.answered_by ? options.answererBrief : null,
    isPinned: row.is_pinned === 1,
    status: (row.status as ClubQuestionStatus) || 'PENDING',
    createdAt: Number(row.created_at) || 0,
    answeredAt: row.answered_at ? Number(row.answered_at) : null
  };
}
