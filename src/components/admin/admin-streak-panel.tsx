// src/components/admin/admin-streak-panel.tsx
import { useState, useEffect, useCallback } from 'react';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';
import { UserAvatar } from '@components/user/user-avatar';
import { Modal } from '@components/modal/modal';
import { ActionModal } from '@components/modal/action-modal';
import { useI18n } from '@lib/i18n';

interface AdminStreakSettings {
  enabled: boolean;
  requirePhone: boolean;
  maxUsers: number;
  maxFriendsPerUser: number;
  proxyUrl: string;
}

interface AdminStreakBindingItem {
  uid: string;
  account: string;
  nickname: string;
  avatarUrl: string;
  phoneMasked: string | null;
  status: string;
  sessionStatus: string;
  hasCredentials: boolean;
  autoRunEnabled: boolean;
  scheduleTime: string;
  nextRun: string | null;
  selectedCount: number;
  totalContacts: number;
  running: boolean;
  lastRunAt: number | null;
  lastRunOk: number;
  lastRunFailed: number;
  lastError: string;
  createdAt: number;
  updatedAt: number;
}

interface AdminStreakData {
  workerOnline: boolean;
  workerError: string | null;
  settings: AdminStreakSettings;
  engine: {
    max_concurrent: number;
    browser_slots_available: number;
    rss_mb: number;
    active_fetching: number;
  } | null;
  ipInfo: {
    ok?: boolean;
    ip?: string;
    country?: string;
    region?: string;
    city?: string;
    isp?: string;
    using_proxy?: boolean;
  } | null;
  bindings: AdminStreakBindingItem[];
  logsTail: string[];
}

function formatTime(ts: number | null | undefined): string {
  if (!ts) return '--';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export function AdminStreakPanel(): JSX.Element {
  const { isZh } = useI18n();
  const [data, setData] = useState<AdminStreakData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showLogs, setShowLogs] = useState(false);

  // 可编辑表单状态
  const [enabled, setEnabled] = useState(true);
  const [requirePhone, setRequirePhone] = useState(true);
  const [maxUsers, setMaxUsers] = useState('50');
  const [maxFriends, setMaxFriends] = useState('10');
  const [proxyUrl, setProxyUrl] = useState('');

  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    description: string;
    btnLabel: string;
    btnClass?: string;
    action: () => Promise<void>;
  } | null>(null);

  const fetchOverview = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/admin/streak', {
        headers: { Accept: 'application/json' },
        credentials: 'include'
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setData(json);
        if (!silent && json.settings) {
          setEnabled(Boolean(json.settings.enabled));
          setRequirePhone(Boolean(json.settings.requirePhone));
          setMaxUsers(String(json.settings.maxUsers ?? 50));
          setMaxFriends(String(json.settings.maxFriendsPerUser ?? 10));
          setProxyUrl(String(json.settings.proxyUrl ?? ''));
        }
      } else if (!silent) {
        toast.error(json.error || '加载续火花面板失败');
      }
    } catch {
      if (!silent) toast.error('网络异常，加载失败');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchOverview(false);
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void fetchOverview(true);
      }
    }, 10000);
    return () => clearInterval(timer);
  }, [fetchOverview]);

  const handleSaveSettings = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/streak', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          enabled,
          requirePhone,
          maxUsers: Math.max(1, Math.min(500, parseInt(maxUsers, 10) || 50)),
          maxFriendsPerUser: Math.max(1, Math.min(30, parseInt(maxFriends, 10) || 10)),
          proxyUrl: proxyUrl.trim()
        })
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || '保存配置失败');
      }
      toast.success(json.message || '策略已保存');
      await fetchOverview(true);
    } catch (err: any) {
      toast.error(err?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const executeUserAction = async (uid: string, action: 'disable' | 'enable' | 'unbind') => {
    try {
      const res = await fetch('/api/admin/streak/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ uid, action })
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || '操作失败');
      }
      toast.success(json.message || '操作成功');
      setConfirmModal(null);
      await fetchOverview(true);
    } catch (err: any) {
      toast.error(err?.message || '操作失败');
    }
  };

  const activeBindingsCount = (data?.bindings || []).filter((b) => b.status === 'active').length;
  const loggedInCount = (data?.bindings || []).filter(
    (b) => b.hasCredentials && b.sessionStatus === 'ok'
  ).length;

  return (
    <div className='flex flex-col gap-5 p-4'>
      {confirmModal && (
        <Modal
          modalClassName='max-w-xs bg-main-background w-full p-8 rounded-2xl'
          open={!!confirmModal}
          closeModal={() => setConfirmModal(null)}
        >
          <ActionModal
            title={confirmModal.title}
            description={confirmModal.description}
            mainBtnClassName={confirmModal.btnClass || 'bg-accent-red'}
            mainBtnLabel={confirmModal.btnLabel}
            secondaryBtnLabel='取消'
            focusOnMainBtn
            action={confirmModal.action}
            closeModal={() => setConfirmModal(null)}
          />
        </Modal>
      )}

      {/* 1. 顶部实时运行状态卡 */}
      <div className='grid grid-cols-2 lg:grid-cols-4 gap-3'>
        <div className='rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background p-3.5'>
          <div className='text-[11px] font-bold text-light-secondary dark:text-dark-secondary'>
            {isZh ? '续火花引擎状态' : 'Worker Status'}
          </div>
          <div className='mt-1.5 flex items-center gap-2'>
            <span
              className={cn(
                'h-2.5 w-2.5 rounded-full',
                data?.workerOnline ? 'bg-accent-green animate-pulse' : 'bg-accent-red'
              )}
            />
            <span className='text-base font-extrabold text-light-primary dark:text-dark-primary'>
              {loading ? '检测中...' : data?.workerOnline ? '运行正常' : '引擎离线'}
            </span>
          </div>
          <div className='mt-1 text-[11px] font-mono text-light-secondary dark:text-dark-secondary'>
            {data?.engine
              ? `内存 ${data.engine.rss_mb} MB · 槽位 ${data.engine.browser_slots_available}/${data.engine.max_concurrent}`
              : data?.workerError || '--'}
          </div>
        </div>

        <div className='rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background p-3.5'>
          <div className='text-[11px] font-bold text-light-secondary dark:text-dark-secondary'>
            {isZh ? '开通名额占用' : 'Active Slots'}
          </div>
          <div className='mt-1.5 text-xl font-extrabold font-mono text-light-primary dark:text-dark-primary'>
            {activeBindingsCount} / {data?.settings?.maxUsers ?? maxUsers}
          </div>
          <div className='mt-1 text-[11px] text-light-secondary dark:text-dark-secondary'>
            其中登录态有效：{loggedInCount} 人
          </div>
        </div>

        <div className='rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background p-3.5'>
          <div className='text-[11px] font-bold text-light-secondary dark:text-dark-secondary'>
            {isZh ? '当前出口网络 IP' : 'Outbound IP'}
          </div>
          <div className='mt-1.5 text-sm font-extrabold font-mono text-light-primary dark:text-dark-primary truncate'>
            {data?.ipInfo?.ip || '--'}
          </div>
          <div className='mt-1 text-[11px] text-light-secondary dark:text-dark-secondary truncate'>
            {data?.ipInfo?.ok
              ? `${data.ipInfo.country || ''} ${data.ipInfo.region || ''} ${data.ipInfo.city || ''} ${
                  data.ipInfo.using_proxy ? '(代理)' : '(直连)'
                }`
              : '等待引擎返回'}
          </div>
        </div>

        <div className='rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background p-3.5'>
          <div className='text-[11px] font-bold text-light-secondary dark:text-dark-secondary'>
            {isZh ? '单人好友配额' : 'Friends Limit'}
          </div>
          <div className='mt-1.5 text-xl font-extrabold font-mono text-light-primary dark:text-dark-primary'>
            {data?.settings?.maxFriendsPerUser ?? maxFriends} 位/人
          </div>
          <div className='mt-1 text-[11px] text-light-secondary dark:text-dark-secondary'>
            {data?.settings?.requirePhone ? '已强制要求绑定手机号' : '未开启手机门槛'}
          </div>
        </div>
      </div>

      {/* 2. 全局策略与可选代理配置 */}
      <div className='rounded-2xl border border-light-border dark:border-dark-border bg-main-background p-4 sm:p-5 space-y-4'>
        <div className='flex items-center justify-between gap-2 border-b border-light-border dark:border-dark-border pb-3'>
          <div className='flex items-center gap-2'>
            <HeroIcon iconName='FireIcon' className='h-5 w-5 text-light-primary dark:text-dark-primary' />
            <h3 className='text-base font-extrabold text-light-primary dark:text-dark-primary'>
              全站自动续火花策略配置
            </h3>
          </div>
          <button
            type='button'
            onClick={() => void fetchOverview(false)}
            className='inline-flex items-center gap-1 rounded-full border border-light-border dark:border-dark-border px-3 py-1 text-xs font-bold hover:bg-main-sidebar-background transition'
          >
            <HeroIcon iconName='ArrowPathIcon' className='h-3.5 w-3.5' />
            <span>刷新</span>
          </button>
        </div>

        <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
          <label className='flex items-center justify-between gap-3 rounded-xl border border-light-border dark:border-dark-border bg-main-sidebar-background px-3.5 py-3 cursor-pointer'>
            <div>
              <div className='text-sm font-bold text-light-primary dark:text-dark-primary'>
                启用全站自动续火花服务（紧急总开关）
              </div>
              <div className='text-xs text-light-secondary dark:text-dark-secondary'>
                关闭后全站定时任务立即暂停，普通用户无法扫码或触发发送
              </div>
            </div>
            <input
              type='checkbox'
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className='h-5 w-5 shrink-0 accent-[#09090B] dark:accent-white cursor-pointer'
            />
          </label>

          <label className='flex items-center justify-between gap-3 rounded-xl border border-light-border dark:border-dark-border bg-main-sidebar-background px-3.5 py-3 cursor-pointer'>
            <div>
              <div className='text-sm font-bold text-light-primary dark:text-dark-primary'>
                强制要求先绑定手机号
              </div>
              <div className='text-xs text-light-secondary dark:text-dark-secondary'>
                防止批量小号占用云端无头浏览器并发资源（推荐开启）
              </div>
            </div>
            <input
              type='checkbox'
              checked={requirePhone}
              onChange={(e) => setRequirePhone(e.target.checked)}
              className='h-5 w-5 shrink-0 accent-[#09090B] dark:accent-white cursor-pointer'
            />
          </label>

          <div className='flex flex-col gap-1.5'>
            <label className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              全站最大开通席位数（1 ~ 500）
            </label>
            <input
              type='number'
              min={1}
              max={500}
              value={maxUsers}
              onChange={(e) => setMaxUsers(e.target.value)}
              className='rounded-xl border border-light-border dark:border-dark-border bg-main-sidebar-background px-3.5 py-2 text-sm font-mono font-bold outline-none focus:border-main-accent'
            />
          </div>

          <div className='flex flex-col gap-1.5'>
            <label className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
              每位用户最多勾选好友数（1 ~ 30，默认 10）
            </label>
            <input
              type='number'
              min={1}
              max={30}
              value={maxFriends}
              onChange={(e) => setMaxFriends(e.target.value)}
              className='rounded-xl border border-light-border dark:border-dark-border bg-main-sidebar-background px-3.5 py-2 text-sm font-mono font-bold outline-none focus:border-main-accent'
            />
          </div>
        </div>

        <div className='flex flex-col gap-1.5'>
          <label className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
            可选国内出口代理（留空则直接由台湾服务器出站；如频繁触发抖音异地风控可填 http:// 或 socks5:// 代理）
          </label>
          <input
            type='text'
            placeholder='例如 http://user:pass@cn-proxy.example.com:8080 或留空直连'
            value={proxyUrl}
            onChange={(e) => setProxyUrl(e.target.value)}
            className='rounded-xl border border-light-border dark:border-dark-border bg-main-sidebar-background px-3.5 py-2 text-sm font-mono outline-none focus:border-main-accent'
          />
        </div>

        <div className='flex justify-end'>
          <button
            type='button'
            disabled={saving}
            onClick={() => void handleSaveSettings()}
            className='rounded-full bg-[#09090B] text-white hover:bg-neutral-800 dark:bg-white dark:text-[#09090B] dark:hover:bg-neutral-200 px-5 py-2 text-xs font-semibold transition disabled:opacity-50'
          >
            {saving ? '保存并同步中...' : '保存全局策略'}
          </button>
        </div>
      </div>

      {/* 3. 已开通用户台账（严格隐私隔离：管理员仅见运行摘要，不可见好友名与私信） */}
      <div className='rounded-2xl border border-light-border dark:border-dark-border overflow-hidden'>
        <div className='bg-main-sidebar-background px-4 py-3 border-b border-light-border dark:border-dark-border flex items-center justify-between'>
          <div>
            <h3 className='text-sm font-extrabold text-light-primary dark:text-dark-primary'>
              已开通用户列表（共 {data?.bindings?.length || 0} 人）
            </h3>
            <p className='text-[11px] text-light-secondary dark:text-dark-secondary'>
              隐私保护：管理员仅可见运行状态与发送计数，绝不可见用户的抖音好友名单或聊天文案
            </p>
          </div>
        </div>

        <div className='overflow-x-auto'>
          <table className='w-full text-left text-xs'>
            <thead className='bg-main-sidebar-background/60 border-b border-light-border dark:border-dark-border font-bold text-light-secondary dark:text-dark-secondary whitespace-nowrap'>
              <tr>
                <th className='px-3 py-2.5'>论坛账号</th>
                <th className='px-3 py-2.5'>抖音登录态</th>
                <th className='px-3 py-2.5'>好友数 / 定时</th>
                <th className='px-3 py-2.5'>最近执行</th>
                <th className='px-3 py-2.5 text-right'>管控操作</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-light-border dark:divide-dark-border'>
              {!data?.bindings || data.bindings.length === 0 ? (
                <tr>
                  <td colSpan={5} className='p-8 text-center text-light-secondary dark:text-dark-secondary'>
                    暂无用户开通自动续火花
                  </td>
                </tr>
              ) : (
                data.bindings.map((b) => (
                  <tr key={b.uid} className='hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'>
                    <td className='px-3 py-2.5'>
                      <div className='flex items-center gap-2'>
                        <UserAvatar src={b.avatarUrl} alt={b.nickname} username={b.account} size={30} />
                        <div className='min-w-0'>
                          <div className='font-bold text-light-primary dark:text-dark-primary truncate max-w-[140px]'>
                            {b.nickname || b.account}
                          </div>
                          <div className='text-[11px] font-mono text-light-secondary dark:text-dark-secondary'>
                            @{b.account} · {b.phoneMasked || '未绑手机'}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className='px-3 py-2.5 whitespace-nowrap'>
                      <div className='flex flex-col gap-1 items-start'>
                        {b.status === 'disabled_by_admin' ? (
                          <span className='rounded-full bg-accent-red/20 px-2 py-0.5 font-bold text-accent-red'>
                            管理员已停用
                          </span>
                        ) : !b.hasCredentials ? (
                          <span className='rounded-full bg-zinc-500/20 px-2 py-0.5 font-bold text-light-secondary'>
                            待扫码绑定
                          </span>
                        ) : b.sessionStatus === 'ok' ? (
                          <span className='rounded-full bg-accent-green/20 px-2 py-0.5 font-bold text-accent-green'>
                            登录态正常
                          </span>
                        ) : b.sessionStatus === 'expired' ? (
                          <span className='rounded-full border border-neutral-400/60 px-2 py-0.5 font-semibold text-neutral-700 dark:text-neutral-300'>
                            已过期待续签
                          </span>
                        ) : (
                          <span className='rounded-full bg-main-accent/20 px-2 py-0.5 font-bold text-main-accent'>
                            {b.sessionStatus || '已绑定'}
                          </span>
                        )}
                        {b.running && (
                          <span className='text-[10px] font-semibold text-[#09090B] dark:text-white animate-pulse'>
                            ● 正在执行中
                          </span>
                        )}
                      </div>
                    </td>
                    <td className='px-3 py-2.5 font-mono whitespace-nowrap'>
                      <div className='font-bold text-light-primary dark:text-dark-primary'>
                        已选 {b.selectedCount} / 共 {b.totalContacts} 人
                      </div>
                      <div className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                        每天 {b.scheduleTime} · {b.autoRunEnabled ? '自动开启' : '已暂停'}
                      </div>
                    </td>
                    <td className='px-3 py-2.5 whitespace-nowrap'>
                      <div className='font-mono text-light-primary dark:text-dark-primary'>
                        {formatTime(b.lastRunAt)}
                      </div>
                      <div className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                        成功 {b.lastRunOk} · 失败 {b.lastRunFailed}
                      </div>
                    </td>
                    <td className='px-3 py-2.5 text-right whitespace-nowrap'>
                      <div className='inline-flex items-center gap-1.5'>
                        {b.status === 'disabled_by_admin' ? (
                          <button
                            type='button'
                            onClick={() => void executeUserAction(b.uid, 'enable')}
                            className='rounded-full border border-emerald-500 px-2.5 py-1 text-[11px] font-bold text-emerald-600 hover:bg-emerald-500 hover:text-white transition'
                          >
                            恢复
                          </button>
                        ) : (
                          <button
                            type='button'
                            onClick={() => void executeUserAction(b.uid, 'disable')}
                            className='rounded-full border border-neutral-300 dark:border-neutral-700 px-2.5 py-1 text-[11px] font-semibold text-neutral-700 dark:text-neutral-300 hover:bg-[#09090B] hover:text-white dark:hover:bg-white dark:hover:text-[#09090B] transition'
                          >
                            停用
                          </button>
                        )}
                        <button
                          type='button'
                          onClick={() =>
                            setConfirmModal({
                              title: `强制解绑 @${b.account}？`,
                              description:
                                '将立即销毁该用户的抖音加密凭证与好友列表并释放名额，不可恢复。',
                              btnLabel: '确认强制解绑',
                              btnClass: 'bg-accent-red text-white',
                              action: () => executeUserAction(b.uid, 'unbind')
                            })
                          }
                          className='rounded-full border border-accent-red/60 px-2.5 py-1 text-[11px] font-bold text-accent-red hover:bg-accent-red hover:text-white transition'
                        >
                          清凭证
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 4. 引擎实时运行日志（折叠） */}
      <div className='rounded-2xl border border-light-border dark:border-dark-border overflow-hidden'>
        <button
          type='button'
          onClick={() => setShowLogs((v) => !v)}
          className='w-full flex items-center justify-between px-4 py-3 bg-main-sidebar-background text-xs font-bold text-light-primary dark:text-dark-primary'
        >
          <span>查看引擎最近运行日志（{data?.logsTail?.length || 0} 条）</span>
          <HeroIcon iconName={showLogs ? 'ChevronUpIcon' : 'ChevronDownIcon'} className='h-4 w-4' />
        </button>
        {showLogs && (
          <pre className='max-h-72 overflow-auto bg-[#0B0F14] p-3.5 text-[11px] leading-relaxed font-mono text-zinc-300 whitespace-pre-wrap break-all'>
            {(data?.logsTail || []).length > 0 ? data!.logsTail.join('\n') : '暂无日志'}
          </pre>
        )}
      </div>
    </div>
  );
}
