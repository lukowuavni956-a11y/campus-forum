// src/pages/api/messages/typing.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser } from '@server/auth';
import { getCanonicalConversationId, canAccessConversationForTyping } from '@server/dao/messageDao';
import { findUserByAccountOrUid } from '@server/dao/userDao';
import { getDb } from '@server/db';
import {
  setConversationTyping,
  getConversationTypingUsers,
  setConversationActiveViewer
} from '@server/typingStore';
import { YHF_BOT_UID, isYhfBotHidden, isYhfIdentifier } from '@server/yhfFilter';

function resolveConvId(
  currentUid: string,
  rawConvId?: string,
  recipientId?: string,
  anonPostId?: string
): { conversationId: string | null; isAnonAuthor: boolean; isAnonChat: boolean } {
  const db = getDb();
  let conversationId = rawConvId || '';
  let isAnonChat = Boolean(anonPostId);
  let isAnonAuthor = false;

  if (!conversationId && recipientId) {
    if (recipientId.startsWith('conv_group_')) {
      conversationId = recipientId;
    } else {
      let peerId = recipientId;
      if (anonPostId && recipientId === 'anon') {
        const tweet = db
          .prepare('SELECT author_id FROM tweets WHERE id = ?')
          .get(anonPostId) as { author_id: string } | undefined;
        if (tweet) {
          peerId = tweet.author_id;
          isAnonAuthor = tweet.author_id === currentUid;
        }
      } else if (peerId !== 'anon' && !/^\d{8}$/.test(peerId)) {
        const resolvedPeer = findUserByAccountOrUid(peerId);
        if (resolvedPeer) {
          peerId = resolvedPeer.uid;
        }
      }
      conversationId = getCanonicalConversationId(
        currentUid,
        peerId,
        Boolean(anonPostId),
        anonPostId
      );
    }
  }

  if (conversationId) {
    const conv = db
      .prepare('SELECT is_anonymous_chat, anon_post_id FROM conversations WHERE id = ?')
      .get(conversationId) as { is_anonymous_chat?: number; anon_post_id?: string } | undefined;
    const effAnonPostId = conv?.anon_post_id || anonPostId;
    if (conv?.is_anonymous_chat === 1 || effAnonPostId) {
      isAnonChat = true;
      if (effAnonPostId) {
        const tweet = db
          .prepare('SELECT author_id FROM tweets WHERE id = ?')
          .get(effAnonPostId) as { author_id: string } | undefined;
        isAnonAuthor = tweet?.author_id === currentUid;
      }
    }
  }

  return {
    conversationId: conversationId || null,
    isAnonAuthor,
    isAnonChat
  };
}

function maskTypingUsersForAnonConv(
  db: ReturnType<typeof getDb>,
  conversationId: string,
  viewerUid: string,
  rawTypingUsers: Array<{ uid: string; nickname: string }>,
  explicitAnonPostId?: string
): Array<{ uid: string; nickname: string }> {
  if (!conversationId || rawTypingUsers.length === 0) return rawTypingUsers;

  const conv = db
    .prepare(
      'SELECT is_group, is_anonymous_chat, anon_post_id FROM conversations WHERE id = ? LIMIT 1'
    )
    .get(conversationId) as
    | { is_group?: number; is_anonymous_chat?: number; anon_post_id?: string | null }
    | undefined;

  if (conv?.is_group === 1) return rawTypingUsers;

  let effAnonPostId = conv?.anon_post_id || explicitAnonPostId || '';
  if (!effAnonPostId && conversationId.startsWith('conv_anon_')) {
    const m = /^conv_anon_(.+)_([^_]+)$/.exec(conversationId);
    if (m) effAnonPostId = m[1];
  }

  const isAnonConv = Boolean(
    conv?.is_anonymous_chat === 1 || effAnonPostId || conversationId.startsWith('conv_anon_')
  );
  if (!isAnonConv) return rawTypingUsers;

  let anonAuthorUid = '';
  if (effAnonPostId) {
    const tweet = db
      .prepare('SELECT author_id FROM tweets WHERE id = ? LIMIT 1')
      .get(effAnonPostId) as { author_id: string } | undefined;
    if (tweet?.author_id) {
      anonAuthorUid = tweet.author_id;
    }
  }

  if (anonAuthorUid && anonAuthorUid === viewerUid) {
    return rawTypingUsers;
  }

  return rawTypingUsers.map((entry) => {
    if (!anonAuthorUid || entry.uid === anonAuthorUid || entry.uid !== viewerUid) {
      return { uid: 'anonymous', nickname: '匿名同学' };
    }
    return entry;
  });
}

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = getAuthenticatedUser(req, {
    skipActivityTouch: req.method === 'GET',
    res
  });
  if (!session || !session.uid) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  if (req.method === 'POST') {
    const {
      conversationId: rawConvId,
      recipientId,
      anonPostId,
      isTyping,
      isViewing
    } = req.body || {};

    const yhfHidden = isYhfBotHidden();
    if (
      yhfHidden &&
      ((recipientId && isYhfIdentifier(String(recipientId))) ||
        (typeof rawConvId === 'string' &&
          !rawConvId.startsWith('conv_group_') &&
          rawConvId.includes(YHF_BOT_UID)))
    ) {
      return res.status(404).json({ success: false, error: '会话不存在' });
    }

    const { conversationId, isAnonChat, isAnonAuthor } = resolveConvId(
      session.uid,
      rawConvId,
      recipientId,
      anonPostId
    );

    if (!conversationId) {
      return res.status(200).json({ success: true });
    }

    if (
      !canAccessConversationForTyping(conversationId, session.uid, {
        allowUncreatedCanonicalDirect: true
      })
    ) {
      return res.status(403).json({
        success: false,
        error: '无权操作该会话的输入状态',
        code: 'FORBIDDEN'
      });
    }

    if (typeof isViewing === 'boolean') {
      setConversationActiveViewer(conversationId, session.uid, isViewing);
    }

    const db = getDb();
    let nickname = '同学';
    if (isAnonChat && isAnonAuthor) {
      nickname = '匿名同学';
    } else {
      const u = db
        .prepare('SELECT nickname, account FROM users WHERE uid = ?')
        .get(session.uid) as { nickname?: string; account?: string } | undefined;
      nickname = u?.nickname || u?.account || '同学';
    }

    setConversationTyping(conversationId, session.uid, nickname, Boolean(isTyping));
    const rawTypingUsers = getConversationTypingUsers(conversationId, session.uid);
    const filteredTyping = yhfHidden
      ? rawTypingUsers.filter((t) => t.uid !== YHF_BOT_UID)
      : rawTypingUsers;
    const typingUsers = maskTypingUsersForAnonConv(
      db,
      conversationId,
      session.uid,
      filteredTyping,
      anonPostId ? String(anonPostId) : undefined
    );

    return res.status(200).json({
      success: true,
      conversationId,
      typingUsers
    });
  }

  if (req.method === 'GET') {
    const yhfHidden = isYhfBotHidden();
    const rawConvId = req.query.conversationId as string | undefined;
    const recipientId = req.query.recipientId as string | undefined;
    const anonPostId = req.query.anonPostId as string | undefined;
    const convIdsParam = req.query.conversationIds as string | undefined;

    if (
      yhfHidden &&
      ((recipientId && isYhfIdentifier(recipientId)) ||
        (rawConvId && !rawConvId.startsWith('conv_group_') && rawConvId.includes(YHF_BOT_UID)))
    ) {
      return res.status(200).json({ success: true, typingUsers: [] });
    }

    if (convIdsParam) {
      const ids = convIdsParam
        .split(',')
        .map((s) => s.trim())
        .filter((s) => Boolean(s) && (!yhfHidden || s.startsWith('conv_group_') || !s.includes(YHF_BOT_UID)))
        .slice(0, 50);
      for (const cid of ids) {
        if (
          !canAccessConversationForTyping(cid, session.uid, {
            allowUncreatedCanonicalDirect: false
          })
        ) {
          return res.status(403).json({
            success: false,
            error: '无权查看该会话的输入状态',
            code: 'FORBIDDEN'
          });
        }
      }
      const db = getDb();
      const typingByConv: Record<string, Array<{ uid: string; nickname: string }>> = {};
      for (const cid of ids) {
        const rawList = getConversationTypingUsers(cid, session.uid);
        const filtered = yhfHidden ? rawList.filter((t) => t.uid !== YHF_BOT_UID) : rawList;
        const list = maskTypingUsersForAnonConv(db, cid, session.uid, filtered);
        if (list.length > 0) {
          typingByConv[cid] = list;
        }
      }
      return res.status(200).json({ success: true, typingByConv });
    }

    const { conversationId } = resolveConvId(
      session.uid,
      rawConvId,
      recipientId,
      anonPostId
    );

    if (!conversationId) {
      return res.status(200).json({ success: true, typingUsers: [] });
    }

    if (
      !canAccessConversationForTyping(conversationId, session.uid, {
        allowUncreatedCanonicalDirect: true
      })
    ) {
      return res.status(403).json({
        success: false,
        error: '无权查看该会话的输入状态',
        code: 'FORBIDDEN'
      });
    }

    if (req.headers['x-chat-visible'] === '1') {
      setConversationActiveViewer(conversationId, session.uid, true);
    }

    const db = getDb();
    const rawTypingUsers = getConversationTypingUsers(conversationId, session.uid);
    const filteredTyping = yhfHidden
      ? rawTypingUsers.filter((t) => t.uid !== YHF_BOT_UID)
      : rawTypingUsers;
    const typingUsers = maskTypingUsersForAnonConv(
      db,
      conversationId,
      session.uid,
      filteredTyping,
      anonPostId
    );
    return res.status(200).json({
      success: true,
      conversationId,
      typingUsers
    });
  }

  return res.status(405).json({ success: false });
}
