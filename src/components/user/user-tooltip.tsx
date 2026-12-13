import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useId,
  type CSSProperties,
  type ReactNode,
  type FocusEvent
} from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/router';
import cn from 'clsx';
import { useWindow } from '@lib/context/window-context';
import { useI18n } from '@lib/i18n';
import { preventBubbling } from '@lib/utils';
import { FollowButton } from '@components/ui/follow-button';
import { NextImage } from '@components/ui/next-image';
import { UserAvatar } from './user-avatar';
import { UserName } from './user-name';
import { UserFollowing } from './user-following';
import { UserUsername } from './user-username';
import type { User } from '@lib/types/user';

type UserTooltipProps = Pick<
  User,
  | 'id'
  | 'bio'
  | 'name'
  | 'verified'
  | 'verifiedType'
  | 'username'
  | 'photoURL'
  | 'following'
  | 'followers'
  | 'coverPhotoURL'
> & {
  modal?: boolean;
  avatar?: boolean;
  children: ReactNode;
};

type Stats = [string, string, number];

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

// 全局单实例协调：同一时刻最多展示一张用户名片悬浮窗，连续扫过相邻头像/昵称时零重叠切换
let activeHovercardCloser: (() => void) | null = null;
let lastHovercardClosedAt = 0;

const CARD_WIDTH = 288;
const VIEWPORT_MARGIN = 12;
const TRIGGER_GAP = 8;

export function UserTooltip({
  id,
  bio,
  name,
  modal,
  avatar,
  verified,
  verifiedType,
  children,
  photoURL,
  username,
  following = [],
  followers = [],
  coverPhotoURL
}: UserTooltipProps): JSX.Element {
  const { isMobile } = useWindow();
  const { isZh } = useI18n();
  const router = useRouter();
  const tooltipId = useId();

  const [mounted, setMounted] = useState(false);
  const [shouldRenderPopup, setShouldRenderPopup] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [cardStyle, setCardStyle] = useState<CSSProperties>({
    position: 'fixed',
    top: -9999,
    left: -9999,
    zIndex: 9990
  });
  const [placement, setPlacement] = useState<'bottom' | 'top'>('bottom');

  const triggerRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const forceCloseImmediate = useCallback(() => {
    clearTimers();
    setIsOpen((prev) => {
      if (prev) lastHovercardClosedAt = Date.now();
      return false;
    });
  }, [clearTimers]);

  useEffect(() => {
    return () => {
      clearTimers();
      if (activeHovercardCloser === forceCloseImmediate) {
        activeHovercardCloser = null;
      }
    };
  }, [clearTimers, forceCloseImmediate]);

  const updatePosition = useCallback(() => {
    if (typeof window === 'undefined' || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;

    // 触发元素已完全滚出视口时自动收起，防止悬浮卡悬空残留
    if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) {
      forceCloseImmediate();
      return;
    }

    const effectiveWidth = Math.min(CARD_WIDTH, vw - VIEWPORT_MARGIN * 2);
    const measuredHeight = cardRef.current?.offsetHeight || 248;

    // 遵循 hovercard 规范：默认与触发元素左边缘对齐向右展开（避免向左侵入侧边栏），并在视口边界内安全夹紧
    const left = Math.min(
      Math.max(VIEWPORT_MARGIN, Math.round(rect.left)),
      Math.max(VIEWPORT_MARGIN, vw - effectiveWidth - VIEWPORT_MARGIN)
    );

    const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - VIEWPORT_MARGIN;
    const shouldFlipTop =
      spaceBelow < measuredHeight + TRIGGER_GAP && spaceAbove > spaceBelow;

    const nextPlacement: 'bottom' | 'top' = shouldFlipTop ? 'top' : 'bottom';
    const rawTop = shouldFlipTop
      ? rect.top - measuredHeight - TRIGGER_GAP
      : rect.bottom + TRIGGER_GAP;
    const top = Math.min(
      Math.max(VIEWPORT_MARGIN, Math.round(rawTop)),
      Math.max(VIEWPORT_MARGIN, vh - measuredHeight - VIEWPORT_MARGIN)
    );

    setPlacement(nextPlacement);
    setCardStyle({
      position: 'fixed',
      top,
      left,
      width: effectiveWidth,
      zIndex: 9990
    });
  }, [forceCloseImmediate]);

  useIsomorphicLayoutEffect(() => {
    if (!isOpen || !shouldRenderPopup) return;
    updatePosition();
  }, [isOpen, shouldRenderPopup, updatePosition, bio, coverPhotoURL]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    let rafId = 0;
    const sync = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(updatePosition);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        forceCloseImmediate();
      }
    };
    window.addEventListener('scroll', sync, { capture: true, passive: true });
    window.addEventListener('resize', sync, { passive: true });
    window.addEventListener('keydown', handleKeyDown);
    router.events.on('routeChangeStart', forceCloseImmediate);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', sync);
      window.removeEventListener('keydown', handleKeyDown);
      router.events.off('routeChangeStart', forceCloseImmediate);
    };
  }, [isOpen, updatePosition, forceCloseImmediate, router.events]);

  if (isMobile || modal) return <>{children}</>;

  const userLink = `/user/${username}`;

  const safeFollowing = Array.isArray(following) ? following : [];
  const safeFollowers = Array.isArray(followers) ? followers : [];
  const followerSet = new Set(safeFollowers);
  const mutualCount = safeFollowing.filter((uid) => followerSet.has(uid)).length;

  const allStats: Readonly<Stats[]> = [
    ['following', isZh ? '正在关注' : 'Following', safeFollowing.length],
    ['followers', isZh ? '关注者' : 'Followers', safeFollowers.length],
    ['mutual', isZh ? '互相关注' : 'Mutual', mutualCount]
  ];

  const scheduleOpen = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (isOpen || openTimerRef.current) return;

    const warmSwitch =
      (activeHovercardCloser && activeHovercardCloser !== forceCloseImmediate) ||
      Date.now() - lastHovercardClosedAt < 300;
    const delayMs = warmSwitch ? 90 : 320;

    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = null;
      if (activeHovercardCloser && activeHovercardCloser !== forceCloseImmediate) {
        activeHovercardCloser();
      }
      activeHovercardCloser = forceCloseImmediate;
      setShouldRenderPopup(true);
      setIsOpen(true);
    }, delayMs);
  };

  const scheduleClose = () => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setIsOpen(false);
      lastHovercardClosedAt = Date.now();
      if (activeHovercardCloser === forceCloseImmediate) {
        activeHovercardCloser = null;
      }
    }, 180);
  };

  const handleBlur = (e: FocusEvent<HTMLDivElement>) => {
    const nextFocused = e.relatedTarget as Node | null;
    if (
      nextFocused &&
      (triggerRef.current?.contains(nextFocused) || cardRef.current?.contains(nextFocused))
    ) {
      return;
    }
    scheduleClose();
  };

  return (
    <div
      ref={triggerRef}
      aria-describedby={shouldRenderPopup && isOpen ? tooltipId : undefined}
      onMouseEnter={scheduleOpen}
      onMouseLeave={scheduleClose}
      onFocus={scheduleOpen}
      onBlur={handleBlur}
      className={cn(
        'relative text-light-primary dark:text-dark-primary',
        avatar
          ? 'self-start shrink-0'
          : 'inline-flex w-fit max-w-full min-w-0 items-center'
      )}
    >
      {children}
      {mounted &&
        shouldRenderPopup &&
        createPortal(
          <div
            ref={cardRef}
            id={tooltipId}
            role='tooltip'
            style={cardStyle}
            onMouseEnter={scheduleOpen}
            onMouseLeave={scheduleClose}
            onFocus={scheduleOpen}
            onBlur={handleBlur}
            onClick={preventBubbling(undefined, true)}
            className={cn(
              'menu-container isolate overflow-hidden rounded-2xl border border-light-border/80 bg-main-background text-light-primary dark:border-dark-border dark:bg-main-background dark:text-dark-primary',
              'transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none',
              placement === 'top' ? 'origin-bottom' : 'origin-top',
              isOpen
                ? 'pointer-events-auto visible scale-100 opacity-100'
                : 'pointer-events-none invisible scale-95 opacity-0'
            )}
          >
            <div className='flex flex-col gap-3 p-4'>
              <div className='flex flex-col gap-2'>
                <div className='-mx-4 -mt-4 overflow-hidden rounded-t-2xl'>
                  {coverPhotoURL ? (
                    <Link href={userLink} scroll={false}>
                      <a className='blur-picture block'>
                        <NextImage
                          useSkeleton
                          className='relative h-24 w-full'
                          imgClassName='rounded-t-2xl object-cover'
                          src={coverPhotoURL}
                          alt={name}
                          layout='fill'
                        />
                      </a>
                    </Link>
                  ) : (
                    <div className='h-16 bg-light-line-reply dark:bg-dark-line-reply' />
                  )}
                </div>
                <div className='relative z-10 flex items-end justify-between gap-2'>
                  <div className='-mt-10 shrink-0 rounded-full bg-main-background p-1'>
                    <UserAvatar
                      className='hover:brightness-100 [&>figure>span]:[transition:200ms]
                                 [&:hover>figure>span]:brightness-75'
                      src={photoURL}
                      alt={name}
                      size={64}
                      username={username}
                    />
                  </div>
                  <div className='pb-0.5'>
                    <FollowButton userTargetId={id} userTargetUsername={username} />
                  </div>
                </div>
                <div className='min-w-0'>
                  <UserName
                    className='-mb-0.5 text-lg'
                    name={name}
                    username={username}
                    verified={verified}
                    verifiedType={verifiedType}
                  />
                  <div className='flex flex-wrap items-center gap-1 text-light-secondary dark:text-dark-secondary'>
                    <UserUsername username={username} />
                    <UserFollowing userTargetId={id} />
                  </div>
                </div>
              </div>
              {bio && (
                <p className='line-clamp-4 whitespace-pre-line break-words text-sm leading-5'>
                  {bio}
                </p>
              )}
              <div className='text-secondary flex flex-wrap items-center gap-x-4 gap-y-1 text-sm'>
                {allStats.map(([statId, label, stat]) => (
                  <Link href={`${userLink}/${statId}`} key={statId} scroll={false}>
                    <a
                      className='hover-animation flex h-5 items-center gap-1 border-b border-b-transparent 
                                 outline-none hover:border-b-light-primary focus-visible:border-b-light-primary
                                 dark:hover:border-b-dark-primary dark:focus-visible:border-b-dark-primary'
                    >
                      <p className='font-bold text-light-primary dark:text-dark-primary'>{stat}</p>
                      <p className='text-light-secondary dark:text-dark-secondary'>
                        {label}
                      </p>
                    </a>
                  </Link>
                ))}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
