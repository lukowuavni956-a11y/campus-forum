// src/components/input/input-form.tsx
import { useEffect, useState, useRef } from 'react';
import TextArea from 'react-textarea-autosize';
import { motion } from 'framer-motion';
import cn from 'clsx';
import { useModal } from '@lib/hooks/useModal';
import { useI18n } from '@lib/i18n';
import { POST_CHANNELS, getChannelConfig, type PostChannelId } from '@lib/channels';
import { Modal } from '@components/modal/modal';
import { ActionModal } from '@components/modal/action-modal';
import { HeroIcon } from '@components/ui/hero-icon';
import { VISIBILITY_OPTIONS } from './input-options';
import {
  MentionDropdown,
  type MentionAutocompleteController
} from './mention-dropdown';
import type {
  ReactNode,
  RefObject,
  ChangeEvent,
  KeyboardEvent,
  ClipboardEvent
} from 'react';
import type { Variants } from 'framer-motion';
import { VERIFIED_POST_CHAR_LIMIT } from '@lib/post-limits';
import type { PostVisibility } from '@lib/types/tweet';

type InputFormProps = {
  modal?: boolean;
  formId: string;
  loading: boolean;
  visited: boolean;
  reply?: boolean;
  children: ReactNode;
  inputRef: RefObject<HTMLTextAreaElement>;
  inputValue: string;
  replyModal?: boolean;
  isValidTweet: boolean;
  isUploadingImages: boolean;
  inputLimit?: number;
  isCharLimitExceeded?: boolean;
  isVerifiedUser?: boolean;
  charStatusId?: string;
  channel?: PostChannelId;
  setChannel?: (val: PostChannelId) => void;
  visibility?: PostVisibility;
  setVisibility?: (val: PostVisibility) => void;
  customCount?: number;
  mentionController?: MentionAutocompleteController;
  sendTweet: () => Promise<void>;
  handleFocus: () => void;
  discardTweet: () => void;
  handleChange: (e: ChangeEvent<HTMLTextAreaElement>) => void;
  handleImageUpload: (
    e: ChangeEvent<HTMLInputElement> | ClipboardEvent<HTMLTextAreaElement>
  ) => void;
};

const variants: Variants[] = [
  {
    initial: { y: -25, opacity: 0 },
    animate: { y: 0, opacity: 1, transition: { type: 'spring' } }
  },
  {
    initial: { x: 25, opacity: 0 },
    animate: { x: 0, opacity: 1, transition: { type: 'spring' } }
  }
];

export const [fromTop, fromBottom] = variants;

export function InputForm({
  modal,
  reply,
  formId,
  loading,
  visited,
  children,
  inputRef,
  replyModal,
  inputValue,
  isValidTweet,
  isUploadingImages,
  inputLimit = 280,
  isCharLimitExceeded = false,
  isVerifiedUser = false,
  charStatusId,
  channel = 'recommend',
  setChannel,
  visibility = 'public',
  setVisibility,
  customCount = 0,
  mentionController,
  sendTweet,
  handleFocus,
  discardTweet,
  handleChange,
  handleImageUpload
}: InputFormProps): JSX.Element {
  const { open, openModal, closeModal } = useModal();
  const { t, locale } = useI18n();
  const isZh = locale === 'zh';

  const [showVisibilityMenu, setShowVisibilityMenu] = useState(false);
  const [showChannelMenu, setShowChannelMenu] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const channelMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => handleShowHideNav(true), []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuContainerRef.current && !menuContainerRef.current.contains(target)) {
        setShowVisibilityMenu(false);
      }
      if (channelMenuRef.current && !channelMenuRef.current.contains(target)) {
        setShowChannelMenu(false);
      }
    };
    if (showVisibilityMenu || showChannelMenu) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showVisibilityMenu, showChannelMenu]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (mentionController && mentionController.handleKeyDown(e)) {
      return;
    }
  };

  const handleKeyboardShortcut = (
    e: KeyboardEvent<HTMLTextAreaElement>
  ): void => {
    const { key, ctrlKey } = e;
    if (
      key === 'ArrowLeft' ||
      key === 'ArrowRight' ||
      key === 'Home' ||
      key === 'End'
    ) {
      mentionController?.syncCaret();
      return;
    }

    if (!modal && key === 'Escape') {
      if (
        mentionController?.isOpen ||
        mentionController?.wasRecentlyDismissedByEscape()
      ) {
        return;
      }
      if (isValidTweet) {
        inputRef.current?.blur();
        openModal();
      } else {
        discardTweet();
      }
    } else if (
      ctrlKey &&
      key === 'Enter' &&
      isValidTweet &&
      !e.nativeEvent.isComposing &&
      e.keyCode !== 229
    ) {
      void sendTweet();
    }
  };

  const handleShowHideNav = (blur?: boolean) => (): void => {
    const sidebar = document.getElementById('sidebar') as HTMLElement;

    if (!sidebar) return;

    if (blur) {
      setTimeout(() => (sidebar.style.opacity = ''), 200);
      return;
    }

    if (window.innerWidth < 500) sidebar.style.opacity = '0';
  };

  const handleFormFocus = (): void => {
    handleShowHideNav()();
    handleFocus();
  };

  const handleClose = (): void => {
    discardTweet();
    closeModal();
  };

  const isTopVisibilityShown =
    (visited || modal || visibility !== 'public') &&
    !reply &&
    !replyModal &&
    !loading;

  const isChannelSelectorShown = !reply && !replyModal && !loading;

  const currentVis =
    VISIBILITY_OPTIONS.find((o) => o.value === visibility) ||
    VISIBILITY_OPTIONS[0];

  const currentChannel = getChannelConfig(channel);

  const topButtonLabel =
    visibility === 'public'
      ? 'Everyone'
      : `${isZh ? currentVis.labelZh : currentVis.labelEn}${
          visibility === 'custom' && customCount > 0 ? ` (${customCount})` : ''
        }`;

  return (
    <div className='flex min-h-[48px] w-full flex-col justify-center gap-4'>
      <Modal
        modalClassName='max-w-xs bg-main-background w-full p-8 rounded-2xl'
        open={open}
        closeModal={closeModal}
      >
        <ActionModal
          title={t('composer.discard_title')}
          description={t('composer.discard_desc')}
          mainBtnClassName='bg-accent-red hover:bg-accent-red/90 active:bg-accent-red/75'
          mainBtnLabel={t('common.discard')}
          action={handleClose}
          closeModal={closeModal}
        />
      </Modal>
      <div className='flex flex-col gap-4' ref={menuContainerRef}>
        {isTopVisibilityShown && (
          <div className='relative self-start'>
            <motion.button
              type='button'
              onClick={() => setShowVisibilityMenu((prev) => !prev)}
              className='custom-button accent-tab accent-bg-tab flex cursor-pointer items-center gap-1.5
                         self-start border border-light-line-reply py-0.5 px-3 text-sm text-main-accent
                         hover:bg-main-accent/10 active:bg-main-accent/20 dark:border-light-secondary'
              {...fromTop}
            >
              <HeroIcon className='h-3.5 w-3.5' iconName={currentVis.icon} />
              <p className='font-bold'>{topButtonLabel}</p>
              <HeroIcon
                className={cn(
                  'h-4 w-4 transition-transform',
                  showVisibilityMenu && 'rotate-180'
                )}
                iconName='ChevronDownIcon'
              />
            </motion.button>

            {showVisibilityMenu && setVisibility && (
              <div className='absolute left-0 top-9 z-40 w-64 rounded-2xl border border-light-border bg-main-background p-1.5 shadow-2xl dark:border-dark-border'>
                <div className='px-3 py-1.5 text-[11px] font-bold text-light-secondary dark:text-dark-secondary border-b border-light-border/60 dark:border-dark-border/60'>
                  {isZh ? '选择可见范围 (Who can see this post?)' : 'Who can see this post?'}
                </div>
                <div className='py-1 space-y-0.5'>
                  {VISIBILITY_OPTIONS.map((opt) => {
                    const active = visibility === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type='button'
                        onClick={() => {
                          setVisibility(opt.value);
                          setShowVisibilityMenu(false);
                        }}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition',
                          active
                            ? 'bg-main-accent/10 text-main-accent'
                            : 'text-light-primary hover:bg-light-primary/5 dark:text-dark-primary dark:hover:bg-dark-primary/10'
                        )}
                      >
                        <div className='flex items-center gap-2.5 min-w-0'>
                          <div
                            className={cn(
                              'flex h-7 w-7 shrink-0 items-center justify-center rounded-full',
                              active
                                ? 'bg-main-accent text-white'
                                : 'bg-light-primary/5 text-light-secondary dark:bg-dark-primary/10 dark:text-dark-secondary'
                            )}
                          >
                            <HeroIcon className='h-4 w-4' iconName={opt.icon} />
                          </div>
                          <div className='min-w-0'>
                            <div className='text-xs font-bold truncate'>
                              {opt.value === 'public'
                                ? isZh
                                  ? 'Everyone · 全校公开'
                                  : 'Everyone (Public)'
                                : isZh
                                ? opt.labelZh
                                : opt.labelEn}
                            </div>
                            <div className='text-[10px] text-light-secondary dark:text-dark-secondary truncate'>
                              {isZh ? opt.descZh : opt.descEn}
                            </div>
                          </div>
                        </div>
                        {active && (
                          <HeroIcon
                            className='h-4 w-4 shrink-0 text-main-accent'
                            iconName='CheckIcon'
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
        <div className='relative flex flex-col'>
          <label htmlFor={formId} className='sr-only'>
            {reply || replyModal ? t('composer.reply_placeholder') : t('composer.placeholder')}
          </label>
          <div className='flex items-center gap-3'>
            <TextArea
              id={formId}
              className='w-full min-w-0 resize-none bg-transparent text-xl outline-none
                         placeholder:text-light-secondary dark:placeholder:text-dark-secondary'
              value={inputValue}
              placeholder={
                reply || replyModal ? t('composer.reply_placeholder') : t('composer.placeholder')
              }
              aria-invalid={isCharLimitExceeded || undefined}
              aria-describedby={charStatusId}
              aria-autocomplete='list'
              aria-expanded={mentionController?.isOpen || undefined}
              aria-controls={
                mentionController?.isOpen ? mentionController.listboxId : undefined
              }
              aria-activedescendant={mentionController?.activeOptionId}
              onBlur={handleShowHideNav(true)}
              minRows={loading ? 1 : modal && !isUploadingImages ? 3 : 1}
              maxRows={isUploadingImages ? 5 : replyModal ? 10 : modal ? 16 : 14}
              onFocus={handleFormFocus}
              onClick={() => mentionController?.syncCaret()}
              onPaste={handleImageUpload}
              onKeyDown={handleKeyDown}
              onKeyUp={handleKeyboardShortcut}
              onChange={handleChange}
              ref={inputRef}
            />
          </div>
          {isCharLimitExceeded && (
            <p className='mt-2 rounded-xl border border-accent-red/30 bg-accent-red/10 px-3 py-1.5 text-xs font-medium text-accent-red'>
              {isZh
                ? isVerifiedUser
                  ? `内容已超出认证长文上限（最多 ${inputLimit.toLocaleString()} 字，当前 ${inputValue.length.toLocaleString()} 字）`
                  : `内容已超出当前上限（最多 ${inputLimit.toLocaleString()} 字；认证用户可发布 ${VERIFIED_POST_CHAR_LIMIT.toLocaleString()} 字长文）`
                : isVerifiedUser
                ? `Character limit exceeded (${inputValue.length.toLocaleString()} / ${inputLimit.toLocaleString()})`
                : `Limit exceeded (${inputValue.length.toLocaleString()} / ${inputLimit.toLocaleString()} — verified users can post up to ${VERIFIED_POST_CHAR_LIMIT.toLocaleString()} characters)`}
            </p>
          )}
          {mentionController && (
            <MentionDropdown
              controller={mentionController}
              inline={Boolean(modal)}
            />
          )}
        </div>
      </div>
      {children}

      {/* 原「所有人都可以回复」位置替换为：设置发布频道（推荐页 / 校园新闻 / 扩列 / 表白墙） */}
      {isChannelSelectorShown && (
        <motion.div
          ref={channelMenuRef}
          className='relative flex border-b border-light-border pb-2 dark:border-dark-border'
          {...fromBottom}
        >
          <button
            type='button'
            onClick={() => setShowChannelMenu((prev) => !prev)}
            className='custom-button accent-tab accent-bg-tab flex cursor-pointer items-center gap-1.5 py-0.5
                       px-3 text-xs sm:text-sm text-main-accent hover:bg-main-accent/10 active:bg-main-accent/20 rounded-full'
          >
            <HeroIcon className='h-4 w-4 shrink-0' iconName={currentChannel.icon} />
            <p className='font-bold'>
              {isZh
                ? `发布频道：${currentChannel.labelZh}`
                : `Channel: ${currentChannel.labelEn}`}
            </p>
            <HeroIcon
              className={cn(
                'h-3.5 w-3.5 transition-transform duration-150',
                showChannelMenu && 'rotate-180'
              )}
              iconName='ChevronDownIcon'
            />
          </button>

          {showChannelMenu && setChannel && (
            <div className='absolute left-0 bottom-9 sm:bottom-auto sm:top-8 z-40 w-72 rounded-2xl border border-light-border bg-main-background p-1.5 shadow-2xl dark:border-dark-border'>
              <div className='px-3 py-1.5 border-b border-light-border/60 dark:border-dark-border/60'>
                <div className='text-xs font-extrabold text-light-primary dark:text-dark-primary'>
                  {isZh ? '设置发布频道' : 'Select Post Channel'}
                </div>
                <div className='text-[10px] text-light-secondary dark:text-dark-secondary mt-0.5'>
                  {isZh
                    ? '发布到任何频道同样会出现在推荐页'
                    : 'Posts in any channel also appear in For You'}
                </div>
              </div>
              <div className='py-1 space-y-0.5'>
                {POST_CHANNELS.map((ch) => {
                  const active = channel === ch.id;
                  return (
                    <button
                      key={ch.id}
                      type='button'
                      onClick={() => {
                        setChannel(ch.id);
                        setShowChannelMenu(false);
                      }}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition',
                        active
                          ? 'bg-main-accent/10 text-main-accent'
                          : 'text-light-primary hover:bg-light-primary/5 dark:text-dark-primary dark:hover:bg-dark-primary/10'
                      )}
                    >
                      <div className='flex items-center gap-2.5 min-w-0'>
                        <div
                          className={cn(
                            'flex h-7 w-7 shrink-0 items-center justify-center rounded-full',
                            active
                              ? 'bg-main-accent text-white'
                              : 'bg-light-primary/5 text-light-secondary dark:bg-dark-primary/10 dark:text-dark-secondary'
                          )}
                        >
                          <HeroIcon className='h-4 w-4' iconName={ch.icon} />
                        </div>
                        <div className='min-w-0'>
                          <div className='text-xs font-bold truncate'>
                            {isZh ? ch.labelZh : ch.labelEn}
                          </div>
                          <div className='text-[10px] text-light-secondary dark:text-dark-secondary truncate'>
                            {isZh ? ch.descZh : ch.descEn}
                          </div>
                        </div>
                      </div>
                      {active && (
                        <HeroIcon
                          className='h-4 w-4 shrink-0 text-main-accent'
                          iconName='CheckIcon'
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </motion.div>
      )}
    </div>
  );
}
