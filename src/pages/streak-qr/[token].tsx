// src/pages/streak-qr/[token].tsx
import { useEffect, useState, useCallback, useRef } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import cn from 'clsx';
import { HeroIcon } from '@components/ui/hero-icon';

interface PublicQrState {
  loading: boolean;
  expired: boolean;
  status: string;
  stage: string;
  qrcode: string;
  message: string;
  expiresAtMs: number;
  remainingSec: number;
  error: string;
}

function formatCountdown(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

async function safeReadJson(res: Response): Promise<any | null> {
  try {
    const text = await res.text();
    if (!text) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export default function StreakPublicQrPage(): JSX.Element {
  const router = useRouter();
  const rawToken = router.query.token;
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';

  const [data, setData] = useState<PublicQrState>({
    loading: true,
    expired: false,
    status: 'starting',
    stage: 'starting',
    qrcode: '',
    message: '正在连接临时扫码通道…',
    expiresAtMs: 0,
    remainingSec: 0,
    error: ''
  });

  const stoppedRef = useRef(false);

  const poll = useCallback(async () => {
    if (!token || stoppedRef.current) return;
    try {
      const res = await fetch(`/api/streak/qr-public?token=${encodeURIComponent(token)}`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      const json = await safeReadJson(res);
      if (!res.ok || !json?.success) {
        if (res.status === 404 || json?.expired) {
          stoppedRef.current = true;
          setData((prev) => ({
            ...prev,
            loading: false,
            expired: true,
            status: 'expired',
            qrcode: '',
            expiresAtMs: 0,
            remainingSec: 0,
            error: json?.error || '该临时扫码链接已过期或已被撤销'
          }));
        } else {
          setData((prev) => ({
            ...prev,
            loading: false,
            error: json?.error || '网络波动，正在自动重试…'
          }));
        }
        return;
      }

      const st = String(json.status || 'starting');
      if (['success', 'expired', 'cancelled', 'failed'].includes(st)) {
        stoppedRef.current = true;
      }
      const expSec = Math.max(0, Number(json.expiresIn) || 0);
      const nextExpiresAt = expSec > 0 ? Date.now() + expSec * 1000 : 0;

      setData({
        loading: false,
        expired: st === 'expired' || st === 'cancelled',
        status: st,
        stage: String(json.stage || st),
        qrcode: String(json.qrcode || ''),
        message: String(json.message || ''),
        expiresAtMs: nextExpiresAt,
        remainingSec: expSec,
        error: ''
      });
    } catch {
      setData((prev) => ({
        ...prev,
        loading: false,
        error: '连接短暂波动，正在重试…'
      }));
    }
  }, [token]);

  useEffect(() => {
    if (!router.isReady) return;
    if (!token) {
      stoppedRef.current = true;
      setData((prev) => ({
        ...prev,
        loading: false,
        expired: true,
        status: 'expired',
        error: '临时扫码链接参数缺失或无效'
      }));
      return;
    }
    stoppedRef.current = false;
    void poll();
    const timer = setInterval(() => {
      if (!stoppedRef.current && (typeof document === 'undefined' || !document.hidden)) {
        void poll();
      }
    }, 1400);
    return () => clearInterval(timer);
  }, [router.isReady, token, poll]);

  const hasActiveCountdown = data.expiresAtMs > 0 && !stoppedRef.current;
  useEffect(() => {
    if (!hasActiveCountdown) return;
    const tick = setInterval(() => {
      setData((prev) => {
        if (!prev.expiresAtMs) return prev;
        const rem = Math.max(0, Math.floor((prev.expiresAtMs - Date.now()) / 1000));
        if (rem <= 0) {
          stoppedRef.current = true;
          return {
            ...prev,
            expired: true,
            status: 'expired',
            qrcode: '',
            expiresAtMs: 0,
            remainingSec: 0,
            error: '该临时扫码链接已过期，请回到原设备重新生成'
          };
        }
        return { ...prev, remainingSec: rem };
      });
    }, 1000);
    return () => clearInterval(tick);
  }, [hasActiveCountdown]);

  const isSuccess = data.status === 'success';
  const isTerminalFail = data.expired || data.status === 'failed' || data.status === 'cancelled';
  const isNeedSms = data.status === 'need_sms';
  const isScanned = data.stage === 'scanned' || data.stage === 'confirmed';

  const statusMeta = isSuccess
    ? {
        dot: 'bg-emerald-600 dark:bg-emerald-400',
        pill: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300',
        label: '授权完成'
      }
    : isTerminalFail
    ? {
        dot: 'bg-rose-600 dark:bg-rose-400',
        pill: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300',
        label: '链接已失效'
      }
    : isNeedSms
    ? {
        dot: 'bg-amber-600 dark:bg-amber-400',
        pill: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300',
        label: '等待原手机核验'
      }
    : isScanned
    ? {
        dot: 'bg-emerald-600 dark:bg-emerald-400 animate-pulse',
        pill: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300',
        label: '已扫码 · 待确认'
      }
    : data.error
    ? {
        dot: 'bg-amber-600 dark:bg-amber-400',
        pill: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300',
        label: '连接异常'
      }
    : {
        dot: 'bg-[#09090B] dark:bg-[#FAFAFA] animate-pulse',
        pill: 'border-neutral-200 bg-neutral-100 text-neutral-800 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200',
        label: '等待扫码'
      };

  return (
    <>
      <Head>
        <title>临时免登录扫码页 · Campus Forum</title>
        <meta name='robots' content='noindex,nofollow' />
        <meta name='viewport' content='width=device-width, initial-scale=1' />
      </Head>

      <main className='min-h-screen bg-[#FAFAFA] dark:bg-[#09090B] text-[#09090B] dark:text-[#FAFAFA] flex flex-col items-center justify-center px-4 py-10 selection:bg-[#09090B] selection:text-white dark:selection:bg-[#FAFAFA] dark:selection:text-[#09090B]'>
        <div className='w-full max-w-[400px] rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#111113] shadow-sm overflow-hidden'>
          {/* 顶栏 */}
          <header className='flex items-center justify-between gap-3 border-b border-neutral-200 dark:border-neutral-800 px-5 py-4'>
            <div className='flex items-center gap-2.5 min-w-0'>
              <span
                aria-hidden='true'
                className='flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]'
              >
                <HeroIcon iconName='QrCodeIcon' className='h-4 w-4' />
              </span>
              <h1 className='truncate text-sm font-semibold tracking-tight'>抖音临时扫码授权</h1>
            </div>

            <span
              role='status'
              aria-live='polite'
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium shrink-0',
                statusMeta.pill
              )}
            >
              <span aria-hidden='true' className={cn('h-1.5 w-1.5 rounded-full', statusMeta.dot)} />
              <span>{statusMeta.label}</span>
            </span>
          </header>

          {/* 主体 */}
          <div className='px-6 py-7 flex flex-col items-center text-center space-y-5'>
            {data.loading ? (
              <div className='flex flex-col items-center gap-3 py-12'>
                <HeroIcon
                  iconName='ArrowPathIcon'
                  className='h-6 w-6 animate-spin text-[#09090B] dark:text-[#FAFAFA]'
                />
                <p className='text-xs text-neutral-600 dark:text-neutral-400'>正在加载一次性二维码…</p>
              </div>
            ) : isSuccess ? (
              <div className='flex flex-col items-center gap-3.5 py-8'>
                <span
                  aria-hidden='true'
                  className='flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400'
                >
                  <HeroIcon iconName='CheckIcon' className='h-6 w-6 stroke-[2.5]' />
                </span>
                <div className='space-y-1'>
                  <h2 className='text-base font-semibold tracking-tight'>授权登录成功</h2>
                  <p className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                    此临时扫码页已自动失效，可安全关闭。
                  </p>
                </div>
              </div>
            ) : isTerminalFail ? (
              <div className='flex flex-col items-center gap-3.5 py-8'>
                <span
                  aria-hidden='true'
                  className='flex h-12 w-12 items-center justify-center rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400'
                >
                  <HeroIcon iconName='ClockIcon' className='h-6 w-6' />
                </span>
                <div className='space-y-1'>
                  <h2 className='text-base font-semibold tracking-tight'>临时扫码链接已失效</h2>
                  <p className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                    {data.error || data.message || '请回到原设备的自动续火花页面重新生成链接。'}
                  </p>
                </div>
              </div>
            ) : isNeedSms ? (
              <div className='flex flex-col items-center gap-3.5 py-8'>
                <span
                  aria-hidden='true'
                  className='flex h-12 w-12 items-center justify-center rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300'
                >
                  <HeroIcon iconName='DevicePhoneMobileIcon' className='h-6 w-6' />
                </span>
                <div className='space-y-1'>
                  <h2 className='text-base font-semibold tracking-tight'>扫码已确认</h2>
                  <p className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                    抖音触发了安全核验，请回到原手机的论坛页面输入短信验证码即可完成。
                  </p>
                </div>
              </div>
            ) : data.qrcode ? (
              <>
                <div className='rounded-2xl border-2 border-neutral-200 dark:border-neutral-700 bg-white p-4 shadow-sm'>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={data.qrcode}
                    alt='抖音扫码授权二维码'
                    className='h-60 w-60 object-contain select-none'
                  />
                </div>

                <div className='space-y-2 w-full'>
                  <p className='text-sm font-semibold text-[#09090B] dark:text-[#FAFAFA]'>
                    {data.message || '请使用手机抖音 App 摄像头扫一扫'}
                  </p>
                  {data.remainingSec > 0 && (
                    <p className='text-xs tabular-nums font-medium text-neutral-600 dark:text-neutral-400'>
                      临时链接剩余 {formatCountdown(data.remainingSec)} 自动销毁
                    </p>
                  )}
                  <ol className='mt-2 grid grid-cols-3 gap-1.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#18181B] p-2.5 text-[11px] text-neutral-600 dark:text-neutral-400'>
                    <li>1. 保持本页打开</li>
                    <li>2. 抖音 App 扫一扫</li>
                    <li>3. 手机点击确认</li>
                  </ol>
                </div>
              </>
            ) : data.error ? (
              <div className='flex flex-col items-center gap-3.5 py-8'>
                <span
                  aria-hidden='true'
                  className='flex h-12 w-12 items-center justify-center rounded-full bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                >
                  <HeroIcon iconName='ExclamationTriangleIcon' className='h-6 w-6' />
                </span>
                <div className='space-y-1'>
                  <h2 className='text-base font-semibold tracking-tight'>暂时无法获取二维码</h2>
                  <p className='text-xs leading-relaxed text-neutral-600 dark:text-neutral-400'>
                    {data.error}
                  </p>
                </div>
                <button
                  type='button'
                  onClick={() => void poll()}
                  className='inline-flex items-center gap-1.5 rounded-full bg-[#09090B] text-white hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7] px-5 py-2 text-xs font-semibold shadow-sm transition'
                >
                  <HeroIcon iconName='ArrowPathIcon' className='h-3.5 w-3.5' />
                  <span>立即重试</span>
                </button>
              </div>
            ) : (
              <div className='flex flex-col items-center gap-3 py-12'>
                <HeroIcon
                  iconName='ArrowPathIcon'
                  className='h-6 w-6 animate-spin text-[#09090B] dark:text-[#FAFAFA]'
                />
                <p className='text-xs text-neutral-600 dark:text-neutral-400'>
                  {data.message || '正在生成抖音官方二维码，请稍候…'}
                </p>
              </div>
            )}
          </div>

          {/* 底部隐私承诺 */}
          <footer className='border-t border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#0D0D10] px-5 py-3.5 text-center'>
            <p className='text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400'>
              一次性匿名展示页 · 无需登录论坛、不暴露任何个人资料，授权完成或超时即作废
            </p>
          </footer>
        </div>
      </main>
    </>
  );
}

StreakPublicQrPage.getLayout = (page: ReactElement): ReactNode => page;
