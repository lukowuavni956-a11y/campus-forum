// src/pages/clubs/admin.tsx
import { useState, useEffect, useCallback, useId } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { MainLayout } from '@components/layout/main-layout';
import { SEO } from '@components/common/seo';
import { AuthModal } from '@components/modal/auth-modal';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { clubsApiFetch, buildClubsQuery } from '@lib/clubs/client';
import {
  CAMPUS_DIVISIONS,
  MAX_CLUB_CATEGORY_LENGTH,
  getClubCategoryLabel,
  getCampusDivisionLabel,
  getClubStatusLabel,
  getApplicationStatusLabel,
  formatClubDateTime,
  formatClubCount
} from '@lib/clubs/i18n';
import {
  ClubSquircleAvatar,
  ClubCustomBadge,
  ClubCategoryPicker,
  normalizeClubBadgeHex
} from '@components/clubs/club-identity';
import { ClubManageSkeleton } from '@components/clubs/club-skeletons';
import { ResponsiveSheet } from '@components/clubs/responsive-sheet';
import { AlbumLightbox } from '@components/clubs/album-lightbox';
import { SingleImageUploader } from '@components/clubs/media-uploader';
import {
  ClubIconArrowLeft,
  ClubIconShieldCheck,
  ClubIconCheck,
  ClubIconX,
  ClubIconPlus,
  ClubIconSearch,
  ClubIconSliders,
  ClubIconLock,
  ClubIconSpinner
} from '@components/clubs/icons';
import type { ReactElement, ReactNode, FormEvent } from 'react';
import type {
  ClubApplicationDTO,
  ClubSummaryDTO,
  ClubAuthorBriefDTO,
  ClubCategory,
  CampusDivision,
  ClubStatus
} from '@lib/clubs/types';

type AdminTabKey = 'applications' | 'seed' | 'clubs';

type AdminClubRow = ClubSummaryDTO & {
  ownerUserId: string | null;
  owner: ClubAuthorBriefDTO | null;
};

const BADGE_SWATCHES = [
  '#1D9BF0',
  '#18181B',
  '#10B981',
  '#F59E0B',
  '#EF4444',
  '#8B5CF6',
  '#EC4899',
  '#0EA5E9'
];

function BadgeContrastPreview({
  clubName,
  badgeColor,
  customBadgeUrl,
  isZh
}: {
  clubName: string;
  badgeColor: string;
  customBadgeUrl: string | null;
  isZh: boolean;
}): JSX.Element {
  const sampleName = clubName.trim() || (isZh ? '示例社团' : 'Sample Club');
  return (
    <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
      {/* 浅色画布实时预览 (#FFFFFF) */}
      <div
        style={{ backgroundColor: '#FFFFFF', color: '#09090B', colorScheme: 'light' }}
        className='rounded-xl border border-zinc-200 p-3.5 [forced-color-adjust:none]'
      >
        <div
          style={{ color: '#71717A' }}
          className='text-[10px] font-medium uppercase tracking-wider'
        >
          {isZh ? '浅色模式预览 (#FFFFFF)' : 'Light Surface (#FFFFFF)'}
        </div>
        <div className='mt-2.5 flex items-center gap-1.5'>
          <span className='truncate text-[14px] font-semibold'>{sampleName}</span>
          <ClubCustomBadge
            customBadgeUrl={customBadgeUrl}
            badgeColor={badgeColor}
            clubName={sampleName}
            size={16}
            forceSurface='light'
          />
        </div>
        <div className='mt-2'>
          <span
            style={{
              backgroundColor: '#FAFAFA',
              borderColor: '#E4E4E7',
              color: '#3F3F46'
            }}
            className='inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium'
          >
            <ClubCustomBadge
              customBadgeUrl={customBadgeUrl}
              badgeColor={badgeColor}
              clubName={sampleName}
              size={13}
              forceSurface='light'
            />
            <span className='max-w-[110px] truncate'>{sampleName}</span>
            <span style={{ color: '#D4D4D8' }}>·</span>
            <span style={{ color: '#71717A' }}>{isZh ? '社团长' : 'President'}</span>
          </span>
        </div>
      </div>

      {/* 深色画布实时预览 (#09090B) */}
      <div
        style={{ backgroundColor: '#09090B', color: '#FAFAFA', colorScheme: 'dark' }}
        className='rounded-xl border border-zinc-800 p-3.5 [forced-color-adjust:none]'
      >
        <div
          style={{ color: '#A1A1AA' }}
          className='text-[10px] font-medium uppercase tracking-wider'
        >
          {isZh ? '深色模式预览 (#09090B)' : 'Dark Surface (#09090B)'}
        </div>
        <div className='mt-2.5 flex items-center gap-1.5'>
          <span className='truncate text-[14px] font-semibold'>{sampleName}</span>
          <ClubCustomBadge
            customBadgeUrl={customBadgeUrl}
            badgeColor={badgeColor}
            clubName={sampleName}
            size={16}
            forceSurface='dark'
          />
        </div>
        <div className='mt-2'>
          <span
            style={{
              backgroundColor: '#18181B',
              borderColor: '#27272A',
              color: '#D4D4D8'
            }}
            className='inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium'
          >
            <ClubCustomBadge
              customBadgeUrl={customBadgeUrl}
              badgeColor={badgeColor}
              clubName={sampleName}
              size={13}
              forceSurface='dark'
            />
            <span className='max-w-[110px] truncate'>{sampleName}</span>
            <span style={{ color: '#52525B' }}>·</span>
            <span style={{ color: '#A1A1AA' }}>{isZh ? '社团长' : 'President'}</span>
          </span>
        </div>
      </div>
    </div>
  );
}

export default function ClubsSystemAdminPage(): JSX.Element {
  const { user, loading: authLoading, isAdmin } = useAuth();
  const { isZh } = useI18n();

  const seedNameId = useId();
  const seedNameEnId = useId();
  const seedSlugId = useId();
  const seedDivId = useId();
  const seedScheduleId = useId();
  const seedLocationId = useId();
  const seedBioId = useId();
  const seedColorId = useId();

  const clubsSearchId = useId();
  const clubsStatusFilterId = useId();
  const clubsTableCaptionId = useId();
  const govColorId = useId();
  const govStatusId = useId();
  const govOwnerUidId = useId();

  const [activeTab, setActiveTab] = useState<AdminTabKey>('applications');
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [appFilter, setAppFilter] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL'>(
    'PENDING'
  );
  const [applications, setApplications] = useState<ClubApplicationDTO[]>([]);
  const [allClubs, setAllClubs] = useState<AdminClubRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [remarks, setRemarks] = useState<Record<number, string>>({});
  const [slugOverrides, setSlugOverrides] = useState<Record<number, string>>({});
  const [reviewBusyId, setReviewBusyId] = useState<number | null>(null);
  const [lightboxProof, setLightboxProof] = useState<{
    title: string;
    images: string[];
  } | null>(null);

  // 预建待认领社团表单状态
  const [seedName, setSeedName] = useState('');
  const [seedNameEn, setSeedNameEn] = useState('');
  const [seedSlug, setSeedSlug] = useState('');
  const [seedCategory, setSeedCategory] = useState<ClubCategory>('ACADEMIC');
  const [seedDivision, setSeedDivision] = useState<CampusDivision>('ALL');
  const [seedSchedule, setSeedSchedule] = useState('');
  const [seedLocation, setSeedLocation] = useState('');
  const [seedBio, setSeedBio] = useState('');
  const [seedAvatarUrl, setSeedAvatarUrl] = useState<string | null>(null);
  const [seedBannerUrl, setSeedBannerUrl] = useState<string | null>(null);
  const [seedBadgeColor, setSeedBadgeColor] = useState('#1D9BF0');
  const [seedCustomBadgeUrl, setSeedCustomBadgeUrl] = useState<string | null>(null);
  const [seedBusy, setSeedBusy] = useState(false);

  // 全社团治理与专属徽章工坊状态
  const [clubSearch, setClubSearch] = useState('');
  const [clubStatusFilter, setClubStatusFilter] = useState<string>('ALL');
  const [govClub, setGovClub] = useState<AdminClubRow | null>(null);
  const [govCustomBadgeUrl, setGovCustomBadgeUrl] = useState<string | null>(null);
  const [govBadgeColor, setGovBadgeColor] = useState('#1D9BF0');
  const [govStatus, setGovStatus] = useState<ClubStatus>('ACTIVE');
  const [govOwnerUid, setGovOwnerUid] = useState('');
  const [govBusy, setGovBusy] = useState(false);

  const normalizedSeedBadgeHex = normalizeClubBadgeHex(seedBadgeColor);
  const seedColorInvalid =
    seedBadgeColor.trim().length > 0 && normalizedSeedBadgeHex === null;
  const normalizedGovBadgeHex = normalizeClubBadgeHex(govBadgeColor);
  const govColorInvalid =
    govBadgeColor.trim().length > 0 && normalizedGovBadgeHex === null;

  const userId = user?.id ?? null;

  const loadAdminData = useCallback(
    async (silent = false) => {
      if (!userId || !isAdmin) {
        setLoading(false);
        return;
      }
      if (!silent) {
        setLoading(true);
      }
      try {
        const qs = buildClubsQuery({
          status: appFilter,
          includeClubs: true
        });
        const res = await clubsApiFetch<{
          applications: ClubApplicationDTO[];
          clubs?: AdminClubRow[];
        }>(`/api/clubs/admin/applications${qs}`);
        setApplications(res.applications || []);
        if (Array.isArray(res.clubs)) {
          setAllClubs(res.clubs);
        }
      } catch (err: any) {
        toast.error(err?.message || (isZh ? '加载治理数据失败' : 'Failed to load admin data'));
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [userId, isAdmin, appFilter, isZh]
  );

  useEffect(() => {
    if (authLoading) return;
    void loadAdminData();
  }, [authLoading, loadAdminData]);

  const handleReviewApplication = async (
    app: ClubApplicationDTO,
    decision: 'APPROVE' | 'REJECT'
  ): Promise<void> => {
    if (reviewBusyId) return;
    setReviewBusyId(app.id);
    try {
      await clubsApiFetch(`/api/clubs/admin/applications/${app.id}/review`, {
        method: 'POST',
        body: {
          decision,
          remark: (remarks[app.id] || '').trim() || undefined,
          slugOverride: (slugOverrides[app.id] || '').trim() || undefined
        }
      });
      toast.success(
        decision === 'APPROVE'
          ? isZh
            ? '已核准通过并自动开通社长权限'
            : 'Application approved'
          : isZh
          ? '已驳回该条申请'
          : 'Application declined'
      );
      await loadAdminData(true);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '审核操作失败' : 'Review failed'));
    } finally {
      setReviewBusyId(null);
    }
  };

  const handleSeedClub = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (seedBusy) return;
    const formEl = e.currentTarget as HTMLFormElement | null;
    if (!seedName.trim()) {
      document.getElementById(seedNameId)?.focus();
      toast.error(isZh ? '请填写预创建社团名称' : 'Club name is required');
      return;
    }
    const cleanedCategory = seedCategory.trim().replace(/\s+/g, ' ');
    if (!cleanedCategory || cleanedCategory.length > MAX_CLUB_CATEGORY_LENGTH) {
      formEl?.querySelector<HTMLInputElement>('input[name="customCategory"]')?.focus();
      toast.error(
        isZh
          ? `请选择社团分类或输入 1–${MAX_CLUB_CATEGORY_LENGTH} 字以内的自定义分类`
          : `Category must be 1–${MAX_CLUB_CATEGORY_LENGTH} characters`
      );
      return;
    }

    setSeedBusy(true);
    try {
      const res = await clubsApiFetch<{ club: { slug: string; name: string } }>(
        '/api/clubs/admin/seed',
        {
          method: 'POST',
          body: {
            name: seedName.trim(),
            nameEn: seedNameEn.trim() || null,
            slug: seedSlug.trim() || undefined,
            category: cleanedCategory,
            campusDivision: seedDivision,
            scheduleInfo: seedSchedule.trim() || null,
            locationInfo: seedLocation.trim() || null,
            bio: seedBio.trim(),
            avatarUrl: seedAvatarUrl,
            bannerUrl: seedBannerUrl,
            badgeColor: seedBadgeColor.trim() || '#1D9BF0',
            customBadgeUrl: seedCustomBadgeUrl
          }
        }
      );
      toast.success(
        isZh
          ? `已预创建待认领社团「${res.club.name}」`
          : `Seeded unclaimed club "${res.club.name}"`
      );
      setSeedName('');
      setSeedNameEn('');
      setSeedSlug('');
      setSeedCategory('ACADEMIC');
      setSeedSchedule('');
      setSeedLocation('');
      setSeedBio('');
      setSeedAvatarUrl(null);
      setSeedBannerUrl(null);
      setSeedBadgeColor('#1D9BF0');
      setSeedCustomBadgeUrl(null);
      await loadAdminData(true);
      setActiveTab('clubs');
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '创建失败' : 'Seed failed'));
    } finally {
      setSeedBusy(false);
    }
  };

  const openGovernanceStudio = (club: AdminClubRow): void => {
    setGovClub(club);
    setGovCustomBadgeUrl(club.customBadgeUrl);
    setGovBadgeColor(club.badgeColor || '#1D9BF0');
    setGovStatus(club.status);
    setGovOwnerUid(club.ownerUserId || '');
  };

  const handleSaveGovernance = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!govClub || govBusy) return;
    setGovBusy(true);
    try {
      const payload: Record<string, any> = {
        customBadgeUrl: govCustomBadgeUrl,
        badgeColor: govBadgeColor.trim() || '#1D9BF0',
        status: govStatus
      };
      const trimmedOwner = govOwnerUid.trim();
      if (trimmedOwner && trimmedOwner !== (govClub.ownerUserId || '')) {
        payload.ownerUserId = trimmedOwner;
      }

      await clubsApiFetch(`/api/clubs/admin/${govClub.id}/governance`, {
        method: 'PUT',
        body: payload
      });
      toast.success(isZh ? '社团治理与专属徽章配置已生效' : 'Governance settings saved');
      setGovClub(null);
      await loadAdminData(true);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '保存失败' : 'Save failed'));
    } finally {
      setGovBusy(false);
    }
  };

  const filteredClubs = allClubs.filter((c) => {
    if (clubStatusFilter !== 'ALL' && c.status !== clubStatusFilter) return false;
    const kw = clubSearch.trim().toLowerCase();
    if (!kw) return true;
    return (
      c.name.toLowerCase().includes(kw) ||
      (c.nameEn || '').toLowerCase().includes(kw) ||
      c.slug.toLowerCase().includes(kw) ||
      c.category.toLowerCase().includes(kw) ||
      getClubCategoryLabel(c.category, isZh).toLowerCase().includes(kw) ||
      (c.owner?.nickname || '').toLowerCase().includes(kw) ||
      (c.owner?.account || '').toLowerCase().includes(kw)
    );
  });

  const pendingAppCount = applications.filter((a) => a.status === 'PENDING').length;

  return (
    <main className='mx-auto min-h-screen w-full min-w-0 max-w-[1160px] border-x border-zinc-200/70 bg-zinc-50/40 pb-24 dark:border-zinc-800/80 dark:bg-[#09090B] md:pb-28'>
      <SEO title={isZh ? '社团系统治理中枢' : 'Clubs Governance Center'} />

      {/* 顶部栏 */}
      <header className='sticky top-0 z-20 border-b border-zinc-200/80 bg-white/85 backdrop-blur-md dark:border-zinc-800/90 dark:bg-[#09090B]/85'>
        <div className='flex items-center justify-between gap-3 px-4 py-3 sm:px-6'>
          <div className='flex min-w-0 items-center gap-3'>
            <Link href='/clubs'>
              <a
                aria-label={isZh ? '返回社团广场' : 'Back to Clubs'}
                className='inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-zinc-700 transition hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-900'
              >
                <ClubIconArrowLeft className='h-4 w-4' />
              </a>
            </Link>
            <div className='min-w-0'>
              <div className='flex items-center gap-1.5'>
                <ClubIconShieldCheck className='h-4 w-4 text-zinc-900 dark:text-zinc-100' />
                <h1 className='truncate text-[16px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                  {isZh ? '社团系统治理与专属徽章工坊' : 'Clubs Governance & Badge Studio'}
                </h1>
              </div>
              <p className='text-[11px] text-zinc-500 dark:text-zinc-400'>
                {isZh
                  ? '审核创社与认领申请、预建待认领社团、配置自定义官方徽章'
                  : 'Review applications, pre-seed clubs, and configure custom official badges'}
              </p>
            </div>
          </div>

          <Link href='/clubs'>
            <a className='hidden h-8 items-center rounded-full border border-zinc-200 bg-white px-3.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 sm:inline-flex'>
              {isZh ? '返回社团广场' : 'Clubs Directory'}
            </a>
          </Link>
        </div>

        {/* 单行非折行切换栏（底部实体线条高亮） */}
        {isAdmin && (
          <div
            role='tablist'
            aria-label={isZh ? '系统治理模块切换' : 'Admin governance tabs'}
            className='no-scrollbar flex overflow-x-auto border-t border-zinc-200/70 px-4 dark:border-zinc-800/80 sm:px-6'
          >
            {(
              [
                {
                  key: 'applications' as const,
                  label: isZh ? '入驻与认领核验' : 'Onboarding Review',
                  count: appFilter === 'PENDING' ? applications.length : pendingAppCount
                },
                {
                  key: 'seed' as const,
                  label: isZh ? '预建待认领社团' : 'Pre-seed Unclaimed Club',
                  count: 0
                },
                {
                  key: 'clubs' as const,
                  label: isZh ? '全校社团与徽章工坊' : 'All Clubs & Badge Studio',
                  count: allClubs.length
                }
              ]
            ).map((t) => {
              const selected = activeTab === t.key;
              return (
                <button
                  key={t.key}
                  type='button'
                  role='tab'
                  aria-selected={selected}
                  onClick={() => setActiveTab(t.key)}
                  className={cn(
                    'relative flex flex-none items-center gap-1.5 whitespace-nowrap px-4 py-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-zinc-900 dark:focus-visible:ring-zinc-200',
                    selected
                      ? 'text-zinc-900 after:absolute after:inset-x-3 after:bottom-0 after:border-b-2 after:border-zinc-900 dark:text-zinc-100 dark:after:border-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
                  )}
                >
                  <span>{t.label}</span>
                  {t.count > 0 && (
                    <span className='rounded-full bg-zinc-100 px-1.5 py-0.5 tabular-nums text-[10px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'>
                      {t.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </header>

      {/* 权限门禁 */}
      {authLoading || loading ? (
        <ClubManageSkeleton />
      ) : !user ? (
        <div className='mx-auto max-w-md px-4 py-16 text-center'>
          <div className='mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-zinc-200 bg-white text-zinc-700 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-200'>
            <ClubIconLock className='h-5 w-5' />
          </div>
          <h2 className='mt-4 text-[16px] font-semibold text-zinc-900 dark:text-zinc-100'>
            {isZh ? '需要系统管理员身份' : 'System Admin Sign-in Required'}
          </h2>
          <div className='mt-5 flex justify-center gap-2.5'>
            <button
              type='button'
              onClick={() => setAuthModalOpen(true)}
              className='rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'
            >
              {isZh ? '登录管理员账号' : 'Sign in'}
            </button>
          </div>
        </div>
      ) : !isAdmin ? (
        <div className='mx-auto max-w-md px-4 py-16 text-center'>
          <div className='mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-zinc-200 bg-white text-zinc-700 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-200'>
            <ClubIconLock className='h-5 w-5' />
          </div>
          <h2 className='mt-4 text-[16px] font-semibold text-zinc-900 dark:text-zinc-100'>
            {isZh ? '仅系统管理员可访问此治理后台' : 'System Administrators Only'}
          </h2>
          <p className='mt-1.5 text-[13px] text-zinc-500 dark:text-zinc-400'>
            {isZh
              ? '若您是社团长或骨干干事，请进入对应社团主页右上角的「管理社团」工作台。'
              : 'Club leaders can manage their clubs from the "Manage" button on their club page.'}
          </p>
          <div className='mt-5 flex justify-center'>
            <Link href='/clubs'>
              <a className='rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'>
                {isZh ? '返回社团广场' : 'Back to Clubs'}
              </a>
            </Link>
          </div>
        </div>
      ) : (
        <div className='px-4 py-5 sm:px-6'>
          {/* Tab 1: 入驻与认领申请核验 */}
          {activeTab === 'applications' && (
            <div className='space-y-4'>
              <div className='flex flex-wrap items-center justify-between gap-3'>
                <div className='flex items-center gap-1 rounded-full border border-zinc-200/80 bg-white p-1 dark:border-zinc-800 dark:bg-[#121215]'>
                  {(
                    [
                      ['PENDING', isZh ? '待核验' : 'Pending'],
                      ['APPROVED', isZh ? '已通过' : 'Approved'],
                      ['REJECTED', isZh ? '已驳回' : 'Declined'],
                      ['ALL', isZh ? '全部记录' : 'All']
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type='button'
                      onClick={() => setAppFilter(key)}
                      className={cn(
                        'rounded-full px-3.5 py-1.5 text-[12px] font-medium transition',
                        appFilter === key
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                          : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {applications.length === 0 ? (
                <div className='rounded-2xl border border-dashed border-zinc-200 bg-white px-4 py-12 text-center text-[13px] text-zinc-500 dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-400'>
                  {isZh ? '当前筛选下暂无社团入驻或认领申请' : 'No applications in this filter'}
                </div>
              ) : (
                <div className='space-y-4'>
                  {applications.map((app) => {
                    const isClaim = app.targetClubId !== null;
                    const remarkId = `app-remark-${app.id}`;
                    const slugOverrideId = `app-slug-${app.id}`;

                    return (
                      <article
                        key={app.id}
                        className='rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'
                      >
                        <div className='flex flex-col justify-between gap-4 sm:flex-row sm:items-start'>
                          <div className='flex min-w-0 items-start gap-3.5'>
                            <ClubSquircleAvatar
                              name={app.clubName}
                              src={app.avatarUrl}
                              size={52}
                            />
                            <div className='min-w-0 space-y-1'>
                              <div className='flex flex-wrap items-center gap-2'>
                                <h3 className='text-[16px] font-semibold text-zinc-900 dark:text-zinc-100'>
                                  {app.clubName}
                                </h3>
                                {app.nameEn && (
                                  <span className='text-[13px] text-zinc-500'>{app.nameEn}</span>
                                )}
                                <span
                                  className={cn(
                                    'rounded-full px-2.5 py-0.5 text-[11px] font-medium',
                                    isClaim
                                      ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                                      : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                                  )}
                                >
                                  {isClaim
                                    ? isZh
                                      ? '认领预建社团'
                                      : 'Claim Unclaimed Club'
                                    : isZh
                                    ? '申请创建新社团'
                                    : 'New Club Application'}
                                </span>
                                <span className='max-w-full [overflow-wrap:anywhere] rounded-full border border-zinc-200 px-2 py-0.5 text-[11px] text-zinc-500 dark:border-zinc-700 dark:text-zinc-400'>
                                  {getClubCategoryLabel(app.category, isZh)} ·{' '}
                                  {getCampusDivisionLabel(app.campusDivision, isZh)}
                                </span>
                              </div>

                              <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-zinc-500 dark:text-zinc-400'>
                                {app.applicant && (
                                  <span>
                                    {isZh ? '申请人：' : 'Applicant: '}
                                    <Link href={`/user/${app.applicant.account}`}>
                                      <a className='font-medium text-zinc-800 hover:underline dark:text-zinc-200'>
                                        {app.applicant.nickname} (@{app.applicant.account})
                                      </a>
                                    </Link>
                                  </span>
                                )}
                                <span>· {formatClubDateTime(app.createdAt, isZh)}</span>
                                {isClaim && app.targetClubSlug && (
                                  <Link href={`/clubs/${app.targetClubSlug}`}>
                                    <a className='font-medium text-zinc-900 underline dark:text-zinc-100'>
                                      {isZh ? '查看目标社团页' : 'Target Club'}
                                    </a>
                                  </Link>
                                )}
                              </div>
                            </div>
                          </div>

                          <span
                            className={cn(
                              'inline-flex shrink-0 items-center self-start rounded-full px-2.5 py-1 text-[11px] font-medium',
                              app.status === 'APPROVED'
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : app.status === 'REJECTED'
                                ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                : 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                            )}
                          >
                            {getApplicationStatusLabel(app.status, isZh)}
                          </span>
                        </div>

                        <div className='mt-4 space-y-2.5 rounded-xl border border-zinc-200/70 bg-zinc-50/70 p-3.5 text-[13px] dark:border-zinc-800/80 dark:bg-zinc-900/50'>
                          <div>
                            <span className='font-medium text-zinc-700 dark:text-zinc-300'>
                              {isZh ? '班级实名与核验联络方式：' : 'Verification Contact: '}
                            </span>
                            <span className='text-zinc-900 dark:text-zinc-100'>
                              {app.contactNote}
                            </span>
                          </div>
                          {app.bio && (
                            <p className='whitespace-pre-wrap text-zinc-600 dark:text-zinc-300'>
                              {app.bio}
                            </p>
                          )}
                          {(app.scheduleInfo || app.locationInfo) && (
                            <div className='text-[12px] text-zinc-500'>
                              {app.scheduleInfo && <span className='mr-4'>{app.scheduleInfo}</span>}
                              {app.locationInfo && <span>{app.locationInfo}</span>}
                            </div>
                          )}

                          {app.proofImages.length > 0 && (
                            <div className='flex flex-wrap gap-2 pt-1'>
                              {app.proofImages.map((imgUrl, idx) => (
                                <button
                                  key={`${imgUrl}-${idx}`}
                                  type='button'
                                  onClick={() =>
                                    setLightboxProof({
                                      title: `${app.clubName} · ${isZh ? '证明材料' : 'Proof'}`,
                                      images: app.proofImages
                                    })
                                  }
                                  className='h-16 w-20 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800'
                                >
                                  <img
                                    src={imgUrl}
                                    alt={`Proof ${idx + 1}`}
                                    width={80}
                                    height={64}
                                    className='h-full w-full object-cover'
                                  />
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {app.status === 'PENDING' ? (
                          <div className='mt-4 flex flex-col gap-3 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/90 sm:flex-row sm:items-end'>
                            {!isClaim && (
                              <div className='sm:w-48'>
                                <label
                                  htmlFor={slugOverrideId}
                                  className='block text-[11px] font-medium text-zinc-500 dark:text-zinc-400'
                                >
                                  {isZh ? '自定义 URL Slug（选填）' : 'Custom URL Slug (optional)'}
                                </label>
                                <input
                                  id={slugOverrideId}
                                  type='text'
                                  autoCorrect='off'
                                  autoCapitalize='none'
                                  spellCheck={false}
                                  value={slugOverrides[app.id] || ''}
                                  onChange={(e) =>
                                    setSlugOverrides((prev) => ({
                                      ...prev,
                                      [app.id]: e.target.value
                                    }))
                                  }
                                  placeholder='e.g. robotics-club'
                                  className='mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[16px] text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[12px]'
                                />
                              </div>
                            )}

                            <div className='flex-1'>
                              <label
                                htmlFor={remarkId}
                                className='block text-[11px] font-medium text-zinc-500 dark:text-zinc-400'
                              >
                                {isZh ? '核验反馈 / 驳回原因（选填）' : 'Review Remark (optional)'}
                              </label>
                              <input
                                id={remarkId}
                                type='text'
                                maxLength={200}
                                value={remarks[app.id] || ''}
                                onChange={(e) =>
                                  setRemarks((prev) => ({
                                    ...prev,
                                    [app.id]: e.target.value
                                  }))
                                }
                                placeholder={
                                  isZh
                                    ? '填写审核备注供申请人查看…'
                                    : 'Optional note visible to applicant…'
                                }
                                className='mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[16px] text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[12px]'
                              />
                            </div>

                            <div className='flex shrink-0 items-center gap-2'>
                              <button
                                type='button'
                                disabled={reviewBusyId === app.id}
                                onClick={() => void handleReviewApplication(app, 'APPROVE')}
                                className='inline-flex h-9 items-center gap-1.5 rounded-full bg-zinc-900 px-4 text-[12px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                              >
                                {reviewBusyId === app.id ? (
                                  <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />
                                ) : (
                                  <ClubIconCheck className='h-3.5 w-3.5' />
                                )}
                                <span>{isZh ? '核准通过' : 'Approve'}</span>
                              </button>
                              <button
                                type='button'
                                disabled={reviewBusyId === app.id}
                                onClick={() => void handleReviewApplication(app, 'REJECT')}
                                className='inline-flex h-9 items-center gap-1 rounded-full border border-zinc-200 bg-white px-3.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
                              >
                                <ClubIconX className='h-3.5 w-3.5' />
                                <span>{isZh ? '驳回' : 'Decline'}</span>
                              </button>
                            </div>
                          </div>
                        ) : (
                          app.reviewRemark && (
                            <p className='mt-3 text-[12px] text-zinc-500 dark:text-zinc-400'>
                              {isZh ? '审核意见：' : 'Review remark: '}
                              {app.reviewRemark}
                            </p>
                          )
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Tab 2: 预建待认领社团 */}
          {activeTab === 'seed' && (
            <form
              onSubmit={handleSeedClub}
              className='space-y-6 rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'
            >
              <div>
                <h2 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                  {isZh ? '预创建校园存量社团（待社长认领）' : 'Pre-seed Unclaimed Campus Club'}
                </h2>
                <p className='mt-0.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
                  {isZh
                    ? '冷启动阶段可预先录入校内知名社团名录，状态标记为「待社长认领」，供真实社长在社团广场一键发起认领。'
                    : 'Pre-populate existing campus clubs as UNCLAIMED so real student presidents can claim them.'}
                </p>
              </div>

              <div className='grid grid-cols-1 gap-5 border-b border-zinc-200/80 pb-5 dark:border-zinc-800/90 sm:grid-cols-2'>
                <SingleImageUploader
                  label={isZh ? '社团超椭圆标志（选填）' : 'Club Squircle Logo'}
                  value={seedAvatarUrl}
                  onChange={setSeedAvatarUrl}
                  uploadType='avatar'
                  aspectClass='h-20 w-20'
                  squircle
                  isZh={isZh}
                />
                <SingleImageUploader
                  label={isZh ? '社团主页横幅（选填）' : 'Banner Cover'}
                  value={seedBannerUrl}
                  onChange={setSeedBannerUrl}
                  uploadType='banner'
                  aspectClass='aspect-[16/6] w-44'
                  isZh={isZh}
                />
              </div>

              <div className='grid grid-cols-1 gap-4 sm:grid-cols-3'>
                <div>
                  <label
                    htmlFor={seedNameId}
                    className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
                  >
                    {isZh ? '社团中文名称' : 'Club Name'} <span aria-hidden='true'>*</span>
                  </label>
                  <input
                    id={seedNameId}
                    type='text'
                    required
                    maxLength={100}
                    value={seedName}
                    onChange={(e) => setSeedName(e.target.value)}
                    placeholder={isZh ? '例如：模拟联合国社' : 'e.g. Model United Nations'}
                    className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
                  />
                </div>

                <div>
                  <label
                    htmlFor={seedNameEnId}
                    className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
                  >
                    {isZh ? '英文名称 / 缩写' : 'English Name'}
                  </label>
                  <input
                    id={seedNameEnId}
                    type='text'
                    maxLength={120}
                    value={seedNameEn}
                    onChange={(e) => setSeedNameEn(e.target.value)}
                    placeholder='e.g. JWFLS MUN'
                    className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
                  />
                </div>

                <div>
                  <label
                    htmlFor={seedSlugId}
                    className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
                  >
                    {isZh ? 'URL 短标识（留空自动生成）' : 'URL Slug (optional)'}
                  </label>
                  <input
                    id={seedSlugId}
                    type='text'
                    autoCorrect='off'
                    autoCapitalize='none'
                    spellCheck={false}
                    value={seedSlug}
                    onChange={(e) => setSeedSlug(e.target.value)}
                    placeholder='e.g. jwfls-mun'
                    className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
                  />
                </div>
              </div>

              <ClubCategoryPicker
                value={seedCategory}
                onChange={setSeedCategory}
                isZh={isZh}
                label={isZh ? '社团分类（支持预设或自定义）' : 'Category (Preset or Custom)'}
              />

              <div className='grid grid-cols-1 gap-4 sm:grid-cols-3'>
                <div>
                  <label
                    htmlFor={seedDivId}
                    className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
                  >
                    {isZh ? '所属学部' : 'Campus Division'}
                  </label>
                  <select
                    id={seedDivId}
                    value={seedDivision}
                    onChange={(e) => setSeedDivision(e.target.value as CampusDivision)}
                    className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
                  >
                    {CAMPUS_DIVISIONS.map((d) => (
                      <option key={d} value={d}>
                        {getCampusDivisionLabel(d, isZh)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor={seedScheduleId}
                    className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
                  >
                    {isZh ? '例行活动时间（选填）' : 'Schedule'}
                  </label>
                  <input
                    id={seedScheduleId}
                    type='text'
                    value={seedSchedule}
                    onChange={(e) => setSeedSchedule(e.target.value)}
                    placeholder={isZh ? '每周四 16:40' : 'Thu 16:40'}
                    className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
                  />
                </div>

                <div>
                  <label
                    htmlFor={seedLocationId}
                    className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
                  >
                    {isZh ? '常驻场地（选填）' : 'Location'}
                  </label>
                  <input
                    id={seedLocationId}
                    type='text'
                    value={seedLocation}
                    onChange={(e) => setSeedLocation(e.target.value)}
                    placeholder={isZh ? '国际部阶梯教室' : 'International Lecture Hall'}
                    className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor={seedBioId}
                  className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
                >
                  {isZh ? '社团简介' : 'Club Bio'}
                </label>
                <textarea
                  id={seedBioId}
                  rows={3}
                  value={seedBio}
                  onChange={(e) => setSeedBio(e.target.value)}
                  placeholder={isZh ? '简要描述该社团特色…' : 'Short summary of the club…'}
                  className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
                />
              </div>

              {/* 预配置专属徽章 */}
              <div className='space-y-4 rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-zinc-900/40'>
                <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
                  <SingleImageUploader
                    label={
                      isZh
                        ? '专属徽章图标（支持透明 PNG / SVG，选填）'
                        : 'Custom Badge Icon (PNG / SVG)'
                    }
                    value={seedCustomBadgeUrl}
                    onChange={setSeedCustomBadgeUrl}
                    uploadType='avatar'
                    aspectClass='h-16 w-20'
                    fitContain
                    isZh={isZh}
                  />

                  <div>
                    <label
                      htmlFor={seedColorId}
                      className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
                    >
                      {isZh ? '默认矢量徽章主题色' : 'Default Vector Badge Color'}
                    </label>
                    <div className='mt-2 flex flex-wrap items-center gap-2'>
                      {BADGE_SWATCHES.map((hex) => {
                        const isSelected = normalizedSeedBadgeHex === hex;
                        return (
                          <button
                            key={hex}
                            type='button'
                            onClick={() => setSeedBadgeColor(hex)}
                            aria-label={hex}
                            aria-pressed={isSelected}
                            style={{ backgroundColor: hex }}
                            className={cn(
                              'h-6 w-6 rounded-full border border-black/30 transition [forced-color-adjust:none] dark:border-white/45 forced-colors:!border-[CanvasText]',
                              isSelected
                                ? 'scale-105 outline outline-2 outline-offset-2 outline-zinc-900 dark:outline-zinc-100 forced-colors:!outline-[CanvasText]'
                                : 'hover:scale-105 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900 dark:focus-visible:outline-zinc-100 forced-colors:focus-visible:!outline-[CanvasText]'
                            )}
                          />
                        );
                      })}
                      <input
                        id={seedColorId}
                        type='text'
                        autoCorrect='off'
                        autoCapitalize='none'
                        spellCheck={false}
                        maxLength={7}
                        aria-invalid={seedColorInvalid || undefined}
                        value={seedBadgeColor}
                        onChange={(e) => setSeedBadgeColor(e.target.value)}
                        className={cn(
                          'w-24 rounded-lg border bg-white px-2.5 py-1 font-mono text-[16px] text-zinc-900 outline-none dark:bg-zinc-950 dark:text-zinc-100 sm:text-[12px]',
                          seedColorInvalid
                            ? 'border-rose-500 dark:border-rose-400'
                            : 'border-zinc-200 dark:border-zinc-700'
                        )}
                      />
                    </div>
                  </div>
                </div>

                <BadgeContrastPreview
                  clubName={seedName}
                  badgeColor={seedBadgeColor}
                  customBadgeUrl={seedCustomBadgeUrl}
                  isZh={isZh}
                />
              </div>

              <div className='flex justify-end'>
                <button
                  type='submit'
                  disabled={seedBusy}
                  className='inline-flex h-10 items-center gap-1.5 rounded-full bg-zinc-900 px-6 text-[13px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                >
                  {seedBusy ? (
                    <ClubIconSpinner className='h-4 w-4 animate-spin' />
                  ) : (
                    <ClubIconPlus className='h-4 w-4' />
                  )}
                  <span>{isZh ? '创建待认领社团' : 'Create Unclaimed Club'}</span>
                </button>
              </div>
            </form>
          )}

          {/* Tab 3: 全校社团总表与专属徽章工坊 */}
          {activeTab === 'clubs' && (
            <section className='rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'>
              <search className='flex flex-col gap-3 sm:flex-row sm:items-center'>
                <div className='relative flex-1'>
                  <label htmlFor={clubsSearchId} className='sr-only'>
                    {isZh ? '搜索社团名称、Slug 或现任社长' : 'Search clubs'}
                  </label>
                  <ClubIconSearch className='pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400' />
                  <input
                    id={clubsSearchId}
                    type='search'
                    autoCorrect='off'
                    autoCapitalize='none'
                    spellCheck={false}
                    value={clubSearch}
                    onChange={(e) => setClubSearch(e.target.value)}
                    placeholder={
                      isZh
                        ? '搜索社团名称、英文简称、Slug 或现任社长…'
                        : 'Search club name, slug, or president…'
                    }
                    className='w-full rounded-xl border border-zinc-200 bg-zinc-50/70 py-2 pl-9 pr-3 text-[16px] text-zinc-900 outline-none focus:border-zinc-900 focus:bg-white dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[13px]'
                  />
                </div>

                <div>
                  <label htmlFor={clubsStatusFilterId} className='sr-only'>
                    {isZh ? '按社团状态筛选' : 'Filter by status'}
                  </label>
                  <select
                    id={clubsStatusFilterId}
                    value={clubStatusFilter}
                    onChange={(e) => setClubStatusFilter(e.target.value)}
                    className='h-9 w-full rounded-xl border border-zinc-200 bg-white px-3 text-[16px] text-zinc-800 outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 sm:w-40 sm:text-[13px]'
                  >
                    <option value='ALL'>{isZh ? '全部状态' : 'All Statuses'}</option>
                    <option value='ACTIVE'>{getClubStatusLabel('ACTIVE', isZh)}</option>
                    <option value='UNCLAIMED'>{getClubStatusLabel('UNCLAIMED', isZh)}</option>
                    <option value='ARCHIVED'>{getClubStatusLabel('ARCHIVED', isZh)}</option>
                  </select>
                </div>
              </search>

              {filteredClubs.length === 0 ? (
                <div className='mt-4 rounded-xl border border-dashed border-zinc-200 px-4 py-10 text-center text-[13px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400'>
                  {isZh ? '暂无匹配的社团记录' : 'No matching clubs'}
                </div>
              ) : (
                <>
                  {/* 移动端卡片式治理列表（无需横向拖拽即可一键打开工作台与徽章工坊） */}
                  <div className='mt-4 space-y-2.5 md:hidden'>
                    {filteredClubs.map((c) => (
                      <div
                        key={`m-${c.id}`}
                        className='rounded-2xl border border-zinc-200/80 bg-zinc-50/40 p-3.5 dark:border-zinc-800/90 dark:bg-zinc-900/40'
                      >
                        <div className='flex items-start justify-between gap-2.5'>
                          <div className='flex min-w-0 items-center gap-2.5'>
                            <ClubSquircleAvatar name={c.name} src={c.avatarUrl} size={38} />
                            <div className='min-w-0'>
                              <div className='flex items-center gap-1.5'>
                                <Link href={`/clubs/${c.slug}`}>
                                  <a className='truncate text-[14px] font-semibold text-zinc-900 hover:underline dark:text-zinc-100'>
                                    {c.name}
                                  </a>
                                </Link>
                                <ClubCustomBadge
                                  customBadgeUrl={c.customBadgeUrl}
                                  badgeColor={c.badgeColor}
                                  clubName={c.name}
                                  size={14}
                                />
                              </div>
                              <p className='truncate text-[11px] text-zinc-500'>
                                /{c.slug} · {getClubCategoryLabel(c.category, isZh)}
                              </p>
                            </div>
                          </div>

                          <span
                            className={cn(
                              'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium',
                              c.status === 'ACTIVE'
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : c.status === 'UNCLAIMED'
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                            )}
                          >
                            {getClubStatusLabel(c.status, isZh)}
                          </span>
                        </div>

                        <div className='mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/70 pt-2.5 text-[12px] text-zinc-600 dark:border-zinc-800/80 dark:text-zinc-400'>
                          <span className='truncate'>
                            {isZh ? '社长：' : 'President: '}
                            {c.owner ? `${c.owner.nickname} (@${c.owner.account})` : isZh ? '待认领' : 'Unclaimed'}
                          </span>
                          <span className='tabular-nums text-[11px] text-zinc-500'>
                            {formatClubCount(c.memberCount, isZh)} {isZh ? '成员' : 'members'} ·{' '}
                            {formatClubCount(c.followerCount, isZh)} {isZh ? '关注' : 'followers'}
                          </span>
                        </div>

                        <div className='mt-2.5 flex items-center justify-end gap-2'>
                          <Link href={`/clubs/${c.slug}/manage`}>
                            <a className='inline-flex h-8 items-center rounded-full border border-zinc-200 bg-white px-3 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'>
                              {isZh ? '工作台' : 'Workbench'}
                            </a>
                          </Link>
                          <button
                            type='button'
                            onClick={() => openGovernanceStudio(c)}
                            className='inline-flex h-8 items-center gap-1 rounded-full bg-zinc-900 px-3.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900'
                          >
                            <ClubIconSliders className='h-3.5 w-3.5' />
                            <span>{isZh ? '徽章与治理' : 'Badge & Status'}</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* 桌面端完整数据表格 */}
                  <div
                    tabIndex={0}
                    role='region'
                    aria-labelledby={clubsTableCaptionId}
                    className='mt-4 hidden overflow-x-auto rounded-xl border border-zinc-200/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:border-zinc-800/90 dark:focus-visible:ring-zinc-200 md:block'
                  >
                    <table className='min-w-full border-separate border-spacing-0 text-left text-[13px]'>
                      <caption id={clubsTableCaptionId} className='sr-only'>
                        {isZh ? '全校社团治理列表' : 'All campus clubs governance table'}
                      </caption>
                      <thead className='sticky top-0 z-10 bg-zinc-50 text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400'>
                        <tr>
                          <th
                            scope='col'
                            className='border-b border-zinc-200/80 px-4 py-2.5 dark:border-zinc-800/90'
                          >
                            {isZh ? '社团与专属徽章' : 'Club & Badge'}
                          </th>
                          <th
                            scope='col'
                            className='border-b border-zinc-200/80 px-3 py-2.5 dark:border-zinc-800/90'
                          >
                            {isZh ? '运营状态' : 'Status'}
                          </th>
                          <th
                            scope='col'
                            className='border-b border-zinc-200/80 px-3 py-2.5 dark:border-zinc-800/90'
                          >
                            {isZh ? '现任社团长' : 'President'}
                          </th>
                          <th
                            scope='col'
                            className='border-b border-zinc-200/80 px-3 py-2.5 dark:border-zinc-800/90'
                          >
                            {isZh ? '成员 / 关注' : 'Members / Followers'}
                          </th>
                          <th
                            scope='col'
                            className='border-b border-zinc-200/80 px-4 py-2.5 text-right dark:border-zinc-800/90'
                          >
                            {isZh ? '治理操作' : 'Actions'}
                          </th>
                        </tr>
                      </thead>
                      <tbody className='divide-y divide-zinc-200/70 bg-white dark:divide-zinc-800/80 dark:bg-[#121215]'>
                        {filteredClubs.map((c) => (
                          <tr
                            key={c.id}
                            className='transition-colors hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40'
                          >
                            <th scope='row' className='whitespace-nowrap px-4 py-3 font-normal'>
                              <div className='flex items-center gap-3'>
                                <ClubSquircleAvatar name={c.name} src={c.avatarUrl} size={36} />
                                <div>
                                  <div className='flex items-center gap-1.5'>
                                    <Link href={`/clubs/${c.slug}`}>
                                      <a className='font-semibold text-zinc-900 hover:underline dark:text-zinc-100'>
                                        {c.name}
                                      </a>
                                    </Link>
                                    <ClubCustomBadge
                                      customBadgeUrl={c.customBadgeUrl}
                                      badgeColor={c.badgeColor}
                                      clubName={c.name}
                                      size={15}
                                    />
                                  </div>
                                  <div className='text-[11px] text-zinc-500'>
                                    /{c.slug} · {getClubCategoryLabel(c.category, isZh)}
                                  </div>
                                </div>
                              </div>
                            </th>
                            <td className='whitespace-nowrap px-3 py-3'>
                              <span
                                className={cn(
                                  'rounded-full px-2.5 py-0.5 text-[11px] font-medium',
                                  c.status === 'ACTIVE'
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    : c.status === 'UNCLAIMED'
                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                    : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                                )}
                              >
                                {getClubStatusLabel(c.status, isZh)}
                              </span>
                            </td>
                            <td className='whitespace-nowrap px-3 py-3 text-[12px] text-zinc-600 dark:text-zinc-300'>
                              {c.owner ? (
                                <span>
                                  {c.owner.nickname} (@{c.owner.account})
                                </span>
                              ) : (
                                <span className='text-zinc-400'>
                                  {isZh ? '待认领' : 'Unclaimed'}
                                </span>
                              )}
                            </td>
                            <td className='whitespace-nowrap px-3 py-3 tabular-nums text-[12px] text-zinc-600 dark:text-zinc-300'>
                              {formatClubCount(c.memberCount, isZh)} /{' '}
                              {formatClubCount(c.followerCount, isZh)}
                            </td>
                            <td className='whitespace-nowrap px-4 py-3 text-right'>
                              <div className='inline-flex items-center gap-1.5'>
                                <Link href={`/clubs/${c.slug}/manage`}>
                                  <a className='inline-flex h-7 items-center rounded-full border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'>
                                    {isZh ? '工作台' : 'Workbench'}
                                  </a>
                                </Link>
                                <button
                                  type='button'
                                  onClick={() => openGovernanceStudio(c)}
                                  className='inline-flex h-7 items-center gap-1 rounded-full bg-zinc-900 px-3 text-[11px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900'
                                >
                                  <ClubIconSliders className='h-3 w-3' />
                                  <span>{isZh ? '徽章与治理' : 'Badge & Status'}</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          )}
        </div>
      )}

      {/* 专属徽章工坊与社团状态治理模态框 */}
      <ResponsiveSheet
        open={Boolean(govClub)}
        onClose={() => setGovClub(null)}
        title={
          govClub
            ? `${isZh ? '专属徽章与治理 · ' : 'Badge Studio · '}${govClub.name}`
            : ''
        }
        maxWidthClass='md:max-w-[580px]'
      >
        {govClub && (
          <form onSubmit={handleSaveGovernance} className='space-y-4'>
            <SingleImageUploader
              label={
                isZh
                  ? '上传社团专属官方徽章（支持透明 PNG / SVG / WEBP）'
                  : 'Custom Club Badge Image (PNG / SVG / WEBP)'
              }
              value={govCustomBadgeUrl}
              onChange={setGovCustomBadgeUrl}
              uploadType='avatar'
              aspectClass='h-16 w-20'
              fitContain
              isZh={isZh}
              hint={
                isZh
                  ? '上传后将替代默认纯色星章，同步展示于社团名旁及全体干部/成员身份微标中'
                  : 'Replaces default vector star on club header and member affiliation tags'
              }
            />

            <div>
              <label
                htmlFor={govColorId}
                className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
              >
                {isZh ? '默认矢量徽章主题色（未上传自定义图片时生效）' : 'Fallback Vector Badge Color'}
              </label>
              <div className='mt-2 flex flex-wrap items-center gap-2'>
                {BADGE_SWATCHES.map((hex) => {
                  const isSelected = normalizedGovBadgeHex === hex;
                  return (
                    <button
                      key={hex}
                      type='button'
                      onClick={() => setGovBadgeColor(hex)}
                      aria-label={hex}
                      aria-pressed={isSelected}
                      style={{ backgroundColor: hex }}
                      className={cn(
                        'h-6 w-6 rounded-full border border-black/30 transition [forced-color-adjust:none] dark:border-white/45 forced-colors:!border-[CanvasText]',
                        isSelected
                          ? 'scale-105 outline outline-2 outline-offset-2 outline-zinc-900 dark:outline-zinc-100 forced-colors:!outline-[CanvasText]'
                          : 'hover:scale-105 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900 dark:focus-visible:outline-zinc-100 forced-colors:focus-visible:!outline-[CanvasText]'
                      )}
                    />
                  );
                })}
                <input
                  id={govColorId}
                  type='text'
                  autoCorrect='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  maxLength={7}
                  aria-invalid={govColorInvalid || undefined}
                  value={govBadgeColor}
                  onChange={(e) => setGovBadgeColor(e.target.value)}
                  className={cn(
                    'w-24 rounded-lg border bg-white px-2.5 py-1 font-mono text-[16px] text-zinc-900 outline-none dark:bg-zinc-950 dark:text-zinc-100 sm:text-[12px]',
                    govColorInvalid
                      ? 'border-rose-500 dark:border-rose-400'
                      : 'border-zinc-200 dark:border-zinc-700'
                  )}
                />
              </div>
            </div>

            {/* 浅色 #FFFFFF 与深色 #09090B 双画布实时对比预览 */}
            <BadgeContrastPreview
              clubName={govClub.name}
              badgeColor={govBadgeColor}
              customBadgeUrl={govCustomBadgeUrl}
              isZh={isZh}
            />

            <div className='grid grid-cols-1 gap-3 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/90 sm:grid-cols-2'>
              <div>
                <label
                  htmlFor={govStatusId}
                  className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
                >
                  {isZh ? '社团运营状态' : 'Operational Status'}
                </label>
                <select
                  id={govStatusId}
                  value={govStatus}
                  onChange={(e) => setGovStatus(e.target.value as ClubStatus)}
                  className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[16px] text-zinc-900 outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]'
                >
                  <option value='ACTIVE'>{getClubStatusLabel('ACTIVE', isZh)}</option>
                  <option value='UNCLAIMED'>{getClubStatusLabel('UNCLAIMED', isZh)}</option>
                  <option value='ARCHIVED'>
                    {isZh ? '已归档（从公开目录隐藏）' : 'Archived (Hidden)'}
                  </option>
                </select>
              </div>

              <div>
                <label
                  htmlFor={govOwnerUidId}
                  className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
                >
                  {isZh ? '强制指定社团长 UID（应急兜底）' : 'Override President UID'}
                </label>
                <input
                  id={govOwnerUidId}
                  type='text'
                  autoCorrect='off'
                  autoCapitalize='none'
                  spellCheck={false}
                  value={govOwnerUid}
                  onChange={(e) => setGovOwnerUid(e.target.value)}
                  placeholder={isZh ? '例如：10000001（不修改请保持原值）' : 'User UID'}
                  className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-[16px] text-zinc-900 outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]'
                />
              </div>
            </div>

            <div className='flex items-center justify-end gap-2 pt-2'>
              <button
                type='button'
                onClick={() => setGovClub(null)}
                className='rounded-full px-4 py-2 text-[13px] font-medium text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type='submit'
                disabled={govBusy}
                className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900'
              >
                {govBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                <span>{isZh ? '保存治理配置' : 'Save Governance'}</span>
              </button>
            </div>
          </form>
        )}
      </ResponsiveSheet>

      <AlbumLightbox
        open={Boolean(lightboxProof)}
        onClose={() => setLightboxProof(null)}
        title={lightboxProof?.title}
        images={lightboxProof?.images || []}
      />

      <AuthModal
        open={authModalOpen}
        initialView='login'
        closeModal={() => setAuthModalOpen(false)}
      />
    </main>
  );
}

ClubsSystemAdminPage.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>{page}</MainLayout>
);
