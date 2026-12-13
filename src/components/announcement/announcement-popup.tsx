// src/components/announcement/announcement-popup.tsx
// 全站公告弹窗：同一时间只有一个弹窗公告；点「我知道了」后不再弹出
// 登录用户：关闭记录存服务器（换设备也不再弹）；访客：存本机 localStorage
import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { Modal } from '@components/modal/modal';
import { HeroIcon } from '@components/ui/hero-icon';
import { useI18n } from '@lib/i18n';
import {
  hideAnnouncementPopupForSession,
  refreshAnnouncementStatus,
  useAnnouncementStatus
} from '@lib/hooks/useAnnouncementStatus';
import { AnnouncementContent, formatAnnouncementTime } from './announcement-content';

const LOCAL_KEY = 'xcampus:dismissed-popup-key';

function readLocalDismissed(): string | null {
  try {
    return window.localStorage.getItem(LOCAL_KEY);
  } catch {
    return null;
  }
}

export function AnnouncementPopup(): JSX.Element | null {
  const { popup, loggedIn, sessionHiddenPopupKey } = useAnnouncementStatus();
  const { isZh } = useI18n();
  const router = useRouter();
  const [mounted, setMounted] = useState(false);
  const [localDismissed, setLocalDismissed] = useState<string | null>(null);
  // 点遮罩关闭：本次浏览不再弹，下次打开网站仍会弹出（直到点「我知道了」）
  const [sessionHiddenKey, setSessionHiddenKey] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
    setLocalDismissed(readLocalDismissed());
  }, []);

  if (!mounted || !popup?.popupKey) return null;
  const key = popup.popupKey;
  const open =
    localDismissed !== key && sessionHiddenKey !== key && sessionHiddenPopupKey !== key;

  const dismiss = async (): Promise<void> => {
    try {
      window.localStorage.setItem(LOCAL_KEY, key);
    } catch {}
    setLocalDismissed(key);
    hideAnnouncementPopupForSession(key);
    if (loggedIn) {
      try {
        await fetch('/api/announcements/dismiss-popup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ popupKey: key })
        });
      } catch {}
      refreshAnnouncementStatus();
    }
  };

  return (
    <Modal
      open={open}
      closeModal={() => {
        setSessionHiddenKey(key);
        hideAnnouncementPopupForSession(key);
      }}
      className='flex items-center justify-center p-4'
      modalClassName='relative w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl bg-main-background p-5 shadow-xl'
    >
      <div className='flex items-start gap-3'>
        <div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-main-accent/10 text-main-accent'>
          <HeroIcon iconName='MegaphoneIcon' className='h-5 w-5' />
        </div>
        <div className='min-w-0 flex-1'>
          <p className='text-xs font-bold text-main-accent'>{isZh ? '站点公告' : 'Announcement'}</p>
          <h2 className='mt-0.5 break-words text-lg font-extrabold text-light-primary dark:text-dark-primary'>
            {popup.title}
          </h2>
          <p className='mt-0.5 text-xs text-light-secondary dark:text-dark-secondary'>
            {popup.author.nickname} · {formatAnnouncementTime(popup.createdAt, isZh)}
          </p>
        </div>
      </div>

      <AnnouncementContent content={popup.content} images={popup.images} className='mt-4' />

      <div className='mt-5 flex items-center justify-end gap-2'>
        <button
          type='button'
          onClick={() => {
            void dismiss();
            void router.push('/announcements');
          }}
          className='rounded-full px-4 py-2 text-sm font-bold text-light-secondary transition hover:text-light-primary dark:text-dark-secondary dark:hover:text-dark-primary'
        >
          {isZh ? '查看全部公告' : 'All announcements'}
        </button>
        <button
          type='button'
          onClick={() => void dismiss()}
          className='rounded-full bg-main-accent px-6 py-2 text-sm font-bold text-white transition hover:brightness-90'
        >
          {isZh ? '我知道了' : 'Got it'}
        </button>
      </div>
    </Modal>
  );
}
