// src/lib/hooks/useUnreadNotifications.ts
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { toast } from 'react-hot-toast';
import { useAuth } from '@lib/context/auth-context';
import { isUserActivelyPresent, onUserWakeUp } from '@lib/client/deviceGuard';
import { getActiveViewingChat } from '@lib/client/useE2EEMessaging';
import type { NotificationDTO } from '../../pages/api/notifications';

let sharedUnreadCount = 0;
let lastUnreadFetchAt = 0;
let lastForcedRefreshAt = 0;
let trailingForceTimer: ReturnType<typeof setTimeout> | null = null;
let unreadFetchSeq = 0;
let inflightUnreadPromise: Promise<NotificationDTO[] | null> | null = null;
const subscribers = new Set<(count: number) => void>();

function notifySubscribers(count: number): void {
  sharedUnreadCount = count;
  subscribers.forEach((fn) => fn(count));
}

export function useUnreadNotifications(): number {
  const { user, isAdmin } = useAuth();
  const router = useRouter();
  const { pathname } = router;
  const [unreadCount, setUnreadCount] = useState<number>(() => sharedUnreadCount);

  const uid = user?.uid || user?.id || '';

  useEffect(() => {
    subscribers.add(setUnreadCount);
    return () => {
      subscribers.delete(setUnreadCount);
    };
  }, []);

  const checkUnread = useCallback(
    async (force = false) => {
      if (!uid || typeof window === 'undefined') {
        notifySubscribers(0);
        return;
      }

      const storageKey = `xcampus_notif_seen_${uid}`;
      if (pathname === '/notifications') {
        localStorage.setItem(storageKey, String(Date.now()));
        notifySubscribers(0);
        return;
      }

      const now = Date.now();
      if (!force && now - lastUnreadFetchAt < 10000 && !inflightUnreadPromise) {
        return;
      }

      if (force) {
        // 防高频事件风暴：400ms 内的重复强制刷新自动合并为一次尾随拉取，避免并发打爆 /api/notifications
        if (now - lastForcedRefreshAt < 400) {
          if (!trailingForceTimer) {
            trailingForceTimer = setTimeout(() => {
              trailingForceTimer = null;
              void checkUnread(true);
            }, 450);
          }
          return;
        }
        lastForcedRefreshAt = now;
        inflightUnreadPromise = null;
      }

      try {
        let reqSeq = unreadFetchSeq;
        if (!inflightUnreadPromise) {
          reqSeq = ++unreadFetchSeq;
          lastUnreadFetchAt = now;
          const isBg = !isUserActivelyPresent();
          const activeChat = getActiveViewingChat(uid);
          const query = new URLSearchParams({ _t: String(now) });
          if (activeChat?.conversationId) {
            query.set('activeConvId', activeChat.conversationId);
          }
          if (activeChat?.peerUid) {
            query.set('activePeer', activeChat.peerUid);
          }
          const currentPromise = fetch(`/api/notifications?${query.toString()}`, {
            credentials: 'include',
            cache: 'no-store',
            ...(isBg
              ? ({
                  headers: { 'X-Background-Poll': '1' },
                  priority: 'low'
                } as Record<string, unknown>)
              : {})
          })
            .then((res) => (res.ok ? res.json() : null))
            .then((data) => (data && Array.isArray(data.notifications) ? data.notifications : null))
            .catch(() => null)
            .finally(() => {
              if (inflightUnreadPromise === currentPromise) {
                inflightUnreadPromise = null;
              }
            });
          inflightUnreadPromise = currentPromise;
        }

        const list = await inflightUnreadPromise;
        if (!list || reqSeq < unreadFetchSeq) return;

        // 总管理在线时，若检测到最新的子管理员操作推送（2 分钟内新产生且尚未弹窗提醒过），立即推送实时浮窗提醒
        if (isAdmin && typeof window !== 'undefined') {
          const latestSubAudit = list.find((n) => n.type === 'SUB_ADMIN_AUDIT');
          if (latestSubAudit && Date.now() - latestSubAudit.createdAt < 120_000) {
            const toastKey = `xcampus_sub_audit_toast_${uid}`;
            const prevToastId = localStorage.getItem(toastKey);
            if (prevToastId !== latestSubAudit.id) {
              localStorage.setItem(toastKey, latestSubAudit.id);
              const summary = (latestSubAudit.replyContent || '').replace(
                /^🛡️\s*子管理员操作推送：/,
                ''
              );
              toast(
                `🛡️ ${latestSubAudit.actor?.nickname || '子管理员'}：${summary || '执行了管控操作'}`,
                {
                  duration: 5500,
                  position: 'top-right'
                }
              );
            }
          }
        }

        const liveActiveChat = getActiveViewingChat(uid);
        const realItems = list.filter((n) => {
          if (n.type === 'SYSTEM') return false;
          if (n.type === 'MESSAGE') {
            if (n.isUnread === false) return false;
            if (liveActiveChat) {
              if (
                liveActiveChat.conversationId &&
                n.conversationId === liveActiveChat.conversationId
              ) {
                return false;
              }
              if (liveActiveChat.peerUid && !n.actor?.isAnonymous) {
                const targetPeer = liveActiveChat.peerUid.toLowerCase();
                if (
                  n.actor?.uid?.toLowerCase() === targetPeer ||
                  n.actor?.account?.toLowerCase() === targetPeer
                ) {
                  return false;
                }
              }
            }
          }
          return true;
        });
        const seenRaw = localStorage.getItem(storageKey);

        if (!seenRaw) {
          const sevenDaysAgo = Date.now() - 7 * 24 * 3600 * 1000;
          const count = realItems.filter(
            (n) => n.type === 'GROUP_INVITE' || n.createdAt >= sevenDaysAgo
          ).length;
          notifySubscribers(count);
          return;
        }

        const lastSeenAt = Number(seenRaw) || 0;
        const count = realItems.filter(
          (n) => n.type === 'GROUP_INVITE' || n.createdAt > lastSeenAt
        ).length;
        notifySubscribers(count);
      } catch {
        // 忽略网络抖动
      }
    },
    [uid, pathname, isAdmin]
  );

  useEffect(() => {
    if (!uid) {
      notifySubscribers(0);
      return;
    }

    if (pathname === '/notifications' && typeof window !== 'undefined') {
      localStorage.setItem(`xcampus_notif_seen_${uid}`, String(Date.now()));
      notifySubscribers(0);
    } else {
      void checkUnread(false);
    }

    const timer = setInterval(() => {
      if (isUserActivelyPresent()) {
        void checkUnread(false);
      }
    }, 20000);

    const handleRead = () => {
      if (typeof window !== 'undefined' && uid) {
        localStorage.setItem(`xcampus_notif_seen_${uid}`, String(Date.now()));
      }
      notifySubscribers(0);
    };

    const handleMessagesRead = () => {
      void checkUnread(true);
    };

    const handleActiveChatChanged = () => {
      if (sharedUnreadCount > 0) {
        void checkUnread(true);
      }
    };

    const handleFocus = () => {
      if (isUserActivelyPresent()) {
        void checkUnread(false);
      }
    };

    const unsubWake = onUserWakeUp(() => {
      void checkUnread(false);
    });

    window.addEventListener('x-campus:notifications-read', handleRead);
    window.addEventListener('x-campus:messages-read', handleMessagesRead);
    window.addEventListener('x-campus:active-chat-changed', handleActiveChatChanged);
    window.addEventListener('focus', handleFocus);
    return () => {
      clearInterval(timer);
      unsubWake();
      window.removeEventListener('x-campus:notifications-read', handleRead);
      window.removeEventListener('x-campus:messages-read', handleMessagesRead);
      window.removeEventListener('x-campus:active-chat-changed', handleActiveChatChanged);
      window.removeEventListener('focus', handleFocus);
    };
  }, [uid, pathname, checkUnread]);

  return unreadCount;
}

