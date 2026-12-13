// src/components/admin/admin-dashboard.tsx
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import { motion } from 'framer-motion';
import { HeroIcon } from '@components/ui/hero-icon';
import { AdminStatsGrid } from './admin-stats-grid';
import { AdminUsersTable } from './admin-users-table';
import { AdminPostsTable } from './admin-posts-table';
import { AdminIpBanPanel } from './admin-ip-ban-panel';
import { AdminReportsPanel } from './admin-reports-panel';
import { AdminSubAuditPanel } from './admin-sub-audit-panel';
import { AdminAiModelPanel } from './admin-ai-model-panel';
import { AdminStreakPanel } from './admin-streak-panel';
import { AdminSiteModeBanner } from './admin-site-mode-banner';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import type { AdminStatsData } from './admin-stats-grid';

export function AdminDashboard(): JSX.Element {
  const router = useRouter();
  const { user, isAdmin, isSubAdmin } = useAuth();
  const { t, isZh } = useI18n();

  const [activeTab, setActiveTab] = useState<
    'users' | 'posts' | 'sub_audit' | 'reports' | 'ips' | 'ai_models' | 'streak'
  >(isAdmin ? 'users' : 'posts');

  useEffect(() => {
    if (!isAdmin && isSubAdmin) {
      setActiveTab('posts');
      return;
    }
    const qTab = router.query.tab;
    if (
      qTab === 'reports' ||
      qTab === 'posts' ||
      qTab === 'ips' ||
      qTab === 'users' ||
      qTab === 'sub_audit' ||
      qTab === 'ai_models' ||
      qTab === 'streak'
    ) {
      setActiveTab(qTab);
    }
  }, [router.query.tab, isAdmin, isSubAdmin]);
  const [presetUserQuery, setPresetUserQuery] = useState<string>('');
  const [stats, setStats] = useState<AdminStatsData | null>(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const tabBarRef = useRef<HTMLDivElement | null>(null);

  // 窄屏下标签栏可横向滑动：切换后自动把当前标签滚入可视区，并同步 aria-selected
  useEffect(() => {
    const bar = tabBarRef.current;
    if (!bar) return;
    const order = ['users', 'posts', 'sub_audit', 'reports', 'ips', 'ai_models', 'streak'];
    const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>(':scope > button'));
    buttons.forEach((btn, idx) => {
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(order[idx] === activeTab));
    });
    const activeBtn = buttons[order.indexOf(activeTab)];
    if (!activeBtn) return;
    const raf = requestAnimationFrame(() => {
      if (bar.scrollWidth <= bar.clientWidth) return;
      const barRect = bar.getBoundingClientRect();
      const btnRect = activeBtn.getBoundingClientRect();
      const target =
        bar.scrollLeft + (btnRect.left - barRect.left) - (bar.clientWidth - btnRect.width) / 2;
      const maxLeft = bar.scrollWidth - bar.clientWidth;
      bar.scrollTo({ left: Math.min(maxLeft, Math.max(0, target)), behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(raf);
  }, [activeTab, loadingStats]);

  const fetchStats = useCallback(async (silent = false) => {
    if (!isAdmin) {
      setLoadingStats(false);
      setRefreshing(false);
      return;
    }
    if (!silent) setLoadingStats(true);
    try {
      const res = await fetch('/api/admin/stats', {
        headers: { Accept: 'application/json' },
        credentials: 'include'
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setStats(data.stats);
      }
    } catch {
      // 静默处理
    } finally {
      setLoadingStats(false);
      setRefreshing(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) {
      setLoadingStats(false);
      return;
    }
    void fetchStats(false);
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void fetchStats(true);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [fetchStats, isAdmin]);

  const handleManualRefresh = () => {
    setRefreshing(true);
    void fetchStats(true);
  };

  if (!isAdmin && isSubAdmin) {
    return (
      <div className='flex flex-col w-full min-h-screen'>
        <header className='sticky top-0 z-20 h-[56px] backdrop-blur-md bg-white/85 dark:bg-black/85 border-b border-light-border dark:border-dark-border px-4 flex items-center justify-between'>
          <div className='flex items-center gap-2.5'>
            <HeroIcon iconName='ShieldCheckIcon' className='h-6 w-6 text-indigo-500' />
            <div>
              <h1 className='text-lg font-bold leading-5 text-light-primary dark:text-dark-primary'>
                {isZh ? '子管理员控制台' : 'Sub-Admin Console'}
              </h1>
              <p className='text-[11px] text-light-secondary dark:text-dark-secondary hidden xs:block'>
                {isZh
                  ? '已授权能力：设为仅自己可见（防作者调回） · 设置推流权重 · 禁言违规作者'
                  : 'Authorized: Lock Self-Only · Traffic Weight · Mute Author'}
              </p>
            </div>
          </div>

          <div className='flex items-center gap-2'>
            <span className='rounded-full bg-indigo-500/15 px-2.5 py-1 text-xs font-extrabold text-indigo-600 dark:text-indigo-400'>
              {isZh ? '🛡️ 子管理员' : 'Sub-Admin'}
            </span>
            <div className='hidden sm:flex items-center gap-1.5 px-3 py-1 rounded-full bg-main-sidebar-background border border-light-border dark:border-dark-border text-xs font-mono font-bold'>
              <span className='w-2 h-2 rounded-full bg-accent-green inline-block animate-pulse' />
              <span>@{user?.account || user?.username}</span>
            </div>
          </div>
        </header>

        <div className='flex-1'>
          <AdminPostsTable subAdminMode />
        </div>
      </div>
    );
  }

  return (
    <div className='flex flex-col w-full min-h-screen'>
      {/* 53px 顶部 Sticky Blurred Header */}
      <header className='sticky top-0 z-20 h-[53px] backdrop-blur-md bg-white/80 dark:bg-black/80 border-b border-light-border dark:border-dark-border px-4 flex items-center justify-between'>
        <div className='flex items-center gap-2.5'>
          <HeroIcon iconName='ShieldCheckIcon' className='h-6 w-6 text-main-accent' />
          <div>
            <h1 className='text-lg font-bold leading-5 text-light-primary dark:text-dark-primary'>
              {t('admin.dashboard')}
            </h1>
            <p className='text-[11px] text-light-secondary dark:text-dark-secondary hidden xs:block'>
              {t('admin.dashboard_desc')}
            </p>
          </div>
        </div>

        <div className='flex items-center gap-3'>
          <button
            type='button'
            onClick={handleManualRefresh}
            className='p-1.5 rounded-full hover:bg-light-primary/10 dark:hover:bg-dark-primary/10 transition text-light-secondary dark:text-dark-secondary'
            title={t('admin.refresh')}
          >
            <motion.div animate={refreshing ? { rotate: 360 } : { rotate: 0 }} transition={{ duration: 0.6 }}>
              <HeroIcon iconName='ArrowPathIcon' className='h-5 w-5' />
            </motion.div>
          </button>
          <div className='hidden sm:flex items-center gap-1.5 px-3 py-1 rounded-full bg-main-sidebar-background border border-light-border dark:border-dark-border text-xs font-mono font-bold'>
            <span className='w-2 h-2 rounded-full bg-accent-green inline-block animate-pulse' />
            <span>@{user?.account || 'admin'}</span>
          </div>
        </div>
      </header>

      {/* 域名过审防护模式 / 原版开放模式 一键热切换面板 */}
      <AdminSiteModeBanner />

      {/* 核心指标统计看板 */}
      <AdminStatsGrid stats={stats} loading={loadingStats} />

      {/* 三 Tab 切换栏 */}
      <div ref={tabBarRef} role='tablist' className='flex overflow-x-auto overscroll-x-contain border-b border-light-border dark:border-dark-border bg-main-background [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'>
        <button
          type='button'
          onClick={() => setActiveTab('users')}
          className='relative flex shrink-0 sm:flex-1 items-center justify-center whitespace-nowrap px-4 py-3 font-bold transition outline-none hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
        >
          <span
            className={`text-sm ${
              activeTab === 'users'
                ? 'text-light-primary dark:text-dark-primary font-bold'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          >
            {t('admin.tab_users')}
          </span>
          {activeTab === 'users' && (
            <motion.div
              layoutId='activeAdminTab'
              className='absolute bottom-0 left-0 right-0 h-1 bg-main-accent rounded-full'
              transition={{ type: 'spring', stiffness: 500, damping: 35 }}
            />
          )}
        </button>

        <button
          type='button'
          onClick={() => setActiveTab('posts')}
          className='relative flex shrink-0 sm:flex-1 items-center justify-center whitespace-nowrap px-4 py-3 font-bold transition outline-none hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
        >
          <span
            className={`text-sm ${
              activeTab === 'posts'
                ? 'text-light-primary dark:text-dark-primary font-bold'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          >
            {t('admin.tab_posts')}
          </span>
          {activeTab === 'posts' && (
            <motion.div
              layoutId='activeAdminTab'
              className='absolute bottom-0 left-0 right-0 h-1 bg-main-accent rounded-full'
              transition={{ type: 'spring', stiffness: 500, damping: 35 }}
            />
          )}
        </button>

        <button
          type='button'
          onClick={() => setActiveTab('sub_audit')}
          className='relative flex shrink-0 sm:flex-1 items-center justify-center gap-1.5 whitespace-nowrap px-4 py-3 font-bold transition outline-none hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
        >
          <HeroIcon
            iconName='ShieldCheckIcon'
            className={`h-4 w-4 ${
              activeTab === 'sub_audit'
                ? 'text-indigo-500'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          />
          <span
            className={`text-sm ${
              activeTab === 'sub_audit'
                ? 'text-light-primary dark:text-dark-primary font-bold'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          >
            {isZh ? '子管理推送' : 'Sub-Admin Logs'}
          </span>
          {(stats?.subAdminActions24hCount || 0) > 0 ? (
            <span className='rounded-full bg-indigo-600 px-1.5 py-0.5 text-[10px] font-mono font-bold text-white leading-none'>
              {stats?.subAdminActions24hCount}
            </span>
          ) : (stats?.subAdminActionsTotalCount || 0) > 0 ? (
            <span className='rounded-full bg-light-border dark:bg-dark-border px-1.5 py-0.5 text-[10px] font-mono font-bold text-light-secondary dark:text-dark-secondary leading-none'>
              {stats?.subAdminActionsTotalCount}
            </span>
          ) : null}
          {activeTab === 'sub_audit' && (
            <motion.div
              layoutId='activeAdminTab'
              className='absolute bottom-0 left-0 right-0 h-1 bg-indigo-500 rounded-full'
              transition={{ type: 'spring', stiffness: 500, damping: 35 }}
            />
          )}
        </button>

        <button
          type='button'
          onClick={() => setActiveTab('reports')}
          className='relative flex shrink-0 sm:flex-1 items-center justify-center gap-1.5 whitespace-nowrap px-4 py-3 font-bold transition outline-none hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
        >
          <HeroIcon
            iconName='FlagIcon'
            className={`h-4 w-4 ${
              activeTab === 'reports'
                ? 'text-amber-500'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          />
          <span
            className={`text-sm ${
              activeTab === 'reports'
                ? 'text-light-primary dark:text-dark-primary font-bold'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          >
            {isZh ? '举报与 AI 审核' : 'AI Reports'}
          </span>
          {(stats?.pendingReportsCount || 0) > 0 ? (
            <span className='rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-mono font-bold text-white leading-none animate-pulse'>
              {stats?.pendingReportsCount}
            </span>
          ) : (stats?.totalReportsCount || 0) > 0 ? (
            <span className='rounded-full bg-light-border dark:bg-dark-border px-1.5 py-0.5 text-[10px] font-mono font-bold text-light-secondary dark:text-dark-secondary leading-none'>
              {stats?.totalReportsCount}
            </span>
          ) : null}
          {activeTab === 'reports' && (
            <motion.div
              layoutId='activeAdminTab'
              className='absolute bottom-0 left-0 right-0 h-1 bg-amber-500 rounded-full'
              transition={{ type: 'spring', stiffness: 500, damping: 35 }}
            />
          )}
        </button>

        <button
          type='button'
          onClick={() => setActiveTab('ips')}
          className='relative flex shrink-0 sm:flex-1 items-center justify-center gap-1.5 whitespace-nowrap px-4 py-3 font-bold transition outline-none hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
        >
          <HeroIcon
            iconName='ShieldExclamationIcon'
            className={`h-4 w-4 ${
              activeTab === 'ips'
                ? 'text-accent-red'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          />
          <span
            className={`text-sm ${
              activeTab === 'ips'
                ? 'text-light-primary dark:text-dark-primary font-bold'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          >
            {isZh ? 'IP 封禁与反刷屏' : 'IP Ban & Anti-Spam'}
          </span>
          {(stats?.bannedIpsCount || 0) > 0 && (
            <span className='rounded-full bg-accent-red px-1.5 py-0.5 text-[10px] font-mono font-bold text-white leading-none'>
              {stats?.bannedIpsCount}
            </span>
          )}
          {activeTab === 'ips' && (
            <motion.div
              layoutId='activeAdminTab'
              className='absolute bottom-0 left-0 right-0 h-1 bg-accent-red rounded-full'
              transition={{ type: 'spring', stiffness: 500, damping: 35 }}
            />
          )}
        </button>

        <button
          type='button'
          onClick={() => setActiveTab('ai_models')}
          className='relative flex shrink-0 sm:flex-1 items-center justify-center gap-1.5 whitespace-nowrap px-4 py-3 font-bold transition outline-none hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
        >
          <HeroIcon
            iconName='CpuChipIcon'
            className={`h-4 w-4 ${
              activeTab === 'ai_models'
                ? 'text-main-accent'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          />
          <span
            className={`text-sm ${
              activeTab === 'ai_models'
                ? 'text-light-primary dark:text-dark-primary font-bold'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          >
            {isZh ? 'AI 模型' : 'AI Models'}
          </span>
          {activeTab === 'ai_models' && (
            <motion.div
              layoutId='activeAdminTab'
              className='absolute bottom-0 left-0 right-0 h-1 bg-main-accent rounded-full'
              transition={{ type: 'spring', stiffness: 500, damping: 35 }}
            />
          )}
        </button>

        <button
          type='button'
          onClick={() => setActiveTab('streak')}
          className='relative flex shrink-0 sm:flex-1 items-center justify-center gap-1.5 whitespace-nowrap px-4 py-3 font-bold transition outline-none hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
        >
          <HeroIcon
            iconName='FireIcon'
            className={`h-4 w-4 ${
              activeTab === 'streak'
                ? 'text-orange-500'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          />
          <span
            className={`text-sm ${
              activeTab === 'streak'
                ? 'text-light-primary dark:text-dark-primary font-bold'
                : 'text-light-secondary dark:text-dark-secondary'
            }`}
          >
            {isZh ? '自动续火花' : 'Streak'}
          </span>
          {activeTab === 'streak' && (
            <motion.div
              layoutId='activeAdminTab'
              className='absolute bottom-0 left-0 right-0 h-1 bg-orange-500 rounded-full'
              transition={{ type: 'spring', stiffness: 500, damping: 35 }}
            />
          )}
        </button>
      </div>

      {/* Tab 页面主体 */}
      <div className='flex-1'>
        {activeTab === 'users' ? (
          <AdminUsersTable
            presetQuery={presetUserQuery}
            onStatsRefresh={() => void fetchStats(true)}
          />
        ) : activeTab === 'posts' ? (
          <AdminPostsTable
            onStatsRefresh={() => void fetchStats(true)}
            onInspectIpUsers={(ip) => {
              setPresetUserQuery(ip);
              setActiveTab('users');
            }}
          />
        ) : activeTab === 'sub_audit' ? (
          <AdminSubAuditPanel onStatsRefresh={() => void fetchStats(true)} />
        ) : activeTab === 'reports' ? (
          <AdminReportsPanel onStatsRefresh={() => void fetchStats(true)} />
        ) : activeTab === 'ai_models' ? (
          <AdminAiModelPanel />
        ) : activeTab === 'streak' ? (
          <AdminStreakPanel />
        ) : (
          <AdminIpBanPanel
            onStatsRefresh={() => void fetchStats(true)}
            onInspectIpUsers={(ip) => {
              setPresetUserQuery(ip);
              setActiveTab('users');
            }}
          />
        )}
      </div>
    </div>
  );
}
