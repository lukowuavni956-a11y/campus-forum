// src/pages/announcements.tsx
// 公告页：所有人可看（置顶在前）；管理员 / 子管理员可发布、编辑、删除、置顶、设为弹窗
import { useCallback, useEffect, useState } from 'react';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { MainLayout } from '@components/layout/main-layout';
import { HomeLayout } from '@components/layout/common-layout';
import { MainContainer } from '@components/home/main-container';
import { MainHeader } from '@components/home/main-header';
import { SEO } from '@components/common/seo';
import { HeroIcon } from '@components/ui/hero-icon';
import { Loading } from '@components/ui/loading';
import { AnnouncementComposer } from '@components/announcement/announcement-composer';
import {
  AnnouncementContent,
  formatAnnouncementTime
} from '@components/announcement/announcement-content';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import {
  markPinnedAnnouncementsSeenClient,
  refreshAnnouncementStatus
} from '@lib/hooks/useAnnouncementStatus';
import type { ReactElement, ReactNode } from 'react';
import type { AnnouncementItem } from '@lib/hooks/useAnnouncementStatus';

const PAGE_SIZE = 20;

export default function AnnouncementsPage(): JSX.Element {
  const { user, isAdmin, isSubAdmin } = useAuth();
  const { isZh } = useI18n();
  const t = (zh: string, en: string): string => (isZh ? zh : en);
  // 管理员与子管理员都可以发布；置顶、弹窗仅管理员
  const canManage = isAdmin || isSubAdmin;
  const myUid = (user?.uid || user?.id || '') as string;

  const [items, setItems] = useState<AnnouncementItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  const load = useCallback(async (offset = 0) => {
    const res = await fetch(`/api/announcements?limit=${PAGE_SIZE}&offset=${offset}`, { credentials: 'include' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.error || 'load failed');
    return data as { items: AnnouncementItem[]; total: number };
  }, []);

  const reload = useCallback(async () => {
    setError(false);
    try {
      const data = await load(0);
      setItems(data.items);
      setTotal(data.total);
      const pinnedKeys = data.items
        .filter((i) => i.isPinned && i.pinKey)
        .map((i) => i.pinKey);
      if (pinnedKeys.length > 0) {
        markPinnedAnnouncementsSeenClient(myUid || null, pinnedKeys);
      }
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [load]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // 从信息流的置顶公告卡片进入时（/announcements#announcement-123），加载完成后滚动到对应公告并展开
  useEffect(() => {
    if (loading || typeof window === 'undefined') return;
    const m = window.location.hash.match(/^#announcement-(\d+)$/);
    if (!m) return;
    const id = Number(m[1]);
    setExpanded((prev) => ({ ...prev, [id]: true }));
    window.setTimeout(() => {
      document.getElementById(`announcement-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  }, [loading]);

  // 打开公告页即视为全部已读，侧边栏红点消失
  useEffect(() => {
    if (!myUid) return;
    void fetch('/api/announcements/read', { method: 'POST', credentials: 'include' })
      .then(() => refreshAnnouncementStatus())
      .catch(() => undefined);
  }, [myUid]);

  const loadMore = async (): Promise<void> => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const data = await load(items.length);
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.id));
        return [...prev, ...data.items.filter((i) => !seen.has(i.id))];
      });
      setTotal(data.total);
    } catch {
      toast.error(t('加载失败，请稍后重试', 'Failed to load'));
    } finally {
      setLoadingMore(false);
    }
  };

  const canEdit = (item: AnnouncementItem): boolean => isAdmin || (isSubAdmin && item.authorUid === myUid);

  const callAction = async (
    item: AnnouncementItem,
    path: string,
    body: Record<string, unknown> | null,
    method: 'POST' | 'DELETE' = 'POST'
  ): Promise<void> => {
    if (busyId) return;
    setBusyId(item.id);
    try {
      const res = await fetch(path, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        credentials: 'include',
        body: body ? JSON.stringify(body) : undefined
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('操作失败', 'Action failed'));
        return;
      }
      toast.success(data.message || t('操作成功', 'Done'));
      await reload();
      refreshAnnouncementStatus();
    } catch {
      toast.error(t('网络异常，请稍后重试', 'Network error'));
    } finally {
      setBusyId(null);
    }
  };

  const actionBtn =
    'inline-flex items-center gap-1 rounded-full border border-light-border dark:border-dark-border px-2.5 py-1 text-xs font-bold transition hover:bg-light-primary/5 dark:hover:bg-dark-primary/10 disabled:opacity-50';

  return (
    <MainContainer>
      <SEO title={t('公告 / JW', 'Announcements / JW')} />
      <MainHeader useMobileSidebar title={t('公告', 'Announcements')}>
        {canManage && !composerOpen && (
          <button
            type='button'
            onClick={() => {
              setEditingId(null);
              setComposerOpen(true);
            }}
            className='ml-auto inline-flex items-center gap-1 rounded-full bg-main-accent px-4 py-1.5 text-sm font-bold text-white transition hover:brightness-90'
          >
            <HeroIcon iconName='PlusIcon' className='h-4 w-4' />
            {t('发布公告', 'New')}
          </button>
        )}
      </MainHeader>

      <div className='flex flex-col gap-3 p-4 pb-24'>
        {canManage && composerOpen && (
          <AnnouncementComposer
            isZh={isZh}
            canPinPopup={isAdmin}
            onCancel={() => setComposerOpen(false)}
            onDone={() => {
              setComposerOpen(false);
              void reload();
              refreshAnnouncementStatus();
            }}
          />
        )}

        {loading ? (
          <div className='flex justify-center py-10'>
            <Loading />
          </div>
        ) : error ? (
          <div className='flex flex-col items-center gap-3 py-10 text-light-secondary dark:text-dark-secondary'>
            <p>{t('公告加载失败', 'Failed to load announcements')}</p>
            <button
              type='button'
              onClick={() => {
                setLoading(true);
                void reload();
              }}
              className='rounded-full border border-light-border dark:border-dark-border px-4 py-1.5 text-sm font-bold'
            >
              {t('重试', 'Retry')}
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className='flex flex-col items-center gap-2 py-16 text-center text-light-secondary dark:text-dark-secondary'>
            <HeroIcon iconName='MegaphoneIcon' className='h-10 w-10 opacity-60' />
            <p className='font-bold text-light-primary dark:text-dark-primary'>{t('暂时还没有公告', 'No announcements yet')}</p>
          </div>
        ) : (
          items.map((item) =>
            editingId === item.id ? (
              <AnnouncementComposer
                key={item.id}
                isZh={isZh}
                canPinPopup={isAdmin}
                initial={item}
                onCancel={() => setEditingId(null)}
                onDone={() => {
                  setEditingId(null);
                  void reload();
                  refreshAnnouncementStatus();
                }}
              />
            ) : (
              <article
                key={item.id}
                id={`announcement-${item.id}`}
                className={cn(
                  'scroll-mt-20 rounded-2xl border bg-main-background p-4',
                  item.isPinned ? 'border-main-accent/50' : 'border-light-border dark:border-dark-border'
                )}
              >
                <div className='flex flex-wrap items-center gap-1.5'>
                  {item.isPinned && (
                    <span className='inline-flex items-center gap-1 rounded-full bg-main-accent/10 px-2 py-0.5 text-[11px] font-bold text-main-accent'>
                      📌 {t('置顶', 'Pinned')}
                    </span>
                  )}
                  {item.isPopup && canManage && (
                    <span className='inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-600 dark:text-amber-400'>
                      🔔 {t('弹窗中', 'Popup')}
                    </span>
                  )}
                </div>
                <h2 className='mt-1 break-words text-lg font-extrabold text-light-primary dark:text-dark-primary'>
                  {item.title}
                </h2>
                <div className='mt-1 flex items-center gap-2 text-xs text-light-secondary dark:text-dark-secondary'>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={item.author.avatar} alt='' className='h-5 w-5 rounded-full object-cover' />
                  <span className='font-bold'>{item.author.nickname}</span>
                  <span>·</span>
                  <span>{formatAnnouncementTime(item.createdAt, isZh)}</span>
                  {item.updatedAt > item.createdAt + 60_000 && <span>· {t('已编辑', 'edited')}</span>}
                </div>

                <AnnouncementContent
                  content={item.content}
                  images={item.images}
                  className='mt-3'
                  clampLines={expanded[item.id] ? undefined : 8}
                />
                {item.content.split('\n').length > 8 || item.content.length > 400 ? (
                  <button
                    type='button'
                    onClick={() => setExpanded((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                    className='mt-1 text-sm font-bold text-main-accent hover:underline'
                  >
                    {expanded[item.id] ? t('收起', 'Show less') : t('展开全文', 'Show more')}
                  </button>
                ) : null}

                {canManage && (
                  <div className='mt-3 flex flex-wrap gap-2 border-t border-light-border pt-3 text-light-primary dark:border-dark-border dark:text-dark-primary'>
                    {canEdit(item) && (
                      <button type='button' className={actionBtn} disabled={busyId === item.id} onClick={() => setEditingId(item.id)}>
                        <HeroIcon iconName='PencilSquareIcon' className='h-3.5 w-3.5' />
                        {t('编辑', 'Edit')}
                      </button>
                    )}
                    {/* 置顶与弹窗仅管理员可操作 */}
                    {isAdmin && (
                    <>
                    <button
                      type='button'
                      className={actionBtn}
                      disabled={busyId === item.id}
                      onClick={() => void callAction(item, `/api/announcements/${item.id}/pin`, { pinned: !item.isPinned })}
                    >
                      📌 {item.isPinned ? t('取消置顶', 'Unpin') : t('置顶', 'Pin')}
                    </button>
                    <button
                      type='button'
                      className={actionBtn}
                      disabled={busyId === item.id}
                      onClick={() => {
                        if (
                          !item.isPopup &&
                          !window.confirm(
                            t(
                              '设为弹窗后，所有用户打开网站时都会看到这条公告（会替换当前的弹窗公告）。确定吗？',
                              'All users will see this as a popup (replaces the current popup). Continue?'
                            )
                          )
                        ) {
                          return;
                        }
                        void callAction(item, `/api/announcements/${item.id}/popup`, { popup: !item.isPopup });
                      }}
                    >
                      🔔 {item.isPopup ? t('取消弹窗', 'Stop popup') : t('设为弹窗', 'Show as popup')}
                    </button>
                    </>
                    )}
                    {canEdit(item) && (
                      <button
                        type='button'
                        className={cn(actionBtn, 'text-accent-red')}
                        disabled={busyId === item.id}
                        onClick={() => {
                          if (!window.confirm(t(`确定删除公告「${item.title}」吗？删除后无法恢复。`, 'Delete this announcement?'))) return;
                          void callAction(item, `/api/announcements/${item.id}`, null, 'DELETE');
                        }}
                      >
                        <HeroIcon iconName='TrashIcon' className='h-3.5 w-3.5' />
                        {t('删除', 'Delete')}
                      </button>
                    )}
                  </div>
                )}
              </article>
            )
          )
        )}

        {!loading && !error && items.length < total && (
          <button
            type='button'
            onClick={() => void loadMore()}
            disabled={loadingMore}
            className='mx-auto rounded-full border border-light-border dark:border-dark-border px-5 py-2 text-sm font-bold text-main-accent transition hover:bg-main-accent/10 disabled:opacity-50'
          >
            {loadingMore ? t('加载中...', 'Loading...') : t('加载更多', 'Load more')}
          </button>
        )}
      </div>
    </MainContainer>
  );
}

AnnouncementsPage.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>
    <HomeLayout>{page}</HomeLayout>
  </MainLayout>
);
