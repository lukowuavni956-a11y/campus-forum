// src/components/clubs/media-uploader.tsx
import { useId, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { uploadClubImageFile } from '@lib/clubs/client';
import { ClubIconUpload, ClubIconX, ClubIconSpinner } from './icons';
import type { ChangeEvent } from 'react';

interface SingleImageUploaderProps {
  label: string;
  value: string | null;
  onChange: (url: string | null) => void;
  uploadType?: 'avatar' | 'banner' | 'post';
  aspectClass?: string;
  isZh: boolean;
  hint?: string;
  squircle?: boolean;
  fitContain?: boolean;
}

export function SingleImageUploader({
  label,
  value,
  onChange,
  uploadType = 'post',
  aspectClass = 'h-24 w-24',
  isZh,
  hint,
  squircle = false,
  fitContain = false
}: SingleImageUploaderProps): JSX.Element {
  const inputId = useId();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);

  const handleSelect = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    try {
      const url = await uploadClubImageFile(file, uploadType);
      onChange(url);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '图片上传失败' : 'Upload failed'));
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className='space-y-1.5'>
      <label
        htmlFor={inputId}
        className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
      >
        {label}
      </label>
      <div className='flex items-center gap-3'>
        <div
          style={squircle ? { borderRadius: '22%' } : undefined}
          className={cn(
            'relative flex shrink-0 items-center justify-center overflow-hidden border border-dashed border-zinc-300 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900',
            !squircle && 'rounded-xl',
            aspectClass
          )}
        >
          {value ? (
            <>
              <img
                src={value}
                alt={label}
                width={160}
                height={160}
                className={cn(
                  'h-full w-full',
                  fitContain ? 'object-contain p-1.5' : 'object-cover'
                )}
              />
              <button
                type='button'
                onClick={() => onChange(null)}
                aria-label={isZh ? '移除图片' : 'Remove image'}
                className='absolute right-1.5 top-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/70 text-white transition hover:bg-black'
              >
                <ClubIconX className='h-3.5 w-3.5' />
              </button>
            </>
          ) : uploading ? (
            <ClubIconSpinner className='h-5 w-5 animate-spin text-zinc-500' />
          ) : (
            <button
              type='button'
              onClick={() => fileRef.current?.click()}
              className='flex h-full w-full flex-col items-center justify-center gap-1 px-2 text-[11px] font-medium text-zinc-500 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
            >
              <ClubIconUpload className='h-4 w-4 shrink-0' />
              <span className='whitespace-nowrap'>{isZh ? '点击上传' : 'Upload'}</span>
            </button>
          )}
        </div>

        <div className='min-w-0 space-y-1.5'>
          <input
            ref={fileRef}
            id={inputId}
            type='file'
            accept='image/png,image/jpeg,image/webp,image/gif,image/svg+xml'
            onChange={handleSelect}
            className='sr-only'
          />
          <button
            type='button'
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
            className='inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
          >
            {uploading ? (
              <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />
            ) : (
              <ClubIconUpload className='h-3.5 w-3.5' />
            )}
            <span>{value ? (isZh ? '更换图片' : 'Replace') : isZh ? '选择本地图片' : 'Choose Image'}</span>
          </button>
          {hint && <p className='text-[11px] text-zinc-500 dark:text-zinc-400'>{hint}</p>}
        </div>
      </div>
    </div>
  );
}

interface MultiImageUploaderProps {
  label: string;
  urls: string[];
  onChange: (urls: string[]) => void;
  maxCount?: number;
  isZh: boolean;
  hint?: string;
}

export function MultiImageUploader({
  label,
  urls,
  onChange,
  maxCount = 12,
  isZh,
  hint
}: MultiImageUploaderProps): JSX.Element {
  const inputId = useId();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);

  const handleFiles = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const fileList = Array.from(e.target.files || []);
    e.target.value = '';
    if (fileList.length === 0) return;

    const remaining = Math.max(0, maxCount - urls.length);
    const slice = fileList.slice(0, remaining);
    if (slice.length === 0) return;

    setUploading(true);
    try {
      const uploaded: string[] = [];
      for (const file of slice) {
        const url = await uploadClubImageFile(file, 'post');
        uploaded.push(url);
      }
      onChange([...urls, ...uploaded]);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '图片上传失败' : 'Upload failed'));
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className='space-y-2'>
      <div className='flex items-center justify-between'>
        <label
          htmlFor={inputId}
          className='text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
        >
          {label}
        </label>
        <span className='tabular-nums text-[11px] text-zinc-400'>
          {urls.length} / {maxCount}
        </span>
      </div>

      <input
        ref={fileRef}
        id={inputId}
        type='file'
        multiple
        accept='image/png,image/jpeg,image/webp,image/gif'
        onChange={handleFiles}
        className='sr-only'
      />

      <div className='grid grid-cols-3 gap-2 sm:grid-cols-4'>
        {urls.map((url, idx) => (
          <div
            key={`${url}-${idx}`}
            className='relative aspect-[4/3] overflow-hidden rounded-xl border border-zinc-200/80 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900'
          >
            <img
              src={url}
              alt={`${label} ${idx + 1}`}
              width={200}
              height={150}
              className='h-full w-full object-cover'
            />
            <button
              type='button'
              onClick={() => onChange(urls.filter((_, i) => i !== idx))}
              aria-label={isZh ? '移除该图片' : 'Remove image'}
              className='absolute right-1.5 top-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/70 text-white transition hover:bg-black'
            >
              <ClubIconX className='h-3.5 w-3.5' />
            </button>
          </div>
        ))}

        {urls.length < maxCount && (
          <button
            type='button'
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
            className='flex aspect-[4/3] flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 text-[12px] font-medium text-zinc-500 transition hover:border-zinc-400 hover:text-zinc-900 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900/60 dark:text-zinc-400 dark:hover:border-zinc-600 dark:hover:text-zinc-100'
          >
            {uploading ? (
              <ClubIconSpinner className='h-4 w-4 animate-spin' />
            ) : (
              <ClubIconUpload className='h-4 w-4' />
            )}
            <span>{isZh ? '添加图片' : 'Add Photo'}</span>
          </button>
        )}
      </div>

      {hint && <p className='text-[11px] text-zinc-500 dark:text-zinc-400'>{hint}</p>}
    </div>
  );
}
