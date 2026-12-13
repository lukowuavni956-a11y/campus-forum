// src/components/clubs/responsive-sheet.tsx
import { useEffect, useRef, useId } from 'react';
import cn from 'clsx';
import { useI18n } from '@lib/i18n';
import { registerOpenModal } from '@lib/dom-scroll-guard';
import { ClubIconX } from './icons';
import type { ReactNode, MouseEvent } from 'react';

interface ResponsiveSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  dismissible?: boolean;
  isZh?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}

export function ResponsiveSheet({
  open,
  onClose,
  title,
  subtitle,
  maxWidthClass = 'md:max-w-[540px]',
  dismissible = true,
  isZh,
  footer,
  children
}: ResponsiveSheetProps): JSX.Element | null {
  const { isZh: ctxIsZh } = useI18n();
  const effectiveIsZh = isZh ?? ctxIsZh;
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      }
      const unregister = registerOpenModal();
      return () => {
        unregister();
      };
    } else if (dialog.open) {
      try {
        dialog.close();
      } catch {
        dialog.removeAttribute('open');
      }
    }
    return undefined;
  }, [open]);

  if (!open) return null;

  const handleBackdropClick = (e: MouseEvent<HTMLDialogElement>): void => {
    if (!dismissible) return;
    const panel = panelRef.current;
    if (!panel) return;
    if (panel.contains(e.target as Node)) return;
    const rect = panel.getBoundingClientRect();
    const clickedInside =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!clickedInside) {
      onClose();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      role={dismissible ? undefined : 'alertdialog'}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (dismissible) onClose();
      }}
      onClick={handleBackdropClick}
      className={cn(
        'xcampus-native-dialog xcampus-modal-dialog fixed inset-0 z-50 m-0 flex h-[100dvh] max-h-[100dvh] w-screen max-w-none items-end justify-center bg-transparent p-0 text-zinc-900 outline-none dark:text-zinc-100 md:items-center md:p-6'
      )}
    >
      <div
        ref={panelRef}
        className={cn(
          'flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-zinc-200/90 bg-white shadow-2xl dark:border-zinc-800/90 dark:bg-[#121215] md:max-h-[85dvh] md:rounded-2xl',
          maxWidthClass
        )}
      >
        {/* 移动端顶部微抽屉指示条 */}
        <div className='flex justify-center pt-2.5 md:hidden' aria-hidden='true'>
          <span className='h-1 w-9 rounded-full bg-zinc-300 dark:bg-zinc-700' />
        </div>

        <div className='flex items-start justify-between gap-3 border-b border-zinc-200/80 px-5 py-3.5 dark:border-zinc-800/90'>
          <div className='min-w-0'>
            <h2
              id={titleId}
              className='text-[16px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'
            >
              {title}
            </h2>
            {subtitle && (
              <p className='mt-0.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
                {subtitle}
              </p>
            )}
          </div>
          {dismissible && (
            <button
              type='button'
              onClick={onClose}
              aria-label={effectiveIsZh ? '关闭弹窗' : 'Close dialog'}
              className='inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 dark:focus-visible:ring-zinc-200'
            >
              <ClubIconX className='h-4 w-4' />
            </button>
          )}
        </div>

        <div className='flex-1 overflow-y-auto overscroll-contain px-5 py-4'>
          {children}
        </div>

        {footer && (
          <div className='border-t border-zinc-200/80 bg-zinc-50/70 px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] dark:border-zinc-800/90 dark:bg-[#09090B]/70 md:pb-3.5'>
            {footer}
          </div>
        )}
      </div>
    </dialog>
  );
}
