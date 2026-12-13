import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { AnimatePresence } from 'framer-motion';
import { useUser } from '@lib/context/user-context';
import { useAuth } from '@lib/context/auth-context';
import { restoreFeedScrollPosition } from '@lib/scroll-restoration';
import { UserLayout, ProtectedLayout } from '@components/layout/common-layout';
import { MainLayout } from '@components/layout/main-layout';
import { SEO } from '@components/common/seo';
import { UserDataLayout } from '@components/layout/user-data-layout';
import { UserHomeLayout } from '@components/layout/user-home-layout';
import { Tweet } from '@components/tweet/tweet';
import { FeedSkeleton } from '@components/ui/skeleton';
import { StatsEmpty } from '@components/tweet/stats-empty';
import type { ReactElement, ReactNode } from 'react';
import type { TweetWithUser } from '@lib/types/tweet';

const userMediaMemoryCache: Record<string, TweetWithUser[] | null> = {};

export default function UserMedia(): JSX.Element {
  const { asPath } = useRouter();
  const { user } = useUser();
  const { user: authUser } = useAuth();

  const { id, name, username } = user ?? {};
  const identifier = id || username || '';

  const [sortedTweets, setSortedTweets] = useState<TweetWithUser[] | null>(
    () =>
      identifier && userMediaMemoryCache[identifier] !== undefined
        ? userMediaMemoryCache[identifier]
        : null
  );
  const [loading, setLoading] = useState(
    () => !(identifier && userMediaMemoryCache[identifier] !== undefined)
  );

  const fetchMediaPosts = useCallback(
    (silent = false, retryCount = 0) => {
      if (!identifier) return;
      if (!silent && userMediaMemoryCache[identifier] === undefined) setLoading(true);
      fetch(`/api/users/${encodeURIComponent(identifier)}/posts?type=media`, {
        credentials: 'include'
      })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((list) => {
          const arr = Array.isArray(list) ? list : [];
          const next = arr.length ? arr : null;
          userMediaMemoryCache[identifier] = next;
          if (id) userMediaMemoryCache[id] = next;
          if (username) userMediaMemoryCache[username] = next;
          setSortedTweets(next);
          setLoading(false);
        })
        .catch(() => {
          if (retryCount < 2) {
            setTimeout(() => fetchMediaPosts(silent, retryCount + 1), 600 * (retryCount + 1));
            return;
          }
          if (!silent && userMediaMemoryCache[identifier] === undefined) {
            setSortedTweets(null);
            setLoading(false);
          }
        });
    },
    [identifier, id, username]
  );

  useEffect(() => {
    if (!identifier) return;
    if (userMediaMemoryCache[identifier] !== undefined) {
      setSortedTweets(userMediaMemoryCache[identifier]);
      setLoading(false);
      fetchMediaPosts(true);
    } else {
      fetchMediaPosts(false);
    }
  }, [identifier, fetchMediaPosts]);

  useEffect(() => {
    if (!loading && sortedTweets && sortedTweets.length > 0) {
      restoreFeedScrollPosition(asPath);
    }
  }, [loading, sortedTweets, asPath]);

  useEffect(() => {
    const isSelfProfile = Boolean(
      authUser &&
        user &&
        (authUser.id === user.id || authUser.uid === user.uid || authUser.username === user.username)
    );

    const handlePostCreated = (e: any) => {
      const created = e.detail?.post;
      if (isSelfProfile && created && Array.isArray(created.images) && created.images.length > 0) {
        setSortedTweets((prev) => {
          const base = prev ?? [];
          const updated = [created, ...base.filter((t) => t.id !== created.id)];
          if (identifier) userMediaMemoryCache[identifier] = updated;
          return updated;
        });
      }
      fetchMediaPosts(true);
    };

    const handlePostDeleted = (e: any) => {
      const deletedId = e.detail?.tweetId;
      if (deletedId) {
        setSortedTweets((prev) => {
          if (!prev) return null;
          const next = prev.filter((t) => t.id !== deletedId);
          const updated = next.length ? next : null;
          if (identifier) userMediaMemoryCache[identifier] = updated;
          return updated;
        });
      } else {
        fetchMediaPosts(true);
      }
    };

    window.addEventListener('x-campus:post-created', handlePostCreated);
    window.addEventListener('x-campus:post-deleted', handlePostDeleted);
    return () => {
      window.removeEventListener('x-campus:post-created', handlePostCreated);
      window.removeEventListener('x-campus:post-deleted', handlePostDeleted);
    };
  }, [authUser, user, identifier, fetchMediaPosts]);

  return (
    <section>
      <SEO
        title={`Media Posts by ${name as string} (@${
          username as string
        }) / JW`}
      />
      {loading ? (
        <FeedSkeleton count={3} showMedia />
      ) : !sortedTweets ? (
        <StatsEmpty
          title={`@${username as string} 还没有发布图片或视频`}
          description='发布的图片或视频动态将会在这里显示。'
          imageData={{ src: '/assets/no-media.png', alt: 'No media' }}
        />
      ) : (
        <AnimatePresence mode='popLayout'>
          {sortedTweets.map((tweet, idx) => (
            <Tweet {...tweet} feedIndex={idx} profile={user} key={tweet.id} />
          ))}
        </AnimatePresence>
      )}
    </section>
  );
}

UserMedia.getLayout = (page: ReactElement): ReactNode => (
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
