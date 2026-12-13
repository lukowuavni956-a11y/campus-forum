import type { ImagesPreview } from './file';
import type { User } from './user';

export type Tweet = {
  id: string;
  text: string | null;
  images: ImagesPreview | null | any;
  parent: { id: string; username: string; name?: string } | null;
  subReplies?: Tweet[];
  userLikes: string[];
  createdBy: string;
  createdAt: number | any;
  updatedAt: number | null | any;
  userReplies: number;
  userRetweets: string[];
  // 现代 X.com 交互升级与匿名特性 (R1, R3, R5)
  viewsCount?: number;
  viewCount?: number;
  likeCount?: number;
  likesCount?: number;
  repostCount?: number;
  repostsCount?: number;
  replyCount?: number;
  repliesCount?: number;
  bookmarkCount?: number;
  bookmarksCount?: number;
  isAnonymous?: boolean;
  recipientPublicKey?: string | null;
  author?: User;
  user?: User;
  author_public_key?: string | null;
  authorPublicKey?: string | null;
  author_public_key_fingerprint?: string | null;
  authorPublicKeyFingerprint?: string | null;
  trafficMultiplier?: number;
  stats?: {
    likes: number;
    reposts: number;
    replies: number;
    views: number;
    bookmarks: number;
  };
  userInteractions?: {
    liked: boolean;
    reposted: boolean;
    bookmarked: boolean;
  };
  rankScore?: number;
  channel?: 'recommend' | 'campus_news' | 'make_friends' | 'confession_wall' | string;
  visibility?: PostVisibility | string;
  visibilityLocked?: boolean;
  authorIsSubAdmin?: boolean;
  allowedUids?: string[];
};

export type PostVisibility =
  | 'public'
  | 'followers'
  | 'same_grade'
  | 'same_class'
  | 'custom'
  | 'self';

export type TweetWithUser = Tweet & { user: User };
