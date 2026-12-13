// src/components/home/main-header.tsx
import cn from 'clsx';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';
import { ToolTip } from '@components/ui/tooltip';
import { MobileSidebar } from '@components/sidebar/mobile-sidebar';
import type { ReactNode } from 'react';
import type { IconName } from '@components/ui/hero-icon';

type HomeHeaderProps = {
  tip?: string;
  title?: string;
  children?: ReactNode;
  iconName?: IconName;
  className?: string;
  disableSticky?: boolean;
  useActionButton?: boolean;
  useMobileSidebar?: boolean;
  action?: () => void;
};

export function MainHeader({
  tip,
  title,
  children,
  iconName,
  className,
  disableSticky,
  useActionButton,
  useMobileSidebar,
  action
}: HomeHeaderProps): JSX.Element {
  return (
    <header
      className={cn(
        'z-20 h-[53px] backdrop-blur-md bg-white/80 dark:bg-black/80 border-b border-light-border dark:border-dark-border px-4 flex items-center',
        !disableSticky && 'sticky top-0',
        className ?? 'justify-between'
      )}
    >
      <div className='flex items-center gap-4'>
        {useActionButton && (
          <Button
            className='dark-bg-tab group relative p-2 hover:bg-light-primary/10 active:bg-light-primary/20 
                       dark:hover:bg-dark-primary/10 dark:active:bg-dark-primary/20 rounded-full'
            onClick={action}
          >
            <HeroIcon
              className='h-5 w-5'
              iconName={iconName ?? 'ArrowLeftIcon'}
            />
            <ToolTip tip={tip ?? 'Back'} />
          </Button>
        )}
        {useMobileSidebar && (
          <div className='flex md:hidden'>
            <MobileSidebar />
          </div>
        )}
        {title && (
          <h2 className='text-xl font-bold leading-6' key={title}>
            {title}
          </h2>
        )}
      </div>
      {children}
    </header>
  );
}
