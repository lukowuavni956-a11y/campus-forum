// src/components/settings/ai-quota-section.tsx
// 设置页「Campus Study 每周额度」面板：实时展示可用余额、绑定门禁状态、认证等级对应额度与原生 <progress> 进度条
import { useId } from 'react';
import cn from 'clsx';
import { HeroIcon } from '@components/ui/hero-icon';
import { Button } from '@components/ui/button';
import { useAiQuotaRealtime } from '@lib/hooks/useAiQuotaRealtime';
import { PHONE_BINDING_OPEN_EVENT } from './phone-binding-section';

export interface ClientAiQuotaDto {
  phoneRequired: boolean;
  phoneBound: boolean;
  phoneMasked: string | null;
  smsBindingAvailable: boolean;
  tier: 'unverified' | 'black' | 'gold' | 'blue';
  tierLabelZh: string;
  tierLabelEn: string;
  weekKey: string;
  weekStartAt: number;
  resetAt: number;
  limitMicros: number;
  usedMicros: number;
  remainingMicros: number;
  limitUsd: number;
  usedUsd: number;
  remainingUsd: number;
  usedFormatted: string;
  limitFormatted: string;
  remainingFormatted: string;
  percentUsed: number;
  exhausted: boolean;
  canUseAi: boolean;
}

function formatResetTime(ts: number, isZh: boolean): string {
  const d = new Date(ts);
  if (isZh) {
    return `${d.getMonth() + 1}月${d.getDate()}日 周一 00:00`;
  }
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' Mon 00:00';
}

export function AiQuotaSection({ isZh }: { isZh: boolean }): JSX.Element {
  const { quota, loading, refreshQuota } = useAiQuotaRealtime();
  const baseId = useId();
  const labelId = `${baseId}-quota-label`;
  const barId = `${baseId}-quota-bar`;

  const fillStyle = quota
    ? ({
        '--progress-bar-fill': quota.exhausted
          ? 'rgb(244 33 46)'
          : quota.percentUsed >= 80
          ? 'rgb(245 158 11)'
          : 'rgb(29 155 240)'
      } as React.CSSProperties)
    : undefined;

  return (
    <section className='rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] bg-white dark:bg-black p-5 shadow-xs'>
      <div className='flex flex-wrap items-start justify-between gap-3 border-b border-[#EFF3F4] dark:border-[#2F3336] pb-3.5 mb-4'>
        <div className='flex items-center gap-3'>
          <div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1D9BF0]/10 text-[#1D9BF0]'>
            <HeroIcon iconName='SparklesIcon' className='h-5 w-5' aria-hidden='true' />
          </div>
          <div>
            <h2 className='text-base font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
              {isZh ? 'Campus Study 每周额度' : 'Campus Study Weekly Quota'}
            </h2>
            <p className='text-xs text-[#536471] dark:text-[#71767B] mt-0.5'>
              {isZh
                ? '仅 Campus Study 学习工作台消耗每周额度；校园论坛内 @jw 智能体免费使用、不消耗余额 · 每周一 00:00（北京时间）自动重置'
                : 'Consumed by Campus Study only; Campus Forum @jw agent is free · Resets Monday 00:00 (UTC+8)'}
            </p>
          </div>
        </div>

        {quota && (
          <span
            className={cn(
              'shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold',
              quota.tier === 'blue'
                ? 'bg-[#1D9BF0]/12 text-[#1D9BF0]'
                : quota.tier === 'gold'
                ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                : quota.tier === 'black'
                ? 'bg-[#0F1419]/10 text-[#0F1419] dark:bg-white/15 dark:text-[#E7E9EA]'
                : 'bg-[#EFF3F4] text-[#536471] dark:bg-[#16181C] dark:text-[#71767B]'
            )}
          >
            {isZh ? `${quota.tierLabelZh} · $${quota.limitFormatted}/周` : `${quota.tierLabelEn} · $${quota.limitFormatted}/wk`}
          </span>
        )}
      </div>

      {loading && !quota ? (
        <div className='h-20 animate-pulse rounded-xl bg-[#F7F9F9] dark:bg-[#16181C]' />
      ) : quota ? (
        <div className='space-y-4'>
          {!quota.phoneBound && (
            <div
              role='status'
              className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/8 px-3.5 py-2.5'
            >
              <div className='text-xs text-[#0F1419] dark:text-[#E7E9EA]'>
                <span className='font-bold text-amber-600 dark:text-amber-400'>
                  {isZh ? '仅 Campus Study 需绑定手机号：' : 'Campus Study only: '}
                </span>
                {isZh
                  ? '校园论坛内的所有功能（包括发帖、评论、私信及 @jw）无需绑定手机号即可直接使用；仅在 Campus Study 中使用 AI 服务需要绑定。'
                  : 'All Campus Forum features (including @jw) work without a phone number; phone binding is required only in Campus Study.'}
              </div>
              <Button
                type='button'
                onClick={() => {
                  window.dispatchEvent(new Event(PHONE_BINDING_OPEN_EVENT));
                }}
                className='rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-3.5 py-1.5 text-xs font-bold text-white transition'
              >
                {isZh ? '去绑定手机号' : 'Bind Phone'}
              </Button>
            </div>
          )}

          <div className='rounded-xl border border-[#EFF3F4] dark:border-[#2F3336] bg-[#F7F9F9]/75 dark:bg-[#16181C]/75 p-3.5'>
            <div className='flex flex-wrap items-center justify-between gap-2 mb-3 pb-2.5 border-b border-[#EFF3F4] dark:border-[#2F3336]'>
              <div>
                <div className='flex items-center gap-1.5 text-xs font-bold text-[#536471] dark:text-[#71767B]'>
                  <span className='inline-block h-2 w-2 rounded-full bg-[#00BA7C] animate-pulse' />
                  <span>{isZh ? '当前实时可用余额' : 'Real-Time Available Balance'}</span>
                </div>
                <div
                  className={cn(
                    'mt-0.5 font-mono text-2xl font-extrabold tracking-tight',
                    quota.exhausted
                      ? 'text-[#F4212E]'
                      : quota.percentUsed >= 80
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-[#00BA7C]'
                  )}
                >
                  ${quota.remainingFormatted}
                </div>
              </div>
              <div className='text-right'>
                <div className='text-[11px] text-[#536471] dark:text-[#71767B]'>
                  {isZh ? '本周总额度' : 'Weekly Limit'}
                </div>
                <div className='mt-0.5 font-mono text-sm font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
                  ${quota.limitFormatted}
                </div>
              </div>
            </div>

            <div className='flex flex-wrap items-baseline justify-between gap-2 mb-2'>
              <label
                id={labelId}
                htmlFor={barId}
                className='text-xs font-bold text-[#536471] dark:text-[#71767B]'
              >
                {isZh ? '本周 Campus Study 已用额度' : 'Campus Study used this week'}
              </label>
              <div className='font-mono text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
                <span>${quota.usedFormatted}</span>
                <span className='text-[#536471] dark:text-[#71767B] font-normal'>
                  {' '}
                  / ${quota.limitFormatted} ({quota.percentUsed.toFixed(1)}%)
                </span>
              </div>
            </div>

            <progress
              id={barId}
              aria-labelledby={labelId}
              value={Math.min(quota.usedMicros, quota.limitMicros)}
              max={quota.limitMicros}
              style={fillStyle}
              className='xcampus-quota-progress'
            />

            <div className='mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#536471] dark:text-[#71767B]'>
              <span>
                {isZh
                  ? `下次重置时间：${formatResetTime(quota.resetAt, true)}`
                  : `Resets ${formatResetTime(quota.resetAt, false)}`}
              </span>
              <button
                type='button'
                onClick={() => void refreshQuota()}
                className='font-bold text-[#1D9BF0] hover:underline'
              >
                {isZh ? '立即刷新余额' : 'Refresh'}
              </button>
            </div>
          </div>

          <div className='grid grid-cols-3 gap-2 rounded-xl bg-[#F7F9F9] dark:bg-[#16181C] p-3 text-center text-xs'>
            <div
              className={cn(
                'rounded-lg px-2 py-1.5',
                quota.tier === 'unverified' && 'bg-white dark:bg-black shadow-2xs ring-1 ring-[#CFD9DE] dark:ring-[#2F3336]'
              )}
            >
              <div className='text-[11px] text-[#536471] dark:text-[#71767B]'>
                {isZh ? '未认证用户' : 'Unverified'}
              </div>
              <div className='mt-0.5 font-mono font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
                $20.00 / {isZh ? '周' : 'wk'}
              </div>
            </div>
            <div
              className={cn(
                'rounded-lg px-2 py-1.5',
                (quota.tier === 'black' || quota.tier === 'gold') &&
                  'bg-white dark:bg-black shadow-2xs ring-1 ring-amber-500/40'
              )}
            >
              <div className='text-[11px] text-[#536471] dark:text-[#71767B]'>
                {isZh ? '黑 V / 金 V' : 'Black / Gold V'}
              </div>
              <div className='mt-0.5 font-mono font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
                $50.00 / {isZh ? '周' : 'wk'}
              </div>
            </div>
            <div
              className={cn(
                'rounded-lg px-2 py-1.5',
                quota.tier === 'blue' &&
                  'bg-white dark:bg-black shadow-2xs ring-1 ring-[#1D9BF0]/50'
              )}
            >
              <div className='text-[11px] text-[#536471] dark:text-[#71767B]'>
                {isZh ? '蓝 V 认证' : 'Blue V'}
              </div>
              <div className='mt-0.5 font-mono font-extrabold text-[#1D9BF0]'>
                $100.00 / {isZh ? '周' : 'wk'}
              </div>
            </div>
          </div>

          <p className='text-[11px] leading-relaxed text-[#536471] dark:text-[#71767B]'>
            {isZh
              ? '计费说明：使用 kimi-k3.1-pro 前置扣 $0.10 并叠加 $3/$12 per 1M Token 费；使用 deepseek-v4-pro / deepseek-v4.1-flash 前置仅扣 $0.10 并叠加官方定价 10 倍 Token 费；使用 gemini-4-hydrogen (4h) 单次扣 $1.00 并叠加官方真实 API Token 费；使用其余 Gemini 4 模型单次扣 $3.00 并叠加官方真实 API Token 费。'
              : 'Billing: kimi-k3.1-pro charges $0.10/call + $3/$12 per 1M tokens; deepseek-v4-pro / deepseek-v4.1-flash charges $0.10/call + 10x official token price; gemini-4-hydrogen (4h) charges $1.00/call + official API token cost; other Gemini 4 models charge $3.00/call + official API token cost.'}
          </p>
        </div>
      ) : (
        <p className='text-sm text-[#536471] dark:text-[#71767B]'>
          {isZh ? '暂时无法读取 AI 额度信息' : 'Unable to load AI quota'}
        </p>
      )}
    </section>
  );
}
