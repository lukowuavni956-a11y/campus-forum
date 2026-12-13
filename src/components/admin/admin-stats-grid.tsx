// src/components/admin/admin-stats-grid.tsx
import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import cn from 'clsx';
import { HeroIcon } from '@components/ui/hero-icon';
import { VerifiedBadge } from '@components/ui/verified-badge';
import { UserAvatar } from '@components/user/user-avatar';
import { useI18n } from '@lib/i18n';
import type { VerifiedType } from '@lib/types/user';

export interface AdminMemoryStats {
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  freeBytes: number;
  cachedBytes: number;
  usedPercent: number;
  swapTotalBytes: number;
  swapUsedBytes: number;
  swapPercent: number;
  processRssBytes: number;
  processHeapBytes: number;
}

export interface AdminDiskStats {
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  freeBytes: number;
  usedPercent: number;
  uploadsBytes: number;
  dbBytes: number;
}

export interface AdminSystemStats {
  cpuCores: number;
  loadAvg1m: number;
  loadAvg5m: number;
  uptimeSeconds: number;
  updatedAt: number;
}

export interface AdminOnlineUserPreview {
  uid: string;
  account: string;
  nickname: string;
  avatarUrl: string;
  verified: boolean;
  verifiedType: VerifiedType | null;
  lastSeenAt: number;
}

export interface AdminDauPoint {
  date: string;
  label?: string;
  count: number;
  dau?: number;
  wau?: number;
  dauWauRatio?: number;
  newUsers?: number;
  avgOnlineSeconds?: number;
  totalOnlineSeconds?: number;
  engagedUsers?: number;
  engagementRate?: number;
  postingUsers?: number;
  postingRate?: number;
  postsCount?: number;
  repliesCount?: number;
  likesCount?: number;
  repostsCount?: number;
  bookmarksCount?: number;
  followsCount?: number;
  dmsCount?: number;
  viewsCount?: number;
  totalActions?: number;
  actionsPerUser?: number;
  d1Retention?: number | null;
}

export interface AdminWeeklyPoint {
  weekKey: string;
  rangeLabel: string;
  daysCount: number;
  wau: number;
  avgDau: number;
  avgOnlineSeconds: number;
  engagedUsers: number;
  engagementRate: number;
  newUsers: number;
  postsCount: number;
  repliesCount: number;
  totalActions: number;
}

export interface AdminVerifiedCounts {
  blue: number;
  black: number;
  gold: number;
  total: number;
}

export interface AdminStatsData {
  totalUsers: number;
  totalPosts: number;
  mutedUsers: number;
  bannedUsers: number;
  bannedIpsCount?: number;
  pendingReportsCount?: number;
  totalReportsCount?: number;
  subAdminActions24hCount?: number;
  subAdminActionsTotalCount?: number;
  onlineUsersCount?: number;
  onlineUsers?: AdminOnlineUserPreview[];
  dauToday?: number;
  dauYesterday?: number;
  wauCurrent?: number;
  wauPrev7d?: number;
  mauCurrent?: number;
  stickinessRatio?: number;
  avgOnlineSecondsToday?: number;
  avgOnlineSeconds7d?: number;
  engagementRateToday?: number;
  engagementRate7d?: number;
  actionsPerUserToday?: number;
  d1RetentionLatest?: number | null;
  dauSeries?: AdminDauPoint[];
  weeklySeries?: AdminWeeklyPoint[];
  verifiedCounts?: AdminVerifiedCounts;
  boostedPosts: number;
  throttledPosts: number;
  memory?: AdminMemoryStats;
  disk?: AdminDiskStats;
  system?: AdminSystemStats;
}

interface AdminStatsGridProps {
  stats: AdminStatsData | null;
  loading: boolean;
}

type ChartMetricKey = 'dau' | 'wau' | 'online' | 'engagement';
type DateRangeFilter = 'all' | '30d' | '14d' | '7d';

function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes) || bytes < 0) return '--';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val.toFixed(i >= 3 ? 2 : i >= 2 ? 1 : 0)} ${units[i]}`;
}

function formatUptime(seconds?: number, isZh = true): string {
  if (!seconds || seconds <= 0) return '--';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) {
    return isZh ? `${days}天 ${hours}小时` : `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return isZh ? `${hours}小时 ${mins}分` : `${hours}h ${mins}m`;
  }
  return isZh ? `${mins}分钟` : `${mins}m`;
}

function formatDuration(seconds?: number, isZh = true, compact = false): string {
  if (seconds === undefined || seconds === null || seconds <= 0) {
    return isZh ? '0分' : '0m';
  }
  const s = Math.round(seconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return compact
      ? `${hrs}h${mins}m`
      : isZh
      ? `${hrs}小时 ${mins}分`
      : `${hrs}h ${mins}m`;
  }
  if (mins > 0) {
    if (compact) {
      return `${mins}m`;
    }
    return secs > 0
      ? isZh
        ? `${mins}分 ${secs}秒`
        : `${mins}m ${secs}s`
      : isZh
      ? `${mins}分钟`
      : `${mins}m`;
  }
  return isZh ? `${secs}秒` : `${secs}s`;
}

function getUsageBarColor(percent: number): string {
  if (percent >= 85) return 'bg-accent-red';
  if (percent >= 70) return 'bg-amber-500';
  return 'bg-accent-green';
}

function getUsageBadgeColor(percent: number): string {
  if (percent >= 85) return 'text-accent-red bg-accent-red/10 border-accent-red/30';
  if (percent >= 70) return 'text-amber-500 bg-amber-500/10 border-amber-500/30';
  return 'text-accent-green bg-accent-green/10 border-accent-green/30';
}

export function AdminStatsGrid({ stats, loading }: AdminStatsGridProps): JSX.Element {
  const { t, isZh } = useI18n();
  const chartScrollRef = useRef<HTMLDivElement | null>(null);

  const [chartMetric, setChartMetric] = useState<ChartMetricKey>('dau');
  const [rangeFilter, setRangeFilter] = useState<DateRangeFilter>('all');

  const totalUsers = stats?.totalUsers || 0;
  const onlineCount = stats?.onlineUsersCount ?? 0;
  const dauToday = stats?.dauToday ?? 0;
  const dauYesterday = stats?.dauYesterday ?? 0;
  const dauDelta = dauToday - dauYesterday;
  const dauRate = totalUsers > 0 ? Number(((dauToday / totalUsers) * 100).toFixed(1)) : 0;

  const wauCurrent = stats?.wauCurrent ?? 0;
  const wauPrev7d = stats?.wauPrev7d ?? 0;
  const wauDelta = wauCurrent - wauPrev7d;
  const mauCurrent = stats?.mauCurrent ?? wauCurrent;
  const stickiness = stats?.stickinessRatio ?? (wauCurrent > 0 ? Number(((dauToday / wauCurrent) * 100).toFixed(1)) : 0);

  const avgOnlineToday = stats?.avgOnlineSecondsToday ?? 0;
  const avgOnline7d = stats?.avgOnlineSeconds7d ?? 0;

  const engRateToday = stats?.engagementRateToday ?? 0;
  const engRate7d = stats?.engagementRate7d ?? 0;
  const actionsPerUserToday = stats?.actionsPerUserToday ?? 0;
  const d1RetentionLatest = stats?.d1RetentionLatest ?? null;

  const verifiedCounts = stats?.verifiedCounts ?? { blue: 0, black: 0, gold: 0, total: 0 };
  const totalPenalties =
    (stats?.mutedUsers || 0) + (stats?.bannedUsers || 0) + (stats?.bannedIpsCount || 0);
  const moderatedTraffic = (stats?.boostedPosts || 0) + (stats?.throttledPosts || 0);

  const allDauSeries = stats?.dauSeries ?? [];
  const todayRow = allDauSeries.length > 0 ? allDauSeries[allDauSeries.length - 1] : undefined;

  const filteredSeries =
    rangeFilter === 'all'
      ? allDauSeries
      : rangeFilter === '30d'
      ? allDauSeries.slice(-30)
      : rangeFilter === '14d'
      ? allDauSeries.slice(-14)
      : allDauSeries.slice(-7);

  // 图表横向滚动时默认定位到最新日期（最右侧）
  useEffect(() => {
    const el = chartScrollRef.current;
    if (el && el.scrollWidth > el.clientWidth) {
      el.scrollLeft = el.scrollWidth;
    }
  }, [filteredSeries.length, rangeFilter, chartMetric]);

  const getMetricNumeric = (pt: AdminDauPoint): number => {
    if (chartMetric === 'wau') return pt.wau ?? pt.count ?? 0;
    if (chartMetric === 'online') return Math.round((pt.avgOnlineSeconds ?? 0) / 60);
    if (chartMetric === 'engagement') return pt.engagementRate ?? 0;
    return pt.dau ?? pt.count ?? 0;
  };

  const formatMetricShort = (pt: AdminDauPoint): string => {
    if (chartMetric === 'wau') return `${pt.wau ?? pt.count ?? 0}`;
    if (chartMetric === 'online') return formatDuration(pt.avgOnlineSeconds ?? 0, isZh, true);
    if (chartMetric === 'engagement') return `${Math.round(pt.engagementRate ?? 0)}%`;
    return `${pt.dau ?? pt.count ?? 0}`;
  };

  const maxChartVal = Math.max(1, ...filteredSeries.map((d) => getMetricNumeric(d)));
  const onlineUsers = stats?.onlineUsers ?? [];

  const mem = stats?.memory;
  const disk = stats?.disk;
  const sys = stats?.system;
  const memPercent = mem?.usedPercent ?? 0;
  const diskPercent = disk?.usedPercent ?? 0;

  return (
    <div className='flex flex-col gap-3 p-4'>
      {/* 顶部 8 项核心社区运营、周活、时长与互动率指标卡片 */}
      <div className='grid grid-cols-2 sm:grid-cols-4 gap-3'>
        {/* 1. 当前在线 */}
        <div className='flex flex-col justify-between p-4 rounded-2xl border border-accent-green/30 bg-main-sidebar-background transition'>
          <div className='flex items-center justify-between'>
            <span className='inline-flex items-center gap-1.5 text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              <span className='h-2 w-2 rounded-full bg-accent-green animate-pulse' />
              <span>{isZh ? '当前在线' : 'Online Now'}</span>
            </span>
            <div className='p-1.5 rounded-xl bg-accent-green/10'>
              <HeroIcon className='h-4 w-4 text-accent-green' iconName='SignalIcon' />
            </div>
          </div>
          <div className='mt-2.5'>
            <p className='text-2xl font-black text-accent-green'>
              {loading && !stats ? '...' : onlineCount}
            </p>
            <p className='text-[11px] text-light-secondary dark:text-dark-secondary mt-0.5 truncate'>
              {isZh ? '2 分钟内实时前台活跃' : 'Active in last 2m'}
            </p>
          </div>
        </div>

        {/* 2. 今日日活 (DAU) */}
        <div className='flex flex-col justify-between p-4 rounded-2xl border border-[#1D9BF0]/30 bg-main-sidebar-background transition'>
          <div className='flex items-center justify-between'>
            <span className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              {isZh ? '今日日活 (DAU)' : 'Today DAU'}
            </span>
            <div className='p-1.5 rounded-xl bg-[#1D9BF0]/10'>
              <HeroIcon className='h-4 w-4 text-[#1D9BF0]' iconName='ChartBarIcon' />
            </div>
          </div>
          <div className='mt-2.5'>
            <div className='flex items-baseline gap-1.5'>
              <p className='text-2xl font-black text-[#1D9BF0]'>
                {loading && !stats ? '...' : dauToday}
              </p>
              <span className='text-[11px] font-bold text-light-secondary dark:text-dark-secondary'>
                ({dauRate}%)
              </span>
            </div>
            <p className='text-[11px] text-light-secondary dark:text-dark-secondary mt-0.5 truncate'>
              {isZh
                ? `昨日 ${dauYesterday} (${dauDelta >= 0 ? `+${dauDelta}` : dauDelta})`
                : `Yesterday: ${dauYesterday} (${dauDelta >= 0 ? `+${dauDelta}` : dauDelta})`}
            </p>
          </div>
        </div>

        {/* 3. 近 7 日周活 (WAU) + 粘性比 */}
        <div className='flex flex-col justify-between p-4 rounded-2xl border border-[#1D9BF0]/30 bg-main-sidebar-background transition'>
          <div className='flex items-center justify-between'>
            <span className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              {isZh ? '近 7 日周活 (WAU)' : '7-Day WAU'}
            </span>
            <div className='p-1.5 rounded-xl bg-[#1D9BF0]/10'>
              <HeroIcon className='h-4 w-4 text-[#1D9BF0]' iconName='UserGroupIcon' />
            </div>
          </div>
          <div className='mt-2.5'>
            <div className='flex items-baseline gap-1.5'>
              <p className='text-2xl font-black text-light-primary dark:text-dark-primary'>
                {loading && !stats ? '...' : wauCurrent}
              </p>
              {wauPrev7d > 0 && (
                <span
                  className={cn(
                    'text-[11px] font-bold',
                    wauDelta >= 0 ? 'text-accent-green' : 'text-light-secondary dark:text-dark-secondary'
                  )}
                >
                  {wauDelta >= 0 ? `+${wauDelta}` : wauDelta}
                </span>
              )}
            </div>
            <p className='text-[11px] text-light-secondary dark:text-dark-secondary mt-0.5 truncate'>
              {isZh
                ? `粘性 DAU/WAU ${stickiness}% · 30日活 ${mauCurrent}`
                : `Stickiness ${stickiness}% · MAU ${mauCurrent}`}
            </p>
          </div>
        </div>

        {/* 4. 每日用户平均在线时长 */}
        <div className='flex flex-col justify-between p-4 rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background transition'>
          <div className='flex items-center justify-between'>
            <span className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              {isZh ? '平均在线时长' : 'Avg Online Time'}
            </span>
            <div className='p-1.5 rounded-xl bg-[#1D9BF0]/10'>
              <HeroIcon className='h-4 w-4 text-[#1D9BF0]' iconName='ClockIcon' />
            </div>
          </div>
          <div className='mt-2.5'>
            <p className='text-xl sm:text-2xl font-black text-light-primary dark:text-dark-primary truncate'>
              {loading && !stats ? '...' : formatDuration(avgOnlineToday, isZh)}
            </p>
            <p className='text-[11px] text-light-secondary dark:text-dark-secondary mt-0.5 truncate'>
              {isZh
                ? `近7日人均 ${formatDuration(avgOnline7d, isZh)}`
                : `7d Avg: ${formatDuration(avgOnline7d, isZh)}`}
            </p>
          </div>
        </div>

        {/* 5. 每日互动率 & 次日留存 */}
        <div className='flex flex-col justify-between p-4 rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background transition'>
          <div className='flex items-center justify-between'>
            <span className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              {isZh ? '今日互动率' : 'Engagement Rate'}
            </span>
            <div className='p-1.5 rounded-xl bg-accent-green/10'>
              <HeroIcon className='h-4 w-4 text-accent-green' iconName='FireIcon' />
            </div>
          </div>
          <div className='mt-2.5'>
            <div className='flex items-baseline gap-1.5'>
              <p className='text-2xl font-black text-accent-green'>
                {loading && !stats ? '...' : `${engRateToday}%`}
              </p>
              <span className='text-[11px] font-bold text-light-secondary dark:text-dark-secondary'>
                {isZh ? `7日 ${engRate7d}%` : `7d ${engRate7d}%`}
              </span>
            </div>
            <p className='text-[11px] text-light-secondary dark:text-dark-secondary mt-0.5 truncate'>
              {isZh
                ? `人均 ${actionsPerUserToday} 次互动 · 次留 ${
                    d1RetentionLatest !== null ? `${d1RetentionLatest}%` : '--'
                  }`
                : `${actionsPerUserToday} acts/u · D1 ${
                    d1RetentionLatest !== null ? `${d1RetentionLatest}%` : '--'
                  }`}
            </p>
          </div>
        </div>

        {/* 6. 注册总用户 */}
        <div className='flex flex-col justify-between p-4 rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background transition'>
          <div className='flex items-center justify-between'>
            <span className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              {t('admin.total_users')}
            </span>
            <div className='p-1.5 rounded-xl bg-accent-blue/10'>
              <HeroIcon className='h-4 w-4 text-accent-blue' iconName='UsersIcon' />
            </div>
          </div>
          <div className='mt-2.5'>
            <div className='flex items-baseline gap-1.5'>
              <p className='text-2xl font-black text-light-primary dark:text-dark-primary'>
                {loading && !stats ? '...' : stats?.totalUsers ?? '--'}
              </p>
              {(todayRow?.newUsers ?? 0) > 0 && (
                <span className='text-[11px] font-bold text-[#1D9BF0]'>
                  +{todayRow?.newUsers}
                </span>
              )}
            </div>
            <p className='text-[11px] text-light-secondary dark:text-dark-secondary mt-0.5 truncate'>
              {isZh
                ? `禁言 ${stats?.mutedUsers || 0} · 封号 ${stats?.bannedUsers || 0} · 封IP ${stats?.bannedIpsCount || 0}`
                : `Muted ${stats?.mutedUsers || 0} · Banned ${stats?.bannedUsers || 0}`}
            </p>
          </div>
        </div>

        {/* 7. 全站总帖子与今日互动明细 */}
        <div className='flex flex-col justify-between p-4 rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background transition'>
          <div className='flex items-center justify-between'>
            <span className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              {t('admin.total_posts')}
            </span>
            <div className='p-1.5 rounded-xl bg-accent-green/10'>
              <HeroIcon
                className='h-4 w-4 text-accent-green'
                iconName='ChatBubbleBottomCenterTextIcon'
              />
            </div>
          </div>
          <div className='mt-2.5'>
            <p className='text-2xl font-black text-light-primary dark:text-dark-primary'>
              {loading && !stats ? '...' : stats?.totalPosts ?? '--'}
            </p>
            <p className='text-[11px] text-light-secondary dark:text-dark-secondary mt-0.5 truncate'>
              {isZh
                ? `今日 帖${todayRow?.postsCount ?? 0} · 评${todayRow?.repliesCount ?? 0} · 赞${todayRow?.likesCount ?? 0} · 信${todayRow?.dmsCount ?? 0}`
                : `Today P:${todayRow?.postsCount ?? 0} R:${todayRow?.repliesCount ?? 0} L:${todayRow?.likesCount ?? 0}`}
            </p>
          </div>
        </div>

        {/* 8. 官方 V 认证与推流管控 */}
        <div className='flex flex-col justify-between p-4 rounded-2xl border border-amber-500/30 bg-main-sidebar-background transition'>
          <div className='flex items-center justify-between'>
            <span className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              {isZh ? '认证与推流管控' : 'Verified & Traffic'}
            </span>
            <VerifiedBadge verifiedType='gold' className='h-5 w-5' />
          </div>
          <div className='mt-2.5'>
            <div className='flex items-baseline gap-1.5'>
              <p className='text-2xl font-black text-light-primary dark:text-dark-primary'>
                {loading && !stats ? '...' : verifiedCounts.total}
              </p>
              <span className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                {isZh ? `干预 ${totalPenalties + moderatedTraffic}` : `Mod ${totalPenalties + moderatedTraffic}`}
              </span>
            </div>
            <p className='text-[11px] text-light-secondary dark:text-dark-secondary mt-0.5 truncate'>
              {isZh
                ? `蓝${verifiedCounts.blue}·黑${verifiedCounts.black}·金${verifiedCounts.gold} | 推${stats?.boostedPosts || 0}·限${stats?.throttledPosts || 0}`
                : `B:${verifiedCounts.blue} K:${verifiedCounts.black} G:${verifiedCounts.gold}`}
            </p>
          </div>
        </div>
      </div>

      {/* 实时在线用户名单条 */}
      <div className='flex flex-col justify-between p-4 rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background'>
        <div className='flex items-center justify-between gap-2 mb-2.5'>
          <div className='flex items-center gap-2'>
            <span className='h-2.5 w-2.5 rounded-full bg-accent-green animate-pulse' />
            <span className='text-xs font-bold text-light-primary dark:text-dark-primary'>
              {isZh ? `实时在线用户 (${onlineCount})` : `Online Users (${onlineCount})`}
            </span>
          </div>
          <span className='text-[11px] text-light-secondary dark:text-dark-secondary'>
            {isZh ? '每 5 秒自动同步' : 'Synced every 5s'}
          </span>
        </div>

        {onlineUsers.length === 0 ? (
          <div className='py-2 text-xs text-light-secondary dark:text-dark-secondary'>
            {isZh ? '当前暂无活跃在线用户' : 'No users currently online'}
          </div>
        ) : (
          <div className='flex flex-wrap gap-2 max-h-28 overflow-y-auto pr-1'>
            {onlineUsers.map((u) => (
              <Link href={`/user/${u.account || u.uid}`} key={u.uid}>
                <a className='inline-flex items-center gap-2 rounded-full border border-light-border dark:border-dark-border bg-main-background px-2.5 py-1 hover:border-[#1D9BF0] transition max-w-full'>
                  <div className='relative shrink-0'>
                    <UserAvatar
                      src={u.avatarUrl || '/assets/avatars/default.png'}
                      alt={u.nickname}
                      size={20}
                      className='!h-[20px] !w-[20px]'
                    />
                    <span className='absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent-green ring-1 ring-white dark:ring-black' />
                  </div>
                  <span className='text-xs font-bold text-light-primary dark:text-dark-primary truncate max-w-[100px]'>
                    {u.nickname}
                  </span>
                  <VerifiedBadge
                    verified={u.verified}
                    verifiedType={u.verifiedType}
                    className='h-3.5 w-3.5'
                  />
                  <span className='text-[11px] text-light-secondary dark:text-dark-secondary truncate max-w-[80px]'>
                    @{u.account}
                  </span>
                </a>
              </Link>
            ))}
          </div>
        )}
      </div>

      {/* 全量历史日期柱状趋势图 */}
      <div className='flex flex-col gap-3.5 p-4 rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background'>
        <div className='flex flex-wrap items-center justify-between gap-2.5'>
          <div className='flex items-center gap-2'>
            <HeroIcon iconName='ChartBarIcon' className='h-4 w-4 text-[#1D9BF0]' />
            <span className='text-sm font-extrabold text-light-primary dark:text-dark-primary'>
              {isZh
                ? `全量历史每日活跃、时长与互动趋势（共 ${allDauSeries.length} 天，UTC+8）`
                : `All-Time Daily Active, Online Duration & Engagement (${allDauSeries.length} days)`}
            </span>
          </div>

          <div className='flex flex-wrap items-center gap-1.5'>
            {/* 指标切换 */}
            {(
              [
                { id: 'dau', zh: '日活 DAU', en: 'DAU' },
                { id: 'wau', zh: '周活 WAU', en: '7d WAU' },
                { id: 'online', zh: '平均在线时长', en: 'Avg Online' },
                { id: 'engagement', zh: '每日互动率', en: 'Engagement %' }
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type='button'
                onClick={() => setChartMetric(m.id)}
                className={cn(
                  'rounded-full px-2.5 py-1 text-[11px] font-bold transition',
                  chartMetric === m.id
                    ? 'bg-[#1D9BF0] text-white'
                    : 'bg-main-background text-light-secondary dark:text-dark-secondary border border-light-border dark:border-dark-border hover:text-light-primary dark:hover:text-dark-primary'
                )}
              >
                {isZh ? m.zh : m.en}
              </button>
            ))}

            <span className='mx-0.5 h-3.5 w-[1px] bg-light-border dark:bg-dark-border hidden sm:inline-block' />

            {/* 日期跨度切换（默认显示全部日期） */}
            {(
              [
                { id: 'all', zh: `全部日期 (${allDauSeries.length}天)`, en: `All (${allDauSeries.length}d)` },
                { id: '30d', zh: '近30天', en: '30d' },
                { id: '14d', zh: '近14天', en: '14d' },
                { id: '7d', zh: '近7天', en: '7d' }
              ] as const
            ).map((rf) => (
              <button
                key={rf.id}
                type='button'
                onClick={() => setRangeFilter(rf.id)}
                className={cn(
                  'rounded-full px-2.5 py-1 text-[11px] font-bold transition',
                  rangeFilter === rf.id
                    ? 'bg-light-primary text-white dark:bg-dark-primary dark:text-black'
                    : 'bg-main-background text-light-secondary dark:text-dark-secondary border border-light-border dark:border-dark-border hover:text-light-primary dark:hover:text-dark-primary'
                )}
              >
                {isZh ? rf.zh : rf.en}
              </button>
            ))}
          </div>
        </div>

        {/* 可横向滚动的全日期柱状趋势图 */}
        <div
          ref={chartScrollRef}
          className='w-full overflow-x-auto pb-1.5 pt-2'
        >
          <div
            className='flex items-end gap-2 px-1'
            style={{
              minWidth: `${Math.max(100, filteredSeries.length * 46)}px`
            }}
          >
            {filteredSeries.map((item) => {
              const isToday = item.date === todayRow?.date;
              const val = getMetricNumeric(item);
              const rawRatio = maxChartVal > 0 ? Math.min(1, Math.max(0, val / maxChartVal)) : 0;
              // 融合线性与平方根比例，避免单日极端峰值把其余日期压成平线，并使用确定性像素高度杜绝各浏览器百分比塌陷
              const blendedRatio = 0.45 * rawRatio + 0.55 * Math.sqrt(rawRatio);
              const barHeightPx =
                val > 0 ? Math.max(10, Math.round(blendedRatio * 96)) : 4;
              const shortDate = item.date.slice(5);
              const dauVal = item.dau ?? item.count ?? 0;

              const isEngagement = chartMetric === 'engagement';
              const barBgColor =
                val <= 0
                  ? 'rgba(113, 118, 123, 0.28)'
                  : isToday
                  ? isEngagement
                    ? '#00BA7C'
                    : '#1D9BF0'
                  : isEngagement
                  ? 'rgba(0, 186, 124, 0.56)'
                  : 'rgba(29, 155, 240, 0.56)';

              return (
                <div
                  key={item.date}
                  className='flex-1 min-w-[40px] flex flex-col items-center justify-end gap-1.5 group'
                  title={`${item.date} | 日活 DAU: ${dauVal} | 7日周活 WAU: ${item.wau ?? '--'} | 人均在线: ${formatDuration(
                    item.avgOnlineSeconds,
                    isZh
                  )} | 互动率: ${item.engagementRate ?? 0}% | 新增注册: +${item.newUsers ?? 0}`}
                >
                  <span
                    className={cn(
                      'text-[10px] font-mono font-bold whitespace-nowrap leading-none',
                      isToday
                        ? isEngagement
                          ? 'text-accent-green'
                          : 'text-[#1D9BF0]'
                        : val > 0
                        ? 'text-light-primary/80 dark:text-dark-primary/80 group-hover:text-light-primary dark:group-hover:text-dark-primary'
                        : 'text-light-secondary/60 dark:text-dark-secondary/60'
                    )}
                  >
                    {formatMetricShort(item)}
                  </span>
                  <div className='w-full h-[98px] flex items-end justify-center border-b border-light-border/70 dark:border-dark-border/70'>
                    <div
                      style={{
                        height: `${barHeightPx}px`,
                        backgroundColor: barBgColor
                      }}
                      className={cn(
                        'w-full max-w-[26px] rounded-t-md transition-all duration-300 group-hover:brightness-110',
                        isToday && 'shadow-sm ring-1 ring-[#1D9BF0]/30'
                      )}
                    />
                  </div>
                  <span
                    className={cn(
                      'text-[10px] font-mono whitespace-nowrap leading-none',
                      isToday
                        ? 'font-bold text-[#1D9BF0]'
                        : 'text-light-secondary dark:text-dark-secondary'
                    )}
                  >
                    {isToday ? (isZh ? '今日' : 'Today') : shortDate}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* 实时服务器硬盘容量与物理内存监控面板 */}
      <div className='grid grid-cols-1 md:grid-cols-2 gap-3'>
        {/* 物理内存 (RAM) 实时卡片 */}
        <div className='flex flex-col justify-between p-4 rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background'>
          <div className='flex items-center justify-between gap-2'>
            <div className='flex items-center gap-2'>
              <div className='p-2 rounded-xl bg-accent-blue/10'>
                <HeroIcon className='h-5 w-5 text-accent-blue' iconName='CpuChipIcon' />
              </div>
              <div>
                <div className='flex items-center gap-1.5'>
                  <span className='text-xs font-bold text-light-primary dark:text-dark-primary'>
                    {isZh ? '服务器运行内存 (RAM)' : 'Server RAM Memory'}
                  </span>
                  <span className='inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-accent-green/10 text-accent-green'>
                    <span className='w-1.5 h-1.5 rounded-full bg-accent-green animate-pulse' />
                    {isZh ? '实时' : 'LIVE'}
                  </span>
                </div>
                <p className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                  {isZh
                    ? `剩余可用 ${formatBytes(mem?.availableBytes)}`
                    : `Available ${formatBytes(mem?.availableBytes)}`}
                </p>
              </div>
            </div>

            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-mono font-bold border ${getUsageBadgeColor(
                memPercent
              )}`}
            >
              {mem ? `${memPercent.toFixed(1)}%` : '--%'}
            </span>
          </div>

          <div className='mt-3'>
            <div className='flex items-baseline justify-between mb-1.5'>
              <span className='text-lg font-black font-mono text-light-primary dark:text-dark-primary'>
                {mem ? `${formatBytes(mem.usedBytes)} / ${formatBytes(mem.totalBytes)}` : '-- / --'}
              </span>
              <span className='text-[11px] font-mono text-light-secondary dark:text-dark-secondary'>
                {sys ? `${sys.cpuCores} vCPU · Load ${sys.loadAvg1m}` : ''}
              </span>
            </div>

            <div className='w-full h-2 rounded-full bg-light-border/60 dark:bg-dark-border/60 overflow-hidden'>
              <div
                className={`h-full rounded-full transition-all duration-500 ${getUsageBarColor(memPercent)}`}
                style={{ width: `${Math.min(100, Math.max(2, memPercent))}%` }}
              />
            </div>

            <div className='grid grid-cols-2 gap-2 mt-2.5 pt-2.5 border-t border-light-border/60 dark:border-dark-border/60 text-[11px] text-light-secondary dark:text-dark-secondary'>
              <div className='truncate'>
                <span>{isZh ? '论坛进程 (RSS): ' : 'Node RSS: '}</span>
                <span className='font-mono font-bold text-light-primary dark:text-dark-primary'>
                  {formatBytes(mem?.processRssBytes)}
                </span>
              </div>
              <div className='truncate text-right'>
                <span>Swap: </span>
                <span className='font-mono font-bold text-light-primary dark:text-dark-primary'>
                  {mem && mem.swapTotalBytes > 0
                    ? `${formatBytes(mem.swapUsedBytes)} / ${formatBytes(mem.swapTotalBytes)}`
                    : isZh
                    ? '未启用'
                    : 'Off'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* 服务器硬盘容量 (Disk) 实时卡片 */}
        <div className='flex flex-col justify-between p-4 rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background'>
          <div className='flex items-center justify-between gap-2'>
            <div className='flex items-center gap-2'>
              <div className='p-2 rounded-xl bg-accent-green/10'>
                <HeroIcon className='h-5 w-5 text-accent-green' iconName='ServerStackIcon' />
              </div>
              <div>
                <div className='flex items-center gap-1.5'>
                  <span className='text-xs font-bold text-light-primary dark:text-dark-primary'>
                    {isZh ? '服务器硬盘容量 (Disk)' : 'Server Disk Storage'}
                  </span>
                  <span className='inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-accent-green/10 text-accent-green'>
                    <span className='w-1.5 h-1.5 rounded-full bg-accent-green animate-pulse' />
                    {isZh ? '实时' : 'LIVE'}
                  </span>
                </div>
                <p className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                  {isZh
                    ? `剩余可用 ${formatBytes(disk?.availableBytes)}`
                    : `Free Space ${formatBytes(disk?.availableBytes)}`}
                </p>
              </div>
            </div>

            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-mono font-bold border ${getUsageBadgeColor(
                diskPercent
              )}`}
            >
              {disk ? `${diskPercent.toFixed(1)}%` : '--%'}
            </span>
          </div>

          <div className='mt-3'>
            <div className='flex items-baseline justify-between mb-1.5'>
              <span className='text-lg font-black font-mono text-light-primary dark:text-dark-primary'>
                {disk ? `${formatBytes(disk.usedBytes)} / ${formatBytes(disk.totalBytes)}` : '-- / --'}
              </span>
              <span className='text-[11px] font-mono text-light-secondary dark:text-dark-secondary'>
                {sys ? `${isZh ? '运行 ' : 'Up '}${formatUptime(sys.uptimeSeconds, isZh)}` : ''}
              </span>
            </div>

            <div className='w-full h-2 rounded-full bg-light-border/60 dark:bg-dark-border/60 overflow-hidden'>
              <div
                className={`h-full rounded-full transition-all duration-500 ${getUsageBarColor(diskPercent)}`}
                style={{ width: `${Math.min(100, Math.max(2, diskPercent))}%` }}
              />
            </div>

            <div className='grid grid-cols-2 gap-2 mt-2.5 pt-2.5 border-t border-light-border/60 dark:border-dark-border/60 text-[11px] text-light-secondary dark:text-dark-secondary'>
              <div className='truncate'>
                <span>{isZh ? '图片/视频附件: ' : 'Media Uploads: '}</span>
                <span className='font-mono font-bold text-light-primary dark:text-dark-primary'>
                  {formatBytes(disk?.uploadsBytes)}
                </span>
              </div>
              <div className='truncate text-right'>
                <span>{isZh ? 'SQLite 数据库: ' : 'SQLite DB: '}</span>
                <span className='font-mono font-bold text-light-primary dark:text-dark-primary'>
                  {formatBytes(disk?.dbBytes)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
