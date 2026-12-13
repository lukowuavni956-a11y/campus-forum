import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import cn from 'clsx';
import { useModal } from '@lib/hooks/useModal';
import { preventBubbling } from '@lib/utils';
import { ImageModal } from '@components/modal/image-modal';
import { Modal } from '@components/modal/modal';
import { NextImage } from '@components/ui/next-image';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';
import { ToolTip } from '@components/ui/tooltip';
import type { MotionProps } from 'framer-motion';
import type { ImagesPreview, ImageData } from '@lib/types/file';

type ImagePreviewProps = {
  tweet?: boolean;
  viewTweet?: boolean;
  priority?: boolean;
  previewCount: number;
  imagesPreview: ImagesPreview | (string | ImageData)[];
  removeImage?: (targetId: string) => () => void;
  reorderImages?: (fromIndex: number, toIndex: number) => void;
};

const variants: MotionProps = {
  initial: { opacity: 0, scale: 0.95 },
  animate: {
    opacity: 1,
    scale: 1,
    transition: { duration: 0.25 }
  },
  exit: { opacity: 0, scale: 0.95 },
  transition: { type: 'spring', duration: 0.4 }
};

type PostImageBorderRadius = Record<number, string[]>;

const postImageBorderRadius: Readonly<PostImageBorderRadius> = {
  1: ['rounded-2xl'],
  2: ['rounded-tl-2xl rounded-bl-2xl', 'rounded-tr-2xl rounded-br-2xl'],
  3: ['rounded-tl-2xl rounded-bl-2xl', 'rounded-tr-2xl', 'rounded-br-2xl'],
  4: ['rounded-tl-2xl', 'rounded-tr-2xl', 'rounded-bl-2xl', 'rounded-br-2xl']
};

// 模块级图片原始宽高比内存缓存：切换页面/返回信息流时 0ms 直接命中原比例，避免布局抖动
const imageDimensionsCache = new Map<string, { w: number; h: number }>();

export function isVideoMedia(src?: string, type?: string): boolean {
  if (type && type.toLowerCase().includes('video')) return true;
  if (!src) return false;
  return /\.(mp4|webm|mov|ogg|m4v|3gp)(\?|$)/i.test(src);
}

export function getVideoPosterUrl(src?: string): string | null {
  if (!src) return null;
  if (src.startsWith('blob:') || src.startsWith('data:')) return null;
  const clean = src.split('#')[0].split('?')[0];
  if (!clean) return null;
  return `${clean}.jpg`;
}

export function normalizeMediaList(
  rawList: ImagesPreview | (string | ImageData)[] | undefined | null
): ImagesPreview {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .map((item, idx): ImagesPreview[number] | null => {
      if (!item) return null;
      if (typeof item === 'string') {
        const isVid = isVideoMedia(item);
        return {
          id: `media_${idx}_${item.slice(-16)}`,
          src: item,
          alt: isVid ? '帖子视频' : '帖子配图',
          type: isVid ? 'video/mp4' : 'image/jpeg'
        };
      }
      if (typeof item === 'object' && item.src) {
        const anyItem = item as any;
        const isVid = isVideoMedia(item.src, item.type);
        const cleanAlt =
          item.alt && !/\.[a-z0-9]{3,4}$/i.test(item.alt)
            ? item.alt
            : isVid
            ? '帖子视频'
            : '帖子配图';
        return {
          id: anyItem.id || `media_${idx}`,
          src: item.src,
          alt: cleanAlt,
          type: item.type || (isVid ? 'video/mp4' : 'image/jpeg')
        };
      }
      return null;
    })
    .filter((x): x is ImagesPreview[number] => x !== null);
}

function formatVideoDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const totalSec = Math.round(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

type VideoPreviewCardProps = {
  src: string;
  itemRadius: string;
  onOpenFullscreen: () => void;
};

function VideoPreviewCard({
  src,
  itemRadius,
  onOpenFullscreen
}: VideoPreviewCardProps): JSX.Element {
  const serverPoster = getVideoPosterUrl(src);
  const [isPlaying, setIsPlaying] = useState(false);
  const [posterUrl, setPosterUrl] = useState<string | null>(serverPoster);
  const [posterError, setPosterError] = useState(false);
  const [durationText, setDurationText] = useState<string>('');
  const playerRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let cancelled = false;
    const initialPoster = getVideoPosterUrl(src);
    setIsPlaying(false);
    setPosterUrl(initialPoster);
    setPosterError(false);
    setDurationText('');

    if (initialPoster) return;

    const probeVideo = document.createElement('video');
    probeVideo.crossOrigin = 'anonymous';
    probeVideo.muted = true;
    probeVideo.playsInline = true;
    probeVideo.preload = 'metadata';
    probeVideo.src = src;

    const captureFrame = () => {
      if (cancelled) return;
      try {
        const w = probeVideo.videoWidth || 640;
        const h = probeVideo.videoHeight || 360;
        if (w > 0 && h > 0) {
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(probeVideo, 0, 0, w, h);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
            if (!cancelled && dataUrl && dataUrl.length > 100) {
              setPosterUrl(dataUrl);
              setPosterError(false);
            }
          }
        }
      } catch {}
    };

    const handleLoadedMetadata = () => {
      if (cancelled) return;
      if (probeVideo.duration && Number.isFinite(probeVideo.duration)) {
        setDurationText(formatVideoDuration(probeVideo.duration));
      }
      const targetTime =
        probeVideo.duration && Number.isFinite(probeVideo.duration)
          ? Math.min(0.25, Math.max(0.05, probeVideo.duration * 0.1))
          : 0.1;
      try {
        probeVideo.currentTime = targetTime;
      } catch {
        captureFrame();
      }
    };

    const handleSeeked = () => captureFrame();
    const handleLoadedData = () => captureFrame();

    probeVideo.addEventListener('loadedmetadata', handleLoadedMetadata);
    probeVideo.addEventListener('seeked', handleSeeked);
    probeVideo.addEventListener('loadeddata', handleLoadedData);
    probeVideo.load();

    return () => {
      cancelled = true;
      probeVideo.removeEventListener('loadedmetadata', handleLoadedMetadata);
      probeVideo.removeEventListener('seeked', handleSeeked);
      probeVideo.removeEventListener('loadeddata', handleLoadedData);
      probeVideo.removeAttribute('src');
      probeVideo.load();
    };
  }, [src]);

  const handleStartPlay = () => {
    setIsPlaying(true);
    const vid = playerRef.current;
    if (vid) {
      vid.muted = false;
      const playPromise = vid.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          vid.muted = true;
          void vid.play().catch(() => {});
        });
      }
    }
  };

  const handleOpenModal = () => {
    if (playerRef.current) {
      playerRef.current.pause();
    }
    onOpenFullscreen();
  };

  const effectivePoster = posterUrl && !posterError ? posterUrl : null;

  return (
    <div
      className={cn(
        'relative h-full w-full bg-black flex items-center justify-center overflow-hidden select-none',
        itemRadius
      )}
      onClick={preventBubbling()}
    >
      <Button
        type='button'
        onClick={preventBubbling(handleOpenModal)}
        className='absolute top-2 right-2 z-20 rounded-full bg-black/65 p-1.5 text-white backdrop-blur-sm transition hover:bg-black/85'
        title='全屏预览播放'
      >
        <HeroIcon className='h-4 w-4' iconName='ArrowsPointingOutIcon' />
      </Button>

      <video
        ref={playerRef}
        className={cn(
          'relative h-full w-full object-contain bg-black transition-opacity duration-150',
          itemRadius,
          !isPlaying && 'opacity-0 pointer-events-none'
        )}
        src={src}
        poster={effectivePoster ?? undefined}
        controls={isPlaying}
        playsInline
        preload={isPlaying ? 'auto' : 'none'}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (d && Number.isFinite(d)) {
            setDurationText(formatVideoDuration(d));
          }
        }}
        onClick={(e) => e.stopPropagation()}
      />

      {!isPlaying && (
        <div
          onClick={preventBubbling(handleStartPlay)}
          className={cn(
            'group/vid absolute inset-0 z-10 cursor-pointer flex items-center justify-center bg-black',
            itemRadius
          )}
        >
          {effectivePoster ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={effectivePoster}
              alt='视频封面'
              onError={() => setPosterError(true)}
              className={cn(
                'h-full w-full object-contain transition duration-300 group-hover/vid:scale-[1.01] group-hover/vid:brightness-95',
                itemRadius
              )}
            />
          ) : (
            <div
              className={cn(
                'h-full w-full bg-gradient-to-br from-neutral-900 via-neutral-800 to-black',
                itemRadius
              )}
            />
          )}

          <div className='pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-black/15 to-black/20 transition-opacity group-hover/vid:opacity-90' />

          <div className='pointer-events-none absolute inset-0 flex items-center justify-center'>
            <div className='flex h-14 w-14 items-center justify-center rounded-full bg-main-accent/90 text-white shadow-lg ring-4 ring-white/25 backdrop-blur-sm transition-transform duration-200 group-hover/vid:scale-110'>
              <HeroIcon className='h-7 w-7 translate-x-0.5 fill-current' iconName='PlayIcon' solid />
            </div>
          </div>

          <div className='pointer-events-none absolute bottom-2.5 left-2.5 flex items-center gap-1.5 rounded-md bg-black/75 px-2 py-0.5 text-xs font-bold text-white backdrop-blur-sm'>
            <HeroIcon className='h-3.5 w-3.5 text-main-accent' iconName='VideoCameraIcon' solid />
            <span>{durationText ? `视频 · ${durationText}` : '视频 · 点击播放'}</span>
          </div>
        </div>
      )}
    </div>
  );
}

type SingleNaturalImageCardProps = {
  src: string;
  alt: string;
  viewTweet?: boolean;
  priority?: boolean;
  onOpen: () => void;
};

/**
 * 单图自适应原比例展示组件：
 * - 横图 (21:9, 16:9, 3:2, 4:3)：100% 宽度自适应高度，零裁切
 * - 方图 & 竖图 (1:1, 4:5, 3:4, 2:3, 9:16, 手机全屏截图)：按原比例完整呈现（最高 560px / 详情页 720px），紧贴圆角边框，零裁切、零黑边
 * - 超长条图 (高宽比 > 2.4，如拼接长截图)：展示清晰顶部预览并附带「长图 · 点击查看全图」角标
 */
function SingleNaturalImageCard({
  src,
  alt,
  viewTweet,
  priority = false,
  onOpen
}: SingleNaturalImageCardProps): JSX.Element {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(
    () => imageDimensionsCache.get(src) ?? null
  );
  const [loaded, setLoaded] = useState<boolean>(() => imageDimensionsCache.has(src));
  const [hasError, setHasError] = useState<boolean>(false);

  useEffect(() => {
    const cached = imageDimensionsCache.get(src);
    setHasError(false);
    if (cached) {
      setDims(cached);
      setLoaded(true);
    } else {
      setDims(null);
      setLoaded(false);
    }
  }, [src]);

  if (hasError) {
    return (
      <div
        onClick={preventBubbling()}
        className='mt-2 flex h-36 w-full items-center justify-center gap-2 rounded-2xl border border-light-border/70 dark:border-dark-border/70 bg-[#EFF3F4] dark:bg-[#16181C] text-xs font-medium text-[#536471] dark:text-[#71767B] select-none'
      >
        <HeroIcon iconName='PhotoIcon' className='h-5 w-5 opacity-60' />
        <span>图片暂不可用</span>
      </div>
    );
  }

  const ratio = dims && dims.h > 0 ? dims.w / dims.h : null;
  const ultraTallThreshold = viewTweet ? 0.3 : 0.42;
  const isUltraTall = ratio !== null && ratio < ultraTallThreshold;
  const isLandscapeOrWideSquare = ratio !== null && ratio >= 0.98 && (dims?.w ?? 0) >= 340;

  return (
    <div
      onClick={preventBubbling(onOpen)}
      className={cn(
        'group relative mt-2 overflow-hidden rounded-2xl border border-light-border/70 dark:border-dark-border/70 bg-light-secondary/5 dark:bg-dark-secondary/10 cursor-pointer transition hover:brightness-[0.98]',
        isLandscapeOrWideSquare
          ? 'block w-full'
          : isUltraTall
          ? 'inline-block w-[270px] xs:w-[310px] sm:w-[350px] max-w-full'
          : 'inline-block w-fit max-w-full'
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt && !/\.[a-z0-9]{3,4}$/i.test(alt) ? alt : '帖子配图'}
        decoding='async'
        {...((viewTweet || priority)
          ? ({ fetchpriority: 'high' } as Record<string, string>)
          : ({ loading: 'lazy' } as Record<string, string>))}
        onLoad={(e) => {
          const nw = e.currentTarget.naturalWidth;
          const nh = e.currentTarget.naturalHeight;
          if (nw > 0 && nh > 0) {
            const next = { w: nw, h: nh };
            imageDimensionsCache.set(src, next);
            setDims(next);
          }
          setLoaded(true);
          setHasError(false);
        }}
        onError={() => {
          setLoaded(true);
          setHasError(true);
        }}
        className={cn(
          'block transition-opacity duration-200 select-none',
          !loaded && 'min-h-[180px] min-w-[220px] skeleton-shimmer',
          isLandscapeOrWideSquare
            ? viewTweet
              ? 'w-full h-auto max-h-[720px] object-contain'
              : 'w-full h-auto max-h-[560px] object-contain'
            : isUltraTall
            ? viewTweet
              ? 'w-full max-h-[680px] object-cover object-top'
              : 'w-full max-h-[500px] object-cover object-top'
            : viewTweet
            ? 'h-auto w-auto max-w-full max-h-[720px] object-contain'
            : 'h-auto w-auto max-w-full max-h-[520px] sm:max-h-[560px] object-contain'
        )}
      />

      {isUltraTall && (
        <>
          <div className='pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/55 to-transparent' />
          <div className='pointer-events-none absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 rounded-full bg-black/75 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur-sm shadow'>
            <HeroIcon iconName='ArrowsPointingOutIcon' className='h-3.5 w-3.5 text-[#1D9BF0]' />
            <span>长图 · 点击查看全图</span>
          </div>
        </>
      )}
    </div>
  );
}

export function ImagePreview({
  tweet,
  viewTweet,
  priority = false,
  previewCount: rawPreviewCount,
  imagesPreview,
  removeImage,
  reorderImages
}: ImagePreviewProps): JSX.Element | null {
  const normalizedImages = normalizeMediaList(imagesPreview);
  const previewCount = Math.min(normalizedImages.length || rawPreviewCount, 4);

  const [selectedIndex, setSelectedIndex] = useState(0);
  const [selectedImage, setSelectedImage] = useState<ImageData | null>(null);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const touchMovedRef = useRef(false);

  const { open, openModal, closeModal } = useModal();

  useEffect(() => {
    const imageData = normalizedImages[selectedIndex] || normalizedImages[0] || null;
    setSelectedImage(imageData);
  }, [selectedIndex, imagesPreview]);

  if (normalizedImages.length === 0) {
    return null;
  }

  const handleSelectedImage = (index: number) => () => {
    if (touchMovedRef.current) {
      touchMovedRef.current = false;
      return;
    }
    setSelectedIndex(index);
    openModal();
  };

  const handleNextIndex = (type: 'prev' | 'next') => () => {
    const nextIndex =
      type === 'prev'
        ? selectedIndex === 0
          ? previewCount - 1
          : selectedIndex - 1
        : selectedIndex === previewCount - 1
        ? 0
        : selectedIndex + 1;

    setSelectedIndex(nextIndex);
  };

  const isTweet = Boolean(tweet || viewTweet);
  const canReorder = Boolean(!isTweet && reorderImages && previewCount > 1);
  const radiusList = postImageBorderRadius[previewCount] || postImageBorderRadius[1];

  const firstItem = normalizedImages[0];
  const isSingleTweetImage =
    isTweet && previewCount === 1 && firstItem && !isVideoMedia(firstItem.src, firstItem.type);

  const handleTouchStart = (index: number) => () => {
    if (!canReorder) return;
    touchMovedRef.current = false;
    setDraggingIdx(index);
    setDragOverIdx(index);
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!canReorder || draggingIdx === null) return;
    const touch = e.touches[0];
    if (!touch) return;
    const targetEl = document
      .elementFromPoint(touch.clientX, touch.clientY)
      ?.closest('[data-preview-index]') as HTMLElement | null;
    if (targetEl) {
      const targetIndex = parseInt(targetEl.getAttribute('data-preview-index') || '-1', 10);
      if (targetIndex >= 0 && targetIndex < previewCount && targetIndex !== draggingIdx) {
        touchMovedRef.current = true;
        setDragOverIdx(targetIndex);
        reorderImages?.(draggingIdx, targetIndex);
        setDraggingIdx(targetIndex);
      }
    }
  };

  const handleTouchEnd = () => {
    if (!canReorder) return;
    setDraggingIdx(null);
    setDragOverIdx(null);
  };

  const imageModalNode = open ? (
    <Modal
      className='flex items-center justify-center p-2 sm:p-4 overflow-hidden'
      modalClassName={cn(
        'flex justify-center w-full items-center relative',
        isTweet && 'h-full'
      )}
      open={open}
      closeModal={closeModal}
      closePanelOnClick
    >
      <ImageModal
        tweet={isTweet}
        imageData={(selectedImage || normalizedImages[0]) as ImageData}
        images={normalizedImages.slice(0, 4) as ImageData[]}
        previewCount={previewCount}
        selectedIndex={selectedIndex}
        handleNextIndex={handleNextIndex}
        onSelectIndex={setSelectedIndex}
        closeModal={closeModal}
      />
    </Modal>
  ) : null;

  // 主推荐流与帖子详情页单张静态图：直接完整呈现更多原始比例（横图 / 方图 / 竖图 / 长图）
  if (isSingleTweetImage) {
    return (
      <div className='flex flex-col items-start max-w-full'>
        {imageModalNode}
        <SingleNaturalImageCard
          src={firstItem.src}
          alt={firstItem.alt}
          viewTweet={viewTweet}
          priority={priority}
          onOpen={handleSelectedImage(0)}
        />
      </div>
    );
  }

  // 多图与视频网格：升级容器比例（双图 7:5、三图 4:3、四宫格 1:1~6:5），大幅减少竖图/方图裁切
  const gridAspectClass = isTweet
    ? previewCount === 1
      ? viewTweet
        ? 'aspect-video max-h-[480px]'
        : 'aspect-video max-h-[420px]'
      : previewCount === 2
      ? 'aspect-[4/3] sm:aspect-[7/5]'
      : previewCount === 3
      ? 'aspect-[5/4] sm:aspect-[4/3]'
      : 'aspect-square sm:aspect-[6/5]'
    : previewCount === 1
    ? 'h-[56vw] max-h-[380px] min-h-[200px] md:h-[310px]'
    : 'aspect-[6/5] max-h-[360px]';

  return (
    <div className='flex flex-col gap-1.5'>
      {canReorder && (
        <div className='flex items-center justify-between px-1 text-xs text-light-secondary dark:text-dark-secondary'>
          <span className='inline-flex items-center gap-1 font-medium'>
            <HeroIcon className='h-3.5 w-3.5 text-main-accent' iconName='ArrowsUpDownIcon' />
            <span>长按或拖动图片可自由调整顺序</span>
          </span>
          <span className='font-mono text-[11px]'>{previewCount} / 4</span>
        </div>
      )}

      {imageModalNode}

      <div
        className={cn(
          'grid grid-cols-2 grid-rows-2 w-full rounded-2xl overflow-hidden border border-light-border/60 dark:border-dark-border/60',
          gridAspectClass,
          isTweet ? 'mt-2 gap-0.5' : 'gap-2'
        )}
      >
        <AnimatePresence mode='popLayout'>
          {normalizedImages.slice(0, 4).map(({ id, src, alt, type }, index) => {
            const isVideo = isVideoMedia(src, type);
            const itemRadius = isTweet ? (radiusList[index] || 'rounded-2xl') : 'rounded-2xl';
            const isBeingDragged = canReorder && draggingIdx === index;
            const isDragTarget = canReorder && dragOverIdx === index && draggingIdx !== index;

            return (
              <motion.div
                data-preview-index={index}
                draggable={canReorder}
                onDragStart={() => {
                  if (!canReorder) return;
                  setDraggingIdx(index);
                }}
                onDragEnter={(e) => {
                  if (!canReorder || draggingIdx === null) return;
                  e.preventDefault();
                  setDragOverIdx(index);
                  if (draggingIdx !== index) {
                    reorderImages?.(draggingIdx, index);
                    setDraggingIdx(index);
                  }
                }}
                onDragOver={(e) => {
                  if (!canReorder) return;
                  e.preventDefault();
                }}
                onDragEnd={() => {
                  setDraggingIdx(null);
                  setDragOverIdx(null);
                }}
                onTouchStart={handleTouchStart(index)}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
                className={cn(
                  'accent-tab group relative overflow-hidden bg-light-secondary/10 dark:bg-dark-secondary/10 transition-all',
                  itemRadius,
                  canReorder && 'cursor-grab active:cursor-grabbing touch-none',
                  isBeingDragged && 'scale-[0.97] opacity-85 ring-2 ring-main-accent z-20 shadow-xl',
                  isDragTarget && 'ring-2 ring-main-accent/80',
                  {
                    'col-span-2 row-span-2': previewCount === 1,
                    'row-span-2':
                      previewCount === 2 || (index === 0 && previewCount === 3)
                  }
                )}
                {...(!isTweet ? variants : {})}
                onClick={
                  isVideo
                    ? preventBubbling()
                    : preventBubbling(handleSelectedImage(index))
                }
                layout={!isTweet ? true : false}
                key={id || `${src}_${index}`}
              >
                {isVideo ? (
                  <VideoPreviewCard
                    src={src}
                    itemRadius={itemRadius}
                    onOpenFullscreen={handleSelectedImage(index)}
                  />
                ) : (
                  <NextImage
                    className='relative h-full w-full cursor-pointer transition hover:brightness-95 hover:duration-200 pointer-events-none'
                    imgClassName={cn(itemRadius)}
                    previewCount={previewCount}
                    layout='fill'
                    src={src}
                    alt={alt}
                    useSkeleton={isTweet}
                    priority={Boolean((viewTweet || priority) && index === 0)}
                  />
                )}
                {removeImage && (
                  <Button
                    type='button'
                    className='group absolute top-2 left-2 z-20 rounded-full
                             bg-black/75 p-1.5 text-white backdrop-blur-sm 
                             hover:bg-black/90 transition'
                    onClick={preventBubbling(removeImage(id))}
                  >
                    <HeroIcon
                      className='h-4 w-4 text-white'
                      iconName='XMarkIcon'
                    />
                    <ToolTip className='translate-y-2' tip='Remove' />
                  </Button>
                )}
                {canReorder && (
                  <div
                    onClick={preventBubbling()}
                    className='absolute bottom-2 right-2 z-20 flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-bold text-white backdrop-blur-sm shadow'
                  >
                    {index > 0 && (
                      <button
                        type='button'
                        title='向前移动'
                        onClick={preventBubbling(() => reorderImages?.(index, index - 1))}
                        className='hover:text-main-accent px-0.5'
                      >
                        ←
                      </button>
                    )}
                    <span>#{index + 1}</span>
                    {index < previewCount - 1 && (
                      <button
                        type='button'
                        title='向后移动'
                        onClick={preventBubbling(() => reorderImages?.(index, index + 1))}
                        className='hover:text-main-accent px-0.5'
                      >
                        →
                      </button>
                    )}
                  </div>
                )}
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </div>
  );
}
