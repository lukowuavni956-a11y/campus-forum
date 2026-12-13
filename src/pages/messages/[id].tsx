// src/pages/messages/[id].tsx
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import { MainLayout } from '@components/layout/main-layout';
import { SEO } from '@components/common/seo';
import { HeroIcon } from '@components/ui/hero-icon';
import { MessagesPageSkeleton } from '@components/ui/skeleton';
import { Modal } from '@components/modal/modal';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { YHF_BOT_UID, isYhfBotHidden, isYhfIdentifier } from '@lib/ai-bots';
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

export default function ConversationDetailPage(): JSX.Element {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const { id } = router.query;
  const rawConversationId = Array.isArray(id) ? id[0] : id;
  const isHiddenYhfConvRoute = Boolean(
    rawConversationId &&
      isYhfBotHidden() &&
      (isYhfIdentifier(rawConversationId) ||
        (!rawConversationId.startsWith('conv_group_') &&
          rawConversationId.includes(YHF_BOT_UID)))
  );
  const conversationId = isHiddenYhfConvRoute ? undefined : rawConversationId;
  const { t } = useI18n();

  useEffect(() => {
    if (isHiddenYhfConvRoute) {
      void router.replace('/messages');
    }
  }, [isHiddenYhfConvRoute, router]);

  const currentUid = user?.id || user?.uid;

  const [isKeyModalOpen, setIsKeyModalOpen] = useState<boolean>(false);
  const [isNewConvModalOpen, setIsNewConvModalOpen] = useState<boolean>(false);
  const [isGroupModalOpen, setIsGroupModalOpen] = useState<boolean>(false);
  const [isChangePinModalOpen, setIsChangePinModalOpen] = useState<boolean>(false);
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
  const syncedConvIdRef = useRef<string | null>(null);

  const mobileVp = useMobileVisualViewport(true);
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
    refreshConversations
  } = useE2EEMessaging({
    currentUid: pinUnlocked ? currentUid : undefined,
    activeConversationId: conversationId
  });

  // 路由切换或解锁态变化时重置已同步标记，防止重复调用 selectConversation
  useEffect(() => {
    syncedConvIdRef.current = null;
  }, [conversationId, pinUnlocked]);

  // 当会话列表中首次匹配到当前路由会话时同步一次 peer（彻底杜绝 conversations 更新触发无限循环）
  useEffect(() => {
    if (!pinUnlocked || !conversationId || conversations.length === 0) return;
    if (syncedConvIdRef.current === conversationId) return;
    const match = conversations.find((c) => c.id === conversationId);
    if (match) {
      syncedConvIdRef.current = conversationId;
      selectConversation(match);
    }
  }, [pinUnlocked, conversationId, conversations, selectConversation]);

  if (authLoading || (user && vaultLoading)) {
    return (
      <>
        <SEO title={`${t('nav.messages') || '聊天'} / JW`} />
        <MessagesPageSkeleton
          listWidth={paneWidths.listWidth}
          chatWidth={paneWidths.chatWidth}
          showChatOnMobile
          hasActiveTarget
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
        <SEO title={`${t('nav.messages') || '聊天'} / JW`} />
        <main
          style={{
            width: mobileVp.isMobile
              ? undefined
              : `${paneWidths.listWidth + paneWidths.chatWidth}px`
          }}
          className='flex max-w-full w-full md:shrink-0 flex-col items-center justify-center min-h-[85vh] p-8 text-center space-y-4 bg-white dark:bg-black border-r border-[#EFF3F4] dark:border-[#2F3336]'
        >
          <div className='p-4 rounded-full bg-[#F4212E]/10 text-[#F4212E]'>
            <HeroIcon iconName='ExclamationTriangleIcon' className='h-10 w-10' />
          </div>
          <h2 className='text-lg font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
            加密通信初始化失败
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
            重新加载加密会话
          </button>
        </main>
      </>
    );
  }

  if (vaultState.pinEnabled && !pinUnlocked) {
    return (
      <>
        <SEO title={`${t('nav.messages') || '聊天'} / JW`} />
        <main
          style={{
            width: mobileVp.isMobile
              ? undefined
              : `${paneWidths.listWidth + paneWidths.chatWidth}px`
          }}
          className='flex max-w-full w-full md:shrink-0 min-h-[85vh] bg-white dark:bg-black border-r border-[#EFF3F4] dark:border-[#2F3336]'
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

  return (
    <>
      <SEO title={`${t('nav.messages') || '聊天'} / JW`} />

      <main
        style={paneVarsStyle}
        className='flex w-full md:w-auto md:shrink-0 md:h-screen md:max-h-screen bg-white dark:bg-black overflow-hidden relative'
      >
        {/* 板块 2：会话列表（桌面端常驻且可调节宽度，移动端隐藏） */}
        <section className='hidden md:flex md:w-[var(--chat-list-w)] shrink-0 h-full flex-col overflow-hidden'>
          <ConversationList
            conversations={conversations}
            activeId={conversationId || null}
            activePeerKey={activePeerUser?.account || activePeerUser?.uid || null}
            loading={conversationsLoading}
            onSelectConversation={(conv) => router.push(`/messages/${conv.id}`)}
            onSelectAiAgent={(agent, existingConv) => {
              if (agent === 'yhf' && isYhfBotHidden()) return;
              if (existingConv) {
                void router.push(`/messages/${existingConv.id}`);
              } else {
                void router.push(`/messages?recipient=${agent}`);
              }
            }}
            onOpenNewConversationModal={() => setIsNewConvModalOpen(true)}
            onOpenGroupModal={() => setIsGroupModalOpen(true)}
            onOpenKeyBackupModal={() => setIsKeyModalOpen(true)}
            onChangePin={() => setIsChangePinModalOpen(true)}
            onRefreshConversations={refreshConversations}
            onLockChat={
              vaultState.pinEnabled
                ? () => {
                    setPinSessionUnlocked(currentUid, false);
                    setPinUnlocked(false);
                  }
                : undefined
            }
          />
        </section>

        <PaneResizeHandle
          paneKey='listWidth'
          currentWidth={paneWidths.listWidth}
          onResize={updatePaneWidth}
          onReset={resetPaneWidth}
          title='左右拖拽调整会话列表宽度（双击恢复默认）'
        />

        {/* 板块 3：聊天主视窗（移动端精准锁定 visualViewport，桌面端宽度可拖拽调节） */}
        <section
          style={
            mobileVp.isMobile && mobileVp.height
              ? {
                  top: `${mobileVp.offsetTop}px`,
                  height: `${mobileVp.height}px`,
                  bottom: 'auto'
                }
              : undefined
          }
          className='fixed inset-x-0 top-0 bottom-0 z-50 flex flex-col w-full bg-white dark:bg-black overflow-hidden md:static md:z-auto md:w-[var(--chat-win-w)] md:shrink-0 md:h-full'
        >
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
            onBackToList={() => router.replace('/messages')}
            onOpenKeyBackupModal={() => setIsKeyModalOpen(true)}
            onRefreshConversations={refreshConversations}
            currentUid={currentUid}
          />
        </section>

        <PaneResizeHandle
          paneKey='chatWidth'
          currentWidth={paneWidths.chatWidth}
          onResize={updatePaneWidth}
          onReset={resetPaneWidth}
          title='左右拖拽调整聊天窗口宽度（双击恢复默认）'
        />
      </main>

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

      <KeyBackupModal
        open={isKeyModalOpen}
        closeModal={() => setIsKeyModalOpen(false)}
        currentUid={currentUid}
      />

      <NewConversationModal
        open={isNewConvModalOpen}
        closeModal={() => setIsNewConvModalOpen(false)}
        onSelectUser={(peer) => router.push(`/messages?recipient=${peer.uid}`)}
      />

      <GroupModal
        open={isGroupModalOpen}
        closeModal={() => setIsGroupModalOpen(false)}
        onGroupReady={(conv) => {
          void refreshConversations();
          void router.push(`/messages/${conv.id}`);
        }}
      />
    </>
  );
}

ConversationDetailPage.getLayout = (page: ReactElement) => <MainLayout>{page}</MainLayout>;
