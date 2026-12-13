import { useState, useEffect } from 'react';
import cn from 'clsx';
import { HeroIcon } from './hero-icon';
import type { ReactNode } from 'react';

type NextImageProps = {
  src: string;
  alt: string;
  width?: string | number;
  height?: string | number;
  layout?: 'fill' | 'responsive' | 'intrinsic' | 'fixed';
  objectFit?: 'cover' | 'contain' | 'fill' | 'none' | 'scale-down';
  children?: ReactNode;
  className?: string;
  useSkeleton?: boolean;
  priority?: boolean;
  imgClassName?: string;
  previewCount?: number;
  blurClassName?: string;
  onClick?: (e: any) => void;
};

export function NextImage({
  src,
  alt,
  width,
  height,
  layout,
  children,
  className,
  useSkeleton,
  priority = false,
  imgClassName,
  previewCount,
  blurClassName,
  onClick
}: NextImageProps): JSX.Element {
  const [loading, setLoading] = useState(!!useSkeleton);
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
    setLoading(!!useSkeleton);
  }, [src, useSkeleton]);

  const handleLoad = (): void => {
    setLoading(false);
    setHasError(false);
  };
  const handleError = (): void => {
    setLoading(false);
    setHasError(true);
  };

  const isFill = layout === 'fill' || (!width && !height);
  const priorityAttrs = priority
    ? ({ fetchpriority: 'high' } as Record<string, string>)
    : ({ loading: 'lazy' } as Record<string, string>);

  return (
    <figure
      style={width ? { width } : undefined}
      className={cn(isFill && 'relative h-full w-full overflow-hidden', className)}
      onClick={onClick}
    >
      {hasError ? (
        <div
          className={cn(
            'flex h-full w-full min-h-[120px] flex-col items-center justify-center gap-1.5 bg-[#EFF3F4] dark:bg-[#16181C] text-[#536471] dark:text-[#71767B] select-none',
            imgClassName
          )}
        >
          <HeroIcon iconName='PhotoIcon' className='h-6 w-6 opacity-60' />
          <span className='text-xs font-medium'>图片暂不可用</span>
        </div>
      ) : (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          className={cn(
            'transition-opacity duration-200',
            isFill ? 'h-full w-full object-cover' : 'max-w-full h-auto',
            imgClassName,
            loading
              ? blurClassName ?? 'skeleton-shimmer'
              : previewCount === 1
              ? 'h-full w-full rounded-2xl object-cover'
              : 'h-full w-full object-cover'
          )}
          src={src}
          width={width}
          height={height}
          alt={alt && !/\.[a-z0-9]{3,4}$/i.test(alt) ? alt : '图片'}
          decoding='async'
          {...priorityAttrs}
          onLoad={handleLoad}
          onError={handleError}
        />
      )}
      {children}
    </figure>
  );
}
