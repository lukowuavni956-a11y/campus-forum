// src/components/chat/ai-bot-quota-banner.tsx
// 与官方 AI 智能体（@jw / @yhf）私聊顶部的实时每周额度状态条（论坛内私聊 AI 无需绑定手机号）
import { useEffect } from 'react';
import Link from 'next/link';
import { useAiQuotaRealtime } from '@lib/hooks/useAiQuotaRealtime';

export function AiBotQuotaBanner({
  isZh,
  refreshKey
}: {
  isZh: boolean;
  refreshKey: number;
}): JSX.Element | null {
  const { quota, refreshQuota } = useAiQuotaRealtime();

  useEffect(() => {
    void refreshQuota();
  }, [refreshKey, refreshQuota]);

  if (!quota) return null;

  const fillStyle = {
    '--progress-bar-fill': quota.exhausted
      ? 'rgb(244 33 46)'
      : quota.percentUsed >= 80
      ? 'rgb(245 158 11)'
      : 'rgb(29 155 240)'
  } as React.CSSProperties;

  return (
    <div className='flex flex-wrap items-center justify-between gap-2.5 border-b border-[#EFF3F4] dark:border-[#2F3336] bg-[#F7F9F9]/80 dark:bg-[#16181C]/80 px-4 py-1.5 text-[11px] text-[#536471] dark:text-[#71767B] shrink-0'>
      <div className='flex items-center gap-2 min-w-0'>
        <span className='inline-block h-2 w-2 rounded-full bg-[#00BA7C] animate-pulse shrink-0' />
        <span id='chat-ai-quota-label' className='font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
          {isZh ? 'AI 实时余额' : 'AI Balance'}
        </span>
        <span
          className={`font-mono text-xs font-extrabold ${
            quota.exhausted
              ? 'text-[#F4212E]'
              : quota.percentUsed >= 80
              ? 'text-amber-600 dark:text-amber-400'
              : 'text-[#00BA7C]'
          }`}
        >
          ${quota.remainingFormatted}
        </span>
        <span className='hidden sm:inline font-mono text-[#536471] dark:text-[#71767B]'>
          ({isZh ? `已用 $${quota.usedFormatted} / $${quota.limitFormatted} · ${quota.tierLabelZh}` : `Used $${quota.usedFormatted} / $${quota.limitFormatted}`})
        </span>
      </div>

      <div className='flex items-center gap-2.5 shrink-0'>
        <div className='w-20 sm:w-28'>
          <progress
            aria-labelledby='chat-ai-quota-label'
            value={Math.min(quota.usedMicros, quota.limitMicros)}
            max={quota.limitMicros}
            style={fillStyle}
            className='xcampus-quota-progress block'
          />
        </div>
        <Link href='/settings?tab=phone'>
          <a className='font-bold text-[#1D9BF0] hover:underline'>
            {isZh ? '详情' : 'Details'}
          </a>
        </Link>
      </div>
    </div>
  );
}
