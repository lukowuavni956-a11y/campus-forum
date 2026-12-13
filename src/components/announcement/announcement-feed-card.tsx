// src/components/announcement/announcement-feed-card.tsx
// 帖子信息流顶部的「置顶公告」卡片：样式与帖子一致，显示公告发布人（不是置顶人），点击进入公告页；曝光查看后记录已看，刷新后自动隐藏
import { useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { CustomIcon } from '@components/ui/custom-icon';
import { HeroIcon } from '@components/ui/hero-icon';
import { useI18n } from '@lib/i18n';
import { AnnouncementContent, formatAnnouncementTime } from './announcement-content';
import type { AnnouncementItem } from '@lib/hooks/useAnnouncementStatus';

export function AnnouncementFeedCard({
  item,
  onSeen
}: {
  item: AnnouncementItem;
  onSeen?: (item: AnnouncementItem) => void;
}): JSX.Element {
  const router = useRouter();
  const { isZh } = useI18n();
  const cardRef = useRef<HTMLElement | null>(null);
  const reportedKeyRef = useRef<string | null>(null);
  const onSeenRef = useRef(onSeen);
  onSeenRef.current = onSeen;

  const effectiveKey = item.pinKey || `${item.id}:${item.updatedAt}`;

  useEffect(() => {
    const el = cardRef.current;
    if (!el || reportedKeyRef.current === effectiveKey) return;

    let intersecting = false;
    const reportOnce = (): void => {
      if (reportedKeyRef.current === effectiveKey) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      reportedKeyRef.current = effectiveKey;
      onSeenRef.current?.(item);
    };

    if (typeof IntersectionObserver === 'undefined') {
      reportOnce();
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        intersecting = Boolean(entries[0]?.isIntersecting);
        if (intersecting) {
          reportOnce();
          if (reportedKeyRef.current === effectiveKey) {
            observer.disconnect();
          }
        }
      },
      { threshold: 0.2 }
    );
    observer.observe(el);

    const onVisChange = (): void => {
      if (intersecting && document.visibilityState === 'visible') {
        reportOnce();
        if (reportedKeyRef.current === effectiveKey) {
          observer.disconnect();
        }
      }
    };
    document.addEventListener('visibilitychange', onVisChange);

    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [effectiveKey, item]);

  const go = (): void => {
    if (reportedKeyRef.current !== effectiveKey) {
      reportedKeyRef.current = effectiveKey;
      onSeenRef.current?.(item);
    }
    void router.push(`/announcements#announcement-${item.id}`);
  };

  return (
    <article
      ref={cardRef}
      role='link'
      tabIndex={0}
      onClick={go}
      onKeyDown={(e) => {
        if (e.key === 'Enter') go();
      }}
      className='cursor-pointer border-b border-light-border px-4 py-3 outline-none transition hover:bg-light-primary/[0.03] focus-visible:bg-light-primary/[0.05] dark:border-dark-border dark:hover:bg-dark-primary/[0.03]'
    >
      <div className='grid grid-cols-[48px,1fr] gap-x-3 gap-y-1'>
        {/* 置顶标记行（与置顶帖子样式一致） */}
        <i className='justify-self-end'>
          <CustomIcon className='h-5 w-5 -rotate-45 fill-main-accent' iconName='PinIcon' />
        </i>
        <p className='text-sm font-bold text-main-accent'>{isZh ? '置顶公告' : 'Pinned announcement'}</p>

        {/* 公告发布人头像 */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={item.author.avatar}
          alt={item.author.nickname}
          className='h-12 w-12 rounded-full object-cover'
        />

        <div className='min-w-0'>
          <div className='flex min-w-0 flex-wrap items-center gap-x-1.5 text-[15px]'>
            <span className='truncate font-bold text-light-primary dark:text-dark-primary'>{item.author.nickname}</span>
            <span className='truncate text-light-secondary dark:text-dark-secondary'>@{item.author.account}</span>
            <span className='text-light-secondary dark:text-dark-secondary'>·</span>
            <span className='text-sm text-light-secondary dark:text-dark-secondary'>
              {formatAnnouncementTime(item.createdAt, isZh)}
            </span>
            <span className='inline-flex items-center gap-0.5 rounded-full bg-main-accent/10 px-2 py-0.5 text-[11px] font-bold text-main-accent'>
              <HeroIcon iconName='MegaphoneIcon' className='h-3 w-3' />
              {isZh ? '公告' : 'Notice'}
            </span>
          </div>
          <h3 className='mt-0.5 break-words text-[16px] font-extrabold text-light-primary dark:text-dark-primary'>
            {item.title}
          </h3>
          <AnnouncementContent content={item.content} images={item.images} clampLines={4} className='mt-1.5' />
        </div>
      </div>
    </article>
  );
}
