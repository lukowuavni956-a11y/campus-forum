// src/lib/dom-scroll-guard.ts

const CHAT_LOCK_ATTR = 'data-xcampus-chat-lock';
const activeChatLocks = new Set<symbol>();
const activeModalLocks = new Set<symbol>();

export function normalizePathname(urlOrPath: string): string {
  const raw = (urlOrPath || '').split('#')[0].split('?')[0].trim();
  if (!raw || raw === '/') return '/home';
  return raw;
}

function syncMobileChatLockAttribute(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const onMessagesRoute = window.location.pathname.startsWith('/messages');
  if (activeChatLocks.size > 0 && onMessagesRoute) {
    document.documentElement.setAttribute(CHAT_LOCK_ATTR, 'true');
  } else {
    document.documentElement.removeAttribute(CHAT_LOCK_ATTR);
  }
}

/**
 * 仅在移动端 /messages 会话页通过 HTML data 属性配合 @media (max-width: 767px) CSS 锁定外层视口，
 * 绝不读写 documentElement.style.overflow / body.style.overflow，彻底杜绝与模态框的样式竞态锁死。
 */
export function acquireMobileChatScrollLock(): () => void {
  const token = Symbol('xcampus-mobile-chat-lock');
  activeChatLocks.add(token);
  syncMobileChatLockAttribute();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeChatLocks.delete(token);
    syncMobileChatLockAttribute();
    schedulePageScrollUnlockSweep();
  };
}

/**
 * 追踪当前真实打开的模态框数量；当最后一个模态框关闭或卸载时，自动清理一切可能残留的滚动锁与 inert 锁。
 */
export function registerOpenModal(): () => void {
  const token = Symbol('xcampus-open-modal');
  activeModalLocks.add(token);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeModalLocks.delete(token);
    if (activeModalLocks.size === 0) {
      ensurePageInteractiveAndScrollable();
      schedulePageScrollUnlockSweep();
    }
  };
}

export function hasActiveOpenModal(): boolean {
  if (activeModalLocks.size > 0) return true;
  if (typeof document === 'undefined') return false;

  const openNativeDialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]');
  for (let i = 0; i < openNativeDialogs.length; i += 1) {
    const dlg = openNativeDialogs[i];
    if (!dlg.closest('[data-home-keepalive="hidden"]')) {
      return true;
    }
  }
  return false;
}

/**
 * 兜底自愈：当没有活跃模态框时，解除任何因路由切换、Keep-Alive 隐藏、Headless UI / iOS 触摸锁竞态
 * 遗留的 html/body overflow:hidden、#__next inert/aria-hidden 以及内联 touch-action:none。
 */
export function ensurePageInteractiveAndScrollable(options?: {
  forceClearChatLock?: boolean;
}): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const onMessagesRoute = window.location.pathname.startsWith('/messages');
  if (options?.forceClearChatLock || !onMessagesRoute) {
    activeChatLocks.clear();
    document.documentElement.removeAttribute(CHAT_LOCK_ATTR);
  } else {
    syncMobileChatLockAttribute();
  }

  if (hasActiveOpenModal()) {
    return;
  }

  const nextRoot = document.getElementById('__next');
  if (nextRoot) {
    if ((nextRoot as any).inert) {
      (nextRoot as any).inert = false;
    }
    if (nextRoot.hasAttribute('inert')) {
      nextRoot.removeAttribute('inert');
    }
    if (nextRoot.getAttribute('aria-hidden') === 'true') {
      nextRoot.removeAttribute('aria-hidden');
    }
    if (nextRoot.style.pointerEvents === 'none') {
      nextRoot.style.pointerEvents = '';
    }
  }

  const htmlStyle = document.documentElement.style;
  if (htmlStyle.overflow === 'hidden') htmlStyle.overflow = '';
  if (htmlStyle.overflowY === 'hidden') htmlStyle.overflowY = '';
  if (htmlStyle.paddingRight) htmlStyle.paddingRight = '';
  if (htmlStyle.touchAction === 'none') htmlStyle.touchAction = '';

  if (document.body) {
    const bodyStyle = document.body.style;
    if (bodyStyle.overflow === 'hidden') bodyStyle.overflow = '';
    if (bodyStyle.overflowY === 'hidden') bodyStyle.overflowY = '';
    if (bodyStyle.paddingRight) bodyStyle.paddingRight = '';
    if (bodyStyle.overscrollBehavior === 'none') bodyStyle.overscrollBehavior = '';
    if (bodyStyle.pointerEvents === 'none') bodyStyle.pointerEvents = '';
    if (bodyStyle.touchAction === 'none') bodyStyle.touchAction = '';
  }

  // 清除 @headlessui/react handle-ios-locking 在触摸元素上临时写入却未及时还原的内联 touch-action: none
  const touchLockedNodes = document.querySelectorAll<HTMLElement>('[style*="touch-action"]');
  for (let i = 0; i < touchLockedNodes.length; i += 1) {
    const node = touchLockedNodes[i];
    if (node.style.touchAction === 'none') {
      node.style.touchAction = '';
    }
  }

  // 确保任何处于退场尾声或孤立残留的 headlessui-dialog 节点绝不拦截底层触摸与滚轮
  const residualDialogs = document.querySelectorAll<HTMLElement>('[id^="headlessui-dialog-"]');
  for (let i = 0; i < residualDialogs.length; i += 1) {
    residualDialogs[i].style.pointerEvents = 'none';
  }
}

export function schedulePageScrollUnlockSweep(options?: {
  forceClearChatLock?: boolean;
}): void {
  if (typeof window === 'undefined') return;
  ensurePageInteractiveAndScrollable(options);
  requestAnimationFrame(() => {
    ensurePageInteractiveAndScrollable(options);
  });
  window.setTimeout(() => {
    ensurePageInteractiveAndScrollable(options);
  }, 240);
}
