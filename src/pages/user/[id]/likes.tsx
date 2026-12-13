import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { AnimatePresence } from 'framer-motion';
import { toast } from 'react-hot-toast';
import { useUser } from '@lib/context/user-context';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { restoreFeedScrollPosition } from '@lib/scroll-restoration';
import { UserLayout, ProtectedLayout } from '@components/layout/common-layout';
import { MainLayout } from '@components/layout/main-layout';
import { SEO } from '@components/common/seo';
import { UserDataLayout } from '@components/layout/user-data-layout';
import { UserHomeLayout } from '@components/layout/user-home-layout';
import { Tweet } from '@components/tweet/tweet';
import { FeedSkeleton } from '@components/ui/skeleton';
import { StatsEmpty } from '@components/tweet/stats-empty';
import { HeroIcon } from '@components/ui/hero-icon';
import type { ReactElement, ReactNode } from 'react';
import type { TweetWithUser } from '@lib/types/tweet';

const userLikesMemoryCache: Record<
  string,
  { items: TweetWithUser[] | null; hidden: boolean }
> = {};

export default function UserLikes(): JSX.Element {
  const { asPath } = useRouter();
  const { user } = useUser();
  const { user: authUser } = useAuth();
  const { isZh } = useI18n();

  const { id, name, username, hideLikes: profileHideLikes } = user ?? {};
  const identifier = id || username || '';

  const isSelf = Boolean(
    authUser &&
      user &&
      (authUser.id === user.id || authUser.uid === user.uid || authUser.username === user.username)
  );

  const cachedEntry = identifier ? userLikesMemoryCache[identifier] : undefined;

  const [data, setData] = useState<TweetWithUser[] | null>(
    () => (cachedEntry !== undefined ? cachedEntry.items : null)
  );
  const [loading, setLoading] = useState(() => cachedEntry === undefined);
  const [isHiddenFromOthers, setIsHiddenFromOthers] = useState<boolean>(Boolean(profileHideLikes));
  const [hiddenByOwner, setHiddenByOwner] = useState(() => Boolean(cachedEntry?.hidden));
  const [togglingPrivacy, setTogglingPrivacy] = useState(false);

  useEffect(() => {
    setIsHiddenFromOthers(Boolean(profileHideLikes));
  }, [profileHideLikes]);

  const fetchLikes = useCallback(
    (silent = false, retryCount = 0) => {
      if (!identifier) return;
      if (!silent && userLikesMemoryCache[identifier] === undefined) setLoading(true);
      fetch(`/api/users/${encodeURIComponent(identifier)}/posts?type=likes`, {
        credentials: 'include'
      })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((payload) => {
          if (payload && !Array.isArray(payload) && payload.hidden) {
            const entry = { items: null, hidden: true };
            userLikesMemoryCache[identifier] = entry;
            if (id) userLikesMemoryCache[id] = entry;
            if (username) userLikesMemoryCache[username] = entry;
            setHiddenByOwner(true);
            setData(null);
          } else {
            const list = Array.isArray(payload) ? payload : [];
            const next = list.length ? list : null;
            const entry = { items: next, hidden: false };
            userLikesMemoryCache[identifier] = entry;
            if (id) userLikesMemoryCache[id] = entry;
            if (username) userLikesMemoryCache[username] = entry;
            setHiddenByOwner(false);
            setData(next);
          }
          setLoading(false);
        })
        .catch(() => {
          if (retryCount < 2) {
            setTimeout(() => fetchLikes(silent, retryCount + 1), 600 * (retryCount + 1));
            return;
          }
          if (!silent && userLikesMemoryCache[identifier] === undefined) {
            setData(null);
            setLoading(false);
          }
        });
    },
    [identifier, id, username]
  );

  useEffect(() => {
    if (!identifier) return;
    const cached = userLikesMemoryCache[identifier];
    if (cached !== undefined) {
      setData(cached.items);
      setHiddenByOwner(cached.hidden);
      setLoading(false);
      fetchLikes(true);
    } else {
      fetchLikes(false);
    }
  }, [identifier, fetchLikes]);

  useEffect(() => {
    if (!loading && data && data.length > 0) {
      restoreFeedScrollPosition(asPath);
    }
  }, [loading, data, asPath]);

  useEffect(() => {
    const handleInteractionChanged = (e: any) => {
      const detail = e.detail;
      if (detail?.type === 'LIKE') {
        if (isSelf && detail.active === false && detail.tweetId) {
          setData((prev) => {
            if (!prev) return null;
            const next = prev.filter((t) => t.id !== detail.tweetId);
            const updated = next.length ? next : null;
            if (identifier) {
              userLikesMemoryCache[identifier] = { items: updated, hidden: false };
            }
            return updated;
          });
        }
        fetchLikes(true);
      }
    };
    const handlePostDeleted = (e: any) => {
      const deletedId = e.detail?.tweetId;
      if (deletedId) {
        setData((prev) => {
          if (!prev) return null;
          const next = prev.filter((t) => t.id !== deletedId);
          const updated = next.length ? next : null;
          if (identifier) {
            userLikesMemoryCache[identifier] = { items: updated, hidden: false };
          }
          return updated;
        });
      }
    };
    window.addEventListener('x-campus:interaction-changed', handleInteractionChanged);
    window.addEventListener('x-campus:post-deleted', handlePostDeleted);
    return () => {
      window.removeEventListener('x-campus:interaction-changed', handleInteractionChanged);
      window.removeEventListener('x-campus:post-deleted', handlePostDeleted);
    };
  }, [isSelf, identifier, fetchLikes]);

  const toggleHideLikes = async (): Promise<void> => {
    if (togglingPrivacy) return;
    const nextVal = !isHiddenFromOthers;
    setTogglingPrivacy(true);
    setIsHiddenFromOthers(nextVal);
    try {
      const res = await fetch('/api/users/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ hideLikes: nextVal })
      });
      if (!res.ok) throw new Error('Update failed');
      window.dispatchEvent(new CustomEvent('x-campus:profile-updated'));
      toast.success(
        nextVal
          ? isZh
            ? '已隐藏喜欢列表（仅自己可见）'
            : 'Likes are now hidden from others'
          : isZh
          ? '已公开喜欢列表'
          : 'Likes are now public on your profile'
      );
    } catch {
      setIsHiddenFromOthers(!nextVal);
      toast.error(isZh ? '设置更新失败' : 'Failed to update setting');
    } finally {
      setTogglingPrivacy(false);
    }
  };

  return (
    <section>
      <SEO
        title={`Posts liked by ${name as string} (@${
          username as string
        }) / JW`}
      />
      {isSelf && (
        <div className='flex items-center justify-between gap-3 border-b border-light-border dark:border-dark-border bg-main-accent/5 px-4 py-2.5'>
          <div className='flex items-center gap-2 text-xs md:text-sm text-light-secondary dark:text-dark-secondary'>
            <HeroIcon
              iconName={isHiddenFromOthers ? 'LockClosedIcon' : 'GlobeAltIcon'}
              className='h-4 w-4 text-main-accent shrink-0'
            />
            <span>
              {isHiddenFromOthers
                ? isZh
                  ? '您的「喜欢」列表当前已隐藏，仅您自己可见'
                  : 'Your Likes are currently private (only visible to you)'
                : isZh
                ? '您的「喜欢」列表当前在主页公开显示'
                : 'Your Likes are currently public on your profile'}
            </span>
          </div>
          <button
            type='button'
            disabled={togglingPrivacy}
            onClick={toggleHideLikes}
            className='shrink-0 rounded-full border border-light-line-reply dark:border-dark-border px-3 py-1 text-xs font-bold text-light-primary dark:text-dark-primary hover:bg-light-primary/10 dark:hover:bg-dark-primary/10 transition'
          >
            {isHiddenFromOthers
              ? isZh
                ? '设为公开'
                : 'Make Public'
              : isZh
              ? '隐藏喜欢'
              : 'Hide Likes'}
          </button>
        </div>
      )}
      {loading ? (
        <FeedSkeleton count={4} />
      ) : hiddenByOwner ? (
        <StatsEmpty
          title={
            isZh
              ? `@${username as string} 已隐藏喜欢列表`
              : `@${username as string}'s Likes are private`
          }
          description={
            isZh
              ? '该用户开启了隐私保护，喜欢的帖子仅本人可见。'
              : 'This user has chosen to keep their liked posts private.'
          }
        />
      ) : !data ? (
        <StatsEmpty
          title={
            isZh
              ? `@${username as string} 还没有喜欢的帖子`
              : `@${username as string} hasn't liked any posts`
          }
          description={
            isZh
              ? '点击帖子下方的爱心点赞后，喜欢的帖子会显示在这里。'
              : 'When they do, those posts will show up here.'
          }
        />
      ) : (
        <AnimatePresence mode='popLayout'>
          {data.map((tweet, idx) => (
            <Tweet {...tweet} feedIndex={idx} key={tweet.id} />
          ))}
        </AnimatePresence>
      )}
    </section>
  );
}

UserLikes.getLayout = (page: ReactElement): ReactNode => (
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
