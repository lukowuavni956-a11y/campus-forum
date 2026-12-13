import { useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import cn from 'clsx';
import { lockScrollCapture } from '@lib/scroll-restoration';
import { HeroIcon } from '@components/ui/hero-icon';
import type { NavLink } from './sidebar';

type SidebarLinkProps = NavLink & {
  username?: string;
  badgeCount?: number;
  compactMode?: boolean;
};

export function SidebarLink({
  href,
  username,
  iconName,
  linkName,
  disabled,
  canBeHidden,
  badgeText,
  badgeCount = 0,
  compactMode,
  external
}: SidebarLinkProps): JSX.Element {
  const { pathname, asPath } = useRouter();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const cleanAsPath = (mounted ? asPath : pathname).split('#')[0];

  const isActive =
    href === '/home'
      ? pathname === '/home' || pathname === '/'
      : href === '/messages'
      ? pathname === '/messages' || pathname === '/messages/[id]'
      : username
      ? cleanAsPath === `/user/${username}` ||
        cleanAsPath.startsWith(`/user/${username}/`) ||
        cleanAsPath.startsWith(`/user/${username}?`)
      : href.includes('?')
      ? cleanAsPath === href
      : cleanAsPath === href || pathname.startsWith(`${href}/`);

  const labelVisibilityClass =
    compactMode === undefined
      ? 'hidden xl:block'
      : compactMode
      ? 'hidden'
      : 'block';

  const pillBadgeVisibilityClass =
    compactMode === undefined
      ? 'hidden xl:inline-flex'
      : compactMode
      ? 'hidden'
      : 'inline-flex';

  const labelMarginClass =
    compactMode === undefined
      ? 'xl:ml-3.5'
      : compactMode
      ? ''
      : 'ml-3.5';

  const anchorNode = (
    <a
      href={external ? href : undefined}
      className={cn(
        'group mb-0.5 w-full shrink-0 items-center outline-none last:mb-0',
        canBeHidden ? 'hidden xs:flex' : 'flex',
        compactMode === undefined
          ? 'justify-center xl:justify-start'
          : compactMode
          ? 'justify-center'
          : 'justify-start',
        disabled && 'cursor-not-allowed'
      )}
      onMouseUp={(e) => e.currentTarget.blur()}
      onClick={(e) => {
        if (disabled) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (external) {
          if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          return;
        }
        if (isActive && typeof window !== 'undefined') {
          window.scrollTo({ top: 0, behavior: 'smooth' });
          if (href === '/home') {
            window.dispatchEvent(new CustomEvent('x-campus:home-refresh'));
          }
          return;
        }
        lockScrollCapture(750);
      }}
    >
      <div
        className={cn(
          `custom-button flex min-h-[40px] shrink-0 items-center py-2 text-[18px] leading-6 transition
             duration-200 group-hover:bg-light-primary/[0.08] group-focus-visible:ring-inset group-focus-visible:ring-2
             group-focus-visible:ring-main-accent/70 dark:group-hover:bg-dark-primary/10`,
          compactMode === undefined
            ? 'w-12 justify-center rounded-full px-0 xl:w-full xl:justify-start xl:rounded-2xl xl:px-3.5'
            : compactMode
            ? 'w-12 justify-center rounded-full px-0'
            : 'w-full justify-start rounded-2xl px-3.5',
          isActive &&
            'bg-light-primary/[0.06] font-extrabold text-light-primary dark:bg-dark-primary/[0.09] dark:text-dark-primary'
        )}
      >
        <div className='relative flex shrink-0 items-center justify-center'>
          <HeroIcon
            className={cn(
              'h-[25px] w-[25px]',
              isActive &&
                ['Explore', 'Lists'].includes(linkName) &&
                'stroke-white'
            )}
            iconName={iconName}
            solid={isActive}
          />
          {badgeCount > 0 && (
            <span
              className={cn(
                'absolute -top-1 -right-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-main-accent px-1 text-[10px] font-bold leading-none text-white shadow-sm',
                compactMode === undefined
                  ? 'xl:hidden'
                  : compactMode
                  ? 'flex'
                  : 'hidden'
              )}
            >
              {badgeCount > 99 ? '99+' : badgeCount}
            </span>
          )}
        </div>
        <p
          className={cn(
            'min-w-0 truncate',
            labelMarginClass,
            (badgeCount > 0 || Boolean(badgeText)) && 'mr-2',
            labelVisibilityClass
          )}
        >
          {linkName}
        </p>
        {badgeCount > 0 ? (
          <span
            className={cn(
              'ml-auto shrink-0 items-center justify-center rounded-full bg-main-accent px-2 py-0.5 text-[11px] font-bold leading-none text-white shadow-sm',
              pillBadgeVisibilityClass
            )}
          >
            {badgeCount > 99 ? '99+' : badgeCount}
          </span>
        ) : badgeText ? (
          <span
            className={cn(
              'ml-auto shrink-0 items-center justify-center rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-bold leading-none text-emerald-600 dark:text-emerald-400',
              pillBadgeVisibilityClass
            )}
          >
            {badgeText}
          </span>
        ) : null}
      </div>
    </a>
  );

  if (external) {
    return anchorNode;
  }

  return (
    <Link href={href} scroll={false}>
      {anchorNode}
    </Link>
  );
}
