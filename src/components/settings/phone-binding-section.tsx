// src/components/settings/phone-binding-section.tsx
// 设置页「手机号绑定」区块：仅使用 AI 服务需绑定手机号，其他功能免绑可用
// 严格遵循 modern-web-guidance `sms-otp-form` 与 `forms` 规范：
// - 单一 <input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}">
// - 说明文案置于 <input> 上方并通过 aria-describedby 关联，防虚拟键盘与自动填充浮层遮挡
// - 集成 WebOTP API (OTPCredential) + AbortController 全生命周期取消与 form.requestSubmit()
// - 控件字号 >= 16px (text-base) + 最小触控高度 48px，防止移动端浏览器聚焦自动放大
import { useCallback, useEffect, useRef, useState } from 'react';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';
import { Button } from '@components/ui/button';
import type { FormEvent } from 'react';

type PhoneStatus = {
  enabled: boolean;
  phoneBound: boolean;
  phoneMasked: string | null;
  phoneBoundAt: number | null;
};

type Mode = 'view' | 'bind' | 'unbind';

/** 绑定 / 解绑成功后广播的事件名，供页面上其他依赖绑定状态的组件实时刷新 */
export const PHONE_BINDING_CHANGED_EVENT = 'xcampus:phone-binding-changed';
export const PHONE_BINDING_OPEN_EVENT = 'xcampus:open-phone-bind-form';

function notifyPhoneBindingChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(PHONE_BINDING_CHANGED_EVENT));
  }
}

const inputClass =
  'w-full min-h-[48px] rounded-xl border border-[#CFD9DE] dark:border-[#2F3336] bg-[#F7F9F9] dark:bg-[#16181C] px-3.5 py-2.5 text-base text-[#0F1419] dark:text-[#E7E9EA] outline-none focus-visible:border-[#1D9BF0] focus-visible:ring-2 focus-visible:ring-[#1D9BF0]/25 focus-visible:bg-white dark:focus-visible:bg-black transition';
const labelClass = 'block text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA] mb-1';
const hintClass = 'text-xs text-[#536471] dark:text-[#71767B] mb-1.5 leading-relaxed';

function formatDate(ts: number | null, isZh: boolean): string {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString(isZh ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
}

export function PhoneBindingSection({ isZh }: { isZh: boolean }): JSX.Element {
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [mode, setMode] = useState<Mode>('view');

  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const sectionRef = useRef<HTMLElement | null>(null);
  const bindFormRef = useRef<HTMLFormElement | null>(null);
  const otpInputRef = useRef<HTMLInputElement | null>(null);
  const phoneInputRef = useRef<HTMLInputElement | null>(null);
  const bindPasswordRef = useRef<HTMLInputElement | null>(null);
  const otpAbortRef = useRef<AbortController | null>(null);
  const boundStateRef = useRef<boolean>(false);
  boundStateRef.current = Boolean(status?.phoneBound);

  const t = (zh: string, en: string): string => (isZh ? zh : en);

  const stopSmsOtpListener = useCallback(() => {
    if (otpAbortRef.current) {
      otpAbortRef.current.abort();
      otpAbortRef.current = null;
    }
  }, []);

  const startSmsOtpListener = useCallback(() => {
    if (typeof window === 'undefined' || !('OTPCredential' in window)) {
      return;
    }
    stopSmsOtpListener();
    const ac = new AbortController();
    otpAbortRef.current = ac;

    void (async () => {
      try {
        const credential = (await (navigator.credentials as any).get({
          otp: { transport: ['sms'] },
          signal: ac.signal
        })) as { code?: string } | null;

        if (!credential?.code) return;
        const cleanOtp = String(credential.code).replace(/\D/g, '').slice(0, 6);
        if (!cleanOtp) return;
        if (otpInputRef.current) {
          otpInputRef.current.value = cleanOtp;
        }
        setCode(cleanOtp);
        setFormError('');

        // 首次绑定无需密码可直接提交；换绑场景仅在已填写登录密码时自动提交
        window.setTimeout(() => {
          if (!boundStateRef.current || bindPasswordRef.current?.value) {
            bindFormRef.current?.requestSubmit();
          }
        }, 20);
      } catch (err: any) {
        if (err && err.name === 'AbortError') return;
      }
    })();
  }, [stopSmsOtpListener]);

  useEffect(() => {
    return () => {
      stopSmsOtpListener();
    };
  }, [stopSmsOtpListener]);

  const fetchStatus = useCallback(async () => {
    setLoadError(false);
    try {
      const res = await fetch('/api/users/phone', { credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        const nextBound = Boolean(data.phoneBound);
        const nextEnabled = Boolean(data.enabled);
        setStatus({
          enabled: nextEnabled,
          phoneBound: nextBound,
          phoneMasked: data.phoneMasked || null,
          phoneBoundAt: data.phoneBoundAt || null
        });
        if (
          typeof window !== 'undefined' &&
          nextEnabled &&
          !nextBound &&
          new URLSearchParams(window.location.search).get('tab') === 'phone'
        ) {
          setMode('bind');
          setTimeout(() => {
            sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            phoneInputRef.current?.focus();
          }, 80);
        }
      } else {
        setLoadError(true);
      }
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    const onRequestOpen = (): void => {
      if (status?.enabled && !status?.phoneBound) {
        setMode('bind');
        setTimeout(() => {
          sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          phoneInputRef.current?.focus();
        }, 60);
      } else {
        sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };
    window.addEventListener(PHONE_BINDING_OPEN_EVENT, onRequestOpen);
    return () => window.removeEventListener(PHONE_BINDING_OPEN_EVENT, onRequestOpen);
  }, [status?.enabled, status?.phoneBound]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const resetForm = (): void => {
    setPhone('');
    setCode('');
    setPassword('');
    setFormError('');
  };

  const switchMode = (next: Mode): void => {
    stopSmsOtpListener();
    resetForm();
    setMode(next);
  };

  const handleSendCode = async (): Promise<void> => {
    if (sending || cooldown > 0) return;
    setFormError('');
    const isRebind = Boolean(status?.phoneBound);
    if (isRebind && !password) {
      const msg = t('更换手机号请先输入当前登录密码', 'Enter your current login password first');
      setFormError(msg);
      toast.error(msg);
      bindPasswordRef.current?.focus();
      return;
    }
    const clean = phone.replace(/[\s-]/g, '');
    if (!/^1[3-9]\d{9}$/.test(clean)) {
      const msg = t('请输入正确的 11 位中国大陆手机号', 'Enter a valid 11-digit mobile number');
      setFormError(msg);
      toast.error(msg);
      phoneInputRef.current?.focus();
      return;
    }
    setSending(true);
    try {
      const res = await fetch('/api/users/phone/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          phone: clean,
          ...(isRebind ? { currentPassword: password } : {})
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.retryAfterSeconds && data.code === 'SMS_COOLDOWN') {
          setCooldown(Number(data.retryAfterSeconds));
        }
        const errMsg = data.error || t('验证码发送失败', 'Failed to send code');
        setFormError(errMsg);
        toast.error(errMsg);
        return;
      }
      setCooldown(Number(data.cooldownSeconds) || 60);
      toast.success(t('验证码已发送，5 分钟内有效', 'Code sent, valid for 5 minutes'));
      startSmsOtpListener();
      otpInputRef.current?.focus();
    } catch {
      const errMsg = t('网络异常，请稍后重试', 'Network error');
      setFormError(errMsg);
      toast.error(errMsg);
    } finally {
      setSending(false);
    }
  };

  const handleBind = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    stopSmsOtpListener();
    if (submitting) return;
    setFormError('');
    const isRebind = Boolean(status?.phoneBound);
    if (isRebind && !password) {
      const msg = t('更换手机号必须输入当前登录密码', 'Current login password is required to change phone');
      setFormError(msg);
      toast.error(msg);
      bindPasswordRef.current?.focus();
      return;
    }
    const clean = phone.replace(/[\s-]/g, '');
    if (!/^1[3-9]\d{9}$/.test(clean)) {
      const msg = t('请输入正确的 11 位手机号', 'Enter a valid 11-digit mobile number');
      setFormError(msg);
      toast.error(msg);
      phoneInputRef.current?.focus();
      return;
    }
    const effectiveCode = (otpInputRef.current?.value || code).replace(/\D/g, '').slice(0, 6);
    if (!/^\d{6}$/.test(effectiveCode)) {
      const msg = t('请输入 6 位数字验证码', 'Enter the 6-digit code');
      setFormError(msg);
      toast.error(msg);
      otpInputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/users/phone/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          phone: clean,
          code: effectiveCode,
          ...(isRebind ? { currentPassword: password } : {})
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = data.error || t('绑定失败', 'Binding failed');
        setFormError(errMsg);
        toast.error(errMsg);
        return;
      }
      toast.success(data.message || t('手机号绑定成功，已解锁 Campus Study 与Campus VPN 客户端', 'Phone bound'));
      setStatus((prev) => ({
        enabled: prev?.enabled ?? true,
        phoneBound: true,
        phoneMasked: data.phoneMasked || null,
        phoneBoundAt: data.phoneBoundAt || Date.now()
      }));
      setCooldown(0);
      switchMode('view');
      notifyPhoneBindingChanged();
    } catch {
      const errMsg = t('网络异常，请稍后重试', 'Network error');
      setFormError(errMsg);
      toast.error(errMsg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnbind = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (submitting) return;
    if (!password) {
      toast.error(t('请输入登录密码', 'Enter your password'));
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/users/phone/unbind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ password })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('解绑失败', 'Unbind failed'));
        return;
      }
      toast.success(data.message || t('手机号已解绑', 'Phone unbound'));
      setStatus((prev) => ({
        enabled: prev?.enabled ?? true,
        phoneBound: false,
        phoneMasked: null,
        phoneBoundAt: null
      }));
      switchMode('view');
      notifyPhoneBindingChanged();
    } catch {
      toast.error(t('网络异常，请稍后重试', 'Network error'));
    } finally {
      setSubmitting(false);
    }
  };

  const bound = Boolean(status?.phoneBound);
  const enabled = Boolean(status?.enabled);

  return (
    <section
      ref={sectionRef}
      id='phone-binding-section'
      className='rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] bg-white dark:bg-black p-5 shadow-xs'
    >
      <div className='flex items-start justify-between gap-3 border-b border-[#EFF3F4] dark:border-[#2F3336] pb-3.5 mb-4'>
        <div className='flex items-center gap-3'>
          <div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#00BA7C]/10 text-[#00BA7C]'>
            <HeroIcon iconName='DevicePhoneMobileIcon' className='h-5 w-5' />
          </div>
          <div>
            <h2
              id='xcampus-phone-bind-heading'
              className='text-base font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'
            >
              {t('手机号绑定', 'Phone Number Verification')}
            </h2>
            <p className='text-xs text-[#536471] dark:text-[#71767B] mt-0.5'>
              {t(
                '仅在使用 Campus Study 与Campus VPN 客户端时需要绑定手机号；网页版 VPN（每月 1 GB）及校园论坛内发帖、评论、加密私信、@jw 不绑定也可正常使用',
                'Required only for Campus Study and Campus VPN Client; WebVPN (1 GB/mo) and all Campus Forum features work without binding'
              )}
            </p>
          </div>
        </div>
        {!loading && !loadError && (
          <span
            className={cn(
              'shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold',
              bound
                ? 'bg-[#00BA7C]/12 text-[#00BA7C]'
                : 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
            )}
          >
            {bound ? t('已绑定 · Study & VPN 已解锁', 'Bound · Study & VPN Ready') : t('未绑定', 'Not bound')}
          </span>
        )}
      </div>

      {loading ? (
        <div className='h-16 animate-pulse rounded-xl bg-[#F7F9F9] dark:bg-[#16181C]' />
      ) : loadError ? (
        <div className='flex items-center justify-between gap-3 rounded-xl bg-[#F7F9F9] dark:bg-[#16181C] px-4 py-3'>
          <p className='text-sm text-[#536471] dark:text-[#71767B]'>
            {t('绑定状态加载失败', 'Failed to load phone status')}
          </p>
          <Button
            type='button'
            onClick={() => {
              setLoading(true);
              void fetchStatus();
            }}
            className='shrink-0 rounded-full border border-[#CFD9DE] dark:border-[#2F3336] px-3 py-1 text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA] transition'
          >
            {t('重试', 'Retry')}
          </Button>
        </div>
      ) : !enabled && !bound ? (
        <div
          role='status'
          className='rounded-xl border border-amber-500/25 bg-amber-500/5 px-4 py-3 text-sm text-[#536471] dark:text-[#71767B]'
        >
          {t(
            '短信验证码通道正在由管理员配置中（配置完成后即可在此一键绑定手机号并解锁 Campus Study 与Campus VPN 客户端；校园论坛所有功能不受影响）。',
            'SMS verification channel is being configured by the administrator. Campus Forum features remain unaffected.'
          )}
        </div>
      ) : (
        <>
          {mode === 'view' && (
            <div className='flex flex-wrap items-center justify-between gap-3'>
              <div>
                {bound ? (
                  <>
                    <p className='font-mono text-lg font-bold tracking-wider text-[#0F1419] dark:text-[#E7E9EA]'>
                      {status?.phoneMasked}
                    </p>
                    <p className='text-xs text-[#536471] dark:text-[#71767B] mt-0.5'>
                      {t('绑定于 ', 'Bound on ')}
                      {formatDate(status?.phoneBoundAt ?? null, isZh)}
                      {t(
                        ' · 已解锁 Campus Study 与Campus VPN 客户端（解绑或更换手机号不会重置当期已用额度）',
                        ' · Eligible for Campus Study & Campus VPN Client (unbinding or changing phone does not reset current-period usage)'
                      )}
                    </p>
                  </>
                ) : (
                  <div>
                    <p className='text-sm font-semibold text-[#0F1419] dark:text-[#E7E9EA]'>
                      {t('当前账号尚未绑定手机号', 'No phone number linked to this account')}
                    </p>
                    <p className='text-xs text-[#536471] dark:text-[#71767B] mt-0.5'>
                      {t(
                        '绑定后即可解锁 Campus Study 学习工作台与Campus VPN 客户端（每月 30 GB / 认证 200 GB）；每个手机号同一时间仅可绑定一个论坛账号，且额度跟随手机号累计，解绑或换绑不会重置当期已用额度',
                        'Link a number to unlock Campus Study and Campus VPN Client; one phone per account at a time, and unbinding/changing does not reset current-period quota'
                      )}
                    </p>
                  </div>
                )}
              </div>
              <div className='flex items-center gap-2'>
                {bound ? (
                  <>
                    {enabled && (
                      <Button
                        type='button'
                        onClick={() => switchMode('bind')}
                        className='min-h-[40px] rounded-full border border-[#CFD9DE] dark:border-[#2F3336] px-4 py-1.5 text-sm font-bold text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#F7F9F9] dark:hover:bg-[#16181C] transition'
                      >
                        {t('更换', 'Change')}
                      </Button>
                    )}
                    <Button
                      type='button'
                      onClick={() => switchMode('unbind')}
                      className='min-h-[40px] rounded-full border border-[#F4212E]/40 px-4 py-1.5 text-sm font-bold text-[#F4212E] hover:bg-[#F4212E]/10 transition'
                    >
                      {t('解绑', 'Unbind')}
                    </Button>
                  </>
                ) : (
                  <Button
                    type='button'
                    onClick={() => switchMode('bind')}
                    className='min-h-[42px] rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-5 py-2 text-sm font-bold text-white transition'
                  >
                    {t('立即绑定手机号', 'Link phone number')}
                  </Button>
                )}
              </div>
            </div>
          )}

          {mode === 'bind' && (
            <form
              ref={bindFormRef}
              action='/api/users/phone/bind'
              method='POST'
              aria-labelledby='xcampus-phone-bind-heading'
              onSubmit={handleBind}
              className='space-y-4'
            >
              {bound && (
                <div>
                  <label htmlFor='xcampus-bind-current-password' className={labelClass}>
                    {t('当前登录密码（更换手机号必填）', 'Current login password (required)')}
                  </label>
                  <p id='xcampus-bind-pwd-hint' className={hintClass}>
                    {t(
                      '为保护账号安全，更换已绑定手机号需先校验当前登录密码（换绑后 24 小时内禁止免原密码改密）。',
                      'Verify your current login password before changing your bound phone number.'
                    )}
                  </p>
                  <input
                    ref={bindPasswordRef}
                    id='xcampus-bind-current-password'
                    name='currentPassword'
                    type='password'
                    autoComplete='current-password'
                    required
                    aria-describedby='xcampus-bind-pwd-hint'
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (formError) setFormError('');
                    }}
                    placeholder={t('请输入当前账号的登录密码', 'Enter your current login password')}
                    className={inputClass}
                  />
                </div>
              )}

              <div>
                <label htmlFor='xcampus-bind-phone' className={labelClass}>
                  {bound
                    ? t('新手机号（11 位中国大陆手机号）', 'New mobile number (11 digits)')
                    : t('手机号（11 位中国大陆手机号）', 'Mobile number (11 digits)')}
                </label>
                <p id='xcampus-bind-phone-hint' className={hintClass}>
                  {t(
                    '请输入本人常用手机号，点击右侧按钮获取 6 位短信验证码。',
                    'Enter your 11-digit mobile number and request a 6-digit SMS code.'
                  )}
                </p>
                <div className='flex flex-col gap-2 sm:flex-row'>
                  <input
                    ref={phoneInputRef}
                    id='xcampus-bind-phone'
                    name='phone'
                    type='tel'
                    inputMode='numeric'
                    autoComplete='tel-national'
                    autoCorrect='off'
                    autoCapitalize='none'
                    spellCheck={false}
                    enterKeyHint='next'
                    maxLength={13}
                    required
                    aria-describedby='xcampus-bind-phone-hint'
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value.replace(/[^\d\s-]/g, ''));
                      if (formError) setFormError('');
                    }}
                    placeholder={t('例如 13800138000', 'e.g. 13800138000')}
                    className={inputClass}
                  />
                  <Button
                    type='button'
                    onClick={() => void handleSendCode()}
                    disabled={sending || cooldown > 0}
                    className='min-h-[48px] shrink-0 rounded-xl border border-[#1D9BF0] px-4 text-sm font-bold text-[#1D9BF0] hover:bg-[#1D9BF0]/10 transition disabled:opacity-50 disabled:cursor-not-allowed'
                  >
                    {cooldown > 0
                      ? t(`${cooldown} 秒后重发`, `Resend in ${cooldown}s`)
                      : sending
                      ? t('发送中...', 'Sending...')
                      : t('获取验证码', 'Get code')}
                  </Button>
                </div>
              </div>

              <div>
                <label htmlFor='xcampus-bind-otp' className={labelClass}>
                  {t('短信验证码', 'Verification code')}
                </label>
                <p id='xcampus-bind-otp-hint' className={hintClass}>
                  {bound
                    ? t(
                        '输入新手机号收到的 6 位数字验证码（支持短信自动填充）。',
                        'Enter the 6-digit SMS code sent to your new phone number.'
                      )
                    : t(
                        '输入收到的 6 位数字验证码（首次绑定无需输入密码，支持短信自动填充）。',
                        'Enter the 6-digit SMS code (no password needed for initial binding).'
                      )}
                </p>
                <input
                  ref={otpInputRef}
                  id='xcampus-bind-otp'
                  name='code'
                  type='text'
                  inputMode='numeric'
                  autoComplete='one-time-code'
                  autoCorrect='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  enterKeyHint='done'
                  pattern='\d{6}'
                  maxLength={6}
                  required
                  aria-describedby='xcampus-bind-otp-hint'
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                    if (formError) setFormError('');
                  }}
                  placeholder='000000'
                  className={cn(inputClass, 'font-mono tracking-[0.3em]')}
                />
              </div>

              <div aria-live='polite'>
                {formError && (
                  <div className='rounded-xl border border-[#F4212E]/35 bg-[#F4212E]/10 px-3.5 py-2.5 text-xs leading-relaxed text-[#F4212E]'>
                    <div className='font-bold'>{formError}</div>
                    {formError.includes('实名认证') && formError.includes('通道返回') && (
                      <a
                        href='https://account.spug.cc'
                        target='_blank'
                        rel='noopener noreferrer'
                        className='mt-1 inline-block font-bold underline hover:opacity-85'
                      >
                        前往 Spug 账户中心（个人设置 → 实名认证）立即认证 →
                      </a>
                    )}
                  </div>
                )}
              </div>

              <p className='rounded-xl bg-[#F7F9F9] dark:bg-[#16181C] px-3.5 py-2.5 text-[11px] leading-relaxed text-[#536471] dark:text-[#71767B]'>
                {t(
                  '隐私与额度说明：手机号采用 AES-256-GCM 加密存储，不会公开展示，也不会提供给第三方；管理员仅可见脱敏号段（如 138****1234）。每个手机号同一时间仅可绑定一个论坛账号；支持随时解绑或更换手机号，但 Campus Study 每周额度与Campus VPN 月度流量均跟随手机号累计，解绑或更换手机号不会重置当期已用额度。',
                  'Privacy & quota: encrypted with AES-256-GCM, never shown publicly or shared. Each phone can only be linked to one account at a time; Campus Study weekly quota and Campus VPN monthly traffic follow the phone number and do not reset upon unbinding or changing.'
                )}
              </p>

              <div className='flex items-center justify-end gap-2 pt-1'>
                <Button
                  type='button'
                  onClick={() => switchMode('view')}
                  className='min-h-[44px] rounded-full px-4 py-2 text-sm font-bold text-[#536471] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] transition'
                >
                  {t('取消', 'Cancel')}
                </Button>
                <Button
                  type='submit'
                  disabled={submitting}
                  className='min-h-[44px] rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-6 py-2 text-sm font-bold text-white transition disabled:opacity-50'
                >
                  {submitting
                    ? t('正在提交...', 'Submitting...')
                    : bound
                    ? t('确认更换手机号', 'Confirm change')
                    : t('确认绑定手机号', 'Confirm binding')}
                </Button>
              </div>
            </form>
          )}

          {mode === 'unbind' && (
            <form
              action='/api/users/phone/unbind'
              method='POST'
              aria-labelledby='xcampus-phone-bind-heading'
              onSubmit={handleUnbind}
              className='space-y-3.5'
            >
              <p className='text-sm text-[#0F1419] dark:text-[#E7E9EA]'>
                {t('确定要解绑手机号 ', 'Unbind ')}
                <span className='font-mono font-bold'>{status?.phoneMasked}</span>
                {t(
                  ' 吗？解绑后将暂停 Campus Study 与Campus VPN 客户端使用（网页版 VPN 1 GB 与校园论坛内的发帖、评论、私信及 @jw 仍可正常使用）；该号码当期已用的 Campus Study 每周额度与Campus VPN 月度流量不会重置，若绑定至其他账号将继续累计。',
                  '? Campus Study and Campus VPN Client will be paused until re-bound; current-period quota usage follows this number and will not reset.'
                )}
              </p>
              <div>
                <label htmlFor='xcampus-unbind-password' className={labelClass}>
                  {t('当前登录密码', 'Login password')}
                </label>
                <input
                  id='xcampus-unbind-password'
                  name='password'
                  type='password'
                  autoComplete='current-password'
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t('输入登录密码以确认解绑', 'Enter password to confirm')}
                  className={inputClass}
                />
              </div>
              <div className='flex items-center justify-end gap-2 pt-1'>
                <Button
                  type='button'
                  onClick={() => switchMode('view')}
                  className='min-h-[44px] rounded-full px-4 py-2 text-sm font-bold text-[#536471] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] transition'
                >
                  {t('取消', 'Cancel')}
                </Button>
                <Button
                  type='submit'
                  disabled={submitting}
                  className='min-h-[44px] rounded-full bg-[#F4212E] hover:bg-[#DC1E29] px-6 py-2 text-sm font-bold text-white transition disabled:opacity-50'
                >
                  {submitting ? t('正在解绑...', 'Unbinding...') : t('确认解绑', 'Confirm unbind')}
                </Button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
