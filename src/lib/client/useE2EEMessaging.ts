// src/lib/client/useE2EEMessaging.ts
import { useState, useEffect, useRef, useCallback } from 'react';
import { toast } from 'react-hot-toast';
import type { DecryptedChatMessage, ConversationItem, PeerUserInfo } from '../types/chat';
import { isTabVisible, isUserActivelyPresent, onUserWakeUp } from './deviceGuard';
import {
  hasLocalPrivateKey,
  loadActiveCryptoKeys,
  getAllCandidatePrivateKeys,
  getSeededFallbackCryptoKey,
  normalizeBase64Key,
  ensureGlobalE2EEKeySync,
  tryAutoOriginKeyBounceRecovery,
  importPublicKey,
  importGroupAesKey,
  deriveSharedKey,
  encryptMessage,
  decryptMessage,
  calculateFingerprint
} from './crypto';

// 全局内存共享密钥缓存与已解密明文缓存
const sharedKeyCache = new Map<string, CryptoKey>();
const decryptedMessageCache = new Map<string, string>();
const verifiedPeerFingerprintCache = new Map<string, string>();
let lastDecryptAutoSyncRetryAt = 0;

function extractDirectPeerUidFromConvId(
  convId: string | null | undefined,
  selfUid: string | undefined
): string | null {
  if (!convId || !selfUid) return null;
  if (convId.startsWith('conv_group_') || convId.startsWith('conv_anon_')) return null;
  const match = /^conv_([^_]+)_([^_]+)$/.exec(convId);
  if (!match) return null;
  const [, u1, u2] = match;
  if (u1 === selfUid) return u2;
  if (u2 === selfUid) return u1;
  return null;
}

function doesPeerMatchConversation(
  peer: PeerUserInfo | null,
  convId: string | null | undefined,
  selfUid: string | undefined
): boolean {
  if (!peer || !convId) return false;
  if (convId.startsWith('conv_group_')) {
    return Boolean(peer.isGroup && peer.uid === convId);
  }
  if (convId.startsWith('conv_anon_')) {
    if (!peer.anonPostId || !convId.startsWith(`conv_anon_${peer.anonPostId}_`)) {
      return false;
    }
    const readerUid = convId.slice(`conv_anon_${peer.anonPostId}_`.length);
    return Boolean(peer.isAnonymous || (readerUid && peer.uid === readerUid));
  }
  const directPeerUid = extractDirectPeerUidFromConvId(convId, selfUid);
  return Boolean(directPeerUid && !peer.isGroup && !peer.isAnonymous && peer.uid === directPeerUid);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 15000
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export interface SendMessageOptions {
  onBubbleCreated?: () => void;
  retryMessageId?: string;
  reuseEncrypted?: {
    ciphertext: string;
    iv: string;
    senderPublicKey: string;
    recipientPublicKey: string;
  };
}

/**
 * 客户端独立校验对端 P-256 公钥合法性并本地计算 SHA-256 防伪指纹，绝不盲信服务端或对端自报指纹
 */
async function computeVerifiedPeerFingerprint(rawPub?: string | null): Promise<string | null> {
  const trimmed = typeof rawPub === 'string' ? rawPub.trim() : '';
  if (!trimmed || trimmed.startsWith('GROUP_KEY:')) return null;
  const norm = normalizeBase64Key(trimmed);
  if (!norm) return null;
  const cached = verifiedPeerFingerprintCache.get(norm);
  if (cached) return cached;
  try {
    await importPublicKey(norm);
    const fp = await calculateFingerprint(norm);
    verifiedPeerFingerprintCache.set(norm, fp);
    return fp;
  } catch {
    return null;
  }
}

// 全局会话列表请求去重缓存（防止多个组件或高延迟网络下并发重复拉取）
let inflightConversationsEntry: { uid: string; promise: Promise<any> } | null = null;
let recentConversationsSnap: { uid: string; ts: number; data: any } | null = null;

export interface ActiveViewingChatState {
  uid: string;
  conversationId: string | null;
  peerUid: string | null;
}

let activeViewingChatState: ActiveViewingChatState | null = null;

export function getActiveViewingChat(uid?: string): ActiveViewingChatState | null {
  if (!activeViewingChatState || !isTabVisible()) return null;
  if (uid && activeViewingChatState.uid !== uid) return null;
  return activeViewingChatState;
}

export function clearE2EEMemoryCaches(): void {
  sharedKeyCache.clear();
  decryptedMessageCache.clear();
  verifiedPeerFingerprintCache.clear();
  inflightConversationsEntry = null;
  recentConversationsSnap = null;
}

export interface UseE2EEMessagingOptions {
  currentUid?: string;
  activeConversationId?: string | null;
  activeRecipientId?: string | null;
  isAnonymousChat?: boolean;
  anonPostId?: string | null;
  recipientPublicKeyOverride?: string | null;
  pollIntervalMs?: number;
  backgroundOnly?: boolean;
  isChatWindowVisible?: boolean;
}

export function useE2EEMessaging(options: UseE2EEMessagingOptions) {
  const {
    currentUid,
    activeConversationId: initialConvId,
    activeRecipientId,
    isAnonymousChat,
    anonPostId,
    recipientPublicKeyOverride,
    pollIntervalMs = 3500,
    backgroundOnly = false,
    isChatWindowVisible = !backgroundOnly
  } = options;

  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [messages, setMessages] = useState<DecryptedChatMessage[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(initialConvId || null);
  const [activePeerUser, setActivePeerUser] = useState<PeerUserInfo | null>(null);
  const [activePeerFingerprint, setActivePeerFingerprint] = useState<string | null>(null);
  const [resolvedRecipientTarget, setResolvedRecipientTarget] = useState<{
    query: string;
    uid: string;
  } | null>(null);
  const [hasKey, setHasKey] = useState<boolean>(false);
  const [conversationsLoading, setConversationsLoading] = useState<boolean>(Boolean(currentUid));
  const [messagesLoading, setMessagesLoading] = useState<boolean>(
    Boolean(initialConvId || activeRecipientId)
  );
  const [peerLoading, setPeerLoading] = useState<boolean>(
    Boolean(activeRecipientId && !isAnonymousChat)
  );
  const [isSending, setIsSending] = useState<boolean>(false);
  const [typingUsers, setTypingUsers] = useState<Array<{ uid: string; nickname: string }>>([]);

  // 跟踪当前的激活会话与对端
  const activeConvIdRef = useRef<string | null>(activeConversationId);
  activeConvIdRef.current = activeConversationId;
  const activePeerUserRef = useRef<PeerUserInfo | null>(activePeerUser);
  activePeerUserRef.current = activePeerUser;
  const messagesRef = useRef<DecryptedChatMessage[]>(messages);
  messagesRef.current = messages;
  const isChatWindowVisibleRef = useRef<boolean>(isChatWindowVisible);
  isChatWindowVisibleRef.current = isChatWindowVisible;
  const instanceOwnerSymbolRef = useRef<symbol>(Symbol('e2ee-chat-instance'));
  const lastReportedViewingConvRef = useRef<string | null>(null);
  const lastTypingPostAtRef = useRef<number>(0);
  const typingIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messagesInflightRef = useRef<boolean>(false);
  const messagesFetchSeqRef = useRef<number>(0);
  const inflightFetchSeqRef = useRef<number>(0);
  const sendingInflightRef = useRef<boolean>(false);
  const typingInflightRef = useRef<boolean>(false);
  const lastMarkedReadSignatureRef = useRef<Record<string, string>>({});

  // 1. 检查私钥就绪状态
  const checkKey = useCallback(() => {
    if (!currentUid) {
      setHasKey(false);
      return false;
    }
    const ready = hasLocalPrivateKey(currentUid);
    setHasKey(ready);
    return ready;
  }, [currentUid]);

  useEffect(() => {
    clearE2EEMemoryCaches();
    checkKey();
    if (currentUid) {
      setConversationsLoading(true);
    } else {
      setConversationsLoading(false);
    }
  }, [currentUid, checkKey]);

  // 2. 获取共享对称密钥（优先从内存缓存获取，按 当前UID+本机公钥+对端公钥 隔离，杜绝切号串钥）
  const deriveSharedKeyWithPrivate = useCallback(
    async (
      myPublicKeyBase64: string,
      myPrivateKey: CryptoKey,
      peerPublicKeyBase64: string
    ): Promise<CryptoKey> => {
      const normMyPub = normalizeBase64Key(myPublicKeyBase64);
      const normPeerPub = normalizeBase64Key(peerPublicKeyBase64);
      const scopedCacheKey = `${currentUid || 'anon'}:${normMyPub}:${normPeerPub}`;
      if (sharedKeyCache.has(scopedCacheKey)) {
        return sharedKeyCache.get(scopedCacheKey)!;
      }
      const peerCryptoKey = await importPublicKey(normPeerPub);
      const derived = await deriveSharedKey(myPrivateKey, peerCryptoKey);
      sharedKeyCache.set(scopedCacheKey, derived);
      return derived;
    },
    [currentUid]
  );

  const getOrCreateSharedKey = useCallback(
    async (peerPublicKeyBase64: string): Promise<CryptoKey> => {
      if (!currentUid) throw new Error('未登录');
      if (peerPublicKeyBase64.startsWith('GROUP_KEY:')) {
        const normGroupToken = normalizeBase64Key(peerPublicKeyBase64);
        if (sharedKeyCache.has(normGroupToken)) {
          return sharedKeyCache.get(normGroupToken)!;
        }
        const groupKey = await importGroupAesKey(normGroupToken);
        sharedKeyCache.set(normGroupToken, groupKey);
        return groupKey;
      }
      const myKeys = await loadActiveCryptoKeys(currentUid);
      if (!myKeys) throw new Error('本地私钥不存在');

      return deriveSharedKeyWithPrivate(
        myKeys.publicKeyBase64,
        myKeys.privateKey,
        peerPublicKeyBase64
      );
    },
    [currentUid, deriveSharedKeyWithPrivate]
  );

  // 3. 对单个密文消息执行多密钥环自愈解密（优先精确匹配消息目标公钥，支持历史轮换私钥与云端自动同步重试，严格区分密钥未同步与真实密文篡改）
  const decryptSingleMessage = useCallback(
    async (
      msg: {
        id: string;
        senderId: string;
        recipientId: string;
        ciphertext: string;
        iv: string;
        senderPublicKey?: string;
        recipientPublicKey?: string;
      },
      userHasKey: boolean
    ): Promise<{ plaintext?: string; decryptStatus: DecryptedChatMessage['decryptStatus'] }> => {
      const rawSenderPub = String(msg.senderPublicKey || (msg as any).sender_public_key || '');
      const rawRecipientPub = String(msg.recipientPublicKey || (msg as any).recipient_public_key || '');
      const isGroupKey = Boolean(
        rawSenderPub.startsWith('GROUP_KEY:') || rawRecipientPub.startsWith('GROUP_KEY:')
      );

      if (!currentUid) {
        return { decryptStatus: 'KEY_MISSING' };
      }

      // 检查内存解密缓存（按当前登录 UID 隔离）
      const cacheKey = `${currentUid}:${msg.id || `${msg.ciphertext}_${msg.iv}`}`;
      if (decryptedMessageCache.has(cacheKey)) {
        return { plaintext: decryptedMessageCache.get(cacheKey)!, decryptStatus: 'SUCCESS' };
      }

      if (isGroupKey) {
        const groupToken = rawSenderPub.startsWith('GROUP_KEY:') ? rawSenderPub : rawRecipientPub;
        if (!groupToken) return { decryptStatus: 'KEY_MISSING' };
        try {
          const sharedKey = await getOrCreateSharedKey(groupToken);
          const plaintext = await decryptMessage(sharedKey, msg.ciphertext, msg.iv);
          decryptedMessageCache.set(cacheKey, plaintext);
          return { plaintext, decryptStatus: 'SUCCESS' };
        } catch (err) {
          console.warn(`[E2EE] Group decryption failed for message ${msg.id}:`, err);
          return { decryptStatus: 'TAMPERED' };
        }
      }

      if (!userHasKey && !hasLocalPrivateKey(currentUid)) {
        await ensureGlobalE2EEKeySync(currentUid, undefined, false);
        if (!hasLocalPrivateKey(currentUid)) {
          return { decryptStatus: 'KEY_MISSING' };
        }
      }

      const senderPub = normalizeBase64Key(rawSenderPub);
      const recipientPub = normalizeBase64Key(rawRecipientPub);
      const isMine = msg.senderId === currentUid;
      const peerPub = isMine ? recipientPub : senderPub;
      const expectedMyPub = isMine ? senderPub : recipientPub;

      if (!peerPub) {
        return { decryptStatus: 'KEY_MISSING' };
      }

      const tryCandidates = async (
        list: Array<{ publicKeyBase64: string; privateKey: CryptoKey; isExactMatch: boolean }>
      ): Promise<string | null> => {
        for (const cand of list) {
          try {
            const sharedKey = await deriveSharedKeyWithPrivate(
              cand.publicKeyBase64,
              cand.privateKey,
              peerPub
            );
            const pt = await decryptMessage(sharedKey, msg.ciphertext, msg.iv);
            return pt;
          } catch {
            // 继续尝试下一把历史密钥
          }
        }
        return null;
      };

      // A. 使用本地活跃密钥与历史密钥环依次尝试解密
      let candidates = await getAllCandidatePrivateKeys(currentUid, expectedMyPub);
      let plaintext = await tryCandidates(candidates);
      if (plaintext !== null) {
        decryptedMessageCache.set(cacheKey, plaintext);
        return { plaintext, decryptStatus: 'SUCCESS' };
      }

      // B. 若本地密钥均未解开，节流触发一次云端免 PIN 历史密钥环同步后再试（跨端换钥实时自愈）
      const now = Date.now();
      if (now - lastDecryptAutoSyncRetryAt > 15000) {
        lastDecryptAutoSyncRetryAt = now;
        await ensureGlobalE2EEKeySync(currentUid, undefined, true);
        const prevSet = new Set(candidates.map((c) => c.publicKeyBase64));
        const refreshed = await getAllCandidatePrivateKeys(currentUid, expectedMyPub);
        const newlyAdded = refreshed.filter((c) => !prevSet.has(c.publicKeyBase64));
        candidates = refreshed;
        if (newlyAdded.length > 0) {
          plaintext = await tryCandidates(newlyAdded);
          if (plaintext !== null) {
            decryptedMessageCache.set(cacheKey, plaintext);
            return { plaintext, decryptStatus: 'SUCCESS' };
          }
        }
      }

      // C. 兼容早期预置演示种子密钥遗留历史消息只读兜底解密（与 @jw / @yhf 服务端兜底对称）
      const seeded = await getSeededFallbackCryptoKey();
      if (seeded) {
        try {
          const seededShared = await deriveSharedKeyWithPrivate(
            seeded.publicKeyBase64,
            seeded.privateKey,
            peerPub
          );
          const pt = await decryptMessage(seededShared, msg.ciphertext, msg.iv);
          decryptedMessageCache.set(cacheKey, pt);
          return { plaintext: pt, decryptStatus: 'SUCCESS' };
        } catch {
          // 再尝试对端使用早期种子公钥而本端使用当前/历史私钥的情形
          for (const cand of candidates) {
            try {
              const altShared = await deriveSharedKeyWithPrivate(
                cand.publicKeyBase64,
                cand.privateKey,
                seeded.publicKeyBase64
              );
              const pt = await decryptMessage(altShared, msg.ciphertext, msg.iv);
              decryptedMessageCache.set(cacheKey, pt);
              return { plaintext: pt, decryptStatus: 'SUCCESS' };
            } catch {
              // 忽略
            }
          }
        }
      }

      // D. 区分「旧设备轮换密钥尚未导入 (KEY_MISMATCH)」与「持有匹配私钥但 GCM 认证标签真实验签失败 (TAMPERED)」
      const hasExactMatchingKey = Boolean(
        !expectedMyPub ||
          candidates.some((c) => c.isExactMatch) ||
          (seeded && expectedMyPub === seeded.publicKeyBase64)
      );

      if (!hasExactMatchingKey) {
        void tryAutoOriginKeyBounceRecovery(currentUid);
        return { decryptStatus: 'KEY_MISMATCH' };
      }

      console.warn(`[E2EE] GCM tag verification failed with matching key for message ${msg.id}`);
      return { decryptStatus: 'TAMPERED' };
    },
    [currentUid, getOrCreateSharedKey, deriveSharedKeyWithPrivate]
  );

  // 4. 拉取所有会话列表（自动轮询与后台预同步请求打上低优先级标签 + 全局去重，绝不抢占主屏带宽）
  const fetchConversations = useCallback(
    async (isAutoPoll = false): Promise<ConversationItem[] | null> => {
      if (!currentUid) {
        setConversationsLoading(false);
        return null;
      }
      try {
        const now = Date.now();
        let data: any = null;

        if (
          isAutoPoll &&
          recentConversationsSnap &&
          recentConversationsSnap.uid === currentUid &&
          now - recentConversationsSnap.ts < 1500
        ) {
          data = recentConversationsSnap.data;
        } else {
          if (!inflightConversationsEntry || inflightConversationsEntry.uid !== currentUid) {
            const shouldLowPriority = isAutoPoll || backgroundOnly;
            const reqPromise = fetch('/api/messages/conversations', {
              ...(shouldLowPriority
                ? ({
                    headers: isAutoPoll ? { 'X-Background-Poll': '1' } : undefined,
                    priority: 'low'
                  } as Record<string, unknown>)
                : {})
            })
              .then((res) => (res.ok ? res.json() : null))
              .then((parsed) => {
                if (parsed && parsed.success) {
                  recentConversationsSnap = { uid: currentUid, ts: Date.now(), data: parsed };
                }
                return parsed;
              })
              .finally(() => {
                if (inflightConversationsEntry?.promise === reqPromise) {
                  inflightConversationsEntry = null;
                }
              });

            inflightConversationsEntry = { uid: currentUid, promise: reqPromise };
          }
          data = await inflightConversationsEntry.promise;
        }

        if (data && data.success && Array.isArray(data.conversations)) {
          const keyReady = checkKey();
          const convList: ConversationItem[] = await Promise.all(
            data.conversations.map(async (c: any) => {
              let lastMessagePreview: any = null;
              if (c.lastMessage) {
                const decrypted = await decryptSingleMessage(c.lastMessage, keyReady);
                lastMessagePreview = {
                  ...c.lastMessage,
                  plaintext: decrypted.plaintext
                };
              }
              let peerObj = c.peer;
              if (!c.isGroup && c.peer && typeof c.peer === 'object') {
                const localFp = await computeVerifiedPeerFingerprint(c.peer.publicKey);
                peerObj = {
                  ...c.peer,
                  publicKeyFingerprint: localFp || undefined
                };
              }
              return {
                id: c.id,
                isAnonymousChat: Boolean(c.isAnonymousChat),
                anonPostId: c.anonPostId,
                isGroup: Boolean(c.isGroup),
                myRole: c.myRole,
                groupName: c.groupName,
                groupDescription: c.groupDescription,
                groupOwnerId: c.groupOwnerId,
                memberCount: c.memberCount,
                members: c.members,
                peer: peerObj,
                lastMessage: lastMessagePreview,
                lastMessageAt: c.lastMessageAt || c.createdAt || 0,
                unreadCount:
                  isChatWindowVisibleRef.current &&
                  activeConvIdRef.current === c.id &&
                  c.myRole !== 'INVITED'
                    ? 0
                    : c.unreadCount || 0,
                createdAt: c.createdAt || 0,
                typingUsers: Array.isArray(c.typingUsers) ? c.typingUsers : []
              };
            })
          );
          setConversations(convList);
          // 若当前选中的群聊资料或 1v1 对端最新公钥发生轮换，实时刷新 activePeerUser 以防继续向过期旧公钥发信
          if (activeConvIdRef.current) {
            const matched = convList.find((item) => item.id === activeConvIdRef.current);
            if (matched) {
              if (matched.isGroup) {
                setActivePeerUser(matched.peer);
                setActivePeerFingerprint(null);
              } else if (matched.peer?.publicKey) {
                setActivePeerUser((prev) => {
                  if (
                    !prev ||
                    normalizeBase64Key(prev.publicKey) !== normalizeBase64Key(matched.peer.publicKey)
                  ) {
                    return matched.peer;
                  }
                  return prev;
                });
                setActivePeerFingerprint(matched.peer.publicKeyFingerprint || null);
              }
            }
          }
          return convList;
        }
        return null;
      } catch (err) {
        console.error('[E2EE] Fetch conversations failed:', err);
        return null;
      } finally {
        setConversationsLoading(false);
      }
    },
    [currentUid, backgroundOnly, checkKey, decryptSingleMessage]
  );

  // 5. 拉取指定会话的消息流（内置在途请求保护与按需已读上报，杜绝高延迟链路下请求堆积与无意义 POST）
  const fetchMessages = useCallback(
    async (
      convId?: string | null,
      targetRecipient?: string | null,
      targetAnonPostId?: string | null,
      isAutoPoll = false,
      forceVisible = false
    ) => {
      const effectiveConvId = convId || activeConvIdRef.current;
      if (!currentUid || (!effectiveConvId && !targetRecipient)) {
        if (!isAutoPoll) setMessagesLoading(false);
        return;
      }
      if (isAutoPoll && messagesInflightRef.current) {
        return;
      }
      if (!isAutoPoll) {
        setMessagesLoading(true);
      }

      const reqSeq = ++messagesFetchSeqRef.current;
      inflightFetchSeqRef.current = reqSeq;
      messagesInflightRef.current = true;
      try {
        let url = '/api/messages?';
        if (effectiveConvId) {
          url += `conversationId=${encodeURIComponent(effectiveConvId)}`;
        } else if (targetRecipient) {
          url += `recipientId=${encodeURIComponent(targetRecipient)}`;
          if (targetAnonPostId) {
            url += `&anonPostId=${encodeURIComponent(targetAnonPostId)}`;
          }
        }

        const isWindowActivelyViewing =
          !backgroundOnly && (forceVisible || isChatWindowVisibleRef.current) && isTabVisible();

        const res = await fetch(url, {
          headers: {
            'X-Chat-Visible': isWindowActivelyViewing ? '1' : '0',
            ...(isAutoPoll ? { 'X-Background-Poll': '1' } : {})
          },
          ...(isAutoPoll
            ? ({
                priority: 'low'
              } as Record<string, unknown>)
            : {})
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data.success && Array.isArray(data.messages)) {
          const resolvedConvId = data.conversationId || effectiveConvId || '';
          const keyReady = checkKey();
          const decryptedList: DecryptedChatMessage[] = await Promise.all(
            data.messages.map(async (m: any) => {
              const isMine = m.senderId === currentUid;
              const dec = await decryptSingleMessage(m, keyReady);
              return {
                id: m.id,
                conversationId: m.conversationId || m.conversation_id || resolvedConvId,
                senderId: m.senderId,
                recipientId: m.recipientId,
                senderPublicKey: m.senderPublicKey || m.sender_public_key,
                recipientPublicKey: m.recipientPublicKey || m.recipient_public_key,
                ciphertext: m.ciphertext,
                iv: m.iv,
                createdAt: m.createdAt || m.created_at,
                status: m.status === 'READ' ? 'READ' : 'SENT',
                decryptStatus: dec.decryptStatus,
                plaintext: dec.plaintext,
                isMine,
                senderNickname: m.senderNickname,
                senderAvatar: m.senderAvatar,
                senderAccount: m.senderAccount
              };
            })
          );

          // 防止切会话/清空会话/新请求竞态导致旧会话慢响应覆盖当前消息流或复活已退出会话
          if (
            reqSeq !== messagesFetchSeqRef.current ||
            (effectiveConvId && activeConvIdRef.current !== effectiveConvId)
          ) {
            return;
          }

          // 合并服务端消息与本机仍在发送中/发送失败的乐观气泡，杜绝轮询误删用户正在发送或可重试的消息
          setMessages((prev) => {
            const serverIds = new Set(decryptedList.map((m) => m.id));
            const serverIvs = new Set(decryptedList.map((m) => `${m.senderId}:${m.iv}`));
            const preservedLocal = prev.filter((m) => {
              if (m.status !== 'SENDING' && m.status !== 'FAILED') return false;
              if (resolvedConvId && m.conversationId && m.conversationId !== resolvedConvId) {
                return false;
              }
              if (serverIds.has(m.id)) return false;
              if (m.iv && serverIvs.has(`${m.senderId}:${m.iv}`)) return false;
              return true;
            });
            if (preservedLocal.length === 0) return decryptedList;
            return [...decryptedList, ...preservedLocal].sort((a, b) => a.createdAt - b.createdAt);
          });
          if (Array.isArray(data.typingUsers)) {
            setTypingUsers(data.typingUsers);
          }
          if (!activeConvIdRef.current && resolvedConvId) {
            activeConvIdRef.current = resolvedConvId;
            setActiveConversationId(resolvedConvId);
          }

          // 仅当前台聊天视窗真实可见且非待同意邀请状态时，立即清零本地会话未读数并同步通知中心取消推送
          if (resolvedConvId && !data.pendingInvite && isWindowActivelyViewing) {
            setConversations((prev) => {
              const target = prev.find((c) => c.id === resolvedConvId);
              if (!target || target.myRole === 'INVITED' || target.unreadCount === 0) {
                return prev;
              }
              return prev.map((c) =>
                c.id === resolvedConvId && c.myRole !== 'INVITED'
                  ? { ...c, unreadCount: 0 }
                  : c
              );
            });
            const serverMarkedRead = Number(data.markedReadCount) > 0;
            const hasUnreadIncoming = decryptedList.some(
              (m) => !m.isMine && m.status !== 'READ'
            );
            let latestIncomingId = 'none';
            for (let i = decryptedList.length - 1; i >= 0; i--) {
              if (!decryptedList[i].isMine) {
                latestIncomingId = decryptedList[i].id;
                break;
              }
            }
            const prevSig = lastMarkedReadSignatureRef.current[resolvedConvId];
            if (serverMarkedRead || hasUnreadIncoming || prevSig !== latestIncomingId) {
              lastMarkedReadSignatureRef.current[resolvedConvId] = latestIncomingId;
              recentConversationsSnap = null;
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('x-campus:messages-read', {
                    detail: { conversationId: resolvedConvId }
                  })
                );
              }
              if (!serverMarkedRead && hasUnreadIncoming) {
                fetch(`/api/messages/${encodeURIComponent(resolvedConvId)}/read`, {
                  method: 'POST',
                  ...({ priority: 'low' } as Record<string, unknown>)
                }).catch(() => {});
              }
            }
          }
        }
      } catch (err) {
        console.error('[E2EE] Fetch messages failed:', err);
      } finally {
        if (inflightFetchSeqRef.current === reqSeq) {
          messagesInflightRef.current = false;
        }
        if (!isAutoPoll && reqSeq === messagesFetchSeqRef.current) {
          setMessagesLoading(false);
        }
      }
    },
    [currentUid, backgroundOnly, checkKey, decryptSingleMessage]
  );

  // 6. 初始化激活对端与会话（路由切换 /messages/[id] 时立即清理旧会话消息与对端公钥，杜绝跨会话串话/串钥）
  useEffect(() => {
    const nextConvId = initialConvId || null;
    const switched = activeConvIdRef.current !== nextConvId;
    if (switched) {
      messagesFetchSeqRef.current += 1;
      activeConvIdRef.current = nextConvId;
      setActiveConversationId(nextConvId);
      setMessages([]);
      setTypingUsers([]);
      setMessagesLoading(Boolean(nextConvId && currentUid));
      if (!doesPeerMatchConversation(activePeerUserRef.current, nextConvId, currentUid)) {
        activePeerUserRef.current = null;
        setActivePeerUser(null);
        setActivePeerFingerprint(null);
      }
    } else {
      activeConvIdRef.current = nextConvId;
      setActiveConversationId(nextConvId);
    }

    if (!nextConvId || !currentUid) return;

    void fetchMessages(nextConvId);

    const directPeerUid = extractDirectPeerUidFromConvId(nextConvId, currentUid);
    if (!directPeerUid || activePeerUserRef.current?.uid === directPeerUid) {
      return;
    }

    let cancelled = false;
    fetchWithTimeout(`/api/users/${encodeURIComponent(directPeerUid)}/public-key`, {}, 10000)
      .then((r) => (r.ok ? r.json() : null))
      .then(async (d) => {
        if (cancelled || !d?.success) return;
        if (activeConvIdRef.current !== nextConvId) return;
        const localFp = await computeVerifiedPeerFingerprint(d.publicKey);
        if (cancelled || activeConvIdRef.current !== nextConvId) return;
        setActivePeerUser((prev) => {
          if (prev && prev.uid === (d.uid || directPeerUid) && prev.publicKey) {
            return prev;
          }
          return {
            uid: d.uid || directPeerUid,
            account: d.account || directPeerUid,
            nickname: d.nickname || '同学',
            nameZh: d.nickname || '同学',
            avatar: d.avatarUrl || '/assets/avatars/default.png',
            bio: d.bio || '',
            joinedAt: d.joinedAt || undefined,
            verified: Boolean(d.verified),
            verifiedType: d.verifiedType || null,
            isAnonymous: false,
            publicKey: d.publicKey,
            publicKeyFingerprint: localFp || undefined
          };
        });
        setActivePeerFingerprint((prev) => prev || localFp);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [initialConvId, currentUid, fetchMessages]);

  // 7a. 处理匿名帖子或直接指定用户发信的初始 Peer 元数据（不依赖 fetchMessages，避免密钥就绪后清空对端）
  useEffect(() => {
    let cancelled = false;

    if (recipientPublicKeyOverride) {
      void computeVerifiedPeerFingerprint(recipientPublicKeyOverride).then((fp) => {
        if (!cancelled) setActivePeerFingerprint(fp);
      });
    }

    if (isAnonymousChat && anonPostId) {
      messagesFetchSeqRef.current += 1;
      activeConvIdRef.current = null;
      setActiveConversationId(null);
      setResolvedRecipientTarget(null);
      setMessages([]);
      setTypingUsers([]);
      setActivePeerUser({
        uid: 'anon',
        account: 'anonymous',
        nickname: '匿名同学',
        nameZh: '匿名同学',
        avatar: '/assets/avatars/anonymous.png',
        isAnonymous: true,
        anonPostId,
        publicKey: recipientPublicKeyOverride || ''
      });
      setPeerLoading(false);
    } else if (activeRecipientId) {
      messagesFetchSeqRef.current += 1;
      activeConvIdRef.current = null;
      setActiveConversationId(null);
      setResolvedRecipientTarget(null);
      activePeerUserRef.current = null;
      setActivePeerUser(null);
      setActivePeerFingerprint(null);
      setMessages([]);
      setTypingUsers([]);
      setPeerLoading(true);
      setMessagesLoading(true);
      // 查询该用户的公开公钥并在本地重算指纹
      fetchWithTimeout(`/api/users/${encodeURIComponent(activeRecipientId)}/public-key`, {}, 10000)
        .then((r) => r.json())
        .then(async (d) => {
          if (cancelled) return;
          if (d.success) {
            const resolvedUid = d.uid || activeRecipientId;
            const localFp = await computeVerifiedPeerFingerprint(d.publicKey);
            if (cancelled) return;
            setActivePeerUser({
              uid: resolvedUid,
              account: d.account || activeRecipientId,
              nickname: d.nickname || '同学',
              nameZh: d.nickname || '同学',
              avatar: d.avatarUrl || '/assets/avatars/default.png',
              bio: d.bio || '',
              joinedAt: d.joinedAt || undefined,
              verified: Boolean(d.verified),
              verifiedType: d.verifiedType || null,
              isAnonymous: false,
              publicKey: d.publicKey,
              publicKeyFingerprint: localFp || undefined
            });
            setActivePeerFingerprint(localFp);
            setResolvedRecipientTarget({ query: activeRecipientId, uid: resolvedUid });
            setPeerLoading(false);
          } else {
            setPeerLoading(false);
            setMessagesLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setPeerLoading(false);
            setMessagesLoading(false);
          }
        });
    } else {
      setResolvedRecipientTarget(null);
      setPeerLoading(false);
    }

    return () => {
      cancelled = true;
    };
  }, [isAnonymousChat, anonPostId, activeRecipientId, recipientPublicKeyOverride]);

  // 7b. 当身份解锁就绪且目标对端元数据就绪时拉取对应会话历史消息
  useEffect(() => {
    if (!currentUid) return;
    if (isAnonymousChat && anonPostId) {
      void fetchMessages(null, 'anon', anonPostId);
    } else if (
      activeRecipientId &&
      resolvedRecipientTarget &&
      resolvedRecipientTarget.query === activeRecipientId
    ) {
      void fetchMessages(null, resolvedRecipientTarget.uid);
    }
  }, [currentUid, isAnonymousChat, anonPostId, activeRecipientId, resolvedRecipientTarget, fetchMessages]);

  // 8. 周期性轮询与焦点唤醒同步（支持按场景降频与首屏错峰，后台隐藏或超过 3 分钟无交互挂机时自动休眠）
  useEffect(() => {
    if (!currentUid) {
      setConversationsLoading(false);
      return;
    }

    let initialTimer: ReturnType<typeof setTimeout> | null = null;
    if (backgroundOnly) {
      initialTimer = setTimeout(() => {
        void fetchConversations(true);
      }, 900);
    } else {
      void fetchConversations(false);
    }

    const effectiveInterval = Math.max(2500, pollIntervalMs);
    const interval = setInterval(() => {
      if (!isTabVisible() || !isUserActivelyPresent()) return;
      void fetchConversations(true);
      if (activeConvIdRef.current) {
        void fetchMessages(activeConvIdRef.current, null, null, true);
      }
    }, effectiveInterval);

    const unsubWake = onUserWakeUp(() => {
      void fetchConversations(true);
      if (activeConvIdRef.current) {
        void fetchMessages(activeConvIdRef.current, null, null, true);
      }
    });

    return () => {
      if (initialTimer) clearTimeout(initialTimer);
      clearInterval(interval);
      unsubWake();
    };
  }, [currentUid, backgroundOnly, pollIntervalMs, fetchConversations, fetchMessages]);

  // 8a. 同步当前前台可见聊天会话状态（防止用户正在聊天窗口内看消息时仍触发重复通知推送）
  useEffect(() => {
    if (backgroundOnly || typeof window === 'undefined') return;
    const ownerSym = instanceOwnerSymbolRef.current;

    const releaseServerViewing = (convId: string | null) => {
      if (!convId || !currentUid) return;
      fetch('/api/messages/typing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: convId,
          isTyping: false,
          isViewing: false
        }),
        ...({ priority: 'low', keepalive: true } as Record<string, unknown>)
      }).catch(() => {});
    };

    const syncActiveView = () => {
      const peerIdentifier = activePeerUser?.uid || activeRecipientId || null;
      const shouldBeActive = Boolean(
        currentUid &&
          isChatWindowVisible &&
          isTabVisible() &&
          (activeConversationId || peerIdentifier)
      );

      if (shouldBeActive && currentUid) {
        const wasInactiveForOwner = (activeViewingChatState as any)?.__owner !== ownerSym;
        const prevConv = lastReportedViewingConvRef.current;
        if (prevConv && prevConv !== activeConversationId) {
          releaseServerViewing(prevConv);
        }
        lastReportedViewingConvRef.current = activeConversationId || null;
        const nextState: ActiveViewingChatState & { __owner?: symbol } = {
          uid: currentUid,
          conversationId: activeConversationId || null,
          peerUid: peerIdentifier,
          __owner: ownerSym
        };
        activeViewingChatState = nextState;
        window.dispatchEvent(new CustomEvent('x-campus:active-chat-changed'));
        if (wasInactiveForOwner && activeConvIdRef.current) {
          void fetchMessages(activeConvIdRef.current, null, null, true, true);
        }
      } else {
        const prevConv = lastReportedViewingConvRef.current;
        if (prevConv) {
          lastReportedViewingConvRef.current = null;
          releaseServerViewing(prevConv);
        }
        if ((activeViewingChatState as any)?.__owner === ownerSym) {
          activeViewingChatState = null;
          window.dispatchEvent(new CustomEvent('x-campus:active-chat-changed'));
        }
      }
    };

    syncActiveView();
    document.addEventListener('visibilitychange', syncActiveView);
    window.addEventListener('focus', syncActiveView);

    return () => {
      document.removeEventListener('visibilitychange', syncActiveView);
      window.removeEventListener('focus', syncActiveView);
      const prevConv = lastReportedViewingConvRef.current;
      if (prevConv) {
        lastReportedViewingConvRef.current = null;
        releaseServerViewing(prevConv);
      }
      if ((activeViewingChatState as any)?.__owner === ownerSym) {
        activeViewingChatState = null;
        window.dispatchEvent(new CustomEvent('x-campus:active-chat-changed'));
      }
    };
  }, [
    backgroundOnly,
    currentUid,
    isChatWindowVisible,
    activeConversationId,
    activePeerUser?.uid,
    activeRecipientId,
    fetchMessages
  ]);

  // 8b. 当前激活会话轻量轮询对方「正在输入」状态（在途请求互斥保护，对方停止输入瞬间立即拉取新气泡）
  useEffect(() => {
    if (
      !currentUid ||
      backgroundOnly ||
      !isChatWindowVisible ||
      (!activeConversationId && !activeRecipientId)
    ) {
      setTypingUsers([]);
      return;
    }

    let prevCount = 0;
    const pollTyping = async () => {
      if (
        typingInflightRef.current ||
        !isChatWindowVisibleRef.current ||
        !isTabVisible() ||
        !isUserActivelyPresent()
      ) {
        return;
      }
      typingInflightRef.current = true;
      try {
        const params = new URLSearchParams();
        if (activeConversationId) {
          params.set('conversationId', activeConversationId);
        } else if (activeRecipientId) {
          params.set('recipientId', activeRecipientId);
          if (anonPostId) params.set('anonPostId', anonPostId);
        }
        const res = await fetch(`/api/messages/typing?${params.toString()}`, {
          ...({
            headers: {
              'X-Background-Poll': '1',
              'X-Chat-Visible': '1'
            },
            priority: 'low'
          } as Record<string, unknown>)
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data.success && Array.isArray(data.typingUsers)) {
          const nextCount = data.typingUsers.length;
          setTypingUsers(data.typingUsers);
          if ((prevCount > 0 && nextCount === 0) || nextCount > 0) {
            if (activeConvIdRef.current) {
              void fetchMessages(activeConvIdRef.current, null, null, true);
            }
          }
          prevCount = nextCount;
        }
      } catch {
      } finally {
        typingInflightRef.current = false;
      }
    };

    void pollTyping();
    const timer = setInterval(pollTyping, 2500);
    return () => clearInterval(timer);
  }, [
    currentUid,
    backgroundOnly,
    isChatWindowVisible,
    activeConversationId,
    activeRecipientId,
    anonPostId,
    fetchMessages
  ]);

  // 上报本人正在输入状态（节流 1.8s + 停止输入 3.2s 自动清除 + 低优先级信标）
  const notifyTyping = useCallback(
    (isTyping: boolean) => {
      if (!currentUid) return;
      const convId = activeConvIdRef.current;
      const recId = activePeerUser?.uid || activeRecipientId;
      if (!convId && !recId) return;

      if (typingIdleTimerRef.current) {
        clearTimeout(typingIdleTimerRef.current);
        typingIdleTimerRef.current = null;
      }

      const postStatus = (flag: boolean) => {
        lastTypingPostAtRef.current = flag ? Date.now() : 0;
        fetch('/api/messages/typing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId: convId || undefined,
            recipientId: recId || undefined,
            anonPostId: anonPostId || activePeerUser?.anonPostId || undefined,
            isTyping: flag
          }),
          ...({ priority: 'low' } as Record<string, unknown>)
        }).catch(() => {});
      };

      if (!isTyping) {
        if (lastTypingPostAtRef.current > 0) {
          postStatus(false);
        }
        return;
      }

      const now = Date.now();
      if (now - lastTypingPostAtRef.current >= 1800) {
        postStatus(true);
      }

      typingIdleTimerRef.current = setTimeout(() => {
        postStatus(false);
      }, 3200);
    },
    [currentUid, activePeerUser, activeRecipientId, anonPostId]
  );

  // 9. 监听密钥恢复、历史清空、退出切号与消息已读事件，实时同步状态
  useEffect(() => {
    const handleKeyRestored = () => {
      clearE2EEMemoryCaches();
      checkKey();
      fetchConversations();
      if (activeConvIdRef.current) {
        fetchMessages(activeConvIdRef.current);
      }
    };
    const handleCryptoCacheCleared = () => {
      clearE2EEMemoryCaches();
    };
    const handleChatHistoryCleared = () => {
      clearE2EEMemoryCaches();
      activeConvIdRef.current = null;
      setActiveConversationId(null);
      setActivePeerUser(null);
      setActivePeerFingerprint(null);
      setMessages([]);
      setConversations([]);
      setTypingUsers([]);
      checkKey();
      void fetchConversations();
    };
    const handleMessagesRead = (e: Event) => {
      recentConversationsSnap = null;
      const customEvt = e as CustomEvent<{ conversationId?: string }>;
      const readConvId = customEvt.detail?.conversationId;
      if (readConvId) {
        setConversations((prev) => {
          const target = prev.find((c) => c.id === readConvId);
          if (!target || target.myRole === 'INVITED' || target.unreadCount === 0) {
            return prev;
          }
          return prev.map((c) =>
            c.id === readConvId && c.myRole !== 'INVITED' ? { ...c, unreadCount: 0 } : c
          );
        });
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('xcampus-key-restored', handleKeyRestored);
      window.addEventListener('xcampus-crypto-cache-cleared', handleCryptoCacheCleared);
      window.addEventListener('xcampus-chat-history-cleared', handleChatHistoryCleared);
      window.addEventListener('x-campus:messages-read', handleMessagesRead);
      return () => {
        window.removeEventListener('xcampus-key-restored', handleKeyRestored);
        window.removeEventListener('xcampus-crypto-cache-cleared', handleCryptoCacheCleared);
        window.removeEventListener('xcampus-chat-history-cleared', handleChatHistoryCleared);
        window.removeEventListener('x-campus:messages-read', handleMessagesRead);
      };
    }
  }, [checkKey, fetchConversations, fetchMessages]);

  // 10. 发送加密私信或群聊消息（含同步重入锁、私钥自动同步自愈、对端公钥校验刷新、弱网超时自动幂等重传与失败气泡原地重试）
  const sendMessage = useCallback(
    async (plaintext: string, sendOpts?: SendMessageOptions): Promise<boolean> => {
      const text = plaintext.trim();
      if (!text) return false;
      if (sendingInflightRef.current) return false;
      if (!currentUid) {
        toast.error('加密会话尚未就绪，请稍候重试');
        return false;
      }

      const effectiveConvId = activeConvIdRef.current || activeConversationId || null;
      const matchedActivePeer =
        effectiveConvId && !doesPeerMatchConversation(activePeerUser, effectiveConvId, currentUid)
          ? null
          : activePeerUser;
      const isGroupChat = Boolean(
        effectiveConvId?.startsWith('conv_group_') ||
          matchedActivePeer?.isGroup ||
          matchedActivePeer?.publicKey?.startsWith('GROUP_KEY:')
      );

      sendingInflightRef.current = true;
      setIsSending(true);
      let activeTempId: string | null = sendOpts?.retryMessageId || null;
      let bubbleCreated = Boolean(sendOpts?.retryMessageId);

      try {
        // 1) 确保本机存在有效 E2EE 私钥（若因浏览器清理/延迟同步缺失，先自动从免 PIN 保险箱自愈）
        if (!isGroupChat) {
          let keyReady = checkKey();
          if (!keyReady) {
            await ensureGlobalE2EEKeySync(currentUid, undefined, true);
            keyReady = checkKey();
          }
          if (!keyReady) {
            toast.error('当前设备尚未导入端到端解密私钥，请先同步或导入私钥备份');
            return false;
          }
        }

        // 2) 确定对端公钥/群组密钥和对端 UID/群组 ID（严格校对 peer 与当前会话一致，严防跨会话误用旧公钥）
        let peerPub = matchedActivePeer?.publicKey || recipientPublicKeyOverride || '';
        let recipientId = isGroupChat
          ? effectiveConvId || matchedActivePeer?.uid
          : extractDirectPeerUidFromConvId(effectiveConvId, currentUid) ||
            matchedActivePeer?.uid ||
            activeRecipientId ||
            undefined;

        let senderPubKey = '';
        if (isGroupChat) {
          if (!peerPub && (effectiveConvId || recipientId)) {
            recentConversationsSnap = null;
            const refreshed = await fetchConversations(false);
            const targetGroupId = effectiveConvId || recipientId;
            const matched = refreshed?.find((c) => c.id === targetGroupId);
            if (matched?.peer?.publicKey) {
              peerPub = matched.peer.publicKey;
              setActivePeerUser(matched.peer);
            }
          }
          senderPubKey = peerPub || '';
        } else {
          let myKeys = await loadActiveCryptoKeys(currentUid).catch(() => null);
          if (!myKeys) {
            await ensureGlobalE2EEKeySync(currentUid, undefined, true);
            checkKey();
            myKeys = await loadActiveCryptoKeys(currentUid).catch(() => null);
          }
          if (!myKeys) {
            throw new Error('读取本地私钥失败，请刷新页面或重新导入私钥备份');
          }
          senderPubKey = myKeys.publicKeyBase64;
        }

        // 若仍未获取到对端公钥，从服务端实时拉取
        const fetchFreshPeerKey = async (targetId: string): Promise<string> => {
          const res = await fetchWithTimeout(
            `/api/users/${encodeURIComponent(targetId)}/public-key`,
            {},
            10000
          );
          if (!res.ok) return '';
          const json = await res.json().catch(() => null);
          if (json?.success && json.publicKey) {
            const freshPub = normalizeBase64Key(json.publicKey);
            const localFp = await computeVerifiedPeerFingerprint(freshPub);
            setActivePeerUser((prev) => {
              if (prev && prev.uid === (json.uid || targetId)) {
                return {
                  ...prev,
                  publicKey: freshPub,
                  publicKeyFingerprint: localFp || prev.publicKeyFingerprint
                };
              }
              return prev || {
                uid: json.uid || targetId,
                account: json.account || targetId,
                nickname: json.nickname || '同学',
                nameZh: json.nickname || '同学',
                avatar: json.avatarUrl || '/assets/avatars/default.png',
                bio: json.bio || '',
                joinedAt: json.joinedAt || undefined,
                verified: Boolean(json.verified),
                verifiedType: json.verifiedType || null,
                isAnonymous: false,
                publicKey: freshPub,
                publicKeyFingerprint: localFp || undefined
              };
            });
            if (localFp) setActivePeerFingerprint(localFp);
            return freshPub;
          }
          return '';
        };

        if (!isGroupChat && !peerPub && recipientId && recipientId !== 'anon') {
          peerPub = await fetchFreshPeerKey(recipientId);
        }

        if (!peerPub) {
          throw new Error(
            isGroupChat
              ? '未获取到群聊密钥，请刷新会话后重试'
              : '未获取到对方加密公钥，请稍候重试'
          );
        }
        if (!isGroupChat) {
          peerPub = normalizeBase64Key(peerPub);
        }

        // 3) 协商对称密钥并加密（若缓存对端公钥失效，自动刷新一次对端公钥；手动重试且密钥一致时复用原密文/IV 保障幂等去重）
        let ciphertext = '';
        let iv = '';
        const reuse = sendOpts?.reuseEncrypted;
        const canReuseEncrypted = Boolean(
          reuse &&
            reuse.ciphertext &&
            reuse.iv &&
            normalizeBase64Key(reuse.senderPublicKey) === normalizeBase64Key(senderPubKey) &&
            normalizeBase64Key(reuse.recipientPublicKey) === normalizeBase64Key(peerPub)
        );

        if (canReuseEncrypted && reuse) {
          ciphertext = reuse.ciphertext;
          iv = reuse.iv;
        } else {
          let sharedKey: CryptoKey;
          try {
            sharedKey = await getOrCreateSharedKey(peerPub);
          } catch (deriveErr) {
            if (!isGroupChat && recipientId && recipientId !== 'anon') {
              const refreshedPub = await fetchFreshPeerKey(recipientId);
              if (refreshedPub && refreshedPub !== peerPub) {
                peerPub = refreshedPub;
                sharedKey = await getOrCreateSharedKey(peerPub);
              } else {
                throw deriveErr;
              }
            } else {
              throw deriveErr;
            }
          }
          const enc = await encryptMessage(sharedKey, text);
          ciphertext = enc.ciphertext;
          iv = enc.iv;
        }

        // 4) 乐观上屏或原地将失败气泡置回发送中
        const tempId =
          sendOpts?.retryMessageId ||
          `temp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        activeTempId = tempId;
        decryptedMessageCache.set(`${currentUid}:${tempId}`, text);

        if (sendOpts?.retryMessageId) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === tempId
                ? {
                    ...m,
                    senderPublicKey: senderPubKey,
                    recipientPublicKey: peerPub,
                    ciphertext,
                    iv,
                    status: 'SENDING'
                  }
                : m
            )
          );
        } else {
          const optimisticMsg: DecryptedChatMessage = {
            id: tempId,
            conversationId: effectiveConvId || '',
            senderId: currentUid,
            recipientId: recipientId || 'anon',
            senderPublicKey: senderPubKey,
            recipientPublicKey: peerPub,
            ciphertext,
            iv,
            createdAt: Date.now(),
            status: 'SENDING',
            decryptStatus: 'SUCCESS',
            plaintext: text,
            isMine: true
          };
          setMessages((prev) => [...prev, optimisticMsg]);
          bubbleCreated = true;
          sendOpts?.onBubbleCreated?.();
        }

        const effectiveIsAnonChat = Boolean(
          isAnonymousChat ||
            activePeerUser?.isAnonymous ||
            effectiveConvId?.startsWith('conv_anon_')
        );

        // 5) 提交网络请求（严格零明文载荷 + 15s 超时 + 瞬时网络/网关抖动最多自动幂等重传 2 次）
        const submitPayload = async (
          pubSender: string,
          pubRecipient: string,
          ct: string,
          msgIv: string
        ): Promise<{ res: Response; data: any }> => {
          const retryDelays = [700, 1500];
          let lastErr: any = null;
          for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
            try {
              const r = await fetchWithTimeout(
                '/api/messages',
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'include',
                  body: JSON.stringify({
                    conversationId: effectiveConvId || undefined,
                    recipientId: recipientId || 'anon',
                    ciphertext: ct,
                    iv: msgIv,
                    senderPublicKey: pubSender,
                    recipientPublicKey: pubRecipient,
                    isAnonymousChat: effectiveIsAnonChat,
                    anonPostId: anonPostId || activePeerUser?.anonPostId
                  })
                },
                15000
              );
              const d = await r.json().catch(() => ({}));
              const isTransientStatus =
                r.status === 408 || r.status === 502 || r.status === 503 || r.status === 504;
              if (isTransientStatus && attempt < retryDelays.length) {
                await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
                continue;
              }
              return { res: r, data: d };
            } catch (netErr: any) {
              lastErr = netErr;
              if (attempt < retryDelays.length) {
                await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
                continue;
              }
              throw lastErr;
            }
          }
          throw lastErr || new Error('网络连接超时');
        };

        let { res: postRes, data: postData } = await submitPayload(
          senderPubKey,
          peerPub,
          ciphertext,
          iv
        );

        // 若群聊密钥在发送途中刚发生轮换（409 GROUP_KEY_ROTATED），自动刷新最新群密钥重加密并重发一次
        if (postRes.status === 409 && postData?.code === 'GROUP_KEY_ROTATED' && isGroupChat) {
          recentConversationsSnap = null;
          const refreshed = await fetchConversations(false);
          const targetGroupId = effectiveConvId || recipientId;
          const matched = refreshed?.find((c) => c.id === targetGroupId);
          const nextGroupKey = matched?.peer?.publicKey;
          if (nextGroupKey && nextGroupKey !== peerPub) {
            const nextSharedKey = await getOrCreateSharedKey(nextGroupKey);
            const retryEnc = await encryptMessage(nextSharedKey, text);
            const retried = await submitPayload(
              nextGroupKey,
              nextGroupKey,
              retryEnc.ciphertext,
              retryEnc.iv
            );
            postRes = retried.res;
            postData = retried.data;
            if (postRes.ok && postData.success) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === tempId
                    ? {
                        ...m,
                        senderPublicKey: nextGroupKey,
                        recipientPublicKey: nextGroupKey,
                        ciphertext: retryEnc.ciphertext,
                        iv: retryEnc.iv
                      }
                    : m
                )
              );
            }
          }
        }

        if (!postRes.ok || !postData.success) {
          setMessages((prev) =>
            prev.map((m) => (m.id === tempId ? { ...m, status: 'FAILED' } : m))
          );
          const errText =
            postRes.status === 401
              ? '登录状态已失效，请重新登录后发送'
              : postRes.status === 429
                ? postData?.error || '发送过于频繁，请稍后再试'
                : postData?.error || '消息发送失败，可点击气泡重试';
          toast.error(errText);
          return false;
        }

        const confirmed = postData.message;
        // 将临时消息替换为正式实体（若轮询已提前同步入库，自动去重）
        decryptedMessageCache.set(`${currentUid}:${confirmed.id}`, text);
        setMessages((prev) => {
          const alreadyHasConfirmed = prev.some((m) => m.id === confirmed.id && m.id !== tempId);
          if (alreadyHasConfirmed) {
            return prev.filter((m) => m.id !== tempId);
          }
          return prev.map((m) =>
            m.id === tempId
              ? {
                  ...m,
                  id: confirmed.id,
                  conversationId: confirmed.conversationId,
                  status: 'SENT'
                }
              : m
          );
        });

        if (!activeConvIdRef.current && confirmed.conversationId) {
          activeConvIdRef.current = confirmed.conversationId;
          setActiveConversationId(confirmed.conversationId);
        }

        recentConversationsSnap = null;
        void fetchConversations(true);
        return true;
      } catch (err: any) {
        console.error('[E2EE] Send message error:', err);
        if (activeTempId && bubbleCreated) {
          const failedId = activeTempId;
          setMessages((prev) =>
            prev.map((m) => (m.id === failedId ? { ...m, status: 'FAILED' } : m))
          );
        }
        const isAbortOrNetwork =
          err?.name === 'AbortError' ||
          err instanceof TypeError ||
          /Failed to fetch|NetworkError|Load failed/i.test(String(err?.message || ''));
        toast.error(
          isAbortOrNetwork
            ? '网络连接波动，消息发送失败，可点击气泡重试'
            : err?.message || '发送失败，请稍后重试'
        );
        return false;
      } finally {
        sendingInflightRef.current = false;
        setIsSending(false);
      }
    },
    [
      currentUid,
      checkKey,
      activePeerUser,
      recipientPublicKeyOverride,
      activeRecipientId,
      activeConversationId,
      isAnonymousChat,
      anonPostId,
      getOrCreateSharedKey,
      fetchConversations
    ]
  );

  // 点击失败气泡原地重发（优先复用原密文与 IV，借助服务端幂等去重杜绝重复消息）
  const retryFailedMessage = useCallback(
    async (failedMsg: DecryptedChatMessage): Promise<boolean> => {
      if (!currentUid || failedMsg.status !== 'FAILED' || sendingInflightRef.current) return false;
      const text =
        failedMsg.plaintext || decryptedMessageCache.get(`${currentUid}:${failedMsg.id}`) || '';
      if (!text.trim()) {
        toast.error('无法读取原消息内容，请重新输入发送');
        return false;
      }
      return sendMessage(text, {
        retryMessageId: failedMsg.id,
        reuseEncrypted:
          failedMsg.ciphertext &&
          failedMsg.iv &&
          failedMsg.senderPublicKey &&
          failedMsg.recipientPublicKey
            ? {
                ciphertext: failedMsg.ciphertext,
                iv: failedMsg.iv,
                senderPublicKey: failedMsg.senderPublicKey,
                recipientPublicKey: failedMsg.recipientPublicKey
              }
            : undefined
      });
    },
    [currentUid, sendMessage]
  );

  // 切换会话（点击进入即刻将本地未读小数字清零，幂等防重复触发循环拉取）
  const selectConversation = useCallback(
    (conv: ConversationItem) => {
      const isSameConv = activeConvIdRef.current === conv.id;
      if (!isSameConv) {
        messagesFetchSeqRef.current += 1;
        setMessages([]);
        setMessagesLoading(true);
      }
      setPeerLoading(false);
      isChatWindowVisibleRef.current = true;
      activeConvIdRef.current = conv.id;
      setActiveConversationId((prev) => (prev === conv.id ? prev : conv.id));
      setActivePeerUser((prev) => {
        if (
          isSameConv &&
          prev &&
          prev.uid === conv.peer?.uid &&
          prev.publicKey === conv.peer?.publicKey &&
          prev.myRole === conv.peer?.myRole &&
          prev.memberCount === conv.peer?.memberCount &&
          prev.nickname === conv.peer?.nickname
        ) {
          return prev;
        }
        return conv.peer;
      });
      if (conv.isGroup) {
        setActivePeerFingerprint(null);
      } else {
        void computeVerifiedPeerFingerprint(conv.peer?.publicKey).then((fp) => {
          if (activeConvIdRef.current === conv.id) {
            setActivePeerFingerprint((prev) => (prev === fp ? prev : fp));
          }
        });
      }
      if (!isSameConv) {
        setTypingUsers(conv.typingUsers || []);
      }
      if (currentUid && !backgroundOnly && typeof window !== 'undefined' && isTabVisible()) {
        const nextState: ActiveViewingChatState & { __owner?: symbol } = {
          uid: currentUid,
          conversationId: conv.id,
          peerUid: conv.peer?.uid || null,
          __owner: instanceOwnerSymbolRef.current
        };
        activeViewingChatState = nextState;
        lastReportedViewingConvRef.current = conv.id;
      }
      const hasUnreadToClear = conv.myRole !== 'INVITED' && (conv.unreadCount || 0) > 0;
      if (conv.myRole !== 'INVITED') {
        setConversations((prev) => {
          const target = prev.find((c) => c.id === conv.id);
          if (!target || target.unreadCount === 0) return prev;
          return prev.map((c) => (c.id === conv.id ? { ...c, unreadCount: 0 } : c));
        });
        if ((!isSameConv || hasUnreadToClear) && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('x-campus:messages-read', { detail: { conversationId: conv.id } })
          );
        }
      }
      if (!isSameConv || (messagesRef.current.length === 0 && !messagesInflightRef.current)) {
        void fetchMessages(conv.id, null, null, false, true);
      }
    },
    [currentUid, backgroundOnly, fetchMessages]
  );

  // 清空当前选中会话（用于移动端返回列表）
  const clearActiveConversation = useCallback(() => {
    const prevConv = lastReportedViewingConvRef.current;
    if (prevConv && currentUid && typeof window !== 'undefined') {
      lastReportedViewingConvRef.current = null;
      fetch('/api/messages/typing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: prevConv,
          isTyping: false,
          isViewing: false
        }),
        ...({ priority: 'low', keepalive: true } as Record<string, unknown>)
      }).catch(() => {});
    }
    if ((activeViewingChatState as any)?.__owner === instanceOwnerSymbolRef.current) {
      activeViewingChatState = null;
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('x-campus:active-chat-changed'));
      }
    }
    messagesFetchSeqRef.current += 1;
    activeConvIdRef.current = null;
    activePeerUserRef.current = null;
    setActiveConversationId(null);
    setActivePeerUser(null);
    setActivePeerFingerprint(null);
    setMessages([]);
    setMessagesLoading(false);
    setPeerLoading(false);
    setTypingUsers([]);
  }, [currentUid]);

  return {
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
    isLoading: conversationsLoading || messagesLoading,
    isSending,
    sendMessage,
    retryFailedMessage,
    notifyTyping,
    selectConversation,
    clearActiveConversation,
    refreshMessages: () => fetchMessages(activeConversationId),
    refreshConversations: () => fetchConversations(false)
  };
}
