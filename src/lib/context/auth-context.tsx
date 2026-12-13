// src/lib/context/auth-context.tsx
import { useState, useEffect, useContext, createContext, useMemo, useCallback } from 'react';
import { toast } from 'react-hot-toast';
import { clearActiveCryptoCache, ensureGlobalE2EEKeySync } from '@lib/client/crypto';
import {
  initClientActivityGuard,
  isUserActivelyPresent,
  onUserWakeUp,
  getRawVisibleForegroundMs,
  buildClientGuardHeaders
} from '@lib/client/deviceGuard';
import type { ReactNode } from 'react';
import type { User } from '@lib/types/user';
import type { Bookmark } from '@lib/types/bookmark';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface Step1RegisterData {
  account: string;
  password: string;
  nickname: string;
  avatar?: string;
}

export interface Step2RegisterData {
  step1Token?: string;
  birthday: string;
  grade: string;
  className: string;
  class?: string;
  publicKey?: string;
  publicKeyFingerprint?: string;
  privateKeyPkcs8?: string;
}

interface AuthApiResponse {
  success: boolean;
  user?: User;
  error?: string;
  message?: string;
  code?: string;
  step1Token?: string;
}

export interface AuthContextType {
  user: User | null;
  status: AuthStatus;
  loading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isSubAdmin: boolean;
  isModerator: boolean;
  isMuted: boolean;
  isBanned: boolean;
  error: Error | null;
  randomSeed: string;
  userBookmarks: Bookmark[] | null;
  login: (accountOrUid: string, password: string) => Promise<User>;
  register: (step1Data: Step1RegisterData, step2Data: Step2RegisterData) => Promise<User>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<User | null>;
  updateFollowingOptimistic: (targetUid: string, isFollowing: boolean) => void;
  // 兼容别名
  signIn: (accountOrUid: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextType | null>(null);

const AUTH_TOKEN_KEY = 'xcampus_auth_token';
const AUTH_USER_KEY = 'xcampus_auth_user';

export function normalizeUserObject(raw: any): User {
  if (!raw || typeof raw !== 'object') return raw;
  const uid = String(raw.uid || raw.id || '');
  const accountStr = String(raw.account || raw.username || '');
  const isAdminFlag = Boolean(
    raw.isAdmin ||
      raw.is_admin === 1 ||
      raw.role === 'admin' ||
      accountStr.toLowerCase() === 'admin' ||
      uid === '10000001'
  );
  const isSubAdminFlag = Boolean(
    !isAdminFlag &&
      !raw.isBanned &&
      raw.is_banned !== 1 &&
      (raw.isSubAdmin || raw.is_sub_admin === 1 || raw.role === 'sub_admin')
  );
  const rawVerType = String(raw.verifiedType ?? raw.verified_type ?? '')
    .trim()
    .toLowerCase();
  const resolvedVerifiedType =
    rawVerType === 'blue' || rawVerType === 'black' || rawVerType === 'gold'
      ? rawVerType
      : rawVerType === 'none'
      ? null
      : raw.verified === true || raw.verified === 1
      ? 'blue'
      : isAdminFlag && raw.verified !== false && raw.verified !== 0
      ? 'gold'
      : null;

  return {
    ...raw,
    id: uid,
    uid,
    isAdmin: isAdminFlag,
    isSubAdmin: isSubAdminFlag,
    name: raw.name || raw.nickname || raw.account || uid,
    nickname: raw.nickname || raw.name || raw.account || uid,
    username: raw.username || raw.account || uid,
    account: raw.account || raw.username || uid,
    photoURL: raw.photoURL || raw.avatarUrl || raw.avatar || '/assets/avatars/default.png',
    avatar: raw.avatar || raw.avatarUrl || raw.photoURL || '/assets/avatars/default.png',
    avatarUrl: raw.avatarUrl || raw.avatar || raw.photoURL || '/assets/avatars/default.png',
    following: Array.isArray(raw.following) ? raw.following : [],
    followers: Array.isArray(raw.followers) ? raw.followers : [],
    verified: Boolean(resolvedVerifiedType),
    verifiedType: resolvedVerifiedType,
    bio: raw.bio ?? '',
    location: raw.location ?? 'Campus',
    website: raw.website ?? '',
    pinnedTweet: raw.pinnedTweet ?? null,
    coverPhotoURL: raw.coverPhotoURL ?? null
  } as User;
}

export function persistClientAuthSession(userObj?: any, token?: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) {
      window.localStorage.setItem(AUTH_TOKEN_KEY, token);
    }
    if (userObj) {
      const normalized = normalizeUserObject(userObj);
      window.localStorage.setItem(AUTH_USER_KEY, JSON.stringify(normalized));
    }
  } catch {
    // 忽略存储异常
  }
}

export function clearClientAuthSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(AUTH_TOKEN_KEY);
    window.localStorage.removeItem(AUTH_USER_KEY);
    window.localStorage.removeItem('jw_home_feed_snap_v1');
  } catch {
    // 忽略存储异常
  }
}

export function getStoredAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

function getStoredAuthUser(): User | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(AUTH_USER_KEY);
    if (!raw) return null;
    return normalizeUserObject(JSON.parse(raw));
  } catch {
    return null;
  }
}

// 挂载全局 fetch 拦截器：自动注入鉴权 Token、多通道设备/硬件指纹头，并对空闲后台轮询自动降级优先级且不续期在线心跳
if (typeof window !== 'undefined' && !(window as any).__xcampusFetchPatched) {
  (window as any).__xcampusFetchPatched = true;
  initClientActivityGuard();
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith('/api/') || urlStr.includes('/api/')) {
      const method = String(
        init?.method || (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const token = getStoredAuthToken();
      const headers = new Headers(init?.headers || {});
      if (token && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${token}`);
      }

      const guardHeaders = buildClientGuardHeaders(method);
      for (const [hk, hv] of Object.entries(guardHeaders)) {
        if (hv && !headers.has(hk)) {
          headers.set(hk, hv);
        }
      }

      const isPassiveEndpoint =
        method === 'GET' &&
        (urlStr.includes('/api/notifications') ||
          urlStr.includes('/api/messages/conversations') ||
          urlStr.includes('/api/messages/typing'));

      if (isPassiveEndpoint && !isUserActivelyPresent() && !headers.has('X-Background-Poll')) {
        headers.set('X-Background-Poll', '1');
      }

      const isLowPriorityBg = headers.get('X-Background-Poll') === '1';
      const nextInit: RequestInit = {
        ...init,
        headers,
        credentials: init?.credentials ?? 'include',
        ...(isLowPriorityBg && !('priority' in (init || {}))
          ? ({ priority: 'low' } as Record<string, unknown>)
          : {})
      };

      const res = await originalFetch(input, nextInit);
      if (
        res.status === 401 &&
        getStoredAuthUser() &&
        !urlStr.includes('/api/auth/login') &&
        !urlStr.includes('/api/auth/register') &&
        !urlStr.includes('/api/auth/change-password')
      ) {
        window.dispatchEvent(new CustomEvent('x-campus:session-revoked'));
      } else if (res.status === 403 && getStoredAuthUser()) {
        res
          .clone()
          .json()
          .then((payload) => {
            const errCode = payload?.code || payload?.error?.code;
            if (errCode === 'PHONE_BINDING_REQUIRED') {
              const errMsg =
                typeof payload?.error === 'string'
                  ? payload.error
                  : typeof payload?.error?.message === 'string'
                  ? payload.error.message
                  : undefined;
              window.dispatchEvent(
                new CustomEvent('xcampus:require-ai-phone-binding', {
                  detail: { reason: errMsg }
                })
              );
            }
          })
          .catch(() => {});
      }
      return res;
    }
    return originalFetch(input, init);
  };
}

export function AuthContextProvider({ children }: { children: ReactNode }): JSX.Element {
  const [user, setUser] = useState<User | null>(null);
  const [userBookmarks, setUserBookmarks] = useState<Bookmark[] | null>([]);
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [error, setError] = useState<Error | null>(null);

  const fetchSession = useCallback(async (force = false): Promise<User | null> => {
    const cachedUser = getStoredAuthUser();
    const cachedToken = getStoredAuthToken();
    const now = Date.now();

    if (typeof window !== 'undefined' && !force && cachedUser && !isUserActivelyPresent()) {
      (window as any).__xcampusLastFgMs = getRawVisibleForegroundMs();
      return cachedUser;
    }

    if (!force && cachedUser && (window as any).__xcampusLastAuthCheckAt && now - (window as any).__xcampusLastAuthCheckAt < 10000) {
      return cachedUser;
    }
    let fgDeltaParam = '?fgSec=0';
    if (typeof window !== 'undefined') {
      (window as any).__xcampusLastAuthCheckAt = now;
      const currentFgMs = getRawVisibleForegroundMs();
      const prevFgMs =
        typeof (window as any).__xcampusLastFgMs === 'number'
          ? (window as any).__xcampusLastFgMs
          : currentFgMs;
      (window as any).__xcampusLastFgMs = currentFgMs;
      const deltaSec = isUserActivelyPresent()
        ? Math.max(0, Math.min(120, Math.round((currentFgMs - prevFgMs) / 1000)))
        : 0;
      fgDeltaParam = `?fgSec=${deltaSec}`;
    }
    try {
      if (!cachedUser) {
        setStatus('loading');
      }
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (cachedToken) {
        headers.Authorization = `Bearer ${cachedToken}`;
      }
      const res = await fetch(`/api/auth/me${fgDeltaParam}`, {
        headers,
        credentials: 'include'
      });
      if (res.ok) {
        const data = (await res.json()) as AuthApiResponse & User & { token?: string };
        const userData = normalizeUserObject(data.user ?? data);
        persistClientAuthSession(userData, data.token || cachedToken || undefined);
        setUser(userData);
        setUserBookmarks([]);
        setStatus('authenticated');
        return userData;
      }
      // 仅当服务端明确返回 401/403/404 时才清理登录态
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        clearClientAuthSession();
        clearActiveCryptoCache();
        setUser(null);
        setUserBookmarks(null);
        setStatus('unauthenticated');
        return null;
      }
      if (cachedUser) {
        setUser(cachedUser);
        setStatus('authenticated');
        return cachedUser;
      }
      setUser(null);
      setStatus('unauthenticated');
      return null;
    } catch (err: unknown) {
      const e = err instanceof Error ? err : new Error(String(err));
      setError(e);
      if (cachedUser) {
        setUser(cachedUser);
        setStatus('authenticated');
        return cachedUser;
      }
      setUser(null);
      setUserBookmarks(null);
      setStatus('unauthenticated');
      return null;
    }
  }, []);

  useEffect(() => {
    const cached = getStoredAuthUser();
    if (cached) {
      setUser(cached);
      setStatus('authenticated');
    }
    void fetchSession(true);
  }, [fetchSession]);

  // 登录态就绪后后台自动静默同步/自愈 E2EE 端到端密钥环（让未打开私信页的老用户也能自动完成注册私钥托管备份）
  useEffect(() => {
    const targetUid = user?.uid || user?.id;
    if (status !== 'authenticated' || !targetUid) return;
    const targetAccount = user?.account || user?.username;
    const timer = setTimeout(() => {
      void ensureGlobalE2EEKeySync(targetUid, targetAccount);
    }, 350);
    return () => clearTimeout(timer);
  }, [status, user?.uid, user?.id, user?.account, user?.username]);

  // 监听跨设备改密强制踢下线事件 + 周期性在线心跳校验
  useEffect(() => {
    let lastNotified = 0;
    const handleSessionRevoked = () => {
      const hadUser = Boolean(getStoredAuthUser());
      clearClientAuthSession();
      clearActiveCryptoCache();
      setUser(null);
      setUserBookmarks(null);
      setStatus('unauthenticated');
      void fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
      const now = Date.now();
      if (hadUser && now - lastNotified > 4000) {
        lastNotified = now;
        toast.error('您的账号密码已变更或登录已失效，当前设备已下线，请重新登录', {
          duration: 5000
        });
      }
    };

    const handleVisibilityOrFocus = () => {
      if (isUserActivelyPresent() && getStoredAuthUser()) {
        void fetchSession(false);
      }
    };

    const unsubWake = onUserWakeUp(() => {
      if (getStoredAuthUser()) {
        (window as any).__xcampusLastFgMs = getRawVisibleForegroundMs();
        void fetchSession(false);
      }
    });

    const timer = setInterval(() => {
      if (isUserActivelyPresent() && getStoredAuthUser()) {
        void fetchSession(false);
      } else if (typeof window !== 'undefined') {
        // 处于后台标签页或超过 3 分钟无交互挂机时，推进前台游标并停止发送心跳，使挂机账号自然转为离线
        (window as any).__xcampusLastFgMs = getRawVisibleForegroundMs();
      }
    }, 25000);

    window.addEventListener('x-campus:session-revoked', handleSessionRevoked);
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      clearInterval(timer);
      unsubWake();
      window.removeEventListener('x-campus:session-revoked', handleSessionRevoked);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [fetchSession]);

  const login = async (accountOrUid: string, password: string): Promise<User> => {
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ accountOrUid, password })
      });
      const data = (await res.json()) as AuthApiResponse & { token?: string };
      if (!res.ok || !data.success) {
        if (res.status === 403 || data.code === 'ACCOUNT_BANNED' || (data.error && data.error.includes('封禁'))) 
          throw new Error(data.error ?? '该账号已被管理员封禁，无法登录');
        
        throw new Error(data.error ?? data.message ?? '登录失败，请检查账号密码');
      }

      if (data.user?.isBanned) 
        throw new Error('该账号已被管理员封禁，无法登录');
      

      if (!data.user) 
        throw new Error('登录响应数据异常');
      

      const authenticatedUser: User = normalizeUserObject(data.user);
      persistClientAuthSession(authenticatedUser, data.token);
      setUser(authenticatedUser);
      setUserBookmarks([]);
      setStatus('authenticated');
      return authenticatedUser;
    } catch (err: unknown) {
      const e = err instanceof Error ? err : new Error(String(err));
      setError(e);
      if (!user) setStatus('unauthenticated');
      throw e;
    }
  };

  const register = async (
    step1Data: Step1RegisterData,
    step2Data: Step2RegisterData
  ): Promise<User> => {
    setError(null);
    try {
      let step1Token = step2Data.step1Token;
      if (!step1Token) {
        const s1Res = await fetch('/api/auth/register/step1', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(step1Data)
        });
        const s1Json = (await s1Res.json()) as AuthApiResponse;
        if (!s1Res.ok || !s1Json.success) 
          throw new Error(s1Json.error ?? '第一步注册失败');
        
        step1Token = s1Json.step1Token;
      }

      const s2Res = await fetch('/api/auth/register/step2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          step1Token,
          birthday: step2Data.birthday,
          grade: step2Data.grade,
          class: step2Data.className || step2Data.class,
          publicKey: step2Data.publicKey,
          publicKeyFingerprint: step2Data.publicKeyFingerprint,
          privateKeyPkcs8: step2Data.privateKeyPkcs8
        })
      });
      const s2Json = (await s2Res.json()) as AuthApiResponse & { token?: string };
      if (!s2Res.ok || !s2Json.success) 
        throw new Error(s2Json.error ?? '第二步信息录入失败');
      

      if (!s2Json.user) 
        throw new Error('注册响应数据异常');
      

      const registeredUser: User = normalizeUserObject(s2Json.user);
      persistClientAuthSession(registeredUser, s2Json.token);
      setUser(registeredUser);
      setUserBookmarks([]);
      setStatus('authenticated');
      return registeredUser;
    } catch (err: unknown) {
      const e = err instanceof Error ? err : new Error(String(err));
      setError(e);
      if (!user) setStatus('unauthenticated');
      throw e;
    }
  };

  const logout = async (): Promise<void> => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } finally {
      clearClientAuthSession();
      clearActiveCryptoCache();
      setUser(null);
      setUserBookmarks(null);
      setStatus('unauthenticated');
    }
  };

  const updateFollowingOptimistic = useCallback((targetUid: string, isFollowing: boolean) => {
    if (!targetUid) return;
    setUser((prev) => {
      if (!prev) return prev;
      const prevFollowing = Array.isArray(prev.following) ? prev.following : [];
      const nextFollowing = isFollowing
        ? prevFollowing.includes(targetUid)
          ? prevFollowing
          : [...prevFollowing, targetUid]
        : prevFollowing.filter((id) => id !== targetUid);
      const updated = { ...prev, following: nextFollowing };
      persistClientAuthSession(updated);
      return updated;
    });
  }, []);

  const forceRefreshUser = useCallback(() => fetchSession(true), [fetchSession]);

  const isAdmin = user
    ? Boolean(
        user.isAdmin ||
          (user as any).is_admin === 1 ||
          user.role === 'admin' ||
          String(user.username || '').toLowerCase() === 'admin' ||
          String(user.account || '').toLowerCase() === 'admin' ||
          user.uid === '10000001' ||
          user.id === '10000001'
      )
    : false;
  const isSubAdmin = user
    ? Boolean(
        !isAdmin &&
          !user.isBanned &&
          (user.isSubAdmin || (user as any).is_sub_admin === 1 || user.role === 'sub_admin')
      )
    : false;
  const isModerator = isAdmin || isSubAdmin;
  const isMuted = Boolean(user?.isMuted);
  const isBanned = Boolean(user?.isBanned);
  const randomSeed = useMemo(() => user?.id ?? user?.uid ?? 'guest', [user?.id, user?.uid]);

  const value: AuthContextType = {
    user,
    status,
    loading: status === 'loading',
    isAuthenticated: status === 'authenticated',
    isAdmin,
    isSubAdmin,
    isModerator,
    isMuted,
    isBanned,
    error,
    randomSeed,
    userBookmarks,
    login,
    register,
    logout,
    refreshUser: forceRefreshUser,
    updateFollowingOptimistic,
    signIn: async (acc, pwd) => {
      await login(acc, pwd);
    },
    signOut: logout
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthContextProvider');
  return context;
}
