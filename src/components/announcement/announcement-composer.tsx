// src/components/announcement/announcement-composer.tsx
// 发布 / 编辑公告表单（管理员 / 子管理员）：标题 + 正文 + 最多 4 张图片；发布时可勾选置顶、设为弹窗
import { useRef, useState } from 'react';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';
import { compressImageClient } from '@lib/client/image-compressor';
import type { FormEvent } from 'react';
import type { AnnouncementItem } from '@lib/hooks/useAnnouncementStatus';

const TITLE_MAX = 100;
const CONTENT_MAX = 5000;
const IMAGES_MAX = 4;
/** 与服务端一致：网页可直接显示的图片格式 */
const IMAGE_EXT_REGEX = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;

const inputClass =
  'w-full rounded-xl border border-light-border dark:border-dark-border bg-main-sidebar-background px-3.5 py-2.5 text-sm text-light-primary dark:text-dark-primary outline-none focus:border-main-accent transition';

async function uploadOne(file: File): Promise<string> {
  const compressed = await compressImageClient(file, 'post');
  const form = new FormData();
  form.append('file', compressed);
  const res = await fetch('/api/upload?type=post', { method: 'POST', credentials: 'include', body: form });
  const data = await res.json().catch(() => ({}));
  const url: string | undefined = data?.images?.[0]?.src || data?.url;
  if (!res.ok || !url) throw new Error(data?.error || '图片上传失败');
  return url;
}

export function AnnouncementComposer({
  isZh,
  canPinPopup,
  initial,
  onDone,
  onCancel
}: {
  isZh: boolean;
  /** 是否显示「置顶」「设为弹窗」选项（仅管理员） */
  canPinPopup: boolean;
  /** 传入则为编辑模式 */
  initial?: AnnouncementItem;
  onDone: (item: AnnouncementItem | null) => void;
  onCancel: () => void;
}): JSX.Element {
  const isEdit = Boolean(initial);
  const [title, setTitle] = useState(initial?.title || '');
  const [content, setContent] = useState(initial?.content || '');
  const [images, setImages] = useState<string[]>(initial?.images || []);
  const [isPinned, setIsPinned] = useState(false);
  const [isPopup, setIsPopup] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const t = (zh: string, en: string): string => (isZh ? zh : en);

  const handleFiles = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return;
    const room = IMAGES_MAX - images.length;
    if (room <= 0) {
      toast.error(t(`最多上传 ${IMAGES_MAX} 张图片`, `Up to ${IMAGES_MAX} images`));
      return;
    }
    const list = Array.from(files)
      .filter((f) => f.type.startsWith('image/'))
      .slice(0, room);
    if (list.length === 0) {
      toast.error(t('只能上传图片', 'Images only'));
      return;
    }
    setUploading(true);
    try {
      for (const f of list) {
        const url = await uploadOne(f);
        if (!IMAGE_EXT_REGEX.test(url)) {
          toast.error(
            t(
              `「${f.name}」的格式无法在网页上显示，请换成 jpg、png、gif 或 webp`,
              `"${f.name}" can't be displayed on the web; use jpg, png, gif or webp`
            )
          );
          continue;
        }
        setImages((prev) => (prev.length < IMAGES_MAX ? [...prev, url] : prev));
      }
    } catch (err: any) {
      toast.error(err?.message || t('图片上传失败', 'Upload failed'));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (submitting || uploading) return;
    if (!title.trim()) {
      toast.error(t('请填写公告标题', 'Title is required'));
      return;
    }
    if (!content.trim() && images.length === 0) {
      toast.error(t('正文和图片不能都为空', 'Add some content or an image'));
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(isEdit ? `/api/announcements/${initial!.id}` : '/api/announcements', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(isEdit ? { title, content, images } : { title, content, images, isPinned, isPopup })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('保存失败', 'Save failed'));
        return;
      }
      toast.success(data.message || t('已保存', 'Saved'));
      onDone(data.item || null);
    } catch {
      toast.error(t('网络异常，请稍后重试', 'Network error'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className='flex flex-col gap-3 rounded-2xl border border-light-border dark:border-dark-border bg-main-background p-4'
    >
      <div className='flex items-center justify-between'>
        <h2 className='text-base font-extrabold text-light-primary dark:text-dark-primary'>
          {isEdit ? t('编辑公告', 'Edit announcement') : t('发布新公告', 'New announcement')}
        </h2>
        <button
          type='button'
          onClick={onCancel}
          className='rounded-full p-1.5 text-light-secondary hover:bg-light-primary/10 dark:text-dark-secondary dark:hover:bg-dark-primary/10'
          aria-label={t('关闭', 'Close')}
        >
          <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
        </button>
      </div>

      <div>
        <input
          value={title}
          maxLength={TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t('公告标题', 'Title')}
          className={cn(inputClass, 'font-bold')}
        />
        <p className='mt-1 text-right text-[11px] text-light-secondary dark:text-dark-secondary'>
          {title.length}/{TITLE_MAX}
        </p>
      </div>

      <div>
        <textarea
          value={content}
          maxLength={CONTENT_MAX}
          onChange={(e) => setContent(e.target.value)}
          placeholder={t('公告正文（支持换行，网址会自动变成链接）', 'Content (line breaks and links supported)')}
          rows={6}
          className={cn(inputClass, 'resize-y leading-relaxed')}
        />
        <p className='mt-1 text-right text-[11px] text-light-secondary dark:text-dark-secondary'>
          {content.length}/{CONTENT_MAX}
        </p>
      </div>

      <div className='flex flex-wrap gap-2'>
        {images.map((src) => (
          <div key={src} className='relative h-20 w-20 overflow-hidden rounded-xl bg-main-sidebar-background'>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt='' className='h-full w-full object-cover' />
            <button
              type='button'
              onClick={() => setImages((prev) => prev.filter((s) => s !== src))}
              className='absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white hover:bg-black/80'
              aria-label={t('移除图片', 'Remove image')}
            >
              <HeroIcon iconName='XMarkIcon' className='h-4 w-4' />
            </button>
          </div>
        ))}
        {images.length < IMAGES_MAX && (
          <button
            type='button'
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
            className='flex h-20 w-20 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-light-border text-light-secondary transition hover:border-main-accent hover:text-main-accent disabled:opacity-50 dark:border-dark-border dark:text-dark-secondary'
          >
            <HeroIcon iconName='PhotoIcon' className='h-6 w-6' />
            <span className='text-[11px] font-bold'>
              {uploading ? t('上传中...', 'Uploading') : `${images.length}/${IMAGES_MAX}`}
            </span>
          </button>
        )}
        <input
          ref={fileRef}
          type='file'
          accept='image/*'
          multiple
          className='hidden'
          onChange={(e) => void handleFiles(e.target.files)}
        />
      </div>

      {!isEdit && canPinPopup && (
        <div className='flex flex-wrap gap-4 text-sm text-light-primary dark:text-dark-primary'>
          <label className='flex cursor-pointer items-center gap-2'>
            <input type='checkbox' checked={isPinned} onChange={(e) => setIsPinned(e.target.checked)} />
            {t('置顶', 'Pin to top')}
          </label>
          <label className='flex cursor-pointer items-center gap-2'>
            <input type='checkbox' checked={isPopup} onChange={(e) => setIsPopup(e.target.checked)} />
            {t('设为弹窗（会替换当前的弹窗公告）', 'Show as popup (replaces current popup)')}
          </label>
        </div>
      )}

      {isEdit && initial?.isPopup && (
        <p className='rounded-xl bg-amber-500/10 px-3.5 py-2.5 text-xs font-bold text-amber-700 dark:text-amber-400'>
          {canPinPopup
            ? t(
                '这条公告正在弹窗中：保存后会重新弹给所有用户（包括已经点过「我知道了」的用户）。',
                'This is the active popup: saving will show it again to all users.'
              )
            : t(
                '这条公告正在弹窗中：子管理员保存修改后，弹窗会被自动取消，需要管理员重新设置。',
                'This is the active popup: saving as a sub-admin will cancel the popup until an admin re-enables it.'
              )}
        </p>
      )}

      <div className='flex justify-end gap-2'>
        <button
          type='button'
          onClick={onCancel}
          className='rounded-full px-4 py-2 text-sm font-bold text-light-secondary hover:text-light-primary dark:text-dark-secondary dark:hover:text-dark-primary'
        >
          {t('取消', 'Cancel')}
        </button>
        <button
          type='submit'
          disabled={submitting || uploading}
          className='rounded-full bg-main-accent px-6 py-2 text-sm font-bold text-white transition hover:brightness-90 disabled:opacity-50'
        >
          {submitting ? t('提交中...', 'Saving...') : isEdit ? t('保存修改', 'Save') : t('发布公告', 'Publish')}
        </button>
      </div>
    </form>
  );
}
