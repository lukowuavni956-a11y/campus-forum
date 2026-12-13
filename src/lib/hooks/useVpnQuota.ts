import { useCallback, useEffect } from 'react';
import useSWR, { mutate } from 'swr';
import { useAuth } from '@lib/context/auth-context';

export const VPN_QUOTA_SWR_KEY = '/api/vpn/quota';
const LEGACY_AUTH_TOKEN_KEY = 'xcampus_auth_token';

export interface VpnQuotaPayload {
  success: boolean;
  uid: string;
  account: string;
  nickname: string;
  phoneBound: boolean;
  phoneMasked: string | null;
  phoneBoundAt: number | null;
  phoneBindUrl: string;
  verified: boolean;
  verifiedType: string | null;
  tierLabel: string;
  monthKey: string;
  uploadBytes: number;
  downloadBytes: number;
  usedBytes: number;
  limitBytes: number;
  limitGb: number;
  remainingBytes: number;
  exceeded: boolean;
  webUploadBytes: number;
  webDownloadBytes: number;
  webUsedBytes: number;
  webLimitBytes: number;
  webLimitGb: number;
  webRemainingBytes: number;
  webExceeded: boolean;
  hasUsedVpn: boolean;
  showOnboardingPopup: boolean;
}

export interface WebSessionResponse {
  success: boolean;
  ticket: string;
  expiresAt: number;
  appUrl: string;
  quota: VpnQuotaPayload;
}

function clearLegacyPlaintextAuthToken(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

function buildJsonHeaders(): Record<string, string> {
  clearLegacyPlaintextAuthToken();
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
}

async function fetchVpnQuota(url: string): Promise<VpnQuotaPayload | null> {
  clearLegacyPlaintextAuthToken();
  const res = await fetch(url, {
    method: 'GET',
    credentials: 'include',
    headers: {
      Accept: 'application/json'
    }
  });
  if (!res.ok) return null;
  const data = (await res.json()) as Partial<VpnQuotaPayload>;
  if (!data || !data.success || !data.uid) return null;
  return data as VpnQuotaPayload;
}

export function formatBytesReadable(bytes: number): string {
  const safe = Math.max(0, Number(bytes) || 0);
  const gb = safe / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = safe / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  const kb = safe / 1024;
  return `${kb.toFixed(0)} KB`;
}

export function getVpnOnboardingStorageKey(uid: string): string {
  return `xcampus:vpn-onboarding-done:${uid}`;
}

export function markLocalVpnOnboardingDone(uid: string): void {
  if (!uid || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getVpnOnboardingStorageKey(uid), '1');
  } catch {
    // ignore storage errors
  }
}

export function useVpnQuota(pollIntervalMs = 0): {
  quota: VpnQuotaPayload | null;
  loading: boolean;
  refreshQuota: () => Promise<VpnQuotaPayload | null | undefined>;
  createWebSession: () => Promise<WebSessionResponse>;
  markOnboarding: (action: 'dismiss' | 'mark_used', source?: string) => Promise<void>;
} {
  const { user, isAuthenticated } = useAuth();
  const uid = user?.uid ?? user?.id ?? '';

  useEffect(() => {
    clearLegacyPlaintextAuthToken();
  }, []);

  const swrKey = isAuthenticated && uid ? `${VPN_QUOTA_SWR_KEY}?uid=${encodeURIComponent(uid)}` : null;

  const { data, isValidating } = useSWR<VpnQuotaPayload | null>(swrKey, () => fetchVpnQuota(VPN_QUOTA_SWR_KEY), {
    refreshInterval: pollIntervalMs,
    revalidateOnFocus: true,
    dedupingInterval: 5000
  });

  const refreshQuota = useCallback(async (): Promise<VpnQuotaPayload | null | undefined> => {
    if (!swrKey) return null;
    return mutate(swrKey);
  }, [swrKey]);

  const createWebSession = useCallback(async (): Promise<WebSessionResponse> => {
    const res = await fetch('/api/vpn/web-session', {
      method: 'POST',
      credentials: 'include',
      headers: buildJsonHeaders(),
      body: JSON.stringify({})
    });
    const json = (await res.json().catch(() => ({}))) as Partial<WebSessionResponse> & {
      message?: string;
    };
    if (!res.ok || !json.success || !json.ticket || !json.appUrl) {
      throw new Error(json.message ?? '获取网页代理授权会话失败');
    }
    if (uid) {
      markLocalVpnOnboardingDone(uid);
    }
    if (swrKey && json.quota) {
      void mutate(swrKey, json.quota, false);
    }
    return json as WebSessionResponse;
  }, [swrKey, uid]);

  const markOnboarding = useCallback(
    async (action: 'dismiss' | 'mark_used', source = 'popup'): Promise<void> => {
      if (uid) {
        markLocalVpnOnboardingDone(uid);
      }
      try {
        const res = await fetch('/api/vpn/onboarding', {
          method: 'POST',
          credentials: 'include',
          headers: buildJsonHeaders(),
          body: JSON.stringify({ action, source })
        });
        const json = (await res.json().catch(() => null)) as VpnQuotaPayload | null;
        if (swrKey && json && json.success) {
          void mutate(swrKey, json, false);
        } else if (swrKey) {
          void mutate(swrKey);
        }
      } catch {
        // ignore network hiccup; local key already set
      }
    },
    [swrKey, uid]
  );

  return {
    quota: data ?? null,
    loading: Boolean(swrKey && data === undefined && isValidating),
    refreshQuota,
    createWebSession,
    markOnboarding
  };
}
