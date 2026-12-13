// src/components/tweet/tweet-share.tsx
import { useRef } from 'react';
import { Popover, Portal } from '@headlessui/react';
import { AnimatePresence, motion } from 'framer-motion';
import { toast } from 'react-hot-toast';
import { useI18n } from '@lib/i18n';
import { preventBubbling } from '@lib/utils';
import { Button } from '@components/ui/button';
import { getCanonicalShareOrigin } from '@components/modal/ip-domain-redirect-modal';
import { HeroIcon } from '@components/ui/hero-icon';
import { ToolTip } from '@components/ui/tooltip';
import { variants, useViewportAnchoredPanelStyle } from './tweet-actions';

type TweetShareProps = {
  userId?: string;
  tweetId: string;
  viewTweet?: boolean;
};

function FloatingSharePanel({
  open,
  triggerRef,
  onCopy,
  onSolveInStudy
}: {
  open: boolean;
  triggerRef: React.RefObject<HTMLDivElement>;
  onCopy: () => Promise<void>;
  onSolveInStudy: () => void;
}): JSX.Element {
  const { t, isZh } = useI18n();
  const panelStyle = useViewportAnchoredPanelStyle(open, triggerRef, {
    minSpaceBelowToPreferDown: 140,
    maxPanelHeight: 260
  });

  return (
    <Portal>
      <AnimatePresence>
        {open && (
          <Popover.Panel
            style={panelStyle}
            className='fixed z-[9990] whitespace-nowrap rounded-2xl border border-light-border dark:border-dark-border bg-white dark:bg-[#0F1419] p-1 text-light-primary dark:text-dark-primary shadow-[0_12px_36px_rgba(15,20,25,0.22)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.72)] outline-none'
            as={motion.div}
            onClick={preventBubbling()}
            {...variants}
            static
          >
            <Popover.Button
              className='accent-tab flex w-full items-center gap-3 rounded-xl px-4 py-2.5 text-sm font-semibold hover:bg-main-sidebar-background'
              as={Button}
              onClick={preventBubbling(onCopy)}
            >
              <HeroIcon iconName='LinkIcon' className='h-4 w-4' />
              {t('tweet.share')}
            </Popover.Button>
            <Popover.Button
              className='accent-tab flex w-full items-center gap-3 rounded-xl px-4 py-2.5 text-sm font-bold text-main-accent hover:bg-main-sidebar-background'
              as={Button}
              onClick={preventBubbling(onSolveInStudy)}
            >
              <HeroIcon iconName='AcademicCapIcon' className='h-4 w-4' />
              {isZh ? '用 Campus Study 解析' : 'Solve in Campus Study'}
            </Popover.Button>
          </Popover.Panel>
        )}
      </AnimatePresence>
    </Portal>
  );
}

export function TweetShare({
  tweetId,
  viewTweet
}: TweetShareProps): JSX.Element {
  const { t } = useI18n();
  const triggerWrapRef = useRef<HTMLDivElement>(null);

  const handleCopy = (closeMenu: () => void) => async (): Promise<void> => {
    closeMenu();
    try {
      const origin = getCanonicalShareOrigin();
      const url = `${origin}/tweet/${tweetId}`;
      if (navigator.clipboard && navigator.clipboard.writeText)
        await navigator.clipboard.writeText(url);
      toast.success(t('tweet.copied'));
    } catch {
      toast.error('Copy failed');
    }
  };

  const handleSolveInStudy = (closeMenu: () => void) => (): void => {
    closeMenu();
    if (typeof window !== 'undefined')
      window.location.assign(`/study/?sso=1&from_post=${encodeURIComponent(tweetId)}`);
  };

  return (
    <Popover className='relative'>
      {({ open, close }): JSX.Element => (
        <>
          <div ref={triggerWrapRef} className='inline-flex'>
            <Popover.Button
              className='group relative flex items-center gap-1 p-0 outline-none transition-none hover:text-accent-blue focus-visible:text-accent-blue'
            >
              <i
                className='relative rounded-full p-2 not-italic duration-200 group-hover:bg-accent-blue/10 
                           group-focus-visible:bg-accent-blue/10 group-focus-visible:ring-2 
                           group-focus-visible:ring-accent-blue/80 group-active:bg-accent-blue/20'
              >
                <HeroIcon
                  className={viewTweet ? 'h-6 w-6' : 'h-5 w-5'}
                  iconName='ArrowUpTrayIcon'
                />
                {!open && <ToolTip tip={t('tweet.share')} />}
              </i>
            </Popover.Button>
          </div>
          <FloatingSharePanel
            open={open}
            triggerRef={triggerWrapRef}
            onCopy={handleCopy(close)}
            onSolveInStudy={handleSolveInStudy(close)}
          />
        </>
      )}
    </Popover>
  );
}
