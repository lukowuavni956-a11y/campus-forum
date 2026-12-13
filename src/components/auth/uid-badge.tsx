import { motion } from 'framer-motion';
import { HeroIcon } from '@components/ui/hero-icon';

interface UidBadgeProps {
  uid: string;
  handle?: string;
}

export function UidBadge({ uid, handle }: UidBadgeProps): JSX.Element {
  const displayHandle = handle ?? `@${uid}`;

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95, y: -4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      className='relative overflow-hidden rounded-xl border border-light-border dark:border-[#2F3336] bg-light-primary/5 dark:bg-white/5 p-4'
    >
      <div className='flex items-start gap-3'>
        <div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-light-primary text-white dark:bg-white dark:text-black'>
          <HeroIcon className='h-5 w-5' iconName='AcademicCapIcon' />
        </div>
        <div className='flex flex-col gap-1'>
          <div className='flex items-center gap-2'>
            <span className='text-xs font-semibold uppercase tracking-wider text-[#536471] dark:text-[#71767B]'>
              专属校园数字身份已生成
            </span>
            <span className='inline-flex items-center rounded-full bg-main-accent/15 px-2 py-0.5 text-[11px] font-bold text-main-accent'>
              已验证学号
            </span>
          </div>
          <div className='flex items-baseline gap-2'>
            <span className='text-xl font-black tracking-tight text-light-primary dark:text-dark-primary'>
              {displayHandle}
            </span>
            <span className='text-xs text-[#536471] dark:text-[#71767B]'>
              (学号/UID: {uid})
            </span>
          </div>
          <p className='text-xs text-[#536471] dark:text-[#71767B]'>
            此学号作为你在 JW 的终身唯一数字标识，可用于直接登录与端到端密信寻址。
          </p>
        </div>
      </div>
    </motion.div>
  );
}
