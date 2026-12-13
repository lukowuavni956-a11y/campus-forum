// src/components/admin/admin-users-table.tsx
import { useState, useEffect, useCallback } from 'react';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';
import { VerifiedBadge, resolveBadgeVariant } from '@components/ui/verified-badge';
import { AdminTableRowsSkeleton } from '@components/ui/skeleton';
import { Modal } from '@components/modal/modal';
import { ActionModal } from '@components/modal/action-modal';
import { UserAvatar } from '@components/user/user-avatar';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { isYhfBotHidden, isYhfUserLike } from '@lib/ai-bots';
import type { VerifiedType } from '@lib/types/user';

interface AdminUserItem {
  id: number;
  uid: string;
  account: string;
  nickname: string;
  avatarUrl: string;
  grade: string;
  className: string;
  publicKeyFingerprint: string;
  registerIp?: string | null;
  lastIp?: string | null;
  ipBanned?: boolean;
  sameIpAccountCount?: number;
  phoneMasked?: string | null;
  isAdmin: boolean;
  isSubAdmin?: boolean;
  isMuted: boolean;
  isBanned: boolean;
  trafficWeight?: number;
  tweetsCount?: number;
  verified: boolean;
  verifiedType: VerifiedType | null;
  isOnline: boolean;
  lastSeenAt: number;
  createdAt: number;
}

type StatusFilter = 'all' | 'online' | 'weighted' | 'sub_admin' | 'verified' | 'normal' | 'muted' | 'banned';

const USER_WEIGHT_PRESETS = [
  { value: 0, label: '0x 屏蔽推流', desc: '帖子不进推荐流（仅个人主页可见）' },
  { value: 0.1, label: '0.1x 水帖强降', desc: '大幅压低该账号在推荐流的排名，且不进精选' },
  { value: 0.3, label: '0.3x 爱水帖', desc: '明显降低该账号发帖权重，不进首页精选' },
  { value: 0.5, label: '0.5x 略微降权', desc: '轻度降低推荐权重' },
  { value: 1.0, label: '1.0x 正常', desc: '默认标准推荐权重' },
  { value: 1.5, label: '1.5x 优质作者', desc: '适度提升其好内容的推荐曝光' },
  { value: 2.0, label: '2.0x 核心创作者', desc: '显著提升其内容在推荐流中的优先级' }
];

function formatLastSeenRelative(ts: number, isZh = true): string {
  if (!ts || ts <= 0) return isZh ? '暂未记录' : 'Never';
  const diff = Math.max(0, Date.now() - ts);
  const secs = Math.floor(diff / 1000);
  if (secs < 60) return isZh ? '刚刚活跃' : 'Just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return isZh ? `${mins} 分钟前` : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return isZh ? `${hours} 小时前` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return isZh ? `${days} 天前` : `${days}d ago`;
  const months = Math.floor(days / 30);
  return isZh ? `${months} 个月前` : `${months}mo ago`;
}

function formatExactTime(ts: number): string {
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

function generateRandomPassword(length = 8): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

export function AdminUsersTable({
  presetQuery,
  onStatsRefresh
}: {
  presetQuery?: string;
  onStatsRefresh?: () => void;
}): JSX.Element {
  const { t, isZh } = useI18n();
  const { user: currentAdminUser, refreshUser } = useAuth();
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [bannedTotal, setBannedTotal] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState(presetQuery || '');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [updatingVerifyUid, setUpdatingVerifyUid] = useState<string | null>(null);
  const [selectedUids, setSelectedUids] = useState<string[]>([]);

  // 重置密码弹窗状态
  const [resetPwdTarget, setResetPwdTarget] = useState<AdminUserItem | null>(null);
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(true);
  const [resettingPassword, setResettingPassword] = useState(false);

  // 用户推荐权重弹窗状态
  const [weightTarget, setWeightTarget] = useState<AdminUserItem | null>(null);
  const [weightInput, setWeightInput] = useState<string>('1');
  const [savingWeight, setSavingWeight] = useState(false);

  useEffect(() => {
    if (presetQuery !== undefined && presetQuery !== '') {
      setQuery(presetQuery);
      setStatusFilter('all');
    }
  }, [presetQuery]);

  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    description: string;
    btnLabel: string;
    btnClass?: string;
    action: () => Promise<void>;
  } | null>(null);

  const fetchUsers = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const q = query.trim() ? `&query=${encodeURIComponent(query.trim())}` : '';
        const s = statusFilter !== 'all' ? `&status=${statusFilter}` : '';
        const res = await fetch(`/api/admin/users?page=1&limit=100${q}${s}`, {
          headers: { Accept: 'application/json' },
          credentials: 'include'
        });
        const data = await res.json();
        if (res.ok && data.success) {
          const loadedUsers: AdminUserItem[] = data.users || [];
          setUsers(loadedUsers);
          if (typeof data.bannedTotal === 'number') {
            setBannedTotal(data.bannedTotal);
          }
          const validUidSet = new Set(loadedUsers.filter((u) => !u.isAdmin).map((u) => u.uid));
          setSelectedUids((prev) => prev.filter((id) => validUidSet.has(id)));
        }
      } catch {
        if (!silent) toast.error('Failed to load users');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [query, statusFilter]
  );

  useEffect(() => {
    void fetchUsers(false);
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void fetchUsers(true);
      }
    }, 10000);
    return () => clearInterval(timer);
  }, [fetchUsers]);

  // 颁发或切换用户的 蓝V / 黑V / 金V / 无认证
  const handleSetVerification = async (
    targetUser: AdminUserItem,
    nextType: 'none' | VerifiedType
  ) => {
    const currentVariant = resolveBadgeVariant(targetUser.verified, targetUser.verifiedType);
    const effectiveNext: 'none' | VerifiedType =
      currentVariant === nextType ? 'none' : nextType;

    setUpdatingVerifyUid(targetUser.uid);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(targetUser.uid)}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ verifiedType: effectiveNext })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '认证更新失败');
      }

      const nextVerified = Boolean(data.verified);
      const nextVerifiedType: VerifiedType | null = data.verifiedType ?? null;

      toast.success(data.message || '认证状态已更新');
      setUsers((prev) =>
        prev.map((u) =>
          u.uid === targetUser.uid
            ? { ...u, verified: nextVerified, verifiedType: nextVerifiedType }
            : u
        )
      );

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('x-campus:user-verified-updated', {
            detail: {
              uid: targetUser.uid,
              verified: nextVerified,
              verifiedType: nextVerifiedType
            }
          })
        );
      }

      if (
        currentAdminUser &&
        (currentAdminUser.uid === targetUser.uid || currentAdminUser.id === targetUser.uid)
      ) {
        await refreshUser();
      }
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    } finally {
      setUpdatingVerifyUid(null);
    }
  };

  // 执行禁言或解除禁言请求
  const executeMute = async (user: AdminUserItem, nextMuted: boolean) => {
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(user.uid)}/mute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ isMuted: nextMuted })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error);
      toast.success(data.message || (nextMuted ? '已禁言用户' : '已解除禁言'));
      setUsers((prev) =>
        prev.map((u) => (u.uid === user.uid ? { ...u, isMuted: nextMuted } : u))
      );
      setConfirmModal(null);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || 'Operation failed');
    }
  };

  // 超级管理员赋予或撤销子管理员身份
  const executeSetSubAdmin = async (user: AdminUserItem, nextSubAdmin: boolean) => {
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(user.uid)}/sub-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ isSubAdmin: nextSubAdmin })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || '更新子管理员状态失败');
      toast.success(
        data.message ||
          (nextSubAdmin
            ? `已赋予 @${user.account} 子管理员权限`
            : `已撤销 @${user.account} 的子管理员权限`)
      );
      setUsers((prev) =>
        prev.map((u) => (u.uid === user.uid ? { ...u, isSubAdmin: nextSubAdmin } : u))
      );
      setConfirmModal(null);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    }
  };

  // 执行封禁或解除封禁请求（可选清空全部发帖）
  const executeBan = async (user: AdminUserItem, nextBanned: boolean, deletePosts = false) => {
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(user.uid)}/ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ isBanned: nextBanned, deletePosts })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error);
      toast.success(data.message || (nextBanned ? '已封禁账号' : '已解除封禁与限制'));
      setUsers((prev) =>
        prev.map((u) =>
          u.uid === user.uid
            ? {
                ...u,
                isBanned: nextBanned,
                isSubAdmin: nextBanned ? false : u.isSubAdmin,
                isOnline: nextBanned ? false : u.isOnline,
                isMuted: !nextBanned ? false : u.isMuted
              }
            : u
        )
      );
      setConfirmModal(null);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || 'Operation failed');
    }
  };

  // 一键封禁用户关联 IP 并级联清理同 IP 账号与刷屏动态
  const executeBanUserIp = async (user: AdminUserItem, forceOwnIp = false) => {
    const targetIp = user.lastIp || user.registerIp || '';
    try {
      const res = await fetch('/api/admin/ips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          ip: targetIp || undefined,
          targetUid: user.uid,
          reason: `关联违规账号 @${user.account} 批量注册/刷屏`,
          banUsers: true,
          deletePosts: true,
          forceOwnIp
        })
      });
      const data = await res.json();
      if (res.status === 409 && data.code === 'MATCHES_ADMIN_OWN_IP') {
        setConfirmModal({
          title: '⚠️ 该用户与您处于同一网络出口 IP',
          description:
            data.error ||
            '该 IP 与您当前网络出口相同。您的超管账号不受影响，是否仍要强制封禁该出口 IP？',
          btnLabel: '仍要强制封禁 IP',
          btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
          action: () => executeBanUserIp(user, true)
        });
        return;
      }
      if (!res.ok || !data.success) throw new Error(data.error || '封禁 IP 失败');
      toast.success(data.message || '已封禁该 IP 并清理关联账号与动态');
      setConfirmModal(null);
      await fetchUsers(true);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '封禁 IP 失败');
    }
  };

  const executeUnbanUserIp = async (ip: string) => {
    try {
      const res = await fetch('/api/admin/ips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'unban', ip })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || '解封 IP 失败');
      toast.success(data.message || `已解封 IP ${ip}`);
      await fetchUsers(true);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '解封 IP 失败');
    }
  };

  // 打开管理员重置密码弹窗（默认预填随机 8 位易读密码，也可手动输入）
  const openResetPasswordModal = (user: AdminUserItem) => {
    setResetPwdTarget(user);
    setNewPasswordInput(generateRandomPassword(8));
    setShowNewPassword(true);
  };

  // 提交管理员重置密码
  const handleConfirmResetPassword = async () => {
    if (!resetPwdTarget) return;
    const trimmed = newPasswordInput.trim();
    if (trimmed.length < 6 || trimmed.length > 64) {
      toast.error(isZh ? '新密码长度需在 6 至 64 个字符之间' : 'Password must be 6-64 characters');
      return;
    }

    setResettingPassword(true);
    try {
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(resetPwdTarget.uid)}/reset-password`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ newPassword: trimmed })
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '重置密码失败');
      }

      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(trimmed);
          copied = true;
        }
      } catch {}

      toast.success(
        copied
          ? `已重置 @${resetPwdTarget.account} 的密码，新密码已自动复制到剪贴板`
          : data.message || `已重置 @${resetPwdTarget.account} 的密码`
      );
      setResetPwdTarget(null);
      setNewPasswordInput('');
      await fetchUsers(true);
    } catch (err: any) {
      toast.error(err.message || '重置密码失败');
    } finally {
      setResettingPassword(false);
    }
  };

  // 永久删除单个普通账号
  const executeDeleteUser = async (user: AdminUserItem) => {
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(user.uid)}/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '删除账号失败');
      }
      toast.success(data.message || `已永久删除账号 @${user.account}`);
      setUsers((prev) => prev.filter((u) => u.uid !== user.uid));
      setSelectedUids((prev) => prev.filter((id) => id !== user.uid));
      if (user.isBanned) {
        setBannedTotal((prev) => Math.max(0, prev - 1));
      }
      setConfirmModal(null);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '删除账号失败');
    }
  };

  // 批量删除选中账号 或 一键删除全部已封禁账号
  const executeBatchDeleteUsers = async (options: { uids?: string[]; deleteAllBanned?: boolean }) => {
    try {
      const res = await fetch('/api/admin/users/batch/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(options)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '批量删除账号失败');
      }
      toast.success(data.message || `已成功批量删除 ${data.deletedUsersCount || 0} 个账号`);
      setSelectedUids([]);
      setConfirmModal(null);
      await fetchUsers(true);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '批量删除账号失败');
    }
  };

  const selectableUsers = users.filter((u) => !u.isAdmin);
  const allSelectableChecked =
    selectableUsers.length > 0 && selectableUsers.every((u) => selectedUids.includes(u.uid));

  const toggleSelectAll = () => {
    if (allSelectableChecked) {
      setSelectedUids([]);
    } else {
      setSelectedUids(selectableUsers.map((u) => u.uid));
    }
  };

  const toggleSelectOne = (uid: string) => {
    setSelectedUids((prev) =>
      prev.includes(uid) ? prev.filter((item) => item !== uid) : [...prev, uid]
    );
  };

  const toggleMute = (user: AdminUserItem) => {
    const nextMuted = !user.isMuted;
    if (!nextMuted) {
      void executeMute(user, false);
      return;
    }
    setConfirmModal({
      title: isZh ? `确认禁言用户 @${user.account}？` : `Mute @${user.account}?`,
      description: isZh
        ? '被禁言后该用户将无法发布帖子或评论。'
        : 'User will be forbidden from posting tweets.',
      btnLabel: isZh ? '确认禁言' : 'Mute',
      btnClass: 'bg-amber-600 hover:bg-amber-700 text-white',
      action: () => executeMute(user, true)
    });
  };

  const toggleBan = (user: AdminUserItem) => {
    const nextBanned = !user.isBanned;
    if (!nextBanned) {
      void executeBan(user, false);
      return;
    }
    setConfirmModal({
      title: isZh ? `⚠️ 警告：确认永久封禁账号 @${user.account}？` : `Ban @${user.account}?`,
      description: isZh
        ? '封禁后用户将强制无法登录，其所有发帖发信请求将被 HTTP 403 严格拦截！'
        : 'User account will be banned.',
      btnLabel: isZh ? '立即封禁' : 'Ban Account',
      btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
      action: () => executeBan(user, true)
    });
  };

  const openWeightModal = (target: AdminUserItem) => {
    const current = target.trafficWeight != null ? Number(target.trafficWeight) : 1.0;
    setWeightTarget(target);
    setWeightInput(String(current));
  };

  const handleSaveUserWeight = async (overrideWeight?: number) => {
    if (!weightTarget) return;
    const rawVal = overrideWeight !== undefined ? overrideWeight : Number(weightInput);
    if (!Number.isFinite(rawVal) || rawVal < 0 || rawVal > 10) {
      toast.error(isZh ? '权重需在 0 ~ 10 之间' : 'Weight must be between 0 and 10');
      return;
    }
    const nextWeight = Number(rawVal.toFixed(2));
    setSavingWeight(true);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(weightTarget.uid)}/weight`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ trafficWeight: nextWeight })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '更新权重失败');
      }
      toast.success(data.message || `权重已设为 ${nextWeight}x`);
      setUsers((prev) =>
        prev.map((u) => (u.uid === weightTarget.uid ? { ...u, trafficWeight: nextWeight } : u))
      );
      setWeightTarget(null);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    } finally {
      setSavingWeight(false);
    }
  };

  const filterTabs: Array<{ id: StatusFilter; label: string }> = [
    { id: 'all', label: isZh ? '全部' : 'All' },
    { id: 'online', label: isZh ? '● 当前在线' : '● Online' },
    { id: 'weighted', label: isZh ? '⚖️ 已调权' : 'Weighted' },
    { id: 'sub_admin', label: isZh ? '🛡️ 子管理员' : 'Sub-Admin' },
    { id: 'verified', label: isZh ? '已认证 V' : 'Verified' },
    { id: 'normal', label: isZh ? '正常' : 'Normal' },
    { id: 'muted', label: isZh ? '禁言' : 'Muted' },
    { id: 'banned', label: isZh ? '封禁' : 'Banned' }
  ];

  return (
    <div className='flex flex-col gap-4 p-4'>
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
            focusOnMainBtn
            action={confirmModal.action}
            closeModal={() => setConfirmModal(null)}
          />
        </Modal>
      )}

      {/* 用户推荐权重设置弹窗 */}
      {weightTarget && (
        <Modal
          className='flex items-center justify-center p-4'
          modalClassName='max-w-md bg-main-background w-full p-6 rounded-2xl border border-light-border dark:border-dark-border shadow-2xl'
          open={!!weightTarget}
          closeModal={() => {
            if (!savingWeight) setWeightTarget(null);
          }}
        >
          <div className='flex flex-col gap-4'>
            <div className='flex items-center justify-between border-b border-light-border dark:border-dark-border pb-3'>
              <div className='flex items-center gap-2 font-extrabold text-base text-light-primary dark:text-dark-primary'>
                <HeroIcon iconName='AdjustmentsHorizontalIcon' className='h-5 w-5 text-main-accent' />
                <span>{isZh ? '设置用户推荐流权重' : 'Set User Recommendation Weight'}</span>
              </div>
              <button
                type='button'
                disabled={savingWeight}
                onClick={() => setWeightTarget(null)}
                className='rounded-full p-1 text-light-secondary hover:bg-main-sidebar-background hover:text-light-primary dark:hover:text-dark-primary transition'
              >
                <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
              </button>
            </div>

            <div className='flex items-center gap-3 rounded-xl bg-main-sidebar-background p-3 border border-light-border dark:border-dark-border'>
              <UserAvatar
                src={weightTarget.avatarUrl}
                alt={weightTarget.nickname}
                username={weightTarget.account}
                size={38}
              />
              <div className='flex flex-col min-w-0'>
                <span className='font-bold text-sm text-light-primary dark:text-dark-primary truncate'>
                  {weightTarget.nickname}
                </span>
                <span className='text-xs text-light-secondary dark:text-dark-secondary font-mono'>
                  @{weightTarget.account} · UID {weightTarget.uid}
                  {typeof weightTarget.tweetsCount === 'number' ? ` · ${weightTarget.tweetsCount} 帖` : ''}
                </span>
              </div>
            </div>

            <div className='flex flex-col gap-2'>
              <span className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
                {isZh ? '快捷档位（点一下即可选中，降权后该账号发帖将大幅压低且不进首页精选）' : 'Quick presets'}
              </span>
              <div className='grid grid-cols-2 gap-1.5'>
                {USER_WEIGHT_PRESETS.map((preset) => {
                  const isActive = Math.abs(Number(weightInput) - preset.value) < 0.001;
                  return (
                    <button
                      key={preset.value}
                      type='button'
                      disabled={savingWeight}
                      onClick={() => setWeightInput(String(preset.value))}
                      title={preset.desc}
                      className={cn(
                        'flex flex-col items-start rounded-xl border px-2.5 py-2 text-left transition',
                        isActive
                          ? 'border-main-accent bg-main-accent/12 text-main-accent'
                          : 'border-light-border dark:border-dark-border hover:bg-main-sidebar-background text-light-primary dark:text-dark-primary'
                      )}
                    >
                      <span className='text-xs font-extrabold'>{preset.label}</span>
                      <span className='text-[10px] leading-tight text-light-secondary dark:text-dark-secondary mt-0.5 line-clamp-1'>
                        {preset.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className='flex flex-col gap-1.5'>
              <label className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
                {isZh ? '自定义权重倍率（0 ~ 10，默认 1.0）' : 'Custom weight (0 - 10, default 1.0)'}
              </label>
              <input
                type='number'
                step='0.05'
                min={0}
                max={10}
                value={weightInput}
                onChange={(e) => setWeightInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !savingWeight) {
                    e.preventDefault();
                    void handleSaveUserWeight();
                  }
                }}
                className='w-full rounded-xl bg-main-sidebar-background px-3.5 py-2 font-mono text-sm font-bold text-light-primary dark:text-dark-primary outline-none border border-light-border dark:border-dark-border focus:border-main-accent'
              />
              <p className='text-[11px] leading-relaxed text-light-secondary dark:text-dark-secondary'>
                {isZh
                  ? '说明：对该用户发布的所有主帖（含匿名帖）即时生效，不影响其个人主页展示，且对方无感知。'
                  : 'Applies immediately to all top-level posts by this user (including anonymous posts) in discovery feeds.'}
              </p>
            </div>

            <div className='flex items-center justify-end gap-2 pt-1'>
              <button
                type='button'
                disabled={savingWeight}
                onClick={() => setWeightTarget(null)}
                className='rounded-full border border-light-border dark:border-dark-border px-4 py-2 text-xs font-bold text-light-primary dark:text-dark-primary hover:bg-main-sidebar-background transition'
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type='button'
                disabled={savingWeight}
                onClick={() => void handleSaveUserWeight()}
                className='rounded-full bg-main-accent px-5 py-2 text-xs font-extrabold text-white hover:opacity-90 disabled:opacity-40 transition'
              >
                {savingWeight ? (isZh ? '保存中...' : 'Saving...') : isZh ? '保存权重' : 'Save Weight'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* 管理员重置账号密码弹窗 */}
      {resetPwdTarget && (
        <Modal
          modalClassName='max-w-md bg-main-background w-full p-6 rounded-2xl border border-light-border dark:border-dark-border shadow-xl'
          open={!!resetPwdTarget}
          closeModal={() => {
            if (!resettingPassword) setResetPwdTarget(null);
          }}
        >
          <div className='flex flex-col gap-4'>
            <div className='flex items-center justify-between'>
              <div className='flex items-center gap-2 font-extrabold text-lg text-light-primary dark:text-dark-primary'>
                <HeroIcon iconName='KeyIcon' className='h-5 w-5 text-main-accent' />
                <span>{isZh ? '重置用户登录密码' : 'Reset Account Password'}</span>
              </div>
              <button
                type='button'
                disabled={resettingPassword}
                onClick={() => setResetPwdTarget(null)}
                className='rounded-full p-1 text-light-secondary hover:bg-main-sidebar-background hover:text-light-primary dark:hover:text-dark-primary transition'
              >
                <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
              </button>
            </div>

            <div className='flex items-center gap-3 rounded-xl bg-main-sidebar-background p-3 border border-light-border dark:border-dark-border'>
              <UserAvatar
                src={resetPwdTarget.avatarUrl}
                alt={resetPwdTarget.nickname}
                username={resetPwdTarget.account}
                size={40}
              />
              <div className='flex flex-col min-w-0'>
                <span className='font-bold text-sm text-light-primary dark:text-dark-primary truncate'>
                  {resetPwdTarget.nickname}
                </span>
                <span className='text-xs text-light-secondary dark:text-dark-secondary font-mono'>
                  @{resetPwdTarget.account} · UID {resetPwdTarget.uid}
                </span>
              </div>
            </div>

            <div className='flex flex-col gap-2'>
              <div className='flex items-center justify-between text-xs font-bold text-light-secondary dark:text-dark-secondary'>
                <span>{isZh ? '设置新登录密码（6 ~ 64 位）' : 'New Password (6-64 chars)'}</span>
                <div className='flex items-center gap-2'>
                  <button
                    type='button'
                    onClick={() => setNewPasswordInput(generateRandomPassword(8))}
                    className='inline-flex items-center gap-1 text-main-accent hover:underline'
                  >
                    <HeroIcon iconName='SparklesIcon' className='h-3.5 w-3.5' />
                    <span>{isZh ? '随机生成8位密码' : 'Random 8-char'}</span>
                  </button>
                  <button
                    type='button'
                    onClick={() => {
                      const val = newPasswordInput.trim();
                      if (!val) return;
                      navigator.clipboard?.writeText(val);
                      toast.success(isZh ? '已复制密码' : 'Password copied');
                    }}
                    className='inline-flex items-center gap-1 text-light-primary dark:text-dark-primary hover:text-main-accent'
                  >
                    <HeroIcon iconName='ClipboardDocumentIcon' className='h-3.5 w-3.5' />
                    <span>{isZh ? '复制' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              <div className='relative'>
                <input
                  type={showNewPassword ? 'text' : 'password'}
                  value={newPasswordInput}
                  onChange={(e) => setNewPasswordInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !resettingPassword) {
                      e.preventDefault();
                      void handleConfirmResetPassword();
                    }
                  }}
                  placeholder={isZh ? '输入或随机生成新密码...' : 'Enter new password...'}
                  autoFocus
                  className='w-full rounded-xl bg-main-sidebar-background px-3.5 py-2.5 pr-10 font-mono text-sm text-light-primary dark:text-dark-primary outline-none border border-light-border dark:border-dark-border focus:border-main-accent'
                />
                <button
                  type='button'
                  onClick={() => setShowNewPassword((v) => !v)}
                  className='absolute right-3 top-2.5 text-light-secondary hover:text-light-primary dark:hover:text-dark-primary'
                  title={showNewPassword ? '隐藏密码' : '显示密码'}
                >
                  <HeroIcon
                    iconName={showNewPassword ? 'EyeSlashIcon' : 'EyeIcon'}
                    className='h-4 w-4'
                  />
                </button>
              </div>

              <p className='text-[11px] leading-relaxed text-light-secondary dark:text-dark-secondary'>
                {isZh
                  ? '提示：重置后该账号此前已登录的所有手机/电脑将立即强制下线，需使用新密码重新登录；其端到端加密聊天 PIN 码不受影响。'
                  : 'Existing logged-in sessions for this account will be invalidated immediately.'}
              </p>
            </div>

            <div className='flex items-center justify-end gap-2 pt-1'>
              <button
                type='button'
                disabled={resettingPassword}
                onClick={() => setResetPwdTarget(null)}
                className='rounded-full border border-light-border dark:border-dark-border px-4 py-2 text-xs font-bold text-light-primary dark:text-dark-primary hover:bg-main-sidebar-background transition'
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type='button'
                disabled={resettingPassword || newPasswordInput.trim().length < 6}
                onClick={() => void handleConfirmResetPassword()}
                className='rounded-full bg-main-accent px-5 py-2 text-xs font-extrabold text-white hover:opacity-90 disabled:opacity-40 transition'
              >
                {resettingPassword
                  ? isZh
                    ? '重置中...'
                    : 'Resetting...'
                  : isZh
                  ? '复制密码并确认重置'
                  : 'Copy & Reset Password'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* 搜索过滤条 */}
      <div className='flex flex-col lg:flex-row gap-3 justify-between items-stretch lg:items-center'>
        <div className='relative w-full lg:w-96'>
          <HeroIcon
            iconName='MagnifyingGlassIcon'
            className='absolute left-3 top-2.5 h-4 w-4 text-light-secondary dark:text-dark-secondary'
          />
          <input
            type='text'
            placeholder={
              isZh
                ? '按 UID / 账号 / 昵称 / 班级 / IP 检索...'
                : 'Search by UID / Account / Class / IP...'
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className='w-full rounded-full bg-main-sidebar-background py-2 pl-9 pr-8 text-sm outline-none border border-light-border dark:border-dark-border focus:border-main-accent'
          />
          {query && (
            <button
              type='button'
              onClick={() => setQuery('')}
              className='absolute right-2.5 top-2 rounded-full p-0.5 text-light-secondary hover:text-light-primary dark:hover:text-dark-primary'
              title='清空搜索'
            >
              <HeroIcon iconName='XMarkIcon' className='h-4 w-4' />
            </button>
          )}
        </div>

        {/* 状态过滤 Tab */}
        <div className='flex flex-wrap gap-1 bg-main-sidebar-background p-1 rounded-2xl sm:rounded-full border border-light-border dark:border-dark-border text-xs font-bold'>
          {filterTabs.map((item) => (
            <button
              key={item.id}
              type='button'
              onClick={() => setStatusFilter(item.id)}
              className={cn(
                'px-3 py-1.5 rounded-full transition',
                statusFilter === item.id
                  ? 'bg-[#0F1419] text-white dark:bg-white dark:text-[#0F1419] shadow-sm'
                  : 'text-light-secondary dark:text-dark-secondary hover:text-light-primary dark:hover:text-dark-primary'
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* 批量删除与一键清理封禁号工具栏 */}
      {(selectedUids.length > 0 || bannedTotal > 0) && (
        <div className='flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background/70 px-3.5 py-2.5 text-xs'>
          <div className='flex flex-wrap items-center gap-2'>
            {selectedUids.length > 0 ? (
              <>
                <span className='rounded-full bg-main-accent/15 px-2.5 py-1 font-bold text-main-accent'>
                  {isZh ? `已勾选 ${selectedUids.length} 个账号` : `${selectedUids.length} selected`}
                </span>
                <button
                  type='button'
                  onClick={() => setSelectedUids([])}
                  className='text-light-secondary hover:text-light-primary dark:hover:text-dark-primary font-semibold underline'
                >
                  {isZh ? '取消选择' : 'Clear'}
                </button>
                <button
                  type='button'
                  onClick={() =>
                    setConfirmModal({
                      title: isZh
                        ? `⚠️ 确认永久删除选中的 ${selectedUids.length} 个账号？`
                        : `Delete ${selectedUids.length} accounts?`,
                      description: isZh
                        ? `将从数据库彻底删除这 ${selectedUids.length} 个账号及其全部帖子、评论回复、互动和私信记录，账号名立即释放。此操作不可恢复！`
                        : 'Selected accounts and all associated posts/messages will be permanently deleted.',
                      btnLabel: isZh
                        ? `永久删除 (${selectedUids.length})`
                        : `Delete (${selectedUids.length})`,
                      btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
                      action: () => executeBatchDeleteUsers({ uids: selectedUids })
                    })
                  }
                  className='inline-flex items-center gap-1 rounded-full bg-accent-red px-3 py-1 font-extrabold text-white hover:opacity-90 transition'
                >
                  <HeroIcon iconName='TrashIcon' className='h-3.5 w-3.5' />
                  <span>
                    {isZh
                      ? `批量删除选中账号 (${selectedUids.length})`
                      : `Delete Selected (${selectedUids.length})`}
                  </span>
                </button>
              </>
            ) : (
              <span className='text-light-secondary dark:text-dark-secondary'>
                {isZh
                  ? '可勾选表格左侧复选框进行批量删除，或一键彻底清理所有已封禁违规号'
                  : 'Select rows on the left for batch deletion'}
              </span>
            )}
          </div>

          {bannedTotal > 0 && (
            <button
              type='button'
              onClick={() =>
                setConfirmModal({
                  title: isZh
                    ? `🧹 确认彻底清除全部 ${bannedTotal} 个已封禁账号？`
                    : `Purge all ${bannedTotal} banned accounts?`,
                  description: isZh
                    ? `将一次性永久注销并删除当前处于「已封禁」状态的全部 ${bannedTotal} 个普通账号，同步清空其所有残留帖子、评论、点赞关注与私信记录（超级管理员不受影响）。此操作不可撤销！`
                    : `Permanently delete all ${bannedTotal} banned accounts and their data.`,
                  btnLabel: isZh
                    ? `确认清除全部封禁号 (${bannedTotal})`
                    : `Purge Banned (${bannedTotal})`,
                  btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
                  action: () => executeBatchDeleteUsers({ deleteAllBanned: true })
                })
              }
              className='inline-flex items-center gap-1.5 rounded-full border border-accent-red/60 bg-accent-red/10 px-3 py-1 font-bold text-accent-red hover:bg-accent-red hover:text-white transition'
            >
              <HeroIcon iconName='TrashIcon' className='h-3.5 w-3.5' />
              <span>
                {isZh
                  ? `一键彻底删除全部已封禁账号 (${bannedTotal})`
                  : `Purge All Banned (${bannedTotal})`}
              </span>
            </button>
          )}
        </div>
      )}

      {/* 用户表格 */}
      <div className='overflow-x-auto rounded-2xl border border-light-border dark:border-dark-border'>
        <table className='w-full text-left text-sm'>
          <thead className='bg-main-sidebar-background border-b border-light-border dark:border-dark-border text-xs font-bold text-light-secondary dark:text-dark-secondary whitespace-nowrap'>
            <tr>
              <th className='px-2 py-2.5 w-8'>
                <input
                  type='checkbox'
                  checked={allSelectableChecked}
                  disabled={selectableUsers.length === 0}
                  onChange={toggleSelectAll}
                  title={isZh ? '全选本页普通账号' : 'Select all'}
                  className='h-4 w-4 rounded accent-main-accent cursor-pointer disabled:opacity-40'
                />
              </th>
              <th className='px-2 py-2.5'>{isZh ? '用户画像 / 档案' : 'User / Campus'}</th>
              <th className='px-2 py-2.5'>{isZh ? '在线状态 / 网络 IP' : 'Presence / IP'}</th>
              <th className='px-2 py-2.5'>{isZh ? '颁发 V 认证' : 'V Badge'}</th>
              <th className='px-2 py-2.5'>{isZh ? '状态' : 'Status'}</th>
              <th className='px-2 py-2.5 text-right'>{isZh ? '管理管控' : 'Actions'}</th>
            </tr>
          </thead>
          <tbody className='divide-y divide-light-border dark:divide-dark-border'>
            {loading ? (
              <AdminTableRowsSkeleton cols={6} rows={6} />
            ) : (isYhfBotHidden() ? users.filter((u) => !isYhfUserLike(u)) : users).length === 0 ? (
              <tr>
                <td colSpan={6} className='p-8 text-center text-light-secondary dark:text-dark-secondary'>
                  {isZh ? '没有找到符合条件的用户' : 'No users found'}
                </td>
              </tr>
            ) : (
              (isYhfBotHidden() ? users.filter((u) => !isYhfUserLike(u)) : users).map((u) => {
                const activeBadge = resolveBadgeVariant(u.verified, u.verifiedType);
                const isUpdatingV = updatingVerifyUid === u.uid;
                const isSelected = selectedUids.includes(u.uid);

                return (
                  <tr
                    key={u.uid}
                    className={cn(
                      'hover:bg-light-primary/5 dark:hover:bg-dark-primary/5 transition',
                      isSelected && 'bg-main-accent/5'
                    )}
                  >
                    {/* 0. 多选框 */}
                    <td className='px-2 py-2.5 w-8'>
                      <input
                        type='checkbox'
                        disabled={u.isAdmin}
                        checked={isSelected}
                        onChange={() => toggleSelectOne(u.uid)}
                        className='h-4 w-4 rounded accent-main-accent cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed'
                      />
                    </td>
                    {/* 1. 用户画像 + UID + 校园档案 */}
                    <td className='px-2 py-2.5 max-w-[210px]'>
                      <div className='flex items-center gap-2'>
                        <div className='relative shrink-0'>
                          <UserAvatar
                            src={u.avatarUrl}
                            alt={u.nickname}
                            username={u.account}
                            size={34}
                          />
                          <span
                            title={u.isOnline ? '当前在线' : '离线'}
                            className={cn(
                              'absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white dark:ring-black',
                              u.isOnline ? 'bg-accent-green' : 'bg-zinc-400/70 dark:bg-zinc-600'
                            )}
                          />
                        </div>
                        <div className='flex flex-col min-w-0'>
                          <div className='flex items-center gap-1 font-bold text-light-primary dark:text-dark-primary'>
                            <span className='truncate max-w-[105px]'>{u.nickname}</span>
                            <VerifiedBadge
                              verified={u.verified}
                              verifiedType={u.verifiedType}
                              className='h-4 w-4'
                            />
                            {u.isAdmin && (
                              <span className='text-[10px] bg-amber-500/20 text-amber-600 dark:text-amber-400 px-1.5 py-0.5 rounded-full shrink-0'>
                                ADMIN
                              </span>
                            )}
                            {!u.isAdmin && u.isSubAdmin && (
                              <span className='text-[10px] bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 px-1.5 py-0.5 rounded-full font-extrabold shrink-0'>
                                子管理员
                              </span>
                            )}
                          </div>
                          <div className='truncate text-[11px] text-light-secondary dark:text-dark-secondary'>
                            <span>@{u.account}</span>
                            <span className='mx-1'>·</span>
                            <span className='font-mono text-[10px]'>{u.uid}</span>
                            {typeof u.tweetsCount === 'number' && u.tweetsCount > 0 && (
                              <>
                                <span className='mx-1'>·</span>
                                <span className='text-[10px]'>{u.tweetsCount}帖</span>
                              </>
                            )}
                          </div>
                          {(u.grade || u.className) && (
                            <div className='truncate text-[10px] text-light-secondary/80 dark:text-dark-secondary/80'>
                              {[u.grade, u.className].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* 2. 在线状态 & 最后一次上线 & 网络 IP */}
                    <td className='px-2 py-2.5 text-xs max-w-[175px]'>
                      {u.isOnline ? (
                        <div className='flex flex-col gap-0.5'>
                          <span className='inline-flex w-fit items-center gap-1 rounded-full bg-accent-green/12 px-2 py-0.5 text-[11px] font-bold text-accent-green whitespace-nowrap'>
                            <span className='h-1.5 w-1.5 rounded-full bg-accent-green animate-pulse' />
                            <span>{isZh ? '当前在线' : 'Online'}</span>
                          </span>
                          <span className='font-mono text-[10px] text-light-secondary dark:text-dark-secondary pl-0.5 whitespace-nowrap'>
                            {formatExactTime(u.lastSeenAt)}
                          </span>
                        </div>
                      ) : (
                        <div className='flex flex-col gap-0.5'>
                          <span className='font-bold text-light-primary dark:text-dark-primary whitespace-nowrap'>
                            {formatLastSeenRelative(u.lastSeenAt, isZh)}
                          </span>
                          <span className='font-mono text-[10px] text-light-secondary dark:text-dark-secondary whitespace-nowrap'>
                            {formatExactTime(u.lastSeenAt)}
                          </span>
                        </div>
                      )}
                      {(u.lastIp || u.registerIp) && (
                        <div className='mt-1 flex flex-wrap items-center gap-1'>
                          <button
                            type='button'
                            onClick={() => setQuery(u.lastIp || u.registerIp || '')}
                            className='rounded bg-main-sidebar-background border border-light-border dark:border-dark-border px-1.5 py-0.5 font-mono text-[10px] font-bold text-light-primary dark:text-dark-primary hover:border-main-accent hover:text-main-accent transition whitespace-nowrap'
                            title={`点击筛选同 IP 账号（注册IP: ${u.registerIp || '--'} / 最近IP: ${u.lastIp || '--'}）`}
                          >
                            IP: {u.lastIp || u.registerIp}
                          </button>
                          {(u.sameIpAccountCount || 0) >= 3 && (
                            <span className='rounded-full bg-accent-red/15 px-1.5 py-0.5 text-[10px] font-bold text-accent-red whitespace-nowrap'>
                              同IP {u.sameIpAccountCount}号
                            </span>
                          )}
                          {u.ipBanned && (
                            <span className='rounded-full bg-accent-red px-1.5 py-0.5 text-[10px] font-bold text-white whitespace-nowrap'>
                              IP已封
                            </span>
                          )}
                        </div>
                      )}
                      {u.phoneMasked && (
                        <div className='mt-1'>
                          <span
                            className='inline-flex items-center rounded bg-accent-green/12 px-1.5 py-0.5 font-mono text-[10px] font-bold text-accent-green whitespace-nowrap'
                            title={isZh ? '已绑定手机号（脱敏显示）' : 'Phone bound (masked)'}
                          >
                            📱 {u.phoneMasked}
                          </span>
                        </div>
                      )}
                    </td>

                    {/* 3. 颁发蓝V / 黑V / 金V 认证 */}
                    <td className='px-2 py-2.5 whitespace-nowrap'>
                      <div className='inline-flex items-center gap-0.5 rounded-full bg-main-sidebar-background p-0.5 border border-light-border dark:border-dark-border'>
                        <button
                          type='button'
                          disabled={isUpdatingV}
                          onClick={() => void handleSetVerification(u, 'none')}
                          title='取消认证'
                          className={cn(
                            'px-1.5 py-0.5 rounded-full text-[11px] font-bold transition',
                            !activeBadge
                              ? 'bg-[#0F1419] text-white dark:bg-white dark:text-[#0F1419]'
                              : 'text-light-secondary dark:text-dark-secondary hover:text-light-primary dark:hover:text-dark-primary'
                          )}
                        >
                          {isZh ? '无' : 'None'}
                        </button>

                        <button
                          type='button'
                          disabled={isUpdatingV}
                          onClick={() => void handleSetVerification(u, 'blue')}
                          title='颁发/取消 蓝V认证'
                          className={cn(
                            'inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-bold transition',
                            activeBadge === 'blue'
                              ? 'bg-[#1D9BF0]/15 text-[#1D9BF0] ring-1 ring-[#1D9BF0]'
                              : 'text-light-secondary dark:text-dark-secondary hover:bg-[#1D9BF0]/10 hover:text-[#1D9BF0]'
                          )}
                        >
                          <VerifiedBadge verifiedType='blue' className='h-3.5 w-3.5' />
                          <span>{isZh ? '蓝V' : 'Blue'}</span>
                        </button>

                        <button
                          type='button'
                          disabled={isUpdatingV}
                          onClick={() => void handleSetVerification(u, 'black')}
                          title='颁发/取消 黑V认证'
                          className={cn(
                            'inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-bold transition',
                            activeBadge === 'black'
                              ? 'bg-[#0F1419]/12 text-[#0F1419] ring-1 ring-[#0F1419] dark:bg-white/15 dark:text-white dark:ring-white/80'
                              : 'text-light-secondary dark:text-dark-secondary hover:bg-light-primary/10 dark:hover:bg-white/10'
                          )}
                        >
                          <VerifiedBadge verifiedType='black' className='h-3.5 w-3.5' />
                          <span>{isZh ? '黑V' : 'Black'}</span>
                        </button>

                        <button
                          type='button'
                          disabled={isUpdatingV}
                          onClick={() => void handleSetVerification(u, 'gold')}
                          title='颁发/取消 金V认证'
                          className={cn(
                            'inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-bold transition',
                            activeBadge === 'gold'
                              ? 'bg-amber-500/20 text-amber-600 dark:text-amber-400 ring-1 ring-amber-500'
                              : 'text-light-secondary dark:text-dark-secondary hover:bg-amber-500/10 hover:text-amber-600 dark:hover:text-amber-400'
                          )}
                        >
                          <VerifiedBadge verifiedType='gold' className='h-3.5 w-3.5' />
                          <span>{isZh ? '金V' : 'Gold'}</span>
                        </button>
                      </div>
                    </td>

                    {/* 5. 账号状态与推荐权重 */}
                    <td className='px-2 py-2.5 text-xs whitespace-nowrap'>
                      <div className='flex flex-col items-start gap-1'>
                        {u.isBanned ? (
                          <span className='bg-accent-red/10 text-accent-red px-2 py-0.5 rounded-full font-bold'>
                            {isZh ? '已封禁' : 'Banned'}
                          </span>
                        ) : u.isMuted ? (
                          <span className='bg-amber-500/10 text-amber-600 dark:text-amber-400 px-2 py-0.5 rounded-full font-bold'>
                            {isZh ? '已禁言' : 'Muted'}
                          </span>
                        ) : (
                          <span className='bg-accent-green/10 text-accent-green px-2 py-0.5 rounded-full font-bold'>
                            {isZh ? '正常' : 'Normal'}
                          </span>
                        )}
                        {(() => {
                          const w = u.trafficWeight != null ? Number(u.trafficWeight) : 1.0;
                          const isDown = w < 1.0;
                          const isUp = w > 1.0;
                          return (
                            <button
                              type='button'
                              onClick={() => openWeightModal(u)}
                              title={isZh ? '点击调整该用户的推荐流发帖权重' : 'Adjust recommendation weight'}
                              className={cn(
                                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-extrabold font-mono border transition',
                                w === 0
                                  ? 'bg-accent-red/15 border-accent-red/50 text-accent-red hover:bg-accent-red hover:text-white'
                                  : isDown
                                  ? 'bg-amber-500/15 border-amber-500/50 text-amber-600 dark:text-amber-400 hover:bg-amber-500 hover:text-white'
                                  : isUp
                                  ? 'bg-main-accent/15 border-main-accent/50 text-main-accent hover:bg-main-accent hover:text-white'
                                  : 'bg-main-sidebar-background border-light-border dark:border-dark-border text-light-secondary dark:text-dark-secondary hover:border-main-accent hover:text-main-accent'
                              )}
                            >
                              <span>⚖️</span>
                              <span>
                                {w === 0
                                  ? isZh
                                    ? '0x 屏蔽'
                                    : '0x Hidden'
                                  : `${w}x${isDown ? (isZh ? ' 降权' : '') : isUp ? (isZh ? ' 加权' : '') : ''}`}
                              </span>
                            </button>
                          );
                        })()}
                      </div>
                    </td>

                    {/* 6. 管理管控（紧凑双列网格，避免 1366px 笔记本视口右侧截断） */}
                    <td className='px-2.5 py-2.5 text-right min-w-[196px]'>
                      <div className='grid grid-cols-2 gap-1.5 w-[188px] ml-auto'>
                        {!u.isAdmin &&
                          !u.isBanned &&
                          u.uid !== '10000002' &&
                          u.uid !== '10000003' && (
                            <button
                              type='button'
                              onClick={() =>
                                setConfirmModal({
                                  title: u.isSubAdmin
                                    ? isZh
                                      ? `撤销 @${u.account} 的子管理员权限？`
                                      : `Revoke Sub-Admin from @${u.account}?`
                                    : isZh
                                    ? `🛡️ 赋予 @${u.account} 子管理员权限？`
                                    : `Grant Sub-Admin to @${u.account}?`,
                                  description: u.isSubAdmin
                                    ? isZh
                                      ? '撤销后该账号将立即恢复为普通学生账号，不再拥有管理权限。'
                                      : 'User will return to normal member permissions immediately.'
                                    : isZh
                                    ? '赋予后该用户可执行：① 将违规帖设为仅自己可见（锁定） ② 设置帖子推流权重 ③ 禁言违规作者。不可删他人帖、不可封号、不可查看匿名真实身份与IP。'
                                    : 'Sub-Admins can lock posts to Self-Only, adjust traffic weights, and mute authors.',
                                  btnLabel: u.isSubAdmin
                                    ? isZh
                                      ? '确认撤销子管理'
                                      : 'Revoke'
                                    : isZh
                                    ? '确认赋予子管理'
                                    : 'Grant Sub-Admin',
                                  btnClass: u.isSubAdmin
                                    ? 'bg-amber-600 hover:bg-amber-700 text-white'
                                    : 'bg-indigo-600 hover:bg-indigo-700 text-white',
                                  action: () => executeSetSubAdmin(u, !u.isSubAdmin)
                                })
                              }
                              className={cn(
                                'inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] font-bold rounded-full transition border whitespace-nowrap',
                                u.isSubAdmin
                                  ? 'border-indigo-500 bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-600 hover:text-white'
                                  : 'border-indigo-500/60 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/10'
                              )}
                            >
                              <HeroIcon iconName='ShieldCheckIcon' className='h-3 w-3 shrink-0' />
                              <span>
                                {u.isSubAdmin
                                  ? isZh
                                    ? '撤子管理'
                                    : 'Revoke'
                                  : isZh
                                  ? '设子管理'
                                  : 'Sub-Admin'}
                              </span>
                            </button>
                          )}

                        <button
                          type='button'
                          onClick={() => openResetPasswordModal(u)}
                          title={isZh ? '强制重置该账号登录密码' : 'Reset Password'}
                          className='inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] font-bold rounded-full transition border border-main-accent/60 text-main-accent hover:bg-main-accent hover:text-white whitespace-nowrap'
                        >
                          <HeroIcon iconName='KeyIcon' className='h-3 w-3 shrink-0' />
                          <span>{isZh ? '重置密码' : 'Reset Pwd'}</span>
                        </button>

                        <button
                          type='button'
                          disabled={u.isAdmin}
                          onClick={() => toggleMute(u)}
                          className={cn(
                            'inline-flex items-center justify-center px-2 py-1 text-[11px] font-bold rounded-full transition border whitespace-nowrap',
                            u.isMuted
                              ? 'border-main-accent text-main-accent hover:bg-main-accent/10'
                              : 'border-amber-500/50 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10',
                            u.isAdmin && 'opacity-40 cursor-not-allowed'
                          )}
                        >
                          {u.isMuted ? t('admin.unmute_user') : t('admin.mute_user')}
                        </button>

                        <button
                          type='button'
                          disabled={u.isAdmin}
                          onClick={() => toggleBan(u)}
                          className={cn(
                            'inline-flex items-center justify-center px-2 py-1 text-[11px] font-bold rounded-full transition border whitespace-nowrap',
                            u.isBanned
                              ? 'border-main-accent text-main-accent hover:bg-main-accent/10'
                              : 'border-accent-red text-accent-red hover:bg-accent-red/10',
                            u.isAdmin && 'opacity-40 cursor-not-allowed'
                          )}
                        >
                          {u.isBanned ? t('admin.unban_user') : t('admin.ban_user')}
                        </button>

                        {!u.isAdmin && !u.isBanned && (
                          <button
                            type='button'
                            onClick={() =>
                              setConfirmModal({
                                title: `确认封禁 @${u.account} 并清空其全部动态？`,
                                description:
                                  '将永久封禁该账号并立即踢下线，同时彻底删除其发布的所有帖子与评论回复。',
                                btnLabel: '封号 + 清帖',
                                btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
                                action: () => executeBan(u, true, true)
                              })
                            }
                            className='inline-flex items-center justify-center px-2 py-1 text-[11px] font-bold rounded-full transition border border-accent-red/60 bg-accent-red/10 text-accent-red hover:bg-accent-red hover:text-white whitespace-nowrap'
                          >
                            {isZh ? '封号+清帖' : 'Ban & Purge'}
                          </button>
                        )}

                        {!u.isAdmin && (u.lastIp || u.registerIp) && (
                          u.ipBanned ? (
                            <button
                              type='button'
                              onClick={() => void executeUnbanUserIp((u.lastIp || u.registerIp)!)}
                              className='inline-flex items-center justify-center px-2 py-1 text-[11px] font-bold rounded-full transition border border-emerald-500 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 whitespace-nowrap'
                            >
                              {isZh ? '解封IP' : 'Unban IP'}
                            </button>
                          ) : (
                            <button
                              type='button'
                              onClick={() =>
                                setConfirmModal({
                                  title: `🚫 确认封禁 IP (${u.lastIp || u.registerIp})？`,
                                  description: `将立即封禁网络 IP ${
                                    u.lastIp || u.registerIp
                                  }（阻止其继续批量注册或发言），同时一键封禁同 IP 下的普通关联账号并清空全部刷屏帖子与评论！`,
                                  btnLabel: '封禁 IP + 清号清帖',
                                  btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
                                  action: () => executeBanUserIp(u)
                                })
                              }
                              className='inline-flex items-center justify-center px-2 py-1 text-[11px] font-extrabold rounded-full transition bg-accent-red text-white hover:opacity-90 whitespace-nowrap'
                            >
                              {isZh ? '封IP+清帖' : 'Ban IP'}
                            </button>
                          )
                        )}

                        {!u.isAdmin && (
                          <button
                            type='button'
                            onClick={() =>
                              setConfirmModal({
                                title: isZh
                                  ? `🗑️ 确认永久删除账号 @${u.account}？`
                                  : `Delete account @${u.account}?`,
                                description: isZh
                                  ? `将从数据库永久删除账号 @${u.account}（UID ${u.uid}），并同步清空其所有帖子、评论回复、点赞/转发/关注记录及单聊私信，原账号名立即释放。此操作不可恢复！`
                                  : `Account @${u.account} and all its posts, interactions, and direct messages will be permanently deleted.`,
                                btnLabel: isZh ? '确认永久删除' : 'Delete Forever',
                                btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
                                action: () => executeDeleteUser(u)
                              })
                            }
                            title={isZh ? '从数据库永久删除该账号及关联内容' : 'Delete Account'}
                            className='col-span-2 inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] font-bold rounded-full transition border border-rose-600/70 bg-rose-600/10 text-rose-600 dark:text-rose-400 hover:bg-rose-600 hover:text-white whitespace-nowrap'
                          >
                            <HeroIcon iconName='TrashIcon' className='h-3 w-3 shrink-0' />
                            <span>{isZh ? '永久删除账号' : 'Delete'}</span>
                          </button>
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
  );
}
