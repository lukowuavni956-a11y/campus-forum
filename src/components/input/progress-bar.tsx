import cn from 'clsx';
import { useI18n } from '@lib/i18n';
import { ToolTip } from '@components/ui/tooltip';
import type { CSSProperties } from 'react';

type ProgressBarProps = {
  modal?: boolean;
  inputLimit: number;
  inputLength: number;
  isCharLimitExceeded: boolean;
  isVerifiedUser?: boolean;
};

export function ProgressBar({
  modal,
  inputLimit,
  inputLength,
  isCharLimitExceeded,
  isVerifiedUser = false
}: ProgressBarProps): JSX.Element {
  const { locale } = useI18n();
  const isZh = locale === 'zh';

  const warnWindow = inputLimit >= 2000 ? 100 : 20;
  const isCloseToLimit = inputLength >= inputLimit - warnWindow;

  const clampedValue = Math.max(0, Math.min(inputLength, inputLimit));
  const progressPercent =
    inputLimit > 0 ? Math.min(100, Math.max(0, (inputLength / inputLimit) * 100)) : 0;

  const remainingCharacters = inputLimit - inputLength;
  const isHittingCharLimit = remainingCharacters <= 0;
  const exceededCount = Math.max(0, inputLength - inputLimit);

  const ringState = isHittingCharLimit
    ? 'exceeded'
    : isCloseToLimit
    ? 'warn'
    : 'normal';

  const statusText = isCharLimitExceeded
    ? isZh
      ? `已超出字数上限 ${exceededCount.toLocaleString()} 字（上限 ${inputLimit.toLocaleString()} 字）`
      : `Exceeded character limit by ${exceededCount.toLocaleString()} (max ${inputLimit.toLocaleString()})`
    : isZh
    ? isVerifiedUser
      ? `已输入 ${inputLength.toLocaleString()} 字，还可输入 ${remainingCharacters.toLocaleString()} 字（认证长文上限 ${inputLimit.toLocaleString()} 字）`
      : `还可输入 ${remainingCharacters.toLocaleString()} 字（上限 ${inputLimit.toLocaleString()} 字）`
    : `${remainingCharacters.toLocaleString()} characters remaining (max ${inputLimit.toLocaleString()})`;

  const displayCenterCount =
    remainingCharacters <= -1000
      ? '-999+'
      : String(remainingCharacters);

  return (
    <div className='xcampus-progress-ring-wrapper group cursor-default'>
      <progress
        className={cn(
          'xcampus-progress-ring',
          remainingCharacters <= -10 && 'opacity-0'
        )}
        value={clampedValue}
        max={inputLimit}
        data-state={ringState}
        aria-label={isZh ? '发帖字数进度' : 'Post character limit progress'}
        aria-valuetext={statusText}
        style={
          {
            '--xcampus-ring-val': Number(progressPercent.toFixed(2))
          } as CSSProperties
        }
      />
      <span
        aria-hidden='true'
        className={cn(
          `pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2
           scale-50 whitespace-nowrap text-[11px] font-semibold tabular-nums opacity-0`,
          {
            'scale-100 opacity-100 transition': isCloseToLimit,
            'text-accent-red font-bold': isHittingCharLimit,
            'text-light-secondary dark:text-dark-secondary': !isHittingCharLimit
          }
        )}
      >
        {displayCenterCount}
      </span>
      <ToolTip tip={statusText} modal={modal} />
    </div>
  );
}
