// src/components/sidebar/mobile-sidebar.tsx
import { useState, useEffect } from 'react';
import { useAuth } from '@lib/context/auth-context';
import { useModal } from '@lib/hooks/useModal';
import { Button } from '@components/ui/button';
import { Modal } from '@components/modal/modal';
import { AuthModal } from '@components/modal/auth-modal';
import { MobileSidebarModal } from '@components/modal/mobile-sidebar-modal';
import { UserAvatar } from '@components/user/user-avatar';
import { HeroIcon } from '@components/ui/hero-icon';
import type { Variants } from 'framer-motion';

const variant: Variants = {
  initial: { x: '-100%', opacity: 0.95 },
  animate: {
    x: 0,
    opacity: 1,
    transition: { type: 'spring', stiffness: 360, damping: 34 }
  },
  exit: { x: '-100%', opacity: 0.95, transition: { duration: 0.22 } }
};

export function MobileSidebar(): JSX.Element {
  const { user } = useAuth();
  const { open, openModal, closeModal } = useModal();
  const [authModalOpen, setAuthModalOpen] = useState(false);

  useEffect(() => {
    if (!user && open) {
      closeModal();
    }
    if (user && authModalOpen) {
      setAuthModalOpen(false);
    }
  }, [user, open, authModalOpen, closeModal]);

  if (!user) {
    return (
      <>
        <Button
          type='button'
          className='accent-tab flex items-center gap-1.5 rounded-full px-1.5 py-1 text-light-primary dark:text-white md:hidden'
          onClick={() => setAuthModalOpen(true)}
        >
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-light-primary/10 dark:bg-white/10'>
            <HeroIcon className='h-5 w-5' iconName='UserIcon' />
          </div>
          <HeroIcon className='h-5 w-5 text-light-primary dark:text-dark-primary stroke-[2.2]' iconName='Bars3Icon' />
        </Button>
        <AuthModal
          open={authModalOpen}
          initialView='login'
          closeModal={() => setAuthModalOpen(false)}
        />
      </>
    );
  }

  const { photoURL, name } = user;

  return (
    <>
      <Modal
        className='p-0 flex items-stretch justify-start overflow-hidden'
        modalAnimation={variant}
        modalClassName='h-full max-h-[100dvh] w-[285px] sm:w-[310px] bg-white dark:bg-black m-0 rounded-none shadow-2xl border-r border-light-border dark:border-dark-border flex flex-col overflow-hidden'
        open={open}
        closeModal={closeModal}
      >
        <MobileSidebarModal {...user} closeModal={closeModal} />
      </Modal>
      {/* 头像 + 头像右侧三横杠，点击头像或右侧三横杠均可呼出侧滑菜单进入个人中心 */}
      <button
        type='button'
        aria-label='打开个人中心菜单'
        className='accent-tab flex items-center gap-1.5 rounded-full px-1.5 py-1 transition hover:bg-light-primary/5 dark:hover:bg-white/5 active:scale-95 md:hidden'
        onClick={openModal}
      >
        <UserAvatar src={photoURL} alt={name} size={30} />
        <HeroIcon
          iconName='Bars3Icon'
          className='h-5 w-5 text-light-primary dark:text-dark-primary stroke-[2.2]'
        />
      </button>
    </>
  );
}
