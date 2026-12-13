// src/lib/i18n/format.ts
import type { Locale } from './types';

/**
 * 紧凑数字格式化（如 1.2K, 15.4K, 1.5M）
 */
export function formatNumberCompact(num: number | undefined | null): string {
  if (num == null || isNaN(num) || num <= 0) return '0';
  if (num < 1000) return num.toString();
  if (num < 1000000) {
    const k = (num / 1000).toFixed(1);
    return k.endsWith('.0') ? `${Math.floor(num / 1000)}K` : `${k}K`;
  }
  const m = (num / 1000000).toFixed(1);
  return m.endsWith('.0') ? `${Math.floor(num / 1000000)}M` : `${m}M`;
}

/**
 * 国际化相对时间与绝对时间格式化
 */
export function formatRelativeTime(
  dateInput: number | string | Date,
  locale: Locale = 'en'
): string {
  const date = typeof dateInput === 'number' || typeof dateInput === 'string'
    ? new Date(dateInput)
    : dateInput;

  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (locale === 'zh') {
    if (diffSec < 60) return '刚刚';
    if (diffMin < 60) return `${diffMin}分钟前`;
    if (diffHour < 24) return `${diffHour}小时前`;
    if (diffDay < 7) return `${diffDay}天前`;
    const isSameYear = date.getFullYear() === now.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();
    return isSameYear ? `${month}月${day}日` : `${date.getFullYear()}年${month}月${day}日`;
  }

  // 默认英文模式
  if (diffSec < 60) return 'now';
  if (diffMin < 60) return `${diffMin}m`;
  if (diffHour < 24) return `${diffHour}h`;
  if (diffDay < 7) return `${diffDay}d`;

  const isSameYear = date.getFullYear() === now.getFullYear();
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = monthNames[date.getMonth()];
  const day = date.getDate();
  return isSameYear ? `${month} ${day}` : `${month} ${day}, ${date.getFullYear()}`;
}
