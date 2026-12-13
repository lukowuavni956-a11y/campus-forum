// src/components/sidebar/sidebar.tsx
import { useState, useEffect } from 'react';
import Link from 'next/link';
import cn from 'clsx';
import { useAuth } from '@lib/context/auth-context';
import { useModal } from '@lib/hooks/useModal';
import { useUnreadNotifications } from '@lib/hooks/useUnreadNotifications';
import { useAnnouncementStatus } from '@lib/hooks/useAnnouncementStatus';
import { useI18n } from '@lib/i18n';
import { Modal } from '@components/modal/modal';
import { AuthModal } from '@components/modal/auth-modal';
import { Input } from '@components/input/input';
import { CustomIcon } from '@components/ui/custom-icon';
import { HeroIcon } from '@components/ui/hero-icon';
import { Button } from '@components/ui/button';
import { SidebarLink } from './sidebar-link';
import { MoreSettings } from './more-settings';
import { SidebarProfile } from './sidebar-profile';
import { LanguageSwitcher } from './language-switcher';
import type { IconName } from '@components/ui/hero-icon';

export type NavLink = {
  href: string;
  linkName: string;
  iconName: IconName;
  badgeText?: string;
  disabled?: boolean;
  canBeHidden?: boolean;
  external?: boolean;
};

interface SidebarProps {
  customWidth?: number;
}

export function Sidebar({ customWidth }: SidebarProps): JSX.Element {
  const { user, isAdmin, isSubAdmin } = useAuth();
  const { t, isZh } = useI18n();
  const unreadNotifCount = useUnreadNotifications();
  const { unreadCount: announcementUnreadRaw } = useAnnouncementStatus();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const effectiveUser = mounted ? user : null;
  const effectiveIsAdmin = mounted ? isAdmin : false;
  const effectiveIsSubAdmin = mounted ? isSubAdmin : false;
  const effectiveUnreadCount = mounted ? unreadNotifCount : 0;
  const announcementUnread = mounted ? announcementUnreadRaw : 0;

  const { open, openModal, closeModal } = useModal();
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authView, setAuthView] = useState<'login' | 'register'>('login');

  const username =
    effectiveUser?.username || effectiveUser?.account || effectiveUser?.uid || '';

  // 当通过拖拽自定义宽度时，宽度 < 152px 自动收拢为紧凑图标栏，>= 152px 展开完整文字侧栏
  const compactMode =
    typeof customWidth === 'number' ? customWidth < 152 : undefined;

  const handleTweetClick = (): void => {
    if (!user) {
      setAuthView('login');
      setAuthModalOpen(true);
      return;
    }
    openModal();
  };

  const navLinks: Readonly<NavLink[]> = [
    {
      href: '/home',
      linkName: t('nav.home'),
      iconName: 'HomeIcon'
    },
    {
      href: '/announcements',
      linkName: isZh ? '公告' : 'Announcements',
      iconName: 'MegaphoneIcon',
      disabled: false
    },
    {
      href: '/explore',
      linkName: t('nav.explore'),
      iconName: 'HashtagIcon',
      disabled: false,
      canBeHidden: true
    },
    {
      href: '/clubs',
      linkName: isZh ? '社团' : 'Clubs',
      iconName: 'UserGroupIcon',
      disabled: false,
      canBeHidden: true
    },
    {
      href: '/notifications',
      linkName: t('nav.notifications'),
      iconName: 'BellIcon',
      disabled: false
    },
    {
      href: '/messages',
      linkName: t('nav.messages'),
      iconName: 'EnvelopeIcon',
      badgeText: 'E2EE',
      disabled: false
    },
    {
      href: '/study/?sso=1',
      linkName: 'Campus Study',
      iconName: 'AcademicCapIcon',
      badgeText: 'STUDY',
      disabled: false,
      external: true
    },
    {
      href: '/vpn',
      linkName: 'Campus VPN',
      iconName: 'GlobeAltIcon',
      badgeText: 'VPN',
      disabled: false
    },
    {
      href: '/streak',
      linkName: isZh ? '自动续火花' : 'Douyin Streak',
      iconName: 'FireIcon',
      badgeText: 'HOT',
      disabled: false
    },
    {
      href: '/bookmarks',
      linkName: t('nav.bookmarks'),
      iconName: 'BookmarkIcon',
      canBeHidden: true
    }
  ];

  const brandTextVisibleClass =
    compactMode === undefined
      ? 'hidden xl:flex'
      : compactMode
      ? 'hidden'
      : 'flex';

  return (
    <header
      id='sidebar'
      style={typeof customWidth === 'number' ? { width: `${customWidth}px` } : undefined}
      className={cn(
        'no-scrollbar sticky top-0 z-10 hidden h-screen h-[100dvh] shrink-0 self-start flex-col justify-between overflow-x-hidden overflow-y-auto overscroll-contain py-2.5 md:flex',
        typeof customWidth === 'number'
          ? compactMode
            ? 'px-1.5'
            : 'px-3.5'
          : 'w-[84px] px-2 xl:w-[300px] xl:px-4 2xl:w-[330px]'
      )}
    >
      <AuthModal
        open={authModalOpen}
        initialView={authView}
        closeModal={() => setAuthModalOpen(false)}
      />

      <Modal
        className='p-0 flex items-stretch justify-center'
        modalClassName='bg-main-background w-screen h-screen h-[100dvh] min-h-screen max-w-none m-0 rounded-none flex flex-col overflow-y-auto'
        open={open}
        closeModal={closeModal}
      >
        <Input modal closeModal={closeModal} />
      </Modal>

      <div
        className={cn(
          'flex min-h-full w-full shrink-0 flex-col justify-between',
          compactMode === undefined
            ? 'items-center xl:items-stretch'
            : compactMode
            ? 'items-center'
            : 'items-stretch'
        )}
      >
        {/* 1. 顶部品牌栏 */}
        <h1 className='mb-1.5 flex w-full shrink-0'>
          <Link href='/home'>
            <a
              className={cn(
                'custom-button main-tab flex shrink-0 items-center text-light-primary transition hover:bg-light-primary/[0.08] focus-visible:bg-light-primary/10 dark:text-white dark:hover:bg-dark-primary/10',
                compactMode === undefined
                  ? 'mx-auto h-12 w-12 justify-center rounded-full p-0 xl:mx-0 xl:h-auto xl:w-full xl:justify-between xl:rounded-2xl xl:px-3.5 xl:py-2'
                  : compactMode
                  ? 'mx-auto h-12 w-12 justify-center rounded-full p-0'
                  : 'w-full justify-between rounded-2xl px-3.5 py-2'
              )}
              aria-label='JW Home'
            >
              <span className='flex min-w-0 items-center'>
                <svg className='h-7 w-7 shrink-0 fill-current' viewBox='0 0 256 256' aria-hidden='true'>
                  <path d='M64 88c0-26.5 21.5-48 48-48h32c26.5 0 48 21.5 48 48v44c0 26.5-21.5 48-48 48h-22l-30 28v-28h-4c-13.3 0-24-10.7-24-24V88zm34 12a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm30 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm30 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24z' />
                </svg>
                <span
                  className={cn(
                    'ml-3 items-center truncate text-[18px] font-extrabold tracking-tight',
                    brandTextVisibleClass
                  )}
                >
                  {isZh ? '校园论坛' : 'JW Campus'}
                </span>
              </span>
              <span
                className={cn(
                  'ml-2 shrink-0 items-center rounded-full bg-main-accent/10 px-2 py-0.5 font-mono text-[10px] font-bold text-main-accent',
                  brandTextVisibleClass
                )}
              >
                CAMPUS.SPACE
              </span>
            </a>
          </Link>
        </h1>

        {/* 2. 中部核心导航（高视口均匀舒展、低视口如教室希沃白板下严格 shrink-0 保持自然高度并随侧栏滚动，零挤压重叠） */}
        <nav
          className={cn(
            'mb-1.5 flex w-full shrink-0 grow flex-col justify-evenly py-0.5',
            compactMode === undefined
              ? 'items-center xl:items-stretch'
              : compactMode
              ? 'items-center'
              : 'items-stretch'
          )}
        >
          {navLinks.map(({ ...linkData }) => (
            <SidebarLink
              {...linkData}
              compactMode={compactMode}
              badgeCount={
                linkData.href === '/notifications'
                  ? effectiveUnreadCount
                  : linkData.href === '/announcements'
                  ? announcementUnread
                  : 0
              }
              key={linkData.href}
            />
          ))}
          {effectiveUser && (
            <SidebarLink
              href={`/user/${username}`}
              username={username}
              linkName={t('nav.profile')}
              iconName='UserIcon'
              compactMode={compactMode}
            />
          )}
          {effectiveUser && (
            <SidebarLink
              href='/settings'
              linkName={isZh ? '设置和隐私' : 'Settings'}
              iconName='Cog8ToothIcon'
              compactMode={compactMode}
            />
          )}
          {(effectiveIsAdmin || effectiveIsSubAdmin) && (
            <SidebarLink
              href='/admin'
              linkName={
                effectiveIsAdmin
                  ? t('nav.admin')
                  : isZh
                  ? '子管理后台'
                  : 'Sub-Admin'
              }
              iconName='ShieldCheckIcon'
              compactMode={compactMode}
            />
          )}
          <MoreSettings compactMode={compactMode} />
        </nav>

        {/* 3. 底部操作栈：全宽发帖按钮 + 全宽日夜/语言工具栏 + 全宽个人卡片 */}
        <div
          className={cn(
            'flex w-full shrink-0 flex-col space-y-2 pt-1',
            compactMode === undefined
              ? 'items-center xl:items-stretch'
              : compactMode
              ? 'items-center'
              : 'items-stretch'
          )}
        >
          <Button
            className={cn(
              'flex shrink-0 items-center justify-center rounded-full bg-[#0F1419] text-base font-bold text-white shadow-sm transition transform hover:bg-[#272C30] active:scale-[0.98] dark:bg-[#EFF3F4] dark:text-black dark:hover:bg-[#D7DBDC]',
              compactMode === undefined
                ? 'h-[46px] w-[46px] xl:h-[46px] xl:w-full'
                : compactMode
                ? 'h-[46px] w-[46px]'
                : 'h-[46px] w-full'
            )}
            onClick={handleTweetClick}
          >
            <CustomIcon
              className={
                compactMode === undefined
                  ? 'block h-6 w-6 xl:hidden'
                  : compactMode
                  ? 'block h-6 w-6'
                  : 'hidden'
              }
              iconName='FeatherIcon'
            />
            <p
              className={
                compactMode === undefined
                  ? 'hidden xl:block'
                  : compactMode
                  ? 'hidden'
                  : 'block'
              }
            >
              {t('common.post')}
            </p>
          </Button>

          <LanguageSwitcher compactMode={compactMode} />

          {effectiveUser ? (
            <SidebarProfile compactMode={compactMode} />
          ) : !mounted ? (
            <div
              aria-hidden='true'
              className={cn(
                'flex shrink-0 items-center rounded-2xl px-3 py-2.5',
                compactMode === undefined
                  ? 'mx-auto h-12 w-12 justify-center p-0 xl:mx-0 xl:h-auto xl:w-full xl:justify-start xl:px-3 xl:py-2.5'
                  : compactMode
                  ? 'mx-auto h-12 w-12 justify-center p-0'
                  : 'w-full justify-start'
              )}
            >
              <div className='skeleton-shimmer h-10 w-10 shrink-0 rounded-full' />
              <div
                className={
                  compactMode === undefined
                    ? 'ml-3 hidden flex-1 flex-col space-y-1.5 xl:flex'
                    : compactMode
                    ? 'hidden'
                    : 'ml-3 flex flex-1 flex-col space-y-1.5'
                }
              >
                <div className='skeleton-shimmer h-3.5 w-20 rounded-md' />
                <div className='skeleton-shimmer h-3 w-14 rounded-md opacity-70' />
              </div>
            </div>
          ) : (
            <div className='w-full shrink-0'>
              <Button
                className='w-full truncate rounded-full bg-light-primary py-2.5 text-sm font-bold text-white transition hover:opacity-90 dark:bg-white dark:text-black'
                onClick={() => {
                  setAuthView('login');
                  setAuthModalOpen(true);
                }}
              >
                {compactMode ? (isZh ? '登' : 'In') : t('common.login_or_register')}
              </Button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
