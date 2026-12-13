// src/components/admin/admin-sub-audit-panel.tsx
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';
import { UserAvatar } from '@components/user/user-avatar';
import { AdminTableRowsSkeleton } from '@components/ui/skeleton';
import { useI18n } from '@lib/i18n';

interface SubAuditLogRow {
  id: number;
  operatorUid: string;
  operatorAccount: string;
  operatorNickname: string;
  operatorAvatar: string;
  operatorIsSubAdmin: boolean;
  actionType:
    | 'LOCK_SELF'
    | 'UNLOCK_SELF'
    | 'SET_TRAFFIC'
    | 'SET_USER_WEIGHT'
    | 'MUTE_AUTHOR'
    | 'UNMUTE_AUTHOR'
    | 'GRANT_SUB_ADMIN'
    | 'REVOKE_SUB_ADMIN';
  actionLabel: string;
  targetTweetId: string | null;
  targetTweetSnippet: string;
  targetAuthorUid: string | null;
  targetAuthorAccount: string | null;
  targetAuthorNickname: string | null;
  isAnonymousPost: boolean;
  detailText: string;
  createdAt: number;
  liveTweetExists: boolean;
  liveVisibility: string | null;
  liveVisibilityLocked: boolean;
  liveTrafficMultiplier: number | null;
  liveAuthorMuted: boolean;
}

interface AdminSubAuditPanelProps {
  onStatsRefresh?: () => void;
}

function formatBeijingTime(ts: number): string {
  if (!ts) return '--';
  const d = new Date(ts + 8 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(
    d.getUTCHours()
  )}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export function AdminSubAuditPanel({ onStatsRefresh }: AdminSubAuditPanelProps): JSX.Element {
  const { isZh } = useI18n();
  const [logs, setLogs] = useState<SubAuditLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [last24hCount, setLast24hCount] = useState(0);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const fetchLogs = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const params = new URLSearchParams();
        if (query.trim()) params.set('query', query.trim());
        params.set('limit', '80');
        const res = await fetch(`/api/admin/sub-admin-logs?${params.toString()}`, {
          credentials: 'include',
          cache: 'no-store'
        });
        const data = await res.json();
        if (res.ok && data.success) {
          setLogs(Array.isArray(data.logs) ? data.logs : []);
          setTotal(Number(data.total) || 0);
          setLast24hCount(Number(data.last24hCount) || 0);
        }
      } catch {
        if (!silent) toast.error('加载子管理员操作推送失败');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [query]
  );

  useEffect(() => {
    void fetchLogs(false);
  }, [fetchLogs]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void fetchLogs(true);
      }
    }, 6000);
    return () => clearInterval(timer);
  }, [fetchLogs]);

  const handleRestorePublic = async (row: SubAuditLogRow) => {
    if (!row.targetTweetId) return;
    const key = `unlock_${row.id}`;
    setBusyKey(key);
    try {
      const res = await fetch(`/api/posts/${encodeURIComponent(row.targetTweetId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ visibility: 'public', lockVisibility: false })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || '恢复公开失败');
      toast.success('总管理已解除仅自己可见锁定，恢复公开');
      await fetchLogs(true);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleResetTraffic = async (row: SubAuditLogRow) => {
    if (!row.targetTweetId) return;
    const key = `traffic_${row.id}`;
    setBusyKey(key);
    try {
      const res = await fetch(`/api/admin/posts/${encodeURIComponent(row.targetTweetId)}/traffic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ trafficMultiplier: 1.0 })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || '重置权重失败');
      toast.success('已将该帖子推流权重恢复为 1.0x');
      await fetchLogs(true);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleUnmuteTargetAuthor = async (row: SubAuditLogRow) => {
    if (!row.targetAuthorUid) return;
    const key = `unmute_${row.id}`;
    setBusyKey(key);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(row.targetAuthorUid)}/mute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ isMuted: false })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || '解除禁言失败');
      toast.success(`已解除 @${row.targetAuthorAccount || row.targetAuthorUid} 的禁言`);
      await fetchLogs(true);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeSubAdmin = async (row: SubAuditLogRow) => {
    const key = `revoke_${row.id}`;
    setBusyKey(key);
    try {
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(row.operatorUid)}/sub-admin`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ isSubAdmin: false })
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || '撤销子管理失败');
      toast.success(`已撤销 @${row.operatorAccount} 的子管理员权限`);
      await fetchLogs(true);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    } finally {
      setBusyKey(null);
    }
  };

  const renderActionBadge = (type: SubAuditLogRow['actionType'], label: string) => {
    switch (type) {
      case 'LOCK_SELF':
        return (
          <span className='inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-extrabold text-amber-600 dark:text-amber-400'>
            <span>🔒 {label}</span>
          </span>
        );
      case 'UNLOCK_SELF':
        return (
          <span className='inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-extrabold text-emerald-600 dark:text-emerald-400'>
            <span>🔓 {label}</span>
          </span>
        );
      case 'SET_TRAFFIC':
      case 'SET_USER_WEIGHT':
        return (
          <span className='inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-xs font-extrabold text-sky-600 dark:text-sky-400'>
            <span>🎛️ {label}</span>
          </span>
        );
      case 'MUTE_AUTHOR':
        return (
          <span className='inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2.5 py-0.5 text-xs font-extrabold text-rose-600 dark:text-rose-400'>
            <span>🚫 {label}</span>
          </span>
        );
      case 'UNMUTE_AUTHOR':
        return (
          <span className='inline-flex items-center gap-1 rounded-full bg-teal-500/15 px-2.5 py-0.5 text-xs font-extrabold text-teal-600 dark:text-teal-400'>
            <span>✔️ {label}</span>
          </span>
        );
      default:
        return (
          <span className='inline-flex items-center gap-1 rounded-full bg-indigo-500/15 px-2.5 py-0.5 text-xs font-extrabold text-indigo-600 dark:text-indigo-400'>
            <span>🛡️ {label}</span>
          </span>
        );
    }
  };

  return (
    <div className='flex flex-col gap-4 p-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='relative flex-1 min-w-[240px] max-w-md'>
          <HeroIcon
            iconName='MagnifyingGlassIcon'
            className='h-4 w-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-light-secondary dark:text-dark-secondary'
          />
          <input
            type='text'
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              isZh
                ? '按子管理员 / 目标作者 / 帖子 ID / 动作检索...'
                : 'Search sub-admin, target author, or post ID...'
            }
            className='w-full pl-9 pr-4 py-2 rounded-full bg-main-sidebar-background border border-light-border dark:border-dark-border text-sm outline-none focus:border-main-accent transition'
          />
        </div>

        <div className='flex items-center gap-2 text-xs'>
          <span className='rounded-full bg-indigo-500/15 px-3 py-1 font-bold text-indigo-600 dark:text-indigo-400'>
            {isZh ? `近 24 小时推送 ${last24hCount} 条` : `24h: ${last24hCount}`}
          </span>
          <span className='rounded-full bg-main-sidebar-background border border-light-border dark:border-dark-border px-3 py-1 font-semibold text-light-secondary dark:text-dark-secondary'>
            {isZh ? `累计记录 ${total} 条（实时同步至通知中心）` : `Total: ${total}`}
          </span>
          <button
            type='button'
            onClick={() => void fetchLogs(false)}
            className='inline-flex items-center gap-1 rounded-full border border-light-border dark:border-dark-border px-3 py-1 font-bold text-light-primary dark:text-dark-primary hover:bg-main-sidebar-background transition'
          >
            <HeroIcon iconName='ArrowPathIcon' className='h-3.5 w-3.5' />
            <span>{isZh ? '刷新' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      <div className='overflow-x-auto rounded-2xl border border-light-border dark:border-dark-border'>
        <table className='w-full text-left text-sm'>
          <thead className='bg-main-sidebar-background border-b border-light-border dark:border-dark-border text-xs font-bold text-light-secondary dark:text-dark-secondary whitespace-nowrap'>
            <tr>
              <th className='px-3 py-2.5'>{isZh ? '执行人 / 时间' : 'Operator / Time'}</th>
              <th className='px-3 py-2.5'>{isZh ? '执行操作与推送详情' : 'Action & Detail'}</th>
              <th className='px-3 py-2.5'>{isZh ? '目标作者与原帖摘要' : 'Target & Post'}</th>
              <th className='px-3 py-2.5 text-right'>{isZh ? '总管理复核 / 一键撤销' : 'Review / Undo'}</th>
            </tr>
          </thead>
          <tbody className='divide-y divide-light-border dark:divide-dark-border'>
            {loading ? (
              <AdminTableRowsSkeleton cols={4} rows={5} />
            ) : logs.length === 0 ? (
              <tr>
                <td
                  colSpan={4}
                  className='p-10 text-center text-light-secondary dark:text-dark-secondary'
                >
                  {isZh
                    ? '暂无子管理员操作记录。子管理员执行「设为仅自己可见、设置推流权重、禁言作者」时将第一时间推送至此并同步至您的通知栏。'
                    : 'No sub-admin actions recorded yet.'}
                </td>
              </tr>
            ) : (
              logs.map((row) => (
                <tr
                  key={row.id}
                  className='hover:bg-light-primary/5 dark:hover:bg-dark-primary/5 transition'
                >
                  {/* 1. 操作人 */}
                  <td className='px-3 py-3 align-top whitespace-nowrap'>
                    <div className='flex items-center gap-2'>
                      <UserAvatar
                        src={row.operatorAvatar}
                        alt={row.operatorNickname}
                        username={row.operatorAccount}
                        size={32}
                      />
                      <div className='flex flex-col'>
                        <div className='flex items-center gap-1 font-bold text-light-primary dark:text-dark-primary'>
                          <Link href={`/user/${row.operatorAccount}`}>
                            <a className='hover:underline max-w-[110px] truncate'>
                              {row.operatorNickname}
                            </a>
                          </Link>
                          {row.operatorIsSubAdmin && (
                            <span className='rounded-full bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-extrabold text-indigo-600 dark:text-indigo-400'>
                              子管理
                            </span>
                          )}
                        </div>
                        <span className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                          @{row.operatorAccount}
                        </span>
                        <span className='font-mono text-[10px] text-light-secondary/80 dark:text-dark-secondary/80'>
                          {formatBeijingTime(row.createdAt)}
                        </span>
                      </div>
                    </div>
                  </td>

                  {/* 2. 操作详情 */}
                  <td className='px-3 py-3 align-top max-w-[260px]'>
                    <div className='flex flex-col gap-1'>
                      <div>{renderActionBadge(row.actionType, row.actionLabel)}</div>
                      {row.detailText && (
                        <p className='text-xs text-light-secondary dark:text-dark-secondary break-words'>
                          {row.detailText}
                        </p>
                      )}
                    </div>
                  </td>

                  {/* 3. 目标作者与原帖 */}
                  <td className='px-3 py-3 align-top max-w-[290px]'>
                    <div className='flex flex-col gap-1 text-xs'>
                      {row.targetAuthorUid && (
                        <div className='flex flex-wrap items-center gap-1'>
                          <span className='text-light-secondary dark:text-dark-secondary'>作者：</span>
                          <Link href={`/user/${row.targetAuthorAccount || row.targetAuthorUid}`}>
                            <a className='font-bold text-light-primary dark:text-dark-primary hover:underline'>
                              {row.targetAuthorNickname || row.targetAuthorAccount} (@
                              {row.targetAuthorAccount || row.targetAuthorUid})
                            </a>
                          </Link>
                          {row.isAnonymousPost && (
                            <span className='rounded bg-zinc-500/15 px-1.5 py-0.5 text-[10px] font-bold text-zinc-600 dark:text-zinc-300'>
                              匿名帖透视
                            </span>
                          )}
                          {row.liveAuthorMuted && (
                            <span className='rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400'>
                              当前禁言中
                            </span>
                          )}
                        </div>
                      )}
                      {row.targetTweetId && (
                        <div className='rounded-xl bg-main-sidebar-background px-2.5 py-1.5 border border-light-border/70 dark:border-dark-border/70'>
                          <div className='flex items-center justify-between gap-2 text-[10px] font-mono text-light-secondary dark:text-dark-secondary mb-0.5'>
                            <span>ID: {row.targetTweetId.slice(0, 18)}</span>
                            {row.liveTweetExists ? (
                              <span>
                                {row.liveVisibility === 'self' && row.liveVisibilityLocked
                                  ? '🔒 已锁仅自己'
                                  : `可见:${row.liveVisibility || 'public'}`}{' '}
                                · {row.liveTrafficMultiplier ?? 1}x
                              </span>
                            ) : (
                              <span className='text-accent-red'>原帖已删</span>
                            )}
                          </div>
                          <p className='text-xs text-light-primary dark:text-dark-primary line-clamp-2 break-words'>
                            {row.targetTweetSnippet || '（图片/视频动态）'}
                          </p>
                        </div>
                      )}
                    </div>
                  </td>

                  {/* 4. 总管理快捷复核/撤销 */}
                  <td className='px-3 py-3 align-top text-right whitespace-nowrap'>
                    <div className='flex flex-wrap items-center justify-end gap-1.5 max-w-[190px] ml-auto'>
                      {row.targetTweetId && row.liveTweetExists && (
                        <Link href={`/tweet/${row.targetTweetId}`}>
                          <a className='inline-flex items-center gap-1 rounded-full border border-light-border dark:border-dark-border px-2.5 py-1 text-[11px] font-bold text-light-primary dark:text-dark-primary hover:border-main-accent hover:text-main-accent transition'>
                            <span>查看原帖</span>
                          </a>
                        </Link>
                      )}

                      {row.liveTweetExists &&
                        row.liveVisibility === 'self' &&
                        row.liveVisibilityLocked && (
                          <button
                            type='button'
                            disabled={busyKey === `unlock_${row.id}`}
                            onClick={() => void handleRestorePublic(row)}
                            className='inline-flex items-center gap-1 rounded-full border border-emerald-500/70 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-600 hover:text-white transition disabled:opacity-50'
                          >
                            <span>恢复公开</span>
                          </button>
                        )}

                      {row.liveTweetExists &&
                        row.liveTrafficMultiplier != null &&
                        row.liveTrafficMultiplier !== 1 && (
                          <button
                            type='button'
                            disabled={busyKey === `traffic_${row.id}`}
                            onClick={() => void handleResetTraffic(row)}
                            className='inline-flex items-center gap-1 rounded-full border border-sky-500/70 bg-sky-500/10 px-2.5 py-1 text-[11px] font-bold text-sky-600 dark:text-sky-400 hover:bg-sky-600 hover:text-white transition disabled:opacity-50'
                          >
                            <span>重置1.0x</span>
                          </button>
                        )}

                      {row.targetAuthorUid && row.liveAuthorMuted && (
                        <button
                          type='button'
                          disabled={busyKey === `unmute_${row.id}`}
                          onClick={() => void handleUnmuteTargetAuthor(row)}
                          className='inline-flex items-center gap-1 rounded-full border border-amber-500/70 bg-amber-500/10 px-2.5 py-1 text-[11px] font-bold text-amber-600 dark:text-amber-400 hover:bg-amber-600 hover:text-white transition disabled:opacity-50'
                        >
                          <span>解除禁言</span>
                        </button>
                      )}

                      {row.operatorIsSubAdmin && (
                        <button
                          type='button'
                          disabled={busyKey === `revoke_${row.id}`}
                          onClick={() => void handleRevokeSubAdmin(row)}
                          className='inline-flex items-center gap-1 rounded-full border border-rose-500/60 px-2.5 py-1 text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-600 hover:text-white transition disabled:opacity-50'
                        >
                          <span>撤其权限</span>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
