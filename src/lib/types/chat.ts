// src/lib/types/chat.ts

export interface GroupMemberInfo {
  uid: string;
  account: string;
  nickname: string;
  avatar: string;
  role: string;
  joinedAt?: number;
}

export interface PeerUserInfo {
  uid: string;
  account: string;
  nickname: string;
  nameZh?: string;
  avatar: string;
  bio?: string;
  joinedAt?: number;
  verified?: boolean;
  verifiedType?: 'blue' | 'black' | 'gold' | null;
  isAnonymous?: boolean;
  anonPostId?: string | null;
  isGroup?: boolean;
  myRole?: string;
  memberCount?: number;
  groupOwnerId?: string | null;
  groupDescription?: string;
  members?: GroupMemberInfo[];
  publicKey?: string;
  publicKeyFingerprint?: string;
}

export interface DecryptedChatMessage {
  id: string;
  conversationId: string;
  senderId: string;
  recipientId: string;
  senderPublicKey: string;
  recipientPublicKey: string;
  ciphertext: string;
  iv: string;
  createdAt: number;
  status: 'SENDING' | 'SENT' | 'READ' | 'FAILED';
  decryptStatus: 'SUCCESS' | 'DECRYPTING' | 'KEY_MISSING' | 'KEY_MISMATCH' | 'TAMPERED';
  plaintext?: string;
  isMine: boolean;
  senderNickname?: string;
  senderAvatar?: string;
  senderAccount?: string;
}

export interface ConversationItem {
  id: string;
  isAnonymousChat: boolean;
  anonPostId?: string | null;
  isGroup?: boolean;
  myRole?: string;
  groupName?: string | null;
  groupDescription?: string | null;
  groupOwnerId?: string | null;
  memberCount?: number;
  members?: GroupMemberInfo[];
  peer: PeerUserInfo;
  lastMessage?: {
    id: string;
    conversationId: string;
    senderId: string;
    recipientId: string;
    ciphertext: string;
    iv: string;
    senderPublicKey?: string;
    recipientPublicKey?: string;
    createdAt: number;
    plaintext?: string;
    senderNickname?: string;
  } | null;
  lastMessageAt: number;
  unreadCount: number;
  createdAt: number;
  typingUsers?: Array<{ uid: string; nickname: string }>;
}

