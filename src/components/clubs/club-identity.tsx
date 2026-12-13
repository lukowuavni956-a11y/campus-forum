// src/components/clubs/club-identity.tsx
import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import cn from 'clsx';
import {
  PRESET_CLUB_CATEGORIES,
  MAX_CLUB_CATEGORY_LENGTH,
  isPresetClubCategory,
  getClubCategoryLabel,
  getMemberRoleLabel,
  getRecruitingLabel,
  getClubStatusLabel
} from '@lib/clubs/i18n';
import { ClubIconPlus } from './icons';
import type { CSSProperties } from 'react';
import type {
  ClubAffiliationBadgeDTO,
  ClubCategory,
  ClubMemberRole,
  ClubStatus,
  RecruitingStatus
} from '@lib/clubs/types';

interface ClubSquircleAvatarProps {
  name: string;
  src?: string | null;
  size?: number;
  className?: string;
  hasUnreadDot?: boolean;
}

export function ClubSquircleAvatar({
  name,
  src,
  size = 48,
  className,
  hasUnreadDot = false
}: ClubSquircleAvatarProps): JSX.Element {
  const initial = (String(name || 'C').trim().slice(0, 1) || 'C').toUpperCase();

  return (
    <div
      className={cn('relative inline-flex shrink-0 select-none', className)}
      style={{ width: size, height: size }}
    >
      <div
        style={{ width: size, height: size, borderRadius: '22%' }}
        className='flex h-full w-full items-center justify-center overflow-hidden bg-zinc-100 text-zinc-800 ring-1 ring-inset ring-black/[0.08] dark:bg-zinc-900 dark:text-zinc-100 dark:ring-white/[0.12]'
      >
        {src ? (
          <img
            src={src}
            alt={name}
            width={size}
            height={size}
            loading='lazy'
            className='h-full w-full object-cover'
          />
        ) : (
          <span
            className='font-semibold tracking-tight'
            style={{ fontSize: Math.max(12, Math.round(size * 0.42)) }}
          >
            {initial}
          </span>
        )}
      </div>

      {hasUnreadDot && (
        <span
          aria-hidden='true'
          className='absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-white dark:ring-[#09090B]'
        />
      )}
    </div>
  );
}

const DEFAULT_CLUB_BADGE_COLOR = '#1D9BF0';
const LIGHT_SURFACE_CONTRAST_FALLBACK = '#18181B';
const DARK_SURFACE_CONTRAST_FALLBACK = '#F4F4F5';
const DARK_SURFACE_LUMINANCE_MIN = 0.1;
const LIGHT_SURFACE_LUMINANCE_MAX = 0.85;

type BadgeSpanStyle = CSSProperties & {
  '--club-badge-light'?: string;
  '--club-badge-dark'?: string;
};

function parseHexRgb(rawColor?: string | null): [number, number, number] | null {
  const trimmed = String(rawColor ?? '').trim();
  if (!trimmed) return null;

  const shortMatch = trimmed.match(/^#([0-9a-fA-F]{3})$/);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].split('');
    return [parseInt(r + r, 16), parseInt(g + g, 16), parseInt(b + b, 16)];
  }

  const fullMatch = trimmed.match(/^#([0-9a-fA-F]{6})$/);
  if (fullMatch) {
    const hex = fullMatch[1];
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16)
    ];
  }

  return null;
}

function computeRelativeLuminanceFromRgb(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function normalizeClubBadgeHex(rawColor?: string | null): string | null {
  const rgb = parseHexRgb(rawColor);
  if (!rgb) return null;
  return `#${rgb
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

export function getHexRelativeLuminance(rawColor?: string | null): number | null {
  const rgb = parseHexRgb(rawColor);
  if (!rgb) return null;
  return computeRelativeLuminanceFromRgb(rgb);
}

export function resolveClubBadgeColors(rawColor?: string | null): {
  light: string;
  dark: string;
} {
  const rgb = parseHexRgb(rawColor);
  if (!rgb) {
    return {
      light: DEFAULT_CLUB_BADGE_COLOR,
      dark: DEFAULT_CLUB_BADGE_COLOR
    };
  }

  const normalizedHex = `#${rgb
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
  const luminance = computeRelativeLuminanceFromRgb(rgb);

  return {
    light: luminance > LIGHT_SURFACE_LUMINANCE_MAX ? LIGHT_SURFACE_CONTRAST_FALLBACK : normalizedHex,
    dark: luminance < DARK_SURFACE_LUMINANCE_MIN ? DARK_SURFACE_CONTRAST_FALLBACK : normalizedHex
  };
}

export function resolveClubBadgeSurfaceColor(
  rawColor: string | null | undefined,
  surface: 'light' | 'dark'
): string {
  const pair = resolveClubBadgeColors(rawColor);
  return surface === 'dark' ? pair.dark : pair.light;
}

interface ClubCustomBadgeProps {
  customBadgeUrl?: string | null;
  badgeColor?: string | null;
  clubName?: string;
  size?: number;
  className?: string;
  forceSurface?: 'light' | 'dark';
}

export function ClubCustomBadge({
  customBadgeUrl,
  badgeColor = DEFAULT_CLUB_BADGE_COLOR,
  clubName = '',
  size = 18,
  className,
  forceSurface
}: ClubCustomBadgeProps): JSX.Element {
  if (customBadgeUrl) {
    return (
      <img
        src={customBadgeUrl}
        alt={clubName ? `${clubName} 专属徽章` : '社团专属徽章'}
        width={size}
        height={size}
        className={cn('inline-block shrink-0 object-contain align-middle', className)}
        style={{ width: size, height: size }}
      />
    );
  }

  const { light, dark } = resolveClubBadgeColors(badgeColor);
  const isForcedSurface = forceSurface === 'light' || forceSurface === 'dark';
  const badgeStyle: BadgeSpanStyle = isForcedSurface
    ? {
        width: size,
        height: size,
        color: forceSurface === 'dark' ? dark : light
      }
    : {
        width: size,
        height: size,
        '--club-badge-light': light,
        '--club-badge-dark': dark
      };

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center align-middle',
        !isForcedSurface && 'text-[var(--club-badge-light)] dark:text-[var(--club-badge-dark)]',
        className
      )}
      style={badgeStyle}
      aria-hidden='true'
    >
      <svg
        viewBox='0 0 24 24'
        width={size}
        height={size}
        fill='currentColor'
        aria-hidden='true'
      >
        <path d='M12 2.4l2.3 1.9 3-.3.9 2.9 2.6 1.5-1.1 2.8 1.1 2.8-2.6 1.5-.9 2.9-3-.3L12 20l-2.3-1.9-3 .3-.9-2.9-2.6-1.5 1.1-2.8-1.1-2.8 2.6-1.5.9-2.9 3 .3L12 2.4zm-1.1 11.7l5-5-1.3-1.3-3.7 3.7-1.8-1.8-1.3 1.3 3.1 3.1z' />
      </svg>
    </span>
  );
}

interface ClubMemberMicroBadgeProps {
  affiliation: ClubAffiliationBadgeDTO | null | undefined;
  isZh: boolean;
  className?: string;
  forceSurface?: 'light' | 'dark';
}

export function ClubMemberMicroBadge({
  affiliation,
  isZh,
  className,
  forceSurface
}: ClubMemberMicroBadgeProps): JSX.Element | null {
  if (!affiliation) return null;

  const roleText =
    affiliation.titleLabel || getMemberRoleLabel(affiliation.memberRole, isZh);
  const isForcedSurface = forceSurface === 'light' || forceSurface === 'dark';

  return (
    <Link href={`/clubs/${affiliation.slug}`}>
      <a
        onClick={(e) => e.stopPropagation()}
        style={isForcedSurface ? { colorScheme: forceSurface } : undefined}
        className={cn(
          'inline-flex max-w-[210px] items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2',
          forceSurface === 'dark'
            ? 'border-zinc-800/90 bg-zinc-900/80 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800 focus-visible:ring-zinc-200'
            : forceSurface === 'light'
            ? 'border-zinc-200/80 bg-zinc-50/90 text-zinc-700 hover:border-zinc-300 hover:bg-zinc-100 focus-visible:ring-zinc-900'
            : 'border-zinc-200/80 bg-zinc-50/90 text-zinc-700 hover:border-zinc-300 hover:bg-zinc-100 focus-visible:ring-zinc-900 dark:border-zinc-800/90 dark:bg-zinc-900/80 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:bg-zinc-800 dark:focus-visible:ring-zinc-200',
          className
        )}
      >
        <ClubCustomBadge
          customBadgeUrl={affiliation.customBadgeUrl}
          badgeColor={affiliation.badgeColor}
          clubName={affiliation.name}
          size={13}
          forceSurface={isForcedSurface ? forceSurface : undefined}
        />
        <span className='truncate'>{affiliation.name}</span>
        <span
          className={cn(
            forceSurface === 'dark'
              ? 'text-zinc-600'
              : forceSurface === 'light'
              ? 'text-zinc-300'
              : 'text-zinc-300 dark:text-zinc-600'
          )}
          aria-hidden='true'
        >
          ·
        </span>
        <span
          className={cn(
            'shrink-0',
            forceSurface === 'dark'
              ? 'text-zinc-400'
              : forceSurface === 'light'
              ? 'text-zinc-500'
              : 'text-zinc-500 dark:text-zinc-400'
          )}
        >
          {roleText}
        </span>
      </a>
    </Link>
  );
}

export function ClubRolePill({
  role,
  titleLabel,
  isZh
}: {
  role: ClubMemberRole;
  titleLabel?: string | null;
  isZh: boolean;
}): JSX.Element {
  const isCoreLeader = role === 'LEADER' || role === 'VICE_LEADER';
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
        isCoreLeader
          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
          : role === 'OFFICER'
          ? 'border border-zinc-300 bg-zinc-100 text-zinc-800 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200'
          : 'border border-zinc-200/80 bg-zinc-50 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'
      )}
    >
      <span>{titleLabel || getMemberRoleLabel(role, isZh)}</span>
    </span>
  );
}

export function ClubRecruitingPill({
  status,
  clubStatus = 'ACTIVE',
  isZh
}: {
  status: RecruitingStatus;
  clubStatus?: ClubStatus;
  isZh: boolean;
}): JSX.Element {
  if (clubStatus !== 'ACTIVE') {
    return (
      <span className='inline-flex items-center gap-1.5 rounded-full border border-zinc-200/90 bg-zinc-100/80 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'>
        <span className='h-1.5 w-1.5 rounded-full bg-amber-500' aria-hidden='true' />
        {getClubStatusLabel(clubStatus, isZh)}
      </span>
    );
  }

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium',
        status === 'OPEN'
          ? 'border-emerald-500/25 bg-emerald-500/[0.07] text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-400/[0.08] dark:text-emerald-300'
          : 'border-zinc-200/80 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'
      )}
    >
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          status === 'OPEN' ? 'bg-emerald-500' : 'bg-zinc-400 dark:bg-zinc-600'
        )}
        aria-hidden='true'
      />
      {getRecruitingLabel(status, isZh)}
    </span>
  );
}

export interface ClubCategoryPickerProps {
  value: ClubCategory;
  onChange: (next: ClubCategory) => void;
  isZh: boolean;
  label?: string;
  className?: string;
}

export function ClubCategoryPicker({
  value,
  onChange,
  isZh,
  label,
  className
}: ClubCategoryPickerProps): JSX.Element {
  const customInputId = useId();
  const customPanelId = useId();
  const customHintId = useId();
  const customErrorId = useId();
  const customInputRef = useRef<HTMLInputElement | null>(null);
  const lastEmittedValueRef = useRef<string | null>(null);
  const isComposingRef = useRef(false);

  const initialTrimmed = String(value ?? '').trim();
  const initialIsCustom = Boolean(
    initialTrimmed && !isPresetClubCategory(initialTrimmed.toUpperCase())
  );

  const [customOpen, setCustomOpen] = useState<boolean>(initialIsCustom);
  const [customText, setCustomText] = useState<string>(
    initialIsCustom ? String(value ?? '') : ''
  );
  const [isComposing, setIsComposing] = useState(false);
  const [customInvalid, setCustomInvalid] = useState(false);

  const sanitizeCustomCategory = (raw: string, enforceMaxLen: boolean): string => {
    const stripped = raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, '');
    return enforceMaxLen ? stripped.slice(0, MAX_CLUB_CATEGORY_LENGTH) : stripped;
  };

  const emitChange = (nextVal: ClubCategory): void => {
    if (nextVal !== value) {
      lastEmittedValueRef.current = nextVal;
    }
    onChange(nextVal);
  };

  useEffect(() => {
    if (lastEmittedValueRef.current !== null) {
      const matched = value === lastEmittedValueRef.current;
      lastEmittedValueRef.current = null;
      if (matched) {
        return;
      }
    }
    isComposingRef.current = false;
    setIsComposing(false);
    setCustomInvalid(false);
    const trimmed = String(value ?? '').trim();
    if (trimmed && !isPresetClubCategory(trimmed.toUpperCase())) {
      setCustomOpen(true);
      setCustomText(String(value ?? ''));
    } else {
      setCustomOpen(false);
      setCustomText('');
    }
  }, [value]);

  useEffect(() => {
    const el = customInputRef.current;
    if (!el) return;
    if (!customOpen || isComposing) {
      el.setCustomValidity('');
      return;
    }
    if (customText.length > 0 && customText.trim().length === 0) {
      el.setCustomValidity(
        isZh
          ? `分类名称不能仅包含空格，请输入 1–${MAX_CLUB_CATEGORY_LENGTH} 个有效字符`
          : `Category cannot be whitespace only (1–${MAX_CLUB_CATEGORY_LENGTH} characters)`
      );
    } else {
      el.setCustomValidity('');
    }
  }, [customOpen, customText, isComposing, isZh]);

  const handleSelectPreset = (preset: ClubCategory): void => {
    isComposingRef.current = false;
    setIsComposing(false);
    setCustomInvalid(false);
    setCustomOpen(false);
    emitChange(preset);
  };

  const handleActivateCustom = (): void => {
    setCustomInvalid(false);
    setCustomOpen(true);
    emitChange(customText);
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        customInputRef.current?.focus();
      });
    }
  };

  const handleCustomInputChange = (raw: string, composing: boolean): void => {
    const sanitized = sanitizeCustomCategory(raw, !composing);
    setCustomText(sanitized);
    if (sanitized.trim().length > 0) {
      setCustomInvalid(false);
    }
    emitChange(sanitized);
  };

  const handleCustomCompositionStart = (): void => {
    isComposingRef.current = true;
    setIsComposing(true);
  };

  const handleCustomCompositionEnd = (raw: string): void => {
    isComposingRef.current = false;
    setIsComposing(false);
    const finalized = sanitizeCustomCategory(raw, true);
    setCustomText(finalized);
    if (finalized.trim().length > 0) {
      setCustomInvalid(false);
    }
    emitChange(finalized);
  };

  const handleCustomBlur = (): void => {
    if (isComposingRef.current) {
      isComposingRef.current = false;
      setIsComposing(false);
    }
    const finalized = sanitizeCustomCategory(customText, true);
    if (finalized !== customText) {
      setCustomText(finalized);
      emitChange(finalized);
    }
    if (finalized.length > 0 && finalized.trim().length === 0) {
      setCustomInvalid(true);
    }
  };

  const normalizedCustomLen = Math.min(
    MAX_CLUB_CATEGORY_LENGTH,
    customText.trim().replace(/\s+/g, ' ').length
  );
  const resolvedLabel = label || (isZh ? '社团分类' : 'Category');

  return (
    <fieldset className={cn('min-w-0 space-y-2', className)}>
      <legend className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'>
        {resolvedLabel}
      </legend>

      <div className='flex flex-wrap items-center gap-1.5 pt-0.5'>
        {PRESET_CLUB_CATEGORIES.map((cat) => {
          const selected = !customOpen && String(value ?? '').trim().toUpperCase() === cat;
          return (
            <button
              key={cat}
              type='button'
              aria-pressed={selected}
              onClick={() => handleSelectPreset(cat)}
              className={cn(
                'inline-flex min-h-[32px] shrink-0 items-center rounded-full px-3 py-1 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:focus-visible:ring-zinc-200',
                selected
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'border border-zinc-200/90 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
              )}
            >
              {getClubCategoryLabel(cat, isZh)}
            </button>
          );
        })}

        <button
          type='button'
          aria-pressed={customOpen}
          aria-expanded={customOpen}
          aria-controls={customOpen ? customPanelId : undefined}
          onClick={handleActivateCustom}
          className={cn(
            'inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full px-3 py-1 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:focus-visible:ring-zinc-200',
            customOpen
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
              : 'border border-dashed border-zinc-300 bg-zinc-50/80 text-zinc-700 hover:border-zinc-400 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900/70 dark:text-zinc-300 dark:hover:border-zinc-600 dark:hover:bg-zinc-800'
          )}
        >
          <ClubIconPlus className='h-3.5 w-3.5 shrink-0' />
          <span>{isZh ? '自定义分类' : 'Custom'}</span>
        </button>
      </div>

      {customOpen && (
        <div id={customPanelId} className='space-y-1 pt-0.5'>
          <label
            htmlFor={customInputId}
            className='flex items-center justify-between text-[12px] text-zinc-500 dark:text-zinc-400'
          >
            <span>
              {isZh
                ? `输入自定义分类名称（1–${MAX_CLUB_CATEGORY_LENGTH} 字）`
                : `Custom category name (1–${MAX_CLUB_CATEGORY_LENGTH} chars)`}
            </span>
            <span id={customHintId} className='tabular-nums text-[11px]'>
              {normalizedCustomLen}/{MAX_CLUB_CATEGORY_LENGTH}
            </span>
          </label>
          <input
            ref={customInputRef}
            id={customInputId}
            name='customCategory'
            type='text'
            required
            className={cn(
              'w-full rounded-xl border bg-white px-3.5 py-2 text-[16px] text-zinc-900 placeholder:text-zinc-400 outline-none transition dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]',
              customInvalid
                ? 'border-rose-500 focus:border-rose-600 dark:border-rose-400 dark:focus:border-rose-300'
                : 'border-zinc-200 focus:border-zinc-900 dark:border-zinc-700 dark:focus:border-zinc-300'
            )}
            maxLength={isComposing ? undefined : MAX_CLUB_CATEGORY_LENGTH}
            aria-invalid={customInvalid || undefined}
            aria-describedby={customInvalid ? `${customHintId} ${customErrorId}` : customHintId}
            value={customText}
            onCompositionStart={handleCustomCompositionStart}
            onCompositionEnd={(e) => handleCustomCompositionEnd(e.currentTarget.value)}
            onChange={(e) =>
              handleCustomInputChange(
                e.target.value,
                isComposingRef.current ||
                  Boolean((e.nativeEvent as InputEvent | undefined)?.isComposing)
              )
            }
            onBlur={handleCustomBlur}
            onInvalid={() => setCustomInvalid(true)}
            placeholder={
              isZh ? '如：模联辩论、摄影电影、电子竞技…' : 'e.g. Debate & MUN, Film & Photo…'
            }
          />
          {customInvalid && (
            <p id={customErrorId} className='text-[12px] text-rose-600 dark:text-rose-400'>
              {isZh
                ? `请输入 1–${MAX_CLUB_CATEGORY_LENGTH} 个非空白字符作为社团分类`
                : `Please enter 1–${MAX_CLUB_CATEGORY_LENGTH} non-whitespace characters`}
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}
