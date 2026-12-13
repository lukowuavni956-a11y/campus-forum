import { useId } from 'react';
import cn from 'clsx';
import type { VerifiedType } from '@lib/types/user';

interface VerifiedBadgeProps {
  verified?: boolean;
  verifiedType?: VerifiedType | string | null;
  className?: string;
  showLabel?: boolean;
}

const SEAL_PATH =
  'M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91c-1.31.67-2.2 1.91-2.2 3.34s.89 2.67 2.2 3.34c-.46 1.39-.21 2.9.8 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.45 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91 2.19-3.34z';

const CHECK_PATH =
  'M10.54 16.2L6.8 12.46l1.41-1.42 2.26 2.26 4.8-5.23 1.47 1.36-6.2 6.77z';

export function resolveBadgeVariant(
  verified?: boolean,
  verifiedType?: VerifiedType | string | null
): VerifiedType | null {
  const raw = typeof verifiedType === 'string' ? verifiedType.trim().toLowerCase() : '';
  if (raw === 'blue' || raw === 'black' || raw === 'gold') return raw;
  if (raw === 'none') return null;
  if (verified) return 'blue';
  return null;
}

export function VerifiedBadge({
  verified,
  verifiedType,
  className,
  showLabel = false
}: VerifiedBadgeProps): JSX.Element | null {
  const gradId = useId().replace(/:/g, '');
  const variant = resolveBadgeVariant(verified, verifiedType);
  if (!variant) return null;

  const titleMap: Record<VerifiedType, string> = {
    blue: '蓝V认证账号',
    black: '黑V认证账号',
    gold: '金V官方认证'
  };

  const labelMap: Record<VerifiedType, string> = {
    blue: '蓝V',
    black: '黑V',
    gold: '金V'
  };

  return (
    <span
      title={titleMap[variant]}
      aria-label={titleMap[variant]}
      className='inline-flex items-center gap-1 shrink-0 align-middle'
    >
      {variant === 'gold' ? (
        <svg
          viewBox='0 0 24 24'
          className={cn('h-5 w-5 shrink-0', className)}
          aria-hidden='true'
        >
          <defs>
            <linearGradient id={`gold_${gradId}`} x1='0%' y1='0%' x2='100%' y2='100%'>
              <stop offset='0%' stopColor='#FFE875' />
              <stop offset='48%' stopColor='#F4BE18' />
              <stop offset='100%' stopColor='#C98A00' />
            </linearGradient>
          </defs>
          <path
            d={SEAL_PATH}
            fill={`url(#gold_${gradId})`}
            stroke='#B67B00'
            strokeWidth='0.45'
          />
          <path d={CHECK_PATH} fill='#141004' />
        </svg>
      ) : variant === 'black' ? (
        <svg
          viewBox='0 0 24 24'
          className={cn('h-5 w-5 shrink-0', className)}
          aria-hidden='true'
        >
          <defs>
            <linearGradient id={`black_${gradId}`} x1='0%' y1='0%' x2='100%' y2='100%'>
              <stop offset='0%' stopColor='#2F353B' />
              <stop offset='100%' stopColor='#0F1419' />
            </linearGradient>
          </defs>
          <path
            d={SEAL_PATH}
            fill={`url(#black_${gradId})`}
            className='stroke-[#0F1419]/15 dark:stroke-[#8B98A5]'
            strokeWidth='0.9'
          />
          <path d={CHECK_PATH} fill='#FFFFFF' />
        </svg>
      ) : (
        <svg
          viewBox='0 0 24 24'
          className={cn('h-5 w-5 shrink-0', className)}
          aria-hidden='true'
        >
          <path d={SEAL_PATH} fill='#1D9BF0' />
          <path d={CHECK_PATH} fill='#FFFFFF' />
        </svg>
      )}
      {showLabel && (
        <span
          className={cn(
            'text-[11px] font-bold px-1.5 py-0.5 rounded-full leading-none',
            variant === 'gold'
              ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
              : variant === 'black'
              ? 'bg-[#0F1419]/10 text-[#0F1419] dark:bg-white/15 dark:text-[#E7E9EA]'
              : 'bg-[#1D9BF0]/12 text-[#1D9BF0]'
          )}
        >
          {labelMap[variant]}
        </span>
      )}
    </span>
  );
}
