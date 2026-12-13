import { useState, useEffect, useRef, useCallback, type CSSProperties } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Menu, Portal } from '@headlessui/react';
import cn from 'clsx';
import { useModal } from '@lib/hooks/useModal';
import { preventBubbling } from '@lib/utils';
import { Modal } from '@components/modal/modal';
import { DisplayModal } from '@components/modal/display-modal';
import { HeroIcon } from '@components/ui/hero-icon';
import { Button } from '@components/ui/button';
import { MenuLink } from './menu-link';
import { useI18n } from '@lib/i18n';
import type { Variants } from 'framer-motion';

export const variants: Variants = {
  initial: { opacity: 0, y: 8 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.16, ease: [0.22, 1, 0.36, 1] }
  },
  exit: { opacity: 0, y: 6, transition: { duration: 0.12 } }
};

export interface SidebarFloatingPlacement {
  style: CSSProperties;
  placedSide: 'above' | 'below' | 'right';
}

export function computeSidebarPopupStyle(
  anchorEl: HTMLElement | null,
  estimatedHeight: number
): SidebarFloatingPlacement {
  if (typeof window === 'undefined' || !anchorEl) {
    return {
      placedSide: 'above',
      style: {
        position: 'fixed',
        left: 12,
        bottom: 72,
        width: 248,
        zIndex: 60
      }
    };
  }

  const rect = anchorEl.getBoundingClientRect();
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 520;
  const margin = 8;
  const gap = 8;

  const width = Math.min(
    Math.max(Math.round(rect.width), 248),
    300,
    Math.max(200, vw - margin * 2)
  );
  const clampedLeft = Math.max(margin, Math.min(Math.round(rect.left), vw - width - margin));
  const spaceAbove = rect.top - margin - gap;
  const spaceBelow = vh - rect.bottom - margin - gap;
  const spaceRight = vw - rect.right - margin - gap;

  if (spaceAbove >= estimatedHeight || (spaceAbove >= 175 && spaceAbove >= spaceBelow)) {
    return {
      placedSide: 'above',
      style: {
        position: 'fixed',
        left: clampedLeft,
        bottom: Math.max(margin, Math.round(vh - rect.top + gap)),
        width,
        maxHeight: Math.max(120, Math.floor(spaceAbove)),
        overflowY: 'auto',
        zIndex: 60
      }
    };
  }

  if (spaceBelow >= estimatedHeight || spaceBelow >= 175) {
    return {
      placedSide: 'below',
      style: {
        position: 'fixed',
        left: clampedLeft,
        top: Math.max(margin, Math.round(rect.bottom + gap)),
        width,
        maxHeight: Math.max(120, Math.floor(spaceBelow)),
        overflowY: 'auto',
        zIndex: 60
      }
    };
  }

  if (spaceRight >= width) {
    const availH = Math.max(120, vh - margin * 2);
    const targetH = Math.min(estimatedHeight, availH);
    const topPos = Math.max(
      margin,
      Math.min(Math.round(rect.bottom - targetH), vh - targetH - margin)
    );
    return {
      placedSide: 'right',
      style: {
        position: 'fixed',
        left: Math.round(rect.right + gap),
        top: topPos,
        width,
        maxHeight: availH,
        overflowY: 'auto',
        zIndex: 60
      }
    };
  }

  if (spaceAbove >= spaceBelow) {
    return {
      placedSide: 'above',
      style: {
        position: 'fixed',
        left: clampedLeft,
        bottom: Math.max(margin, Math.round(vh - rect.top + gap)),
        width,
        maxHeight: Math.max(110, Math.floor(spaceAbove)),
        overflowY: 'auto',
        zIndex: 60
      }
    };
  }

  return {
    placedSide: 'below',
    style: {
      position: 'fixed',
      left: clampedLeft,
      top: Math.max(margin, Math.round(rect.bottom + gap)),
      width,
      maxHeight: Math.max(110, Math.floor(spaceBelow)),
      overflowY: 'auto',
      zIndex: 60
    }
  };
}

function SidebarFloatingMenuObserver({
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

export function MoreSettings({ compactMode }: { compactMode?: boolean }): JSX.Element {
  const { open, openModal, closeModal } = useModal();
  const { isZh, t } = useI18n();
  const buttonWrapRef = useRef<HTMLDivElement | null>(null);
  const [popupLayout, setPopupLayout] = useState<SidebarFloatingPlacement>(() =>
    computeSidebarPopupStyle(null, 232)
  );

  const syncPopupPosition = useCallback(() => {
    setPopupLayout(computeSidebarPopupStyle(buttonWrapRef.current, 232));
  }, []);

  return (
    <>
      <Modal
        modalClassName='max-w-xl bg-main-background w-full p-8 rounded-2xl hover-animation'
        open={open}
        closeModal={closeModal}
      >
        <DisplayModal closeModal={closeModal} />
      </Modal>
      <Menu
        className='relative flex w-full shrink-0 items-center'
        as='div'
      >
        {({ open: menuOpen }): JSX.Element => (
          <>
            <SidebarFloatingMenuObserver open={menuOpen} onSync={syncPopupPosition} />
            <div ref={buttonWrapRef} className='flex w-full shrink-0 items-center'>
              <Menu.Button
                onMouseUp={(e: React.MouseEvent<HTMLButtonElement>) => e.currentTarget.blur()}
                className={cn(
                  'group relative flex w-full items-center outline-none',
                  compactMode === undefined
                    ? 'justify-center xl:justify-start'
                    : compactMode
                    ? 'justify-center'
                    : 'justify-start'
                )}
              >
                <div
                  className={cn(
                    `custom-button flex min-h-[40px] shrink-0 items-center py-2 text-[18px] leading-6 transition
                     group-hover:bg-light-primary/[0.08] group-focus-visible:ring-inset group-focus-visible:ring-2
                     group-focus-visible:ring-main-accent/70 dark:group-hover:bg-dark-primary/10`,
                    compactMode === undefined
                      ? 'w-12 justify-center rounded-full px-0 xl:w-full xl:justify-start xl:rounded-2xl xl:px-3.5'
                      : compactMode
                      ? 'w-12 justify-center rounded-full px-0'
                      : 'w-full justify-start rounded-2xl px-3.5',
                    menuOpen && 'bg-light-primary/[0.08] font-bold dark:bg-dark-primary/10'
                  )}
                >
                  <HeroIcon
                    className='h-[25px] w-[25px] shrink-0'
                    iconName='EllipsisHorizontalCircleIcon'
                  />
                  <p
                    className={
                      compactMode === undefined
                        ? 'hidden truncate xl:ml-3.5 xl:block'
                        : compactMode
                        ? 'hidden'
                        : 'ml-3.5 block truncate'
                    }
                  >
                    {t('nav.more') || '更多'}
                  </p>
                </div>
              </Menu.Button>
            </div>
            <Portal>
              <AnimatePresence>
                {menuOpen && (
                  <Menu.Items
                    style={popupLayout.style}
                    className='menu-container overscroll-contain rounded-xl font-medium'
                    as={motion.div}
                    {...variants}
                    static
                  >
                    <Menu.Item>
                      {({ active }): JSX.Element => (
                        <MenuLink
                          className={cn(
                            'flex w-full items-center rounded-none rounded-t-xl px-4 py-3 duration-200',
                            active && 'bg-main-sidebar-background'
                          )}
                          href='/settings'
                        >
                          <HeroIcon className='mr-3 h-5 w-5 shrink-0' iconName='Cog8ToothIcon' />
                          {isZh ? '设置和隐私' : 'Settings and privacy'}
                        </MenuLink>
                      )}
                    </Menu.Item>
                    <Menu.Item>
                      {({ active }): JSX.Element => (
                        <MenuLink
                          className={cn(
                            'flex w-full cursor-not-allowed items-center px-4 py-3 duration-200',
                            active && 'bg-main-sidebar-background'
                          )}
                          href='/help-center'
                          onClick={preventBubbling()}
                        >
                          <HeroIcon className='mr-3 h-5 w-5 shrink-0' iconName='QuestionMarkCircleIcon' />
                          {isZh ? '帮助中心' : 'Help center'}
                        </MenuLink>
                      )}
                    </Menu.Item>
                    <Menu.Item>
                      {({ active }): JSX.Element => (
                        <MenuLink
                          className={cn(
                            'flex w-full items-center px-4 py-3 font-bold text-emerald-600 duration-200 dark:text-emerald-400',
                            active && 'bg-main-sidebar-background'
                          )}
                          href='/vpn?download=1'
                        >
                          <HeroIcon className='mr-3 h-5 w-5 shrink-0' iconName='GlobeAltIcon' />
                          <span className='truncate'>
                            {isZh ? '下载 Campus VPN 客户端 (Win/安卓)' : 'Download Campus VPN (Win/Android)'}
                          </span>
                        </MenuLink>
                      )}
                    </Menu.Item>
                    <Menu.Item>
                      {({ active }): JSX.Element => (
                        <a
                          className={cn(
                            'flex w-full items-center px-4 py-3 font-bold text-main-accent duration-200',
                            active && 'bg-main-sidebar-background'
                          )}
                          href='/JW.apk?v=1.4.0'
                          download='JW.apk'
                        >
                          <HeroIcon className='mr-3 h-5 w-5 shrink-0' iconName='ArrowDownTrayIcon' />
                          <span className='truncate'>
                            {isZh ? '下载 Campus Forum客户端 (v1.4.0)' : 'Download JW Forum App (v1.4.0)'}
                          </span>
                        </a>
                      )}
                    </Menu.Item>
                    <Menu.Item>
                      {({ active }): JSX.Element => (
                        <Button
                          className={cn(
                            'flex w-full items-center rounded-none rounded-b-xl px-4 py-3 duration-200',
                            active && 'bg-main-sidebar-background'
                          )}
                          onClick={openModal}
                        >
                          <HeroIcon className='mr-3 h-5 w-5 shrink-0' iconName='PaintBrushIcon' />
                          {t('nav.display') || '显示'}
                        </Button>
                      )}
                    </Menu.Item>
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
