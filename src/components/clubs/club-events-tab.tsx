// src/components/clubs/club-events-tab.tsx
import { useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { clubsApiFetch } from '@lib/clubs/client';
import {
  formatClubDateTime,
  getEventStatusLabel,
  formatClubCount
} from '@lib/clubs/i18n';
import {
  ClubIconCalendar,
  ClubIconMapPin,
  ClubIconLock,
  ClubIconCheck,
  ClubIconSettings,
  ClubIconSpinner
} from './icons';
import type { ClubEventDTO } from '@lib/clubs/types';

interface ClubEventsTabProps {
  clubSlug: string;
  events: ClubEventDTO[];
  loading: boolean;
  isZh: boolean;
  isLoggedIn: boolean;
  canManage: boolean;
  onRequireAuth: () => void;
  onEventUpdated: (ev: ClubEventDTO) => void;
}

export function ClubEventsTab({
  clubSlug,
  events,
  loading,
  isZh,
  isLoggedIn,
  canManage,
  onRequireAuth,
  onEventUpdated
}: ClubEventsTabProps): JSX.Element {
  const [busyId, setBusyId] = useState<number | null>(null);

  const handleRsvp = async (ev: ClubEventDTO, action: 'JOIN' | 'CANCEL'): Promise<void> => {
    if (!isLoggedIn) {
      onRequireAuth();
      return;
    }
    if (busyId === ev.id) return;
    setBusyId(ev.id);

    try {
      const res = await clubsApiFetch<{ success: true; event: ClubEventDTO }>(
        `/api/clubs/events/${ev.id}/rsvp`,
        {
          method: 'POST',
          body: { action }
        }
      );
      onEventUpdated(res.event);
      toast.success(
        action === 'JOIN'
          ? isZh
            ? '报名成功'
            : 'RSVP confirmed'
          : isZh
          ? '已取消报名'
          : 'RSVP cancelled'
      );
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '报名操作失败' : 'RSVP failed'));
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return (
      <div className='space-y-3 p-4' aria-hidden='true'>
        <div className='skeleton-shimmer h-32 w-full rounded-2xl' />
        <div className='skeleton-shimmer h-32 w-full rounded-2xl' />
      </div>
    );
  }

  return (
    <div className='p-4'>
      {canManage && (
        <div className='mb-3.5 flex items-center justify-between rounded-2xl border border-zinc-200/80 bg-zinc-50/70 px-4 py-2.5 text-[12px] dark:border-zinc-800/90 dark:bg-[#121215]'>
          <span className='text-zinc-600 dark:text-zinc-400'>
            {isZh
              ? '干部可在管理工作台发起新活动并执行现场名单核销签到'
              : 'Officers can publish events and check in attendees from the workbench'}
          </span>
          <Link href={`/clubs/${clubSlug}/manage?tab=events`}>
            <a className='inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-900 px-3 py-1 font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900'>
              <ClubIconSettings className='h-3.5 w-3.5' />
              <span>{isZh ? '发起与核销' : 'Manage Events'}</span>
            </a>
          </Link>
        </div>
      )}

      {events.length === 0 ? (
        <div className='flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-200/90 py-14 px-6 text-center dark:border-zinc-800/90'>
          <div className='flex h-10 w-10 items-center justify-center rounded-2xl bg-zinc-100 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-300'>
            <ClubIconCalendar className='h-5 w-5' />
          </div>
          <p className='mt-3 text-[14px] font-semibold text-zinc-900 dark:text-zinc-100'>
            {isZh ? '近期暂无活动排期' : 'No scheduled events yet'}
          </p>
          <p className='mt-1 text-[12px] text-zinc-500 dark:text-zinc-400'>
            {isZh ? '关注本社团以第一时间获取最新公开讲座、展演与排练安排。' : 'Follow this club to stay updated on upcoming events.'}
          </p>
        </div>
      ) : (
        <div className='space-y-3'>
          {events.map((ev) => {
            const isClosed = ev.status === 'ENDED' || ev.status === 'CANCELLED';
            const isFull =
              ev.maxParticipants !== null && ev.participantCount >= ev.maxParticipants;
            const isGoing =
              ev.viewerRsvpStatus === 'GOING' || ev.viewerRsvpStatus === 'CHECKED_IN';

            return (
              <div
                key={ev.id}
                className='rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/90 dark:bg-[#121215]'
              >
                <div className='flex flex-wrap items-start justify-between gap-2'>
                  <div className='min-w-0 flex-1'>
                    <div className='flex flex-wrap items-center gap-2'>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[11px] font-medium',
                          ev.status === 'ONGOING'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : ev.status === 'UPCOMING'
                            ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                            : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400'
                        )}
                      >
                        {getEventStatusLabel(ev.status, isZh)}
                      </span>
                      {ev.visibility === 'MEMBERS_ONLY' && (
                        <span className='inline-flex items-center gap-1 rounded-full border border-zinc-200 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:border-zinc-800 dark:text-zinc-400'>
                          <ClubIconLock className='h-3 w-3' />
                          <span>{isZh ? '仅社员可报名' : 'Members Only'}</span>
                        </span>
                      )}
                    </div>

                    <h3 className='mt-2 text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                      {ev.title}
                    </h3>
                    {ev.description && (
                      <p className='mt-1 whitespace-pre-wrap text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-400'>
                        {ev.description}
                      </p>
                    )}
                  </div>

                  {/* 报名操作区 */}
                  <div className='shrink-0'>
                    {ev.viewerRsvpStatus === 'CHECKED_IN' ? (
                      <span className='inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-3 py-1.5 text-[12px] font-medium text-emerald-700 dark:text-emerald-300'>
                        <ClubIconCheck className='h-3.5 w-3.5' />
                        <span>{isZh ? '已现场签到' : 'Checked In'}</span>
                      </span>
                    ) : isGoing ? (
                      <button
                        type='button'
                        disabled={busyId === ev.id || isClosed}
                        onClick={() => handleRsvp(ev, 'CANCEL')}
                        className='inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-100 px-3.5 py-1.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-200/80 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200'
                      >
                        {busyId === ev.id && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                        <span>{isZh ? '已报名 · 取消' : 'Going · Cancel'}</span>
                      </button>
                    ) : (
                      <button
                        type='button'
                        disabled={busyId === ev.id || isClosed || isFull}
                        onClick={() => handleRsvp(ev, 'JOIN')}
                        className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-4 py-1.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                      >
                        {busyId === ev.id && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                        <span>
                          {isClosed
                            ? isZh
                              ? '报名已截止'
                              : 'Closed'
                            : isFull
                            ? isZh
                              ? '名额已满'
                              : 'Full'
                            : isZh
                            ? '立即报名'
                            : 'RSVP'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                <div className='mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3 text-[12px] text-zinc-500 dark:border-zinc-800/80 dark:text-zinc-400'>
                  <div className='flex flex-wrap items-center gap-4'>
                    <span className='inline-flex items-center gap-1.5'>
                      <ClubIconCalendar className='h-3.5 w-3.5 text-zinc-400' />
                      <span>
                        {formatClubDateTime(ev.startTime, isZh)} –{' '}
                        {formatClubDateTime(ev.endTime, isZh)}
                      </span>
                    </span>
                    <span className='inline-flex items-center gap-1.5'>
                      <ClubIconMapPin className='h-3.5 w-3.5 text-zinc-400' />
                      <span>{ev.location}</span>
                    </span>
                  </div>

                  <span className='tabular-nums font-medium text-zinc-700 dark:text-zinc-300'>
                    {isZh ? '已报名 ' : 'Joined '}
                    {formatClubCount(ev.participantCount, isZh)}
                    {ev.maxParticipants !== null
                      ? ` / ${formatClubCount(ev.maxParticipants, isZh)}`
                      : isZh
                      ? '（不限名额）'
                      : ' (Unlimited)'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
