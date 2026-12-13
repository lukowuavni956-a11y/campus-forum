// src/pages/api/auth/session.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  findUserByUid,
  getFollowingUids,
  getFollowerUids,
  resolveUserVerification
} from '@server/dao/userDao';
import { getAuthenticatedUser } from '@server/auth';
import { getDb } from '@server/db';
import { isYhfBotHidden, buildExcludeYhfTweetSql } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }
  try {
    const session = getAuthenticatedUser(req, { res });
    if (!session || !session.uid) {
      return res.status(200).json({ user: null, bookmarks: [] });
    }

    const user = findUserByUid(session.uid);
    if (!user || user.is_banned === 1) {
      return res.status(200).json({ user: null, bookmarks: [] });
    }

    const following = getFollowingUids(user.uid);
    const followers = getFollowerUids(user.uid);
    let visibleTweetsCount = user.tweets_count;
    if (isYhfBotHidden()) {
      try {
        const cntRow = getDb()
          .prepare(`SELECT COUNT(*) AS cnt FROM tweets WHERE author_id = ? AND ${buildExcludeYhfTweetSql('tweets')}`)
          .get(user.uid) as { cnt: number } | undefined;
        if (cntRow) visibleTweetsCount = cntRow.cnt;
      } catch {}
    }

    const userDto = {
      id: user.id,
      uid: user.uid,
      account: user.account,
      nickname: user.nickname,
      name: user.nickname,
      username: user.account,
      avatar: user.avatar_url,
      avatarUrl: user.avatar_url,
      photoURL: user.avatar_url,
      coverPhotoURL: user.banner_url || null,
      bio: user.bio || '',
      location: user.location || 'Campus',
      website: user.website || '',
      birthday: user.birthday,
      grade: user.grade,
      class: user.class_name,
      className: user.class_name,
      publicKey: user.public_key,
      publicKeyFingerprint: user.public_key_fingerprint,
      followersCount: followers.length,
      followingCount: following.length,
      tweetsCount: visibleTweetsCount,
      totalTweets: visibleTweetsCount,
      totalPhotos: 0,
      following,
      followers,
      verified: resolveUserVerification(user).verified,
      verifiedType: resolveUserVerification(user).verifiedType,
      isAdmin: Boolean(user.account === 'admin' || user.is_admin === 1 || user.uid === '10000001'),
      isSubAdmin: Boolean(
        user.is_sub_admin === 1 &&
          !(user.account === 'admin' || user.is_admin === 1 || user.uid === '10000001')
      ),
      createdAt: user.created_at,
      updatedAt: user.updated_at
    };

    return res.status(200).json({
      user: userDto,
      bookmarks: []
    });
  } catch (error: any) {
    return res.status(200).json({ user: null, bookmarks: [] });
  }
}
