// src/components/admin/admin-site-mode-banner.tsx
import { useState, useEffect, useCallback } from 'react';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';

interface SiteModePayload {
  reviewMode: boolean;
  updatedAt: number | null;
  updatedBy: string | null;
}

export function AdminSiteModeBanner(): JSX.Element {
  const [state, setState] = useState<SiteModePayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);

  const loadMode = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/site-mode', {
        headers: { Accept: 'application/json' },
        credentials: 'include'
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setState({
          reviewMode: Boolean(data.reviewMode),
          updatedAt: data.updatedAt ?? null,
          updatedBy: data.updatedBy ?? null
        });
      }
    } catch {
      // 忽略网络瞬断
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMode();
  }, [loadMode]);

  const handleToggle = async (): Promise<void> => {
    if (!state || saving) return;
    const nextMode = !state.reviewMode;
    setSaving(true);
    try {
      const res = await fetch('/api/admin/site-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ reviewMode: nextMode })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '切换失败');
      }
      setState({
        reviewMode: Boolean(data.reviewMode),
        updatedAt: data.updatedAt ?? Date.now(),
        updatedBy: data.updatedBy ?? null
      });
      toast.success(data.message || (nextMode ? '已开启过审防护模式' : '已恢复原版开放模式'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  if (loading || !state) {
    return <div className='mx-4 mt-3 h-16 animate-pulse rounded-2xl bg-light-primary/5 dark:bg-dark-primary/5' />;
  }

  const isProtected = state.reviewMode;

  return (
    <div
      className={`mx-4 mt-3 rounded-2xl border p-4 transition ${
        isProtected
          ? 'border-emerald-500/35 bg-emerald-500/[0.08]'
          : 'border-main-accent/35 bg-main-accent/[0.07]'
      }`}
    >
      <div className='flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
        <div className='flex items-start gap-3'>
          <div
            className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              isProtected
                ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                : 'bg-main-accent/20 text-main-accent'
            }`}
          >
            <HeroIcon
              iconName={isProtected ? 'LockClosedIcon' : 'GlobeAltIcon'}
              className='h-5 w-5'
            />
          </div>
          <div className='min-w-0'>
            <div className='flex flex-wrap items-center gap-2'>
              <span className='text-sm font-extrabold text-light-primary dark:text-dark-primary'>
                {isProtected ? '域名过审防护模式（当前已开启）' : '原版开放模式（当前已恢复）'}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                  isProtected
                    ? 'bg-emerald-600 text-white'
                    : 'bg-main-accent text-white'
                }`}
              >
                {isProtected ? '安全锁门中' : '对外开放注册'}
              </span>
            </div>
            <p className='mt-1 text-xs leading-relaxed text-light-secondary dark:text-dark-secondary'>
              {isProtected
                ? '全站已永久强制启用登录门禁（未登录一律强制跳转登录页，绝无法访问 /vpn 与站内内容）。当前处于过审模式：暂关公开注册、隐藏首页 APK 直链并展示纯净内部成员登录卡片。'
                : '全站已永久强制启用登录门禁（未登录一律强制跳转登录页，绝无法访问 /vpn 与站内内容）。当前已开放新用户注册、原版分栏欢迎登录页及首页安卓 APK 下载入口。'}
            </p>
          </div>
        </div>

        <button
          type='button'
          disabled={saving}
          onClick={() => void handleToggle()}
          className={`shrink-0 rounded-full px-4 py-2 text-xs font-extrabold text-white shadow-sm transition active:scale-[0.98] disabled:opacity-50 ${
            isProtected
              ? 'bg-main-accent hover:brightness-95'
              : 'bg-emerald-600 hover:bg-emerald-700'
          }`}
        >
          {saving
            ? '正在切换...'
            : isProtected
            ? '一键恢复原版开放模式'
            : '开启过审防护模式'}
        </button>
      </div>
    </div>
  );
}
