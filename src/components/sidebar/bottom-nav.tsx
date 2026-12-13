// src/components/sidebar/bottom-nav.tsx
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import cn from 'clsx';
import { HeroIcon } from '@components/ui/hero-icon';
import { useAuth } from '@lib/context/auth-context';
import { useUnreadNotifications } from '@lib/hooks/useUnreadNotifications';
import { useI18n } from '@lib/i18n';
import { lockScrollCapture } from '@lib/scroll-restoration';
import { AuthModal } from '@components/modal/auth-modal';
import type { IconName } from '@components/ui/hero-icon';

interface NavItem {
  href: string;
  labelKey: string;
  iconName: IconName;
  requiresAuth?: boolean;
  external?: boolean;
}

export function BottomNav(): JSX.Element {
  const { pathname, asPath } = useRouter();
  const { user } = useAuth();
  const { t } = useI18n();
  const unreadNotifCount = useUnreadNotifications();
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const username = user?.username || user?.account || user?.uid || '';
  const profileHref = user ? `/user/${username}` : '/home';

  const items: NavItem[] = [
    { href: '/home', labelKey: 'nav.home', iconName: 'HomeIcon' },
    { href: '/messages', labelKey: 'nav.messages', iconName: 'ChatBubbleOvalLeftIcon', requiresAuth: true },
    { href: '/study/?sso=1', labelKey: 'Campus Study', iconName: 'AcademicCapIcon', external: true },
    { href: '/notifications', labelKey: 'nav.notifications', iconName: 'BellIcon', requiresAuth: true },
    { href: profileHref, labelKey: 'nav.profile', iconName: 'UserIcon', requiresAuth: true }
  ];

  const handleNavClick = (e: React.MouseEvent, item: NavItem, isActive: boolean) => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    if (item.external) {
      return;
    }
    if (item.requiresAuth && !user) {
      e.preventDefault();
      setAuthModalOpen(true);
      return;
    }
    if (item.href === '/messages' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('xcampus-messages-reset'));
    }
    if (isActive && typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (item.href === '/home') {
        window.dispatchEvent(new CustomEvent('x-campus:home-refresh'));
      } else if (item.href === '/notifications') {
        window.dispatchEvent(new CustomEvent('x-campus:notifications-refresh'));
      }
      return;
    }
    lockScrollCapture(750);
  };

  return (
    <>
      <AuthModal
        open={authModalOpen}
        initialView='login'
        closeModal={() => setAuthModalOpen(false)}
      />

      <nav
        aria-label='Mobile bottom navigation'
        className='fixed bottom-0 left-0 right-0 z-30 border-t border-light-border bg-white/85 
                   pb-[env(safe-area-inset-bottom,0px)] backdrop-blur-md 
                   dark:border-dark-border dark:bg-black/85 md:hidden'
      >
        <div className='flex h-[53px] w-full items-center justify-around'>
          {items.map((item) => {
            const isActive = item.external
              ? false
              : item.href === '/home'
              ? pathname === '/home' || pathname === '/'
              : asPath.startsWith(item.href);
            const badgeCount = item.href === '/notifications' ? unreadNotifCount : 0;

            const anchorContent = (
              <a
                href={item.external ? item.href : undefined}
                aria-current={isActive ? 'page' : undefined}
                onClick={(e) => handleNavClick(e, item, isActive)}
                className={cn(
                  'relative flex h-[53px] min-h-[44px] min-w-[44px] flex-1 flex-col items-center justify-center p-2 transition-colors duration-200 outline-none',
                  isActive
                    ? 'text-light-primary dark:text-dark-primary font-bold'
                    : 'text-light-secondary dark:text-dark-secondary hover:text-light-primary dark:hover:text-dark-primary'
                )}
              >
                <div className='relative flex items-center justify-center'>
                  <HeroIcon
                    className='h-6 w-6'
                    iconName={item.iconName}
                    solid={isActive}
                  />
                  {badgeCount > 0 && (
                    <span className='absolute -top-1 -right-2 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-main-accent px-1 text-[10px] font-bold leading-none text-white shadow-sm'>
                      {badgeCount > 99 ? '99+' : badgeCount}
                    </span>
                  )}
                </div>
                <span className='sr-only'>
                  {item.external ? item.labelKey : t(item.labelKey)}
                </span>
              </a>
            );

            if (item.external) {
              return <span key={item.labelKey} className='contents'>{anchorContent}</span>;
            }

            return (
              <Link key={item.labelKey} href={item.href} scroll={false}>
                {anchorContent}
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}

