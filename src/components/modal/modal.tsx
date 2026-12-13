import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { motion } from 'framer-motion';
import { Dialog } from '@headlessui/react';
import cn from 'clsx';
import {
  registerOpenModal,
  normalizePathname
} from '@lib/dom-scroll-guard';
import type { ReactNode } from 'react';
import type { Variants } from 'framer-motion';

type ModalProps = {
  open: boolean;
  children: ReactNode;
  className?: string;
  modalAnimation?: Variants;
  modalClassName?: string;
  closePanelOnClick?: boolean;
  closeModal: () => void;
};

const EXIT_UNMOUNT_MS = 200;

const variants: Variants[] = [
  {
    initial: { opacity: 0 },
    animate: { opacity: 1, transition: { duration: 0.16 } },
    exit: { opacity: 0, transition: { duration: 0.14 } }
  },
  {
    initial: { opacity: 0, scale: 0.92 },
    animate: {
      opacity: 1,
      scale: 1,
      transition: { duration: 0.18, ease: [0.22, 1, 0.36, 1] }
    },
    exit: { opacity: 0, scale: 0.94, transition: { duration: 0.14 } }
  }
];

export const [backdrop, modal] = variants;

export function Modal({
  open,
  children,
  className,
  modalAnimation,
  modalClassName,
  closePanelOnClick,
  closeModal
}: ModalProps): JSX.Element | null {
  const router = useRouter();
  const [closing, setClosing] = useState(false);
  const wasOpenRef = useRef(open);
  const closeModalRef = useRef(closeModal);
  closeModalRef.current = closeModal;

  // 确定性退场卸载：一旦 open 变为 false，立即将 <Dialog open={false}> 切换为关闭态以瞬时释放
  // Headless UI 的 html overflow:hidden / #__next inert / iOS touchmove 锁，并在固定 200ms 后强制卸载，
  // 彻底根除 framer-motion v7 AnimatePresence 在 Portal 或隐藏子树中偶发丢失 onExitComplete 导致的隐形锁死。
  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      setClosing(false);
      return;
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      setClosing(true);
      const timer = window.setTimeout(() => {
        setClosing(false);
      }, EXIT_UNMOUNT_MS);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  // 注册活跃模态框：关闭或组件卸载时触发全局滚动与交互自愈清扫
  useEffect(() => {
    if (!open) return;
    return registerOpenModal();
  }, [open]);

  // 路由跨页跳转（含 Keep-Alive /home 隐藏、浏览器物理返回键、弹窗内点击用户链接）时自动关闭模态框
  useEffect(() => {
    if (!open) return;
    const currentPath = normalizePathname(router.asPath);
    const handleRouteChangeStart = (
      nextUrl: string,
      options?: { shallow?: boolean }
    ) => {
      const nextPath = normalizePathname(nextUrl);
      if (options?.shallow && nextPath === currentPath) {
        return;
      }
      wasOpenRef.current = false;
      setClosing(false);
      closeModalRef.current();
    };

    router.events.on('routeChangeStart', handleRouteChangeStart);
    return () => {
      router.events.off('routeChangeStart', handleRouteChangeStart);
    };
  }, [open, router.asPath, router.events]);

  const isRendered = open || closing;
  if (!isRendered) return null;

  const panelVariants = modalAnimation ?? modal;

  return (
    <Dialog
      className={cn('relative z-50', !open && 'pointer-events-none')}
      open={open}
      onClose={closeModal}
      static
    >
      <motion.div
        className={cn(
          'hover-animation fixed top-0 right-0 bottom-0 left-0 bg-black/40 dark:bg-[#5B7083]/40 overscroll-contain',
          !open && 'pointer-events-none'
        )}
        aria-hidden='true'
        variants={backdrop}
        initial='initial'
        animate={open ? 'animate' : 'exit'}
      />
      <div
        className={cn(
          'fixed top-0 right-0 bottom-0 left-0 overflow-y-auto overscroll-contain',
          !/\bp-0\b/.test(className || '') && 'p-4',
          className ?? 'flex items-center justify-center',
          !open && 'pointer-events-none'
        )}
      >
        <Dialog.Panel
          className={modalClassName}
          as={motion.div}
          variants={panelVariants}
          initial='initial'
          animate={open ? 'animate' : 'exit'}
          onClick={closePanelOnClick ? closeModal : undefined}
        >
          {children}
        </Dialog.Panel>
      </div>
    </Dialog>
  );
}
