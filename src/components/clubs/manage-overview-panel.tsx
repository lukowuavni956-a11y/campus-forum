// src/components/clubs/manage-overview-panel.tsx
import { useState, useId } from 'react';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { clubsApiFetch } from '@lib/clubs/client';
import { formatClubCount, formatClubDateTime } from '@lib/clubs/i18n';
import { ClubRecruitingPill } from './club-identity';
import {
  ClubIconKey,
  ClubIconCopy,
  ClubIconRefresh,
  ClubIconChevronRight,
  ClubIconSpinner
} from './icons';
import type { ClubManagementDashboardDTO } from '@lib/clubs/types';

export type ManageModuleKey =
  | 'overview'
  | 'members'
  | 'profile'
  | 'content'
  | 'events'
  | 'qa'
  | 'announcements';

interface ManageOverviewPanelProps {
  dashboard: ClubManagementDashboardDTO;
  isZh: boolean;
  canManageCore: boolean;
  onRefresh: () => Promise<void>;
  onJumpModule: (mod: ManageModuleKey) => void;
}

export function ManageOverviewPanel({
  dashboard,
  isZh,
  canManageCore,
  onRefresh,
  onJumpModule
}: ManageOverviewPanelProps): JSX.Element {
  const { club, stats, activeInviteCode } = dashboard;
  const maxUsesInputId = useId();
  const expireSelectId = useId();

  const [recruitingBusy, setRecruitingBusy] = useState(false);
  const [codeBusy, setCodeBusy] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [maxUsesInput, setMaxUsesInput] = useState('');
  const [expireDays, setExpireDays] = useState<string>('0');

  const handleToggleRecruiting = async (): Promise<void> => {
    if (!canManageCore || recruitingBusy) return;
    const nextStatus = club.recruitingStatus === 'OPEN' ? 'CLOSED' : 'OPEN';
    setRecruitingBusy(true);
    try {
      await clubsApiFetch(`/api/clubs/${encodeURIComponent(club.slug)}`, {
        method: 'PUT',
        body: { recruitingStatus: nextStatus }
      });
      toast.success(
        nextStatus === 'OPEN'
          ? isZh
            ? '已切换为「招新开放中」'
            : 'Recruiting opened'
          : isZh
          ? '已切换为「常态化运作」'
          : 'Switched to regular season'
      );
      await onRefresh();
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '更新失败' : 'Update failed'));
    } finally {
      setRecruitingBusy(false);
    }
  };

  const handleGenerateOrResetCode = async (revokeOnly = false): Promise<void> => {
    if (!canManageCore || codeBusy) return;
    setCodeBusy(true);
    try {
      let maxUses: number | null = null;
      if (!revokeOnly && maxUsesInput.trim() !== '') {
        const parsed = parseInt(maxUsesInput.trim(), 10);
        if (!Number.isFinite(parsed) || parsed < 1) {
          toast.error(isZh ? '人数上限需为正整数，留空代表不限人数' : 'Max uses must be positive');
          setCodeBusy(false);
          return;
        }
        maxUses = parsed;
      }

      const daysNum = Number(expireDays) || 0;
      const expiresAt =
        !revokeOnly && daysNum > 0 ? Date.now() + daysNum * 24 * 60 * 60 * 1000 : null;

      await clubsApiFetch(`/api/clubs/${encodeURIComponent(club.slug)}/invite-codes`, {
        method: 'POST',
        body: {
          maxUses,
          expiresAt,
          revokeOnly
        }
      });

      toast.success(
        revokeOnly
          ? isZh
            ? '当前口令已停用'
            : 'Invite code deactivated'
          : isZh
          ? '已生成全新 6 位直通口令'
          : 'New 6-char invite code generated'
      );
      setConfigOpen(false);
      await onRefresh();
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '操作失败' : 'Operation failed'));
    } finally {
      setCodeBusy(false);
    }
  };

  const copyText = async (text: string, label: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(label);
    } catch {
      toast.error(isZh ? '复制失败，请手动选中复制' : 'Copy failed');
    }
  };

  const kpiCards: Array<{
    key: string;
    label: string;
    value: string;
    sub: string;
    highlight?: boolean;
    target?: ManageModuleKey;
  }> = [
    {
      key: 'members',
      label: isZh ? '正式成员' : 'Active Members',
      value: formatClubCount(stats.memberCount, isZh),
      sub: isZh
        ? `${formatClubCount(stats.followerCount, isZh)} 人已关注动态`
        : `${formatClubCount(stats.followerCount, isZh)} followers`,
      target: canManageCore ? 'members' : undefined
    },
    {
      key: 'pendingApplicants',
      label: isZh ? '入团待审批' : 'Pending Requests',
      value: formatClubCount(stats.pendingApplicantCount, isZh),
      sub:
        stats.pendingApplicantCount > 0
          ? isZh
            ? '点击前往批量核验'
            : 'Review pending requests'
          : isZh
          ? '当前队列已清空'
          : 'Queue is clear',
      highlight: stats.pendingApplicantCount > 0,
      target: canManageCore ? 'members' : undefined
    },
    {
      key: 'pendingQa',
      label: isZh ? '待回复提问' : 'Pending Q&A',
      value: formatClubCount(stats.pendingQuestionCount, isZh),
      sub:
        stats.pendingQuestionCount > 0
          ? isZh
            ? '回复后将公开展示'
            : 'Answer to publish'
          : isZh
          ? '全部提问已解答'
          : 'All questions answered',
      highlight: stats.pendingQuestionCount > 0,
      target: 'qa'
    },
    {
      key: 'events',
      label: isZh ? '进行 / 预告活动' : 'Active Events',
      value: formatClubCount(stats.activeEventCount, isZh),
      sub: isZh ? '支持报名名册与现场核销' : 'RSVP & live check-in',
      target: 'events'
    },
    {
      key: 'content',
      label: isZh ? '精选画廊 / 动态' : 'Albums & Posts',
      value: `${formatClubCount(stats.albumCount, isZh)} / ${formatClubCount(stats.postCount, isZh)}`,
      sub: isZh ? '不设画廊组数与置顶上限' : 'Unlimited showcase albums',
      target: 'content'
    },
    {
      key: 'popupAck',
      label: isZh ? '强提醒知晓率' : 'Notice Read Rate',
      value: stats.latestPopupAckRate !== null ? `${stats.latestPopupAckRate}%` : '—',
      sub: stats.latestPopupTitle
        ? `${stats.latestPopupAckCount}/${stats.latestPopupTotalMembers} · ${stats.latestPopupTitle}`
        : isZh
        ? '暂未发布弹窗通知'
        : 'No popup notices yet',
      target: 'announcements'
    }
  ];

  return (
    <div className='space-y-5'>
      {/* 6 宫格核心数据概览 */}
      <div className='grid grid-cols-2 gap-3 lg:grid-cols-3'>
        {kpiCards.map((card) => {
          const clickable = Boolean(card.target);
          return (
            <button
              key={card.key}
              type='button'
              disabled={!clickable}
              onClick={() => card.target && onJumpModule(card.target)}
              className={cn(
                'group flex flex-col justify-between rounded-2xl border p-4 text-left transition-colors',
                card.highlight
                  ? 'border-zinc-900/25 bg-zinc-50/90 dark:border-zinc-100/25 dark:bg-zinc-900/70'
                  : 'border-zinc-200/80 bg-white dark:border-zinc-800/90 dark:bg-[#121215]',
                clickable &&
                  'cursor-pointer hover:border-zinc-300 hover:bg-zinc-50/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:hover:border-zinc-700 dark:hover:bg-zinc-900/80 dark:focus-visible:ring-zinc-200'
              )}
            >
              <div className='flex w-full items-center justify-between gap-2'>
                <span className='text-[12px] font-medium text-zinc-500 dark:text-zinc-400'>
                  {card.label}
                </span>
                {clickable && (
                  <ClubIconChevronRight className='h-3.5 w-3.5 text-zinc-400 transition-transform group-hover:translate-x-0.5 dark:text-zinc-500' />
                )}
              </div>
              <div className='mt-2.5 tabular-nums text-[24px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-[26px]'>
                {card.value}
              </div>
              <p className='mt-1.5 line-clamp-1 text-[11px] text-zinc-500 dark:text-zinc-400'>
                {card.sub}
              </p>
            </button>
          );
        })}
      </div>

      {/* 招新状态快捷拨杆 */}
      <section className='flex flex-col justify-between gap-4 rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215] sm:flex-row sm:items-center'>
        <div className='space-y-1'>
          <div className='flex flex-wrap items-center gap-2'>
            <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
              {isZh ? '社团招新通道状态' : 'Recruiting Channel'}
            </h3>
            <ClubRecruitingPill
              status={club.recruitingStatus}
              clubStatus={club.status}
              isZh={isZh}
            />
          </div>
          <p className='text-[13px] text-zinc-500 dark:text-zinc-400'>
            {club.recruitingStatus === 'OPEN'
              ? isZh
                ? '当前在社团广场展示醒目招新标识，全校同学可在线提交入团申请。'
                : 'Highlighted in the directory so students can submit join requests.'
              : isZh
              ? '当前处于常态化运作期，仍可通过 6 位口令邀请新成员直接入团。'
              : 'Regular season mode. Students with an invite code can still join directly.'}
          </p>
        </div>

        {canManageCore && (
          <div className='flex shrink-0 items-center gap-2'>
            <button
              type='button'
              disabled={recruitingBusy}
              onClick={() => void handleToggleRecruiting()}
              className={cn(
                'inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-4 text-[13px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 disabled:opacity-50 dark:focus-visible:ring-zinc-200',
                club.recruitingStatus === 'OPEN'
                  ? 'border border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
                  : 'bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
              )}
            >
              {recruitingBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
              <span>
                {club.recruitingStatus === 'OPEN'
                  ? isZh
                    ? '转为常态化运作'
                    : 'Close Public Recruiting'
                  : isZh
                  ? '开启全校招新'
                  : 'Open Recruiting'}
              </span>
            </button>
          </div>
        )}
      </section>

      {/* 6 位招新直通口令卡 */}
      <section className='rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'>
        <div className='flex flex-col justify-between gap-4 sm:flex-row sm:items-start'>
          <div className='space-y-1'>
            <div className='flex items-center gap-2'>
              <ClubIconKey className='h-4 w-4 text-zinc-700 dark:text-zinc-300' />
              <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                {isZh ? '6 位无歧义招新直通口令' : '6-Character Direct Invite Code'}
              </h3>
            </div>
            <p className='text-[13px] text-zinc-500 dark:text-zinc-400'>
              {isZh
                ? '在线下百团大战海报、黑板或班级群公布口令，同学输入即可免审秒入正式成员（默认不限人数、长期有效）。'
                : 'Share offline or in group chats so students can join immediately without manual approval.'}
            </p>
          </div>

          {canManageCore && (
            <div className='flex shrink-0 flex-wrap items-center gap-2'>
              <button
                type='button'
                onClick={() => setConfigOpen((prev) => !prev)}
                className='inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-zinc-200 bg-white px-3.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
              >
                <ClubIconRefresh className='h-3.5 w-3.5 shrink-0' />
                <span>
                  {activeInviteCode
                    ? isZh
                      ? '重置 / 设限生成'
                      : 'Reset / Configure'
                    : isZh
                    ? '生成直通口令'
                    : 'Generate Code'}
                </span>
              </button>

              {activeInviteCode && (
                <button
                  type='button'
                  disabled={codeBusy}
                  onClick={() => void handleGenerateOrResetCode(true)}
                  className='inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-full border border-rose-200 bg-rose-50/70 px-3 text-[12px] font-medium text-rose-700 transition hover:bg-rose-100 disabled:opacity-50 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300'
                >
                  {isZh ? '停用口令' : 'Revoke'}
                </button>
              )}
            </div>
          )}
        </div>

        {activeInviteCode ? (
          <div className='mt-4 flex flex-col justify-between gap-4 rounded-xl border border-zinc-200/80 bg-zinc-50/80 p-4 dark:border-zinc-800 dark:bg-zinc-900/70 sm:flex-row sm:items-center'>
            <div className='space-y-1'>
              <div className='font-mono tabular-nums text-[26px] font-semibold tracking-[0.26em] text-zinc-900 dark:text-zinc-100'>
                {activeInviteCode.code}
              </div>
              <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-zinc-500 dark:text-zinc-400'>
                <span className='tabular-nums'>
                  {isZh ? '已核销入团：' : 'Used: '}
                  {activeInviteCode.usedCount}
                  {activeInviteCode.maxUses !== null ? ` / ${activeInviteCode.maxUses}` : isZh ? '（不限名额）' : ' (Unlimited)'}
                </span>
                <span aria-hidden='true'>·</span>
                <span>
                  {activeInviteCode.expiresAt
                    ? `${isZh ? '有效期至 ' : 'Expires '}${formatClubDateTime(activeInviteCode.expiresAt, isZh)}`
                    : isZh
                    ? '长期有效'
                    : 'Never expires'}
                </span>
              </div>
            </div>

            <div className='flex flex-wrap items-center gap-2'>
              <button
                type='button'
                onClick={() =>
                  void copyText(
                    activeInviteCode.code,
                    isZh ? '已复制 6 位口令' : 'Invite code copied'
                  )
                }
                className='inline-flex h-9 items-center gap-1.5 rounded-full bg-zinc-900 px-4 text-[12px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
              >
                <ClubIconCopy className='h-3.5 w-3.5' />
                <span>{isZh ? '复制口令' : 'Copy Code'}</span>
              </button>
              <button
                type='button'
                onClick={() =>
                  void copyText(
                    isZh
                      ? `欢迎加入「${club.name}」！打开校园论坛进入「社团」，点击「口令入团」输入 6 位直通口令：${activeInviteCode.code}`
                      : `Join "${club.name}" on Campus Forum -> Clubs -> Enter invite code: ${activeInviteCode.code}`,
                    isZh ? '已复制完整招新邀请文案' : 'Invitation text copied'
                  )
                }
                className='inline-flex h-9 items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
              >
                <span>{isZh ? '复制宣传文案' : 'Copy Share Text'}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className='mt-4 rounded-xl border border-dashed border-zinc-200 px-4 py-5 text-center text-[13px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400'>
            {canManageCore
              ? isZh
                ? '当前未启用直通口令。点击右上角「生成直通口令」即可一键创建。'
                : 'No active invite code. Click "Generate Code" above to create one.'
              : isZh
              ? '当前社团暂未启用直通口令（仅社团长与副社长可管理口令）。'
              : 'No active invite code (managed by President / Vice President).'}
          </div>
        )}

        {canManageCore && configOpen && (
          <div className='mt-4 rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-zinc-900/50'>
            <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
              <div>
                <label
                  htmlFor={maxUsesInputId}
                  className='block text-[12px] font-medium text-zinc-700 dark:text-zinc-300'
                >
                  {isZh ? '可用人数上限（留空代表不限人数）' : 'Max Uses (leave blank for unlimited)'}
                </label>
                <input
                  id={maxUsesInputId}
                  name='maxUses'
                  type='text'
                  inputMode='numeric'
                  autoComplete='off'
                  value={maxUsesInput}
                  onChange={(e) => setMaxUsesInput(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder={isZh ? '不限人数' : 'Unlimited'}
                  className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[13px]'
                />
              </div>

              <div>
                <label
                  htmlFor={expireSelectId}
                  className='block text-[12px] font-medium text-zinc-700 dark:text-zinc-300'
                >
                  {isZh ? '口令有效期' : 'Expiration'}
                </label>
                <select
                  id={expireSelectId}
                  name='expireDays'
                  value={expireDays}
                  onChange={(e) => setExpireDays(e.target.value)}
                  className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[13px]'
                >
                  <option value='0'>{isZh ? '长期有效（不设过期时间）' : 'Never expires'}</option>
                  <option value='7'>{isZh ? '7 天内有效（招新周推荐）' : '7 days'}</option>
                  <option value='30'>{isZh ? '30 天内有效' : '30 days'}</option>
                  <option value='90'>{isZh ? '90 天内有效（整学期）' : '90 days'}</option>
                </select>
              </div>
            </div>

            <div className='mt-3 flex items-center justify-end gap-2'>
              <button
                type='button'
                onClick={() => setConfigOpen(false)}
                className='rounded-full px-3.5 py-1.5 text-[12px] font-medium text-zinc-600 transition hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-800'
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type='button'
                disabled={codeBusy}
                onClick={() => void handleGenerateOrResetCode(false)}
                className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-4 py-1.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
              >
                {codeBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                <span>
                  {activeInviteCode
                    ? isZh
                      ? '确认生成新口令（旧口令立即失效）'
                      : 'Reset & Generate New Code'
                    : isZh
                    ? '立即生成口令'
                    : 'Generate Code Now'}
                </span>
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
