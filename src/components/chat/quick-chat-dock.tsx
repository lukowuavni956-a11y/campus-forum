// src/components/chat/quick-chat-dock.tsx
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { HeroIcon } from '@components/ui/hero-icon';
import { UserAvatar } from '@components/user/user-avatar';
import { VerifiedBadge } from '@components/ui/verified-badge';
import { ConversationListSkeleton } from '@components/ui/skeleton';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { isYhfBotHidden, isYhfUserLike } from '@lib/ai-bots';
import { useE2EEMessaging } from '@lib/client/useE2EEMessaging';
import { isPinSessionUnlocked, ensurePinFreeE2EEKeys } from '@lib/client/crypto';
import { formatE2EEPreviewText } from './chat-message-bubble';
import { formatTwitterChatTime } from './conversation-list';

export function QuickChatDock(): JSX.Element | null {
  const { user } = useAuth();
  const router = useRouter();
  const { t, locale } = useI18n();
  const isZh = locale === 'zh';
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [pinEnabled, setPinEnabled] = useState<boolean>(false);
  const [canAccessChat, setCanAccessChat] = useState<boolean>(false);
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(false);

  const currentUid = user?.id || user?.uid || '';
  const isMessagesRoute = router.pathname.startsWith('/messages');

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 768px)');
    const updateMatch = () => setIsDesktopViewport(mq.matches);
    updateMatch();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', updateMatch);
      return () => mq.removeEventListener('change', updateMatch);
    }
    mq.addListener(updateMatch);
    return () => mq.removeListener(updateMatch);
  }, []);

  const syncPinState = useCallback(async () => {
    if (!currentUid || isMessagesRoute || !isDesktopViewport) {
      setPinEnabled(false);
      setCanAccessChat(false);
      return;
    }
    try {
      const res = await fetch('/api/users/e2ee-pin', {
        credentials: 'include',
        ...({ priority: 'low' } as Record<string, unknown>)
      });
      if (!res.ok) return;
      const data = await res.json();
      const enabled = Boolean(data.pinEnabled);
      setPinEnabled(enabled);
      if (!enabled) {
        await ensurePinFreeE2EEKeys(currentUid, user?.account || user?.username, data);
        setCanAccessChat(true);
      } else {
        setCanAccessChat(isPinSessionUnlocked(currentUid));
      }
    } catch {
      // 网络抖动时若本地未强制锁，降级检查会话解锁态
      setCanAccessChat(isPinSessionUnlocked(currentUid));
    }
  }, [currentUid, isMessagesRoute, isDesktopViewport, user?.account, user?.username]);

  useEffect(() => {
    void syncPinState();
  }, [syncPinState]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStateChange = () => {
      void syncPinState();
    };
    window.addEventListener('xcampus-pin-state-changed', onStateChange);
    window.addEventListener('xcampus-key-restored', onStateChange);
    return () => {
      window.removeEventListener('xcampus-pin-state-changed', onStateChange);
      window.removeEventListener('xcampus-key-restored', onStateChange);
    };
  }, [syncPinState]);

  const shouldEnableDockPolling = Boolean(
    user && !isMessagesRoute && isDesktopViewport && canAccessChat
  );

  const {
    conversations: rawConversations,
    conversationsLoading,
    refreshConversations
  } = useE2EEMessaging({
    currentUid: shouldEnableDockPolling ? currentUid : undefined,
    pollIntervalMs: isOpen ? 4000 : 15000,
    backgroundOnly: !isOpen,
    isChatWindowVisible: false
  });
  const conversations = isYhfBotHidden()
    ? rawConversations.filter((c) => !isYhfUserLike(c.peer))
    : rawConversations;

  // 如果在 /messages 页面或移动端视口，不展示右下角微型坞，避免视觉与轮询冗余
  if (!user || isMessagesRoute || !isDesktopViewport) {
    return null;
  }

  const totalUnread = conversations.reduce((acc, c) => acc + (c.unreadCount || 0), 0);

  return (
    <div className='fixed bottom-0 right-5 xl:right-8 z-30 hidden md:block select-none'>
      {/* 展开浮动抽屉（对齐 X / Twitter 桌面右下角私信抽屉） */}
      {isOpen && (
        <div className='w-[340px] h-[440px] bg-white dark:bg-black border border-[#CFD9DE] dark:border-[#2F3336] border-b-0 rounded-t-2xl shadow-[0_-6px_30px_rgba(15,20,25,0.16)] dark:shadow-[0_-6px_30px_rgba(255,255,255,0.08)] flex flex-col overflow-hidden'>
          <div
            onClick={() => setIsOpen(false)}
            className='flex items-center justify-between px-4 h-[52px] bg-white/95 dark:bg-black/95 border-b border-[#EFF3F4] dark:border-[#2F3336] cursor-pointer shrink-0'
          >
            <div className='flex items-center gap-2'>
              <span className='font-extrabold text-[17px] text-[#0F1419] dark:text-[#E7E9EA]'>
                {isZh ? '聊天' : t('nav.messages') || 'Messages'}
              </span>
              {totalUnread > 0 && (
                <span className='h-5 min-w-[20px] px-1.5 rounded-full bg-[#1D9BF0] text-white text-[11px] font-bold flex items-center justify-center'>
                  {totalUnread > 99 ? '99+' : totalUnread}
                </span>
              )}
            </div>
            <div className='flex items-center gap-1 text-[#0F1419] dark:text-[#E7E9EA]'>
              <button
                type='button'
                onClick={(e) => {
                  e.stopPropagation();
                  void router.push('/messages');
                }}
                title={isZh ? '进入全屏聊天页' : 'Expand to full page'}
                className='p-1.5 hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] rounded-full transition-colors'
              >
                <HeroIcon iconName='ArrowsPointingOutIcon' className='h-4 w-4' />
              </button>
              <span className='p-1.5 hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] rounded-full transition-colors'>
                <HeroIcon iconName='ChevronDownIcon' className='h-4 w-4 stroke-[2.2]' />
              </span>
            </div>
          </div>

          <div className='flex-1 overflow-y-auto'>
            {pinEnabled && !canAccessChat ? (
              <div className='p-6 flex flex-col items-center justify-center text-center gap-3 h-full'>
                <div className='h-11 w-11 rounded-full bg-[#1D9BF0]/10 text-[#1D9BF0] flex items-center justify-center'>
                  <HeroIcon iconName='LockClosedIcon' className='h-5 w-5' />
                </div>
                <div className='space-y-1'>
                  <div className='text-sm font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
                    {isZh ? '端到端加密会话已锁定' : 'Inbox Locked'}
                  </div>
                  <p className='text-xs text-[#536471] dark:text-[#71767B]'>
                    {isZh
                      ? '输入 6 位加密 PIN 码即可解锁私信与校园群聊'
                      : 'Enter your 6-digit PIN to unlock messages'}
                  </p>
                </div>
                <button
                  type='button'
                  onClick={() => void router.push('/messages')}
                  className='mt-1 px-5 py-2 rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] text-white text-xs font-bold transition active:scale-95'
                >
                  {isZh ? '前往解锁聊天' : 'Unlock Inbox'}
                </button>
              </div>
            ) : conversationsLoading && conversations.length === 0 ? (
              <ConversationListSkeleton count={5} compact />
            ) : conversations.length === 0 ? (
              <div className='p-8 flex flex-col items-center justify-center text-center gap-3 h-full'>
                <p className='text-xs text-[#536471] dark:text-[#71767B]'>
                  {isZh ? '暂无加密私信或群聊会话' : 'No conversations yet'}
                </p>
                <button
                  type='button'
                  onClick={() => void router.push('/messages')}
                  className='px-4 py-1.5 rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] text-white text-xs font-bold transition'
                >
                  {isZh ? '发起新私信' : 'New Message'}
                </button>
              </div>
            ) : (
              conversations.map((c) => {
                const isGroup = Boolean(c.isGroup || c.peer.isGroup);
                const isAnon = Boolean(c.isAnonymousChat);
                const hasUnread = (c.unreadCount || 0) > 0;
                const preview = formatE2EEPreviewText(c.lastMessage?.plaintext, isZh);

                return (
                  <div
                    key={c.id}
                    onClick={() => void router.push(`/messages/${c.id}`)}
                    className='px-3.5 py-2.5 hover:bg-[#F7F9F9] dark:hover:bg-[#16181C] cursor-pointer flex items-center gap-3 transition-colors'
                  >
                    {isGroup ? (
                      <div className='h-10 w-10 rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#1D9BF0] flex items-center justify-center shrink-0'>
                        <HeroIcon iconName='UserGroupIcon' className='h-5 w-5' />
                      </div>
                    ) : isAnon ? (
                      <div className='h-10 w-10 rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#0F1419] dark:text-[#E7E9EA] flex items-center justify-center shrink-0'>
                        <HeroIcon iconName='UserCircleIcon' className='h-6 w-6' />
                      </div>
                    ) : (
                      <UserAvatar
                        src={c.peer.avatar || '/assets/avatars/default.png'}
                        alt={c.peer.nickname}
                        size={40}
                        className='h-10 w-10 rounded-full shrink-0'
                      />
                    )}

                    <div className='flex-1 min-w-0'>
                      <div className='flex items-baseline justify-between gap-1.5'>
                        <div className='flex items-center gap-1 min-w-0'>
                          <span
                            className={`text-[14px] text-[#0F1419] dark:text-[#E7E9EA] truncate ${
                              hasUnread ? 'font-bold' : 'font-semibold'
                            }`}
                          >
                            {c.peer.nickname}
                          </span>
                          {!isGroup && !isAnon && (
                            <VerifiedBadge
                              verified={c.peer.verified}
                              verifiedType={c.peer.verifiedType}
                              className='h-3.5 w-3.5 shrink-0'
                            />
                          )}
                        </div>
                        <span className='text-[11px] text-[#536471] dark:text-[#71767B] shrink-0'>
                          {formatTwitterChatTime(c.lastMessageAt, isZh)}
                        </span>
                      </div>
                      <div className='flex items-center justify-between gap-2 mt-0.5'>
                        <span
                          className={`text-[13px] truncate ${
                            hasUnread
                              ? 'font-semibold text-[#0F1419] dark:text-[#E7E9EA]'
                              : 'text-[#536471] dark:text-[#71767B]'
                          }`}
                        >
                          {preview}
                        </span>
                        {hasUnread && (
                          <span className='h-4 min-w-[16px] px-1 rounded-full bg-[#1D9BF0] text-white text-[10px] font-bold flex items-center justify-center shrink-0'>
                            {c.unreadCount > 99 ? '99+' : c.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* 折叠胶囊入口条（对齐 X 桌面右下角 Messages 悬停条） */}
      {!isOpen && (
        <button
          type='button'
          onClick={() => {
            setIsOpen(true);
            void refreshConversations();
          }}
          className='w-[290px] flex items-center justify-between px-4 h-[48px] bg-white dark:bg-black border border-[#CFD9DE] dark:border-[#2F3336] border-b-0 rounded-t-2xl shadow-[0_-4px_20px_rgba(15,20,25,0.1)] dark:shadow-[0_-4px_20px_rgba(255,255,255,0.06)] hover:bg-[#F7F9F9] dark:hover:bg-[#16181C] transition-all text-[#0F1419] dark:text-[#E7E9EA]'
        >
          <div className='flex items-center gap-2.5'>
            <span className='font-extrabold text-[17px]'>
              {isZh ? '聊天' : t('nav.messages') || 'Messages'}
            </span>
            {totalUnread > 0 && (
              <span className='h-5 min-w-[20px] px-1.5 rounded-full bg-[#1D9BF0] text-white text-[11px] font-bold flex items-center justify-center'>
                {totalUnread > 99 ? '99+' : totalUnread}
              </span>
            )}
          </div>
          <div className='flex items-center gap-1.5 text-[#0F1419] dark:text-[#E7E9EA]'>
            <span
              onClick={(e) => {
                e.stopPropagation();
                void router.push('/messages');
              }}
              title={isZh ? '全屏打开聊天' : 'Full screen'}
              className='p-1.5 rounded-full hover:bg-[#EFF3F4] dark:hover:bg-[#202327] transition-colors'
            >
              <HeroIcon iconName='ArrowsPointingOutIcon' className='h-4 w-4' />
            </span>
            <HeroIcon iconName='ChevronUpIcon' className='h-4 w-4 stroke-[2.2]' />
          </div>
        </button>
      )}
    </div>
  );
}
