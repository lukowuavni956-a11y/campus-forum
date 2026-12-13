// src/lib/server/smsCode.ts
// 短信验证码的签发、限流与校验（存储于 SQLite，仅保存验证码哈希）
import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { hashSmsCode } from './phone';

/** bind：绑定 / 更换手机号；reset_password：通过已绑定手机号修改登录密码；reset_e2ee_pin：重置忘记的 E2EE PIN 码。不同用途的验证码互不通用 */
export type SmsPurpose = 'bind' | 'reset_password' | 'reset_e2ee_pin';

export const SMS_CODE_LENGTH = 6;
export const SMS_CODE_TTL_MS = 5 * 60 * 1000;
export const SMS_RESEND_COOLDOWN_MS = 60 * 1000;
export const SMS_MAX_VERIFY_ATTEMPTS = 5;
export const SMS_DAILY_LIMIT_PER_PHONE = 10;
export const SMS_HOURLY_LIMIT_PER_USER = 5;
export const SMS_HOURLY_LIMIT_PER_IP = 20;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** 只依赖 prepare().get/run/all，便于测试时替换为其他 SQLite 驱动 */
type Db = Pick<Database.Database, 'prepare'>;

export type SendDenyCode =
  | 'SMS_COOLDOWN'
  | 'SMS_PHONE_DAILY_LIMIT'
  | 'SMS_USER_HOURLY_LIMIT'
  | 'SMS_IP_HOURLY_LIMIT';

export type SendCheckResult =
  | { allowed: true }
  | { allowed: false; code: SendDenyCode; error: string; retryAfterSeconds: number };

function countSince(db: Db, column: 'phone_hash' | 'uid' | 'request_ip', value: string, since: number): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM sms_verification_codes WHERE ${column} = ? AND created_at > ?`)
    .get(value, since) as { n: number } | undefined;
  return Number(row?.n || 0);
}

function oldestSince(
  db: Db,
  column: 'phone_hash' | 'uid' | 'request_ip',
  value: string,
  since: number
): number | null {
  const row = db
    .prepare(
      `SELECT MIN(created_at) AS t FROM sms_verification_codes WHERE ${column} = ? AND created_at > ?`
    )
    .get(value, since) as { t: number | null } | undefined;
  return row?.t ?? null;
}

function retryAfter(oldest: number | null, windowMs: number, now: number): number {
  if (!oldest) return Math.ceil(windowMs / 1000);
  return Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
}

/**
 * 发送前检查限流（基于数据库计数，进程重启不清零，防止短信费用被刷）
 */
export function checkSendAllowed(
  db: Db,
  opts: { phoneHash: string; uid: string; ip: string; now?: number }
): SendCheckResult {
  const now = opts.now ?? Date.now();

  const last = db
    .prepare('SELECT MAX(created_at) AS t FROM sms_verification_codes WHERE phone_hash = ?')
    .get(opts.phoneHash) as { t: number | null } | undefined;
  if (last?.t && now - last.t < SMS_RESEND_COOLDOWN_MS) {
    const sec = Math.max(1, Math.ceil((last.t + SMS_RESEND_COOLDOWN_MS - now) / 1000));
    return { allowed: false, code: 'SMS_COOLDOWN', error: `验证码发送过于频繁，请 ${sec} 秒后再试`, retryAfterSeconds: sec };
  }

  if (countSince(db, 'phone_hash', opts.phoneHash, now - DAY_MS) >= SMS_DAILY_LIMIT_PER_PHONE) {
    const sec = retryAfter(oldestSince(db, 'phone_hash', opts.phoneHash, now - DAY_MS), DAY_MS, now);
    return { allowed: false, code: 'SMS_PHONE_DAILY_LIMIT', error: '该手机号今日获取验证码次数已达上限，请明天再试', retryAfterSeconds: sec };
  }

  if (countSince(db, 'uid', opts.uid, now - HOUR_MS) >= SMS_HOURLY_LIMIT_PER_USER) {
    const sec = retryAfter(oldestSince(db, 'uid', opts.uid, now - HOUR_MS), HOUR_MS, now);
    return { allowed: false, code: 'SMS_USER_HOURLY_LIMIT', error: '获取验证码次数过多，请稍后再试', retryAfterSeconds: sec };
  }

  if (opts.ip && countSince(db, 'request_ip', opts.ip, now - HOUR_MS) >= SMS_HOURLY_LIMIT_PER_IP) {
    const sec = retryAfter(oldestSince(db, 'request_ip', opts.ip, now - HOUR_MS), HOUR_MS, now);
    return { allowed: false, code: 'SMS_IP_HOURLY_LIMIT', error: '当前网络获取验证码次数过多，请稍后再试', retryAfterSeconds: sec };
  }

  return { allowed: true };
}

export function generateNumericCode(length = SMS_CODE_LENGTH): string {
  let code = '';
  for (let i = 0; i < length; i++) code += String(crypto.randomInt(0, 10));
  return code;
}

/**
 * 签发新验证码：作废该手机号 + 用途 + 用户下所有旧的未使用验证码，写入新记录。
 * 返回明文验证码（仅用于交给短信服务商发送，不落库）。
 */
export function createCode(
  db: Db,
  opts: { phoneHash: string; uid: string; ip: string; purpose: SmsPurpose; now?: number; code?: string }
): { id: number; code: string; expiresAt: number } {
  const now = opts.now ?? Date.now();
  const code = opts.code ?? generateNumericCode();
  const expiresAt = now + SMS_CODE_TTL_MS;

  db.prepare(
    `UPDATE sms_verification_codes SET consumed_at = ?
     WHERE phone_hash = ? AND purpose = ? AND uid = ? AND consumed_at IS NULL`
  ).run(now, opts.phoneHash, opts.purpose, opts.uid);

  const info = db
    .prepare(
      `INSERT INTO sms_verification_codes
         (phone_hash, purpose, uid, code_hash, request_ip, attempts, created_at, expires_at, consumed_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL)`
    )
    .run(opts.phoneHash, opts.purpose, opts.uid, hashSmsCode(opts.phoneHash, code), opts.ip || null, now, expiresAt);

  return { id: Number(info.lastInsertRowid), code, expiresAt };
}

/** 短信发送失败时删除记录，避免占用用户的冷却与次数额度 */
export function discardCode(db: Db, id: number): void {
  db.prepare('DELETE FROM sms_verification_codes WHERE id = ?').run(id);
}

export type VerifyFailCode = 'CODE_NOT_FOUND' | 'CODE_EXPIRED' | 'CODE_TOO_MANY_ATTEMPTS' | 'CODE_INVALID';

export type VerifyResult =
  | { ok: true }
  | { ok: false; code: VerifyFailCode; error: string; remainingAttempts?: number };

/**
 * 校验并消费验证码：仅最新一条有效；过期、错误超过 5 次即作废；校验成功后立即失效（一次性）。
 */
export function verifyAndConsumeCode(
  db: Db,
  opts: { phoneHash: string; uid: string; purpose: SmsPurpose; code: string; now?: number }
): VerifyResult {
  const now = opts.now ?? Date.now();
  const input = String(opts.code || '').trim();

  const row = db
    .prepare(
      `SELECT id, code_hash, attempts, expires_at FROM sms_verification_codes
       WHERE phone_hash = ? AND purpose = ? AND uid = ? AND consumed_at IS NULL
       ORDER BY created_at DESC, id DESC LIMIT 1`
    )
    .get(opts.phoneHash, opts.purpose, opts.uid) as
    | { id: number; code_hash: string; attempts: number; expires_at: number }
    | undefined;

  if (!row) {
    return { ok: false, code: 'CODE_NOT_FOUND', error: '请先获取验证码' };
  }
  if (row.expires_at <= now) {
    return { ok: false, code: 'CODE_EXPIRED', error: '验证码已过期，请重新获取' };
  }
  if (row.attempts >= SMS_MAX_VERIFY_ATTEMPTS) {
    return { ok: false, code: 'CODE_TOO_MANY_ATTEMPTS', error: '验证码错误次数过多，请重新获取' };
  }

  const expected = Buffer.from(row.code_hash, 'hex');
  const actual = Buffer.from(hashSmsCode(opts.phoneHash, input), 'hex');
  const matched =
    /^\d{6}$/.test(input) && expected.length === actual.length && crypto.timingSafeEqual(expected, actual);

  if (!matched) {
    const attempts = row.attempts + 1;
    db.prepare('UPDATE sms_verification_codes SET attempts = ? WHERE id = ?').run(attempts, row.id);
    const remaining = Math.max(0, SMS_MAX_VERIFY_ATTEMPTS - attempts);
    if (remaining === 0) {
      return { ok: false, code: 'CODE_TOO_MANY_ATTEMPTS', error: '验证码错误次数过多，请重新获取', remainingAttempts: 0 };
    }
    return { ok: false, code: 'CODE_INVALID', error: `验证码不正确，还可尝试 ${remaining} 次`, remainingAttempts: remaining };
  }

  db.prepare('UPDATE sms_verification_codes SET consumed_at = ? WHERE id = ?').run(now, row.id);
  return { ok: true };
}

/** 清理 7 天前的验证码记录，控制表体积 */
export function purgeOldCodes(db: Db, now = Date.now()): void {
  db.prepare('DELETE FROM sms_verification_codes WHERE created_at < ?').run(now - 7 * DAY_MS);
}
