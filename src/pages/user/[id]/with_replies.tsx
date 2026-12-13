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

const userWithRepliesMemoryCache: Record<string, TweetWithUser[] | null> = {};

export default function UserWithReplies(): JSX.Element {
  const { asPath } = useRouter();
  const { user } = useUser();
  const { user: authUser } = useAuth();

  const { id, name, username } = user ?? {};
  const identifier = id || username || '';

  const [data, setData] = useState<TweetWithUser[] | null>(
    () =>
      identifier && userWithRepliesMemoryCache[identifier] !== undefined
        ? userWithRepliesMemoryCache[identifier]
        : null
  );
  const [loading, setLoading] = useState(
    () => !(identifier && userWithRepliesMemoryCache[identifier] !== undefined)
  );

  const fetchWithReplies = useCallback(
    (silent = false, retryCount = 0) => {
      if (!identifier) return;
      if (!silent && userWithRepliesMemoryCache[identifier] === undefined) setLoading(true);
      fetch(`/api/users/${encodeURIComponent(identifier)}/posts?type=with_replies`, {
        credentials: 'include'
      })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((list) => {
          const arr = Array.isArray(list) ? list : [];
          const next = arr.length ? arr : null;
          userWithRepliesMemoryCache[identifier] = next;
          if (id) userWithRepliesMemoryCache[id] = next;
          if (username) userWithRepliesMemoryCache[username] = next;
          setData(next);
          setLoading(false);
        })
        .catch(() => {
          if (retryCount < 2) {
            setTimeout(() => fetchWithReplies(silent, retryCount + 1), 600 * (retryCount + 1));
            return;
          }
          if (!silent && userWithRepliesMemoryCache[identifier] === undefined) {
            setData(null);
            setLoading(false);
          }
        });
    },
    [identifier, id, username]
  );

  useEffect(() => {
    if (!identifier) return;
    if (userWithRepliesMemoryCache[identifier] !== undefined) {
      setData(userWithRepliesMemoryCache[identifier]);
      setLoading(false);
      fetchWithReplies(true);
    } else {
      fetchWithReplies(false);
    }
  }, [identifier, fetchWithReplies]);

  useEffect(() => {
    if (!loading && data && data.length > 0) {
      restoreFeedScrollPosition(asPath);
    }
  }, [loading, data, asPath]);

  useEffect(() => {
    const isSelfProfile = Boolean(
      authUser &&
        user &&
        (authUser.id === user.id || authUser.uid === user.uid || authUser.username === user.username)
    );

    const handlePostCreated = (e: any) => {
      const created = e.detail?.post;
      if (isSelfProfile && created) {
        setData((prev) => {
          const base = prev ?? [];
          const updated = [created, ...base.filter((t) => t.id !== created.id)];
          if (identifier) userWithRepliesMemoryCache[identifier] = updated;
          return updated;
        });
      }
      fetchWithReplies(true);
    };

    const handlePostDeleted = (e: any) => {
      const deletedId = e.detail?.tweetId;
      if (deletedId) {
        setData((prev) => {
          if (!prev) return null;
          const next = prev.filter((t) => t.id !== deletedId);
          const updated = next.length ? next : null;
          if (identifier) userWithRepliesMemoryCache[identifier] = updated;
          return updated;
        });
      } else {
        fetchWithReplies(true);
      }
    };

    window.addEventListener('x-campus:post-created', handlePostCreated);
    window.addEventListener('x-campus:post-deleted', handlePostDeleted);
    return () => {
      window.removeEventListener('x-campus:post-created', handlePostCreated);
      window.removeEventListener('x-campus:post-deleted', handlePostDeleted);
    };
  }, [authUser, user, identifier, fetchWithReplies]);

  return (
    <section>
      <SEO
        title={`Posts & replies by ${name as string} (@${
          username as string
        }) / JW`}
      />
      {loading ? (
        <FeedSkeleton count={4} />
      ) : !data ? (
        <StatsEmpty
          title={`@${username as string} 还没有发布帖子或回复`}
          description='发布的帖子与评论回复将会在这里显示。'
        />
      ) : (
        <AnimatePresence mode='popLayout'>
          {data.map((tweet, idx) => (
            <Tweet {...tweet} feedIndex={idx} profile={user} key={tweet.id} />
          ))}
        </AnimatePresence>
      )}
    </section>
  );
}

UserWithReplies.getLayout = (page: ReactElement): ReactNode => (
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
