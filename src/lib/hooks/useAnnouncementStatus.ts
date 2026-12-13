// src/lib/hooks/useAnnouncementStatus.ts
// 公告未读数 + 当前弹窗公告 + 置顶公告已看版本本地/服务端同步
import useSWR, { mutate } from 'swr';
import { fetchJSON } from '@lib/fetch';

export const ANNOUNCEMENT_STATUS_KEY = '/api/announcements/status';
export const SESSION_HIDDEN_POPUP_SWR_KEY = 'xcampus:session-hidden-popup-key';

let sessionHiddenPopupKeyMemory: string | null = null;

export function hideAnnouncementPopupForSession(popupKey: string): void {
  sessionHiddenPopupKeyMemory = popupKey;
  void mutate(SESSION_HIDDEN_POPUP_SWR_KEY, popupKey, false);
}

const SEEN_PINNED_STORAGE_PREFIX = 'xcampus_seen_pinned_ann_';
const PIN_KEY_CLIENT_REGEX = /^\d+:\d+$/;
const SEEN_PINNED_LOCAL_MAX = 60;

export interface AnnouncementItem {
  id: number;
  title: string;
  content: string;
  images: string[];
  authorUid: string;
  author: { account: string; nickname: string; avatar: string };
  isPinned: boolean;
  isPopup: boolean;
  pinKey?: string | null;
  popupKey: string | null;
  createdAt: number;
  updatedAt: number;
}

interface AnnouncementStatus {
  success: boolean;
  loggedIn: boolean;
  unreadCount: number;
  popup: AnnouncementItem | null;
}

export function useAnnouncementStatus(): {
  unreadCount: number;
  popup: AnnouncementItem | null;
  loggedIn: boolean;
  loading: boolean;
  sessionHiddenPopupKey: string | null;
} {
  const { data, error } = useSWR<AnnouncementStatus>(
    ANNOUNCEMENT_STATUS_KEY,
    (url: string) => fetchJSON(url, { credentials: 'include' }) as Promise<AnnouncementStatus>,
    { refreshInterval: 3 * 60 * 1000, revalidateOnFocus: true, dedupingInterval: 10_000 }
  );
  const { data: sessionHiddenPopupKey } = useSWR<string | null>(
    SESSION_HIDDEN_POPUP_SWR_KEY,
    () => Promise.resolve(sessionHiddenPopupKeyMemory),
    {
      fallbackData: sessionHiddenPopupKeyMemory,
      revalidateOnFocus: false,
      revalidateOnReconnect: false
    }
  );
  return {
    unreadCount: data?.success ? Number(data.unreadCount) || 0 : 0,
    popup: data?.success ? data.popup || null : null,
    loggedIn: Boolean(data?.loggedIn),
    loading: data === undefined && !error,
    sessionHiddenPopupKey: sessionHiddenPopupKey ?? null
  };
}

/** 发布 / 已读 / 关闭弹窗后调用，立即刷新红点与弹窗 */
export function refreshAnnouncementStatus(): void {
  void mutate(ANNOUNCEMENT_STATUS_KEY);
}

function seenPinnedStorageKey(uid?: string | null): string {
  return `${SEEN_PINNED_STORAGE_PREFIX}${uid || 'guest'}`;
}

export function readSeenPinnedKeysLocal(uid?: string | null): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(seenPinnedStorageKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((k): k is string => typeof k === 'string' && PIN_KEY_CLIENT_REGEX.test(k));
  } catch {
    return [];
  }
}

export function recordSeenPinnedKeysLocal(uid: string | null | undefined, pinKeys: string[]): boolean {
  if (typeof window === 'undefined') return false;
  const valid = pinKeys.filter((k) => typeof k === 'string' && PIN_KEY_CLIENT_REGEX.test(k));
  if (valid.length === 0) return false;
  try {
    const current = readSeenPinnedKeysLocal(uid);
    const seen = new Set(current);
    let changed = false;
    for (const k of valid) {
      if (!seen.has(k)) {
        seen.add(k);
        current.push(k);
        changed = true;
      }
    }
    if (!changed) return false;
    const capped =
      current.length > SEEN_PINNED_LOCAL_MAX
        ? current.slice(current.length - SEEN_PINNED_LOCAL_MAX)
        : current;
    window.localStorage.setItem(seenPinnedStorageKey(uid), JSON.stringify(capped));
    return true;
  } catch {
    return false;
  }
}

export function markPinnedAnnouncementsSeenClient(
  uid: string | null | undefined,
  pinKeys: Array<string | null | undefined>
): void {
  const valid = pinKeys.filter((k): k is string => typeof k === 'string' && PIN_KEY_CLIENT_REGEX.test(k));
  if (valid.length === 0) return;
  recordSeenPinnedKeysLocal(uid, valid);
  if (typeof window !== 'undefined' && uid) {
    void fetch('/api/announcements/seen-pinned', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      keepalive: true,
      body: JSON.stringify({ pinKeys: valid })
    }).catch(() => undefined);
  }
}
