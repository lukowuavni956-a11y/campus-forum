// src/pages/api/users/phone/send-code.ts
// POST { phone, currentPassword? }：向待绑定的手机号发送短信验证码（换绑已有手机号时强制校验当前登录密码）
import type { NextApiRequest, NextApiResponse } from 'next';
import type Database from 'better-sqlite3';
import { getDb } from '@server/db';
import { authenticateActiveUser, enforceSameOriginWrite, verifyPasswordAsync } from '@server/auth';
import {
  checkRateLimit,
  enforceAntiScraper,
  getClientIp,
  resetRateLimit
} from '@server/rateLimit';
import { extractClientDeviceContext } from '@server/ipBan';
import { hashPhone, isPhoneBindingConfigured, normalizeCnMobile } from '@server/phone';
import { formatSmsFailureUserMessage, getSmsProvider } from '@server/sms';
import { isPhoneTakenByOther } from '@server/phoneBinding';
import {
  checkSendAllowed,
  createCode,
  discardCode,
  purgeOldCodes,
  SMS_CODE_TTL_MS,
  SMS_RESEND_COOLDOWN_MS
} from '@server/smsCode';

const PROBE_WINDOW_10M_MS = 10 * 60 * 1000;
const PROBE_WINDOW_24H_MS = 24 * 60 * 60 * 1000;
const PROBE_RETENTION_MS = 48 * 60 * 60 * 1000;
const NEW_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000;

const PHONE_PROBE_UID_10M_LIMIT = 5;
const PHONE_PROBE_UID_DISTINCT_10M_LIMIT = 3;
const PHONE_PROBE_UID_24H_LIMIT = 15;
const PHONE_PROBE_NEW_UID_24H_LIMIT = 8;
const PHONE_PROBE_UID_DISTINCT_24H_LIMIT = 5;
const PHONE_PROBE_NEW_UID_DISTINCT_24H_LIMIT = 3;
const PHONE_PROBE_IP_10M_LIMIT = 12;
const PHONE_PROBE_IP_24H_LIMIT = 40;
const PHONE_PROBE_DEV_10M_LIMIT = 6;

const probeInitializedDbs = new WeakSet<Database.Database>();

function ensurePhoneProbeTable(db: Database.Database): void {
  if (probeInitializedDbs.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS phone_probe_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uid TEXT NOT NULL,
      ip TEXT NOT NULL,
      device_id TEXT NOT NULL DEFAULT '',
      phone_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_phone_probe_uid_time
      ON phone_probe_attempts(uid, created_at);
    CREATE INDEX IF NOT EXISTS idx_phone_probe_ip_time
      ON phone_probe_attempts(ip, created_at);
    CREATE INDEX IF NOT EXISTS idx_phone_probe_dev_time
      ON phone_probe_attempts(device_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_phone_probe_time
      ON phone_probe_attempts(created_at);
  `);
  probeInitializedDbs.add(db);
}

function normalizeTsMs(val: unknown): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e11 ? Math.floor(n * 1000) : Math.floor(n);
}

function calcRetryAfterSec(oldestAt: number | null | undefined, windowMs: number, now: number): number {
  if (!oldestAt || !Number.isFinite(oldestAt) || oldestAt <= 0) {
    return Math.max(1, Math.ceil(windowMs / 1000));
  }
  return Math.max(1, Math.ceil((oldestAt + windowMs - now) / 1000));
}

type ProbeCheckResult =
  | { allowed: true }
  | { allowed: false; httpStatus: 429 | 503; code: string; error: string; retryAfterSeconds: number };

/**
 * 持久化滑动窗口反手机号枚举守卫：
 * 必须在查询 checkSendAllowed 与 isPhoneTakenByOther (PHONE_TAKEN) 之前原子执行并记账，
 * 阻断脚本利用 409 PHONE_TAKEN 零短信成本批量扫描全校已绑手机号。
 */
function checkAndRecordPhoneProbeGuard(
  db: Database.Database,
  opts: {
    uid: string;
    ip: string;
    deviceId: string;
    phoneHash: string;
    isNewUnbound: boolean;
    now?: number;
  }
): ProbeCheckResult {
  const now = opts.now ?? Date.now();
  const since10m = now - PROBE_WINDOW_10M_MS;
  const since24h = now - PROBE_WINDOW_24H_MS;

  try {
    ensurePhoneProbeTable(db);

    const tx = db.transaction((): ProbeCheckResult => {
      // 1. 按用户 10 分钟滑动窗口（最多 5 次）
      const uid10m = db
        .prepare(
          `SELECT COUNT(*) AS cnt, MIN(created_at) AS oldest
           FROM phone_probe_attempts
           WHERE uid = ? AND created_at > ?`
        )
        .get(opts.uid, since10m) as { cnt?: number; oldest?: number | null } | undefined;
      if (Number(uid10m?.cnt || 0) >= PHONE_PROBE_UID_10M_LIMIT) {
        const sec = calcRetryAfterSec(uid10m?.oldest, PROBE_WINDOW_10M_MS, now);
        return {
          allowed: false,
          httpStatus: 429,
          code: 'TOO_MANY_REQUESTS',
          error: `验证码请求过于频繁，请 ${sec} 秒后再试`,
          retryAfterSeconds: sec
        };
      }

      // 2. 按用户 10 分钟内不同手机号探测数上限（最多 3 个不同号码）
      const uidDistinct10m = db
        .prepare(
          `SELECT COUNT(DISTINCT phone_hash) AS cnt,
                  MAX(CASE WHEN phone_hash = ? THEN 1 ELSE 0 END) AS seen_curr,
                  MIN(created_at) AS oldest
           FROM phone_probe_attempts
           WHERE uid = ? AND created_at > ?`
        )
        .get(opts.phoneHash, opts.uid, since10m) as
        | { cnt?: number; seen_curr?: number; oldest?: number | null }
        | undefined;
      if (
        Number(uidDistinct10m?.seen_curr || 0) === 0 &&
        Number(uidDistinct10m?.cnt || 0) >= PHONE_PROBE_UID_DISTINCT_10M_LIMIT
      ) {
        const sec = calcRetryAfterSec(uidDistinct10m?.oldest, PROBE_WINDOW_10M_MS, now);
        return {
          allowed: false,
          httpStatus: 429,
          code: 'PHONE_PROBE_BLOCKED',
          error: `短时间内尝试的不同手机号过多，请 ${sec} 秒后再试`,
          retryAfterSeconds: sec
        };
      }

      // 3. 按用户 24 小时滚动窗口上限（新注册未绑号更严，防慢速持续枚举）
      const uid24hLimit = opts.isNewUnbound
        ? PHONE_PROBE_NEW_UID_24H_LIMIT
        : PHONE_PROBE_UID_24H_LIMIT;
      const uidDistinct24hLimit = opts.isNewUnbound
        ? PHONE_PROBE_NEW_UID_DISTINCT_24H_LIMIT
        : PHONE_PROBE_UID_DISTINCT_24H_LIMIT;
      const uid24h = db
        .prepare(
          `SELECT COUNT(*) AS cnt,
                  COUNT(DISTINCT phone_hash) AS distinct_cnt,
                  MAX(CASE WHEN phone_hash = ? THEN 1 ELSE 0 END) AS seen_curr,
                  MIN(created_at) AS oldest
           FROM phone_probe_attempts
           WHERE uid = ? AND created_at > ?`
        )
        .get(opts.phoneHash, opts.uid, since24h) as
        | { cnt?: number; distinct_cnt?: number; seen_curr?: number; oldest?: number | null }
        | undefined;
      if (Number(uid24h?.cnt || 0) >= uid24hLimit) {
        const sec = calcRetryAfterSec(uid24h?.oldest, PROBE_WINDOW_24H_MS, now);
        return {
          allowed: false,
          httpStatus: 429,
          code: 'TOO_MANY_REQUESTS',
          error: '24 小时内手机号验证请求次数已达上限，请稍后再试',
          retryAfterSeconds: sec
        };
      }
      if (
        Number(uid24h?.seen_curr || 0) === 0 &&
        Number(uid24h?.distinct_cnt || 0) >= uidDistinct24hLimit
      ) {
        const sec = calcRetryAfterSec(uid24h?.oldest, PROBE_WINDOW_24H_MS, now);
        return {
          allowed: false,
          httpStatus: 429,
          code: 'PHONE_PROBE_BLOCKED',
          error: '24 小时内尝试绑定的不同手机号数量过多，请稍后再试',
          retryAfterSeconds: sec
        };
      }

      // 4. 按设备指纹 10 分钟滑动窗口（阻断单机换小号探测）
      if (opts.deviceId) {
        const dev10m = db
          .prepare(
            `SELECT COUNT(*) AS cnt, MIN(created_at) AS oldest
             FROM phone_probe_attempts
             WHERE device_id = ? AND created_at > ?`
          )
          .get(opts.deviceId, since10m) as { cnt?: number; oldest?: number | null } | undefined;
        if (Number(dev10m?.cnt || 0) >= PHONE_PROBE_DEV_10M_LIMIT) {
          const sec = calcRetryAfterSec(dev10m?.oldest, PROBE_WINDOW_10M_MS, now);
          return {
            allowed: false,
            httpStatus: 429,
            code: 'TOO_MANY_REQUESTS',
            error: `当前设备验证码请求过于频繁，请 ${sec} 秒后再试`,
            retryAfterSeconds: sec
          };
        }
      }

      // 5. 按 IP 10 分钟（最多 12 次）及 24 小时（最多 40 次）滑动窗口
      if (opts.ip) {
        const ip10m = db
          .prepare(
            `SELECT COUNT(*) AS cnt, MIN(created_at) AS oldest
             FROM phone_probe_attempts
             WHERE ip = ? AND created_at > ?`
          )
          .get(opts.ip, since10m) as { cnt?: number; oldest?: number | null } | undefined;
        if (Number(ip10m?.cnt || 0) >= PHONE_PROBE_IP_10M_LIMIT) {
          const sec = calcRetryAfterSec(ip10m?.oldest, PROBE_WINDOW_10M_MS, now);
          return {
            allowed: false,
            httpStatus: 429,
            code: 'TOO_MANY_REQUESTS',
            error: `当前网络验证码请求过于频繁，请 ${sec} 秒后再试`,
            retryAfterSeconds: sec
          };
        }

        const ip24h = db
          .prepare(
            `SELECT COUNT(*) AS cnt, MIN(created_at) AS oldest
             FROM phone_probe_attempts
             WHERE ip = ? AND created_at > ?`
          )
          .get(opts.ip, since24h) as { cnt?: number; oldest?: number | null } | undefined;
        if (Number(ip24h?.cnt || 0) >= PHONE_PROBE_IP_24H_LIMIT) {
          const sec = calcRetryAfterSec(ip24h?.oldest, PROBE_WINDOW_24H_MS, now);
          return {
            allowed: false,
            httpStatus: 429,
            code: 'TOO_MANY_REQUESTS',
            error: '当前网络今日手机号验证请求次数过多，请稍后再试',
            retryAfterSeconds: sec
          };
        }
      }

      // 通过所有滑动窗口校验后立即记账，即使后续命中 409 PHONE_TAKEN 或冷却也会持久计次
      db.prepare(
        `INSERT INTO phone_probe_attempts (uid, ip, device_id, phone_hash, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(opts.uid, opts.ip || '', opts.deviceId || '', opts.phoneHash, now);

      return { allowed: true };
    });

    const result = tx.immediate();
    if (result.allowed && Math.random() < 0.05) {
      try {
        db.prepare('DELETE FROM phone_probe_attempts WHERE created_at < ?').run(
          now - PROBE_RETENTION_MS
        );
      } catch {}
    }
    return result;
  } catch (err) {
    console.error('[phone] Anti-probe guard DB error (fail-closed):', err);
    return {
      allowed: false,
      httpStatus: 503,
      code: 'PHONE_PROBE_GUARD_UNAVAILABLE',
      error: '安全频率校验服务暂时不可用，请稍后重试',
      retryAfterSeconds: 30
    };
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  if (!enforceSameOriginWrite(req, res, { allowBearerWithoutCookie: true })) {
    return;
  }

  if (!enforceAntiScraper(req, res, { category: 'auth', bucketKey: 'phone_send_code', maxPerMinute: 8 })) {
    return;
  }

  const provider = getSmsProvider();
  if (!isPhoneBindingConfigured() || !provider) {
    return res.status(503).json({ success: false, error: '手机号绑定功能暂未开放', code: 'PHONE_BINDING_DISABLED' });
  }

  try {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;
    const { user } = auth;

    const existingHash = typeof user.phone_hash === 'string' ? user.phone_hash.trim() : '';
    if (existingHash) {
      const currentPassword =
        typeof req.body?.currentPassword === 'string'
          ? req.body.currentPassword
          : typeof req.body?.password === 'string'
          ? req.body.password
          : '';
      if (!currentPassword) {
        return res.status(400).json({
          success: false,
          error: '更换已绑定手机号需先输入当前登录密码',
          code: 'PASSWORD_REQUIRED'
        });
      }
      const pwdRateKey = `phone_pwd_${user.uid}`;
      const pwdRate = checkRateLimit(pwdRateKey, 8, 5 * 60 * 1000);
      if (!pwdRate.allowed) {
        res.setHeader('Retry-After', String(pwdRate.retryAfterSeconds));
        return res.status(429).json({
          success: false,
          error: `密码尝试过于频繁，请 ${pwdRate.retryAfterSeconds} 秒后再试`,
          code: 'TOO_MANY_REQUESTS'
        });
      }
      if (!(await verifyPasswordAsync(currentPassword, user.password_salt, user.password_hash))) {
        return res.status(400).json({
          success: false,
          error: '当前登录密码不正确',
          code: 'INVALID_PASSWORD'
        });
      }
      resetRateLimit(pwdRateKey);
    }

    const phone = normalizeCnMobile(req.body?.phone);
    if (!phone) {
      return res.status(400).json({ success: false, error: '请输入正确的 11 位中国大陆手机号', code: 'INVALID_PHONE' });
    }

    const phoneHash = hashPhone(phone);
    if (existingHash && existingHash === phoneHash) {
      return res.status(400).json({ success: false, error: '该手机号已绑定到当前账号', code: 'PHONE_ALREADY_BOUND_SELF' });
    }

    const db = getDb();
    const ip = getClientIp(req);
    const deviceCtx = extractClientDeviceContext(req, res);
    const now = Date.now();
    const createdAtMs = normalizeTsMs(user.created_at);
    const isNewUnbound =
      !existingHash && (createdAtMs <= 0 || now - createdAtMs < NEW_ACCOUNT_AGE_MS);

    // 持久化 SQLite 滑动窗口反探测守卫：必须在 checkSendAllowed 与 PHONE_TAKEN 查询之前执行并记账
    const probeGuard = checkAndRecordPhoneProbeGuard(db, {
      uid: user.uid,
      ip,
      deviceId: deviceCtx.deviceId || '',
      phoneHash,
      isNewUnbound,
      now
    });
    if (!probeGuard.allowed) {
      res.setHeader('Retry-After', String(probeGuard.retryAfterSeconds));
      return res.status(probeGuard.httpStatus).json({
        success: false,
        error: probeGuard.error,
        code: probeGuard.code,
        retryAfterSeconds: probeGuard.retryAfterSeconds
      });
    }

    const check = checkSendAllowed(db, { phoneHash, uid: user.uid, ip });
    if (!check.allowed) {
      res.setHeader('Retry-After', String(check.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: check.error,
        code: check.code,
        retryAfterSeconds: check.retryAfterSeconds
      });
    }

    if (isPhoneTakenByOther(db, phoneHash, user.uid)) {
      return res.status(409).json({ success: false, error: '该手机号已被其他账号绑定', code: 'PHONE_TAKEN' });
    }

    const issued = createCode(db, { phoneHash, uid: user.uid, ip, purpose: 'bind' });
    const ttlMinutes = Math.round(SMS_CODE_TTL_MS / 60000);
    const result = await provider.sendVerificationCode(phone, issued.code, ttlMinutes);

    if (!result.ok) {
      discardCode(db, issued.id);
      console.error(`[phone] 短信发送失败 uid=${user.uid} provider=${provider.name}: ${result.error}`);
      const isAdminUser = Boolean(user.is_admin) || user.uid === '10000001';
      return res.status(502).json({
        success: false,
        error: formatSmsFailureUserMessage(result.error, isAdminUser),
        code: 'SMS_SEND_FAILED'
      });
    }

    if (Math.random() < 0.05) {
      try {
        purgeOldCodes(db);
      } catch {}
    }

    return res.status(200).json({
      success: true,
      cooldownSeconds: Math.round(SMS_RESEND_COOLDOWN_MS / 1000),
      expiresInSeconds: Math.round(SMS_CODE_TTL_MS / 1000)
    });
  } catch (error) {
    console.error('Phone send-code error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
