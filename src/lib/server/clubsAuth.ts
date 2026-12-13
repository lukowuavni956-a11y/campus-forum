// src/lib/server/clubsAuth.ts
import type Database from 'better-sqlite3';
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from './db';
import { authenticateActiveUser, getAuthenticatedUser } from './auth';
import { sanitizeMediaOrWebUrl } from './rateLimit';
import type { UserEntity } from './types/db';
import type {
  ClubCategory,
  CampusDivision,
  RecruitingStatus,
  ClubStatus,
  ClubMemberRole
} from '@lib/clubs/types';

export interface ClubRow {
  id: number;
  slug: string;
  name: string;
  name_en: string | null;
  category: ClubCategory;
  campus_division: CampusDivision;
  recruiting_status: RecruitingStatus;
  avatar_url: string | null;
  banner_url: string | null;
  bio: string;
  schedule_info: string | null;
  location_info: string | null;
  join_guide: string | null;
  featured_quote: string | null;
  owner_user_id: string | null;
  custom_badge_url: string | null;
  badge_color: string;
  status: ClubStatus;
  member_count: number;
  follower_count: number;
  created_at: number;
  updated_at: number;
}

export class ClubHttpError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ClubHttpError';
    this.status = status;
    this.code = code;
  }
}

export const ROLE_RANK: Record<ClubMemberRole, number> = {
  NONE: 0,
  PENDING: 1,
  MEMBER: 2,
  OFFICER: 3,
  VICE_LEADER: 4,
  LEADER: 5
};

const VALID_ROLES = new Set<ClubMemberRole>([
  'NONE',
  'PENDING',
  'MEMBER',
  'OFFICER',
  'VICE_LEADER',
  'LEADER'
]);

export function normalizeClubRole(raw: unknown): ClubMemberRole {
  const s = String(raw || 'NONE').trim().toUpperCase() as ClubMemberRole;
  return VALID_ROLES.has(s) ? s : 'NONE';
}

export function isFormalMemberRole(role: ClubMemberRole): boolean {
  return ROLE_RANK[normalizeClubRole(role)] >= ROLE_RANK.MEMBER;
}

export function hasMinClubRole(
  role: ClubMemberRole,
  minRole: ClubMemberRole,
  isSysAdmin = false
): boolean {
  if (isSysAdmin) return true;
  return ROLE_RANK[normalizeClubRole(role)] >= ROLE_RANK[minRole];
}

export function isSystemAdminUser(
  user: { uid?: string | null; account?: string | null; is_admin?: number | boolean | null } | null | undefined
): boolean {
  if (!user) return false;
  return Boolean(
    user.is_admin === 1 ||
      user.is_admin === true ||
      String(user.account || '').trim().toLowerCase() === 'admin' ||
      String(user.uid || '') === '10000001'
  );
}

export function getOptionalClubViewer(
  req: NextApiRequest,
  res: NextApiResponse
): { user: UserEntity; isSysAdmin: boolean } | null {
  const session = getAuthenticatedUser(req, { res });
  if (!session || !session.uid) return null;
  const db = getDb();
  const user = db
    .prepare('SELECT * FROM users WHERE uid = ? LIMIT 1')
    .get(session.uid) as UserEntity | undefined;
  if (!user || user.is_banned === 1) return null;
  return {
    user,
    isSysAdmin: isSystemAdminUser(user)
  };
}

export function requireClubViewer(
  req: NextApiRequest,
  res: NextApiResponse,
  options: { checkMuted?: boolean } = {}
): { user: UserEntity; isSysAdmin: boolean } | null {
  const active = authenticateActiveUser(req, res, { checkMuted: options.checkMuted });
  if (!active) return null;
  return {
    user: active.user,
    isSysAdmin: isSystemAdminUser(active.user)
  };
}

export function requireClubSystemAdmin(
  req: NextApiRequest,
  res: NextApiResponse
): { user: UserEntity; isSysAdmin: true } | null {
  const viewer = requireClubViewer(req, res);
  if (!viewer) return null;
  if (!viewer.isSysAdmin) {
    res.status(403).json({
      success: false,
      error: '仅系统管理员可执行此社团治理操作',
      code: 'FORBIDDEN_ADMIN_ONLY'
    });
    return null;
  }
  return { user: viewer.user, isSysAdmin: true };
}

export function resolveClubByKey(
  db: Database.Database,
  clubKey: string | number
): ClubRow | null {
  const cleaned = String(clubKey ?? '').trim();
  if (!cleaned) return null;

  if (/^\d+$/.test(cleaned)) {
    const numId = Number(cleaned);
    if (Number.isSafeInteger(numId) && numId > 0) {
      const byId = db.prepare('SELECT * FROM clubs WHERE id = ? LIMIT 1').get(numId) as
        | ClubRow
        | undefined;
      if (byId) return byId;
    }
  }

  const bySlug = db
    .prepare('SELECT * FROM clubs WHERE slug = ? COLLATE NOCASE LIMIT 1')
    .get(cleaned) as ClubRow | undefined;
  return bySlug ?? null;
}

export function getViewerMembership(
  db: Database.Database,
  clubId: number,
  userId: string | null | undefined
): { isFollowing: boolean; memberRole: ClubMemberRole } {
  if (!userId || !clubId) {
    return { isFollowing: false, memberRole: 'NONE' };
  }
  const row = db
    .prepare(
      'SELECT is_following, member_role FROM club_memberships WHERE club_id = ? AND user_id = ? LIMIT 1'
    )
    .get(clubId, userId) as { is_following: number; member_role: string } | undefined;

  if (!row) {
    return { isFollowing: false, memberRole: 'NONE' };
  }
  return {
    isFollowing: row.is_following === 1,
    memberRole: normalizeClubRole(row.member_role)
  };
}

export function handleClubApiError(res: NextApiResponse, err: unknown): void {
  if (err instanceof ClubHttpError) {
    res.status(err.status).json({
      success: false,
      error: err.message,
      code: err.code
    });
    return;
  }
  console.error('[Clubs API Error]', err);
  res.status(500).json({
    success: false,
    error: '服务器内部异常，请稍后重试',
    code: 'INTERNAL_SERVER_ERROR'
  });
}

export function sanitizeClubUrlOrThrow(
  rawUrl: unknown,
  options?: { maxLength?: number }
): string | null {
  if (rawUrl === null || rawUrl === undefined) return null;
  if (typeof rawUrl !== 'string') {
    throw new ClubHttpError(400, 'INVALID_MEDIA_URL', '媒体链接格式无效');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith('/api/uploads/')
    ? '/uploads/' + trimmed.slice('/api/uploads/'.length)
    : trimmed;
  const safe = sanitizeMediaOrWebUrl(normalized, {
    allowExternalHttp: false,
    maxLength: options?.maxLength ?? 512
  });
  if (!safe || !safe.startsWith('/uploads/') || safe.includes('..')) {
    throw new ClubHttpError(
      400,
      'INVALID_MEDIA_URL',
      '仅支持站内安全上传路径（/uploads/...），禁止使用外部链接'
    );
  }
  return safe;
}
