import { useRef, useState } from 'react';
import cn from 'clsx';
import { HeroIcon } from '@components/ui/hero-icon';
import { AvatarCropModal } from '@components/modal/avatar-crop-modal';
import type { ChangeEvent } from 'react';

// 默认头像仅提供指定的两款吉祥物头像（图2红领、图3黑领）
export const PRESET_AVATARS: { id: string; label: string; svgDataUri: string }[] = [
  {
    id: 'jfls-red',
    label: '默认头像 1',
    svgDataUri: '/assets/avatars/jfls-red.jpg'
  },
  {
    id: 'jfls-black',
    label: '默认头像 2',
    svgDataUri: '/assets/avatars/jfls-black.jpg'
  }
];

interface AvatarPickerProps {
  selectedAvatar: string;
  onSelect: (avatarUri: string) => void;
}

export function AvatarPicker({ selectedAvatar, onSelect }: AvatarPickerProps): JSX.Element {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [cropRawImage, setCropRawImage] = useState<string | null>(null);

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const result = event.target?.result as string;
      if (result) {
        setCropRawImage(result);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  return (
    <>
      <AvatarCropModal
        open={!!cropRawImage}
        imageSrc={cropRawImage}
        onClose={() => setCropRawImage(null)}
        onConfirm={(croppedDataUrl) => {
          onSelect(croppedDataUrl);
          setCropRawImage(null);
        }}
      />
      <div className='flex flex-col gap-2.5 rounded-xl border border-light-border dark:border-[#2F3336] p-3'>
      <div className='flex items-center justify-between'>
        <label className='text-xs font-semibold tracking-wider text-[#536471] dark:text-[#71767B]'>
          头像设置 <span className='font-normal opacity-80'>(选填)</span>
        </label>
        <div>
          <input
            type='file'
            accept='image/png,image/jpeg,image/webp,image/gif'
            ref={fileInputRef}
            onChange={handleFileUpload}
            className='hidden'
          />
          <button
            type='button'
            onClick={() => fileInputRef.current?.click()}
            className='flex items-center gap-1 rounded-full border border-light-border dark:border-[#2F3336] px-2.5 py-1 text-xs font-medium text-light-primary hover:bg-light-primary/5 dark:text-dark-primary dark:hover:bg-white/5 transition'
          >
            <HeroIcon className='h-3.5 w-3.5' iconName='ArrowUpTrayIcon' />
            <span>自定义上传</span>
          </button>
        </div>
      </div>

      <div className='flex items-center gap-3'>
        {/* 当前头像大图预览 */}
        <div className='relative h-14 w-14 shrink-0 overflow-hidden rounded-full ring-2 ring-light-border dark:ring-[#2F3336] bg-black/5 dark:bg-white/5'>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={selectedAvatar || PRESET_AVATARS[0].svgDataUri}
            alt='当前选定头像'
            className='h-full w-full object-cover'
          />
        </div>

        {/* 预设网格（自适应换行，避免移动端挤压） */}
        <div className='flex flex-wrap items-center gap-2'>
          {PRESET_AVATARS.map((preset) => {
            const isSelected = selectedAvatar === preset.svgDataUri;
            return (
              <button
                key={preset.id}
                type='button'
                onClick={() => onSelect(preset.svgDataUri)}
                title={preset.label}
                className={cn(
                  'relative h-9 w-9 shrink-0 overflow-hidden rounded-full transition-transform hover:scale-105 active:scale-95',
                  isSelected
                    ? 'ring-2 ring-light-primary dark:ring-white scale-105 shadow-sm'
                    : 'opacity-70 hover:opacity-100 ring-1 ring-light-border dark:ring-[#2F3336]'
                )}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={preset.svgDataUri}
                  alt={preset.label}
                  className='h-full w-full object-cover'
                />
              </button>
            );
          })}
        </div>
      </div>
    </div>
    </>
  );
}
