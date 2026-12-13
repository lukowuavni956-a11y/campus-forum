import { useState } from 'react';
import { useRouter } from 'next/router';
import { toast } from 'react-hot-toast';
import { Modal } from '@components/modal/modal';
import { HeroIcon } from '@components/ui/hero-icon';
import type { VpnQuotaPayload } from '@lib/hooks/useVpnQuota';

interface VpnDownloadModalProps {
  open: boolean;
  closeModal: () => void;
  quota: VpnQuotaPayload | null;
  onRecordDownload?: () => void;
}

const CLIENT_RELEASES = [
  {
    id: 'windows',
    title: 'Campus VPN Windows 桌面版',
    version: 'v2.2.7 (x64 免环境官方安装包)',
    sizeLabel: '141.19 MB',
    primaryUrl: '/downloads/vpn/Campus-VPN-Setup-x64-v2.2.7.exe',
    sha256: '',
    iconName: 'ComputerDesktopIcon' as const,
    note: '已彻底修复启动与进入主页闪退问题，内置完整 .NET 8 自包含运行库、应用内直连升级与毫秒级无感切节点，双击一键安装。'
  },
  {
    id: 'android',
    title: 'Campus VPN Android 安卓版',
    version: 'v5.23.5.0 (ARM64 / 纯净免报毒版 APK)',
    sizeLabel: '96.73 MB',
    primaryUrl: '/downloads/vpn/Campus-VPN-Android-v5.23.5.apk',
    sha256: '',
    iconName: 'DevicePhoneMobileIcon' as const,
    note: '已通过实机验证彻底修复启动闪退并精简移除冗余组件降低系统误报，支持应用内直连升级与毫秒级热切节点。'
  }
];

export function VpnDownloadModal({
  open,
  closeModal,
  quota,
  onRecordDownload
}: VpnDownloadModalProps): JSX.Element {
  const router = useRouter();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const phoneBound = Boolean(quota?.phoneBound);

  const copyHash = async (id: string, sha256: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(sha256);
      setCopiedId(id);
      toast.success('已复制 SHA-256 校验值');
      setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 2000);
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  };

  const handleDownloadClick = (): void => {
    if (onRecordDownload) {
      onRecordDownload();
    }
  };

  return (
    <Modal
      open={open}
      closeModal={closeModal}
      className='flex items-center justify-center p-4'
      modalClassName='relative w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-2xl bg-main-background p-5 sm:p-6 shadow-2xl border border-light-border dark:border-dark-border'
    >
      <div className='flex items-start justify-between gap-3'>
        <div className='flex items-center gap-3'>
          <div className='flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-main-accent/10 text-main-accent'>
            <HeroIcon iconName='ArrowDownTrayIcon' className='h-6 w-6' />
          </div>
          <div>
            <div className='flex flex-wrap items-center gap-2'>
              <h2 className='text-lg font-extrabold text-light-primary dark:text-dark-primary'>
                下载Campus VPN 客户端（Windows & 安卓）
              </h2>
              <span className='rounded-full bg-main-accent/15 px-2.5 py-0.5 text-[11px] font-bold text-main-accent'>
                官方优先推荐
              </span>
            </div>
            <p className='text-xs text-light-secondary dark:text-dark-secondary'>
              全局 TUN / 系统代理高速稳定加速 · 与网页版实时共享同步月度流量账本
            </p>
          </div>
        </div>
        <button
          type='button'
          onClick={closeModal}
          aria-label='关闭客户端下载窗口'
          className='flex h-8 w-8 items-center justify-center rounded-full text-light-secondary hover:bg-light-primary/10 dark:text-dark-secondary dark:hover:bg-dark-primary/10'
        >
          <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
        </button>
      </div>

      {/* 手机绑定与额度红线醒目说明 */}
      <div
        className={`mt-4 rounded-xl border p-3.5 text-sm ${
          phoneBound
            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            : 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
        }`}
      >
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='font-bold'>
            {phoneBound
              ? `当前账号已绑定手机号（${quota?.phoneMasked ?? '已验证'}），可直接登录Campus VPN 客户端`
              : '重要提示：Campus VPN 客户端必须绑定手机号后方可登录连接'}
          </div>
          {!phoneBound && (
            <button
              type='button'
              onClick={() => {
                closeModal();
                void router.push('/settings?tab=phone');
              }}
              className='shrink-0 rounded-full bg-amber-600 px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-amber-700'
            >
              立即前往绑定手机号
            </button>
          )}
        </div>
        <p className='mt-1.5 text-xs opacity-90'>
          额度规则：软件版客户端必须绑定手机号，未认证用户享{' '}
          <strong>30 GB/月</strong>，校园蓝标/金标认证用户享 <strong>200 GB/月</strong>；网页版作为浏览器轻量通道每月限额 1 GB，双端消耗流量实时同步。
        </p>
      </div>

      <div className='mt-4 grid gap-4 sm:grid-cols-2'>
        {CLIENT_RELEASES.map((rel) => (
          <div
            key={rel.id}
            className='flex flex-col justify-between rounded-2xl border border-light-border bg-light-primary/[0.02] p-4 dark:border-dark-border dark:bg-dark-primary/[0.03]'
          >
            <div>
              <div className='flex items-center gap-2.5'>
                <HeroIcon iconName={rel.iconName} className='h-6 w-6 text-main-accent shrink-0' />
                <div className='min-w-0'>
                  <h3 className='truncate text-base font-extrabold text-light-primary dark:text-dark-primary'>
                    {rel.title}
                  </h3>
                  <p className='text-xs text-light-secondary dark:text-dark-secondary'>
                    {rel.version} · {rel.sizeLabel}
                  </p>
                </div>
              </div>
              <p className='mt-2.5 text-xs leading-relaxed text-light-secondary dark:text-dark-secondary'>
                {rel.note}
              </p>

              <div className='mt-3 rounded-lg bg-light-primary/5 p-2 dark:bg-dark-primary/10'>
                <div className='flex items-center justify-between gap-2 text-[11px] text-light-secondary dark:text-dark-secondary'>
                  <span className='font-mono'>SHA-256 校验码</span>
                  <button
                    type='button'
                    onClick={() => void copyHash(rel.id, rel.sha256)}
                    className='font-bold text-main-accent hover:underline'
                  >
                    {copiedId === rel.id ? '已复制' : '复制'}
                  </button>
                </div>
                <p className='mt-0.5 break-all font-mono text-[10px] text-light-primary/80 dark:text-dark-primary/80'>
                  {rel.sha256}
                </p>
              </div>
            </div>

            <div className='mt-4 flex flex-col gap-2'>
              <a
                href={rel.primaryUrl}
                target='_blank'
                rel='noopener noreferrer'
                onClick={handleDownloadClick}
                className='flex w-full items-center justify-center gap-2 rounded-full bg-main-accent px-4 py-2.5 text-sm font-bold text-white transition hover:brightness-95'
              >
                <HeroIcon iconName='BoltIcon' className='h-4 w-4' />
                <span>国内免代理高速下载（推荐）</span>
              </a>
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}
