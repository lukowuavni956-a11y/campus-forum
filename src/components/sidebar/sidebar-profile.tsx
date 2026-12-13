import { useState, useEffect, useRef, useCallback } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Menu, Portal } from '@headlessui/react';
import cn from 'clsx';
import { useAuth } from '@lib/context/auth-context';
import { useModal } from '@lib/hooks/useModal';
import { Modal } from '@components/modal/modal';
import { ActionModal } from '@components/modal/action-modal';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';
import { CustomIcon } from '@components/ui/custom-icon';
import { UserAvatar } from '@components/user/user-avatar';
import { UserName } from '@components/user/user-name';
import { UserUsername } from '@components/user/user-username';
import {
  variants,
  computeSidebarPopupStyle,
  type SidebarFloatingPlacement
} from './more-settings';

function ProfileMenuPositionSync({
  open,
  onSync
}: {
  open: boolean;
  onSync: () => void;
}): null {
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    onSync();
    const handleSync = () => onSync();
    window.addEventListener('scroll', handleSync, true);
    window.addEventListener('resize', handleSync);
    return () => {
      window.removeEventListener('scroll', handleSync, true);
      window.removeEventListener('resize', handleSync);
    };
  }, [open, onSync]);
  return null;
}

export function SidebarProfile({
  compactMode
}: {
  compactMode?: boolean;
}): JSX.Element | null {
  const { user, signOut } = useAuth();
  const { open, openModal, closeModal } = useModal();
  const buttonWrapRef = useRef<HTMLDivElement | null>(null);
  const [popupLayout, setPopupLayout] = useState<SidebarFloatingPlacement>(() =>
    computeSidebarPopupStyle(null, 136)
  );

  const syncPopupPosition = useCallback(() => {
    setPopupLayout(computeSidebarPopupStyle(buttonWrapRef.current, 136));
  }, []);

  if (!user) {
    return null;
  }

  const { name, username, verified, verifiedType, photoURL } = user;

  return (
    <>
      <Modal
        modalClassName='max-w-xs bg-main-background w-full p-8 rounded-2xl'
        open={open}
        closeModal={closeModal}
      >
        <ActionModal
          useIcon
          focusOnMainBtn
          title='退出登录 JW？'
          description='你可以随时重新登录。退出登录将清理本地活跃会话。'
          mainBtnLabel='退出登录'
          action={async () => {
            closeModal();
            await signOut();
          }}
          closeModal={closeModal}
        />
      </Modal>
      <Menu className='relative w-full shrink-0' as='section'>
        {({ open: menuOpen }): JSX.Element => (
          <>
            <ProfileMenuPositionSync open={menuOpen} onSync={syncPopupPosition} />
            <div ref={buttonWrapRef} className='w-full shrink-0'>
              <Menu.Button
                className={cn(
                  `custom-button main-tab dark-bg-tab flex items-center
                   hover:bg-light-primary/[0.08] active:bg-light-primary/15
                   dark:hover:bg-dark-primary/10 dark:active:bg-dark-primary/20`,
                  compactMode === undefined
                    ? 'mx-auto h-12 w-12 justify-center rounded-full p-0 xl:mx-0 xl:h-auto xl:w-full xl:justify-between xl:rounded-2xl xl:px-3 xl:py-2.5'
                    : compactMode
                    ? 'mx-auto h-12 w-12 justify-center rounded-full p-0'
                    : 'w-full justify-between rounded-2xl px-3 py-2.5',
                  menuOpen && 'bg-light-primary/[0.08] dark:bg-dark-primary/10'
                )}
              >
                <div className='flex min-w-0 items-center'>
                  <UserAvatar src={photoURL} alt={name} size={40} />
                  <div
                    className={
                      compactMode === undefined
                        ? 'ml-3 hidden min-w-0 flex-1 flex-col items-start truncate text-start leading-5 xl:flex'
                        : compactMode
                        ? 'hidden'
                        : 'ml-3 flex min-w-0 flex-1 flex-col items-start truncate text-start leading-5'
                    }
                  >
                    <UserName
                      name={name}
                      className='start'
                      verified={verified}
                      verifiedType={verifiedType}
                    />
                    <UserUsername username={username} disableLink />
                  </div>
                </div>
                <HeroIcon
                  className={
                    compactMode === undefined
                      ? 'ml-2 hidden h-5 w-5 shrink-0 text-light-secondary dark:text-dark-secondary xl:block'
                      : compactMode
                      ? 'hidden'
                      : 'ml-2 block h-5 w-5 shrink-0 text-light-secondary dark:text-dark-secondary'
                  }
                  iconName='EllipsisHorizontalIcon'
                />
              </Menu.Button>
            </div>
            <Portal>
              <AnimatePresence>
                {menuOpen && (
                  <Menu.Items
                    style={popupLayout.style}
                    className='menu-container overscroll-contain rounded-xl'
                    as={motion.div}
                    {...variants}
                    static
                  >
                    <Menu.Item
                      className='flex items-center justify-between border-b 
                                 border-light-border px-4 py-3 dark:border-dark-border'
                      as='div'
                      disabled
                    >
                      <div className='flex min-w-0 items-center truncate'>
                        <UserAvatar src={photoURL} alt={name} />
                        <div className='ml-3 flex min-w-0 flex-col items-start truncate'>
                          <UserName
                            name={name}
                            verified={verified}
                            verifiedType={verifiedType}
                          />
                          <UserUsername username={username} disableLink />
                        </div>
                      </div>
                      <i className='ml-3 shrink-0'>
                        <HeroIcon
                          className='h-5 w-5 text-main-accent'
                          iconName='CheckIcon'
                        />
                      </i>
                    </Menu.Item>
                    <Menu.Item>
                      {({ active }): JSX.Element => (
                        <Button
                          className={cn(
                            'flex w-full items-center rounded-xl rounded-t-none px-4 py-3.5',
                            active && 'bg-main-sidebar-background'
                          )}
                          onClick={openModal}
                        >
                          <HeroIcon className='mr-3 h-5 w-5 shrink-0' iconName='ArrowRightOnRectangleIcon' />
                          <span className='truncate'>退出登录 @{username}</span>
                        </Button>
                      )}
                    </Menu.Item>
                    {popupLayout.placedSide === 'above' && (
                      <i
                        className='pointer-events-none absolute -bottom-[10px] left-4 rotate-180
                                   [filter:drop-shadow(#cfd9de_1px_-1px_1px)] 
                                   dark:[filter:drop-shadow(#333639_1px_-1px_1px)]
                                   xl:left-1/2 xl:-translate-x-1/2'
                      >
                        <CustomIcon
                          className='h-4 w-6 fill-main-background'
                          iconName='TriangleIcon'
                        />
                      </i>
                    )}
                  </Menu.Items>
                )}
              </AnimatePresence>
            </Portal>
          </>
        )}
      </Menu>
    </>
  );
}
