import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { Modal } from '@components/modal/modal';
import { HeroIcon } from '@components/ui/hero-icon';
import { useAuth } from '@lib/context/auth-context';
import { useAnnouncementStatus } from '@lib/hooks/useAnnouncementStatus';
import {
  markLocalVpnOnboardingDone,
  useVpnQuota
} from '@lib/hooks/useVpnQuota';

const ANNOUNCEMENT_DISMISSED_KEY = 'xcampus:dismissed-popup-key';
const ONBOARDING_STORAGE_PREFIX = 'xcampus:vpn-onboarding-done:';

function isAnnouncementPopupCurrentlyBlocking(
  popupKey: string | null | undefined,
  sessionHiddenPopupKey: string | null | undefined
): boolean {
  if (!popupKey) return false;
  if (sessionHiddenPopupKey === popupKey) return false;
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(ANNOUNCEMENT_DISMISSED_KEY) !== popupKey;
  } catch {
    return false;
  }
}

function readLocalOnboardingDone(uid: string): boolean {
  if (!uid || typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(`${ONBOARDING_STORAGE_PREFIX}${uid}`) === '1';
  } catch {
    return false;
  }
}

export function VpnOnboardingPopup(): JSX.Element | null {
  const { user, isAuthenticated } = useAuth();
  const router = useRouter();
  const {
    popup,
    loading: announcementLoading,
    sessionHiddenPopupKey
  } = useAnnouncementStatus();
  const { quota, markOnboarding } = useVpnQuota();
  const [mounted, setMounted] = useState(false);
  const [hiddenInSession, setHiddenInSession] = useState(false);

  const uid = user?.uid ?? user?.id ?? '';

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted || !isAuthenticated || !uid) return null;
  if (router.pathname === '/vpn') return null;
  if (hiddenInSession) return null;
  if (readLocalOnboardingDone(uid)) return null;

  if (announcementLoading) return null;
  if (isAnnouncementPopupCurrentlyBlocking(popup?.popupKey, sessionHiddenPopupKey)) {
    return null;
  }

  if (!quota || !quota.showOnboardingPopup || quota.hasUsedVpn) return null;

  const handleBackdropClose = (): void => {
    setHiddenInSession(true);
  };

  const handleDismiss = (): void => {
    setHiddenInSession(true);
    markLocalVpnOnboardingDone(uid);
    void markOnboarding('dismiss', 'popup');
  };

  const handleOpenDownloads = (): void => {
    setHiddenInSession(true);
    markLocalVpnOnboardingDone(uid);
    void markOnboarding('mark_used', 'download');
    void router.push('/vpn?download=1');
  };

  const handleTryWebVpn = (): void => {
    setHiddenInSession(true);
    markLocalVpnOnboardingDone(uid);
    void markOnboarding('mark_used', 'web');
    void router.push('/vpn?mode=web');
  };

  return (
    <Modal
      open={true}
      closeModal={handleBackdropClose}
      className='flex items-center justify-center p-4'
      modalClassName='relative w-full max-w-md overflow-hidden rounded-2xl bg-main-background p-6 shadow-2xl border border-light-border dark:border-dark-border'
    >
      <div className='flex items-start gap-3.5'>
        <div className='flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-main-accent/15 text-main-accent'>
          <HeroIcon iconName='GlobeAltIcon' className='h-6 w-6' />
        </div>
        <div className='min-w-0 flex-1'>
          <span className='inline-flex items-center rounded-full bg-main-accent/15 px-2.5 py-0.5 text-[11px] font-bold text-main-accent'>
            校园论坛 VPN 服务已开放
          </span>
          <h2 className='mt-1 text-lg font-extrabold text-light-primary dark:text-dark-primary'>
            Campus VPN 客户端与轻量网页版上线
          </h2>
        </div>
      </div>

      <div className='mt-4 space-y-2.5 text-sm leading-relaxed text-light-secondary dark:text-dark-secondary'>
        <div className='rounded-xl border-2 border-main-accent/40 bg-main-accent/[0.04] p-3'>
          <div className='flex items-center justify-between gap-2'>
            <p className='font-bold text-light-primary dark:text-dark-primary'>
              Campus VPN 客户端（Windows & 安卓）
            </p>
            <span className='shrink-0 rounded-full bg-main-accent px-2 py-0.5 text-[10px] font-bold text-white'>
              优先推荐
            </span>
          </div>
          <p className='mt-0.5 text-xs'>
            全系统稳定高速连接，支持所有软件与高清流媒体（绑定手机号享未认证 30 GB/月 · 校园认证 200 GB/月）。
          </p>
        </div>

        <div className='rounded-xl border border-light-border bg-light-primary/[0.02] p-3 dark:border-dark-border dark:bg-dark-primary/[0.03]'>
          <p className='font-bold text-light-primary dark:text-dark-primary'>
            多标签轻量网页版（浏览器应急使用）
          </p>
          <p className='mt-0.5 text-xs'>
            免装软件直接在浏览器内查阅资料，月度限额 1 GB，消耗流量与客户端实时同步。随时可在抽屉菜单「Campus VPN」打开。
          </p>
        </div>
      </div>

      <div className='mt-5 flex flex-col gap-2'>
        <button
          type='button'
          onClick={handleOpenDownloads}
          className='flex w-full items-center justify-center gap-2 rounded-full bg-main-accent px-5 py-2.5 text-sm font-bold text-white transition hover:brightness-95'
        >
          <HeroIcon iconName='ArrowDownTrayIcon' className='h-4 w-4' />
          <span>下载Campus VPN（优先推荐）</span>
        </button>

        <div className='flex items-center gap-2'>
          <button
            type='button'
            onClick={handleTryWebVpn}
            className='flex-1 rounded-full border border-light-border px-4 py-2 text-xs font-bold text-light-primary transition hover:border-main-accent hover:text-main-accent dark:border-dark-border dark:text-dark-primary'
          >
            进入网页版
          </button>
          <button
            type='button'
            onClick={handleDismiss}
            className='rounded-full px-4 py-2 text-xs font-bold text-light-secondary transition hover:text-light-primary dark:text-dark-secondary dark:hover:text-dark-primary'
          >
            我知道了，不再提醒
          </button>
        </div>
      </div>
    </Modal>
  );
}
