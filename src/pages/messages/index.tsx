// src/pages/messages/index.tsx
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { MainLayout } from '@components/layout/main-layout';
import { SEO } from '@components/common/seo';
import { HeroIcon } from '@components/ui/hero-icon';
import { MessagesPageSkeleton } from '@components/ui/skeleton';
import { Modal } from '@components/modal/modal';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { isYhfBotHidden, isYhfIdentifier } from '@lib/ai-bots';
import { useE2EEMessaging } from '@lib/client/useE2EEMessaging';
import { useMobileVisualViewport } from '@lib/hooks/useMobileVisualViewport';
import {
  useResizableChatPanes,
  PaneResizeHandle
} from '@lib/hooks/useResizableChatPanes';
import {
  isPinSessionUnlocked,
  setPinSessionUnlocked,
  ensurePinFreeE2EEKeys
} from '@lib/client/crypto';
import { ConversationList } from '@components/chat/conversation-list';
import { ChatWindow } from '@components/chat/chat-window';
import { KeyBackupModal } from '@components/chat/key-backup-modal';
import { NewConversationModal } from '@components/chat/new-conversation-modal';
import { GroupModal } from '@components/chat/group-modal';
import { E2EEPinGate, type PinVaultServerState } from '@components/chat/e2ee-pin-gate';
import type { CSSProperties, ReactElement } from 'react';

export default function MessagesPage(): JSX.Element {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const { t, isZh } = useI18n();

  const currentUid = user?.id || user?.uid;

  const rawRecipientQuery =
    (router.query.recipient as string) || (router.query.uid as string) || null;
  const recipientQuery =
    rawRecipientQuery && isYhfBotHidden() && isYhfIdentifier(rawRecipientQuery)
      ? null
      : rawRecipientQuery;
  const anonPostIdQuery = (router.query.anonPostId as string) || null;
  const keyQuery = (router.query.key as string) || null;

  const [isKeyModalOpen, setIsKeyModalOpen] = useState<boolean>(false);
  const [isNewConvModalOpen, setIsNewConvModalOpen] = useState<boolean>(false);
  const [isGroupModalOpen, setIsGroupModalOpen] = useState<boolean>(false);
  const [isChangePinModalOpen, setIsChangePinModalOpen] = useState<boolean>(false);
  const [mobileShowChat, setMobileShowChat] = useState<boolean>(() =>
    Boolean(recipientQuery || (anonPostIdQuery && keyQuery))
  );

  const [vaultLoading, setVaultLoading] = useState<boolean>(true);
  const [vaultState, setVaultState] = useState<PinVaultServerState>({
    pinEnabled: false,
    hasPin: false,
    salt: null,
    iv: null,
    encryptedPrivateKey: null,
    autoPrivateKey: null,
    publicKey: null,
    publicKeyFingerprint: null
  });
  const [pinUnlocked, setPinUnlocked] = useState<boolean>(false);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState<boolean>(false);

  useEffect(() => {
    setHydrated(true);
  }, []);

  // 锁定移动端真实可视区域高度与 offsetTop，彻底解决软键盘弹出把屏幕往上顶、看不到对方文字的问题
  const mobileVp = useMobileVisualViewport(true);

  // 电脑端三板块宽度自由拖拽调节
  const { widths: paneWidths, updatePaneWidth, resetPaneWidth } =
    useResizableChatPanes();

  const fetchPinVaultState = useCallback(async () => {
    if (!currentUid) {
      setVaultLoading(false);
      setVaultError(null);
      return;
    }
    setVaultError(null);
    let lastError = '无法连接加密密钥服务，请检查网络后重试';
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
        try {
          const res = await fetch('/api/users/e2ee-pin', {
            credentials: 'include',
            ...(controller ? { signal: controller.signal } : {})
          });
          if (res.ok) {
            const data = await res.json();
            const enabled = Boolean(data.pinEnabled);
            setVaultState({
              pinEnabled: enabled,
              hasPin: enabled,
              salt: data.salt || null,
              iv: data.iv || null,
              encryptedPrivateKey: data.encryptedPrivateKey || null,
              autoPrivateKey: data.autoPrivateKey || null,
              publicKey: data.publicKey || null,
              publicKeyFingerprint: data.publicKeyFingerprint || null
            });
            if (!enabled) {
              await ensurePinFreeE2EEKeys(currentUid, user?.account || user?.username, data);
              setPinUnlocked(true);
            } else {
              setPinUnlocked(isPinSessionUnlocked(currentUid));
            }
            setVaultError(null);
            return;
          }
          const errJson = await res.json().catch(() => null);
          lastError = errJson?.error || `加密密钥状态加载失败 (${res.status})`;
          if (res.status < 500 && res.status !== 408 && res.status !== 429) {
            break;
          }
        } catch (err: any) {
          lastError = err?.name === 'AbortError'
            ? '加密密钥状态请求超时，请点击重试'
            : err?.message || '网络波动导致加密密钥初始化失败，请点击重试';
        } finally {
          if (timer) clearTimeout(timer);
        }
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 600));
        }
      }
      setVaultError(lastError);
    } finally {
      setVaultLoading(false);
    }
  }, [currentUid, user?.account, user?.username]);

  useEffect(() => {
    void fetchPinVaultState();
  }, [fetchPinVaultState]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPinChanged = () => {
      void fetchPinVaultState();
    };
    window.addEventListener('xcampus-pin-state-changed', onPinChanged);
    return () => window.removeEventListener('xcampus-pin-state-changed', onPinChanged);
  }, [fetchPinVaultState]);

  const {
    conversations,
    messages,
    activeConversationId,
    activePeerUser,
    activePeerFingerprint,
    typingUsers,
    hasKey,
    conversationsLoading,
    messagesLoading,
    peerLoading,
    isSending,
    sendMessage,
    retryFailedMessage,
    notifyTyping,
    selectConversation,
    clearActiveConversation,
    refreshConversations
  } = useE2EEMessaging({
    currentUid: pinUnlocked ? currentUid : undefined,
    activeRecipientId: recipientQuery,
    isAnonymousChat: Boolean(anonPostIdQuery),
    anonPostId: anonPostIdQuery,
    recipientPublicKeyOverride: keyQuery,
    isChatWindowVisible:
      !mobileVp.isMobile ||
      mobileShowChat ||
      Boolean(recipientQuery || (anonPostIdQuery && keyQuery))
  });

  // 当通过 URL query 参数直接发起对聊时，移动端自动切入聊天窗
  useEffect(() => {
    if (recipientQuery || (anonPostIdQuery && keyQuery)) {
      setMobileShowChat(true);
    }
  }, [recipientQuery, anonPostIdQuery, keyQuery]);

  // 完整返回会话列表逻辑
  const handleBackToList = useCallback(() => {
    setMobileShowChat(false);
    clearActiveConversation();
    if (recipientQuery || anonPostIdQuery || keyQuery) {
      void router.replace('/messages', undefined, { shallow: true });
      return;
    }
    if (typeof window !== 'undefined' && window.history.state?.mobileChatOpen) {
      window.history.back();
    }
  }, [clearActiveConversation, recipientQuery, anonPostIdQuery, keyQuery, router]);

  // 监听手机系统级物理返回键 / 左滑手势 (popstate) 与底部导航重置事件
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      if (mobileShowChat) {
        setMobileShowChat(false);
        clearActiveConversation();
      }
    };
    const onResetMessages = () => {
      setMobileShowChat(false);
      clearActiveConversation();
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('xcampus-messages-reset', onResetMessages);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('xcampus-messages-reset', onResetMessages);
    };
  }, [mobileShowChat, clearActiveConversation]);

  if (authLoading || (user && vaultLoading)) {
    const hasInitialTarget =
      hydrated && Boolean(recipientQuery || (anonPostIdQuery && keyQuery));
    return (
      <>
        <SEO title={`${isZh ? '聊天' : t('nav.messages') || 'Chat'} / JW`} />
        <MessagesPageSkeleton
          listWidth={paneWidths.listWidth}
          chatWidth={paneWidths.chatWidth}
          showChatOnMobile={hasInitialTarget}
          hasActiveTarget={hasInitialTarget}
        />
      </>
    );
  }

  if (!user || !currentUid) {
    return (
      <main
        style={{
          width: mobileVp.isMobile
            ? undefined
            : `${paneWidths.listWidth + paneWidths.chatWidth}px`
        }}
        className='flex max-w-full w-full md:shrink-0 flex-col items-center justify-center min-h-[85vh] p-8 text-center space-y-4 bg-white dark:bg-black border-r border-[#EFF3F4] dark:border-[#2F3336]'
      >
        <div className='p-4 rounded-full bg-[#1D9BF0]/10 text-[#1D9BF0]'>
          <HeroIcon iconName='LockClosedIcon' className='h-10 w-10' />
        </div>
        <h2 className='text-xl font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
          请登录后使用聊天功能
        </h2>
        <p className='text-sm text-[#536471] dark:text-[#71767B] max-w-sm'>
          JW 采用零明文端到端加密与 PIN 码防护体系，通信仅对你与聊天成员开放。
        </p>
      </main>
    );
  }

  const paneVarsStyle = {
    '--chat-list-w': `${paneWidths.listWidth}px`,
    '--chat-win-w': `${paneWidths.chatWidth}px`
  } as CSSProperties;

  if (vaultError && !pinUnlocked) {
    return (
      <>
        <SEO title={`${isZh ? '聊天' : t('nav.messages') || 'Chat'} / JW`} />
        <main
          style={{
            width: mobileVp.isMobile
              ? undefined
              : `${paneWidths.listWidth + paneWidths.chatWidth}px`
          }}
          className='flex max-w-full w-full md:shrink-0 flex-col items-center justify-center min-h-[85vh] p-8 text-center space-y-4 bg-white dark:bg-black border-r border-[#EFF3F4] dark:border-[#2F3336] pb-[53px] md:pb-0'
        >
          <div className='p-4 rounded-full bg-[#F4212E]/10 text-[#F4212E]'>
            <HeroIcon iconName='ExclamationTriangleIcon' className='h-10 w-10' />
          </div>
          <h2 className='text-lg font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
            {isZh ? '加密通信初始化失败' : 'Failed to initialize encrypted chat'}
          </h2>
          <p className='text-sm text-[#536471] dark:text-[#71767B] max-w-sm'>
            {vaultError}
          </p>
          <button
            type='button'
            onClick={() => {
              setVaultLoading(true);
              void fetchPinVaultState();
            }}
            className='px-6 py-2.5 rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] text-white text-sm font-bold transition active:scale-95'
          >
            {isZh ? '重新加载加密会话' : 'Retry'}
          </button>
        </main>
      </>
    );
  }

  // 仅当用户在设置中手动启用了 PIN 码保护、且当前会话尚未输入 PIN 解锁时，才展示 PIN 门禁界面（默认关闭 PIN）
  if (vaultState.pinEnabled && !pinUnlocked) {
    return (
      <>
        <SEO title={`${isZh ? '聊天' : t('nav.messages') || 'Chat'} / JW`} />
        <main
          style={{
            width: mobileVp.isMobile
              ? undefined
              : `${paneWidths.listWidth + paneWidths.chatWidth}px`
          }}
          className='flex max-w-full w-full md:shrink-0 min-h-[85vh] bg-white dark:bg-black border-r border-[#EFF3F4] dark:border-[#2F3336] pb-[53px] md:pb-0'
        >
          <E2EEPinGate
            uid={currentUid}
            account={user.account || user.username}
            vaultState={vaultState}
            onUnlocked={() => {
              setPinUnlocked(true);
              void fetchPinVaultState();
              void refreshConversations();
            }}
          />
        </main>
      </>
    );
  }

  const handleSelectConv = (conv: any) => {
    setMobileShowChat(true);
    selectConversation(conv);
    if (recipientQuery || anonPostIdQuery || keyQuery) {
      void router.replace('/messages', undefined, { shallow: true });
      return;
    }
    if (
      typeof window !== 'undefined' &&
      window.innerWidth < 768 &&
      !window.history.state?.mobileChatOpen
    ) {
      window.history.pushState(
        {
          ...(window.history.state || {}),
          mobileChatOpen: true,
          convId: conv.id
        },
        '',
        `${window.location.pathname}${window.location.search}`
      );
    }
  };

  const handleSelectAiAgent = (agent: 'jw' | 'yhf', existingConv?: any) => {
    if (agent === 'yhf' && isYhfBotHidden()) {
      return;
    }
    if (existingConv) {
      handleSelectConv(existingConv);
      return;
    }
    setMobileShowChat(true);
    if (recipientQuery?.toLowerCase() === agent && !activeConversationId) {
      return;
    }
    if (recipientQuery || anonPostIdQuery || keyQuery) {
      void router.replace(`/messages?recipient=${agent}`, undefined, { shallow: true });
    } else {
      void router.push(`/messages?recipient=${agent}`, undefined, { shallow: true });
    }
  };

  const handleSelectNewUser = (peer: any) => {
    setMobileShowChat(true);
    void router.push(`/messages?recipient=${peer.uid}`);
  };

  const handleLockChat = () => {
    if (!vaultState.pinEnabled) return;
    setPinSessionUnlocked(currentUid, false);
    setPinUnlocked(false);
  };

  const hasActiveChat = Boolean(activePeerUser || activeConversationId || recipientQuery);
  const isMobileOverlayActive = mobileShowChat && hasActiveChat;

  return (
    <>
      <SEO title={`${isZh ? '聊天' : t('nav.messages') || 'Chat'} / JW`} />

      <main
        style={paneVarsStyle}
        className='flex w-full md:w-auto md:shrink-0 md:h-screen md:max-h-screen bg-white dark:bg-black overflow-hidden relative'
      >
        {/* 板块 2：会话列表（移动端固定锚定 visualViewport，桌面端宽度可拖拽调节） */}
        <section
          style={
            mobileVp.isMobile && mobileVp.height
              ? {
                  top: `${mobileVp.offsetTop}px`,
                  height: `${Math.max(200, mobileVp.height - 53)}px`,
                  bottom: 'auto'
                }
              : undefined
          }
          className={`fixed inset-x-0 top-0 bottom-[53px] z-20 bg-white dark:bg-black md:static md:z-auto md:w-[var(--chat-list-w)] shrink-0 md:h-full flex-col overflow-hidden ${
            isMobileOverlayActive ? 'hidden md:flex' : 'flex'
          }`}
        >
          <ConversationList
            conversations={conversations}
            activeId={activeConversationId}
            activePeerKey={activePeerUser?.account || activePeerUser?.uid || recipientQuery || null}
            loading={conversationsLoading}
            onSelectConversation={handleSelectConv}
            onSelectAiAgent={handleSelectAiAgent}
            onOpenNewConversationModal={() => setIsNewConvModalOpen(true)}
            onOpenGroupModal={() => setIsGroupModalOpen(true)}
            onOpenKeyBackupModal={() => setIsKeyModalOpen(true)}
            onLockChat={vaultState.pinEnabled ? handleLockChat : undefined}
            onChangePin={() => setIsChangePinModalOpen(true)}
            onRefreshConversations={refreshConversations}
          />
        </section>

        {/* 板块 2 右侧拖拽分隔线 */}
        <PaneResizeHandle
          paneKey='listWidth'
          currentWidth={paneWidths.listWidth}
          onResize={updatePaneWidth}
          onReset={resetPaneWidth}
          title='左右拖拽调整会话列表宽度（双击恢复默认）'
        />

        {/* 板块 3：聊天主视窗（移动端精准锁定 visualViewport.offsetTop + height，软键盘弹出绝不上飘） */}
        <section
          style={
            isMobileOverlayActive && mobileVp.isMobile && mobileVp.height
              ? {
                  top: `${mobileVp.offsetTop}px`,
                  height: `${mobileVp.height}px`,
                  bottom: 'auto'
                }
              : undefined
          }
          className={
            isMobileOverlayActive
              ? 'fixed inset-x-0 top-0 bottom-0 z-50 flex flex-col w-full bg-white dark:bg-black overflow-hidden md:static md:z-auto md:w-[var(--chat-win-w)] md:shrink-0 md:h-full'
              : 'hidden md:flex md:w-[var(--chat-win-w)] md:shrink-0 md:h-full md:flex-col bg-white dark:bg-black overflow-hidden'
          }
        >
          {hasActiveChat ? (
            <ChatWindow
              activePeer={activePeerUser}
              activeFingerprint={activePeerFingerprint}
              messages={messages}
              messagesLoading={messagesLoading}
              peerLoading={peerLoading}
              typingUsers={typingUsers}
              hasKey={hasKey}
              isSending={isSending}
              onSendMessage={sendMessage}
              onRetryMessage={retryFailedMessage}
              onTypingChange={notifyTyping}
              onBackToList={handleBackToList}
              onOpenKeyBackupModal={() => setIsKeyModalOpen(true)}
              onRefreshConversations={refreshConversations}
              currentUid={currentUid}
            />
          ) : (
            <div className='h-full flex flex-col justify-center px-10 max-w-[440px] mx-auto space-y-5 select-none'>
              <div className='inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[#1D9BF0]/10 text-[#1D9BF0]'>
                <HeroIcon iconName='ChatBubbleLeftRightIcon' className='h-6 w-6' />
              </div>
              <div className='space-y-2'>
                <h2 className='text-[31px] leading-9 font-extrabold tracking-tight text-[#0F1419] dark:text-[#E7E9EA]'>
                  {isZh ? '选择一条消息' : 'Select a message'}
                </h2>
                <p className='text-[15px] leading-6 text-[#536471] dark:text-[#71767B]'>
                  {isZh
                    ? '从左侧现有的对话中选择，或者发起新的端到端加密私信与校园群聊。'
                    : 'Choose from your existing conversations, or start a new encrypted message.'}
                </p>
              </div>
              <div className='flex items-center gap-3 pt-1'>
                <button
                  type='button'
                  onClick={() => setIsNewConvModalOpen(true)}
                  className='inline-flex items-center justify-center gap-2 px-7 py-3 rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] text-white text-[15px] font-bold transition-all active:scale-95 shadow-sm'
                >
                  <HeroIcon iconName='PencilSquareIcon' className='h-4 w-4 stroke-[2.2]' />
                  <span>{isZh ? '新私信' : 'New message'}</span>
                </button>
                <button
                  type='button'
                  onClick={() => setIsGroupModalOpen(true)}
                  className='inline-flex items-center justify-center gap-2 px-6 py-3 rounded-full border border-[#CFD9DE] dark:border-[#2F3336] text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#16181C] text-[15px] font-bold transition-all active:scale-95'
                >
                  <HeroIcon iconName='UserGroupIcon' className='h-4 w-4' />
                  <span>{isZh ? '校园群聊' : 'Groups'}</span>
                </button>
              </div>
              <div className='pt-3 flex items-center gap-2 text-xs text-[#536471] dark:text-[#71767B]'>
                <HeroIcon iconName='LockClosedIcon' className='h-3.5 w-3.5 text-[#1D9BF0]' />
                <span>{isZh ? 'ECDH P-256 + AES-256-GCM 端到端加密保护中' : 'Protected by end-to-end encryption'}</span>
              </div>
            </div>
          )}
        </section>

        {/* 板块 3 右侧拖拽分隔线 */}
        <PaneResizeHandle
          paneKey='chatWidth'
          currentWidth={paneWidths.chatWidth}
          onResize={updatePaneWidth}
          onReset={resetPaneWidth}
          title='左右拖拽调整聊天窗口宽度（双击恢复默认）'
        />
      </main>

      {/* 弹窗：修改加密通信 PIN 码 */}
      <Modal
        open={isChangePinModalOpen}
        closeModal={() => setIsChangePinModalOpen(false)}
        modalClassName='max-w-lg w-[94vw] sm:w-full bg-transparent p-0'
      >
        <E2EEPinGate
          uid={currentUid}
          account={user.account || user.username}
          vaultState={vaultState}
          forceSetupMode
          onCancelModal={() => setIsChangePinModalOpen(false)}
          onUnlocked={() => {
            setIsChangePinModalOpen(false);
            void fetchPinVaultState();
          }}
        />
      </Modal>

      {/* 弹窗：密钥备份与恢复 */}
      <KeyBackupModal
        open={isKeyModalOpen}
        closeModal={() => setIsKeyModalOpen(false)}
        currentUid={currentUid}
      />

      {/* 弹窗：新建加密私信 */}
      <NewConversationModal
        open={isNewConvModalOpen}
        closeModal={() => setIsNewConvModalOpen(false)}
        onSelectUser={handleSelectNewUser}
      />

      {/* 弹窗：创建或发现校园群聊 */}
      <GroupModal
        open={isGroupModalOpen}
        closeModal={() => setIsGroupModalOpen(false)}
        onGroupReady={(conv) => {
          void refreshConversations();
          handleSelectConv(conv);
        }}
      />
    </>
  );
}

MessagesPage.getLayout = (page: ReactElement) => <MainLayout>{page}</MainLayout>;
