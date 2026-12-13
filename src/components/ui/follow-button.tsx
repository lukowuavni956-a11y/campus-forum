// src/components/ui/follow-button.tsx
import { useState } from 'react';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { useModal } from '@lib/hooks/useModal';
import { manageFollow } from '@lib/firebase/utils';
import { invalidateUserProfileCache } from '@lib/navigation-cache';
import { preventBubbling } from '@lib/utils';
import { Modal } from '@components/modal/modal';
import { ActionModal } from '@components/modal/action-modal';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';

type FollowButtonProps = {
  userTargetId: string;
  userTargetUsername: string;
};

export function FollowButton({
  userTargetId,
  userTargetUsername
}: FollowButtonProps): JSX.Element | null {
  const { user, refreshUser, updateFollowingOptimistic } = useAuth();
  const { isZh } = useI18n();
  const { open, openModal, closeModal } = useModal();
  const [submitting, setSubmitting] = useState(false);

  if (!user || !userTargetId || user.id === userTargetId || user.uid === userTargetId) {
    return null;
  }

  const { id: userId, following, followers } = user ?? {};

  const userIsFollowed =
    Array.isArray(following) && following.includes(userTargetId);
  const targetFollowsMe =
    Array.isArray(followers) && followers.includes(userTargetId);
  const isMutual = userIsFollowed && targetFollowsMe;

  const handleFollow = async (): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    updateFollowingOptimistic(userTargetId, true);
    try {
      await manageFollow('follow', userId as string, userTargetId);
      invalidateUserProfileCache();
      await refreshUser();
      window.dispatchEvent(new CustomEvent('x-campus:profile-updated'));
    } catch {
      updateFollowingOptimistic(userTargetId, false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnfollow = async (): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    closeModal();
    updateFollowingOptimistic(userTargetId, false);
    try {
      await manageFollow('unfollow', userId as string, userTargetId);
      invalidateUserProfileCache();
      await refreshUser();
      window.dispatchEvent(new CustomEvent('x-campus:profile-updated'));
    } catch {
      updateFollowingOptimistic(userTargetId, true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Modal
        modalClassName='flex flex-col gap-6 max-w-xs bg-main-background w-full p-8 rounded-2xl'
        open={open}
        closeModal={closeModal}
      >
        <ActionModal
          title={isZh ? `取消关注 @${userTargetUsername}？` : `Unfollow @${userTargetUsername}?`}
          description={
            isZh
              ? '对方的动态将不再出现在你的「正在关注」时间线中，但你仍可访问其个人主页。'
              : 'Their posts will no longer show up in your Following timeline.'
          }
          mainBtnLabel={isZh ? '取消关注' : 'Unfollow'}
          action={handleUnfollow}
          closeModal={closeModal}
        />
      </Modal>
      {userIsFollowed ? (
        <Button
          disabled={submitting}
          className='group dark-bg-tab shrink-0 whitespace-nowrap self-start border border-light-line-reply px-3.5 py-1.5 text-sm
                     font-bold hover:border-accent-red hover:bg-accent-red/10 hover:text-accent-red
                     dark:border-light-secondary'
          onClick={preventBubbling(openModal)}
        >
          <span className='inline-flex items-center gap-1 group-hover:hidden'>
            {isMutual && (
              <HeroIcon iconName='ArrowsRightLeftIcon' className='h-3.5 w-3.5 shrink-0 text-main-accent' />
            )}
            <span>{isMutual ? (isZh ? '互相关注' : 'Mutual') : isZh ? '正在关注' : 'Following'}</span>
          </span>
          <span className='hidden group-hover:inline'>
            {isZh ? '取消关注' : 'Unfollow'}
          </span>
        </Button>
      ) : (
        <Button
          disabled={submitting}
          className='shrink-0 whitespace-nowrap self-start border bg-light-primary px-3.5 py-1.5 text-sm font-bold text-white hover:bg-light-primary/90 
                     focus-visible:bg-light-primary/90 active:bg-light-border/75 dark:bg-light-border 
                     dark:text-light-primary dark:hover:bg-light-border/90 dark:focus-visible:bg-light-border/90 
                     dark:active:bg-light-border/75'
          onClick={preventBubbling(handleFollow)}
        >
          {targetFollowsMe ? (isZh ? '回关' : 'Follow back') : isZh ? '关注' : 'Follow'}
        </Button>
      )}
    </>
  );
}
