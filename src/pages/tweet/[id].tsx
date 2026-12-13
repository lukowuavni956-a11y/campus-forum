import { useRef, useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { AnimatePresence, motion } from 'framer-motion';
import { isPlural } from '@lib/utils';
import {
  getSeededTweetDetail,
  getSeededTweetReplies,
  setSeededTweetReplies,
  fetchTweetDetailShared,
  fetchTweetRepliesShared
} from '@lib/navigation-cache';
import {
  lockScrollCapture,
  navigateBackSmart,
  getFeedScrollSnapshot,
  restoreFeedScrollPosition
} from '@lib/scroll-restoration';
import { HomeLayout } from '@components/layout/common-layout';
import { MainLayout } from '@components/layout/main-layout';
import { MainContainer } from '@components/home/main-container';
import { MainHeader } from '@components/home/main-header';
import { Tweet } from '@components/tweet/tweet';
import { ViewTweet } from '@components/view/view-tweet';
import { SEO } from '@components/common/seo';
import { HeroIcon } from '@components/ui/hero-icon';
import { TweetDetailSkeleton, ReplyListSkeleton } from '@components/ui/skeleton';
import { Error } from '@components/ui/error';
import { ViewParentTweet } from '@components/view/view-parent-tweet';
import { extractMentionedHandles } from '@lib/mentions';
import { isYhfBotHidden } from '@lib/ai-bots';
import { triggerAiQuotaRefresh } from '@lib/hooks/useAiQuotaRealtime';
import type { ReactElement, ReactNode } from 'react';
import type { TweetWithUser } from '@lib/types/tweet';

function textMentionsJw(text: string | null | undefined): boolean {
  if (!text) return false;
  const handles = extractMentionedHandles(text);
  return handles.includes('jw') || handles.includes('10000002');
}

function countTotalAiReplies(list: TweetWithUser[]): number {
  let count = 0;
  const yhfHidden = isYhfBotHidden();
  const isAiUser = (u: any) => {
    const uid = String(u?.id || u?.uid || '');
    const handle = String(u?.username || u?.account || '').toLowerCase();
    if (uid === '10000002' || handle === 'jw') return true;
    if (!yhfHidden && (uid === '10000003' || handle === 'yhf')) return true;
    return false;
  };
  for (const r of list) {
    const u = (r.user || (r as any).author) as any;
    if (isAiUser(u)) {
      count++;
    }
    if (Array.isArray(r.subReplies)) {
      for (const s of r.subReplies) {
        const su = (s.user || (s as any).author) as any;
        if (isAiUser(su)) {
          count++;
        }
      }
    }
  }
  return count;
}

export default function TweetId(): JSX.Element {
  const router = useRouter();
  const {
    query: { id }
  } = router;

  const tweetIdStr = typeof id === 'string' ? id : '';
  const initialSeed = tweetIdStr ? getSeededTweetDetail(tweetIdStr) : null;
  const initialCachedReplies = tweetIdStr ? getSeededTweetReplies(tweetIdStr) : undefined;

  const [tweetData, setTweetData] = useState<TweetWithUser | null>(() => initialSeed);
  const [tweetLoading, setTweetLoading] = useState(() => !initialSeed);
  const [repliesData, setRepliesData] = useState<TweetWithUser[]>(
    () => initialCachedReplies || []
  );
  const [repliesLoading, setRepliesLoading] = useState(() => !initialCachedReplies);
  const [jwThinkingUntil, setJwThinkingUntil] = useState<number>(0);
  const baselineJwCountRef = useRef<number>(0);

  const viewTweetRef = useRef<HTMLElement>(null);

  const handleBack = useCallback(() => {
    navigateBackSmart(router, '/home');
  }, [router]);

  useEffect(() => {
    if (!id || typeof id !== 'string') return;
    const routeKey = `/tweet/${id}`;
    const snap = getFeedScrollSnapshot(routeKey);
    if (typeof window !== 'undefined') {
      if (snap) {
        restoreFeedScrollPosition(routeKey);
      } else {
        lockScrollCapture(500);
        window.scrollTo(0, 0);
      }
    }
    let cancelled = false;
    const seeded = getSeededTweetDetail(id);
    if (seeded) {
      setTweetData(seeded);
      setTweetLoading(false);
    } else {
      setTweetLoading(true);
    }

    const cachedReplies = getSeededTweetReplies(id);
    if (cachedReplies) {
      setRepliesData(cachedReplies);
      setRepliesLoading(false);
    } else {
      setRepliesLoading(true);
    }

    fetchTweetDetailShared(id)
      .then((valid) => {
        if (!cancelled) {
          if (valid) {
            setTweetData(valid);
          } else if (!seeded) {
            setTweetData(null);
          }
          setTweetLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          if (!seeded) setTweetData(null);
          setTweetLoading(false);
        }
      });

    fetchTweetRepliesShared(id)
      .then((list) => {
        if (!cancelled) {
          setRepliesData(list);
          setRepliesLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          if (!cachedReplies) setRepliesData([]);
          setRepliesLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    if (!id || typeof id !== 'string' || tweetLoading || repliesLoading) return;
    const routeKey = `/tweet/${id}`;
    if (getFeedScrollSnapshot(routeKey)) {
      restoreFeedScrollPosition(routeKey);
    }
  }, [id, tweetLoading, repliesLoading]);

  // 监听评论发布与删除事件（含一级评论与二次/多次楼中楼回复），提交后立即在本地显示，无需手动刷新页面
  useEffect(() => {
    if (!id || typeof id !== 'string') return;

    const handlePostCreated = (e: any) => {
      const createdPost = e.detail?.post;
      const targetParentId = e.detail?.parentId || createdPost?.parent?.id;
      if (!createdPost || !createdPost.id || !targetParentId) return;

      const mentionedJw = Boolean(e.detail?.jwTriggered || textMentionsJw(createdPost.text));
      if (mentionedJw) {
        setRepliesData((curr) => {
          baselineJwCountRef.current = countTotalAiReplies(curr);
          return curr;
        });
        setJwThinkingUntil(Date.now() + 45000);
      }

      if (targetParentId === id) {
        setRepliesData((prev) => [
          { ...createdPost, subReplies: createdPost.subReplies || [] },
          ...prev.filter((r) => r.id !== createdPost.id)
        ]);
        setTweetData((prev) => {
          if (!prev) return prev;
          const nextReplies = (prev.userReplies ?? prev.stats?.replies ?? 0) + 1;
          return {
            ...prev,
            userReplies: nextReplies,
            stats: prev.stats ? { ...prev.stats, replies: nextReplies } : undefined
          };
        });
        return;
      }

      // 检查是否属于某条一级评论下的二次/多次回复
      setRepliesData((prev) => {
        let matched = false;
        const nextList = prev.map((r) => {
          const currentSubs = Array.isArray(r.subReplies) ? r.subReplies : [];
          const isDirectChild = r.id === targetParentId;
          const isNestedChild = currentSubs.some((s) => s.id === targetParentId);
          if (!isDirectChild && !isNestedChild) return r;

          matched = true;
          if (currentSubs.some((s) => s.id === createdPost.id)) return r;
          const nextSubReplies = [...currentSubs, createdPost];
          const nextReplyCount = (r.userReplies ?? r.stats?.replies ?? 0) + 1;
          return {
            ...r,
            subReplies: nextSubReplies,
            userReplies: nextReplyCount,
            stats: r.stats ? { ...r.stats, replies: nextReplyCount } : undefined
          };
        });

        if (matched) {
          setTweetData((curr) => {
            if (!curr) return curr;
            const nextReplies = (curr.userReplies ?? curr.stats?.replies ?? 0) + 1;
            return {
              ...curr,
              userReplies: nextReplies,
              stats: curr.stats ? { ...curr.stats, replies: nextReplies } : undefined
            };
          });
        }

        return matched ? nextList : prev;
      });
    };

    const handlePostDeleted = (e: any) => {
      const deletedId = e.detail?.tweetId;
      if (!deletedId) return;
      setRepliesData((prev) => {
        const directTarget = prev.find((r) => r.id === deletedId);
        if (directTarget) {
          const removedCount = 1 + (Array.isArray(directTarget.subReplies) ? directTarget.subReplies.length : 0);
          setTweetData((curr) => {
            if (!curr) return curr;
            const nextReplies = Math.max(
              0,
              (curr.userReplies ?? curr.stats?.replies ?? removedCount) - removedCount
            );
            return {
              ...curr,
              userReplies: nextReplies,
              stats: curr.stats ? { ...curr.stats, replies: nextReplies } : undefined
            };
          });
          return prev.filter((r) => r.id !== deletedId);
        }

        // 检查是否删除了某条二次回复
        let subRemoved = false;
        const nextList = prev.map((r) => {
          const currentSubs = Array.isArray(r.subReplies) ? r.subReplies : [];
          if (!currentSubs.some((s) => s.id === deletedId)) return r;
          subRemoved = true;
          const nextSubReplies = currentSubs.filter((s) => s.id === deletedId);
          const nextReplyCount = Math.max(0, (r.userReplies ?? r.stats?.replies ?? 1) - 1);
          return {
            ...r,
            subReplies: nextSubReplies,
            userReplies: nextReplyCount,
            stats: r.stats ? { ...r.stats, replies: nextReplyCount } : undefined
          };
        });

        if (subRemoved) {
          setTweetData((curr) => {
            if (!curr) return curr;
            const nextReplies = Math.max(0, (curr.userReplies ?? curr.stats?.replies ?? 1) - 1);
            return {
              ...curr,
              userReplies: nextReplies,
              stats: curr.stats ? { ...curr.stats, replies: nextReplies } : undefined
            };
          });
          return nextList;
        }

        return prev;
      });
    };

    window.addEventListener('x-campus:post-created', handlePostCreated);
    window.addEventListener('x-campus:post-deleted', handlePostDeleted);
    return () => {
      window.removeEventListener('x-campus:post-created', handlePostCreated);
      window.removeEventListener('x-campus:post-deleted', handlePostDeleted);
    };
  }, [id]);

  useEffect(() => {
    if (id && typeof id === 'string' && !repliesLoading) {
      setSeededTweetReplies(id, repliesData);
    }
  }, [id, repliesData, repliesLoading]);

  // 若主帖本身刚刚 @jw 且尚无 AI 回复，自动激活实时轮询等待回复
  useEffect(() => {
    if (!tweetData || repliesLoading) return;
    const postAgeMs = Date.now() - Number(tweetData.createdAt || 0);
    const hasJw = textMentionsJw(tweetData.text);
    if (
      postAgeMs >= 0 &&
      postAgeMs < 40000 &&
      hasJw &&
      countTotalAiReplies(repliesData) === 0
    ) {
      baselineJwCountRef.current = 0;
      setJwThinkingUntil((prev) => (prev > Date.now() ? prev : Date.now() + 40000));
    }
  }, [tweetData, repliesData, repliesLoading]);

  // 当检测到召唤了 @jw 时，每 2.2s 轻量轮询评论列表，生成完毕立即无感弹出
  useEffect(() => {
    if (!id || typeof id !== 'string' || jwThinkingUntil <= Date.now()) return;

    let stopped = false;
    const pollReplies = async () => {
      if (stopped) return;
      if (Date.now() > jwThinkingUntil) {
        setJwThinkingUntil(0);
        return;
      }
      try {
        const res = await fetch(`/api/posts/${encodeURIComponent(id)}/replies?_t=${Date.now()}`, {
          credentials: 'include',
          cache: 'no-store'
        });
        if (!res.ok) return;
        const freshList = await res.json();
        if (!Array.isArray(freshList)) return;

        const nextAiCount = countTotalAiReplies(freshList);
        if (nextAiCount > baselineJwCountRef.current) {
          setRepliesData(freshList);
          setSeededTweetReplies(id, freshList);
          triggerAiQuotaRefresh();
          const totalCount = freshList.reduce(
            (sum: number, item: any) =>
              sum + 1 + (Array.isArray(item.subReplies) ? item.subReplies.length : 0),
            0
          );
          setTweetData((curr) => {
            if (!curr) return curr;
            return {
              ...curr,
              userReplies: totalCount,
              stats: curr.stats ? { ...curr.stats, replies: totalCount } : undefined
            };
          });
          setJwThinkingUntil(0);
        }
      } catch {}
    };

    const timer = setInterval(() => void pollReplies(), 2200);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [id, jwThinkingUntil]);

  const { text, images } = tweetData ?? {};

  const imagesLength = images?.length ?? 0;
  const parentId = tweetData?.parent?.id;

  const pageTitle = tweetData
    ? `${tweetData.user?.name || 'User'} on JW: "${text ?? ''}${
        images ? ` (${imagesLength} image${isPlural(imagesLength)})` : ''
      }"`
    : null;

  return (
    <MainContainer className='!pb-[1280px]'>
      <MainHeader
        useActionButton
        title={parentId ? 'Thread' : 'Tweet'}
        action={handleBack}
      />
      <section>
        {tweetLoading ? (
          <TweetDetailSkeleton />
        ) : !tweetData ? (
          <>
            <SEO title='Post not found / JW' />
            <Error message='Tweet not found' />
          </>
        ) : (
          <motion.div
            key={tweetData.id}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          >
            {pageTitle && <SEO title={pageTitle} />}
            {parentId && (
              <ViewParentTweet
                parentId={parentId}
                viewTweetRef={viewTweetRef}
              />
            )}
            <ViewTweet viewTweetRef={viewTweetRef} {...tweetData} />
            {jwThinkingUntil > Date.now() && (
              <div className='mx-4 my-2.5 flex items-center gap-2.5 rounded-2xl border border-sky-500/30 bg-sky-500/[0.07] px-4 py-2.5 text-xs font-bold text-sky-600 dark:bg-sky-500/[0.12] dark:text-sky-300'>
                <HeroIcon
                  iconName='SparklesIcon'
                  className='h-4 w-4 shrink-0 animate-pulse text-sky-500'
                />
                <span>JW (@jw) 正在通读当前帖子、配图及全部回复并思考中...</span>
              </div>
            )}
            {tweetData &&
              (repliesLoading ? (
                <ReplyListSkeleton count={3} />
              ) : (
                <motion.div
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                >
                  <AnimatePresence mode='popLayout'>
                    {repliesData?.map((tweet, idx) => (
                      <Tweet {...tweet} feedIndex={idx + 1} key={tweet.id} />
                    ))}
                  </AnimatePresence>
                </motion.div>
              ))}
          </motion.div>
        )}
      </section>
    </MainContainer>
  );
}

TweetId.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>
    <HomeLayout>{page}</HomeLayout>
  </MainLayout>
);
