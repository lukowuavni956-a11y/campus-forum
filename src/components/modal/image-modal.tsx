/* eslint-disable react-hooks/exhaustive-deps */

import { useState, useEffect, useRef, useCallback } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import cn from 'clsx';
import { preventBubbling } from '@lib/utils';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';
import { Loading } from '@components/ui/loading';
import { isVideoMedia, getVideoPosterUrl } from '@components/input/image-preview';
import { backdrop } from './modal';
import type { VariantLabels, Variants } from 'framer-motion';
import type { ImageData } from '@lib/types/file';
import type { IconName } from '@components/ui/hero-icon';

type ImageModalProps = {
  tweet?: boolean;
  imageData: ImageData;
  images?: ImageData[];
  previewCount: number;
  selectedIndex?: number;
  handleNextIndex?: (type: 'prev' | 'next') => () => void;
  onSelectIndex?: (index: number) => void;
  closeModal?: () => void;
};

type ArrowButton = ['prev' | 'next', string | null, IconName];

const arrowButtons: Readonly<ArrowButton[]> = [
  ['prev', null, 'ArrowLeftIcon'],
  ['next', 'order-1', 'ArrowRightIcon']
];

const slideVariants: Variants = {
  enter: (direction: number) => ({
    x: direction === 0 ? 0 : direction > 0 ? 96 : -96,
    opacity: 0,
    scale: direction === 0 ? 0.94 : 0.985
  }),
  center: {
    x: 0,
    opacity: 1,
    scale: 1,
    transition: {
      x: { type: 'spring', stiffness: 380, damping: 34 },
      opacity: { duration: 0.18 },
      scale: { duration: 0.2 }
    }
  },
  exit: (direction: number) => ({
    x: direction === 0 ? 0 : direction > 0 ? -96 : 96,
    opacity: 0,
    scale: 0.985,
    transition: {
      x: { type: 'spring', stiffness: 380, damping: 34 },
      opacity: { duration: 0.14 }
    }
  })
};

export function ImageModal({
  tweet,
  imageData,
  images,
  previewCount,
  selectedIndex = 0,
  handleNextIndex,
  onSelectIndex,
  closeModal
}: ImageModalProps): JSX.Element {
  const [loading] = useState(false);
  const [zoomScrollMode, setZoomScrollMode] = useState(false);
  const [isTallImage, setIsTallImage] = useState(false);
  const [slideDirection, setSlideDirection] = useState<number>(0);
  const [dragOffsetX, setDragOffsetX] = useState<number>(0);
  const [isDraggingVisual, setIsDraggingVisual] = useState<boolean>(false);

  const gestureRef = useRef<{
    active: boolean;
    pointerType: 'touch' | 'mouse' | null;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    startTime: number;
    axis: 'x' | 'y' | null;
  }>({
    active: false,
    pointerType: null,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    startTime: 0,
    axis: null
  });

  const suppressClickRef = useRef<boolean>(false);
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWheelSwitchRef = useRef<number>(0);

  const src = imageData?.src || '';
  const alt = imageData?.alt || 'Media';
  const type = imageData?.type;

  const isVideo = isVideoMedia(src, type);
  const videoPoster = isVideo ? getVideoPosterUrl(src) : null;
  const canSwitch = Boolean((handleNextIndex || onSelectIndex) && previewCount > 1);

  useEffect(() => {
    setZoomScrollMode(false);
    setIsTallImage(false);
    setDragOffsetX(0);
    setIsDraggingVisual(false);
  }, [src]);

  useEffect(() => {
    return () => {
      if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current);
    };
  }, []);

  // 预加载前后相邻图片，确保滑动切换 0ms 无白屏闪烁
  useEffect(() => {
    if (!images || images.length <= 1 || typeof window === 'undefined') return;
    const prevIdx = (selectedIndex - 1 + images.length) % images.length;
    const nextIdx = (selectedIndex + 1) % images.length;
    [images[prevIdx], images[nextIdx]].forEach((item) => {
      if (item?.src && !isVideoMedia(item.src, item.type)) {
        const preloader = new window.Image();
        preloader.src = item.src;
      }
    });
  }, [selectedIndex, images]);

  const navigateStep = useCallback(
    (dir: 'prev' | 'next') => {
      if (!canSwitch) return;
      setSlideDirection(dir === 'next' ? 1 : -1);
      if (handleNextIndex) {
        handleNextIndex(dir)();
      } else if (onSelectIndex) {
        const nextIdx =
          dir === 'prev'
            ? (selectedIndex - 1 + previewCount) % previewCount
            : (selectedIndex + 1) % previewCount;
        onSelectIndex(nextIdx);
      }
    },
    [canSwitch, handleNextIndex, onSelectIndex, selectedIndex, previewCount]
  );

  const jumpToIndex = useCallback(
    (targetIdx: number) => {
      if (!canSwitch || targetIdx === selectedIndex) return;
      setSlideDirection(targetIdx > selectedIndex ? 1 : -1);
      if (onSelectIndex) {
        onSelectIndex(targetIdx);
      } else if (handleNextIndex) {
        const diff = targetIdx - selectedIndex;
        const stepType = diff > 0 ? 'next' : 'prev';
        const steps = Math.abs(diff);
        for (let i = 0; i < steps; i++) {
          handleNextIndex(stepType)();
        }
      }
    },
    [canSwitch, selectedIndex, onSelectIndex, handleNextIndex]
  );

  useEffect(() => {
    if (!canSwitch) return;

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        navigateStep('prev');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        navigateStep('next');
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [canSwitch, navigateStep]);

  const markSuppressClickBriefly = () => {
    suppressClickRef.current = true;
    if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current);
    suppressTimerRef.current = setTimeout(() => {
      suppressClickRef.current = false;
    }, 160);
  };

  const finishGesture = () => {
    const g = gestureRef.current;
    if (!g.active) return;

    const dx = g.lastX - g.startX;
    const elapsed = Math.max(1, Date.now() - g.startTime);
    const velocity = Math.abs(dx) / elapsed;
    const wasHorizontal = g.axis === 'x';
    const pointerType = g.pointerType;

    g.active = false;
    g.pointerType = null;
    g.axis = null;

    setDragOffsetX(0);
    setIsDraggingVisual(false);

    if (wasHorizontal && canSwitch) {
      markSuppressClickBriefly();
      const threshold = pointerType === 'mouse' ? 52 : 42;
      if (Math.abs(dx) >= threshold || (Math.abs(dx) >= 20 && velocity >= 0.32)) {
        if (dx < 0) {
          navigateStep('next');
        } else {
          navigateStep('prev');
        }
      }
    }
  };

  // 触摸滑动手势（手机端 / 平板端）
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!canSwitch) return;
    if (e.touches.length !== 1) {
      gestureRef.current.active = false;
      setDragOffsetX(0);
      setIsDraggingVisual(false);
      return;
    }
    const t = e.touches[0];
    gestureRef.current = {
      active: true,
      pointerType: 'touch',
      startX: t.clientX,
      startY: t.clientY,
      lastX: t.clientX,
      lastY: t.clientY,
      startTime: Date.now(),
      axis: null
    };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g.active || g.pointerType !== 'touch') return;
    if (e.touches.length !== 1) {
      g.active = false;
      setDragOffsetX(0);
      setIsDraggingVisual(false);
      return;
    }

    const t = e.touches[0];
    g.lastX = t.clientX;
    g.lastY = t.clientY;
    const dx = g.lastX - g.startX;
    const dy = g.lastY - g.startY;

    if (!g.axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      const ratioNeeded = zoomScrollMode ? 1.35 : 0.85;
      g.axis = Math.abs(dx) >= Math.abs(dy) * ratioNeeded ? 'x' : 'y';
      if (g.axis === 'x') {
        setIsDraggingVisual(true);
      }
    }

    if (g.axis === 'x') {
      const damped = dx * 0.9;
      setDragOffsetX(Math.max(-260, Math.min(260, damped)));
    }
  };

  const handleTouchEnd = () => {
    finishGesture();
  };

  // 鼠标横向拖拽手势（电脑端按住左右滑动）
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!canSwitch || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, video')) return;

    gestureRef.current = {
      active: true,
      pointerType: 'mouse',
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      startTime: Date.now(),
      axis: null
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g.active || g.pointerType !== 'mouse') return;

    g.lastX = e.clientX;
    g.lastY = e.clientY;
    const dx = g.lastX - g.startX;
    const dy = g.lastY - g.startY;

    if (!g.axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      const ratioNeeded = zoomScrollMode ? 1.4 : 0.9;
      g.axis = Math.abs(dx) >= Math.abs(dy) * ratioNeeded ? 'x' : 'y';
      if (g.axis === 'x') {
        setIsDraggingVisual(true);
      }
    }

    if (g.axis === 'x') {
      setDragOffsetX(Math.max(-280, Math.min(280, dx * 0.88)));
    }
  };

  const handleMouseUp = () => {
    finishGesture();
  };

  // 电脑触控板双指左右滑动切换支持
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!canSwitch) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.3 && Math.abs(e.deltaX) > 26) {
      const now = Date.now();
      if (now - lastWheelSwitchRef.current < 420) return;
      lastWheelSwitchRef.current = now;
      if (e.deltaX > 0) {
        navigateStep('next');
      } else {
        navigateStep('prev');
      }
    }
  };

  const handleCaptureClickAfterDrag = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      e.stopPropagation();
      e.preventDefault();
    }
  };

  return (
    <div
      onClickCapture={handleCaptureClickAfterDrag}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onWheel={handleWheel}
      style={{ touchAction: zoomScrollMode ? 'pan-y' : 'pan-y pinch-zoom' }}
      className={cn(
        'relative flex h-full w-full items-center justify-center select-none',
        canSwitch && !zoomScrollMode && (isDraggingVisual ? 'cursor-grabbing' : 'cursor-grab')
      )}
    >
      {/* 左上角关闭按钮 */}
      {closeModal && (
        <button
          type='button'
          aria-label='Close viewer'
          onClick={preventBubbling(closeModal)}
          className='fixed top-3.5 left-3.5 sm:top-5 sm:left-5 z-30 flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-md hover:bg-black/85 active:scale-95 transition'
        >
          <HeroIcon iconName='XMarkIcon' className='h-5 w-5 stroke-[2.2]' />
        </button>
      )}

      {/* 左右切换箭头（桌面常驻清晰按钮，移动端轻量半透明按钮辅助滑动手势） */}
      {canSwitch &&
        arrowButtons.map(([name, className, iconName]) => (
          <Button
            className={cn(
              `fixed sm:absolute z-30 rounded-full bg-black/50 sm:bg-black/60 p-2 sm:p-3 text-white backdrop-blur-md
               hover:bg-black/85 active:scale-95 transition shadow-lg`,
              name === 'prev' ? 'left-2.5 sm:left-4' : 'right-2.5 sm:right-4',
              className
            )}
            onClick={preventBubbling(() => navigateStep(name))}
            key={name}
          >
            <HeroIcon iconName={iconName} className='h-4 w-4 sm:h-5 sm:w-5' />
          </Button>
        ))}

      <AnimatePresence initial={false} custom={slideDirection} mode='popLayout'>
        {loading ? (
          <motion.div
            className='mx-auto'
            {...backdrop}
            exit={tweet ? (backdrop.exit as VariantLabels) : undefined}
            transition={{ duration: 0.15 }}
          >
            <Loading iconClassName='w-20 h-20' />
          </motion.div>
        ) : (
          <motion.div
            key={`${selectedIndex}_${src}`}
            custom={slideDirection}
            variants={slideVariants}
            initial='enter'
            animate='center'
            exit='exit'
            className='relative mx-auto flex flex-col items-center max-w-full'
          >
            {/* 实时跟手位移容器 */}
            <div
              style={{
                transform: dragOffsetX ? `translate3d(${dragOffsetX}px, 0, 0)` : undefined,
                transition: isDraggingVisual ? 'none' : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)'
              }}
              className='flex flex-col items-center'
            >
              {isVideo ? (
                <div className='group relative flex max-w-4xl'>
                  <video
                    className='max-h-[80vh] max-w-[92vw] rounded-xl object-contain md:max-h-[85vh] bg-black'
                    src={src}
                    poster={videoPoster ?? undefined}
                    autoPlay
                    controls
                    playsInline
                    onClick={preventBubbling()}
                  />
                </div>
              ) : zoomScrollMode ? (
                <div
                  onClick={preventBubbling()}
                  className='max-h-[84vh] w-[92vw] max-w-2xl overflow-y-auto rounded-xl bg-black/40 p-1 shadow-2xl'
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={src}
                    alt={alt}
                    draggable={false}
                    onClick={() => setZoomScrollMode(false)}
                    className='w-full h-auto rounded-lg cursor-zoom-out select-none'
                  />
                </div>
              ) : (
                <picture className='group relative flex max-w-[92vw] md:max-w-4xl'>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    draggable={false}
                    className='max-h-[80vh] max-w-[92vw] md:max-w-4xl rounded-xl object-contain md:max-h-[85vh] cursor-zoom-in select-none'
                    src={src}
                    alt={alt}
                    onLoad={(e) => {
                      const nw = e.currentTarget.naturalWidth;
                      const nh = e.currentTarget.naturalHeight;
                      if (nw > 0 && nh / nw > 2.1) {
                        setIsTallImage(true);
                        setZoomScrollMode(true);
                      }
                    }}
                    onClick={preventBubbling(() => {
                      if (!suppressClickRef.current) {
                        setZoomScrollMode(true);
                      }
                    })}
                  />
                </picture>
              )}
            </div>

            {/* 底部多图圆点分页指示器 + 操作胶囊 */}
            <div
              onClick={preventBubbling()}
              className='mt-3 flex flex-col items-center gap-2 z-20'
            >
              {previewCount > 1 && (
                <div className='flex items-center gap-2 rounded-full bg-black/55 px-3 py-1.5 backdrop-blur-md'>
                  {Array.from({ length: previewCount }).map((_, idx) => {
                    const active = idx === selectedIndex;
                    return (
                      <button
                        key={idx}
                        type='button'
                        aria-label={`查看第 ${idx + 1} 张`}
                        onClick={() => jumpToIndex(idx)}
                        className={cn(
                          'h-1.5 rounded-full transition-all duration-200',
                          active
                            ? 'w-5 bg-[#1D9BF0]'
                            : 'w-1.5 bg-white/45 hover:bg-white/80'
                        )}
                      />
                    );
                  })}
                </div>
              )}

              <div className='flex flex-wrap items-center justify-center gap-2.5 text-xs font-medium text-white/90'>
                {previewCount > 1 && (
                  <span className='rounded-full bg-black/60 px-2.5 py-1 font-bold text-white backdrop-blur-sm'>
                    {selectedIndex + 1} / {previewCount} · 左右滑动切换
                  </span>
                )}
                {!isVideo && (
                  <button
                    type='button'
                    onClick={() => setZoomScrollMode((prev) => !prev)}
                    className='rounded-full bg-black/60 px-3 py-1 font-bold text-white hover:bg-black/80 backdrop-blur-sm transition'
                  >
                    {zoomScrollMode
                      ? '适应屏幕完整预览'
                      : isTallImage
                      ? '长图原宽滚动浏览'
                      : '放大滚动查看细节'}
                  </button>
                )}
                <a
                  className='rounded-full bg-black/60 px-3 py-1 font-bold text-white/90 hover:bg-black/80 hover:text-white backdrop-blur-sm transition'
                  href={src}
                  target='_blank'
                  rel='noreferrer'
                  onClick={preventBubbling(null, true)}
                >
                  查看原文件 ↗
                </a>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
