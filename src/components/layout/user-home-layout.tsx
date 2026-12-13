import { useRouter } from 'next/router';
import { motion } from 'framer-motion';
import { useAuth } from '@lib/context/auth-context';
import { useUser } from '@lib/context/user-context';
import { SEO } from '@components/common/seo';
import { UserHomeCover } from '@components/user/user-home-cover';
import { UserHomeAvatar } from '@components/user/user-home-avatar';
import { UserDetails } from '@components/user/user-details';
import { UserNav } from '@components/user/user-nav';
import { Button } from '@components/ui/button';
import { ProfilePageSkeleton } from '@components/ui/skeleton';
import { HeroIcon } from '@components/ui/hero-icon';
import { ToolTip } from '@components/ui/tooltip';
import { FollowButton } from '@components/ui/follow-button';
import { UserEditProfile } from '@components/user/user-edit-profile';
import { UserShare } from '@components/user/user-share';
import { Modal } from '@components/modal/modal';
import { Input } from '@components/input/input';
import { useModal } from '@lib/hooks/useModal';
import { useI18n } from '@lib/i18n';
import type { LayoutProps } from './common-layout';

const SMOOTH_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export function UserHomeLayout({ children }: LayoutProps): JSX.Element {
  const { user, isAdmin } = useAuth();
  const { user: userData, loading } = useUser();
  const router = useRouter();
  const { t, isZh } = useI18n();
  const {
    open: postModalOpen,
    openModal: openPostModal,
    closeModal: closePostModal
  } = useModal();

  const {
    query: { id }
  } = router;

  const coverData = userData?.coverPhotoURL
    ? { src: userData.coverPhotoURL, alt: userData.name }
    : null;

  const profileData = userData
    ? { src: userData.photoURL, alt: userData.name }
    : null;

  const { id: userId } = user ?? {};

  const isOwner = Boolean(
    userData &&
      user &&
      (userData.id === userId ||
        (userData as any).uid === (user as any).uid ||
        userData.username === user.username)
  );

  return (
    <>
      {userData && (
        <SEO
          title={`${`${userData.name} (@${userData.username})`} / JW`}
        />
      )}
      <Modal
        className='p-0 flex items-stretch justify-center'
        modalClassName='bg-main-background w-screen h-[100dvh] min-h-screen max-w-none m-0 rounded-none flex flex-col overflow-y-auto'
        open={postModalOpen}
        closeModal={closePostModal}
      >
        <Input modal closeModal={closePostModal} />
      </Modal>
      <motion.section
        key={userData?.id || String(id || 'profile')}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: SMOOTH_EASE }}
      >
        {loading ? (
          <ProfilePageSkeleton feedCount={4} />
        ) : !userData ? (
          <>
            <UserHomeCover />
            <div className='flex flex-col gap-8'>
              <div className='relative flex flex-col gap-3 px-4 py-3'>
                <UserHomeAvatar />
                <p className='text-xl font-bold'>@{id}</p>
              </div>
              <div className='p-8 text-center'>
                <p className='text-3xl font-bold'>
                  {isZh ? '该账号不存在' : 'This account doesn’t exist'}
                </p>
                <p className='text-light-secondary dark:text-dark-secondary'>
                  {isZh ? '请尝试搜索其他同学。' : 'Try searching for another.'}
                </p>
              </div>
            </div>
          </>
        ) : (
          <>
            <motion.div
              initial={{ opacity: 0.72, scale: 1.015 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.36, ease: SMOOTH_EASE }}
              className='overflow-hidden'
            >
              <UserHomeCover coverData={coverData} />
            </motion.div>
            <div className='relative flex flex-col gap-3 px-4 py-3'>
              <div className='flex justify-between'>
                <motion.div
                  initial={{ opacity: 0, y: 8, scale: 0.94 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ duration: 0.3, delay: 0.03, ease: SMOOTH_EASE }}
                >
                  <UserHomeAvatar profileData={profileData} />
                </motion.div>
                {isOwner ? (
                  <div className='flex items-center gap-2 self-start'>
                    <Button
                      type='button'
                      className='flex items-center gap-1 rounded-full bg-[#0F1419] px-4 py-1.5 text-sm font-bold text-white shadow-sm transition hover:bg-[#272C30] active:scale-95 dark:bg-[#EFF3F4] dark:text-[#0F1419] dark:hover:bg-[#D7DBDC]'
                      onClick={openPostModal}
                    >
                      <HeroIcon iconName='PlusIcon' className='h-4 w-4' />
                      <span>{t('common.post') || '发帖'}</span>
                    </Button>
                    <UserEditProfile />
                  </div>
                ) : (
                  <div className='flex flex-wrap justify-end gap-2 self-start'>
                    <UserShare username={userData.username} />
                    <Button
                      className='dark-bg-tab group relative border border-light-line-reply p-2
                                 hover:bg-light-primary/10 active:bg-light-primary/20 dark:border-light-secondary 
                                 dark:hover:bg-dark-primary/10 dark:active:bg-dark-primary/20'
                      onClick={() => {
                        const targetId = (userData as any).uid || userData.id;
                        router.push(`/messages?recipient=${targetId}`);
                      }}
                    >
                      <HeroIcon className='h-5 w-5' iconName='EnvelopeIcon' />
                      <ToolTip tip={t('messages.start_conversation') || '发私信'} />
                    </Button>
                    <FollowButton
                      userTargetId={userData.id}
                      userTargetUsername={userData.username}
                    />
                    {isAdmin && <UserEditProfile hide />}
                  </div>
                )}
              </div>
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.28, delay: 0.05, ease: SMOOTH_EASE }}
              >
                <UserDetails {...userData} />
              </motion.div>
            </div>
          </>
        )}
      </motion.section>
      {userData && (
        <motion.div
          key={`feed-${userData.id}`}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: 0.08, ease: SMOOTH_EASE }}
        >
          <UserNav />
          {children}
        </motion.div>
      )}
    </>
  );
}
