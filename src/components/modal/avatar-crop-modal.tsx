import { useState, useRef, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { HeroIcon } from '@components/ui/hero-icon';
import {
  registerOpenModal,
  normalizePathname
} from '@lib/dom-scroll-guard';
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from 'react';

interface AvatarCropModalProps {
  open: boolean;
  imageSrc: string | null;
  onClose: () => void;
  onConfirm: (croppedDataUrl: string, croppedFile: File) => void;
}

const VIEWPORT_SIZE = 240;
const OUTPUT_SIZE = 200;

export function AvatarCropModal({
  open,
  imageSrc,
  onClose,
  onConfirm
}: AvatarCropModalProps): JSX.Element | null {
  const router = useRouter();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [imgElement, setImgElement] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [bgColor, setBgColor] = useState<string>('#0f172a');
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number; startX: number; startY: number }>({
    x: 0,
    y: 0,
    startX: 0,
    startY: 0
  });

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!open || !imageSrc) return;
    return registerOpenModal();
  }, [open, imageSrc]);

  useEffect(() => {
    if (!open || !imageSrc) return;
    const currentPath = normalizePathname(router.asPath);
    const handleRouteChangeStart = (
      nextUrl: string,
      options?: { shallow?: boolean }
    ) => {
      const nextPath = normalizePathname(nextUrl);
      if (options?.shallow && nextPath === currentPath) return;
      onCloseRef.current();
    };
    router.events.on('routeChangeStart', handleRouteChangeStart);
    return () => {
      router.events.off('routeChangeStart', handleRouteChangeStart);
    };
  }, [open, imageSrc, router.asPath, router.events]);

  // 加载图片并自动采样四角背景色
  useEffect(() => {
    if (!open || !imageSrc) {
      setImgElement(null);
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      setImgElement(img);
      setZoom(1);
      setOffset({ x: 0, y: 0 });

      try {
        const sampleCanvas = document.createElement('canvas');
        sampleCanvas.width = 16;
        sampleCanvas.height = 16;
        const sCtx = sampleCanvas.getContext('2d');
        if (sCtx) {
          sCtx.drawImage(img, 0, 0, 16, 16);
          const d = sCtx.getImageData(1, 1, 1, 1).data;
          if (d[3] > 200) {
            const toHex = (n: number) => n.toString(16).padStart(2, '0');
            setBgColor(`#${toHex(d[0])}${toHex(d[1])}${toHex(d[2])}`);
          } else {
            setBgColor('#0f172a');
          }
        }
      } catch {
        setBgColor('#0f172a');
      }
    };
    img.src = imageSrc;
  }, [open, imageSrc]);

  // 实时绘制预览画布
  const drawToCanvas = useCallback(
    (canvas: HTMLCanvasElement, targetSize: number) => {
      if (!imgElement) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const scaleFactor = targetSize / VIEWPORT_SIZE;
      ctx.clearRect(0, 0, targetSize, targetSize);

      // 填充底色，防止缩小或平移时产生白边
      ctx.fillStyle = bgColor;
      ctx.fillRect(0, 0, targetSize, targetSize);

      // 计算以最短边铺满圆形时的基准缩放比
      const minDim = Math.min(imgElement.width, imgElement.height) || 1;
      const baseScale = targetSize / minDim;
      const finalScale = baseScale * zoom;

      const drawW = imgElement.width * finalScale;
      const drawH = imgElement.height * finalScale;
      const drawX = (targetSize - drawW) / 2 + offset.x * scaleFactor;
      const drawY = (targetSize - drawH) / 2 + offset.y * scaleFactor;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(imgElement, drawX, drawY, drawW, drawH);
    },
    [imgElement, zoom, offset, bgColor]
  );

  useEffect(() => {
    if (previewCanvasRef.current && imgElement) {
      drawToCanvas(previewCanvasRef.current, VIEWPORT_SIZE * 2);
    }
  }, [drawToCanvas, imgElement]);

  if (!open || !imageSrc) return null;

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(true);
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      startX: offset.x,
      startY: offset.y
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragging) return;
    e.preventDefault();
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    setOffset({
      x: dragStartRef.current.startX + dx,
      y: dragStartRef.current.startY + dy
    });
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragging) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setDragging(false);
  };

  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>): void => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.08 : -0.08;
    setZoom((prev) => Math.min(3, Math.max(0.55, Number((prev + delta).toFixed(2)))));
  };

  const handleConfirm = (): void => {
    if (!imgElement) return;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = OUTPUT_SIZE;
    outCanvas.height = OUTPUT_SIZE;
    drawToCanvas(outCanvas, OUTPUT_SIZE);

    const dataUrl = outCanvas.toDataURL('image/jpeg', 0.82);
    outCanvas.toBlob(
      (blob) => {
        const file = blob
          ? new File([blob], `avatar_${Date.now()}.jpg`, { type: 'image/jpeg' })
          : new File([], `avatar_${Date.now()}.jpg`, { type: 'image/jpeg' });
        onConfirm(dataUrl, file);
      },
      'image/jpeg',
      0.82
    );
  };

  return (
    <div
      className='fixed inset-0 z-[120] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4'
      onClick={(e) => {
        e.stopPropagation();
      }}
    >
      <div className='flex w-full max-w-sm flex-col gap-4 rounded-2xl bg-main-background p-5 text-light-primary dark:text-dark-primary shadow-2xl border border-light-border dark:border-[#2F3336]'>
        {/* 顶部标题 */}
        <div className='flex items-center justify-between'>
          <div>
            <h3 className='text-base font-black'>框选头像显示区域</h3>
            <p className='text-xs text-[#536471] dark:text-[#71767B]'>
              拖动图片调整位置，滑动滑块缩放大小
            </p>
          </div>
          <button
            type='button'
            onClick={onClose}
            className='flex h-8 w-8 items-center justify-center rounded-full hover:bg-light-primary/10 dark:hover:bg-white/10 transition'
          >
            <HeroIcon className='h-5 w-5' iconName='XMarkIcon' />
          </button>
        </div>

        {/* 交互式圆形裁剪视口 */}
        <div className='flex flex-col items-center justify-center py-1'>
          <div
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onWheel={handleWheel}
            style={{ width: VIEWPORT_SIZE, height: VIEWPORT_SIZE }}
            className='relative cursor-grab active:cursor-grabbing select-none touch-none overflow-hidden rounded-full ring-2 ring-main-accent shadow-inner'
          >
            <canvas
              ref={previewCanvasRef}
              width={VIEWPORT_SIZE * 2}
              height={VIEWPORT_SIZE * 2}
              className='h-full w-full pointer-events-none'
            />
            {/* 十字辅助参考线（仅拖动时显示） */}
            {dragging && (
              <div className='pointer-events-none absolute inset-0 border border-white/40 rounded-full'>
                <div className='absolute left-1/2 top-0 bottom-0 w-px bg-white/30' />
                <div className='absolute top-1/2 left-0 right-0 h-px bg-white/30' />
              </div>
            )}
          </div>
        </div>

        {/* 缩放控制与快捷适配按钮 */}
        <div className='flex flex-col gap-2.5'>
          <div className='flex items-center gap-3'>
            <span className='text-xs font-medium text-[#536471] dark:text-[#71767B] w-9'>
              缩放
            </span>
            <input
              type='range'
              min={0.55}
              max={3}
              step={0.02}
              value={zoom}
              onChange={(e) => setZoom(parseFloat(e.target.value))}
              className='flex-1 accent-main-accent cursor-pointer'
            />
            <span className='text-xs font-mono font-bold w-11 text-right'>
              {Math.round(zoom * 100)}%
            </span>
          </div>

          <div className='flex items-center justify-between gap-2 text-xs'>
            <div className='flex items-center gap-1.5'>
              <button
                type='button'
                onClick={() => {
                  setZoom(1);
                  setOffset({ x: 0, y: 0 });
                }}
                className='rounded-full border border-light-border dark:border-[#2F3336] px-2.5 py-1 font-medium hover:bg-light-primary/5 dark:hover:bg-white/5 transition'
              >
                铺满圆形
              </button>
              <button
                type='button'
                onClick={() => {
                  setZoom(0.76);
                  setOffset({ x: 0, y: 0 });
                }}
                className='rounded-full border border-light-border dark:border-[#2F3336] px-2.5 py-1 font-medium hover:bg-light-primary/5 dark:hover:bg-white/5 transition'
              >
                完整容纳校徽/图标
              </button>
            </div>

            <label className='flex items-center gap-1.5 text-[#536471] dark:text-[#71767B] cursor-pointer'>
              <span>底色</span>
              <input
                type='color'
                value={bgColor}
                onChange={(e) => setBgColor(e.target.value)}
                className='h-5 w-5 cursor-pointer rounded border-0 bg-transparent p-0'
              />
            </label>
          </div>
        </div>

        {/* 底部确认与取消 */}
        <div className='flex items-center gap-2.5 pt-1'>
          <button
            type='button'
            onClick={onClose}
            className='flex-1 rounded-full border border-light-border dark:border-[#2F3336] py-2 text-sm font-bold hover:bg-light-primary/5 dark:hover:bg-white/5 transition'
          >
            取消
          </button>
          <button
            type='button'
            onClick={handleConfirm}
            className='flex-1 rounded-full bg-light-primary py-2 text-sm font-bold text-white hover:opacity-90 dark:bg-white dark:text-black transition'
          >
            确认使用
          </button>
        </div>
      </div>
    </div>
  );
}
