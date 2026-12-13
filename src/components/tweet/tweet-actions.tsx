// src/components/tweet/tweet-actions.tsx
import { useState, useRef, useEffect, type CSSProperties, type RefObject } from 'react';
import { useRouter } from 'next/router';
import { Popover, Portal } from '@headlessui/react';
import { AnimatePresence, motion } from 'framer-motion';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { useModal } from '@lib/hooks/useModal';
import { preventBubbling } from '@lib/utils';
import { Modal } from '@components/modal/modal';
import { ActionModal } from '@components/modal/action-modal';
import { EditVisibilityModal } from '@components/modal/edit-visibility-modal';
import { getCanonicalShareOrigin } from '@components/modal/ip-domain-redirect-modal';
import { ReportModal } from '@components/modal/report-modal';
import { Button } from '@components/ui/button';
import { ToolTip } from '@components/ui/tooltip';
import { HeroIcon } from '@components/ui/hero-icon';
import type { Variants } from 'framer-motion';
import type { Tweet, PostVisibility } from '@lib/types/tweet';

export const variants: Variants = {
  initial: { opacity: 0, scale: 0.96 },
  animate: {
    opacity: 1,
    scale: 1,
    transition: { duration: 0.14, ease: 'easeOut' }
  },
  exit: { opacity: 0, scale: 0.96, transition: { duration: 0.1 } }
};

export function computeViewportAnchoredStyle(
  anchorEl: HTMLElement | null,
  options?: { minSpaceBelowToPreferDown?: number; maxPanelHeight?: number }
): CSSProperties {
  if (typeof window === 'undefined' || !anchorEl) {
    return { position: 'fixed', top: 64, right: 12, zIndex: 9990 };
  }
  const rect = anchorEl.getBoundingClientRect();
  const vw = window.innerWidth || 375;
  const vh = window.innerHeight || 667;
  const vv = window.visualViewport;
  const visibleTop = vv ? vv.offsetTop : 0;
  const visibleBottom = vv ? vv.offsetTop + vv.height : vh;

  const margin = 10;
  const gap = 6;
  const spaceBelow = visibleBottom - rect.bottom - margin;
  const spaceAbove = rect.top - visibleTop - margin;
  const minDown = options?.minSpaceBelowToPreferDown ?? 240;
  const maxCap = options?.maxPanelHeight ?? 440;

  const placeAbove = spaceBelow < minDown && spaceAbove > spaceBelow;

  const horizontalStyle: CSSProperties =
    rect.right >= 236
      ? { right: Math.max(8, vw - rect.right), left: 'auto' }
      : { left: Math.max(8, rect.left), right: 'auto' };

  if (placeAbove) {
    return {
      position: 'fixed',
      ...horizontalStyle,
      top: 'auto',
      bottom: Math.max(margin, vh - rect.top + gap),
      maxHeight: Math.max(160, Math.min(maxCap, spaceAbove - gap)),
      zIndex: 9990
    };
  }

  return {
    position: 'fixed',
    ...horizontalStyle,
    top: Math.max(margin, rect.bottom + gap),
    bottom: 'auto',
    maxHeight: Math.max(160, Math.min(maxCap, spaceBelow - gap)),
    zIndex: 9990
  };
}

export function useViewportAnchoredPanelStyle(
  open: boolean,
  anchorRef: RefObject<HTMLElement>,
  options?: { minSpaceBelowToPreferDown?: number; maxPanelHeight?: number }
): CSSProperties {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    let rafId = 0;
    const sync = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        setTick((t) => (t + 1) % 100000);
      });
    };
    sync();
    window.addEventListener('scroll', sync, { capture: true, passive: true });
    window.addEventListener('resize', sync, { passive: true });
    const vv = window.visualViewport;
    vv?.addEventListener('resize', sync);
    vv?.addEventListener('scroll', sync);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', sync);
      vv?.removeEventListener('resize', sync);
      vv?.removeEventListener('scroll', sync);
    };
  }, [open]);

  if (!open) return {};
  return computeViewportAnchoredStyle(anchorRef.current, options);
}

function PortalAnchoredActionsPanel({
  open,
  triggerRef,
  children
}: {
  open: boolean;
  triggerRef: RefObject<HTMLDivElement>;
  children: React.ReactNode;
}): JSX.Element {
  const panelStyle = useViewportAnchoredPanelStyle(open, triggerRef, {
    minSpaceBelowToPreferDown: 250,
    maxPanelHeight: 450
  });

  return (
    <Portal>
      <AnimatePresence>
        {open && (
          <Popover.Panel
            style={panelStyle}
            className='fixed z-[9990] min-w-[228px] max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain whitespace-nowrap rounded-2xl border border-light-border dark:border-dark-border bg-white dark:bg-[#0F1419] py-1.5 text-light-primary dark:text-dark-primary shadow-[0_12px_36px_rgba(15,20,25,0.22)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.75)] outline-none'
            as={motion.div}
            onClick={preventBubbling()}
            {...variants}
            static
          >
            {children}
          </Popover.Panel>
        )}
      </AnimatePresence>
    </Portal>
  );
}

type TweetActionsProps = Pick<Tweet, 'createdBy'> & {
  isOwner: boolean;
  ownerId?: string;
  tweetId: string;
  username: string;
  parentId?: string;
  hasImages?: boolean;
  viewTweet?: boolean;
  isAnonymous?: boolean;
  visibility?: PostVisibility;
  visibilityLocked?: boolean;
  recipientPublicKey?: string;
  publicKeyFingerprint?: string;
  authorIsMuted?: boolean;
  authorIsBanned?: boolean;
  authorIsAdmin?: boolean;
  authorIsSubAdmin?: boolean;
  initialStats?: {
    likes?: number;
    reposts?: number;
    replies?: number;
    views?: number;
    bookmarks?: number;
  };
  initialTrafficMultiplier?: number;
  /** 当前是否作为首页置顶帖显示（用于切换「置顶 / 取消置顶」菜单文案） */
  pinnedOnHome?: boolean;
};

export function TweetActions({
  isOwner,
  ownerId,
  tweetId,
  parentId,
  username,
  viewTweet,
  isAnonymous,
  visibility = 'public',
  visibilityLocked = false,
  recipientPublicKey,
  publicKeyFingerprint,
  authorIsMuted: initialMuted = false,
  authorIsBanned: initialBanned = false,
  authorIsAdmin = false,
  authorIsSubAdmin = false,
  initialStats,
  initialTrafficMultiplier = 1.0,
  pinnedOnHome = false
}: TweetActionsProps): JSX.Element {
  const { user, isAdmin, isSubAdmin } = useAuth();
  const { t, isZh } = useI18n();
  const { push } = useRouter();
  const canModerate = isAdmin || (isSubAdmin && !authorIsAdmin);
  const canMuteAuthor =
    isAdmin || (isSubAdmin && !authorIsAdmin && !authorIsSubAdmin && !isOwner);

  const [isAuthorMuted, setIsAuthorMuted] = useState<boolean>(initialMuted);
  const [isAuthorBanned, setIsAuthorBanned] = useState<boolean>(initialBanned);
  const [reportModalOpen, setReportModalOpen] = useState<boolean>(false);
  const moreTriggerWrapRef = useRef<HTMLDivElement>(null);

  // 模态框状态管理
  const { open: deleteOpen, openModal: openDeleteModal, closeModal: closeDeleteModal } = useModal();
  const {
    open: visibilityOpen,
    openModal: openVisibilityModal,
    closeModal: closeVisibilityModal
  } = useModal();
  const [statsModalOpen, setStatsModalOpen] = useState(false);
  const [savingStats, setSavingStats] = useState(false);
  const [likeInput, setLikeInput] = useState<number>(initialStats?.likes ?? 0);
  const [viewInput, setViewInput] = useState<number>(initialStats?.views ?? 0);
  const [bookmarkInput, setBookmarkInput] = useState<number>(initialStats?.bookmarks ?? 0);
  const [repostInput, setRepostInput] = useState<number>(initialStats?.reposts ?? 0);
  const [replyInput, setReplyInput] = useState<number>(initialStats?.replies ?? 0);
  const [multiplierInput, setMultiplierInput] = useState<number>(initialTrafficMultiplier || 1.0);

  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    btnLabel: string;
    btnClass?: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

  const handleToggleHomePin = async (): Promise<void> => {
    try {
      const res = await fetch(`/api/admin/posts/${tweetId}/pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ pinned: !pinnedOnHome })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || (isZh ? '操作失败' : 'Action failed'));
        return;
      }
      toast.success(data.message || (isZh ? '操作成功' : 'Done'));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('xcampus:pinned-posts-changed'));
      }
    } catch {
      toast.error(isZh ? '网络异常，请稍后重试' : 'Network error');
    }
  };

  const openStatsEditor = async () => {
    setLikeInput(initialStats?.likes ?? 0);
    setViewInput(initialStats?.views ?? 0);
    setBookmarkInput(initialStats?.bookmarks ?? 0);
    setRepostInput(initialStats?.reposts ?? 0);
    setReplyInput(initialStats?.replies ?? 0);
    setMultiplierInput(initialTrafficMultiplier || 1.0);
    setStatsModalOpen(true);

    try {
      const res = await fetch(`/api/posts/${encodeURIComponent(tweetId)}`, {
        credentials: 'include'
      });
      if (res.ok) {
        const d = await res.json();
        if (d && d.id) {
          setLikeInput(d.stats?.likes ?? d.likeCount ?? 0);
          setViewInput(d.stats?.views ?? d.viewCount ?? 0);
          setBookmarkInput(d.stats?.bookmarks ?? d.bookmarkCount ?? 0);
          setRepostInput(d.stats?.reposts ?? d.repostCount ?? 0);
          setReplyInput(d.stats?.replies ?? d.replyCount ?? 0);
          setMultiplierInput(d.trafficMultiplier != null ? Number(d.trafficMultiplier) : 1.0);
        }
      }
    } catch {
      // ignore
    }
  };

  const handleSaveCustomStats = async () => {
    setSavingStats(true);
    try {
      const payload = isAdmin
        ? {
            likeCount: Math.max(0, Number(likeInput) || 0),
            viewCount: Math.max(0, Number(viewInput) || 0),
            bookmarkCount: Math.max(0, Number(bookmarkInput) || 0),
            repostCount: Math.max(0, Number(repostInput) || 0),
            replyCount: Math.max(0, Number(replyInput) || 0),
            trafficMultiplier: Math.max(0.01, Number(multiplierInput) || 1.0)
          }
        : {
            trafficMultiplier: Math.max(0.01, Number(multiplierInput) || 1.0)
          };
      const res = await fetch(`/api/admin/posts/${tweetId}/traffic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '保存数据失败');
      }
      toast.success(data.message || '推流权重已更新');
      setStatsModalOpen(false);
      window.dispatchEvent(
        new CustomEvent('x-campus:post-stats-updated', {
          detail: {
            tweetId,
            stats: data.stats,
            trafficMultiplier: data.trafficMultiplier
          }
        })
      );
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    } finally {
      setSavingStats(false);
    }
  };

  // 管理端一键将帖子设为「仅自己可见（锁定）」或解除锁定恢复公开
  const handleModeratorSetSelfOnly = async (lockToSelf: boolean): Promise<void> => {
    try {
      const targetVis: PostVisibility = lockToSelf ? 'self' : 'public';
      const res = await fetch(`/api/posts/${encodeURIComponent(tweetId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          visibility: targetVis,
          lockVisibility: lockToSelf
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || '更新可见状态失败');
      }
      const nextLocked = Boolean(data.visibilityLocked);
      toast.success(
        lockToSelf
          ? isZh
            ? '已将该帖设为「仅自己可见」并锁定，作者不可自行调回'
            : 'Post locked to Self-Only'
          : isZh
          ? '已解除仅自己可见锁定，恢复为公开可见'
          : 'Unlocked and restored to public'
      );
      window.dispatchEvent(
        new CustomEvent('x-campus:post-visibility-updated', {
          detail: {
            tweetId,
            visibility: targetVis,
            visibilityLocked: nextLocked
          }
        })
      );
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    }
  };

  // 1. 删除帖子 (普通用户本人删帖或管理员删帖)
  const handleDeletePost = async (): Promise<void> => {
    try {
      const url = isAdmin && !isOwner ? `/api/admin/posts/${tweetId}` : `/api/posts/${tweetId}`;
      const res = await fetch(url, {
        method: 'DELETE',
        credentials: 'include'
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to delete post');
      }

      toast.success(isZh ? '帖子已成功删除' : 'Post successfully deleted');
      closeDeleteModal();

      if (viewTweet) {
        await push('/home');
      } else {
        window.dispatchEvent(
          new CustomEvent('x-campus:post-deleted', { detail: { tweetId, parentId } })
        );
      }
    } catch (err: any) {
      toast.error(err.message || 'Delete failed');
    }
  };

  // 2. 调控流量倍率
  const handleTrafficChange = async (multiplier: number): Promise<void> => {
    try {
      const res = await fetch(`/api/admin/posts/${tweetId}/traffic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ trafficMultiplier: multiplier })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Traffic moderation failed');
      }
      toast.success(data.message || `Traffic adjusted to ${multiplier}x`);
    } catch (err: any) {
      toast.error(err.message || 'Operation failed');
    }
  };

  // 3. 禁言或解除禁言帖子作者（穿透支持匿名帖子作者）
  const handleSetMuteAuthor = async (nextMuted: boolean): Promise<void> => {
    try {
      const targetParam = ownerId && ownerId !== 'anon' && ownerId !== 'deleted' ? ownerId : 'author';
      const res = await fetch(`/api/admin/users/${encodeURIComponent(targetParam)}/mute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ isMuted: nextMuted, tweetId })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Mute update failed');
      }
      setIsAuthorMuted(nextMuted);
      toast.success(
        nextMuted
          ? isZh
            ? '已禁言该帖子作者'
            : 'Author muted successfully'
          : isZh
          ? '已解除该作者的禁言'
          : 'Author unmuted successfully'
      );
      setConfirmAction(null);
    } catch (err: any) {
      toast.error(err.message || 'Operation failed');
    }
  };

  // 4. 封禁或解除封禁帖子作者账号
  const handleSetBanAuthor = async (nextBanned: boolean, deletePosts = false): Promise<void> => {
    try {
      const targetParam = ownerId && ownerId !== 'anon' && ownerId !== 'deleted' ? ownerId : 'author';
      const res = await fetch(`/api/admin/users/${encodeURIComponent(targetParam)}/ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ isBanned: nextBanned, tweetId, deletePosts })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Ban update failed');
      }
      setIsAuthorBanned(nextBanned);
      if (!nextBanned) {
        setIsAuthorMuted(false);
      }
      toast.success(
        data.message ||
          (nextBanned
            ? isZh
              ? '已封禁该作者账号'
              : 'Account banned successfully'
            : isZh
            ? '已成功解除该作者的封禁与禁言处罚'
            : 'Punishment lifted successfully')
      );
      setConfirmAction(null);
      if (nextBanned && deletePosts) {
        if (viewTweet) {
          await push('/home');
        } else {
          window.dispatchEvent(
            new CustomEvent('x-campus:post-deleted', { detail: { tweetId, parentId } })
          );
        }
      }
    } catch (err: any) {
      toast.error(err.message || 'Operation failed');
    }
  };

  // 5. 穿透封禁发帖人网络 IP 并一键清空同 IP 所有关联刷屏账号与动态
  const handleBanAuthorIp = async (forceOwnIp = false): Promise<void> => {
    try {
      const targetUid =
        ownerId && ownerId !== 'anon' && ownerId !== 'deleted' ? ownerId : undefined;
      const res = await fetch('/api/admin/ips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          tweetId,
          targetUid,
          reason: `帖子 ${tweetId.slice(0, 12)} 批量注册/无意义刷屏`,
          banUsers: true,
          deletePosts: true,
          forceOwnIp
        })
      });
      const data = await res.json();
      if (res.status === 409 && data.code === 'MATCHES_ADMIN_OWN_IP') {
        setConfirmAction({
          title: isZh ? '⚠️ 该作者与您处于同一网络出口 IP' : 'Same Egress IP Detected',
          description:
            data.error ||
            '该 IP 与您当前网络出口相同。您的超管账号不受影响，是否仍要强制封禁该出口 IP？',
          btnLabel: isZh ? '仍要强制封禁 IP' : 'Force Ban IP',
          btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
          onConfirm: () => handleBanAuthorIp(true)
        });
        return;
      }
      if (!res.ok || !data.success) {
        throw new Error(data.error || '封禁 IP 失败');
      }
      setIsAuthorBanned(true);
      toast.success(data.message || '已封禁发帖人 IP 并清理关联刷屏动态');
      setConfirmAction(null);
      if (viewTweet) {
        await push('/home');
      } else {
        window.dispatchEvent(
          new CustomEvent('x-campus:post-deleted', { detail: { tweetId, parentId } })
        );
      }
    } catch (err: any) {
      toast.error(err.message || '封禁 IP 操作失败');
    }
  };

  // 6. 管理员从信息流一键永久删除发帖人账号（穿透支持匿名帖作者，含清空该号全部动态）
  const handleDeleteAuthorAccount = async (): Promise<void> => {
    try {
      const targetParam =
        ownerId && ownerId !== 'anon' && ownerId !== 'deleted' ? ownerId : 'author';
      const res = await fetch(`/api/admin/users/${encodeURIComponent(targetParam)}/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ tweetId })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '删除作者账号失败');
      }
      toast.success(data.message || '已永久删除该作者账号及全部关联动态');
      setConfirmAction(null);
      if (viewTweet) {
        await push('/home');
      } else {
        window.dispatchEvent(
          new CustomEvent('x-campus:post-deleted', { detail: { tweetId, parentId } })
        );
      }
    } catch (err: any) {
      toast.error(err.message || '删除作者账号失败');
    }
  };

  return (
    <div className='flex items-center gap-0.5' onClick={preventBubbling()}>
      {/* 统一删除帖子确认模态框 */}
      <Modal
        modalClassName='max-w-xs bg-main-background w-full p-8 rounded-2xl'
        open={deleteOpen}
        closeModal={closeDeleteModal}
      >
        <ActionModal
          title={t('tweet.delete_confirm_title')}
          description={t('tweet.delete_confirm_desc')}
          mainBtnClassName='bg-accent-red hover:bg-accent-red/90 active:bg-accent-red/75 accent-tab'
          mainBtnLabel={t('common.delete')}
          focusOnMainBtn
          action={handleDeletePost}
          closeModal={closeDeleteModal}
        />
      </Modal>

      {/* 修改已发布帖子可见范围模态框 */}
      {(isAdmin || (isOwner && !visibilityLocked)) && (
        <Modal
          className='flex items-center justify-center p-4'
          modalClassName='max-w-md bg-main-background w-full p-6 rounded-2xl border border-light-border dark:border-dark-border shadow-2xl'
          open={visibilityOpen}
          closeModal={closeVisibilityModal}
        >
          <EditVisibilityModal
            tweetId={tweetId}
            initialVisibility={visibility}
            closeModal={closeVisibilityModal}
          />
        </Modal>
      )}

      {/* 管理员修改互动数据与流量 / 子管理员设置推流权重模态框 */}
      {canModerate && (
        <Modal
          className='flex items-center justify-center p-4'
          modalClassName='max-w-md bg-main-background w-full p-6 rounded-2xl border border-light-border dark:border-dark-border shadow-2xl'
          open={statsModalOpen}
          closeModal={() => setStatsModalOpen(false)}
        >
          <div className='flex flex-col gap-4' onClick={preventBubbling()}>
            <div className='flex items-center justify-between border-b border-light-border dark:border-dark-border pb-3'>
              <div className='flex items-center gap-2'>
                <HeroIcon iconName='AdjustmentsHorizontalIcon' className='h-5 w-5 text-main-accent' />
                <h3 className='text-base font-extrabold text-light-primary dark:text-dark-primary'>
                  {isAdmin ? '管理员修改帖子数据与流量' : '设置帖子推流权重'}
                </h3>
              </div>
              <button
                type='button'
                onClick={() => setStatsModalOpen(false)}
                className='rounded-full p-1 hover:bg-light-primary/10 dark:hover:bg-dark-primary/10'
              >
                <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
              </button>
            </div>

            <div className={cn('grid gap-3 text-xs', isAdmin ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1')}>
              {isAdmin && (
                <>
                  {/* 点赞数 */}
                  <div className='flex flex-col gap-1.5 rounded-xl border border-light-border dark:border-dark-border p-3'>
                    <label className='font-bold text-light-primary dark:text-dark-primary flex items-center justify-between'>
                      <span>❤️ 点赞数 (Likes)</span>
                      <div className='flex gap-1'>
                        <button
                          type='button'
                          onClick={() => setLikeInput((v) => v + 10)}
                          className='rounded bg-accent-pink/15 px-1.5 py-0.5 text-[11px] font-bold text-accent-pink hover:bg-accent-pink/25'
                        >
                          +10
                        </button>
                        <button
                          type='button'
                          onClick={() => setLikeInput((v) => v + 100)}
                          className='rounded bg-accent-pink/15 px-1.5 py-0.5 text-[11px] font-bold text-accent-pink hover:bg-accent-pink/25'
                        >
                          +100
                        </button>
                      </div>
                    </label>
                    <input
                      type='number'
                      min={0}
                      value={likeInput}
                      onChange={(e) => setLikeInput(Math.max(0, parseInt(e.target.value || '0', 10)))}
                      className='w-full rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold text-light-primary dark:text-dark-primary outline-none focus:border-main-accent'
                    />
                  </div>

                  {/* 浏览量 / 流量 */}
                  <div className='flex flex-col gap-1.5 rounded-xl border border-light-border dark:border-dark-border p-3'>
                    <label className='font-bold text-light-primary dark:text-dark-primary flex items-center justify-between'>
                      <span>👁️ 浏览量 / 流量 (Views)</span>
                      <div className='flex gap-1'>
                        <button
                          type='button'
                          onClick={() => setViewInput((v) => v + 100)}
                          className='rounded bg-accent-blue/15 px-1.5 py-0.5 text-[11px] font-bold text-accent-blue hover:bg-accent-blue/25'
                        >
                          +100
                        </button>
                        <button
                          type='button'
                          onClick={() => setViewInput((v) => v + 1000)}
                          className='rounded bg-accent-blue/15 px-1.5 py-0.5 text-[11px] font-bold text-accent-blue hover:bg-accent-blue/25'
                        >
                          +1k
                        </button>
                      </div>
                    </label>
                    <input
                      type='number'
                      min={0}
                      value={viewInput}
                      onChange={(e) => setViewInput(Math.max(0, parseInt(e.target.value || '0', 10)))}
                      className='w-full rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold text-light-primary dark:text-dark-primary outline-none focus:border-main-accent'
                    />
                  </div>

                  {/* 收藏数 */}
                  <div className='flex flex-col gap-1.5 rounded-xl border border-light-border dark:border-dark-border p-3'>
                    <label className='font-bold text-light-primary dark:text-dark-primary flex items-center justify-between'>
                      <span>🔖 收藏数 (Bookmarks)</span>
                      <div className='flex gap-1'>
                        <button
                          type='button'
                          onClick={() => setBookmarkInput((v) => v + 10)}
                          className='rounded bg-main-accent/15 px-1.5 py-0.5 text-[11px] font-bold text-main-accent hover:bg-main-accent/25'
                        >
                          +10
                        </button>
                        <button
                          type='button'
                          onClick={() => setBookmarkInput((v) => v + 50)}
                          className='rounded bg-main-accent/15 px-1.5 py-0.5 text-[11px] font-bold text-main-accent hover:bg-main-accent/25'
                        >
                          +50
                        </button>
                      </div>
                    </label>
                    <input
                      type='number'
                      min={0}
                      value={bookmarkInput}
                      onChange={(e) => setBookmarkInput(Math.max(0, parseInt(e.target.value || '0', 10)))}
                      className='w-full rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold text-light-primary dark:text-dark-primary outline-none focus:border-main-accent'
                    />
                  </div>

                  {/* 转发数 */}
                  <div className='flex flex-col gap-1.5 rounded-xl border border-light-border dark:border-dark-border p-3'>
                    <label className='font-bold text-light-primary dark:text-dark-primary flex items-center justify-between'>
                      <span>🔁 转发数 (Reposts)</span>
                      <div className='flex gap-1'>
                        <button
                          type='button'
                          onClick={() => setRepostInput((v) => v + 10)}
                          className='rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/25'
                        >
                          +10
                        </button>
                        <button
                          type='button'
                          onClick={() => setRepostInput((v) => v + 50)}
                          className='rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/25'
                        >
                          +50
                        </button>
                      </div>
                    </label>
                    <input
                      type='number'
                      min={0}
                      value={repostInput}
                      onChange={(e) => setRepostInput(Math.max(0, parseInt(e.target.value || '0', 10)))}
                      className='w-full rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold text-light-primary dark:text-dark-primary outline-none focus:border-main-accent'
                    />
                  </div>

                  {/* 评论数 */}
                  <div className='flex flex-col gap-1.5 rounded-xl border border-light-border dark:border-dark-border p-3'>
                    <label className='font-bold text-light-primary dark:text-dark-primary flex items-center justify-between'>
                      <span>💬 评论数 (Replies)</span>
                      <button
                        type='button'
                        onClick={() => setReplyInput((v) => v + 5)}
                        className='rounded bg-purple-500/15 px-1.5 py-0.5 text-[11px] font-bold text-purple-500 hover:bg-purple-500/25'
                      >
                        +5
                      </button>
                    </label>
                    <input
                      type='number'
                      min={0}
                      value={replyInput}
                      onChange={(e) => setReplyInput(Math.max(0, parseInt(e.target.value || '0', 10)))}
                      className='w-full rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold text-light-primary dark:text-dark-primary outline-none focus:border-main-accent'
                    />
                  </div>
                </>
              )}

              {/* 推荐流权重倍率 */}
              <div className='flex flex-col gap-2 rounded-xl border border-light-border dark:border-dark-border p-3.5'>
                <label className='font-bold text-light-primary dark:text-dark-primary flex items-center justify-between gap-2 flex-wrap'>
                  <span>🚀 推荐流权重倍率</span>
                  <div className='flex gap-1'>
                    {[0.1, 1, 5, 10, 50].map((m) => (
                      <button
                        key={m}
                        type='button'
                        onClick={() => setMultiplierInput(m)}
                        className={cn(
                          'rounded px-2 py-0.5 text-[11px] font-bold transition',
                          multiplierInput === m
                            ? 'bg-main-accent text-white'
                            : 'bg-light-border/60 dark:bg-dark-border/60 text-light-secondary'
                        )}
                      >
                        {m}x
                      </button>
                    ))}
                  </div>
                </label>
                <input
                  type='number'
                  step='0.1'
                  min={0.01}
                  max={1000}
                  value={multiplierInput}
                  onChange={(e) => setMultiplierInput(Math.max(0.01, parseFloat(e.target.value || '1')))}
                  className='w-full rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background px-3 py-1.5 text-sm font-mono font-bold text-light-primary dark:text-dark-primary outline-none focus:border-main-accent'
                />
                {!isAdmin && (
                  <p className='text-[11px] text-light-secondary dark:text-dark-secondary leading-relaxed'>
                    提示：1.0x 为正常权重，5x / 10x 为热门推流加权，0.1x 为降权折叠减少曝光。
                  </p>
                )}
              </div>
            </div>

            <div className='flex items-center justify-end gap-2 pt-2'>
              <Button
                type='button'
                onClick={() => setStatsModalOpen(false)}
                className='rounded-full border border-light-border dark:border-dark-border px-4 py-2 text-xs font-bold text-light-primary dark:text-dark-primary hover:bg-light-primary/5'
              >
                取消
              </Button>
              <Button
                type='button'
                disabled={savingStats}
                onClick={handleSaveCustomStats}
                className='rounded-full bg-main-accent px-5 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50'
              >
                {savingStats ? '保存中...' : '保存修改'}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* 举报内容原生模态框 */}
      <ReportModal
        open={reportModalOpen}
        tweetId={tweetId}
        isComment={Boolean(parentId)}
        onClose={() => setReportModalOpen(false)}
      />

      {/* 管理员高危处罚二次确认模态框 */}
      {confirmAction && (
        <Modal
          modalClassName='max-w-xs bg-main-background w-full p-8 rounded-2xl'
          open={!!confirmAction}
          closeModal={() => setConfirmAction(null)}
        >
          <ActionModal
            title={confirmAction.title}
            description={confirmAction.description}
            mainBtnClassName={confirmAction.btnClass || 'bg-accent-red hover:bg-accent-red/90'}
            mainBtnLabel={confirmAction.btnLabel}
            focusOnMainBtn
            action={confirmAction.onConfirm}
            closeModal={() => setConfirmAction(null)}
          />
        </Modal>
      )}

      {/* 管理员快捷调整帖子数据 / 子管理员设置推流权重按钮 */}
      {canModerate && (
        <Button
          type='button'
          className='main-tab group p-2 hover:bg-main-accent/10 focus-visible:bg-main-accent/10 rounded-full text-main-accent'
          onClick={preventBubbling(() => {
            void openStatsEditor();
          })}
          aria-label={isAdmin ? '修改帖子数据与流量' : '设置推流权重'}
        >
          <div className='relative'>
            <HeroIcon
              className='h-4 w-4 text-main-accent'
              iconName='AdjustmentsHorizontalIcon'
            />
            <ToolTip tip={isAdmin ? '修改点赞/流量/收藏' : '设置推流权重'} />
          </div>
        </Button>
      )}

      {/* 本人或管理员快捷删除按钮，点击即可删除 */}
      {(isOwner || isAdmin) && (
        <Button
          type='button'
          className='main-tab group p-2 hover:bg-accent-red/10 focus-visible:bg-accent-red/10 rounded-full text-light-secondary hover:text-accent-red dark:text-dark-secondary'
          onClick={preventBubbling(openDeleteModal)}
          aria-label={t('common.delete')}
        >
          <div className='relative'>
            <HeroIcon
              className='h-4 w-4 text-light-secondary group-hover:text-accent-red dark:text-dark-secondary'
              iconName='TrashIcon'
            />
            <ToolTip tip={t('common.delete')} />
          </div>
        </Button>
      )}

      <Popover className='relative'>
        {({ open, close }): JSX.Element => (
          <>
            <div ref={moreTriggerWrapRef} className='inline-flex'>
              <Popover.Button
                as={Button}
                className={cn(
                  'main-tab group p-2 hover:bg-accent-blue/10 focus-visible:bg-accent-blue/10 rounded-full',
                  open && 'bg-accent-blue/10 text-accent-blue'
                )}
              >
                <div className='relative'>
                  <HeroIcon
                    className='h-5 w-5 text-light-secondary group-hover:text-accent-blue dark:text-dark-secondary'
                    iconName='EllipsisHorizontalIcon'
                  />
                  {!open && <ToolTip tip={t('common.more')} />}
                </div>
              </Popover.Button>
            </div>

            <PortalAnchoredActionsPanel open={open} triggerRef={moreTriggerWrapRef}>
                  {/* 1. 发起端到端加密私聊（匿名树洞未提供匿名公钥时隐藏入口，避免跳入无效 /messages?recipient=anonymous） */}
                  {!isOwner && (!isAnonymous || Boolean(recipientPublicKey)) && (
                    <Popover.Button
                      className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-main-accent hover:bg-main-sidebar-background text-sm font-bold'
                      as={Button}
                      onClick={preventBubbling(() => {
                        close();
                        if (isAnonymous && recipientPublicKey) {
                          void push(
                            `/messages?anonPostId=${encodeURIComponent(tweetId)}&key=${encodeURIComponent(recipientPublicKey)}`
                          );
                        } else {
                          const targetUser =
                            ownerId && ownerId !== 'anon' && ownerId !== 'deleted'
                              ? ownerId
                              : username;
                          void push(
                            `/messages?recipient=${encodeURIComponent(targetUser)}`
                          );
                        }
                      })}
                    >
                      <HeroIcon iconName='LockClosedIcon' className='h-4 w-4' />
                      <div className='flex flex-col items-start'>
                        <span>{isZh ? '加密私聊' : 'Encrypted Chat'}</span>
                        {publicKeyFingerprint && (
                          <span className='text-[10px] font-mono text-light-secondary dark:text-dark-secondary font-normal'>
                            {publicKeyFingerprint.slice(0, 14)}...
                          </span>
                        )}
                      </div>
                    </Popover.Button>
                  )}

                  {/* 2. 复制帖子链接 */}
                  <Popover.Button
                    className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-light-primary dark:text-dark-primary hover:bg-main-sidebar-background text-sm font-semibold'
                    as={Button}
                    onClick={preventBubbling(() => {
                      close();
                      const url = `${getCanonicalShareOrigin()}/tweet/${tweetId}`;
                      navigator.clipboard?.writeText(url);
                      toast.success(isZh ? '已复制帖子链接' : 'Link copied to clipboard');
                    })}
                  >
                    <HeroIcon iconName='LinkIcon' className='h-4 w-4' />
                    {isZh ? '复制帖子链接' : 'Copy link to post'}
                  </Popover.Button>

                  {/* 2.2 用 Campus Study 解析 */}
                  <Popover.Button
                    className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-main-accent hover:bg-main-sidebar-background text-sm font-bold'
                    as={Button}
                    onClick={preventBubbling(() => {
                      close();
                      if (typeof window !== 'undefined') {
                        window.location.assign(`/study/?sso=1&from_post=${encodeURIComponent(tweetId)}`);
                      }
                    })}
                  >
                    <HeroIcon iconName='AcademicCapIcon' className='h-4 w-4' />
                    {isZh ? '用 Campus Study 解析' : 'Solve in Campus Study'}
                  </Popover.Button>

                  {/* 2.5 举报违规内容（AI 初审 + 推送管理员） */}
                  {!isOwner && (
                    <Popover.Button
                      className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-rose-500 hover:bg-rose-500/10 text-sm font-bold'
                      as={Button}
                      onClick={preventBubbling(() => {
                        close();
                        if (!user) {
                          toast.error(isZh ? '请先登录后再提交举报' : 'Please sign in to report content');
                          return;
                        }
                        setReportModalOpen(true);
                      })}
                    >
                      <HeroIcon iconName='FlagIcon' className='h-4 w-4' />
                      {isZh ? (parentId ? '举报该评论' : '举报该帖子') : 'Report content'}
                    </Popover.Button>
                  )}

                  {/* 3. 发布后修改可见范围（本人未被锁定时或超级管理员可见） */}
                  {(isAdmin || (isOwner && !visibilityLocked)) && !parentId && (
                    <Popover.Button
                      className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-main-accent hover:bg-main-sidebar-background text-sm font-bold'
                      as={Button}
                      onClick={preventBubbling(() => {
                        close();
                        openVisibilityModal();
                      })}
                    >
                      <HeroIcon iconName='GlobeAmericasIcon' className='h-4 w-4' />
                      {isZh ? '修改可见范围' : 'Edit visibility'}
                    </Popover.Button>
                  )}

                  {/* 作者本人在帖子被管理员锁定时显示锁定提示，不可调回 */}
                  {isOwner && !isAdmin && visibilityLocked && !parentId && (
                    <Popover.Button
                      className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 text-xs font-bold'
                      as={Button}
                      onClick={preventBubbling(() => {
                        close();
                        toast.error(
                          isZh
                            ? '该帖子已被管理员设为仅自己可见，无法自行调回公开'
                            : 'Locked to Self-Only by moderator'
                        );
                      })}
                    >
                      <HeroIcon iconName='LockClosedIcon' className='h-4 w-4' />
                      {isZh ? '已被设为仅自己可见（不可调回）' : 'Locked to Self-Only'}
                    </Popover.Button>
                  )}

                  {/* 普通用户本人的删帖 */}
                  {(isOwner && !isAdmin) && (
                    <Popover.Button
                      className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-accent-red hover:bg-main-sidebar-background text-sm font-semibold'
                      as={Button}
                      onClick={preventBubbling(() => {
                        close();
                        openDeleteModal();
                      })}
                    >
                      <HeroIcon iconName='TrashIcon' className='h-4 w-4' />
                      {t('common.delete')}
                    </Popover.Button>
                  )}

                  {/* 首页置顶 / 取消置顶（仅管理员，仅主帖） */}
                  {isAdmin && !parentId && (
                    <Popover.Button
                      className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-main-accent hover:bg-main-sidebar-background text-sm font-bold'
                      as={Button}
                      onClick={preventBubbling(() => {
                        close();
                        void handleToggleHomePin();
                      })}
                    >
                      <HeroIcon iconName='MapPinIcon' className='h-4 w-4' />
                      {pinnedOnHome
                        ? isZh
                          ? '取消首页置顶'
                          : 'Unpin from Home'
                        : isZh
                        ? '置顶到首页'
                        : 'Pin to Home'}
                    </Popover.Button>
                  )}

                  {/* 管理员 / 子管理员专区 */}
                  {canModerate && (
                    <div className='flex flex-col'>
                      <div className='px-4 py-1.5 text-[11px] font-bold uppercase tracking-wider text-light-secondary dark:text-dark-secondary border-b border-light-border dark:border-dark-border'>
                        {isAdmin
                          ? t('admin.admin_actions')
                          : isZh
                          ? '子管理员操作'
                          : 'Sub-Admin Actions'}
                      </div>

                      {/* 0A. 一键设为仅自己可见（锁定） / 解除锁定恢复公开 */}
                      {!parentId && (!isOwner || isAdmin) && (
                        visibility === 'self' && visibilityLocked ? (
                          <Popover.Button
                            className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-emerald-600 dark:text-emerald-400 hover:bg-main-sidebar-background text-sm font-bold'
                            as={Button}
                            onClick={preventBubbling(() => {
                              close();
                              void handleModeratorSetSelfOnly(false);
                            })}
                          >
                            <HeroIcon iconName='LockOpenIcon' className='h-4 w-4' />
                            {isZh ? '解除仅自己可见（恢复公开）' : 'Unlock & Restore Public'}
                          </Popover.Button>
                        ) : (
                          <Popover.Button
                            className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-amber-600 dark:text-amber-400 hover:bg-main-sidebar-background text-sm font-bold'
                            as={Button}
                            onClick={preventBubbling(() => {
                              close();
                              void handleModeratorSetSelfOnly(true);
                            })}
                          >
                            <HeroIcon iconName='LockClosedIcon' className='h-4 w-4' />
                            {isZh ? '设为仅自己可见（锁定）' : 'Set Self-Only (Lock)'}
                          </Popover.Button>
                        )
                      )}

                      {/* 0B. 超管：修改点赞/流量/收藏数据；子管理：设置推流权重 */}
                      <Popover.Button
                        className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-main-accent hover:bg-main-sidebar-background text-sm font-bold'
                        as={Button}
                        onClick={preventBubbling(() => {
                          close();
                          void openStatsEditor();
                        })}
                      >
                        <HeroIcon iconName='AdjustmentsHorizontalIcon' className='h-4 w-4' />
                        {isAdmin
                          ? isZh
                            ? '修改点赞/流量/收藏数据'
                            : 'Edit Likes / Views / Bookmarks'
                          : isZh
                          ? '自定义设置推流权重'
                          : 'Set Traffic Weight'}
                      </Popover.Button>

                      {/* 1. 删除帖子（仅超级管理员） */}
                      {isAdmin && (
                        <Popover.Button
                          className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-accent-red hover:bg-main-sidebar-background text-sm font-semibold'
                          as={Button}
                          onClick={preventBubbling(() => {
                            close();
                            openDeleteModal();
                          })}
                        >
                          <HeroIcon iconName='TrashIcon' className='h-4 w-4' />
                          {t('admin.delete_post')}
                        </Popover.Button>
                      )}

                      {/* 2. 提升流量 5x */}
                      <Popover.Button
                        className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-accent-blue hover:bg-main-sidebar-background text-sm font-semibold'
                        as={Button}
                        onClick={preventBubbling(() => {
                          close();
                          void handleTrafficChange(5.0);
                        })}
                      >
                        <HeroIcon iconName='BoltIcon' className='h-4 w-4' />
                        {t('admin.boost_traffic_5x')}
                      </Popover.Button>

                      {/* 3. 强推流量 10x */}
                      <Popover.Button
                        className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-purple-500 hover:bg-main-sidebar-background text-sm font-semibold'
                        as={Button}
                        onClick={preventBubbling(() => {
                          close();
                          void handleTrafficChange(10.0);
                        })}
                      >
                        <HeroIcon iconName='SparklesIcon' className='h-4 w-4' />
                        {t('admin.boost_traffic_10x')}
                      </Popover.Button>

                      {/* 4. 压制流量 0.1x */}
                      <Popover.Button
                        className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-amber-500 hover:bg-main-sidebar-background text-sm font-semibold'
                        as={Button}
                        onClick={preventBubbling(() => {
                          close();
                          void handleTrafficChange(0.1);
                        })}
                      >
                        <HeroIcon iconName='ArrowTrendingDownIcon' className='h-4 w-4' />
                        {t('admin.reduce_traffic_01x')}
                      </Popover.Button>

                      {/* 5. 恢复常态 1.0x */}
                      <Popover.Button
                        className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-light-secondary hover:bg-main-sidebar-background text-sm font-semibold'
                        as={Button}
                        onClick={preventBubbling(() => {
                          close();
                          void handleTrafficChange(1.0);
                        })}
                      >
                        <HeroIcon iconName='ArrowPathIcon' className='h-4 w-4' />
                        {t('admin.reset_traffic')}
                      </Popover.Button>

                      {(canMuteAuthor || isAdmin) && (
                        <div className='my-1 border-t border-light-border dark:border-dark-border' />
                      )}

                      {/* 6. 禁言 / 解除禁言作者（超管与子管理均支持） */}
                      {canMuteAuthor && (
                        isAuthorMuted ? (
                          <Popover.Button
                            className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-emerald-600 dark:text-emerald-400 hover:bg-main-sidebar-background text-sm font-bold'
                            as={Button}
                            onClick={preventBubbling(() => {
                              close();
                              void handleSetMuteAuthor(false);
                            })}
                          >
                            <HeroIcon iconName='CheckCircleIcon' className='h-4 w-4' />
                            {isZh ? '解除作者禁言' : 'Unmute Author'}
                          </Popover.Button>
                        ) : (
                          <Popover.Button
                            className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-amber-600 hover:bg-main-sidebar-background text-sm font-semibold'
                            as={Button}
                            onClick={preventBubbling(() => {
                              close();
                              setConfirmAction({
                                title: isZh ? '确认禁言该帖子作者？' : 'Mute Author?',
                                description: isZh
                                  ? '禁言后该作者将无法发布任何帖子或评论（包括实名与匿名均受拦截）。'
                                  : 'Author will be prevented from posting any new tweets.',
                                btnLabel: isZh ? '确认禁言' : 'Mute',
                                btnClass: 'bg-amber-600 hover:bg-amber-700 text-white',
                                onConfirm: () => handleSetMuteAuthor(true)
                              });
                            })}
                          >
                            <HeroIcon iconName='NoSymbolIcon' className='h-4 w-4' />
                            {t('admin.mute_user')}
                          </Popover.Button>
                        )
                      )}

                      {/* 7~8. 封禁账号 / 封禁设备与IP / 删号 / 解除全部惩罚（严格仅限超级管理员） */}
                      {isAdmin && (
                        <>
                          {isAuthorBanned ? (
                            <Popover.Button
                              className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-emerald-600 dark:text-emerald-400 hover:bg-main-sidebar-background text-sm font-bold'
                              as={Button}
                              onClick={preventBubbling(() => {
                                close();
                                void handleSetBanAuthor(false);
                              })}
                            >
                              <HeroIcon iconName='ShieldCheckIcon' className='h-4 w-4' />
                              {isZh ? '解除账号封禁' : 'Unban Account'}
                            </Popover.Button>
                          ) : (
                            <Popover.Button
                              className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-accent-red hover:bg-main-sidebar-background text-sm font-semibold'
                              as={Button}
                              onClick={preventBubbling(() => {
                                close();
                                setConfirmAction({
                                  title: isZh ? '⚠️ 严重警告：确认封禁账号？' : 'Warning: Ban Account?',
                                  description: isZh
                                    ? '此操作将立即封禁该作者账号，禁止登录并强拦截所有接口请求！'
                                    : 'Account will be permanently banned and blocked from logging in.',
                                  btnLabel: isZh ? '立即封禁' : 'Ban Account',
                                  btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
                                  onConfirm: () => handleSetBanAuthor(true)
                                });
                              })}
                            >
                              <HeroIcon iconName='ShieldExclamationIcon' className='h-4 w-4' />
                              {t('admin.ban_user')}
                            </Popover.Button>
                          )}

                          {/* 7.5 封禁发帖人设备与网络 IP（防代理绕过·保护共享出口正常同学） */}
                          <Popover.Button
                            className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-accent-red hover:bg-accent-red/10 text-sm font-extrabold'
                            as={Button}
                            onClick={preventBubbling(() => {
                              close();
                              setConfirmAction({
                                title: isZh ? '🚫 封禁发帖人设备与 IP 并清空刷屏？' : 'Ban Author Device & IP?',
                                description: isZh
                                  ? '将穿透锁定该作者的设备与硬件指纹（即使切换多个代理节点或注册新小号也无法绕过），智能保护同校园网共享出口的无辜同学，并一键封禁其关联小号、清空全部刷屏帖子与评论！'
                                  : 'Lock device/hardware fingerprints across proxies, protect innocent users on shared IPs, and purge spam posts.',
                                btnLabel: isZh ? '封设备与IP + 清帖' : 'Ban Device/IP & Purge',
                                btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
                                onConfirm: () => handleBanAuthorIp(false)
                              });
                            })}
                          >
                            <HeroIcon iconName='GlobeAltIcon' className='h-4 w-4' />
                            {isZh ? '封禁设备与IP（防绕过·含清帖）' : 'Ban Device/IP & Purge'}
                          </Popover.Button>

                          {/* 7.6 永久注销并删除发帖人账号 */}
                          <Popover.Button
                            className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-rose-600 dark:text-rose-400 hover:bg-rose-600/10 text-sm font-bold'
                            as={Button}
                            onClick={preventBubbling(() => {
                              close();
                              setConfirmAction({
                                title: isZh
                                  ? '🗑️ 确认永久删除该发帖人账号？'
                                  : 'Delete Author Account Forever?',
                                description: isZh
                                  ? '将从数据库彻底删除该发帖人的账号（支持穿透匿名帖），并清空其所有帖子、评论、互动与单聊记录，原账号名立即释放。此操作不可恢复！'
                                  : 'Permanently delete the author account and all associated posts and messages.',
                                btnLabel: isZh ? '永久删号 + 清帖' : 'Delete Account',
                                btnClass: 'bg-accent-red hover:bg-accent-red/90 text-white',
                                onConfirm: () => handleDeleteAuthorAccount()
                              });
                            })}
                          >
                            <HeroIcon iconName='UserMinusIcon' className='h-4 w-4' />
                            {isZh ? '彻底删除作者账号（含清帖）' : 'Delete Author Account'}
                          </Popover.Button>

                          {/* 8. 通用一键解除该作者所有惩罚 */}
                          <Popover.Button
                            className='accent-tab flex w-full items-center gap-3 px-4 py-2.5 text-emerald-600 dark:text-emerald-400 hover:bg-main-sidebar-background text-sm font-bold border-t border-light-border/60 dark:border-dark-border/60'
                            as={Button}
                            onClick={preventBubbling(() => {
                              close();
                              void handleSetBanAuthor(false);
                            })}
                          >
                            <HeroIcon iconName='SparklesIcon' className='h-4 w-4' />
                            {isZh ? '解除作者全部惩罚' : 'Lift All Punishments'}
                          </Popover.Button>
                        </>
                      )}
                    </div>
                  )}
            </PortalAnchoredActionsPanel>
          </>
        )}
      </Popover>
    </div>
  );
}
