// src/pages/api/auth/login.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  findUserByAccountOrUid,
  getFollowingUids,
  getFollowerUids,
  recordUserActivity,
  resolveUserVerification
} from '@server/dao/userDao';
import { enforceSameOriginWrite, verifyPasswordAsync, signToken, setAuthCookie } from '@server/auth';
import { isProtectedAdminUser } from '@server/adminAuth';
import {
  enforceAntiScraper,
  getClientIp,
  checkRateLimit,
  isRateLimitExceeded,
  resetRateLimit
} from '@server/rateLimit';
import {
  extractClientDeviceContext,
  findActiveBanForDevice,
  findActiveBanForIp,
  touchUserDevice,
  touchUserIp
} from '@server/ipBan';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  if (!enforceSameOriginWrite(req, res)) {
    return;
  }

  if (
    !enforceAntiScraper(req, res, {
      category: 'auth',
      maxPerMinute: 25,
      bucketKey: 'auth_login',
      skipPenaltyBox: true,
      skipPersistentBanCheck: true
    })
  ) {
    return;
  }

  try {
    const accountOrUid = req.body?.accountOrUid || req.body?.account;
    const password = req.body?.password;

    if (!accountOrUid || typeof accountOrUid !== 'string' || accountOrUid.trim().length === 0) {
      return res.status(400).json({ success: false, error: '请输入账号或学号UID', code: 'VALIDATION_FAILED' });
    }

    if (!password || typeof password !== 'string') {
      return res.status(400).json({ success: false, error: '请输入密码', code: 'VALIDATION_FAILED' });
    }

    const clientIp = getClientIp(req);
    const deviceCtx = extractClientDeviceContext(req, res);
    const lowerAcc = accountOrUid.trim().toLowerCase();
    const rateKey = `login_${clientIp}_${lowerAcc}`;
    const rateStatus = checkRateLimit(rateKey, 10, 5 * 60 * 1000);
    if (!rateStatus.allowed) {
      return res.status(429).json({
        success: false,
        error: `登录尝试过于频繁，请 ${rateStatus.retryAfterSeconds} 秒后再试`,
        code: 'TOO_MANY_REQUESTS'
      });
    }

    if (deviceCtx.deviceId) {
      const devRateKey = `login_dev_${deviceCtx.deviceId}_${lowerAcc}`;
      const devRate = checkRateLimit(devRateKey, 10, 5 * 60 * 1000);
      if (!devRate.allowed) {
        return res.status(429).json({
          success: false,
          error: `当前设备登录尝试过于频繁，请 ${devRate.retryAfterSeconds} 秒后再试`,
          code: 'TOO_MANY_REQUESTS'
        });
      }
    }

    // 纯目标账号维度限流（防攻击者轮换海量代理 IP 与随机设备头进行分布式撞库）
    const acctRateKey = `login_acct_${lowerAcc}`;
    const acctRate = checkRateLimit(acctRateKey, 15, 10 * 60 * 1000);
    if (!acctRate.allowed) {
      res.setHeader('Retry-After', String(acctRate.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: `该账号登录失败次数过多，已触发安全保护，请 ${acctRate.retryAfterSeconds} 秒后再试`,
        code: 'TOO_MANY_REQUESTS'
      });
    }

    const user = findUserByAccountOrUid(accountOrUid);
    const uidRateKey = user ? `login_uid_${user.uid}` : '';
    if (uidRateKey) {
      const uidRate = checkRateLimit(uidRateKey, 15, 10 * 60 * 1000);
      if (!uidRate.allowed) {
        res.setHeader('Retry-After', String(uidRate.retryAfterSeconds));
        return res.status(429).json({
          success: false,
          error: `该账号登录失败次数过多，已触发安全保护，请 ${uidRate.retryAfterSeconds} 秒后再试`,
          code: 'TOO_MANY_REQUESTS'
        });
      }
    }
    const isAdminCandidate = isProtectedAdminUser(user);

    // 纯 IP 维度累计登录失败熔断（跨所有目标账号共享 20 次 / 10 分钟，阻止多账号密码喷洒与事件循环耗尽；超管豁免防校园共享出口误锁）
    const ipFailKey = `login_ip_fail_${clientIp}`;
    if (!isAdminCandidate) {
      const ipFailStatus = isRateLimitExceeded(ipFailKey, 20);
      if (ipFailStatus.exceeded) {
        res.setHeader('Retry-After', String(ipFailStatus.retryAfterSeconds));
        return res.status(429).json({
          success: false,
          error: `当前网络登录失败次数过多，已触发安全保护，请 ${ipFailStatus.retryAfterSeconds} 秒后再试`,
          code: 'IP_LOGIN_SPRAY_LIMITED'
        });
      }
    }

    if (!isAdminCandidate && findActiveBanForDevice(deviceCtx)) {
      return res.status(403).json({
        success: false,
        error: '当前设备已被管理员封禁，禁止登录',
        code: 'DEVICE_BANNED'
      });
    }

    if (!isAdminCandidate && findActiveBanForIp(clientIp, { includeSharedProtect: false })) {
      return res.status(403).json({
        success: false,
        error: '当前网络 IP 已被管理员封禁，禁止登录',
        code: 'IP_BANNED'
      });
    }

    if (!user) {
      checkRateLimit(ipFailKey, 20, 10 * 60 * 1000);
      return res.status(401).json({ success: false, error: '账号或密码错误', code: 'INVALID_CREDENTIALS' });
    }

    const isValid = await verifyPasswordAsync(password, user.password_salt, user.password_hash);
    if (!isValid) {
      checkRateLimit(ipFailKey, 20, 10 * 60 * 1000);
      return res.status(401).json({ success: false, error: '账号或密码错误', code: 'INVALID_CREDENTIALS' });
    }

    if (user.is_banned === 1) {
      return res.status(403).json({ success: false, error: '该账号已被管理员封禁，无法登录', code: 'USER_BANNED' });
    }

    resetRateLimit(rateKey);
    resetRateLimit(acctRateKey);
    if (uidRateKey) {
      resetRateLimit(uidRateKey);
    }
    if (deviceCtx.deviceId) {
      resetRateLimit(`login_dev_${deviceCtx.deviceId}_${lowerAcc}`);
    }
    recordUserActivity(user.uid, true);
    touchUserIp(user.uid, clientIp, { force: true });
    touchUserDevice(user.uid, deviceCtx, { force: true });
    const ver = resolveUserVerification(user);

    const token = signToken({
      uid: user.uid,
      account: user.account,
      grade: user.grade,
      className: user.class_name,
      stage: 'full',
      tokenVersion: user.token_version ?? 1
    }, 30 * 86400);

    setAuthCookie(res, token, req);

    const following = getFollowingUids(user.uid);
    const followers = getFollowerUids(user.uid);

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
      followersCount: user.followers_count,
      followingCount: user.following_count,
      tweetsCount: user.tweets_count,
      isAdmin: isAdminCandidate,
      isSubAdmin: user.is_sub_admin === 1 && !isAdminCandidate,
      isMuted: user.is_muted === 1,
      isBanned: user.is_banned === 1,
      hideLikes: user.hide_likes === 1,
      hideBookmarks: user.hide_bookmarks === 1,
      reduceDuplicateRecs: user.reduce_duplicate_recs === 1
    };

    return res.status(200).json({
      success: true,
      token,
      user: userDto
    });
  } catch (error: any) {
    console.error('Login error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
