// src/components/settings/password-sms-form.tsx
// 设置页「修改登录密码」的短信验证方式：验证码发送到账号已绑定的手机号
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { Button } from '@components/ui/button';
import { PHONE_BINDING_CHANGED_EVENT } from '@components/settings/phone-binding-section';
import type { FormEvent } from 'react';

type PhoneStatus = {
  enabled: boolean;
  phoneBound: boolean;
  phoneMasked: string | null;
};

const inputClass =
  'w-full rounded-xl border border-[#CFD9DE] dark:border-[#2F3336] bg-[#F7F9F9] dark:bg-[#16181C] px-3.5 py-2.5 text-sm text-[#0F1419] dark:text-[#E7E9EA] outline-none focus:border-[#1D9BF0] focus:bg-white dark:focus:bg-black transition';
const labelClass = 'block text-xs font-bold text-[#536471] dark:text-[#71767B] mb-1.5';

export function PasswordSmsForm({
  isZh,
  showPassword,
  onChanged,
  onGoBindPhone
}: {
  isZh: boolean;
  showPassword: boolean;
  /** 修改成功后回传新 Token，由页面负责持久化会话 */
  onChanged: (token: string | undefined, message: string | undefined) => void;
  /** 未绑定手机号时，跳转到手机绑定区块 */
  onGoBindPhone: () => void;
}): JSX.Element {
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const t = (zh: string, en: string): string => (isZh ? zh : en);

  const fetchStatus = useCallback(async () => {
    setLoadError(false);
    try {
      const res = await fetch('/api/users/phone', { credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setStatus({
          enabled: Boolean(data.enabled),
          phoneBound: Boolean(data.phoneBound),
          phoneMasked: data.phoneMasked || null
        });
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

  // 同一页面的手机绑定区块绑定 / 解绑后，自动刷新状态
  useEffect(() => {
    const onChanged = (): void => void fetchStatus();
    window.addEventListener(PHONE_BINDING_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(PHONE_BINDING_CHANGED_EVENT, onChanged);
  }, [fetchStatus]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const handleSendCode = async (): Promise<void> => {
    if (sending || cooldown > 0) return;
    setSending(true);
    try {
      const res = await fetch('/api/auth/password-sms/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: '{}'
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.retryAfterSeconds && data.code === 'SMS_COOLDOWN') {
          setCooldown(Number(data.retryAfterSeconds));
        }
        toast.error(data.error || t('验证码发送失败', 'Failed to send code'));
        return;
      }
      setCooldown(Number(data.cooldownSeconds) || 60);
      toast.success(
        t(
          `验证码已发送至 ${data.phoneMasked || status?.phoneMasked || '绑定手机'}，5 分钟内有效`,
          `Code sent to ${data.phoneMasked || status?.phoneMasked || 'your phone'}, valid for 5 minutes`
        )
      );
    } catch {
      toast.error(t('网络异常，请稍后重试', 'Network error'));
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (submitting) return;
    if (!/^\d{6}$/.test(code)) {
      toast.error(t('请输入 6 位数字验证码', 'Enter the 6-digit code'));
      return;
    }
    if (newPassword.length < 6 || newPassword.length > 64) {
      toast.error(t('新密码长度需在 6 到 64 个字符之间', 'Password must be 6-64 chars'));
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error(t('两次输入的新密码不一致', 'Passwords do not match'));
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/password-sms/change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ code, newPassword })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('密码修改失败', 'Failed to update password'));
        return;
      }
      setCode('');
      setNewPassword('');
      setConfirmPassword('');
      setCooldown(0);
      onChanged(data.token, data.message);
    } catch {
      toast.error(t('网络异常，请稍后重试', 'Network error'));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className='h-24 animate-pulse rounded-xl bg-[#F7F9F9] dark:bg-[#16181C]' />;
  }

  if (loadError) {
    return (
      <div className='flex items-center justify-between gap-3 rounded-xl bg-[#F7F9F9] dark:bg-[#16181C] px-4 py-3'>
        <p className='text-sm text-[#536471] dark:text-[#71767B]'>
          {t('手机绑定状态加载失败', 'Failed to load phone status')}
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
    );
  }

  if (!status?.enabled) {
    return (
      <p className='rounded-xl bg-[#F7F9F9] dark:bg-[#16181C] px-4 py-3 text-sm text-[#536471] dark:text-[#71767B]'>
        {t('短信验证功能暂未开放，请使用原密码修改', 'SMS verification is not available yet; please use your current password')}
      </p>
    );
  }

  if (!status.phoneBound) {
    return (
      <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#F7F9F9] dark:bg-[#16181C] px-4 py-3'>
        <p className='text-sm text-[#536471] dark:text-[#71767B]'>
          {t('当前账号未绑定手机号，绑定后才能通过短信验证码修改密码', 'Link a phone number first to change your password via SMS')}
        </p>
        <Button
          type='button'
          onClick={onGoBindPhone}
          className='shrink-0 rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-4 py-1.5 text-sm font-bold text-white transition'
        >
          {t('去绑定', 'Link phone')}
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className='space-y-3.5'>
      <div>
        <label className={labelClass}>{t('短信验证码', 'SMS code')}</label>
        <div className='flex gap-2'>
          <input
            type='text'
            inputMode='numeric'
            autoComplete='one-time-code'
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder={t(`发送至 ${status.phoneMasked}`, `Sent to ${status.phoneMasked}`)}
            className={`${inputClass} font-mono tracking-widest`}
          />
          <Button
            type='button'
            onClick={() => void handleSendCode()}
            disabled={sending || cooldown > 0}
            className='shrink-0 rounded-xl border border-[#1D9BF0] px-3.5 text-sm font-bold text-[#1D9BF0] hover:bg-[#1D9BF0]/10 transition disabled:opacity-50 disabled:cursor-not-allowed'
          >
            {cooldown > 0
              ? t(`${cooldown} 秒后重发`, `Resend in ${cooldown}s`)
              : sending
              ? t('发送中...', 'Sending...')
              : t('获取验证码', 'Get code')}
          </Button>
        </div>
      </div>

      <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
        <div>
          <label className={labelClass}>{t('新密码（6-64 位）', 'New Password (6-64 chars)')}</label>
          <input
            type={showPassword ? 'text' : 'password'}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder={t('至少 6 位字符', 'At least 6 characters')}
            autoComplete='new-password'
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass}>{t('确认新密码', 'Confirm New Password')}</label>
          <input
            type={showPassword ? 'text' : 'password'}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder={t('再次输入新密码', 'Re-enter new password')}
            autoComplete='new-password'
            className={inputClass}
          />
        </div>
      </div>

      <div className='flex items-center justify-end pt-1'>
        <Button
          type='submit'
          disabled={submitting}
          className='rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-6 py-2 text-sm font-bold text-white transition disabled:opacity-50'
        >
          {submitting ? t('正在保存...', 'Saving...') : t('保存新登录密码', 'Update Password')}
        </Button>
      </div>
    </form>
  );
}
