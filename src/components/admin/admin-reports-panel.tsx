// src/components/admin/admin-reports-panel.tsx
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';
import { AdminReportListSkeleton } from '@components/ui/skeleton';
import { UserAvatar } from '@components/user/user-avatar';
import { formatDate } from '@lib/date';
import type { AdminReportItemDTO } from '@server/dao/reportDao';

interface AdminReportsPanelProps {
  onStatsRefresh?: () => void;
}

type ReportFilterKey = 'all' | 'pending_human' | 'ai_actioned' | 'dismissed' | 'human_resolved';

interface ReportCounts {
  pendingHumanCount: number;
  aiActionedCount: number;
  dismissedCount: number;
  humanResolvedCount: number;
  totalCount: number;
}

export function AdminReportsPanel({ onStatsRefresh }: AdminReportsPanelProps): JSX.Element {
  const [filter, setFilter] = useState<ReportFilterKey>('all');
  const [query, setQuery] = useState('');
  const [reports, setReports] = useState<AdminReportItemDTO[]>([]);
  const [counts, setCounts] = useState<ReportCounts>({
    pendingHumanCount: 0,
    aiActionedCount: 0,
    dismissedCount: 0,
    humanResolvedCount: 0,
    totalCount: 0
  });
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<string | null>(null);

  const loadReports = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const params = new URLSearchParams();
        params.set('filter', filter);
        if (query.trim()) params.set('q', query.trim());
        params.set('_t', String(Date.now()));

        const res = await fetch(`/api/admin/reports?${params.toString()}`, {
          credentials: 'include',
          cache: 'no-store'
        });
        const data = await res.json();
        if (res.ok && data.success) {
          setReports(Array.isArray(data.reports) ? data.reports : []);
          if (data.counts) {
            setCounts(data.counts);
          }
        }
      } catch {
        if (!silent) toast.error('加载举报审核列表失败');
      } finally {
        setLoading(false);
      }
    },
    [filter, query]
  );

  useEffect(() => {
    void loadReports(false);
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void loadReports(true);
      }
    }, 8000);
    return () => clearInterval(timer);
  }, [loadReports]);

  const handleAdminDecision = async (
    reportId: string,
    action:
      | 'set_self'
      | 'mute_author'
      | 'set_self_and_mute'
      | 'delete_post'
      | 'dismiss'
      | 'restore'
  ) => {
    if (actingId) return;
    setActingId(`${reportId}:${action}`);
    try {
      const res = await fetch(`/api/admin/reports/${encodeURIComponent(reportId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '操作失败');
      }
      toast.success(`已执行：${data.actionSummary || '审核处置完成'}`);
      await loadReports(true);
      if (onStatsRefresh) onStatsRefresh();
    } catch (err: any) {
      toast.error(err.message || '执行审核动作失败');
    } finally {
      setActingId(null);
    }
  };

  const renderCategoryBadge = (cat: AdminReportItemDTO['category'], label: string) => {
    const cls =
      cat === 'porn'
        ? 'bg-pink-500/15 text-pink-600 dark:text-pink-400 border-pink-500/30'
        : cat === 'politics'
        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30'
        : cat === 'portrait'
        ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30'
        : 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30';
    return (
      <span className={cn('rounded-full border px-2.5 py-0.5 text-xs font-extrabold', cls)}>
        {label}
      </span>
    );
  };

  const renderStatusBadge = (item: AdminReportItemDTO) => {
    switch (item.status) {
      case 'PENDING':
      case 'PENDING_HUMAN':
        return (
          <span className='inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/40 px-2.5 py-0.5 text-xs font-bold text-amber-600 dark:text-amber-400'>
            <span className='h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse' />
            待人工裁决（AI 拿不准）
          </span>
        );
      case 'AI_ACTIONED': {
        const labels: string[] = [];
        if (item.aiActions.includes('set_self')) labels.push('设为仅自己可见');
        if (item.aiActions.includes('mute_author')) labels.push('禁言作者');
        return (
          <span className='inline-flex items-center gap-1 rounded-full bg-purple-500/15 border border-purple-500/35 px-2.5 py-0.5 text-xs font-bold text-purple-600 dark:text-purple-300'>
            🤖 AI 已处置：{labels.join(' + ') || '违规限制'}
          </span>
        );
      }
      case 'AI_DISMISSED':
        return (
          <span className='inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 px-2.5 py-0.5 text-xs font-bold text-emerald-600 dark:text-emerald-400'>
            ✅ AI 初审正常（可人工改判）
          </span>
        );
      case 'HUMAN_ACTIONED':
        return (
          <span className='inline-flex items-center gap-1 rounded-full bg-main-accent/15 border border-main-accent/35 px-2.5 py-0.5 text-xs font-bold text-main-accent'>
            🛡️ {item.adminAction || '人工已处置'}
          </span>
        );
      case 'HUMAN_DISMISSED':
      default:
        return (
          <span className='inline-flex items-center gap-1 rounded-full bg-zinc-500/15 border border-zinc-500/30 px-2.5 py-0.5 text-xs font-bold text-light-secondary dark:text-dark-secondary'>
            ✔️ {item.adminAction || '人工已驳回'}
          </span>
        );
    }
  };

  const filterTabs: Array<{ key: ReportFilterKey; label: string; count: number; urgent?: boolean }> =
    [
      { key: 'all', label: '全部推送', count: counts.totalCount },
      {
        key: 'pending_human',
        label: '待人工裁决',
        count: counts.pendingHumanCount,
        urgent: counts.pendingHumanCount > 0
      },
      { key: 'ai_actioned', label: 'AI 已处置', count: counts.aiActionedCount },
      { key: 'dismissed', label: '未违规/已驳回', count: counts.dismissedCount },
      { key: 'human_resolved', label: '人工已结案', count: counts.humanResolvedCount }
    ];

  return (
    <div className='flex flex-col gap-4 p-4'>
      {/* 顶部说明与筛选栏 */}
      <div className='flex flex-col gap-3 rounded-2xl border border-light-border bg-main-sidebar-background/60 p-3.5 dark:border-dark-border'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='flex flex-wrap items-center gap-1.5'>
            {filterTabs.map((tab) => {
              const active = filter === tab.key;
              return (
                <button
                  key={tab.key}
                  type='button'
                  onClick={() => setFilter(tab.key)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition cursor-pointer',
                    active
                      ? 'bg-main-accent text-white shadow-sm'
                      : 'bg-main-background text-light-secondary hover:text-light-primary border border-light-border dark:border-dark-border dark:text-dark-secondary dark:hover:text-dark-primary'
                  )}
                >
                  <span>{tab.label}</span>
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 text-[10px] font-mono leading-none',
                      active
                        ? 'bg-white/25 text-white'
                        : tab.urgent
                        ? 'bg-amber-500 text-white'
                        : 'bg-light-border/70 text-light-primary dark:bg-dark-border dark:text-dark-primary'
                    )}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className='flex items-center gap-2 w-full sm:w-auto'>
            <div className='relative flex-1 sm:w-64'>
              <HeroIcon
                iconName='MagnifyingGlassIcon'
                className='pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-light-secondary'
              />
              <input
                type='text'
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder='搜内容、真实作者、举报人、AI意见...'
                className='w-full rounded-full border border-light-border bg-main-background py-1.5 pl-9 pr-3 text-xs text-light-primary outline-none focus:border-main-accent dark:border-dark-border dark:text-dark-primary'
              />
            </div>
            <button
              type='button'
              onClick={() => void loadReports(false)}
              className='rounded-full border border-light-border bg-main-background p-2 text-light-secondary transition hover:text-main-accent dark:border-dark-border'
              title='刷新举报列表'
            >
              <HeroIcon iconName='ArrowPathIcon' className='h-4 w-4' />
            </button>
          </div>
        </div>

        <p className='text-[11px] text-light-secondary dark:text-dark-secondary'>
          💡 审核机制：所有用户举报均由 <strong>Gemini 4 Hydrogen Extra</strong> 多模态实时初审并 100% 推送至此。明确违规由 AI 自动执行「设为仅自己可见」或「禁言作者」；AI 拿不准的情况（如肖像授权不明、语境模糊）自动标记为「待人工裁决」交由您最终拍板。
        </p>
      </div>

      {/* 列表主体 */}
      {loading ? (
        <AdminReportListSkeleton count={3} />
      ) : reports.length === 0 ? (
        <div className='flex flex-col items-center justify-center rounded-2xl border border-dashed border-light-border py-16 text-center dark:border-dark-border'>
          <HeroIcon iconName='ShieldCheckIcon' className='h-11 w-11 text-emerald-500/80 mb-2' />
          <p className='text-sm font-bold text-light-primary dark:text-dark-primary'>
            当前筛选条件下暂无举报记录
          </p>
          <p className='mt-1 text-xs text-light-secondary dark:text-dark-secondary'>
            新的校园内容举报提交后会第一时间推送到这里及您的通知中心
          </p>
        </div>
      ) : (
        <div className='flex flex-col gap-3.5'>
          {reports.map((item) => {
            const isPendingHuman = item.status === 'PENDING_HUMAN' || item.status === 'PENDING';
            const canRestore =
              item.livePost.visibility === 'self' || item.targetAuthor.isMuted;

            return (
              <div
                key={item.id}
                className={cn(
                  'flex flex-col gap-3 rounded-2xl border p-4 transition-colors',
                  isPendingHuman
                    ? 'border-amber-500/50 bg-amber-500/[0.03] dark:bg-amber-500/[0.05]'
                    : 'border-light-border bg-main-background dark:border-dark-border'
                )}
              >
                {/* 头部：类别 + 状态 + 时间 + 查看原帖 */}
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <div className='flex flex-wrap items-center gap-2'>
                    {renderCategoryBadge(item.category, item.categoryLabel)}
                    {renderStatusBadge(item)}
                    <span className='rounded bg-light-border/60 px-2 py-0.5 text-[11px] font-bold text-light-secondary dark:bg-dark-border/70 dark:text-dark-secondary'>
                      {item.isComment ? '评论/回复' : '主帖'}
                    </span>
                    {item.livePost.isAnonymous && (
                      <span className='rounded bg-purple-500/15 px-2 py-0.5 text-[11px] font-bold text-purple-600 dark:text-purple-300'>
                        匿名发布（已穿透实名）
                      </span>
                    )}
                  </div>
                  <div className='flex items-center gap-3 text-xs text-light-secondary dark:text-dark-secondary'>
                    <span>{formatDate(item.createdAt, 'full')}</span>
                    <Link href={`/tweet/${item.rootTweetId || item.tweetId}`}>
                      <a className='font-bold text-main-accent hover:underline'>
                        查看原帖 →
                      </a>
                    </Link>
                  </div>
                </div>

                {/* 双方身份穿透栏 */}
                <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-2 rounded-xl bg-main-sidebar-background/70 p-3 text-xs border border-light-border/60 dark:border-dark-border/60'>
                  <div className='flex items-center gap-2.5 min-w-0'>
                    <UserAvatar
                      src={item.targetAuthor.avatarUrl}
                      alt={item.targetAuthor.nickname}
                      size={32}
                      username={item.targetAuthor.account}
                    />
                    <div className='min-w-0'>
                      <div className='flex flex-wrap items-center gap-1.5'>
                        <span className='text-light-secondary dark:text-dark-secondary'>被举报作者：</span>
                        <Link href={`/user/${item.targetAuthor.account}`}>
                          <a className='font-bold text-light-primary hover:underline dark:text-dark-primary truncate'>
                            {item.targetAuthor.nickname} (@{item.targetAuthor.account})
                          </a>
                        </Link>
                      </div>
                      <div className='mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]'>
                        <span className='font-mono text-light-secondary'>UID: {item.targetAuthor.uid}</span>
                        {item.targetAuthor.isMuted && (
                          <span className='rounded bg-amber-500/20 px-1.5 py-0.2 font-bold text-amber-600 dark:text-amber-400'>
                            已禁言
                          </span>
                        )}
                        <span
                          className={cn(
                            'rounded px-1.5 py-0.2 font-bold',
                            !item.livePost.exists
                              ? 'bg-rose-500/20 text-rose-500'
                              : item.livePost.visibility === 'self'
                              ? 'bg-purple-500/20 text-purple-600 dark:text-purple-300'
                              : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                          )}
                        >
                          当前可见性：
                          {!item.livePost.exists
                            ? '已删除'
                            : item.livePost.visibility === 'self'
                            ? '仅自己可见'
                            : item.livePost.visibility}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className='flex items-center gap-2.5 min-w-0'>
                    <UserAvatar
                      src={item.reporter.avatarUrl}
                      alt={item.reporter.nickname}
                      size={32}
                      username={item.reporter.account}
                    />
                    <div className='min-w-0'>
                      <div className='flex flex-wrap items-center gap-1.5'>
                        <span className='text-light-secondary dark:text-dark-secondary'>举报发起人：</span>
                        <Link href={`/user/${item.reporter.account}`}>
                          <a className='font-bold text-light-primary hover:underline dark:text-dark-primary truncate'>
                            {item.reporter.nickname} (@{item.reporter.account})
                          </a>
                        </Link>
                      </div>
                      <div className='mt-0.5 text-[11px] text-light-secondary dark:text-dark-secondary truncate'>
                        补充说明：{item.detail ? item.detail : '（未填写额外说明）'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* 被举报图文快照 */}
                <div className='rounded-xl border border-light-border/80 bg-main-background px-3.5 py-2.5 dark:border-dark-border/80'>
                  <div className='mb-1 text-[11px] font-bold text-light-secondary dark:text-dark-secondary'>
                    被举报内容留证快照：
                  </div>
                  <p className='whitespace-pre-line break-words text-sm text-light-primary dark:text-dark-primary'>
                    {item.snapshotText || '（纯图片内容，无文字正文）'}
                  </p>
                  {item.snapshotImages.length > 0 && (
                    <div className='mt-2 flex flex-wrap gap-2'>
                      {item.snapshotImages.map((imgUrl, idx) => (
                        <a
                          key={`${item.id}_img_${idx}`}
                          href={imgUrl}
                          target='_blank'
                          rel='noreferrer'
                          className='block h-20 w-20 overflow-hidden rounded-lg border border-light-border dark:border-dark-border'
                        >
                          <img
                            src={imgUrl}
                            alt={`举报配图 ${idx + 1}`}
                            loading='lazy'
                            className='h-full w-full object-cover transition hover:scale-105'
                          />
                        </a>
                      ))}
                    </div>
                  )}
                </div>

                {/* AI 审核分析报告 */}
                <div className='flex items-start gap-2.5 rounded-xl bg-sky-500/[0.06] border border-sky-500/20 px-3.5 py-2.5 text-xs dark:bg-sky-500/[0.1]'>
                  <HeroIcon iconName='SparklesIcon' className='mt-0.5 h-4 w-4 shrink-0 text-sky-500' />
                  <div className='min-w-0 flex-1'>
                    <div className='flex flex-wrap items-center gap-2 font-bold text-light-primary dark:text-dark-primary'>
                      <span>AI 审核意见 (Gemini 4 Hydrogen Extra)</span>
                      <span className='font-mono text-[11px] text-sky-600 dark:text-sky-400'>
                        把握度 {Math.round((item.aiConfidence || 0) * 100)}%
                      </span>
                    </div>
                    <p className='mt-0.5 text-light-secondary dark:text-dark-secondary leading-relaxed'>
                      {item.aiReason || '等待 AI 审核返回结论...'}
                    </p>
                  </div>
                </div>

                {/* 人工最终裁决操作栏 */}
                <div className='flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-light-border/60 dark:border-dark-border/60'>
                  <span className='text-[11px] font-bold text-light-secondary dark:text-dark-secondary'>
                    人工裁决操作：
                  </span>
                  <div className='flex flex-wrap items-center gap-2'>
                    {item.livePost.exists && (
                      <button
                        type='button'
                        disabled={Boolean(actingId)}
                        onClick={() => void handleAdminDecision(item.id, 'set_self')}
                        className='rounded-full bg-purple-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-purple-700 disabled:opacity-50 cursor-pointer'
                      >
                        设为仅自己可见
                      </button>
                    )}
                    {!item.targetAuthor.isAdmin && (
                      <button
                        type='button'
                        disabled={Boolean(actingId)}
                        onClick={() => void handleAdminDecision(item.id, 'mute_author')}
                        className='rounded-full bg-amber-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-amber-700 disabled:opacity-50 cursor-pointer'
                      >
                        禁言作者
                      </button>
                    )}
                    {item.livePost.exists && !item.targetAuthor.isAdmin && (
                      <button
                        type='button'
                        disabled={Boolean(actingId)}
                        onClick={() => void handleAdminDecision(item.id, 'set_self_and_mute')}
                        className='rounded-full bg-rose-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-rose-700 disabled:opacity-50 cursor-pointer'
                      >
                        仅自己可见 + 禁言
                      </button>
                    )}
                    {item.livePost.exists && (
                      <button
                        type='button'
                        disabled={Boolean(actingId)}
                        onClick={() => void handleAdminDecision(item.id, 'delete_post')}
                        className='rounded-full border border-rose-500/50 px-3 py-1.5 text-xs font-bold text-rose-500 transition hover:bg-rose-500/10 disabled:opacity-50 cursor-pointer'
                      >
                        删除内容
                      </button>
                    )}
                    {canRestore && (
                      <button
                        type='button'
                        disabled={Boolean(actingId)}
                        onClick={() => void handleAdminDecision(item.id, 'restore')}
                        className='rounded-full border border-emerald-500/50 px-3 py-1.5 text-xs font-bold text-emerald-600 dark:text-emerald-400 transition hover:bg-emerald-500/10 disabled:opacity-50 cursor-pointer'
                      >
                        撤销限制（恢复公开+解禁）
                      </button>
                    )}
                    <button
                      type='button'
                      disabled={Boolean(actingId)}
                      onClick={() => void handleAdminDecision(item.id, 'dismiss')}
                      className='rounded-full border border-light-border px-3 py-1.5 text-xs font-bold text-light-secondary transition hover:bg-light-primary/5 hover:text-light-primary disabled:opacity-50 dark:border-dark-border dark:text-dark-secondary dark:hover:text-dark-primary cursor-pointer'
                    >
                      驳回举报（判定正常）
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
