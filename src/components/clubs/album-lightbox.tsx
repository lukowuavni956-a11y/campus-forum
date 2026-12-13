// src/components/clubs/album-lightbox.tsx
import { useEffect, useRef, useState } from 'react';
import cn from 'clsx';
import { useI18n } from '@lib/i18n';
import { formatClubCount } from '@lib/clubs/i18n';
import { registerOpenModal } from '@lib/dom-scroll-guard';
import {
  ClubIconX,
  ClubIconChevronLeft,
  ClubIconChevronRight,
  ClubIconHeart
} from './icons';

interface AlbumLightboxProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  description?: string | null;
  images: string[];
  initialIndex?: number;
  isZh?: boolean;
  liked?: boolean;
  likeCount?: number;
  onToggleLike?: () => void;
}

export function AlbumLightbox({
  open,
  onClose,
  title,
  description,
  images,
  initialIndex = 0,
  isZh,
  liked = false,
  likeCount,
  onToggleLike
}: AlbumLightboxProps): JSX.Element | null {
  const { isZh: ctxIsZh } = useI18n();
  const effectiveIsZh = isZh ?? ctxIsZh;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [index, setIndex] = useState(initialIndex);

  useEffect(() => {
    if (open) {
      setIndex(Math.min(Math.max(0, initialIndex), Math.max(0, images.length - 1)));
    }
  }, [open, initialIndex, images.length]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && images.length > 0) {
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
  }, [open, images.length]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKey = (e: KeyboardEvent): void => {
      if (e.key === 'ArrowLeft') {
        setIndex((prev) => (prev > 0 ? prev - 1 : images.length - 1));
      } else if (e.key === 'ArrowRight') {
        setIndex((prev) => (prev < images.length - 1 ? prev + 1 : 0));
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, images.length]);

  if (!open || images.length === 0) return null;

  const activeUrl = images[index] || images[0];

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) {
          onClose();
        }
      }}
      className='xcampus-native-dialog xcampus-modal-dialog fixed inset-0 z-50 m-0 flex h-[100dvh] max-h-[100dvh] w-screen max-w-none flex-col justify-between bg-black/95 p-4 text-white outline-none sm:p-6'
    >
      <div className='flex items-center justify-between gap-4'>
        <div className='min-w-0'>
          {title && <h3 className='truncate text-[15px] font-semibold tracking-tight'>{title}</h3>}
          <p className='tabular-nums text-[12px] text-zinc-400'>
            {index + 1} / {images.length}
          </p>
        </div>
        <div className='flex shrink-0 items-center gap-2'>
          {onToggleLike && (
            <button
              type='button'
              onClick={onToggleLike}
              aria-pressed={liked}
              aria-label={effectiveIsZh ? '点赞该作品集' : 'Like album'}
              className={cn(
                'inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white',
                liked
                  ? 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-400/40'
                  : 'bg-white/10 text-white hover:bg-white/20'
              )}
            >
              <ClubIconHeart className='h-4 w-4' filled={liked} />
              <span className='tabular-nums'>
                {typeof likeCount === 'number'
                  ? formatClubCount(likeCount, effectiveIsZh)
                  : effectiveIsZh
                  ? '点赞'
                  : 'Like'}
              </span>
            </button>
          )}
          <button
            type='button'
            onClick={onClose}
            aria-label={effectiveIsZh ? '关闭预览' : 'Close preview'}
            className='inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white'
          >
            <ClubIconX className='h-4 w-4' />
          </button>
        </div>
      </div>

      <div className='relative my-2 flex min-h-0 flex-1 items-center justify-center'>
        {images.length > 1 && (
          <button
            type='button'
            onClick={() => setIndex((prev) => (prev > 0 ? prev - 1 : images.length - 1))}
            aria-label={effectiveIsZh ? '上一张' : 'Previous image'}
            className='absolute left-1 z-10 inline-flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/15 transition hover:bg-black/80 sm:left-3'
          >
            <ClubIconChevronLeft className='h-5 w-5' />
          </button>
        )}

        <img
          src={activeUrl}
          alt={title || (effectiveIsZh ? `图片 ${index + 1}` : `Image ${index + 1}`)}
          width={1200}
          height={900}
          className='max-h-[76dvh] max-w-full rounded-lg object-contain select-none'
        />

        {images.length > 1 && (
          <button
            type='button'
            onClick={() => setIndex((prev) => (prev < images.length - 1 ? prev + 1 : 0))}
            aria-label={effectiveIsZh ? '下一张' : 'Next image'}
            className='absolute right-1 z-10 inline-flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/15 transition hover:bg-black/80 sm:right-3'
          >
            <ClubIconChevronRight className='h-5 w-5' />
          </button>
        )}
      </div>

      <div className='mx-auto max-w-2xl text-center'>
        {description && <p className='text-[13px] text-zinc-300'>{description}</p>}
      </div>
    </dialog>
  );
}
