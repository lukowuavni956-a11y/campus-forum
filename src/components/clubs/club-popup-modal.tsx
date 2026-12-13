// src/components/clubs/club-popup-modal.tsx
import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { clubsApiFetch } from '@lib/clubs/client';
import { formatClubDateTime } from '@lib/clubs/i18n';
import { ResponsiveSheet } from './responsive-sheet';
import { ClubSquircleAvatar, ClubCustomBadge } from './club-identity';
import { ClubIconCalendar, ClubIconMapPin, ClubIconCheck, ClubIconSpinner } from './icons';
import type { UnreadPopupItemDTO } from '@lib/clubs/types';

interface ClubPopupModalProps {
  filterClubId?: number;
  refreshKey?: string | number | null;
  onAcked?: () => void;
}

export function ClubPopupModal({
  filterClubId,
  refreshKey,
  onAcked
}: ClubPopupModalProps): JSX.Element | null {
  const { user } = useAuth();
  const { isZh } = useI18n();
  const [queue, setQueue] = useState<UnreadPopupItemDTO[]>([]);
  const [totalInitial, setTotalInitial] = useState(0);
  const [acking, setAcking] = useState(false);

  const loadUnread = useCallback(async () => {
    if (!user?.id) {
      setQueue([]);
      setTotalInitial(0);
      return;
    }
    try {
      const url = filterClubId
        ? `/api/clubs/unread-popups?clubId=${encodeURIComponent(String(filterClubId))}`
        : '/api/clubs/unread-popups';
      const res = await clubsApiFetch<{ success: true; items: UnreadPopupItemDTO[] }>(url);
      const filtered = filterClubId
        ? (res.items || []).filter((i) => i.clubId === filterClubId)
        : res.items || [];
      setQueue(filtered);
      setTotalInitial(filtered.length);
    } catch {
      // 静默容错，不阻断页面正常浏览
    }
  }, [user?.id, filterClubId, refreshKey]);

  useEffect(() => {
    void loadUnread();
  }, [loadUnread]);

  if (!user || queue.length === 0) return null;

  const current = queue[0];
  const currentStep = Math.max(1, totalInitial - queue.length + 1);

  const handleAck = async (): Promise<void> => {
    if (acking) return;
    setAcking(true);
    try {
      await clubsApiFetch(`/api/clubs/announcements/${current.announcementId}/ack`, {
        method: 'POST'
      });
      setQueue((prev) => prev.slice(1));
      onAcked?.();
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '确认回执失败' : 'Failed to acknowledge'));
    } finally {
      setAcking(false);
    }
  };

  return (
    <ResponsiveSheet
      open={queue.length > 0}
      onClose={() => {
        /* 强提醒需点击“我已知晓”签署回执，仅预留关闭句柄兼容 */
      }}
      dismissible={false}
      title={isZh ? '社团内部重要通知' : 'Club Member Notice'}
      subtitle={
        totalInitial > 1
          ? isZh
            ? `待确认回执 ${currentStep} / ${totalInitial}`
            : `Notice ${currentStep} of ${totalInitial}`
          : isZh
          ? '仅面向本社正式成员发送，请阅读并确认知晓'
          : 'Sent exclusively to formal club members'
      }
      footer={
        <div className='flex items-center justify-between gap-3'>
          <span className='tabular-nums text-[12px] text-zinc-500 dark:text-zinc-400'>
            {formatClubDateTime(current.createdAt, isZh)}
          </span>
          <button
            type='button'
            disabled={acking}
            onClick={handleAck}
            className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white transition hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-2 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 dark:focus-visible:ring-zinc-100 dark:focus-visible:ring-offset-[#121215]'
          >
            {acking ? (
              <ClubIconSpinner className='h-4 w-4 animate-spin' />
            ) : (
              <ClubIconCheck className='h-4 w-4' />
            )}
            <span>{isZh ? '我已知晓' : 'Acknowledge'}</span>
          </button>
        </div>
      }
    >
      <div className='space-y-4'>
        <Link href={`/clubs/${current.clubSlug}`}>
          <a className='inline-flex items-center gap-2.5 rounded-xl py-0.5 text-left transition hover:opacity-80'>
            <ClubSquircleAvatar
              name={current.clubName}
              src={current.clubAvatarUrl}
              size={36}
            />
            <div>
              <div className='flex items-center gap-1.5 text-[14px] font-semibold text-zinc-900 dark:text-zinc-100'>
                <span>{current.clubName}</span>
                <ClubCustomBadge
                  customBadgeUrl={current.clubCustomBadgeUrl}
                  badgeColor={current.clubBadgeColor}
                  clubName={current.clubName}
                  size={15}
                />
              </div>
              <p className='text-[11px] text-zinc-500 dark:text-zinc-400'>
                /{current.clubSlug}
              </p>
            </div>
          </a>
        </Link>

        <div>
          <h3 className='text-[17px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
            {current.title}
          </h3>
          <p className='mt-2 whitespace-pre-wrap text-[14px] leading-relaxed text-zinc-700 dark:text-zinc-300'>
            {current.content}
          </p>
        </div>

        {(current.eventTime || current.eventLocation) && (
          <div className='space-y-2 rounded-xl border border-zinc-200/80 bg-zinc-50/90 p-3.5 text-[13px] dark:border-zinc-800/90 dark:bg-zinc-900/70'>
            {current.eventTime && (
              <div className='flex items-center gap-2 text-zinc-700 dark:text-zinc-300'>
                <ClubIconCalendar className='h-4 w-4 text-zinc-400' />
                <span className='font-medium'>{isZh ? '时间：' : 'Time: '}</span>
                <span>{current.eventTime}</span>
              </div>
            )}
            {current.eventLocation && (
              <div className='flex items-center gap-2 text-zinc-700 dark:text-zinc-300'>
                <ClubIconMapPin className='h-4 w-4 text-zinc-400' />
                <span className='font-medium'>{isZh ? '地点：' : 'Location: '}</span>
                <span>{current.eventLocation}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </ResponsiveSheet>
  );
}
