import { useState, useEffect, useCallback } from 'react';
import { AnimatePresence } from 'framer-motion';
import { toast } from 'react-hot-toast';
import { useUser } from '@lib/context/user-context';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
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

export default function UserBookmarks(): JSX.Element {
  const { user } = useUser();
  const { user: authUser } = useAuth();
  const { isZh } = useI18n();

  const { id, name, username, hideBookmarks: profileHideBookmarks } = user ?? {};

  const isSelf = Boolean(
    authUser && user && (authUser.id === user.id || authUser.uid === user.uid || authUser.username === user.username)
  );

  const [data, setData] = useState<TweetWithUser[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [isHiddenFromOthers, setIsHiddenFromOthers] = useState<boolean>(Boolean(profileHideBookmarks));
  const [hiddenByOwner, setHiddenByOwner] = useState(false);
  const [togglingPrivacy, setTogglingPrivacy] = useState(false);

  useEffect(() => {
    setIsHiddenFromOthers(Boolean(profileHideBookmarks));
  }, [profileHideBookmarks]);

  const fetchBookmarks = useCallback((silent = false) => {
    const identifier = id || username;
    if (!identifier) return;
    if (!silent) setLoading(true);
    fetch(`/api/users/${encodeURIComponent(identifier)}/posts?type=bookmarks`, {
      credentials: 'include'
    })
      .then((res) => (res.ok ? res.json() : []))
      .then((payload) => {
        if (payload && !Array.isArray(payload) && payload.hidden) {
          setHiddenByOwner(true);
          setData(null);
        } else {
          setHiddenByOwner(false);
          const list = Array.isArray(payload) ? payload : [];
          setData(list.length ? list : null);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!silent) {
          setData(null);
          setLoading(false);
        }
      });
  }, [id, username]);

  useEffect(() => {
    fetchBookmarks(false);
  }, [fetchBookmarks]);

  useEffect(() => {
    const handleInteractionChanged = (e: any) => {
      const detail = e.detail;
      if (detail?.type === 'BOOKMARK') {
        if (isSelf && detail.active === false && detail.tweetId) {
          setData((prev) => {
            if (!prev) return null;
            const next = prev.filter((t) => t.id !== detail.tweetId);
            return next.length ? next : null;
          });
        }
        fetchBookmarks(true);
      }
    };
    const handlePostDeleted = (e: any) => {
      const deletedId = e.detail?.tweetId;
      if (deletedId) {
        setData((prev) => {
          if (!prev) return null;
          const next = prev.filter((t) => t.id !== deletedId);
          return next.length ? next : null;
        });
      }
    };
    window.addEventListener('x-campus:interaction-changed', handleInteractionChanged);
    window.addEventListener('x-campus:post-deleted', handlePostDeleted);
    return () => {
      window.removeEventListener('x-campus:interaction-changed', handleInteractionChanged);
      window.removeEventListener('x-campus:post-deleted', handlePostDeleted);
    };
  }, [isSelf, fetchBookmarks]);

  const toggleHideBookmarks = async (): Promise<void> => {
    if (togglingPrivacy) return;
    const nextVal = !isHiddenFromOthers;
    setTogglingPrivacy(true);
    setIsHiddenFromOthers(nextVal);
    try {
      const res = await fetch('/api/users/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ hideBookmarks: nextVal })
      });
      if (!res.ok) throw new Error('Update failed');
      window.dispatchEvent(new CustomEvent('x-campus:profile-updated'));
      toast.success(
        nextVal
          ? isZh
            ? '已隐藏收藏列表（仅自己可见）'
            : 'Bookmarks are now hidden from others'
          : isZh
          ? '已公开收藏列表'
          : 'Bookmarks are now public on your profile'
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
        title={`Bookmarks by ${name as string} (@${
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
                  ? '您的「收藏」列表当前已隐藏，仅您自己可见'
                  : 'Your Bookmarks are currently private (only visible to you)'
                : isZh
                ? '您的「收藏」列表当前在主页公开显示'
                : 'Your Bookmarks are currently public on your profile'}
            </span>
          </div>
          <button
            type='button'
            disabled={togglingPrivacy}
            onClick={toggleHideBookmarks}
            className='shrink-0 rounded-full border border-light-line-reply dark:border-dark-border px-3 py-1 text-xs font-bold text-light-primary dark:text-dark-primary hover:bg-light-primary/10 dark:hover:bg-dark-primary/10 transition'
          >
            {isHiddenFromOthers
              ? isZh
                ? '设为公开'
                : 'Make Public'
              : isZh
              ? '隐藏收藏'
              : 'Hide Bookmarks'}
          </button>
        </div>
      )}
      {loading ? (
        <FeedSkeleton count={4} />
      ) : hiddenByOwner ? (
        <StatsEmpty
          title={
            isZh
              ? `@${username as string} 已隐藏收藏列表`
              : `@${username as string}'s Bookmarks are private`
          }
          description={
            isZh
              ? '该用户开启了隐私保护，收藏的帖子仅本人可见。'
              : 'This user has chosen to keep their bookmarked posts private.'
          }
        />
      ) : !data ? (
        <StatsEmpty
          title={
            isZh
              ? `@${username as string} 还没有收藏的帖子`
              : `@${username as string} hasn't bookmarked any posts`
          }
          description={
            isZh
              ? '点击帖子下方的书签图标收藏后，收藏的帖子会显示在这里。'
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

UserBookmarks.getLayout = (page: ReactElement): ReactNode => (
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

