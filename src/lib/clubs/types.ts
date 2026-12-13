// src/lib/clubs/types.ts

export const PRESET_CLUB_CATEGORIES = [
  'ACADEMIC',
  'ARTS',
  'SPORTS',
  'ACG',
  'PUBLIC_GOOD',
  'OTHER'
] as const;

export type PresetClubCategory = (typeof PRESET_CLUB_CATEGORIES)[number];

export type ClubCategory = PresetClubCategory | (string & {});

export const MAX_CLUB_CATEGORY_LENGTH = 24;

export type CampusDivision = 'HIGH' | 'INTL' | 'ALL';

export type RecruitingStatus = 'OPEN' | 'CLOSED';

export type ClubStatus = 'UNCLAIMED' | 'ACTIVE' | 'ARCHIVED';

export type ClubMemberRole =
  | 'NONE'
  | 'PENDING'
  | 'MEMBER'
  | 'OFFICER'
  | 'VICE_LEADER'
  | 'LEADER';

export type ClubVisibility = 'PUBLIC' | 'MEMBERS_ONLY';

export type ClubEventStatus = 'UPCOMING' | 'ONGOING' | 'ENDED' | 'CANCELLED';

export type ClubRsvpStatus = 'GOING' | 'CANCELLED' | 'CHECKED_IN';

export type ClubQuestionStatus = 'PENDING' | 'ANSWERED' | 'HIDDEN';

export type ClubApplicationStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface ClubAuthorBriefDTO {
  uid: string;
  account: string;
  nickname: string;
  avatarUrl: string;
  verified: boolean;
  verifiedType: 'blue' | 'black' | 'gold' | null;
}

export interface ClubAffiliationBadgeDTO {
  clubId: number;
  slug: string;
  name: string;
  nameEn: string | null;
  avatarUrl: string | null;
  customBadgeUrl: string | null;
  badgeColor: string;
  memberRole: ClubMemberRole;
  titleLabel: string | null;
}

export interface ClubSummaryDTO {
  id: number;
  slug: string;
  name: string;
  nameEn: string | null;
  category: ClubCategory;
  campusDivision: CampusDivision;
  recruitingStatus: RecruitingStatus;
  avatarUrl: string | null;
  bannerUrl: string | null;
  bio: string;
  scheduleInfo: string | null;
  locationInfo: string | null;
  joinGuide: string | null;
  featuredQuote: string | null;
  ownerUserId: string | null;
  customBadgeUrl: string | null;
  badgeColor: string;
  status: ClubStatus;
  memberCount: number;
  followerCount: number;
  createdAt: number;
  updatedAt: number;
  viewerIsFollowing: boolean;
  viewerRole: ClubMemberRole;
  hasUnreadPopup?: boolean;
}

export interface ClubListResponse {
  success: true;
  clubs: ClubSummaryDTO[];
  myJoinedClubs: ClubSummaryDTO[];
  customCategories: string[];
  viewerIsSysAdmin: boolean;
}

export interface ClubDetailDTO extends ClubSummaryDTO {
  owner: ClubAuthorBriefDTO | null;
  leaders: Array<{
    user: ClubAuthorBriefDTO;
    memberRole: 'LEADER' | 'VICE_LEADER';
    titleLabel: string | null;
  }>;
  viewerCanManage: boolean;
  viewerCanPostAsClub: boolean;
}

export interface ClubInviteCodeDTO {
  id: number;
  clubId: number;
  code: string;
  maxUses: number | null;
  usedCount: number;
  expiresAt: number | null;
  isActive: boolean;
  createdBy: string;
  createdAt: number;
}

export interface ClubManagementDashboardDTO {
  club: ClubDetailDTO;
  stats: {
    memberCount: number;
    followerCount: number;
    pendingApplicantCount: number;
    pendingQuestionCount: number;
    activeEventCount: number;
    albumCount: number;
    postCount: number;
    latestPopupAckRate: number | null;
    latestPopupAckCount: number;
    latestPopupTotalMembers: number;
    latestPopupTitle: string | null;
  };
  activeInviteCode: ClubInviteCodeDTO | null;
}

export interface ClubMemberDTO {
  id: number;
  clubId: number;
  userId: string;
  isFollowing: boolean;
  memberRole: ClubMemberRole;
  titleLabel: string | null;
  joinedVia: string | null;
  joinedAt: number | null;
  createdAt: number;
  user: ClubAuthorBriefDTO;
  affiliation: ClubAffiliationBadgeDTO | null;
  realNameNote?: string | null;
  applyReason?: string | null;
}

export interface ClubPostDTO {
  id: number;
  clubId: number;
  club: {
    id: number;
    slug: string;
    name: string;
    nameEn: string | null;
    avatarUrl: string | null;
    customBadgeUrl: string | null;
    badgeColor: string;
  };
  authorUserId: string;
  author: ClubAuthorBriefDTO;
  authorAffiliation: ClubAffiliationBadgeDTO | null;
  postAsClub: boolean;
  visibility: ClubVisibility;
  content: string;
  mediaUrls: string[];
  isFeatured: boolean;
  likeCount: number;
  commentCount: number;
  viewerLiked: boolean;
  canManage: boolean;
  createdAt: number;
}

export interface ClubCommentDTO {
  id: number;
  postId: number;
  authorUserId: string;
  author: ClubAuthorBriefDTO;
  authorAffiliation: ClubAffiliationBadgeDTO | null;
  content: string;
  createdAt: number;
}

export interface ClubAlbumDTO {
  id: number;
  clubId: number;
  title: string;
  description: string | null;
  coverUrl: string;
  mediaUrls: string[];
  likeCount: number;
  viewerLiked: boolean;
  sortOrder: number;
  createdBy: string;
  createdAt: number;
}

export interface ClubEventDTO {
  id: number;
  clubId: number;
  creatorId: string;
  creator: ClubAuthorBriefDTO | null;
  title: string;
  description: string;
  coverUrl: string | null;
  location: string;
  startTime: number;
  endTime: number;
  visibility: ClubVisibility;
  maxParticipants: number | null;
  participantCount: number;
  status: ClubEventStatus;
  viewerRsvpStatus: ClubRsvpStatus | null;
  createdAt: number;
}

export interface ClubRsvpDTO {
  id: number;
  eventId: number;
  userId: string;
  note: string | null;
  status: ClubRsvpStatus;
  checkedInAt: number | null;
  createdAt: number;
  user: ClubAuthorBriefDTO;
  realNameNote?: string | null;
}

export interface ClubAnnouncementDTO {
  id: number;
  clubId: number;
  authorId: string;
  author: ClubAuthorBriefDTO | null;
  title: string;
  content: string;
  eventTime: string | null;
  eventLocation: string | null;
  isPopup: boolean;
  isPinned: boolean;
  ackCount: number;
  totalMembers: number;
  viewerAcked: boolean;
  createdAt: number;
}

export interface ClubReceiptMemberItemDTO {
  userId: string;
  memberRole: ClubMemberRole;
  titleLabel: string | null;
  realNameNote: string | null;
  readAt: number | null;
  user: ClubAuthorBriefDTO;
}

export interface ClubReceiptSummaryDTO {
  announcementId: number;
  clubId: number;
  title: string;
  ackCount: number;
  totalMembers: number;
  readMembers: ClubReceiptMemberItemDTO[];
  unreadMembers: ClubReceiptMemberItemDTO[];
}

export interface ClubQuestionDTO {
  id: number;
  clubId: number;
  askerId: string | null;
  asker: ClubAuthorBriefDTO | null;
  askerAffiliation: ClubAffiliationBadgeDTO | null;
  isAnonymous: boolean;
  question: string;
  answer: string | null;
  answeredBy: string | null;
  answerer: ClubAuthorBriefDTO | null;
  isPinned: boolean;
  status: ClubQuestionStatus;
  createdAt: number;
  answeredAt: number | null;
}

export interface ClubApplicationDTO {
  id: number;
  applicantUserId: string;
  applicant: ClubAuthorBriefDTO | null;
  targetClubId: number | null;
  targetClubSlug: string | null;
  clubName: string;
  nameEn: string | null;
  campusDivision: CampusDivision;
  category: ClubCategory;
  avatarUrl: string | null;
  bio: string;
  scheduleInfo: string | null;
  locationInfo: string | null;
  contactNote: string;
  proofImages: string[];
  status: ClubApplicationStatus;
  reviewerId: string | null;
  reviewRemark: string | null;
  createdAt: number;
  reviewedAt: number | null;
}

export interface UnreadPopupItemDTO {
  announcementId: number;
  clubId: number;
  clubSlug: string;
  clubName: string;
  clubAvatarUrl: string | null;
  clubCustomBadgeUrl: string | null;
  clubBadgeColor: string;
  title: string;
  content: string;
  eventTime: string | null;
  eventLocation: string | null;
  createdAt: number;
}
