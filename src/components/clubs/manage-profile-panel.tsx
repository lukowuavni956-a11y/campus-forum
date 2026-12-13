// src/components/clubs/manage-profile-panel.tsx
import { useState, useEffect, useId } from 'react';
import toast from 'react-hot-toast';
import { clubsApiFetch } from '@lib/clubs/client';
import {
  CAMPUS_DIVISIONS,
  MAX_CLUB_CATEGORY_LENGTH,
  getCampusDivisionLabel
} from '@lib/clubs/i18n';
import { ClubCategoryPicker } from './club-identity';
import { SingleImageUploader } from './media-uploader';
import { ClubIconSpinner } from './icons';
import type { FormEvent } from 'react';
import type {
  ClubDetailDTO,
  ClubCategory,
  CampusDivision,
  RecruitingStatus
} from '@lib/clubs/types';

interface ManageProfilePanelProps {
  club: ClubDetailDTO;
  isZh: boolean;
  onSaved: () => Promise<void>;
}

export function ManageProfilePanel({
  club,
  isZh,
  onSaved
}: ManageProfilePanelProps): JSX.Element {
  const nameId = useId();
  const nameEnId = useId();
  const divisionId = useId();
  const recruitOpenId = useId();
  const recruitClosedId = useId();
  const quoteId = useId();
  const scheduleId = useId();
  const locationId = useId();
  const bioId = useId();
  const guideId = useId();

  const [avatarUrl, setAvatarUrl] = useState<string | null>(club.avatarUrl);
  const [bannerUrl, setBannerUrl] = useState<string | null>(club.bannerUrl);
  const [name, setName] = useState(club.name);
  const [nameEn, setNameEn] = useState(club.nameEn || '');
  const [category, setCategory] = useState<ClubCategory>(club.category);
  const [campusDivision, setCampusDivision] = useState<CampusDivision>(club.campusDivision);
  const [recruitingStatus, setRecruitingStatus] = useState<RecruitingStatus>(
    club.recruitingStatus
  );
  const [featuredQuote, setFeaturedQuote] = useState(club.featuredQuote || '');
  const [scheduleInfo, setScheduleInfo] = useState(club.scheduleInfo || '');
  const [locationInfo, setLocationInfo] = useState(club.locationInfo || '');
  const [bio, setBio] = useState(club.bio || '');
  const [joinGuide, setJoinGuide] = useState(club.joinGuide || '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setAvatarUrl(club.avatarUrl);
    setBannerUrl(club.bannerUrl);
    setName(club.name);
    setNameEn(club.nameEn || '');
    setCategory(club.category);
    setCampusDivision(club.campusDivision);
    setRecruitingStatus(club.recruitingStatus);
    setFeaturedQuote(club.featuredQuote || '');
    setScheduleInfo(club.scheduleInfo || '');
    setLocationInfo(club.locationInfo || '');
    setBio(club.bio || '');
    setJoinGuide(club.joinGuide || '');
  }, [club.id, club.updatedAt]);

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (saving) return;
    const formEl = e.currentTarget as HTMLFormElement | null;
    if (!name.trim()) {
      formEl?.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
      toast.error(isZh ? '社团中文名称不能为空' : 'Club name is required');
      return;
    }
    const cleanedCategory = category.trim().replace(/\s+/g, ' ');
    if (!cleanedCategory || cleanedCategory.length > MAX_CLUB_CATEGORY_LENGTH) {
      formEl?.querySelector<HTMLInputElement>('input[name="customCategory"]')?.focus();
      toast.error(
        isZh
          ? `请选择社团类别或输入 1–${MAX_CLUB_CATEGORY_LENGTH} 字以内的自定义类别`
          : `Category must be 1–${MAX_CLUB_CATEGORY_LENGTH} characters`
      );
      return;
    }

    setSaving(true);
    try {
      await clubsApiFetch(`/api/clubs/${encodeURIComponent(club.slug)}`, {
        method: 'PUT',
        body: {
          name: name.trim(),
          nameEn: nameEn.trim() || null,
          category: cleanedCategory,
          campusDivision,
          recruitingStatus,
          avatarUrl,
          bannerUrl,
          featuredQuote: featuredQuote.trim() || null,
          scheduleInfo: scheduleInfo.trim() || null,
          locationInfo: locationInfo.trim() || null,
          bio: bio.trim(),
          joinGuide: joinGuide.trim() || null
        }
      });
      toast.success(isZh ? '社团主页资料已更新' : 'Club profile saved');
      await onSaved();
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '保存失败' : 'Failed to save'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className='space-y-6 rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'
    >
      <div>
        <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
          {isZh ? '社团品牌视觉与门户资料' : 'Brand Identity & Club Profile'}
        </h3>
        <p className='mt-0.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
          {isZh
            ? '设置超椭圆社徽、主页横幅封面、活动时间场地及招新指引。修改保存后将在社团目录与主页即时生效。'
            : 'Update squircle logo, banner cover, schedule, location, and recruiting guide.'}
        </p>
      </div>

      {/* 视觉素材上传 */}
      <div className='grid grid-cols-1 gap-5 border-b border-zinc-200/80 pb-5 dark:border-zinc-800/90 sm:grid-cols-2'>
        <SingleImageUploader
          label={isZh ? '社团超椭圆标志 (Logo)' : 'Club Squircle Logo'}
          value={avatarUrl}
          onChange={setAvatarUrl}
          uploadType='avatar'
          aspectClass='h-20 w-20'
          squircle
          isZh={isZh}
          hint={isZh ? '建议 1:1 比例清晰图形或徽标' : '1:1 square icon recommended'}
        />

        <SingleImageUploader
          label={isZh ? '社团主页横幅背景 (Banner)' : 'Profile Banner'}
          value={bannerUrl}
          onChange={setBannerUrl}
          uploadType='banner'
          aspectClass='aspect-[16/6] w-44 sm:w-52'
          isZh={isZh}
          hint={isZh ? '建议 16:5 横向高清合照或作品海报' : '16:5 landscape cover'}
        />
      </div>

      {/* 基础名称与分类 */}
      <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
        <div>
          <label
            htmlFor={nameId}
            className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
          >
            {isZh ? '社团中文名称' : 'Club Name'} <span aria-hidden='true'>*</span>
          </label>
          <input
            id={nameId}
            name='name'
            type='text'
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[14px]'
          />
        </div>

        <div>
          <label
            htmlFor={nameEnId}
            className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
          >
            {isZh ? '英文名称 / 缩写（选填）' : 'English Name / Acronym'}
          </label>
          <input
            id={nameEnId}
            name='nameEn'
            type='text'
            maxLength={120}
            value={nameEn}
            onChange={(e) => setNameEn(e.target.value)}
            placeholder='e.g. JWFLS Robotics Club'
            className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[14px]'
          />
        </div>

        <ClubCategoryPicker
          value={category}
          onChange={setCategory}
          isZh={isZh}
          label={isZh ? '社团类别（支持预设或自定义）' : 'Category (Preset or Custom)'}
          className='sm:col-span-2'
        />

        <div className='sm:col-span-2'>
          <label
            htmlFor={divisionId}
            className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
          >
            {isZh ? '面向学部范围' : 'Campus Division'}
          </label>
          <select
            id={divisionId}
            name='campusDivision'
            value={campusDivision}
            onChange={(e) => setCampusDivision(e.target.value as CampusDivision)}
            className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-300 sm:max-w-xs sm:text-[14px]'
          >
            {CAMPUS_DIVISIONS.map((div) => (
              <option key={div} value={div}>
                {getCampusDivisionLabel(div, isZh)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 招新状态单选组 */}
      <fieldset className='space-y-2'>
        <legend className='text-[13px] font-medium text-zinc-700 dark:text-zinc-300'>
          {isZh ? '对外招新状态' : 'Recruiting Status'}
        </legend>
        <div className='flex flex-wrap gap-3 pt-0.5'>
          <div className='inline-flex items-center gap-2 rounded-xl border border-zinc-200 px-3.5 py-2 dark:border-zinc-800'>
            <input
              id={recruitOpenId}
              type='radio'
              name='recruitingStatus'
              value='OPEN'
              checked={recruitingStatus === 'OPEN'}
              onChange={() => setRecruitingStatus('OPEN')}
              className='h-4 w-4 accent-zinc-900 dark:accent-zinc-100'
            />
            <label
              htmlFor={recruitOpenId}
              className='cursor-pointer text-[13px] font-medium text-zinc-800 dark:text-zinc-200'
            >
              {isZh ? '招新开放中（开放全校在线报名）' : 'Open for Recruiting'}
            </label>
          </div>

          <div className='inline-flex items-center gap-2 rounded-xl border border-zinc-200 px-3.5 py-2 dark:border-zinc-800'>
            <input
              id={recruitClosedId}
              type='radio'
              name='recruitingStatus'
              value='CLOSED'
              checked={recruitingStatus === 'CLOSED'}
              onChange={() => setRecruitingStatus('CLOSED')}
              className='h-4 w-4 accent-zinc-900 dark:accent-zinc-100'
            />
            <label
              htmlFor={recruitClosedId}
              className='cursor-pointer text-[13px] font-medium text-zinc-800 dark:text-zinc-200'
            >
              {isZh ? '常态化运作（仅口令邀请入团）' : 'Regular Season'}
            </label>
          </div>
        </div>
      </fieldset>

      {/* 标语、时间与场地 */}
      <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
        <div className='sm:col-span-2'>
          <label
            htmlFor={quoteId}
            className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
          >
            {isZh ? '社团精神标语 / 一句话金句（选填）' : 'Featured Motto / Tagline'}
          </label>
          <input
            id={quoteId}
            name='featuredQuote'
            type='text'
            maxLength={140}
            value={featuredQuote}
            onChange={(e) => setFeaturedQuote(e.target.value)}
            placeholder={
              isZh
                ? '例如：用代码与机械连接真实世界'
                : 'e.g. Connecting code and hardware to the real world'
            }
            className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[14px]'
          />
        </div>

        <div>
          <label
            htmlFor={scheduleId}
            className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
          >
            {isZh ? '例行社团课 / 训练时间' : 'Regular Schedule'}
          </label>
          <input
            id={scheduleId}
            name='scheduleInfo'
            type='text'
            maxLength={160}
            value={scheduleInfo}
            onChange={(e) => setScheduleInfo(e.target.value)}
            placeholder={isZh ? '例如：每周三、周五 16:40 - 18:00' : 'e.g. Wed & Fri 16:40 - 18:00'}
            className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[14px]'
          />
        </div>

        <div>
          <label
            htmlFor={locationId}
            className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
          >
            {isZh ? '常驻活动教室 / 场地' : 'Primary Venue'}
          </label>
          <input
            id={locationId}
            name='locationInfo'
            type='text'
            maxLength={160}
            value={locationInfo}
            onChange={(e) => setLocationInfo(e.target.value)}
            placeholder={isZh ? '例如：实验楼 B304 创客空间' : 'e.g. Lab Building B304'}
            className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[14px]'
          />
        </div>
      </div>

      {/* 社团简介与招新指南 */}
      <div>
        <label
          htmlFor={bioId}
          className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
        >
          {isZh ? '社团详细介绍' : 'About the Club'}
        </label>
        <textarea
          id={bioId}
          name='bio'
          rows={4}
          maxLength={2000}
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          placeholder={
            isZh
              ? '介绍社团发展历程、代表作品、历年奖项或日常氛围…'
              : 'Describe your club history, highlights, and culture…'
          }
          className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] leading-relaxed text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[14px]'
        />
      </div>

      <div>
        <label
          htmlFor={guideId}
          className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
        >
          {isZh ? '入团说明与招新须知（折叠展示于社团主页）' : 'Recruiting & Onboarding Guide'}
        </label>
        <textarea
          id={guideId}
          name='joinGuide'
          rows={3}
          maxLength={2000}
          value={joinGuide}
          onChange={(e) => setJoinGuide(e.target.value)}
          placeholder={
            isZh
              ? '说明各部门分工、面试/试训安排或新生常见问题…'
              : 'Explain divisions, auditions, or onboarding steps…'
          }
          className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] leading-relaxed text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[14px]'
        />
      </div>

      <div className='flex items-center justify-end border-t border-zinc-200/80 pt-4 dark:border-zinc-800/90'>
        <button
          type='submit'
          disabled={saving}
          className='inline-flex h-10 items-center gap-2 rounded-full bg-zinc-900 px-6 text-[13px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
        >
          {saving && <ClubIconSpinner className='h-4 w-4 animate-spin' />}
          <span>{isZh ? '保存主页资料' : 'Save Profile'}</span>
        </button>
      </div>
    </form>
  );
}
