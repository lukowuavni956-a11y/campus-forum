// src/components/layout/auth-layout.tsx
import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { useAuth } from '@lib/context/auth-context';
import type { LayoutProps } from './common-layout';

/**
 * 未登录落地页布局：
 * - 服务端 getServerSideProps 已对已登录用户直接 302 至 /home；
 * - SSR 与首帧直接输出完整登录页内容与正确 SEO 标题，不再用空白 <Placeholder /> 劫持爬虫抓取；
 * - 若客户端后续完成登录态恢复，自动平滑跳转至 /home。
 */
export function AuthLayout({ children }: LayoutProps): JSX.Element {
  const { user, loading } = useAuth();
  const { replace } = useRouter();

  useEffect(() => {
    if (!loading && user) {
      void replace('/home');
    }
  }, [user, loading, replace]);

  return <>{children}</>;
}
