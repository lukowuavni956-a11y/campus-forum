// src/components/clubs/club-composer.tsx
import { useId, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { clubsApiFetch, uploadClubImageFile } from '@lib/clubs/client';
import { ClubSquircleAvatar } from './club-identity';
import {
  ClubIconPhoto,
  ClubIconLock,
  ClubIconGlobe,
  ClubIconX,
  ClubIconSpinner
} from './icons';
import type { ClubDetailDTO, ClubPostDTO, ClubVisibility } from '@lib/clubs/types';
import type { ChangeEvent, FormEvent } from 'react';

interface ClubComposerProps {
  club: ClubDetailDTO;
  viewerAvatarUrl: string;
  viewerNickname: string;
  isZh: boolean;
  defaultVisibility?: ClubVisibility;
  lockVisibility?: boolean;
  onPostCreated: (post: ClubPostDTO) => void;
}

export function ClubComposer({
  club,
  viewerAvatarUrl,
  viewerNickname,
  isZh,
  defaultVisibility = 'PUBLIC',
  lockVisibility = false,
  onPostCreated
}: ClubComposerProps): JSX.Element {
  const textareaId = useId();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [content, setContent] = useState('');
  const [postAsClub, setPostAsClub] = useState(Boolean(club.viewerCanPostAsClub && defaultVisibility === 'PUBLIC'));
  const [visibility, setVisibility] = useState<ClubVisibility>(defaultVisibility);
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSelectPhotos = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = Array.from(e.target.files || []).slice(0, Math.max(0, 9 - mediaUrls.length));
    e.target.value = '';
    if (files.length === 0) return;

    setUploading(true);
    try {
      const next: string[] = [];
      for (const file of files) {
        const url = await uploadClubImageFile(file, 'post');
        next.push(url);
      }
      setMediaUrls((prev) => [...prev, ...next]);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '图片上传失败' : 'Upload failed'));
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if ((!content.trim() && mediaUrls.length === 0) || submitting || uploading) return;

    setSubmitting(true);
    try {
      const res = await clubsApiFetch<{ success: true; post: ClubPostDTO }>(
        `/api/clubs/${encodeURIComponent(club.slug)}/posts`,
        {
          method: 'POST',
          body: {
            content: content.trim(),
            postAsClub: club.viewerCanPostAsClub ? postAsClub : false,
            visibility: lockVisibility ? defaultVisibility : visibility,
            mediaUrls
          }
        }
      );
      setContent('');
      setMediaUrls([]);
      onPostCreated(res.post);
      toast.success(isZh ? '动态已发布' : 'Update published');
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '发布失败' : 'Failed to publish'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className='border-b border-zinc-200/80 bg-white px-4 py-3.5 dark:border-zinc-800/90 dark:bg-[#09090B]'
    >
      <div className='flex items-start gap-3'>
        {postAsClub && club.viewerCanPostAsClub ? (
          <ClubSquircleAvatar name={club.name} src={club.avatarUrl} size={40} />
        ) : (
          <img
            src={viewerAvatarUrl || '/assets/avatars/default.png'}
            alt={viewerNickname}
            width={40}
            height={40}
            className='h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-black/[0.06] dark:ring-white/[0.1]'
          />
        )}

        <div className='min-w-0 flex-1'>
          {/* 正副社长专属：发帖名义切换器 */}
          {club.viewerCanPostAsClub && (
            <div className='mb-2 flex flex-wrap items-center gap-1.5'>
              <span className='text-[11px] text-zinc-500 dark:text-zinc-400'>
                {isZh ? '发布身份：' : 'Identity:'}
              </span>
              <button
                type='button'
                onClick={() => setPostAsClub(true)}
                className={cn(
                  'rounded-full px-2.5 py-0.5 text-[11px] font-medium transition',
                  postAsClub
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                    : 'border border-zinc-200 text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-400'
                )}
              >
                {isZh ? `${club.name}（官方）` : 'Official Club'}
              </button>
              <button
                type='button'
                onClick={() => setPostAsClub(false)}
                className={cn(
                  'rounded-full px-2.5 py-0.5 text-[11px] font-medium transition',
                  !postAsClub
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                    : 'border border-zinc-200 text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-400'
                )}
              >
                {isZh ? `${viewerNickname}（个人社员）` : 'Personal Member'}
              </button>
            </div>
          )}

          <label htmlFor={textareaId} className='sr-only'>
            {isZh ? '撰写社团动态' : 'Write a club post'}
          </label>
          <textarea
            id={textareaId}
            rows={2}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            maxLength={4000}
            placeholder={
              lockVisibility && defaultVisibility === 'MEMBERS_ONLY'
                ? isZh
                  ? '撰写仅本社正式成员可见的内部讨论或资料分享…'
                  : 'Share an internal update with club members…'
                : postAsClub && club.viewerCanPostAsClub
                ? isZh
                  ? `以「${club.name}」官方名义发布活动战报、招新公告或日常动态…`
                  : `Publish an official update as ${club.name}…`
                : isZh
                ? '分享你在社团的心得、活动纪实或交流讨论…'
                : 'Share your club experience or activity recap…'
            }
            className='xcampus-autosize-textarea w-full resize-none border-0 bg-transparent p-0 text-[16px] leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 sm:text-[14px]'
          />

          {mediaUrls.length > 0 && (
            <div className='mt-2.5 grid grid-cols-3 gap-2 sm:grid-cols-4'>
              {mediaUrls.map((url, idx) => (
                <div
                  key={`${url}-${idx}`}
                  className='relative aspect-[4/3] overflow-hidden rounded-xl border border-zinc-200/80 dark:border-zinc-800'
                >
                  <img
                    src={url}
                    alt={`配图 ${idx + 1}`}
                    width={200}
                    height={150}
                    className='h-full w-full object-cover'
                  />
                  <button
                    type='button'
                    onClick={() => setMediaUrls((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label={isZh ? '移除图片' : 'Remove photo'}
                    className='absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white'
                  >
                    <ClubIconX className='h-3 w-3' />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className='mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-2.5 dark:border-zinc-900'>
            <div className='flex items-center gap-2'>
              <input
                ref={fileRef}
                type='file'
                multiple
                accept='image/png,image/jpeg,image/webp,image/gif'
                onChange={handleSelectPhotos}
                className='sr-only'
              />
              <button
                type='button'
                disabled={uploading || mediaUrls.length >= 9}
                onClick={() => fileRef.current?.click()}
                className='inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium text-zinc-600 transition hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-300 dark:hover:bg-zinc-800'
              >
                {uploading ? (
                  <ClubIconSpinner className='h-4 w-4 animate-spin' />
                ) : (
                  <ClubIconPhoto className='h-4 w-4' />
                )}
                <span>{isZh ? '配图' : 'Photos'}</span>
              </button>

              {!lockVisibility && (
                <button
                  type='button'
                  onClick={() =>
                    setVisibility((v) => (v === 'PUBLIC' ? 'MEMBERS_ONLY' : 'PUBLIC'))
                  }
                  className='inline-flex items-center gap-1 rounded-full border border-zinc-200/80 px-2.5 py-1 text-[11px] font-medium text-zinc-600 transition hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900'
                >
                  {visibility === 'MEMBERS_ONLY' ? (
                    <>
                      <ClubIconLock className='h-3.5 w-3.5' />
                      <span>{isZh ? '仅本社成员可见' : 'Members Only'}</span>
                    </>
                  ) : (
                    <>
                      <ClubIconGlobe className='h-3.5 w-3.5' />
                      <span>{isZh ? '全校公开可见' : 'Public'}</span>
                    </>
                  )}
                </button>
              )}
            </div>

            <button
              type='submit'
              disabled={submitting || uploading || (!content.trim() && mediaUrls.length === 0)}
              className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-4 py-1.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
            >
              {submitting && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
              <span>{isZh ? '发布动态' : 'Publish'}</span>
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
