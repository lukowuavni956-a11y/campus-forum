// src/lib/scroll-restoration.ts
import type { NextRouter } from 'next/router';

export interface ScrollSnapshot {
  routeKey: string;
  scrollY: number;
  tweetId?: string;
  viewportOffsetTop?: number;
  updatedAt: number;
}

const STORAGE_PREFIX = 'xcampus_scroll_snap_v1:';
const HOME_SCROLL_KEY = 'xcampus_home_scroll_y_v1';
const memorySnapshots = new Map<string, ScrollSnapshot>();
let savedHomeScrollY = 0;

// 路由切换与恢复期间的滚动捕获保护锁：防止页面切换/DOM 隐藏/返回瞬间产生的 scrollY=0 事件覆盖真实快照
let scrollCaptureLockedUntil = 0;

// 记录站内客户端路由跳转深度，用于左上角返回按钮安全判断 router.back() 或回退 /home
let inAppNavigationDepth = 0;
let popstateInFlightUntil = 0;

// 当前正在执行的异步滚动恢复清理句柄，避免重复调用相互竞争
let activeRestoreCleanup: (() => void) | null = null;

let popstateGuardAttached = false;

function ensureGlobalPopstateGuard(): void {
  if (typeof window === 'undefined' || popstateGuardAttached) return;
  popstateGuardAttached = true;
  // 在捕获阶段第一时间锁定滚动采样，彻底拦截浏览器后退/手势滑回瞬间触发的原生 scroll(0) 事件
  window.addEventListener(
    'popstate',
    () => {
      popstateInFlightUntil = Date.now() + 600;
      inAppNavigationDepth = Math.max(0, inAppNavigationDepth - 1);
      lockScrollCapture(750);
    },
    true
  );
}

ensureGlobalPopstateGuard();

export function lockScrollCapture(durationMs = 600): void {
  const until = Date.now() + Math.max(0, durationMs);
  if (until > scrollCaptureLockedUntil) {
    scrollCaptureLockedUntil = until;
  }
}

export function isScrollCaptureLocked(): boolean {
  return Date.now() < scrollCaptureLockedUntil;
}

export function recordInAppNavigation(): void {
  if (Date.now() < popstateInFlightUntil) {
    popstateInFlightUntil = 0;
    return;
  }
  inAppNavigationDepth += 1;
}

export function canGoBackInApp(): boolean {
  return inAppNavigationDepth > 0;
}

/**
 * 统一的左上角返回处理：锁定滚动采样，优先执行站内历史后退，直接打开落地页时平滑回退至主页
 */
export function navigateBackSmart(router: NextRouter, fallbackHref = '/home'): void {
  lockScrollCapture(750);
  if (canGoBackInApp()) {
    router.back();
    return;
  }
  if (
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    window.history.length > 1 &&
    document.referrer &&
    document.referrer.startsWith(window.location.origin)
  ) {
    router.back();
    return;
  }
  void router.push(fallbackHref, undefined, { scroll: false });
}

export function normalizeRouteKey(asPath: string): string {
  if (!asPath) return '/home';
  const clean = (asPath.split('#')[0] || '/home').trim();
  if (
    clean === '/' ||
    clean === '/home' ||
    clean.startsWith('/?') ||
    clean.startsWith('/home?')
  ) {
    return '/home';
  }
  return clean;
}

/**
 * 查找当前可见页面中的目标帖子卡片（自动跳过 Keep-Alive 隐藏的 /home 子树与 display:none 节点）
 */
export function findVisibleTweetCard(tweetId: string): HTMLElement | null {
  if (typeof document === 'undefined' || !tweetId) return null;
  const candidates = document.querySelectorAll<HTMLElement>('article[data-tweet-id]');
  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i];
    if (el.getAttribute('data-tweet-id') !== tweetId) continue;
    if (el.closest('[data-home-keepalive="hidden"]')) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return el;
    }
  }
  return null;
}

export function setSavedHomeScrollY(
  y: number,
  options?: { force?: boolean; preserveSnapshot?: boolean }
): void {
  ensureGlobalPopstateGuard();
  const normalized = Math.max(0, Math.round(y));

  if (!options?.force) {
    if (isScrollCaptureLocked()) {
      return;
    }
    // 防御布局瞬时折叠导致的单帧断崖归零（如 1500 -> 0）；真实手指/滚轮滚回顶部必经过中间帧，主动刷新则传 force: true
    if (normalized <= 5 && savedHomeScrollY > 260) {
      return;
    }
  }

  savedHomeScrollY = normalized;

  if (!options?.preserveSnapshot) {
    const existing = memorySnapshots.get('/home');
    // 仅当用户在主页真实手动滚动远离原锚点（且距离上次点击快照已超过 800ms）时，同步最新 scrollY
    if (
      existing &&
      Date.now() - existing.updatedAt > 800 &&
      Math.abs(existing.scrollY - normalized) > 120
    ) {
      const updated: ScrollSnapshot = {
        routeKey: '/home',
        scrollY: normalized,
        updatedAt: Date.now()
      };
      memorySnapshots.set('/home', updated);
      if (typeof window !== 'undefined') {
        try {
          sessionStorage.setItem(`${STORAGE_PREFIX}/home`, JSON.stringify(updated));
        } catch {}
      }
    }
  }

  if (typeof window !== 'undefined') {
    try {
      sessionStorage.setItem(HOME_SCROLL_KEY, String(normalized));
    } catch {}
  }
}

export function getSavedHomeScrollY(): number {
  if (savedHomeScrollY > 0) return savedHomeScrollY;
  const snap = getFeedScrollSnapshot('/home');
  if (snap && snap.scrollY > 0) {
    savedHomeScrollY = snap.scrollY;
    return snap.scrollY;
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = sessionStorage.getItem(HOME_SCROLL_KEY);
      if (raw) {
        const parsed = Number(raw);
        if (!Number.isNaN(parsed) && parsed > 0) {
          savedHomeScrollY = parsed;
          return parsed;
        }
      }
    } catch {}
  }
  return 0;
}

/**
 * 在点击帖子卡片或头像/昵称进入详情页/主页前保存当前列表页的滚动位置与点击的帖子锚点
 */
export function saveFeedScrollSnapshot(
  asPath: string,
  tweetId?: string,
  explicitViewportTop?: number
): void {
  if (typeof window === 'undefined') return;
  ensureGlobalPopstateGuard();
  const routeKey = normalizeRouteKey(asPath);
  const currentScrollY = Math.max(0, Math.round(window.scrollY));

  let viewportOffsetTop = explicitViewportTop;
  if (viewportOffsetTop === undefined && tweetId) {
    const el = findVisibleTweetCard(tweetId);
    if (el) {
      viewportOffsetTop = Math.round(el.getBoundingClientRect().top);
    }
  }

  const snapshot: ScrollSnapshot = {
    routeKey,
    scrollY: currentScrollY,
    tweetId: tweetId || undefined,
    viewportOffsetTop: tweetId ? viewportOffsetTop : undefined,
    updatedAt: Date.now()
  };

  memorySnapshots.set(routeKey, snapshot);

  if (routeKey === '/home') {
    setSavedHomeScrollY(currentScrollY, { force: true, preserveSnapshot: true });
  }

  try {
    sessionStorage.setItem(`${STORAGE_PREFIX}${routeKey}`, JSON.stringify(snapshot));
  } catch {
    // 忽略隐私模式 sessionStorage 异常
  }
}

export function getFeedScrollSnapshot(asPath: string): ScrollSnapshot | null {
  const routeKey = normalizeRouteKey(asPath);
  const mem = memorySnapshots.get(routeKey);
  if (mem) return mem;

  if (typeof window !== 'undefined') {
    try {
      const raw = sessionStorage.getItem(`${STORAGE_PREFIX}${routeKey}`);
      if (raw) {
        const parsed = JSON.parse(raw) as ScrollSnapshot;
        if (parsed && typeof parsed.scrollY === 'number') {
          memorySnapshots.set(routeKey, parsed);
          return parsed;
        }
      }
    } catch {}
  }
  return null;
}

export function clearFeedScrollSnapshot(asPath: string): void {
  const routeKey = normalizeRouteKey(asPath);
  if (routeKey === '/home') {
    setSavedHomeScrollY(0, { force: true, preserveSnapshot: true });
  }
  memorySnapshots.delete(routeKey);
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem(`${STORAGE_PREFIX}${routeKey}`);
    } catch {}
  }
}

/**
 * 将列表页恢复到上次离开时的精确位置（优先对齐可见目标帖子的视口偏移，兜底使用 scrollY）
 */
export function restoreFeedScrollPosition(asPath: string): boolean {
  if (typeof window === 'undefined') return false;
  ensureGlobalPopstateGuard();
  const routeKey = normalizeRouteKey(asPath);
  const snapshot = getFeedScrollSnapshot(routeKey);
  if (!snapshot) return false;

  // 超过 30 分钟的陈旧快照自动忽略
  if (Date.now() - snapshot.updatedAt > 30 * 60 * 1000) {
    return false;
  }

  if (activeRestoreCleanup) {
    activeRestoreCleanup();
    activeRestoreCleanup = null;
  }

  lockScrollCapture(700);

  const targetTweetId = snapshot.tweetId;
  const targetViewportTop = snapshot.viewportOffsetTop;
  const targetScrollY = snapshot.scrollY;
  const startedAt = Date.now();

  let userInterrupted = false;
  let newTouchStartY: number | null = null;

  // 仅当恢复开始后发生全新的手指按下并滑动超过 14px，或恢复 180ms 后发生明显滚轮滚动时才视为用户主动接管
  // 彻底避免手机端点击返回/侧滑返回残留的 touchmove 或触控板惯性 wheel 提前中断滚动恢复
  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length > 0) {
      newTouchStartY = e.touches[0].clientY;
    }
  };
  const onTouchMove = (e: TouchEvent) => {
    if (newTouchStartY !== null && e.touches.length > 0) {
      if (Math.abs(e.touches[0].clientY - newTouchStartY) > 14) {
        userInterrupted = true;
      }
    }
  };
  const onWheel = (e: WheelEvent) => {
    if (Date.now() - startedAt > 180 && Math.abs(e.deltaY) > 8) {
      userInterrupted = true;
    }
  };

  window.addEventListener('touchstart', onTouchStart, { passive: true });
  window.addEventListener('touchmove', onTouchMove, { passive: true });
  window.addEventListener('wheel', onWheel, { passive: true });

  const applyScroll = () => {
    if (userInterrupted) return;
    const currentBrowserKey = normalizeRouteKey(
      `${window.location.pathname}${window.location.search}`
    );
    if (currentBrowserKey !== routeKey) return;

    if (targetTweetId) {
      const el = findVisibleTweetCard(targetTweetId);
      if (el) {
        const rect = el.getBoundingClientRect();
        // 兼容长图/多图高卡片（最高可达 900px+），允许卡片顶部在视口上方合理负偏移处原位对齐
        const minAllowedTop = -Math.max(1100, Math.round(rect.height) - 32);
        const maxAllowedTop = Math.max(120, window.innerHeight - 36);
        const desiredTop =
          typeof targetViewportTop === 'number' &&
          targetViewportTop >= minAllowedTop &&
          targetViewportTop <= maxAllowedTop
            ? targetViewportTop
            : 108;
        const delta = rect.top - desiredTop;
        if (Math.abs(delta) > 2) {
          const nextY = Math.max(0, Math.round(window.scrollY + delta));
          window.scrollTo({
            top: nextY,
            behavior: 'auto'
          });
          if (routeKey === '/home') {
            savedHomeScrollY = nextY;
          }
        }
        return;
      }
    }

    if (targetScrollY > 0 && Math.abs(window.scrollY - targetScrollY) > 3) {
      window.scrollTo({
        top: targetScrollY,
        behavior: 'auto'
      });
      if (routeKey === '/home') {
        savedHomeScrollY = targetScrollY;
      }
    }
  };

  applyScroll();
  let raf2 = 0;
  const raf1 = requestAnimationFrame(() => {
    applyScroll();
    raf2 = requestAnimationFrame(() => {
      applyScroll();
    });
  });
  const t1 = setTimeout(applyScroll, 45);
  const t2 = setTimeout(applyScroll, 120);
  const t3 = setTimeout(() => {
    applyScroll();
    cleanup();
  }, 240);

  function cleanup(): void {
    cancelAnimationFrame(raf1);
    cancelAnimationFrame(raf2);
    clearTimeout(t1);
    clearTimeout(t2);
    clearTimeout(t3);
    window.removeEventListener('touchstart', onTouchStart);
    window.removeEventListener('touchmove', onTouchMove);
    window.removeEventListener('wheel', onWheel);
    if (activeRestoreCleanup === cleanup) {
      activeRestoreCleanup = null;
    }
  }

  activeRestoreCleanup = cleanup;
  return true;
}
