// src/components/input/input-options.tsx
import { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import cn from 'clsx';
import { Modal } from '@components/modal/modal';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';
import { ToolTip } from '@components/ui/tooltip';
import { useI18n } from '@lib/i18n';
import { variants } from './input';
import { ProgressBar } from './progress-bar';
import type { ChangeEvent, ClipboardEvent } from 'react';
import type { PostVisibility } from '@lib/types/tweet';
import type { IconName } from '@components/ui/hero-icon';

const QUICK_EMOJIS = [
  '😂', '🥹', '😍', '🔥', '🎉', '👍', '❤️', '😭',
  '🤔', '✨', '🎓', '📚', '🏀', '☕', '🌙', '🫡'
];

export interface VisibilityOptionConfig {
  value: PostVisibility;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
  icon: IconName;
}

export const VISIBILITY_OPTIONS: VisibilityOptionConfig[] = [
  {
    value: 'public',
    labelZh: '全校公开',
    labelEn: 'Public',
    descZh: '全校所有同学均可查看',
    descEn: 'Visible to everyone on campus',
    icon: 'GlobeAmericasIcon'
  },
  {
    value: 'same_grade',
    labelZh: '仅同届可见',
    labelEn: 'Same Grade',
    descZh: '仅限与你同一年级的同学可见',
    descEn: 'Only students in your grade',
    icon: 'AcademicCapIcon'
  },
  {
    value: 'same_class',
    labelZh: '仅同班可见',
    labelEn: 'Same Class',
    descZh: '仅限与你同一班级的同学可见',
    descEn: 'Only classmates in your class',
    icon: 'UserGroupIcon'
  },
  {
    value: 'followers',
    labelZh: '仅粉丝可见',
    labelEn: 'Followers',
    descZh: '仅限关注你的同学可见',
    descEn: 'Only your followers',
    icon: 'UsersIcon'
  },
  {
    value: 'custom',
    labelZh: '指定同学可见',
    labelEn: 'Specific Users',
    descZh: '仅你搜索并勾选的指定同学可见',
    descEn: 'Only selected classmates',
    icon: 'UserPlusIcon'
  },
  {
    value: 'self',
    labelZh: '仅自己可见',
    labelEn: 'Only Me',
    descZh: '私密树洞，仅你自己可见',
    descEn: 'Private to you only',
    icon: 'LockClosedIcon'
  }
];

type InputOptionsProps = {
  reply?: boolean;
  modal?: boolean;
  inputLimit: number;
  inputLength: number;
  isValidTweet: boolean;
  isCharLimitExceeded: boolean;
  isVerifiedUser?: boolean;
  charStatusId?: string;
  isAnonymous?: boolean;
  setIsAnonymous?: (val: boolean) => void;
  visibility?: PostVisibility;
  setVisibility?: (val: PostVisibility) => void;
  customCount?: number;
  onInsertEmoji?: (emoji: string) => void;
  onTriggerMention?: () => void;
  handleImageUpload: (
    e: ChangeEvent<HTMLInputElement> | ClipboardEvent<HTMLTextAreaElement>,
    preferVideo?: boolean
  ) => void;
};

export function InputOptions({
  reply,
  modal,
  inputLimit,
  inputLength,
  isValidTweet,
  isCharLimitExceeded,
  isVerifiedUser = false,
  charStatusId,
  isAnonymous = false,
  setIsAnonymous,
  visibility = 'public',
  setVisibility,
  customCount = 0,
  onInsertEmoji,
  onTriggerMention,
  handleImageUpload
}: InputOptionsProps): JSX.Element {
  const inputImageRef = useRef<HTMLInputElement>(null);
  const inputVideoRef = useRef<HTMLInputElement>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showVisibilityMenu, setShowVisibilityMenu] = useState(false);
  const [legacyApkPromptOpen, setLegacyApkPromptOpen] = useState(false);
  const { t, locale } = useI18n();
  const isZh = locale === 'zh';

  const currentVis =
    VISIBILITY_OPTIONS.find((o) => o.value === visibility) || VISIBILITY_OPTIONS[0];

  const isLegacyAndroidAppV1 = (): boolean => {
    if (typeof navigator === 'undefined') return false;
    return /\bJWApp\/1\.0\b/i.test(navigator.userAgent || '');
  };

  const onClickImage = (): void => {
    if (inputImageRef.current) {
      inputImageRef.current.value = '';
      inputImageRef.current.click();
    }
  };

  const onClickVideo = (): void => {
    if (isLegacyAndroidAppV1()) {
      setLegacyApkPromptOpen(true);
      return;
    }
    if (inputVideoRef.current) {
      inputVideoRef.current.value = '';
      inputVideoRef.current.click();
    }
  };

  return (
    <motion.div className='relative flex flex-wrap items-center justify-between gap-2 pt-2' {...variants}>
      {/* 旧版安卓客户端 (JWApp/1.0) 视频上传升级引导弹窗 */}
      {legacyApkPromptOpen && (
        <Modal
          modalClassName='max-w-sm bg-main-background w-full p-6 rounded-2xl border border-light-border dark:border-dark-border shadow-xl'
          open={legacyApkPromptOpen}
          closeModal={() => setLegacyApkPromptOpen(false)}
        >
          <div className='flex flex-col gap-4'>
            <div className='flex items-center gap-2 text-base font-extrabold text-light-primary dark:text-dark-primary'>
              <HeroIcon iconName='VideoCameraIcon' className='h-5 w-5 text-main-accent' />
              <span>{isZh ? '升级安卓客户端以传视频' : 'Update Android App for Video'}</span>
            </div>
            <p className='text-xs leading-relaxed text-light-secondary dark:text-dark-secondary'>
              {isZh
                ? '检测到您正在使用旧版 JW 安卓客户端（v1.0），旧版系统相册接口仅显示图片。请点击下方按钮下载安装最新 v1.1 版即可直接选视频上传（若提示签名冲突，先卸载旧版再安装即可，账号与聊天记录不受影响）。'
                : 'Your current Android app (v1.0) only opens the photo picker. Update to v1.1 to select and upload videos.'}
            </p>
            <div className='flex flex-col gap-2 pt-1'>
              <a
                href='/JW.apk?v=1.4.0'
                onClick={() => setLegacyApkPromptOpen(false)}
                className='flex w-full items-center justify-center gap-2 rounded-full bg-main-accent px-4 py-2.5 text-xs font-extrabold text-white hover:opacity-90 transition'
              >
                <HeroIcon iconName='ArrowDownTrayIcon' className='h-4 w-4' />
                <span>{isZh ? '立即下载新版安卓 App (v1.1)' : 'Download Android App v1.1'}</span>
              </a>
              <button
                type='button'
                onClick={() => {
                  setLegacyApkPromptOpen(false);
                  if (inputVideoRef.current) {
                    inputVideoRef.current.value = '';
                    inputVideoRef.current.click();
                  }
                }}
                className='w-full rounded-full border border-light-border dark:border-dark-border px-4 py-2 text-xs font-bold text-light-secondary hover:text-light-primary dark:hover:text-dark-primary transition'
              >
                {isZh ? '仍尝试打开选择器' : 'Try opening file picker anyway'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      <div className='flex flex-wrap items-center gap-0.5 sm:gap-1 text-main-accent'>
        {/* 图片与综合媒体选择器 */}
        <input
          className='hidden'
          type='file'
          accept='image/*,video/*'
          onChange={(e) => handleImageUpload(e, false)}
          ref={inputImageRef}
          multiple
        />
        {/* 独立视频选择器 */}
        <input
          className='hidden'
          type='file'
          accept='video/*'
          onChange={(e) => handleImageUpload(e, true)}
          ref={inputVideoRef}
        />

        {/* 上传图片按钮 */}
        <Button
          type='button'
          className='accent-tab accent-bg-tab group relative rounded-full p-2 hover:bg-main-accent/10 active:bg-main-accent/20'
          onClick={onClickImage}
        >
          <HeroIcon className='h-5 w-5' iconName='PhotoIcon' />
          <ToolTip tip={isZh ? '图片 / 视频' : 'Photos & Video'} modal={modal} />
        </Button>

        {/* 上传视频快捷按钮 */}
        <Button
          type='button'
          className='accent-tab accent-bg-tab group relative rounded-full p-2 hover:bg-main-accent/10 active:bg-main-accent/20'
          onClick={onClickVideo}
        >
          <HeroIcon className='h-5 w-5' iconName='VideoCameraIcon' />
          <ToolTip tip={isZh ? '上传视频' : 'Video'} modal={modal} />
        </Button>

        {/* 表情选择器按钮 */}
        <div className='relative'>
          <Button
            type='button'
            className='accent-tab accent-bg-tab group relative rounded-full p-2 hover:bg-main-accent/10 active:bg-main-accent/20'
            onClick={() => {
              setShowEmojiPicker((prev) => !prev);
            }}
          >
            <HeroIcon className='h-5 w-5' iconName='FaceSmileIcon' />
            <ToolTip tip={isZh ? '表情' : 'Emoji'} modal={modal} />
          </Button>
          {showEmojiPicker && (
            <div className='absolute bottom-11 left-0 z-30 grid w-56 grid-cols-4 gap-1.5 rounded-2xl border border-light-border bg-main-background p-2.5 shadow-xl dark:border-dark-border'>
              {QUICK_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type='button'
                  onClick={() => {
                    onInsertEmoji?.(emoji);
                    setShowEmojiPicker(false);
                  }}
                  className='flex h-9 w-full items-center justify-center rounded-lg text-lg hover:bg-light-primary/10 dark:hover:bg-dark-primary/10 transition'
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* @ 提及同学快捷按钮 */}
        {onTriggerMention && (
          <Button
            type='button'
            aria-label={isZh ? '提及同学 @' : 'Mention user @'}
            className='accent-tab accent-bg-tab group relative rounded-full p-2 hover:bg-main-accent/10 active:bg-main-accent/20'
            onClick={() => {
              setShowEmojiPicker(false);
              onTriggerMention();
            }}
          >
            <HeroIcon className='h-5 w-5' iconName='AtSymbolIcon' />
            <ToolTip tip={isZh ? '提及同学 @' : 'Mention @'} modal={modal} />
          </Button>
        )}

        {/* 匿名模式切换开关（严格且仅用 Anonymous Mode / 匿名模式） */}
        {setIsAnonymous && !reply && (
          <button
            type='button'
            onClick={() => setIsAnonymous(!isAnonymous)}
            className={cn(
              'ml-1 inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold transition-all duration-200 outline-none',
              isAnonymous
                ? 'bg-[#0F1419] text-white shadow-sm dark:bg-white dark:text-black'
                : 'border border-light-border text-light-secondary hover:border-light-primary hover:text-light-primary dark:border-dark-border dark:text-dark-secondary dark:hover:border-white dark:hover:text-white'
            )}
            title={t('composer.anonymous_mode')}
          >
            <HeroIcon
              className={cn('h-3.5 w-3.5 shrink-0', isAnonymous ? 'fill-current' : '')}
              iconName={isAnonymous ? 'EyeSlashIcon' : 'EyeIcon'}
            />
            <span>{t('composer.anonymous_mode')}</span>
          </button>
        )}
      </div>

      <div className='flex items-center gap-2 sm:gap-3 ml-auto'>
        <span
          id={charStatusId}
          className={cn(
            'whitespace-nowrap text-xs tabular-nums transition-colors',
            isCharLimitExceeded
              ? 'font-bold text-accent-red'
              : inputLength === 0 && isVerifiedUser
              ? 'rounded-full bg-main-accent/10 px-2.5 py-0.5 text-[11px] font-semibold text-main-accent'
              : isVerifiedUser || inputLength >= 140
              ? 'text-light-secondary dark:text-dark-secondary'
              : 'sr-only'
          )}
        >
          {isCharLimitExceeded
            ? isZh
              ? `超出 ${(inputLength - inputLimit).toLocaleString()} 字`
              : `${(inputLength - inputLimit).toLocaleString()} over limit`
            : inputLength === 0 && isVerifiedUser
            ? isZh
              ? `长文 · ${inputLimit.toLocaleString()} 字`
              : `Long post · ${inputLimit.toLocaleString()}`
            : `${inputLength.toLocaleString()} / ${inputLimit.toLocaleString()}`}
        </span>
        <motion.div
          className='flex items-center gap-2 sm:gap-3'
          animate={inputLength ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0 }}
        >
          <ProgressBar
            modal={modal}
            inputLimit={inputLimit}
            inputLength={inputLength}
            isCharLimitExceeded={isCharLimitExceeded}
            isVerifiedUser={isVerifiedUser}
          />
        </motion.div>
        <Button
          type='submit'
          className={cn(
            'accent-tab shrink-0 whitespace-nowrap rounded-full px-4 sm:px-5 py-1.5 font-bold text-white transition enabled:hover:opacity-90 enabled:active:scale-95',
            reply || modal
              ? 'bg-main-accent'
              : 'bg-[#0F1419] dark:bg-white dark:text-[#0F1419]'
          )}
          disabled={!isValidTweet}
        >
          {reply || modal ? t('common.reply') : t('common.post')}
        </Button>
      </div>
    </motion.div>
  );
}
