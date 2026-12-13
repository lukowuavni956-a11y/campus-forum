// src/components/aside/aside.tsx
import { useEffect, useState } from 'react';
import { SearchBar } from './search-bar';
import { AsideFooter } from './aside-footer';
import type { ReactNode } from 'react';

type AsideProps = {
  children?: ReactNode;
};

export function Aside({ children }: AsideProps): JSX.Element | null {
  // 移动端视口（< 1024px）下右侧栏不可见，跳过挂载以避免首屏并发拉取 /api/trends 与 /api/users/suggestions 拖慢安卓启动
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', update);
      return () => mq.removeEventListener('change', update);
    }
    mq.addListener(update);
    return () => mq.removeListener(update);
  }, []);

  if (!isDesktop) return null;

  return (
    <aside className='no-scrollbar sticky top-0 hidden max-h-screen w-[350px] shrink-0 flex-col gap-4 self-start overflow-y-auto py-3 pl-6 pr-3 lg:flex xl:w-[360px] 2xl:w-[390px]'>
      <SearchBar />
      {children}
      <AsideFooter />
    </aside>
  );
}
