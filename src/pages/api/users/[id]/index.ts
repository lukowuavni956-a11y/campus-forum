// src/pages/api/users/[id]/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  findUserByAccountOrUid,
  findUsersMapByUids,
  getFollowingUids,
  getFollowerUids,
  resolveUserVerification
} from '@server/dao/userDao';
import { getAuthenticatedUser } from '@server/auth';
import { getDb } from '@server/db';
import { enforceAntiScraper } from '@server/rateLimit';
import {
  YHF_BOT_UID,
  isYhfBotHidden,
  isYhfIdentifier,
  isYhfUserLike,
  buildExcludeYhfTweetSql,
  isTweetIdHiddenForYhf
} from '@server/yhfFilter';
import type { UserEntity } from '@server/types/db';

function mapUserEntityToDto(
  u: UserEntity,
  following: string[],
  followers: string[],
  visibleTotalTweets?: number
) {
  const ver = resolveUserVerification(u);
  const followersSet = new Set(followers);
  const mutual = following.filter((uid) => followersSet.has(uid));
  const pinnedTweet =
    u.pinned_tweet_id && isTweetIdHiddenForYhf(u.pinned_tweet_id)
      ? null
      : u.pinned_tweet_id;
  return {
    id: u.uid,
    uid: u.uid,
    name: u.nickname,
    nickname: u.nickname,
    username: u.account,
    account: u.account,
    bio: u.bio || '',
    location: u.location || 'Campus',
    website: u.website || '',
    photoURL: u.avatar_url || '/assets/avatars/default.png',
    avatar: u.avatar_url || '/assets/avatars/default.png',
    verified: ver.verified,
    verifiedType: ver.verifiedType,
    createdAt: u.created_at,
    updatedAt: u.updated_at,
    totalTweets: visibleTotalTweets ?? u.tweets_count,
    tweetsCount: visibleTotalTweets ?? u.tweets_count,
    totalPhotos: 0,
    pinnedTweet,
    coverPhotoURL: u.banner_url || null,
    following,
    followers,
    followingCount: following.length,
    followersCount: followers.length,
    mutual,
    mutualCount: mutual.length,
    gender: u.gender || '',
    birthday: u.birthday,
    grade: u.grade,
    className: u.class_name,
    publicKey: u.public_key,
    publicKeyFingerprint: u.public_key_fingerprint,
    isAdmin: Boolean(u.account === 'admin' || u.is_admin === 1 || u.uid === '10000001'),
    isMuted: u.is_muted === 1,
    hideLikes: u.hide_likes === 1,
    hideBookmarks: u.hide_bookmarks === 1
  };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const { id, list } = req.query;
  const userIdentifier = Array.isArray(id) ? id[0] : id;

  if (!userIdentifier) {
    return res.status(400).json({ success: false, error: '缺少用户标识符' });
  }

  if (!enforceAntiScraper(req, res, { category: 'profile', resourceId: userIdentifier })) {
    return;
  }

  const yhfHidden = isYhfBotHidden();
  if (yhfHidden && isYhfIdentifier(userIdentifier)) {
    return res.status(404).json({ success: false, error: '用户不存在' });
  }

  const user = findUserByAccountOrUid(userIdentifier);
  if (!user || (yhfHidden && isYhfUserLike(user))) {
    return res.status(404).json({ success: false, error: '用户不存在' });
  }

  const following = getFollowingUids(user.uid);
  const followers = getFollowerUids(user.uid);

  const session = getAuthenticatedUser(req);
  const viewerUid = session?.uid || '';

  // 如果请求的是关注列表、粉丝列表或互相关注列表 (?list=following | followers | mutual)
  const listType = Array.isArray(list) ? list[0] : list;
  if (listType === 'following' || listType === 'followers' || listType === 'mutual') {
    const followersSet = new Set(followers);
    const rawTargetUids =
      listType === 'following'
        ? following
        : listType === 'followers'
        ? followers
        : following.filter((uid) => followersSet.has(uid));
    const targetUids = yhfHidden
      ? rawTargetUids.filter((uid) => uid !== YHF_BOT_UID)
      : rawTargetUids;
    if (targetUids.length === 0) {
      return res.status(200).json({ success: true, users: [] });
    }
    const usersMap = findUsersMapByUids(targetUids);
    const db = getDb();
    const placeholders = targetUids.map(() => '?').join(', ');

    const followingMap = new Map<string, string[]>();
    const followersMap = new Map<string, string[]>();
    const nonAnonTweetCountMap = new Map<string, number>();

    const outYhfClause = yhfHidden ? `AND following_id != '${YHF_BOT_UID}'` : '';
    const outRows = db
      .prepare(
        `SELECT follower_id, following_id FROM follows WHERE follower_id IN (${placeholders}) ${outYhfClause}`
      )
      .all(...targetUids) as { follower_id: string; following_id: string }[];
    for (const r of outRows) {
      const arr = followingMap.get(r.follower_id) || [];
      arr.push(r.following_id);
      followingMap.set(r.follower_id, arr);
    }

    const inYhfClause = yhfHidden ? `AND follower_id != '${YHF_BOT_UID}'` : '';
    const inRows = db
      .prepare(
        `SELECT follower_id, following_id FROM follows WHERE following_id IN (${placeholders}) ${inYhfClause}`
      )
      .all(...targetUids) as { follower_id: string; following_id: string }[];
    for (const r of inRows) {
      const arr = followersMap.get(r.following_id) || [];
      arr.push(r.follower_id);
      followersMap.set(r.following_id, arr);
    }

    const cntYhfClause = yhfHidden ? `AND ${buildExcludeYhfTweetSql('tweets')}` : '';
    const cntRows = db
      .prepare(
        `SELECT author_id, COUNT(*) AS cnt FROM tweets WHERE author_id IN (${placeholders}) AND is_anonymous = 0 ${cntYhfClause} GROUP BY author_id`
      )
      .all(...targetUids) as { author_id: string; cnt: number }[];
    for (const r of cntRows) {
      nonAnonTweetCountMap.set(r.author_id, r.cnt);
    }

    const userDtos = targetUids
      .map((uid) => {
        const entity = usersMap.get(uid);
        if (!entity || (yhfHidden && isYhfUserLike(entity))) return null;
        const isSelfTarget = Boolean(viewerUid && viewerUid === entity.uid);
        let safeTweetCount = nonAnonTweetCountMap.get(entity.uid) ?? 0;
        if (isSelfTarget) {
          if (yhfHidden) {
            const selfRow = db
              .prepare(
                `SELECT COUNT(*) AS cnt FROM tweets WHERE author_id = ? AND ${buildExcludeYhfTweetSql('tweets')}`
              )
              .get(entity.uid) as { cnt: number } | undefined;
            safeTweetCount = selfRow ? selfRow.cnt : entity.tweets_count;
          } else {
            safeTweetCount = entity.tweets_count;
          }
        }
        return mapUserEntityToDto(
          entity,
          followingMap.get(entity.uid) || [],
          followersMap.get(entity.uid) || [],
          safeTweetCount
        );
      })
      .filter(Boolean);

    return res.status(200).json({
      success: true,
      users: userDtos
    });
  }

  const isSelf = Boolean(viewerUid && viewerUid === user.uid);
  let visibleTotalTweets: number | undefined;
  if (!isSelf || yhfHidden) {
    try {
      const db = getDb();
      const anonClause = isSelf ? '' : 'AND is_anonymous = 0';
      const yhfClause = yhfHidden ? `AND ${buildExcludeYhfTweetSql('tweets')}` : '';
      const cntRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM tweets WHERE author_id = ? ${anonClause} ${yhfClause}`
        )
        .get(user.uid) as { cnt: number } | undefined;
      visibleTotalTweets = cntRow ? cntRow.cnt : 0;
    } catch {
      visibleTotalTweets = isSelf ? user.tweets_count : 0;
    }
  }

  const userDto = mapUserEntityToDto(user, following, followers, visibleTotalTweets);
  return res.status(200).json(userDto);
}
