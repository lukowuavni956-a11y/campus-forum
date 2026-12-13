// src/pages/api/auth/me.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  findUserByUid,
  getFollowingUids,
  getFollowerUids,
  resolveUserVerification,
  recordUserActivity
} from '@server/dao/userDao';
import { getAuthenticatedUser, signToken, setAuthCookie } from '@server/auth';
import { getDb } from '@server/db';
import { isYhfBotHidden, buildExcludeYhfTweetSql } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  try {
    // 跳过 getAuthenticatedUser 默认无参数心跳，改由下方按真实前台增量精准记录，且后台轮询绝不刷新在线状态
    const session = getAuthenticatedUser(req, { skipActivityTouch: true, res });
    if (!session || !session.uid) {
      return res.status(401).json({ success: false, error: '未登录或会话已失效', code: 'UNAUTHORIZED' });
    }

    const user = findUserByUid(session.uid);
    if (!user || user.is_banned === 1) {
      return res.status(401).json({ success: false, error: '用户不存在或已被封禁', code: 'UNAUTHORIZED' });
    }

    const token = signToken(
      {
        uid: user.uid,
        account: user.account,
        grade: user.grade,
        className: user.class_name,
        stage: 'full',
        tokenVersion: user.token_version ?? 1
      },
      30 * 86400
    );
    setAuthCookie(res, token, req);

    const rawBg = req.headers['x-background-poll'];
    const isBgPoll =
      rawBg === '1' ||
      rawBg === 'true' ||
      (Array.isArray(rawBg) && (rawBg[0] === '1' || rawBg[0] === 'true'));

    if (!isBgPoll) {
      const rawFgSec = req.query.fgSec !== undefined ? Number(req.query.fgSec) : undefined;
      const validFgSec =
        typeof rawFgSec === 'number' && Number.isFinite(rawFgSec) && rawFgSec >= 0
          ? rawFgSec
          : undefined;
      recordUserActivity(user.uid, false, validFgSec);
    }
    const ver = resolveUserVerification(user);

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
      id: user.uid,
      uid: user.uid,
      account: user.account,
      nickname: user.nickname,
      name: user.nickname,
      username: user.account,
      avatar: user.avatar_url,
      avatarUrl: user.avatar_url,
      photoURL: user.avatar_url,
      coverPhotoURL: user.banner_url || null,
      verified: ver.verified,
      verifiedType: ver.verifiedType,
      bio: user.bio || '',
      gender: user.gender || '',
      location: user.location || 'Campus',
      website: user.website || '',
      birthday: user.birthday,
      grade: user.grade,
      class: user.class_name,
      className: user.class_name,
      publicKey: user.public_key,
      publicKeyFingerprint: user.public_key_fingerprint,
      following,
      followers,
      followersCount: followers.length,
      followingCount: following.length,
      tweetsCount: visibleTweetsCount,
      isAdmin: user.account === 'admin' || user.is_admin === 1 || user.uid === '10000001',
      isSubAdmin:
        user.is_sub_admin === 1 &&
        !(user.account === 'admin' || user.is_admin === 1 || user.uid === '10000001'),
      isMuted: user.is_muted === 1,
      isBanned: user.is_banned === 1,
      hideLikes: user.hide_likes === 1,
      hideBookmarks: user.hide_bookmarks === 1,
      reduceDuplicateRecs: user.reduce_duplicate_recs === 1
    };

    return res.status(200).json({
      success: true,
      token,
      user: userDto,
      ...userDto
    });
  } catch (error: any) {
    console.error('Auth me error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}

