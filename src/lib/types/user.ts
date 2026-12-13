import type { Theme, Accent } from './theme';

export type VerifiedType = 'blue' | 'black' | 'gold';

export type User = {
  id: string;
  uid?: string;
  account?: string;
  bio: string | null;
  name: string;
  nickname?: string;
  theme: Theme | null;
  accent: Accent | null;
  website: string | null;
  location: string | null;
  username: string;
  photoURL: string;
  avatarUrl?: string;
  verified: boolean;
  verifiedType?: VerifiedType | null;
  lastSeenAt?: number | null;
  isOnline?: boolean;
  following: string[];
  followers: string[];
  createdAt: number | any;
  updatedAt: number | null | any;
  totalTweets: number;
  totalPhotos: number;
  pinnedTweet: string | null;
  coverPhotoURL: string | null;
  // 校园属性 (R2)
  gender?: string | null;
  birthday?: string | null;
  grade?: string | null;
  className?: string | null;
  class?: string | null;
  // 端到端加密公钥 (R5)
  publicKey?: string | null;
  publicKeyFingerprint?: string | null;
  // 管理员与账号状态 (R7)
  isAdmin?: boolean;
  isSubAdmin?: boolean;
  isMuted?: boolean;
  isBanned?: boolean;
  role?: string;
  // 隐私设置与推荐偏好
  hideLikes?: boolean;
  hideBookmarks?: boolean;
  reduceDuplicateRecs?: boolean;
};

export type EditableData = Extract<
  keyof User,
  'bio' | 'name' | 'website' | 'photoURL' | 'location' | 'coverPhotoURL'
>;

export type EditableUserData = Pick<User, EditableData>;
