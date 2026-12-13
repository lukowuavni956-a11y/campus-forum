// src/components/clubs/club-application-sheet.tsx
import { useEffect, useId, useState } from 'react';
import toast from 'react-hot-toast';
import { clubsApiFetch } from '@lib/clubs/client';
import {
  CAMPUS_DIVISIONS,
  MAX_CLUB_CATEGORY_LENGTH,
  getCampusDivisionLabel,
  getApplicationStatusLabel,
  formatClubDateTime
} from '@lib/clubs/i18n';
import { ClubCategoryPicker } from './club-identity';
import { ResponsiveSheet } from './responsive-sheet';
import { SingleImageUploader, MultiImageUploader } from './media-uploader';
import { ClubIconSpinner } from './icons';
import type {
  ClubCategory,
  CampusDivision,
  ClubSummaryDTO,
  ClubApplicationDTO
} from '@lib/clubs/types';
import type { FormEvent } from 'react';

interface ClubApplicationSheetProps {
  open: boolean;
  onClose: () => void;
  isZh: boolean;
  targetClub?: ClubSummaryDTO | null;
  onSubmitted?: () => void;
}

export function ClubApplicationSheet({
  open,
  onClose,
  isZh,
  targetClub = null,
  onSubmitted
}: ClubApplicationSheetProps): JSX.Element {
  const nameId = useId();
  const nameEnId = useId();
  const divId = useId();
  const bioId = useId();
  const schedId = useId();
  const locId = useId();
  const contactId = useId();

  const [clubName, setClubName] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [category, setCategory] = useState<ClubCategory>('ACADEMIC');
  const [campusDivision, setCampusDivision] = useState<CampusDivision>('ALL');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [bio, setBio] = useState('');
  const [scheduleInfo, setScheduleInfo] = useState('');
  const [locationInfo, setLocationInfo] = useState('');
  const [contactNote, setContactNote] = useState('');
  const [proofImages, setProofImages] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const [myApps, setMyApps] = useState<ClubApplicationDTO[]>([]);

  useEffect(() => {
    if (!open) return;
    if (targetClub) {
      setClubName(targetClub.name);
      setNameEn(targetClub.nameEn || '');
      setCategory(targetClub.category);
      setCampusDivision(targetClub.campusDivision);
      setAvatarUrl(targetClub.avatarUrl);
      setBio(targetClub.bio || '');
      setScheduleInfo(targetClub.scheduleInfo || '');
      setLocationInfo(targetClub.locationInfo || '');
    } else {
      setClubName('');
      setNameEn('');
      setCategory('ACADEMIC');
      setCampusDivision('ALL');
      setAvatarUrl(null);
      setBio('');
      setScheduleInfo('');
      setLocationInfo('');
    }
    setContactNote('');
    setProofImages([]);

    clubsApiFetch<{ success: true; applications: ClubApplicationDTO[] }>(
      '/api/clubs/applications'
    )
      .then((res) => setMyApps(res.applications || []))
      .catch(() => setMyApps([]));
  }, [open, targetClub]);

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const formEl = e.currentTarget as HTMLFormElement | null;
    if (!clubName.trim()) {
      document.getElementById(nameId)?.focus();
      toast.error(isZh ? '请填写社团中文名称' : 'Club name is required');
      return;
    }
    const cleanedCategory = category.trim().replace(/\s+/g, ' ');
    if (!cleanedCategory || cleanedCategory.length > MAX_CLUB_CATEGORY_LENGTH) {
      formEl?.querySelector<HTMLInputElement>('input[name="customCategory"]')?.focus();
      toast.error(
        isZh
          ? `请选择社团分类或输入 1–${MAX_CLUB_CATEGORY_LENGTH} 字以内的自定义分类`
          : `Category must be 1–${MAX_CLUB_CATEGORY_LENGTH} characters`
      );
      return;
    }
    if (!contactNote.trim()) {
      document.getElementById(contactId)?.focus();
      toast.error(isZh ? '请填写申请人班级实名与联系方式' : 'Contact info is required');
      return;
    }

    setSubmitting(true);
    try {
      await clubsApiFetch('/api/clubs/applications', {
        method: 'POST',
        body: {
          targetClubId: targetClub ? targetClub.id : null,
          clubName: clubName.trim(),
          nameEn: nameEn.trim() || null,
          category: cleanedCategory,
          campusDivision,
          avatarUrl,
          bio: bio.trim(),
          scheduleInfo: scheduleInfo.trim() || null,
          locationInfo: locationInfo.trim() || null,
          contactNote: contactNote.trim(),
          proofImages
        }
      });
      toast.success(
        targetClub
          ? isZh
            ? '社团认领申请已提交，等待管理员核验'
            : 'Claim request submitted for review'
          : isZh
          ? '新社团入驻申请已提交，等待管理员核验'
          : 'Club application submitted for review'
      );
      onSubmitted?.();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '提交失败' : 'Submission failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ResponsiveSheet
      open={open}
      onClose={onClose}
      title={
        targetClub
          ? isZh
            ? `认领社团：${targetClub.name}`
            : `Claim Club: ${targetClub.name}`
          : isZh
          ? '申请社团入驻'
          : 'Apply to Register a Club'
      }
      subtitle={
        targetClub
          ? isZh
            ? '核验通过后您将自动成为该社团的正式社团长并解锁独立管理工作台'
            : 'Once verified, you will become the official President of this club'
          : isZh
          ? '提交社团基础档案与指导老师/团委证明材料，管理员审批后立即开通主页与管理后台'
          : 'Submit club details and verification proof to launch an official club workspace'
      }
      maxWidthClass='md:max-w-[580px]'
    >
      <form onSubmit={handleSubmit} className='space-y-4'>
        <div className='grid grid-cols-1 gap-3.5 sm:grid-cols-2'>
          <div>
            <label
              htmlFor={nameId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '社团中文名称 *' : 'Club Name (ZH) *'}
            </label>
            <input
              id={nameId}
              type='text'
              required
              readOnly={Boolean(targetClub)}
              value={clubName}
              onChange={(e) => setClubName(e.target.value)}
              maxLength={80}
              placeholder={isZh ? '如：星海天文社…' : 'e.g. Astronomy Society…'}
              className='mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none read-only:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:read-only:bg-zinc-800/60 sm:text-[13px]'
            />
          </div>

          <div>
            <label
              htmlFor={nameEnId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '英文简称（选填，用于生成专属短链）' : 'English Name (Optional)'}
            </label>
            <input
              id={nameEnId}
              type='text'
              value={nameEn}
              onChange={(e) => setNameEn(e.target.value)}
              maxLength={100}
              autoComplete='off'
              spellCheck={false}
              placeholder='Astronomy Club…'
              className='mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 sm:text-[13px]'
            />
          </div>
        </div>

        <ClubCategoryPicker
          value={category}
          onChange={setCategory}
          isZh={isZh}
          label={isZh ? '社团分类（可选预设或自定义）' : 'Category (Preset or Custom)'}
        />

        <div>
          <label
            htmlFor={divId}
            className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
          >
            {isZh ? '覆盖学部范围' : 'Campus Division'}
          </label>
          <select
            id={divId}
            value={campusDivision}
            onChange={(e) => setCampusDivision(e.target.value as CampusDivision)}
            className='mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[16px] text-zinc-900 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 sm:text-[13px]'
          >
            {CAMPUS_DIVISIONS.map((d) => (
              <option key={d} value={d}>
                {getCampusDivisionLabel(d, isZh)}
              </option>
            ))}
          </select>
        </div>

        <SingleImageUploader
          label={isZh ? '社团超椭圆标志（选填）' : 'Club Squircle Logo (Optional)'}
          value={avatarUrl}
          onChange={setAvatarUrl}
          uploadType='avatar'
          aspectClass='h-16 w-16'
          squircle
          isZh={isZh}
          hint={isZh ? '建议使用正方形高清图标，展示时自动裁切为 22% 超椭圆' : 'Square logo recommended'}
        />

        <div>
          <label
            htmlFor={bioId}
            className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
          >
            {isZh ? '社团简介与活动主旨' : 'Club Introduction'}
          </label>
          <textarea
            id={bioId}
            rows={3}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            maxLength={1200}
            placeholder={isZh ? '简要介绍社团核心方向、日常内容与特色成果…' : 'Describe club activities and goals…'}
            className='mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 sm:text-[13px]'
          />
        </div>

        <div className='grid grid-cols-1 gap-3.5 sm:grid-cols-2'>
          <div>
            <label
              htmlFor={schedId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '常规活动时间（选填）' : 'Regular Schedule (Optional)'}
            </label>
            <input
              id={schedId}
              type='text'
              value={scheduleInfo}
              onChange={(e) => setScheduleInfo(e.target.value)}
              maxLength={120}
              placeholder={isZh ? '如：每周五 16:30–18:00…' : 'e.g. Fridays 16:30–18:00…'}
              className='mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 sm:text-[13px]'
            />
          </div>

          <div>
            <label
              htmlFor={locId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '常驻活动场地（选填）' : 'Location (Optional)'}
            </label>
            <input
              id={locId}
              type='text'
              value={locationInfo}
              onChange={(e) => setLocationInfo(e.target.value)}
              maxLength={120}
              placeholder={isZh ? '如：实验楼 B305…' : 'e.g. Lab Building B305…'}
              className='mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 sm:text-[13px]'
            />
          </div>
        </div>

        <div>
          <label
            htmlFor={contactId}
            className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
          >
            {isZh ? '申请人班级实名与核验说明 *' : 'Applicant Class, Real Name & Contact *'}
          </label>
          <input
            id={contactId}
            type='text'
            required
            value={contactNote}
            onChange={(e) => setContactNote(e.target.value)}
            maxLength={160}
            placeholder={isZh ? '如：高二 5 班 陈宇 现任社长（仅系统管理员核验可见）…' : 'Class, real name & role (visible to system admin only)…'}
            className='mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 sm:text-[13px]'
          />
        </div>

        <MultiImageUploader
          label={isZh ? '证明材料图片（选填，如社团批复单、活动现场照）' : 'Verification Photos (Optional)'}
          urls={proofImages}
          onChange={setProofImages}
          maxCount={4}
          isZh={isZh}
        />

        <div className='flex justify-end gap-2 pt-2'>
          <button
            type='button'
            onClick={onClose}
            className='rounded-full border border-zinc-200 px-4 py-2 text-[13px] font-medium text-zinc-600 transition hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800'
          >
            {isZh ? '取消' : 'Cancel'}
          </button>
          <button
            type='submit'
            disabled={submitting}
            className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-45 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
          >
            {submitting && <ClubIconSpinner className='h-4 w-4 animate-spin' />}
            <span>{isZh ? '提交审核' : 'Submit Application'}</span>
          </button>
        </div>
      </form>

      {myApps.length > 0 && (
        <div className='mt-6 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/90'>
          <h3 className='text-[12px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400'>
            {isZh ? '我提交的入驻 / 认领记录' : 'My Submitted Applications'}
          </h3>
          <div className='mt-2.5 space-y-2'>
            {myApps.slice(0, 5).map((app) => (
              <div
                key={app.id}
                className='flex items-center justify-between gap-3 rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3.5 py-2.5 text-[12px] dark:border-zinc-800/90 dark:bg-zinc-900/60'
              >
                <div className='min-w-0'>
                  <p className='truncate font-medium text-zinc-900 dark:text-zinc-100'>
                    {app.clubName}
                    {app.targetClubId ? (isZh ? '（认领）' : ' (Claim)') : ''}
                  </p>
                  <p className='text-[11px] text-zinc-500 dark:text-zinc-400'>
                    {formatClubDateTime(app.createdAt, isZh)}
                    {app.reviewRemark ? ` · ${app.reviewRemark}` : ''}
                  </p>
                </div>
                <span className='shrink-0 rounded-full border border-zinc-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200'>
                  {getApplicationStatusLabel(app.status, isZh)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </ResponsiveSheet>
  );
}
