// src/lib/server/dao/messageDao.ts
import crypto from 'crypto';
import { getDb, runTransaction } from '../db';
import { resolveUserVerification } from '../auth';
import { normalizeSpkiBase64 } from '../e2eeAutoVault';
import {
  YHF_BOT_UID,
  isYhfBotHidden,
  doesTextContainYhfTrace,
  isTweetIdHiddenForYhf
} from '../yhfFilter';
import type { ConversationEntity, DirectMessageEntity } from '../types/db';

export class GroupKeyRotatedError extends Error {
  public readonly code = 'GROUP_KEY_ROTATED';
  public readonly status = 409;
  constructor(message = '群聊密钥已更新，请同步最新密钥后重发') {
    super(message);
    this.name = 'GroupKeyRotatedError';
  }
}

export class GroupPermissionError extends Error {
  public readonly code = 'FORBIDDEN';
  public readonly status = 403;
  constructor(message = '权限不足') {
    super(message);
    this.name = 'GroupPermissionError';
  }
}

export class AnonymousChatUnsupportedError extends Error {
  public readonly code = 'ANON_CHAT_UNSUPPORTED';
  public readonly status = 400;
  constructor(message = '匿名树洞暂不支持加密私聊以保护发帖人隐私') {
    super(message);
    this.name = 'AnonymousChatUnsupportedError';
  }
}

export class RecipientNotFoundError extends Error {
  public readonly code = 'RECIPIENT_NOT_FOUND';
  public readonly status = 404;
  constructor(message = '收件人不存在或已注销') {
    super(message);
    this.name = 'RecipientNotFoundError';
  }
}

export interface SaveEncryptedMessageInput {
  conversationId?: string;
  senderId: string;
  recipientId: string;
  senderPublicKey: string;
  recipientPublicKey: string;
  ciphertext: string;       // AES-256-GCM 密文 (Base64)
  iv: string;               // 12 字节初始向量 (Base64)
  isAnonymousChat?: boolean;
  anonPostId?: string;
}

const PROHIBITED_PLAINTEXT_KEYS = [
  'text', 'content', 'plaintext', 'message', 'body', 'raw',
  'msg', 'data', 'payload', 'cleantext', 'decrypted', 'secret', 'cleartext'
];

function scanForbiddenKeys(obj: unknown, currentPath = ''): void {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => scanForbiddenKeys(item, `${currentPath}[${idx}].`));
    return;
  }
  for (const [key, value] of Object.entries(obj)) {
    const normalizedKey = key.trim().toLowerCase();
    if (PROHIBITED_PLAINTEXT_KEYS.includes(normalizedKey)) {
      throw new Error(`[Security Violation] Zero Plaintext Guard: Prohibited field '${currentPath}${key}' found in persistence payload!`);
    }
    if (typeof value === 'object' && value !== null) {
      scanForbiddenKeys(value, `${currentPath}${key}.`);
    }
  }
}

/**
 * 零明文断言检查：防止任何上层代码误将明文传入存储层
 */
export function assertZeroPlaintext(payload: Record<string, unknown>): void {
  scanForbiddenKeys(payload);

  // 校验 ciphertext 与 iv 必须为非空有效字符串
  if (typeof payload.ciphertext !== 'string' || payload.ciphertext.trim().length === 0) {
    throw new Error('[Security Violation] Invalid ciphertext payload');
  }
  if (typeof payload.iv !== 'string' || payload.iv.trim().length === 0) {
    throw new Error('[Security Violation] Invalid IV payload');
  }
  try {
    const ivBuf = Buffer.from(payload.iv, 'base64');
    if (ivBuf.length !== 12) {
      throw new Error(`[Security Violation] Standard GCM IV length must be exactly 12 bytes, got ${ivBuf.length}`);
    }
  } catch (err: any) {
    throw new Error(`[Security Violation] IV validation error: ${err.message}`);
  }
}

/**
 * 生成规范化会话 ID
 */
export function getCanonicalConversationId(userA: string, userB: string, isAnon = false, anonPostId?: string): string {
  if (isAnon && anonPostId) {
    const db = getDb();
    const tweet = db.prepare('SELECT author_id FROM tweets WHERE id = ?').get(anonPostId) as { author_id: string } | undefined;
    const authorId = tweet?.author_id;
    let readerUid = userA;
    if (authorId) {
      readerUid = (userA === authorId) ? userB : userA;
    } else {
      readerUid = (userA !== 'anon' && userA) ? userA : userB;
    }
    if (readerUid === 'anon') {
      readerUid = userA !== 'anon' ? userA : userB;
    }
    return `conv_anon_${anonPostId}_${readerUid}`;
  }
  return userA < userB ? `conv_${userA}_${userB}` : `conv_${userB}_${userA}`;
}

/**
 * 获取或创建会话
 */
export function getOrCreateConversation(
  user1Id: string,
  user2Id: string,
  options?: { isAnonymous?: boolean; anonPostId?: string }
): ConversationEntity {
  const convId = getCanonicalConversationId(user1Id, user2Id, options?.isAnonymous, options?.anonPostId);
  const now = Date.now();

  return runTransaction((dbInstance) => {
    const isAnonTarget = Boolean(options?.isAnonymous || convId.startsWith('conv_anon_'));
    if (isAnonTarget) {
      const tweet = options?.anonPostId
        ? (dbInstance
            .prepare(
              'SELECT t.author_id, t.anon_e2ee_public_key, u.public_key AS real_public_key FROM tweets t LEFT JOIN users u ON t.author_id = u.uid WHERE t.id = ? LIMIT 1'
            )
            .get(options.anonPostId) as
            | {
                author_id: string;
                anon_e2ee_public_key: string | null;
                real_public_key: string | null;
              }
            | undefined)
        : undefined;
      const snapAnonPub = normalizeSpkiBase64(tweet?.anon_e2ee_public_key || '');
      const realAuthorPub = normalizeSpkiBase64(tweet?.real_public_key || '');
      if (!snapAnonPub || snapAnonPub === realAuthorPub) {
        throw new AnonymousChatUnsupportedError('匿名树洞暂不支持加密私聊以保护发帖人隐私');
      }
    }

    const existing = dbInstance.prepare('SELECT * FROM conversations WHERE id = ? LIMIT 1').get(convId);
    if (existing) {
      return existing as ConversationEntity;
    }

    let u1 = user1Id;
    let u2 = user2Id;
    if (options?.isAnonymous && options?.anonPostId) {
      const tweet = dbInstance.prepare('SELECT author_id FROM tweets WHERE id = ?').get(options.anonPostId) as { author_id: string } | undefined;
      const authorId = tweet?.author_id;
      if (authorId) {
        // user1_id 记录读者 UID，user2_id 记录作者真实 UID (供作者侧聚合查找)
        u1 = (user1Id === authorId) ? user2Id : user1Id;
        u2 = authorId;
      }
    } else {
      [u1, u2] = user1Id < user2Id ? [user1Id, user2Id] : [user2Id, user1Id];
    }

    const existingUsers = dbInstance
      .prepare('SELECT uid FROM users WHERE uid IN (?, ?)')
      .all(u1, u2) as Array<{ uid: string }>;
    const existingUidSet = new Set(existingUsers.map((r) => r.uid));
    if (!existingUidSet.has(u1) || !existingUidSet.has(u2)) {
      throw new RecipientNotFoundError('收件人不存在或已注销');
    }

    dbInstance.prepare(`
      INSERT OR IGNORE INTO conversations (id, user1_id, user2_id, is_anonymous_chat, anon_post_id, last_message_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(convId, u1, u2, options?.isAnonymous ? 1 : 0, options?.anonPostId || null, now, now);

    let created = dbInstance
      .prepare('SELECT * FROM conversations WHERE id = ? LIMIT 1')
      .get(convId) as ConversationEntity | undefined;

    if (!created && !isAnonTarget) {
      created = dbInstance
        .prepare(
          'SELECT * FROM conversations WHERE user1_id = ? AND user2_id = ? AND is_group = 0 AND is_anonymous_chat = 0 LIMIT 1'
        )
        .get(u1, u2) as ConversationEntity | undefined;
    }

    if (!created) {
      throw new RecipientNotFoundError('收件人不存在或已注销');
    }

    return created;
  });
}

export type SavedEncryptedMessageResult = DirectMessageEntity & {
  _idempotentReplay?: boolean;
};

/**
 * 保存端到端加密消息（零明文断言存储，支持 1v1 与群聊，支持弱网重传按 (conversation_id, sender_id, iv, ciphertext) 幂等去重）
 */
export function saveEncryptedMessage(input: SaveEncryptedMessageInput): SavedEncryptedMessageResult {
  // 触发运行时严格零明文断言
  assertZeroPlaintext(input as unknown as Record<string, unknown>);

  const now = Date.now();
  const messageId = `msg_${now}_${crypto.randomBytes(4).toString('hex')}`;

  return runTransaction((db) => {
    const isGroupTarget = Boolean(
      input.conversationId?.startsWith('conv_group_') ||
        input.recipientId?.startsWith('conv_group_')
    );

    let conv: ConversationEntity;
    let senderPub = input.senderPublicKey.startsWith('GROUP_KEY:')
      ? input.senderPublicKey
      : normalizeSpkiBase64(input.senderPublicKey) || input.senderPublicKey;
    let recipientPub = input.recipientPublicKey.startsWith('GROUP_KEY:')
      ? input.recipientPublicKey
      : normalizeSpkiBase64(input.recipientPublicKey) || input.recipientPublicKey;
    let effectiveRecipientId = input.recipientId;

    if (isGroupTarget) {
      const groupId = input.conversationId?.startsWith('conv_group_')
        ? input.conversationId
        : input.recipientId;
      const existingGroup = db
        .prepare('SELECT * FROM conversations WHERE id = ? AND is_group = 1 LIMIT 1')
        .get(groupId) as ConversationEntity | undefined;
      if (!existingGroup) {
        throw new Error('群组不存在或已解散');
      }
      conv = existingGroup;
      effectiveRecipientId = conv.id;
      const groupKeyToken = `GROUP_KEY:${conv.group_key}`;
      senderPub = groupKeyToken;
      recipientPub = groupKeyToken;

      // 校验发送人必须是已正式加入的群成员（未同意邀请者不可直接发言）
      const memberRow = db
        .prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1')
        .get(conv.id, input.senderId) as { role: string } | undefined;
      if (!memberRow) {
        throw new GroupPermissionError('您尚未加入该群聊');
      }
      if (memberRow.role === 'INVITED') {
        throw new GroupPermissionError('请先同意群聊邀请后再发送消息');
      }

      // 校验客户端提交的群聊密钥令牌是否匹配服务端当前有效 group_key，防止轮换竞态期用旧密钥错贴新标签
      const expectedGroupKeyNorm = normalizeSpkiBase64(conv.group_key);
      const submittedRaw = input.senderPublicKey.startsWith('GROUP_KEY:')
        ? input.senderPublicKey
        : input.recipientPublicKey.startsWith('GROUP_KEY:')
          ? input.recipientPublicKey
          : '';
      if (!submittedRaw) {
        throw new GroupKeyRotatedError('群聊密钥令牌无效，请刷新会话后重发');
      }
      const submittedNorm = normalizeSpkiBase64(submittedRaw.slice('GROUP_KEY:'.length));
      if (!expectedGroupKeyNorm || submittedNorm !== expectedGroupKeyNorm) {
        throw new GroupKeyRotatedError('群聊密钥已更新，请同步最新密钥后重发');
      }

      db.prepare('UPDATE conversation_members SET last_read_at = ? WHERE conversation_id = ? AND user_id = ?').run(
        now,
        conv.id,
        input.senderId
      );
    } else {
      // 1. 获取或创建 1v1 会话（若传入了合法的已存在会话 ID，如匿名帖回复场景，优先精确路由至原会话，杜绝误串入实名会话）
      let existingDirectConv: ConversationEntity | undefined;
      if (input.conversationId && !input.conversationId.startsWith('conv_group_')) {
        const candidate = db
          .prepare('SELECT * FROM conversations WHERE id = ? AND is_group = 0 LIMIT 1')
          .get(input.conversationId) as ConversationEntity | undefined;
        if (
          candidate &&
          (candidate.user1_id === input.senderId || candidate.user2_id === input.senderId)
        ) {
          existingDirectConv = candidate;
        }
      }

      if (existingDirectConv) {
        conv = existingDirectConv;
        effectiveRecipientId =
          existingDirectConv.user1_id === input.senderId
            ? existingDirectConv.user2_id
            : existingDirectConv.user1_id;
      } else {
        conv = getOrCreateConversation(input.senderId, input.recipientId, {
          isAnonymous: Boolean(input.isAnonymousChat || input.conversationId?.startsWith('conv_anon_')),
          anonPostId: input.anonPostId
        });
      }

      const isAnonDirect = Boolean(
        conv.is_anonymous_chat === 1 ||
          input.isAnonymousChat ||
          conv.id.startsWith('conv_anon_')
      );
      if (isAnonDirect) {
        const effAnonPostId = conv.anon_post_id || input.anonPostId;
        const anonTweetRow = effAnonPostId
          ? (db
              .prepare(
                'SELECT t.author_id, t.anon_e2ee_public_key, u.public_key AS real_public_key FROM tweets t LEFT JOIN users u ON t.author_id = u.uid WHERE t.id = ? LIMIT 1'
              )
              .get(effAnonPostId) as
              | {
                  author_id: string;
                  anon_e2ee_public_key: string | null;
                  real_public_key: string | null;
                }
              | undefined)
          : undefined;
        const snapAnonPub = normalizeSpkiBase64(anonTweetRow?.anon_e2ee_public_key || '');
        const realAuthorPub = normalizeSpkiBase64(anonTweetRow?.real_public_key || '');
        if (!snapAnonPub || snapAnonPub === realAuthorPub) {
          throw new AnonymousChatUnsupportedError('匿名树洞暂不支持加密私聊以保护发帖人隐私');
        }
      }
      // 发送方主动在该 1v1 会话发出消息时，说明已查看该会话，原子将对端发给自己的未读消息标为已读
      db.prepare(`
        UPDATE direct_messages
        SET status = 'READ'
        WHERE conversation_id = ? AND sender_id != ? AND status != 'READ'
      `).run(conv.id, input.senderId);
    }

    // 1.5 弱网自动重传幂等去重：同会话、同发送方、同 96-bit AES-GCM IV 与同密文视为网络响应丢失后的重发，直接返回原记录不重复落库
    const existingDuplicate = db
      .prepare(`
        SELECT dm.*, u.nickname as sender_nickname, u.avatar_url as sender_avatar, u.account as sender_account
        FROM direct_messages dm
        LEFT JOIN users u ON dm.sender_id = u.uid
        WHERE dm.conversation_id = ? AND dm.sender_id = ? AND dm.iv = ? AND dm.ciphertext = ?
        LIMIT 1
      `)
      .get(conv.id, input.senderId, input.iv, input.ciphertext) as any;

    if (existingDuplicate) {
      return {
        ...existingDuplicate,
        conversationId: existingDuplicate.conversation_id,
        senderId: existingDuplicate.sender_id,
        recipientId: existingDuplicate.recipient_id,
        senderPublicKey: existingDuplicate.sender_public_key,
        recipientPublicKey: existingDuplicate.recipient_public_key,
        createdAt: existingDuplicate.created_at,
        senderNickname: existingDuplicate.sender_nickname || '同学',
        senderAvatar: existingDuplicate.sender_avatar || '/assets/avatars/default.png',
        senderAccount: existingDuplicate.sender_account || existingDuplicate.sender_id,
        _idempotentReplay: true
      };
    }

    // 2. 插入密文记录
    db.prepare(`
      INSERT INTO direct_messages (
        id, conversation_id, sender_id, recipient_id,
        sender_public_key, recipient_public_key, ciphertext, iv, status, created_at
      ) VALUES (
        @id, @conversation_id, @sender_id, @recipient_id,
        @sender_public_key, @recipient_public_key, @ciphertext, @iv, 'SENT', @created_at
      )
    `).run({
      id: messageId,
      conversation_id: conv.id,
      sender_id: input.senderId,
      recipient_id: effectiveRecipientId,
      sender_public_key: senderPub,
      recipient_public_key: recipientPub,
      ciphertext: input.ciphertext,
      iv: input.iv,
      created_at: now
    });

    // 3. 更新会话最后活跃时间
    db.prepare('UPDATE conversations SET last_message_at = ? WHERE id = ?').run(now, conv.id);

    const row = db
      .prepare(`
        SELECT dm.*, u.nickname as sender_nickname, u.avatar_url as sender_avatar, u.account as sender_account
        FROM direct_messages dm
        LEFT JOIN users u ON dm.sender_id = u.uid
        WHERE dm.id = ?
      `)
      .get(messageId) as any;

    return {
      ...row,
      conversationId: row.conversation_id,
      senderId: row.sender_id,
      recipientId: row.recipient_id,
      senderPublicKey: row.sender_public_key,
      recipientPublicKey: row.recipient_public_key,
      createdAt: row.created_at,
      senderNickname: row.sender_nickname || '同学',
      senderAvatar: row.sender_avatar || '/assets/avatars/default.png',
      senderAccount: row.sender_account || row.sender_id
    };
  });
}

export function getUserChatClearedAt(userId?: string): number {
  if (!userId) return 0;
  try {
    const db = getDb();
    const row = db
      .prepare('SELECT COALESCE(e2ee_chat_cleared_at, 0) AS cleared_at FROM users WHERE uid = ? LIMIT 1')
      .get(userId) as { cleared_at: number } | undefined;
    return row?.cleared_at || 0;
  } catch {
    return 0;
  }
}

/**
 * 获取会话中的加密消息序列（时间正序，附带发送者昵称与头像供群聊展示，自动过滤忘记 PIN 重置前的历史记录）
 */
export function getConversationMessages(
  conversationId: string,
  options?: { limit?: number; beforeTimestamp?: number; viewerUid?: string }
): DirectMessageEntity[] {
  const db = getDb();
  const limit = Math.min(options?.limit || 50, 100);
  const clearedAt = getUserChatClearedAt(options?.viewerUid);
  const params: Record<string, unknown> = { conversationId, limit };
  const filters: string[] = [];

  if (options?.beforeTimestamp) {
    filters.push('AND dm.created_at < @beforeTimestamp');
    params.beforeTimestamp = options.beforeTimestamp;
  }
  if (clearedAt > 0) {
    filters.push('AND dm.created_at > @clearedAt');
    params.clearedAt = clearedAt;
  }
  if (isYhfBotHidden()) {
    filters.push(`AND dm.sender_id != '${YHF_BOT_UID}' AND dm.recipient_id != '${YHF_BOT_UID}'`);
  }

  const sql = `
    SELECT dm.*, u.nickname as sender_nickname, u.avatar_url as sender_avatar, u.account as sender_account
    FROM direct_messages dm
    LEFT JOIN users u ON dm.sender_id = u.uid
    WHERE dm.conversation_id = @conversationId ${filters.join(' ')}
    ORDER BY dm.created_at DESC, dm.rowid DESC
    LIMIT @limit
  `;

  const rows = (db.prepare(sql).all(params) as any[]).reverse();
  return rows.map((r) => ({
    ...r,
    conversationId: r.conversation_id,
    senderId: r.sender_id,
    recipientId: r.recipient_id,
    senderPublicKey: r.sender_public_key,
    recipientPublicKey: r.recipient_public_key,
    createdAt: r.created_at,
    senderNickname: r.sender_nickname || '同学',
    senderAvatar: r.sender_avatar || '/assets/avatars/default.png',
    senderAccount: r.sender_account || r.sender_id
  }));
}

/**
 * 计算 SPKI 公钥的 SHA-256 规范指纹 (FP: XX:XX:...)
 */
export function computeFingerprint(spkiBase64: string): string {
  try {
    const cleaned = normalizeSpkiBase64(spkiBase64) || spkiBase64;
    const buf = Buffer.from(cleaned, 'base64');
    const hash = crypto.createHash('sha256').update(buf).digest();
    const hex = hash.slice(0, 16).toString('hex').toUpperCase();
    const pairs = hex.match(/.{2}/g);
    return pairs ? `FP: ${pairs.join(':')}` : `FP: ${hex}`;
  } catch {
    return '';
  }
}

export interface GroupMemberDTO {
  uid: string;
  account: string;
  nickname: string;
  avatar: string;
  role: string;
  joinedAt: number;
}

export interface UserConversationDetail {
  id: string;
  conversationId?: string;
  conversation_id?: string;
  isAnonymousChat: boolean;
  anonPostId?: string | null;
  isGroup?: boolean;
  myRole?: string;
  groupName?: string | null;
  groupDescription?: string | null;
  groupOwnerId?: string | null;
  memberCount?: number;
  members?: GroupMemberDTO[];
  peer: {
    uid: string;
    account: string;
    nickname: string;
    nameZh: string;
    avatar: string;
    bio?: string;
    joinedAt?: number;
    verified?: boolean;
    verifiedType?: 'blue' | 'black' | 'gold' | null;
    isAnonymous: boolean;
    anonPostId?: string | null;
    isGroup?: boolean;
    myRole?: string;
    memberCount?: number;
    groupOwnerId?: string | null;
    groupDescription?: string;
    members?: GroupMemberDTO[];
    publicKey: string;
    publicKeyFingerprint: string;
  };
  lastMessage?: DirectMessageEntity | null;
  lastMessageAt: number;
  unreadCount: number;
  createdAt: number;
}

/**
 * 获取指定群组的所有成员详情（含已加入成员与待同意受邀成员）
 */
export function getGroupMembers(conversationId: string): GroupMemberDTO[] {
  const db = getDb();
  const yhfClause = isYhfBotHidden() ? `AND cm.user_id != '${YHF_BOT_UID}'` : '';
  const rows = db
    .prepare(`
      SELECT cm.user_id, cm.role, cm.joined_at, u.account, u.nickname, u.avatar_url
      FROM conversation_members cm
      LEFT JOIN users u ON cm.user_id = u.uid
      WHERE cm.conversation_id = ? ${yhfClause}
      ORDER BY CASE WHEN cm.role = 'OWNER' THEN 0 WHEN cm.role = 'MEMBER' THEN 1 ELSE 2 END, cm.joined_at ASC
    `)
    .all(conversationId) as any[];

  return rows.map((r) => ({
    uid: r.user_id,
    account: r.account || r.user_id,
    nickname: r.nickname || r.account || '同学',
    avatar: r.avatar_url || '/assets/avatars/default.png',
    role: r.role || 'MEMBER',
    joinedAt: r.joined_at
  }));
}

/**
 * 列出当前用户的所有活跃会话（包含单聊、已加入群聊及待确认的群聊邀请）并聚合详细资料
 */
export function listUserConversationsWithDetails(userId: string): UserConversationDetail[] {
  const db = getDb();
  const clearedAt = getUserChatClearedAt(userId);
  const convRows = db
    .prepare(`
      SELECT DISTINCT c.* FROM conversations c
      LEFT JOIN conversation_members cm ON c.id = cm.conversation_id
      WHERE (c.is_group = 0 AND (c.user1_id = ? OR c.user2_id = ?))
         OR (c.is_group = 1 AND cm.user_id = ?)
      ORDER BY c.last_message_at DESC
    `)
    .all(userId, userId, userId) as ConversationEntity[];

  const yhfHidden = isYhfBotHidden();
  const yhfMsgFilter = yhfHidden
    ? `AND dm.sender_id != '${YHF_BOT_UID}' AND dm.recipient_id != '${YHF_BOT_UID}'`
    : '';
  const yhfGrpUnreadFilter = yhfHidden ? `AND sender_id != '${YHF_BOT_UID}'` : '';

  const mapped = convRows.map((conv): UserConversationDetail | null => {
    if (yhfHidden) {
      if (conv.is_group !== 1 && (conv.user1_id === YHF_BOT_UID || conv.user2_id === YHF_BOT_UID)) {
        return null;
      }
      if (conv.is_anonymous_chat === 1 && conv.anon_post_id && isTweetIdHiddenForYhf(conv.anon_post_id, db)) {
        return null;
      }
    }

    // 1. 获取最新一条消息（仅读取晚于忘记 PIN 重置时间戳的消息）
    const lastMsgRow = db
      .prepare(`
        SELECT dm.*, u.nickname as sender_nickname, u.avatar_url as sender_avatar
        FROM direct_messages dm
        LEFT JOIN users u ON dm.sender_id = u.uid
        WHERE dm.conversation_id = ? AND dm.created_at > ? ${yhfMsgFilter}
        ORDER BY dm.created_at DESC
        LIMIT 1
      `)
      .get(conv.id, clearedAt) as any | undefined;

    // 若用户曾因忘记 PIN 码执行重置，且该会话在重置后没有任何新消息或新创建活动，则原聊天记录整体消失
    if (clearedAt > 0 && !lastMsgRow && conv.last_message_at <= clearedAt) {
      return null;
    }

    let lastMessage: DirectMessageEntity | null = null;
    if (lastMsgRow) {
      lastMessage = {
        ...lastMsgRow,
        conversationId: lastMsgRow.conversation_id,
        senderId: lastMsgRow.sender_id,
        recipientId: lastMsgRow.recipient_id,
        senderPublicKey: lastMsgRow.sender_public_key,
        recipientPublicKey: lastMsgRow.recipient_public_key,
        createdAt: lastMsgRow.created_at,
        senderNickname: lastMsgRow.sender_nickname || '同学',
        senderAvatar: lastMsgRow.sender_avatar || '/assets/avatars/default.png'
      };
    }

    // 2. 群组会话分支
    if (conv.is_group === 1) {
      const members = getGroupMembers(conv.id);
      const activeMembers = members.filter((m) => m.role !== 'INVITED');
      if (
        yhfHidden &&
        (doesTextContainYhfTrace(conv.group_name) ||
          doesTextContainYhfTrace(conv.group_description) ||
          (conv.group_owner_id === YHF_BOT_UID && activeMembers.length === 0))
      ) {
        return null;
      }
      const activeMemberCount = activeMembers.length || 1;
      const effectiveOwnerId =
        yhfHidden && conv.group_owner_id === YHF_BOT_UID
          ? activeMembers[0]?.uid || null
          : conv.group_owner_id;
      const myMemberRow = db
        .prepare(
          'SELECT role, last_read_at FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1'
        )
        .get(conv.id, userId) as { role: string; last_read_at?: number } | undefined;
      if (!myMemberRow) {
        return null;
      }
      const myRole = myMemberRow.role || 'MEMBER';
      const isInvited = myRole === 'INVITED';
      const lastReadAt = Math.max(myMemberRow.last_read_at || 0, clearedAt);

      let groupUnreadCount = 0;
      if (isInvited) {
        groupUnreadCount = 1;
      } else {
        const unreadGrpRow = db
          .prepare(`
            SELECT COUNT(*) as cnt FROM direct_messages
            WHERE conversation_id = ? AND sender_id != ? AND created_at > ? ${yhfGrpUnreadFilter}
          `)
          .get(conv.id, userId, lastReadAt) as { cnt: number } | undefined;
        groupUnreadCount = unreadGrpRow?.cnt || 0;
      }

      const groupName = conv.group_name || '校园群聊';
      const groupDesc = conv.group_description || '';
      const groupKeyToken = isInvited ? '' : `GROUP_KEY:${conv.group_key}`;

      const peer: UserConversationDetail['peer'] = {
        uid: conv.id,
        account: `group_${conv.id.slice(-6)}`,
        nickname: groupName,
        nameZh: groupName,
        avatar: conv.group_avatar || '/assets/avatars/default.png',
        joinedAt: conv.created_at,
        isAnonymous: false,
        isGroup: true,
        myRole,
        memberCount: activeMemberCount,
        groupOwnerId: effectiveOwnerId,
        groupDescription: groupDesc,
        members,
        publicKey: groupKeyToken,
        publicKeyFingerprint: isInvited ? '' : `群组加密 · ${activeMemberCount} 人`
      };

      return {
        id: conv.id,
        conversationId: conv.id,
        conversation_id: conv.id,
        isAnonymousChat: false,
        anonPostId: null,
        isGroup: true,
        myRole,
        groupName,
        groupDescription: groupDesc,
        groupOwnerId: effectiveOwnerId,
        memberCount: activeMemberCount,
        members,
        peer,
        lastMessage: isInvited ? null : lastMessage,
        lastMessageAt: conv.last_message_at,
        unreadCount: groupUnreadCount,
        createdAt: conv.created_at
      };
    }

    // 3. 统计 1v1 未读消息数
    const unreadRow = db
      .prepare(`
        SELECT COUNT(*) as cnt FROM direct_messages
        WHERE conversation_id = ? AND recipient_id = ? AND status != 'READ' AND created_at > ?
      `)
      .get(conv.id, userId, clearedAt) as { cnt: number } | undefined;
    const unreadCount = unreadRow?.cnt || 0;

    // 4. 确定 1v1 对端用户身份与脱敏规则
    const isAnon = conv.is_anonymous_chat === 1 && Boolean(conv.anon_post_id);
    let peer: UserConversationDetail['peer'];

    if (isAnon && conv.anon_post_id) {
      const tweetRow = db
        .prepare(
          'SELECT t.author_id, t.anon_e2ee_public_key, u.public_key AS author_live_public_key, u.public_key_fingerprint AS author_live_fp FROM tweets t LEFT JOIN users u ON t.author_id = u.uid WHERE t.id = ?'
        )
        .get(conv.anon_post_id) as {
        author_id: string;
        anon_e2ee_public_key: string | null;
        author_live_public_key: string | null;
        author_live_fp: string | null;
      } | undefined;

      const isCurrentAuthor = Boolean(tweetRow && tweetRow.author_id === userId);

      if (!isCurrentAuthor) {
        const liveAuthorPub = normalizeSpkiBase64(tweetRow?.author_live_public_key);
        const rawSnapAnonPub = normalizeSpkiBase64(tweetRow?.anon_e2ee_public_key);
        // 严禁回退读取真实 users.public_key，仅当存在独立匿名临时公钥时才下发
        const pubKey =
          rawSnapAnonPub && rawSnapAnonPub !== liveAuthorPub ? rawSnapAnonPub : '';
        const fp = pubKey ? computeFingerprint(pubKey) : '';
        peer = {
          uid: 'anon',
          account: 'anonymous',
          nickname: '匿名同学',
          nameZh: '匿名同学',
          avatar: '/assets/avatars/anonymous.png',
          isAnonymous: true,
          anonPostId: conv.anon_post_id,
          publicKey: pubKey,
          publicKeyFingerprint: fp
        };

        if (lastMessage) {
          const isSender =
            lastMessage.senderId === userId || (lastMessage as any).sender_id === userId;
          lastMessage.senderId = isSender ? userId : 'anon';
          (lastMessage as any).sender_id = isSender ? userId : 'anon';
          lastMessage.recipientId = isSender ? 'anon' : userId;
          (lastMessage as any).recipient_id = isSender ? 'anon' : userId;
          lastMessage.conversationId = conv.id;
          (lastMessage as any).conversation_id = conv.id;
          if (liveAuthorPub) {
            if (normalizeSpkiBase64(lastMessage.senderPublicKey) === liveAuthorPub) {
              lastMessage.senderPublicKey = pubKey;
              (lastMessage as any).sender_public_key = pubKey;
            }
            if (normalizeSpkiBase64(lastMessage.recipientPublicKey) === liveAuthorPub) {
              lastMessage.recipientPublicKey = pubKey;
              (lastMessage as any).recipient_public_key = pubKey;
            }
          }
          if (!isSender) {
            (lastMessage as any).senderNickname = '匿名同学';
            (lastMessage as any).sender_nickname = '匿名同学';
            (lastMessage as any).senderAvatar = '/assets/avatars/anonymous.png';
            (lastMessage as any).sender_avatar = '/assets/avatars/anonymous.png';
            (lastMessage as any).senderAccount = 'anonymous';
            (lastMessage as any).sender_account = 'anonymous';
          }
        }
      } else {
        const peerUid = conv.user1_id === userId ? conv.user2_id : conv.user1_id;
        const userRow = db
          .prepare(
            'SELECT uid, account, nickname, avatar_url, bio, created_at, verified, verified_type, is_admin, public_key, public_key_fingerprint FROM users WHERE uid = ?'
          )
          .get(peerUid) as any;
        const ver = resolveUserVerification(userRow);
        peer = {
          uid: peerUid,
          account: userRow?.account || peerUid,
          nickname: userRow?.nickname || '同学',
          nameZh: userRow?.nickname || '同学',
          avatar: userRow?.avatar_url || '/assets/avatars/default.png',
          bio: userRow?.bio || '',
          joinedAt: userRow?.created_at || conv.created_at,
          verified: ver.verified,
          verifiedType: ver.verifiedType,
          isAnonymous: false,
          anonPostId: conv.anon_post_id,
          publicKey: normalizeSpkiBase64(userRow?.public_key) || userRow?.public_key || '',
          publicKeyFingerprint: userRow?.public_key_fingerprint || ''
        };
      }
    } else {
      const peerUid = conv.user1_id === userId ? conv.user2_id : conv.user1_id;
      const userRow = db
        .prepare(
          'SELECT uid, account, nickname, avatar_url, bio, created_at, verified, verified_type, is_admin, public_key, public_key_fingerprint FROM users WHERE uid = ?'
        )
        .get(peerUid) as any;
      const ver = resolveUserVerification(userRow);
      peer = {
        uid: peerUid,
        account: userRow?.account || peerUid,
        nickname: userRow?.nickname || '同学',
        nameZh: userRow?.nickname || '同学',
        avatar: userRow?.avatar_url || '/assets/avatars/default.png',
        bio: userRow?.bio || '',
        joinedAt: userRow?.created_at || conv.created_at,
        verified: ver.verified,
        verifiedType: ver.verifiedType,
        isAnonymous: false,
        publicKey: normalizeSpkiBase64(userRow?.public_key) || userRow?.public_key || '',
        publicKeyFingerprint: userRow?.public_key_fingerprint || ''
      };
    }

    return {
      id: conv.id,
      conversationId: conv.id,
      conversation_id: conv.id,
      isAnonymousChat: Boolean(conv.is_anonymous_chat),
      anonPostId: conv.anon_post_id,
      isGroup: false,
      peer,
      lastMessage,
      lastMessageAt: conv.last_message_at,
      unreadCount,
      createdAt: conv.created_at
    };
  });

  return mapped.filter((c): c is UserConversationDetail => c !== null);
}

/**
 * 创建新群组会话（受邀成员状态为 INVITED，必须经过本人同意后才正式成为 MEMBER）
 */
export function createGroupConversation(
  ownerUid: string,
  groupName: string,
  memberUids: string[],
  groupDescription = ''
): UserConversationDetail {
  const now = Date.now();
  const convId = `conv_group_${now}_${crypto.randomBytes(4).toString('hex')}`;
  const groupKey = crypto.randomBytes(32).toString('base64');
  const cleanName = groupName.trim() || '校园群聊';
  const cleanDesc = groupDescription.trim();

  runTransaction((db) => {
    db.prepare(`
      INSERT INTO conversations (
        id, user1_id, user2_id, is_anonymous_chat, anon_post_id,
        is_group, group_name, group_avatar, group_description, group_owner_id, group_key,
        last_message_at, created_at
      ) VALUES (
        ?, ?, ?, 0, NULL,
        1, ?, '/assets/avatars/default.png', ?, ?, ?,
        ?, ?
      )
    `).run(convId, ownerUid, ownerUid, cleanName, cleanDesc, ownerUid, groupKey, now, now);

    const insertMember = db.prepare(`
      INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    insertMember.run(convId, ownerUid, 'OWNER', now, now);

    const uniqueMembers = Array.from(new Set(memberUids.map((u) => String(u).trim()).filter(Boolean)));
    for (const mUid of uniqueMembers) {
      if (mUid === ownerUid) continue;
      const exists = db.prepare('SELECT uid FROM users WHERE uid = ? LIMIT 1').get(mUid);
      if (exists) {
        // 受邀同学初始状态为 INVITED，需对方同意后才正式入群
        insertMember.run(convId, mUid, 'INVITED', now, now);
      }
    }
  });

  const allConvs = listUserConversationsWithDetails(ownerUid);
  return allConvs.find((c) => c.id === convId)!;
}

/**
 * 邀请成员入群（asInvited=true 时设为 INVITED 待同意；asInvited=false 时直接作为主动加入设为 MEMBER）
 */
export function addMembersToGroup(
  conversationId: string,
  memberUids: string[],
  asInvited = true
): GroupMemberDTO[] {
  const now = Date.now();
  runTransaction((db) => {
    const conv = db
      .prepare('SELECT id FROM conversations WHERE id = ? AND is_group = 1 LIMIT 1')
      .get(conversationId);
    if (!conv) {
      throw new Error('群组不存在');
    }

    for (const rawUid of memberUids) {
      const uid = String(rawUid).trim();
      if (!uid) continue;
      const user = db
        .prepare('SELECT uid FROM users WHERE uid = ? OR account = ? COLLATE NOCASE LIMIT 1')
        .get(uid, uid) as { uid: string } | undefined;
      if (user) {
        if (asInvited) {
          db.prepare(`
            INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_at)
            VALUES (?, ?, 'INVITED', ?, ?)
          `).run(conversationId, user.uid, now, now);
        } else {
          db.prepare(`
            INSERT INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_at)
            VALUES (?, ?, 'MEMBER', ?, ?)
            ON CONFLICT(conversation_id, user_id) DO UPDATE SET
              role = CASE WHEN conversation_members.role = 'OWNER' THEN 'OWNER' ELSE 'MEMBER' END,
              joined_at = excluded.joined_at,
              last_read_at = excluded.last_read_at
          `).run(conversationId, user.uid, now, now);
        }
      }
    }
    db.prepare('UPDATE conversations SET last_message_at = ? WHERE id = ?').run(now, conversationId);
  });

  return getGroupMembers(conversationId);
}

/**
 * 受邀用户同意加入群聊
 */
export function acceptGroupInvite(conversationId: string, userId: string): GroupMemberDTO[] {
  return addMembersToGroup(conversationId, [userId], false);
}

/**
 * 受邀用户拒绝群聊邀请
 */
export function declineGroupInvite(conversationId: string, userId: string): boolean {
  const db = getDb();
  const res = db
    .prepare(
      "DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ? AND role = 'INVITED'"
    )
    .run(conversationId, userId);
  return res.changes > 0;
}

/**
 * 退出群组或移除群成员（若群主退出或群无正式成员则解散群）
 */
export function removeMemberFromGroup(
  conversationId: string,
  operatorUid: string,
  targetUid?: string,
  isAdmin = false
): { deletedGroup: boolean; members: GroupMemberDTO[] } {
  const effectiveTarget = targetUid || operatorUid;
  let deletedGroup = false;

  runTransaction((db) => {
    const conv = db
      .prepare('SELECT * FROM conversations WHERE id = ? AND is_group = 1 LIMIT 1')
      .get(conversationId) as ConversationEntity | undefined;
    if (!conv) return;

    const isOwner = conv.group_owner_id === operatorUid;
    if (effectiveTarget !== operatorUid && !isOwner && !isAdmin) {
      throw new GroupPermissionError('仅群主或管理员可移除群成员');
    }

    const delRes = db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(
      conversationId,
      effectiveTarget
    );

    const remaining = db
      .prepare(
        "SELECT user_id FROM conversation_members WHERE conversation_id = ? AND role != 'INVITED' ORDER BY joined_at ASC"
      )
      .all(conversationId) as { user_id: string }[];

    if (remaining.length === 0) {
      db.prepare('DELETE FROM conversation_members WHERE conversation_id = ?').run(conversationId);
      db.prepare('DELETE FROM direct_messages WHERE conversation_id = ?').run(conversationId);
      db.prepare('DELETE FROM conversations WHERE id = ?').run(conversationId);
      deletedGroup = true;
    } else {
      if (conv.group_owner_id === effectiveTarget) {
        // 顺延群主给最早加入的正式成员
        const nextOwner = remaining[0].user_id;
        db.prepare('UPDATE conversations SET group_owner_id = ? WHERE id = ?').run(nextOwner, conversationId);
        db.prepare("UPDATE conversation_members SET role = 'OWNER' WHERE conversation_id = ? AND user_id = ?").run(
          conversationId,
          nextOwner
        );
      }
      if (delRes.changes > 0) {
        const nextGroupKey = crypto.randomBytes(32).toString('base64');
        db.prepare('UPDATE conversations SET group_key = ? WHERE id = ?').run(nextGroupKey, conversationId);
      }
    }
  });

  return {
    deletedGroup,
    members: deletedGroup ? [] : getGroupMembers(conversationId)
  };
}

/**
 * 解散群组
 */
export function disbandGroup(conversationId: string, operatorUid: string, isAdmin = false): boolean {
  return runTransaction((db) => {
    const conv = db
      .prepare('SELECT * FROM conversations WHERE id = ? AND is_group = 1 LIMIT 1')
      .get(conversationId) as ConversationEntity | undefined;
    if (!conv) return false;
    if (conv.group_owner_id !== operatorUid && !isAdmin) {
      throw new GroupPermissionError('仅群主或管理员可解散该群组');
    }
    db.prepare('DELETE FROM conversation_members WHERE conversation_id = ?').run(conversationId);
    db.prepare('DELETE FROM direct_messages WHERE conversation_id = ?').run(conversationId);
    db.prepare('DELETE FROM conversations WHERE id = ?').run(conversationId);
    return true;
  });
}

/**
 * 列出全站可发现的校园群组（供用户浏览与主动加入）
 */
export function listCampusGroups(currentUid: string): Array<{
  id: string;
  groupName: string;
  groupDescription: string;
  groupOwnerId: string | null;
  memberCount: number;
  isMember: boolean;
  isInvited?: boolean;
  createdAt: number;
}> {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT c.* FROM conversations c
      WHERE c.is_group = 1
      ORDER BY c.last_message_at DESC
      LIMIT 50
    `)
    .all() as ConversationEntity[];

  const yhfHidden = isYhfBotHidden();
  return rows
    .map((conv) => {
      const members = getGroupMembers(conv.id);
      const activeMembers = members.filter((m) => m.role !== 'INVITED');
      if (
        yhfHidden &&
        (doesTextContainYhfTrace(conv.group_name) ||
          doesTextContainYhfTrace(conv.group_description) ||
          (conv.group_owner_id === YHF_BOT_UID && activeMembers.length === 0))
      ) {
        return null;
      }
      const effectiveOwnerId =
        yhfHidden && conv.group_owner_id === YHF_BOT_UID
          ? activeMembers[0]?.uid || null
          : conv.group_owner_id || null;
      const myEntry = members.find((m) => m.uid === currentUid);
      return {
        id: conv.id,
        groupName: conv.group_name || '校园群聊',
        groupDescription: conv.group_description || '',
        groupOwnerId: effectiveOwnerId,
        memberCount: activeMembers.length || 1,
        isMember: Boolean(myEntry && myEntry.role !== 'INVITED'),
        isInvited: Boolean(myEntry && myEntry.role === 'INVITED'),
        createdAt: conv.created_at
      };
    })
    .filter((g): g is NonNullable<typeof g> => g !== null);
}

/**
 * 标记指定会话或单条消息为已读（兼容 1v1 私聊与群聊）
 */
export function markMessagesAsRead(userId: string, targetId: string): number {
  const db = getDb();
  const now = Date.now();
  if (targetId.startsWith('conv_group_')) {
    const res = db
      .prepare(`
        UPDATE conversation_members
        SET last_read_at = ?
        WHERE conversation_id = ? AND user_id = ? AND role != 'INVITED'
      `)
      .run(now, targetId, userId);
    return res.changes;
  }
  if (targetId.startsWith('conv_')) {
    const conv = db
      .prepare('SELECT user1_id, user2_id, is_group FROM conversations WHERE id = ? LIMIT 1')
      .get(targetId) as { user1_id: string; user2_id: string; is_group: number } | undefined;
    if (conv && conv.is_group !== 1 && (conv.user1_id === userId || conv.user2_id === userId)) {
      const result = db.prepare(`
        UPDATE direct_messages
        SET status = 'READ'
        WHERE conversation_id = ? AND sender_id != ? AND status != 'READ'
      `).run(targetId, userId);
      return result.changes;
    }
    const result = db.prepare(`
      UPDATE direct_messages
      SET status = 'READ'
      WHERE conversation_id = ? AND recipient_id = ? AND status != 'READ'
    `).run(targetId, userId);
    return result.changes;
  }
  const result = db.prepare(`
    UPDATE direct_messages
    SET status = 'READ'
    WHERE id = ? AND recipient_id = ? AND status != 'READ'
  `).run(targetId, userId);
  return result.changes;
}

/**
 * 校验当前用户是否有权访问/操作指定会话的输入状态（typing）
 * - 已落库群聊：必须在 conversation_members 中且 role !== 'INVITED'
 * - 已落库单聊：必须 user1_id === userId || user2_id === userId
 * - 未落库会话：群聊一律拒绝；单聊仅在允许首次发起时校验规范化参与者包含 userId
 */
export function canAccessConversationForTyping(
  conversationId: string,
  userId: string,
  options?: { allowUncreatedCanonicalDirect?: boolean }
): boolean {
  if (!conversationId || !userId) return false;
  const db = getDb();
  const conv = db
    .prepare('SELECT id, is_group, user1_id, user2_id FROM conversations WHERE id = ? LIMIT 1')
    .get(conversationId) as
    | { id: string; is_group: number; user1_id: string; user2_id: string }
    | undefined;

  if (conv) {
    if (conv.is_group === 1) {
      const member = db
        .prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1')
        .get(conv.id, userId) as { role: string } | undefined;
      return Boolean(member && member.role !== 'INVITED');
    }
    return conv.user1_id === userId || conv.user2_id === userId;
  }

  if (conversationId.startsWith('conv_group_')) {
    return false;
  }

  if (!options?.allowUncreatedCanonicalDirect) {
    return false;
  }

  const directMatch = /^conv_([^_]+)_([^_]+)$/.exec(conversationId);
  if (directMatch) {
    const [, u1, u2] = directMatch;
    if (
      u1 !== 'anon' &&
      u1 !== 'group' &&
      u2 !== 'anon' &&
      u2 !== 'group' &&
      (u1 === userId || u2 === userId) &&
      getCanonicalConversationId(u1, u2) === conversationId
    ) {
      const peerUid = u1 === userId ? u2 : u1;
      const peerExists = db
        .prepare('SELECT 1 FROM users WHERE uid = ? LIMIT 1')
        .get(peerUid);
      if (peerExists) {
        return true;
      }
    }
  }

  const anonMatch = /^conv_anon_(.+)_([^_]+)$/.exec(conversationId);
  if (anonMatch) {
    const [, anonPostId, readerUid] = anonMatch;
    if (readerUid === userId) {
      const tweetExists = db
        .prepare('SELECT 1 FROM tweets WHERE id = ? LIMIT 1')
        .get(anonPostId);
      if (tweetExists) {
        return true;
      }
    }
  }

  return false;
}

