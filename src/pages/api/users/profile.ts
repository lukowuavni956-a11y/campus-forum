// src/pages/api/users/profile.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser, resolveUserVerification } from '@server/auth';
import {
  updateUserProfile,
  findUserByUid,
  getFollowingUids,
  getFollowerUids
} from '@server/dao/userDao';
import { invalidateFeedCache } from '@server/recommendation';
import { sanitizeMediaOrWebUrl } from '@server/rateLimit';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'PATCH' && req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  const auth = authenticateActiveUser(req, res);
  if (!auth) return;
  const { session } = auth;

  const {
    nickname,
    name,
    bio,
    gender,
    location,
    website,
    avatar_url,
    photoURL,
    banner_url,
    coverPhotoURL,
    pinned_tweet_id,
    hideLikes,
    hide_likes,
    hideBookmarks,
    hide_bookmarks,
    reduceDuplicateRecs,
    reduce_duplicate_recs
  } = req.body || {};

  const resolvedHideLikes =
    hideLikes !== undefined ? (hideLikes ? 1 : 0) : hide_likes !== undefined ? (hide_likes ? 1 : 0) : undefined;
  const resolvedHideBookmarks =
    hideBookmarks !== undefined
      ? (hideBookmarks ? 1 : 0)
      : hide_bookmarks !== undefined
      ? (hide_bookmarks ? 1 : 0)
      : undefined;
  const resolvedReduceDuplicateRecs =
    reduceDuplicateRecs !== undefined
      ? reduceDuplicateRecs
        ? 1
        : 0
      : reduce_duplicate_recs !== undefined
      ? reduce_duplicate_recs
        ? 1
        : 0
      : undefined;

  const rawNickname = nickname !== undefined ? nickname : name;
  const safeNickname =
    typeof rawNickname === 'string' && rawNickname.trim().length > 0
      ? rawNickname.trim().slice(0, 32)
      : undefined;
  const safeBio = typeof bio === 'string' ? bio.trim().slice(0, 160) : undefined;
  const safeGender = typeof gender === 'string' ? gender.trim().slice(0, 16) : undefined;
  const safeLocation = typeof location === 'string' ? location.trim().slice(0, 40) : undefined;

  let safeWebsite: string | undefined = undefined;
  if (website !== undefined) {
    const cleanedWeb = sanitizeMediaOrWebUrl(website, { allowExternalHttp: true, maxLength: 120 });
    if (cleanedWeb === null) {
      return res.status(400).json({ success: false, error: '无效的个人网站链接格式' });
    }
    safeWebsite = cleanedWeb;
  }

  const rawAvatar = avatar_url !== undefined ? avatar_url : photoURL;
  let safeAvatar: string | undefined = undefined;
  if (rawAvatar !== undefined) {
    const cleanedAvatar = sanitizeMediaOrWebUrl(rawAvatar, { allowExternalHttp: false, maxLength: 256 });
    if (!cleanedAvatar) {
      return res.status(400).json({ success: false, error: '非法的头像资源地址' });
    }
    safeAvatar = cleanedAvatar;
  }

  const rawBanner = banner_url !== undefined ? banner_url : coverPhotoURL;
  let safeBanner: string | null | undefined = undefined;
  if (rawBanner !== undefined) {
    if (rawBanner === null || rawBanner === '') {
      safeBanner = null;
    } else {
      const cleanedBanner = sanitizeMediaOrWebUrl(rawBanner, { allowExternalHttp: false, maxLength: 256 });
      if (!cleanedBanner) {
        return res.status(400).json({ success: false, error: '非法的背景图资源地址' });
      }
      safeBanner = cleanedBanner;
    }
  }

  const safePinnedTweetId =
    pinned_tweet_id === null
      ? null
      : typeof pinned_tweet_id === 'string'
      ? pinned_tweet_id.trim().slice(0, 64)
      : undefined;

  updateUserProfile(session.uid, {
    nickname: safeNickname,
    bio: safeBio,
    gender: safeGender,
    location: safeLocation,
    website: safeWebsite,
    avatar_url: safeAvatar,
    banner_url: safeBanner as string | undefined,
    pinned_tweet_id: safePinnedTweetId as string | undefined,
    hide_likes: resolvedHideLikes,
    hide_bookmarks: resolvedHideBookmarks,
    reduce_duplicate_recs: resolvedReduceDuplicateRecs
  });

  if (resolvedReduceDuplicateRecs !== undefined) {
    invalidateFeedCache();
  }

  const updated = findUserByUid(session.uid);
  if (!updated) {
    return res.status(404).json({ success: false, error: '用户不存在' });
  }

  const following = getFollowingUids(updated.uid);
  const followers = getFollowerUids(updated.uid);

  // 严格构建白名单脱敏 DTO，严禁返回 password_hash / password_salt / e2ee_pin_hash / e2ee_encrypted_private_key
  const sanitizedUser = {
    id: updated.uid,
    uid: updated.uid,
    account: updated.account,
    username: updated.account,
    nickname: updated.nickname,
    name: updated.nickname,
    bio: updated.bio || '',
    gender: updated.gender || '',
    location: updated.location || 'Campus',
    website: updated.website || '',
    avatar: updated.avatar_url || '/assets/avatars/default.png',
    avatarUrl: updated.avatar_url || '/assets/avatars/default.png',
    photoURL: updated.avatar_url || '/assets/avatars/default.png',
    coverPhotoURL: updated.banner_url || null,
    banner_url: updated.banner_url || null,
    pinnedTweet: updated.pinned_tweet_id || null,
    pinned_tweet_id: updated.pinned_tweet_id || null,
    birthday: updated.birthday || '',
    grade: updated.grade || '',
    class: updated.class_name || '',
    className: updated.class_name || '',
    publicKey: updated.public_key,
    publicKeyFingerprint: updated.public_key_fingerprint,
    verified: resolveUserVerification(updated).verified,
    verifiedType: resolveUserVerification(updated).verifiedType,
    isAdmin: Boolean(updated.account === 'admin' || updated.is_admin === 1 || updated.uid === '10000001'),
    isSubAdmin: Boolean(
      updated.is_sub_admin === 1 &&
        !(updated.account === 'admin' || updated.is_admin === 1 || updated.uid === '10000001')
    ),
    isMuted: updated.is_muted === 1,
    isBanned: updated.is_banned === 1,
    hideLikes: updated.hide_likes === 1,
    hideBookmarks: updated.hide_bookmarks === 1,
    reduceDuplicateRecs: updated.reduce_duplicate_recs === 1,
    following,
    followers,
    followersCount: updated.followers_count,
    followingCount: updated.following_count,
    tweetsCount: updated.tweets_count,
    createdAt: updated.created_at,
    updatedAt: updated.updated_at
  };

  return res.status(200).json({
    success: true,
    user: sanitizedUser
  });
}

