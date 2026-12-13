// src/components/tweet/tweet-stats.tsx
import { useEffect, useMemo, useState } from 'react';
import cn from 'clsx';
import { motion, AnimatePresence } from 'framer-motion';
import type { Variants } from 'framer-motion';
import { HeroIcon } from '@components/ui/hero-icon';
import { ToolTip } from '@components/ui/tooltip';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { formatNumberCompact } from '@lib/i18n/format';
import { useTweetInteractions } from '@lib/hooks/useTweetInteractions';
import { preventBubbling } from '@lib/utils';
import { AuthModal } from '@components/modal/auth-modal';

// 全局防抖集合：单次会话内每个帖子仅在曝光时上报一次 view
const reportedViews = new Set<string>();

export interface TweetStatsProps {
  reply?: boolean;
  userId?: string;
  isOwner?: boolean;
  tweetId: string;
  viewTweet?: boolean;
  openModal?: () => void;
  userLikes?: string[];
  userRetweets?: string[];
  userReplies?: number;
  stats?: {
    likes: number;
    reposts: number;
    replies: number;
    views: number;
    bookmarks: number;
  };
  userInteractions?: {
    liked: boolean;
    reposted: boolean;
    bookmarked: boolean;
  };
  viewCount?: number;
}

// 1. 点赞红心弹簧缩放微动效变体
const heartVariants: Variants = {
  initial: { scale: 1 },
  liked: {
    scale: [0.8, 1.38, 0.95, 1.05, 1.0],
    rotate: [0, -10, 8, -4, 0],
    transition: {
      type: 'spring',
      stiffness: 450,
      damping: 14,
      duration: 0.45
    }
  },
  unliked: {
    scale: [1, 0.85, 1],
    transition: { duration: 0.2 }
  }
};

// 外层光晕爆破环
const burstVariants: Variants = {
  initial: { scale: 0.2, opacity: 0 },
  animate: {
    scale: [0.2, 1.35, 1.5],
    opacity: [0.9, 0.4, 0],
    transition: { duration: 0.4, ease: 'easeOut' }
  }
};

// 2. 转发 180° 旋转动效变体
const repostVariants: Variants = {
  reposted: {
    rotate: 180,
    scale: [0.85, 1.2, 1.0],
    transition: { type: 'spring', stiffness: 350, damping: 18 }
  },
  unreposted: {
    rotate: 0,
    scale: [1.1, 0.9, 1.0],
    transition: { duration: 0.25 }
  }
};

// 3. 收藏微弹跳变体
const bookmarkVariants: Variants = {
  bookmarked: {
    scale: [0.82, 1.25, 1.0],
    transition: { type: 'spring', stiffness: 500, damping: 16 }
  },
  unbookmarked: {
    scale: [1, 0.88, 1],
    transition: { duration: 0.2 }
  }
};

export function TweetStats({
  reply,
  userId: propUserId,
  tweetId,
  viewTweet,
  openModal,
  userLikes = [],
  userRetweets = [],
  userReplies = 0,
  stats: propStats,
  userInteractions: propInteractions,
  viewCount: propViewCount = 0
}: TweetStatsProps): JSX.Element {
  const { user } = useAuth();
  const { t, isZh } = useI18n();
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const currentUserId = user?.uid || propUserId || '';

  // 初始计数推导
  const initialCounts = useMemo(() => {
    return {
      likes: propStats?.likes ?? userLikes.length ?? 0,
      reposts: propStats?.reposts ?? userRetweets.length ?? 0,
      replies: propStats?.replies ?? userReplies ?? 0,
      views: propStats?.views ?? propViewCount ?? 0,
      bookmarks: propStats?.bookmarks ?? 0
    };
  }, [propStats, userLikes.length, userRetweets.length, userReplies, propViewCount]);

  // 初始交互状态推导
  const initialStates = useMemo(() => {
    return {
      liked: propInteractions?.liked ?? (currentUserId ? userLikes.includes(currentUserId) : false),
      reposted: propInteractions?.reposted ?? (currentUserId ? userRetweets.includes(currentUserId) : false),
      bookmarked: propInteractions?.bookmarked ?? false
    };
  }, [propInteractions, currentUserId, userLikes, userRetweets]);

  const {
    counts,
    states,
    justLiked,
    handleLike,
    handleRepost,
    handleBookmark,
    handleShare
  } = useTweetInteractions(tweetId, initialCounts, initialStates, () => setAuthModalOpen(true));

  // 仅在进入帖子详情页（viewTweet === true）时上报一次浏览量，避免首页信息流挂载时瞬间并发 80+ 个 POST 请求阻塞主线程与网络队列
  useEffect(() => {
    if (viewTweet && tweetId && !reportedViews.has(tweetId)) {
      reportedViews.add(tweetId);
      void fetch(`/api/posts/${tweetId}/actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'view' })
      }).catch(() => {});
    }
  }, [viewTweet, tweetId]);

  const handleReplyClick = (): void => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    openModal?.();
  };

  const formattedViews = formatNumberCompact(counts.views);
  const viewsTooltip = isZh
    ? `${counts.views.toLocaleString()} 次浏览`
    : `${counts.views.toLocaleString()} Views`;

  return (
    <>
      {authModalOpen && (
        <AuthModal
          open={authModalOpen}
          initialView='login'
          closeModal={() => setAuthModalOpen(false)}
        />
      )}

      <div
        className={cn(
          'flex w-full items-center text-light-secondary dark:text-dark-secondary',
          viewTweet
            ? 'justify-around border-y border-light-border dark:border-dark-border py-2 my-2'
            : 'max-w-md justify-between'
        )}
      >
        {/* 1. Reply */}
        <button
          type='button'
          className={cn(
            'group flex items-center gap-1.5 transition-colors duration-200 outline-none',
            'hover:text-accent-blue focus-visible:text-accent-blue'
          )}
          onClick={preventBubbling(handleReplyClick)}
        >
          <span className='relative rounded-full p-2 group-hover:bg-accent-blue/10 group-active:bg-accent-blue/20 transition-colors'>
            <HeroIcon
              className={viewTweet ? 'h-6 w-6' : 'h-5 w-5'}
              iconName='ChatBubbleOvalLeftIcon'
            />
            <ToolTip tip={t('tweet.reply')} />
          </span>
          {!viewTweet && counts.replies > 0 && (
            <span className='text-xs font-normal'>{formatNumberCompact(counts.replies)}</span>
          )}
        </button>

        {/* 2. Repost (带 180° 旋转动效) */}
        <button
          type='button'
          className={cn(
            'group flex items-center gap-1.5 transition-colors duration-200 outline-none',
            'hover:text-accent-green focus-visible:text-accent-green',
            states.reposted && 'text-accent-green'
          )}
          onClick={preventBubbling(handleRepost)}
        >
          <span className='relative rounded-full p-2 group-hover:bg-accent-green/10 group-active:bg-accent-green/20 transition-colors'>
            <motion.div
              animate={states.reposted ? 'reposted' : 'unreposted'}
              variants={repostVariants}
            >
              <HeroIcon
                className={cn(
                  viewTweet ? 'h-6 w-6' : 'h-5 w-5',
                  states.reposted && '[stroke-width:2.5px]'
                )}
                iconName='ArrowPathRoundedSquareIcon'
              />
            </motion.div>
            <ToolTip tip={states.reposted ? t('tweet.undo_repost') : t('tweet.repost')} />
          </span>
          {!viewTweet && counts.reposts > 0 && (
            <span className='text-xs font-normal'>{formatNumberCompact(counts.reposts)}</span>
          )}
        </button>

        {/* 3. Like (带 Framer Motion 弹簧缩放 & 爆破光晕动效) */}
        <button
          type='button'
          className={cn(
            'group flex items-center gap-1.5 transition-colors duration-200 outline-none',
            'hover:text-accent-pink focus-visible:text-accent-pink',
            states.liked && 'text-accent-pink'
          )}
          onClick={preventBubbling(handleLike)}
        >
          <span className='relative flex items-center justify-center rounded-full p-2 group-hover:bg-accent-pink/10 group-active:bg-accent-pink/20 transition-colors'>
            <AnimatePresence>
              {justLiked && (
                <motion.span
                  className='absolute h-8 w-8 rounded-full border-2 border-accent-pink pointer-events-none'
                  variants={burstVariants}
                  initial='initial'
                  animate='animate'
                  exit='initial'
                />
              )}
            </AnimatePresence>
            <motion.div
              animate={states.liked ? 'liked' : 'unliked'}
              variants={heartVariants}
            >
              <HeroIcon
                className={cn(
                  viewTweet ? 'h-6 w-6' : 'h-5 w-5',
                  states.liked && 'fill-accent-pink'
                )}
                iconName='HeartIcon'
                solid={states.liked}
              />
            </motion.div>
            <ToolTip tip={states.liked ? t('tweet.unlike') : t('tweet.like')} />
          </span>
          {!viewTweet && counts.likes > 0 && (
            <span className='text-xs font-normal'>{formatNumberCompact(counts.likes)}</span>
          )}
        </button>

        {/* 4. Views (紧凑展示 & Hover Tooltip 曝光上报) */}
        <div
          className={cn(
            'group flex items-center gap-1.5 transition-colors duration-200',
            'hover:text-accent-blue cursor-default'
          )}
        >
          <span className='relative rounded-full p-2 group-hover:bg-accent-blue/10 transition-colors'>
            <HeroIcon
              className={viewTweet ? 'h-6 w-6' : 'h-5 w-5'}
              iconName='ChartBarIcon'
            />
            <ToolTip tip={viewsTooltip} />
          </span>
          {!viewTweet && (
            <span className='text-xs font-normal'>{formattedViews}</span>
          )}
        </div>

        {/* 5. Bookmark (独立书签 & 弹跳动效) */}
        <button
          type='button'
          className={cn(
            'group flex items-center gap-1.5 transition-colors duration-200 outline-none',
            'hover:text-accent-blue focus-visible:text-accent-blue',
            states.bookmarked && 'text-accent-blue'
          )}
          onClick={preventBubbling(handleBookmark)}
        >
          <span className='relative rounded-full p-2 group-hover:bg-accent-blue/10 group-active:bg-accent-blue/20 transition-colors'>
            <motion.div
              animate={states.bookmarked ? 'bookmarked' : 'unbookmarked'}
              variants={bookmarkVariants}
            >
              <HeroIcon
                className={cn(
                  viewTweet ? 'h-6 w-6' : 'h-5 w-5',
                  states.bookmarked && 'fill-accent-blue'
                )}
                iconName='BookmarkIcon'
                solid={states.bookmarked}
              />
            </motion.div>
            <ToolTip tip={states.bookmarked ? t('tweet.remove_bookmark') : t('tweet.bookmark')} />
          </span>
          {!viewTweet && counts.bookmarks > 0 && (
            <span className='text-xs font-normal'>{formatNumberCompact(counts.bookmarks)}</span>
          )}
        </button>

        {/* 6. Share (一键复制到剪贴板 & 微抬动效) */}
        <motion.button
          type='button'
          whileTap={{ y: -3, scale: 0.95 }}
          className={cn(
            'group flex items-center gap-1.5 transition-colors duration-200 outline-none',
            'hover:text-accent-blue focus-visible:text-accent-blue'
          )}
          onClick={preventBubbling(handleShare)}
        >
          <span className='relative rounded-full p-2 group-hover:bg-accent-blue/10 group-active:bg-accent-blue/20 transition-colors'>
            <HeroIcon
              className={viewTweet ? 'h-6 w-6' : 'h-5 w-5'}
              iconName='ArrowUpTrayIcon'
            />
            <ToolTip tip={t('tweet.share')} />
          </span>
        </motion.button>
      </div>
    </>
  );
}
