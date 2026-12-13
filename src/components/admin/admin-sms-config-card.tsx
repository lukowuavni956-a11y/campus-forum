// src/components/admin/admin-sms-config-card.tsx
// 管理员后台「Spug 短信验证码配置」面板：支持粘贴模板编码或推送 URL 热生效 + 一键测试发信
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';
import type { FormEvent } from 'react';

interface SmsConfigState {
  encryptionReady: boolean;
  activeProvider: string | null;
  phoneBindingEnabled: boolean;
  spug: {
    configured: boolean;
    source: 'db' | 'env' | 'none';
    maskedCode: string | null;
    endpointMasked: string | null;
    updatedAt: number | null;
    updatedBy: string | null;
  };
}

export function AdminSmsConfigCard({ isZh }: { isZh: boolean }): JSX.Element {
  const [state, setState] = useState<SmsConfigState | null>(null);
  const [loading, setLoading] = useState(true);
  const [templateInput, setTemplateInput] = useState('');
  const [testPhone, setTestPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/sms-config', { credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setState(data as SmsConfigState);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!templateInput.trim()) {
      toast.error('请粘贴 Spug 短信验证码模板编码或推送 URL');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/admin/sms-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'save', template: templateInput.trim() })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        toast.error(data.error || '保存失败');
        return;
      }
      setState(data as SmsConfigState);
      setTemplateInput('');
      toast.success(data.message || 'Spug 短信验证码模板已启用');
    } catch {
      toast.error('网络异常，保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (testing) return;
    const cleanPhone = testPhone.replace(/[\s-]/g, '');
    if (!/^1[3-9]\d{9}$/.test(cleanPhone)) {
      toast.error('请先填写用于接收测试短信的 11 位手机号');
      return;
    }
    setTesting(true);
    try {
      const res = await fetch('/api/admin/sms-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: 'test',
          template: templateInput.trim() || undefined,
          testPhone: cleanPhone
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        toast.error(data.error || '测试发送失败');
        return;
      }
      toast.success(data.message || '测试短信已发出');
    } catch {
      toast.error('网络异常，测试失败');
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className='rounded-2xl border border-light-border dark:border-dark-border bg-main-background p-4 space-y-3.5'>
      <div className='flex flex-wrap items-start justify-between gap-2 border-b border-light-border dark:border-dark-border pb-3'>
        <div className='flex items-center gap-2.5'>
          <div className='flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-green/12 text-accent-green'>
            <HeroIcon iconName='DevicePhoneMobileIcon' className='h-5 w-5' />
          </div>
          <div>
            <h3
              id='admin-spug-sms-title'
              className='text-sm font-bold text-light-primary dark:text-dark-primary'
            >
              {isZh ? 'Spug 短信验证码通道（Campus Study 手机号绑定门禁）' : 'Spug SMS Verification Channel'}
            </h3>
            <p className='text-xs text-light-secondary dark:text-dark-secondary mt-0.5'>
              {isZh
                ? '在 Spug 控制台左侧菜单「验证码 -> 短信验证码」新建模板后，将推送 URL 或模板编码粘贴至下方即可立即生效'
                : 'Create an SMS verification template in Spug and paste its URL or code below'}
            </p>
          </div>
        </div>

        {!loading && state && (
          <span
            className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
              state.phoneBindingEnabled
                ? 'bg-accent-green/15 text-accent-green'
                : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
            }`}
          >
            {state.phoneBindingEnabled
              ? `已启用 (${state.spug.maskedCode || state.activeProvider})`
              : '待填入模板编码'}
          </span>
        )}
      </div>

      {state?.spug.configured && (
        <div className='rounded-xl bg-main-sidebar-background px-3.5 py-2 text-xs text-light-secondary dark:text-dark-secondary font-mono'>
          当前生效接口：{state.spug.endpointMasked}
        </div>
      )}

      <form
        action='/api/admin/sms-config'
        method='POST'
        aria-labelledby='admin-spug-sms-title'
        onSubmit={handleSave}
        className='space-y-3'
      >
        <div>
          <label
            htmlFor='admin-spug-template-input'
            className='block text-xs font-bold text-light-primary dark:text-dark-primary mb-1'
          >
            {isZh ? 'Spug 短信验证码推送 URL 或模板编码' : 'Spug SMS Template URL or Code'}
          </label>
          <p
            id='admin-spug-template-hint'
            className='text-[11px] text-light-secondary dark:text-dark-secondary mb-1.5 leading-relaxed'
          >
            提示：Spug 的「凭证管理 → App Key」(ak_...) 仅用于 /xsend 通知，不支持发短信验证码；请打开{' '}
            <a
              href='https://push.spug.cc/console/verification/sms'
              target='_blank'
              rel='noreferrer'
              className='text-main-accent underline'
            >
              push.spug.cc/console/verification/sms
            </a>{' '}
            复制形如 https://push.spug.cc/sms/xxxx 的地址粘贴到下方。
          </p>
          <div className='flex flex-col gap-2 sm:flex-row'>
            <input
              id='admin-spug-template-input'
              name='template'
              type='text'
              autoComplete='off'
              autoCorrect='off'
              autoCapitalize='none'
              spellCheck={false}
              aria-describedby='admin-spug-template-hint'
              value={templateInput}
              onChange={(e) => setTemplateInput(e.target.value)}
              placeholder='https://push.spug.cc/sms/您的短信模板编码'
              className='min-h-[44px] flex-1 rounded-xl border border-light-border dark:border-dark-border bg-main-sidebar-background px-3.5 py-2 text-base font-mono text-light-primary dark:text-dark-primary outline-none focus-visible:border-main-accent'
            />
            <button
              type='submit'
              disabled={saving}
              className='min-h-[44px] shrink-0 rounded-xl bg-main-accent px-4 py-2 text-xs font-bold text-white transition hover:opacity-90 disabled:opacity-50'
            >
              {saving ? '保存中…' : '保存并启用'}
            </button>
          </div>
        </div>

        <div className='flex flex-col gap-2 sm:flex-row sm:items-end pt-1'>
          <div className='flex-1'>
            <label
              htmlFor='admin-spug-test-phone'
              className='block text-xs font-bold text-light-primary dark:text-dark-primary mb-1'
            >
              {isZh ? '发送测试验证码（可选）' : 'Send Test SMS (Optional)'}
            </label>
            <input
              id='admin-spug-test-phone'
              name='testPhone'
              type='tel'
              inputMode='numeric'
              autoComplete='tel-national'
              maxLength={13}
              value={testPhone}
              onChange={(e) => setTestPhone(e.target.value.replace(/[^\d\s-]/g, ''))}
              placeholder='输入 11 位接收测试短信的手机号'
              className='min-h-[44px] w-full rounded-xl border border-light-border dark:border-dark-border bg-main-sidebar-background px-3.5 py-2 text-base text-light-primary dark:text-dark-primary outline-none focus-visible:border-main-accent'
            />
          </div>
          <button
            type='button'
            onClick={() => void handleTest()}
            disabled={testing}
            className='min-h-[44px] shrink-0 rounded-xl border border-light-border dark:border-dark-border px-4 py-2 text-xs font-bold text-light-primary dark:text-dark-primary hover:bg-light-primary/5 dark:hover:bg-dark-primary/5 transition disabled:opacity-50'
          >
            {testing ? '发送中…' : '发送测试短信'}
          </button>
        </div>
      </form>
    </section>
  );
}
