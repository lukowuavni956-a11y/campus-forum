// src/pages/clubs/[slug]/manage.tsx
import { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import cn from 'clsx';
import { MainLayout } from '@components/layout/main-layout';
import { SEO } from '@components/common/seo';
import { AuthModal } from '@components/modal/auth-modal';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { clubsApiFetch, ClubClientError } from '@lib/clubs/client';
import {
  ClubSquircleAvatar,
  ClubCustomBadge,
  ClubRolePill
} from '@components/clubs/club-identity';
import { ClubManageSkeleton } from '@components/clubs/club-skeletons';
import {
  ManageOverviewPanel,
  type ManageModuleKey
} from '@components/clubs/manage-overview-panel';
import { ManageMembersPanel } from '@components/clubs/manage-members-panel';
import { ManageProfilePanel } from '@components/clubs/manage-profile-panel';
import { ManageContentPanel } from '@components/clubs/manage-content-panel';
import { ManageOperationsPanel } from '@components/clubs/manage-operations-panel';
import {
  ClubIconArrowLeft,
  ClubIconSliders,
  ClubIconUsers,
  ClubIconSettings,
  ClubIconPhoto,
  ClubIconCalendar,
  ClubIconQuestion,
  ClubIconBell,
  ClubIconLock
} from '@components/clubs/icons';
import type { ReactElement, ReactNode } from 'react';
import type { ClubManagementDashboardDTO } from '@lib/clubs/types';

export default function ClubManageWorkbenchPage(): JSX.Element {
  const router = useRouter();
  const slugParam = typeof router.query.slug === 'string' ? router.query.slug : '';
  const tabQuery = typeof router.query.tab === 'string' ? router.query.tab : '';
  const { user, loading: authLoading, isAdmin } = useAuth();
  const { isZh } = useI18n();

  const [dashboard, setDashboard] = useState<ClubManagementDashboardDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorState, setErrorState] = useState<{ status: number; message: string } | null>(null);
  const [activeModule, setActiveModule] = useState<ManageModuleKey>('overview');
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const mobileTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const userId = user?.id ?? null;

  const loadDashboard = useCallback(
    async (silent = false) => {
      if (!slugParam) return;
      if (!userId) {
        setLoading(false);
        return;
      }
      if (!silent) {
        setLoading(true);
      }
      setErrorState(null);
      try {
        const res = await clubsApiFetch<{
          success: boolean;
          dashboard: ClubManagementDashboardDTO;
        }>(`/api/clubs/${encodeURIComponent(slugParam)}/dashboard`);
        setDashboard(res.dashboard);
      } catch (err: any) {
        if (err instanceof ClubClientError) {
          setErrorState({ status: err.status, message: err.message });
        } else {
          setErrorState({
            status: 500,
            message: err?.message || (isZh ? '加载工作台失败' : 'Failed to load workbench')
          });
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [slugParam, userId, isZh]
  );

  const refreshDashboardSilently = useCallback(async () => {
    await loadDashboard(true);
  }, [loadDashboard]);

  useEffect(() => {
    if (authLoading) return;
    void loadDashboard();
  }, [authLoading, loadDashboard]);

  const viewerRole = dashboard?.club.viewerRole || 'NONE';
  const canManageCore =
    Boolean(isAdmin) || viewerRole === 'LEADER' || viewerRole === 'VICE_LEADER';
  const canTransferLeadership = Boolean(isAdmin) || viewerRole === 'LEADER';

  // 支持 URL ?tab= 直达对应模块
  useEffect(() => {
    if (!tabQuery) return;
    const allowed: ManageModuleKey[] = [
      'overview',
      'members',
      'profile',
      'content',
      'events',
      'qa',
      'announcements'
    ];
    if (allowed.includes(tabQuery as ManageModuleKey)) {
      if ((tabQuery === 'members' || tabQuery === 'profile') && dashboard && !canManageCore) {
        setActiveModule('overview');
      } else {
        setActiveModule(tabQuery as ManageModuleKey);
      }
    }
  }, [tabQuery, dashboard, canManageCore]);

  useEffect(() => {
    const btn = mobileTabRefs.current[activeModule];
    if (btn && typeof btn.scrollIntoView === 'function') {
      try {
        btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } catch {
        // 兼容旧版参数签名
      }
    }
  }, [activeModule]);

  const allModuleItems: Array<{
    key: ManageModuleKey;
    label: string;
    badge?: number;
    icon: JSX.Element;
    visible: boolean;
  }> = [
    {
      key: 'overview',
      label: isZh ? '数据与口令' : 'Overview & Code',
      icon: <ClubIconSliders className='h-4 w-4 shrink-0' />,
      visible: true
    },
    {
      key: 'members',
      label: isZh ? '成员与审批' : 'Members & CRM',
      badge: dashboard?.stats.pendingApplicantCount || 0,
      icon: <ClubIconUsers className='h-4 w-4 shrink-0' />,
      visible: canManageCore
    },
    {
      key: 'profile',
      label: isZh ? '门户资料' : 'Club Profile',
      icon: <ClubIconSettings className='h-4 w-4 shrink-0' />,
      visible: canManageCore
    },
    {
      key: 'content',
      label: isZh ? '画廊与动态' : 'Albums & Posts',
      icon: <ClubIconPhoto className='h-4 w-4 shrink-0' />,
      visible: true
    },
    {
      key: 'events',
      label: isZh ? '活动与核销' : 'Events & Roster',
      icon: <ClubIconCalendar className='h-4 w-4 shrink-0' />,
      visible: true
    },
    {
      key: 'qa',
      label: isZh ? '问答信箱' : 'Q&A Desk',
      badge: dashboard?.stats.pendingQuestionCount || 0,
      icon: <ClubIconQuestion className='h-4 w-4 shrink-0' />,
      visible: true
    },
    {
      key: 'announcements',
      label: canTransferLeadership
        ? isZh
          ? '通知与换届'
          : 'Notices & Handover'
        : isZh
        ? '通知与回执'
        : 'Notices & Receipts',
      icon: <ClubIconBell className='h-4 w-4 shrink-0' />,
      visible: true
    }
  ];
  const moduleItems = allModuleItems.filter((m) => m.visible);

  return (
    <main className='mx-auto min-h-screen w-full min-w-0 max-w-[1160px] border-x border-zinc-200/70 bg-zinc-50/40 pb-24 dark:border-zinc-800/80 dark:bg-[#09090B] md:pb-28'>
      <SEO
        title={
          dashboard
            ? `${dashboard.club.name} · ${isZh ? '社团管理工作台' : 'Club Workbench'}`
            : isZh
            ? '社团管理工作台'
            : 'Club Workbench'
        }
      />

      {/* 顶部磨砂工作台导航条 */}
      <header className='sticky top-0 z-20 border-b border-zinc-200/80 bg-white/85 backdrop-blur-md dark:border-zinc-800/90 dark:bg-[#09090B]/85'>
        <div className='flex items-center justify-between gap-3 px-4 py-3 sm:px-6'>
          <div className='flex min-w-0 items-center gap-3'>
            <Link href={slugParam ? `/clubs/${slugParam}` : '/clubs'}>
              <a
                aria-label={isZh ? '返回社团主页' : 'Back to club'}
                className='inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-zinc-700 transition hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-900'
              >
                <ClubIconArrowLeft className='h-4 w-4' />
              </a>
            </Link>

            {dashboard ? (
              <div className='flex min-w-0 items-center gap-2.5'>
                <ClubSquircleAvatar
                  name={dashboard.club.name}
                  src={dashboard.club.avatarUrl}
                  size={34}
                />
                <div className='min-w-0'>
                  <div className='flex items-center gap-1.5'>
                    <h1 className='truncate text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                      {dashboard.club.name}
                    </h1>
                    <ClubCustomBadge
                      customBadgeUrl={dashboard.club.customBadgeUrl}
                      badgeColor={dashboard.club.badgeColor}
                      clubName={dashboard.club.name}
                      size={15}
                    />
                  </div>
                  <p className='text-[11px] text-zinc-500 dark:text-zinc-400'>
                    {isZh ? '社团管理工作台' : 'Club Management Workbench'}
                  </p>
                </div>
              </div>
            ) : (
              <h1 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                {isZh ? '社团管理工作台' : 'Club Management Workbench'}
              </h1>
            )}
          </div>

          <div className='flex shrink-0 items-center gap-2'>
            {dashboard && (
              <ClubRolePill
                role={isAdmin && viewerRole === 'NONE' ? 'LEADER' : viewerRole}
                titleLabel={isAdmin && viewerRole === 'NONE' ? (isZh ? '系统超管' : 'Admin') : null}
                isZh={isZh}
              />
            )}
            {slugParam && (
              <Link href={`/clubs/${slugParam}`}>
                <a className='hidden h-8 items-center rounded-full border border-zinc-200 bg-white px-3.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 sm:inline-flex'>
                  {isZh ? '查看门户主页' : 'View Profile'}
                </a>
              </Link>
            )}
          </div>
        </div>

        {/* 移动端单行横向滚动模块栏（非折行 + 底部实体下划线指示） */}
        {dashboard && !loading && !errorState && (
          <div
            role='tablist'
            aria-label={isZh ? '社团管理功能模块' : 'Management modules'}
            className='no-scrollbar flex overflow-x-auto border-t border-zinc-200/70 bg-white px-2 dark:border-zinc-800/80 dark:bg-[#09090B] lg:hidden'
          >
            {moduleItems.map((item) => {
              const selected = activeModule === item.key;
              return (
                <button
                  key={item.key}
                  ref={(el) => {
                    mobileTabRefs.current[item.key] = el;
                  }}
                  type='button'
                  role='tab'
                  aria-selected={selected}
                  onClick={() => setActiveModule(item.key)}
                  className={cn(
                    'relative flex flex-none items-center gap-1.5 whitespace-nowrap px-3.5 py-2.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-zinc-900 dark:focus-visible:ring-zinc-200',
                    selected
                      ? 'text-zinc-900 after:absolute after:inset-x-3 after:bottom-0 after:border-b-2 after:border-zinc-900 dark:text-zinc-100 dark:after:border-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
                  )}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {Boolean(item.badge && item.badge > 0) && (
                    <span className='rounded-full bg-zinc-900 px-1.5 py-0.5 tabular-nums text-[10px] font-medium leading-none text-white dark:bg-zinc-100 dark:text-zinc-900'>
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </header>

      {/* 主工作区 */}
      {authLoading || loading ? (
        <ClubManageSkeleton />
      ) : !user ? (
        <div className='mx-auto max-w-md px-4 py-16 text-center'>
          <div className='mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-zinc-200 bg-white text-zinc-700 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-200'>
            <ClubIconLock className='h-5 w-5' />
          </div>
          <h2 className='mt-4 text-[16px] font-semibold text-zinc-900 dark:text-zinc-100'>
            {isZh ? '请先登录社团干部账号' : 'Sign in to access Club Workbench'}
          </h2>
          <p className='mt-1.5 text-[13px] text-zinc-500 dark:text-zinc-400'>
            {isZh
              ? '社团管理工作台仅面向本社团长、副社长、骨干干事及系统管理员开放。'
              : 'Only Club Presidents, Vice Presidents, Officers, and Admins can access this workbench.'}
          </p>
          <div className='mt-5 flex items-center justify-center gap-2.5'>
            <button
              type='button'
              onClick={() => setAuthModalOpen(true)}
              className='rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900'
            >
              {isZh ? '立即登录' : 'Sign in'}
            </button>
            <Link href={slugParam ? `/clubs/${slugParam}` : '/clubs'}>
              <a className='rounded-full border border-zinc-200 bg-white px-4 py-2 text-[13px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-300'>
                {isZh ? '返回社团页' : 'Back'}
              </a>
            </Link>
          </div>
        </div>
      ) : errorState || !dashboard ? (
        <div className='mx-auto max-w-md px-4 py-16 text-center'>
          <div className='mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-zinc-200 bg-white text-zinc-700 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-200'>
            <ClubIconLock className='h-5 w-5' />
          </div>
          <h2 className='mt-4 text-[16px] font-semibold text-zinc-900 dark:text-zinc-100'>
            {errorState?.status === 403
              ? isZh
                ? '暂无该社团管理工作台权限'
                : 'Access Restricted'
              : isZh
              ? '无法打开社团管理台'
              : 'Unable to open workbench'}
          </h2>
          <p className='mt-1.5 text-[13px] leading-relaxed text-zinc-500 dark:text-zinc-400'>
            {errorState?.message ||
              (isZh
                ? '仅本社团长、副社长、骨干干事或全站管理员可进入工作台。'
                : 'Requires Officer, Vice President, or President role in this club.')}
          </p>
          <div className='mt-5 flex justify-center'>
            <Link href={slugParam ? `/clubs/${slugParam}` : '/clubs'}>
              <a className='rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900'>
                {isZh ? '返回社团门户主页' : 'Back to Club Profile'}
              </a>
            </Link>
          </div>
        </div>
      ) : (
        <div className='px-4 py-5 sm:px-6 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-6'>
          {/* 桌面端左侧垂直功能导轨 */}
          <aside className='hidden lg:block'>
            <nav
              aria-label={isZh ? '社团管理模块导航' : 'Workbench navigation'}
              className='sticky top-20 space-y-1 rounded-2xl border border-zinc-200/80 bg-white p-2 dark:border-zinc-800/90 dark:bg-[#121215]'
            >
              {moduleItems.map((item) => {
                const selected = activeModule === item.key;
                return (
                  <button
                    key={item.key}
                    type='button'
                    onClick={() => setActiveModule(item.key)}
                    aria-current={selected ? 'page' : undefined}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-xl border-l-2 px-3 py-2.5 text-left text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:focus-visible:ring-zinc-200',
                      selected
                        ? 'border-zinc-900 bg-zinc-100/90 text-zinc-900 dark:border-zinc-100 dark:bg-zinc-800/90 dark:text-zinc-100'
                        : 'border-transparent text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-200'
                    )}
                  >
                    <span className='flex items-center gap-2.5'>
                      {item.icon}
                      <span>{item.label}</span>
                    </span>
                    {Boolean(item.badge && item.badge > 0) && (
                      <span className='rounded-full bg-zinc-900 px-1.5 py-0.5 tabular-nums text-[10px] font-medium leading-none text-white dark:bg-zinc-100 dark:text-zinc-900'>
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </aside>

          {/* 右侧主面板内容 */}
          <div className='min-w-0'>
            {activeModule === 'overview' && (
              <ManageOverviewPanel
                dashboard={dashboard}
                isZh={isZh}
                canManageCore={canManageCore}
                onRefresh={refreshDashboardSilently}
                onJumpModule={(mod) => setActiveModule(mod)}
              />
            )}

            {activeModule === 'members' && canManageCore && (
              <ManageMembersPanel
                clubSlug={dashboard.club.slug}
                viewerRole={viewerRole}
                isSysAdmin={Boolean(isAdmin)}
                isZh={isZh}
                onDataMutated={refreshDashboardSilently}
              />
            )}

            {activeModule === 'profile' && canManageCore && (
              <ManageProfilePanel
                club={dashboard.club}
                isZh={isZh}
                onSaved={refreshDashboardSilently}
              />
            )}

            {activeModule === 'content' && (
              <ManageContentPanel
                clubSlug={dashboard.club.slug}
                isZh={isZh}
                onDataMutated={refreshDashboardSilently}
              />
            )}

            {(activeModule === 'events' ||
              activeModule === 'qa' ||
              activeModule === 'announcements') && (
              <ManageOperationsPanel
                mode={activeModule}
                club={dashboard.club}
                canManageCore={canManageCore}
                canTransferLeadership={canTransferLeadership}
                isZh={isZh}
                onDataMutated={refreshDashboardSilently}
              />
            )}
          </div>
        </div>
      )}

      <AuthModal
        open={authModalOpen}
        initialView='login'
        closeModal={() => setAuthModalOpen(false)}
      />
    </main>
  );
}

ClubManageWorkbenchPage.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>{page}</MainLayout>
);
