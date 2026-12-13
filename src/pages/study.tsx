// src/pages/study.tsx
/**
 * 本地开发无 Nginx 反向代理时的回退跳转页；
 * 生产环境由 Nginx `location ^~ /study/` 反向代理到 Campus Study 服务，不会进入此页面。
 * 若生产环境偶发未命中反向代理，严禁跳转到 localhost:5173（会导致移动端/外网直接报网络连接不可用）。
 */
import { useEffect, useState } from 'react';

export default function StudyRedirectFallback(): JSX.Element {
  const [fallbackBlocked, setFallbackBlocked] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const envBase = process.env.NEXT_PUBLIC_STUDY_URL;
    const search = window.location.search || '';
    const hash = window.location.hash || '';

    if (envBase && envBase.trim().length > 0) {
      const normalizedBase = envBase.trim().endsWith('/')
        ? envBase.trim()
        : `${envBase.trim()}/`;
      window.location.replace(`${normalizedBase}${search}${hash}`);
      return;
    }

    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      window.location.replace(`http://localhost:5173/study/${search}${hash}`);
      return;
    }

    // 生产域名/IP 兜底：尝试跳往 /study/chat（带防循环保护），绝不跳往 localhost
    try {
      const guardKey = 'jw_study_fallback_ts';
      const prevTs = Number(window.sessionStorage.getItem(guardKey) || 0);
      const now = Date.now();
      if (now - prevTs > 8000) {
        window.sessionStorage.setItem(guardKey, String(now));
        window.location.replace(`/study/chat${search}${hash}`);
        return;
      }
    } catch {
      // sessionStorage 不可用时直接展示手动重试按钮
    }
    setFallbackBlocked(true);
  }, []);

  if (fallbackBlocked) {
    return (
      <div className='flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center'>
        <p className='text-base font-bold text-light-primary dark:text-dark-primary'>
          Campus Study 服务正在连接中，请稍后重试
        </p>
        <div className='flex items-center gap-3'>
          <button
            type='button'
            onClick={() => window.location.replace('/study/chat?sso=1')}
            className='rounded-full bg-main-accent px-5 py-2 text-sm font-bold text-white transition hover:brightness-95'
          >
            重试进入 Campus Study
          </button>
          <button
            type='button'
            onClick={() => window.location.replace('/home')}
            className='rounded-full border border-light-border px-5 py-2 text-sm font-bold text-light-primary transition hover:bg-light-primary/5 dark:border-dark-border dark:text-dark-primary'
          >
            返回校园论坛
          </button>
        </div>
      </div>
    );
  }

  return <div className='min-h-screen bg-main-background' aria-hidden='true' />;
}
