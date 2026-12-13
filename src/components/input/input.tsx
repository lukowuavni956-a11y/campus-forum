// src/components/input/input.tsx
import Link from 'next/link';
import { useState, useEffect, useRef, useId } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { getImagesData } from '@lib/validation';
import { UserAvatar } from '@components/user/user-avatar';
import { AuthModal } from '@components/modal/auth-modal';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';
import { InputForm, fromTop } from './input-form';
import { ImagePreview } from './image-preview';
import { InputOptions, VISIBILITY_OPTIONS } from './input-options';
import { useMentionAutocomplete } from './mention-dropdown';
import {
  getActiveComposerDefaultChannel,
  normalizePostChannel,
  type PostChannelId
} from '@lib/channels';
import {
  isVerifiedPostPrivilegeUser,
  resolveComposerCharLimit,
  STANDARD_STUDY_SHARE_CHAR_LIMIT,
  VERIFIED_POST_CHAR_LIMIT
} from '@lib/post-limits';
import type { ReactNode, FormEvent, ChangeEvent, ClipboardEvent } from 'react';
import type { Variants } from 'framer-motion';
import type { FilesWithId, ImagesPreview } from '@lib/types/file';
import type { PostVisibility } from '@lib/types/tweet';

type InputProps = {
  modal?: boolean;
  reply?: boolean;
  parent?: { id: string; username: string };
  disabled?: boolean;
  children?: ReactNode;
  replyModal?: boolean;
  defaultChannel?: PostChannelId;
  closeModal?: () => void;
};

interface CustomTargetUser {
  uid: string;
  account: string;
  nickname: string;
  avatarUrl: string;
  grade?: string;
  className?: string;
}

export const variants: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1 }
};

import { compressImageClient } from '@lib/client/image-compressor';

export function Input({
  modal,
  reply,
  parent,
  disabled,
  children,
  replyModal,
  defaultChannel,
  closeModal
}: InputProps): JSX.Element {
  const [selectedImages, setSelectedImages] = useState<FilesWithId>([]);
  const [imagesPreview, setImagesPreview] = useState<ImagesPreview>([]);
  const [inputValue, setInputValue] = useState('');
  const [loading, setLoading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [visited, setVisited] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [channel, setChannel] = useState<PostChannelId>(() =>
    normalizePostChannel(defaultChannel || getActiveComposerDefaultChannel())
  );
  const [visibility, setVisibility] = useState<PostVisibility>('public');
  const [allowedUsers, setAllowedUsers] = useState<CustomTargetUser[]>([]);
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [userSearchResults, setUserSearchResults] = useState<CustomTargetUser[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);

  const { user, isAdmin } = useAuth();
  const isVerifiedUser = isVerifiedPostPrivilegeUser(user, isAdmin);
  const { t, locale } = useI18n();
  const isZh = locale === 'zh';

  // 关键修复：所有 React Hooks (包括 useId) 必须在早期 return 之前调用，避免登录/登出状态切换时触发 Hooks 数量不一致崩溃
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const formId = useId();
  const charStatusId = `${formId}-char-status`;
  const mentionController = useMentionAutocomplete({
    inputRef,
    value: inputValue,
    onChangeValue: setInputValue,
    disabled: Boolean(disabled || loading || !user)
  });

  const cleanImage = (): void => {
    imagesPreview.forEach(({ src }) => URL.revokeObjectURL(src));
    setSelectedImages([]);
    setImagesPreview([]);
  };

  const studyShareConsumedRef = useRef(false);
  const [studyShareActive, setStudyShareActive] = useState(false);

  useEffect(() => cleanImage, []);

  useEffect(() => {
    if (modal) {
      setVisited(true);
      setTimeout(() => inputRef.current?.focus(), 80);
      return;
    }
    if (reply || replyModal || typeof window === 'undefined') return;
    if (!user || studyShareConsumedRef.current) return;

    try {
      let sharedText = '';
      const params = new URLSearchParams(window.location.search);
      const rawDraft = window.localStorage.getItem('jw_study_share_draft');
      if (rawDraft) {
        window.localStorage.removeItem('jw_study_share_draft');
        try {
          const parsed = JSON.parse(rawDraft);
          if (
            parsed &&
            typeof parsed === 'object' &&
            typeof parsed.text === 'string' &&
            parsed.text.trim() &&
            (!parsed.ts || Date.now() - Number(parsed.ts) < 15 * 60 * 1000)
          ) {
            sharedText = parsed.text.trim();
          } else if (typeof parsed === 'string' && parsed.trim()) {
            sharedText = parsed.trim();
          }
        } catch {
          // 兼容纯文本字符串格式草稿，避免 JSON.parse 异常吞掉回退逻辑
          if (rawDraft.trim()) {
            sharedText = rawDraft.trim();
          }
        }
      }
      if (!sharedText) {
        const urlCompose = params.get('compose') || params.get('study_share') || '';
        if (urlCompose && urlCompose !== '1') {
          sharedText = urlCompose.trim();
        }
      }
      if (sharedText) {
        studyShareConsumedRef.current = true;
        setStudyShareActive(true);
        setVisited(true);
        const maxShareLength = isVerifiedUser
          ? VERIFIED_POST_CHAR_LIMIT
          : STANDARD_STUDY_SHARE_CHAR_LIMIT;
        setInputValue(sharedText.slice(0, maxShareLength));
        window.dispatchEvent(
          new CustomEvent('x-campus:study-share-active', { detail: { active: true } })
        );
        setTimeout(() => {
          inputRef.current?.focus();
          inputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 120);
        toast.success(
          isZh
            ? '已带入 Campus Study 学习成果，确认后即可发布'
            : 'Imported from Campus Study — review and post!'
        );
        if (params.has('compose') || params.has('study_share')) {
          params.delete('compose');
          params.delete('study_share');
          const nextQuery = params.toString();
          const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
          window.history.replaceState(window.history.state, '', nextUrl);
        }
      }
    } catch {
      // ignore storage errors
    }
  }, [modal, reply, replyModal, user, isVerifiedUser, isZh]);

  useEffect(() => {
    if (defaultChannel && !inputValue.trim() && selectedImages.length === 0) {
      setChannel(normalizePostChannel(defaultChannel));
    }
  }, [defaultChannel, inputValue, selectedImages.length]);
  useEffect(() => {
    if (visibility !== 'custom') return;
    const trimmed = userSearchQuery.trim();
    if (!trimmed) {
      setUserSearchResults([]);
      setSearchingUsers(false);
      return;
    }

    let cancelled = false;
    setSearchingUsers(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/users?q=${encodeURIComponent(trimmed)}&limit=15`, {
          credentials: 'include'
        });
        const data = await res.json();
        if (!cancelled && res.ok && data.success && Array.isArray(data.users)) {
          const currentUid = user?.id || user?.uid;
          setUserSearchResults(
            data.users.filter((u: CustomTargetUser) => u.uid !== currentUid)
          );
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setSearchingUsers(false);
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [visibility, userSearchQuery, user?.id, user?.uid]);

  if (!user) {
    return (
      <div className='flex flex-col items-center justify-center p-6 border-b border-light-border dark:border-dark-border gap-3 text-center'>
        <p className='text-sm text-light-secondary dark:text-dark-secondary'>
          {t('composer.login_prompt')}
        </p>
        <Button
          className='rounded-full bg-light-primary px-5 py-2 font-bold text-white hover:opacity-90 dark:bg-white dark:text-black'
          onClick={() => setAuthModalOpen(true)}
        >
          {t('composer.login_btn')}
        </Button>
        <AuthModal
          open={authModalOpen}
          initialView='login'
          closeModal={() => setAuthModalOpen(false)}
        />
      </div>
    );
  }

  const { name, username, photoURL } = user;

  const previewCount = imagesPreview.length;
  const isUploadingImages = !!previewCount;

  const toggleAllowedUser = (target: CustomTargetUser) => {
    setAllowedUsers((prev) => {
      const exists = prev.some((u) => u.uid === target.uid);
      if (exists) return prev.filter((u) => u.uid !== target.uid);
      return [...prev, target];
    });
  };

  const sendTweet = async (): Promise<void> => {
    const isReplying = reply ?? replyModal;

    if (!isReplying && visibility === 'custom' && allowedUsers.length === 0) {
      toast.error(isZh ? '请至少搜索并选择一位允许查看的同学' : 'Please select at least one user');
      return;
    }

    inputRef.current?.blur();
    setLoading(true);

    try {
      // 1. 若有待上传图片或视频，并行压缩并上传（实时反馈进度，严格保持拖拽后的顺序）
      let uploadedImages: string[] = [];
      if (selectedImages.length > 0) {
        const perFileProgress = new Array<number>(selectedImages.length).fill(0);
        setUploadProgress(1);

        const uploadSingleMedia = (fileToUpload: File, idx: number): Promise<string> =>
          new Promise((resolveUpload, rejectUpload) => {
            const formData = new FormData();
            formData.append('file', fileToUpload);
            const xhr = new XMLHttpRequest();
            xhr.open('POST', '/api/upload?type=post', true);
            xhr.withCredentials = true;

            xhr.upload.onprogress = (evt) => {
              if (evt.lengthComputable && evt.total > 0) {
                perFileProgress[idx] = Math.min(99, Math.round((evt.loaded / evt.total) * 100));
                const avg = Math.round(
                  perFileProgress.reduce((acc, v) => acc + v, 0) / perFileProgress.length
                );
                setUploadProgress(Math.max(1, avg));
              }
            };

            xhr.onload = () => {
              let uploadJson: any = null;
              try {
                uploadJson = JSON.parse(xhr.responseText || '{}');
              } catch {}
              if (xhr.status >= 200 && xhr.status < 300 && uploadJson?.url) {
                perFileProgress[idx] = 100;
                const avg = Math.round(
                  perFileProgress.reduce((acc, v) => acc + v, 0) / perFileProgress.length
                );
                setUploadProgress(avg);
                resolveUpload(uploadJson.url as string);
              } else {
                rejectUpload(
                  new Error(
                    uploadJson?.error ||
                      (xhr.status === 413
                        ? isZh
                          ? '视频或图片文件过大（单个视频上限 150MB）'
                          : 'Media file exceeds 150MB limit'
                        : isZh
                        ? '媒体文件上传失败，请检查网络连接或视频大小（上限 150MB）'
                        : 'Failed to upload media file')
                  )
                );
              }
            };

            xhr.onerror = () => {
              rejectUpload(
                new Error(
                  isZh
                    ? '网络中断导致视频/媒体上传失败，请重试'
                    : 'Network error while uploading media'
                )
              );
            };

            xhr.send(formData);
          });

        uploadedImages = await Promise.all(
          selectedImages.map(async (fileItem, index) => {
            const optimizedFile = await compressImageClient(fileItem, 'post');
            return uploadSingleMedia(optimizedFile, index);
          })
        );
      }

      // 2. 调用本地发帖接口 POST /api/posts
      const res = await fetch('/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          text: inputValue.trim() || null,
          images: uploadedImages,
          isAnonymous: isReplying ? false : isAnonymous,
          channel: isReplying ? 'recommend' : channel,
          visibility: isReplying ? 'public' : visibility,
          allowedUids: !isReplying && visibility === 'custom' ? allowedUsers.map((u) => u.uid) : [],
          parentId: isReplying && parent ? parent.id : undefined
        })
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to post tweet');
      }

      const tweetId = data.post?.id || data.id;

      discardTweet();

      if (closeModal) closeModal();

      if (data.jwTriggered) {
        toast.success('✨ 已召唤 @jw，正在阅读全楼图文并思考回复...', { duration: 4500 });
      } else {
        toast.success(
          () => (
            <span className='flex gap-2 items-center'>
              {t('composer.post_success')}
              {tweetId && (
                <Link href={`/tweet/${tweetId}`}>
                  <a className='custom-underline font-bold underline'>View</a>
                </Link>
              )}
            </span>
          ),
          { duration: 4000 }
        );
      }

      // 通知全站信息流与评论列表立即本地渲染，无需手动刷新
      const createdPost = data.post || data;
      const targetParentId = (isReplying && parent ? parent.id : null) || createdPost?.parent?.id || null;
      window.dispatchEvent(
        new CustomEvent('x-campus:post-created', {
          detail: {
            post: createdPost,
            parentId: targetParentId,
            isReply: Boolean(isReplying || targetParentId),
            jwTriggered: Boolean(data.jwTriggered)
          }
        })
      );
    } catch (err: any) {
      toast.error(err.message || 'Failed to create post');
    } finally {
      setLoading(false);
      setUploadProgress(null);
    }
  };

  const handleImageUpload = (
    e: ChangeEvent<HTMLInputElement> | ClipboardEvent<HTMLTextAreaElement>,
    preferVideo = false
  ): void => {
    const isClipboardEvent = 'clipboardData' in e;

    if (isClipboardEvent) {
      const isPastingText = e.clipboardData.getData('text');
      if (isPastingText) return;
    }

    const files = isClipboardEvent ? e.clipboardData.files : e.target.files;
    if (!files || files.length === 0) return;

    const imagesData = getImagesData(files, {
      currentFiles: previewCount,
      allowUploadingVideos: true,
      preferVideo
    });

    if (!imagesData) {
      toast.error(
        isZh
          ? '最多可选择 4 个图片或视频文件（单个视频上限 150MB）'
          : 'Please choose up to 4 photos or videos (max 150MB each)'
      );
      return;
    }

    const { imagesPreviewData, selectedImagesData } = imagesData;

    setImagesPreview([...imagesPreview, ...imagesPreviewData]);
    setSelectedImages([...selectedImages, ...selectedImagesData]);

    inputRef.current?.focus();
  };

  const removeImage = (targetId: string) => (): void => {
    setSelectedImages(selectedImages.filter(({ id }) => id !== targetId));
    setImagesPreview(imagesPreview.filter(({ id }) => id !== targetId));

    const item = imagesPreview.find(({ id }) => id === targetId);
    if (item) URL.revokeObjectURL(item.src);
  };

  const reorderImages = (fromIndex: number, toIndex: number): void => {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= imagesPreview.length ||
      toIndex >= imagesPreview.length
    ) {
      return;
    }
    setImagesPreview((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
    setSelectedImages((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  const discardTweet = (): void => {
    setInputValue('');
    setIsAnonymous(false);
    setChannel(normalizePostChannel(defaultChannel || getActiveComposerDefaultChannel()));
    setVisibility('public');
    setAllowedUsers([]);
    setUserSearchQuery('');
    setVisited(false);
    if (studyShareActive) {
      setStudyShareActive(false);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('x-campus:study-share-active', { detail: { active: false } })
        );
      }
    }
    cleanImage();
    inputRef.current?.blur();
  };

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>): void => {
    const { value, selectionStart } = e.target;
    setInputValue(value);
    if (!value.trim() && studyShareActive) {
      setStudyShareActive(false);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('x-campus:study-share-active', { detail: { active: false } })
        );
      }
    }
    mentionController.syncCaret(value, selectionStart);
  };

  const handleInsertEmoji = (emoji: string): void => {
    setInputValue((prev) => prev + emoji);
    inputRef.current?.focus();
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    void sendTweet();
  };

  const handleFocus = (): void => setVisited(!loading);

  const isStudyShareMode =
    studyShareActive || inputValue.includes('【Campus Study') || inputValue.includes('#CampusStudy');
  const inputLimit = resolveComposerCharLimit({
    isVerified: isVerifiedUser,
    isStudyShareMode
  });
  const inputLength = inputValue.length;
  const isValidInput = !!inputValue.trim().length;
  const isCharLimitExceeded = inputLength > inputLimit;

  const isValidTweet =
    !isCharLimitExceeded && (isValidInput || isUploadingImages);

  const isFullScreenModal = Boolean(modal && !replyModal);
  const currentVisConfig =
    VISIBILITY_OPTIONS.find((o) => o.value === visibility) || VISIBILITY_OPTIONS[0];

  return (
    <form
      className={cn('flex flex-col', {
        '-mx-4': reply,
        'gap-2': replyModal,
        'h-full w-full max-w-2xl mx-auto flex-1': isFullScreenModal,
        'cursor-not-allowed': disabled
      })}
      onSubmit={handleSubmit}
    >
      {loading && (
        <div className='flex flex-col shrink-0'>
          <div className='h-1 w-full bg-main-sidebar-background overflow-hidden'>
            <motion.div
              className='h-full bg-main-accent transition-all duration-150'
              style={{ width: uploadProgress != null ? `${uploadProgress}%` : '100%' }}
              {...variants}
            />
          </div>
          {uploadProgress != null && (
            <div className='px-4 py-1 text-[11px] font-bold text-main-accent bg-main-accent/5 flex items-center justify-between'>
              <span>
                {uploadProgress >= 99
                  ? isZh
                    ? '媒体已接收，正在处理视频封面与编码...'
                    : 'Processing media...'
                  : isZh
                  ? `正在上传媒体文件 ${uploadProgress}%...`
                  : `Uploading media ${uploadProgress}%...`}
              </span>
              <span className='font-mono'>{uploadProgress}%</span>
            </div>
          )}
        </div>
      )}

      {/* 全屏发帖顶部导航栏 */}
      {isFullScreenModal && (
        <div className='sticky top-0 z-20 flex h-[53px] items-center justify-between border-b border-light-border bg-main-background/95 px-4 backdrop-blur-md dark:border-dark-border shrink-0'>
          <button
            type='button'
            onClick={() => closeModal?.()}
            className='inline-flex items-center gap-1.5 rounded-full px-2 py-1.5 text-sm font-bold text-light-primary hover:bg-light-primary/10 dark:text-dark-primary dark:hover:bg-dark-primary/10 transition'
          >
            <HeroIcon iconName='ArrowLeftIcon' className='h-5 w-5' />
            <span>{isZh ? '取消' : 'Cancel'}</span>
          </button>

          <div className='flex items-center gap-2'>
            <button
              type='button'
              onClick={() => setIsAnonymous(!isAnonymous)}
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold transition-all',
                isAnonymous
                  ? 'bg-[#0F1419] text-white dark:bg-white dark:text-black'
                  : 'border border-light-border text-light-secondary dark:border-dark-border dark:text-dark-secondary'
              )}
            >
              <HeroIcon
                className='h-3.5 w-3.5'
                iconName={isAnonymous ? 'EyeSlashIcon' : 'EyeIcon'}
              />
              <span>{t('composer.anonymous_mode')}</span>
            </button>

            <Button
              type='submit'
              disabled={!isValidTweet || loading}
              className='rounded-full bg-[#0F1419] px-5 py-1.5 text-sm font-bold text-white transition enabled:hover:opacity-90 disabled:opacity-40 dark:bg-white dark:text-[#0F1419]'
            >
              {loading ? (isZh ? '发布中...' : 'Posting...') : t('common.post')}
            </Button>
          </div>
        </div>
      )}

      {children}
      {reply && visited && (
        <motion.p
          className='ml-[75px] -mb-2 mt-2 text-light-secondary dark:text-dark-secondary'
          {...fromTop}
        >
          {isZh ? '回复 ' : 'Replying to '}
          <Link href={`/user/${parent?.username as string}`}>
            <a className='custom-underline text-main-accent'>
              @{parent?.username as string}
            </a>
          </Link>
        </motion.p>
      )}
      <div
        className={cn(
          'hover-animation grid w-full grid-cols-[auto,1fr] gap-3 px-4 py-3',
          isFullScreenModal && 'flex-1 content-start pt-5',
          reply
            ? 'pt-3 pb-1'
            : replyModal || isFullScreenModal
            ? 'border-b-0'
            : 'border-b border-light-border dark:border-dark-border',
          (disabled || loading) && 'pointer-events-none opacity-50'
        )}
      >
        <UserAvatar
          src={isAnonymous ? '/assets/avatars/anonymous.png' : photoURL}
          alt={isAnonymous ? 'Anonymous' : name}
          username={isAnonymous ? undefined : username}
        />
        <div className='flex w-full flex-col gap-3 min-w-0'>
          {/* 当前非全校公开时展示醒目的局部可见范围状态条 */}
          {!reply && visibility !== 'public' && (
            <div className='flex flex-wrap items-center justify-between gap-2 rounded-xl bg-main-accent/10 border border-main-accent/30 px-3 py-1.5 text-xs'>
              <div className='flex items-center gap-1.5 text-main-accent font-bold'>
                <HeroIcon className='h-4 w-4 shrink-0' iconName={currentVisConfig.icon} />
                <span>
                  {isZh ? currentVisConfig.labelZh : currentVisConfig.labelEn}：
                  <span className='font-normal opacity-90'>
                    {isZh ? currentVisConfig.descZh : currentVisConfig.descEn}
                  </span>
                </span>
              </div>
              <button
                type='button'
                onClick={() => {
                  setVisibility('public');
                  setAllowedUsers([]);
                }}
                className='text-[11px] font-bold text-light-secondary hover:text-light-primary dark:text-dark-secondary dark:hover:text-dark-primary'
              >
                {isZh ? '恢复公开' : 'Reset'}
              </button>
            </div>
          )}

          {/* 当选择 custom 指定同学可见时，展示搜索并勾选指定同学面板 */}
          {!reply && visibility === 'custom' && (
            <div
              onClick={(e) => e.stopPropagation()}
              className='rounded-2xl border border-light-border dark:border-dark-border bg-light-primary/[0.02] dark:bg-dark-primary/[0.03] p-3 space-y-2.5'
            >
              <div className='flex items-center justify-between text-xs'>
                <span className='font-bold text-light-primary dark:text-dark-primary'>
                  {isZh ? '搜索并添加可见同学' : 'Search & select allowed classmates'}
                </span>
                <span className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                  {isZh ? `已选 ${allowedUsers.length} 人` : `${allowedUsers.length} selected`}
                </span>
              </div>

              {allowedUsers.length > 0 && (
                <div className='flex flex-wrap gap-1.5'>
                  {allowedUsers.map((u) => (
                    <span
                      key={u.uid}
                      className='inline-flex items-center gap-1 rounded-full bg-main-accent/15 text-main-accent px-2.5 py-1 text-xs font-bold'
                    >
                      <span>{u.nickname}</span>
                      <button
                        type='button'
                        onClick={() => toggleAllowedUser(u)}
                        className='hover:opacity-75'
                      >
                        <HeroIcon iconName='XMarkIcon' className='h-3.5 w-3.5' />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className='relative'>
                <HeroIcon
                  iconName='MagnifyingGlassIcon'
                  className='h-4 w-4 text-light-secondary absolute left-3 top-1/2 -translate-y-1/2'
                />
                <input
                  type='text'
                  value={userSearchQuery}
                  onChange={(e) => setUserSearchQuery(e.target.value)}
                  placeholder={isZh ? '输入同学昵称、账号或 UID 搜索...' : 'Search by nickname, account or UID...'}
                  className='w-full pl-9 pr-3 py-1.5 rounded-xl bg-main-background border border-light-border dark:border-dark-border text-xs text-light-primary dark:text-dark-primary focus:outline-none focus:border-main-accent'
                />
              </div>

              {userSearchQuery.trim() && (
                <div className='max-h-40 overflow-y-auto divide-y divide-light-border/40 dark:divide-dark-border/40 rounded-xl border border-light-border/60 dark:border-dark-border/60 bg-main-background'>
                  {searchingUsers ? (
                    <div className='p-3 text-center text-xs text-light-secondary'>
                      {isZh ? '正在搜索...' : 'Searching...'}
                    </div>
                  ) : userSearchResults.length === 0 ? (
                    <div className='p-3 text-center text-xs text-light-secondary'>
                      {isZh ? '未找到匹配的同学' : 'No matching users found'}
                    </div>
                  ) : (
                    userSearchResults.map((u) => {
                      const selected = allowedUsers.some((item) => item.uid === u.uid);
                      return (
                        <button
                          key={u.uid}
                          type='button'
                          onClick={() => toggleAllowedUser(u)}
                          className='w-full px-3 py-2 flex items-center justify-between hover:bg-light-primary/5 dark:hover:bg-dark-primary/10 transition text-left'
                        >
                          <div className='flex items-center gap-2 min-w-0'>
                            <img
                              src={u.avatarUrl || '/assets/avatars/default.png'}
                              alt={u.nickname}
                              className='h-7 w-7 rounded-full object-cover shrink-0'
                            />
                            <div className='min-w-0'>
                              <div className='text-xs font-bold text-light-primary dark:text-dark-primary truncate'>
                                {u.nickname}
                              </div>
                              <div className='text-[10px] text-light-secondary truncate'>
                                @{u.account} {u.grade ? `· ${u.grade}` : ''} {u.className ? `· ${u.className}` : ''}
                              </div>
                            </div>
                          </div>
                          <div
                            className={cn(
                              'h-4 w-4 rounded flex items-center justify-center border shrink-0',
                              selected
                                ? 'bg-main-accent border-main-accent text-white'
                                : 'border-light-secondary/50'
                            )}
                          >
                            {selected && <HeroIcon iconName='CheckIcon' className='h-3 w-3' />}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}

          <InputForm
            modal={modal}
            reply={reply}
            formId={formId}
            visited={visited}
            loading={loading}
            inputRef={inputRef}
            replyModal={replyModal}
            inputValue={inputValue}
            isValidTweet={isValidTweet}
            isUploadingImages={isUploadingImages}
            inputLimit={inputLimit}
            isCharLimitExceeded={isCharLimitExceeded}
            isVerifiedUser={isVerifiedUser}
            charStatusId={charStatusId}
            channel={channel}
            setChannel={setChannel}
            visibility={visibility}
            setVisibility={setVisibility}
            customCount={allowedUsers.length}
            mentionController={mentionController}
            sendTweet={sendTweet}
            handleFocus={handleFocus}
            discardTweet={discardTweet}
            handleChange={handleChange}
            handleImageUpload={handleImageUpload}
          >
            {isUploadingImages && (
              <ImagePreview
                imagesPreview={imagesPreview}
                previewCount={previewCount}
                removeImage={!loading ? removeImage : undefined}
                reorderImages={!loading ? reorderImages : undefined}
              />
            )}
          </InputForm>
          <AnimatePresence initial={false}>
            {!loading && (
              <InputOptions
                reply={reply}
                modal={modal}
                inputLimit={inputLimit}
                inputLength={inputLength}
                isValidTweet={isValidTweet}
                isCharLimitExceeded={isCharLimitExceeded}
                isVerifiedUser={isVerifiedUser}
                charStatusId={charStatusId}
                isAnonymous={isAnonymous}
                setIsAnonymous={setIsAnonymous}
                visibility={visibility}
                setVisibility={setVisibility}
                customCount={allowedUsers.length}
                onInsertEmoji={handleInsertEmoji}
                onTriggerMention={() => {
                  setVisited(true);
                  mentionController.triggerAtButton();
                }}
                handleImageUpload={handleImageUpload}
              />
            )}
          </AnimatePresence>
        </div>
      </div>
    </form>
  );
}
