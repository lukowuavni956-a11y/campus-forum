// src/components/home/main-container.tsx
import cn from 'clsx';
import type { ReactNode } from 'react';

type MainContainerProps = {
  children: ReactNode;
  className?: string;
};

export function MainContainer({
  children,
  className
}: MainContainerProps): JSX.Element {
  return (
    <main
      className={cn(
        `hover-animation flex min-h-screen w-full min-w-0 flex-col
         border-x-0 border-light-border pb-32 dark:border-dark-border
         md:flex-1 md:border-x lg:max-w-[740px] 2xl:max-w-[840px]`,
        className
      )}
    >
      {children}
    </main>
  );
}
