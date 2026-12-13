// src/components/modal/display-modal.tsx
import cn from 'clsx';
import { UserAvatar } from '@components/user/user-avatar';
import { UserName } from '@components/user/user-name';
import { InputThemeRadio } from '@components/input/input-theme-radio';
import { Button } from '@components/ui/button';
import { InputAccentRadio } from '@components/input/input-accent-radio';
import { HeroIcon } from '@components/ui/hero-icon';
import { useI18n } from '@lib/i18n';
import type { Theme, Accent } from '@lib/types/theme';

type DisplayModalProps = {
  closeModal: () => void;
};

const themes: Readonly<[Theme, string][]> = [
  ['light', 'Default'],
  ['dark', 'Lights out'],
  ['system', 'System']
];

const accentsColor: Readonly<Accent[]> = [
  'blue',
  'yellow',
  'pink',
  'purple',
  'orange',
  'green'
];

export function DisplayModal({ closeModal }: DisplayModalProps): JSX.Element {
  const { locale, setLocale, t } = useI18n();

  return (
    <div className='flex flex-col items-center gap-6'>
      <div className='flex flex-col gap-3 text-center'>
        <h2 className='text-2xl font-bold'>{t('display.customize_view')}</h2>
        <p className='text-light-secondary dark:text-dark-secondary'>
          {t('display.view_desc')}
        </p>
      </div>

      <article
        className='hover-animation mx-8 rounded-2xl border 
                   border-light-border px-4 py-3 dark:border-dark-border w-full max-w-md'
      >
        <div className='grid grid-cols-[auto,1fr] gap-3'>
          <UserAvatar src='/assets/twitter-avatar.jpg' alt='JW' />
          <div>
            <div className='flex gap-1'>
              <UserName verified name='JW' />
              <p className='text-light-secondary dark:text-dark-secondary'>
                @jw
              </p>
              <div className='flex gap-1 text-light-secondary dark:text-dark-secondary'>
                <i>·</i>
                <p>1m</p>
              </div>
            </div>
            <p className='whitespace-pre-line break-words text-sm'>
              At the heart of JW are modern campus discussions, E2EE chats, and privacy-preserving anonymous posts.
            </p>
          </div>
        </div>
      </article>

      {/* 语言切换配置 */}
      <div className='flex w-full flex-col gap-1'>
        <p className='text-sm font-bold text-light-secondary dark:text-dark-secondary'>
          {t('display.language')}
        </p>
        <div className='hover-animation grid grid-cols-2 gap-3 rounded-2xl bg-main-sidebar-background px-4 py-3'>
          <button
            type='button'
            onClick={() => setLocale('en')}
            className={cn(
              'flex items-center justify-between p-3 rounded-xl border text-sm font-bold transition',
              locale === 'en'
                ? 'border-main-accent text-main-accent bg-main-accent/10'
                : 'border-transparent text-light-secondary dark:text-dark-secondary hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
            )}
          >
            {t('display.english')}
            {locale === 'en' && <HeroIcon iconName='CheckIcon' className='h-4 w-4' />}
          </button>
          <button
            type='button'
            onClick={() => setLocale('zh')}
            className={cn(
              'flex items-center justify-between p-3 rounded-xl border text-sm font-bold transition',
              locale === 'zh'
                ? 'border-main-accent text-main-accent bg-main-accent/10'
                : 'border-transparent text-light-secondary dark:text-dark-secondary hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
            )}
          >
            {t('display.chinese')}
            {locale === 'zh' && <HeroIcon iconName='CheckIcon' className='h-4 w-4' />}
          </button>
        </div>
      </div>

      {/* 强调色配置 */}
      <div className='flex w-full flex-col gap-1'>
        <p className='text-sm font-bold text-light-secondary dark:text-dark-secondary'>
          {t('display.color')}
        </p>
        <div
          className='hover-animation grid grid-cols-3 grid-rows-2 justify-items-center gap-3 
                     rounded-2xl bg-main-sidebar-background py-3 xs:grid-cols-6 xs:grid-rows-none'
        >
          {accentsColor.map((accentColor) => (
            <InputAccentRadio type={accentColor} key={accentColor} />
          ))}
        </div>
      </div>

      {/* 背景深浅主题配置 */}
      <div className='flex w-full flex-col gap-1'>
        <p className='text-sm font-bold text-light-secondary dark:text-dark-secondary'>
          {t('display.background')}
        </p>
        <div
          className='hover-animation grid grid-rows-3 gap-3 rounded-2xl bg-main-sidebar-background
                     px-4 py-3 xs:grid-cols-3 xs:grid-rows-none'
        >
          {themes.map(([themeType, label]) => (
            <InputThemeRadio type={themeType} label={label} key={themeType} />
          ))}
        </div>
      </div>

      <Button
        className='bg-main-accent px-6 py-2 font-bold rounded-full
                   text-white hover:bg-main-accent/90 active:bg-main-accent/75'
        onClick={closeModal}
      >
        {t('common.done')}
      </Button>
    </div>
  );
}
