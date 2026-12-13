// src/components/clubs/manage-members-panel.tsx
import { useState, useEffect, useCallback, useId } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { clubsApiFetch, buildClubsQuery } from '@lib/clubs/client';
import {
  getMemberRoleLabel,
  formatClubRelativeTime,
  formatClubDateTime
} from '@lib/clubs/i18n';
import { ClubRolePill } from './club-identity';
import { ResponsiveSheet } from './responsive-sheet';
import {
  ClubIconSearch,
  ClubIconCheck,
  ClubIconX,
  ClubIconSliders,
  ClubIconTrash,
  ClubIconSpinner
} from './icons';
import type { FormEvent } from 'react';
import type { ClubMemberDTO, ClubMemberRole } from '@lib/clubs/types';

interface ManageMembersPanelProps {
  clubSlug: string;
  viewerRole: ClubMemberRole;
  isSysAdmin: boolean;
  isZh: boolean;
  onDataMutated: () => Promise<void>;
}

export function ManageMembersPanel({
  clubSlug,
  viewerRole,
  isSysAdmin,
  isZh,
  onDataMutated
}: ManageMembersPanelProps): JSX.Element {
  const searchInputId = useId();
  const roleFilterId = useId();
  const tableCaptionId = useId();
  const editRoleId = useId();
  const editTitleId = useId();
  const editRealNameId = useId();
  const selectAllId = useId();

  const isLeaderOrAdmin = isSysAdmin || viewerRole === 'LEADER';

  const [members, setMembers] = useState<ClubMemberDTO[]>([]);
  const [pendingApplicants, setPendingApplicants] = useState<ClubMemberDTO[]>([]);
  const [loading, setLoading] = useState(true);

  const [q, setQ] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('');

  const [selectedApplicantUids, setSelectedApplicantUids] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [singleBusyUid, setSingleBusyUid] = useState<string | null>(null);

  // 编辑成员 CRM 模态框
  const [editingMember, setEditingMember] = useState<ClubMemberDTO | null>(null);
  const [editRole, setEditRole] = useState<'MEMBER' | 'OFFICER' | 'VICE_LEADER'>('MEMBER');
  const [editTitle, setEditTitle] = useState('');
  const [editRealName, setEditRealName] = useState('');
  const [saveMemberBusy, setSaveMemberBusy] = useState(false);

  // 移除成员二次确认模态框
  const [removingMember, setRemovingMember] = useState<ClubMemberDTO | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  const loadMembers = useCallback(async () => {
    if (!clubSlug) return;
    setLoading(true);
    try {
      const qs = buildClubsQuery({
        q: appliedQ || undefined,
        roleFilter: roleFilter || undefined
      });
      const res = await clubsApiFetch<{
        success: boolean;
        members: ClubMemberDTO[];
        pendingApplicants: ClubMemberDTO[];
      }>(`/api/clubs/${encodeURIComponent(clubSlug)}/members${qs}`);
      setMembers(res.members || []);
      setPendingApplicants(res.pendingApplicants || []);
      setSelectedApplicantUids((prev) =>
        prev.filter((uid) => (res.pendingApplicants || []).some((a) => a.userId === uid))
      );
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '加载成员名册失败' : 'Failed to load members'));
    } finally {
      setLoading(false);
    }
  }, [clubSlug, appliedQ, roleFilter, isZh]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  const handleSearchSubmit = (e: FormEvent): void => {
    e.preventDefault();
    setAppliedQ(q.trim());
  };

  const toggleSelectApplicant = (uid: string): void => {
    setSelectedApplicantUids((prev) =>
      prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid]
    );
  };

  const toggleSelectAllApplicants = (): void => {
    if (selectedApplicantUids.length === pendingApplicants.length) {
      setSelectedApplicantUids([]);
    } else {
      setSelectedApplicantUids(pendingApplicants.map((a) => a.userId));
    }
  };

  const handleSingleReview = async (
    targetUid: string,
    decision: 'APPROVE' | 'REJECT'
  ): Promise<void> => {
    if (singleBusyUid) return;
    setSingleBusyUid(targetUid);
    try {
      await clubsApiFetch(
        `/api/clubs/${encodeURIComponent(clubSlug)}/members/${encodeURIComponent(targetUid)}`,
        {
          method: 'PUT',
          body: { action: decision }
        }
      );
      toast.success(
        decision === 'APPROVE'
          ? isZh
            ? '已批准入团'
            : 'Approved'
          : isZh
          ? '已婉拒该申请'
          : 'Declined'
      );
      await Promise.all([loadMembers(), onDataMutated()]);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '操作失败' : 'Action failed'));
    } finally {
      setSingleBusyUid(null);
    }
  };

  const handleBatchReview = async (decision: 'APPROVE' | 'REJECT'): Promise<void> => {
    if (selectedApplicantUids.length === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await clubsApiFetch<{ processed: number }>(
        `/api/clubs/${encodeURIComponent(clubSlug)}/members/batch-review`,
        {
          method: 'POST',
          body: {
            targetUids: selectedApplicantUids,
            decision
          }
        }
      );
      toast.success(
        isZh
          ? `已批量${decision === 'APPROVE' ? '批准' : '驳回'} ${res.processed} 人`
          : `Processed ${res.processed} requests`
      );
      setSelectedApplicantUids([]);
      await Promise.all([loadMembers(), onDataMutated()]);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '批量操作失败' : 'Batch operation failed'));
    } finally {
      setBatchBusy(false);
    }
  };

  const openEditDrawer = (m: ClubMemberDTO): void => {
    setEditingMember(m);
    if (m.memberRole === 'VICE_LEADER' || m.memberRole === 'OFFICER') {
      setEditRole(m.memberRole);
    } else {
      setEditRole('MEMBER');
    }
    setEditTitle(m.titleLabel || '');
    setEditRealName(m.realNameNote || '');
  };

  const handleSaveMemberCrm = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!editingMember || saveMemberBusy) return;
    setSaveMemberBusy(true);
    try {
      const targetUid = editingMember.userId;
      const endpoint = `/api/clubs/${encodeURIComponent(clubSlug)}/members/${encodeURIComponent(
        targetUid
      )}`;

      // 1. 若非现任社长且角色发生变化，更新角色
      const canChangeRole =
        editingMember.memberRole !== 'LEADER' &&
        (isLeaderOrAdmin || editingMember.memberRole !== 'VICE_LEADER');
      if (canChangeRole && editRole !== editingMember.memberRole) {
        await clubsApiFetch(endpoint, {
          method: 'PUT',
          body: { action: 'SET_ROLE', memberRole: editRole }
        });
      }

      // 2. 头衔变更
      const nextTitle = editTitle.trim() || null;
      if (nextTitle !== (editingMember.titleLabel || null)) {
        await clubsApiFetch(endpoint, {
          method: 'PUT',
          body: { action: 'SET_TITLE', titleLabel: nextTitle }
        });
      }

      // 3. 内部实名备注变更
      const nextRealName = editRealName.trim() || null;
      if (nextRealName !== (editingMember.realNameNote || null)) {
        await clubsApiFetch(endpoint, {
          method: 'PUT',
          body: { action: 'SET_REAL_NAME_NOTE', realNameNote: nextRealName }
        });
      }

      toast.success(isZh ? '成员档案已更新' : 'Member profile updated');
      setEditingMember(null);
      await Promise.all([loadMembers(), onDataMutated()]);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '保存失败' : 'Failed to save'));
    } finally {
      setSaveMemberBusy(false);
    }
  };

  const handleConfirmRemove = async (): Promise<void> => {
    if (!removingMember || removeBusy) return;
    setRemoveBusy(true);
    try {
      await clubsApiFetch(
        `/api/clubs/${encodeURIComponent(clubSlug)}/members/${encodeURIComponent(
          removingMember.userId
        )}`,
        {
          method: 'PUT',
          body: { action: 'REMOVE' }
        }
      );
      toast.success(isZh ? '已将该成员移出正式名册' : 'Member removed');
      setRemovingMember(null);
      await Promise.all([loadMembers(), onDataMutated()]);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '移除失败' : 'Remove failed'));
    } finally {
      setRemoveBusy(false);
    }
  };

  return (
    <div className='space-y-6'>
      {/* 待审批入团申请队列 */}
      <section className='rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'>
        <div className='flex flex-col justify-between gap-3 sm:flex-row sm:items-center'>
          <div>
            <div className='flex items-center gap-2'>
              <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                {isZh ? '入团申请待核验队列' : 'Pending Join Requests'}
              </h3>
              <span className='inline-flex items-center rounded-full bg-zinc-100 px-2 py-0.5 tabular-nums text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'>
                {pendingApplicants.length}
              </span>
            </div>
            <p className='mt-0.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
              {isZh
                ? '展示申请人填写的班级实名备注（仅管理组可见）与入团理由，支持多选一键放行。'
                : 'Displays internal class/name notes and reasons. Supports bulk approval.'}
            </p>
          </div>

          {pendingApplicants.length > 0 && (
            <div className='flex flex-wrap items-center gap-2'>
              <div className='mr-1 inline-flex items-center gap-1.5'>
                <input
                  id={selectAllId}
                  type='checkbox'
                  checked={
                    pendingApplicants.length > 0 &&
                    selectedApplicantUids.length === pendingApplicants.length
                  }
                  onChange={toggleSelectAllApplicants}
                  className='h-4 w-4 rounded border-zinc-300 accent-zinc-900 dark:border-zinc-700 dark:accent-zinc-100'
                />
                <label
                  htmlFor={selectAllId}
                  className='cursor-pointer select-none text-[12px] font-medium text-zinc-600 dark:text-zinc-300'
                >
                  {isZh ? '全选' : 'Select all'}
                </label>
              </div>

              <button
                type='button'
                disabled={selectedApplicantUids.length === 0 || batchBusy}
                onClick={() => void handleBatchReview('APPROVE')}
                className='inline-flex h-8 items-center gap-1.5 rounded-full bg-zinc-900 px-3.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
              >
                {batchBusy ? (
                  <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />
                ) : (
                  <ClubIconCheck className='h-3.5 w-3.5' />
                )}
                <span className='tabular-nums'>
                  {isZh
                    ? `批量批准 (${selectedApplicantUids.length})`
                    : `Approve (${selectedApplicantUids.length})`}
                </span>
              </button>

              <button
                type='button'
                disabled={selectedApplicantUids.length === 0 || batchBusy}
                onClick={() => void handleBatchReview('REJECT')}
                className='inline-flex h-8 items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
              >
                <span>{isZh ? '批量驳回' : 'Decline'}</span>
              </button>
            </div>
          )}
        </div>

        {pendingApplicants.length === 0 ? (
          <div className='mt-4 rounded-xl border border-dashed border-zinc-200 px-4 py-6 text-center text-[13px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400'>
            {isZh ? '暂无待处理的入团申请' : 'No pending join requests right now'}
          </div>
        ) : (
          <div className='mt-4 divide-y divide-zinc-200/80 rounded-xl border border-zinc-200/80 dark:divide-zinc-800/90 dark:border-zinc-800/90'>
            {pendingApplicants.map((app) => {
              const checked = selectedApplicantUids.includes(app.userId);
              const checkboxId = `applicant-cb-${app.userId}`;
              return (
                <div
                  key={app.userId}
                  className='flex flex-col justify-between gap-3 p-3.5 sm:flex-row sm:items-center'
                >
                  <div className='flex min-w-0 items-start gap-3'>
                    <input
                      id={checkboxId}
                      type='checkbox'
                      checked={checked}
                      onChange={() => toggleSelectApplicant(app.userId)}
                      aria-label={app.user.nickname}
                      className='mt-2.5 h-4 w-4 shrink-0 rounded border-zinc-300 accent-zinc-900 dark:border-zinc-700 dark:accent-zinc-100'
                    />
                    <img
                      src={app.user.avatarUrl}
                      alt={app.user.nickname}
                      width={36}
                      height={36}
                      className='h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-black/[0.06] dark:ring-white/[0.1]'
                    />
                    <div className='min-w-0 space-y-1'>
                      <div className='flex flex-wrap items-center gap-1.5'>
                        <Link href={`/user/${app.user.account}`}>
                          <a className='text-[13px] font-semibold text-zinc-900 hover:underline dark:text-zinc-100'>
                            {app.user.nickname}
                          </a>
                        </Link>
                        <span className='text-[12px] text-zinc-500'>@{app.user.account}</span>
                        <span className='text-[11px] text-zinc-400'>
                          · {formatClubRelativeTime(app.createdAt, isZh)}
                        </span>
                      </div>

                      {app.realNameNote && (
                        <div className='inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'>
                          {isZh ? '实名备注：' : 'Note: '}
                          {app.realNameNote}
                        </div>
                      )}

                      {app.applyReason && (
                        <p className='text-[12px] leading-relaxed text-zinc-600 dark:text-zinc-300'>
                          {app.applyReason}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className='flex shrink-0 items-center gap-2 pl-7 sm:pl-0'>
                    <button
                      type='button'
                      disabled={singleBusyUid === app.userId}
                      onClick={() => void handleSingleReview(app.userId, 'APPROVE')}
                      className='inline-flex h-8 items-center gap-1 rounded-full bg-zinc-900 px-3 text-[12px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                    >
                      <ClubIconCheck className='h-3.5 w-3.5' />
                      <span>{isZh ? '批准' : 'Approve'}</span>
                    </button>
                    <button
                      type='button'
                      disabled={singleBusyUid === app.userId}
                      onClick={() => void handleSingleReview(app.userId, 'REJECT')}
                      className='inline-flex h-8 items-center gap-1 rounded-full border border-zinc-200 bg-white px-3 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                    >
                      <ClubIconX className='h-3.5 w-3.5' />
                      <span>{isZh ? '婉拒' : 'Decline'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 正式成员 CRM 档案表 */}
      <section className='rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'>
        <div className='flex flex-col justify-between gap-3 sm:flex-row sm:items-end'>
          <div>
            <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
              {isZh ? '正式成员名册与干部任免' : 'Formal Member Roster & Roles'}
            </h3>
            <p className='mt-0.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
              {isZh
                ? '配置成员在社团内的职务权限、个性化头衔微标（如「外联部长」）以及内部班级实名台账。'
                : 'Configure roles, custom title badges, and internal class/real-name notes.'}
            </p>
          </div>
        </div>

        <search className='mt-4'>
          <form
            onSubmit={handleSearchSubmit}
            className='flex flex-col gap-2.5 sm:flex-row sm:items-center'
          >
            <div className='relative flex-1'>
              <label htmlFor={searchInputId} className='sr-only'>
                {isZh ? '搜索成员昵称、账号、头衔或实名备注' : 'Search members'}
              </label>
              <ClubIconSearch className='pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400' />
              <input
                id={searchInputId}
                name='q'
                type='search'
                value={q}
                onChange={(e) => setQ(e.target.value)}
                autoCorrect='off'
                autoCapitalize='none'
                spellCheck={false}
                placeholder={
                  isZh
                    ? '搜索昵称、@账号、职务头衔或班级实名备注…'
                    : 'Search nickname, @handle, title, or note…'
                }
                className='w-full rounded-xl border border-zinc-200 bg-zinc-50/70 py-2 pl-9 pr-3 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 focus:bg-white dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100 dark:focus:border-zinc-300 dark:focus:bg-zinc-950 sm:text-[13px]'
              />
            </div>

            <div className='flex items-center gap-2'>
              <label htmlFor={roleFilterId} className='sr-only'>
                {isZh ? '按职务筛选' : 'Filter by role'}
              </label>
              <select
                id={roleFilterId}
                name='roleFilter'
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className='h-9 flex-1 rounded-xl border border-zinc-200 bg-white px-3 text-[16px] text-zinc-800 outline-none transition focus:border-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 sm:w-36 sm:flex-none sm:text-[13px]'
              >
                <option value=''>{isZh ? '全部角色' : 'All roles'}</option>
                <option value='LEADER'>{getMemberRoleLabel('LEADER', isZh)}</option>
                <option value='VICE_LEADER'>{getMemberRoleLabel('VICE_LEADER', isZh)}</option>
                <option value='OFFICER'>{getMemberRoleLabel('OFFICER', isZh)}</option>
                <option value='MEMBER'>{getMemberRoleLabel('MEMBER', isZh)}</option>
              </select>

              <button
                type='submit'
                className='inline-flex h-9 shrink-0 items-center justify-center rounded-xl bg-zinc-900 px-4 text-[13px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
              >
                {isZh ? '检索' : 'Filter'}
              </button>
            </div>
          </form>
        </search>

        {loading ? (
          <div className='mt-4 space-y-2.5' aria-hidden='true'>
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className='skeleton-shimmer h-14 w-full rounded-xl' />
            ))}
          </div>
        ) : members.length === 0 ? (
          <div className='mt-4 rounded-xl border border-dashed border-zinc-200 px-4 py-8 text-center text-[13px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400'>
            {isZh ? '未找到匹配的正式成员' : 'No matching members found'}
          </div>
        ) : (
          <>
            {/* 移动端成员卡片列表（单手触达编辑职务与移出操作，无需横向滚动表格） */}
            <div className='mt-4 space-y-2.5 md:hidden'>
              {members.map((m) => {
                const isRowLeader = m.memberRole === 'LEADER';
                const viceBlocked =
                  !isLeaderOrAdmin &&
                  (m.memberRole === 'LEADER' || m.memberRole === 'VICE_LEADER');

                return (
                  <div
                    key={`m-${m.userId}`}
                    className='rounded-2xl border border-zinc-200/80 bg-zinc-50/40 p-3.5 dark:border-zinc-800/90 dark:bg-zinc-900/40'
                  >
                    <div className='flex items-start justify-between gap-2.5'>
                      <div className='flex min-w-0 items-center gap-2.5'>
                        <img
                          src={m.user.avatarUrl}
                          alt={m.user.nickname}
                          width={36}
                          height={36}
                          className='h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-black/[0.06] dark:ring-white/[0.1]'
                        />
                        <div className='min-w-0'>
                          <Link href={`/user/${m.user.account}`}>
                            <a className='block truncate text-[14px] font-semibold text-zinc-900 hover:underline dark:text-zinc-100'>
                              {m.user.nickname}
                            </a>
                          </Link>
                          <span className='block truncate text-[11px] text-zinc-500'>
                            @{m.user.account}
                          </span>
                        </div>
                      </div>

                      <ClubRolePill
                        role={m.memberRole}
                        titleLabel={m.titleLabel}
                        isZh={isZh}
                      />
                    </div>

                    {m.realNameNote && (
                      <div className='mt-2 rounded-lg bg-zinc-100/90 px-2.5 py-1.5 text-[12px] text-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300'>
                        <span className='text-zinc-400 dark:text-zinc-500'>
                          {isZh ? '实名备注：' : 'Note: '}
                        </span>
                        {m.realNameNote}
                      </div>
                    )}

                    <div className='mt-2.5 flex items-center justify-between gap-2 border-t border-zinc-200/70 pt-2.5 dark:border-zinc-800/80'>
                      <span className='tabular-nums text-[11px] text-zinc-500 dark:text-zinc-400'>
                        {m.joinedVia === 'INVITE_CODE'
                          ? isZh
                            ? '口令直通'
                            : 'Invite Code'
                          : m.joinedVia === 'FOUNDER' || m.joinedVia === 'CLAIM'
                          ? isZh
                            ? '创社 / 认领'
                            : 'Founder'
                          : isZh
                          ? '申请核准'
                          : 'Approved'}
                        {m.joinedAt ? ` · ${formatClubDateTime(m.joinedAt, isZh)}` : ''}
                      </span>

                      <div className='inline-flex shrink-0 items-center gap-1.5'>
                        {!viceBlocked && (
                          <button
                            type='button'
                            onClick={() => openEditDrawer(m)}
                            className='inline-flex h-7 items-center gap-1 rounded-full border border-zinc-200 bg-white px-2.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
                          >
                            <ClubIconSliders className='h-3 w-3' />
                            <span>{isZh ? '编辑档案' : 'Edit'}</span>
                          </button>
                        )}
                        {!isRowLeader && !viceBlocked && (
                          <button
                            type='button'
                            onClick={() => setRemovingMember(m)}
                            aria-label={
                              isZh ? `移除 ${m.user.nickname}` : `Remove ${m.user.nickname}`
                            }
                            className='inline-flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400'
                          >
                            <ClubIconTrash className='h-3.5 w-3.5' />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 桌面端完整名册表格 */}
            <div
              tabIndex={0}
              role='region'
              aria-labelledby={tableCaptionId}
              className='mt-4 hidden overflow-x-auto rounded-xl border border-zinc-200/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:border-zinc-800/90 dark:focus-visible:ring-zinc-200 md:block'
            >
              <table className='min-w-full border-separate border-spacing-0 text-left text-[13px]'>
                <caption id={tableCaptionId} className='sr-only'>
                  {isZh ? '社团正式成员档案与管理列表' : 'Club formal member directory'}
                </caption>
                <thead className='sticky top-0 z-10 bg-zinc-50 text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400'>
                  <tr>
                    <th
                      scope='col'
                      className='border-b border-zinc-200/80 px-4 py-2.5 dark:border-zinc-800/90'
                    >
                      {isZh ? '成员' : 'Member'}
                    </th>
                    <th
                      scope='col'
                      className='border-b border-zinc-200/80 px-3 py-2.5 dark:border-zinc-800/90'
                    >
                      {isZh ? '职务 / 个性头衔' : 'Role & Title'}
                    </th>
                    <th
                      scope='col'
                      className='border-b border-zinc-200/80 px-3 py-2.5 dark:border-zinc-800/90'
                    >
                      {isZh ? '内部实名备注' : 'Internal Note'}
                    </th>
                    <th
                      scope='col'
                      className='border-b border-zinc-200/80 px-3 py-2.5 dark:border-zinc-800/90'
                    >
                      {isZh ? '入团途径 / 时间' : 'Joined'}
                    </th>
                    <th
                      scope='col'
                      className='border-b border-zinc-200/80 px-4 py-2.5 text-right dark:border-zinc-800/90'
                    >
                      {isZh ? '操作' : 'Actions'}
                    </th>
                  </tr>
                </thead>
                <tbody className='divide-y divide-zinc-200/70 bg-white dark:divide-zinc-800/80 dark:bg-[#121215]'>
                  {members.map((m) => {
                    const isRowLeader = m.memberRole === 'LEADER';
                    const viceBlocked =
                      !isLeaderOrAdmin &&
                      (m.memberRole === 'LEADER' || m.memberRole === 'VICE_LEADER');

                    return (
                      <tr key={m.userId} className='transition-colors hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40'>
                        <th scope='row' className='whitespace-nowrap px-4 py-3 font-normal'>
                          <div className='flex items-center gap-2.5'>
                            <img
                              src={m.user.avatarUrl}
                              alt={m.user.nickname}
                              width={34}
                              height={34}
                              className='h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-black/[0.06] dark:ring-white/[0.1]'
                            />
                            <div className='min-w-0'>
                              <Link href={`/user/${m.user.account}`}>
                                <a className='block max-w-[150px] truncate font-medium text-zinc-900 hover:underline dark:text-zinc-100'>
                                  {m.user.nickname}
                                </a>
                              </Link>
                              <span className='block text-[11px] text-zinc-500'>
                                @{m.user.account}
                              </span>
                            </div>
                          </div>
                        </th>
                        <td className='whitespace-nowrap px-3 py-3'>
                          <div className='flex items-center gap-1.5'>
                            <ClubRolePill
                              role={m.memberRole}
                              titleLabel={m.titleLabel}
                              isZh={isZh}
                            />
                            {m.titleLabel && (
                              <span className='text-[11px] text-zinc-400'>
                                ({getMemberRoleLabel(m.memberRole, isZh)})
                              </span>
                            )}
                          </div>
                        </td>
                        <td className='max-w-[200px] truncate px-3 py-3 text-[12px] text-zinc-600 dark:text-zinc-300'>
                          {m.realNameNote || (
                            <span className='text-zinc-400 dark:text-zinc-600'>—</span>
                          )}
                        </td>
                        <td className='whitespace-nowrap px-3 py-3 tabular-nums text-[12px] text-zinc-500 dark:text-zinc-400'>
                          <span>
                            {m.joinedVia === 'INVITE_CODE'
                              ? isZh
                                ? '口令直通'
                                : 'Invite Code'
                              : m.joinedVia === 'FOUNDER' || m.joinedVia === 'CLAIM'
                              ? isZh
                                ? '创社 / 认领'
                                : 'Founder'
                              : isZh
                              ? '申请核准'
                              : 'Approved'}
                          </span>
                          {m.joinedAt ? (
                            <span className='ml-1.5 text-zinc-400'>
                              · {formatClubDateTime(m.joinedAt, isZh)}
                            </span>
                          ) : null}
                        </td>
                        <td className='whitespace-nowrap px-4 py-3 text-right'>
                          <div className='inline-flex items-center justify-end gap-1.5'>
                            {!viceBlocked && (
                              <button
                                type='button'
                                onClick={() => openEditDrawer(m)}
                                className='inline-flex h-7 items-center gap-1 rounded-full border border-zinc-200 bg-white px-2.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
                              >
                                <ClubIconSliders className='h-3 w-3' />
                                <span>{isZh ? '编辑档案' : 'Edit'}</span>
                              </button>
                            )}

                            {!isRowLeader && !viceBlocked && (
                              <button
                                type='button'
                                onClick={() => setRemovingMember(m)}
                                aria-label={
                                  isZh ? `移除 ${m.user.nickname}` : `Remove ${m.user.nickname}`
                                }
                                className='inline-flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400'
                              >
                                <ClubIconTrash className='h-3.5 w-3.5' />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* 编辑成员职务与实名备注抽屉 */}
      <ResponsiveSheet
        open={Boolean(editingMember)}
        onClose={() => setEditingMember(null)}
        title={
          editingMember
            ? isZh
              ? `成员档案 · ${editingMember.user.nickname}`
              : `Member CRM · ${editingMember.user.nickname}`
            : ''
        }
        subtitle={
          editingMember
            ? `@${editingMember.user.account}`
            : undefined
        }
      >
        {editingMember && (
          <form onSubmit={handleSaveMemberCrm} className='space-y-4'>
            {editingMember.memberRole === 'LEADER' ? (
              <div className='rounded-xl border border-zinc-200/80 bg-zinc-50 p-3 text-[12px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'>
                {isZh
                  ? '当前成员为现任社团长。可为其自定义对外展示头衔与实名备注；如需变更社团长，请前往「通知与换届」模块执行换届移交。'
                  : 'Current Club President. To change leadership, use the Leadership Handover section under Notices & Handover.'}
              </div>
            ) : (
              <div>
                <label
                  htmlFor={editRoleId}
                  className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
                >
                  {isZh ? '社团内权限角色' : 'Club Role'}
                </label>
                <select
                  id={editRoleId}
                  name='memberRole'
                  value={editRole}
                  onChange={(e) =>
                    setEditRole(e.target.value as 'MEMBER' | 'OFFICER' | 'VICE_LEADER')
                  }
                  className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
                >
                  <option value='MEMBER'>
                    {isZh ? '正式成员（阅读内部通知、参与活动）' : 'Member'}
                  </option>
                  <option value='OFFICER'>
                    {isZh
                      ? '骨干干事（代社团发动态、活动核销、回复问答、管理画廊）'
                      : 'Officer (Content, Events, Q&A)'}
                  </option>
                  {isLeaderOrAdmin && (
                    <option value='VICE_LEADER'>
                      {isZh
                        ? '副社长（拥有成员审批、口令重置、强提醒通知等管理权限）'
                        : 'Vice President (Full operational access)'}
                    </option>
                  )}
                </select>
              </div>
            )}

            <div>
              <label
                htmlFor={editTitleId}
                className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
              >
                {isZh ? '个性化职务头衔（公开展示于社团微标）' : 'Custom Public Title Badge'}
              </label>
              <input
                id={editTitleId}
                name='titleLabel'
                type='text'
                maxLength={40}
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                placeholder={
                  isZh
                    ? '例如：外联部长 / 首席主唱 / 竞赛组长（留空显示默认角色名）'
                    : 'e.g. Outreach Lead / Lead Vocalist (optional)'
                }
                className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
              />
            </div>

            <div>
              <label
                htmlFor={editRealNameId}
                className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
              >
                {isZh ? '班级与真实姓名备注（仅正副社长可见）' : 'Internal Class & Real Name Note'}
              </label>
              <input
                id={editRealNameId}
                name='realNameNote'
                type='text'
                maxLength={100}
                value={editRealName}
                onChange={(e) => setEditRealName(e.target.value)}
                placeholder={isZh ? '例如：高二(4)班 林知夏' : 'e.g. Grade 11 Class 4'}
                className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
              />
            </div>

            <div className='flex items-center justify-end gap-2 pt-2'>
              <button
                type='button'
                onClick={() => setEditingMember(null)}
                className='rounded-full px-4 py-2 text-[13px] font-medium text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type='submit'
                disabled={saveMemberBusy}
                className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
              >
                {saveMemberBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                <span>{isZh ? '保存修改' : 'Save Changes'}</span>
              </button>
            </div>
          </form>
        )}
      </ResponsiveSheet>

      {/* 移除成员确认模态框（默认聚焦安全取消按钮） */}
      <ResponsiveSheet
        open={Boolean(removingMember)}
        onClose={() => setRemovingMember(null)}
        title={isZh ? '确认移除该成员？' : 'Remove Member?'}
        maxWidthClass='md:max-w-[440px]'
      >
        {removingMember && (
          <div className='space-y-4'>
            <p className='text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300'>
              {isZh
                ? `即将把「${removingMember.user.nickname} (@${removingMember.user.account})」移出社团正式名册，其社团职务微标与内部通知查看权限将同步解除。`
                : `Remove "${removingMember.user.nickname}" from the formal club roster? Their role badge and internal access will be revoked.`}
            </p>
            <div className='flex items-center justify-end gap-2'>
              <button
                type='button'
                autoFocus
                onClick={() => setRemovingMember(null)}
                className='rounded-full border border-zinc-200 bg-white px-4 py-2 text-[13px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
              >
                {isZh ? '保留成员' : 'Keep Member'}
              </button>
              <button
                type='button'
                disabled={removeBusy}
                onClick={() => void handleConfirmRemove()}
                className='inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-4 py-2 text-[13px] font-medium text-white transition hover:bg-rose-700 disabled:opacity-50'
              >
                {removeBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                <span>{isZh ? '确认移出' : 'Confirm Remove'}</span>
              </button>
            </div>
          </div>
        )}
      </ResponsiveSheet>
    </div>
  );
}
