// src/components/layout/main-layout.tsx
import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { motion } from 'framer-motion';
import { SWRConfig } from 'swr';
import { Toaster } from 'react-hot-toast';
import { fetchJSON } from '@lib/fetch';
import { WindowContextProvider } from '@lib/context/window-context';
import { Sidebar } from '@components/sidebar/sidebar';
import { BottomNav } from '@components/sidebar/bottom-nav';
import { Modal } from '@components/modal/modal';
import { AuthModal } from '@components/modal/auth-modal';
import { Input } from '@components/input/input';
import { HeroIcon } from '@components/ui/hero-icon';
import { QuickChatDock } from '@components/chat/quick-chat-dock';
import { AnnouncementPopup } from '@components/announcement/announcement-popup';
import { VpnOnboardingPopup } from '@components/vpn/vpn-onboarding-popup';
import { useAuth } from '@lib/context/auth-context';
import { useModal } from '@lib/hooks/useModal';
import {
  useResizableChatPanes,
  PaneResizeHandle
} from '@lib/hooks/useResizableChatPanes';
import {
  setSavedHomeScrollY,
  getSavedHomeScrollY,
  saveFeedScrollSnapshot,
  getFeedScrollSnapshot,
  restoreFeedScrollPosition,
  lockScrollCapture,
  recordInAppNavigation
} from '@lib/scroll-restoration';
import {
  ensurePageInteractiveAndScrollable,
  schedulePageScrollUnlockSweep
} from '@lib/dom-scroll-guard';
import type { ReactNode } from 'react';
import type { DefaultToastOptions } from 'react-hot-toast';
import type { LayoutProps } from './common-layout';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const toastOptions: DefaultToastOptions = {
  style: {
    color: 'white',
    borderRadius: '8px',
    backgroundColor: '#0F1419'
  },
  success: { duration: 3000 }
};

export function MainLayout({ children }: LayoutProps): JSX.Element {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const { pathname, asPath } = router;
  const { open, openModal, closeModal } = useModal();
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [guardBlockingGuest, setGuardBlockingGuest] = useState(false);

  // 全站永久登录门禁：未登录访客访问任何内部页面一律强制跳回 / 登录页，绝不渲染站内侧栏或内容
  useEffect(() => {
    if (authLoading || user) {
      setGuardBlockingGuest(false);
      return;
    }
    setGuardBlockingGuest(true);
    void router.replace('/');
  }, [authLoading, user, router]);

  const { widths: paneWidths, updatePaneWidth, resetPaneWidth } =
    useResizableChatPanes();

  const isHomePage = pathname === '/home' || pathname === '/';
  const isUserProfilePage = pathname.startsWith('/user/');
  const isTweetDetailPage = pathname.startsWith('/tweet/');
  const isMessagesPage = pathname.startsWith('/messages');
  const isVpnPage = pathname === '/vpn';
  const isFullViewportPage = isMessagesPage || isVpnPage;
  const shouldAnimatePage = isTweetDetailPage || isUserProfilePage;

  // 对个人主页同一用户的子标签切换 (/user/xxx, /user/xxx/likes 等) 共享同一个过渡 key，避免切换 Tab 时整页重播入场动画
  const routeMotionKey = isUserProfilePage
    ? `/user/${String(router.query.id || '')}`
    : isTweetDetailPage
    ? `/tweet/${String(router.query.id || '')}`
    : asPath;

  // Keep-Alive 缓存主信息流子树：进入帖子详情或个人主页时不卸载 /home DOM，返回时 0ms 原位恢复
  const homeChildrenRef = useRef<ReactNode>(null);
  if (isHomePage && children) {
    homeChildrenRef.current = children;
  }

  const isNavigatingAwayRef = useRef(false);
  const prevIsHomeRef = useRef(isHomePage);

  useEffect(() => {
    const handleRouteChangeStart = (url: string) => {
      const targetIsHome =
        url === '/home' || url === '/' || url.startsWith('/home?') || url.startsWith('/?');
      const currentY = typeof window !== 'undefined' ? window.scrollY : 0;

      if (isHomePage && !targetIsHome) {
        isNavigatingAwayRef.current = true;
        const existingHomeSnap = getFeedScrollSnapshot('/home');
        if (
          currentY > 0 &&
          (!existingHomeSnap || Date.now() - existingHomeSnap.updatedAt > 800)
        ) {
          saveFeedScrollSnapshot('/home');
        }
      } else if (!isHomePage && url !== asPath && !isMessagesPage) {
        const existingSnap = getFeedScrollSnapshot(asPath);
        if (currentY > 0 && (!existingSnap || Date.now() - existingSnap.updatedAt > 800)) {
          saveFeedScrollSnapshot(asPath);
        }
      }

      lockScrollCapture(750);
    };
    const handleRouteChangeComplete = (url: string) => {
      isNavigatingAwayRef.current = false;
      recordInAppNavigation();
      schedulePageScrollUnlockSweep({
        forceClearChatLock: !url.startsWith('/messages')
      });
    };
    const handleRouteChangeError = () => {
      isNavigatingAwayRef.current = false;
      schedulePageScrollUnlockSweep();
    };

    router.events.on('routeChangeStart', handleRouteChangeStart);
    router.events.on('routeChangeComplete', handleRouteChangeComplete);
    router.events.on('routeChangeError', handleRouteChangeError);
    return () => {
      router.events.off('routeChangeStart', handleRouteChangeStart);
      router.events.off('routeChangeComplete', handleRouteChangeComplete);
      router.events.off('routeChangeError', handleRouteChangeError);
    };
  }, [router.events, isHomePage, asPath, isMessagesPage]);

  // 监听系统物理返回 (popstate) 与浏览器往返缓存恢复 (pageshow)，自愈一切异常滚动锁与 inert 锁
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleRecover = () => {
      schedulePageScrollUnlockSweep();
    };
    window.addEventListener('popstate', handleRecover);
    window.addEventListener('pageshow', handleRecover);
    return () => {
      window.removeEventListener('popstate', handleRecover);
      window.removeEventListener('pageshow', handleRecover);
    };
  }, []);

  useEffect(() => {
    if (!isHomePage) return;
    const handleScroll = () => {
      if (isNavigatingAwayRef.current) return;
      if (window.location.pathname === '/home' || window.location.pathname === '/') {
        setSavedHomeScrollY(window.scrollY);
      }
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [isHomePage]);

  useIsomorphicLayoutEffect(() => {
    // 在布局阶段第一时间解除聊天页滚动锁与任何残留的模态框锁，确保返回主页首帧即可顺畅滚动与恢复位置
    ensurePageInteractiveAndScrollable({
      forceClearChatLock: !isMessagesPage
    });

    const wasHome = prevIsHomeRef.current;
    prevIsHomeRef.current = isHomePage;

    if (isHomePage && !wasHome) {
      lockScrollCapture(750);
      const targetY = getSavedHomeScrollY();
      if (targetY > 0) {
        window.scrollTo({ top: targetY, behavior: 'auto' });
      }
      restoreFeedScrollPosition('/home');
    }
  }, [isHomePage, isMessagesPage]);

  const handleFabClick = () => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    openModal();
  };

  if (authLoading || guardBlockingGuest || !user) {
    return <div className='min-h-screen w-full bg-main-background' />;
  }

  return (
    <div
      className={`flex justify-center w-full bg-main-background text-light-primary dark:text-dark-primary transition-colors duration-200 ${
        isFullViewportPage ? 'h-screen max-h-screen overflow-hidden' : 'min-h-screen'
      }`}
    >
      <WindowContextProvider>
        <div
          className={`flex w-full ${
            isFullViewportPage
              ? 'h-full max-w-none justify-center overflow-x-auto'
              : 'min-h-screen max-w-[1440px] 2xl:max-w-[1580px] justify-between'
          }`}
        >
          <Sidebar customWidth={isMessagesPage ? paneWidths.sidebarWidth : undefined} />
          {isMessagesPage && (
            <PaneResizeHandle
              paneKey='sidebarWidth'
              currentWidth={paneWidths.sidebarWidth}
              onResize={updatePaneWidth}
              onReset={resetPaneWidth}
              title='左右拖拽调整左侧导航栏宽度（双击恢复默认）'
            />
          )}
          <SWRConfig
            value={{
              fetcher: fetchJSON,
              revalidateOnFocus: false,
              dedupingInterval: 15000
            }}
          >
            {homeChildrenRef.current && (
              <div
                data-home-keepalive={isHomePage ? 'active' : 'hidden'}
                aria-hidden={!isHomePage}
                className={
                  isHomePage ? 'flex flex-1 justify-between min-w-0' : 'hidden'
                }
              >
                {homeChildrenRef.current}
              </div>
            )}
            {!isHomePage &&
              (shouldAnimatePage ? (
                <motion.div
                  key={routeMotionKey}
                  initial={{ opacity: 0, x: 14 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{
                    duration: 0.24,
                    ease: [0.22, 1, 0.36, 1]
                  }}
                  className='flex flex-1 justify-between min-w-0'
                >
                  {children}
                </motion.div>
              ) : isFullViewportPage ? (
                children
              ) : (
                <div className='flex flex-1 justify-between min-w-0'>
                  {children}
                </div>
              ))}
          </SWRConfig>
        </div>

        {/* 移动端底部常驻 5 项导航 */}
        <BottomNav />

        {/* 桌面端常驻右下角快捷私信坞 (F09) */}
        {!isVpnPage && <QuickChatDock />}

        {/* 在主界面 (/home 或 /) 以及个人资料页 (/user/*) 显示移动端右下角浮动发帖小加号按钮 */}
        {(isHomePage || isUserProfilePage) && !open && (
          <button
            type='button'
            onClick={handleFabClick}
            aria-label='New Post'
            className='fixed bottom-20 right-4 z-20 flex h-14 w-14 items-center justify-center rounded-full 
                       shadow-lg transition transform active:scale-95 md:hidden
                       bg-[#0F1419] text-white hover:bg-[#272C30] dark:bg-[#EFF3F4] dark:text-black dark:hover:bg-[#D7DBDC]'
          >
            <HeroIcon iconName='PlusIcon' className='h-7 w-7' />
          </button>
        )}

        {/* 全屏发帖模态框 */}
        <Modal
          className='p-0 flex items-stretch justify-center'
          modalClassName='bg-main-background w-screen h-screen h-[100dvh] min-h-screen max-w-none m-0 rounded-none flex flex-col overflow-y-auto'
          open={open}
          closeModal={closeModal}
        >
          <Input modal closeModal={closeModal} />
        </Modal>

        <AuthModal
          open={authModalOpen}
          initialView='login'
          closeModal={() => setAuthModalOpen(false)}
        />

        {/* 全站公告弹窗（管理员设置的弹窗公告） */}
        <AnnouncementPopup />

        {/* 未使用过 VPN 的登录用户独立提醒弹窗（与公告弹窗错峰互斥） */}
        <VpnOnboardingPopup />
      </WindowContextProvider>

      <Toaster
        position='bottom-center'
        toastOptions={toastOptions}
        containerClassName='mb-14 xs:mb-0'
      />
    </div>
  );
}
