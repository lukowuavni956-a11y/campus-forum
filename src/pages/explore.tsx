// src/pages/explore.tsx
import { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { AnimatePresence } from 'framer-motion';
import cn from 'clsx';
import { HomeLayout } from '@components/layout/common-layout';
import { MainLayout } from '@components/layout/main-layout';
import { MainContainer } from '@components/home/main-container';
import { SEO } from '@components/common/seo';
import { HeroIcon } from '@components/ui/hero-icon';
import { VerifiedBadge } from '@components/ui/verified-badge';
import { FeedSkeleton, UserCardSkeletonList } from '@components/ui/skeleton';
import { Tweet } from '@components/tweet/tweet';
import { UserAvatar } from '@components/user/user-avatar';
import { AsideTrends } from '@components/aside/aside-trends';
import { MobileSidebar } from '@components/sidebar/mobile-sidebar';
import { useI18n } from '@lib/i18n';
import { useAuth } from '@lib/context/auth-context';
import { restoreFeedScrollPosition } from '@lib/scroll-restoration';
import {
  generateFeedSeed,
  getRecentSeenHeaderValue,
  readReduceDuplicatePref,
  useFeedImpressionObserver
} from '@lib/feed-impressions';
import type { ReactElement, ReactNode } from 'react';
import type { TweetWithUser } from '@lib/types/tweet';

interface SearchedUserItem {
  id: string;
  uid: string;
  name: string;
  nickname: string;
  username: string;
  account: string;
  bio?: string;
  avatarUrl?: string;
  photoURL?: string;
  grade?: string;
  className?: string;
  verified?: boolean;
  verifiedType?: 'blue' | 'black' | 'gold' | null;
  followersCount?: number;
}

let savedExploreQuery = '';
let savedExploreTab: 'all' | 'posts' | 'users' = 'all';
const exploreMemoryCache: Record<string, { posts: TweetWithUser[]; users: SearchedUserItem[] }> = {};

export default function ExplorePage(): JSX.Element {
  const router = useRouter();
  const { user } = useAuth();
  const { t, locale } = useI18n();
  const isZh = locale === 'zh';
  const queryParam = typeof router.query.q === 'string' ? router.query.q : savedExploreQuery;
  const [searchText, setSearchText] = useState<string>(queryParam);
  const [searchTab, setSearchTab] = useState<'all' | 'posts' | 'users'>(() => savedExploreTab);
  const cacheKey = searchText.trim();
  const [posts, setPosts] = useState<TweetWithUser[]>(() => exploreMemoryCache[cacheKey]?.posts || []);
  const [matchedUsers, setMatchedUsers] = useState<SearchedUserItem[]>(
    () => exploreMemoryCache[cacheKey]?.users || []
  );
  const [loading, setLoading] = useState<boolean>(() => !exploreMemoryCache[cacheKey]);
  const reduceDupEnabled = readReduceDuplicatePref(user?.uid, user?.reduceDuplicateRecs);
  useFeedImpressionObserver(!loading && !searchText.trim(), user?.uid, `${cacheKey}_${posts.length}`);

  useEffect(() => {
    const handlePrefChanged = () => {
      delete exploreMemoryCache[''];
    };
    window.addEventListener('x-campus:rec-pref-changed', handlePrefChanged);
    return () => window.removeEventListener('x-campus:rec-pref-changed', handlePrefChanged);
  }, []);

  useEffect(() => {
    if (router.isReady && typeof router.query.q === 'string') {
      setSearchText(router.query.q);
    }
  }, [router.isReady, router.query.q]);

  useEffect(() => {
    savedExploreTab = searchTab;
  }, [searchTab]);

  useEffect(() => {
    let cancelled = false;
    const trimmed = searchText.trim();
    savedExploreQuery = searchText;

    const cached = exploreMemoryCache[trimmed];
    if (cached && cached.posts.length > 0) {
      setPosts(cached.posts);
      setMatchedUsers(cached.users);
      setLoading(false);
    } else {
      setLoading(true);
    }

    if (!trimmed) {
      setMatchedUsers([]);
      if (cached && cached.posts.length > 0) {
        return;
      }
      const headers: Record<string, string> = {};
      const seenHeader = getRecentSeenHeaderValue(user?.uid, 160);
      if (seenHeader) headers['X-Seen-Posts'] = seenHeader;
      const url = `/api/posts?tab=for-you&limit=50&reduceDup=${reduceDupEnabled ? '1' : '0'}&seed=${generateFeedSeed()}`;
      fetch(url, {
        credentials: 'include',
        headers
      })
        .then((res) => (res.ok ? res.json() : { posts: [] }))
        .then((data) => {
          if (!cancelled) {
            const list = Array.isArray(data) ? data : data.posts || data.tweets || [];
            exploreMemoryCache[''] = { posts: list, users: [] };
            setPosts(list);
            setLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled && !cached) {
            setPosts([]);
            setLoading(false);
          }
        });
      return () => {
        cancelled = true;
      };
    }

    if (cached && (cached.posts.length > 0 || cached.users.length > 0)) {
      return;
    }

    const postsPromise = fetch(
      `/api/posts?tab=for-you&limit=100&q=${encodeURIComponent(trimmed)}`,
      { credentials: 'include' }
    )
      .then((res) => (res.ok ? res.json() : { posts: [] }))
      .catch(() => ({ posts: [] }));

    const usersPromise = fetch(
      `/api/users?q=${encodeURIComponent(trimmed)}&limit=25`,
      { credentials: 'include' }
    )
      .then((res) => (res.ok ? res.json() : { users: [] }))
      .catch(() => ({ users: [] }));

    Promise.all([postsPromise, usersPromise]).then(([postsData, usersData]) => {
      if (cancelled) return;
      const postList = Array.isArray(postsData)
        ? postsData
        : postsData.posts || postsData.tweets || [];
      const userList = Array.isArray(usersData?.users) ? usersData.users : [];
      exploreMemoryCache[trimmed] = { posts: postList, users: userList };
      setPosts(postList);
      setMatchedUsers(userList);
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [searchText]);

  useEffect(() => {
    if (!loading && posts.length > 0) {
      restoreFeedScrollPosition(router.asPath || '/explore');
    }
  }, [loading, posts.length, router.asPath]);

  const handleClearSearch = () => {
    savedExploreQuery = '';
    setSearchText('');
    setSearchTab('all');
    if (router.query.q) {
      void router.replace('/explore', undefined, { shallow: true });
    }
  };

  const activeQuery = searchText.trim();
  const previewUsers = searchTab === 'all' ? matchedUsers.slice(0, 4) : matchedUsers;

  return (
    <MainContainer>
      <SEO title={`${t('nav.explore') || 'Explore'} / JW`} />

      <header className='sticky top-0 z-20 border-b border-light-border bg-white/85 backdrop-blur-md dark:border-dark-border dark:bg-black/85'>
        <div className='flex items-center gap-3 px-4 py-2.5'>
          {activeQuery ? (
            <button
              type='button'
              onClick={handleClearSearch}
              className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition hover:bg-light-primary/10 dark:hover:bg-dark-primary/10'
              title={isZh ? '返回全部趋势' : 'Back to trends'}
            >
              <HeroIcon iconName='ArrowLeftIcon' className='h-5 w-5 text-light-primary dark:text-dark-primary' />
            </button>
          ) : (
            <div className='xs:hidden'>
              <MobileSidebar />
            </div>
          )}
          <div className='relative flex flex-1 items-center'>
            <HeroIcon
              iconName='MagnifyingGlassIcon'
              className='absolute left-3.5 h-5 w-5 text-light-secondary dark:text-dark-secondary'
            />
            <input
              type='text'
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={
                isZh
                  ? '搜索帖子内容、用户昵称、@账号或校园话题...'
                  : 'Search posts, user nicknames, @accounts or topics...'
              }
              className='w-full rounded-full border border-transparent bg-main-search-background py-2 pl-11 pr-9 text-sm text-light-primary placeholder-light-secondary focus:border-main-accent focus:bg-main-background focus:outline-none dark:text-dark-primary dark:placeholder-dark-secondary'
            />
            {searchText && (
              <button
                type='button'
                onClick={handleClearSearch}
                className='absolute right-3 text-light-secondary hover:text-light-primary dark:hover:text-dark-primary'
              >
                <HeroIcon iconName='XMarkIcon' className='h-4 w-4' />
              </button>
            )}
          </div>
        </div>

        {/* 当输入搜索关键词时，展示 综合 / 帖子 / 用户 分栏切换 */}
        {activeQuery && (
          <div className='grid grid-cols-3 border-t border-light-border/60 text-sm font-bold dark:border-dark-border/60'>
            {(
              [
                { id: 'all', labelZh: '综合', labelEn: 'Top' },
                {
                  id: 'posts',
                  labelZh: `帖子 (${posts.length})`,
                  labelEn: `Posts (${posts.length})`
                },
                {
                  id: 'users',
                  labelZh: `用户 (${matchedUsers.length})`,
                  labelEn: `Users (${matchedUsers.length})`
                }
              ] as const
            ).map((tabItem) => {
              const active = searchTab === tabItem.id;
              return (
                <button
                  key={tabItem.id}
                  type='button'
                  onClick={() => setSearchTab(tabItem.id)}
                  className={cn(
                    'relative py-2.5 text-center transition hover:bg-light-primary/5 dark:hover:bg-dark-primary/10',
                    active
                      ? 'text-light-primary dark:text-dark-primary'
                      : 'text-light-secondary dark:text-dark-secondary font-medium'
                  )}
                >
                  <span>{isZh ? tabItem.labelZh : tabItem.labelEn}</span>
                  {active && (
                    <span className='absolute bottom-0 left-1/2 h-1 w-12 -translate-x-1/2 rounded-full bg-main-accent' />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </header>

      {/* 当未选中特定话题时展示校园热门趋势榜单 */}
      {!activeQuery && (
        <section className='border-b border-light-border dark:border-dark-border'>
          <div className='px-4 pt-3 pb-1'>
            <h2 className='text-lg font-extrabold text-light-primary dark:text-dark-primary'>
              {isZh ? '校园热门趋势' : 'Trends for you'}
            </h2>
          </div>
          <AsideTrends inTrendsPage />
        </section>
      )}

      <section className='pb-20'>
        {loading ? (
          activeQuery && searchTab === 'users' ? (
            <UserCardSkeletonList count={5} />
          ) : (
            <FeedSkeleton count={5} />
          )
        ) : (
          <>
            {/* 匹配的用户 / 昵称列表 */}
            {activeQuery &&
              (searchTab === 'all' || searchTab === 'users') &&
              matchedUsers.length > 0 && (
                <div className='border-b border-light-border dark:border-dark-border'>
                  <div className='flex items-center justify-between px-4 pt-3 pb-1.5'>
                    <div className='flex items-center gap-2'>
                      <HeroIcon iconName='UsersIcon' className='h-4 w-4 text-main-accent' />
                      <h3 className='text-sm font-extrabold text-light-primary dark:text-dark-primary'>
                        {isZh ? '相关用户与昵称' : 'Matching Users'}
                      </h3>
                    </div>
                    {searchTab === 'all' && matchedUsers.length > 4 && (
                      <button
                        type='button'
                        onClick={() => setSearchTab('users')}
                        className='text-xs font-bold text-main-accent hover:underline'
                      >
                        {isZh ? `查看全部 ${matchedUsers.length} 位用户` : `View all ${matchedUsers.length}`}
                      </button>
                    )}
                  </div>
                  <div className='divide-y divide-light-border/60 dark:divide-dark-border/60'>
                    {previewUsers.map((u) => (
                      <Link href={`/user/${u.account || u.username || u.uid}`} key={u.uid}>
                        <a className='flex items-center justify-between gap-3 px-4 py-3 transition hover:bg-light-primary/5 dark:hover:bg-dark-primary/10'>
                          <div className='flex items-center gap-3 min-w-0'>
                            <UserAvatar
                              src={u.photoURL || u.avatarUrl || '/assets/avatars/default.png'}
                              alt={u.nickname || u.name}
                              username={u.account || u.username}
                            />
                            <div className='min-w-0'>
                              <div className='flex items-center gap-1'>
                                <span className='truncate font-bold text-light-primary dark:text-dark-primary'>
                                  {u.nickname || u.name}
                                </span>
                                <VerifiedBadge
                                  verified={u.verified}
                                  verifiedType={u.verifiedType}
                                  className='h-4 w-4'
                                />
                                {(u.grade || u.className) && (
                                  <span className='ml-1 shrink-0 rounded-full bg-main-accent/10 px-2 py-0.5 text-[10px] font-bold text-main-accent'>
                                    {[u.grade, u.className].filter(Boolean).join(' · ')}
                                  </span>
                                )}
                              </div>
                              <div className='truncate text-xs text-light-secondary dark:text-dark-secondary'>
                                @{u.account || u.username}
                              </div>
                              {u.bio && (
                                <p className='mt-0.5 truncate text-xs text-light-primary/80 dark:text-dark-primary/80'>
                                  {u.bio}
                                </p>
                              )}
                            </div>
                          </div>
                          <span className='shrink-0 rounded-full border border-light-border px-3 py-1 text-xs font-bold text-light-primary transition hover:bg-light-primary/10 dark:border-dark-border dark:text-dark-primary'>
                            {isZh ? '查看主页' : 'Profile'}
                          </span>
                        </a>
                      </Link>
                    ))}
                  </div>
                </div>
              )}

            {activeQuery && searchTab === 'users' && matchedUsers.length === 0 && (
              <div className='flex flex-col items-center justify-center gap-2 px-4 py-12 text-center text-light-secondary dark:text-dark-secondary'>
                <HeroIcon iconName='UserIcon' className='h-8 w-8 opacity-40' />
                <p className='text-sm font-bold text-light-primary dark:text-dark-primary'>
                  {isZh
                    ? `未找到昵称或账号包含 “${activeQuery}” 的用户`
                    : `No users found matching "${activeQuery}"`}
                </p>
              </div>
            )}

            {/* 匹配的帖子列表 */}
            {(!activeQuery || searchTab === 'all' || searchTab === 'posts') && (
              <>
                <div className='flex items-center justify-between border-b border-light-border px-4 py-3 dark:border-dark-border'>
                  <div className='flex items-center gap-2 min-w-0'>
                    {activeQuery && (
                      <span className='inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-main-accent/10 text-main-accent'>
                        <HeroIcon iconName='MagnifyingGlassIcon' className='h-4 w-4' />
                      </span>
                    )}
                    <h2 className='truncate text-base font-extrabold text-light-primary dark:text-dark-primary'>
                      {activeQuery
                        ? isZh
                          ? `“${activeQuery}” 相关帖子（含对应昵称用户发帖）`
                          : `Posts matching "${activeQuery}"`
                        : isZh
                        ? '全校热门动态'
                        : 'Trending Campus Posts'}
                    </h2>
                  </div>
                  {activeQuery && (
                    <button
                      type='button'
                      onClick={handleClearSearch}
                      className='shrink-0 rounded-full border border-light-border px-3 py-1 text-xs font-bold text-light-secondary transition hover:text-light-primary dark:border-dark-border dark:text-dark-secondary dark:hover:text-dark-primary'
                    >
                      {isZh ? '清除搜索' : 'Clear'}
                    </button>
                  )}
                </div>

                {posts.length === 0 ? (
                  <div className='flex flex-col items-center justify-center gap-2 px-4 py-12 text-center text-light-secondary dark:text-dark-secondary'>
                    <HeroIcon iconName='MagnifyingGlassIcon' className='h-8 w-8 opacity-40' />
                    <p className='text-sm font-bold text-light-primary dark:text-dark-primary'>
                      {isZh
                        ? `暂无与 “${activeQuery}” 相关的帖子`
                        : `No posts found for "${activeQuery}"`}
                    </p>
                  </div>
                ) : (
                  <AnimatePresence mode='popLayout'>
                    {posts.map((tweet, idx) => (
                      <Tweet {...(tweet as any)} feedIndex={idx} key={tweet.id} />
                    ))}
                  </AnimatePresence>
                )}
              </>
            )}
          </>
        )}
      </section>
    </MainContainer>
  );
}

ExplorePage.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>
    <HomeLayout>{page}</HomeLayout>
  </MainLayout>
);
