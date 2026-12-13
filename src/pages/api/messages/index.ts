// src/pages/api/messages/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser, authenticateActiveUser } from '@server/auth';
import {
  saveEncryptedMessage,
  getConversationMessages,
  getCanonicalConversationId,
  markMessagesAsRead,
  GroupKeyRotatedError,
  GroupPermissionError,
  AnonymousChatUnsupportedError,
  RecipientNotFoundError
} from '@server/dao/messageDao';

import { getDb } from '@server/db';
import { findUserByAccountOrUid } from '@server/dao/userDao';
import { ensureAiBotAccounts, JW_BOT_UID, YHF_BOT_UID } from '@server/seed';
import { enforceAntiScraper } from '@server/rateLimit';
import { normalizeSpkiBase64 } from '@server/e2eeAutoVault';
import { checkForumAiQuota } from '@server/aiQuota';
import { maybeTriggerJwDirectMessageReply } from '@server/aiService';
import { maybeTriggerYhfDirectMessageReply } from '@server/aiyu/yhfService';
import {
  isYhfBotHidden,
  isYhfIdentifier,
  isTweetIdHiddenForYhf
} from '@server/yhfFilter';
import {
  setConversationTyping,
  getConversationTypingUsers,
  setConversationActiveViewer
} from '@server/typingStore';

type SlidingBucketMap = Map<string, number[]>;

function consumeSlidingWindowQuotas(
  storeKey: '__xcampusDmWriteBuckets' | '__xcampusDmAiTriggerBuckets',
  checks: Array<{ key: string; windowMs: number; maxAllowed: number }>
): boolean {
  const g = globalThis as unknown as Record<string, SlidingBucketMap | undefined>;
  let store = g[storeKey];
  if (!store) {
    store = new Map();
    g[storeKey] = store;
  }
  const now = Date.now();
  const maxWindowMs = checks.reduce((acc, c) => Math.max(acc, c.windowMs), 60_000);
  if (store.size > 4000) {
    store.forEach((timestamps, k) => {
      const fresh = timestamps.filter((ts) => now - ts < maxWindowMs);
      if (fresh.length === 0) store!.delete(k);
      else store!.set(k, fresh);
    });
  }
  const activeLists: Array<{ key: string; active: number[] }> = [];
  for (const check of checks) {
    const prev = store.get(check.key) || [];
    const active = prev.filter((ts) => now - ts < check.windowMs);
    if (active.length >= check.maxAllowed) {
      store.set(check.key, active);
      return false;
    }
    activeLists.push({ key: check.key, active });
  }
  for (const item of activeLists) {
    item.active.push(now);
    store.set(item.key, item.active);
  }
  return true;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = getAuthenticatedUser(req);
  if (!session || !session.uid) {
    return res.status(401).json({ success: false, error: '请登录后使用私聊功能' });
  }

  if (req.method === 'POST') {
    if (
      !enforceAntiScraper(req, res, {
        category: 'write',
        bucketKey: 'dm_write',
        maxPerMinute: 60,
        skipPenaltyBox: true
      })
    ) {
      return;
    }
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;

    const isPrimaryAdmin =
      auth.user.is_admin === 1 ||
      String(auth.user.account || '').toLowerCase() === 'admin' ||
      auth.user.uid === '10000001';

    if (
      !isPrimaryAdmin &&
      !consumeSlidingWindowQuotas('__xcampusDmWriteBuckets', [
        { key: `m1:${session.uid}`, windowMs: 60_000, maxAllowed: 30 },
        { key: `h1:${session.uid}`, windowMs: 3_600_000, maxAllowed: 300 }
      ])
    ) {
      return res.status(429).json({
        success: false,
        code: 'MESSAGE_RATE_LIMITED',
        error: '发送私信过于频繁，请稍后再试'
      });
    }
    try {
      const {
        conversationId: bodyConversationId,
        recipientId,
        ciphertext,
        iv,
        senderPublicKey,
        recipientPublicKey,
        isAnonymousChat,
        anonPostId
      } = req.body || {};

      if (!recipientId || !ciphertext || !iv || !senderPublicKey || !recipientPublicKey) {
        return res.status(400).json({ success: false, error: '缺少必要的加密消息载荷' });
      }

      const yhfHidden = isYhfBotHidden();
      if (yhfHidden) {
        if (isYhfIdentifier(String(recipientId))) {
          return res.status(404).json({ success: false, error: '用户不存在' });
        }
        if (typeof bodyConversationId === 'string' && bodyConversationId.trim()) {
          if (
            !bodyConversationId.startsWith('conv_group_') &&
            bodyConversationId.includes(YHF_BOT_UID)
          ) {
            return res.status(404).json({ success: false, error: '会话不存在' });
          }
          const db = getDb();
          const targetConv = db
            .prepare('SELECT is_group, user1_id, user2_id, anon_post_id FROM conversations WHERE id = ? LIMIT 1')
            .get(bodyConversationId) as
            | { is_group?: number; user1_id?: string; user2_id?: string; anon_post_id?: string | null }
            | undefined;
          if (
            targetConv &&
            targetConv.is_group !== 1 &&
            (targetConv.user1_id === YHF_BOT_UID ||
              targetConv.user2_id === YHF_BOT_UID ||
              (targetConv.anon_post_id && isTweetIdHiddenForYhf(targetConv.anon_post_id, db)))
          ) {
            return res.status(404).json({ success: false, error: '会话不存在' });
          }
        }
      }

      let targetRecipientId = String(recipientId);
      let isAuthor = false;
      let effectiveIsAnonymousChat = Boolean(
        isAnonymousChat ||
          (typeof bodyConversationId === 'string' && bodyConversationId.startsWith('conv_anon_'))
      );
      let effectiveAnonPostId = anonPostId ? String(anonPostId) : undefined;

      if (effectiveIsAnonymousChat && !effectiveAnonPostId && typeof bodyConversationId === 'string') {
        const db = getDb();
        const existingConv = db
          .prepare('SELECT anon_post_id FROM conversations WHERE id = ? LIMIT 1')
          .get(bodyConversationId) as { anon_post_id?: string | null } | undefined;
        if (existingConv?.anon_post_id) {
          effectiveAnonPostId = existingConv.anon_post_id;
        }
      }

      // 匿名帖子盲态私聊路由
      if (effectiveIsAnonymousChat && effectiveAnonPostId) {
        const db = getDb();
        const tweet = db.prepare('SELECT author_id FROM tweets WHERE id = ?').get(effectiveAnonPostId) as { author_id: string } | undefined;
        if (!tweet) {
          return res.status(404).json({ success: false, error: '关联的匿名帖子不存在' });
        }
        if (tweet.author_id === session.uid) {
          isAuthor = true;
          if (!recipientId || recipientId === 'anon') {
            if (typeof bodyConversationId === 'string') {
              const existingConv = db
                .prepare('SELECT user1_id, user2_id FROM conversations WHERE id = ? LIMIT 1')
                .get(bodyConversationId) as { user1_id: string; user2_id: string } | undefined;
              if (
                existingConv &&
                (existingConv.user1_id === session.uid || existingConv.user2_id === session.uid)
              ) {
                targetRecipientId =
                  existingConv.user1_id === session.uid
                    ? existingConv.user2_id
                    : existingConv.user1_id;
              } else {
                return res.status(400).json({ success: false, error: '缺少回复目标 UID' });
              }
            } else {
              return res.status(400).json({ success: false, error: '缺少回复目标 UID' });
            }
          } else {
            targetRecipientId = String(recipientId);
          }
        } else {
          // 当前用户是读者，向匿名作者发起私聊
          targetRecipientId = tweet.author_id;
        }
      } else if (!targetRecipientId.startsWith('conv_group_') && !/^\d{8}$/.test(targetRecipientId)) {
        ensureAiBotAccounts();
        const resolvedPeer = findUserByAccountOrUid(targetRecipientId);
        if (resolvedPeer) {
          targetRecipientId = resolvedPeer.uid;
        }
      }

      if (yhfHidden) {
        if (isYhfIdentifier(targetRecipientId)) {
          return res.status(404).json({ success: false, error: '用户不存在' });
        }
        if (effectiveAnonPostId && isTweetIdHiddenForYhf(effectiveAnonPostId)) {
          return res.status(404).json({ success: false, error: '关联的匿名帖子不存在' });
        }
      }

      const isAiBotDmTarget =
        !effectiveIsAnonymousChat &&
        (targetRecipientId === JW_BOT_UID || (!yhfHidden && targetRecipientId === YHF_BOT_UID)) &&
        session.uid !== JW_BOT_UID &&
        session.uid !== YHF_BOT_UID;

      if (
        isAiBotDmTarget &&
        !isPrimaryAdmin &&
        !consumeSlidingWindowQuotas('__xcampusDmAiTriggerBuckets', [
          { key: `ai_m1:${session.uid}`, windowMs: 60_000, maxAllowed: 8 },
          { key: `ai_d1:${session.uid}`, windowMs: 86_400_000, maxAllowed: 80 }
        ])
      ) {
        return res.status(429).json({
          success: false,
          code: 'AI_TRIGGER_RATE_LIMITED',
          error: '触发 AI 助手私信过于频繁，请稍后再试'
        });
      }

      // 持久化 SQLite 冷却与日上限检查（重点限制未绑手机小号与新号，防止绕过内存限流无限消耗上游 Token）
      if (
        !effectiveIsAnonymousChat &&
        targetRecipientId === JW_BOT_UID &&
        session.uid !== JW_BOT_UID &&
        !isPrimaryAdmin
      ) {
        const jwQuota = checkForumAiQuota(auth.user, 'jw_reply');
        if (!jwQuota.allowed) {
          res.setHeader('Retry-After', String(jwQuota.retryAfterSeconds));
          return res.status(jwQuota.httpStatus).json({
            success: false,
            code: jwQuota.reasonCode,
            error: jwQuota.message,
            retryAfterSeconds: jwQuota.retryAfterSeconds
          });
        }
      }

      const message = saveEncryptedMessage({
        conversationId: bodyConversationId,
        senderId: session.uid,
        recipientId: targetRecipientId,
        senderPublicKey,
        recipientPublicKey,
        ciphertext,
        iv,
        isAnonymousChat: effectiveIsAnonymousChat,
        anonPostId: effectiveAnonPostId
      });

      // 消息发出瞬间立即清除发送方的「正在输入」状态，并续期当前会话在看状态
      const resolvedMsgConvId = message.conversationId || message.conversation_id;
      if (resolvedMsgConvId) {
        setConversationTyping(resolvedMsgConvId, session.uid, '', false);
        setConversationActiveViewer(resolvedMsgConvId, session.uid, true);
      }

      // 若收件人为校园论坛智能体 @jw (10000002) 或 AI 伴学助手 @yhf (10000003)，仅对新落库消息异步触发端到端加密多模态回复（弱网幂等重传不重复触发）
      if (
        !message._idempotentReplay &&
        !effectiveIsAnonymousChat &&
        targetRecipientId === JW_BOT_UID &&
        session.uid !== JW_BOT_UID &&
        resolvedMsgConvId
      ) {
        setConversationTyping(resolvedMsgConvId, JW_BOT_UID, 'JW', true);
        void maybeTriggerJwDirectMessageReply({
          conversationId: resolvedMsgConvId,
          userUid: session.uid,
          latestUserPublicKey: senderPublicKey
        });
      } else if (
        !message._idempotentReplay &&
        !yhfHidden &&
        !effectiveIsAnonymousChat &&
        targetRecipientId === YHF_BOT_UID &&
        session.uid !== YHF_BOT_UID &&
        resolvedMsgConvId
      ) {
        setConversationTyping(resolvedMsgConvId, YHF_BOT_UID, 'AI 伴学助手', true);
        maybeTriggerYhfDirectMessageReply({
          conversationId: resolvedMsgConvId,
          userUid: session.uid,
          latestUserPublicKey: senderPublicKey
        });
      }

      // 对读者端响应脱敏，绝不暴露真实作者 UID
      const sanitizedMessage: any = { ...message };
      delete sanitizedMessage._idempotentReplay;
      if (effectiveIsAnonymousChat && !isAuthor) {
        sanitizedMessage.recipientId = 'anon';
        sanitizedMessage.recipient_id = 'anon';
        sanitizedMessage.conversationId = message.conversationId;
        sanitizedMessage.conversation_id = message.conversationId;
      }

      return res.status(201).json({
        success: true,
        message: sanitizedMessage
      });
    } catch (error: any) {
      if (error instanceof GroupKeyRotatedError) {
        return res.status(409).json({
          success: false,
          code: 'GROUP_KEY_ROTATED',
          error: error.message
        });
      }
      if (error instanceof GroupPermissionError) {
        return res.status(error.status).json({
          success: false,
          code: error.code,
          error: error.message
        });
      }
      if (error instanceof AnonymousChatUnsupportedError) {
        return res.status(error.status).json({
          success: false,
          code: error.code,
          error: error.message
        });
      }
      if (error instanceof RecipientNotFoundError) {
        return res.status(error.status).json({
          success: false,
          code: error.code,
          error: error.message
        });
      }
      console.error('Save message error:', error);
      return res.status(500).json({
        success: false,
        error: '发送消息失败，请稍后重试',
        code: 'INTERNAL_SERVER_ERROR'
      });
    }
  }

  if (req.method === 'GET') {
    try {
      let conversationId = req.query.conversationId as string | undefined;
      const recipientId = req.query.recipientId as string | undefined;
      const anonPostId = req.query.anonPostId as string | undefined;

      const db = getDb();
      const yhfHidden = isYhfBotHidden();

      if (yhfHidden) {
        if (recipientId && isYhfIdentifier(recipientId)) {
          return res.status(404).json({ success: false, error: '用户不存在' });
        }
        if (
          conversationId &&
          !conversationId.startsWith('conv_group_') &&
          conversationId.includes(YHF_BOT_UID)
        ) {
          return res.status(404).json({ success: false, error: '会话不存在' });
        }
        if (anonPostId && isTweetIdHiddenForYhf(anonPostId, db)) {
          return res.status(404).json({ success: false, error: '会话不存在' });
        }
      }

      if (!conversationId && recipientId) {
        if (recipientId.startsWith('conv_group_')) {
          conversationId = recipientId;
        } else {
          let peerId = recipientId;
          const isAnon = Boolean(anonPostId);
          if (anonPostId && recipientId === 'anon') {
            const tweet = db.prepare('SELECT author_id FROM tweets WHERE id = ?').get(anonPostId) as { author_id: string } | undefined;
            if (tweet) {
              peerId = tweet.author_id;
            }
          } else if (peerId !== 'anon' && !/^\d{8}$/.test(peerId)) {
            ensureAiBotAccounts();
            const resolvedPeer = findUserByAccountOrUid(peerId);
            if (resolvedPeer) {
              peerId = resolvedPeer.uid;
            }
          }
          conversationId = getCanonicalConversationId(session.uid, peerId, isAnon, anonPostId);
        }
      }

      if (!conversationId) {
        return res.status(400).json({ success: false, error: '缺少会话 ID 或对端用户 ID' });
      }

      // 验证当前用户是否为会话成员（兼容 1v1 与群聊）
      const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(conversationId) as any;
      if (!conv) {
        return res.status(200).json({
          success: true,
          conversationId,
          messages: []
        });
      }

      if (
        yhfHidden &&
        conv.is_group !== 1 &&
        (conv.user1_id === YHF_BOT_UID ||
          conv.user2_id === YHF_BOT_UID ||
          (conv.anon_post_id && isTweetIdHiddenForYhf(conv.anon_post_id, db)))
      ) {
        return res.status(404).json({ success: false, error: '会话不存在' });
      }

      if (conv.is_group === 1) {
        const member = db
          .prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1')
          .get(conversationId, session.uid) as { role: string } | undefined;
        if (!member) {
          return res.status(403).json({ success: false, error: '您尚未加入该群聊' });
        }
        if (member.role === 'INVITED') {
          return res.status(200).json({
            success: true,
            conversationId,
            pendingInvite: true,
            messages: []
          });
        }
      } else if (conv.user1_id !== session.uid && conv.user2_id !== session.uid) {
        return res.status(403).json({ success: false, error: '无权访问此会话' });
      }

      // 仅当客户端聊天窗口处于前台可见状态时才标记已读并登记在看租约，避免后台隐藏标签页误吞提醒
      const isChatVisible = req.headers['x-chat-visible'] !== '0';
      let markedReadCount = 0;
      if (isChatVisible) {
        try {
          markedReadCount = markMessagesAsRead(session.uid, conversationId);
        } catch {}
      }
      if (req.headers['x-chat-visible'] === '1') {
        setConversationActiveViewer(conversationId, session.uid, true);
      }

      const limit = Math.min(parseInt(req.query.limit as string) || 50, 100);
      const beforeTimestamp = req.query.beforeTimestamp ? parseInt(req.query.beforeTimestamp as string) : undefined;

      const rawMessages = getConversationMessages(conversationId, {
        limit,
        beforeTimestamp,
        viewerUid: session.uid
      });

      // 匿名帖子会话脱敏处理：彻底隐藏匿名作者真实 UID、账号、昵称、头像与真实公钥
      const effectiveAnonPostId = conv?.anon_post_id || anonPostId;
      const isAnonConv = Boolean(
        conv?.is_anonymous_chat === 1 || effectiveAnonPostId || conversationId.startsWith('conv_anon_')
      );
      let isAuthor = false;
      let anonAuthorUid = '';
      let anonAuthorLivePub = '';
      if (effectiveAnonPostId) {
        const tweet = db
          .prepare(
            'SELECT t.author_id, u.public_key AS author_pub FROM tweets t LEFT JOIN users u ON t.author_id = u.uid WHERE t.id = ?'
          )
          .get(effectiveAnonPostId) as { author_id: string; author_pub?: string | null } | undefined;
        anonAuthorUid = tweet?.author_id || '';
        anonAuthorLivePub = normalizeSpkiBase64(tweet?.author_pub || '');
        isAuthor = Boolean(anonAuthorUid && anonAuthorUid === session.uid);
      }

      const messages = rawMessages.map((m: any) => {
        if (isAnonConv && !isAuthor) {
          const isSender = m.senderId === session.uid || m.sender_id === session.uid;
          const safeSenderPub =
            anonAuthorLivePub && normalizeSpkiBase64(m.senderPublicKey || m.sender_public_key) === anonAuthorLivePub
              ? ''
              : m.senderPublicKey;
          const safeRecipientPub =
            anonAuthorLivePub &&
            normalizeSpkiBase64(m.recipientPublicKey || m.recipient_public_key) === anonAuthorLivePub
              ? ''
              : m.recipientPublicKey;
          return {
            ...m,
            conversationId,
            conversation_id: conversationId,
            senderId: isSender ? session.uid : 'anon',
            sender_id: isSender ? session.uid : 'anon',
            recipientId: isSender ? 'anon' : session.uid,
            recipient_id: isSender ? 'anon' : session.uid,
            senderPublicKey: safeSenderPub,
            sender_public_key: safeSenderPub,
            recipientPublicKey: safeRecipientPub,
            recipient_public_key: safeRecipientPub,
            senderNickname: isSender ? m.senderNickname : '匿名同学',
            sender_nickname: isSender ? m.sender_nickname : '匿名同学',
            senderAvatar: isSender ? m.senderAvatar : '/assets/avatars/anonymous.png',
            sender_avatar: isSender ? m.sender_avatar : '/assets/avatars/anonymous.png',
            senderAccount: isSender ? m.senderAccount : 'anonymous',
            sender_account: isSender ? m.sender_account : 'anonymous'
          };
        }
        return m;
      });

      const rawTypingUsers = getConversationTypingUsers(conversationId, session.uid);
      const filteredTyping = yhfHidden
        ? rawTypingUsers.filter((t) => t.uid !== YHF_BOT_UID)
        : rawTypingUsers;
      const typingUsers =
        isAnonConv && !isAuthor
          ? filteredTyping.map((entry) => {
              if (!anonAuthorUid || entry.uid === anonAuthorUid || entry.uid !== session.uid) {
                return { uid: 'anonymous', nickname: '匿名同学' };
              }
              return entry;
            })
          : filteredTyping;

      return res.status(200).json({
        success: true,
        conversationId,
        messages,
        typingUsers,
        markedReadCount
      });
    } catch (error: any) {
      console.error('Get messages error:', error);
      return res.status(500).json({ success: false, error: '拉取消息失败' });
    }
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
