// src/lib/hooks/useMobileVisualViewport.ts
import { useState, useEffect } from 'react';
import { acquireMobileChatScrollLock } from '@lib/dom-scroll-guard';

export interface MobileViewportState {
  isMobile: boolean;
  height: number | null;
  offsetTop: number;
}

/**
 * 锁定移动端聊天视口：解决手机端软键盘弹出时 iOS Safari / Android WebView
 * 自动把整个页面往上推导致顶部栏消失、看不到对方消息的问题。
 * 采用引用计数的 data-xcampus-chat-lock 属性 + 媒体查询 CSS，绝不直接改写内联 overflow。
 */
export function useMobileVisualViewport(lockScrollOnMobile: boolean): MobileViewportState {
  const [state, setState] = useState<MobileViewportState>({
    isMobile: false,
    height: null,
    offsetTop: 0
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;

    let rafId: number | null = null;

    const sync = () => {
      const mobile = window.innerWidth < 768;
      if (
        mobile &&
        lockScrollOnMobile &&
        window.location.pathname.startsWith('/messages') &&
        (window.scrollY !== 0 || window.scrollX !== 0)
      ) {
        window.scrollTo(0, 0);
      }

      const vv = window.visualViewport;
      const nextHeight = vv ? Math.round(vv.height) : window.innerHeight;
      const nextOffsetTop = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;

      setState((prev) => {
        if (
          prev.isMobile === mobile &&
          prev.height === nextHeight &&
          prev.offsetTop === nextOffsetTop
        ) {
          return prev;
        }
        return {
          isMobile: mobile,
          height: nextHeight,
          offsetTop: nextOffsetTop
        };
      });
    };

    const scheduleSync = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(sync);
    };

    sync();

    const vv = window.visualViewport;
    window.addEventListener('resize', scheduleSync, { passive: true });
    window.addEventListener('scroll', scheduleSync, { passive: true });
    vv?.addEventListener('resize', scheduleSync);
    vv?.addEventListener('scroll', scheduleSync);

    const releaseChatLock = lockScrollOnMobile ? acquireMobileChatScrollLock() : null;
    if (
      lockScrollOnMobile &&
      window.innerWidth < 768 &&
      window.location.pathname.startsWith('/messages')
    ) {
      window.scrollTo(0, 0);
    }

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('scroll', scheduleSync);
      vv?.removeEventListener('resize', scheduleSync);
      vv?.removeEventListener('scroll', scheduleSync);
      releaseChatLock?.();
    };
  }, [lockScrollOnMobile]);

  return state;
}
