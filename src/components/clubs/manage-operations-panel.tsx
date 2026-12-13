// src/components/clubs/manage-operations-panel.tsx
import { useState, useEffect, useCallback, useId } from 'react';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { clubsApiFetch, buildClubsQuery } from '@lib/clubs/client';
import {
  getEventStatusLabel,
  getVisibilityLabel,
  getMemberRoleLabel,
  formatClubDateTime,
  formatClubRelativeTime
} from '@lib/clubs/i18n';
import { ResponsiveSheet } from './responsive-sheet';
import { SingleImageUploader } from './media-uploader';
import {
  ClubIconPlus,
  ClubIconCalendar,
  ClubIconMapPin,
  ClubIconCheck,
  ClubIconPin,
  ClubIconBell,
  ClubIconSwitchHorizontal,
  ClubIconSliders,
  ClubIconSpinner
} from './icons';
import type { FormEvent } from 'react';
import type {
  ClubDetailDTO,
  ClubEventDTO,
  ClubEventStatus,
  ClubVisibility,
  ClubRsvpDTO,
  ClubQuestionDTO,
  ClubAnnouncementDTO,
  ClubReceiptSummaryDTO,
  ClubMemberDTO
} from '@lib/clubs/types';

function toDatetimeLocalInput(ms: number): string {
  const d = new Date(ms || Date.now());
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

interface ManageOperationsPanelProps {
  mode: 'events' | 'qa' | 'announcements';
  club: ClubDetailDTO;
  canManageCore: boolean;
  canTransferLeadership: boolean;
  isZh: boolean;
  onDataMutated: () => Promise<void>;
}

export function ManageOperationsPanel({
  mode,
  club,
  canManageCore,
  canTransferLeadership,
  isZh,
  onDataMutated
}: ManageOperationsPanelProps): JSX.Element {
  if (mode === 'events') {
    return (
      <ManageEventsSection
        clubSlug={club.slug}
        isZh={isZh}
        onDataMutated={onDataMutated}
      />
    );
  }
  if (mode === 'qa') {
    return (
      <ManageQaSection
        clubSlug={club.slug}
        isZh={isZh}
        onDataMutated={onDataMutated}
      />
    );
  }
  return (
    <ManageAnnouncementsAndHandoverSection
      club={club}
      canManageCore={canManageCore}
      canTransferLeadership={canTransferLeadership}
      isZh={isZh}
      onDataMutated={onDataMutated}
    />
  );
}

/* ============================================================================
 * 1. 活动排期与报名签到台
 * ========================================================================== */
function ManageEventsSection({
  clubSlug,
  isZh,
  onDataMutated
}: {
  clubSlug: string;
  isZh: boolean;
  onDataMutated: () => Promise<void>;
}): JSX.Element {
  const evTitleId = useId();
  const evLocId = useId();
  const evStartId = useId();
  const evEndId = useId();
  const evMaxId = useId();
  const evVisId = useId();
  const evStatusId = useId();
  const evDescId = useId();
  const rosterCaptionId = useId();

  const [events, setEvents] = useState<ClubEventDTO[]>([]);
  const [loading, setLoading] = useState(true);

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<ClubEventDTO | null>(null);
  const [title, setTitle] = useState('');
  const [location, setLocation] = useState('');
  const [startStr, setStartStr] = useState('');
  const [endStr, setEndStr] = useState('');
  const [maxPartStr, setMaxPartStr] = useState('');
  const [visibility, setVisibility] = useState<ClubVisibility>('PUBLIC');
  const [status, setStatus] = useState<ClubEventStatus>('UPCOMING');
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);

  // 报名名册与签到抽屉
  const [rosterEvent, setRosterEvent] = useState<ClubEventDTO | null>(null);
  const [rsvps, setRsvps] = useState<ClubRsvpDTO[]>([]);
  const [rosterLoading, setRosterLoading] = useState(false);
  const [checkinBusyUid, setCheckinBusyUid] = useState<string | null>(null);

  const loadEvents = useCallback(async () => {
    if (!clubSlug) return;
    setLoading(true);
    try {
      const res = await clubsApiFetch<{ events: ClubEventDTO[] }>(
        `/api/clubs/${encodeURIComponent(clubSlug)}/events`
      );
      setEvents(res.events || []);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '加载活动失败' : 'Failed to load events'));
    } finally {
      setLoading(false);
    }
  }, [clubSlug, isZh]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const openCreateEvent = (): void => {
    const now = Date.now();
    const startDefault = now + 24 * 3600 * 1000;
    const endDefault = startDefault + 2 * 3600 * 1000;
    setEditingEvent(null);
    setTitle('');
    setLocation('');
    setStartStr(toDatetimeLocalInput(startDefault));
    setEndStr(toDatetimeLocalInput(endDefault));
    setMaxPartStr('');
    setVisibility('PUBLIC');
    setStatus('UPCOMING');
    setCoverUrl(null);
    setDescription('');
    setSheetOpen(true);
  };

  const openEditEvent = (ev: ClubEventDTO): void => {
    setEditingEvent(ev);
    setTitle(ev.title);
    setLocation(ev.location);
    setStartStr(toDatetimeLocalInput(ev.startTime));
    setEndStr(toDatetimeLocalInput(ev.endTime));
    setMaxPartStr(ev.maxParticipants !== null ? String(ev.maxParticipants) : '');
    setVisibility(ev.visibility);
    setStatus(ev.status);
    setCoverUrl(ev.coverUrl);
    setDescription(ev.description || '');
    setSheetOpen(true);
  };

  const handleSaveEvent = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (saveBusy) return;
    const startTime = new Date(startStr).getTime();
    const endTime = new Date(endStr).getTime();
    if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) {
      toast.error(isZh ? '结束时间需晚于开始时间' : 'End time must be after start time');
      return;
    }

    let maxParticipants: number | null = null;
    if (maxPartStr.trim() !== '') {
      const n = parseInt(maxPartStr.trim(), 10);
      if (!Number.isFinite(n) || n < 1) {
        toast.error(isZh ? '名额上限需为正整数，留空代表不限人数' : 'Invalid max participants');
        return;
      }
      maxParticipants = n;
    }

    setSaveBusy(true);
    try {
      await clubsApiFetch(`/api/clubs/${encodeURIComponent(clubSlug)}/events`, {
        method: editingEvent ? 'PUT' : 'POST',
        body: {
          ...(editingEvent ? { eventId: editingEvent.id, status } : {}),
          title: title.trim(),
          location: location.trim(),
          startTime,
          endTime,
          visibility,
          maxParticipants,
          coverUrl,
          description: description.trim()
        }
      });
      toast.success(
        editingEvent
          ? isZh
            ? '活动信息已更新'
            : 'Event updated'
          : isZh
          ? '新活动已发布'
          : 'Event published'
      );
      setSheetOpen(false);
      await Promise.all([loadEvents(), onDataMutated()]);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '保存失败' : 'Failed to save'));
    } finally {
      setSaveBusy(false);
    }
  };

  const openRoster = async (ev: ClubEventDTO): Promise<void> => {
    setRosterEvent(ev);
    setRosterLoading(true);
    try {
      const res = await clubsApiFetch<{ rsvps: ClubRsvpDTO[] }>(
        `/api/clubs/events/${ev.id}/rsvp`
      );
      setRsvps(res.rsvps || []);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '加载报名名单失败' : 'Failed to load roster'));
    } finally {
      setRosterLoading(false);
    }
  };

  const handleToggleCheckin = async (item: ClubRsvpDTO): Promise<void> => {
    if (!rosterEvent || checkinBusyUid) return;
    const undo = item.status === 'CHECKED_IN';
    setCheckinBusyUid(item.userId);
    try {
      const res = await clubsApiFetch<{ rsvp: ClubRsvpDTO }>(
        `/api/clubs/events/${rosterEvent.id}/checkin`,
        {
          method: 'POST',
          body: { targetUid: item.userId, undo }
        }
      );
      setRsvps((prev) => prev.map((r) => (r.userId === item.userId ? res.rsvp : r)));
      toast.success(
        undo
          ? isZh
            ? '已撤销签到状态'
            : 'Check-in reverted'
          : isZh
          ? '已登记现场签到'
          : 'Checked in'
      );
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '核销失败' : 'Check-in failed'));
    } finally {
      setCheckinBusyUid(null);
    }
  };

  return (
    <section className='rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'>
      <div className='flex flex-col justify-between gap-3 sm:flex-row sm:items-center'>
        <div>
          <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
            {isZh ? '社团活动排期与现场签到核销' : 'Events & Live Check-in Desk'}
          </h3>
          <p className='mt-0.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
            {isZh
              ? '创建公开路演或社团内训活动，查看报名名册并在现场一键签到核销。'
              : 'Schedule public or internal events, inspect RSVPs, and run live check-ins.'}
          </p>
        </div>

        <button
          type='button'
          onClick={openCreateEvent}
          className='inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-zinc-900 px-4 text-[12px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
        >
          <ClubIconPlus className='h-3.5 w-3.5' />
          <span>{isZh ? '发布社团活动' : 'New Event'}</span>
        </button>
      </div>

      {loading ? (
        <div className='mt-4 space-y-3' aria-hidden='true'>
          {Array.from({ length: 3 }).map((_, idx) => (
            <div key={idx} className='skeleton-shimmer h-24 w-full rounded-xl' />
          ))}
        </div>
      ) : events.length === 0 ? (
        <div className='mt-4 rounded-xl border border-dashed border-zinc-200 px-4 py-8 text-center text-[13px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400'>
          {isZh ? '暂未发布社团活动' : 'No events scheduled yet'}
        </div>
      ) : (
        <div className='mt-4 divide-y divide-zinc-200/80 rounded-xl border border-zinc-200/80 dark:divide-zinc-800/90 dark:border-zinc-800/90'>
          {events.map((ev) => (
            <div
              key={ev.id}
              className='flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center'
            >
              <div className='min-w-0 space-y-1'>
                <div className='flex flex-wrap items-center gap-2'>
                  <span className='text-[14px] font-semibold text-zinc-900 dark:text-zinc-100'>
                    {ev.title}
                  </span>
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 text-[11px] font-medium',
                      ev.status === 'UPCOMING' || ev.status === 'ONGOING'
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400'
                    )}
                  >
                    {getEventStatusLabel(ev.status, isZh)}
                  </span>
                  <span className='rounded-full border border-zinc-200 px-2 py-0.5 text-[11px] text-zinc-500 dark:border-zinc-700 dark:text-zinc-400'>
                    {getVisibilityLabel(ev.visibility, isZh)}
                  </span>
                </div>

                <div className='flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-zinc-500 dark:text-zinc-400'>
                  <span className='inline-flex items-center gap-1 tabular-nums'>
                    <ClubIconCalendar className='h-3.5 w-3.5' />
                    {formatClubDateTime(ev.startTime, isZh)} — {formatClubDateTime(ev.endTime, isZh)}
                  </span>
                  <span className='inline-flex items-center gap-1'>
                    <ClubIconMapPin className='h-3.5 w-3.5' />
                    {ev.location}
                  </span>
                  <span className='tabular-nums font-medium text-zinc-700 dark:text-zinc-300'>
                    {isZh ? '已报名：' : 'RSVP: '}
                    {ev.participantCount}
                    {ev.maxParticipants !== null ? ` / ${ev.maxParticipants}` : isZh ? '（不限）' : ''}
                  </span>
                </div>
              </div>

              <div className='flex shrink-0 items-center gap-2'>
                <button
                  type='button'
                  onClick={() => void openRoster(ev)}
                  className='inline-flex h-8 items-center gap-1.5 rounded-full bg-zinc-900 px-3.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                >
                  <ClubIconCheck className='h-3.5 w-3.5' />
                  <span>{isZh ? '名单与签到' : 'Roster & Check-in'}</span>
                </button>
                <button
                  type='button'
                  onClick={() => openEditEvent(ev)}
                  className='inline-flex h-8 items-center gap-1 rounded-full border border-zinc-200 bg-white px-3 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
                >
                  <ClubIconSliders className='h-3.5 w-3.5' />
                  <span>{isZh ? '编辑' : 'Edit'}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 新建 / 编辑活动模态抽屉 */}
      <ResponsiveSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title={
          editingEvent
            ? isZh
              ? '编辑社团活动'
              : 'Edit Event'
            : isZh
            ? '发布社团活动'
            : 'Create Event'
        }
      >
        <form onSubmit={handleSaveEvent} className='space-y-4'>
          <div>
            <label
              htmlFor={evTitleId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '活动主题' : 'Event Title'} <span aria-hidden='true'>*</span>
            </label>
            <input
              id={evTitleId}
              name='title'
              type='text'
              required
              maxLength={100}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={isZh ? '例如：秋季招新破冰工作坊' : 'e.g. Autumn Welcome Workshop'}
              className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
            />
          </div>

          <div>
            <label
              htmlFor={evLocId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '活动地点' : 'Location'} <span aria-hidden='true'>*</span>
            </label>
            <input
              id={evLocId}
              name='location'
              type='text'
              required
              maxLength={120}
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder={isZh ? '例如：报告厅二楼 / 体育馆副馆' : 'e.g. Auditorium 2F'}
              className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
            />
          </div>

          <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
            <div>
              <label
                htmlFor={evStartId}
                className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
              >
                {isZh ? '开始时间' : 'Start Time'} <span aria-hidden='true'>*</span>
              </label>
              <input
                id={evStartId}
                name='startTime'
                type='datetime-local'
                required
                value={startStr}
                onChange={(e) => setStartStr(e.target.value)}
                className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[16px] tabular-nums text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]'
              />
            </div>

            <div>
              <label
                htmlFor={evEndId}
                className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
              >
                {isZh ? '结束时间' : 'End Time'} <span aria-hidden='true'>*</span>
              </label>
              <input
                id={evEndId}
                name='endTime'
                type='datetime-local'
                required
                value={endStr}
                onChange={(e) => setEndStr(e.target.value)}
                className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[16px] tabular-nums text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]'
              />
            </div>
          </div>

          <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
            <div>
              <label
                htmlFor={evVisId}
                className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
              >
                {isZh ? '报名可见范围' : 'Visibility'}
              </label>
              <select
                id={evVisId}
                name='visibility'
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as ClubVisibility)}
                className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]'
              >
                <option value='PUBLIC'>{isZh ? '全校公开报名' : 'Public (All Campus)'}</option>
                <option value='MEMBERS_ONLY'>
                  {isZh ? '仅本社正式成员可报名' : 'Members Only'}
                </option>
              </select>
            </div>

            <div>
              <label
                htmlFor={evMaxId}
                className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
              >
                {isZh ? '人数上限（留空不限）' : 'Capacity (blank = unlimited)'}
              </label>
              <input
                id={evMaxId}
                name='maxParticipants'
                type='text'
                inputMode='numeric'
                value={maxPartStr}
                onChange={(e) => setMaxPartStr(e.target.value.replace(/[^\d]/g, ''))}
                placeholder={isZh ? '不限人数' : 'Unlimited'}
                className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-[16px] tabular-nums text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]'
              />
            </div>
          </div>

          {editingEvent && (
            <div>
              <label
                htmlFor={evStatusId}
                className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
              >
                {isZh ? '活动运行状态' : 'Event Status'}
              </label>
              <select
                id={evStatusId}
                name='status'
                value={status}
                onChange={(e) => setStatus(e.target.value as ClubEventStatus)}
                className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]'
              >
                <option value='UPCOMING'>{getEventStatusLabel('UPCOMING', isZh)}</option>
                <option value='ONGOING'>{getEventStatusLabel('ONGOING', isZh)}</option>
                <option value='ENDED'>{getEventStatusLabel('ENDED', isZh)}</option>
                <option value='CANCELLED'>{getEventStatusLabel('CANCELLED', isZh)}</option>
              </select>
            </div>
          )}

          <SingleImageUploader
            label={isZh ? '活动海报（选填）' : 'Event Poster (optional)'}
            value={coverUrl}
            onChange={setCoverUrl}
            uploadType='banner'
            aspectClass='aspect-[16/9] w-44'
            isZh={isZh}
          />

          <div>
            <label
              htmlFor={evDescId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '活动详情与准备说明' : 'Description'}
            </label>
            <textarea
              id={evDescId}
              name='description'
              rows={3}
              maxLength={1500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={isZh ? '说明活动流程、需携带物品或注意事项…' : 'Event agenda and notes…'}
              className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
            />
          </div>

          <div className='flex items-center justify-end gap-2 pt-2'>
            <button
              type='button'
              onClick={() => setSheetOpen(false)}
              className='rounded-full px-4 py-2 text-[13px] font-medium text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
            <button
              type='submit'
              disabled={saveBusy}
              className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
            >
              {saveBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
              <span>{isZh ? '保存活动' : 'Save Event'}</span>
            </button>
          </div>
        </form>
      </ResponsiveSheet>

      {/* 报名名册与现场核销模态框 */}
      <ResponsiveSheet
        open={Boolean(rosterEvent)}
        onClose={() => setRosterEvent(null)}
        title={
          rosterEvent
            ? isZh
              ? `报名与签到名册 · ${rosterEvent.title}`
              : `Roster · ${rosterEvent.title}`
            : ''
        }
        maxWidthClass='md:max-w-[680px]'
      >
        {rosterLoading ? (
          <div className='space-y-2.5 py-2' aria-hidden='true'>
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className='skeleton-shimmer h-12 w-full rounded-xl' />
            ))}
          </div>
        ) : rsvps.length === 0 ? (
          <div className='py-10 text-center text-[13px] text-zinc-500 dark:text-zinc-400'>
            {isZh ? '当前暂无同学报名该活动' : 'No RSVPs yet'}
          </div>
        ) : (
          <>
            {/* 移动端现场单手快速签到列表 */}
            <div className='space-y-2 sm:hidden'>
              {rsvps
                .filter((r) => r.status !== 'CANCELLED')
                .map((r) => {
                  const checkedIn = r.status === 'CHECKED_IN';
                  return (
                    <div
                      key={`m-${r.id}`}
                      className='flex items-center justify-between gap-2.5 rounded-xl border border-zinc-200/80 bg-zinc-50/40 p-3 dark:border-zinc-800/90 dark:bg-zinc-900/40'
                    >
                      <div className='flex min-w-0 items-center gap-2.5'>
                        <img
                          src={r.user.avatarUrl}
                          alt={r.user.nickname}
                          width={34}
                          height={34}
                          className='h-8 w-8 shrink-0 rounded-full object-cover'
                        />
                        <div className='min-w-0'>
                          <div className='truncate text-[13px] font-medium text-zinc-900 dark:text-zinc-100'>
                            {r.user.nickname}
                          </div>
                          <div className='truncate text-[11px] text-zinc-500'>
                            @{r.user.account}
                            {r.realNameNote ? ` · ${r.realNameNote}` : ''}
                            {r.note ? ` · ${r.note}` : ''}
                          </div>
                        </div>
                      </div>

                      <button
                        type='button'
                        disabled={checkinBusyUid === r.userId}
                        onClick={() => void handleToggleCheckin(r)}
                        className={cn(
                          'inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-[12px] font-medium transition disabled:opacity-50',
                          checkedIn
                            ? 'bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300'
                            : 'bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900'
                        )}
                      >
                        <ClubIconCheck className='h-3.5 w-3.5' />
                        <span>
                          {checkedIn
                            ? isZh
                              ? '已签到'
                              : 'Checked in'
                            : isZh
                            ? '确认签到'
                            : 'Check in'}
                        </span>
                      </button>
                    </div>
                  );
                })}
            </div>

            {/* 桌面端签到名册表格 */}
            <div
              tabIndex={0}
              role='region'
              aria-labelledby={rosterCaptionId}
              className='hidden overflow-x-auto rounded-xl border border-zinc-200/80 dark:border-zinc-800/90 sm:block'
            >
              <table className='min-w-full border-separate border-spacing-0 text-left text-[13px]'>
                <caption id={rosterCaptionId} className='sr-only'>
                  {isZh ? '活动报名与签到核销名单' : 'Event RSVP and check-in table'}
                </caption>
                <thead className='sticky top-0 z-10 bg-zinc-50 text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400'>
                  <tr>
                    <th
                      scope='col'
                      className='border-b border-zinc-200/80 px-3.5 py-2.5 dark:border-zinc-800/90'
                    >
                      {isZh ? '报名同学' : 'Attendee'}
                    </th>
                    <th
                      scope='col'
                      className='border-b border-zinc-200/80 px-3 py-2.5 dark:border-zinc-800/90'
                    >
                      {isZh ? '报名留言 / 实名备注' : 'Note'}
                    </th>
                    <th
                      scope='col'
                      className='border-b border-zinc-200/80 px-3.5 py-2.5 text-right dark:border-zinc-800/90'
                    >
                      {isZh ? '现场签到' : 'Check-in'}
                    </th>
                  </tr>
                </thead>
                <tbody className='divide-y divide-zinc-200/70 bg-white dark:divide-zinc-800/80 dark:bg-[#121215]'>
                  {rsvps
                    .filter((r) => r.status !== 'CANCELLED')
                    .map((r) => {
                      const checkedIn = r.status === 'CHECKED_IN';
                      return (
                        <tr key={r.id}>
                          <th scope='row' className='whitespace-nowrap px-3.5 py-3 font-normal'>
                            <div className='flex items-center gap-2.5'>
                              <img
                                src={r.user.avatarUrl}
                                alt={r.user.nickname}
                                width={32}
                                height={32}
                                className='h-8 w-8 rounded-full object-cover'
                              />
                              <div>
                                <div className='font-medium text-zinc-900 dark:text-zinc-100'>
                                  {r.user.nickname}
                                </div>
                                <div className='text-[11px] text-zinc-500'>@{r.user.account}</div>
                              </div>
                            </div>
                          </th>
                          <td className='max-w-[220px] px-3 py-3 text-[12px] text-zinc-600 dark:text-zinc-300'>
                            {r.realNameNote && (
                              <span className='mr-1.5 inline-block rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'>
                                {r.realNameNote}
                              </span>
                            )}
                            <span>{r.note || '—'}</span>
                          </td>
                          <td className='whitespace-nowrap px-3.5 py-3 text-right'>
                            <button
                              type='button'
                              disabled={checkinBusyUid === r.userId}
                              onClick={() => void handleToggleCheckin(r)}
                              className={cn(
                                'inline-flex h-7 items-center gap-1 rounded-full px-3 text-[12px] font-medium transition disabled:opacity-50',
                                checkedIn
                                  ? 'bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300'
                                  : 'bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900'
                              )}
                            >
                              <ClubIconCheck className='h-3 w-3' />
                              <span>
                                {checkedIn
                                  ? isZh
                                    ? '已签到（点击撤销）'
                                    : 'Checked in'
                                  : isZh
                                  ? '确认签到'
                                  : 'Check in'}
                              </span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </ResponsiveSheet>
    </section>
  );
}

/* ============================================================================
 * 2. 招新问答信箱回复台
 * ========================================================================== */
function ManageQaSection({
  clubSlug,
  isZh,
  onDataMutated
}: {
  clubSlug: string;
  isZh: boolean;
  onDataMutated: () => Promise<void>;
}): JSX.Element {
  const [questions, setQuestions] = useState<ClubQuestionDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'ALL' | 'PENDING' | 'ANSWERED' | 'HIDDEN'>('ALL');
  const [draftAnswers, setDraftAnswers] = useState<Record<number, string>>({});
  const [busyQid, setBusyQid] = useState<number | null>(null);

  const loadQuestions = useCallback(async () => {
    if (!clubSlug) return;
    setLoading(true);
    try {
      const qs = buildClubsQuery({ includeHidden: true });
      const res = await clubsApiFetch<{ questions: ClubQuestionDTO[] }>(
        `/api/clubs/${encodeURIComponent(clubSlug)}/questions${qs}`
      );
      const list = res.questions || [];
      setQuestions(list);
      const nextDrafts: Record<number, string> = {};
      for (const q of list) {
        nextDrafts[q.id] = q.answer || '';
      }
      setDraftAnswers(nextDrafts);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '加载提问箱失败' : 'Failed to load Q&A'));
    } finally {
      setLoading(false);
    }
  }, [clubSlug, isZh]);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions]);

  const handleManageQuestion = async (
    qid: number,
    payload: { answer?: string; isPinned?: boolean; status?: 'PENDING' | 'ANSWERED' | 'HIDDEN' }
  ): Promise<void> => {
    if (busyQid) return;
    setBusyQid(qid);
    try {
      const res = await clubsApiFetch<{ question: ClubQuestionDTO }>(
        `/api/clubs/${encodeURIComponent(clubSlug)}/questions/${qid}/answer`,
        {
          method: 'POST',
          body: payload
        }
      );
      setQuestions((prev) => prev.map((q) => (q.id === qid ? res.question : q)));
      toast.success(isZh ? '问答状态已更新' : 'Updated');
      await onDataMutated();
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '操作失败' : 'Action failed'));
    } finally {
      setBusyQid(null);
    }
  };

  const filtered = questions.filter((q) => (filter === 'ALL' ? true : q.status === filter));

  return (
    <section className='rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'>
      <div className='flex flex-col justify-between gap-3 sm:flex-row sm:items-center'>
        <div>
          <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
            {isZh ? '招新问答信箱回复台' : 'Q&A Inbox & FAQ Desk'}
          </h3>
          <p className='mt-0.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
            {isZh
              ? '未回答的提问仅管理组可见；提交解答后将自动公开至社团问答栏，并可置顶为招新 FAQ。'
              : 'Unanswered questions remain private until answered. Pin helpful answers as FAQ.'}
          </p>
        </div>

        <div className='flex items-center gap-1 rounded-full bg-zinc-100 p-1 dark:bg-zinc-900'>
          {(
            [
              ['ALL', isZh ? '全部' : 'All'],
              ['PENDING', isZh ? '待回复' : 'Pending'],
              ['ANSWERED', isZh ? '已公开' : 'Answered'],
              ['HIDDEN', isZh ? '已折叠' : 'Hidden']
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type='button'
              onClick={() => setFilter(key)}
              className={cn(
                'rounded-full px-3 py-1 text-[12px] font-medium transition',
                filter === key
                  ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className='mt-4 space-y-3' aria-hidden='true'>
          {Array.from({ length: 3 }).map((_, idx) => (
            <div key={idx} className='skeleton-shimmer h-28 w-full rounded-xl' />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className='mt-4 rounded-xl border border-dashed border-zinc-200 px-4 py-8 text-center text-[13px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400'>
          {isZh ? '当前筛选下暂无提问记录' : 'No questions in this filter'}
        </div>
      ) : (
        <div className='mt-4 space-y-3.5'>
          {filtered.map((q) => {
            const inputId = `qa-reply-${q.id}`;
            const draft = draftAnswers[q.id] ?? '';
            return (
              <div
                key={q.id}
                className='rounded-xl border border-zinc-200/80 bg-zinc-50/50 p-4 dark:border-zinc-800/90 dark:bg-zinc-900/40'
              >
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <div className='flex flex-wrap items-center gap-2 text-[12px]'>
                    <span className='font-medium text-zinc-700 dark:text-zinc-300'>
                      {q.isAnonymous || !q.asker
                        ? isZh
                          ? '匿名同学提问'
                          : 'Anonymous Student'
                        : `${q.asker.nickname} (@${q.asker.account})`}
                    </span>
                    <span className='text-zinc-400'>
                      · {formatClubRelativeTime(q.createdAt, isZh)}
                    </span>
                    {q.status === 'PENDING' && (
                      <span className='rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300'>
                        {isZh ? '待解答' : 'Pending'}
                      </span>
                    )}
                    {q.status === 'HIDDEN' && (
                      <span className='rounded-full bg-zinc-200 px-2 py-0.5 text-[10px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'>
                        {isZh ? '已隐藏' : 'Hidden'}
                      </span>
                    )}
                    {q.isPinned && (
                      <span className='inline-flex items-center gap-1 rounded-full bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'>
                        <ClubIconPin className='h-2.5 w-2.5' />
                        FAQ
                      </span>
                    )}
                  </div>

                  <div className='flex items-center gap-1.5'>
                    {q.status === 'ANSWERED' && (
                      <button
                        type='button'
                        disabled={busyQid === q.id}
                        onClick={() =>
                          void handleManageQuestion(q.id, { isPinned: !q.isPinned })
                        }
                        className='rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
                      >
                        {q.isPinned
                          ? isZh
                            ? '取消置顶'
                            : 'Unpin FAQ'
                          : isZh
                          ? '置顶为 FAQ'
                          : 'Pin as FAQ'}
                      </button>
                    )}

                    <button
                      type='button'
                      disabled={busyQid === q.id}
                      onClick={() =>
                        void handleManageQuestion(q.id, {
                          status:
                            q.status === 'HIDDEN'
                              ? q.answer
                                ? 'ANSWERED'
                                : 'PENDING'
                              : 'HIDDEN'
                        })
                      }
                      className='rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-600 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
                    >
                      {q.status === 'HIDDEN'
                        ? isZh
                          ? '恢复展示'
                          : 'Restore'
                        : isZh
                        ? '隐藏提问'
                        : 'Hide'}
                    </button>
                  </div>
                </div>

                <p className='mt-2 text-[14px] font-medium leading-relaxed text-zinc-900 dark:text-zinc-100'>
                  Q: {q.question}
                </p>

                <div className='mt-3 space-y-2'>
                  <label htmlFor={inputId} className='sr-only'>
                    {isZh ? '回复提问' : 'Answer question'}
                  </label>
                  <textarea
                    id={inputId}
                    rows={2}
                    maxLength={1200}
                    value={draft}
                    onChange={(e) =>
                      setDraftAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                    }
                    placeholder={
                      isZh
                        ? '输入官方回复内容（保存后将公开展示在社团问答专栏）…'
                        : 'Write an official answer to publish on the club Q&A tab…'
                    }
                    className='w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]'
                  />
                  <div className='flex justify-end'>
                    <button
                      type='button'
                      disabled={busyQid === q.id || !draft.trim()}
                      onClick={() =>
                        void handleManageQuestion(q.id, {
                          answer: draft.trim(),
                          status: 'ANSWERED'
                        })
                      }
                      className='inline-flex h-8 items-center gap-1.5 rounded-full bg-zinc-900 px-4 text-[12px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                    >
                      {busyQid === q.id && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                      <span>
                        {q.answer
                          ? isZh
                            ? '更新回复'
                            : 'Update Answer'
                          : isZh
                          ? '提交解答并公开'
                          : 'Publish Answer'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* ============================================================================
 * 3. 强提醒内部通知、阅读回执追踪与社长换届移交
 * ========================================================================== */
function ManageAnnouncementsAndHandoverSection({
  club,
  canManageCore,
  canTransferLeadership,
  isZh,
  onDataMutated
}: {
  club: ClubDetailDTO;
  canManageCore: boolean;
  canTransferLeadership: boolean;
  isZh: boolean;
  onDataMutated: () => Promise<void>;
}): JSX.Element {
  const noticeTitleId = useId();
  const noticeTimeId = useId();
  const noticeLocId = useId();
  const noticeContentId = useId();
  const noticePinId = useId();
  const noticePopupId = useId();
  const nextLeaderSelectId = useId();
  const confirmClubNameId = useId();

  const [announcements, setAnnouncements] = useState<ClubAnnouncementDTO[]>([]);
  const [loading, setLoading] = useState(true);

  const [title, setTitle] = useState('');
  const [eventTime, setEventTime] = useState('');
  const [eventLocation, setEventLocation] = useState('');
  const [content, setContent] = useState('');
  const [isPinned, setIsPinned] = useState(true);
  const [isPopup, setIsPopup] = useState(false);
  const [publishBusy, setPublishBusy] = useState(false);

  // 阅读回执详情模态框
  const [receiptModalOpen, setReceiptModalOpen] = useState(false);
  const [receiptData, setReceiptData] = useState<ClubReceiptSummaryDTO | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptTab, setReceiptTab] = useState<'unread' | 'read'>('unread');

  // 社长换届移交
  const [formalMembers, setFormalMembers] = useState<ClubMemberDTO[]>([]);
  const [targetLeaderUid, setTargetLeaderUid] = useState('');
  const [handoverModalOpen, setHandoverModalOpen] = useState(false);
  const [confirmNameInput, setConfirmNameInput] = useState('');
  const [handoverBusy, setHandoverBusy] = useState(false);

  const loadAnnouncements = useCallback(async () => {
    if (!club.slug) return;
    setLoading(true);
    try {
      const res = await clubsApiFetch<{ announcements: ClubAnnouncementDTO[] }>(
        `/api/clubs/${encodeURIComponent(club.slug)}/announcements`
      );
      setAnnouncements(res.announcements || []);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '加载内部通知失败' : 'Failed to load notices'));
    } finally {
      setLoading(false);
    }
  }, [club.slug, isZh]);

  const loadFormalMembersForHandover = useCallback(async () => {
    if (!canTransferLeadership || !club.slug) return;
    try {
      const res = await clubsApiFetch<{ members: ClubMemberDTO[] }>(
        `/api/clubs/${encodeURIComponent(club.slug)}/members`
      );
      const candidates = (res.members || []).filter((m) => m.memberRole !== 'LEADER');
      setFormalMembers(candidates);
      if (candidates.length > 0 && !targetLeaderUid) {
        setTargetLeaderUid(candidates[0].userId);
      }
    } catch {
      // 忽略候选列表静默异常
    }
  }, [canTransferLeadership, club.slug, targetLeaderUid]);

  useEffect(() => {
    void loadAnnouncements();
    void loadFormalMembersForHandover();
  }, [loadAnnouncements, loadFormalMembersForHandover]);

  const handlePublishNotice = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!canManageCore || publishBusy) return;
    if (!title.trim() || !content.trim()) {
      toast.error(isZh ? '请填写通知标题与正文' : 'Title and content are required');
      return;
    }

    setPublishBusy(true);
    try {
      await clubsApiFetch(`/api/clubs/${encodeURIComponent(club.slug)}/announcements`, {
        method: 'POST',
        body: {
          title: title.trim(),
          content: content.trim(),
          eventTime: eventTime.trim() || null,
          eventLocation: eventLocation.trim() || null,
          isPinned,
          isPopup
        }
      });
      toast.success(
        isPopup
          ? isZh
            ? '强提醒弹窗通知已下发给全体正式成员'
            : 'Mandatory popup notice sent'
          : isZh
          ? '内部通知已发布'
          : 'Internal notice published'
      );
      setTitle('');
      setEventTime('');
      setEventLocation('');
      setContent('');
      setIsPopup(false);
      await Promise.all([loadAnnouncements(), onDataMutated()]);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '发布失败' : 'Failed to publish'));
    } finally {
      setPublishBusy(false);
    }
  };

  const openReceiptsInspector = async (aid: number): Promise<void> => {
    setReceiptModalOpen(true);
    setReceiptLoading(true);
    setReceiptTab('unread');
    try {
      const res = await clubsApiFetch<{ receipts: ClubReceiptSummaryDTO }>(
        `/api/clubs/announcements/${aid}/receipts`
      );
      setReceiptData(res.receipts);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '加载阅读回执失败' : 'Failed to load receipts'));
      setReceiptModalOpen(false);
    } finally {
      setReceiptLoading(false);
    }
  };

  const handleExecuteHandover = async (): Promise<void> => {
    if (!targetLeaderUid || handoverBusy) return;
    if (confirmNameInput.trim() !== club.name.trim()) {
      toast.error(isZh ? '输入的社团名称不一致，请核对' : 'Club name does not match');
      return;
    }

    setHandoverBusy(true);
    try {
      await clubsApiFetch(`/api/clubs/${encodeURIComponent(club.slug)}/transfer-leadership`, {
        method: 'POST',
        body: { targetUid: targetLeaderUid }
      });
      toast.success(
        isZh
          ? '社团长职务已完成换届移交，您已自动转为副社长'
          : 'Leadership transferred successfully'
      );
      setHandoverModalOpen(false);
      setConfirmNameInput('');
      await onDataMutated();
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '移交失败' : 'Handover failed'));
    } finally {
      setHandoverBusy(false);
    }
  };

  const selectedCandidate = formalMembers.find((m) => m.userId === targetLeaderUid) || null;

  return (
    <div className='space-y-6'>
      {/* 下发内部通知与强提醒弹窗 */}
      {canManageCore && (
        <form
          onSubmit={handlePublishNotice}
          className='space-y-4 rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'
        >
          <div className='flex items-center gap-2'>
            <ClubIconBell className='h-4 w-4 text-zinc-700 dark:text-zinc-300' />
            <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
              {isZh ? '发布社团内部通知 / 强提醒阻断弹窗' : 'Publish Internal Notice & Popup'}
            </h3>
          </div>

          <div>
            <label
              htmlFor={noticeTitleId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '通知标题' : 'Notice Title'} <span aria-hidden='true'>*</span>
            </label>
            <input
              id={noticeTitleId}
              name='title'
              type='text'
              required
              maxLength={100}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                isZh
                  ? '例如：本周五社团联排全员考勤通知'
                  : 'e.g. Mandatory Friday Rehearsal Notice'
              }
              className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
            />
          </div>

          <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
            <div>
              <label
                htmlFor={noticeTimeId}
                className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
              >
                {isZh ? '集合 / 截止时间（选填）' : 'Schedule / Deadline (optional)'}
              </label>
              <input
                id={noticeTimeId}
                name='eventTime'
                type='text'
                maxLength={80}
                value={eventTime}
                onChange={(e) => setEventTime(e.target.value)}
                placeholder={isZh ? '例如：周五 16:45 准时签到' : 'e.g. Friday 16:45 sharp'}
                className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]'
              />
            </div>

            <div>
              <label
                htmlFor={noticeLocId}
                className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
              >
                {isZh ? '集合地点（选填）' : 'Location (optional)'}
              </label>
              <input
                id={noticeLocId}
                name='eventLocation'
                type='text'
                maxLength={80}
                value={eventLocation}
                onChange={(e) => setEventLocation(e.target.value)}
                placeholder={isZh ? '例如：艺术楼 202 排练厅' : 'e.g. Arts Building Room 202'}
                className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]'
              />
            </div>
          </div>

          <div>
            <label
              htmlFor={noticeContentId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '通知正文' : 'Notice Content'} <span aria-hidden='true'>*</span>
            </label>
            <textarea
              id={noticeContentId}
              name='content'
              rows={3}
              required
              maxLength={2000}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={
                isZh
                  ? '清晰说明事项安排、请假方式或材料提交要求…'
                  : 'Provide detailed instructions for club members…'
              }
              className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] leading-relaxed text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
            />
          </div>

          <div className='flex flex-col gap-2.5 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/60'>
            <div className='flex items-center gap-2'>
              <input
                id={noticePinId}
                type='checkbox'
                checked={isPinned}
                onChange={(e) => setIsPinned(e.target.checked)}
                className='h-4 w-4 rounded border-zinc-300 accent-zinc-900 dark:border-zinc-700 dark:accent-zinc-100'
              />
              <label
                htmlFor={noticePinId}
                className='cursor-pointer text-[13px] font-medium text-zinc-800 dark:text-zinc-200'
              >
                {isZh ? '置顶在社团「内部空间」通知栏顶部' : 'Pin at the top of Internal Space'}
              </label>
            </div>

            <div className='flex items-start gap-2'>
              <input
                id={noticePopupId}
                type='checkbox'
                checked={isPopup}
                onChange={(e) => setIsPopup(e.target.checked)}
                className='mt-0.5 h-4 w-4 rounded border-zinc-300 accent-zinc-900 dark:border-zinc-700 dark:accent-zinc-100'
              />
              <label
                htmlFor={noticePopupId}
                className='cursor-pointer text-[13px] font-medium text-zinc-800 dark:text-zinc-200'
              >
                <span>
                  {isZh
                    ? '启用强提醒阻断弹窗（不限频次）：成员访问社团页时自动弹出，须点击「我已知晓」登记实名回执'
                    : 'Enable mandatory blocking popup with read-receipt tracking'}
                </span>
              </label>
            </div>
          </div>

          <div className='flex justify-end'>
            <button
              type='submit'
              disabled={publishBusy}
              className='inline-flex h-9 items-center gap-1.5 rounded-full bg-zinc-900 px-5 text-[13px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
            >
              {publishBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
              <span>{isZh ? '立即下发通知' : 'Publish Notice'}</span>
            </button>
          </div>
        </form>
      )}

      {/* 历史通知与已读 / 未读回执看板 */}
      <section className='rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'>
        <div>
          <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
            {isZh ? '通知历史与实名知晓回执台账' : 'Published Notices & Read Receipts'}
          </h3>
          <p className='mt-0.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
            {isZh
              ? '实时查看每条内部通知的已读进度，精确核对尚未确认知晓的社团成员名单。'
              : 'Inspect real-time read rates and see which members have not acknowledged yet.'}
          </p>
        </div>

        {loading ? (
          <div className='mt-4 space-y-2.5' aria-hidden='true'>
            {Array.from({ length: 2 }).map((_, i) => (
              <div key={i} className='skeleton-shimmer h-20 w-full rounded-xl' />
            ))}
          </div>
        ) : announcements.length === 0 ? (
          <div className='mt-4 rounded-xl border border-dashed border-zinc-200 px-4 py-8 text-center text-[13px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400'>
            {isZh ? '尚未发布任何社团内部通知' : 'No internal notices yet'}
          </div>
        ) : (
          <div className='mt-4 divide-y divide-zinc-200/80 rounded-xl border border-zinc-200/80 dark:divide-zinc-800/90 dark:border-zinc-800/90'>
            {announcements.map((a) => {
              const rate =
                a.totalMembers > 0 ? Math.min(100, Math.round((a.ackCount / a.totalMembers) * 100)) : 100;
              return (
                <div
                  key={a.id}
                  className='flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center'
                >
                  <div className='min-w-0 flex-1 space-y-1.5'>
                    <div className='flex flex-wrap items-center gap-2'>
                      <span className='text-[14px] font-semibold text-zinc-900 dark:text-zinc-100'>
                        {a.title}
                      </span>
                      {a.isPopup && (
                        <span className='rounded-full bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'>
                          {isZh ? '强提醒弹窗' : 'Mandatory Popup'}
                        </span>
                      )}
                      <span className='text-[11px] text-zinc-400'>
                        · {formatClubDateTime(a.createdAt, isZh)}
                      </span>
                    </div>

                    <p className='line-clamp-2 text-[12px] text-zinc-600 dark:text-zinc-300'>
                      {a.content}
                    </p>

                    <div className='flex items-center gap-3 pt-0.5'>
                      <div className='h-1.5 w-32 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800'>
                        <div
                          className='h-full rounded-full bg-zinc-900 transition-all dark:bg-zinc-100'
                          style={{ width: `${rate}%` }}
                        />
                      </div>
                      <span className='tabular-nums text-[11px] font-medium text-zinc-500 dark:text-zinc-400'>
                        {isZh
                          ? `已知晓 ${a.ackCount} / ${a.totalMembers} (${rate}%)`
                          : `${a.ackCount} / ${a.totalMembers} read (${rate}%)`}
                      </span>
                    </div>
                  </div>

                  <button
                    type='button'
                    onClick={() => void openReceiptsInspector(a.id)}
                    className='inline-flex h-8 shrink-0 items-center rounded-full border border-zinc-200 bg-white px-3.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
                  >
                    {isZh ? '查看回执明细' : 'Inspect Receipts'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 社团长换届移交专区（仅现任社长或系统超管可见） */}
      {canTransferLeadership && (
        <section className='rounded-2xl border border-amber-300/60 bg-amber-50/40 p-5 dark:border-amber-500/30 dark:bg-amber-950/15'>
          <div className='flex items-start gap-2.5'>
            <ClubIconSwitchHorizontal className='mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400' />
            <div className='min-w-0 flex-1 space-y-1'>
              <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
                {isZh ? '社团长换届移交（高敏权限操作）' : 'Club Leadership Handover'}
              </h3>
              <p className='text-[12px] leading-relaxed text-zinc-600 dark:text-zinc-300'>
                {isZh
                  ? '学年末换届或毕业交接时，可将最高社团长权限移交给本社任意一位正式成员。移交完成后，新任社长立即接管全部权限，原社团长自动保留「副社长」身份作为顾问。'
                  : 'Transfer full Club President authority to another active member. The outgoing president automatically transitions to Vice President.'}
              </p>
            </div>
          </div>

          {formalMembers.length === 0 ? (
            <p className='mt-3 text-[12px] text-zinc-500 dark:text-zinc-400'>
              {isZh
                ? '当前除现任社长外暂无其他正式成员。请先邀请接任同学加入本社团后再执行换届。'
                : 'No other active members available yet. Invite the incoming president to join the club first.'}
            </p>
          ) : (
            <div className='mt-4 flex flex-col gap-3 sm:flex-row sm:items-end'>
              <div className='flex-1'>
                <label
                  htmlFor={nextLeaderSelectId}
                  className='block text-[12px] font-medium text-zinc-700 dark:text-zinc-300'
                >
                  {isZh ? '选择接任社团长的正式成员' : 'Select Incoming President'}
                </label>
                <select
                  id={nextLeaderSelectId}
                  value={targetLeaderUid}
                  onChange={(e) => setTargetLeaderUid(e.target.value)}
                  className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[13px]'
                >
                  {formalMembers.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.user.nickname} (@{m.user.account}) ·{' '}
                      {m.titleLabel || getMemberRoleLabel(m.memberRole, isZh)}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type='button'
                onClick={() => {
                  setConfirmNameInput('');
                  setHandoverModalOpen(true);
                }}
                className='inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full bg-zinc-900 px-5 text-[13px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
              >
                <ClubIconSwitchHorizontal className='h-3.5 w-3.5' />
                <span>{isZh ? '发起换届移交…' : 'Initiate Handover…'}</span>
              </button>
            </div>
          )}
        </section>
      )}

      {/* 阅读回执明细抽屉 */}
      <ResponsiveSheet
        open={receiptModalOpen}
        onClose={() => setReceiptModalOpen(false)}
        title={
          receiptData
            ? `${isZh ? '回执明细 · ' : 'Receipts · '}${receiptData.title}`
            : isZh
            ? '阅读回执明细'
            : 'Read Receipts'
        }
        maxWidthClass='md:max-w-[560px]'
      >
        {receiptLoading || !receiptData ? (
          <div className='space-y-2.5 py-2' aria-hidden='true'>
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className='skeleton-shimmer h-11 w-full rounded-xl' />
            ))}
          </div>
        ) : (
          <div className='space-y-4'>
            <div className='flex items-center gap-2 rounded-full bg-zinc-100 p-1 dark:bg-zinc-900'>
              <button
                type='button'
                onClick={() => setReceiptTab('unread')}
                className={cn(
                  'flex-1 rounded-full py-1.5 tabular-nums text-[12px] font-medium transition',
                  receiptTab === 'unread'
                    ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-500 dark:text-zinc-400'
                )}
              >
                {isZh
                  ? `未读成员 (${receiptData.unreadMembers.length})`
                  : `Unread (${receiptData.unreadMembers.length})`}
              </button>
              <button
                type='button'
                onClick={() => setReceiptTab('read')}
                className={cn(
                  'flex-1 rounded-full py-1.5 tabular-nums text-[12px] font-medium transition',
                  receiptTab === 'read'
                    ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-500 dark:text-zinc-400'
                )}
              >
                {isZh
                  ? `已确认知晓 (${receiptData.readMembers.length})`
                  : `Acknowledged (${receiptData.readMembers.length})`}
              </button>
            </div>

            {(receiptTab === 'unread' ? receiptData.unreadMembers : receiptData.readMembers)
              .length === 0 ? (
              <div className='py-8 text-center text-[13px] text-zinc-500 dark:text-zinc-400'>
                {receiptTab === 'unread'
                  ? isZh
                    ? '全体正式成员均已确认知晓'
                    : 'Every active member has acknowledged this notice'
                  : isZh
                  ? '暂无人确认知晓'
                  : 'No acknowledgements yet'}
              </div>
            ) : (
              <div className='divide-y divide-zinc-200/80 rounded-xl border border-zinc-200/80 dark:divide-zinc-800/90 dark:border-zinc-800/90'>
                {(receiptTab === 'unread'
                  ? receiptData.unreadMembers
                  : receiptData.readMembers
                ).map((item) => (
                  <div
                    key={item.userId}
                    className='flex items-center justify-between gap-3 px-3.5 py-2.5'
                  >
                    <div className='flex min-w-0 items-center gap-2.5'>
                      <img
                        src={item.user.avatarUrl}
                        alt={item.user.nickname}
                        width={30}
                        height={30}
                        className='h-7 w-7 shrink-0 rounded-full object-cover'
                      />
                      <div className='min-w-0'>
                        <div className='truncate text-[13px] font-medium text-zinc-900 dark:text-zinc-100'>
                          {item.user.nickname}
                          {item.realNameNote && (
                            <span className='ml-1.5 text-[11px] font-normal text-zinc-500'>
                              ({item.realNameNote})
                            </span>
                          )}
                        </div>
                        <div className='text-[11px] text-zinc-400'>@{item.user.account}</div>
                      </div>
                    </div>

                    <span className='shrink-0 tabular-nums text-[11px] text-zinc-500 dark:text-zinc-400'>
                      {item.readAt
                        ? formatClubDateTime(item.readAt, isZh)
                        : isZh
                        ? '尚未确认'
                        : 'Pending'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </ResponsiveSheet>

      {/* 换届移交二次校验弹窗 */}
      <ResponsiveSheet
        open={handoverModalOpen}
        onClose={() => setHandoverModalOpen(false)}
        title={isZh ? '确认移交社团长权限' : 'Confirm Leadership Handover'}
        maxWidthClass='md:max-w-[460px]'
      >
        <div className='space-y-4'>
          <p className='text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300'>
            {isZh
              ? `即将把「${club.name}」社团长职务移交给 ${
                  selectedCandidate
                    ? `${selectedCandidate.user.nickname} (@${selectedCandidate.user.account})`
                    : ''
                }。请输入社团全称「${club.name}」以确认本次换届：`
              : `Type the exact club name "${club.name}" to confirm transferring Club President authority:`}
          </p>

          <div>
            <label htmlFor={confirmClubNameId} className='sr-only'>
              {club.name}
            </label>
            <input
              id={confirmClubNameId}
              type='text'
              autoComplete='off'
              value={confirmNameInput}
              onChange={(e) => setConfirmNameInput(e.target.value)}
              placeholder={club.name}
              className='w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
            />
          </div>

          <div className='flex items-center justify-end gap-2 pt-1'>
            <button
              type='button'
              autoFocus
              onClick={() => setHandoverModalOpen(false)}
              className='rounded-full border border-zinc-200 bg-white px-4 py-2 text-[13px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
            >
              {isZh ? '取消移交' : 'Cancel'}
            </button>
            <button
              type='button'
              disabled={handoverBusy || confirmNameInput.trim() !== club.name.trim()}
              onClick={() => void handleExecuteHandover()}
              className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900'
            >
              {handoverBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
              <span>{isZh ? '确认完成换届' : 'Confirm Handover'}</span>
            </button>
          </div>
        </div>
      </ResponsiveSheet>
    </div>
  );
}
