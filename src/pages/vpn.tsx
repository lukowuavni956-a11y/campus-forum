import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { toast } from 'react-hot-toast';
import { MainLayout } from '@components/layout/main-layout';
import { Modal } from '@components/modal/modal';
import { SEO } from '@components/common/seo';
import { HeroIcon } from '@components/ui/hero-icon';
import { Loading } from '@components/ui/loading';
import { VpnDownloadModal } from '@components/vpn/vpn-download-modal';
import { useAuth } from '@lib/context/auth-context';
import { useTheme } from '@lib/context/theme-context';
import { formatBytesReadable, useVpnQuota } from '@lib/hooks/useVpnQuota';
import { getAuthenticatedUser } from '@server/auth';
import type { GetServerSideProps, NextApiRequest } from 'next';
import type { ReactElement, ReactNode } from 'react';

const DEFAULT_WEBVPN_ORIGIN = 'https://203.0.113.10';

export default function VpnPage(): JSX.Element {
  const router = useRouter();
  const { user, loading: authLoading, isAuthenticated } = useAuth();
  const { resolvedTheme } = useTheme();
  const { quota, loading, refreshQuota, createWebSession, markOnboarding } = useVpnQuota(10_000);

  const [sessionAppUrl, setSessionAppUrl] = useState<string>('');
  const [sessionTicket, setSessionTicket] = useState<string>('');
  const [sessionLoading, setSessionLoading] = useState<boolean>(false);
  const [sessionError, setSessionError] = useState<string>('');
  const [downloadModalOpen, setDownloadModalOpen] = useState<boolean>(false);
  const [entryChoiceOpen, setEntryChoiceOpen] = useState<boolean>(false);
  const [webModeActive, setWebModeActive] = useState<boolean>(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const renewingRef = useRef<boolean>(false);
  const initializedEntryRef = useRef<boolean>(false);

  const webVpnOrigin = useMemo(() => {
    const fallbackOrigin =
      typeof window !== 'undefined' ? window.location.origin : DEFAULT_WEBVPN_ORIGIN;
    try {
      return sessionAppUrl
        ? new URL(sessionAppUrl, window.location.origin).origin
        : fallbackOrigin;
    } catch {
      return fallbackOrigin;
    }
  }, [sessionAppUrl]);

  const initOrRenewSession = useCallback(
    async (updateIframeSrc: boolean): Promise<void> => {
      if (renewingRef.current) return;
      renewingRef.current = true;
      if (updateIframeSrc) {
        setSessionLoading(true);
        setSessionError('');
      }
      try {
        const res = await createWebSession();
        setSessionTicket(res.ticket);
        const targetOrigin = (() => {
          try {
            return typeof window !== 'undefined'
              ? new URL(res.appUrl, window.location.origin).origin
              : webVpnOrigin;
          } catch {
            return webVpnOrigin;
          }
        })();

        if (updateIframeSrc) {
          const joiner = res.appUrl.includes('#') ? '&' : '#';
          const parentOriginParam =
            typeof window !== 'undefined'
              ? `&parentOrigin=${encodeURIComponent(window.location.origin)}`
              : '';
          setSessionAppUrl(
            `${res.appUrl}${joiner}theme=${encodeURIComponent(resolvedTheme)}${parentOriginParam}`
          );
        } else if (iframeRef.current?.contentWindow) {
          iframeRef.current.contentWindow.postMessage(
            {
              type: 'JW_WEBVPN_TICKET',
              ticket: res.ticket,
              theme: resolvedTheme
            },
            targetOrigin
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '初始化网页代理失败';
        if (updateIframeSrc) {
          setSessionError(msg);
        } else {
          toast.error(msg);
        }
      } finally {
        renewingRef.current = false;
        if (updateIframeSrc) {
          setSessionLoading(false);
        }
      }
    },
    [createWebSession, resolvedTheme, webVpnOrigin]
  );

  // 打开 /vpn 时：未登录一律强制跳回 / 登录页；已登录用户预热票据并弹出「进入网页版 / 下载Campus VPN」二选一窗口
  useEffect(() => {
    if (!router.isReady || authLoading) return;

    if (!isAuthenticated || !user) {
      void router.replace('/');
      return;
    }

    if (router.query.download === '1' || router.query.force_update === '1') {
      initializedEntryRef.current = true;
      setEntryChoiceOpen(false);
      setDownloadModalOpen(true);
      if (!sessionAppUrl) {
        void initOrRenewSession(true);
      }
      return;
    }

    if (router.query.mode === 'web') {
      initializedEntryRef.current = true;
      setEntryChoiceOpen(false);
      setWebModeActive(true);
      if (!sessionAppUrl) {
        void initOrRenewSession(true);
      }
      return;
    }

    if (!sessionAppUrl) {
      void initOrRenewSession(true);
    }
    if (!initializedEntryRef.current) {
      initializedEntryRef.current = true;
      setEntryChoiceOpen(true);
    }
  }, [
    authLoading,
    initOrRenewSession,
    isAuthenticated,
    router,
    router.isReady,
    router.query.download,
    router.query.force_update,
    router.query.mode,
    sessionAppUrl,
    user
  ]);

  // 主题变化时实时通过 postMessage 通知跨域 WebVPN iframe（精确校验 targetOrigin）
  useEffect(() => {
    if (iframeRef.current?.contentWindow && sessionAppUrl) {
      iframeRef.current.contentWindow.postMessage(
        {
          type: 'JW_WEBVPN_THEME',
          theme: resolvedTheme
        },
        webVpnOrigin
      );
    }
  }, [resolvedTheme, sessionAppUrl, webVpnOrigin]);

  // 监听子窗口票据续期请求（严格校验 event.source 与 event.origin）
  useEffect(() => {
    const handleMessage = (event: MessageEvent): void => {
      if (event.source !== iframeRef.current?.contentWindow || event.origin !== webVpnOrigin) {
        return;
      }
      const data = event.data as { type?: string } | null;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'JW_WEBVPN_NEED_TICKET') {
        void initOrRenewSession(false);
        void refreshQuota();
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [initOrRenewSession, refreshQuota, webVpnOrigin]);

  const standaloneUrl = useMemo(() => {
    if (!sessionAppUrl && !sessionTicket) return '/web/';
    const base = sessionAppUrl.split('#')[0] || '/web/';
    if (!sessionTicket) return base;
    return `${base}#ticket=${encodeURIComponent(sessionTicket)}&theme=${encodeURIComponent(resolvedTheme)}`;
  }, [resolvedTheme, sessionAppUrl, sessionTicket]);

  const webPercent = useMemo(() => {
    if (!quota || quota.webLimitBytes <= 0) return 0;
    return Math.min(100, Math.round((quota.webUsedBytes / quota.webLimitBytes) * 100));
  }, [quota]);

  const poolPercent = useMemo(() => {
    if (!quota || quota.limitBytes <= 0) return 0;
    return Math.min(100, Math.round((quota.usedBytes / quota.limitBytes) * 100));
  }, [quota]);

  const handleChooseEnterWeb = (): void => {
    setEntryChoiceOpen(false);
    if (!isAuthenticated || !user) {
      void router.replace('/');
      return;
    }
    setWebModeActive(true);
    if (!sessionAppUrl) {
      void initOrRenewSession(true);
    }
  };

  const handleChooseDownloadClient = (): void => {
    setEntryChoiceOpen(false);
    setDownloadModalOpen(true);
  };

  if (authLoading || !isAuthenticated || !user) {
    return <div className='min-h-screen w-full bg-main-background' />;
  }

  return (
    <main className='flex h-full min-h-0 flex-1 flex-col overflow-hidden border-x border-light-border pb-14 md:pb-0 dark:border-dark-border'>
      <SEO title='校园网络工具 / JW' />

      {/* 打开 VPN 时弹出的二选一选择窗口：1. 进入网页版  2. 下载Campus VPN（优先推荐） */}
      <Modal
        open={entryChoiceOpen}
        closeModal={() => setEntryChoiceOpen(false)}
        className='flex items-center justify-center p-4'
        modalClassName='relative w-full max-w-xl overflow-hidden rounded-2xl bg-main-background p-5 sm:p-6 shadow-2xl border border-light-border dark:border-dark-border'
      >
        <div className='flex items-start justify-between gap-3'>
          <div className='flex items-center gap-3'>
            <div className='flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-main-accent/15 text-main-accent'>
              <HeroIcon iconName='GlobeAltIcon' className='h-6 w-6' />
            </div>
            <div>
              <h2 className='text-lg font-extrabold text-light-primary dark:text-dark-primary'>
                选择Campus VPN 使用方式
              </h2>
              <p className='text-xs text-light-secondary dark:text-dark-secondary'>
                优先推荐下载桌面 / 手机客户端，连接更稳定、速度更快
              </p>
            </div>
          </div>
          <button
            type='button'
            onClick={() => setEntryChoiceOpen(false)}
            aria-label='关闭选择窗口'
            className='flex h-8 w-8 items-center justify-center rounded-full text-light-secondary hover:bg-light-primary/10 dark:text-dark-secondary dark:hover:bg-dark-primary/10'
          >
            <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
          </button>
        </div>

        <div className='mt-5 grid gap-3.5 sm:grid-cols-2'>
          {/* 选项一：进入网页版 */}
          <div className='flex flex-col justify-between rounded-2xl border border-light-border bg-light-primary/[0.02] p-4 dark:border-dark-border dark:bg-dark-primary/[0.03]'>
            <div>
              <div className='flex items-center justify-between gap-2'>
                <span className='inline-flex h-8 w-8 items-center justify-center rounded-xl bg-light-primary/10 text-light-primary dark:bg-dark-primary/10 dark:text-dark-primary'>
                  <HeroIcon iconName='WindowIcon' className='h-5 w-5' />
                </span>
                <span className='rounded-full bg-light-primary/10 px-2.5 py-0.5 text-[11px] font-bold text-light-secondary dark:bg-dark-primary/10 dark:text-dark-secondary'>
                  轻量应急
                </span>
              </div>
              <h3 className='mt-3 text-base font-extrabold text-light-primary dark:text-dark-primary'>
                进入网页版
              </h3>
              <p className='mt-1.5 text-xs leading-relaxed text-light-secondary dark:text-dark-secondary'>
                无需安装客户端，直接在浏览器内打开多标签代理查阅网页资料。网页端每月限额 1 GB，消耗流量与客户端同步计算。
              </p>
            </div>
            <button
              type='button'
              onClick={handleChooseEnterWeb}
              className='mt-4 flex w-full items-center justify-center gap-1.5 rounded-full border border-light-border px-4 py-2.5 text-sm font-bold text-light-primary transition hover:border-main-accent hover:text-main-accent dark:border-dark-border dark:text-dark-primary'
            >
              <span>进入网页版</span>
            </button>
          </div>

          {/* 选项二：下载Campus VPN（官方优先推荐） */}
          <div className='flex flex-col justify-between rounded-2xl border-2 border-main-accent bg-main-accent/[0.05] p-4 shadow-sm'>
            <div>
              <div className='flex items-center justify-between gap-2'>
                <span className='inline-flex h-8 w-8 items-center justify-center rounded-xl bg-main-accent/15 text-main-accent'>
                  <HeroIcon iconName='BoltIcon' className='h-5 w-5' />
                </span>
                <span className='rounded-full bg-main-accent px-2.5 py-0.5 text-[11px] font-bold text-white'>
                  官方优先推荐
                </span>
              </div>
              <h3 className='mt-3 text-base font-extrabold text-light-primary dark:text-dark-primary'>
                下载Campus VPN
              </h3>
              <p className='mt-1.5 text-xs leading-relaxed text-light-secondary dark:text-dark-secondary'>
                提供 Windows 桌面版与 Android 安卓版，支持全系统高速稳定加速与大流量传输（绑定手机号享 30 GB / 校园认证 200 GB 月度流量）。
              </p>
            </div>
            <button
              type='button'
              onClick={handleChooseDownloadClient}
              className='mt-4 flex w-full items-center justify-center gap-1.5 rounded-full bg-main-accent px-4 py-2.5 text-sm font-bold text-white transition hover:brightness-95'
            >
              <HeroIcon iconName='ArrowDownTrayIcon' className='h-4 w-4' />
              <span>下载Campus VPN（推荐）</span>
            </button>
          </div>
        </div>
      </Modal>

      <VpnDownloadModal
        open={downloadModalOpen}
        closeModal={() => setDownloadModalOpen(false)}
        quota={quota}
        onRecordDownload={() => {
          if (isAuthenticated && user) {
            void markOnboarding('mark_used', 'download');
          }
        }}
      />

      {/* 顶部紧凑状态与操作栏 */}
      <div className='flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-light-border bg-main-background px-3 py-2 sm:px-4 dark:border-dark-border'>
        <div className='flex min-w-0 items-center gap-2.5'>
          <div className='flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-main-accent/15 text-main-accent'>
            <HeroIcon iconName='GlobeAltIcon' className='h-5 w-5' />
          </div>
          <div className='min-w-0'>
            <div className='flex items-center gap-1.5'>
              <h1 className='truncate text-sm font-extrabold text-light-primary sm:text-base dark:text-dark-primary'>
                Campus VPN 服务中心
              </h1>
              <span className='hidden rounded-full bg-main-accent/15 px-2 py-0.5 text-[10px] font-bold text-main-accent sm:inline-block'>
                优先推荐客户端
              </span>
            </div>
            <p className='truncate text-[11px] text-light-secondary dark:text-dark-secondary'>
              客户端与轻量网页版共用月度同步流量池
            </p>
          </div>
        </div>

        {/* 双层同步流量胶囊与快捷按钮 */}
        <div className='flex flex-wrap items-center gap-2'>
          {quota && (
            <div className='hidden items-center gap-3 rounded-xl border border-light-border bg-light-primary/[0.02] px-3 py-1 text-xs lg:flex dark:border-dark-border dark:bg-dark-primary/[0.03]'>
              <div>
                <div className='flex items-center gap-1.5'>
                  <span className='text-light-secondary dark:text-dark-secondary'>网页版剩余:</span>
                  <strong
                    className={
                      quota.webExceeded
                        ? 'text-accent-red'
                        : 'text-light-primary dark:text-dark-primary'
                    }
                  >
                    {formatBytesReadable(quota.webRemainingBytes)}
                  </strong>
                  <span className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                    / 1.00 GB
                  </span>
                </div>
                <progress
                  className='mt-0.5 block h-1.5 w-28 overflow-hidden rounded-full'
                  max={100}
                  value={webPercent}
                >
                  {webPercent}%
                </progress>
              </div>

              <div className='h-6 w-px bg-light-border dark:bg-dark-border' />

              <div>
                <div className='flex items-center gap-1.5'>
                  <span className='text-light-secondary dark:text-dark-secondary'>
                    客户端月度总池 ({quota.limitGb} GB):
                  </span>
                  <strong className='text-light-primary dark:text-dark-primary'>
                    已用 {formatBytesReadable(quota.usedBytes)}
                  </strong>
                </div>
                <progress
                  className='mt-0.5 block h-1.5 w-32 overflow-hidden rounded-full'
                  max={100}
                  value={poolPercent}
                >
                  {poolPercent}%
                </progress>
              </div>
            </div>
          )}

          <button
            type='button'
            onClick={() => setDownloadModalOpen(true)}
            className='inline-flex items-center gap-1.5 rounded-full bg-main-accent px-3.5 py-1.5 text-xs font-bold text-white transition hover:brightness-95'
          >
            <HeroIcon iconName='ArrowDownTrayIcon' className='h-4 w-4' />
            <span>下载Campus VPN（推荐）</span>
          </button>

          {!webModeActive && isAuthenticated && user && (
            <button
              type='button'
              onClick={handleChooseEnterWeb}
              className='inline-flex items-center gap-1 rounded-full border border-light-border px-3 py-1.5 text-xs font-bold text-light-primary transition hover:border-main-accent hover:text-main-accent dark:border-dark-border dark:text-dark-primary'
            >
              <span>进入网页版</span>
            </button>
          )}

          {isAuthenticated && user && sessionTicket && (
            <a
              href={standaloneUrl}
              target='_blank'
              rel='noopener noreferrer'
              className='inline-flex items-center gap-1 rounded-full border border-light-border px-3 py-1.5 text-xs font-bold text-light-primary transition hover:border-main-accent hover:text-main-accent dark:border-dark-border dark:text-dark-primary'
            >
              <HeroIcon iconName='ArrowTopRightOnSquareIcon' className='h-3.5 w-3.5' />
              <span className='hidden sm:inline'>新窗口打开网页版</span>
            </a>
          )}
        </div>
      </div>

      {/* 移动端紧凑流量提示条 */}
      {quota && (
        <div className='flex shrink-0 items-center justify-between gap-2 border-b border-light-border bg-light-primary/[0.02] px-3 py-1 text-[11px] lg:hidden dark:border-dark-border dark:bg-dark-primary/[0.03]'>
          <span>
            网页版剩余:{' '}
            <strong className={quota.webExceeded ? 'text-accent-red' : 'text-main-accent'}>
              {formatBytesReadable(quota.webRemainingBytes)}
            </strong>{' '}
            / 1 GB
          </span>
          <span className='text-light-secondary dark:text-dark-secondary'>
            月度总已用: {formatBytesReadable(quota.usedBytes)} / {quota.limitGb} GB
          </span>
        </div>
      )}

      {/* 主体工作区（仅已认证正式成员可见） */}
      <div className='relative flex min-h-0 flex-1 flex-col bg-light-primary/[0.02] dark:bg-dark-primary/[0.02]'>
        {!webModeActive ? (
          <div className='m-auto flex w-full max-w-xl flex-col items-center gap-4 p-4 sm:p-6'>
            <div className='w-full rounded-2xl border border-light-border bg-main-background p-5 sm:p-6 shadow-sm dark:border-dark-border'>
              <div className='flex items-center gap-3'>
                <div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-main-accent/15 text-main-accent'>
                  <HeroIcon iconName='BoltIcon' className='h-6 w-6' />
                </div>
                <div>
                  <h2 className='text-base font-extrabold text-light-primary dark:text-dark-primary'>
                    请选择使用方式（优先推荐下载客户端）
                  </h2>
                  <p className='text-xs text-light-secondary dark:text-dark-secondary'>
                    客户端支持全系统高速稳定加速，网页版适合免安装临时浏览网页
                  </p>
                </div>
              </div>
              <div className='mt-4 grid gap-3 sm:grid-cols-2'>
                <button
                  type='button'
                  onClick={handleChooseEnterWeb}
                  className='flex flex-col items-start rounded-xl border border-light-border p-4 text-left transition hover:border-main-accent dark:border-dark-border'
                >
                  <span className='text-sm font-extrabold text-light-primary dark:text-dark-primary'>
                    进入网页版
                  </span>
                  <span className='mt-1 text-xs text-light-secondary dark:text-dark-secondary'>
                    浏览器内多标签轻量代理 · 月度限额 1 GB
                  </span>
                </button>
                <button
                  type='button'
                  onClick={handleChooseDownloadClient}
                  className='flex flex-col items-start rounded-xl border-2 border-main-accent bg-main-accent/[0.06] p-4 text-left transition hover:bg-main-accent/[0.1]'
                >
                  <div className='flex w-full items-center justify-between gap-2'>
                    <span className='text-sm font-extrabold text-main-accent'>下载Campus VPN</span>
                    <span className='rounded-full bg-main-accent px-2 py-0.5 text-[10px] font-bold text-white'>
                      推荐
                    </span>
                  </div>
                  <span className='mt-1 text-xs text-light-secondary dark:text-dark-secondary'>
                    Windows & 安卓客户端 · 30 GB / 200 GB 高速流量
                  </span>
                </button>
              </div>
            </div>
          </div>
        ) : sessionLoading || (loading && !sessionAppUrl) ? (
          <div className='flex flex-1 flex-col items-center justify-center gap-3 p-6'>
            <Loading />
            <p className='text-sm text-light-secondary dark:text-dark-secondary'>
              正在建立海外多标签网页代理通道...
            </p>
          </div>
        ) : sessionError ? (
          <div className='m-auto flex max-w-md flex-col items-center gap-3 rounded-2xl border border-light-border bg-main-background p-6 text-center dark:border-dark-border'>
            <HeroIcon iconName='ExclamationTriangleIcon' className='h-10 w-10 text-amber-500' />
            <h2 className='text-base font-extrabold text-light-primary dark:text-dark-primary'>
              网页代理会话连接失败
            </h2>
            <p className='text-xs text-light-secondary dark:text-dark-secondary'>{sessionError}</p>
            <div className='flex items-center gap-2'>
              <button
                type='button'
                onClick={() => void initOrRenewSession(true)}
                className='rounded-full bg-main-accent px-5 py-2 text-xs font-bold text-white transition hover:brightness-95'
              >
                重新连接
              </button>
              <button
                type='button'
                onClick={() => setDownloadModalOpen(true)}
                className='rounded-full border border-light-border px-4 py-2 text-xs font-bold text-light-primary dark:border-dark-border dark:text-dark-primary'
              >
                下载Campus VPN 客户端
              </button>
            </div>
          </div>
        ) : (
          <iframe
            ref={iframeRef}
            src={sessionAppUrl}
            title='JW 多标签轻量网页版 VPN 工作区'
            className='h-full min-h-0 w-full flex-1 border-0'
            sandbox='allow-scripts allow-same-origin allow-forms allow-popups'
            allow='clipboard-read; clipboard-write; fullscreen'
          />
        )}
      </div>
    </main>
  );
}

VpnPage.getLayout = (page: ReactElement): ReactNode => <MainLayout>{page}</MainLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  context.res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  const session = getAuthenticatedUser(context.req as NextApiRequest, { skipActivityTouch: true });
  if (!session || !session.uid || session.stage === 'step1') {
    return {
      redirect: {
        destination: '/',
        permanent: false
      }
    };
  }
  return { props: {} };
};
