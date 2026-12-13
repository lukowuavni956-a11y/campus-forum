// src/lib/feed-impressions.ts
import { useEffect } from 'react';

type SeenTuple = [count: number, lastSeenSec: number, clicked: 0 | 1];
type SeenStoreMap = Record<string, SeenTuple>;

const STORAGE_PREFIX = 'jw_feed_seen_v1_';
const PREF_PREFIX = 'jw_reduce_dup_recs_v1_';
const MAX_LOCAL_SEEN_IDS = 800;
const DWELL_MS = 260;

export function readReduceDuplicatePref(
  uid?: string | null,
  serverUserPref?: boolean
): boolean {
  if (typeof serverUserPref === 'boolean') {
    if (typeof window !== 'undefined' && uid) {
      try {
        window.localStorage.setItem(`${PREF_PREFIX}${uid}`, serverUserPref ? '1' : '0');
      } catch {}
    }
    return serverUserPref;
  }
  if (typeof window === 'undefined') return false;
  try {
    const val = window.localStorage.getItem(`${PREF_PREFIX}${uid || 'anon'}`);
    return val === '1';
  } catch {
    return false;
  }
}

export function writeReduceDuplicatePref(uid: string | undefined | null, enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${PREF_PREFIX}${uid || 'anon'}`, enabled ? '1' : '0');
  } catch {}
  window.dispatchEvent(
    new CustomEvent('x-campus:rec-pref-changed', {
      detail: { reduceDuplicateRecs: enabled, uid: uid || '' }
    })
  );
}

let memoryCacheKey = '';
let memoryStore: SeenStoreMap | null = null;
const pendingSeenSet = new Set<string>();
const pendingClickedSet = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let pageLifecycleBound = false;

function getStorageKey(uid?: string | null): string {
  return `${STORAGE_PREFIX}${uid || 'anon'}`;
}

function loadSeenStore(uid?: string | null): SeenStoreMap {
  if (typeof window === 'undefined') return {};
  const key = getStorageKey(uid);
  if (memoryStore && memoryCacheKey === key) {
    return memoryStore;
  }
  memoryCacheKey = key;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      memoryStore = {};
      return memoryStore;
    }
    const parsed = JSON.parse(raw);
    memoryStore = parsed && typeof parsed === 'object' ? (parsed as SeenStoreMap) : {};
    return memoryStore;
  } catch {
    memoryStore = {};
    return memoryStore;
  }
}

function persistSeenStore(uid?: string | null): void {
  if (typeof window === 'undefined' || !memoryStore) return;
  const key = getStorageKey(uid);
  try {
    const entries = Object.entries(memoryStore);
    if (entries.length > MAX_LOCAL_SEEN_IDS) {
      entries.sort((a, b) => (b[1]?.[1] || 0) - (a[1]?.[1] || 0));
      const trimmed: SeenStoreMap = {};
      for (let i = 0; i < MAX_LOCAL_SEEN_IDS; i++) {
        const [k, v] = entries[i];
        trimmed[k] = v;
      }
      memoryStore = trimmed;
    }
    window.localStorage.setItem(key, JSON.stringify(memoryStore));
  } catch {
    // 忽略隐私模式配额限制
  }
}

export function flushPendingImpressions(useBeacon = false): void {
  if (typeof window === 'undefined') return;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingSeenSet.size === 0 && pendingClickedSet.size === 0) return;

  const tweetIds = Array.from(pendingSeenSet).slice(0, 100);
  const clickedIds = Array.from(pendingClickedSet).slice(0, 60);
  pendingSeenSet.clear();
  pendingClickedSet.clear();

  const body = JSON.stringify({ tweetIds, clickedIds });

  if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const ok = navigator.sendBeacon('/api/posts/impressions', body);
      if (ok) return;
    } catch {}
  }

  void fetch('/api/posts/impressions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    keepalive: true,
    body
  }).catch(() => {});
}

function scheduleFlush(): void {
  if (typeof window === 'undefined') return;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushPendingImpressions(false);
  }, 1800);
}

function ensurePageLifecycleListeners(): void {
  if (typeof window === 'undefined' || pageLifecycleBound) return;
  pageLifecycleBound = true;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPendingImpressions(true);
    }
  });
  window.addEventListener('pagehide', () => {
    flushPendingImpressions(true);
  });
}

/**
 * 标记帖子已在信息流视口中看过（或已点击进入详情）
 */
export function markTweetsSeen(
  tweetIds: string[],
  clicked = false,
  uid?: string | null
): void {
  if (typeof window === 'undefined' || !Array.isArray(tweetIds) || tweetIds.length === 0) {
    return;
  }
  ensurePageLifecycleListeners();

  const store = loadSeenStore(uid);
  const nowSec = Math.floor(Date.now() / 1000);
  let dirty = false;

  for (const rawId of tweetIds) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || id.length > 64 || !/^[\w-]+$/.test(id)) continue;

    const prev = store[id];
    if (!prev) {
      store[id] = [1, nowSec, clicked ? 1 : 0];
      dirty = true;
    } else {
      const nextCount = nowSec - prev[1] > 8 ? Math.min(99, (prev[0] || 1) + 1) : prev[0] || 1;
      const nextClicked: 0 | 1 = prev[2] === 1 || clicked ? 1 : 0;
      if (nextCount !== prev[0] || nowSec !== prev[1] || nextClicked !== prev[2]) {
        store[id] = [nextCount, nowSec, nextClicked];
        dirty = true;
      }
    }

    pendingSeenSet.add(id);
    if (clicked) {
      pendingClickedSet.add(id);
    }
  }

  if (dirty) {
    persistSeenStore(uid);
  }
  scheduleFlush();
}

/**
 * 在用户触发下拉刷新 / 手动刷新前的瞬间，立即捕获当前屏幕视口内正在展示的帖子记为已看过
 */
export function captureCurrentlyVisibleTweets(uid?: string | null): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const vh = window.innerHeight || document.documentElement.clientHeight || 800;
  const articles = document.querySelectorAll<HTMLElement>('article[data-tweet-id]');
  const visibleIds: string[] = [];

  articles.forEach((el) => {
    const tid = el.getAttribute('data-tweet-id');
    if (!tid) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    // 排除顶栏遮挡区域与底栏外区域，取实际处于屏幕可视区内的高度
    const visibleTop = Math.max(rect.top, 64);
    const visibleBottom = Math.min(rect.bottom, vh - 56);
    const visibleHeight = visibleBottom - visibleTop;
    if (visibleHeight >= Math.min(96, rect.height * 0.45)) {
      visibleIds.push(tid);
    }
  });

  if (visibleIds.length > 0) {
    markTweetsSeen(visibleIds, false, uid);
  }
}

/**
 * 提取近期已看过的帖子 ID 列表作为轻量级请求头 (X-Seen-Posts)，
 * 使首屏与下拉刷新无需额外等待 RTT，游客与登录用户均可立即过滤刚看过的内容
 */
export function getRecentSeenHeaderValue(uid?: string | null, maxIds = 160): string {
  if (typeof window === 'undefined') return '';
  const store = loadSeenStore(uid);
  const entries = Object.entries(store);
  if (entries.length === 0) return '';

  entries.sort((a, b) => (b[1]?.[1] || 0) - (a[1]?.[1] || 0));
  const ids: string[] = [];
  for (let i = 0; i < entries.length && ids.length < maxIds; i++) {
    const id = entries[i][0];
    if (/^[\w-]+$/.test(id)) {
      ids.push(id);
    }
  }
  return ids.join(',');
}

/**
 * 生成新的探索随机种子
 */
export function generateFeedSeed(): number {
  return Math.floor(Math.random() * 2147483640) + 1;
}

/**
 * 视口真实停留曝光监听 Hook：帖子卡片进入视口可见比例达标并停留满 260ms 即记为已看过
 */
export function useFeedImpressionObserver(
  active: boolean,
  uid?: string | null,
  watchDep?: unknown
): void {
  useEffect(() => {
    if (!active || typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const timers = new Map<string, ReturnType<typeof setTimeout>>();

    const observer = new IntersectionObserver(
      (entries) => {
        const vh = window.innerHeight || 800;
        for (const entry of entries) {
          const tid = (entry.target as HTMLElement).getAttribute('data-tweet-id');
          if (!tid) continue;

          // 兼容普通短帖（比例 >= 0.35）与长图文大卡片（可视像素高度 >= 210px）
          const enoughVisible =
            entry.isIntersecting &&
            (entry.intersectionRatio >= 0.35 ||
              entry.intersectionRect.height >= Math.min(210, vh * 0.36));

          if (enoughVisible) {
            if (!timers.has(tid)) {
              const timer = setTimeout(() => {
                timers.delete(tid);
                markTweetsSeen([tid], false, uid);
              }, DWELL_MS);
              timers.set(tid, timer);
            }
          } else {
            const existing = timers.get(tid);
            if (existing) {
              clearTimeout(existing);
              timers.delete(tid);
            }
          }
        }
      },
      {
        threshold: [0, 0.2, 0.38, 0.65],
        rootMargin: '-56px 0px -48px 0px'
      }
    );

    const observedElements = new WeakSet<Element>();
    const scanAndObserve = () => {
      const nodes = document.querySelectorAll('article[data-tweet-id]');
      nodes.forEach((node) => {
        if (!observedElements.has(node)) {
          observedElements.add(node);
          observer.observe(node);
        }
      });
    };

    scanAndObserve();

    const mutationObserver = new MutationObserver(() => {
      scanAndObserve();
    });
    mutationObserver.observe(document.body, { childList: true, subtree: true });

    return () => {
      mutationObserver.disconnect();
      observer.disconnect();
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, [active, uid, watchDep]);
}
