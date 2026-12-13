// src/components/modal/android-app-update-modal.tsx
// 仅在旧版 JW 安卓论坛客户端（JWApp/1.0 ~ 1.3）内自动弹出，引导 1 键覆盖升级至 v1.4.0 极速启动版
import { useEffect, useState } from 'react';
import { Modal } from './modal';
import { HeroIcon } from '@components/ui/hero-icon';
import { useI18n } from '@lib/i18n';

const LATEST_APK_VERSION = '1.4.0';
const LATEST_APK_MIN_UA_NUM = 1.4;
const APK_DOWNLOAD_HREF = '/JW.apk?v=1.4.0';
const DISMISS_STORAGE_KEY = 'xcampus:android-apk-update-dismissed:1.4.0';
const DISMISS_TTL_MS = 12 * 60 * 60 * 1000; // 12 小时内不重复打扰

function detectLegacyJwAndroidApp(): string | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  const match = ua.match(/\bJWApp\/(\d+(?:\.\d+)?)\b/i);
  if (!match) return null;
  const verNum = parseFloat(match[1]);
  if (!Number.isFinite(verNum) || verNum >= LATEST_APK_MIN_UA_NUM) {
    return null;
  }
  return match[1];
}

function isDismissedRecently(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(DISMISS_STORAGE_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    return Number.isFinite(ts) && Date.now() - ts < DISMISS_TTL_MS;
  } catch {
    return false;
  }
}

export function AndroidAppUpdateModal(): JSX.Element | null {
  const { isZh } = useI18n();
  const [open, setOpen] = useState(false);
  const [currentVer, setCurrentVer] = useState<string | null>(null);

  useEffect(() => {
    const legacyVer = detectLegacyJwAndroidApp();
    if (!legacyVer || isDismissedRecently()) return;
    setCurrentVer(legacyVer);
    const timer = window.setTimeout(() => setOpen(true), 450);
    return () => window.clearTimeout(timer);
  }, []);

  if (!open || !currentVer) return null;

  const handleDismiss = (): void => {
    try {
      window.localStorage.setItem(DISMISS_STORAGE_KEY, String(Date.now()));
    } catch {
      // ignore storage error
    }
    setOpen(false);
  };

  return (
    <Modal
      open={open}
      closeModal={handleDismiss}
      className='flex items-center justify-center p-4'
      modalClassName='w-full max-w-sm rounded-2xl border border-light-border dark:border-dark-border bg-main-background p-5 shadow-2xl'
    >
      <div className='flex flex-col gap-4'>
        <div className='flex items-start justify-between gap-3'>
          <div className='flex items-center gap-3'>
            <div className='flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-main-accent/12 text-main-accent'>
              <HeroIcon iconName='RocketLaunchIcon' className='h-6 w-6' />
            </div>
            <div>
              <div className='flex items-center gap-2'>
                <h2 className='text-base font-extrabold text-light-primary dark:text-dark-primary'>
                  {isZh ? '发现新版 JW 客户端' : 'JW App Update Available'}
                </h2>
                <span className='rounded-full bg-main-accent/15 px-2 py-0.5 text-[11px] font-bold text-main-accent'>
                  v{LATEST_APK_VERSION}
                </span>
              </div>
              <p className='mt-0.5 text-xs text-light-secondary dark:text-dark-secondary'>
                {isZh
                  ? `当前版本 v${currentVer} · 建议立即升级极速启动版`
                  : `Current v${currentVer} · Fast-launch upgrade ready`}
              </p>
            </div>
          </div>
        </div>

        <ul className='space-y-2 rounded-xl bg-main-sidebar-background px-3.5 py-3 text-xs leading-relaxed text-light-primary dark:text-dark-primary'>
          <li className='flex items-start gap-2'>
            <span className='mt-0.5 text-main-accent'>⚡</span>
            <span>
              {isZh
                ? '修复旧版主域名解析超时卡顿，切换高速直连通道并支持 4.5 秒自动回退，冷启动提速 3～10 倍'
                : 'Fixed slow legacy domain timeout with fast primary origin and 4.5s auto-fallback (3-10x faster startup).'}
            </span>
          </li>
          <li className='flex items-start gap-2'>
            <span className='mt-0.5 text-main-accent'>🌙</span>
            <span>
              {isZh
                ? '关闭国内易卡顿的外部校验阻塞，新增暗/亮色零帧启动页，首页内容瞬间呈现'
                : 'Removed Safe Browsing cold-start stall and added instant light/dark launch screen.'}
            </span>
          </li>
          <li className='flex items-start gap-2'>
            <span className='mt-0.5 text-main-accent'>🔒</span>
            <span>
              {isZh
                ? '仅 69 KB，同签名可直接覆盖安装，无需卸载旧版，账号与端到端加密聊天记录完整保留'
                : 'Only 69 KB — installs directly over your current app without losing login or E2EE chats.'}
            </span>
          </li>
        </ul>

        <div className='flex flex-col gap-2 pt-0.5'>
          <a
            href={APK_DOWNLOAD_HREF}
            download='JW.apk'
            onClick={handleDismiss}
            className='flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-main-accent px-4 py-2.5 text-sm font-extrabold text-white transition hover:opacity-90 active:scale-[0.99]'
          >
            <HeroIcon iconName='ArrowDownTrayIcon' className='h-4 w-4' />
            <span>
              {isZh
                ? `立即下载更新 (v${LATEST_APK_VERSION} · 69 KB)`
                : `Download Update (v${LATEST_APK_VERSION})`}
            </span>
          </a>
          <button
            type='button'
            onClick={handleDismiss}
            className='min-h-[40px] w-full rounded-full border border-light-border dark:border-dark-border px-4 py-2 text-xs font-bold text-light-secondary dark:text-dark-secondary transition hover:text-light-primary dark:hover:text-dark-primary'
          >
            {isZh ? '稍后提醒' : 'Remind me later'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
