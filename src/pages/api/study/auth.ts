// src/pages/api/study/auth.ts
import { isProtectedAdminUser } from '@server/adminAuth';
import {
  clearAuthCookie,
  enforceSameOriginWrite,
  getAuthenticatedUser,
  markUserOffline,
  setAuthCookie,
  signToken,
  verifyPasswordAsync
} from '@server/auth';
import { getDb } from '@server/db';
import {
  findUserByAccountOrUid,
  recordUserActivity
} from '@server/dao/userDao';
import {
  extractClientDeviceContext,
  findActiveBanForDevice,
  findActiveBanForIp,
  touchUserDevice,
  touchUserIp
} from '@server/ipBan';
import {
  checkRateLimit,
  enforceAntiScraper,
  getClientIp,
  isRateLimitExceeded,
  resetRateLimit
} from '@server/rateLimit';
import {
  applyStudyCors,
  authenticateStudyUser,
  buildStudyUserProfile
} from '@server/studyCors';
import type { NextApiRequest, NextApiResponse } from 'next';

interface StudyAuthBody {
  action?: unknown;
  clearForumCookie?: unknown;
  accountOrUid?: unknown;
  username?: unknown;
  account?: unknown;
  password?: unknown;
  syncForumCookie?: unknown;
}

function readSafeBody(raw: unknown): StudyAuthBody {
  if (raw && typeof raw === 'object') return raw as StudyAuthBody;
  return {};
}

function pickFirstString(...candidates: unknown[]): string {
  for (const item of candidates)
    if (typeof item === 'string' && item.trim().length > 0) return item.trim();
  return '';
}

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (applyStudyCors(req, res)) return;

  // 1. GET：探测当前校园论坛登录态或校验 Campus Study 通行证（0 存储，仅做身份核验与模型档位同步）
  if (req.method === 'GET') {
    const isProbe = req.query.mode === 'probe';
    const active = authenticateStudyUser(req, res, { probe: isProbe });
    if (!active) return;

    const token = signToken(
      {
        uid: active.user.uid,
        account: active.user.account,
        grade: active.user.grade,
        className: active.user.class_name,
        stage: 'full',
        tokenVersion: active.user.token_version ?? 1
      },
      30 * 86400
    );

    res.status(200).json({
      success: true,
      authenticated: true,
      token,
      user: buildStudyUserProfile(active.user)
    });
    return;
  }

  // 2. POST：支持账号/UID+密码直登，或退出登录
  if (req.method === 'POST') {
    if (!enforceSameOriginWrite(req, res)) return;

    const body = readSafeBody(req.body);
    const action = typeof body.action === 'string' && body.action.trim() ? body.action.trim() : 'login';
    if (action === 'logout') {
      if (body.clearForumCookie === true) {
        const session = getAuthenticatedUser(req, { skipActivityTouch: true });
        if (session?.uid) {
          const now = Date.now();
          try {
            getDb()
              .prepare(
                'UPDATE users SET token_version = COALESCE(token_version, 1) + 1, last_seen_at = ?, updated_at = ? WHERE uid = ?'
              )
              .run(now, now, session.uid);
          } catch (err) {
            console.error('[study/auth] Failed to increment token_version on logout:', err);
          }
          markUserOffline(session.uid);
        }
        clearAuthCookie(res, req);
      }
      res.status(200).json({ success: true });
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
    const accountOrUid = pickFirstString(body.accountOrUid, body.username, body.account);
    const password = body.password;

    if (!accountOrUid) {
      res.status(400).json({
        success: false,
        error: '请输入校园论坛账号或 UID',
        code: 'VALIDATION_FAILED'
      });
      return;
    }
    if (!password || typeof password !== 'string') {
      res.status(400).json({
        success: false,
        error: '请输入密码',
        code: 'VALIDATION_FAILED'
      });
      return;
    }

    const clientIp = getClientIp(req);
    const deviceCtx = extractClientDeviceContext(req, res);
    const lowerAcc = accountOrUid.toLowerCase();
    const rateKey = `study_login_${clientIp}_${lowerAcc}`;
    const rateStatus = checkRateLimit(rateKey, 10, 5 * 60 * 1000);
    if (!rateStatus.allowed) {
      res.status(429).json({
        success: false,
        error: `登录尝试过于频繁，请 ${rateStatus.retryAfterSeconds} 秒后再试`,
        code: 'TOO_MANY_REQUESTS'
      });
      return;
    }

    if (deviceCtx.deviceId) {
      const devRateKey = `study_login_dev_${deviceCtx.deviceId}_${lowerAcc}`;
      const devRate = checkRateLimit(devRateKey, 10, 5 * 60 * 1000);
      if (!devRate.allowed) {
        res.status(429).json({
          success: false,
          error: `当前设备登录尝试过于频繁，请 ${devRate.retryAfterSeconds} 秒后再试`,
          code: 'TOO_MANY_REQUESTS'
        });
        return;
      }
    }

    const acctRateKey = `login_acct_${lowerAcc}`;
    const acctRate = checkRateLimit(acctRateKey, 15, 10 * 60 * 1000);
    if (!acctRate.allowed) {
      res.setHeader('Retry-After', String(acctRate.retryAfterSeconds));
      res.status(429).json({
        success: false,
        error: `该账号登录失败次数过多，已触发安全保护，请 ${acctRate.retryAfterSeconds} 秒后再试`,
        code: 'TOO_MANY_REQUESTS'
      });
      return;
    }

    const user = findUserByAccountOrUid(accountOrUid);
    const uidRateKey = user ? `login_uid_${user.uid}` : '';
    if (uidRateKey) {
      const uidRate = checkRateLimit(uidRateKey, 15, 10 * 60 * 1000);
      if (!uidRate.allowed) {
        res.setHeader('Retry-After', String(uidRate.retryAfterSeconds));
        res.status(429).json({
          success: false,
          error: `该账号登录失败次数过多，已触发安全保护，请 ${uidRate.retryAfterSeconds} 秒后再试`,
          code: 'TOO_MANY_REQUESTS'
        });
        return;
      }
    }
    const isAdminCandidate = isProtectedAdminUser(user);

    // 纯 IP 维度累计登录失败熔断（与 /api/auth/login 共享 20 次 / 10 分钟，阻断多账号密码喷洒）
    const ipFailKey = `login_ip_fail_${clientIp}`;
    if (!isAdminCandidate) {
      const ipFailStatus = isRateLimitExceeded(ipFailKey, 20);
      if (ipFailStatus.exceeded) {
        res.setHeader('Retry-After', String(ipFailStatus.retryAfterSeconds));
        res.status(429).json({
          success: false,
          error: `当前网络登录失败次数过多，已触发安全保护，请 ${ipFailStatus.retryAfterSeconds} 秒后再试`,
          code: 'IP_LOGIN_SPRAY_LIMITED'
        });
        return;
      }
    }

    if (!isAdminCandidate && findActiveBanForDevice(deviceCtx)) {
      res.status(403).json({
        success: false,
        error: '当前设备已被管理员封禁，禁止使用 Campus Study',
        code: 'DEVICE_BANNED'
      });
      return;
    }
    if (!isAdminCandidate && findActiveBanForIp(clientIp, { includeSharedProtect: false })) {
      res.status(403).json({
        success: false,
        error: '当前网络 IP 已被管理员封禁，禁止使用 Campus Study',
        code: 'IP_BANNED'
      });
      return;
    }

    const isPasswordValid = user
      ? await verifyPasswordAsync(password, user.password_salt, user.password_hash)
      : false;
    if (!user || !isPasswordValid) {
      checkRateLimit(ipFailKey, 20, 10 * 60 * 1000);
      res.status(401).json({
        success: false,
        error: '论坛账号或密码错误',
        code: 'INVALID_CREDENTIALS'
      });
      return;
    }

    if (user.is_banned === 1) {
      res.status(403).json({
        success: false,
        error: '该论坛账号已被管理员封禁，禁止使用 Campus Study',
        code: 'USER_BANNED'
      });
      return;
    }

    resetRateLimit(rateKey);
    resetRateLimit(acctRateKey);
    if (uidRateKey) resetRateLimit(uidRateKey);
    if (deviceCtx.deviceId) resetRateLimit(`study_login_dev_${deviceCtx.deviceId}_${lowerAcc}`);
    recordUserActivity(user.uid, true);
    touchUserIp(user.uid, clientIp, { force: true });
    touchUserDevice(user.uid, deviceCtx, { force: true });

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

    if (body.syncForumCookie !== false) setAuthCookie(res, token, req);

    res.status(200).json({
      success: true,
      authenticated: true,
      token,
      user: buildStudyUserProfile(user)
    });
    return;
    } catch (error) {
      console.error('[study/auth] Login error:', error);
      res.status(500).json({
        success: false,
        error: '服务器内部错误',
        code: 'INTERNAL_SERVER_ERROR'
      });
      return;
    }
  }

  res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
