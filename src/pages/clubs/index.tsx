// src/pages/clubs/index.tsx
import { useState, useEffect, useCallback, useId } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { MainLayout } from '@components/layout/main-layout';
import { SEO } from '@components/common/seo';
import { MobileSidebar } from '@components/sidebar/mobile-sidebar';
import { AuthModal } from '@components/modal/auth-modal';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { clubsApiFetch, buildClubsQuery } from '@lib/clubs/client';
import {
  CORE_PRESET_CLUB_CATEGORIES,
  isPresetClubCategory,
  matchPresetClubCategory,
  getClubCategoryLabel,
  getCampusDivisionLabel,
  getMemberRoleLabel,
  formatClubCount
} from '@lib/clubs/i18n';
import {
  ClubSquircleAvatar,
  ClubCustomBadge,
  ClubRecruitingPill
} from '@components/clubs/club-identity';
import {
  ClubCardGridSkeleton,
  ClubPostFeedSkeleton
} from '@components/clubs/club-skeletons';
import { ClubPostCard } from '@components/clubs/club-post-card';
import { JoinByCodeSheet } from '@components/clubs/join-by-code-sheet';
import { ClubApplicationSheet } from '@components/clubs/club-application-sheet';
import { ClubPopupModal } from '@components/clubs/club-popup-modal';
import {
  ClubIconSearch,
  ClubIconKey,
  ClubIconPlus,
  ClubIconSettings,
  ClubIconShieldCheck,
  ClubIconUsers,
  ClubIconSpark,
  ClubIconChevronRight,
  ClubIconSpinner
} from '@components/clubs/icons';
import type { ReactElement, ReactNode, FormEvent } from 'react';
import type {
  ClubSummaryDTO,
  ClubListResponse,
  ClubPostDTO,
  ClubCategory,
  CampusDivision
} from '@lib/clubs/types';

type SquareMainTab = 'directory' | 'feed';
type FeedSubFilter = 'all' | 'following' | 'featured';

export default function ClubsSquarePage(): JSX.Element {
  const router = useRouter();
  const { user, isAdmin } = useAuth();
  const { isZh } = useI18n();
  const searchInputId = useId();
  const sortSelectId = useId();
  const quickCodeId = useId();

  const [mainTab, setMainTab] = useState<SquareMainTab>('directory');
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [joinCodeOpen, setJoinCodeOpen] = useState(false);
  const [applySheetOpen, setApplySheetOpen] = useState(false);
  const [claimTargetClub, setClaimTargetClub] = useState<ClubSummaryDTO | null>(null);

  // 名录筛选状态
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [division, setDivision] = useState<'ALL_FILTER' | CampusDivision>('ALL_FILTER');
  const [category, setCategory] = useState<'ALL_CAT' | ClubCategory>('ALL_CAT');
  const [recruitingOnly, setRecruitingOnly] = useState(false);
  const [sort, setSort] = useState<'hot' | 'members' | 'latest'>('hot');

  // 名录数据
  const [clubs, setClubs] = useState<ClubSummaryDTO[]>([]);
  const [myJoinedClubs, setMyJoinedClubs] = useState<ClubSummaryDTO[]>([]);
  const [customCategories, setCustomCategories] = useState<string[]>([]);
  const [viewerIsSysAdmin, setViewerIsSysAdmin] = useState(false);
  const [dirLoading, setDirLoading] = useState(true);
  const [followBusyId, setFollowBusyId] = useState<number | null>(null);

  // 全校社团动态流数据
  const [feedFilter, setFeedFilter] = useState<FeedSubFilter>('all');
  const [feedItems, setFeedItems] = useState<ClubPostDTO[]>([]);
  const [feedNextCursor, setFeedNextCursor] = useState<number | null>(null);
  const [feedLoading, setFeedLoading] = useState(false);
  const [feedLoadingMore, setFeedLoadingMore] = useState(false);

  // 桌面侧栏快捷口令输入
  const [quickCode, setQuickCode] = useState('');
  const [quickCodeBusy, setQuickCodeBusy] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQ(q.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [q]);

  const loadDirectory = useCallback(async () => {
    setDirLoading(true);
    try {
      const qs = buildClubsQuery({
        q: debouncedQ || undefined,
        campusDivision: division === 'ALL_FILTER' ? undefined : division,
        category: category === 'ALL_CAT' ? undefined : category,
        recruitingOnly,
        sort
      });
      const res = await clubsApiFetch<ClubListResponse>(`/api/clubs${qs}`);
      setClubs(res.clubs || []);
      setMyJoinedClubs(res.myJoinedClubs || []);
      setCustomCategories(Array.isArray(res.customCategories) ? res.customCategories : []);
      setViewerIsSysAdmin(Boolean(res.viewerIsSysAdmin));
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '加载社团名录失败' : 'Failed to load clubs'));
    } finally {
      setDirLoading(false);
    }
  }, [debouncedQ, division, category, recruitingOnly, sort, isZh]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory, user?.id]);

  const loadPublicFeed = useCallback(
    async (cursor: number | null = null) => {
      if (cursor) {
        setFeedLoadingMore(true);
      } else {
        setFeedLoading(true);
      }
      try {
        const qs = buildClubsQuery({
          filter: feedFilter,
          cursor: cursor || undefined,
          limit: 20
        });
        const res = await clubsApiFetch<{
          success: true;
          items: ClubPostDTO[];
          nextCursor: number | null;
        }>(`/api/clubs/public-feed${qs}`);
        setFeedItems((prev) => (cursor ? [...prev, ...(res.items || [])] : res.items || []));
        setFeedNextCursor(res.nextCursor ?? null);
      } catch (err: any) {
        toast.error(err?.message || (isZh ? '加载动态失败' : 'Failed to load feed'));
      } finally {
        setFeedLoading(false);
        setFeedLoadingMore(false);
      }
    },
    [feedFilter, isZh]
  );

  useEffect(() => {
    if (mainTab === 'feed') {
      void loadPublicFeed(null);
    }
  }, [mainTab, feedFilter, loadPublicFeed, user?.id]);

  const requireLoginOrRun = (fn: () => void): void => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    fn();
  };

  const handleToggleFollow = async (club: ClubSummaryDTO): Promise<void> => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (followBusyId === club.id) return;
    setFollowBusyId(club.id);

    try {
      const res = await clubsApiFetch<{
        success: true;
        isFollowing: boolean;
        followerCount: number;
      }>(`/api/clubs/${encodeURIComponent(club.slug)}/follow`, {
        method: 'POST'
      });
      setClubs((prev) =>
        prev.map((c) =>
          c.id === club.id
            ? { ...c, viewerIsFollowing: res.isFollowing, followerCount: res.followerCount }
            : c
        )
      );
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '操作失败' : 'Action failed'));
    } finally {
      setFollowBusyId(null);
    }
  };

  const handleQuickCodeSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    const cleaned = quickCode.replace(/\s+/g, '').toUpperCase();
    if (cleaned.length !== 6 || quickCodeBusy) return;

    setQuickCodeBusy(true);
    try {
      const res = await clubsApiFetch<{
        success: true;
        club: { slug: string; name: string };
      }>('/api/clubs/join-by-code', {
        method: 'POST',
        body: { code: cleaned }
      });
      toast.success(isZh ? `已成功加入「${res.club.name}」` : `Joined ${res.club.name}`);
      setQuickCode('');
      void router.push(`/clubs/${res.club.slug}`);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '口令无效' : 'Invalid code'));
    } finally {
      setQuickCodeBusy(false);
    }
  };

  const canAccessSysAdmin = Boolean(isAdmin || viewerIsSysAdmin);
  const manageableClubs = myJoinedClubs.filter(
    (c) =>
      c.viewerRole === 'LEADER' ||
      c.viewerRole === 'VICE_LEADER' ||
      c.viewerRole === 'OFFICER'
  );
  const foldCategoryKey = (s: string): string =>
    s
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/[A-Z]/g, (ch) => ch.toLowerCase());
  const normalizedSelectedCat = category.trim().replace(/\s+/g, ' ');
  const resolvedPresetFilter =
    normalizedSelectedCat.toUpperCase() === 'ALL_CAT'
      ? null
      : matchPresetClubCategory(normalizedSelectedCat);
  const selectedCustomFold = foldCategoryKey(normalizedSelectedCat);
  const visibleCustomCategories =
    normalizedSelectedCat &&
    normalizedSelectedCat.toUpperCase() !== 'ALL_CAT' &&
    !isPresetClubCategory(normalizedSelectedCat.toUpperCase()) &&
    resolvedPresetFilter === null &&
    !customCategories.some((c) => foldCategoryKey(c) === selectedCustomFold)
      ? [...customCategories, normalizedSelectedCat]
      : customCategories;

  return (
    <div className='flex min-h-screen w-full min-w-0 justify-between pb-20 md:pb-0'>
      <SEO title={`${isZh ? '社团广场' : 'Campus Clubs'} / JW`} />

      {/* 主内容列 */}
      <main className='min-h-screen w-full min-w-0 flex-1 border-x border-zinc-200/80 bg-white pb-8 dark:border-zinc-800/90 dark:bg-[#09090B] md:pb-24 lg:max-w-[740px] 2xl:max-w-[820px]'>
        {/* 吸顶顶栏：渐进式显露所有二级入口 */}
        <header className='sticky top-0 z-20 border-b border-zinc-200/80 bg-white/85 backdrop-blur-md dark:border-zinc-800/90 dark:bg-[#09090B]/85'>
          <div className='flex items-center justify-between gap-2 px-3.5 py-2.5 sm:px-4 sm:py-3'>
            <div className='flex min-w-0 items-center gap-2'>
              <MobileSidebar />
              <div className='min-w-0'>
                <h1 className='whitespace-nowrap text-[16px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-[17px]'>
                  <span className='sm:hidden'>{isZh ? '社团广场' : 'Clubs'}</span>
                  <span className='hidden sm:inline'>{isZh ? '社团广场' : 'Campus Clubs'}</span>
                </h1>
              </div>
            </div>

            <div className='flex shrink-0 items-center gap-1.5 sm:gap-2'>
              {canAccessSysAdmin && (
                <Link href='/clubs/admin'>
                  <a
                    aria-label={isZh ? '社团系统治理' : 'Clubs Admin'}
                    title={isZh ? '社团系统治理' : 'Clubs Admin'}
                    className='inline-flex h-8 items-center gap-1 rounded-full border border-zinc-200/90 bg-zinc-50 px-2.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                  >
                    <ClubIconShieldCheck className='h-3.5 w-3.5 shrink-0' />
                    <span className='hidden sm:inline'>{isZh ? '系统治理' : 'Admin'}</span>
                  </a>
                </Link>
              )}

              <button
                type='button'
                onClick={() => requireLoginOrRun(() => setJoinCodeOpen(true))}
                className='inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-full border border-zinc-200/90 bg-white px-2.5 text-[12px] font-medium text-zinc-800 transition hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-200 dark:hover:bg-zinc-800 sm:px-3'
              >
                <ClubIconKey className='h-3.5 w-3.5 shrink-0' />
                <span className='sm:hidden'>{isZh ? '口令' : 'Code'}</span>
                <span className='hidden sm:inline'>{isZh ? '口令入团' : 'Join Code'}</span>
              </button>

              <button
                type='button'
                onClick={() =>
                  requireLoginOrRun(() => {
                    setClaimTargetClub(null);
                    setApplySheetOpen(true);
                  })
                }
                className='inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-full bg-zinc-900 px-2.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 sm:px-3'
              >
                <ClubIconPlus className='h-3.5 w-3.5 shrink-0' />
                <span className='sm:hidden'>{isZh ? '入驻' : 'Create'}</span>
                <span className='hidden sm:inline'>{isZh ? '入驻申请' : 'Register'}</span>
              </button>
            </div>
          </div>

          {/* 单行主 Tab 切换栏 */}
          <div
            role='tablist'
            aria-label={isZh ? '社团广场视图切换' : 'Clubs Square Tabs'}
            className='no-scrollbar flex overflow-x-auto border-t border-zinc-100 px-4 dark:border-zinc-900'
          >
            {(
              [
                ['directory', isZh ? '社团名录' : 'Directory'],
                ['feed', isZh ? '全校社团动态' : 'Campus Feed']
              ] as const
            ).map(([key, label]) => {
              const selected = mainTab === key;
              return (
                <button
                  key={key}
                  type='button'
                  role='tab'
                  aria-selected={selected}
                  onClick={() => setMainTab(key)}
                  className={cn(
                    'relative mr-6 border-b-2 py-2.5 text-[13px] transition-colors focus-visible:outline-none',
                    selected
                      ? 'border-zinc-900 font-semibold text-zinc-900 dark:border-zinc-100 dark:text-zinc-100'
                      : 'border-transparent font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </header>

        {/* 已加入社团快捷横滑栏（含干部独立管理工作台一键入口） */}
        {user && myJoinedClubs.length > 0 && (
          <section
            aria-label={isZh ? '我加入的社团' : 'My Joined Clubs'}
            className='border-b border-zinc-200/80 bg-zinc-50/50 px-4 py-3 dark:border-zinc-800/90 dark:bg-[#121215]/50'
          >
            <div className='mb-2 flex items-center justify-between'>
              <span className='text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400'>
                {isZh ? '我的社团' : 'My Clubs'}
                <span className='tabular-nums ml-1.5 text-zinc-400'>
                  ({myJoinedClubs.length})
                </span>
              </span>
              {manageableClubs.length > 0 && (
                <Link href={`/clubs/${manageableClubs[0].slug}/manage`}>
                  <a className='inline-flex items-center gap-1 text-[12px] font-medium text-zinc-700 transition hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'>
                    <ClubIconSettings className='h-3.5 w-3.5' />
                    <span>{isZh ? '社团长管理工作台' : 'Officer Workbench'}</span>
                    <ClubIconChevronRight className='h-3.5 w-3.5' />
                  </a>
                </Link>
              )}
            </div>

            <div className='no-scrollbar flex items-center gap-2.5 overflow-x-auto pb-0.5'>
              {myJoinedClubs.map((mc) => {
                const canManageThis =
                  mc.viewerRole === 'LEADER' ||
                  mc.viewerRole === 'VICE_LEADER' ||
                  mc.viewerRole === 'OFFICER';
                return (
                  <div
                    key={mc.id}
                    className='flex shrink-0 items-center gap-2.5 rounded-2xl border border-zinc-200/80 bg-white px-2.5 py-2 dark:border-zinc-800/90 dark:bg-[#121215]'
                  >
                    <Link href={`/clubs/${mc.slug}`}>
                      <a className='flex items-center gap-2'>
                        <ClubSquircleAvatar
                          name={mc.name}
                          src={mc.avatarUrl}
                          size={34}
                          hasUnreadDot={Boolean(mc.hasUnreadPopup)}
                        />
                        <div className='max-w-[120px]'>
                          <p className='truncate text-[12px] font-semibold text-zinc-900 dark:text-zinc-100'>
                            {mc.name}
                          </p>
                          <p className='truncate text-[10px] text-zinc-500 dark:text-zinc-400'>
                            {getMemberRoleLabel(mc.viewerRole, isZh)}
                          </p>
                        </div>
                      </a>
                    </Link>

                    {canManageThis && (
                      <Link href={`/clubs/${mc.slug}/manage`}>
                        <a
                          title={isZh ? '进入社团管理工作台' : 'Open Management Workbench'}
                          className='inline-flex h-7 items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-900 hover:text-white dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-100 dark:hover:text-zinc-900'
                        >
                          <ClubIconSettings className='h-3 w-3' />
                          <span>{isZh ? '管理' : 'Manage'}</span>
                        </a>
                      </Link>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 主视图 1：社团名录 */}
        {mainTab === 'directory' ? (
          <div className='p-4'>
            {/* 搜索与分类过滤区 */}
            <div
              role='search'
              aria-label={isZh ? '筛选社团名录' : 'Filter clubs directory'}
              className='mb-4 space-y-3'
            >
              <div className='flex flex-col gap-2.5 sm:flex-row sm:items-center'>
                <div className='relative flex-1'>
                  <label htmlFor={searchInputId} className='sr-only'>
                    {isZh ? '搜索社团名称或简介' : 'Search clubs'}
                  </label>
                  <ClubIconSearch className='pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400' />
                  <input
                    id={searchInputId}
                    type='search'
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    autoComplete='off'
                    placeholder={
                      isZh
                        ? '搜索社团名称、分类或活动关键词…'
                        : 'Search club name, category, or keywords…'
                    }
                    className='w-full rounded-xl border border-zinc-200/90 bg-zinc-50/70 py-2 pl-9 pr-3.5 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[13px]'
                  />
                </div>

                {/* 学部筛选分段开关 */}
                <div className='inline-flex shrink-0 rounded-xl border border-zinc-200/90 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-[#121215]'>
                  {(
                    [
                      ['ALL_FILTER', isZh ? '全部学部' : 'All'],
                      ['HIGH', isZh ? '普高部' : 'High'],
                      ['INTL', isZh ? '国际部' : 'Intl']
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type='button'
                      onClick={() => setDivision(val)}
                      className={cn(
                        'rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors',
                        division === val
                          ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                          : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 分类胶囊 + 招新开关 + 排序 */}
              <div className='flex flex-wrap items-start justify-between gap-2'>
                <div className='no-scrollbar flex max-w-full items-center gap-1.5 overflow-x-auto pb-0.5 sm:max-h-32 sm:flex-wrap sm:overflow-x-visible sm:overflow-y-auto'>
                  <button
                    type='button'
                    aria-pressed={category === 'ALL_CAT'}
                    onClick={(e) => {
                      setCategory('ALL_CAT');
                      e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                    }}
                    className={cn(
                      'shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition-colors',
                      category === 'ALL_CAT'
                        ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                        : 'border border-zinc-200/80 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-400 dark:hover:bg-zinc-800'
                    )}
                  >
                    {isZh ? '全部分类' : 'All Categories'}
                  </button>
                  {CORE_PRESET_CLUB_CATEGORIES.map((cat) => {
                    const isSelectedPreset = resolvedPresetFilter === cat;
                    return (
                      <button
                        key={cat}
                        type='button'
                        aria-pressed={isSelectedPreset}
                        onClick={(e) => {
                          setCategory(cat);
                          e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                        }}
                        className={cn(
                          'shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition-colors',
                          isSelectedPreset
                            ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                            : 'border border-zinc-200/80 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-400 dark:hover:bg-zinc-800'
                        )}
                      >
                        {getClubCategoryLabel(cat, isZh)}
                      </button>
                    );
                  })}
                  {visibleCustomCategories.map((customCat) => {
                    const isSelectedCustom =
                      category !== 'ALL_CAT' &&
                      resolvedPresetFilter === null &&
                      foldCategoryKey(customCat) === selectedCustomFold;
                    return (
                      <button
                        key={`custom-${customCat}`}
                        type='button'
                        aria-pressed={isSelectedCustom}
                        onClick={(e) => {
                          setCategory(customCat);
                          e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                        }}
                        className={cn(
                          'inline-flex shrink-0 items-center rounded-full px-3 py-1 text-[12px] font-medium transition-colors',
                          isSelectedCustom
                            ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                            : 'border border-zinc-200/80 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-400 dark:hover:bg-zinc-800'
                        )}
                      >
                        <span className='max-w-[200px] truncate'>
                          {getClubCategoryLabel(customCat, isZh)}
                        </span>
                      </button>
                    );
                  })}
                  <button
                    type='button'
                    aria-pressed={resolvedPresetFilter === 'OTHER'}
                    onClick={(e) => {
                      setCategory('OTHER');
                      e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                    }}
                    className={cn(
                      'shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition-colors',
                      resolvedPresetFilter === 'OTHER'
                        ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                        : 'border border-zinc-200/80 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-400 dark:hover:bg-zinc-800'
                    )}
                  >
                    {getClubCategoryLabel('OTHER', isZh)}
                  </button>
                </div>

                <div className='flex items-center gap-2'>
                  <button
                    type='button'
                    onClick={() => setRecruitingOnly((v) => !v)}
                    aria-pressed={recruitingOnly}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors',
                      recruitingOnly
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/40 dark:text-emerald-300'
                        : 'border-zinc-200/80 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-400'
                    )}
                  >
                    <span
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        recruitingOnly ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-600'
                      )}
                      aria-hidden='true'
                    />
                    <span>{isZh ? '仅看招新中' : 'Recruiting'}</span>
                  </button>

                  <select
                    id={sortSelectId}
                    name='sort'
                    aria-label={isZh ? '排序方式' : 'Sort clubs'}
                    value={sort}
                    onChange={(e) => setSort(e.target.value as 'hot' | 'members' | 'latest')}
                    className='rounded-full border border-zinc-200/80 bg-white px-2.5 py-1 text-[16px] font-medium text-zinc-700 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-300 sm:text-[12px]'
                  >
                    <option value='hot'>{isZh ? '综合热度' : 'Trending'}</option>
                    <option value='members'>{isZh ? '成员规模' : 'Members'}</option>
                    <option value='latest'>{isZh ? '最新活跃' : 'Recently Active'}</option>
                  </select>
                </div>
              </div>
            </div>

            {/* 名录网格 */}
            {dirLoading ? (
              <ClubCardGridSkeleton count={6} />
            ) : clubs.length === 0 ? (
              <div className='flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-200/90 py-14 px-6 text-center dark:border-zinc-800/90'>
                <div className='flex h-11 w-11 items-center justify-center rounded-2xl bg-zinc-100 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-300'>
                  <ClubIconUsers className='h-5 w-5' />
                </div>
                <h2 className='mt-3 text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                  {debouncedQ || category !== 'ALL_CAT' || division !== 'ALL_FILTER' || recruitingOnly
                    ? isZh
                      ? '未找到符合筛选条件的社团'
                      : 'No matching clubs found'
                    : isZh
                    ? '校园社团名录虚位以待'
                    : 'No clubs registered yet'}
                </h2>
                <p className='mt-1 max-w-sm text-[13px] text-zinc-500 dark:text-zinc-400'>
                  {isZh
                    ? '欢迎社团长提交入驻申请开通官方主页、专属徽章与社员管理工作台。'
                    : 'Club presidents can submit an onboarding application to launch an official club space.'}
                </p>
                <button
                  type='button'
                  onClick={() =>
                    requireLoginOrRun(() => {
                      setClaimTargetClub(null);
                      setApplySheetOpen(true);
                    })
                  }
                  className='mt-4 inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-4 py-2 text-[13px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                >
                  <ClubIconPlus className='h-4 w-4' />
                  <span>{isZh ? '申请首个社团入驻' : 'Register a Club'}</span>
                </button>
              </div>
            ) : (
              <div className='grid grid-cols-1 gap-3.5 sm:grid-cols-2'>
                {clubs.map((club) => {
                  const isUnclaimed = club.status === 'UNCLAIMED';
                  return (
                    <div
                      key={club.id}
                      className='group flex flex-col justify-between rounded-2xl border border-zinc-200/80 bg-white p-4 transition-colors hover:border-zinc-300 dark:border-zinc-800/90 dark:bg-[#121215] dark:hover:border-zinc-700'
                    >
                      <div>
                        <div className='flex items-start justify-between gap-3'>
                          <Link href={`/clubs/${club.slug}`}>
                            <a className='flex min-w-0 items-center gap-3'>
                              <ClubSquircleAvatar
                                name={club.name}
                                src={club.avatarUrl}
                                size={48}
                                hasUnreadDot={Boolean(club.hasUnreadPopup)}
                              />
                              <div className='min-w-0'>
                                <div className='flex items-center gap-1.5'>
                                  <h2 className='truncate text-[15px] font-semibold tracking-tight text-zinc-900 group-hover:underline dark:text-zinc-100'>
                                    {club.name}
                                  </h2>
                                  <ClubCustomBadge
                                    customBadgeUrl={club.customBadgeUrl}
                                    badgeColor={club.badgeColor}
                                    clubName={club.name}
                                    size={16}
                                  />
                                </div>
                                <p className='mt-0.5 truncate text-[12px] text-zinc-500 dark:text-zinc-400'>
                                  {club.nameEn
                                    ? `${getClubCategoryLabel(club.category, isZh)} · ${club.nameEn}`
                                    : `${getClubCategoryLabel(
                                        club.category,
                                        isZh
                                      )} · ${getCampusDivisionLabel(club.campusDivision, isZh)}`}
                                </p>
                              </div>
                            </a>
                          </Link>

                          {isUnclaimed ? (
                            <button
                              type='button'
                              onClick={() =>
                                requireLoginOrRun(() => {
                                  setClaimTargetClub(club);
                                  setApplySheetOpen(true);
                                })
                              }
                              className='shrink-0 rounded-full border border-zinc-900 px-3 py-1 text-[12px] font-medium text-zinc-900 transition hover:bg-zinc-900 hover:text-white dark:border-zinc-200 dark:text-zinc-100 dark:hover:bg-zinc-100 dark:hover:text-zinc-900'
                            >
                              {isZh ? '认领' : 'Claim'}
                            </button>
                          ) : (
                            <button
                              type='button'
                              disabled={followBusyId === club.id}
                              onClick={() => handleToggleFollow(club)}
                              className={cn(
                                'shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition',
                                club.viewerIsFollowing
                                  ? 'border border-zinc-200 bg-zinc-100 text-zinc-700 hover:bg-zinc-200/70 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200'
                                  : 'bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                              )}
                            >
                              {club.viewerIsFollowing
                                ? isZh
                                  ? '已关注'
                                  : 'Following'
                                : isZh
                                ? '关注'
                                : 'Follow'}
                            </button>
                          )}
                        </div>

                        <Link href={`/clubs/${club.slug}`}>
                          <a className='mt-3 block'>
                            <p className='line-clamp-2 min-h-[38px] text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-400'>
                              {club.bio ||
                                (isZh
                                  ? '该社团暂未填写详细简介，点击进入主页查看动态与招新详情。'
                                  : 'Visit the club page to explore updates and activities.')}
                            </p>
                          </a>
                        </Link>
                      </div>

                      <div className='mt-3.5 flex items-center justify-between gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800/70'>
                        <div className='flex items-center gap-2'>
                          <ClubRecruitingPill
                            status={club.recruitingStatus}
                            clubStatus={club.status}
                            isZh={isZh}
                          />
                          <span className='hidden text-[11px] text-zinc-400 sm:inline'>
                            {getCampusDivisionLabel(club.campusDivision, isZh)}
                          </span>
                        </div>

                        <div className='tabular-nums flex items-center gap-2.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
                          <span>
                            <strong className='font-semibold text-zinc-800 dark:text-zinc-200'>
                              {formatClubCount(club.memberCount, isZh)}
                            </strong>{' '}
                            {isZh ? '成员' : 'members'}
                          </span>
                          <span>·</span>
                          <span>
                            <strong className='font-semibold text-zinc-800 dark:text-zinc-200'>
                              {formatClubCount(club.followerCount, isZh)}
                            </strong>{' '}
                            {isZh ? '关注' : 'followers'}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          /* 主视图 2：全校社团动态流 */
          <div>
            <div className='flex items-center gap-1.5 border-b border-zinc-200/80 px-4 py-2.5 dark:border-zinc-800/90'>
              {(
                [
                  ['all', isZh ? '全部动态' : 'All Updates'],
                  ['following', isZh ? '我关注的社团' : 'Following'],
                  ['featured', isZh ? '精选推荐' : 'Featured']
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type='button'
                  onClick={() => {
                    if (key === 'following' && !user) {
                      setAuthModalOpen(true);
                      return;
                    }
                    setFeedFilter(key);
                  }}
                  className={cn(
                    'rounded-full px-3 py-1 text-[12px] font-medium transition-colors',
                    feedFilter === key
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                      : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            {feedLoading ? (
              <ClubPostFeedSkeleton count={4} />
            ) : feedItems.length === 0 ? (
              <div className='flex flex-col items-center justify-center py-16 px-6 text-center'>
                <div className='flex h-11 w-11 items-center justify-center rounded-2xl bg-zinc-100 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-300'>
                  <ClubIconSpark className='h-5 w-5' />
                </div>
                <h2 className='mt-3 text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                  {isZh ? '暂无社团公开动态' : 'No public club posts yet'}
                </h2>
                <p className='mt-1 max-w-xs text-[13px] text-zinc-500 dark:text-zinc-400'>
                  {feedFilter === 'following'
                    ? isZh
                      ? '前往社团名录关注感兴趣的社团，即可在此聚合阅读最新动态。'
                      : 'Follow clubs in the directory to see their updates here.'
                    : isZh
                    ? '各大社团发布的活动战报、演出预告与学术成果将在此呈现。'
                    : 'Club announcements, showcases, and recaps will appear here.'}
                </p>
              </div>
            ) : (
              <div>
                {feedItems.map((post) => (
                  <ClubPostCard
                    key={post.id}
                    post={post}
                    isZh={isZh}
                    isLoggedIn={Boolean(user)}
                    canFeature={Boolean(canAccessSysAdmin)}
                    showClubContext
                    onRequireAuth={() => setAuthModalOpen(true)}
                    onPostUpdated={(updated) =>
                      setFeedItems((prev) =>
                        prev.map((p) => (p.id === updated.id ? updated : p))
                      )
                    }
                    onPostDeleted={(pid) =>
                      setFeedItems((prev) => prev.filter((p) => p.id !== pid))
                    }
                  />
                ))}

                {feedNextCursor && (
                  <div className='flex justify-center py-5'>
                    <button
                      type='button'
                      disabled={feedLoadingMore}
                      onClick={() => loadPublicFeed(feedNextCursor)}
                      className='inline-flex items-center gap-1.5 rounded-full border border-zinc-200 px-4 py-1.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800'
                    >
                      {feedLoadingMore && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                      <span>{isZh ? '加载更多动态' : 'Load more'}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      {/* 桌面端专属社团工作区侧栏（无无关话题流，聚焦口令直通与干部工作台） */}
      <aside className='sticky top-0 hidden h-screen w-[280px] shrink-0 flex-col gap-4 overflow-y-auto pt-4 pb-16 pl-4 pr-3 lg:flex xl:w-[300px] 2xl:w-[340px]'>
        {/* 卡片 1：6 位口令直通卡 */}
        <section className='rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/90 dark:bg-[#121215]'>
          <div className='flex items-center gap-2 text-zinc-900 dark:text-zinc-100'>
            <ClubIconKey className='h-4 w-4' />
            <h2 className='text-[14px] font-semibold tracking-tight'>
              {isZh ? '6 位邀请口令直通' : 'Quick Join via Code'}
            </h2>
          </div>
          <p className='mt-1 text-[12px] leading-relaxed text-zinc-500 dark:text-zinc-400'>
            {isZh
              ? '持有社团招新现场或社长派发的 6 位口令？输入后无需等待审批，即刻成为正式社员。'
              : 'Have a 6-char code from a club officer? Enter it below for instant membership.'}
          </p>
          <form onSubmit={handleQuickCodeSubmit} className='mt-3 flex items-center gap-2'>
            <label htmlFor={quickCodeId} className='sr-only'>
              {isZh ? '输入 6 位邀请口令' : 'Enter 6-character invite code'}
            </label>
            <input
              id={quickCodeId}
              type='text'
              value={quickCode}
              onChange={(e) =>
                setQuickCode(
                  e.target.value
                    .replace(/[^a-zA-Z0-9]/g, '')
                    .toUpperCase()
                    .slice(0, 6)
                )
              }
              maxLength={6}
              autoComplete='off'
              spellCheck={false}
              placeholder='CODE6X…'
              className='min-w-0 flex-1 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono text-[16px] font-semibold uppercase tracking-[0.2em] text-zinc-900 placeholder:tracking-normal placeholder:text-zinc-400 focus:border-zinc-900 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[13px]'
            />
            <button
              type='submit'
              disabled={quickCodeBusy || quickCode.trim().length !== 6}
              className='inline-flex shrink-0 items-center justify-center rounded-xl bg-zinc-900 px-3.5 py-2 text-[12px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
            >
              {quickCodeBusy ? (
                <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />
              ) : (
                <span>{isZh ? '入团' : 'Join'}</span>
              )}
            </button>
          </form>
        </section>

        {/* 卡片 2：社团长管理工作台 / 创社入驻指引 */}
        {manageableClubs.length > 0 ? (
          <section className='rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/90 dark:bg-[#121215]'>
            <div className='flex items-center gap-2 text-zinc-900 dark:text-zinc-100'>
              <ClubIconSettings className='h-4 w-4' />
              <h2 className='text-[14px] font-semibold tracking-tight'>
                {isZh ? '我管理的社团工作台' : 'Officer Workbenches'}
              </h2>
            </div>
            <p className='mt-1 text-[12px] text-zinc-500 dark:text-zinc-400'>
              {isZh
                ? '一站式处理招新审批、花名册、口令生成、活动签到与强提醒通知回执。'
                : 'Manage roster, invite codes, event check-ins, and member notices.'}
            </p>
            <div className='mt-3 space-y-2'>
              {manageableClubs.map((mc) => (
                <Link key={mc.id} href={`/clubs/${mc.slug}/manage`}>
                  <a className='flex items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2 transition hover:border-zinc-300 hover:bg-zinc-100/80 dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-zinc-700'>
                    <div className='flex min-w-0 items-center gap-2.5'>
                      <ClubSquircleAvatar name={mc.name} src={mc.avatarUrl} size={30} />
                      <div className='min-w-0'>
                        <p className='truncate text-[13px] font-semibold text-zinc-900 dark:text-zinc-100'>
                          {mc.name}
                        </p>
                        <p className='text-[11px] text-zinc-500 dark:text-zinc-400'>
                          {getMemberRoleLabel(mc.viewerRole, isZh)}
                        </p>
                      </div>
                    </div>
                    <ClubIconChevronRight className='h-4 w-4 shrink-0 text-zinc-400' />
                  </a>
                </Link>
              ))}
            </div>
          </section>
        ) : (
          <section className='rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/90 dark:bg-[#121215]'>
            <h2 className='text-[14px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
              {isZh ? '我是社团长，如何开通主页？' : 'For Club Presidents'}
            </h2>
            <ul className='mt-2.5 space-y-2 text-[12px] leading-relaxed text-zinc-600 dark:text-zinc-400'>
              <li>
                {isZh
                  ? '1. 若名录中已有「待社长认领」社团，直接点击卡片上的「认领」提交核验。'
                  : '1. Click "Claim" on any unclaimed club card in the directory.'}
              </li>
              <li>
                {isZh
                  ? '2. 新创立社团可点击右上角「入驻申请」，审核通过后自动解锁社团长独立管理系统。'
                  : '2. Or click "Register" to apply for a brand-new club space and management desk.'}
              </li>
            </ul>
          </section>
        )}

        {canAccessSysAdmin && (
          <Link href='/clubs/admin'>
            <a className='flex items-center justify-between rounded-2xl border border-zinc-200/80 bg-zinc-50/80 p-4 transition hover:border-zinc-300 hover:bg-zinc-100 dark:border-zinc-800/90 dark:bg-[#121215] dark:hover:border-zinc-700'>
              <div className='flex items-center gap-2.5'>
                <ClubIconShieldCheck className='h-5 w-5 text-zinc-800 dark:text-zinc-200' />
                <div>
                  <p className='text-[13px] font-semibold text-zinc-900 dark:text-zinc-100'>
                    {isZh ? '全校社团治理后台' : 'System Club Governance'}
                  </p>
                  <p className='text-[11px] text-zinc-500 dark:text-zinc-400'>
                    {isZh ? '入驻审批 · 预建种子 · 专属徽章定制' : 'Reviews, seeding & custom badges'}
                  </p>
                </div>
              </div>
              <ClubIconChevronRight className='h-4 w-4 text-zinc-400' />
            </a>
          </Link>
        )}
      </aside>

      {/* 弹窗与表单面板 */}
      <JoinByCodeSheet
        open={joinCodeOpen}
        onClose={() => setJoinCodeOpen(false)}
        isZh={isZh}
        onJoined={() => void loadDirectory()}
      />

      <ClubApplicationSheet
        open={applySheetOpen}
        onClose={() => {
          setApplySheetOpen(false);
          setClaimTargetClub(null);
        }}
        isZh={isZh}
        targetClub={claimTargetClub}
        onSubmitted={() => void loadDirectory()}
      />

      <ClubPopupModal
        refreshKey={myJoinedClubs.length}
        onAcked={() => void loadDirectory()}
      />

      <AuthModal
        open={authModalOpen}
        initialView='login'
        closeModal={() => setAuthModalOpen(false)}
      />
    </div>
  );
}

ClubsSquarePage.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>{page}</MainLayout>
);
