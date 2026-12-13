// src/components/sidebar/language-switcher.tsx
import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import cn from 'clsx';
import { useI18n } from '@lib/i18n';
import { useTheme } from '@lib/context/theme-context';
import { HeroIcon } from '@components/ui/hero-icon';

export function LanguageSwitcher({ compactMode }: { compactMode?: boolean }): JSX.Element {
  const { locale, setLocale, isZh } = useI18n();
  const { resolvedTheme, toggleTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const showCompact = compactMode === true;
  const showFull = compactMode === false;
  // SSR 与首帧水合保持一致，挂载后再读取客户端真实 resolvedTheme，避免 Hydration Mismatch
  const isLight = mounted ? resolvedTheme !== 'dark' : true;

  return (
    <div className='flex w-full shrink-0 items-center justify-center'>
      {/* 紧凑模式：圆钮切换 */}
      <div
        className={cn(
          'flex-col items-center space-y-1.5',
          compactMode === undefined ? 'flex xl:hidden' : showCompact ? 'flex' : 'hidden'
        )}
      >
        <button
          type='button'
          onClick={toggleTheme}
          title={isZh ? '切换日间/夜间模式' : 'Toggle Light/Dark theme'}
          className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-light-border bg-main-sidebar-background text-light-primary transition hover:bg-light-primary/10 dark:border-dark-border dark:text-dark-primary dark:hover:bg-dark-primary/10'
        >
          <HeroIcon
            iconName={isLight ? 'SunIcon' : 'MoonIcon'}
            className='h-4 w-4'
          />
        </button>
        <button
          type='button'
          onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}
          title={locale === 'zh' ? 'Switch to English' : '切换为中文'}
          className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-light-border bg-main-sidebar-background text-xs font-extrabold text-light-primary transition hover:bg-light-primary/10 dark:border-dark-border dark:text-dark-primary dark:hover:bg-dark-primary/10'
        >
          {locale === 'zh' ? '中' : 'EN'}
        </button>
      </div>

      {/* 展开模式：全宽日夜外观 + 双语胶囊工具栏 */}
      <div
        className={cn(
          'w-full shrink-0 items-center justify-between rounded-2xl border border-light-border bg-main-sidebar-background px-3 py-1.5 dark:border-dark-border',
          compactMode === undefined ? 'hidden xl:flex' : showFull ? 'flex' : 'hidden'
        )}
      >
        <button
          type='button'
          onClick={toggleTheme}
          title={isZh ? '点击切换日间/夜间模式' : 'Click to toggle Light/Dark theme'}
          className='flex items-center rounded-xl px-2 py-1 text-xs font-bold text-light-secondary transition hover:bg-light-primary/[0.06] hover:text-light-primary dark:text-dark-secondary dark:hover:bg-dark-primary/10 dark:hover:text-dark-primary'
        >
          <HeroIcon
            iconName={isLight ? 'SunIcon' : 'MoonIcon'}
            className='mr-2 h-4 w-4 shrink-0 text-light-primary dark:text-dark-primary'
          />
          <span>
            {isLight
              ? isZh
                ? '日间模式'
                : 'Light'
              : isZh
              ? '夜间模式'
              : 'Dark'}
          </span>
        </button>

        <div className='relative flex items-center rounded-full border border-light-border bg-main-background p-0.5 dark:border-dark-border'>
          <button
            type='button'
            onClick={() => setLocale('en')}
            className={cn(
              'relative z-10 rounded-full px-2.5 py-1 text-xs font-bold outline-none transition-colors duration-200',
              locale === 'en'
                ? 'text-white dark:text-black'
                : 'text-light-secondary hover:text-light-primary dark:text-dark-secondary dark:hover:text-dark-primary'
            )}
          >
            {locale === 'en' && (
              <motion.div
                layoutId='activeLocalePill'
                className='absolute top-0 right-0 bottom-0 left-0 -z-10 rounded-full bg-light-primary shadow-sm dark:bg-white'
                transition={{ type: 'spring', stiffness: 500, damping: 35 }}
              />
            )}
            EN
          </button>

          <button
            type='button'
            onClick={() => setLocale('zh')}
            className={cn(
              'relative z-10 rounded-full px-2.5 py-1 text-xs font-bold outline-none transition-colors duration-200',
              locale === 'zh'
                ? 'text-white dark:text-black'
                : 'text-light-secondary hover:text-light-primary dark:text-dark-secondary dark:hover:text-dark-primary'
            )}
          >
            {locale === 'zh' && (
              <motion.div
                layoutId='activeLocalePill'
                className='absolute top-0 right-0 bottom-0 left-0 -z-10 rounded-full bg-light-primary shadow-sm dark:bg-white'
                transition={{ type: 'spring', stiffness: 500, damping: 35 }}
              />
            )}
            中文
          </button>
        </div>
      </div>
    </div>
  );
}
