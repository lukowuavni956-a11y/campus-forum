// src/lib/clubs/i18n.ts
import {
  PRESET_CLUB_CATEGORIES,
  MAX_CLUB_CATEGORY_LENGTH
} from './types';
import type {
  PresetClubCategory,
  ClubCategory,
  CampusDivision,
  RecruitingStatus,
  ClubStatus,
  ClubMemberRole,
  ClubVisibility,
  ClubEventStatus,
  ClubApplicationStatus
} from './types';

export { PRESET_CLUB_CATEGORIES, MAX_CLUB_CATEGORY_LENGTH };
export type { PresetClubCategory };

export const CORE_PRESET_CLUB_CATEGORIES: readonly PresetClubCategory[] = [
  'ACADEMIC',
  'ARTS',
  'SPORTS',
  'ACG',
  'PUBLIC_GOOD'
];

export const CLUB_CATEGORIES: readonly PresetClubCategory[] = PRESET_CLUB_CATEGORIES;

export const CAMPUS_DIVISIONS: CampusDivision[] = ['ALL', 'HIGH', 'INTL'];

const PRESET_CATEGORY_SET = new Set<string>(PRESET_CLUB_CATEGORIES);

const PRESET_CATEGORY_LABELS: Record<PresetClubCategory | 'GENERAL', [string, string]> = {
  ACADEMIC: ['学术科创', 'Academic & STEM'],
  ARTS: ['文艺展演', 'Arts & Music'],
  SPORTS: ['体育竞技', 'Sports'],
  ACG: ['桌游动漫', 'ACG & Tabletop'],
  PUBLIC_GOOD: ['公益实践', 'Public Service'],
  OTHER: ['其他', 'Other'],
  GENERAL: ['综合兴趣', 'General']
};

const PRESET_ALIAS_TO_CODE = new Map<string, PresetClubCategory>(
  PRESET_CLUB_CATEGORIES.flatMap((code) => {
    const [zh, en] = PRESET_CATEGORY_LABELS[code];
    return [
      [code.toLowerCase(), code],
      [zh.toLowerCase(), code],
      [en.toLowerCase(), code]
    ] as Array<[string, PresetClubCategory]>;
  })
);

export function isPresetClubCategory(cat: unknown): cat is PresetClubCategory {
  if (typeof cat !== 'string') return false;
  return PRESET_CATEGORY_SET.has(cat.trim());
}

export function matchPresetClubCategory(raw: string): PresetClubCategory | null {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!cleaned) return null;
  return PRESET_ALIAS_TO_CODE.get(cleaned.toLowerCase()) ?? null;
}

export function getClubCategoryLabel(cat: ClubCategory, isZh: boolean): string {
  const trimmed = String(cat ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!trimmed) {
    return isZh ? PRESET_CATEGORY_LABELS.OTHER[0] : PRESET_CATEGORY_LABELS.OTHER[1];
  }
  const upper = trimmed.toUpperCase() as PresetClubCategory | 'GENERAL';
  const pair = PRESET_CATEGORY_LABELS[upper];
  if (pair) {
    return isZh ? pair[0] : pair[1];
  }
  return trimmed;
}

export function getCampusDivisionLabel(div: CampusDivision, isZh: boolean): string {
  const map: Record<CampusDivision, [string, string]> = {
    ALL: ['全校互通', 'All Campus'],
    HIGH: ['普高部', 'High School'],
    INTL: ['国际部', 'International']
  };
  const pair = map[div] || map.ALL;
  return isZh ? pair[0] : pair[1];
}

export function getRecruitingLabel(status: RecruitingStatus, isZh: boolean): string {
  if (status === 'OPEN') return isZh ? '招新开放中' : 'Recruiting';
  return isZh ? '常态化运作' : 'Regular Season';
}

export function getClubStatusLabel(status: ClubStatus, isZh: boolean): string {
  if (status === 'UNCLAIMED') return isZh ? '待社长认领' : 'Unclaimed';
  if (status === 'ARCHIVED') return isZh ? '已归档' : 'Archived';
  return isZh ? '正常运营' : 'Active';
}

export function getMemberRoleLabel(role: ClubMemberRole, isZh: boolean): string {
  const map: Record<ClubMemberRole, [string, string]> = {
    LEADER: ['社团长', 'President'],
    VICE_LEADER: ['副社长', 'Vice President'],
    OFFICER: ['骨干干事', 'Officer'],
    MEMBER: ['正式成员', 'Member'],
    PENDING: ['入团待审', 'Pending'],
    NONE: ['未加入', 'Visitor']
  };
  const pair = map[role] || map.NONE;
  return isZh ? pair[0] : pair[1];
}

export function getVisibilityLabel(vis: ClubVisibility, isZh: boolean): string {
  if (vis === 'MEMBERS_ONLY') return isZh ? '仅成员可见' : 'Members Only';
  return isZh ? '全校公开' : 'Public';
}

export function getEventStatusLabel(status: ClubEventStatus, isZh: boolean): string {
  const map: Record<ClubEventStatus, [string, string]> = {
    UPCOMING: ['即将开始', 'Upcoming'],
    ONGOING: ['进行中', 'Ongoing'],
    ENDED: ['已结束', 'Ended'],
    CANCELLED: ['已取消', 'Cancelled']
  };
  const pair = map[status] || map.UPCOMING;
  return isZh ? pair[0] : pair[1];
}

export function getApplicationStatusLabel(status: ClubApplicationStatus, isZh: boolean): string {
  const map: Record<ClubApplicationStatus, [string, string]> = {
    PENDING: ['待核验', 'Pending Review'],
    APPROVED: ['已通过', 'Approved'],
    REJECTED: ['已驳回', 'Declined']
  };
  const pair = map[status] || map.PENDING;
  return isZh ? pair[0] : pair[1];
}

export function formatClubCount(n: number | null | undefined, isZh: boolean): string {
  const val = Math.max(0, Number(n) || 0);
  return new Intl.NumberFormat(isZh ? 'zh-CN' : 'en-US').format(val);
}

export function formatClubRelativeTime(ts: number, isZh: boolean): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return isZh ? '刚刚' : 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return isZh ? `${diffMin} 分钟前` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return isZh ? `${diffHr} 小时前` : `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return isZh ? `${diffDay} 天前` : `${diffDay}d ago`;

  const d = new Date(ts);
  return new Intl.DateTimeFormat(isZh ? 'zh-CN' : 'en-US', {
    month: 'short',
    day: 'numeric'
  }).format(d);
}

export function formatClubDateTime(ts: number, isZh: boolean): string {
  if (!ts) return '';
  return new Intl.DateTimeFormat(isZh ? 'zh-CN' : 'en-US', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(ts));
}
