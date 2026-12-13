// src/lib/hooks/useAiQuotaRealtime.ts
// 全站共享的 AI 实时余额与手机号绑定状态订阅器（单实例去重请求 + AI 思考期高频实时刷新）
import { useEffect, useState, useCallback } from 'react';
import { useAuth } from '@lib/context/auth-context';
import { PHONE_BINDING_CHANGED_EVENT } from '@components/settings/phone-binding-section';
import type { ClientAiQuotaDto } from '@components/settings/ai-quota-section';

export const AI_QUOTA_REFRESH_EVENT = 'xcampus:refresh-ai-quota';
export const AI_PHONE_BIND_MODAL_EVENT = 'xcampus:require-ai-phone-binding';

export interface AiPhoneModalDetail {
  reason?: string;
}

export function openAiPhoneBindingModal(detail?: AiPhoneModalDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(AI_PHONE_BIND_MODAL_EVENT, { detail: detail || {} }));
}

export function triggerAiQuotaRefresh(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(AI_QUOTA_REFRESH_EVENT));
}

let cachedQuota: ClientAiQuotaDto | null = null;
let cachedForUid: string | null = null;
let inflightPromise: Promise<ClientAiQuotaDto | null> | null = null;
let activeBurstUntil = 0;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let globalListenersAttached = false;
const subscribers = new Set<(q: ClientAiQuotaDto | null) => void>();

function broadcast(next: ClientAiQuotaDto | null): void {
  cachedQuota = next;
  subscribers.forEach((fn) => {
    try {
      fn(next);
    } catch {
      // ignore subscriber errors
    }
  });
}

async function fetchQuotaNow(): Promise<ClientAiQuotaDto | null> {
  if (typeof window === 'undefined') return null;
  if (inflightPromise) return inflightPromise;

  inflightPromise = (async () => {
    try {
      const res = await fetch(`/api/users/ai-quota?_t=${Date.now()}`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'X-Background-Poll': '1' }
      });
      if (!res.ok) return cachedQuota;
      const data = await res.json().catch(() => null);
      if (data?.success && data.quota) {
        const next = data.quota as ClientAiQuotaDto;
        broadcast(next);
        return next;
      }
      return cachedQuota;
    } catch {
      return cachedQuota;
    } finally {
      inflightPromise = null;
    }
  })();

  return inflightPromise;
}

function scheduleNextPoll(): void {
  if (typeof window === 'undefined') return;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (subscribers.size === 0 || !cachedForUid) return;

  const isBurst = Date.now() < activeBurstUntil;
  const intervalMs = isBurst ? 2800 : 12000;

  pollTimer = setTimeout(async () => {
    if (document.visibilityState === 'visible' && subscribers.size > 0 && cachedForUid) {
      await fetchQuotaNow();
    }
    scheduleNextPoll();
  }, intervalMs);
}

/**
 * 当用户刚触发 @jw / @yhf 评论或私聊时调用，进入 2.8s 实时余额高频刷新窗口
 */
export function notifyAiUsageActivity(durationMs = 36000): void {
  if (typeof window === 'undefined') return;
  activeBurstUntil = Math.max(activeBurstUntil, Date.now() + durationMs);
  void fetchQuotaNow();
  scheduleNextPoll();
}

function ensureGlobalListeners(): void {
  if (globalListenersAttached || typeof window === 'undefined') return;
  globalListenersAttached = true;

  const handleImmediateRefresh = (): void => {
    if (subscribers.size > 0 && cachedForUid) {
      void fetchQuotaNow();
    }
  };

  const handleVisibility = (): void => {
    if (document.visibilityState === 'visible' && subscribers.size > 0 && cachedForUid) {
      void fetchQuotaNow();
      scheduleNextPoll();
    }
  };

  window.addEventListener(AI_QUOTA_REFRESH_EVENT, handleImmediateRefresh);
  window.addEventListener(PHONE_BINDING_CHANGED_EVENT, handleImmediateRefresh);
  window.addEventListener('focus', handleVisibility);
  document.addEventListener('visibilitychange', handleVisibility);
}

export function useAiQuotaRealtime(): {
  quota: ClientAiQuotaDto | null;
  loading: boolean;
  refreshQuota: () => Promise<ClientAiQuotaDto | null>;
} {
  const { user } = useAuth();
  const uid = user?.uid || user?.id || null;

  const [quota, setQuota] = useState<ClientAiQuotaDto | null>(() =>
    uid && cachedForUid === uid ? cachedQuota : null
  );
  const [loading, setLoading] = useState<boolean>(() => !(uid && cachedForUid === uid && cachedQuota));

  useEffect(() => {
    if (!uid) {
      cachedForUid = null;
      cachedQuota = null;
      setQuota(null);
      setLoading(false);
      return;
    }

    ensureGlobalListeners();

    if (cachedForUid !== uid) {
      cachedForUid = uid;
      cachedQuota = null;
      setQuota(null);
      setLoading(true);
    } else if (cachedQuota) {
      setQuota(cachedQuota);
      setLoading(false);
    }

    const listener = (next: ClientAiQuotaDto | null): void => {
      setQuota(next);
      setLoading(false);
    };

    subscribers.add(listener);
    void fetchQuotaNow().finally(() => {
      setLoading(false);
    });
    scheduleNextPoll();

    return () => {
      subscribers.delete(listener);
      if (subscribers.size === 0 && pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    };
  }, [uid]);

  const refreshQuota = useCallback(async () => {
    if (!uid) return null;
    return fetchQuotaNow();
  }, [uid]);

  return { quota, loading, refreshQuota };
}
