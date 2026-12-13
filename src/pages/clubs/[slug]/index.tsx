// src/pages/clubs/[slug]/index.tsx
import { useState, useEffect, useCallback, useId, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { MainLayout } from '@components/layout/main-layout';
import { SEO } from '@components/common/seo';
import { AuthModal } from '@components/modal/auth-modal';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { clubsApiFetch } from '@lib/clubs/client';
import {
  getClubCategoryLabel,
  getCampusDivisionLabel,
  getMemberRoleLabel,
  formatClubCount
} from '@lib/clubs/i18n';
import {
  ClubSquircleAvatar,
  ClubCustomBadge,
  ClubRecruitingPill,
  ClubRolePill
} from '@components/clubs/club-identity';
import {
  ClubProfileHeroSkeleton,
  ClubPostFeedSkeleton
} from '@components/clubs/club-skeletons';
import { ResponsiveSheet } from '@components/clubs/responsive-sheet';
import { AlbumLightbox } from '@components/clubs/album-lightbox';
import { ClubPopupModal } from '@components/clubs/club-popup-modal';
import { JoinByCodeSheet } from '@components/clubs/join-by-code-sheet';
import { ClubApplicationSheet } from '@components/clubs/club-application-sheet';
import { ClubComposer } from '@components/clubs/club-composer';
import { ClubPostCard } from '@components/clubs/club-post-card';
import { ClubEventsTab } from '@components/clubs/club-events-tab';
import { ClubQaTab } from '@components/clubs/club-qa-tab';
import { ClubMembersTab } from '@components/clubs/club-members-tab';
import { ClubInternalTab } from '@components/clubs/club-internal-tab';
import {
  ClubIconArrowLeft,
  ClubIconSettings,
  ClubIconKey,
  ClubIconClock,
  ClubIconMapPin,
  ClubIconHeart,
  ClubIconPhoto,
  ClubIconLock,
  ClubIconChevronDown,
  ClubIconSpinner
} from '@components/clubs/icons';
import type { ReactElement, ReactNode, FormEvent } from 'react';
import type {
  ClubDetailDTO,
  ClubAlbumDTO,
  ClubPostDTO,
  ClubEventDTO,
  ClubQuestionDTO,
  ClubMemberDTO
} from '@lib/clubs/types';

type ProfileTabKey = 'posts' | 'events' | 'qa' | 'members' | 'internal';

export default function ClubProfilePage(): JSX.Element {
  const router = useRouter();
  const slugParam = typeof router.query.slug === 'string' ? router.query.slug : '';
  const { user, isAdmin } = useAuth();
  const { isZh } = useI18n();

  const applyNameId = useId();
  const applyReasonId = useId();

  const [club, setClub] = useState<ClubDetailDTO | null>(null);
  const [heroLoading, setHeroLoading] = useState(true);
  const [notFoundErr, setNotFoundErr] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ProfileTabKey>('posts');
  const [postSubFilter, setPostSubFilter] = useState<'public' | 'featured'>('public');
  const tabRefs = useRef<Partial<Record<ProfileTabKey, HTMLButtonElement | null>>>({});

  useEffect(() => {
    const btn = tabRefs.current[activeTab];
    if (btn && typeof btn.scrollIntoView === 'function') {
      btn.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
  }, [activeTab]);

  const [albums, setAlbums] = useState<ClubAlbumDTO[]>([]);
  const [selectedAlbum, setSelectedAlbum] = useState<ClubAlbumDTO | null>(null);

  const [posts, setPosts] = useState<ClubPostDTO[]>([]);
  const [postsNextCursor, setPostsNextCursor] = useState<number | null>(null);
  const [postsLoading, setPostsLoading] = useState(true);
  const [postsMoreBusy, setPostsMoreBusy] = useState(false);

  const [events, setEvents] = useState<ClubEventDTO[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsLoaded, setEventsLoaded] = useState(false);

  const [questions, setQuestions] = useState<ClubQuestionDTO[]>([]);
  const [qaLoading, setQaLoading] = useState(false);
  const [qaLoaded, setQaLoaded] = useState(false);

  const [members, setMembers] = useState<ClubMemberDTO[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersLoaded, setMembersLoaded] = useState(false);

  const [guideExpanded, setGuideExpanded] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);

  // 模态抽屉开关
  const [authOpen, setAuthOpen] = useState(false);
  const [joinApplyOpen, setJoinApplyOpen] = useState(false);
  const [joinCodeOpen, setJoinCodeOpen] = useState(false);
  const [claimOpen, setClaimOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);

  // 申请入团表单
  const [applyRealName, setApplyRealName] = useState('');
  const [applyReason, setApplyReason] = useState('');
  const [applyBusy, setApplyBusy] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);

  const loadClubAndAlbums = useCallback(async () => {
    if (!slugParam) return;
    setHeroLoading(true);
    setNotFoundErr(null);
    try {
      const [detailRes, albumRes] = await Promise.all([
        clubsApiFetch<{ success: true; club: ClubDetailDTO }>(
          `/api/clubs/${encodeURIComponent(slugParam)}`
        ),
        clubsApiFetch<{ success: true; albums: ClubAlbumDTO[] }>(
          `/api/clubs/${encodeURIComponent(slugParam)}/albums`
        )
      ]);
      setClub(detailRes.club);
      setAlbums(albumRes.albums || []);
    } catch (err: any) {
      setNotFoundErr(err?.message || (isZh ? '未找到该社团主页' : 'Club not found'));
    } finally {
      setHeroLoading(false);
    }
  }, [slugParam, isZh]);

  const loadPublicPosts = useCallback(
    async (cursor: number | null = null) => {
      if (!slugParam) return;
      if (cursor) {
        setPostsMoreBusy(true);
      } else {
        setPostsLoading(true);
      }
      try {
        const q = cursor
          ? `?filter=${postSubFilter}&cursor=${cursor}&limit=20`
          : `?filter=${postSubFilter}&limit=20`;
        const res = await clubsApiFetch<{
          success: true;
          items: ClubPostDTO[];
          nextCursor: number | null;
        }>(`/api/clubs/${encodeURIComponent(slugParam)}/posts${q}`);
        setPosts((prev) => (cursor ? [...prev, ...(res.items || [])] : res.items || []));
        setPostsNextCursor(res.nextCursor ?? null);
      } catch {
        // 容错
      } finally {
        setPostsLoading(false);
        setPostsMoreBusy(false);
      }
    },
    [slugParam, postSubFilter]
  );

  useEffect(() => {
    if (!router.isReady || !slugParam) return;
    setEventsLoaded(false);
    setQaLoaded(false);
    setMembersLoaded(false);
    void loadClubAndAlbums();
  }, [router.isReady, slugParam, user?.id, loadClubAndAlbums]);

  useEffect(() => {
    if (!router.isReady || !slugParam) return;
    void loadPublicPosts(null);
  }, [router.isReady, slugParam, postSubFilter, user?.id, loadPublicPosts]);

  useEffect(() => {
    if (!slugParam) return;
    if (activeTab === 'events' && !eventsLoaded) {
      setEventsLoading(true);
      clubsApiFetch<{ success: true; events: ClubEventDTO[] }>(
        `/api/clubs/${encodeURIComponent(slugParam)}/events`
      )
        .then((res) => {
          setEvents(res.events || []);
          setEventsLoaded(true);
        })
        .catch(() => {})
        .finally(() => setEventsLoading(false));
    } else if (activeTab === 'qa' && !qaLoaded) {
      setQaLoading(true);
      clubsApiFetch<{ success: true; questions: ClubQuestionDTO[] }>(
        `/api/clubs/${encodeURIComponent(slugParam)}/questions`
      )
        .then((res) => {
          setQuestions(res.questions || []);
          setQaLoaded(true);
        })
        .catch(() => {})
        .finally(() => setQaLoading(false));
    } else if (activeTab === 'members' && !membersLoaded) {
      setMembersLoading(true);
      clubsApiFetch<{ success: true; members: ClubMemberDTO[] }>(
        `/api/clubs/${encodeURIComponent(slugParam)}/members`
      )
        .then((res) => {
          setMembers(res.members || []);
          setMembersLoaded(true);
        })
        .catch(() => {})
        .finally(() => setMembersLoading(false));
    }
  }, [activeTab, slugParam, eventsLoaded, qaLoaded, membersLoaded]);

  const isFormalMember =
    club !== null &&
    (club.viewerRole === 'MEMBER' ||
      club.viewerRole === 'OFFICER' ||
      club.viewerRole === 'VICE_LEADER' ||
      club.viewerRole === 'LEADER');

  const handleToggleFollow = async (): Promise<void> => {
    if (!user) {
      setAuthOpen(true);
      return;
    }
    if (!club || followBusy) return;
    setFollowBusy(true);
    try {
      const res = await clubsApiFetch<{
        success: true;
        isFollowing: boolean;
        followerCount: number;
      }>(`/api/clubs/${encodeURIComponent(club.slug)}/follow`, { method: 'POST' });
      setClub((prev) =>
        prev
          ? {
              ...prev,
              viewerIsFollowing: res.isFollowing,
              followerCount: res.followerCount
            }
          : prev
      );
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '操作失败' : 'Action failed'));
    } finally {
      setFollowBusy(false);
    }
  };

  const refreshAfterMembershipChange = useCallback(() => {
    setEventsLoaded(false);
    setQaLoaded(false);
    setMembersLoaded(false);
    void loadClubAndAlbums();
    void loadPublicPosts(null);
  }, [loadClubAndAlbums, loadPublicPosts]);

  const handleLikeAlbum = async (album: ClubAlbumDTO): Promise<void> => {
    if (!user) {
      setAuthOpen(true);
      return;
    }
    try {
      const res = await clubsApiFetch<{
        success: true;
        liked: boolean;
        likeCount: number;
      }>(`/api/clubs/albums/${album.id}/like`, { method: 'POST' });
      setAlbums((prev) =>
        prev.map((a) =>
          a.id === album.id
            ? { ...a, viewerLiked: res.liked, likeCount: res.likeCount }
            : a
        )
      );
      setSelectedAlbum((prev) =>
        prev && prev.id === album.id
          ? { ...prev, viewerLiked: res.liked, likeCount: res.likeCount }
          : prev
      );
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '点赞失败' : 'Failed to like'));
    }
  };

  const handleJoinApplySubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!club) return;
    if (!applyRealName.trim()) {
      toast.error(isZh ? '请填写班级与实名备注' : 'Class & real name note is required');
      return;
    }
    setApplyBusy(true);
    try {
      await clubsApiFetch(`/api/clubs/${encodeURIComponent(club.slug)}/apply`, {
        method: 'POST',
        body: {
          realNameNote: applyRealName.trim(),
          applyReason: applyReason.trim()
        }
      });
      toast.success(
        isZh ? '入团申请已提交，等待正/副社长审批' : 'Join application submitted'
      );
      setJoinApplyOpen(false);
      setApplyRealName('');
      setApplyReason('');
      void loadClubAndAlbums();
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '提交失败' : 'Failed to apply'));
    } finally {
      setApplyBusy(false);
    }
  };

  const handleLeaveClub = async (): Promise<void> => {
    if (!club || leaveBusy) return;
    setLeaveBusy(true);
    try {
      const res = await clubsApiFetch<{
        success: true;
        memberCount: number;
        followerCount: number;
      }>(`/api/clubs/${encodeURIComponent(club.slug)}/leave`, { method: 'POST' });
      toast.success(isZh ? '已退出该社团' : 'Left club');
      setLeaveOpen(false);
      setClub((prev) =>
        prev
          ? {
              ...prev,
              viewerRole: 'NONE',
              viewerCanManage: Boolean(isAdmin),
              viewerCanPostAsClub: Boolean(isAdmin),
              memberCount: res.memberCount,
              followerCount: res.followerCount
            }
          : prev
      );
      setEventsLoaded(false);
      setQaLoaded(false);
      setMembersLoaded(false);
      void loadPublicPosts(null);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '无法退出社团' : 'Cannot leave club'));
    } finally {
      setLeaveBusy(false);
    }
  };

  return (
    <div className='flex min-h-screen w-full min-w-0 justify-between pb-16 md:pb-0'>
      <SEO
        title={`${club ? club.name : isZh ? '社团主页' : 'Club Profile'} / JW`}
      />

      <main className='min-h-screen w-full min-w-0 flex-1 border-x border-zinc-200/80 bg-white pb-8 dark:border-zinc-800/90 dark:bg-[#09090B] md:pb-24 lg:max-w-[740px] 2xl:max-w-[820px]'>
        {/* 吸顶返回与管理栏 */}
        <header className='sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-zinc-200/80 bg-white/85 px-4 py-2.5 backdrop-blur-md dark:border-zinc-800/90 dark:bg-[#09090B]/85'>
          <div className='flex min-w-0 items-center gap-3'>
            <Link href='/clubs'>
              <a
                aria-label={isZh ? '返回社团广场' : 'Back to Clubs'}
                className='inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-700 transition hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800'
              >
                <ClubIconArrowLeft className='h-4 w-4' />
              </a>
            </Link>
            <div className='min-w-0'>
              <div className='flex items-center gap-1.5'>
                <h1 className='truncate text-[16px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                  {club ? club.name : isZh ? '社团主页' : 'Club'}
                </h1>
                {club && (
                  <ClubCustomBadge
                    customBadgeUrl={club.customBadgeUrl}
                    badgeColor={club.badgeColor}
                    clubName={club.name}
                    size={15}
                  />
                )}
              </div>
              {club && (
                <p className='tabular-nums text-[11px] text-zinc-500 dark:text-zinc-400'>
                  {formatClubCount(club.memberCount, isZh)} {isZh ? '名成员' : 'members'}
                </p>
              )}
            </div>
          </div>

          {club?.viewerCanManage && (
            <Link href={`/clubs/${club.slug}/manage`}>
              <a className='inline-flex shrink-0 items-center gap-1.5 rounded-full bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'>
                <ClubIconSettings className='h-3.5 w-3.5' />
                <span>{isZh ? '管理工作台' : 'Workbench'}</span>
              </a>
            </Link>
          )}
        </header>

        {heroLoading ? (
          <>
            <ClubProfileHeroSkeleton />
            <ClubPostFeedSkeleton count={3} />
          </>
        ) : notFoundErr || !club ? (
          <div className='flex flex-col items-center justify-center py-20 px-6 text-center'>
            <p className='text-[16px] font-semibold text-zinc-900 dark:text-zinc-100'>
              {notFoundErr || (isZh ? '未找到该社团' : 'Club not found')}
            </p>
            <Link href='/clubs'>
              <a className='mt-4 rounded-full bg-zinc-900 px-4 py-2 text-[13px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'>
                {isZh ? '返回社团广场' : 'Back to Clubs Square'}
              </a>
            </Link>
          </div>
        ) : (
          <>
            {/* 1. 沉浸式无渐变横幅 + 超椭圆标志头图区 */}
            <section>
              <div className='relative aspect-[16/6] w-full overflow-hidden bg-zinc-100 dark:bg-[#121215] sm:aspect-[16/5]'>
                {club.bannerUrl ? (
                  <img
                    src={club.bannerUrl}
                    alt={`${club.name} banner`}
                    width={960}
                    height={300}
                    className='h-full w-full object-cover'
                  />
                ) : (
                  <div
                    aria-hidden='true'
                    className='h-full w-full border-b border-zinc-200/70 bg-[radial-gradient(#d4d4d8_1px,transparent_1px)] [background-size:16px_16px] dark:border-zinc-800/80 dark:bg-[radial-gradient(#27272a_1px,transparent_1px)]'
                  />
                )}
              </div>

              <div className='px-4 pb-4'>
                <div className='-mt-8 flex flex-wrap items-end justify-between gap-3 sm:-mt-10'>
                  <div className='rounded-[24%] bg-white p-1 dark:bg-[#09090B]'>
                    <ClubSquircleAvatar
                      name={club.name}
                      src={club.avatarUrl}
                      size={74}
                    />
                  </div>

                  {/* 正交双轨动作区：关注 + 入团/认领/管理 */}
                  <div className='flex flex-wrap items-center gap-2 pt-2'>
                    <button
                      type='button'
                      disabled={followBusy}
                      onClick={handleToggleFollow}
                      className={cn(
                        'rounded-full px-3.5 py-1.5 text-[12px] font-medium transition',
                        club.viewerIsFollowing
                          ? 'border border-zinc-200 bg-zinc-100 text-zinc-800 hover:bg-zinc-200/80 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200'
                          : 'border border-zinc-300 bg-white text-zinc-900 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-[#121215] dark:text-zinc-100 dark:hover:bg-zinc-800'
                      )}
                    >
                      {club.viewerIsFollowing
                        ? isZh
                          ? '已关注'
                          : 'Following'
                        : isZh
                        ? '关注动态'
                        : 'Follow'}
                    </button>

                    {club.status === 'UNCLAIMED' ? (
                      <button
                        type='button'
                        onClick={() => (user ? setClaimOpen(true) : setAuthOpen(true))}
                        className='rounded-full bg-zinc-900 px-4 py-1.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                      >
                        {isZh ? '我是社长 · 认领激活' : 'Claim Club'}
                      </button>
                    ) : isFormalMember ? (
                      <button
                        type='button'
                        onClick={() => setLeaveOpen(true)}
                        className='inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-3.5 py-1.5 text-[12px] font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200'
                      >
                        <span>
                          {isZh ? '已入团 · ' : ''}
                          {getMemberRoleLabel(club.viewerRole, isZh)}
                        </span>
                      </button>
                    ) : club.viewerRole === 'PENDING' ? (
                      <button
                        type='button'
                        onClick={() => setJoinCodeOpen(true)}
                        className='inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-3.5 py-1.5 text-[12px] font-medium text-amber-700 dark:text-amber-300'
                      >
                        <span>{isZh ? '入团审核中 · 改用口令' : 'Pending · Use Code'}</span>
                      </button>
                    ) : club.recruitingStatus === 'OPEN' ? (
                      <>
                        <button
                          type='button'
                          onClick={() => (user ? setJoinApplyOpen(true) : setAuthOpen(true))}
                          className='rounded-full bg-zinc-900 px-4 py-1.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                        >
                          {isZh ? '申请入团' : 'Apply to Join'}
                        </button>
                        <button
                          type='button'
                          onClick={() => (user ? setJoinCodeOpen(true) : setAuthOpen(true))}
                          aria-label={isZh ? '凭 6 位口令免审入团' : 'Join via 6-character code'}
                          title={isZh ? '凭 6 位口令免审入团' : 'Join via 6-character code'}
                          className='inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-300 dark:hover:bg-zinc-800'
                        >
                          <ClubIconKey className='h-3.5 w-3.5 shrink-0' />
                          <span>{isZh ? '口令入团' : 'Use Code'}</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type='button'
                        onClick={() => (user ? setJoinCodeOpen(true) : setAuthOpen(true))}
                        className='inline-flex items-center gap-1 rounded-full bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                      >
                        <ClubIconKey className='h-3.5 w-3.5' />
                        <span>{isZh ? '凭口令入团' : 'Join via Code'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* 标题、标签与统计 */}
                <div className='mt-3'>
                  <div className='flex flex-wrap items-center gap-2'>
                    <h2 className='text-[20px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                      {club.name}
                    </h2>
                    <ClubCustomBadge
                      customBadgeUrl={club.customBadgeUrl}
                      badgeColor={club.badgeColor}
                      clubName={club.name}
                      size={20}
                    />
                    <ClubRecruitingPill
                      status={club.recruitingStatus}
                      clubStatus={club.status}
                      isZh={isZh}
                    />
                  </div>

                  <p className='mt-0.5 text-[13px] text-zinc-500 dark:text-zinc-400'>
                    {club.nameEn ? `${club.nameEn} · ` : ''}
                    {getClubCategoryLabel(club.category, isZh)} ·{' '}
                    {getCampusDivisionLabel(club.campusDivision, isZh)}
                  </p>

                  {club.featuredQuote && (
                    <p className='mt-2.5 border-l-2 border-zinc-900 pl-3 text-[13px] font-medium text-zinc-700 dark:border-zinc-200 dark:text-zinc-300'>
                      “{club.featuredQuote}”
                    </p>
                  )}

                  {club.bio && (
                    <p className='mt-2.5 whitespace-pre-wrap text-[14px] leading-relaxed text-zinc-800 dark:text-zinc-200'>
                      {club.bio}
                    </p>
                  )}

                  {/* 结构化排期、场地与折叠式招新须知 */}
                  {(club.scheduleInfo || club.locationInfo || club.joinGuide) && (
                    <div className='mt-3.5 rounded-2xl border border-zinc-200/80 bg-zinc-50/70 p-3.5 text-[12px] dark:border-zinc-800/90 dark:bg-[#121215]'>
                      <div className='flex flex-wrap gap-x-5 gap-y-1.5 text-zinc-700 dark:text-zinc-300'>
                        {club.scheduleInfo && (
                          <span className='inline-flex items-center gap-1.5'>
                            <ClubIconClock className='h-3.5 w-3.5 text-zinc-400' />
                            <span>{club.scheduleInfo}</span>
                          </span>
                        )}
                        {club.locationInfo && (
                          <span className='inline-flex items-center gap-1.5'>
                            <ClubIconMapPin className='h-3.5 w-3.5 text-zinc-400' />
                            <span>{club.locationInfo}</span>
                          </span>
                        )}
                      </div>

                      {club.joinGuide && (
                        <div className='mt-2 border-t border-zinc-200/70 pt-2 dark:border-zinc-800'>
                          <button
                            type='button'
                            onClick={() => setGuideExpanded((v) => !v)}
                            className='flex w-full items-center justify-between text-left font-medium text-zinc-800 dark:text-zinc-200'
                          >
                            <span>{isZh ? '入团与招新须知' : 'Joining Guide'}</span>
                            <ClubIconChevronDown
                              className={cn(
                                'h-4 w-4 transition-transform',
                                guideExpanded && 'rotate-180'
                              )}
                            />
                          </button>
                          <p
                            className={cn(
                              'mt-1 whitespace-pre-wrap text-zinc-600 dark:text-zinc-400',
                              !guideExpanded && 'line-clamp-2'
                            )}
                          >
                            {club.joinGuide}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  <div className='tabular-nums mt-3.5 flex items-center gap-5 text-[13px] text-zinc-500 dark:text-zinc-400'>
                    <button
                      type='button'
                      onClick={() => setActiveTab('members')}
                      className='hover:underline'
                    >
                      <strong className='font-semibold text-zinc-900 dark:text-zinc-100'>
                        {formatClubCount(club.memberCount, isZh)}
                      </strong>{' '}
                      {isZh ? '正式社员' : 'Members'}
                    </button>
                    <span>
                      <strong className='font-semibold text-zinc-900 dark:text-zinc-100'>
                        {formatClubCount(club.followerCount, isZh)}
                      </strong>{' '}
                      {isZh ? '关注者' : 'Followers'}
                    </span>
                  </div>
                </div>
              </div>
            </section>

            {/* 2. 置顶精选作品集画廊 (4:3 比例卡片横滑栏，零组数限制) */}
            {albums.length > 0 && (
              <section
                aria-label={isZh ? '精选作品画廊' : 'Showcase Gallery'}
                className='border-t border-zinc-200/80 bg-zinc-50/40 px-4 py-3.5 dark:border-zinc-800/90 dark:bg-[#121215]/40'
              >
                <div className='mb-2.5 flex items-center justify-between'>
                  <div className='flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-300'>
                    <ClubIconPhoto className='h-3.5 w-3.5' />
                    <span>{isZh ? '精选作品与纪实画廊' : 'Pinned Showcase'}</span>
                    <span className='tabular-nums text-zinc-400'>({albums.length})</span>
                  </div>
                  {club.viewerCanManage && (
                    <Link href={`/clubs/${club.slug}/manage?tab=content`}>
                      <a className='text-[11px] font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'>
                        {isZh ? '管理画廊' : 'Edit Gallery'}
                      </a>
                    </Link>
                  )}
                </div>

                <div className='no-scrollbar flex gap-3 overflow-x-auto pb-1'>
                  {albums.map((album) => (
                    <div
                      key={album.id}
                      className='w-[216px] shrink-0 overflow-hidden rounded-2xl border border-zinc-200/80 bg-white dark:border-zinc-800/90 dark:bg-[#121215] sm:w-[236px]'
                    >
                      <button
                        type='button'
                        onClick={() => setSelectedAlbum(album)}
                        className='group relative block aspect-[4/3] w-full overflow-hidden bg-zinc-100 dark:bg-zinc-900'
                      >
                        <img
                          src={album.coverUrl}
                          alt={album.title}
                          width={320}
                          height={240}
                          loading='lazy'
                          className='h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]'
                        />
                        <span className='tabular-nums absolute bottom-2 right-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white'>
                          {album.mediaUrls.length} {isZh ? '张' : 'photos'}
                        </span>
                      </button>

                      <div className='flex items-center justify-between gap-2 px-3 py-2.5'>
                        <button
                          type='button'
                          onClick={() => setSelectedAlbum(album)}
                          className='min-w-0 flex-1 text-left'
                        >
                          <p className='truncate text-[13px] font-semibold text-zinc-900 dark:text-zinc-100'>
                            {album.title}
                          </p>
                          {album.description && (
                            <p className='truncate text-[11px] text-zinc-500 dark:text-zinc-400'>
                              {album.description}
                            </p>
                          )}
                        </button>

                        <button
                          type='button'
                          onClick={() => handleLikeAlbum(album)}
                          aria-pressed={album.viewerLiked}
                          aria-label={
                            album.viewerLiked
                              ? isZh
                                ? `取消喜欢作品集（${album.likeCount}）`
                                : `Unlike album (${album.likeCount})`
                              : isZh
                              ? `喜欢作品集（${album.likeCount}）`
                              : `Like album (${album.likeCount})`
                          }
                          className={cn(
                            'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11px] transition',
                            album.viewerLiked
                              ? 'font-medium text-rose-600 dark:text-rose-400'
                              : 'text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
                          )}
                        >
                          <ClubIconHeart className='h-3.5 w-3.5' filled={album.viewerLiked} />
                          <span className='tabular-nums'>{album.likeCount}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 3. 单行滚动 5 核心栏目 Tab 栏 */}
            <div
              role='tablist'
              aria-label={isZh ? '社团主页栏目' : 'Club Sections'}
              className='no-scrollbar sticky top-[53px] z-10 flex overflow-x-auto border-y border-zinc-200/80 bg-white/95 px-4 backdrop-blur dark:border-zinc-800/90 dark:bg-[#09090B]/95'
            >
              {(
                [
                  ['posts', isZh ? '公开动态' : 'Updates', false],
                  ['events', isZh ? '社团活动' : 'Events', false],
                  ['qa', isZh ? '招新问答' : 'Q&A', false],
                  ['members', isZh ? '成员名录' : 'Members', false],
                  ['internal', isZh ? '内部专区' : 'Internal', true]
                ] as const
              ).map(([key, label, lockedIcon], idx, arr) => {
                const selected = activeTab === key;
                return (
                  <button
                    key={key}
                    ref={(el) => {
                      tabRefs.current[key] = el;
                    }}
                    type='button'
                    role='tab'
                    aria-selected={selected}
                    onClick={() => setActiveTab(key)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                        e.preventDefault();
                        const nextIdx =
                          e.key === 'ArrowRight'
                            ? (idx + 1) % arr.length
                            : (idx - 1 + arr.length) % arr.length;
                        const nextKey = arr[nextIdx][0];
                        setActiveTab(nextKey);
                        tabRefs.current[nextKey]?.focus();
                      }
                    }}
                    className={cn(
                      'mr-6 inline-flex shrink-0 items-center gap-1 border-b-2 py-3 text-[13px] transition-colors focus-visible:outline-none',
                      selected
                        ? 'border-zinc-900 font-semibold text-zinc-900 dark:border-zinc-100 dark:text-zinc-100'
                        : 'border-transparent font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
                    )}
                  >
                    {lockedIcon && <ClubIconLock className='h-3.5 w-3.5' />}
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {/* 4. 各栏目面板 */}
            {activeTab === 'posts' && (
              <div>
                <div className='flex items-center justify-between border-b border-zinc-100 px-4 py-2 dark:border-zinc-900'>
                  <div className='flex items-center gap-1.5'>
                    <button
                      type='button'
                      onClick={() => setPostSubFilter('public')}
                      className={cn(
                        'rounded-full px-3 py-1 text-[12px] font-medium transition',
                        postSubFilter === 'public'
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                          : 'text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
                      )}
                    >
                      {isZh ? '全部动态' : 'All'}
                    </button>
                    <button
                      type='button'
                      onClick={() => setPostSubFilter('featured')}
                      className={cn(
                        'rounded-full px-3 py-1 text-[12px] font-medium transition',
                        postSubFilter === 'featured'
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                          : 'text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
                      )}
                    >
                      {isZh ? '精选推荐' : 'Featured'}
                    </button>
                  </div>
                </div>

                {user && (isFormalMember || isAdmin) && club.status === 'ACTIVE' && (
                  <ClubComposer
                    club={club}
                    viewerAvatarUrl={user.photoURL || '/assets/avatars/default.png'}
                    viewerNickname={user.name || user.username || ''}
                    isZh={isZh}
                    onPostCreated={(created) => {
                      if (created.visibility === 'PUBLIC') {
                        setPosts((prev) => [created, ...prev]);
                      } else {
                        setActiveTab('internal');
                      }
                    }}
                  />
                )}

                {postsLoading ? (
                  <ClubPostFeedSkeleton count={3} />
                ) : posts.length === 0 ? (
                  <div className='py-14 px-6 text-center text-[13px] text-zinc-500 dark:text-zinc-400'>
                    {isZh ? '该社团暂未发布公开动态。' : 'No public updates posted yet.'}
                  </div>
                ) : (
                  <div>
                    {posts.map((p) => (
                      <ClubPostCard
                        key={p.id}
                        post={p}
                        isZh={isZh}
                        isLoggedIn={Boolean(user)}
                        canFeature={club.viewerCanManage}
                        onRequireAuth={() => setAuthOpen(true)}
                        onPostUpdated={(u) =>
                          setPosts((prev) => prev.map((x) => (x.id === u.id ? u : x)))
                        }
                        onPostDeleted={(pid) =>
                          setPosts((prev) => prev.filter((x) => x.id !== pid))
                        }
                      />
                    ))}

                    {postsNextCursor && (
                      <div className='flex justify-center py-5'>
                        <button
                          type='button'
                          disabled={postsMoreBusy}
                          onClick={() => loadPublicPosts(postsNextCursor)}
                          className='inline-flex items-center gap-1.5 rounded-full border border-zinc-200 px-4 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800'
                        >
                          {postsMoreBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                          <span>{isZh ? '加载更多' : 'Load more'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'events' && (
              <ClubEventsTab
                clubSlug={club.slug}
                events={events}
                loading={eventsLoading}
                isZh={isZh}
                isLoggedIn={Boolean(user)}
                canManage={club.viewerCanManage}
                onRequireAuth={() => setAuthOpen(true)}
                onEventUpdated={(ev) =>
                  setEvents((prev) => prev.map((x) => (x.id === ev.id ? ev : x)))
                }
              />
            )}

            {activeTab === 'qa' && (
              <ClubQaTab
                clubSlug={club.slug}
                questions={questions}
                loading={qaLoading}
                isZh={isZh}
                isLoggedIn={Boolean(user)}
                canManage={club.viewerCanManage}
                onRequireAuth={() => setAuthOpen(true)}
                onQuestionCreated={(q) => setQuestions((prev) => [q, ...prev])}
                onQuestionUpdated={(q) =>
                  setQuestions((prev) => prev.map((x) => (x.id === q.id ? q : x)))
                }
              />
            )}

            {activeTab === 'members' && (
              <ClubMembersTab
                members={members}
                loading={membersLoading}
                isZh={isZh}
              />
            )}

            {activeTab === 'internal' &&
              (user && (isFormalMember || isAdmin) ? (
                <ClubInternalTab
                  club={club}
                  viewerAvatarUrl={user.photoURL || '/assets/avatars/default.png'}
                  viewerNickname={user.name || user.username || ''}
                  isZh={isZh}
                  onRequireAuth={() => setAuthOpen(true)}
                />
              ) : (
                <div className='flex flex-col items-center justify-center py-16 px-6 text-center'>
                  <div className='flex h-11 w-11 items-center justify-center rounded-2xl bg-zinc-100 text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'>
                    <ClubIconLock className='h-5 w-5' />
                  </div>
                  <h3 className='mt-3 text-[15px] font-semibold text-zinc-900 dark:text-zinc-100'>
                    {isZh ? '社团正式成员专属空间' : 'Members-Only Workspace'}
                  </h3>
                  <p className='mt-1 max-w-sm text-[13px] text-zinc-500 dark:text-zinc-400'>
                    {isZh
                      ? '内部通知、必读回执与社员专属讲义讨论流仅面向本社正式成员开放。关注社团不等于入团。'
                      : 'Internal notices, mandatory receipts, and member discussions are restricted to formal members.'}
                  </p>
                  <div className='mt-4 flex items-center gap-2'>
                    {club.recruitingStatus === 'OPEN' && club.status === 'ACTIVE' && (
                      <button
                        type='button'
                        onClick={() => (user ? setJoinApplyOpen(true) : setAuthOpen(true))}
                        className='rounded-full bg-zinc-900 px-4 py-2 text-[12px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'
                      >
                        {isZh ? '申请加入社团' : 'Apply to Join'}
                      </button>
                    )}
                    <button
                      type='button'
                      onClick={() => (user ? setJoinCodeOpen(true) : setAuthOpen(true))}
                      className='inline-flex items-center gap-1 rounded-full border border-zinc-200 px-4 py-2 text-[12px] font-medium text-zinc-700 dark:border-zinc-800 dark:text-zinc-300'
                    >
                      <ClubIconKey className='h-3.5 w-3.5' />
                      <span>{isZh ? '输入 6 位邀请口令' : 'Use Invite Code'}</span>
                    </button>
                  </div>
                </div>
              ))}
          </>
        )}
      </main>

      {/* 桌面端社团档案侧栏 */}
      <aside className='sticky top-0 hidden h-screen w-[280px] shrink-0 flex-col gap-4 overflow-y-auto pt-4 pb-16 pl-4 pr-3 lg:flex xl:w-[300px] 2xl:w-[340px]'>
        {club && (
          <>
            {club.viewerCanManage && (
              <section className='rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/90 dark:bg-[#121215]'>
                <h3 className='text-[14px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                  {isZh ? '社团长与干部管理系统' : 'Officer Management System'}
                </h3>
                <p className='mt-1 text-[12px] leading-relaxed text-zinc-500 dark:text-zinc-400'>
                  {isZh
                    ? '管理招新申请、生成 6 位入团口令、编辑画廊作品、发起活动核销与查阅通知回执。'
                    : 'Review applicants, generate invite codes, manage albums, events, and notice receipts.'}
                </p>
                <Link href={`/clubs/${club.slug}/manage`}>
                  <a className='mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2.5 text-[13px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'>
                    <ClubIconSettings className='h-4 w-4' />
                    <span>{isZh ? '进入独立管理工作台' : 'Open Workbench'}</span>
                  </a>
                </Link>
              </section>
            )}

            <section className='rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/90 dark:bg-[#121215]'>
              <h3 className='text-[13px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400'>
                {isZh ? '核心负责人' : 'Club Leadership'}
              </h3>
              {club.leaders.length === 0 ? (
                <p className='mt-2.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
                  {isZh ? '该社团当前等待现任社长认领激活。' : 'Awaiting president claim.'}
                </p>
              ) : (
                <div className='mt-3 space-y-2.5'>
                  {club.leaders.map((ld) => (
                    <Link key={ld.user.uid} href={`/user/${ld.user.account || ld.user.uid}`}>
                      <a className='flex items-center justify-between gap-2 rounded-xl py-1 transition hover:opacity-80'>
                        <div className='flex min-w-0 items-center gap-2.5'>
                          <img
                            src={ld.user.avatarUrl}
                            alt={ld.user.nickname}
                            width={34}
                            height={34}
                            className='h-8 w-8 rounded-full object-cover'
                          />
                          <div className='min-w-0'>
                            <p className='truncate text-[13px] font-semibold text-zinc-900 dark:text-zinc-100'>
                              {ld.user.nickname}
                            </p>
                            <p className='truncate text-[11px] text-zinc-500 dark:text-zinc-400'>
                              @{ld.user.account}
                            </p>
                          </div>
                        </div>
                        <ClubRolePill
                          role={ld.memberRole}
                          titleLabel={ld.titleLabel}
                          isZh={isZh}
                        />
                      </a>
                    </Link>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </aside>

      {/* 精选画廊沉浸式预览灯箱 */}
      <AlbumLightbox
        open={Boolean(selectedAlbum)}
        onClose={() => setSelectedAlbum(null)}
        title={selectedAlbum?.title}
        description={selectedAlbum?.description}
        images={selectedAlbum?.mediaUrls || []}
        liked={selectedAlbum?.viewerLiked}
        likeCount={selectedAlbum?.likeCount}
        onToggleLike={selectedAlbum ? () => void handleLikeAlbum(selectedAlbum) : undefined}
        isZh={isZh}
      />

      {/* 线上填表申请入团抽屉 */}
      <ResponsiveSheet
        open={joinApplyOpen}
        onClose={() => setJoinApplyOpen(false)}
        title={isZh ? `申请加入「${club?.name || ''}」` : `Join ${club?.name || ''}`}
        subtitle={
          isZh
            ? '提交后将进入社团招新审批队列；若持有 6 位口令也可免审直通'
            : 'Submit for review by club leaders, or use a 6-character code for instant entry'
        }
        maxWidthClass='md:max-w-[460px]'
      >
        <form onSubmit={handleJoinApplySubmit} className='space-y-4'>
          <div>
            <label
              htmlFor={applyNameId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '班级与实名备注 *' : 'Class & Real Name *'}
            </label>
            <input
              id={applyNameId}
              type='text'
              required
              value={applyRealName}
              onChange={(e) => setApplyRealName(e.target.value)}
              maxLength={80}
              placeholder={isZh ? '如：高一 6 班 王雪…' : 'e.g. G10-6 Alex Wang…'}
              className='mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 sm:text-[13px]'
            />
            <p className='mt-1 text-[11px] text-zinc-500 dark:text-zinc-400'>
              {isZh
                ? '仅本社社长与副社长可见，普通成员及外部访客无法查看。'
                : 'Strictly visible only to the club President and Vice Presidents.'}
            </p>
          </div>

          <div>
            <label
              htmlFor={applyReasonId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '自我介绍 / 入团意向（选填）' : 'Introduction / Reason (Optional)'}
            </label>
            <textarea
              id={applyReasonId}
              rows={3}
              value={applyReason}
              onChange={(e) => setApplyReason(e.target.value)}
              maxLength={250}
              placeholder={isZh ? '简要说说你的兴趣方向、特长或想参与的部门…' : 'Share your interests or relevant experience…'}
              className='mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 sm:text-[13px]'
            />
          </div>

          <div className='flex items-center justify-between pt-2'>
            <button
              type='button'
              onClick={() => {
                setJoinApplyOpen(false);
                setJoinCodeOpen(true);
              }}
              className='text-[12px] font-medium text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
            >
              {isZh ? '我有 6 位邀请口令' : 'Use 6-char code instead'}
            </button>

            <div className='flex gap-2'>
              <button
                type='button'
                onClick={() => setJoinApplyOpen(false)}
                className='rounded-full border border-zinc-200 px-4 py-2 text-[12px] font-medium text-zinc-600 dark:border-zinc-800 dark:text-zinc-300'
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type='submit'
                disabled={applyBusy}
                className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-4 py-2 text-[12px] font-medium text-white disabled:opacity-45 dark:bg-zinc-100 dark:text-zinc-900'
              >
                {applyBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                <span>{isZh ? '提交入团申请' : 'Submit'}</span>
              </button>
            </div>
          </div>
        </form>
      </ResponsiveSheet>

      {/* 退出社团确认面板 */}
      <ResponsiveSheet
        open={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        title={isZh ? '社员身份管理' : 'Membership Settings'}
        maxWidthClass='md:max-w-[420px]'
      >
        {club?.viewerRole === 'LEADER' ? (
          <div className='space-y-3 text-[13px]'>
            <p className='leading-relaxed text-zinc-700 dark:text-zinc-300'>
              {isZh
                ? '您是本社现任社团长。为保障社团正常运作，退出社团前请先前往「管理工作台 → 内部通知与换届」将社长职务移交给另一位正式成员。'
                : 'As the current President, please transfer leadership to another member in the Workbench before leaving.'}
            </p>
            <div className='flex justify-end gap-2 pt-2'>
              <button
                type='button'
                onClick={() => setLeaveOpen(false)}
                className='rounded-full border border-zinc-200 px-4 py-1.5 text-[12px] font-medium text-zinc-600 dark:border-zinc-800 dark:text-zinc-300'
              >
                {isZh ? '关闭' : 'Close'}
              </button>
              <Link href={`/clubs/${club.slug}/manage?tab=announcements`}>
                <a className='rounded-full bg-zinc-900 px-4 py-1.5 text-[12px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'>
                  {isZh ? '前往换届移交' : 'Go to Handover'}
                </a>
              </Link>
            </div>
          </div>
        ) : (
          <div className='space-y-3 text-[13px]'>
            <p className='leading-relaxed text-zinc-700 dark:text-zinc-300'>
              {isZh
                ? '确认退出该社团正式成员名单？退出后仍可自由保留或取消公开动态关注。'
                : 'Leave formal membership of this club? Your public follow preference remains independent.'}
            </p>
            <div className='flex justify-end gap-2 pt-2'>
              <button
                type='button'
                onClick={() => setLeaveOpen(false)}
                className='rounded-full border border-zinc-200 px-4 py-1.5 text-[12px] font-medium text-zinc-600 dark:border-zinc-800 dark:text-zinc-300'
              >
                {isZh ? '保留社员身份' : 'Stay'}
              </button>
              <button
                type='button'
                disabled={leaveBusy}
                onClick={handleLeaveClub}
                className='inline-flex items-center gap-1 rounded-full bg-rose-600 px-4 py-1.5 text-[12px] font-medium text-white transition hover:bg-rose-700 disabled:opacity-50'
              >
                {leaveBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                <span>{isZh ? '确认退出社团' : 'Leave Club'}</span>
              </button>
            </div>
          </div>
        )}
      </ResponsiveSheet>

      <JoinByCodeSheet
        open={joinCodeOpen}
        onClose={() => setJoinCodeOpen(false)}
        isZh={isZh}
        onJoined={refreshAfterMembershipChange}
      />

      <ClubApplicationSheet
        open={claimOpen}
        onClose={() => setClaimOpen(false)}
        isZh={isZh}
        targetClub={club}
        onSubmitted={() => void loadClubAndAlbums()}
      />

      {club && (
        <ClubPopupModal
          filterClubId={club.id}
          refreshKey={`${club.id}:${club.viewerRole}`}
          onAcked={() => void loadClubAndAlbums()}
        />
      )}

      <AuthModal
        open={authOpen}
        initialView='login'
        closeModal={() => setAuthOpen(false)}
      />
    </div>
  );
}

ClubProfilePage.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>{page}</MainLayout>
);
