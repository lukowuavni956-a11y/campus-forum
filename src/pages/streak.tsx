// src/pages/streak.tsx
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { ReactElement, ReactNode, FormEvent, KeyboardEvent } from 'react';
import type { GetServerSideProps, NextApiRequest } from 'next';
import { useRouter } from 'next/router';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { MainLayout } from '@components/layout/main-layout';
import { MainContainer } from '@components/home/main-container';
import { SEO } from '@components/common/seo';
import { HeroIcon } from '@components/ui/hero-icon';
import { MobileSidebar } from '@components/sidebar/mobile-sidebar';
import { Modal } from '@components/modal/modal';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { getAuthenticatedUser } from '@server/auth';
import { openAiPhoneBindingModal } from '@lib/hooks/useAiQuotaRealtime';
import { PHONE_BINDING_CHANGED_EVENT } from '@components/settings/phone-binding-section';

interface StreakContact {
  display_name: string;
  avatar: string;
  custom_message: string;
  streak_days: number;
  selected: boolean;
  last_status: string;
  last_sent_at: string | null;
}

interface StreakLogItem {
  id: number;
  event_type: string;
  trigger_type: string;
  ok_count: number;
  failed_count: number;
  skipped_count: number;
  logged_out: number;
  detail: string;
  created_at: number;
}

interface StreakStateResponse {
  success: boolean;
  workerOnline: boolean;
  error?: string;
  policy: {
    enabled: boolean;
    requirePhone: boolean;
    phoneBound: boolean;
    phoneMasked: string | null;
    maxFriendsPerUser: number;
    usingProxy: boolean;
  };
  activated: boolean;
  binding: {
    status: string;
    sessionStatus: string;
    selectedCount: number;
    lastRunAt: number | null;
    lastRunOk: number;
    lastRunFailed: number;
    lastRunSkipped: number;
    lastError: string;
    createdAt: number;
  } | null;
  status: {
    state_file_exists: boolean;
    session_status: string;
    running: boolean;
    fetching: boolean;
    next_run: string | null;
    last_run: any;
  } | null;
  config: {
    schedule_time: string;
    jitter_minutes: number;
    messages: string[];
    auto_run_enabled: boolean;
  } | null;
  ledger: {
    contacts: StreakContact[];
    selected_count: number;
    max_friends_per_user: number;
    contacts_at: string | null;
    contacts_error: string | null;
    fetching: boolean;
  } | null;
  logs: StreakLogItem[];
}

interface LoginPollState {
  mode: 'qr' | 'phone_sms';
  status:
    | 'idle'
    | 'queuing'
    | 'starting'
    | 'waiting_scan'
    | 'need_sms'
    | 'success'
    | 'failed'
    | 'expired'
    | 'cancelled';
  stage?: string;
  message: string;
  qrcode: string;
  phone_masked?: string;
  sms_hint?: string;
  sms_sent?: boolean;
  error: string;
}

interface ShareLinkState {
  url: string;
  expiresAt: number;
  remainingSec: number;
}

type AuthTab = 'qr' | 'phone_sms';
type ContactFilter = 'all' | 'selected' | 'streak';

const DEFAULT_VISIBLE_CONTACTS = 60;
const HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));
const TIME_PRESETS = ['08:00', '12:30', '20:00', '21:00', '22:00', '23:00'];
const JITTER_PRESETS = [0, 5, 15, 25, 35, 45];
const QUICK_MESSAGE_PHRASES = ['🔥', '续火花～', '今天继续不断火', '打卡🔥', '早安'];

const EMPTY_LOGIN_STATE: LoginPollState = {
  mode: 'qr',
  status: 'idle',
  stage: 'idle',
  message: '',
  qrcode: '',
  phone_masked: '',
  sms_hint: '',
  sms_sent: false,
  error: ''
};

// 100% Tailwind 3.2.4 兼容按钮与表单样式令牌（严禁依赖 3.3+ 才有的 *-950 色阶）
const FOCUS_RING =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#09090B] dark:focus-visible:outline-[#FAFAFA]';

const BTN_PRIMARY = cn(
  'inline-flex items-center justify-center gap-2 rounded-full font-semibold',
  'bg-[#09090B] text-white hover:bg-[#27272A] active:bg-black',
  'dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7] dark:active:bg-white',
  'shadow-sm transition disabled:opacity-40 disabled:cursor-not-allowed',
  FOCUS_RING
);

const BTN_SECONDARY = cn(
  'inline-flex items-center justify-center gap-1.5 rounded-full font-medium',
  'border border-[#D4D4D8] bg-white text-[#18181B] hover:border-[#09090B] hover:bg-[#F4F4F5]',
  'dark:border-[#3F3F46] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:hover:border-[#A1A1AA] dark:hover:bg-[#27272A]',
  'transition disabled:opacity-40 disabled:cursor-not-allowed',
  FOCUS_RING
);

const BTN_DANGER = cn(
  'inline-flex items-center justify-center gap-1.5 rounded-full font-medium',
  'border border-rose-300 bg-rose-50 text-rose-700 hover:border-rose-600 hover:bg-rose-600 hover:text-white',
  'dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:border-rose-500 dark:hover:bg-rose-600 dark:hover:text-white',
  'transition disabled:opacity-40 disabled:cursor-not-allowed',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600'
);

const INPUT_BASE = cn(
  'rounded-xl border border-[#767676] dark:border-[#71717A] bg-white dark:bg-[#18181B]',
  'text-[#09090B] dark:text-[#FAFAFA] placeholder:text-[#71717A] dark:placeholder:text-[#A1A1AA]',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#09090B] dark:focus-visible:outline-[#FAFAFA]',
  'focus-visible:border-[#09090B] dark:focus-visible:border-[#FAFAFA] transition'
);

async function safeReadJson<T = any>(res: Response): Promise<T | null> {
  try {
    const text = await res.text();
    if (!text) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function normalizeScheduleTime(raw: string | null | undefined): string {
  const s = String(raw || '').trim();
  const m = s.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return '21:00';
  const hh = Math.max(0, Math.min(23, Number(m[1])));
  const mm = Math.max(0, Math.min(59, Number(m[2])));
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function splitScheduleTime(hhmm: string): [string, string] {
  const norm = normalizeScheduleTime(hhmm);
  const [hh, mm] = norm.split(':');
  return [hh, mm];
}

function formatTriggerWindow(hhmm: string, jitter: number): string {
  const [hhStr, mmStr] = splitScheduleTime(hhmm);
  const startTotal = Number(hhStr) * 60 + Number(mmStr);
  const cleanJitter = Math.max(0, Math.min(60, Math.floor(Number(jitter) || 0)));
  if (cleanJitter === 0) {
    return `每天 ${hhStr}:${mmStr} 准点触发`;
  }
  const endTotal = (startTotal + cleanJitter) % (24 * 60);
  const endH = String(Math.floor(endTotal / 60)).padStart(2, '0');
  const endM = String(endTotal % 60).padStart(2, '0');
  return `每天 ${hhStr}:${mmStr} – ${endH}:${endM} 随机触发`;
}

function formatIsoTime(iso: string | null | undefined): string {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function formatTs(ts: number | null | undefined): string {
  if (!ts) return '--';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function formatNextRun(iso: string | null | undefined): string {
  if (!iso) return '未排程';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

function formatCountdown(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function getLoginStepIndex(st: LoginPollState): number {
  if (st.status === 'success') return 3;
  if (st.status === 'need_sms' || st.stage === 'verify_qr' || st.stage === 'confirmed') return 2;
  if (st.stage === 'scanned') return 1;
  return 0;
}

export default function StreakPage(): JSX.Element {
  const router = useRouter();
  const { user, loading: authLoading, isAuthenticated } = useAuth();
  const { isZh } = useI18n();

  const [state, setState] = useState<StreakStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // 开通须知
  const [consentChecked, setConsentChecked] = useState(false);
  const [consentError, setConsentError] = useState('');
  const [activating, setActivating] = useState(false);
  const consentInputRef = useRef<HTMLInputElement | null>(null);

  // 授权方式标签与登录会话
  const [authTab, setAuthTab] = useState<AuthTab>('qr');
  const [loginState, setLoginState] = useState<LoginPollState>(EMPTY_LOGIN_STATE);
  const [checkingSession, setCheckingSession] = useState(false);

  // 一次性免登录扫码页分享状态
  const [shareLink, setShareLink] = useState<ShareLinkState | null>(null);
  const [creatingShare, setCreatingShare] = useState(false);
  const [revokingShare, setRevokingShare] = useState(false);

  // 手机号验证码直登 + 通用短信 OTP 状态
  const [phoneInput, setPhoneInput] = useState('');
  const [phoneFormError, setPhoneFormError] = useState('');
  const [startingSmsLogin, setStartingSmsLogin] = useState(false);
  const [smsCode, setSmsCode] = useState('');
  const [smsCodeError, setSmsCodeError] = useState('');
  const [sendingSms, setSendingSms] = useState(false);
  const [smsCooldown, setSmsCooldown] = useState(0);
  const [submittingSms, setSubmittingSms] = useState(false);

  const phoneInputRef = useRef<HTMLInputElement | null>(null);
  const qrOtpInputRef = useRef<HTMLInputElement | null>(null);
  const directOtpInputRef = useRef<HTMLInputElement | null>(null);
  const loginPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const resumedCheckedRef = useRef(false);
  const otpAbortRef = useRef<AbortController | null>(null);
  const qrTabRef = useRef<HTMLButtonElement | null>(null);
  const smsTabRef = useRef<HTMLButtonElement | null>(null);

  // 竞态防护：防止过期轮询覆盖 cancel / 切换模式 / 新会话，以及防止重复弹出终态 Toast
  const loginOpSeqRef = useRef(0);
  const wasActiveLoginRef = useRef(false);
  const lastNotifiedTerminalKeyRef = useRef('');

  // 好友列表与勾选状态
  const [contactSearch, setContactSearch] = useState('');
  const [contactFilter, setContactFilter] = useState<ContactFilter>('all');
  const [showAllContacts, setShowAllContacts] = useState(false);
  const [selectedSet, setSelectedSet] = useState<Set<string>>(new Set());
  const [selectionDirty, setSelectionDirty] = useState(false);
  const [savingSelection, setSavingSelection] = useState(false);
  const [syncingContacts, setSyncingContacts] = useState(false);

  // 单个好友专属文案弹窗
  const [customMsgTarget, setCustomMsgTarget] = useState<StreakContact | null>(null);
  const [customMsgInput, setCustomMsgInput] = useState('');
  const [savingCustomMsg, setSavingCustomMsg] = useState(false);

  // 定时配置表单
  const [autoRunEnabled, setAutoRunEnabled] = useState(true);
  const [togglingAutoRun, setTogglingAutoRun] = useState(false);
  const [scheduleTime, setScheduleTime] = useState('21:00');
  const [jitterMinutes, setJitterMinutes] = useState(25);
  const [messagesText, setMessagesText] = useState('🔥');
  const [configDirty, setConfigDirty] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  // 手动执行、重置与解绑弹窗
  const [triggeringRun, setTriggeringRun] = useState(false);
  const [resettingRun, setResettingRun] = useState(false);
  const [unbindModalOpen, setUnbindModalOpen] = useState(false);
  const [unbinding, setUnbinding] = useState(false);

  // 稳定 Refs：杜绝轮询或勾选好友引发整页闪白并覆盖表单
  const didInitRef = useRef(false);
  const selectionDirtyRef = useRef(false);
  const configDirtyRef = useRef(false);
  const prevRunningRef = useRef(false);
  const prevFetchingRef = useRef(false);

  const updateSelectionDirty = useCallback((dirty: boolean) => {
    selectionDirtyRef.current = dirty;
    setSelectionDirty(dirty);
  }, []);

  const updateConfigDirty = useCallback((dirty: boolean) => {
    configDirtyRef.current = dirty;
    setConfigDirty(dirty);
  }, []);

  const stopLoginPolling = useCallback(() => {
    if (loginPollRef.current) {
      clearInterval(loginPollRef.current);
      loginPollRef.current = null;
    }
  }, []);

  const stopWebOtpListener = useCallback(() => {
    if (otpAbortRef.current) {
      otpAbortRef.current.abort();
      otpAbortRef.current = null;
    }
  }, []);

  const fetchState = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setLoadError(null);
    } else {
      setRefreshing(true);
    }
    try {
      const res = await fetch('/api/streak/state', {
        headers: { Accept: 'application/json' },
        credentials: 'include',
        cache: 'no-store'
      });
      const json = await safeReadJson<StreakStateResponse>(res);
      if (res.ok && json && json.success) {
        setLoadError(null);
        const nextRunning = Boolean(json.status?.running);
        const nextFetching = Boolean(json.ledger?.fetching || json.status?.fetching);

        if (prevFetchingRef.current && !nextFetching) {
          if (json.ledger?.contacts_error) {
            toast.error(`同步好友失败：${json.ledger.contacts_error}`);
          } else {
            toast.success(`好友列表同步完成，共 ${json.ledger?.contacts?.length || 0} 位好友`);
          }
        }
        if (prevRunningRef.current && !nextRunning) {
          const lr = json.status?.last_run;
          if (lr?.logged_out) {
            toast.error('执行中断：抖音登录态已失效，请重新授权');
          } else if (lr && typeof lr === 'object') {
            const okCnt = typeof lr.ok_count === 'number' ? lr.ok_count : lr.ok?.length || 0;
            const failCnt = typeof lr.failed_count === 'number' ? lr.failed_count : lr.failed?.length || 0;
            const skipCnt = typeof lr.skipped_count === 'number' ? lr.skipped_count : lr.skipped?.length || 0;
            const prefix = lr.dry_run ? '演练测试完成' : '续火花执行完成';
            if (failCnt > 0) {
              toast.error(`${prefix}：成功 ${okCnt} 人，跳过 ${skipCnt} 人，失败 ${failCnt} 人`);
            } else {
              toast.success(`${prefix}：成功 ${okCnt} 人，跳过 ${skipCnt} 人`);
            }
          } else {
            toast.success('执行已完成，可在下方查看最新记录');
          }
        }
        prevRunningRef.current = nextRunning;
        prevFetchingRef.current = nextFetching;

        setState(json);
        if (json.config) {
          setAutoRunEnabled(Boolean(json.config.auto_run_enabled));
          if (!configDirtyRef.current) {
            setScheduleTime(normalizeScheduleTime(json.config.schedule_time));
            const rawJ = Number(json.config.jitter_minutes);
            setJitterMinutes(Number.isFinite(rawJ) ? Math.max(0, Math.min(60, Math.floor(rawJ))) : 25);
            setMessagesText(
              Array.isArray(json.config.messages) && json.config.messages.length > 0
                ? json.config.messages.join('\n')
                : '🔥'
            );
          }
        }
        if (json.ledger && !selectionDirtyRef.current) {
          setSelectedSet(
            new Set(
              (json.ledger.contacts || [])
                .filter((c) => c.selected)
                .map((c) => c.display_name)
            )
          );
        }
        setSyncingContacts(nextFetching);
      } else {
        const errMsg = json?.error || `服务暂不可用 (HTTP ${res.status})`;
        if (!silent) {
          setLoadError(errMsg);
          toast.error(errMsg);
        }
      }
    } catch {
      const errMsg = '网络连接失败，无法读取自动续火花状态';
      if (!silent) {
        setLoadError(errMsg);
        toast.error(errMsg);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!router.isReady || authLoading) return;
    if (!isAuthenticated || !user) {
      void router.replace('/');
      return;
    }
    if (didInitRef.current) return;
    didInitRef.current = true;
    void fetchState(false);
  }, [router, authLoading, isAuthenticated, user, fetchState]);

  useEffect(() => {
    const onPhoneChanged = () => {
      void fetchState(true);
    };
    window.addEventListener(PHONE_BINDING_CHANGED_EVENT, onPhoneChanged);
    return () => window.removeEventListener(PHONE_BINDING_CHANGED_EVENT, onPhoneChanged);
  }, [fetchState]);

  useEffect(() => {
    if (smsCooldown <= 0) return;
    const t = setInterval(() => {
      setSmsCooldown((c) => (c <= 1 ? 0 : c - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [smsCooldown > 0]);

  // 一次性分享链接倒计时：仅依赖 expiresAt 原始数值，避免每秒重建 interval
  const shareExpiresAt = shareLink?.expiresAt ?? 0;
  useEffect(() => {
    if (!shareExpiresAt) return;
    const tick = () => {
      const rem = Math.max(0, Math.floor((shareExpiresAt - Date.now()) / 1000));
      if (rem <= 0) {
        setShareLink(null);
      } else {
        setShareLink((prev) =>
          prev && prev.expiresAt === shareExpiresAt ? { ...prev, remainingSec: rem } : prev
        );
      }
    };
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [shareExpiresAt]);

  useEffect(() => {
    const busy = Boolean(
      state?.status?.running || state?.status?.fetching || state?.ledger?.fetching || syncingContacts
    );
    if (!busy) return;
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void fetchState(true);
      }
    }, 2200);
    return () => clearInterval(timer);
  }, [state?.status?.running, state?.status?.fetching, state?.ledger?.fetching, syncingContacts, fetchState]);

  useEffect(() => {
    return () => {
      stopLoginPolling();
      stopWebOtpListener();
    };
  }, [stopLoginPolling, stopWebOtpListener]);

  // WebOTP 渐进增强
  useEffect(() => {
    if (loginState.status !== 'need_sms') {
      stopWebOtpListener();
      return;
    }
    if (typeof window === 'undefined' || !('OTPCredential' in window) || !navigator.credentials) {
      return;
    }
    stopWebOtpListener();
    const ac = new AbortController();
    otpAbortRef.current = ac;

    (navigator.credentials as any)
      .get({ otp: { transport: ['sms'] }, signal: ac.signal })
      .then((otp: any) => {
        if (otp && typeof otp.code === 'string') {
          const digits = otp.code.replace(/\D+/g, '').slice(0, 6);
          if (digits) {
            setSmsCode(digits);
            setSmsCodeError('');
          }
        }
      })
      .catch((err: any) => {
        if (err && err.name === 'AbortError') return;
      });

    return () => {
      ac.abort();
      if (otpAbortRef.current === ac) otpAbortRef.current = null;
    };
  }, [loginState.status, stopWebOtpListener]);

  const handleActivate = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (!consentChecked) {
      setConsentError('请先勾选同意《服务风险与隐私须知》后再开通');
      consentInputRef.current?.focus();
      return;
    }
    setConsentError('');
    setActivating(true);
    try {
      const res = await fetch('/api/streak/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ acceptedRisk: true })
      });
      const json = await safeReadJson(res);
      if (res.status === 403 && json?.code === 'PHONE_BINDING_REQUIRED') {
        openAiPhoneBindingModal({
          reason: json.error || '开通自动续火花服务前请先绑定手机号'
        });
        return;
      }
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || `开通失败 (HTTP ${res.status})`);
      }
      toast.success(json.message || '已开通自动续火花服务');
      updateConfigDirty(false);
      updateSelectionDirty(false);
      await fetchState(false);
    } catch (err: any) {
      toast.error(err?.message || '开通失败');
    } finally {
      setActivating(false);
    }
  };

  const pollLoginOnce = useCallback(
    async (expectedSeq?: number) => {
      const seq = expectedSeq ?? loginOpSeqRef.current;
      try {
        const res = await fetch('/api/streak/login', {
          headers: { Accept: 'application/json' },
          credentials: 'include',
          cache: 'no-store'
        });
        if (seq !== loginOpSeqRef.current) return;
        const json = await safeReadJson(res);
        if (!res.ok || !json?.success) return;

        const modeVal: AuthTab = json.mode === 'phone_sms' ? 'phone_sms' : 'qr';
        const next: LoginPollState = {
          mode: modeVal,
          status: json.status || 'idle',
          stage: json.stage || json.status || 'idle',
          message: json.message || '',
          qrcode: json.qrcode || '',
          phone_masked: json.phone_masked || '',
          sms_hint: json.sms_hint || '',
          sms_sent: Boolean(json.sms_sent),
          error: json.error || ''
        };

        const isActive = ['queuing', 'starting', 'waiting_scan', 'need_sms'].includes(next.status);

        // 若页面初次恢复查询到历史已完成/已取消状态，不误打扰用户
        if (!wasActiveLoginRef.current && ['success', 'cancelled'].includes(next.status)) {
          stopLoginPolling();
          setLoginState(EMPTY_LOGIN_STATE);
          return;
        }

        setLoginState(next);

        if (isActive) {
          wasActiveLoginRef.current = true;
          lastNotifiedTerminalKeyRef.current = '';
          setAuthTab(modeVal);
          if (next.status === 'need_sms' && next.sms_sent && modeVal === 'phone_sms') {
            setSmsCooldown((c) => (c > 0 ? c : 60));
          }
          if (!loginPollRef.current) {
            const pollSeq = loginOpSeqRef.current;
            loginPollRef.current = setInterval(() => {
              void pollLoginOnce(pollSeq);
            }, 1100);
          }
        } else {
          stopLoginPolling();
          setShareLink(null);
          setSmsCooldown(0);
          const terminalKey = `${next.mode}:${next.status}:${next.error}:${next.message}`;
          const shouldNotify =
            wasActiveLoginRef.current && terminalKey !== lastNotifiedTerminalKeyRef.current;
          wasActiveLoginRef.current = false;

          if (shouldNotify) {
            lastNotifiedTerminalKeyRef.current = terminalKey;
            if (next.status === 'success') {
              setSmsCode('');
              setSmsCodeError('');
              toast.success('抖音授权登录成功，现在可以同步好友名单了');
              void fetchState(true);
            } else if (next.status === 'failed' || next.status === 'expired') {
              toast.error(next.message || next.error || '授权未完成，请重试');
            }
          }
        }
      } catch {
        // 忽略瞬时网络抖动
      }
    },
    [stopLoginPolling, fetchState]
  );

  useEffect(() => {
    if (!state?.activated || !state?.workerOnline) return;
    if (!resumedCheckedRef.current) {
      resumedCheckedRef.current = true;
      void pollLoginOnce();
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible' && wasActiveLoginRef.current) {
        void pollLoginOnce();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [state?.activated, state?.workerOnline, pollLoginOnce]);

  const handleStartQrLogin = async (force = false) => {
    const seq = ++loginOpSeqRef.current;
    stopLoginPolling();
    stopWebOtpListener();
    wasActiveLoginRef.current = true;
    lastNotifiedTerminalKeyRef.current = '';
    try {
      setAuthTab('qr');
      setSmsCode('');
      setSmsCodeError('');
      setSmsCooldown(0);
      setShareLink(null);
      setLoginState({
        mode: 'qr',
        status: 'starting',
        stage: 'starting',
        message: force
          ? '正在重启会话并生成新二维码…'
          : '正在启动云端隔离浏览器并拉取官方二维码…',
        qrcode: '',
        phone_masked: '',
        sms_hint: '',
        sms_sent: false,
        error: ''
      });
      const res = await fetch('/api/streak/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'start', force })
      });
      if (seq !== loginOpSeqRef.current) return;
      const json = await safeReadJson(res);
      if (res.status === 403 && json?.code === 'PHONE_BINDING_REQUIRED') {
        wasActiveLoginRef.current = false;
        setLoginState(EMPTY_LOGIN_STATE);
        openAiPhoneBindingModal({ reason: json.error });
        return;
      }
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || `启动扫码失败 (HTTP ${res.status})`);
      }
      setLoginState({
        mode: 'qr',
        status: json.status || 'starting',
        stage: json.stage || json.status || 'starting',
        message: json.message || '正在生成二维码…',
        qrcode: json.qrcode || '',
        phone_masked: '',
        sms_hint: json.sms_hint || '',
        sms_sent: Boolean(json.sms_sent),
        error: json.error || ''
      });
      loginPollRef.current = setInterval(() => {
        void pollLoginOnce(seq);
      }, 1100);
    } catch (err: any) {
      if (seq !== loginOpSeqRef.current) return;
      wasActiveLoginRef.current = false;
      setLoginState(EMPTY_LOGIN_STATE);
      toast.error(err?.message || '启动扫码失败');
    }
  };

  // 生成并复制 3 分钟有效的一次性免登录扫码页链接
  const handleCreateShareLink = async () => {
    if (creatingShare) return;
    setCreatingShare(true);
    try {
      const res = await fetch('/api/streak/qr-share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success || !json.path) {
        throw new Error(json?.error || '生成免登录扫码页链接失败');
      }
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const fullUrl = `${origin}${json.path}`;
      const expiresAt = Number(json.expiresAt) || Date.now() + (Number(json.expiresIn) || 180) * 1000;
      setShareLink({
        url: fullUrl,
        expiresAt,
        remainingSec: Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))
      });
      try {
        await navigator.clipboard.writeText(fullUrl);
        toast.success('已复制免登录扫码页链接（3 分钟有效），发给电脑或室友手机点开即可直扫');
      } catch {
        toast.success('免登录扫码页链接已生成，请点击下方复制');
      }
    } catch (err: any) {
      toast.error(err?.message || '生成链接失败');
    } finally {
      setCreatingShare(false);
    }
  };

  const handleCopyExistingShareLink = async () => {
    if (!shareLink?.url) return;
    try {
      await navigator.clipboard.writeText(shareLink.url);
      toast.success('已复制免登录扫码页链接');
    } catch {
      toast.error('复制失败，请手动选中下方链接复制');
    }
  };

  const handleRevokeShareLink = async () => {
    if (revokingShare) return;
    setRevokingShare(true);
    try {
      const res = await fetch('/api/streak/qr-share', {
        method: 'DELETE',
        credentials: 'include'
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || `撤销失败 (HTTP ${res.status})`);
      }
      setShareLink(null);
      toast.success(json.message || '已立即撤销临时扫码页链接');
    } catch (err: any) {
      toast.error(err?.message || '撤销失败，请重试');
    } finally {
      setRevokingShare(false);
    }
  };

  // 单机手机号 + 抖音短信验证码直接登录
  const handleStartPhoneSmsLogin = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    const cleanPhone = phoneInput.replace(/\D+/g, '');
    if (!/^1[3-9]\d{9}$/.test(cleanPhone)) {
      setPhoneFormError('请输入有效的 11 位中国大陆手机号');
      phoneInputRef.current?.focus();
      return;
    }
    setPhoneFormError('');
    const seq = ++loginOpSeqRef.current;
    stopLoginPolling();
    stopWebOtpListener();
    wasActiveLoginRef.current = true;
    lastNotifiedTerminalKeyRef.current = '';

    setStartingSmsLogin(true);
    setSmsCode('');
    setSmsCodeError('');
    setSmsCooldown(0);
    setShareLink(null);
    setAuthTab('phone_sms');
    try {
      setLoginState({
        mode: 'phone_sms',
        status: 'starting',
        stage: 'phone_sms',
        message: '正在启动云端浏览器并向抖音请求发送登录短信…',
        qrcode: '',
        phone_masked: `${cleanPhone.slice(0, 3)}****${cleanPhone.slice(-4)}`,
        sms_hint: '',
        sms_sent: false,
        error: ''
      });
      const res = await fetch('/api/streak/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'start_sms', phone: cleanPhone })
      });
      if (seq !== loginOpSeqRef.current) return;
      const json = await safeReadJson(res);
      if (res.status === 403 && json?.code === 'PHONE_BINDING_REQUIRED') {
        wasActiveLoginRef.current = false;
        setLoginState(EMPTY_LOGIN_STATE);
        openAiPhoneBindingModal({ reason: json.error });
        return;
      }
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || `发起验证码登录失败 (HTTP ${res.status})`);
      }
      setLoginState({
        mode: 'phone_sms',
        status: json.status || 'starting',
        stage: json.stage || 'phone_sms',
        message: json.message || '正在向抖音请求发送登录短信…',
        qrcode: '',
        phone_masked: json.phone_masked || `${cleanPhone.slice(0, 3)}****${cleanPhone.slice(-4)}`,
        sms_hint: json.sms_hint || '',
        sms_sent: Boolean(json.sms_sent),
        error: json.error || ''
      });
      loginPollRef.current = setInterval(() => {
        void pollLoginOnce(seq);
      }, 1100);
    } catch (err: any) {
      if (seq !== loginOpSeqRef.current) return;
      wasActiveLoginRef.current = false;
      setLoginState(EMPTY_LOGIN_STATE);
      toast.error(err?.message || '发起验证码登录失败');
    } finally {
      setStartingSmsLogin(false);
    }
  };

  const handleSendSmsCode = async () => {
    if (smsCooldown > 0 || sendingSms) return;
    stopWebOtpListener();
    setSendingSms(true);
    try {
      const res = await fetch('/api/streak/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'sms_send' })
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || '发送短信验证码失败');
      }
      setSmsCooldown(60);
      toast.success(json.message || '已触发发送短信验证码，请查收手机短信');
      const seq = loginOpSeqRef.current;
      setTimeout(() => void pollLoginOnce(seq), 450);
    } catch (err: any) {
      toast.error(err?.message || '发送短信验证码失败');
    } finally {
      setSendingSms(false);
    }
  };

  const handleSubmitSmsCode = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    stopWebOtpListener();
    const clean = smsCode.replace(/\D+/g, '');
    if (clean.length < 4 || clean.length > 8) {
      setSmsCodeError('请输入 4～8 位数字短信验证码');
      if (authTab === 'phone_sms') directOtpInputRef.current?.focus();
      else qrOtpInputRef.current?.focus();
      return;
    }
    setSmsCodeError('');
    setSubmittingSms(true);
    try {
      const res = await fetch('/api/streak/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'sms_submit', code: clean })
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || '提交短信验证码失败');
      }
      toast.success(json.message || '已提交验证码，正在校验…');
      const seq = loginOpSeqRef.current;
      setTimeout(() => void pollLoginOnce(seq), 500);
    } catch (err: any) {
      toast.error(err?.message || '提交短信验证码失败');
    } finally {
      setSubmittingSms(false);
    }
  };

  const handleCancelQrLogin = async () => {
    loginOpSeqRef.current += 1;
    wasActiveLoginRef.current = false;
    stopLoginPolling();
    stopWebOtpListener();
    setSmsCode('');
    setSmsCodeError('');
    setSmsCooldown(0);
    setShareLink(null);
    setLoginState(EMPTY_LOGIN_STATE);
    try {
      const res = await fetch('/api/streak/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'cancel' })
      });
      if (!res.ok) {
        const json = await safeReadJson(res);
        toast.error(json?.error || '取消云端授权会话时出现波动，可重新发起');
      }
    } catch {
      // 已本地停止轮询
    }
  };

  const handleCheckSession = async () => {
    setCheckingSession(true);
    const loadingId = toast.loading('正在连接云端检测抖音登录态，约需 15 秒…');
    try {
      const res = await fetch('/api/streak/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'check' })
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || '检测失败');
      if (json.logged_in) {
        toast.success('登录态有效，自动续火花正常运行中', { id: loadingId });
      } else {
        toast.error(json.reason || '登录态已失效，请重新授权', { id: loadingId });
      }
      await fetchState(true);
    } catch (err: any) {
      toast.error(err?.message || '检测失败', { id: loadingId });
    } finally {
      setCheckingSession(false);
    }
  };

  const handleSyncContacts = async () => {
    setSyncingContacts(true);
    prevFetchingRef.current = true;
    try {
      const res = await fetch('/api/streak/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'sync' })
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || '同步好友失败');
      toast.success(json.message || '正在后台同步您的抖音好友…');
      await fetchState(true);
    } catch (err: any) {
      setSyncingContacts(false);
      prevFetchingRef.current = false;
      toast.error(err?.message || '同步失败');
    }
  };

  const maxFriends = state?.policy?.maxFriendsPerUser ?? 10;

  const toggleContactSelected = (name: string) => {
    setSelectedSet((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        if (next.size >= maxFriends) {
          toast.error(`每人最多选择 ${maxFriends} 位好友，请先取消其他好友再勾选`);
          return prev;
        }
        next.add(name);
      }
      updateSelectionDirty(true);
      return next;
    });
  };

  const handleClearSelection = () => {
    if (selectedSet.size === 0) return;
    setSelectedSet(new Set());
    updateSelectionDirty(true);
  };

  const handleRevertSelection = () => {
    const saved = new Set(
      (state?.ledger?.contacts || [])
        .filter((c) => c.selected)
        .map((c) => c.display_name)
    );
    setSelectedSet(saved);
    updateSelectionDirty(false);
  };

  const handleSaveSelection = async () => {
    setSavingSelection(true);
    try {
      const res = await fetch('/api/streak/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: 'select',
          selectedNames: Array.from(selectedSet)
        })
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || '保存好友名单失败');
      toast.success(json.message || '已保存好友名单');
      updateSelectionDirty(false);
      await fetchState(true);
    } catch (err: any) {
      toast.error(err?.message || '保存失败');
    } finally {
      setSavingSelection(false);
    }
  };

  const handleSaveCustomMessage = async (overrideMsg?: string) => {
    if (!customMsgTarget) return;
    setSavingCustomMsg(true);
    const finalMsg = (overrideMsg !== undefined ? overrideMsg : customMsgInput).trim();
    try {
      const res = await fetch('/api/streak/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: 'custom_message',
          displayName: customMsgTarget.display_name,
          message: finalMsg
        })
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || '保存专属文案失败');
      toast.success(json.message || '已保存专属文案');
      setCustomMsgTarget(null);
      await fetchState(true);
    } catch (err: any) {
      toast.error(err?.message || '保存失败');
    } finally {
      setSavingCustomMsg(false);
    }
  };

  const handleToggleAutoRun = async () => {
    if (togglingAutoRun || !state?.workerOnline) return;
    const prev = autoRunEnabled;
    const next = !prev;
    setAutoRunEnabled(next);
    setTogglingAutoRun(true);
    try {
      const res = await fetch('/api/streak/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ autoRunEnabled: next })
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || '切换开关失败');
      setState((cur) =>
        cur
          ? {
              ...cur,
              config: json.config || (cur.config ? { ...cur.config, auto_run_enabled: next } : cur.config),
              status: cur.status ? { ...cur.status, next_run: json.nextRun ?? null } : cur.status
            }
          : cur
      );
      toast.success(next ? '已开启每日自动发送' : '已暂停每日自动发送');
    } catch (err: any) {
      setAutoRunEnabled(prev);
      toast.error(err?.message || '切换开关失败');
    } finally {
      setTogglingAutoRun(false);
    }
  };

  const handleResetConfigEdits = () => {
    if (!state?.config) return;
    setScheduleTime(normalizeScheduleTime(state.config.schedule_time));
    const rawJ = Number(state.config.jitter_minutes);
    setJitterMinutes(Number.isFinite(rawJ) ? Math.max(0, Math.min(60, Math.floor(rawJ))) : 25);
    setMessagesText(
      Array.isArray(state.config.messages) && state.config.messages.length > 0
        ? state.config.messages.join('\n')
        : '🔥'
    );
    updateConfigDirty(false);
  };

  const handleAppendQuickPhrase = (phrase: string) => {
    const existing = messagesText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (existing.includes(phrase)) {
      toast('文案池中已包含该句');
      return;
    }
    if (existing.length >= 10) {
      toast.error('默认文案池最多填写 10 条');
      return;
    }
    const nextText = existing.length > 0 ? `${existing.join('\n')}\n${phrase}` : phrase;
    setMessagesText(nextText);
    updateConfigDirty(true);
  };

  const handleSaveConfig = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    const allLines = messagesText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (allLines.length === 0) {
      toast.error('请至少填写一条默认发送文案');
      return;
    }
    const msgs = allLines.slice(0, 10);
    const cleanTime = normalizeScheduleTime(scheduleTime);
    setSavingConfig(true);
    try {
      const res = await fetch('/api/streak/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          scheduleTime: cleanTime,
          jitterMinutes,
          messages: msgs,
          autoRunEnabled
        })
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || '保存配置失败');

      const savedCfg = json.config;
      const savedTime = normalizeScheduleTime(savedCfg?.schedule_time || cleanTime);
      const savedJitter =
        savedCfg && Number.isFinite(Number(savedCfg.jitter_minutes))
          ? Math.max(0, Math.min(60, Math.floor(Number(savedCfg.jitter_minutes))))
          : jitterMinutes;

      setScheduleTime(savedTime);
      setJitterMinutes(savedJitter);
      if (Array.isArray(savedCfg?.messages) && savedCfg.messages.length > 0) {
        setMessagesText(savedCfg.messages.join('\n'));
      }
      updateConfigDirty(false);
      setState((cur) =>
        cur
          ? {
              ...cur,
              config: savedCfg || cur.config,
              status: cur.status ? { ...cur.status, next_run: json.nextRun ?? cur.status.next_run } : cur.status
            }
          : cur
      );

      toast.success(
        savedJitter === 0
          ? `发送计划已保存：每天 ${savedTime} 准点触发`
          : `发送计划已保存：每天 ${savedTime} 起 ${savedJitter} 分钟内随机触发`
      );
      void fetchState(true);
    } catch (err: any) {
      toast.error(err?.message || '保存失败');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleTriggerRun = async (dry: boolean) => {
    if (selectionDirty) {
      toast.error('您有未保存的好友勾选变更，请先点击「保存勾选名单」再执行');
      return;
    }
    if (selectedSet.size === 0) {
      toast.error('请先在上方好友名单中至少勾选并保存 1 位好友');
      return;
    }
    setTriggeringRun(true);
    try {
      const res = await fetch('/api/streak/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'run', dry })
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || '触发执行失败');
      prevRunningRef.current = true;
      toast.success(json.message || (dry ? '已启动演练测试' : '已开始发送'));
      await fetchState(true);
    } catch (err: any) {
      toast.error(err?.message || '触发失败');
    } finally {
      setTriggeringRun(false);
    }
  };

  const handleResetRunning = async () => {
    if (resettingRun) return;
    setResettingRun(true);
    try {
      const res = await fetch('/api/streak/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'reset' })
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || '重置状态失败');
      prevRunningRef.current = false;
      prevFetchingRef.current = false;
      setSyncingContacts(false);
      toast.success('已重置任务运行状态');
      await fetchState(true);
    } catch (err: any) {
      toast.error(err?.message || '重置失败');
    } finally {
      setResettingRun(false);
    }
  };

  const handleUnbind = async () => {
    if (unbinding) return;
    setUnbinding(true);
    try {
      loginOpSeqRef.current += 1;
      wasActiveLoginRef.current = false;
      lastNotifiedTerminalKeyRef.current = '';
      stopLoginPolling();
      stopWebOtpListener();
      const res = await fetch('/api/streak/unbind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || '解绑失败');
      toast.success(json.message || '已解绑并物理销毁凭证');
      setUnbindModalOpen(false);
      setLoginState(EMPTY_LOGIN_STATE);
      setShareLink(null);
      setPhoneInput('');
      setPhoneFormError('');
      setSmsCode('');
      setSmsCodeError('');
      setSmsCooldown(0);
      setContactSearch('');
      setContactFilter('all');
      setShowAllContacts(false);
      setSelectedSet(new Set());
      updateSelectionDirty(false);
      updateConfigDirty(false);
      resumedCheckedRef.current = false;
      prevRunningRef.current = false;
      prevFetchingRef.current = false;
      await fetchState(false);
    } catch (err: any) {
      toast.error(err?.message || '解绑失败');
    } finally {
      setUnbinding(false);
    }
  };

  const handleAuthTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, current: AuthTab) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const next: AuthTab = current === 'qr' ? 'phone_sms' : 'qr';
      setAuthTab(next);
      if (next === 'qr') qrTabRef.current?.focus();
      else smsTabRef.current?.focus();
    }
  };

  const contactCounts = useMemo(() => {
    const all = state?.ledger?.contacts || [];
    let streak = 0;
    for (const c of all) {
      if ((c.streak_days || 0) > 0) streak += 1;
    }
    return { total: all.length, selected: selectedSet.size, streak };
  }, [state?.ledger?.contacts, selectedSet.size]);

  const filteredContacts = useMemo(() => {
    const all = state?.ledger?.contacts || [];
    const q = contactSearch.trim().toLowerCase();
    const matched = all.filter((c) => {
      if (contactFilter === 'selected' && !selectedSet.has(c.display_name)) return false;
      if (contactFilter === 'streak' && (c.streak_days || 0) <= 0) return false;
      if (q && !c.display_name.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...matched].sort((a, b) => {
      const aSel = a.selected ? 1 : 0;
      const bSel = b.selected ? 1 : 0;
      if (aSel !== bSel) return bSel - aSel;
      return (b.streak_days || 0) - (a.streak_days || 0);
    });
  }, [state?.ledger?.contacts, contactSearch, contactFilter, selectedSet]);

  const visibleContacts = useMemo(() => {
    if (showAllContacts || contactSearch.trim().length > 0 || contactFilter !== 'all') {
      return filteredContacts;
    }
    return filteredContacts.slice(0, DEFAULT_VISIBLE_CONTACTS);
  }, [filteredContacts, showAllContacts, contactSearch, contactFilter]);

  const selectedNamesArray = useMemo(() => Array.from(selectedSet), [selectedSet]);
  const [scheduleHour, scheduleMinute] = useMemo(() => splitScheduleTime(scheduleTime), [scheduleTime]);
  const nonEmptyMessageCount = useMemo(
    () =>
      messagesText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean).length,
    [messagesText]
  );

  const hasCredentials = Boolean(state?.status?.state_file_exists);
  const sessionStatus = state?.status?.session_status || state?.binding?.sessionStatus || 'unknown';
  const savedSelectedCount = state?.ledger?.selected_count ?? 0;
  const totalContactsCount = state?.ledger?.contacts?.length ?? 0;
  const isScanningActive = ['queuing', 'starting', 'waiting_scan', 'need_sms'].includes(loginState.status);
  const isBackgroundBusy = Boolean(state?.status?.running || syncingContacts);
  const needsPhone = Boolean(state?.policy?.requirePhone && !state?.policy?.phoneBound);
  const servicePaused = Boolean(state && !state.policy.enabled);
  const disabledByAdmin = state?.binding?.status === 'disabled_by_admin';
  const loginStepIdx = getLoginStepIndex(loginState);

  const sessionLabel = !hasCredentials
    ? '待授权'
    : sessionStatus === 'ok'
    ? '正常在线'
    : sessionStatus === 'expired'
    ? '已过期'
    : '已绑定';

  const savedJitter = useMemo(() => {
    const raw = Number(state?.config?.jitter_minutes);
    return Number.isFinite(raw) ? Math.max(0, Math.min(60, Math.floor(raw))) : 25;
  }, [state?.config?.jitter_minutes]);

  const nextRunSummary = useMemo(() => {
    if (!hasCredentials) return { main: '待授权', sub: '完成第 01 步后排程' };
    if (sessionStatus === 'expired') return { main: '需续签', sub: '请重新授权登录' };
    if (!autoRunEnabled) return { main: '已暂停', sub: '定时开关已关闭' };
    if (savedSelectedCount === 0) return { main: '待选好友', sub: '保存名单后生效' };
    return {
      main: formatNextRun(state?.status?.next_run),
      sub: savedJitter === 0 ? '准点触发' : `含 +${savedJitter} 分错峰`
    };
  }, [hasCredentials, sessionStatus, autoRunEnabled, savedSelectedCount, state?.status?.next_run, savedJitter]);

  // 引导进度计算（未完成全部配置时给用户清晰的下一步动作）
  const step1Done = hasCredentials && sessionStatus !== 'expired';
  const step2Done = step1Done && savedSelectedCount > 0 && !selectionDirty;
  const step3Ready = step2Done && autoRunEnabled;
  const showSetupStepper = !step2Done;

  // 手动执行前置检查文案（绝不把原因藏在 hover title 里）
  const runPrerequisiteHint = !hasCredentials
    ? '请先完成「01 抖音账号授权」后再执行演练或发送'
    : sessionStatus === 'expired'
    ? '当前抖音登录态已过期，请先在「01 抖音账号授权」重新扫码续签'
    : totalContactsCount === 0
    ? '请先在「02 续火花好友名单」点击「同步好友列表」拉取私信联系人'
    : selectionDirty
    ? '好友勾选名单有未保存修改，请先保存名单后再测试或立即发送'
    : selectedSet.size === 0
    ? '请先在「02 续火花好友名单」中勾选并保存至少 1 位好友'
    : null;

  const canTriggerRun =
    !triggeringRun &&
    !runPrerequisiteHint &&
    !Boolean(state?.status?.running) &&
    !servicePaused &&
    !disabledByAdmin &&
    Boolean(state?.workerOnline);

  return (
    <MainContainer className='bg-white dark:bg-[#09090B] selection:bg-[#09090B] selection:text-white dark:selection:bg-[#FAFAFA] dark:selection:text-[#09090B]'>
      <SEO title={`${isZh ? '抖音自动续火花' : 'Douyin Auto Streak'} / JW`} />

      {/* 顶部顶栏 */}
      <header className='sticky top-0 z-20 flex h-[58px] items-center justify-between border-b border-neutral-200 dark:border-neutral-800 bg-white/95 dark:bg-[#09090B]/95 px-4 sm:px-6 backdrop-blur-md'>
        <div className='flex items-center gap-3 min-w-0'>
          <div className='md:hidden'>
            <MobileSidebar />
          </div>
          <div className='flex items-center gap-2.5 min-w-0'>
            <span
              aria-hidden='true'
              className='flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B] shadow-sm'
            >
              <HeroIcon iconName='FireIcon' solid className='h-4 w-4' />
            </span>
            <div className='min-w-0'>
              <h1 className='truncate text-[15px] sm:text-[16px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]'>
                {isZh ? '抖音自动续火花' : 'Douyin Auto Streak'}
              </h1>
            </div>
          </div>
        </div>

        <div className='flex items-center gap-2 shrink-0'>
          {state && (
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium',
                state.workerOnline
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                  : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
              )}
            >
              <span
                aria-hidden='true'
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  state.workerOnline ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-rose-600 dark:bg-rose-400'
                )}
              />
              <span>{state.workerOnline ? '云端在线' : '引擎离线'}</span>
            </span>
          )}
          <button
            type='button'
            disabled={refreshing}
            onClick={() => void fetchState(true)}
            aria-label='刷新续火花状态'
            className={cn(BTN_SECONDARY, 'h-8 px-3 text-xs')}
          >
            <HeroIcon
              iconName='ArrowPathIcon'
              className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')}
            />
            <span className='hidden xs:inline'>{refreshing ? '刷新中' : '刷新'}</span>
          </button>
        </div>
      </header>

      {/* 解绑确认弹窗 */}
      <Modal
        className='flex items-center justify-center p-4'
        modalClassName='max-w-sm bg-white dark:bg-[#18181B] w-full p-6 rounded-2xl border border-neutral-200 dark:border-neutral-800 shadow-2xl'
        open={unbindModalOpen}
        closeModal={() => {
          if (!unbinding) setUnbindModalOpen(false);
        }}
      >
        <div className='space-y-4'>
          <div className='flex items-start gap-3'>
            <span
              aria-hidden='true'
              className='flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-400'
            >
              <HeroIcon iconName='ExclamationTriangleIcon' className='h-5 w-5' />
            </span>
            <div className='space-y-1'>
              <h2 className='text-base font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]'>
                彻底解绑并销毁凭证？
              </h2>
              <p className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                解绑后立即停止所有定时续火花任务，并从服务器物理删除加密登录凭证、好友台账与自定义文案，不可恢复。之后随时可重新开通并授权。
              </p>
            </div>
          </div>

          <div className='flex items-center justify-end gap-2 pt-2'>
            <button
              type='button'
              disabled={unbinding}
              onClick={() => setUnbindModalOpen(false)}
              className={cn(BTN_SECONDARY, 'px-4 py-2 text-xs')}
            >
              取消
            </button>
            <button
              type='button'
              disabled={unbinding}
              onClick={() => void handleUnbind()}
              className={cn(
                'inline-flex items-center justify-center gap-1.5 rounded-full bg-rose-600 text-white hover:bg-rose-700 px-5 py-2 text-xs font-semibold shadow-sm transition disabled:opacity-40',
                'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600'
              )}
            >
              {unbinding && <HeroIcon iconName='ArrowPathIcon' className='h-3.5 w-3.5 animate-spin' />}
              <span>{unbinding ? '正在销毁凭证…' : '确认解绑并销毁'}</span>
            </button>
          </div>
        </div>
      </Modal>

      {/* 单个好友专属文案编辑弹窗 */}
      {customMsgTarget && (
        <Modal
          className='flex items-center justify-center p-4'
          modalClassName='max-w-md bg-white dark:bg-[#18181B] w-full p-6 rounded-2xl border border-neutral-200 dark:border-neutral-800 shadow-2xl'
          open={!!customMsgTarget}
          closeModal={() => {
            if (!savingCustomMsg) setCustomMsgTarget(null);
          }}
        >
          <div className='space-y-4'>
            <div className='flex items-center justify-between border-b border-neutral-200 dark:border-neutral-800 pb-3'>
              <h2 className='text-sm font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA] truncate'>
                专属文案 · {customMsgTarget.display_name}
              </h2>
              <button
                type='button'
                disabled={savingCustomMsg}
                onClick={() => setCustomMsgTarget(null)}
                aria-label='关闭弹窗'
                className={cn(
                  'rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-[#09090B] dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-white transition',
                  FOCUS_RING
                )}
              >
                <HeroIcon iconName='XMarkIcon' className='h-4 w-4' />
              </button>
            </div>
            <div className='space-y-2'>
              <div className='flex items-center justify-between text-xs text-neutral-600 dark:text-neutral-400'>
                <label htmlFor='custom-friend-msg' className='font-medium text-[#18181B] dark:text-neutral-200'>
                  每日发送给 TA 的固定消息
                </label>
                <span className='tabular-nums text-[11px] text-neutral-500 dark:text-neutral-400'>
                  {customMsgInput.length} / 200
                </span>
              </div>
              <p id='custom-friend-msg-hint' className='text-[11px] text-neutral-500 dark:text-neutral-400'>
                留空保存将恢复跟随下方默认文案池随机发送。
              </p>
              <input
                id='custom-friend-msg'
                name='custom_message'
                type='text'
                maxLength={200}
                aria-describedby='custom-friend-msg-hint'
                placeholder='例如：早安 / 今天继续续火花'
                value={customMsgInput}
                onChange={(e) => setCustomMsgInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && !savingCustomMsg) {
                    void handleSaveCustomMessage();
                  }
                }}
                className={cn(INPUT_BASE, 'w-full px-3.5 py-2.5 text-base sm:text-sm')}
              />
            </div>
            <div className='flex items-center justify-between gap-2 pt-2'>
              <div>
                {customMsgTarget.custom_message && (
                  <button
                    type='button'
                    disabled={savingCustomMsg}
                    onClick={() => void handleSaveCustomMessage('')}
                    className='text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline underline-offset-4 disabled:opacity-40'
                  >
                    清空并恢复默认
                  </button>
                )}
              </div>
              <div className='flex items-center gap-2'>
                <button
                  type='button'
                  disabled={savingCustomMsg}
                  onClick={() => setCustomMsgTarget(null)}
                  className={cn(BTN_SECONDARY, 'px-4 py-2 text-xs')}
                >
                  取消
                </button>
                <button
                  type='button'
                  disabled={savingCustomMsg}
                  onClick={() => void handleSaveCustomMessage()}
                  className={cn(BTN_PRIMARY, 'px-5 py-2 text-xs')}
                >
                  {savingCustomMsg ? '保存中…' : '保存文案'}
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      <div className='pb-20'>
        {loading ? (
          <div className='p-5 sm:p-6 space-y-5' aria-busy='true' aria-label='正在加载自动续火花状态'>
            <div className='h-20 rounded-xl bg-neutral-100 dark:bg-neutral-900 animate-pulse' />
            <div className='h-44 rounded-xl bg-neutral-100 dark:bg-neutral-900 animate-pulse' />
            <div className='h-56 rounded-xl bg-neutral-100 dark:bg-neutral-900 animate-pulse' />
          </div>
        ) : !state ? (
          <section className='p-6 sm:p-10 flex flex-col items-center text-center space-y-4'>
            <span
              aria-hidden='true'
              className='flex h-12 w-12 items-center justify-center rounded-2xl border border-rose-200 bg-rose-50 text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400'
            >
              <HeroIcon iconName='ExclamationTriangleIcon' className='h-6 w-6' />
            </span>
            <div className='space-y-1.5 max-w-sm'>
              <h2 className='text-base font-semibold text-[#09090B] dark:text-[#FAFAFA]'>
                加载续火花服务状态失败
              </h2>
              <p className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                {loadError || '网络波动或服务暂时不可用，请重试。'}
              </p>
            </div>
            <button
              type='button'
              onClick={() => void fetchState(false)}
              className={cn(BTN_PRIMARY, 'px-6 py-2.5 text-xs')}
            >
              <HeroIcon iconName='ArrowPathIcon' className='h-4 w-4' />
              <span>重新加载</span>
            </button>
          </section>
        ) : (
          <div className='divide-y divide-neutral-200 dark:divide-neutral-800'>
            {/* 系统维护 / 权限提示横幅 */}
            {(servicePaused || disabledByAdmin || needsPhone) && (
              <div className='p-4 sm:px-6 space-y-3 bg-neutral-50 dark:bg-[#111113]'>
                {servicePaused && (
                  <div
                    role='alert'
                    className='flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200'
                  >
                    <HeroIcon iconName='ExclamationTriangleIcon' className='h-4 w-4 shrink-0 mt-0.5' />
                    <div>
                      <div className='font-semibold text-sm'>全站自动续火花服务已临时暂停</div>
                      <p className='mt-1 leading-relaxed'>
                        管理员当前已开启维护模式，所有定时任务暂不执行，恢复后将按原计划继续运行。
                      </p>
                    </div>
                  </div>
                )}

                {disabledByAdmin && (
                  <div
                    role='alert'
                    className='flex items-start gap-3 rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-200'
                  >
                    <HeroIcon iconName='ShieldExclamationIcon' className='h-4 w-4 shrink-0 mt-0.5' />
                    <div>
                      <div className='font-semibold text-sm'>当前账号的自动续火花权限已被管理员停用</div>
                      <p className='mt-1 leading-relaxed'>
                        如需恢复请联系论坛管理员；你也可以随时点击下方「解绑并清除」彻底销毁云端凭证。
                      </p>
                    </div>
                  </div>
                )}

                {needsPhone && (
                  <div className='rounded-xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#18181B] p-4 sm:p-5 space-y-3.5'>
                    <div className='flex items-start gap-3'>
                      <span
                        aria-hidden='true'
                        className='flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]'
                      >
                        <HeroIcon iconName='DevicePhoneMobileIcon' className='h-5 w-5' />
                      </span>
                      <div className='min-w-0'>
                        <h2 className='text-sm font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]'>
                          开通前需先绑定手机号
                        </h2>
                        <p className='mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                          每位同学限绑定 1 个抖音号与最多 {maxFriends} 位好友，绑定手机号可防止小号滥用云端资源（AES-256-GCM 加密，绝不公开）。
                        </p>
                      </div>
                    </div>
                    <div className='flex flex-wrap items-center gap-2.5'>
                      <button
                        type='button'
                        onClick={() =>
                          openAiPhoneBindingModal({
                            reason: '开通和使用「抖音自动续火花」服务前，请先绑定手机号'
                          })
                        }
                        className={cn(BTN_PRIMARY, 'px-5 py-2.5 text-xs')}
                      >
                        <HeroIcon iconName='DevicePhoneMobileIcon' className='h-4 w-4' />
                        <span>立即绑定手机号</span>
                      </button>
                      <button
                        type='button'
                        onClick={() => void router.push('/settings?tab=phone')}
                        className={cn(BTN_SECONDARY, 'px-4 py-2.5 text-xs')}
                      >
                        前往设置页绑定
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 未开通引导页 */}
            {!state.activated ? (
              <form
                onSubmit={(e) => void handleActivate(e)}
                aria-labelledby='streak-onboarding-title'
                className='p-5 sm:p-7 space-y-7'
              >
                <div className='space-y-2'>
                  <div className='inline-flex items-center gap-1.5 rounded-full border border-neutral-200 dark:border-neutral-800 bg-neutral-100 dark:bg-neutral-900 px-3 py-1 text-[11px] font-medium text-neutral-700 dark:text-neutral-300'>
                    <HeroIcon iconName='BoltIcon' className='h-3.5 w-3.5 text-[#09090B] dark:text-[#FAFAFA]' />
                    <span>云端定时托管 · 免挂机</span>
                  </div>
                  <h2
                    id='streak-onboarding-title'
                    className='text-xl sm:text-2xl font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]'
                  >
                    云端 24 小时自动续抖音火花
                  </h2>
                  <p className='text-sm leading-relaxed text-neutral-600 dark:text-neutral-400 max-w-xl'>
                    按你设定的北京时间与随机错峰窗口，自动向指定好友发送续火消息，上课或关机也能稳定不断火。
                  </p>
                </div>

                {/* 三列能力摘要（无嵌套卡片冗余） */}
                <dl className='grid grid-cols-1 sm:grid-cols-3 gap-5 border-y border-neutral-200 dark:border-neutral-800 py-5 text-xs'>
                  <div className='space-y-1.5'>
                    <dt className='flex items-center gap-2 font-semibold text-[#09090B] dark:text-[#FAFAFA]'>
                      <HeroIcon iconName='LockClosedIcon' className='h-4 w-4 text-neutral-600 dark:text-neutral-400' />
                      <span>AES-256-GCM 加密</span>
                    </dt>
                    <dd className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                      登录凭证按账号加密隔离，日志脱敏且不落盘截图，随时一键销毁。
                    </dd>
                  </div>
                  <div className='space-y-1.5'>
                    <dt className='flex items-center gap-2 font-semibold text-[#09090B] dark:text-[#FAFAFA]'>
                      <HeroIcon iconName='UsersIcon' className='h-4 w-4 text-neutral-600 dark:text-neutral-400' />
                      <span>仅续指定好友</span>
                    </dt>
                    <dd className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                      每人 1 个抖音号、最多 {maxFriends} 位已有私信好友，绝不触达陌生人。
                    </dd>
                  </div>
                  <div className='space-y-1.5'>
                    <dt className='flex items-center gap-2 font-semibold text-[#09090B] dark:text-[#FAFAFA]'>
                      <HeroIcon iconName='BellAlertIcon' className='h-4 w-4 text-neutral-600 dark:text-neutral-400' />
                      <span>失效即时提醒</span>
                    </dt>
                    <dd className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                      检测到网页登录态失效后立即停止任务，并通过站内通知提醒续签。
                    </dd>
                  </div>
                </dl>

                {/* 风险与隐私须知 */}
                <div className='rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#141417] p-4 sm:p-5 space-y-2.5'>
                  <h3 className='text-xs font-semibold tracking-wide text-[#09090B] dark:text-[#FAFAFA]'>
                    服务风险与隐私须知
                  </h3>
                  <ol className='list-decimal pl-4 space-y-1.5 text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                    <li>
                      本服务基于抖音网页版登录态运行，首次异地登录可能触发抖音官方短信或二次安全核验，系统绝不会绕过平台安全验证。
                    </li>
                    <li>
                      建议开通后先使用常用好友演练测试；如因平台风控导致消息延迟或登录态失效，需由本人知悉并承担相应风险。
                    </li>
                    <li>
                      你可以随时点击「解绑并清除」立即终止定时任务并物理删除全部云端凭证与联系人台账。
                    </li>
                  </ol>
                </div>

                {/* 同意条款勾选行（完整热区 + 明确错误回显） */}
                <div className='space-y-2'>
                  <label
                    htmlFor='streak-consent'
                    className={cn(
                      'flex items-start gap-3 rounded-xl border p-3.5 cursor-pointer transition select-none',
                      consentError
                        ? 'border-rose-500 bg-rose-50/70 dark:border-rose-500/60 dark:bg-rose-500/10'
                        : consentChecked
                        ? 'border-[#09090B] bg-neutral-50 dark:border-[#FAFAFA] dark:bg-[#18181B]'
                        : 'border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#111113] hover:border-neutral-500 dark:hover:border-neutral-500'
                    )}
                  >
                    <input
                      ref={consentInputRef}
                      id='streak-consent'
                      name='acceptedRisk'
                      type='checkbox'
                      checked={consentChecked}
                      aria-invalid={Boolean(consentError) || undefined}
                      aria-describedby={consentError ? 'streak-consent-error' : undefined}
                      onChange={(e) => {
                        setConsentChecked(e.target.checked);
                        if (e.target.checked) setConsentError('');
                      }}
                      className='mt-0.5 h-4 w-4 shrink-0 rounded border-[#767676] accent-[#09090B] dark:accent-[#FAFAFA] cursor-pointer'
                    />
                    <span className='text-xs sm:text-[13px] leading-relaxed font-medium text-[#09090B] dark:text-[#FAFAFA]'>
                      我已阅读并同意上述须知，授权 Campus Forum云端代为执行每日续火花
                    </span>
                  </label>
                  {consentError && (
                    <p
                      id='streak-consent-error'
                      role='alert'
                      className='flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400'
                    >
                      <HeroIcon iconName='ExclamationCircleIcon' className='h-4 w-4 shrink-0' />
                      <span>{consentError}</span>
                    </p>
                  )}
                </div>

                {/* 主 CTA 按钮：默认高对比纯黑/纯白，无需悬停即可清晰看见 */}
                <div className='space-y-2'>
                  <button
                    type='submit'
                    disabled={activating || needsPhone || servicePaused || !state.workerOnline}
                    className={cn(BTN_PRIMARY, 'w-full min-h-[48px] px-6 py-3 text-sm')}
                  >
                    {activating ? (
                      <HeroIcon iconName='ArrowPathIcon' className='h-4 w-4 animate-spin' />
                    ) : (
                      <HeroIcon iconName='FireIcon' solid className='h-4 w-4' />
                    )}
                    <span>
                      {activating
                        ? '正在开通自动续火花服务…'
                        : needsPhone
                        ? '请先完成上方手机号绑定'
                        : servicePaused
                        ? '服务维护中，暂不可开通'
                        : !state.workerOnline
                        ? '云端引擎离线维护中'
                        : '开通自动续火花'}
                    </span>
                  </button>
                  {!needsPhone && !servicePaused && state.workerOnline && (
                    <p className='text-center text-[11px] text-neutral-500 dark:text-neutral-400'>
                      开通后仅需 3 步：授权抖音 → 勾选好友 → 保存每日发送时间，全程约 1 分钟
                    </p>
                  )}
                </div>
              </form>
            ) : (
              <>
                {/* 顶部三格实时状态台账 */}
                <div className='grid grid-cols-3 divide-x divide-neutral-200 dark:divide-neutral-800 bg-neutral-50/80 dark:bg-[#111113]'>
                  <div className='px-4 py-4 sm:px-6 space-y-1 min-w-0'>
                    <div className='text-[11px] font-medium text-neutral-500 dark:text-neutral-400'>
                      授权状态
                    </div>
                    <div className='flex items-center gap-1.5 text-sm font-semibold'>
                      <span
                        aria-hidden='true'
                        className={cn(
                          'h-2 w-2 shrink-0 rounded-full',
                          hasCredentials && sessionStatus === 'ok'
                            ? 'bg-emerald-500'
                            : sessionStatus === 'expired'
                            ? 'bg-rose-500 animate-pulse'
                            : 'bg-neutral-400 dark:bg-neutral-500'
                        )}
                      />
                      <span
                        className={cn(
                          'truncate',
                          sessionStatus === 'expired'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-[#09090B] dark:text-[#FAFAFA]'
                        )}
                      >
                        {sessionLabel}
                      </span>
                    </div>
                  </div>

                  <div className='px-4 py-4 sm:px-6 space-y-1 min-w-0'>
                    <div className='flex items-center gap-1.5 text-[11px] font-medium text-neutral-500 dark:text-neutral-400'>
                      <span>已选好友</span>
                      {selectionDirty && (
                        <span className='rounded bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300 px-1.5 py-0.5 text-[10px] font-semibold'>
                          未保存
                        </span>
                      )}
                    </div>
                    <div className='text-sm font-semibold tabular-nums text-[#09090B] dark:text-[#FAFAFA]'>
                      {selectedSet.size}{' '}
                      <span className='font-normal text-neutral-400 dark:text-neutral-500'>
                        / {maxFriends}
                      </span>
                    </div>
                  </div>

                  <div className='px-4 py-4 sm:px-6 space-y-0.5 min-w-0'>
                    <div className='text-[11px] font-medium text-neutral-500 dark:text-neutral-400'>
                      下次自动发送
                    </div>
                    <div className='text-sm font-semibold tabular-nums text-[#09090B] dark:text-[#FAFAFA] truncate'>
                      {nextRunSummary.main}
                    </div>
                    <div className='text-[11px] text-neutral-500 dark:text-neutral-400 truncate'>
                      {nextRunSummary.sub}
                    </div>
                  </div>
                </div>

                {/* 未完成初始化时的 3 步快速导航进度条 */}
                {showSetupStepper && (
                  <div className='px-5 py-3.5 sm:px-6 bg-white dark:bg-[#09090B]'>
                    <ol className='grid grid-cols-3 gap-2 sm:gap-3 text-xs'>
                      {[
                        {
                          num: '01',
                          title: '授权抖音号',
                          done: step1Done,
                          active: !step1Done
                        },
                        {
                          num: '02',
                          title: '勾选好友并保存',
                          done: step2Done,
                          active: step1Done && !step2Done
                        },
                        {
                          num: '03',
                          title: '每日自动续火',
                          done: step3Ready,
                          active: false
                        }
                      ].map((step) => (
                        <li
                          key={step.num}
                          aria-current={step.active ? 'step' : undefined}
                          className={cn(
                            'flex items-center gap-2 rounded-lg border px-2.5 py-2 transition',
                            step.done
                              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'
                              : step.active
                              ? 'border-[#09090B] bg-neutral-100/80 text-[#09090B] dark:border-[#FAFAFA] dark:bg-[#18181B] dark:text-[#FAFAFA]'
                              : 'border-neutral-200 dark:border-neutral-800 text-neutral-500 dark:text-neutral-400'
                          )}
                        >
                          <span
                            aria-hidden='true'
                            className={cn(
                              'flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums',
                              step.done
                                ? 'bg-emerald-600 text-white'
                                : step.active
                                ? 'bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]'
                                : 'bg-neutral-200 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400'
                            )}
                          >
                            {step.done ? (
                              <HeroIcon iconName='CheckIcon' className='h-3 w-3 stroke-[3]' />
                            ) : (
                              step.num
                            )}
                          </span>
                          <span className='truncate font-medium'>{step.title}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {/* 后台实时执行 / 同步状态条 */}
                {isBackgroundBusy && (
                  <div
                    role='status'
                    aria-live='polite'
                    className='flex flex-wrap items-center justify-between gap-3 bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B] px-4 sm:px-6 py-3.5 text-xs'
                  >
                    <div className='flex items-center gap-2.5 min-w-0'>
                      <HeroIcon iconName='ArrowPathIcon' className='h-4 w-4 shrink-0 animate-spin' />
                      <div className='min-w-0'>
                        <div className='font-semibold'>
                          {state.status?.running
                            ? '云端正在执行续火花发送任务…'
                            : '云端正在同步抖音私信好友列表…'}
                        </div>
                        <p className='text-[11px] opacity-80'>
                          通常需要 20～90 秒，完成后自动刷新并提示结果，期间可放心离开
                        </p>
                      </div>
                    </div>
                    <button
                      type='button'
                      disabled={resettingRun}
                      onClick={() => void handleResetRunning()}
                      className='shrink-0 rounded-full border border-white/40 dark:border-[#09090B]/30 px-3.5 py-1.5 text-[11px] font-semibold hover:bg-white/20 dark:hover:bg-[#09090B]/10 transition disabled:opacity-40'
                    >
                      {resettingRun ? '重置中…' : '卡住？重置状态'}
                    </button>
                  </div>
                )}

                {/* 区块 01 · 抖音账号授权 */}
                <section className='p-5 sm:px-6 sm:py-6 space-y-4'>
                  <div className='flex flex-wrap items-start justify-between gap-3'>
                    <div className='space-y-1'>
                      <div className='flex flex-wrap items-center gap-2'>
                        <span className='font-mono text-[11px] font-semibold text-neutral-400 dark:text-neutral-500'>
                          01
                        </span>
                        <h2 className='text-[15px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]'>
                          抖音账号授权
                        </h2>
                        {hasCredentials && sessionStatus === 'ok' && (
                          <span className='inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'>
                            <HeroIcon iconName='CheckCircleIcon' className='h-3.5 w-3.5' />
                            <span>已连接</span>
                          </span>
                        )}
                        {sessionStatus === 'expired' && (
                          <span className='inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'>
                            <HeroIcon iconName='ExclamationCircleIcon' className='h-3.5 w-3.5' />
                            <span>已失效 · 需续签</span>
                          </span>
                        )}
                      </div>
                      <p className='text-xs text-neutral-500 dark:text-neutral-400'>
                        凭证以 AES-256-GCM 加密隔离存放，绝不保存聊天截图或明文密码
                      </p>
                    </div>

                    <div className='flex flex-wrap items-center gap-2'>
                      {hasCredentials && (
                        <button
                          type='button'
                          disabled={checkingSession || isScanningActive || !state.workerOnline}
                          onClick={() => void handleCheckSession()}
                          className={cn(BTN_SECONDARY, 'px-3.5 py-1.5 text-xs')}
                        >
                          {checkingSession && (
                            <HeroIcon iconName='ArrowPathIcon' className='h-3.5 w-3.5 animate-spin' />
                          )}
                          <span>{checkingSession ? '检测中…' : '检测登录态'}</span>
                        </button>
                      )}
                      <button
                        type='button'
                        disabled={unbinding}
                        onClick={() => setUnbindModalOpen(true)}
                        className={cn(BTN_DANGER, 'px-3.5 py-1.5 text-xs')}
                      >
                        解绑并清除
                      </button>
                    </div>
                  </div>

                  {/* 授权方式双通道 Tab */}
                  <div className='rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-[#111113] overflow-hidden'>
                    <div
                      role='tablist'
                      aria-label='抖音授权方式'
                      className='flex overflow-x-auto no-scrollbar border-b border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#09090B] px-3'
                    >
                      <button
                        ref={qrTabRef}
                        id='auth-tab-qr'
                        type='button'
                        role='tab'
                        aria-selected={authTab === 'qr'}
                        tabIndex={authTab === 'qr' ? 0 : -1}
                        onClick={() => setAuthTab('qr')}
                        onKeyDown={(e) => handleAuthTabKeyDown(e, 'qr')}
                        className={cn(
                          'relative shrink-0 px-3.5 py-3 text-xs font-medium transition-colors whitespace-nowrap',
                          FOCUS_RING,
                          authTab === 'qr'
                            ? 'text-[#09090B] dark:text-[#FAFAFA] after:content-[""] after:absolute after:inset-x-1 after:bottom-0 after:border-b-2 after:border-[#09090B] dark:after:border-[#FAFAFA]'
                            : 'text-neutral-500 hover:text-[#09090B] dark:text-neutral-400 dark:hover:text-neutral-200'
                        )}
                      >
                        扫码授权（推荐 · 支持免登录扫码页）
                      </button>
                      <button
                        ref={smsTabRef}
                        id='auth-tab-sms'
                        type='button'
                        role='tab'
                        aria-selected={authTab === 'phone_sms'}
                        tabIndex={authTab === 'phone_sms' ? 0 : -1}
                        onClick={() => setAuthTab('phone_sms')}
                        onKeyDown={(e) => handleAuthTabKeyDown(e, 'phone_sms')}
                        className={cn(
                          'relative shrink-0 px-3.5 py-3 text-xs font-medium transition-colors whitespace-nowrap',
                          FOCUS_RING,
                          authTab === 'phone_sms'
                            ? 'text-[#09090B] dark:text-[#FAFAFA] after:content-[""] after:absolute after:inset-x-1 after:bottom-0 after:border-b-2 after:border-[#09090B] dark:after:border-[#FAFAFA]'
                            : 'text-neutral-500 hover:text-[#09090B] dark:text-neutral-400 dark:hover:text-neutral-200'
                        )}
                      >
                        手机号验证码登录（单机直登）
                      </button>
                    </div>

                    {/* Tab Panel 1：扫码授权 + 免登录临时扫码页 */}
                    <div role='tabpanel' aria-labelledby='auth-tab-qr' hidden={authTab !== 'qr'}>
                      <div className='p-4 sm:p-5 space-y-4'>
                        {loginState.status === 'idle' || loginState.mode !== 'qr' ? (
                          <div className='flex flex-col sm:flex-row sm:items-center justify-between gap-4'>
                            <div className='space-y-1'>
                              <div className='text-sm font-medium text-[#09090B] dark:text-[#FAFAFA]'>
                                {hasCredentials
                                  ? '需要重新授权或切换抖音号？'
                                  : '使用抖音 App 摄像头扫一扫完成授权'}
                              </div>
                              <p className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                                单部手机不方便扫码时，出码后可一键生成「免登录临时扫码页」发给电脑或室友手机点开直扫，不暴露任何论坛账号信息。
                              </p>
                            </div>
                            <button
                              type='button'
                              disabled={
                                isScanningActive ||
                                needsPhone ||
                                servicePaused ||
                                disabledByAdmin ||
                                !state.workerOnline
                              }
                              onClick={() => void handleStartQrLogin(false)}
                              className={cn(BTN_PRIMARY, 'shrink-0 min-h-[42px] px-5 py-2.5 text-xs')}
                            >
                              <HeroIcon iconName='QrCodeIcon' className='h-4 w-4' />
                              <span>{hasCredentials ? '重新扫码续签' : '生成登录二维码'}</span>
                            </button>
                          </div>
                        ) : (
                          <div className='space-y-4'>
                            {/* 四阶段进度条 */}
                            {isScanningActive && (
                              <ol className='grid grid-cols-4 gap-2' aria-label='扫码授权进度'>
                                {['生成二维码', '手机扫码', '安全核验', '授权完成'].map((label, idx) => {
                                  const active = idx <= loginStepIdx;
                                  return (
                                    <li
                                      key={label}
                                      aria-current={idx === loginStepIdx ? 'step' : undefined}
                                      className='space-y-1.5'
                                    >
                                      <div
                                        className={cn(
                                          'h-1.5 rounded-full transition-colors',
                                          active
                                            ? 'bg-[#09090B] dark:bg-[#FAFAFA]'
                                            : 'bg-neutral-200 dark:bg-neutral-800'
                                        )}
                                      />
                                      <div
                                        className={cn(
                                          'text-[11px] font-medium truncate',
                                          active
                                            ? 'text-[#09090B] dark:text-[#FAFAFA]'
                                            : 'text-neutral-400 dark:text-neutral-500'
                                        )}
                                      >
                                        {label}
                                      </div>
                                    </li>
                                  );
                                })}
                              </ol>
                            )}

                            <div className='flex flex-wrap items-center justify-between gap-2'>
                              <span
                                role='status'
                                aria-live='polite'
                                className='text-xs font-medium text-[#09090B] dark:text-[#FAFAFA]'
                              >
                                {loginState.message || '正在准备二维码…'}
                              </span>
                              {isScanningActive ? (
                                <div className='flex items-center gap-2 shrink-0'>
                                  <button
                                    type='button'
                                    onClick={() => void handleStartQrLogin(true)}
                                    className={cn(BTN_SECONDARY, 'px-3 py-1.5 text-[11px]')}
                                  >
                                    刷新二维码
                                  </button>
                                  <button
                                    type='button'
                                    onClick={() => void handleCancelQrLogin()}
                                    className={cn(BTN_SECONDARY, 'px-3 py-1.5 text-[11px]')}
                                  >
                                    取消
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type='button'
                                  onClick={() => setLoginState(EMPTY_LOGIN_STATE)}
                                  className={cn(BTN_SECONDARY, 'px-3 py-1.5 text-[11px]')}
                                >
                                  关闭
                                </button>
                              )}
                            </div>

                            {loginState.status === 'need_sms' ? (
                              <form
                                onSubmit={(e) => void handleSubmitSmsCode(e)}
                                className='rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#09090B] p-4 space-y-3'
                              >
                                <div className='flex flex-wrap items-center justify-between gap-2'>
                                  <label
                                    htmlFor='qr-2fa-otp'
                                    className='text-xs font-semibold text-[#09090B] dark:text-[#FAFAFA]'
                                  >
                                    抖音二次短信核验
                                  </label>
                                  <button
                                    type='button'
                                    disabled={sendingSms || smsCooldown > 0}
                                    onClick={() => void handleSendSmsCode()}
                                    className={cn(BTN_SECONDARY, 'px-3 py-1.5 text-[11px]')}
                                  >
                                    {sendingSms
                                      ? '触发中…'
                                      : smsCooldown > 0
                                      ? `已发送 (${smsCooldown}s)`
                                      : loginState.sms_sent
                                      ? '重新发送短信'
                                      : '发送短信验证码'}
                                  </button>
                                </div>
                                <p
                                  id='qr-2fa-hint'
                                  className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'
                                >
                                  {loginState.sms_hint ||
                                    '抖音要求通过您本人手机号完成一次短信核验，请输入收到的 4～6 位数字验证码。'}
                                </p>
                                <div className='flex flex-col sm:flex-row items-stretch sm:items-center gap-2'>
                                  <input
                                    ref={qrOtpInputRef}
                                    id='qr-2fa-otp'
                                    name='otp'
                                    type='text'
                                    inputMode='numeric'
                                    autoComplete='one-time-code'
                                    enterKeyHint='done'
                                    maxLength={8}
                                    aria-invalid={Boolean(smsCodeError) || undefined}
                                    aria-describedby={
                                      smsCodeError ? 'qr-2fa-hint qr-2fa-error' : 'qr-2fa-hint'
                                    }
                                    placeholder='输入收到的短信验证码'
                                    value={smsCode}
                                    onChange={(e) => {
                                      setSmsCode(e.target.value.replace(/\D+/g, ''));
                                      if (smsCodeError) setSmsCodeError('');
                                    }}
                                    className={cn(
                                      INPUT_BASE,
                                      'flex-1 min-h-[44px] px-4 py-2.5 text-base sm:text-sm font-mono tracking-[0.28em]'
                                    )}
                                  />
                                  <button
                                    type='submit'
                                    disabled={submittingSms}
                                    className={cn(BTN_PRIMARY, 'rounded-xl min-h-[44px] px-6 py-2.5 text-xs')}
                                  >
                                    {submittingSms ? '校验中…' : '提交验证码'}
                                  </button>
                                </div>
                                {smsCodeError && (
                                  <p
                                    id='qr-2fa-error'
                                    role='alert'
                                    className='text-xs font-medium text-rose-600 dark:text-rose-400'
                                  >
                                    {smsCodeError}
                                  </p>
                                )}
                              </form>
                            ) : loginState.qrcode ? (
                              <div className='flex flex-col items-center gap-4 py-2'>
                                <div className='rounded-2xl border-2 border-neutral-200 dark:border-neutral-700 bg-white p-4 shadow-sm'>
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={loginState.qrcode}
                                    alt={
                                      loginState.stage === 'verify_qr'
                                        ? '抖音二次安全验证二维码'
                                        : '抖音扫码登录二维码'
                                    }
                                    className='h-52 w-52 object-contain select-none'
                                  />
                                </div>

                                <div className='flex flex-wrap items-center justify-center gap-2.5'>
                                  <button
                                    type='button'
                                    disabled={creatingShare}
                                    onClick={() => void handleCreateShareLink()}
                                    className={cn(BTN_PRIMARY, 'min-h-[40px] px-5 py-2 text-xs')}
                                  >
                                    <HeroIcon iconName='ShareIcon' className='h-4 w-4' />
                                    <span>
                                      {creatingShare ? '生成中…' : '生成并复制免登录扫码页链接'}
                                    </span>
                                  </button>
                                  <a
                                    href={loginState.qrcode}
                                    download={
                                      loginState.stage === 'verify_qr'
                                        ? 'douyin-verify-qr.png'
                                        : 'douyin-streak-qr.png'
                                    }
                                    className={cn(BTN_SECONDARY, 'min-h-[40px] px-4 py-2 text-xs')}
                                  >
                                    <HeroIcon iconName='ArrowDownTrayIcon' className='h-4 w-4' />
                                    <span>保存二维码图片</span>
                                  </a>
                                </div>

                                {/* 一次性临时扫码页链接条 */}
                                {shareLink && (
                                  <div className='w-full max-w-md rounded-xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#09090B] p-3.5 space-y-2.5 text-left'>
                                    <div className='flex items-center justify-between gap-2 text-xs'>
                                      <span className='font-semibold text-[#09090B] dark:text-[#FAFAFA]'>
                                        免登录临时扫码页（不含论坛账号）
                                      </span>
                                      <span className='tabular-nums font-medium text-amber-700 dark:text-amber-400'>
                                        {formatCountdown(shareLink.remainingSec)} 后失效
                                      </span>
                                    </div>
                                    <div className='flex items-center gap-2'>
                                      <input
                                        type='text'
                                        readOnly
                                        aria-label='免登录临时扫码页链接'
                                        value={shareLink.url}
                                        onFocus={(e) => e.currentTarget.select()}
                                        className='flex-1 min-w-0 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-[#18181B] px-2.5 py-2 text-xs font-mono text-neutral-800 dark:text-neutral-200 outline-none'
                                      />
                                      <button
                                        type='button'
                                        onClick={() => void handleCopyExistingShareLink()}
                                        className={cn(BTN_SECONDARY, 'shrink-0 rounded-lg px-3 py-2 text-xs')}
                                      >
                                        复制
                                      </button>
                                      <button
                                        type='button'
                                        disabled={revokingShare}
                                        onClick={() => void handleRevokeShareLink()}
                                        className={cn(BTN_DANGER, 'shrink-0 rounded-lg px-3 py-2 text-xs')}
                                      >
                                        {revokingShare ? '撤销中' : '撤销'}
                                      </button>
                                    </div>
                                  </div>
                                )}

                                <p className='max-w-md text-center text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                                  {loginState.stage === 'verify_qr'
                                    ? '这是抖音弹出的二次安全验证新码，请使用抖音 App 摄像头扫一扫完成核验。'
                                    : '抖音新版限制从相册直接识别登录码。单部手机可点上方「生成并复制免登录扫码页链接」发给电脑、平板或室友手机点开，再用自己手机抖音扫一扫。'}
                                </p>
                              </div>
                            ) : isScanningActive ? (
                              <div className='flex items-center gap-3 py-4 text-xs text-neutral-700 dark:text-neutral-300'>
                                <HeroIcon
                                  iconName='ArrowPathIcon'
                                  className='h-4 w-4 shrink-0 animate-spin text-[#09090B] dark:text-[#FAFAFA]'
                                />
                                <span>正在启动云端隔离浏览器并拉取官方二维码，通常需 10～18 秒…</span>
                              </div>
                            ) : (
                              <div
                                role='alert'
                                className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 dark:border-rose-500/40 dark:bg-rose-500/10 px-4 py-3 text-xs text-rose-800 dark:text-rose-200'
                              >
                                <span className='leading-relaxed'>
                                  {loginState.error || loginState.message || '扫码授权已超时或中断'}
                                </span>
                                <button
                                  type='button'
                                  onClick={() => void handleStartQrLogin(true)}
                                  className={cn(BTN_PRIMARY, 'shrink-0 px-4 py-2 text-xs')}
                                >
                                  重新生成二维码
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Tab Panel 2：手机号 + 抖音短信验证码直接登录 */}
                    <div role='tabpanel' aria-labelledby='auth-tab-sms' hidden={authTab !== 'phone_sms'}>
                      <div className='p-4 sm:p-5 space-y-4'>
                        {loginState.mode === 'phone_sms' && loginState.status === 'need_sms' ? (
                          <form onSubmit={(e) => void handleSubmitSmsCode(e)} className='space-y-3.5'>
                            <div className='flex flex-wrap items-center justify-between gap-2'>
                              <label
                                htmlFor='direct-sms-otp'
                                className='text-xs font-semibold text-[#09090B] dark:text-[#FAFAFA]'
                              >
                                输入抖音登录短信验证码
                              </label>
                              <div className='flex items-center gap-2'>
                                <button
                                  type='button'
                                  disabled={sendingSms || smsCooldown > 0}
                                  onClick={() => void handleSendSmsCode()}
                                  className={cn(BTN_SECONDARY, 'px-3 py-1.5 text-[11px]')}
                                >
                                  {sendingSms
                                    ? '重发中…'
                                    : smsCooldown > 0
                                    ? `重新获取 (${smsCooldown}s)`
                                    : '重新获取验证码'}
                                </button>
                                <button
                                  type='button'
                                  onClick={() => void handleCancelQrLogin()}
                                  className={cn(BTN_SECONDARY, 'px-3 py-1.5 text-[11px]')}
                                >
                                  换个号码
                                </button>
                              </div>
                            </div>

                            <p
                              id='direct-sms-otp-hint'
                              className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'
                            >
                              {loginState.message ||
                                loginState.sms_hint ||
                                '请输入手机收到的 4～6 位抖音登录短信验证码。'}
                            </p>

                            <div className='flex flex-col sm:flex-row items-stretch sm:items-center gap-2'>
                              <input
                                ref={directOtpInputRef}
                                id='direct-sms-otp'
                                name='otp'
                                type='text'
                                inputMode='numeric'
                                autoComplete='one-time-code'
                                enterKeyHint='done'
                                maxLength={6}
                                aria-invalid={Boolean(smsCodeError) || undefined}
                                aria-describedby={
                                  smsCodeError
                                    ? 'direct-sms-otp-hint direct-sms-otp-error'
                                    : 'direct-sms-otp-hint'
                                }
                                placeholder='输入 4～6 位验证码'
                                value={smsCode}
                                onChange={(e) => {
                                  setSmsCode(e.target.value.replace(/\D+/g, ''));
                                  if (smsCodeError) setSmsCodeError('');
                                }}
                                className={cn(
                                  INPUT_BASE,
                                  'flex-1 min-h-[44px] px-4 py-2.5 text-base sm:text-sm font-mono tracking-[0.28em]'
                                )}
                              />
                              <button
                                type='submit'
                                disabled={submittingSms}
                                className={cn(BTN_PRIMARY, 'rounded-xl min-h-[44px] px-6 py-2.5 text-xs')}
                              >
                                {submittingSms ? '登录校验中…' : '验证并登录'}
                              </button>
                            </div>
                            {smsCodeError && (
                              <p
                                id='direct-sms-otp-error'
                                role='alert'
                                className='text-xs font-medium text-rose-600 dark:text-rose-400'
                              >
                                {smsCodeError}
                              </p>
                            )}
                          </form>
                        ) : loginState.mode === 'phone_sms' &&
                          (loginState.status === 'queuing' || loginState.status === 'starting') ? (
                          <div className='flex items-center justify-between gap-3 py-3'>
                            <div
                              role='status'
                              aria-live='polite'
                              className='flex items-center gap-2.5 text-xs text-neutral-700 dark:text-neutral-300'
                            >
                              <HeroIcon
                                iconName='ArrowPathIcon'
                                className='h-4 w-4 shrink-0 animate-spin text-[#09090B] dark:text-[#FAFAFA]'
                              />
                              <span>{loginState.message || '正在向抖音请求发送登录短信验证码…'}</span>
                            </div>
                            <button
                              type='button'
                              onClick={() => void handleCancelQrLogin()}
                              className={cn(BTN_SECONDARY, 'shrink-0 px-3.5 py-1.5 text-xs')}
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <form onSubmit={(e) => void handleStartPhoneSmsLogin(e)} className='space-y-3.5'>
                            <div className='space-y-1'>
                              <label
                                htmlFor='dy-login-phone'
                                className='block text-xs font-semibold text-[#09090B] dark:text-[#FAFAFA]'
                              >
                                抖音账号绑定手机号（+86）
                              </label>
                              <p
                                id='dy-login-phone-hint'
                                className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'
                              >
                                手机号仅用于本次提交给抖音官方获取登录短信，绝不落盘保存。部分账号或云端出口可能被抖音要求改用手机 App 扫码登录。
                              </p>
                            </div>

                            {loginState.mode === 'phone_sms' &&
                              (loginState.status === 'failed' || loginState.status === 'expired') && (
                                <div
                                  role='alert'
                                  className='rounded-xl border border-rose-300 bg-rose-50 dark:border-rose-500/40 dark:bg-rose-500/10 p-3.5 text-xs leading-relaxed text-rose-800 dark:text-rose-200 space-y-3'
                                >
                                  <div className='flex items-start gap-2'>
                                    <HeroIcon
                                      iconName='ExclamationCircleIcon'
                                      className='h-4 w-4 shrink-0 mt-0.5'
                                    />
                                    <p>{loginState.message || loginState.error || '短信登录未完成'}</p>
                                  </div>
                                  <div className='flex flex-wrap items-center gap-2'>
                                    <button
                                      type='button'
                                      onClick={() => {
                                        setAuthTab('qr');
                                        void handleStartQrLogin(true);
                                      }}
                                      className={cn(BTN_PRIMARY, 'px-4 py-2 text-xs')}
                                    >
                                      <HeroIcon iconName='QrCodeIcon' className='h-3.5 w-3.5' />
                                      <span>改用扫码授权（支持免登录扫码页）</span>
                                    </button>
                                  </div>
                                </div>
                              )}

                            <div className='flex flex-col sm:flex-row items-stretch sm:items-center gap-2'>
                              <input
                                ref={phoneInputRef}
                                id='dy-login-phone'
                                name='phone'
                                type='tel'
                                inputMode='numeric'
                                autoComplete='tel-national'
                                enterKeyHint='send'
                                maxLength={11}
                                aria-invalid={Boolean(phoneFormError) || undefined}
                                aria-describedby={
                                  phoneFormError
                                    ? 'dy-login-phone-hint dy-login-phone-error'
                                    : 'dy-login-phone-hint'
                                }
                                placeholder='输入 11 位抖音绑定手机号'
                                value={phoneInput}
                                onChange={(e) => {
                                  setPhoneInput(e.target.value.replace(/\D+/g, '').slice(0, 11));
                                  if (phoneFormError) setPhoneFormError('');
                                }}
                                className={cn(
                                  INPUT_BASE,
                                  'flex-1 min-h-[44px] px-4 py-2.5 text-base sm:text-sm tabular-nums tracking-wider'
                                )}
                              />
                              <button
                                type='submit'
                                disabled={
                                  startingSmsLogin ||
                                  isScanningActive ||
                                  needsPhone ||
                                  servicePaused ||
                                  disabledByAdmin ||
                                  !state.workerOnline
                                }
                                className={cn(BTN_PRIMARY, 'rounded-xl shrink-0 min-h-[44px] px-5 py-2.5 text-xs')}
                              >
                                {startingSmsLogin ? '请求发码中…' : '获取抖音登录验证码'}
                              </button>
                            </div>
                            {phoneFormError && (
                              <p
                                id='dy-login-phone-error'
                                role='alert'
                                className='text-xs font-medium text-rose-600 dark:text-rose-400'
                              >
                                {phoneFormError}
                              </p>
                            )}
                          </form>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                {/* 区块 02 · 续火花好友名单 */}
                <section className='p-5 sm:px-6 sm:py-6 space-y-4'>
                  <div className='flex flex-wrap items-center justify-between gap-3'>
                    <div className='space-y-1'>
                      <div className='flex items-center gap-2'>
                        <span className='font-mono text-[11px] font-semibold text-neutral-400 dark:text-neutral-500'>
                          02
                        </span>
                        <h2 className='text-[15px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]'>
                          续火花好友名单
                        </h2>
                        <span className='rounded-full border border-neutral-200 dark:border-neutral-800 bg-neutral-100 dark:bg-neutral-900 px-2.5 py-0.5 text-[11px] tabular-nums font-medium text-neutral-700 dark:text-neutral-300'>
                          已选 {selectedSet.size} / {maxFriends}
                        </span>
                      </div>
                      <p className='text-xs text-neutral-500 dark:text-neutral-400'>
                        仅向你勾选并保存的已有私信好友发送，绝不触达陌生人
                        {state.ledger?.contacts_at && (
                          <span className='ml-2 tabular-nums text-[11px] text-neutral-500 dark:text-neutral-400'>
                            · 上次同步 {formatIsoTime(state.ledger.contacts_at)}
                          </span>
                        )}
                      </p>
                    </div>

                    <button
                      type='button'
                      disabled={
                        !hasCredentials ||
                        syncingContacts ||
                        servicePaused ||
                        disabledByAdmin ||
                        !state.workerOnline
                      }
                      onClick={() => void handleSyncContacts()}
                      className={cn(
                        hasCredentials && totalContactsCount === 0 ? BTN_PRIMARY : BTN_SECONDARY,
                        'min-h-[38px] px-4 py-2 text-xs'
                      )}
                    >
                      <HeroIcon
                        iconName='ArrowPathIcon'
                        className={cn('h-3.5 w-3.5', syncingContacts && 'animate-spin')}
                      />
                      <span>{syncingContacts ? '同步中…' : '同步好友列表'}</span>
                    </button>
                  </div>

                  {/* 已选好友胶囊 */}
                  {selectedNamesArray.length > 0 && (
                    <div className='flex flex-wrap items-center gap-1.5'>
                      {selectedNamesArray.map((name) => (
                        <button
                          key={name}
                          type='button'
                          onClick={() => toggleContactSelected(name)}
                          aria-label={`取消勾选好友 ${name}`}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full bg-[#09090B] text-white hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7] px-3 py-1 text-[11px] font-medium transition',
                            FOCUS_RING
                          )}
                        >
                          <span className='max-w-[140px] truncate'>{name}</span>
                          <HeroIcon iconName='XMarkIcon' className='h-3 w-3 opacity-80' />
                        </button>
                      ))}
                      <button
                        type='button'
                        onClick={handleClearSelection}
                        className={cn(BTN_DANGER, 'px-2.5 py-1 text-[11px]')}
                      >
                        清空已选
                      </button>
                    </div>
                  )}

                  {state.ledger?.contacts_error && (
                    <div
                      role='alert'
                      className='flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200'
                    >
                      <HeroIcon iconName='ExclamationTriangleIcon' className='h-4 w-4 shrink-0 mt-0.5' />
                      <span>同步提示：{state.ledger.contacts_error}</span>
                    </div>
                  )}

                  {totalContactsCount === 0 ? (
                    <div className='rounded-xl border border-dashed border-neutral-300 dark:border-neutral-700 bg-neutral-50/50 dark:bg-[#111113] p-7 text-center space-y-3'>
                      <p className='text-xs text-neutral-600 dark:text-neutral-400'>
                        {syncingContacts
                          ? '正在云端读取你的近期抖音私信联系人，请稍候…'
                          : hasCredentials
                          ? '尚未拉取好友名单，点击上方「同步好友列表」读取近期私信联系人。'
                          : '完成上方「01 抖音账号授权」后，即可一键同步私信好友名单。'}
                      </p>
                      {hasCredentials && !syncingContacts && (
                        <button
                          type='button'
                          disabled={servicePaused || disabledByAdmin || !state.workerOnline}
                          onClick={() => void handleSyncContacts()}
                          className={cn(BTN_PRIMARY, 'px-5 py-2 text-xs')}
                        >
                          <HeroIcon iconName='ArrowPathIcon' className='h-3.5 w-3.5' />
                          <span>立即同步好友列表</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      <search className='flex flex-col sm:flex-row sm:items-center justify-between gap-2.5'>
                        <div className='relative w-full sm:w-64'>
                          <label htmlFor='contact-search-input' className='sr-only'>
                            搜索好友昵称或备注
                          </label>
                          <input
                            id='contact-search-input'
                            name='contactSearch'
                            type='search'
                            autoCorrect='off'
                            autoCapitalize='none'
                            spellCheck={false}
                            placeholder='搜索好友昵称或备注…'
                            value={contactSearch}
                            onChange={(e) => setContactSearch(e.target.value)}
                            className={cn(
                              INPUT_BASE,
                              'w-full rounded-full pl-3.5 pr-8 py-2 text-base sm:text-xs'
                            )}
                          />
                          {contactSearch && (
                            <button
                              type='button'
                              aria-label='清空好友搜索'
                              onClick={() => setContactSearch('')}
                              className='absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-neutral-500 hover:text-[#09090B] dark:hover:text-white'
                            >
                              <HeroIcon iconName='XMarkIcon' className='h-3.5 w-3.5' />
                            </button>
                          )}
                        </div>

                        <div className='flex flex-wrap items-center gap-1.5'>
                          {(
                            [
                              { key: 'all', label: `全部 (${contactCounts.total})` },
                              { key: 'selected', label: `已勾选 (${contactCounts.selected})` },
                              { key: 'streak', label: `有火花 (${contactCounts.streak})` }
                            ] as const
                          ).map((tab) => {
                            const active = contactFilter === tab.key;
                            return (
                              <button
                                key={tab.key}
                                type='button'
                                aria-pressed={active}
                                onClick={() => setContactFilter(tab.key)}
                                className={cn(
                                  'rounded-full px-3 py-1.5 text-xs font-medium tabular-nums transition',
                                  FOCUS_RING,
                                  active
                                    ? 'bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]'
                                    : 'border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#18181B] text-neutral-700 dark:text-neutral-300 hover:border-[#09090B] dark:hover:border-white'
                                )}
                              >
                                {tab.label}
                              </button>
                            );
                          })}
                        </div>
                      </search>

                      {selectionDirty && (
                        <div className='flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-500/10 px-4 py-3 text-xs'>
                          <span className='font-medium text-amber-900 dark:text-amber-200'>
                            好友勾选已修改（当前 {selectedSet.size} 位），保存后生效
                          </span>
                          <div className='flex items-center gap-2'>
                            <button
                              type='button'
                              disabled={savingSelection}
                              onClick={handleRevertSelection}
                              className={cn(BTN_SECONDARY, 'px-3.5 py-1.5 text-xs')}
                            >
                              撤销
                            </button>
                            <button
                              type='button'
                              disabled={savingSelection}
                              onClick={() => void handleSaveSelection()}
                              className={cn(BTN_PRIMARY, 'px-4 py-1.5 text-xs')}
                            >
                              {savingSelection ? '保存中…' : `保存名单 (${selectedSet.size})`}
                            </button>
                          </div>
                        </div>
                      )}

                      <div className='max-h-80 overflow-y-auto divide-y divide-neutral-100 dark:divide-neutral-800/80 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#09090B]'>
                        {visibleContacts.length === 0 ? (
                          <div className='p-6 text-center text-xs text-neutral-500 dark:text-neutral-400'>
                            当前筛选条件下没有匹配的好友
                          </div>
                        ) : (
                          visibleContacts.map((c) => {
                            const checked = selectedSet.has(c.display_name);
                            return (
                              <div
                                key={c.display_name}
                                className={cn(
                                  'flex items-center justify-between gap-3 px-3.5 py-3 transition-colors',
                                  checked
                                    ? 'bg-neutral-100/90 dark:bg-[#18181B]'
                                    : 'hover:bg-neutral-50 dark:hover:bg-[#141417]'
                                )}
                              >
                                <button
                                  type='button'
                                  role='checkbox'
                                  aria-checked={checked}
                                  onClick={() => toggleContactSelected(c.display_name)}
                                  className={cn(
                                    'flex items-center gap-3 min-w-0 flex-1 text-left rounded-lg py-0.5',
                                    FOCUS_RING
                                  )}
                                >
                                  <span
                                    aria-hidden='true'
                                    className={cn(
                                      'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition',
                                      checked
                                        ? 'border-[#09090B] bg-[#09090B] text-white dark:border-[#FAFAFA] dark:bg-[#FAFAFA] dark:text-[#09090B]'
                                        : 'border-[#767676] dark:border-[#71717A] bg-white dark:bg-[#09090B]'
                                    )}
                                  >
                                    {checked && (
                                      <HeroIcon iconName='CheckIcon' className='h-3.5 w-3.5 stroke-[3]' />
                                    )}
                                  </span>
                                  <div className='min-w-0 flex-1'>
                                    <div className='flex items-center gap-2'>
                                      <span className='truncate text-sm font-medium text-[#09090B] dark:text-[#FAFAFA]'>
                                        {c.display_name}
                                      </span>
                                      {c.streak_days > 0 && (
                                        <span className='shrink-0 rounded-md border border-neutral-200 dark:border-neutral-700 bg-neutral-100 dark:bg-neutral-800 px-1.5 py-0.5 text-[11px] tabular-nums font-medium text-neutral-700 dark:text-neutral-300'>
                                          {c.streak_days} 天
                                        </span>
                                      )}
                                    </div>
                                    <div className='truncate text-xs text-neutral-500 dark:text-neutral-400'>
                                      {c.custom_message
                                        ? `专属文案：${c.custom_message}`
                                        : '跟随默认文案池随机发送'}
                                    </div>
                                  </div>
                                </button>

                                <button
                                  type='button'
                                  onClick={() => {
                                    setCustomMsgTarget(c);
                                    setCustomMsgInput(c.custom_message || '');
                                  }}
                                  aria-label={`设置 ${c.display_name} 的专属文案`}
                                  className={cn(BTN_SECONDARY, 'shrink-0 px-3 py-1.5 text-xs')}
                                >
                                  {c.custom_message ? '改文案' : '专属文案'}
                                </button>
                              </div>
                            );
                          })
                        )}

                        {!showAllContacts &&
                          !contactSearch.trim() &&
                          contactFilter === 'all' &&
                          filteredContacts.length > DEFAULT_VISIBLE_CONTACTS && (
                            <div className='p-3 text-center bg-neutral-50 dark:bg-[#111113]'>
                              <button
                                type='button'
                                onClick={() => setShowAllContacts(true)}
                                className='text-xs font-semibold text-[#09090B] dark:text-[#FAFAFA] hover:underline underline-offset-4'
                              >
                                展开剩余 {filteredContacts.length - DEFAULT_VISIBLE_CONTACTS} 位好友（共{' '}
                                {filteredContacts.length} 位）
                              </button>
                            </div>
                          )}
                      </div>

                      <div className='flex flex-wrap items-center justify-between gap-2 pt-1'>
                        <span className='text-xs tabular-nums text-neutral-500 dark:text-neutral-400'>
                          共同步 {totalContactsCount} 位好友 · 单账号上限 {maxFriends} 位
                        </span>
                        <button
                          type='button'
                          disabled={savingSelection || !selectionDirty}
                          onClick={() => void handleSaveSelection()}
                          className={cn(BTN_PRIMARY, 'min-h-[40px] px-5 py-2 text-xs')}
                        >
                          {savingSelection ? '保存中…' : '保存勾选名单'}
                        </button>
                      </div>
                    </>
                  )}
                </section>

                {/* 区块 03 · 每日自动发送计划 & 手动执行 */}
                <section className='p-5 sm:px-6 sm:py-6 space-y-5'>
                  <div className='flex items-start justify-between gap-3'>
                    <div className='space-y-1'>
                      <div className='flex flex-wrap items-center gap-2'>
                        <span className='font-mono text-[11px] font-semibold text-neutral-400 dark:text-neutral-500'>
                          03
                        </span>
                        <h2
                          id='streak-plan-heading'
                          className='text-[15px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]'
                        >
                          每日自动发送计划
                        </h2>
                        {configDirty && (
                          <span className='rounded-full bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300 px-2.5 py-0.5 text-[11px] font-semibold'>
                            有未保存修改
                          </span>
                        )}
                      </div>
                      <p className='text-xs text-neutral-500 dark:text-neutral-400'>
                        右侧开关切换即生效；修改时间、错峰或文案后点击「保存发送计划」生效
                      </p>
                    </div>

                    <button
                      type='button'
                      role='switch'
                      aria-checked={autoRunEnabled}
                      aria-label='每日自动续火花开关'
                      disabled={togglingAutoRun || !state.workerOnline}
                      onClick={() => void handleToggleAutoRun()}
                      className={cn(
                        'inline-flex items-center gap-2.5 shrink-0 rounded-full p-1 disabled:opacity-50',
                        FOCUS_RING
                      )}
                    >
                      <span
                        className={cn(
                          'text-xs font-semibold',
                          autoRunEnabled
                            ? 'text-[#09090B] dark:text-[#FAFAFA]'
                            : 'text-neutral-500 dark:text-neutral-400'
                        )}
                      >
                        {togglingAutoRun ? '切换中…' : autoRunEnabled ? '已开启' : '已暂停'}
                      </span>
                      <span
                        aria-hidden='true'
                        className={cn(
                          'relative inline-flex h-6 w-11 items-center rounded-full border transition-colors',
                          autoRunEnabled
                            ? 'border-[#09090B] bg-[#09090B] dark:border-[#FAFAFA] dark:bg-[#FAFAFA]'
                            : 'border-neutral-300 bg-neutral-200 dark:border-neutral-700 dark:bg-neutral-800'
                        )}
                      >
                        <span
                          className={cn(
                            'inline-block h-4 w-4 rounded-full shadow-sm transition-transform',
                            autoRunEnabled
                              ? 'translate-x-5 bg-white dark:bg-[#09090B]'
                              : 'translate-x-1 bg-white dark:bg-neutral-400'
                          )}
                        />
                      </span>
                    </button>
                  </div>

                  <form
                    onSubmit={(e) => void handleSaveConfig(e)}
                    aria-labelledby='streak-plan-heading'
                    className='space-y-4'
                  >
                    <div className='grid grid-cols-1 sm:grid-cols-2 gap-4'>
                      <div className='flex flex-col gap-1.5'>
                        <span className='text-xs font-medium text-neutral-700 dark:text-neutral-300'>
                          每日基准时间（北京时间）
                        </span>
                        <div className='flex items-center gap-2'>
                          <label htmlFor='streak-hour' className='sr-only'>
                            发送小时
                          </label>
                          <select
                            id='streak-hour'
                            name='scheduleHour'
                            value={scheduleHour}
                            onChange={(e) => {
                              setScheduleTime(`${e.target.value}:${scheduleMinute}`);
                              updateConfigDirty(true);
                            }}
                            className={cn(
                              INPUT_BASE,
                              'flex-1 min-h-[42px] px-3 py-2 text-base sm:text-sm tabular-nums font-semibold'
                            )}
                          >
                            {HOUR_OPTIONS.map((hh) => (
                              <option key={hh} value={hh}>
                                {hh} 时
                              </option>
                            ))}
                          </select>
                          <span aria-hidden='true' className='font-semibold text-neutral-500'>
                            :
                          </span>
                          <label htmlFor='streak-minute' className='sr-only'>
                            发送分钟
                          </label>
                          <select
                            id='streak-minute'
                            name='scheduleMinute'
                            value={scheduleMinute}
                            onChange={(e) => {
                              setScheduleTime(`${scheduleHour}:${e.target.value}`);
                              updateConfigDirty(true);
                            }}
                            className={cn(
                              INPUT_BASE,
                              'flex-1 min-h-[42px] px-3 py-2 text-base sm:text-sm tabular-nums font-semibold'
                            )}
                          >
                            {MINUTE_OPTIONS.map((mm) => (
                              <option key={mm} value={mm}>
                                {mm} 分
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className='flex flex-wrap items-center gap-1.5 pt-1'>
                          {TIME_PRESETS.map((preset) => {
                            const active = scheduleTime === preset;
                            return (
                              <button
                                key={preset}
                                type='button'
                                aria-pressed={active}
                                onClick={() => {
                                  setScheduleTime(preset);
                                  updateConfigDirty(true);
                                }}
                                className={cn(
                                  'rounded-full px-3 py-1 text-xs tabular-nums transition',
                                  FOCUS_RING,
                                  active
                                    ? 'bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B] font-semibold'
                                    : 'border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#18181B] text-neutral-700 dark:text-neutral-300 hover:border-[#09090B] dark:hover:border-white'
                                )}
                              >
                                {preset}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className='flex flex-col gap-1.5'>
                        <label
                          htmlFor='streak-jitter'
                          className='text-xs font-medium text-neutral-700 dark:text-neutral-300'
                        >
                          随机错峰窗口
                        </label>
                        <select
                          id='streak-jitter'
                          name='jitterMinutes'
                          value={jitterMinutes}
                          onChange={(e) => {
                            setJitterMinutes(Number(e.target.value));
                            updateConfigDirty(true);
                          }}
                          className={cn(INPUT_BASE, 'min-h-[42px] px-3.5 py-2 text-base sm:text-sm font-medium')}
                        >
                          {!JITTER_PRESETS.includes(jitterMinutes) && (
                            <option value={jitterMinutes}>{jitterMinutes} 分钟内随机错峰</option>
                          )}
                          <option value={0}>0 分钟（准点发送）</option>
                          <option value={5}>5 分钟内随机错峰</option>
                          <option value={15}>15 分钟内随机错峰</option>
                          <option value={25}>25 分钟内随机错峰（推荐）</option>
                          <option value={35}>35 分钟内随机错峰</option>
                          <option value={45}>45 分钟内随机错峰</option>
                        </select>
                        <p className='text-xs leading-relaxed text-neutral-500 dark:text-neutral-400'>
                          {jitterMinutes === 0
                            ? '已设为准点发送，便于验证；日常建议开启 15～25 分钟错峰防风控'
                            : '随机错峰可错开整点并发，降低账号异常检测概率'}
                        </p>
                      </div>
                    </div>

                    {/* 实时触发窗口预览 */}
                    <div className='flex items-center gap-2 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#141417] px-3.5 py-2.5 text-xs text-neutral-700 dark:text-neutral-300'>
                      <HeroIcon iconName='ClockIcon' className='h-4 w-4 shrink-0 text-neutral-500' />
                      <span className='tabular-nums'>
                        触发预览：北京时间{' '}
                        <strong className='font-semibold text-[#09090B] dark:text-[#FAFAFA]'>
                          {formatTriggerWindow(scheduleTime, jitterMinutes)}
                        </strong>
                        {!autoRunEnabled && (
                          <span className='ml-1.5 text-neutral-500'>（当前已暂停，开启开关后生效）</span>
                        )}
                      </span>
                    </div>

                    <div className='flex flex-col gap-1.5'>
                      <div className='flex items-center justify-between gap-2'>
                        <label
                          htmlFor='streak-messages'
                          className='text-xs font-medium text-neutral-700 dark:text-neutral-300'
                        >
                          默认文案池（每行一条，每天随机选取一条发送）
                        </label>
                        <span
                          className={cn(
                            'tabular-nums text-xs font-medium',
                            nonEmptyMessageCount > 10
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-neutral-500 dark:text-neutral-400'
                          )}
                        >
                          {nonEmptyMessageCount > 10
                            ? `超出上限：${nonEmptyMessageCount} / 10（保存时仅保留前 10 条）`
                            : `有效 ${nonEmptyMessageCount} / 10 条`}
                        </span>
                      </div>
                      <textarea
                        id='streak-messages'
                        name='messages'
                        rows={3}
                        value={messagesText}
                        onChange={(e) => {
                          setMessagesText(e.target.value);
                          updateConfigDirty(true);
                        }}
                        placeholder={'🔥\n续火花～\n今天继续不断火'}
                        className={cn(INPUT_BASE, 'px-3.5 py-2.5 text-base sm:text-sm resize-y')}
                      />
                      <div className='flex flex-wrap items-center gap-1.5 pt-1'>
                        <span className='text-xs text-neutral-500 dark:text-neutral-400'>快捷追加：</span>
                        {QUICK_MESSAGE_PHRASES.map((phrase) => (
                          <button
                            key={phrase}
                            type='button'
                            onClick={() => handleAppendQuickPhrase(phrase)}
                            className={cn(BTN_SECONDARY, 'px-3 py-1 text-xs')}
                          >
                            + {phrase}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 保存发送计划操作条 */}
                    <div className='flex flex-wrap items-center justify-end gap-2 pt-1'>
                      {configDirty && (
                        <button
                          type='button'
                          disabled={savingConfig}
                          onClick={handleResetConfigEdits}
                          className={cn(BTN_SECONDARY, 'min-h-[40px] px-4 py-2 text-xs')}
                        >
                          还原修改
                        </button>
                      )}
                      <button
                        type='submit'
                        disabled={savingConfig || !state.workerOnline}
                        className={cn(BTN_PRIMARY, 'min-h-[40px] px-6 py-2 text-xs')}
                      >
                        {savingConfig
                          ? '保存中…'
                          : configDirty
                          ? '保存发送计划（有修改）'
                          : '保存发送计划'}
                      </button>
                    </div>
                  </form>

                  {/* 手动立即执行 / 演练测试独立子栏 */}
                  <div className='rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-[#111113] p-4 space-y-3'>
                    <div className='flex flex-wrap items-center justify-between gap-3'>
                      <div className='space-y-0.5'>
                        <div className='text-xs font-semibold text-[#09090B] dark:text-[#FAFAFA]'>
                          手动测试与立即续火
                        </div>
                        <p className='text-xs text-neutral-500 dark:text-neutral-400'>
                          「演练测试」仅模拟打开聊天，不会发出真实消息；「立即续一次」将真实发送给已保存好友。
                        </p>
                      </div>
                      <div className='flex flex-wrap items-center gap-2'>
                        <button
                          type='button'
                          disabled={!canTriggerRun}
                          onClick={() => void handleTriggerRun(true)}
                          className={cn(BTN_SECONDARY, 'min-h-[38px] px-4 py-2 text-xs')}
                        >
                          演练测试
                        </button>
                        <button
                          type='button'
                          disabled={!canTriggerRun}
                          onClick={() => void handleTriggerRun(false)}
                          className={cn(BTN_PRIMARY, 'min-h-[38px] px-4 py-2 text-xs')}
                        >
                          <HeroIcon iconName='FireIcon' solid className='h-3.5 w-3.5' />
                          <span>{state.status?.running ? '正在执行…' : '立即续一次'}</span>
                        </button>
                      </div>
                    </div>

                    {runPrerequisiteHint && (
                      <div className='flex flex-wrap items-center justify-between gap-2 border-t border-neutral-200 dark:border-neutral-800 pt-2.5 text-xs text-neutral-600 dark:text-neutral-400'>
                        <span>{runPrerequisiteHint}</span>
                        {selectionDirty && (
                          <button
                            type='button'
                            disabled={savingSelection}
                            onClick={() => void handleSaveSelection()}
                            className='font-semibold text-[#09090B] dark:text-[#FAFAFA] underline underline-offset-4'
                          >
                            {savingSelection ? '保存中…' : '立即保存好友名单'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </section>

                {/* 区块 04 · 最近执行记录 */}
                <section className='p-5 sm:px-6 sm:py-6 space-y-3'>
                  <div className='flex items-center gap-2'>
                    <span className='font-mono text-[11px] font-semibold text-neutral-400 dark:text-neutral-500'>
                      04
                    </span>
                    <h2 className='text-[15px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]'>
                      最近执行记录
                    </h2>
                  </div>

                  {(state.logs || []).length === 0 ? (
                    <p className='text-xs text-neutral-500 dark:text-neutral-400'>
                      暂无执行记录，首次定时发送或手动「立即续一次」后会在此展示明细。
                    </p>
                  ) : (
                    <ul className='divide-y divide-neutral-100 dark:divide-neutral-800/80'>
                      {state.logs.map((log) => {
                        const isDry = Boolean(log.detail && log.detail.startsWith('[测试演练]'));
                        const hasFail = (log.failed_count || 0) > 0;
                        return (
                          <li key={log.id} className='flex items-start justify-between gap-3 py-3 text-xs'>
                            <div className='min-w-0 space-y-0.5'>
                              <div className='flex flex-wrap items-center gap-2 font-medium text-[#09090B] dark:text-[#FAFAFA]'>
                                <span
                                  aria-hidden='true'
                                  className={cn(
                                    'h-2 w-2 rounded-full shrink-0',
                                    log.event_type === 'session_expired'
                                      ? 'bg-rose-500'
                                      : log.event_type === 'run_finished'
                                      ? hasFail
                                        ? 'bg-amber-500'
                                        : 'bg-emerald-500'
                                      : 'bg-[#09090B] dark:bg-[#FAFAFA]'
                                  )}
                                />
                                <span>
                                  {log.event_type === 'session_expired'
                                    ? '登录态已失效'
                                    : log.event_type === 'run_finished'
                                    ? isDry
                                      ? '演练测试完成'
                                      : '续火花执行完成'
                                    : log.event_type === 'bind'
                                    ? '开通自动续火花'
                                    : log.event_type === 'unbind'
                                    ? '解绑并销毁凭证'
                                    : '状态变更'}
                                </span>
                                {log.trigger_type === 'scheduled' && (
                                  <span className='rounded border border-neutral-200 dark:border-neutral-700 bg-neutral-100 dark:bg-neutral-800 px-1.5 py-0.5 text-[10px] text-neutral-700 dark:text-neutral-300'>
                                    定时
                                  </span>
                                )}
                                {isDry && (
                                  <span className='rounded border border-neutral-200 dark:border-neutral-700 bg-neutral-100 dark:bg-neutral-800 px-1.5 py-0.5 text-[10px] text-neutral-700 dark:text-neutral-300'>
                                    演练
                                  </span>
                                )}
                              </div>
                              <p className='pl-4 text-xs text-neutral-600 dark:text-neutral-400 break-words'>
                                {log.detail || '--'}
                              </p>
                            </div>
                            <span className='shrink-0 tabular-nums text-xs text-neutral-500 dark:text-neutral-400'>
                              {formatTs(log.created_at)}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              </>
            )}
          </div>
        )}
      </div>
    </MainContainer>
  );
}

StreakPage.getLayout = (page: ReactElement): ReactNode => <MainLayout>{page}</MainLayout>;

export const getServerSideProps: GetServerSideProps = async ({ req }) => {
  const session = getAuthenticatedUser(req as NextApiRequest, { skipActivityTouch: true });
  if (!session || !session.uid) {
    return {
      redirect: {
        destination: '/',
        permanent: false
      }
    };
  }
  return { props: {} };
};
