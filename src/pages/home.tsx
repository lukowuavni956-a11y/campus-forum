// src/pages/home.tsx
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import { motion } from 'framer-motion';
import cn from 'clsx';
import { MainLayout } from '@components/layout/main-layout';
import { HomeLayout } from '@components/layout/common-layout';
import { SEO } from '@components/common/seo';
import { MainContainer } from '@components/home/main-container';
import { Input } from '@components/input/input';
import { Tweet } from '@components/tweet/tweet';
import { HeroIcon } from '@components/ui/hero-icon';
import { FeedSkeleton } from '@components/ui/skeleton';
import { Error as ErrorView } from '@components/ui/error';
import { Modal } from '@components/modal/modal';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { MobileSidebar } from '@components/sidebar/mobile-sidebar';
import { SearchBar } from '@components/aside/search-bar';
import {
  POST_CHANNELS,
  SUB_CHANNELS,
  VALID_CHANNEL_IDS,
  getChannelConfig,
  normalizePostChannel,
  readPinnedSubChannels,
  writePinnedSubChannels,
  setActiveComposerDefaultChannel,
  type PostChannelId
} from '@lib/channels';
import {
  getFeedScrollSnapshot,
  restoreFeedScrollPosition,
  clearFeedScrollSnapshot
} from '@lib/scroll-restoration';
import {
  captureCurrentlyVisibleTweets,
  flushPendingImpressions,
  generateFeedSeed,
  getRecentSeenHeaderValue,
  readReduceDuplicatePref,
  writeReduceDuplicatePref,
  useFeedImpressionObserver
} from '@lib/feed-impressions';
import type { ReactElement, ReactNode } from 'react';
import type { Tweet as TweetType } from '@lib/types/tweet';
import {
  markPinnedAnnouncementsSeenClient,
  readSeenPinnedKeysLocal,
  type AnnouncementItem
} from '@lib/hooks/useAnnouncementStatus';
import { AnnouncementFeedCard } from '@components/announcement/announcement-feed-card';

type HomeFeedTab =
  | 'for-you'
  | 'following'
  | 'campus_news'
  | 'make_friends'
  | 'confession_wall';

const PAGE_SIZE = 25;
const INITIAL_VISIBLE_COUNT = 8;
const VISIBLE_BATCH_STEP = 10;
const PULL_TRIGGER_THRESHOLD = 52;
const HOME_FEED_SNAP_KEY = 'jw_home_feed_snap_v1';
const HOME_FEED_SNAP_TTL_MS = 6 * 60 * 60 * 1000;

function readLocalFeedSnapshot(tab: HomeFeedTab, uid?: string): TweetType[] | null {
  if (typeof window === 'undefined' || tab !== 'for-you' || !uid) return null;
  try {
    const raw = window.localStorage.getItem(HOME_FEED_SNAP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { uid?: string; ts?: number; posts?: TweetType[] };
    if (
      parsed?.uid !== uid ||
      typeof parsed.ts !== 'number' ||
      Date.now() - parsed.ts > HOME_FEED_SNAP_TTL_MS ||
      !Array.isArray(parsed.posts) ||
      parsed.posts.length === 0
    ) {
      return null;
    }
    return parsed.posts;
  } catch {
    return null;
  }
}

function writeLocalFeedSnapshot(tab: HomeFeedTab, uid: string | undefined, list: TweetType[]): void {
  if (typeof window === 'undefined' || tab !== 'for-you' || !uid || !Array.isArray(list) || list.length === 0) {
    return;
  }
  try {
    const payload = JSON.stringify({
      uid,
      ts: Date.now(),
      posts: list.slice(0, 10)
    });
    if (payload.length <= 120_000) {
      window.localStorage.setItem(HOME_FEED_SNAP_KEY, payload);
    }
  } catch {
    // 忽略 localStorage 配额异常
  }
}

// 模块级内存快照缓存：从详情页返回或切换 Tab 时 0ms 瞬时渲染，保持原帖子顺序与滚动位置
const feedMemoryCache: Record<string, TweetType[]> = {};
const feedHasMoreMap: Record<string, boolean> = {};
const feedNextOffsetMap: Record<string, number | null> = {};
const feedSessionMetaMap: Record<
  string,
  { seed: number; sessionTs: number; seenHeader: string }
> = {};
let savedHomeTab: HomeFeedTab = 'for-you';
const savedVisibleCountMap: Record<string, number> = {};
let globalListenersAttached = false;

function doesPostMatchTabKey(cacheKey: string, postChannel: PostChannelId): boolean {
  // 发布到任何频道同样会出现在推荐页 (for-you)
  if (cacheKey.startsWith('for-you_') || cacheKey.startsWith('following_')) {
    return true;
  }
  return cacheKey.startsWith(`${postChannel}_`);
}

function ensureGlobalFeedCacheSync(): void {
  if (typeof window === 'undefined' || globalListenersAttached) return;
  globalListenersAttached = true;

  // 在帖子详情页 (/tweet/[id]) 内发生的发帖/评论、删除、点赞/收藏同步更新到内存缓存
  window.addEventListener('x-campus:post-created', (e: any) => {
    const createdPost = e.detail?.post;
    if (!createdPost || !createdPost.id) return;
    const parentId =
      e.detail?.parentId ||
      createdPost?.parent?.id ||
      createdPost?.parentId ||
      createdPost?.parent_id;
    const isReply = Boolean(e.detail?.isReply || parentId);
    const postChannel = normalizePostChannel(createdPost?.channel);

    for (const key of Object.keys(feedMemoryCache)) {
      const list = feedMemoryCache[key];
      if (!Array.isArray(list)) continue;
      if (!isReply) {
        if (doesPostMatchTabKey(key, postChannel)) {
          feedMemoryCache[key] = [createdPost, ...list.filter((p) => p.id !== createdPost.id)];
        }
      } else if (parentId) {
        feedMemoryCache[key] = list.map((p) => {
          if (p.id !== parentId) return p;
          const nextReplies = ((p as any).userReplies ?? (p as any).stats?.replies ?? 0) + 1;
          return {
            ...p,
            userReplies: nextReplies,
            stats: (p as any).stats ? { ...(p as any).stats, replies: nextReplies } : undefined
          } as TweetType;
        });
      }
    }
  });

  window.addEventListener('x-campus:post-deleted', (e: any) => {
    const deletedId = e.detail?.tweetId;
    if (!deletedId) return;
    for (const key of Object.keys(feedMemoryCache)) {
      const list = feedMemoryCache[key];
      if (!Array.isArray(list)) continue;
      feedMemoryCache[key] = list.filter((p) => p.id !== deletedId);
    }
  });

  window.addEventListener('x-campus:interaction-changed', (e: any) => {
    const detail = e.detail;
    if (!detail?.tweetId || !detail?.type) return;
    for (const key of Object.keys(feedMemoryCache)) {
      const list = feedMemoryCache[key];
      if (!Array.isArray(list)) continue;
      feedMemoryCache[key] = list.map((p) => {
        if (p.id !== detail.tweetId) return p;
        const pAny = p as any;
        const prevStats = pAny.stats || {};
        const prevInter = pAny.userInteractions || {};
        if (detail.type === 'LIKE') {
          const active = Boolean(detail.active);
          const prevLiked = Boolean(prevInter.liked);
          if (active === prevLiked) return p;
          return {
            ...p,
            userInteractions: { ...prevInter, liked: active },
            stats: {
              ...prevStats,
              likes: Math.max(0, (prevStats.likes ?? 0) + (active ? 1 : -1))
            }
          } as TweetType;
        }
        if (detail.type === 'BOOKMARK') {
          const active = Boolean(detail.active);
          const prevBookmarked = Boolean(prevInter.bookmarked);
          if (active === prevBookmarked) return p;
          return {
            ...p,
            userInteractions: { ...prevInter, bookmarked: active },
            stats: {
              ...prevStats,
              bookmarks: Math.max(0, (prevStats.bookmarks ?? 0) + (active ? 1 : -1))
            }
          } as TweetType;
        }
        return p;
      });
    }
  });

  window.addEventListener('x-campus:user-verified-updated', (e: any) => {
    const targetUid = e.detail?.uid;
    if (!targetUid) return;
    const verified = Boolean(e.detail?.verified);
    const verifiedType = e.detail?.verifiedType ?? null;
    for (const key of Object.keys(feedMemoryCache)) {
      const list = feedMemoryCache[key];
      if (!Array.isArray(list)) continue;
      feedMemoryCache[key] = list.map((p: any) => {
        if (
          !p.isAnonymous &&
          (p.createdBy === targetUid ||
            p.user?.id === targetUid ||
            p.user?.uid === targetUid ||
            p.author?.uid === targetUid)
        ) {
          return {
            ...p,
            user: p.user ? { ...p.user, verified, verifiedType } : p.user,
            author: p.author ? { ...p.author, verified, verifiedType } : p.author
          };
        }
        return p;
      });
    }
  });

  window.addEventListener('x-campus:post-visibility-updated', (e: any) => {
    const targetTweetId = e.detail?.tweetId;
    if (!targetTweetId || !e.detail?.visibility) return;
    const nextVis = e.detail.visibility;
    const nextLocked = Boolean(e.detail.visibilityLocked);
    for (const key of Object.keys(feedMemoryCache)) {
      const list = feedMemoryCache[key];
      if (!Array.isArray(list)) continue;
      feedMemoryCache[key] = list.map((p: any) =>
        p.id === targetTweetId
          ? { ...p, visibility: nextVis, visibilityLocked: nextLocked }
          : p
      );
    }
  });
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function getInitialVisibleCount(cacheKey: string): number {
  const saved = savedVisibleCountMap[cacheKey] || INITIAL_VISIBLE_COUNT;
  const cached = feedMemoryCache[cacheKey];
  if (!cached || cached.length === 0) return saved;
  const snap = getFeedScrollSnapshot('/home');
  const estimatedFromScroll = snap?.scrollY ? Math.ceil(snap.scrollY / 130) + 10 : 0;
  if (snap?.tweetId) {
    const idx = cached.findIndex((p) => p.id === snap.tweetId);
    if (idx >= 0) {
      return Math.min(
        cached.length,
        Math.max(saved, idx + 15, estimatedFromScroll, INITIAL_VISIBLE_COUNT)
      );
    }
  }
  return Math.min(cached.length, Math.max(saved, estimatedFromScroll, INITIAL_VISIBLE_COUNT));
}

export default function Home(): JSX.Element {
  ensureGlobalFeedCacheSync();

  const router = useRouter();
  const { pathname } = router;
  const isHomeActive = pathname === '/home' || pathname === '/';
  const { user, refreshUser } = useAuth();
  const { t, locale } = useI18n();
  const isZh = locale === 'zh';

  const [reduceDupRecs, setReduceDupRecs] = useState<boolean>(() =>
    readReduceDuplicatePref(user?.uid, user?.reduceDuplicateRecs)
  );

  useEffect(() => {
    setReduceDupRecs(readReduceDuplicatePref(user?.uid, user?.reduceDuplicateRecs));
  }, [user?.uid, user?.reduceDuplicateRecs]);

  const [tab, setTab] = useState<HomeFeedTab>(() => savedHomeTab);
  const [pinnedChannels, setPinnedChannels] = useState<PostChannelId[]>([
    'campus_news',
    'make_friends',
    'confession_wall'
  ]);
  const [channelModalOpen, setChannelModalOpen] = useState<boolean>(false);
  const [mobileStudyShareOpen, setMobileStudyShareOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const p = new URLSearchParams(window.location.search);
      return Boolean(
        p.get('study_share') ||
          p.get('compose') ||
          window.localStorage.getItem('jw_study_share_draft')
      );
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStudyShare = (e: Event): void => {
      const detail = (e as CustomEvent<{ active?: boolean }>).detail;
      setMobileStudyShareOpen(Boolean(detail?.active));
    };
    window.addEventListener('x-campus:study-share-active', onStudyShare);
    return () => window.removeEventListener('x-campus:study-share-active', onStudyShare);
  }, []);

  const cacheKey = `${tab}_${user?.uid || 'anon'}`;
  const fallbackAnonKey = `${tab}_anon`;

  const [posts, setPosts] = useState<TweetType[]>(
    () => feedMemoryCache[cacheKey] || feedMemoryCache[fallbackAnonKey] || []
  );
  const [visibleCount, setVisibleCount] = useState<number>(() => getInitialVisibleCount(cacheKey));
  const [loading, setLoading] = useState<boolean>(
    () => !(feedMemoryCache[cacheKey]?.length || feedMemoryCache[fallbackAnonKey]?.length)
  );
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [refreshSuccessTip, setRefreshSuccessTip] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState<boolean>(() => Boolean(feedHasMoreMap[cacheKey]));
  const [nextOffset, setNextOffset] = useState<number | null>(() => feedNextOffsetMap[cacheKey] ?? null);
  const [error, setError] = useState<string | null>(null);

  // 信息流顶部置顶内容：置顶公告（最多 3 条）+ 置顶帖子（最多 3 条），除「正在关注」外的所有标签页显示
  // 当前浏览中首次曝光的置顶公告保留到用户下一次刷新（下拉刷新 / 点击标签刷新 / F5）后再消失，避免阅读时闪退
  const [homePinned, setHomePinned] = useState<TweetType[]>([]);
  const [homePinnedAnnouncements, setHomePinnedAnnouncements] = useState<AnnouncementItem[]>([]);
  const [pinnedTick, setPinnedTick] = useState(0);
  const justSeenInCurrentViewRef = useRef<Set<string>>(new Set());

  const handlePinnedAnnouncementSeen = useCallback(
    (item: AnnouncementItem) => {
      const key = item.pinKey;
      if (!key) return;
      justSeenInCurrentViewRef.current.add(key);
      markPinnedAnnouncementsSeenClient(user?.uid || null, [key]);
    },
    [user?.uid]
  );

  useEffect(() => {
    if (user?.uid && justSeenInCurrentViewRef.current.size > 0) {
      markPinnedAnnouncementsSeenClient(user.uid, Array.from(justSeenInCurrentViewRef.current));
    }
  }, [user?.uid]);

  useEffect(() => {
    let cancelled = false;
    const currentUid = user?.uid || null;
    const currentViewSet = justSeenInCurrentViewRef.current;
    const priorSeenKeys = readSeenPinnedKeysLocal(currentUid).filter((k) => !currentViewSet.has(k));
    const headers: Record<string, string> = {
      'x-seen-pinned-uid': currentUid || 'guest'
    };
    if (priorSeenKeys.length > 0) {
      headers['x-seen-pinned-announcements'] = priorSeenKeys.join(',');
    }
    fetch('/api/pinned-posts', { credentials: 'include', cache: 'no-store', headers })
      .then((r) => r.json())
      .then((d) => {
        if (cancelled || !d?.success) return;
        if (Array.isArray(d.posts)) setHomePinned(d.posts as TweetType[]);
        if (Array.isArray(d.announcements)) {
          const excludeLocal = new Set(
            readSeenPinnedKeysLocal(currentUid).filter((k) => !justSeenInCurrentViewRef.current.has(k))
          );
          const nextAnnouncements = (d.announcements as AnnouncementItem[]).filter(
            (a) => !(a.pinKey && excludeLocal.has(a.pinKey))
          );
          setHomePinnedAnnouncements(nextAnnouncements);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [user?.uid, pinnedTick]);
  useEffect(() => {
    const onChanged = (): void => {
      justSeenInCurrentViewRef.current.clear();
      setPinnedTick((n) => n + 1);
    };
    window.addEventListener('xcampus:pinned-posts-changed', onChanged);
    return () => window.removeEventListener('xcampus:pinned-posts-changed', onChanged);
  }, []);
  const pinnedIdSet = new Set(homePinned.map((p) => p.id));
  // 置顶内容在除「正在关注」以外的所有标签页显示；「正在关注」页照常显示原有帖子，不做去重
  const showPinnedBlock =
    tab !== 'following' && (homePinnedAnnouncements.length > 0 || homePinned.length > 0);

  // 下拉刷新手势状态
  const [pullDistance, setPullDistance] = useState<number>(0);
  const touchStartYRef = useRef<number | null>(null);
  const touchStartXRef = useRef<number | null>(null);

  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  // 读取用户固定的顶栏子频道列表
  useEffect(() => {
    setPinnedChannels(readPinnedSubChannels());
  }, []);

  // 根据当前浏览的频道同步发帖默认频道
  const activeComposerChannel: PostChannelId =
    tab === 'campus_news' || tab === 'make_friends' || tab === 'confession_wall'
      ? tab
      : 'recommend';

  useEffect(() => {
    setActiveComposerDefaultChannel(activeComposerChannel);
  }, [activeComposerChannel]);

  const switchHomeTab = useCallback(
    (nextTab: HomeFeedTab, scrollToTop = false) => {
      clearFeedScrollSnapshot('/home');
      setTab(nextTab);
      if (router.query.channel) {
        void router.replace('/home', undefined, { shallow: true, scroll: false });
      }
      if (scrollToTop && typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [router]
  );

  // 支持通过 URL query (?channel=campus_news) 或点击帖子频道徽章切入对应频道
  useEffect(() => {
    const qChannel = router.query.channel;
    if (
      typeof qChannel === 'string' &&
      VALID_CHANNEL_IDS.includes(qChannel as PostChannelId)
    ) {
      const targetTab: HomeFeedTab =
        qChannel === 'recommend' ? 'for-you' : (qChannel as HomeFeedTab);
      clearFeedScrollSnapshot('/home');
      setTab(targetTab);
      void router.replace('/home', undefined, { shallow: true, scroll: false });
    }
  }, [router]);

  useEffect(() => {
    const handleSwitchChannel = (e: any) => {
      const target = e.detail?.channel as string | undefined;
      if (!target) return;
      const nextTab: HomeFeedTab =
        target === 'recommend' || target === 'for-you'
          ? 'for-you'
          : target === 'following'
          ? 'following'
          : VALID_CHANNEL_IDS.includes(target as PostChannelId)
          ? (target as HomeFeedTab)
          : 'for-you';
      switchHomeTab(nextTab, true);
    };
    window.addEventListener('x-campus:switch-channel', handleSwitchChannel);
    return () => window.removeEventListener('x-campus:switch-channel', handleSwitchChannel);
  }, [switchHomeTab]);

  // 同步保存当前已展开的可见帖子数量，确保从帖子详情页返回时不会回退为 25 条
  useEffect(() => {
    savedVisibleCountMap[cacheKey] = visibleCount;
  }, [cacheKey, visibleCount]);

  const fetchPosts = useCallback(
    async (
      currentTab: HomeFeedTab,
      silent = false,
      isPullRefresh = false,
      retryAttempt = 0
    ) => {
      const key = `${currentTab}_${user?.uid || 'anon'}`;
      const cached =
        feedMemoryCache[key] ||
        (currentTab === 'for-you' ? feedMemoryCache['for-you_anon'] : undefined);

      const useReduceDup = readReduceDuplicatePref(user?.uid, user?.reduceDuplicateRecs);
      const isDiscoveryTab = currentTab !== 'following';

      if (isPullRefresh) {
        if (retryAttempt === 0) {
          justSeenInCurrentViewRef.current.clear();
          setPinnedTick((n) => n + 1);
        }
        if (retryAttempt === 0 && isDiscoveryTab) {
          captureCurrentlyVisibleTweets(user?.uid);
          flushPendingImpressions(false);
          feedSessionMetaMap[key] = {
            seed: generateFeedSeed(),
            sessionTs: Date.now(),
            seenHeader: getRecentSeenHeaderValue(user?.uid, 180)
          };
        }
        setRefreshing(true);
        setError(null);
      } else if (!silent && (!cached || cached.length === 0)) {
        setLoading(true);
        setError(null);
      } else if (cached && cached.length > 0) {
        setPosts(cached);
        setLoading(false);
        setError(null);
      }

      if (isDiscoveryTab && !feedSessionMetaMap[key]) {
        feedSessionMetaMap[key] = {
          seed: generateFeedSeed(),
          sessionTs: Date.now(),
          seenHeader: getRecentSeenHeaderValue(user?.uid, 160)
        };
      }
      const sessionMeta = isDiscoveryTab ? feedSessionMetaMap[key] : undefined;

      try {
        const refreshParam = isPullRefresh ? `&refresh=1&_t=${Date.now()}` : '';
        const sessionParams = sessionMeta
          ? `&seed=${sessionMeta.seed}&sessionTs=${sessionMeta.sessionTs}`
          : '';
        const modeParam = `&reduceDup=${useReduceDup ? '1' : '0'}${sessionParams}`;
        const reqHeaders: Record<string, string> = { Accept: 'application/json' };
        if (isDiscoveryTab && sessionMeta?.seenHeader) {
          reqHeaders['X-Seen-Posts'] = sessionMeta.seenHeader;
        }
        const res = await fetch(
          `/api/posts?tab=${currentTab}&limit=${PAGE_SIZE}&offset=0${modeParam}${refreshParam}`,
          {
            headers: reqHeaders,
            credentials: 'include',
            cache: isPullRefresh ? 'no-store' : 'default'
          }
        );
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Failed to fetch posts');
        }
        const fetched: TweetType[] = (data.posts || data.items || []).filter(
          (p: any) => !p.parent && !p.parentId && !p.parent_id
        );
        const nextHasMore = Boolean(data.hasMore);
        const nextOff = typeof data.nextOffset === 'number' ? data.nextOffset : null;

        feedMemoryCache[key] = fetched;
        feedHasMoreMap[key] = nextHasMore;
        feedNextOffsetMap[key] = nextOff;
        writeLocalFeedSnapshot(currentTab, user?.uid, fetched);

        setPosts(fetched);
        setHasMore(nextHasMore);
        setNextOffset(nextOff);
        setError(null);

        if (isPullRefresh) {
          clearFeedScrollSnapshot('/home');
          savedVisibleCountMap[key] = INITIAL_VISIBLE_COUNT;
          setVisibleCount(INITIAL_VISIBLE_COUNT);
          setRefreshSuccessTip(true);
          setTimeout(() => setRefreshSuccessTip(false), 1100);
        }
      } catch (err: any) {
        if (retryAttempt < 2) {
          setTimeout(() => {
            void fetchPosts(currentTab, silent, isPullRefresh, retryAttempt + 1);
          }, 700 * (retryAttempt + 1));
          return;
        }
        if (!silent && !isPullRefresh && (!cached || cached.length === 0)) {
          setError(err.message || 'Something went wrong');
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
        setPullDistance(0);
      }
    },
    [user?.uid, user?.reduceDuplicateRecs]
  );

  const handleManualRefresh = useCallback(() => {
    if (refreshing) return;
    if (tab !== 'following') {
      captureCurrentlyVisibleTweets(user?.uid);
    }
    clearFeedScrollSnapshot('/home');
    if (typeof window !== 'undefined' && window.scrollY > 80) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    void fetchPosts(tab, true, true);
  }, [refreshing, fetchPosts, tab, user?.uid]);

  const handleTogglePinChannel = (chId: PostChannelId) => {
    if (chId === 'recommend') return;
    setPinnedChannels((prev) => {
      const exists = prev.includes(chId);
      const next = exists ? prev.filter((id) => id !== chId) : [...prev, chId];
      writePinnedSubChannels(next);
      return next;
    });
  };

  // 触摸下拉刷新处理
  const handleTouchStart = (e: React.TouchEvent) => {
    if (typeof window !== 'undefined' && window.scrollY <= 5 && !refreshing) {
      touchStartYRef.current = e.touches[0].clientY;
      touchStartXRef.current = e.touches[0].clientX;
    } else {
      touchStartYRef.current = null;
      touchStartXRef.current = null;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null || touchStartXRef.current === null || refreshing) return;
    if (typeof window !== 'undefined' && window.scrollY > 5) {
      touchStartYRef.current = null;
      setPullDistance(0);
      return;
    }
    const deltaY = e.touches[0].clientY - touchStartYRef.current;
    const deltaX = e.touches[0].clientX - touchStartXRef.current;

    if (deltaY > 10 && deltaY > Math.abs(deltaX) * 1.2) {
      const damped = Math.min(88, Math.round((deltaY - 10) * 0.45));
      setPullDistance(damped);
    } else if (deltaY <= 0) {
      setPullDistance(0);
    }
  };

  const handleTouchEnd = () => {
    if (touchStartYRef.current === null) return;
    touchStartYRef.current = null;
    touchStartXRef.current = null;
    if (pullDistance >= PULL_TRIGGER_THRESHOLD && !refreshing) {
      setPullDistance(46);
      clearFeedScrollSnapshot('/home');
      void fetchPosts(tab, true, true);
    } else {
      setPullDistance(0);
    }
  };

  const loadMorePosts = useCallback(async () => {
    if (visibleCount < posts.length) {
      setVisibleCount((prev) => Math.min(posts.length, prev + VISIBLE_BATCH_STEP));
      return;
    }
    if (loading || loadingMore || !hasMore || nextOffset === null) return;
    setLoadingMore(true);
    try {
      const key = `${tab}_${user?.uid || 'anon'}`;
      const isDiscoveryTab = tab !== 'following';
      const useReduceDup = readReduceDuplicatePref(user?.uid, user?.reduceDuplicateRecs);
      const sessionMeta = isDiscoveryTab ? feedSessionMetaMap[key] : undefined;
      const sessionParams = sessionMeta
        ? `&seed=${sessionMeta.seed}&sessionTs=${sessionMeta.sessionTs}`
        : '';
      const modeParam = `&reduceDup=${useReduceDup ? '1' : '0'}${sessionParams}`;
      const reqHeaders: Record<string, string> = { Accept: 'application/json' };
      if (isDiscoveryTab && sessionMeta?.seenHeader) {
        reqHeaders['X-Seen-Posts'] = sessionMeta.seenHeader;
      }
      const res = await fetch(
        `/api/posts?tab=${tab}&limit=${PAGE_SIZE}&offset=${nextOffset}${modeParam}`,
        {
          headers: reqHeaders,
          credentials: 'include'
        }
      );
      const data = await res.json();
      if (res.ok && data.success) {
        const fetched: TweetType[] = (data.posts || data.items || []).filter(
          (p: any) => !p.parent && !p.parentId && !p.parent_id
        );
        const nextHasMore = Boolean(data.hasMore);
        const nextOff = typeof data.nextOffset === 'number' ? data.nextOffset : null;

        setPosts((prev) => {
          const existingIds = new Set(prev.map((p) => p.id));
          const uniqueNew = fetched.filter((p) => !existingIds.has(p.id));
          const merged = [...prev, ...uniqueNew];
          feedMemoryCache[key] = merged;
          return merged;
        });
        feedHasMoreMap[key] = nextHasMore;
        feedNextOffsetMap[key] = nextOff;
        setVisibleCount((prev) => prev + VISIBLE_BATCH_STEP);
        setHasMore(nextHasMore);
        setNextOffset(nextOff);
      }
    } catch {
      // 忽略加载更多瞬时网络异常
    } finally {
      setLoadingMore(false);
    }
  }, [visibleCount, posts.length, loading, loadingMore, hasMore, nextOffset, tab, user?.uid]);

  useEffect(() => {
    savedHomeTab = tab;
    const key = `${tab}_${user?.uid || 'anon'}`;
    const cached = feedMemoryCache[key];
    if (cached && cached.length > 0) {
      setPosts(cached);
      setHasMore(Boolean(feedHasMoreMap[key]));
      setNextOffset(feedNextOffsetMap[key] ?? null);
      setLoading(false);
      setVisibleCount(getInitialVisibleCount(key));
    } else {
      const anonCached = tab === 'for-you' ? feedMemoryCache['for-you_anon'] : undefined;
      if (anonCached && anonCached.length > 0) {
        setPosts(anonCached);
        setLoading(false);
        void fetchPosts(tab, true, false);
      } else {
        const localSnap = readLocalFeedSnapshot(tab, user?.uid);
        if (localSnap && localSnap.length > 0) {
          feedMemoryCache[key] = localSnap;
          setPosts(localSnap);
          setVisibleCount(Math.min(localSnap.length, INITIAL_VISIBLE_COUNT));
          setLoading(false);
          void fetchPosts(tab, true, false);
        } else {
          setVisibleCount(INITIAL_VISIBLE_COUNT);
          void fetchPosts(tab, false, false);
        }
      }
    }
  }, [tab, user?.uid, fetchPosts]);

  const hasRestoredCurrentActivationRef = useRef<boolean>(false);

  useIsomorphicLayoutEffect(() => {
    if (!isHomeActive) {
      hasRestoredCurrentActivationRef.current = false;
      return;
    }
    if (loading || posts.length === 0) return;

    const key = `${tab}_${user?.uid || 'anon'}`;
    const neededCount = getInitialVisibleCount(key);
    if (neededCount > visibleCount) {
      setVisibleCount(neededCount);
      return;
    }

    if (!hasRestoredCurrentActivationRef.current) {
      hasRestoredCurrentActivationRef.current = true;
      restoreFeedScrollPosition('/home');
    }
  }, [isHomeActive, loading, posts.length, tab, user?.uid, visibleCount]);

  const hasMoreToRenderOrFetch = visibleCount < posts.length || hasMore;

  useEffect(() => {
    if (!isHomeActive || !hasMoreToRenderOrFetch || loading) return;

    const handleScroll = () => {
      if (window.location.pathname !== '/home' && window.location.pathname !== '/') return;
      const scrollBottom = window.innerHeight + window.scrollY;
      const docHeight = document.documentElement.scrollHeight;
      if (docHeight - scrollBottom < 1100) {
        if (visibleCount < posts.length) {
          setVisibleCount((prev) => Math.min(posts.length, prev + VISIBLE_BATCH_STEP));
        } else if (hasMore && !loadingMore) {
          void loadMorePosts();
        }
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [isHomeActive, hasMoreToRenderOrFetch, loading, visibleCount, posts.length, hasMore, loadingMore, loadMorePosts]);

  useEffect(() => {
    const el = loadMoreRef.current;
    if (!isHomeActive || !el || !hasMoreToRenderOrFetch || loading) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void loadMorePosts();
        }
      },
      { rootMargin: '900px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isHomeActive, hasMoreToRenderOrFetch, loading, loadMorePosts]);

  // 监听全站发帖、评论、点赞/收藏、删帖与底部导航双击刷新事件
  useEffect(() => {
    const handlePostCreated = (e: any) => {
      const createdPost = e.detail?.post;
      const parentId =
        e.detail?.parentId ||
        createdPost?.parent?.id ||
        createdPost?.parentId ||
        createdPost?.parent_id;
      const isReply = Boolean(e.detail?.isReply || parentId);
      const postChannel = normalizePostChannel(createdPost?.channel);

      if (createdPost && createdPost.id && !isReply) {
        const currentKey = `${tab}_${user?.uid || 'anon'}`;
        if (doesPostMatchTabKey(currentKey, postChannel)) {
          setPosts((prev) => {
            const updated = [createdPost, ...prev.filter((p) => p.id !== createdPost.id)];
            feedMemoryCache[currentKey] = updated;
            return updated;
          });
          setVisibleCount((prev) => prev + 1);
        }
      } else if (isReply && parentId) {
        setPosts((prev) => {
          const updated = prev.map((p) => {
            if (p.id !== parentId) return p;
            const nextReplies = ((p as any).userReplies ?? (p as any).stats?.replies ?? 0) + 1;
            return {
              ...p,
              userReplies: nextReplies,
              stats: (p as any).stats ? { ...(p as any).stats, replies: nextReplies } : undefined
            } as TweetType;
          });
          feedMemoryCache[`${tab}_${user?.uid || 'anon'}`] = updated;
          return updated;
        });
      }
    };
    const handlePostDeleted = (e: any) => {
      const deletedId = e.detail?.tweetId;
      if (deletedId) {
        setPosts((prev) => {
          const updated = prev.filter((p) => p.id !== deletedId);
          feedMemoryCache[`${tab}_${user?.uid || 'anon'}`] = updated;
          return updated;
        });
      } else {
        void fetchPosts(tab, true, false);
      }
    };
    const handleInteractionChanged = (e: any) => {
      const detail = e.detail;
      if (!detail?.tweetId || !detail?.type) return;
      setPosts((prev) =>
        prev.map((p) => {
          if (p.id !== detail.tweetId) return p;
          const pAny = p as any;
          const prevStats = pAny.stats || {};
          const prevInter = pAny.userInteractions || {};
          if (detail.type === 'LIKE') {
            const active = Boolean(detail.active);
            if (active === Boolean(prevInter.liked)) return p;
            return {
              ...p,
              userInteractions: { ...prevInter, liked: active },
              stats: {
                ...prevStats,
                likes: Math.max(0, (prevStats.likes ?? 0) + (active ? 1 : -1))
              }
            } as TweetType;
          }
          if (detail.type === 'BOOKMARK') {
            const active = Boolean(detail.active);
            if (active === Boolean(prevInter.bookmarked)) return p;
            return {
              ...p,
              userInteractions: { ...prevInter, bookmarked: active },
              stats: {
                ...prevStats,
                bookmarks: Math.max(0, (prevStats.bookmarks ?? 0) + (active ? 1 : -1))
              }
            } as TweetType;
          }
          return p;
        })
      );
    };
    const handleHomeRefresh = () => {
      clearFeedScrollSnapshot('/home');
      void fetchPosts(tab, true, true);
    };
    const handleVerifiedUpdated = (e: any) => {
      const targetUid = e.detail?.uid;
      if (!targetUid) return;
      const verified = Boolean(e.detail?.verified);
      const verifiedType = e.detail?.verifiedType ?? null;
      setPosts((prev) =>
        prev.map((p: any) => {
          if (
            !p.isAnonymous &&
            (p.createdBy === targetUid ||
              p.user?.id === targetUid ||
              p.user?.uid === targetUid ||
              p.author?.uid === targetUid)
          ) {
            return {
              ...p,
              user: p.user ? { ...p.user, verified, verifiedType } : p.user,
              author: p.author ? { ...p.author, verified, verifiedType } : p.author
            };
          }
          return p;
        })
      );
    };

    const handleRecPrefChanged = (e: any) => {
      const enabled = Boolean(e.detail?.reduceDuplicateRecs);
      setReduceDupRecs(enabled);
      for (const k of Object.keys(feedMemoryCache)) {
        delete feedMemoryCache[k];
      }
      for (const k of Object.keys(feedSessionMetaMap)) {
        delete feedSessionMetaMap[k];
      }
      clearFeedScrollSnapshot('/home');
      void fetchPosts(tab, true, true);
    };

    const handleVisibilityUpdated = (e: any) => {
      const targetTweetId = e.detail?.tweetId;
      if (!targetTweetId || !e.detail?.visibility) return;
      const nextVis = e.detail.visibility;
      const nextLocked = Boolean(e.detail.visibilityLocked);
      setPosts((prev) =>
        prev.map((p: any) =>
          p.id === targetTweetId
            ? { ...p, visibility: nextVis, visibilityLocked: nextLocked }
            : p
        )
      );
    };

    window.addEventListener('x-campus:post-created', handlePostCreated);
    window.addEventListener('x-campus:post-deleted', handlePostDeleted);
    window.addEventListener('x-campus:interaction-changed', handleInteractionChanged);
    window.addEventListener('x-campus:home-refresh', handleHomeRefresh);
    window.addEventListener('x-campus:user-verified-updated', handleVerifiedUpdated);
    window.addEventListener('x-campus:rec-pref-changed', handleRecPrefChanged);
    window.addEventListener('x-campus:post-visibility-updated', handleVisibilityUpdated);
    return () => {
      window.removeEventListener('x-campus:post-created', handlePostCreated);
      window.removeEventListener('x-campus:post-deleted', handlePostDeleted);
      window.removeEventListener('x-campus:interaction-changed', handleInteractionChanged);
      window.removeEventListener('x-campus:home-refresh', handleHomeRefresh);
      window.removeEventListener('x-campus:user-verified-updated', handleVerifiedUpdated);
      window.removeEventListener('x-campus:rec-pref-changed', handleRecPrefChanged);
      window.removeEventListener('x-campus:post-visibility-updated', handleVisibilityUpdated);
    };
  }, [tab, user?.uid, fetchPosts]);

  const handleToggleReduceDupInModal = async (nextVal: boolean) => {
    setReduceDupRecs(nextVal);
    writeReduceDuplicatePref(user?.uid, nextVal);
    if (user?.uid) {
      try {
        await fetch('/api/users/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ reduceDuplicateRecs: nextVal })
        });
        await refreshUser();
      } catch {}
    }
  };

  // 组装顶栏展示的推流标签：为你推荐 + 正在关注 + 已固定的子频道（若当前选中的子频道未固定也临时展示在顶栏）
  const displayedSubChannelIds: PostChannelId[] = Array.from(
    new Set([
      ...pinnedChannels,
      ...(tab === 'campus_news' || tab === 'make_friends' || tab === 'confession_wall'
        ? [tab]
        : [])
    ])
  );

  const visiblePosts = posts.slice(0, visibleCount);
  useFeedImpressionObserver(
    isHomeActive && !loading && tab !== 'following',
    user?.uid,
    `${tab}_${visiblePosts.length}`
  );

  return (
    <MainContainer>
      {isHomeActive && <SEO title={`${t('nav.home')} / JW`} />}

      {/* 频道与推流设置弹窗（点击顶栏右侧推流「+」打开，对标 p2） */}
      <Modal
        className='flex items-end sm:items-center justify-center p-0 sm:p-4'
        modalClassName='w-full sm:max-w-md bg-white dark:bg-black rounded-t-3xl sm:rounded-3xl border border-[#EFF3F4] dark:border-[#2F3336] p-5 shadow-2xl'
        open={channelModalOpen}
        closeModal={() => setChannelModalOpen(false)}
      >
        <div className='space-y-4'>
          <div className='flex items-start justify-between gap-3'>
            <div>
              <h2 className='text-[18px] font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
                {isZh ? '推流与频道设置' : 'Channels & Feeds'}
              </h2>
              <p className='text-xs text-[#536471] dark:text-[#71767B] mt-0.5'>
                {isZh
                  ? '点击频道立即进入浏览，也可固定到主页顶部标签栏（发布到任何频道同样会出现在推荐页）'
                  : 'Select a channel to browse or pin it to your Home tab bar'}
              </p>
            </div>
            <button
              type='button'
              onClick={() => setChannelModalOpen(false)}
              className='rounded-full p-1.5 text-[#536471] hover:bg-[#EFF3F4] dark:text-[#71767B] dark:hover:bg-[#16181C] transition'
            >
              <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
            </button>
          </div>

          <div className='divide-y divide-[#EFF3F4] dark:divide-[#2F3336] rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] overflow-hidden'>
            {POST_CHANNELS.map((ch) => {
              const targetTab: HomeFeedTab = ch.id === 'recommend' ? 'for-you' : ch.id;
              const isCurrent = tab === targetTab;
              const isPinned = ch.id === 'recommend' ? true : pinnedChannels.includes(ch.id);

              return (
                <div
                  key={ch.id}
                  className={cn(
                    'flex items-center justify-between gap-3 px-3.5 py-3 transition-colors',
                    isCurrent
                      ? 'bg-[#1D9BF0]/[0.06] dark:bg-[#1D9BF0]/[0.1]'
                      : 'hover:bg-[#F7F9F9] dark:hover:bg-[#16181C]'
                  )}
                >
                  <button
                    type='button'
                    onClick={() => {
                      switchHomeTab(targetTab, true);
                      setChannelModalOpen(false);
                    }}
                    className='flex items-center gap-3 min-w-0 flex-1 text-left'
                  >
                    <div
                      className={cn(
                        'h-10 w-10 rounded-full flex items-center justify-center shrink-0',
                        ch.pillClass
                      )}
                    >
                      <HeroIcon iconName={ch.icon} className='h-5 w-5' />
                    </div>
                    <div className='min-w-0'>
                      <div className='flex items-center gap-1.5'>
                        <span className='text-[15px] font-bold text-[#0F1419] dark:text-[#E7E9EA] truncate'>
                          {isZh ? ch.labelZh : ch.labelEn}
                        </span>
                        {isCurrent && (
                          <span className='rounded-full bg-[#1D9BF0] px-2 py-0.5 text-[10px] font-bold text-white shrink-0'>
                            {isZh ? '当前浏览' : 'Active'}
                          </span>
                        )}
                      </div>
                      <p className='text-[12px] text-[#536471] dark:text-[#71767B] truncate mt-0.5'>
                        {isZh ? ch.descZh : ch.descEn}
                      </p>
                    </div>
                  </button>

                  {ch.id === 'recommend' ? (
                    <span className='px-2.5 py-1 rounded-full text-[11px] font-bold text-[#536471] dark:text-[#71767B] bg-[#EFF3F4] dark:bg-[#202327] shrink-0'>
                      {isZh ? '默认主页' : 'Default'}
                    </span>
                  ) : (
                    <button
                      type='button'
                      onClick={() => handleTogglePinChannel(ch.id)}
                      className={cn(
                        'px-3 py-1.5 rounded-full text-xs font-bold transition shrink-0',
                        isPinned
                          ? 'bg-[#0F1419] text-white dark:bg-[#EFF3F4] dark:text-[#0F1419]'
                          : 'border border-[#CFD9DE] dark:border-[#2F3336] text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4] dark:hover:bg-[#202327]'
                      )}
                    >
                      {isPinned
                        ? isZh
                          ? '已固定顶栏'
                          : 'Pinned'
                        : isZh
                        ? '+ 固定顶栏'
                        : '+ Pin'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <label className='flex items-center justify-between gap-3 rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] px-3.5 py-3 cursor-pointer select-none hover:bg-[#F7F9F9] dark:hover:bg-[#16181C] transition'>
            <div className='min-w-0'>
              <div className='flex items-center gap-1.5'>
                <p className='text-[14px] font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
                  {isZh ? '下拉刷新强力换一批' : 'Stronger refresh shuffle'}
                </p>
                <span className='rounded-full bg-[#EFF3F4] dark:bg-[#202327] px-2 py-0.5 text-[10px] font-bold text-[#536471] dark:text-[#71767B] shrink-0'>
                  {isZh ? '已默认看过后排' : 'Seen-demote on'}
                </span>
              </div>
              <p className='text-[11px] text-[#536471] dark:text-[#71767B] mt-0.5 leading-snug'>
                {isZh
                  ? '系统已默认把看过的帖子自动往后排、优先推精华与新帖；开启后每次刷新会进一步加大随机换一批力度'
                  : 'Seen posts are already demoted by default; enable for stronger shuffle on refresh'}
              </p>
            </div>
            <input
              type='checkbox'
              checked={reduceDupRecs}
              onChange={(e) => void handleToggleReduceDupInModal(e.target.checked)}
              className='h-5 w-5 shrink-0 accent-[#1D9BF0] rounded cursor-pointer'
            />
          </label>

          <div className='flex items-center justify-between pt-1'>
            <button
              type='button'
              onClick={() => {
                setChannelModalOpen(false);
                handleManualRefresh();
              }}
              className='inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold text-[#536471] hover:bg-[#EFF3F4] dark:text-[#71767B] dark:hover:bg-[#16181C] transition'
            >
              <HeroIcon iconName='ArrowPathIcon' className='h-4 w-4' />
              <span>{isZh ? '刷新当前推流' : 'Refresh current feed'}</span>
            </button>

            <button
              type='button'
              onClick={() => setChannelModalOpen(false)}
              className='rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-5 py-2 text-xs font-bold text-white transition active:scale-95'
            >
              {isZh ? '完成' : 'Done'}
            </button>
          </div>
        </div>
      </Modal>

      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
      >
        {/* 顶部 Sticky Blurred Header + 频道推流栏（右侧「+」替代原刷新按钮，对标 p2） */}
        <header className='sticky top-0 z-20 backdrop-blur-md bg-white/85 dark:bg-black/85 border-b border-light-border dark:border-dark-border'>
          <div className='flex h-[53px] items-center px-4 justify-between md:hidden'>
            <MobileSidebar />
            <svg className='h-7 w-7 fill-current text-light-primary dark:text-dark-primary' viewBox='0 0 256 256'>
              <path d='M64 88c0-26.5 21.5-48 48-48h32c26.5 0 48 21.5 48 48v44c0 26.5-21.5 48-48 48h-22l-30 28v-28h-4c-13.3 0-24-10.7-24-24V88zm34 12a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm30 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm30 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24z' />
            </svg>
            <div className='w-9' aria-hidden='true' />
          </div>

          {/* 推流频道标签栏 + 右侧常驻小加号「+」按钮（移除原刷新图标，对标 p2） */}
          <div className='flex h-[53px] items-center border-t md:border-t-0 border-light-border dark:border-dark-border'>
            <div className='flex flex-1 h-full items-center overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden'>
              {/* 为你推荐（推荐页，聚合全部频道动态） */}
              <button
                type='button'
                onClick={() => {
                  if (tab === 'for-you') {
                    handleManualRefresh();
                  } else {
                    switchHomeTab('for-you', true);
                  }
                }}
                className='relative flex h-full flex-1 min-w-fit px-3.5 items-center justify-center font-bold transition-colors duration-200 outline-none hover:bg-light-primary/5 dark:hover:bg-dark-primary/5 whitespace-nowrap'
              >
                <span
                  className={`relative py-4 text-sm md:text-[15px] inline-flex items-center gap-1 ${
                    tab === 'for-you'
                      ? 'text-light-primary dark:text-dark-primary'
                      : 'text-light-secondary dark:text-dark-secondary'
                  }`}
                >
                  <span>{t('feed.for_you')}</span>
                  <span
                    role='button'
                    tabIndex={-1}
                    onClick={(e) => {
                      if (tab === 'for-you') {
                        e.stopPropagation();
                        setChannelModalOpen(true);
                      }
                    }}
                    className='inline-flex items-center rounded-full p-0.5 hover:bg-light-primary/10 dark:hover:bg-dark-primary/10'
                  >
                    <HeroIcon
                      iconName='ChevronDownIcon'
                      className='h-3.5 w-3.5 opacity-70'
                    />
                  </span>
                  {tab === 'for-you' && (
                    <motion.div
                      layoutId='activeHomeTab'
                      className='absolute bottom-0 left-0 right-0 h-1 rounded-full bg-main-accent'
                      transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                    />
                  )}
                </span>
              </button>

              {/* 正在关注 */}
              <button
                type='button'
                onClick={() => {
                  if (tab === 'following') {
                    handleManualRefresh();
                  } else {
                    switchHomeTab('following', true);
                  }
                }}
                className='relative flex h-full flex-1 min-w-fit px-3.5 items-center justify-center font-bold transition-colors duration-200 outline-none hover:bg-light-primary/5 dark:hover:bg-dark-primary/5 whitespace-nowrap'
              >
                <span
                  className={`relative py-4 text-sm md:text-[15px] ${
                    tab === 'following'
                      ? 'text-light-primary dark:text-dark-primary'
                      : 'text-light-secondary dark:text-dark-secondary'
                  }`}
                >
                  {t('feed.following')}
                  {tab === 'following' && (
                    <motion.div
                      layoutId='activeHomeTab'
                      className='absolute bottom-0 left-0 right-0 h-1 rounded-full bg-main-accent'
                      transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                    />
                  )}
                </span>
              </button>

              {/* 已固定的校园频道标签：校园新闻 / 扩列 / 表白墙 */}
              {SUB_CHANNELS.filter((c) => displayedSubChannelIds.includes(c.id)).map((ch) => {
                const active = tab === ch.id;
                return (
                  <button
                    key={ch.id}
                    type='button'
                    onClick={() => {
                      if (active) {
                        handleManualRefresh();
                      } else {
                        switchHomeTab(ch.id, true);
                      }
                    }}
                    className='relative flex h-full flex-1 min-w-fit px-3.5 items-center justify-center font-bold transition-colors duration-200 outline-none hover:bg-light-primary/5 dark:hover:bg-dark-primary/5 whitespace-nowrap'
                  >
                    <span
                      className={`relative py-4 text-sm md:text-[15px] ${
                        active
                          ? 'text-light-primary dark:text-dark-primary'
                          : 'text-light-secondary dark:text-dark-secondary'
                      }`}
                    >
                      {isZh ? ch.tabLabelZh : ch.labelEn}
                      {active && (
                        <motion.div
                          layoutId='activeHomeTab'
                          className='absolute bottom-0 left-0 right-0 h-1 rounded-full bg-main-accent'
                          transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                        />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* 右侧推流小加号「+」按钮（替代原本的刷新按钮，手机端与电脑端均显示，对标 p2） */}
            <button
              type='button'
              onClick={() => setChannelModalOpen(true)}
              aria-label={isZh ? '设置频道' : 'Manage channels'}
              title={isZh ? '设置推流与频道' : 'Manage channels'}
              className='mx-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-light-secondary hover:bg-light-primary/10 hover:text-light-primary dark:text-dark-secondary dark:hover:bg-dark-primary/10 dark:hover:text-dark-primary active:scale-95 transition'
            >
              <HeroIcon iconName='PlusIcon' className='h-5 w-5 stroke-[2]' />
            </button>
          </div>
        </header>

        {/* 主推荐页独立搜索栏（单独在「为你推荐」主推荐页展示） */}
        {tab === 'for-you' && (
          <div className='border-b border-light-border dark:border-dark-border bg-main-background px-3.5 py-2.5'>
            <SearchBar variant='inline' />
          </div>
        )}

        {/* 下拉刷新动态指示条 */}
        {(pullDistance > 0 || refreshing || refreshSuccessTip) && (
          <div
            style={{
              height: refreshSuccessTip ? 38 : refreshing ? 46 : pullDistance
            }}
            className='flex items-center justify-center overflow-hidden border-b border-light-border/60 dark:border-dark-border/60 bg-main-sidebar-background/60 text-xs font-bold text-main-accent transition-all duration-150'
          >
            {refreshSuccessTip ? (
              <span>✓ 已更新为最新动态</span>
            ) : refreshing ? (
              <div className='flex items-center gap-2'>
                <HeroIcon iconName='ArrowPathIcon' className='h-4 w-4 animate-spin' />
                <span>正在刷新最新动态...</span>
              </div>
            ) : pullDistance >= PULL_TRIGGER_THRESHOLD ? (
              <span>↑ 松开立即刷新</span>
            ) : (
              <span className='text-light-secondary dark:text-dark-secondary'>↓ 下拉刷新最新动态</span>
            )}
          </div>
        )}

        {/* 发帖输入框（自动跟随当前浏览频道作为默认发布频道，且可在原「所有人都可以回复」位置随时切换） */}
        <div className={user && !mobileStudyShareOpen ? 'hidden sm:block' : 'block'}>
          <Input defaultChannel={activeComposerChannel} />
        </div>

        {/* 帖子主信息流 */}
        <section className='min-h-[50vh] pb-16'>
          {showPinnedBlock && (
            <div className='border-b-4 border-main-sidebar-background'>
              {homePinnedAnnouncements.map((item) => (
                <AnnouncementFeedCard
                  item={item}
                  onSeen={handlePinnedAnnouncementSeen}
                  key={`home-pinned-ann-${item.id}`}
                />
              ))}
              {homePinned.map((tweet) => (
                <Tweet {...(tweet as any)} pinned key={`home-pinned-${tweet.id}`} />
              ))}
            </div>
          )}
          {loading ? (
            <FeedSkeleton count={5} />
          ) : error ? (
            <ErrorView message={error} />
          ) : posts.length === 0 ? (
            <div className='flex flex-col items-center justify-center p-10 text-center text-light-secondary dark:text-dark-secondary gap-2.5'>
              <p className='text-lg font-bold text-light-primary dark:text-dark-primary'>
                {tab === 'for-you'
                  ? t('feed.empty_feed')
                  : tab === 'following'
                  ? t('feed.empty_following')
                  : isZh
                  ? `「${getChannelConfig(tab).labelZh}」频道暂时还没有帖子`
                  : `No posts in ${getChannelConfig(tab).labelEn} yet`}
              </p>
              {tab === 'following' && !user ? (
                <p className='text-sm'>{t('composer.login_prompt')}</p>
              ) : (
                tab !== 'for-you' &&
                tab !== 'following' && (
                  <p className='text-xs'>
                    {isZh
                      ? '快在上方发帖框或点击发帖按钮发布第一条动态吧（也会同步展示在推荐页）'
                      : 'Be the first to post in this channel!'}
                  </p>
                )
              )}
            </div>
          ) : (
            <>
              <div>
                {(showPinnedBlock ? visiblePosts.filter((p) => !pinnedIdSet.has(p.id)) : visiblePosts).map(
                  (tweet, idx) => (
                    <Tweet {...(tweet as any)} feedIndex={idx} key={tweet.id} />
                  )
                )}
              </div>

              {/* 底部无限滚动哨兵与手动加载兜底 */}
              <div ref={loadMoreRef} className='flex flex-col items-center justify-center py-6'>
                {loadingMore ? (
                  <FeedSkeleton count={2} compact showMedia={false} className='w-full -my-4' />
                ) : hasMoreToRenderOrFetch ? (
                  <button
                    type='button'
                    onClick={() => void loadMorePosts()}
                    className='rounded-full border border-light-border dark:border-dark-border px-5 py-2 text-sm font-bold text-main-accent transition hover:bg-main-accent/10'
                  >
                    继续浏览更多动态（已展示 {visiblePosts.length} / {posts.length}）
                  </button>
                ) : (
                  <p className='text-xs text-light-secondary dark:text-dark-secondary'>
                    已显示全部 {posts.length} 条帖子 · 到底啦
                  </p>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </MainContainer>
  );
}

Home.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>
    <HomeLayout>{page}</HomeLayout>
  </MainLayout>
);
