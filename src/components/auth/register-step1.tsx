import { useState, useEffect, useRef, useCallback } from 'react';
import toast from 'react-hot-toast';
import { prepareRegistrationCryptoKeys } from '@lib/client/crypto';
import { getClientDwellMs } from '@lib/client/deviceGuard';
import { solveRegistrationPow } from '@lib/client/regPow';
import { FloatingInput } from './floating-input';
import { PRESET_AVATARS } from './avatar-picker';
import { UidBadge } from './uid-badge';

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: 'light' | 'dark' | 'auto';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    }
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_ID = 'xcampus-cf-turnstile-script';
let turnstileLoadPromise: Promise<TurnstileApi | null> | null = null;

function loadTurnstileScript(): Promise<TurnstileApi | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (turnstileLoadPromise) return turnstileLoadPromise;

  turnstileLoadPromise = new Promise<TurnstileApi | null>((resolve) => {
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    if (existing) {
      const check = () => resolve(window.turnstile ?? null);
      existing.addEventListener('load', check, { once: true });
      existing.addEventListener('error', () => resolve(null), { once: true });
      if (window.turnstile) resolve(window.turnstile);
      return;
    }

    const script = document.createElement('script');
    script.id = TURNSTILE_SCRIPT_ID;
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.turnstile ?? null);
    script.onerror = () => {
      turnstileLoadPromise = null;
      resolve(null);
    };
    document.head.appendChild(script);
  });

  return turnstileLoadPromise;
}

function nowMonotonic(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ChallengeBundle {
  challengeToken: string;
  nonce: string;
  difficulty: number;
  issuedAt: number;
  expiresAt: number;
  minDwellMs: number;
  ttlMs: number;
  fetchedMonoAt: number;
  turnstileSiteKey: string | null;
  turnstileRequired: boolean;
}

const CHALLENGE_REFRESH_CODES = new Set<string>([
  'CHALLENGE_REQUIRED',
  'CHALLENGE_INVALID',
  'CHALLENGE_EXPIRED',
  'CHALLENGE_REPLAYED',
  'CHALLENGE_POW_INVALID',
  'CHALLENGE_IP_MISMATCH',
  'CHALLENGE_TOO_FAST',
  'TURNSTILE_REQUIRED',
  'TURNSTILE_VERIFICATION_FAILED',
  'ACCOUNT_EXISTS',
  'RESERVATION_QUOTA_EXCEEDED'
]);

export interface ParsedStudentInfo {
  grade: string;
  className: string;
  studentNo: string;
  summary: string;
}

/**
 * 解析 6 位学号 (如 240101 -> 24级1班01号) 或 8 位学号 (如 20240101 -> 24级1班01号)
 */
export function parseStudentIdFromAccount(rawAccount: string): ParsedStudentInfo | null {
  const trimmed = rawAccount.trim();
  const match6 = trimmed.match(/^(\d{2})(\d{2})(\d{2})$/);
  if (match6) {
    const yearNum = parseInt(match6[1], 10);
    const classNum = parseInt(match6[2], 10);
    const seatNum = parseInt(match6[3], 10);
    if (yearNum >= 15 && yearNum <= 35 && classNum >= 1 && classNum <= 99 && seatNum >= 1 && seatNum <= 99) {
      const grade = `${match6[1]}级`;
      const className = `${classNum}班`;
      const studentNo = `${match6[3]}号`;
      return {
        grade,
        className,
        studentNo,
        summary: `${grade}${className}${studentNo}`
      };
    }
  }

  const match8 = trimmed.match(/^20(\d{2})(\d{2})(\d{2})$/);
  if (match8) {
    const yearNum = parseInt(match8[1], 10);
    const classNum = parseInt(match8[2], 10);
    const seatNum = parseInt(match8[3], 10);
    if (yearNum >= 15 && yearNum <= 35 && classNum >= 1 && classNum <= 99 && seatNum >= 1 && seatNum <= 99) {
      const grade = `${match8[1]}级`;
      const className = `${classNum}班`;
      const studentNo = `${match8[3]}号`;
      return {
        grade,
        className,
        studentNo,
        summary: `${grade}${className}${studentNo}`
      };
    }
  }

  return null;
}

export interface Step1FormData {
  account: string;
  password: string;
  nickname: string;
  avatar: string;
  step1Token: string | null;
  assignedUid: string | null;
  handle: string | null;
  parsedStudent?: ParsedStudentInfo | null;
}

interface Step1ApiResponse {
  success: boolean;
  assignedUid?: string;
  uid?: string;
  step1Token?: string;
  handle?: string;
  error?: string;
  code?: string;
}

interface ChallengeApiResponse {
  success: boolean;
  challengeToken?: string;
  nonce?: string;
  difficulty?: number;
  issuedAt?: number;
  expiresAt?: number;
  minDwellMs?: number;
  turnstileSiteKey?: string | null;
  turnstileRequired?: boolean;
  error?: string;
  code?: string;
}

interface RegisterStep1Props {
  initialData: Step1FormData;
  onNext: (data: Step1FormData) => void;
  onSwitchToLogin: () => void;
}

export function RegisterStep1({
  initialData,
  onNext,
  onSwitchToLogin
}: RegisterStep1Props): JSX.Element {
  const [account, setAccount] = useState(initialData.account);
  const [password, setPassword] = useState(initialData.password);
  const [nickname, setNickname] = useState(initialData.nickname);
  const avatar = initialData.avatar || PRESET_AVATARS[0].svgDataUri;

  const [assignedUid, setAssignedUid] = useState<string | null>(initialData.assignedUid);
  const [step1Token, setStep1Token] = useState<string | null>(initialData.step1Token);
  const [handle, setHandle] = useState<string | null>(initialData.handle);

  const [accountError, setAccountError] = useState<string | undefined>();
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const [nicknameError, setNicknameError] = useState<string | undefined>();
  const [globalError, setGlobalError] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [challengeFailed, setChallengeFailed] = useState(false);

  const challengeRef = useRef<ChallengeBundle | null>(null);
  const powPromiseRef = useRef<Promise<string> | null>(null);
  const powSolutionRef = useRef<{ nonce: string; powNonce: string } | null>(null);
  const challengeAbortRef = useRef<AbortController | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  const parsedStudent = parseStudentIdFromAccount(account);

  const resetTurnstileWidget = useCallback(() => {
    setTurnstileToken(null);
    if (typeof window !== 'undefined' && window.turnstile && turnstileWidgetIdRef.current) {
      try {
        window.turnstile.reset(turnstileWidgetIdRef.current);
      } catch {}
    }
  }, []);

  const isChallengeFresh = useCallback((bundle: ChallengeBundle | null): bundle is ChallengeBundle => {
    if (!bundle) return false;
    const elapsed = nowMonotonic() - bundle.fetchedMonoAt;
    return elapsed < Math.max(20_000, bundle.ttlMs - 20_000);
  }, []);

  const loadChallenge = useCallback(async (silent = true): Promise<ChallengeBundle | null> => {
    if (challengeAbortRef.current) {
      challengeAbortRef.current.abort();
    }
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }

    const controller = new AbortController();
    challengeAbortRef.current = controller;
    powSolutionRef.current = null;
    powPromiseRef.current = null;
    if (mountedRef.current) {
      setChallengeFailed(false);
    }

    try {
      const res = await fetch('/api/auth/register/challenge', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal
      });
      const data = (await res.json()) as ChallengeApiResponse;
      if (!res.ok || !data.success || !data.challengeToken || !data.nonce) {
        if (mountedRef.current) {
          setChallengeFailed(true);
          if (!silent) {
            const msg = data.error ?? '获取安全校验参数失败，请稍后重试';
            setGlobalError(msg);
            toast.error(msg);
          }
        }
        return null;
      }

      const issuedAt = Number(data.issuedAt || Date.now());
      const expiresAt = Number(data.expiresAt || issuedAt + 10 * 60_000);
      const bundle: ChallengeBundle = {
        challengeToken: data.challengeToken,
        nonce: data.nonce,
        difficulty: Number(data.difficulty || 16),
        issuedAt,
        expiresAt,
        minDwellMs: Number(data.minDwellMs || 2000),
        ttlMs: Math.max(30_000, expiresAt - issuedAt),
        fetchedMonoAt: nowMonotonic(),
        turnstileSiteKey: data.turnstileSiteKey || null,
        turnstileRequired: Boolean(data.turnstileRequired)
      };

      if (controller.signal.aborted || !mountedRef.current) return null;

      challengeRef.current = bundle;
      setTurnstileSiteKey(bundle.turnstileSiteKey);

      // 后台异步求解 PoW，同学填写表单期间即静默完成
      const solveTask = solveRegistrationPow(bundle.nonce, bundle.difficulty, controller.signal).then((r) => {
        if (!controller.signal.aborted && challengeRef.current?.nonce === bundle.nonce) {
          powSolutionRef.current = { nonce: bundle.nonce, powNonce: r.powNonce };
        }
        return r.powNonce;
      });
      solveTask.catch(() => {
        // 取消或失败时在提交阶段统一兜底重试
      });
      powPromiseRef.current = solveTask;

      // 在临近过期前 30 秒自动静默刷新挑战，避免页面停留较久时提交报错
      const autoRefreshDelay = Math.max(30_000, bundle.ttlMs - 30_000);
      refreshTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          void loadChallenge(true);
        }
      }, autoRefreshDelay);

      return bundle;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return null;
      if (mountedRef.current) {
        setChallengeFailed(true);
        if (!silent) {
          const msg = '网络连接异常，无法加载安全验证，请重试';
          setGlobalError(msg);
          toast.error(msg);
        }
      }
      return null;
    }
  }, []);

  // 打开注册第一步时自动预拉取并后台求解安全挑战
  useEffect(() => {
    mountedRef.current = true;
    void loadChallenge(true);
    return () => {
      mountedRef.current = false;
      if (challengeAbortRef.current) {
        challengeAbortRef.current.abort();
      }
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, [loadChallenge]);

  // 若服务端配置了 Cloudflare Turnstile Site Key，则自动加载并渲染人机验证组件
  useEffect(() => {
    if (!turnstileSiteKey) return;
    let cancelled = false;

    void loadTurnstileScript().then((api) => {
      if (cancelled || !api || !turnstileContainerRef.current) return;
      if (turnstileWidgetIdRef.current) {
        try {
          api.remove(turnstileWidgetIdRef.current);
        } catch {}
        turnstileWidgetIdRef.current = null;
      }
      try {
        turnstileWidgetIdRef.current = api.render(turnstileContainerRef.current, {
          sitekey: turnstileSiteKey,
          theme: 'auto',
          callback: (token: string) => {
            if (!cancelled) {
              setTurnstileToken(token);
            }
          },
          'expired-callback': () => {
            if (!cancelled) {
              setTurnstileToken(null);
              toast.error('人机验证已过期，请重新勾选验证');
            }
          },
          'error-callback': () => {
            if (!cancelled) {
              setTurnstileToken(null);
            }
          }
        });
      } catch {}
    });

    return () => {
      cancelled = true;
      if (typeof window !== 'undefined' && window.turnstile && turnstileWidgetIdRef.current) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {}
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [turnstileSiteKey]);

  const validate = (): boolean => {
    let isValid = true;
    setAccountError(undefined);
    setPasswordError(undefined);
    setNicknameError(undefined);
    setGlobalError(undefined);

    const trimmedAccount = account.trim();
    if (!trimmedAccount) {
      setAccountError('请输入学号或登录账号（如 240101）');
      isValid = false;
    } else if (
      trimmedAccount.length < 3 ||
      trimmedAccount.length > 32 ||
      !/^[a-zA-Z0-9_]{3,32}$/.test(trimmedAccount)
    ) {
      setAccountError('账号需为 3-32 位数字、英文字母或下划线');
      isValid = false;
    }

    if (!password) {
      setPasswordError('请输入登录密码');
      isValid = false;
    } else if (password.trim().length < 8) {
      setPasswordError('密码长度不能少于 8 位');
      isValid = false;
    } else if (password.trim().length > 64) {
      setPasswordError('密码长度不能超过 64 位');
      isValid = false;
    }

    const trimmedNickname = nickname.trim();
    if (!trimmedNickname) {
      setNicknameError('请输入校园昵称');
      isValid = false;
    }

    return isValid;
  };

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!validate() || loading) return;

    if (
      step1Token &&
      assignedUid &&
      account.trim() === initialData.account.trim() &&
      password === initialData.password &&
      nickname.trim() === initialData.nickname.trim()
    ) {
      onNext({
        account: account.trim(),
        password,
        nickname: nickname.trim(),
        avatar,
        step1Token,
        assignedUid,
        handle,
        parsedStudent
      });
      return;
    }

    setLoading(true);
    setGlobalError(undefined);
    setStatusNote(null);

    try {
      // 1. 确保存在未过期的安全挑战；若已过期则自动刷新
      let bundle = challengeRef.current;
      if (!isChallengeFresh(bundle)) {
        if (bundle) {
          setStatusNote('安全验证已过期，正在自动刷新...');
        }
        bundle = await loadChallenge(false);
        if (!bundle) {
          setLoading(false);
          setStatusNote(null);
          return;
        }
      }

      // 2. 若配置了 Turnstile，确保已完成勾选
      if (bundle.turnstileRequired && !turnstileToken) {
        const msg = '请先完成下方人机安全验证后再继续';
        setGlobalError(msg);
        toast.error(msg);
        setLoading(false);
        setStatusNote(null);
        return;
      }

      // 3. 等待后台 PoW 求解完成（正常填表后此处通常 0ms 即可就绪）
      let powNonce =
        powSolutionRef.current && powSolutionRef.current.nonce === bundle.nonce
          ? powSolutionRef.current.powNonce
          : '';
      if (!powNonce) {
        setStatusNote('正在完成本地安全校验...');
        if (powPromiseRef.current) {
          powNonce = await powPromiseRef.current;
        } else {
          const solved = await solveRegistrationPow(
            bundle.nonce,
            bundle.difficulty,
            challengeAbortRef.current?.signal
          );
          powNonce = solved.powNonce;
        }
      }

      // 4. 若用户极速自动填充提交，平滑补齐剩余最小安全停留时间（单调时钟免疫本机时间偏差）
      const challengeElapsedMs = nowMonotonic() - bundle.fetchedMonoAt;
      const neededChallengeWait = Math.max(0, Math.max(bundle.minDwellMs, 2000) + 150 - challengeElapsedMs);
      const neededClientWait = Math.max(0, 2150 - getClientDwellMs());
      const waitMs = Math.max(neededChallengeWait, neededClientWait);
      if (waitMs > 0 && waitMs <= 3500) {
        setStatusNote('正在进行安全核验...');
        await sleepMs(waitMs);
      }

      const res = await fetch('/api/auth/register/step1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          account: account.trim(),
          password,
          nickname: nickname.trim(),
          avatar,
          challengeToken: bundle.challengeToken,
          powNonce,
          ...(turnstileToken ? { turnstileToken } : {})
        })
      });

      const data = (await res.json()) as Step1ApiResponse;

      if (!res.ok || !data.success) {
        const errMsg =
          data.error ??
          (res.status === 409
            ? '该学号/账号已被注册，请尝试直接登录或更换账号'
            : '验证失败，请核对表单信息');

        if (res.status === 409) {
          setAccountError(errMsg);
        } else {
          setGlobalError(errMsg);
        }
        toast.error(errMsg);

        // 挑战已消费、过期或校验失败时自动刷新新挑战（并重置 Turnstile）
        if (res.status === 409 || res.status === 403 || (data.code && CHALLENGE_REFRESH_CODES.has(data.code))) {
          resetTurnstileWidget();
          void loadChallenge(true);
        }

        setLoading(false);
        setStatusNote(null);
        return;
      }

      const receivedUid = data.assignedUid ?? data.uid ?? '';
      const receivedToken = data.step1Token ?? '';
      const receivedHandle = data.handle ?? `@${receivedUid}`;

      setAssignedUid(receivedUid);
      setStep1Token(receivedToken);
      setHandle(receivedHandle);
      setStatusNote(null);

      void prepareRegistrationCryptoKeys(receivedUid);

      setTimeout(() => {
        onNext({
          account: account.trim(),
          password,
          nickname: nickname.trim(),
          avatar,
          step1Token: receivedToken,
          assignedUid: receivedUid,
          handle: receivedHandle,
          parsedStudent
        });
      }, 450);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '网络连接异常，请检查网络后重试';
      setGlobalError(msg);
      toast.error(msg);
      resetTurnstileWidget();
      void loadChallenge(true);
    } finally {
      setLoading(false);
      setStatusNote(null);
    }
  };

  return (
    <form onSubmit={handleSubmit} className='flex flex-col gap-4'>
      <div className='flex flex-col gap-1'>
        <h2 className='text-2xl font-black tracking-tight text-light-primary dark:text-dark-primary'>
          创建你的校园账号
        </h2>
        <p className='text-xs sm:text-sm text-[#536471] dark:text-[#71767B]'>
          推荐填写 6 位校园学号（如 <span className='font-mono font-semibold text-light-primary dark:text-white'>240101</span> 代表 24级1班01号），下一步将自动配置年级与班级。
        </p>
      </div>

      {globalError && (
        <div className='rounded-lg bg-accent-red/10 p-3 text-sm text-accent-red font-medium'>
          {globalError}
        </div>
      )}

      {/* 学号/账号输入 + 实时学号解析提示 */}
      <div className='flex flex-col gap-1.5'>
        <FloatingInput
          id='register-account'
          label='学号 / 登录账号 (推荐填写6位学号，如 240101)'
          value={account}
          onChange={(e): void => {
            setAccount(e.target.value);
            if (accountError) setAccountError(undefined);
          }}
          errorMessage={accountError}
          autoFocus
          maxLength={32}
        />
        {parsedStudent && !accountError && (
          <div className='flex items-center gap-1.5 px-1 text-xs font-medium text-main-accent'>
            <span className='inline-block h-1.5 w-1.5 rounded-full bg-main-accent' />
            <span>
              已识别学号档案：<strong>{parsedStudent.summary}</strong>（下一步自动配置）
            </span>
          </div>
        )}
      </div>

      {/* 密码输入 */}
      <FloatingInput
        id='register-password'
        label='登录密码 (至少8位)'
        type='password'
        value={password}
        onChange={(e): void => {
          setPassword(e.target.value);
          if (passwordError) setPasswordError(undefined);
        }}
        errorMessage={passwordError}
        maxLength={64}
      />

      {/* 昵称输入 */}
      <FloatingInput
        id='register-nickname'
        label='显示昵称 (将在论坛公开展示)'
        value={nickname}
        onChange={(e): void => {
          setNickname(e.target.value);
          if (nicknameError) setNicknameError(undefined);
        }}
        errorMessage={nicknameError}
        maxLength={50}
      />

      {/* 若配置了 Cloudflare Turnstile，则自动呈现人机验证组件 */}
      {turnstileSiteKey && (
        <div className='flex flex-col items-center gap-1'>
          <div ref={turnstileContainerRef} className='min-h-[65px] flex items-center justify-center' />
        </div>
      )}

      {/* 安全校验加载失败时提供一键刷新入口，正常情况下全程静默无感 */}
      {challengeFailed && !loading && (
        <div className='flex items-center justify-between rounded-lg border border-light-border dark:border-[#2F3336] px-3 py-2 text-xs text-[#536471] dark:text-[#71767B]'>
          <span>安全验证模块加载超时</span>
          <button
            type='button'
            onClick={() => void loadChallenge(false)}
            className='font-bold text-main-accent hover:underline'
          >
            点击刷新
          </button>
        </div>
      )}

      {/* 若已获得分配学号，展示专属学号高光卡片 */}
      {assignedUid && <UidBadge uid={assignedUid} handle={handle ?? undefined} />}

      {/* 提交按钮 */}
      <div className='mt-1 flex flex-col gap-3'>
        <button
          type='submit'
          disabled={loading}
          className='flex w-full items-center justify-center gap-2 rounded-full bg-light-primary py-3 text-base font-bold text-white transition hover:opacity-90 active:scale-[0.99] disabled:opacity-50 dark:bg-white dark:text-black'
        >
          {loading ? (
            <>
              <div className='h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent' />
              {statusNote && <span className='text-sm font-semibold'>{statusNote}</span>}
            </>
          ) : assignedUid ? (
            '进入下一步 →'
          ) : (
            '下一步 (Next)'
          )}
        </button>

        <div className='flex items-center justify-center gap-1 text-sm text-[#536471] dark:text-[#71767B]'>
          <span>已有校园账号？</span>
          <button
            type='button'
            onClick={onSwitchToLogin}
            className='font-bold text-main-accent hover:underline'
          >
            直接登录
          </button>
        </div>
      </div>
    </form>
  );
}
