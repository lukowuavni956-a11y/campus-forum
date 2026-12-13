// src/lib/server/types/db.ts

export interface UserEntity {
  id: number;
  uid: string;                 // 8 位纯数字 UID
  account: string;             // 登录账号
  password_hash: string;
  password_salt: string;
  nickname: string;
  avatar_url: string;
  banner_url?: string | null;
  verified?: number;
  verified_type?: string | null;
  last_seen_at?: number | null;
  bio: string;
  gender?: string;
  location: string;
  website: string;
  birthday: string;            // YYYY-MM-DD
  grade: string;               // 例如 '2024'
  class_name: string;          // 例如 'CS-2401'
  public_key: string;          // ECDH P-256 Base64
  public_key_fingerprint: string; // SHA-256 指纹
  followers_count: number;
  following_count: number;
  tweets_count: number;
  pinned_tweet_id: string | null;
  is_admin?: number;
  is_sub_admin?: number;
  is_muted?: number;
  is_banned?: number;
  traffic_weight?: number;
  hide_likes?: number;
  hide_bookmarks?: number;
  reduce_duplicate_recs?: number;
  token_version?: number;
  register_ip?: string | null;
  last_ip?: string | null;
  register_device_id?: string | null;
  last_device_id?: string | null;
  hw_fingerprint?: string | null;
  phone_hash?: string | null;     // HMAC-SHA256(手机号)，仅用于唯一性校验
  phone_enc?: string | null;      // AES-256-GCM 加密后的手机号
  phone_masked?: string | null;   // 脱敏展示，如 138****1234
  phone_bound_at?: number | null;
  e2ee_pin_failed_attempts?: number;
  e2ee_pin_locked_until?: number;
  created_at: number;
  updated_at: number;
}

export type CreateUserDTO = {
  uid?: string;
  account: string;
  passwordHash: string;
  passwordSalt: string;
  nickname: string;
  avatarUrl?: string;
  bannerUrl?: string | null;
  bio?: string;
  gender?: string;
  birthday: string;
  grade: string;
  className: string;
  publicKey: string;
  publicKeyFingerprint: string;
  e2eeAutoPrivateKey?: string | null;
  registerIp?: string | null;
  registerDeviceId?: string | null;
  hwFingerprint?: string | null;
};

export type PostVisibility = 'public' | 'followers' | 'same_grade' | 'same_class' | 'custom' | 'self';

export interface TweetEntity {
  id: string;
  author_id: string;
  author_ip?: string | null;
  author_device_id?: string | null;
  author_hw_fp?: string | null;
  is_anonymous: number;
  anon_e2ee_public_key: string | null;
  text: string | null;
  images: string;              // JSON 字符串: string[]
  parent_id: string | null;
  quote_id: string | null;
  reply_count: number;
  repost_count: number;
  like_count: number;
  view_count: number;
  bookmark_count: number;
  tags: string;                // JSON 字符串: string[]
  channel?: string;
  visibility?: PostVisibility | string;
  visibility_locked?: number;
  visibility_locked_by?: string | null;
  allowed_uids?: string;       // JSON 字符串: string[]
  traffic_multiplier?: number;
  created_at: number;
  updated_at: number;
}

export interface CreateTweetDTO {
  id?: string;
  authorId: string;
  authorIp?: string | null;
  authorDeviceId?: string | null;
  authorHwFp?: string | null;
  text?: string | null;
  images?: string[];
  isAnonymous?: boolean;
  anonPublicKey?: string | null;
  parentId?: string | null;
  quoteId?: string | null;
  tags?: string[];
  channel?: string;
  visibility?: PostVisibility | string;
  visibilityLocked?: boolean;
  allowedUids?: string[];
}

export interface BannedIpEntity {
  ip_rule: string;
  ban_mode?: 'strict' | 'shared_protect' | string;
  reason: string;
  banned_by: string;
  created_at: number;
  expires_at: number | null;
}

export interface BannedDeviceEntity {
  rule_key: string;
  rule_type: 'device' | 'hw' | string;
  reason: string;
  banned_by: string;
  created_at: number;
  expires_at: number | null;
}

export interface SanitizedTweetDTO {
  id: string;
  text: string | null;
  images: string[];
  createdAt: number;
  createdBy?: string;
  isAnonymous: boolean;
  channel?: string;
  visibility?: PostVisibility | string;
  visibilityLocked?: boolean;
  allowedUids?: string[];
  author: {
    id: string;
    uid: string;
    account: string;
    name?: string;
    nickname: string;
    nameZh?: string;
    username: string;
    avatar: string;
    avatarUrl?: string;
    photoURL: string;
    verified: boolean;
    verifiedType?: 'blue' | 'black' | 'gold' | null;
    grade?: string;
    className?: string;
    recipientPublicKey?: string;
    author_public_key?: string;
    authorPublicKey?: string;
    author_public_key_fingerprint?: string;
    authorPublicKeyFingerprint?: string;
  };
  user?: {
    id: string;
    uid: string;
    account: string;
    name?: string;
    nickname: string;
    nameZh?: string;
    username: string;
    avatar: string;
    avatarUrl?: string;
    photoURL: string;
    verified: boolean;
    verifiedType?: 'blue' | 'black' | 'gold' | null;
    grade?: string;
    className?: string;
    recipientPublicKey?: string;
    author_public_key?: string;
    authorPublicKey?: string;
    author_public_key_fingerprint?: string;
    authorPublicKeyFingerprint?: string;
  };
  recipientPublicKey: string;
  author_public_key?: string;
  authorPublicKey?: string;
  author_public_key_fingerprint?: string;
  authorPublicKeyFingerprint?: string;
  replyCount: number;
  repliesCount?: number;
  userReplies?: number;
  repostCount: number;
  repostsCount?: number;
  userRetweets?: string[];
  likeCount: number;
  likesCount?: number;
  userLikes?: string[];
  viewCount: number;
  viewsCount?: number;
  bookmarkCount: number;
  stats?: {
    likes: number;
    reposts: number;
    replies: number;
    views: number;
    bookmarks: number;
  };
  userInteractions: {
    liked: boolean;
    reposted: boolean;
    bookmarked: boolean;
  };
  parent?: { id: string; username: string; name?: string } | null;
  subReplies?: SanitizedTweetDTO[];
  rankScore?: number;
  trafficMultiplier?: number;
  authorIsMuted?: boolean;
  authorIsBanned?: boolean;
  authorIsSubAdmin?: boolean;
  isOwner?: boolean;
}

export type InteractionType = 'LIKE' | 'REPOST' | 'BOOKMARK' | 'VIEW';

export interface InteractionEntity {
  id: number;
  user_id: string;
  tweet_id: string;
  type: InteractionType;
  created_at: number;
}

export interface ConversationEntity {
  id: string;
  user1_id: string;
  user2_id: string;
  is_anonymous_chat: number;
  anon_post_id: string | null;
  is_group?: number;
  group_name?: string | null;
  group_avatar?: string | null;
  group_description?: string | null;
  group_owner_id?: string | null;
  group_key?: string | null;
  last_message_at: number;
  created_at: number;
}

export interface DirectMessageEntity {
  id: string;
  conversation_id: string;
  conversationId?: string;
  sender_id: string;
  senderId?: string;
  recipient_id: string;
  recipientId?: string;
  sender_public_key: string;
  senderPublicKey?: string;
  recipient_public_key: string;
  recipientPublicKey?: string;
  ciphertext: string;
  iv: string;
  status: 'SENT' | 'DELIVERED' | 'READ';
  created_at: number;
  createdAt?: number;
  senderNickname?: string;
  senderAvatar?: string;
  senderAccount?: string;
}

export interface TrendEntity {
  id: number;
  name: string;
  category: string;
  tweet_count: number;
  score: number;
  updated_at: number;
}
