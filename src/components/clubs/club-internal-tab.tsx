// src/components/clubs/club-internal-tab.tsx
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { clubsApiFetch } from '@lib/clubs/client';
import { formatClubDateTime } from '@lib/clubs/i18n';
import { ClubComposer } from './club-composer';
import { ClubPostCard } from './club-post-card';
import { ClubPostFeedSkeleton } from './club-skeletons';
import {
  ClubIconBell,
  ClubIconCalendar,
  ClubIconMapPin,
  ClubIconCheck,
  ClubIconSettings,
  ClubIconLock,
  ClubIconSpinner
} from './icons';
import type {
  ClubDetailDTO,
  ClubAnnouncementDTO,
  ClubPostDTO
} from '@lib/clubs/types';

interface ClubInternalTabProps {
  club: ClubDetailDTO;
  viewerAvatarUrl: string;
  viewerNickname: string;
  isZh: boolean;
  onRequireAuth: () => void;
}

export function ClubInternalTab({
  club,
  viewerAvatarUrl,
  viewerNickname,
  isZh,
  onRequireAuth
}: ClubInternalTabProps): JSX.Element {
  const [subView, setSubView] = useState<'notices' | 'posts'>('notices');
  const [announcements, setAnnouncements] = useState<ClubAnnouncementDTO[]>([]);
  const [annLoading, setAnnLoading] = useState(true);
  const [ackBusyId, setAckBusyId] = useState<number | null>(null);

  const [internalPosts, setInternalPosts] = useState<ClubPostDTO[]>([]);
  const [postsLoading, setPostsLoading] = useState(false);

  const loadNotices = useCallback(async () => {
    setAnnLoading(true);
    try {
      const res = await clubsApiFetch<{
        success: true;
        announcements: ClubAnnouncementDTO[];
      }>(`/api/clubs/${encodeURIComponent(club.slug)}/announcements`);
      setAnnouncements(res.announcements || []);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '无法读取内部通知' : 'Failed to load notices'));
    } finally {
      setAnnLoading(false);
    }
  }, [club.slug, isZh]);

  const loadInternalPosts = useCallback(async () => {
    setPostsLoading(true);
    try {
      const res = await clubsApiFetch<{
        success: true;
        items: ClubPostDTO[];
      }>(`/api/clubs/${encodeURIComponent(club.slug)}/posts?filter=internal&limit=30`);
      setInternalPosts(res.items || []);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '无法读取内部动态' : 'Failed to load internal posts'));
    } finally {
      setPostsLoading(false);
    }
  }, [club.slug, isZh]);

  useEffect(() => {
    void loadNotices();
    void loadInternalPosts();
  }, [loadNotices, loadInternalPosts]);

  const handleAck = async (annId: number): Promise<void> => {
    if (ackBusyId === annId) return;
    setAckBusyId(annId);
    try {
      const res = await clubsApiFetch<{
        success: true;
        ackCount: number;
        viewerAcked: boolean;
      }>(`/api/clubs/announcements/${annId}/ack`, { method: 'POST' });
      setAnnouncements((prev) =>
        prev.map((a) =>
          a.id === annId ? { ...a, ackCount: res.ackCount, viewerAcked: true } : a
        )
      );
      toast.success(isZh ? '已签署知晓回执' : 'Acknowledged');
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '签署失败' : 'Failed to acknowledge'));
    } finally {
      setAckBusyId(null);
    }
  };

  return (
    <div>
      {/* 子栏切换与正副社长发布快捷入口 */}
      <div className='flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200/80 px-4 py-3 dark:border-zinc-800/90'>
        <div className='inline-flex rounded-xl border border-zinc-200/80 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-[#121215]'>
          <button
            type='button'
            onClick={() => setSubView('notices')}
            className={cn(
              'rounded-lg px-3 py-1 text-[12px] font-medium transition',
              subView === 'notices'
                ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400'
            )}
          >
            {isZh ? '内部通知与回执' : 'Member Notices'}
          </button>
          <button
            type='button'
            onClick={() => setSubView('posts')}
            className={cn(
              'rounded-lg px-3 py-1 text-[12px] font-medium transition',
              subView === 'posts'
                ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400'
            )}
          >
            {isZh ? '社员专属讨论流' : 'Internal Feed'}
          </button>
        </div>

        {club.viewerCanManage && (
          <Link href={`/clubs/${club.slug}/manage?tab=announcements`}>
            <a className='inline-flex items-center gap-1 rounded-full border border-zinc-200 px-3 py-1 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800'>
              <ClubIconSettings className='h-3.5 w-3.5' />
              <span>{isZh ? '发布通知 / 查阅未读名单' : 'Post Notice & Receipts'}</span>
            </a>
          </Link>
        )}
      </div>

      {subView === 'notices' ? (
        <div className='p-4 space-y-3'>
          {annLoading ? (
            <div className='space-y-3' aria-hidden='true'>
              <div className='skeleton-shimmer h-28 w-full rounded-2xl' />
              <div className='skeleton-shimmer h-28 w-full rounded-2xl' />
            </div>
          ) : announcements.length === 0 ? (
            <div className='flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-200/90 py-12 text-center dark:border-zinc-800/90'>
              <ClubIconBell className='h-6 w-6 text-zinc-400' />
              <p className='mt-2 text-[13px] font-medium text-zinc-600 dark:text-zinc-400'>
                {isZh ? '暂无社团内部通知' : 'No internal notices yet'}
              </p>
            </div>
          ) : (
            announcements.map((ann) => (
              <div
                key={ann.id}
                className='rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/90 dark:bg-[#121215]'
              >
                <div className='flex items-start justify-between gap-3'>
                  <div className='min-w-0'>
                    <div className='flex flex-wrap items-center gap-2'>
                      {ann.isPopup && (
                        <span className='rounded-full bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'>
                          {isZh ? '强提醒必读' : 'Mandatory Receipt'}
                        </span>
                      )}
                      <span className='text-[11px] text-zinc-500 dark:text-zinc-400'>
                        {formatClubDateTime(ann.createdAt, isZh)}
                      </span>
                    </div>
                    <h3 className='mt-1.5 text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                      {ann.title}
                    </h3>
                  </div>

                  {ann.viewerAcked ? (
                    <span className='inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300'>
                      <ClubIconCheck className='h-3.5 w-3.5' />
                      <span>{isZh ? '我已知晓' : 'Acknowledged'}</span>
                    </span>
                  ) : (
                    <button
                      type='button'
                      disabled={ackBusyId === ann.id}
                      onClick={() => handleAck(ann.id)}
                      className='inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900'
                    >
                      {ackBusyId === ann.id && <ClubIconSpinner className='h-3 w-3 animate-spin' />}
                      <span>{isZh ? '确认知晓' : 'Acknowledge'}</span>
                    </button>
                  )}
                </div>

                <p className='mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-300'>
                  {ann.content}
                </p>

                {(ann.eventTime || ann.eventLocation) && (
                  <div className='mt-3 flex flex-wrap gap-4 rounded-xl bg-zinc-50 px-3 py-2 text-[12px] text-zinc-600 dark:bg-zinc-900/70 dark:text-zinc-400'>
                    {ann.eventTime && (
                      <span className='inline-flex items-center gap-1.5'>
                        <ClubIconCalendar className='h-3.5 w-3.5' />
                        <span>{ann.eventTime}</span>
                      </span>
                    )}
                    {ann.eventLocation && (
                      <span className='inline-flex items-center gap-1.5'>
                        <ClubIconMapPin className='h-3.5 w-3.5' />
                        <span>{ann.eventLocation}</span>
                      </span>
                    )}
                  </div>
                )}

                <div className='mt-3 flex items-center justify-between border-t border-zinc-100 pt-2.5 text-[11px] text-zinc-500 dark:border-zinc-800/80 dark:text-zinc-400'>
                  <span>
                    {ann.author ? `${isZh ? '发布人：' : 'By '}${ann.author.nickname}` : ''}
                  </span>
                  <span className='tabular-nums'>
                    {isZh ? '已读确认 ' : 'Read '}
                    {ann.ackCount} / {ann.totalMembers}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div>
          <ClubComposer
            club={club}
            viewerAvatarUrl={viewerAvatarUrl}
            viewerNickname={viewerNickname}
            isZh={isZh}
            defaultVisibility='MEMBERS_ONLY'
            lockVisibility
            onPostCreated={(p) => setInternalPosts((prev) => [p, ...prev])}
          />

          {postsLoading ? (
            <ClubPostFeedSkeleton count={2} />
          ) : internalPosts.length === 0 ? (
            <div className='flex flex-col items-center justify-center py-12 text-center'>
              <ClubIconLock className='h-6 w-6 text-zinc-400' />
              <p className='mt-2 text-[13px] text-zinc-500 dark:text-zinc-400'>
                {isZh
                  ? '暂无社员内部专属动态，在此发布的讲义与讨论仅本社成员可见。'
                  : 'No internal posts yet. Posts here are visible strictly to formal club members.'}
              </p>
            </div>
          ) : (
            internalPosts.map((post) => (
              <ClubPostCard
                key={post.id}
                post={post}
                isZh={isZh}
                isLoggedIn
                onRequireAuth={onRequireAuth}
                onPostUpdated={(u) =>
                  setInternalPosts((prev) => prev.map((p) => (p.id === u.id ? u : p)))
                }
                onPostDeleted={(pid) =>
                  setInternalPosts((prev) => prev.filter((p) => p.id !== pid))
                }
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}
