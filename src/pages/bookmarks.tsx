import { useState, useEffect } from 'react';
import { AnimatePresence } from 'framer-motion';
import { toast } from 'react-hot-toast';
import { useAuth } from '@lib/context/auth-context';
import { useModal } from '@lib/hooks/useModal';
import { HomeLayout, ProtectedLayout } from '@components/layout/common-layout';
import { MainLayout } from '@components/layout/main-layout';
import { SEO } from '@components/common/seo';
import { MainHeader } from '@components/home/main-header';
import { MainContainer } from '@components/home/main-container';
import { Modal } from '@components/modal/modal';
import { ActionModal } from '@components/modal/action-modal';
import { Tweet } from '@components/tweet/tweet';
import { StatsEmpty } from '@components/tweet/stats-empty';
import { Button } from '@components/ui/button';
import { ToolTip } from '@components/ui/tooltip';
import { HeroIcon } from '@components/ui/hero-icon';
import { FeedSkeleton } from '@components/ui/skeleton';
import { restoreFeedScrollPosition } from '@lib/scroll-restoration';
import type { ReactElement, ReactNode } from 'react';
import type { TweetWithUser } from '@lib/types/tweet';

const bookmarksMemoryCache: Record<string, TweetWithUser[] | null> = {};

export default function Bookmarks(): JSX.Element {
  const { user } = useAuth();
  const cacheKey = user?.uid || user?.id || 'anon';

  const { open, openModal, closeModal } = useModal();

  const [tweetData, setTweetData] = useState<TweetWithUser[] | null>(
    () => bookmarksMemoryCache[cacheKey] ?? null
  );
  const [tweetLoading, setTweetLoading] = useState(() => bookmarksMemoryCache[cacheKey] === undefined);

  useEffect(() => {
    let cancelled = false;
    if (bookmarksMemoryCache[cacheKey] === undefined) {
      setTweetLoading(true);
    }
    fetch('/api/bookmarks', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (!cancelled) {
          const list = Array.isArray(data) ? data : [];
          const next = list.length ? list : null;
          bookmarksMemoryCache[cacheKey] = next;
          setTweetData(next);
          setTweetLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled && bookmarksMemoryCache[cacheKey] === undefined) {
          setTweetData(null);
          setTweetLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey]);

  useEffect(() => {
    if (!tweetLoading && tweetData && tweetData.length > 0) {
      restoreFeedScrollPosition('/bookmarks');
    }
  }, [tweetLoading, tweetData]);

  useEffect(() => {
    const handleInteractionChanged = (e: any) => {
      const detail = e.detail;
      if (detail?.type === 'BOOKMARK' && detail.active === false && detail.tweetId) {
        setTweetData((prev) => {
          if (!prev) return null;
          const next = prev.filter((t) => t.id !== detail.tweetId);
          return next.length ? next : null;
        });
      }
    };
    const handlePostDeleted = (e: any) => {
      const deletedId = e.detail?.tweetId;
      if (deletedId) {
        setTweetData((prev) => {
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
  }, []);

  const handleClear = async (): Promise<void> => {
    if (tweetData?.length) {
      await Promise.all(
        tweetData.map((t) =>
          fetch('/api/bookmarks', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tweetId: t.id })
          }).catch(() => {})
        )
      );
    }
    setTweetData(null);
    closeModal();
    toast.success('Successfully cleared all bookmarks');
  };

  return (
    <MainContainer>
      <SEO title='Bookmarks / JW' />
      <Modal
        modalClassName='max-w-xs bg-main-background w-full p-8 rounded-2xl'
        open={open}
        closeModal={closeModal}
      >
        <ActionModal
          title='Clear all Bookmarks?'
          description='This can’t be undone and you’ll remove all Posts you’ve added to your Bookmarks.'
          mainBtnClassName='bg-accent-red hover:bg-accent-red/90 active:bg-accent-red/75 accent-tab 
                            focus-visible:bg-accent-red/90'
          mainBtnLabel='Clear'
          action={handleClear}
          closeModal={closeModal}
        />
      </Modal>
      <MainHeader className='flex items-center justify-between'>
        <div className='-mb-1 flex flex-col'>
          <h2 className='-mt-1 text-xl font-bold'>Bookmarks</h2>
          <p className='text-xs text-light-secondary dark:text-dark-secondary'>
            @{user?.username}
          </p>
        </div>
        <Button
          className='dark-bg-tab group relative p-2 hover:bg-light-primary/10
                     active:bg-light-primary/20 dark:hover:bg-dark-primary/10 
                     dark:active:bg-dark-primary/20'
          onClick={openModal}
        >
          <HeroIcon className='h-5 w-5' iconName='ArchiveBoxXMarkIcon' />
          <ToolTip
            className='!-translate-x-20 translate-y-3 md:-translate-x-1/2'
            tip='Clear bookmarks'
          />
        </Button>
      </MainHeader>
      <section className='mt-0.5'>
        {tweetLoading ? (
          <FeedSkeleton count={4} />
        ) : !tweetData ? (
          <StatsEmpty
            title='Save Posts for later'
            description='Don’t let the good ones fly away! Bookmark Posts to easily find them again in the future.'
            imageData={{ src: '/assets/no-bookmarks.png', alt: 'No bookmarks' }}
          />
        ) : (
          <AnimatePresence mode='popLayout'>
            {tweetData.map((tweet, idx) => (
              <Tweet {...tweet} feedIndex={idx} key={tweet.id} />
            ))}
          </AnimatePresence>
        )}
      </section>
    </MainContainer>
  );
}

Bookmarks.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>
    <ProtectedLayout>
      <HomeLayout>{page}</HomeLayout>
    </ProtectedLayout>
  </MainLayout>
);
