// src/components/admin/admin-posts-table.tsx
import { useState, useEffect, useCallback } from 'react';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';
import { AdminTableRowsSkeleton } from '@components/ui/skeleton';
import { Modal } from '@components/modal/modal';
import { ActionModal } from '@components/modal/action-modal';
import { useI18n } from '@lib/i18n';

interface AdminPostItem {
  id: string;
  text: string | null;
  parentId?: string | null;
  isReply?: boolean;
  isAnonymous: boolean;
  visibility?: string;
  visibilityLocked?: boolean;
  realAuthorUid: string;
  authorNickname: string;
  authorIp?: string | null;
  ipBanned?: boolean;
  authorIsMuted?: boolean;
  authorIsBanned?: boolean;
  authorIsAdmin?: boolean;
  authorIsSubAdmin?: boolean;
  authorTrafficWeight?: number;
  trafficMultiplier: number;
  likeCount: number;
  replyCount: number;
  repostCount: number;
  viewCount: number;
  bookmarkCount?: number;
  createdAt: number;
}

export function AdminPostsTable({
  onStatsRefresh,
  onInspectIpUsers,
  subAdminMode = false
}: {
  onStatsRefresh?: () => void;
  onInspectIpUsers?: (ip: string) => void;
  subAdminMode?: boolean;
}): JSX.Element {
  const { t, isZh } = useI18n();
  const [posts, setPosts] = useState<AdminPostItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'main' | 'reply'>('main');

  const [deleteModal, setDeleteModal] = useState<{
    tweetId: string;
  } | null>(null);

  const [ipBanModal, setIpBanModal] = useState<{
    post: AdminPostItem;
    forceOwnIp?: boolean;
    warningDesc?: string;
  } | null>(null);

  const [editPost, setEditPost] = useState<AdminPostItem | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [weightPost, setWeightPost] = useState<AdminPostItem | null>(null);
  const [authorWeightInput, setAuthorWeightInput] = useState<string>('1');
  const [savingAuthorWeight, setSavingAuthorWeight] = useState(false);

  const fetchPosts = useCallback(async () => {
    setLoading(true);
    try {
      const q = query.trim()
        ? `?limit=500&query=${encodeURIComponent(query.trim())}`
        : '?limit=500';
      const res = await fetch(`/api/admin/posts${q}`, {
        headers: { Accept: 'application/json' },
        credentials: 'include'
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setPosts(data.posts || []);
      }
    } catch {
      toast.error('加载帖子失败');
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    void fetchPosts();
  }, [fetchPosts]);

  // 保存自定义点赞数、浏览量、收藏数、转发数、评论数与流量倍率（子管理员模式仅更新推流权重）
  const handleSaveEditMetrics = async () => {
    if (!editPost) return;
    setSavingEdit(true);
    try {
      const payload = subAdminMode
        ? {
            trafficMultiplier: Math.max(0.01, Number(editPost.trafficMultiplier) || 1.0)
          }
        : {
            likeCount: Math.max(0, Number(editPost.likeCount) || 0),
            viewCount: Math.max(0, Number(editPost.viewCount) || 0),
            bookmarkCount: Math.max(0, Number(editPost.bookmarkCount) || 0),
            repostCount: Math.max(0, Number(editPost.repostCount) || 0),
            replyCount: Math.max(0, Number(editPost.replyCount) || 0),
            trafficMultiplier: Math.max(0.01, Number(editPost.trafficMultiplier) || 1.0)
          };
      const res = await fetch(`/api/admin/posts/${editPost.id}/traffic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error);
      toast.success(data.message || '推流权重已更新');
      setPosts((prev) =>
        prev.map((p) =>
          p.id === editPost.id
            ? {
                ...p,
                likeCount: data.likeCount ?? editPost.likeCount,
                viewCount: data.viewCount ?? editPost.viewCount,
                bookmarkCount: data.bookmarkCount ?? editPost.bookmarkCount,
                repostCount: data.repostCount ?? editPost.repostCount,
                replyCount: data.replyCount ?? editPost.replyCount,
                trafficMultiplier: data.trafficMultiplier ?? editPost.trafficMultiplier
              }
            : p
        )
      );
      setEditPost(null);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    } finally {
      setSavingEdit(false);
    }
  };

  // 一键设为「仅自己可见（锁定）」或解除锁定恢复公开
  const handleToggleLockSelfOnly = async (post: AdminPostItem) => {
    const isCurrentlyLockedSelf = post.visibility === 'self' && post.visibilityLocked;
    const nextVis = isCurrentlyLockedSelf ? 'public' : 'self';
    const nextLock = !isCurrentlyLockedSelf;
    try {
      const res = await fetch(`/api/posts/${encodeURIComponent(post.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          visibility: nextVis,
          lockVisibility: nextLock
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || '更新可见状态失败');
      toast.success(
        nextLock
          ? '已将该帖设为「仅自己可见」并锁定，作者不可调回'
          : '已解除仅自己可见锁定，恢复公开'
      );
      setPosts((prev) =>
        prev.map((p) =>
          p.id === post.id
            ? {
                ...p,
                visibility: data.visibility || nextVis,
                visibilityLocked: Boolean(data.visibilityLocked)
              }
            : p
        )
      );
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('x-campus:post-visibility-updated', {
            detail: {
              tweetId: post.id,
              visibility: data.visibility || nextVis,
              visibilityLocked: Boolean(data.visibilityLocked)
            }
          })
        );
      }
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    }
  };

  // 调节流量倍率
  const handleSetTraffic = async (tweetId: string, multiplier: number) => {
    try {
      const res = await fetch(`/api/admin/posts/${tweetId}/traffic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ trafficMultiplier: multiplier })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error);
      toast.success(data.message || `流量倍率已设为 ${multiplier}x`);
      setPosts((prev) =>
        prev.map((p) => (p.id === tweetId ? { ...p, trafficMultiplier: multiplier } : p))
      );
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    }
  };

  // 调节作者推荐权重（支持从匿名帖穿透生效）
  const openAuthorWeightModal = (post: AdminPostItem) => {
    const cur = post.authorTrafficWeight != null ? Number(post.authorTrafficWeight) : 1.0;
    setWeightPost(post);
    setAuthorWeightInput(String(cur));
  };

  const handleSaveAuthorWeight = async () => {
    if (!weightPost) return;
    const rawVal = Number(authorWeightInput);
    if (!Number.isFinite(rawVal) || rawVal < 0 || rawVal > 10) {
      toast.error('权重需在 0 ~ 10 之间');
      return;
    }
    const nextWeight = Number(rawVal.toFixed(2));
    const targetParam =
      weightPost.realAuthorUid && weightPost.realAuthorUid !== 'anon'
        ? weightPost.realAuthorUid
        : 'author';
    setSavingAuthorWeight(true);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(targetParam)}/weight`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ trafficWeight: nextWeight, tweetId: weightPost.id })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || '更新作者权重失败');
      toast.success(data.message || `作者权重已设为 ${nextWeight}x`);
      setPosts((prev) =>
        prev.map((p) =>
          p.id === weightPost.id ||
          (weightPost.realAuthorUid !== 'anon' && p.realAuthorUid === weightPost.realAuthorUid)
            ? { ...p, authorTrafficWeight: nextWeight }
            : p
        )
      );
      setWeightPost(null);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    } finally {
      setSavingAuthorWeight(false);
    }
  };

  // 禁言或解除禁言作者（穿透支持匿名帖子，子管理员模式无需暴露真实 UID）
  const handleToggleAuthorMute = async (post: AdminPostItem) => {
    const nextMuted = !post.authorIsMuted;
    const targetParam =
      post.realAuthorUid && post.realAuthorUid !== 'anon' ? post.realAuthorUid : 'author';
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(targetParam)}/mute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ isMuted: nextMuted, tweetId: post.id })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error);
      toast.success(data.message || '已更新');
      setPosts((prev) =>
        prev.map((p) =>
          p.id === post.id ||
          (post.realAuthorUid !== 'anon' && p.realAuthorUid === post.realAuthorUid)
            ? { ...p, authorIsMuted: nextMuted }
            : p
        )
      );
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    }
  };

  // 封禁或解除封禁作者
  const handleToggleAuthorBan = async (post: AdminPostItem) => {
    const nextBanned = !post.authorIsBanned;
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(post.realAuthorUid)}/ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ isBanned: nextBanned, tweetId: post.id })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error);
      toast.success(data.message || '已更新');
      setPosts((prev) =>
        prev.map((p) =>
          p.realAuthorUid === post.realAuthorUid
            ? { ...p, authorIsBanned: nextBanned, authorIsMuted: !nextBanned ? false : p.authorIsMuted }
            : p
        )
      );
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    }
  };

  // 确认删帖
  const confirmDelete = async () => {
    if (!deleteModal) return;
    const { tweetId } = deleteModal;
    try {
      const res = await fetch(`/api/admin/posts/${tweetId}`, {
        method: 'DELETE',
        credentials: 'include'
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error);
      toast.success(data.message || '帖子已删除');
      setPosts((prev) => prev.filter((p) => p.id !== tweetId));
      setDeleteModal(null);
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '删除失败');
    }
  };

  // 确认封禁发帖人 IP 并清理关联账号与刷屏帖
  const confirmBanPostIp = async () => {
    if (!ipBanModal) return;
    const { post, forceOwnIp } = ipBanModal;
    try {
      const res = await fetch('/api/admin/ips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          ip: post.authorIp || undefined,
          tweetId: post.id,
          targetUid: post.realAuthorUid,
          reason: `违规帖子 ${post.id.slice(0, 12)} 批量注册/刷屏`,
          banUsers: true,
          deletePosts: true,
          forceOwnIp: Boolean(forceOwnIp)
        })
      });
      const data = await res.json();
      if (res.status === 409 && data.code === 'MATCHES_ADMIN_OWN_IP') {
        setIpBanModal({
          post,
          forceOwnIp: true,
          warningDesc: data.error
        });
        return;
      }
      if (!res.ok || !data.success) throw new Error(data.error || '封禁 IP 失败');
      toast.success(data.message || '已封禁该发帖 IP 并清理刷屏帖子');
      setIpBanModal(null);
      await fetchPosts();
      onStatsRefresh?.();
    } catch (err: any) {
      toast.error(err.message || '封禁 IP 失败');
    }
  };

  return (
    <div className='flex flex-col gap-4 p-4'>
      {ipBanModal && (
        <Modal
          modalClassName='max-w-sm bg-main-background w-full p-7 rounded-2xl'
          open={!!ipBanModal}
          closeModal={() => setIpBanModal(null)}
        >
          <ActionModal
            title={
              ipBanModal.forceOwnIp
                ? '⚠️ 检测到与您当前共享网络出口一致'
                : `🚫 封禁发帖设备与 IP ${ipBanModal.post.authorIp || ''} 并清理刷屏？`
            }
            description={
              ipBanModal.warningDesc ||
              '将穿透锁定违规者的设备与硬件指纹（切换任意代理节点均无法绕过），若处于学校共享网络出口则自动保护其他正常同学不受误伤，并一键封禁其关联小号、清空全部刷屏帖子与评论！'
            }
            mainBtnClassName='bg-accent-red hover:bg-accent-red/90 text-white'
            mainBtnLabel={ipBanModal.forceOwnIp ? '确认智能锁定' : '封设备与IP + 清帖'}
            focusOnMainBtn
            action={confirmBanPostIp}
            closeModal={() => setIpBanModal(null)}
          />
        </Modal>
      )}
      {deleteModal && (
        <Modal
          modalClassName='max-w-xs bg-main-background w-full p-8 rounded-2xl'
          open={!!deleteModal}
          closeModal={() => setDeleteModal(null)}
        >
          <ActionModal
            title={t('tweet.delete_confirm_title')}
            description={t('tweet.delete_confirm_desc')}
            mainBtnClassName='bg-accent-red hover:bg-accent-red/90'
            mainBtnLabel={t('common.delete')}
            focusOnMainBtn
            action={confirmDelete}
            closeModal={() => setDeleteModal(null)}
          />
        </Modal>
      )}

      {weightPost && (
        <Modal
          className='flex items-center justify-center p-4'
          modalClassName='max-w-md bg-main-background w-full p-6 rounded-2xl border border-light-border dark:border-dark-border shadow-2xl'
          open={!!weightPost}
          closeModal={() => {
            if (!savingAuthorWeight) setWeightPost(null);
          }}
        >
          <div className='flex flex-col gap-4'>
            <div className='flex items-center justify-between border-b border-light-border dark:border-dark-border pb-3'>
              <h3 className='text-base font-extrabold text-light-primary dark:text-dark-primary'>
                ⚖️ 调节作者推荐权重（{weightPost.authorNickname}）
              </h3>
              <button
                type='button'
                disabled={savingAuthorWeight}
                onClick={() => setWeightPost(null)}
                className='rounded-full p-1 hover:bg-light-primary/10 dark:hover:bg-dark-primary/10'
              >
                <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
              </button>
            </div>

            <div className='grid grid-cols-2 gap-1.5'>
              {[
                { value: 0, label: '0x 屏蔽推流', desc: '不进推荐流' },
                { value: 0.1, label: '0.1x 水帖强降', desc: '重度水帖降权' },
                { value: 0.3, label: '0.3x 爱水帖', desc: '降权且不进精选' },
                { value: 0.5, label: '0.5x 略降', desc: '轻度降权' },
                { value: 1.0, label: '1.0x 正常', desc: '默认标准权重' },
                { value: 1.5, label: '1.5x 优质作者', desc: '提升推荐曝光' }
              ].map((preset) => {
                const active = Math.abs(Number(authorWeightInput) - preset.value) < 0.001;
                return (
                  <button
                    key={preset.value}
                    type='button'
                    disabled={savingAuthorWeight}
                    onClick={() => setAuthorWeightInput(String(preset.value))}
                    className={cn(
                      'flex flex-col items-start rounded-xl border px-2.5 py-2 text-left transition',
                      active
                        ? 'border-main-accent bg-main-accent/12 text-main-accent'
                        : 'border-light-border dark:border-dark-border hover:bg-main-sidebar-background text-light-primary dark:text-dark-primary'
                    )}
                  >
                    <span className='text-xs font-extrabold'>{preset.label}</span>
                    <span className='text-[10px] text-light-secondary dark:text-dark-secondary'>
                      {preset.desc}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className='flex flex-col gap-1'>
              <label className='text-xs font-bold'>自定义作者权重（0 ~ 10）</label>
              <input
                type='number'
                step='0.05'
                min={0}
                max={10}
                value={authorWeightInput}
                onChange={(e) => setAuthorWeightInput(e.target.value)}
                className='rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold outline-none focus:border-main-accent'
              />
              <p className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                对该作者发布的全部帖子即时生效（匿名帖也会按真实账号生效，不暴露身份）。
              </p>
            </div>

            <div className='flex items-center justify-end gap-2 pt-1'>
              <button
                type='button'
                disabled={savingAuthorWeight}
                onClick={() => setWeightPost(null)}
                className='rounded-full border border-light-border dark:border-dark-border px-4 py-1.5 text-xs font-bold'
              >
                取消
              </button>
              <button
                type='button'
                disabled={savingAuthorWeight}
                onClick={() => void handleSaveAuthorWeight()}
                className='rounded-full bg-main-accent px-5 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50'
              >
                {savingAuthorWeight ? '保存中...' : '保存作者权重'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {editPost && (
        <Modal
          className='flex items-center justify-center p-4'
          modalClassName='max-w-md bg-main-background w-full p-6 rounded-2xl border border-light-border dark:border-dark-border shadow-2xl'
          open={!!editPost}
          closeModal={() => setEditPost(null)}
        >
          <div className='flex flex-col gap-4'>
            <div className='flex items-center justify-between border-b border-light-border dark:border-dark-border pb-3'>
              <h3 className='text-base font-extrabold text-light-primary dark:text-dark-primary'>
                {subAdminMode
                  ? `设置推流权重（${editPost.id.slice(0, 12)}...）`
                  : `修改帖子数据（${editPost.id.slice(0, 12)}...）`}
              </h3>
              <button
                type='button'
                onClick={() => setEditPost(null)}
                className='rounded-full p-1 hover:bg-light-primary/10 dark:hover:bg-dark-primary/10'
              >
                <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
              </button>
            </div>

            <div className={cn('grid gap-3 text-xs', subAdminMode ? 'grid-cols-1' : 'grid-cols-2')}>
              {!subAdminMode && (
                <>
                  <div className='flex flex-col gap-1'>
                    <label className='font-bold'>❤️ 点赞数</label>
                    <input
                      type='number'
                      min={0}
                      value={editPost.likeCount}
                      onChange={(e) =>
                        setEditPost({
                          ...editPost,
                          likeCount: Math.max(0, parseInt(e.target.value || '0', 10))
                        })
                      }
                      className='rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold outline-none focus:border-main-accent'
                    />
                  </div>

                  <div className='flex flex-col gap-1'>
                    <label className='font-bold'>👁️ 浏览量 (流量)</label>
                    <input
                      type='number'
                      min={0}
                      value={editPost.viewCount}
                      onChange={(e) =>
                        setEditPost({
                          ...editPost,
                          viewCount: Math.max(0, parseInt(e.target.value || '0', 10))
                        })
                      }
                      className='rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold outline-none focus:border-main-accent'
                    />
                  </div>

                  <div className='flex flex-col gap-1'>
                    <label className='font-bold'>🔖 收藏数</label>
                    <input
                      type='number'
                      min={0}
                      value={editPost.bookmarkCount ?? 0}
                      onChange={(e) =>
                        setEditPost({
                          ...editPost,
                          bookmarkCount: Math.max(0, parseInt(e.target.value || '0', 10))
                        })
                      }
                      className='rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold outline-none focus:border-main-accent'
                    />
                  </div>

                  <div className='flex flex-col gap-1'>
                    <label className='font-bold'>🔁 转发数</label>
                    <input
                      type='number'
                      min={0}
                      value={editPost.repostCount}
                      onChange={(e) =>
                        setEditPost({
                          ...editPost,
                          repostCount: Math.max(0, parseInt(e.target.value || '0', 10))
                        })
                      }
                      className='rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold outline-none focus:border-main-accent'
                    />
                  </div>

                  <div className='flex flex-col gap-1'>
                    <label className='font-bold'>💬 评论数</label>
                    <input
                      type='number'
                      min={0}
                      value={editPost.replyCount}
                      onChange={(e) =>
                        setEditPost({
                          ...editPost,
                          replyCount: Math.max(0, parseInt(e.target.value || '0', 10))
                        })
                      }
                      className='rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold outline-none focus:border-main-accent'
                    />
                  </div>
                </>
              )}

              <div className='flex flex-col gap-1.5'>
                <div className='flex items-center justify-between gap-2'>
                  <label className='font-bold'>🚀 推荐流推流倍率</label>
                  {subAdminMode && (
                    <div className='flex gap-1'>
                      {[0.1, 1, 5, 10, 50].map((m) => (
                        <button
                          key={m}
                          type='button'
                          onClick={() => setEditPost({ ...editPost, trafficMultiplier: m })}
                          className={cn(
                            'rounded px-1.5 py-0.5 text-[10px] font-bold transition',
                            editPost.trafficMultiplier === m
                              ? 'bg-main-accent text-white'
                              : 'bg-light-border/60 dark:bg-dark-border/60 text-light-secondary'
                          )}
                        >
                          {m}x
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <input
                  type='number'
                  step='0.1'
                  min={0.01}
                  max={1000}
                  value={editPost.trafficMultiplier}
                  onChange={(e) =>
                    setEditPost({
                      ...editPost,
                      trafficMultiplier: Math.max(0.01, parseFloat(e.target.value || '1'))
                    })
                  }
                  className='rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold outline-none focus:border-main-accent'
                />
              </div>
            </div>

            <div className='flex items-center justify-end gap-2 pt-2'>
              <button
                type='button'
                onClick={() => setEditPost(null)}
                className='rounded-full border border-light-border dark:border-dark-border px-4 py-1.5 text-xs font-bold'
              >
                取消
              </button>
              <button
                type='button'
                disabled={savingEdit}
                onClick={handleSaveEditMetrics}
                className='rounded-full bg-main-accent px-5 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50'
              >
                {savingEdit ? '保存中...' : '保存修改'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* 搜索栏与主帖/评论筛选 */}
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='relative w-full md:w-80'>
          <HeroIcon
            iconName='MagnifyingGlassIcon'
            className='absolute left-3 top-2.5 h-4 w-4 text-light-secondary dark:text-dark-secondary'
          />
          <input
            type='text'
            placeholder={
              subAdminMode
                ? isZh
                  ? '按帖子 ID / 正文 / 实名作者检索...'
                  : 'Search by ID / Text / Author...'
                : isZh
                ? '按帖子 ID / 正文 / 作者 / IP 检索...'
                : 'Search by ID / Text / Author / IP...'
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className='w-full rounded-full bg-main-sidebar-background py-2 pl-9 pr-4 text-sm outline-none border border-light-border dark:border-dark-border focus:border-main-accent'
          />
        </div>

        <div className='flex items-center gap-1.5 text-xs font-bold'>
          {(
            [
              { key: 'main', label: `仅主帖 (${posts.filter((p) => !p.isReply).length})` },
              { key: 'all', label: `全部含评论 (${posts.length})` },
              { key: 'reply', label: `仅评论 (${posts.filter((p) => p.isReply).length})` }
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type='button'
              onClick={() => setTypeFilter(item.key)}
              className={cn(
                'rounded-full px-3 py-1.5 transition border',
                typeFilter === item.key
                  ? 'bg-main-accent text-white border-main-accent'
                  : 'border-light-border dark:border-dark-border text-light-secondary dark:text-dark-secondary hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* 帖子表格 */}
      <div className='overflow-x-auto rounded-2xl border border-light-border dark:border-dark-border'>
        <table className='w-full text-left text-sm'>
          <thead className='bg-main-sidebar-background border-b border-light-border dark:border-dark-border text-xs uppercase font-bold text-light-secondary dark:text-dark-secondary'>
            <tr>
              <th className='p-3'>{isZh ? '帖子 ID / 可见状态' : 'Post ID / Visibility'}</th>
              <th className='p-3'>{isZh ? '正文摘要' : 'Content'}</th>
              <th className='p-3'>{isZh ? '作者与禁言管控' : 'Author & Mute'}</th>
              <th className='p-3'>
                {subAdminMode
                  ? isZh
                    ? '互动指标'
                    : 'Metrics'
                  : isZh
                  ? '互动指标 (可点击修改)'
                  : 'Metrics'}
              </th>
              <th className='p-3'>{isZh ? '流量倍率' : 'Multiplier'}</th>
              <th className='p-3'>
                {subAdminMode
                  ? isZh
                    ? '仅自己可见 & 推流权重'
                    : 'Visibility & Weight'
                  : isZh
                  ? '数据与流量调控'
                  : 'Moderation'}
              </th>
              {!subAdminMode && <th className='p-3 text-right'>{isZh ? '删帖' : 'Delete'}</th>}
            </tr>
          </thead>
          <tbody className='divide-y divide-light-border dark:divide-dark-border'>
            {loading ? (
              <AdminTableRowsSkeleton cols={subAdminMode ? 6 : 7} rows={6} />
            ) : posts.filter((p) =>
                typeFilter === 'main' ? !p.isReply : typeFilter === 'reply' ? p.isReply : true
              ).length === 0 ? (
              <tr>
                <td
                  colSpan={subAdminMode ? 6 : 7}
                  className='p-8 text-center text-light-secondary dark:text-dark-secondary'
                >
                  {isZh ? '没有找到帖子记录' : 'No posts found'}
                </td>
              </tr>
            ) : (
              posts
                .filter((p) =>
                  typeFilter === 'main' ? !p.isReply : typeFilter === 'reply' ? p.isReply : true
                )
                .map((p) => {
                  const mult = p.trafficMultiplier;
                  const isBoosted = mult > 1.0;
                  const isThrottled = mult < 1.0;
                  const isLockedSelf = p.visibility === 'self' && p.visibilityLocked;
                  const targetIsAdmin = Boolean(p.authorIsAdmin || p.realAuthorUid === '10000001');
                  const canSubAdminMuteRow =
                    !targetIsAdmin &&
                    !(subAdminMode && p.authorIsSubAdmin) &&
                    p.realAuthorUid !== '10000002' &&
                    p.realAuthorUid !== '10000003';

                  return (
                    <tr
                      key={p.id}
                      className='hover:bg-light-primary/5 dark:hover:bg-dark-primary/5 transition'
                    >
                      <td className='p-3'>
                        <div className='flex flex-col gap-1'>
                          <span className='font-mono text-xs font-bold'>{p.id.slice(0, 14)}...</span>
                          <div className='flex flex-wrap items-center gap-1'>
                            {p.isReply ? (
                              <span className='text-[10px] bg-amber-500/15 text-amber-600 dark:text-amber-400 px-1.5 py-0.5 rounded-full font-bold'>
                                💬 评论回复
                              </span>
                            ) : (
                              <span className='text-[10px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 rounded-full font-bold'>
                                📌 主帖
                              </span>
                            )}
                            {p.isAnonymous ? (
                              <span className='text-[10px] bg-gray-500/20 text-gray-700 dark:text-gray-300 px-1.5 py-0.5 rounded-full font-bold'>
                                🕶️ {t('admin.author_anon')}
                              </span>
                            ) : (
                              <span className='text-[10px] bg-accent-blue/20 text-accent-blue px-1.5 py-0.5 rounded-full font-bold'>
                                {t('admin.author_real')}
                              </span>
                            )}
                            {isLockedSelf && (
                              <span className='text-[10px] bg-amber-500/20 text-amber-600 dark:text-amber-400 px-1.5 py-0.5 rounded-full font-extrabold'>
                                🔒 仅自己·已锁定
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                    <td className='p-3 max-w-[220px]'>
                      <p className='truncate text-xs font-medium text-light-primary dark:text-dark-primary'>
                        {p.text || '[图片/媒体附件]'}
                      </p>
                    </td>

                    <td className='p-3 text-xs'>
                      <div className='flex flex-col gap-1.5'>
                        <div className='flex items-center gap-1.5 flex-wrap'>
                          <span className='font-bold text-light-primary dark:text-dark-primary'>
                            {p.authorNickname}
                          </span>
                          {p.realAuthorUid !== 'anon' && (
                            <span className='font-mono text-[11px] text-light-secondary dark:text-dark-secondary'>
                              ({p.realAuthorUid})
                            </span>
                          )}
                          {p.authorIsSubAdmin && !p.isAnonymous && (
                            <span className='rounded-full bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-bold text-indigo-600 dark:text-indigo-400'>
                              子管理
                            </span>
                          )}
                        </div>
                        {!subAdminMode && p.authorIp && (
                          <div className='flex items-center gap-1'>
                            <button
                              type='button'
                              onClick={() =>
                                onInspectIpUsers ? onInspectIpUsers(p.authorIp!) : setQuery(p.authorIp!)
                              }
                              className='rounded bg-main-sidebar-background border border-light-border dark:border-dark-border px-1.5 py-0.5 font-mono text-[10px] font-bold text-light-primary dark:text-dark-primary hover:border-main-accent hover:text-main-accent transition'
                              title='点击查看该 IP 下所有关联账号'
                            >
                              IP: {p.authorIp}
                            </button>
                            {p.ipBanned && (
                              <span className='rounded-full bg-accent-red px-1.5 py-0.5 text-[10px] font-bold text-white'>
                                已封IP
                              </span>
                            )}
                          </div>
                        )}
                        {!targetIsAdmin && (
                          <div className='flex flex-wrap items-center gap-1.5'>
                            {canSubAdminMuteRow && (
                              <>
                                <button
                                  type='button'
                                  onClick={() => openAuthorWeightModal(p)}
                                  title='设置该作者在推荐流中的整体权重（可给爱水帖账号降权）'
                                  className={cn(
                                    'px-2 py-0.5 rounded text-[11px] font-bold border transition font-mono',
                                    (p.authorTrafficWeight ?? 1) === 0
                                      ? 'bg-accent-red/15 border-accent-red text-accent-red hover:bg-accent-red hover:text-white'
                                      : (p.authorTrafficWeight ?? 1) < 1
                                      ? 'bg-amber-500/15 border-amber-500 text-amber-600 dark:text-amber-400 hover:bg-amber-500 hover:text-white'
                                      : (p.authorTrafficWeight ?? 1) > 1
                                      ? 'bg-main-accent/15 border-main-accent text-main-accent hover:bg-main-accent hover:text-white'
                                      : 'border-light-border dark:border-dark-border text-light-secondary dark:text-dark-secondary hover:border-main-accent hover:text-main-accent'
                                  )}
                                >
                                  ⚖️ {(p.authorTrafficWeight ?? 1) === 1 ? '作者权重' : `${p.authorTrafficWeight}x`}
                                </button>
                                <button
                                  type='button'
                                  onClick={() => handleToggleAuthorMute(p)}
                                  className={cn(
                                    'px-2 py-0.5 rounded text-[11px] font-bold border transition',
                                    p.authorIsMuted
                                      ? 'bg-emerald-500/15 border-emerald-500 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/25'
                                      : 'border-amber-500/50 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10'
                                  )}
                                >
                                  {p.authorIsMuted ? '解除禁言' : '禁言作者'}
                                </button>
                              </>
                            )}
                            {!subAdminMode && (
                              <>
                                <button
                                  type='button'
                                  onClick={() => handleToggleAuthorBan(p)}
                                  className={cn(
                                    'px-2 py-0.5 rounded text-[11px] font-bold border transition',
                                    p.authorIsBanned
                                      ? 'bg-emerald-500/15 border-emerald-500 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/25'
                                      : 'border-accent-red/50 text-accent-red hover:bg-accent-red/10'
                                  )}
                                >
                                  {p.authorIsBanned ? '解除封禁' : '封禁'}
                                </button>
                                <button
                                  type='button'
                                  onClick={() => setIpBanModal({ post: p })}
                                  className='px-2 py-0.5 rounded text-[11px] font-extrabold bg-accent-red text-white hover:opacity-90 transition'
                                  title='一键封禁发帖人 IP、封禁同 IP 账号并清空其所有刷屏动态'
                                >
                                  封IP+清帖
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </td>

                    <td className='p-3 text-xs font-mono text-light-secondary dark:text-dark-secondary'>
                      {subAdminMode ? (
                        <span className='px-2 py-1 inline-block'>
                          ❤️ {p.likeCount} · 👁️ {p.viewCount} · 🔖 {p.bookmarkCount ?? 0} · 🔁 {p.repostCount} · 💬 {p.replyCount}
                        </span>
                      ) : (
                        <button
                          type='button'
                          onClick={() => setEditPost(p)}
                          className='rounded-lg border border-transparent hover:border-main-accent/40 hover:bg-main-accent/5 px-2 py-1 text-left transition'
                          title='点击修改点赞、流量、收藏等数据'
                        >
                          ❤️ {p.likeCount} · 👁️ {p.viewCount} · 🔖 {p.bookmarkCount ?? 0} · 🔁 {p.repostCount} · 💬 {p.replyCount}
                        </button>
                      )}
                    </td>

                    <td className='p-3'>
                      <span
                        className={cn(
                          'px-2 py-0.5 rounded-full text-xs font-bold font-mono',
                          isBoosted
                            ? 'bg-accent-blue/15 text-accent-blue'
                            : isThrottled
                            ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                            : 'bg-light-secondary/10 text-light-secondary dark:text-dark-secondary'
                        )}
                      >
                        {mult.toFixed(1)}x
                      </span>
                    </td>

                    <td className='p-3'>
                      {subAdminMode && targetIsAdmin ? (
                        <span className='text-xs text-light-secondary dark:text-dark-secondary'>
                          超管动态受保护
                        </span>
                      ) : (
                        <div className='flex items-center gap-1.5 flex-wrap'>
                          {!p.isReply && (
                            <button
                              type='button'
                              onClick={() => void handleToggleLockSelfOnly(p)}
                              className={cn(
                                'px-2.5 py-0.5 rounded text-xs font-bold border transition',
                                isLockedSelf
                                  ? 'bg-emerald-500/15 border-emerald-500 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/25'
                                  : 'bg-amber-500/15 border-amber-500/50 text-amber-600 dark:text-amber-400 hover:bg-amber-500 hover:text-white'
                              )}
                              title={
                                isLockedSelf
                                  ? '解除锁定并恢复为公开可见'
                                  : '设为仅自己可见并锁定（作者不可自行调回）'
                              }
                            >
                              {isLockedSelf ? '🔓 恢复公开' : '🔒 仅自己可见'}
                            </button>
                          )}
                          <button
                            type='button'
                            onClick={() => setEditPost(p)}
                            className='px-2.5 py-0.5 rounded text-xs font-bold bg-main-accent/15 text-main-accent border border-main-accent/40 hover:bg-main-accent hover:text-white transition'
                          >
                            {subAdminMode ? '设推流权重' : '修改数据'}
                          </button>
                          <button
                            type='button'
                            onClick={() => handleSetTraffic(p.id, 5.0)}
                            className={cn(
                              'px-2 py-0.5 rounded text-xs font-bold transition border',
                              mult === 5.0
                                ? 'bg-accent-blue text-white border-accent-blue'
                                : 'border-accent-blue/40 text-accent-blue hover:bg-accent-blue/10'
                            )}
                            title='5x 热门推流'
                          >
                            +5x
                          </button>
                          <button
                            type='button'
                            onClick={() => handleSetTraffic(p.id, 10.0)}
                            className={cn(
                              'px-2 py-0.5 rounded text-xs font-bold transition border',
                              mult === 10.0
                                ? 'bg-purple-600 text-white border-purple-600'
                                : 'border-purple-500/40 text-purple-600 hover:bg-purple-500/10'
                            )}
                            title='10x 置顶强推'
                          >
                            +10x
                          </button>
                          <button
                            type='button'
                            onClick={() => handleSetTraffic(p.id, 0.1)}
                            className={cn(
                              'px-2 py-0.5 rounded text-xs font-bold transition border',
                              mult === 0.1
                                ? 'bg-amber-600 text-white border-amber-600'
                                : 'border-amber-500/40 text-amber-600 hover:bg-amber-500/10'
                            )}
                            title='0.1x 降权隐匿'
                          >
                            0.1x
                          </button>
                          {mult !== 1.0 && (
                            <button
                              type='button'
                              onClick={() => handleSetTraffic(p.id, 1.0)}
                              className='px-2 py-0.5 rounded text-xs font-bold text-light-secondary hover:bg-light-primary/10 border border-light-border dark:border-dark-border'
                              title='恢复常态 1.0x'
                            >
                              ↺
                            </button>
                          )}
                        </div>
                      )}
                    </td>

                    {!subAdminMode && (
                      <td className='p-3 text-right'>
                        <button
                          type='button'
                          onClick={() => setDeleteModal({ tweetId: p.id })}
                          className='p-1.5 text-accent-red hover:bg-accent-red/10 rounded-full transition'
                          title={t('common.delete')}
                        >
                          <HeroIcon iconName='TrashIcon' className='h-4 w-4' />
                        </button>
                      </td>
                    )}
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
