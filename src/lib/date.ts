// src/lib/date.ts
import { formatNumberCompact, formatRelativeTime } from './i18n/format';

export type DateInput = number | string | Date | { toDate: () => Date };

export function parseDate(input: DateInput): Date {
  if (!input) return new Date();
  if (typeof input === 'object' && 'toDate' in input && typeof input.toDate === 'function') {
    return input.toDate();
  }
  if (input instanceof Date) return input;
  return new Date(input as any);
}

function getCurrentLocale(): 'en' | 'zh' {
  if (typeof window !== 'undefined') {
    try {
      const loc = localStorage.getItem('x_campus_locale');
      if (loc === 'zh') return 'zh';
    } catch {}
  }
  return 'en';
}

export function formatDate(
  targetDate: DateInput,
  mode: 'tweet' | 'message' | 'full' | 'joined',
  localeOverride?: 'en' | 'zh'
): string {
  const date = parseDate(targetDate);
  const locale = localeOverride || getCurrentLocale();

  if (mode === 'tweet') {
    return formatRelativeTime(date, locale);
  }

  if (mode === 'full') {
    return getFullTime(date, locale);
  }

  if (mode === 'joined') {
    return getJoinedTime(date, locale);
  }

  return getShortTime(date, locale);
}

export function formatNumber(number: number): string {
  return formatNumberCompact(number);
}

function getFullTime(date: Date, locale: 'en' | 'zh'): string {
  if (locale === 'zh') {
    const hours = date.getHours().toString().padStart(2, '0');
    const minutes = date.getMinutes().toString().padStart(2, '0');
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 · ${hours}:${minutes}`;
  }

  const intlLocale = 'en-US';
  const fullDate = new Intl.DateTimeFormat(intlLocale, {
    hour: 'numeric',
    minute: 'numeric',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  }).format(date);

  const splittedDate = fullDate.split(', ');
  const formattedDate =
    splittedDate.length === 2
      ? [...splittedDate].reverse().join(' · ')
      : [splittedDate.slice(0, 2).join(', '), splittedDate.slice(-1)]
          .reverse()
          .join(' · ');

  return formattedDate;
}

function getJoinedTime(date: Date, locale: 'en' | 'zh'): string {
  if (locale === 'zh') {
    return `加入于 ${date.getFullYear()}年${date.getMonth() + 1}月`;
  }
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric'
  }).format(date);
}

function getShortTime(date: Date, locale: 'en' | 'zh'): string {
  const now = new Date();
  const isSameDay = now.toDateString() === date.toDateString();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterdayDay = yesterday.toDateString() === date.toDateString();

  const hours = date.getHours().toString().padStart(2, '0');
  const minutes = date.getMinutes().toString().padStart(2, '0');

  if (locale === 'zh') {
    if (isSameDay) return `今天 ${hours}:${minutes}`;
    if (isYesterdayDay) return `昨天 ${hours}:${minutes}`;
    return getFullTime(date, locale);
  }

  if (isSameDay) return `Today at ${hours}:${minutes}`;
  if (isYesterdayDay) return `Yesterday at ${hours}:${minutes}`;
  return getFullTime(date, locale);
}
