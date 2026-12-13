// src/components/aside/aside-trends.tsx
import { useState } from 'react';
import Link from 'next/link';
import cn from 'clsx';
import { motion } from 'framer-motion';
import { formatNumber } from '@lib/date';
import { useTrends } from '@lib/api/trends';
import { Error } from '@components/ui/error';
import { HeroIcon } from '@components/ui/hero-icon';
import { TrendsSkeleton } from '@components/ui/skeleton';
import { useI18n } from '@lib/i18n';
import type { MotionProps } from 'framer-motion';

export const variants: MotionProps = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  transition: { duration: 0.8 }
};

type AsideTrendsProps = {
  inTrendsPage?: boolean;
};

const INITIAL_TRENDS_LIMIT = 4;

export function AsideTrends({ inTrendsPage }: AsideTrendsProps): JSX.Element {
  const { data, loading } = useTrends(1, inTrendsPage ? 30 : 10, {
    refreshInterval: 30000
  });

  const [expanded, setExpanded] = useState(false);

  const { trends, location } = data ?? {};
  const { t, locale } = useI18n();
  const isZh = locale === 'zh';

  const visibleTrends = trends
    ? expanded
      ? trends
      : trends.slice(0, INITIAL_TRENDS_LIMIT)
    : undefined;
  const hiddenCount = trends ? Math.max(0, trends.length - INITIAL_TRENDS_LIMIT) : 0;

  return (
    <section
      className={cn(
        !inTrendsPage &&
          'hover-animation rounded-2xl bg-main-sidebar-background'
      )}
    >
      {loading ? (
        <TrendsSkeleton count={inTrendsPage ? 6 : 4} inTrendsPage={inTrendsPage} />
      ) : visibleTrends ? (
        <motion.div
          className={cn('inner:px-4 inner:py-3', inTrendsPage && 'mt-0.5')}
          {...variants}
        >
          {!inTrendsPage && (
            <h2 className='text-xl font-extrabold'>{t('aside.trends_for_you')}</h2>
          )}
          {visibleTrends.map(({ name, query, tweet_volume, url }) => (
            <Link href={url} key={query}>
              <a
                className='hover-animation accent-tab hover-card relative 
                           flex cursor-pointer flex-col gap-0.5'
              >
                <div className='absolute right-3 top-3 text-light-secondary dark:text-dark-secondary'>
                  <HeroIcon
                    className='h-4 w-4 opacity-60'
                    iconName='ArrowUpRightIcon'
                  />
                </div>
                <p className='text-xs text-light-secondary dark:text-dark-secondary'>
                  {isZh
                    ? `${location === 'Worldwide' ? '全网' : location || 'JW'} · 热门话题`
                    : `Trending in ${location || 'JW'}`}
                </p>
                <p className='font-bold text-light-primary dark:text-dark-primary'>{name}</p>
                <p className='text-xs text-light-secondary dark:text-dark-secondary'>
                  {formatNumber(tweet_volume)} {isZh ? '条相关动态' : 'posts'}
                </p>
              </a>
            </Link>
          ))}

          {hiddenCount > 0 ? (
            <button
              type='button'
              onClick={() => setExpanded((prev) => !prev)}
              className={cn(
                'custom-button accent-tab hover-card flex w-full items-center justify-center gap-1.5 text-sm font-semibold text-main-accent transition',
                !inTrendsPage && 'rounded-2xl rounded-t-none',
                inTrendsPage && 'border-b border-light-border dark:border-dark-border'
              )}
            >
              <span>
                {expanded
                  ? isZh
                    ? '收起更多话题'
                    : 'Show less'
                  : isZh
                  ? `${t('aside.show_more')}（还有 ${hiddenCount} 个话题）`
                  : `${t('aside.show_more')} (${hiddenCount} more)`}
              </span>
              <HeroIcon
                className='h-4 w-4'
                iconName={expanded ? 'ChevronUpIcon' : 'ChevronDownIcon'}
              />
            </button>
          ) : (
            !inTrendsPage && (
              <Link href='/explore'>
                <a
                  className='custom-button accent-tab hover-card block w-full rounded-2xl
                             rounded-t-none text-center text-main-accent'
                >
                  {t('aside.show_more')}
                </a>
              </Link>
            )
          )}
        </motion.div>
      ) : (
        <Error />
      )}
    </section>
  );
}
