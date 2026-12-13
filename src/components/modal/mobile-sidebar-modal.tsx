// src/components/modal/mobile-sidebar-modal.tsx
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useAuth } from '@lib/context/auth-context';
import { useTheme } from '@lib/context/theme-context';
import { useI18n } from '@lib/i18n';
import { useModal } from '@lib/hooks/useModal';
import { useAnnouncementStatus } from '@lib/hooks/useAnnouncementStatus';
import { UserAvatar } from '@components/user/user-avatar';
import { HeroIcon } from '@components/ui/hero-icon';
import { VerifiedBadge } from '@components/ui/verified-badge';
import { Modal } from './modal';
import { ActionModal } from './action-modal';
import { DisplayModal } from './display-modal';
import type { IconName } from '@components/ui/hero-icon';
import type { NavLink } from '@components/sidebar/sidebar';
import type { User } from '@lib/types/user';

export type MobileNavLink = Omit<NavLink, 'canBeHidden'>;

type MobileSidebarModalProps = Pick<
  User,
  | 'name'
  | 'username'
  | 'verified'
  | 'verifiedType'
  | 'photoURL'
  | 'following'
  | 'followers'
  | 'coverPhotoURL'
> & {
  followingCount?: number;
  followersCount?: number;
  closeModal: () => void;
};

interface DrawerNavItem {
  href: string;
  labelZh: string;
  labelEn: string;
  iconName: IconName;
  badge?: string;
  badgeCount?: number;
  external?: boolean;
}

export function MobileSidebarModal({
  name,
  username,
  verified,
  verifiedType,
  photoURL,
  following = [],
  followers = [],
  followingCount,
  followersCount,
  closeModal
}: MobileSidebarModalProps): JSX.Element {
  const { user, signOut, isAdmin, isSubAdmin } = useAuth();
  const { unreadCount: announcementUnread } = useAnnouncementStatus();
  const { resolvedTheme, toggleTheme } = useTheme();
  const { locale, setLocale } = useI18n();
  const router = useRouter();
  const isZh = locale === 'zh';

  const {
    open: displayOpen,
    openModal: displayOpenModal,
    closeModal: displayCloseModal
  } = useModal();

  const {
    open: logOutOpen,
    openModal: logOutOpenModal,
    closeModal: logOutCloseModal
  } = useModal();

  const effectiveUsername = username || user?.account || user?.uid || '';
  const userLink = `/user/${effectiveUsername}`;

  const numFollowing =
    typeof followingCount === 'number'
      ? followingCount
      : typeof (user as any)?.followingCount === 'number'
      ? (user as any).followingCount
      : Array.isArray(following)
      ? following.length
      : 0;

  const numFollowers =
    typeof followersCount === 'number'
      ? followersCount
      : typeof (user as any)?.followersCount === 'number'
      ? (user as any).followersCount
      : Array.isArray(followers)
      ? followers.length
      : 0;

  const mainNavItems: DrawerNavItem[] = [
    {
      href: userLink,
      labelZh: '个人资料',
      labelEn: 'Profile',
      iconName: 'UserIcon'
    },
    {
      href: '/announcements',
      labelZh: '公告',
      labelEn: 'Announcements',
      iconName: 'MegaphoneIcon',
      badgeCount: announcementUnread
    },
    {
      href: '/study/?sso=1',
      labelZh: 'Campus Study',
      labelEn: 'Campus Study',
      iconName: 'AcademicCapIcon',
      badge: 'STUDY',
      external: true
    },
    {
      href: '/vpn',
      labelZh: 'Campus VPN',
      labelEn: 'Campus VPN',
      iconName: 'GlobeAltIcon',
      badge: 'VPN'
    },
    {
      href: '/streak',
      labelZh: '自动续火花',
      labelEn: 'Douyin Streak',
      iconName: 'FireIcon',
      badge: 'HOT'
    },
    {
      href: '/explore',
      labelZh: '探索动态',
      labelEn: 'Explore',
      iconName: 'HashtagIcon'
    },
    {
      href: '/clubs',
      labelZh: '社团',
      labelEn: 'Clubs',
      iconName: 'UserGroupIcon'
    },
    {
      href: '/bookmarks',
      labelZh: '书签',
      labelEn: 'Bookmarks',
      iconName: 'BookmarkIcon'
    },
    {
      href: '/trends',
      labelZh: '列表',
      labelEn: 'Lists',
      iconName: 'Bars3BottomLeftIcon'
    },
    {
      href: '/messages',
      labelZh: '加密私信',
      labelEn: 'Encrypted Chat',
      iconName: 'EnvelopeIcon',
      badge: 'E2EE'
    },
    {
      href: '/notifications',
      labelZh: '通知',
      labelEn: 'Notifications',
      iconName: 'BellIcon'
    }
  ];

  const handleNavigate = (href: string, external?: boolean) => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    closeModal();
    if (external && typeof window !== 'undefined') {
      window.location.assign(href);
      return;
    }
    void router.push(href);
  };

  const toggleLightDark = () => {
    toggleTheme();
  };

  return (
    <>
      <Modal
        className='items-center justify-center flex'
        modalClassName='max-w-xl bg-main-background w-full p-6 sm:p-8 rounded-2xl hover-animation mx-4'
        open={displayOpen}
        closeModal={displayCloseModal}
      >
        <DisplayModal closeModal={displayCloseModal} />
      </Modal>
      <Modal
        className='items-center justify-center flex'
        modalClassName='max-w-xs bg-main-background w-full p-8 rounded-2xl mx-4'
        open={logOutOpen}
        closeModal={logOutCloseModal}
      >
        <ActionModal
          useIcon
          focusOnMainBtn
          title={isZh ? '退出当前账号？' : 'Log out of JW?'}
          description={
            isZh
              ? '您可以随时重新登录。您的端到端加密私钥受 PIN 码保护。'
              : 'You can always log back in at any time. Your E2EE keys are protected by your PIN.'
          }
          mainBtnLabel={isZh ? '退出登录' : 'Log out'}
          action={async () => {
            logOutCloseModal();
            closeModal();
            await signOut();
          }}
          closeModal={logOutCloseModal}
        />
      </Modal>

      <div className='flex min-h-0 flex-1 flex-col overflow-hidden w-full bg-white dark:bg-black text-light-primary dark:text-dark-primary select-none'>
        {/* 1. 顶部个人信息区 */}
        <div className='shrink-0 px-5 pt-4 pb-3'>
          <div className='flex items-center justify-between'>
            <button
              type='button'
              onClick={() => handleNavigate(userLink)}
              className='rounded-full transition hover:opacity-90 active:scale-95'
            >
              <UserAvatar src={photoURL} alt={name} size={40} />
            </button>

            <button
              type='button'
              onClick={displayOpenModal}
              title={isZh ? '显示与语言设置' : 'Display & Language'}
              className='flex h-8 w-8 items-center justify-center rounded-full border border-light-border dark:border-dark-border text-light-primary dark:text-dark-primary hover:bg-light-primary/5 dark:hover:bg-dark-primary/10 transition'
            >
              <HeroIcon iconName='EllipsisHorizontalIcon' className='h-5 w-5 rotate-90' />
            </button>
          </div>

          <div
            onClick={() => handleNavigate(userLink)}
            className='mt-2.5 cursor-pointer'
          >
            <div className='flex items-center text-[17px] font-extrabold leading-tight text-light-primary dark:text-dark-primary'>
              <span className='mr-1.5 truncate'>{name}</span>
              <VerifiedBadge
                verified={verified ?? user?.verified}
                verifiedType={verifiedType ?? user?.verifiedType}
                className='h-4 w-4 shrink-0'
              />
            </div>
            <div className='text-[13px] text-light-secondary dark:text-dark-secondary truncate mt-0.5'>
              @{effectiveUsername}
            </div>
          </div>

          <div className='mt-2.5 flex items-center text-[13px]'>
            <Link href={`${userLink}/following`}>
              <a
                onClick={closeModal}
                className='mr-4 flex items-center hover:underline'
              >
                <span className='mr-1 font-bold text-light-primary dark:text-dark-primary'>
                  {numFollowing}
                </span>
                <span className='text-light-secondary dark:text-dark-secondary'>
                  {isZh ? '正在关注' : 'Following'}
                </span>
              </a>
            </Link>
            <Link href={`${userLink}/followers`}>
              <a
                onClick={closeModal}
                className='flex items-center hover:underline'
              >
                <span className='mr-1 font-bold text-light-primary dark:text-dark-primary'>
                  {numFollowers}
                </span>
                <span className='text-light-secondary dark:text-dark-secondary'>
                  {isZh ? '关注者' : 'Followers'}
                </span>
              </a>
            </Link>
          </div>
        </div>

        <div className='shrink-0 mx-5 border-b border-light-border dark:border-dark-border' />

        {/* 2. 中部核心导航列表（独立滚动容器 + shrink-0 自然高度，防止低高度视口挤压重叠） */}
        <nav className='flex min-h-0 flex-1 flex-col justify-start overflow-y-auto overscroll-contain px-3 py-1.5'>
          {mainNavItems.map((item) => (
            <button
              key={item.href}
              type='button'
              onClick={() => handleNavigate(item.href, item.external)}
              className='mb-0.5 flex min-h-[42px] w-full shrink-0 items-center justify-between rounded-xl px-3.5 py-2 text-left transition last:mb-0 hover:bg-light-primary/5 active:bg-light-primary/10 dark:hover:bg-dark-primary/10'
            >
              <div className='flex min-w-0 items-center'>
                <HeroIcon
                  iconName={item.iconName}
                  className='mr-4 h-[22px] w-[22px] shrink-0 text-light-primary dark:text-dark-primary'
                />
                <span className='truncate text-[17px] font-bold tracking-tight text-light-primary dark:text-dark-primary'>
                  {isZh ? item.labelZh : item.labelEn}
                </span>
              </div>
              {item.badgeCount && item.badgeCount > 0 ? (
                <span className='ml-2 shrink-0 min-w-[20px] rounded-full bg-accent-red px-1.5 py-0.5 text-center text-[11px] font-bold leading-4 text-white'>
                  {item.badgeCount > 99 ? '99+' : item.badgeCount}
                </span>
              ) : (
                item.badge && (
                  <span className='ml-2 shrink-0 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-mono font-bold text-emerald-600 dark:text-emerald-400'>
                    {item.badge}
                  </span>
                )
              )}
            </button>
          ))}

          {(isAdmin || isSubAdmin) && (
            <button
              type='button'
              onClick={() => handleNavigate('/admin')}
              className='mb-0.5 flex min-h-[42px] w-full shrink-0 items-center rounded-xl px-3.5 py-2 text-left transition last:mb-0 hover:bg-light-primary/5 active:bg-light-primary/10 dark:hover:bg-dark-primary/10'
            >
              <HeroIcon
                iconName='ShieldCheckIcon'
                className='mr-4 h-[22px] w-[22px] shrink-0 text-main-accent'
              />
              <span className='truncate text-[17px] font-bold tracking-tight text-light-primary dark:text-dark-primary'>
                {isAdmin
                  ? isZh
                    ? '管理员控制台'
                    : 'Admin Console'
                  : isZh
                  ? '子管理员控制台'
                  : 'Sub-Admin Console'}
              </span>
            </button>
          )}
        </nav>

        <div className='shrink-0 mx-5 border-b border-light-border dark:border-dark-border' />

        {/* 3. 底部设置和隐私（已整合修改登录密码与通信 PIN 码） */}
        <div
          className='shrink-0 px-3 pt-1.5 pb-4 space-y-0.5'
          style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
        >
          <button
            type='button'
            onClick={() => handleNavigate('/settings')}
            className='flex w-full items-center rounded-xl px-3.5 py-2 text-left text-[14px] font-medium text-light-primary dark:text-dark-primary hover:bg-light-primary/5 dark:hover:bg-dark-primary/10 transition'
          >
            <HeroIcon iconName='Cog8ToothIcon' className='mr-3.5 h-5 w-5 shrink-0' />
            <span>{isZh ? '设置和隐私' : 'Settings and privacy'}</span>
          </button>

          <a
            href='/JW.apk?v=1.4.0'
            download='JW.apk'
            className='flex w-full items-center rounded-xl px-3.5 py-2 text-left text-[14px] font-bold text-main-accent hover:bg-main-accent/10 transition'
          >
            <HeroIcon iconName='ArrowDownTrayIcon' className='mr-3.5 h-5 w-5 shrink-0' />
            <span className='truncate'>
              {isZh ? '下载 Campus Forum安卓客户端 (v1.4.0)' : 'Download JW Forum Android App (v1.4.0)'}
            </span>
          </a>

          <button
            type='button'
            onClick={logOutOpenModal}
            className='flex w-full items-center rounded-xl px-3.5 py-2 text-left text-[14px] font-medium text-accent-red hover:bg-accent-red/10 transition'
          >
            <HeroIcon iconName='ArrowRightOnRectangleIcon' className='mr-3.5 h-5 w-5 shrink-0' />
            <span>{isZh ? '退出登录' : 'Log out'}</span>
          </button>

          <div className='flex items-center justify-between px-3.5 pt-1.5'>
            <button
              type='button'
              onClick={toggleLightDark}
              title={isZh ? '切换日间/夜间模式' : 'Toggle Light/Dark theme'}
              className='rounded-full p-1.5 text-light-primary dark:text-dark-primary hover:bg-light-primary/10 dark:hover:bg-dark-primary/10 transition'
            >
              <HeroIcon
                iconName={resolvedTheme !== 'dark' ? 'SunIcon' : 'MoonIcon'}
                className='h-5 w-5'
              />
            </button>

            <button
              type='button'
              onClick={() => setLocale(isZh ? 'en' : 'zh')}
              className='rounded-full border border-light-border dark:border-dark-border px-3 py-1 text-xs font-bold text-light-secondary dark:text-dark-secondary hover:text-light-primary dark:hover:text-dark-primary transition'
            >
              {isZh ? 'EN / 中文' : '中文 / EN'}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
