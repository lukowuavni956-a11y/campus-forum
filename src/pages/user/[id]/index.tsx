import { useState, useEffect, useCallback } from 'react';
import { AnimatePresence } from 'framer-motion';
import { useUser } from '@lib/context/user-context';
import { useAuth } from '@lib/context/auth-context';
import { UserLayout, ProtectedLayout } from '@components/layout/common-layout';
import { MainLayout } from '@components/layout/main-layout';
import { UserDataLayout } from '@components/layout/user-data-layout';
import { UserHomeLayout } from '@components/layout/user-home-layout';
import { StatsEmpty } from '@components/tweet/stats-empty';
import { useRouter } from 'next/router';
import { FeedSkeleton } from '@components/ui/skeleton';
import { Tweet } from '@components/tweet/tweet';
import { Input } from '@components/input/input';
import { restoreFeedScrollPosition } from '@lib/scroll-restoration';
import {
  getCachedUserPostsSlice,
  cacheUserPostsSlice,
  fetchUserPostsShared
} from '@lib/navigation-cache';
import type { ReactElement, ReactNode } from 'react';
import type { TweetWithUser } from '@lib/types/tweet';

export default function UserTweets(): JSX.Element {
  const { asPath, query } = useRouter();
  const { user } = useUser();
  const { user: authUser } = useAuth();

  const routeId = typeof query.id === 'string' ? query.id : '';
  const { id, username } = user ?? {};
  const identifier = routeId || id || username || '';

  const isSelfProfile = Boolean(
    authUser &&
      user &&
      (authUser.id === user.id ||
        authUser.uid === user.uid ||
        authUser.username === user.username)
  );

  const initialCached =
    getCachedUserPostsSlice<TweetWithUser[]>(identifier, 'posts') ??
    getCachedUserPostsSlice<TweetWithUser[]>(id, 'posts') ??
    getCachedUserPostsSlice<TweetWithUser[]>(username, 'posts');

  const [mergedTweets, setMergedTweets] = useState<TweetWithUser[] | null>(() => {
    if (initialCached === undefined) return null;
    return initialCached.length ? initialCached : null;
  });
  const [ownerLoading, setOwnerLoading] = useState(() => initialCached === undefined);

  const fetchUserPosts = useCallback(
    (silent = false, retryCount = 0) => {
      if (!identifier) return;
      const warm =
        getCachedUserPostsSlice<TweetWithUser[]>(identifier, 'posts') ??
        getCachedUserPostsSlice<TweetWithUser[]>(id, 'posts') ??
        getCachedUserPostsSlice<TweetWithUser[]>(username, 'posts');
      if (!silent && warm === undefined) {
        setOwnerLoading(true);
      }
      fetchUserPostsShared(identifier, 'posts')
        .then((data) => {
          const list = Array.isArray(data) ? data : [];
          cacheUserPostsSlice(identifier, 'posts', list, [id, username]);
          setMergedTweets(list.length ? list : null);
          setOwnerLoading(false);
        })
        .catch(() => {
          if (retryCount < 2) {
            setTimeout(() => fetchUserPosts(silent, retryCount + 1), 500 * (retryCount + 1));
            return;
          }
          if (!silent && warm === undefined) {
            setMergedTweets(null);
            setOwnerLoading(false);
          }
        });
    },
    [identifier, id, username]
  );

  useEffect(() => {
    if (!identifier) return;
    const warm =
      getCachedUserPostsSlice<TweetWithUser[]>(identifier, 'posts') ??
      getCachedUserPostsSlice<TweetWithUser[]>(id, 'posts') ??
      getCachedUserPostsSlice<TweetWithUser[]>(username, 'posts');
    if (warm !== undefined) {
      setMergedTweets(warm.length ? warm : null);
      setOwnerLoading(false);
      fetchUserPosts(true);
    } else {
      fetchUserPosts(false);
    }
  }, [identifier, id, username, fetchUserPosts]);

  useEffect(() => {
    if (!ownerLoading && mergedTweets && mergedTweets.length > 0) {
      restoreFeedScrollPosition(asPath);
    }
  }, [ownerLoading, mergedTweets, asPath]);

  useEffect(() => {
    const handlePostCreated = (e: any) => {
      const created = e.detail?.post;
      if (isSelfProfile && created && !created.parent) {
        setMergedTweets((prev) => {
          const base = prev ?? [];
          const next = [created, ...base.filter((t) => t.id !== created.id)];
          if (identifier) cacheUserPostsSlice(identifier, 'posts', next, [id, username]);
          return next;
        });
      }
      fetchUserPosts(true);
    };

    const handlePostDeleted = (e: any) => {
      const deletedId = e.detail?.tweetId;
      if (deletedId) {
        setMergedTweets((prev) => {
          if (!prev) return null;
          const next = prev.filter((t) => t.id !== deletedId);
          if (identifier) cacheUserPostsSlice(identifier, 'posts', next, [id, username]);
          return next.length ? next : null;
        });
      } else {
        fetchUserPosts(true);
      }
    };

    window.addEventListener('x-campus:post-created', handlePostCreated);
    window.addEventListener('x-campus:post-deleted', handlePostDeleted);
    return () => {
      window.removeEventListener('x-campus:post-created', handlePostCreated);
      window.removeEventListener('x-campus:post-deleted', handlePostDeleted);
    };
  }, [isSelfProfile, identifier, id, username, fetchUserPosts]);

  return (
    <section>
      {isSelfProfile && (
        <div className='border-b border-light-border dark:border-dark-border'>
          <Input />
        </div>
      )}
      {ownerLoading ? (
        <FeedSkeleton count={4} />
      ) : !mergedTweets ? (
        <StatsEmpty
          title={`@${(username || identifier) as string} 还没有发布帖子`}
          description='发布的帖子将会在这里显示。'
        />
      ) : (
        <AnimatePresence mode='popLayout'>
          {mergedTweets.map((tweet, idx) => (
            <Tweet {...tweet} feedIndex={idx} profile={user} key={tweet.id} />
          ))}
        </AnimatePresence>
      )}
    </section>
  );
}

UserTweets.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>
    <ProtectedLayout>
      <UserLayout>
        <UserDataLayout>
          <UserHomeLayout>{page}</UserHomeLayout>
        </UserDataLayout>
      </UserLayout>
    </ProtectedLayout>
  </MainLayout>
);
