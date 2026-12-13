// src/pages/admin.tsx
import { useRouter } from 'next/router';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { MainLayout } from '@components/layout/main-layout';
import { AdminDashboardSkeleton } from '@components/ui/skeleton';
import { SEO } from '@components/common/seo';
import { AdminDashboard } from '@components/admin/admin-dashboard';
import { HeroIcon } from '@components/ui/hero-icon';
import { Button } from '@components/ui/button';
import type { ReactElement, ReactNode } from 'react';

export default function AdminPage(): JSX.Element {
  const { isAdmin, isSubAdmin, loading } = useAuth();
  const { push } = useRouter();
  const { t, isZh } = useI18n();

  if (loading) {
    return <AdminDashboardSkeleton />;
  }

  // 严格权限守卫：非管理员/子管理员友好拦截展示 403 权限拒绝界面
  if (!isAdmin && !isSubAdmin) {
    return (
      <div className='flex min-h-[70vh] w-full flex-col items-center justify-center gap-4 px-4 text-center'>
        <div className='rounded-full bg-accent-red/10 p-4 text-accent-red'>
          <HeroIcon iconName='ShieldExclamationIcon' className='h-16 w-16' />
        </div>
        <h1 className='text-2xl font-extrabold text-light-primary dark:text-dark-primary'>
          {t('admin.forbidden_title')}
        </h1>
        <p className='max-w-md text-sm text-light-secondary dark:text-dark-secondary'>
          {t('admin.forbidden_desc')}
        </p>
        <Button
          className='rounded-full bg-main-accent px-6 py-2 font-bold text-white hover:opacity-90'
          onClick={() => push('/home')}
        >
          {t('admin.return_home')}
        </Button>
      </div>
    );
  }

  return (
    <>
      <SEO title={`${isAdmin ? t('admin.dashboard') : isZh ? '子管理员控制台' : 'Sub-Admin Console'} / JW`} />
      <div className='min-h-screen w-full min-w-0 flex-1 border-x-0 border-light-border pb-24 dark:border-dark-border md:border-x'>
        <AdminDashboard />
      </div>
    </>
  );
}

AdminPage.getLayout = (page: ReactElement): ReactNode => <MainLayout>{page}</MainLayout>;
