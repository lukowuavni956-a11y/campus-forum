// src/components/admin/admin-ip-ban-panel.tsx
import { useState, useEffect, useCallback } from 'react';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';
import { AdminTableRowsSkeleton } from '@components/ui/skeleton';
import { Modal } from '@components/modal/modal';
import { ActionModal } from '@components/modal/action-modal';
import { useI18n } from '@lib/i18n';

interface BannedIpItem {
  ipRule: string;
  banMode?: 'strict' | 'shared_protect' | string;
  reason: string;
  bannedBy: string;
  createdAt: number;
  expiresAt: number | null;
  matchedUserCount: number;
}

interface BannedDeviceItem {
  ruleKey: string;
  ruleType: string;
  reason: string;
  bannedBy: string;
  createdAt: number;
  expiresAt: number | null;
  matchedUserCount: number;
}

interface IpClusterItem {
  ip: string;
  accountCount: number;
  distinctDeviceCount?: number;
  isSharedNetwork?: boolean;
  bannedAccountCount: number;
  postCount: number;
  latestAt: number;
  isBanned: boolean;
  banMode?: string | null;
  matchedRule: string | null;
  sampleAccounts: Array<{
    uid: string;
    account: string;
    nickname: string;
    isBanned: boolean;
  }>;
}

interface DeviceClusterItem {
  ruleKey: string;
  ruleType: 'device' | 'hw';
  accountCount: number;
  distinctIpCount: number;
  bannedAccountCount: number;
  postCount: number;
  latestAt: number;
  isBanned: boolean;
  sampleIps: string[];
  sampleAccounts: Array<{
    uid: string;
    account: string;
    nickname: string;
    isBanned: boolean;
  }>;
}

function formatDateTime(ts: number | null | undefined): string {
  if (!ts || ts <= 0) return '--';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

function toSubnet24(ip: string): string {
  const parts = ip.trim().split('.');
  if (parts.length === 4) {
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  return ip;
}

function shortDevKey(ruleKey: string): string {
  if (!ruleKey) return '--';
  if (ruleKey.length <= 22) return ruleKey;
  return `${ruleKey.slice(0, 14)}…${ruleKey.slice(-6)}`;
}

export function AdminIpBanPanel({
  onStatsRefresh,
  onInspectIpUsers
}: {
  onStatsRefresh?: () => void;
  onInspectIpUsers?: (ip: string) => void;
}): JSX.Element {
  const { isZh } = useI18n();

  const [adminCurrentIp, setAdminCurrentIp] = useState<string | null>(null);
  const [bannedIps, setBannedIps] = useState<BannedIpItem[]>([]);
  const [bannedDevices, setBannedDevices] = useState<BannedDeviceItem[]>([]);
  const [ipClusters, setIpClusters] = useState<IpClusterItem[]>([]);
  const [deviceClusters, setDeviceClusters] = useState<DeviceClusterItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  // 手动封禁表单状态
  const [ipInput, setIpInput] = useState('');
  const [reasonInput, setReasonInput] = useState('批量机器注册 / 多节点换代理刷屏');
  const [durationHours, setDurationHours] = useState<number | null>(null);
  const [banUsers, setBanUsers] = useState(true);
  const [deletePosts, setDeletePosts] = useState(true);
  const [strictIpBan, setStrictIpBan] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    description: string;
    btnLabel: string;
    btnClass?: string;
    action: () => Promise<void>;
  } | null>(null);

  const fetchOverview = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const q = searchQuery.trim()
          ? `?query=${encodeURIComponent(searchQuery.trim())}`
          : '';
        const res = await fetch(`/api/admin/ips${q}`, {
          headers: { Accept: 'application/json' },
          credentials: 'include'
        });
        const data = await res.json();
        if (res.ok && data.success) {
          setAdminCurrentIp(data.adminCurrentIp || null);
          setBannedIps(data.bannedIps || []);
          setBannedDevices(data.bannedDevices || []);
          setIpClusters(data.ipClusters || []);
          setDeviceClusters(data.deviceClusters || []);
        }
      } catch {
        if (!silent) toast.error(isZh ? '加载风控数据失败' : 'Failed to load guard data');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [searchQuery, isZh]
  );

  useEffect(() => {
    void fetchOverview(false);
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void fetchOverview(true);
      }
    }, 8000);
    return () => clearInterval(timer);
  }, [fetchOverview]);

  const executeBanRequest = async (payload: {
    ip?: string;
    deviceRules?: string[];
    reason?: string;
    durationHours?: number | null;
    banUsers: boolean;
    deletePosts: boolean;
    strictIpBan?: boolean;
    forceOwnIp?: boolean;
  }) => {
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/ips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (res.status === 409 && data.code === 'MATCHES_ADMIN_OWN_IP') {
        setConfirmModal({
          title: isZh ? '🛡️ 检测到共享网络出口（自动保护正常同学）' : 'Shared Network Egress',
          description:
            data.error ||
            '目标与您处于同一网络出口。系统将自动锁定违规设备指纹并开启共享出口保护模式，不误伤同网络正常同学。是否继续？',
          btnLabel: isZh ? '确认智能封禁' : 'Confirm Smart Ban',
          btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
          action: async () => {
            await executeBanRequest({ ...payload, forceOwnIp: true });
            setConfirmModal(null);
          }
        });
        return;
      }

      if (!res.ok || !data.success) {
        throw new Error(data.error || '封禁操作失败');
      }

      toast.success(data.message || '安全风控规则已生效');
      setIpInput('');
      setConfirmModal(null);
      await fetchOverview(true);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '封禁操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = ipInput.trim();
    if (!trimmed) {
      toast.error(
        isZh
          ? '请输入 @目标账号、设备指纹（did:/hw:）或 IP / 网段'
          : 'Please enter @account, device ID, or IP/CIDR'
      );
      return;
    }
    void executeBanRequest({
      ip: trimmed,
      reason: reasonInput.trim() || '批量机器注册 / 多节点换代理刷屏',
      durationHours,
      banUsers,
      deletePosts,
      strictIpBan
    });
  };

  const handleUnban = async (rule: string) => {
    try {
      const res = await fetch('/api/admin/ips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'unban', ip: rule })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '解封失败');
      }
      toast.success(data.message || `已解除 ${rule} 的封禁`);
      await fetchOverview(true);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '解封失败');
    }
  };

  const durationOptions: Array<{ value: number | null; label: string }> = [
    { value: null, label: isZh ? '永久封禁' : 'Permanent' },
    { value: 24, label: isZh ? '24 小时' : '24h' },
    { value: 168, label: isZh ? '7 天' : '7d' },
    { value: 720, label: isZh ? '30 天' : '30d' }
  ];

  const reasonPresets = [
    '批量机器注册 / 多节点换代理刷屏',
    '脚本高频换号灌水',
    '恶意骚扰 / 违规刷屏'
  ];

  return (
    <div className='flex flex-col gap-5 p-4'>
      {confirmModal && (
        <Modal
          modalClassName='max-w-sm bg-main-background w-full p-7 rounded-2xl'
          open={!!confirmModal}
          closeModal={() => setConfirmModal(null)}
        >
          <ActionModal
            title={confirmModal.title}
            description={confirmModal.description}
            mainBtnClassName={confirmModal.btnClass || 'bg-accent-red hover:bg-accent-red/90'}
            mainBtnLabel={confirmModal.btnLabel}
            focusOnMainBtn
            action={confirmModal.action}
            closeModal={() => setConfirmModal(null)}
          />
        </Modal>
      )}

      {/* 1. 多维反刷风控中枢（设备指纹 + 硬件渲染指纹 + 共享IP防误封） */}
      <form
        onSubmit={handleManualSubmit}
        className='flex flex-col gap-4 rounded-2xl border border-accent-red/30 bg-main-sidebar-background p-4'
      >
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='flex items-center gap-2'>
            <div className='rounded-xl bg-accent-red/12 p-2'>
              <HeroIcon iconName='ShieldExclamationIcon' className='h-5 w-5 text-accent-red' />
            </div>
            <div>
              <h2 className='text-sm font-extrabold text-light-primary dark:text-dark-primary'>
                {isZh
                  ? '设备指纹与智能 IP 反刷中枢（防多代理节点绕过 · 防校园共享网误封）'
                  : 'Device Fingerprint & Smart Anti-Spam Center'}
              </h2>
              <p className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                {isZh
                  ? '支持直接输入 @违规账号、设备/硬件指纹（did:... / hw:...）或 IP/网段；自动穿透封杀跨代理节点小号，并自动保护同校园网正常同学'
                  : 'Supports @account, did:/hw: fingerprint, or IP/CIDR with shared-IP protection'}
              </p>
            </div>
          </div>

          {adminCurrentIp && (
            <span className='inline-flex items-center gap-1.5 rounded-full border border-accent-green/40 bg-accent-green/10 px-3 py-1 text-xs font-mono font-bold text-accent-green'>
              <HeroIcon iconName='ShieldCheckIcon' className='h-3.5 w-3.5' />
              <span>
                {isZh ? `当前网络: ${adminCurrentIp} (超管豁免)` : `Your IP: ${adminCurrentIp}`}
              </span>
            </span>
          )}
        </div>

        <div className='grid grid-cols-1 lg:grid-cols-12 gap-3'>
          <div className='lg:col-span-5 flex flex-col gap-1.5'>
            <label className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              {isZh ? '封禁目标（@账号 / 设备指纹 / IP / 网段）' : 'Target (@account / did: / hw: / IP)'}
            </label>
            <input
              type='text'
              value={ipInput}
              onChange={(e) => setIpInput(e.target.value)}
              placeholder='例如: @spammer 或 hw:a1b2... 或 198.51.100.42'
              className='w-full rounded-xl border border-light-border dark:border-dark-border bg-main-background px-3.5 py-2 text-sm font-mono font-bold text-light-primary dark:text-dark-primary outline-none focus:border-accent-red'
            />
          </div>

          <div className='lg:col-span-4 flex flex-col gap-1.5'>
            <label className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              {isZh ? '封禁原因备注' : 'Ban Reason'}
            </label>
            <input
              type='text'
              value={reasonInput}
              onChange={(e) => setReasonInput(e.target.value)}
              placeholder='封禁原因...'
              className='w-full rounded-xl border border-light-border dark:border-dark-border bg-main-background px-3.5 py-2 text-sm text-light-primary dark:text-dark-primary outline-none focus:border-main-accent'
            />
          </div>

          <div className='lg:col-span-3 flex flex-col gap-1.5'>
            <label className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              {isZh ? '封禁时长' : 'Duration'}
            </label>
            <div className='grid grid-cols-4 gap-1 rounded-xl border border-light-border dark:border-dark-border bg-main-background p-1'>
              {durationOptions.map((opt) => (
                <button
                  key={String(opt.value)}
                  type='button'
                  onClick={() => setDurationHours(opt.value)}
                  className={cn(
                    'rounded-lg py-1.5 text-[11px] font-bold transition',
                    durationHours === opt.value
                      ? 'bg-accent-red text-white shadow-sm'
                      : 'text-light-secondary dark:text-dark-secondary hover:text-light-primary dark:hover:text-dark-primary'
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className='flex flex-wrap items-center justify-between gap-3 pt-1'>
          <div className='flex flex-wrap items-center gap-4 text-xs'>
            <label className='inline-flex items-center gap-2 cursor-pointer select-none font-bold text-light-primary dark:text-dark-primary'>
              <input
                type='checkbox'
                checked={banUsers}
                onChange={(e) => setBanUsers(e.target.checked)}
                className='h-4 w-4 rounded accent-red-600'
              />
              <span>{isZh ? '穿透封禁同设备跨代理所有小号（立即踢下线）' : 'Cascade ban same-device alts'}</span>
            </label>

            <label className='inline-flex items-center gap-2 cursor-pointer select-none font-bold text-light-primary dark:text-dark-primary'>
              <input
                type='checkbox'
                checked={deletePosts}
                onChange={(e) => setDeletePosts(e.target.checked)}
                className='h-4 w-4 rounded accent-red-600'
              />
              <span>{isZh ? '精准清空违规设备全部刷屏动态（不误删共享IP同学帖子）' : 'Purge spammer posts safely'}</span>
            </label>

            <label
              className='inline-flex items-center gap-2 cursor-pointer select-none font-semibold text-amber-600 dark:text-amber-400'
              title='默认关闭以自动保护共享校园网/基站的正常同学；仅在确认整段 IP 均为攻击机房节点时勾选'
            >
              <input
                type='checkbox'
                checked={strictIpBan}
                onChange={(e) => setStrictIpBan(e.target.checked)}
                className='h-4 w-4 rounded accent-amber-600'
              />
              <span>{isZh ? '强制无差别封死共享IP（慎选）' : 'Force strict shared-IP block'}</span>
            </label>
          </div>

          <div className='flex items-center gap-2'>
            <div className='hidden xl:flex items-center gap-1'>
              {reasonPresets.map((preset) => (
                <button
                  key={preset}
                  type='button'
                  onClick={() => setReasonInput(preset)}
                  className='rounded-full border border-light-border dark:border-dark-border bg-main-background px-2.5 py-1 text-[11px] text-light-secondary hover:border-main-accent hover:text-main-accent transition'
                >
                  {preset.slice(0, 8)}
                </button>
              ))}
            </div>
            <button
              type='submit'
              disabled={submitting}
              className='inline-flex items-center gap-1.5 rounded-full bg-accent-red px-5 py-2 text-xs font-extrabold text-white shadow-sm hover:opacity-90 disabled:opacity-50 transition'
            >
              <HeroIcon iconName='NoSymbolIcon' className='h-4 w-4' />
              <span>{submitting ? '正在执行...' : isZh ? '立即执行智能封禁' : 'Smart Ban Now'}</span>
            </button>
          </div>
        </div>
      </form>

      {/* 搜索过滤框 + 多维防护状态提示 */}
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='relative w-full md:w-96'>
          <HeroIcon
            iconName='MagnifyingGlassIcon'
            className='absolute left-3 top-2.5 h-4 w-4 text-light-secondary dark:text-dark-secondary'
          />
          <input
            type='text'
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              isZh
                ? '搜索设备指纹 / IP / 关联账号 / 昵称...'
                : 'Search device / IP / account / nickname...'
            }
            className='w-full rounded-full border border-light-border dark:border-dark-border bg-main-sidebar-background py-2 pl-9 pr-4 text-sm outline-none focus:border-main-accent'
          />
        </div>

        <span className='text-xs text-light-secondary dark:text-dark-secondary'>
          {isZh
            ? '已开启五重防刷：WebGL/Canvas硬件指纹 + 签名HttpOnly令牌 + 代理跳网段检测 + 3-gram近似刷屏拦截 + 校园共享IP自动防误封'
            : '5-layer anti-spam active: Hardware FP + Signed Cookie + Subnet-hop guard + Similarity guard + Shared-IP protection'}
        </span>
      </div>

      {/* 2A. 同设备跨代理节点 / 多小号聚集监控（专治挂梯子多节点切IP刷帖） */}
      <div className='flex flex-col gap-3 rounded-2xl border border-purple-500/30 overflow-hidden'>
        <div className='flex flex-wrap items-center justify-between gap-2 bg-main-sidebar-background px-4 py-3 border-b border-light-border dark:border-dark-border'>
          <div className='flex items-center gap-2'>
            <HeroIcon iconName='CpuChipIcon' className='h-4 w-4 text-purple-500' />
            <h3 className='text-xs font-extrabold uppercase tracking-wider text-light-primary dark:text-dark-primary'>
              {isZh
                ? `同硬件设备 · 跨代理节点多小号监控 (${deviceClusters.length})`
                : `Same-Device Cross-Proxy Clusters (${deviceClusters.length})`}
            </h3>
          </div>
          <span className='text-[11px] text-light-secondary dark:text-dark-secondary'>
            {isZh
              ? '即使攻击者频繁切换多个代理 IP 节点，只要使用同一手机/电脑硬件即可精准识别并一键全封'
              : 'Detects alt accounts sharing the same GPU/Canvas/Device signature across multiple proxy IPs'}
          </span>
        </div>

        <div className='overflow-x-auto'>
          <table className='w-full text-left text-sm min-w-[760px]'>
            <thead className='bg-main-sidebar-background/60 border-b border-light-border dark:border-dark-border text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              <tr>
                <th className='p-3'>{isZh ? '设备 / 硬件渲染指纹' : 'Device / Hardware FP'}</th>
                <th className='p-3'>{isZh ? '跨 IP 数 / 小号规模' : 'Proxy Hop / Scale'}</th>
                <th className='p-3'>{isZh ? '同设备关联账号与跳变 IP' : 'Accounts & Hopped IPs'}</th>
                <th className='p-3'>{isZh ? '最近活跃' : 'Last Active'}</th>
                <th className='p-3 text-right'>{isZh ? '一键锁死设备' : 'Device Action'}</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-light-border dark:divide-dark-border'>
              {loading ? (
                <AdminTableRowsSkeleton cols={5} rows={4} />
              ) : deviceClusters.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className='p-6 text-center text-xs text-light-secondary dark:text-dark-secondary'
                  >
                    {isZh
                      ? '当前暂无同设备多小号或跨代理跳 IP 异常聚集（正常单人单号已自动折叠）'
                      : 'No multi-account or proxy-hopping device clusters detected'}
                  </td>
                </tr>
              ) : (
                deviceClusters.map((item) => {
                  const isProxyHopper = item.distinctIpCount >= 2;
                  const isMultiAcc = item.accountCount >= 2;
                  return (
                    <tr
                      key={item.ruleKey}
                      className={cn(
                        'transition hover:bg-light-primary/5 dark:hover:bg-dark-primary/5',
                        (isProxyHopper || item.accountCount >= 3) &&
                          !item.isBanned &&
                          'bg-purple-500/[0.04]'
                      )}
                    >
                      <td className='p-3 whitespace-nowrap'>
                        <div className='flex items-center gap-1.5'>
                          <span
                            className='font-mono text-xs font-extrabold text-purple-600 dark:text-purple-400'
                            title={item.ruleKey}
                          >
                            {shortDevKey(item.ruleKey)}
                          </span>
                          <span className='rounded-full bg-purple-500/12 px-2 py-0.5 text-[10px] font-bold text-purple-600 dark:text-purple-300'>
                            {item.ruleType === 'hw' ? '硬件GPU指纹' : '持久设备ID'}
                          </span>
                          {item.isBanned && (
                            <span className='rounded-full bg-accent-red/15 px-2 py-0.5 text-[10px] font-bold text-accent-red'>
                              已锁死
                            </span>
                          )}
                        </div>
                      </td>

                      <td className='p-3 whitespace-nowrap text-xs'>
                        <div className='flex items-center gap-1.5 flex-wrap'>
                          <span
                            className={cn(
                              'rounded-full px-2.5 py-0.5 font-extrabold',
                              isMultiAcc
                                ? 'bg-accent-red/15 text-accent-red'
                                : 'bg-light-secondary/10 text-light-primary dark:text-dark-primary'
                            )}
                          >
                            {item.accountCount} 个账号
                          </span>
                          {isProxyHopper && (
                            <span className='rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-extrabold text-amber-600 dark:text-amber-400'>
                              跨 {item.distinctIpCount} 个 IP
                            </span>
                          )}
                        </div>
                        <div className='mt-1 text-[11px] text-light-secondary dark:text-dark-secondary'>
                          发帖/评论 <span className='font-mono font-bold'>{item.postCount}</span> 条
                        </div>
                      </td>

                      <td className='p-3 max-w-[340px]'>
                        <div className='flex flex-wrap gap-1'>
                          {item.sampleAccounts.map((acc) => (
                            <span
                              key={acc.uid}
                              className={cn(
                                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]',
                                acc.isBanned
                                  ? 'border-accent-red/30 bg-accent-red/10 text-accent-red line-through'
                                  : 'border-light-border dark:border-dark-border bg-main-background text-light-primary dark:text-dark-primary'
                              )}
                            >
                              <span className='font-bold truncate max-w-[80px]'>{acc.nickname}</span>
                              <span className='font-mono text-[10px] text-light-secondary dark:text-dark-secondary'>
                                @{acc.account}
                              </span>
                            </span>
                          ))}
                        </div>
                        {item.sampleIps.length > 0 && (
                          <div className='mt-1 font-mono text-[10px] text-light-secondary dark:text-dark-secondary truncate'>
                            关联IP: {item.sampleIps.join(' · ')}
                          </div>
                        )}
                      </td>

                      <td className='p-3 whitespace-nowrap font-mono text-xs text-light-secondary dark:text-dark-secondary'>
                        {formatDateTime(item.latestAt)}
                      </td>

                      <td className='p-3 text-right whitespace-nowrap'>
                        {item.isBanned ? (
                          <button
                            type='button'
                            onClick={() => void handleUnban(item.ruleKey)}
                            className='rounded-full border border-emerald-500 px-3 py-1 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 transition'
                          >
                            {isZh ? '解封设备' : 'Unban Device'}
                          </button>
                        ) : (
                          <button
                            type='button'
                            onClick={() =>
                              setConfirmModal({
                                title: `确认锁死设备 ${shortDevKey(item.ruleKey)}？`,
                                description: `将直接封禁该硬件/设备指纹（即使切换任意 VPN/代理节点也无法再注册或发言），并同步封禁其名下全部 ${item.accountCount} 个跨 IP 小号及刷屏帖子，绝不误伤共享 Wi-Fi 上的其他同学！`,
                                btnLabel: '锁死设备 + 清小号清帖',
                                btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
                                action: () =>
                                  executeBanRequest({
                                    deviceRules: [item.ruleKey],
                                    reason: '同设备多代理节点切换刷号灌水',
                                    durationHours: null,
                                    banUsers: true,
                                    deletePosts: true
                                  })
                              })
                            }
                            className='rounded-full bg-accent-red px-3 py-1 text-xs font-bold text-white hover:opacity-90 transition'
                          >
                            {isZh ? '锁死设备 + 清号' : 'Ban Device'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2B. 网络 IP 聚集监控榜（自动识别共享校园网出口 vs 单设备集中刷号） */}
      <div className='flex flex-col gap-3 rounded-2xl border border-light-border dark:border-dark-border overflow-hidden'>
        <div className='flex flex-wrap items-center justify-between gap-2 bg-main-sidebar-background px-4 py-3 border-b border-light-border dark:border-dark-border'>
          <div className='flex items-center gap-2'>
            <HeroIcon iconName='GlobeAltIcon' className='h-4 w-4 text-[#1D9BF0]' />
            <h3 className='text-xs font-extrabold uppercase tracking-wider text-light-primary dark:text-dark-primary'>
              {isZh
                ? `网络出口 IP 聚集监控 (${ipClusters.length})`
                : `IP Network Clusters (${ipClusters.length})`}
            </h3>
          </div>
          <span className='text-[11px] text-light-secondary dark:text-dark-secondary'>
            {isZh
              ? '自动识别「多设备共享校园网/基站」并标注蓝标保护，避免一刀切误封正常同学'
              : 'Automatically distinguishes shared NAT networks from single-device bot farms'}
          </span>
        </div>

        <div className='overflow-x-auto'>
          <table className='w-full text-left text-sm min-w-[760px]'>
            <thead className='bg-main-sidebar-background/60 border-b border-light-border dark:border-dark-border text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              <tr>
                <th className='p-3'>{isZh ? '来源 IP 地址 / 属性' : 'Client IP'}</th>
                <th className='p-3'>{isZh ? '账号数 / 独立设备数' : 'Accounts / Devices'}</th>
                <th className='p-3'>{isZh ? '关联账号抽样预览（防误伤核验）' : 'Sample Accounts'}</th>
                <th className='p-3'>{isZh ? '最近活跃' : 'Last Active'}</th>
                <th className='p-3 text-right'>{isZh ? '智能处置' : 'Quick Actions'}</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-light-border dark:divide-dark-border'>
              {loading ? (
                <AdminTableRowsSkeleton cols={5} rows={5} />
              ) : ipClusters.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className='p-8 text-center text-xs text-light-secondary dark:text-dark-secondary'
                  >
                    {isZh ? '暂无外网 IP 聚集记录' : 'No IP cluster records yet'}
                  </td>
                </tr>
              ) : (
                ipClusters.map((item) => {
                  const devCount = item.distinctDeviceCount || 1;
                  const isSharedNat = Boolean(item.isSharedNetwork || devCount >= 2);
                  const isBotCluster = item.accountCount >= 3 && devCount === 1;
                  return (
                    <tr
                      key={item.ip}
                      className={cn(
                        'transition hover:bg-light-primary/5 dark:hover:bg-dark-primary/5',
                        isBotCluster && !item.isBanned && 'bg-accent-red/[0.04]'
                      )}
                    >
                      <td className='p-3 whitespace-nowrap'>
                        <div className='flex flex-col gap-1'>
                          <div className='flex items-center gap-1.5 flex-wrap'>
                            <span className='font-mono text-xs font-extrabold text-light-primary dark:text-dark-primary'>
                              {item.ip}
                            </span>
                            {isSharedNat ? (
                              <span
                                className='rounded-full bg-[#1D9BF0]/15 px-2 py-0.5 text-[10px] font-bold text-[#1D9BF0]'
                                title='检测到多台不同硬件设备共用此出口（如校园网/宿舍Wi-Fi/运营商NAT），默认智能封禁将自动保护无辜同学'
                              >
                                {isZh ? `共享网络(${devCount}台设备)` : `Shared(${devCount} devs)`}
                              </span>
                            ) : item.accountCount >= 2 ? (
                              <span className='rounded-full bg-accent-red/15 px-2 py-0.5 text-[10px] font-bold text-accent-red'>
                                {isZh ? '单设备多号嫌疑' : 'Single-Device Alts'}
                              </span>
                            ) : null}
                            {item.isBanned && (
                              <span
                                className={cn(
                                  'rounded-full px-2 py-0.5 text-[10px] font-bold',
                                  item.banMode === 'shared_protect'
                                    ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                    : 'bg-accent-red/15 text-accent-red'
                                )}
                              >
                                {item.banMode === 'shared_protect'
                                  ? '共享保护限新'
                                  : isZh
                                  ? '已严格封禁'
                                  : 'BANNED'}
                              </span>
                            )}
                            {adminCurrentIp === item.ip && (
                              <span className='rounded-full bg-accent-green/15 px-2 py-0.5 text-[10px] font-bold text-accent-green'>
                                {isZh ? '当前本机出口' : 'YOUR IP'}
                              </span>
                            )}
                          </div>
                          {item.matchedRule && item.matchedRule !== item.ip && (
                            <span className='font-mono text-[10px] text-accent-red'>
                              命中网段: {item.matchedRule}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className='p-3 whitespace-nowrap text-xs'>
                        <div className='flex items-center gap-1.5'>
                          <span
                            className={cn(
                              'rounded-full px-2.5 py-0.5 font-extrabold',
                              isBotCluster
                                ? 'bg-accent-red/15 text-accent-red'
                                : 'bg-light-secondary/10 text-light-primary dark:text-dark-primary'
                            )}
                          >
                            {item.accountCount} 号 / {devCount} 设备
                          </span>
                          {item.bannedAccountCount > 0 && (
                            <span className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                              (已封 {item.bannedAccountCount})
                            </span>
                          )}
                        </div>
                        <div className='mt-1 text-[11px] text-light-secondary dark:text-dark-secondary'>
                          发帖/评论 <span className='font-mono font-bold'>{item.postCount}</span> 条
                        </div>
                      </td>

                      <td className='p-3 max-w-[320px]'>
                        <div className='flex flex-wrap gap-1'>
                          {item.sampleAccounts.map((acc) => (
                            <span
                              key={acc.uid}
                              onClick={() => setIpInput(`@${acc.account}`)}
                              className={cn(
                                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] cursor-pointer hover:border-accent-red transition',
                                acc.isBanned
                                  ? 'border-accent-red/30 bg-accent-red/10 text-accent-red line-through'
                                  : 'border-light-border dark:border-dark-border bg-main-background text-light-primary dark:text-dark-primary'
                              )}
                              title={`点击填入 @${acc.account} 执行精准设备封禁（不误伤同IP其他同学）`}
                            >
                              <span className='font-bold truncate max-w-[80px]'>{acc.nickname}</span>
                              <span className='font-mono text-[10px] text-light-secondary dark:text-dark-secondary'>
                                @{acc.account}
                              </span>
                            </span>
                          ))}
                          {onInspectIpUsers && (
                            <button
                              type='button'
                              onClick={() => onInspectIpUsers(item.ip)}
                              className='rounded-full bg-[#1D9BF0]/12 px-2 py-0.5 text-[11px] font-bold text-[#1D9BF0] hover:bg-[#1D9BF0]/20 transition'
                            >
                              {isZh ? '查看全部账号 →' : 'Inspect all →'}
                            </button>
                          )}
                        </div>
                      </td>

                      <td className='p-3 whitespace-nowrap font-mono text-xs text-light-secondary dark:text-dark-secondary'>
                        {formatDateTime(item.latestAt)}
                      </td>

                      <td className='p-3 text-right whitespace-nowrap'>
                        <div className='flex items-center justify-end gap-1.5'>
                          {item.isBanned ? (
                            <button
                              type='button'
                              onClick={() => void handleUnban(item.matchedRule || item.ip)}
                              className='rounded-full border border-emerald-500 px-3 py-1 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 transition'
                            >
                              {isZh ? '解封 IP' : 'Unban IP'}
                            </button>
                          ) : (
                            <>
                              <button
                                type='button'
                                onClick={() =>
                                  setConfirmModal({
                                    title: isSharedNat
                                      ? `🛡️ 对共享出口 ${item.ip} 启用智能保护？`
                                      : `确认封禁 IP ${item.ip} 并清理刷屏？`,
                                    description: isSharedNat
                                      ? `检测到该 IP 下有 ${devCount} 台不同设备（疑似校园网/宿舍共享出口）。为防止误封无辜同学，建议点击左侧具体违规账号（@账号）精准锁死其设备；或仅对该共享出口开启 24h 新号防刷保护（已有正常老同学不受影响）。`
                                      : `该 IP 仅关联单一设备，将立即封禁 ${item.ip} 及其名下 ${item.accountCount} 个账号并清空刷屏帖子！`,
                                    btnLabel: isSharedNat ? '开启共享出口保护(24h)' : '确认封IP + 清号清帖',
                                    btnClass: isSharedNat
                                      ? 'bg-[#1D9BF0] hover:bg-[#1D9BF0]/90 text-white'
                                      : 'bg-accent-red hover:bg-accent-red/90 text-white',
                                    action: () =>
                                      executeBanRequest({
                                        ip: item.ip,
                                        reason: isSharedNat
                                          ? '共享校园网出口防批量新号保护'
                                          : '单设备批量注册 / 刷屏灌水',
                                        durationHours: isSharedNat ? 24 : null,
                                        banUsers: !isSharedNat,
                                        deletePosts: !isSharedNat,
                                        strictIpBan: false
                                      })
                                  })
                                }
                                className={cn(
                                  'rounded-full px-3 py-1 text-xs font-bold text-white hover:opacity-90 transition',
                                  isSharedNat ? 'bg-[#1D9BF0]' : 'bg-accent-red'
                                )}
                              >
                                {isSharedNat
                                  ? isZh
                                    ? '共享保护限新'
                                    : 'Smart Protect'
                                  : isZh
                                  ? '封IP + 清号清帖'
                                  : 'Ban IP & Purge'}
                              </button>

                              {item.ip.includes('.') && !isSharedNat && (
                                <button
                                  type='button'
                                  onClick={() => setIpInput(toSubnet24(item.ip))}
                                  className='rounded-full border border-light-border dark:border-dark-border px-2.5 py-1 text-[11px] font-mono font-bold text-light-secondary hover:border-accent-red hover:text-accent-red transition'
                                  title='填入 /24 C类网段到上方封禁框'
                                >
                                  /24段
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 3A. 生效中的设备与硬件指纹黑名单 */}
      <div className='flex flex-col gap-3 rounded-2xl border border-light-border dark:border-dark-border overflow-hidden'>
        <div className='flex items-center justify-between bg-main-sidebar-background px-4 py-3 border-b border-light-border dark:border-dark-border'>
          <div className='flex items-center gap-2'>
            <HeroIcon iconName='FingerPrintIcon' className='h-4 w-4 text-purple-500' />
            <h3 className='text-xs font-extrabold uppercase tracking-wider text-light-primary dark:text-dark-primary'>
              {isZh
                ? `生效中的设备 / 硬件指纹黑名单 (${bannedDevices.length})`
                : `Active Banned Device Fingerprints (${bannedDevices.length})`}
            </h3>
          </div>
          <span className='text-[11px] text-light-secondary dark:text-dark-secondary'>
            {isZh ? '穿透拦截多代理节点轮换与无痕模式换号' : 'Blocks banned devices across any proxy IP'}
          </span>
        </div>

        <div className='overflow-x-auto'>
          <table className='w-full text-left text-sm min-w-[680px]'>
            <thead className='bg-main-sidebar-background/60 border-b border-light-border dark:border-dark-border text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              <tr>
                <th className='p-3'>{isZh ? '设备 / 硬件指纹规则' : 'Fingerprint Rule'}</th>
                <th className='p-3'>{isZh ? '封禁原因' : 'Reason'}</th>
                <th className='p-3'>{isZh ? '命中账号数' : 'Matched Accounts'}</th>
                <th className='p-3'>{isZh ? '封禁时间 / 到期时间' : 'Created / Expires'}</th>
                <th className='p-3 text-right'>{isZh ? '操作' : 'Action'}</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-light-border dark:divide-dark-border'>
              {bannedDevices.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className='p-6 text-center text-xs text-light-secondary dark:text-dark-secondary'
                  >
                    {isZh ? '当前暂无封禁中的设备指纹规则' : 'No banned device rules currently active'}
                  </td>
                </tr>
              ) : (
                bannedDevices.map((d) => (
                  <tr
                    key={d.ruleKey}
                    className='hover:bg-light-primary/5 dark:hover:bg-dark-primary/5 transition'
                  >
                    <td className='p-3 font-mono text-xs font-extrabold text-purple-600 dark:text-purple-400 whitespace-nowrap'>
                      <span title={d.ruleKey}>{d.ruleKey}</span>
                    </td>
                    <td className='p-3 text-xs text-light-primary dark:text-dark-primary'>
                      {d.reason || '--'}
                    </td>
                    <td className='p-3 text-xs font-mono whitespace-nowrap'>
                      {d.matchedUserCount} 个账号
                    </td>
                    <td className='p-3 text-xs font-mono text-light-secondary dark:text-dark-secondary whitespace-nowrap'>
                      <div>封于: {formatDateTime(d.createdAt)}</div>
                      <div>
                        到期:{' '}
                        {d.expiresAt ? (
                          formatDateTime(d.expiresAt)
                        ) : (
                          <span className='font-bold text-accent-red'>永久封禁</span>
                        )}
                      </div>
                    </td>
                    <td className='p-3 text-right whitespace-nowrap'>
                      <button
                        type='button'
                        onClick={() => void handleUnban(d.ruleKey)}
                        className='rounded-full border border-emerald-500 px-3.5 py-1 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 transition'
                      >
                        {isZh ? '解除设备封禁' : 'Unban Device'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 3B. 当前生效中的封禁 IP 黑名单 */}
      <div className='flex flex-col gap-3 rounded-2xl border border-light-border dark:border-dark-border overflow-hidden'>
        <div className='flex items-center justify-between bg-main-sidebar-background px-4 py-3 border-b border-light-border dark:border-dark-border'>
          <div className='flex items-center gap-2'>
            <HeroIcon iconName='NoSymbolIcon' className='h-4 w-4 text-accent-red' />
            <h3 className='text-xs font-extrabold uppercase tracking-wider text-light-primary dark:text-dark-primary'>
              {isZh
                ? `生效中的 IP 封禁与共享保护规则 (${bannedIps.length})`
                : `Active Banned IP Rules (${bannedIps.length})`}
            </h3>
          </div>
        </div>

        <div className='overflow-x-auto'>
          <table className='w-full text-left text-sm min-w-[680px]'>
            <thead className='bg-main-sidebar-background/60 border-b border-light-border dark:border-dark-border text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              <tr>
                <th className='p-3'>{isZh ? 'IP / 网段与保护模式' : 'IP Rule & Mode'}</th>
                <th className='p-3'>{isZh ? '封禁原因' : 'Reason'}</th>
                <th className='p-3'>{isZh ? '命中账号数' : 'Matched Accounts'}</th>
                <th className='p-3'>{isZh ? '封禁时间 / 到期时间' : 'Created / Expires'}</th>
                <th className='p-3 text-right'>{isZh ? '操作' : 'Action'}</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-light-border dark:divide-dark-border'>
              {bannedIps.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className='p-6 text-center text-xs text-light-secondary dark:text-dark-secondary'
                  >
                    {isZh ? '当前暂无封禁中的 IP 规则' : 'No banned IPs currently active'}
                  </td>
                </tr>
              ) : (
                bannedIps.map((b) => (
                  <tr
                    key={b.ipRule}
                    className='hover:bg-light-primary/5 dark:hover:bg-dark-primary/5 transition'
                  >
                    <td className='p-3 whitespace-nowrap'>
                      <div className='flex items-center gap-1.5'>
                        <span className='font-mono text-xs font-extrabold text-accent-red'>
                          {b.ipRule}
                        </span>
                        <span
                          className={cn(
                            'rounded-full px-2 py-0.5 text-[10px] font-bold',
                            b.banMode === 'shared_protect'
                              ? 'bg-[#1D9BF0]/15 text-[#1D9BF0]'
                              : 'bg-accent-red/15 text-accent-red'
                          )}
                        >
                          {b.banMode === 'shared_protect' ? '共享网防误封' : '严格封锁'}
                        </span>
                      </div>
                    </td>
                    <td className='p-3 text-xs text-light-primary dark:text-dark-primary'>
                      {b.reason || '--'}
                    </td>
                    <td className='p-3 text-xs font-mono whitespace-nowrap'>
                      {b.matchedUserCount} 个账号
                    </td>
                    <td className='p-3 text-xs font-mono text-light-secondary dark:text-dark-secondary whitespace-nowrap'>
                      <div>封于: {formatDateTime(b.createdAt)}</div>
                      <div>
                        到期:{' '}
                        {b.expiresAt ? (
                          formatDateTime(b.expiresAt)
                        ) : (
                          <span className='font-bold text-accent-red'>永久封禁</span>
                        )}
                      </div>
                    </td>
                    <td className='p-3 text-right whitespace-nowrap'>
                      <button
                        type='button'
                        onClick={() => void handleUnban(b.ipRule)}
                        className='rounded-full border border-emerald-500 px-3.5 py-1 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 transition'
                      >
                        {isZh ? '解除 IP 限制' : 'Unban'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
