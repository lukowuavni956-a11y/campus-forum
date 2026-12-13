// src/lib/server/phoneBinding.ts
// 用户手机号绑定 / 解绑的数据操作（不含事务，由调用方决定事务边界）
import type Database from 'better-sqlite3';
import { encryptPhone, maskPhone } from './phone';

type Db = Pick<Database.Database, 'prepare'>;

export interface PhoneBindingInfo {
  phoneBound: boolean;
  phoneMasked: string | null;
  phoneBoundAt: number | null;
}

export const PHONE_SECURITY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

declare global {
  // eslint-disable-next-line no-var
  var __campusPhoneChangedUidMap: Map<string, number> | undefined;
}

function getPhoneChangedUidMap(): Map<string, number> {
  if (!globalThis.__campusPhoneChangedUidMap) {
    globalThis.__campusPhoneChangedUidMap = new Map<string, number>();
  }
  return globalThis.__campusPhoneChangedUidMap;
}

function markPhoneReboundOrUnbound(uid: string, now: number): void {
  if (!uid) return;
  const map = getPhoneChangedUidMap();
  map.set(uid, now);
  if (map.size > 5000) {
    for (const [k, ts] of map.entries()) {
      if (now - ts > PHONE_SECURITY_COOLDOWN_MS) {
        map.delete(k);
      }
    }
  }
}

function normalizeTimestampMs(val: unknown): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e11 ? Math.floor(n * 1000) : Math.floor(n);
}

/**
 * 手机号绑定/换绑 24 小时安全冷却期检查：
 * - 若 phone_bound_at 距今不足 24 小时，且非新建 24 小时内首次绑定手机号的账号，
 *   拒绝通过短信免原密码改密或免密重置 E2EE PIN，阻断短暂会话劫持换绑夺号链。
 */
export function checkPhoneSecurityCooldown(
  user:
    | {
        uid?: string | null;
        phone_bound_at?: number | null;
        created_at?: number | null;
      }
    | null
    | undefined,
  now = Date.now()
): { allowed: true } | { allowed: false; retryAfterSeconds: number; error: string } {
  if (!user) return { allowed: true };
  const boundAtMs = normalizeTimestampMs(user.phone_bound_at);
  if (boundAtMs <= 0) return { allowed: true };

  const elapsed = now - boundAtMs;
  if (elapsed >= PHONE_SECURITY_COOLDOWN_MS) {
    return { allowed: true };
  }

  const createdAtMs = normalizeTimestampMs(user.created_at);
  const cleanUid = typeof user.uid === 'string' ? user.uid.trim() : '';
  const lastChangedAt = cleanUid ? getPhoneChangedUidMap().get(cleanUid) || 0 : 0;
  const wasChangedOrUnbound =
    lastChangedAt > 0 && now - lastChangedAt < PHONE_SECURITY_COOLDOWN_MS;

  const isNewAccountFirstBind =
    !wasChangedOrUnbound &&
    createdAtMs > 0 &&
    now - createdAtMs < PHONE_SECURITY_COOLDOWN_MS &&
    boundAtMs >= createdAtMs - 60_000;

  if (isNewAccountFirstBind) {
    return { allowed: true };
  }

  const remainingMs = Math.max(1000, PHONE_SECURITY_COOLDOWN_MS - Math.max(0, elapsed));
  const retryAfterSeconds = Math.ceil(remainingMs / 1000);
  const hoursLeft = Math.max(1, Math.ceil(remainingMs / (3600 * 1000)));
  return {
    allowed: false,
    retryAfterSeconds,
    error: `手机号新近绑定或更换未满 24 小时，当前处于安全保护冷却期（约剩 ${hoursLeft} 小时），暂不支持免原密码操作，请使用当前登录密码验证或稍后再试`
  };
}

export function toPhoneBindingInfo(u: {
  phone_hash?: string | null;
  phone_masked?: string | null;
  phone_bound_at?: number | null;
} | null | undefined): PhoneBindingInfo {
  const cleanHash = typeof u?.phone_hash === 'string' ? u.phone_hash.trim() : '';
  const bound = cleanHash.length > 0;
  return {
    phoneBound: bound,
    phoneMasked: bound ? u?.phone_masked || null : null,
    phoneBoundAt: bound ? u?.phone_bound_at ?? null : null
  };
}

/** 该手机号是否已被「其他」账号绑定 */
export function isPhoneTakenByOther(db: Db, phoneHash: string, uid: string): boolean {
  const cleanHash = typeof phoneHash === 'string' ? phoneHash.trim() : '';
  if (!cleanHash) return false;
  const row = db
    .prepare('SELECT uid FROM users WHERE phone_hash = ? LIMIT 1')
    .get(cleanHash) as { uid: string } | undefined;
  return Boolean(row && row.uid !== uid);
}

export type BindResult = { ok: true; info: PhoneBindingInfo } | { ok: false; code: 'PHONE_TAKEN' | 'USER_NOT_FOUND' };

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return (
    e?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    e?.code === 'SQLITE_CONSTRAINT' ||
    /UNIQUE constraint failed/i.test(String(e?.message || ''))
  );
}

/** 写入绑定（首次绑定或更换）；唯一索引兜底防并发抢绑 */
export function bindPhoneToUser(
  db: Db,
  opts: { uid: string; phone: string; phoneHash: string; now?: number }
): BindResult {
  const cleanHash = typeof opts.phoneHash === 'string' ? opts.phoneHash.trim() : '';
  if (!cleanHash) {
    throw new Error('[phoneBinding] Invalid empty phoneHash');
  }
  const now = opts.now ?? Date.now();
  const prevRow = db
    .prepare('SELECT phone_hash FROM users WHERE uid = ? LIMIT 1')
    .get(opts.uid) as { phone_hash?: string | null } | undefined;
  if (!prevRow) {
    return { ok: false, code: 'USER_NOT_FOUND' };
  }
  const hadPreviousPhone =
    typeof prevRow.phone_hash === 'string' && prevRow.phone_hash.trim().length > 0;

  if (isPhoneTakenByOther(db, cleanHash, opts.uid)) {
    return { ok: false, code: 'PHONE_TAKEN' };
  }
  const masked = maskPhone(opts.phone);
  try {
    const info = db
      .prepare(
        `UPDATE users
         SET phone_hash = ?, phone_enc = ?, phone_masked = ?, phone_bound_at = ?, updated_at = ?
         WHERE uid = ?`
      )
      .run(cleanHash, encryptPhone(opts.phone), masked, now, now, opts.uid);
    if (Number(info.changes) === 0) {
      return { ok: false, code: 'USER_NOT_FOUND' };
    }
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, code: 'PHONE_TAKEN' };
    throw err;
  }
  if (hadPreviousPhone) {
    markPhoneReboundOrUnbound(opts.uid, now);
  }
  return { ok: true, info: { phoneBound: true, phoneMasked: masked, phoneBoundAt: now } };
}

/** 解绑：彻底清除手机号密文、哈希与脱敏值 */
export function unbindPhoneFromUser(db: Db, uid: string, now = Date.now()): boolean {
  const info = db
    .prepare(
      `UPDATE users
       SET phone_hash = NULL, phone_enc = NULL, phone_masked = NULL, phone_bound_at = NULL, updated_at = ?
       WHERE uid = ? AND phone_hash IS NOT NULL`
    )
    .run(now, uid);
  const changed = Number(info.changes) > 0;
  if (changed) {
    markPhoneReboundOrUnbound(uid, now);
  }
  return changed;
}
