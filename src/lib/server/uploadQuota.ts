// src/lib/server/uploadQuota.ts
// SQLite-persisted rolling 24h per-user upload quota to protect disk space from storage exhaustion.
import type Database from 'better-sqlite3';
import { getDb } from './db';
import { isProtectedAdminUser } from './adminAuth';
import { toPhoneBindingInfo } from './phoneBinding';
import type { UserEntity } from './types/db';

export const UPLOAD_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
export const UPLOAD_NEW_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000;
export const UPLOAD_LEDGER_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export const REGULAR_MAX_UPLOADS_24H = 60;
export const REGULAR_MAX_BYTES_24H = 150 * 1024 * 1024; // 150 MB

export const NEW_UNBOUND_MAX_UPLOADS_24H = 15;
export const NEW_UNBOUND_MAX_BYTES_24H = 40 * 1024 * 1024; // 40 MB

export type UploadQuotaTier = 'admin' | 'regular' | 'new_unbound';

export interface UploadQuotaPolicy {
  tier: UploadQuotaTier;
  exempt: boolean;
  maxCount: number;
  maxBytes: number;
  windowMs: number;
}

export interface UploadQuotaUsage {
  usedCount: number;
  usedBytes: number;
  oldestAt: number | null;
}

export type UploadQuotaCheckResult =
  | {
      allowed: true;
      policy: UploadQuotaPolicy;
      usedCount: number;
      usedBytes: number;
      remainingCount: number;
      remainingBytes: number;
    }
  | {
      allowed: false;
      httpStatus: 429 | 503;
      code: 'UPLOAD_QUOTA_EXCEEDED' | 'UPLOAD_QUOTA_UNAVAILABLE';
      error: string;
      retryAfterSeconds: number;
      policy: UploadQuotaPolicy;
      usedCount: number;
      usedBytes: number;
      remainingCount: number;
      remainingBytes: number;
    };

export type UploadQuotaReservationResult =
  | {
      allowed: true;
      ledgerId: number | null;
      policy: UploadQuotaPolicy;
      usedCount: number;
      usedBytes: number;
      remainingCount: number;
      remainingBytes: number;
    }
  | Extract<UploadQuotaCheckResult, { allowed: false }>;

const initializedDbs = new WeakSet<Database.Database>();

export function ensureUploadLedgerTable(db: Database.Database): void {
  if (initializedDbs.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_upload_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uid TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      upload_type TEXT NOT NULL DEFAULT 'post',
      mime_type TEXT NOT NULL DEFAULT '',
      filename TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_upload_ledger_uid_time
      ON user_upload_ledger(uid, created_at);
    CREATE INDEX IF NOT EXISTS idx_user_upload_ledger_time
      ON user_upload_ledger(created_at);
  `);
  initializedDbs.add(db);
}

function normalizeTimestampMs(val: unknown): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e11 ? Math.floor(n * 1000) : Math.floor(n);
}

function formatMb(bytes: number): string {
  const mb = Math.max(0, bytes) / (1024 * 1024);
  if (mb >= 10) return mb.toFixed(1);
  return mb.toFixed(2);
}

export function resolveUploadQuotaPolicy(
  user: Pick<
    UserEntity,
    'uid' | 'account' | 'is_admin' | 'phone_hash' | 'phone_masked' | 'phone_bound_at' | 'created_at'
  >,
  nowMs = Date.now()
): UploadQuotaPolicy {
  if (isProtectedAdminUser(user)) {
    return {
      tier: 'admin',
      exempt: true,
      maxCount: Number.MAX_SAFE_INTEGER,
      maxBytes: Number.MAX_SAFE_INTEGER,
      windowMs: UPLOAD_QUOTA_WINDOW_MS
    };
  }

  const phoneBound = toPhoneBindingInfo(user).phoneBound;
  const createdAtMs = normalizeTimestampMs(user.created_at);
  const isNewUnbound =
    !phoneBound && (createdAtMs <= 0 || nowMs - createdAtMs < UPLOAD_NEW_ACCOUNT_AGE_MS);

  if (isNewUnbound) {
    return {
      tier: 'new_unbound',
      exempt: false,
      maxCount: NEW_UNBOUND_MAX_UPLOADS_24H,
      maxBytes: NEW_UNBOUND_MAX_BYTES_24H,
      windowMs: UPLOAD_QUOTA_WINDOW_MS
    };
  }

  return {
    tier: 'regular',
    exempt: false,
    maxCount: REGULAR_MAX_UPLOADS_24H,
    maxBytes: REGULAR_MAX_BYTES_24H,
    windowMs: UPLOAD_QUOTA_WINDOW_MS
  };
}

function queryWindowUsage(
  db: Database.Database,
  uid: string,
  nowMs: number,
  windowMs: number
): UploadQuotaUsage {
  const since = nowMs - windowMs;
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(bytes), 0) AS total_bytes, MIN(created_at) AS oldest_at
       FROM user_upload_ledger
       WHERE uid = ? AND created_at > ?`
    )
    .get(uid, since) as { cnt?: number; total_bytes?: number; oldest_at?: number | null } | undefined;

  return {
    usedCount: Math.max(0, Number(row?.cnt || 0)),
    usedBytes: Math.max(0, Number(row?.total_bytes || 0)),
    oldestAt: typeof row?.oldest_at === 'number' && Number.isFinite(row.oldest_at) ? row.oldest_at : null
  };
}

function computeRetryAfterSeconds(oldestAt: number | null, windowMs: number, nowMs: number): number {
  if (!oldestAt || oldestAt <= 0) return 3600;
  return Math.max(1, Math.ceil((oldestAt + windowMs - nowMs) / 1000));
}

export function formatUploadQuotaExceededMessage(
  policy: UploadQuotaPolicy,
  reason: 'count' | 'bytes',
  usage: { usedCount: number; usedBytes: number }
): string {
  const maxMb = Math.round(policy.maxBytes / (1024 * 1024));
  const usedMb = formatMb(usage.usedBytes);

  if (policy.tier === 'new_unbound') {
    if (reason === 'count') {
      return `新注册未绑定手机号账号 24 小时内最多上传 ${policy.maxCount} 个文件（当前已用 ${usage.usedCount}/${policy.maxCount}）。前往「设置 -> 手机绑定」绑定手机号可立即提升至 ${REGULAR_MAX_UPLOADS_24H} 个 / ${Math.round(
        REGULAR_MAX_BYTES_24H / (1024 * 1024)
      )} MB，或稍后再试。`;
    }
    return `新注册未绑定手机号账号 24 小时内上传总容量上限为 ${maxMb} MB（当前已用 ${usedMb} MB）。前往「设置 -> 手机绑定」绑定手机号可立即提升至 ${Math.round(
      REGULAR_MAX_BYTES_24H / (1024 * 1024)
    )} MB，或稍后再试。`;
  }

  if (reason === 'count') {
    return `您 24 小时内上传文件次数已达上限（${usage.usedCount}/${policy.maxCount} 次），请稍后再试。`;
  }
  return `您 24 小时内上传总容量已达上限（已用 ${usedMb} MB / 上限 ${maxMb} MB），请压缩文件或稍后再试。`;
}

/**
 * 上传前置配额检查（在读取大请求体或写盘之前快速拒绝已超额请求）
 */
export function checkUserUploadQuotaPreFlight(
  user: Pick<
    UserEntity,
    'uid' | 'account' | 'is_admin' | 'phone_hash' | 'phone_masked' | 'phone_bound_at' | 'created_at'
  >,
  opts: { estimatedBytes?: number; nowMs?: number } = {}
): UploadQuotaCheckResult {
  const nowMs =
    typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) && opts.nowMs > 0
      ? Math.floor(opts.nowMs)
      : Date.now();
  const policy = resolveUploadQuotaPolicy(user, nowMs);

  if (policy.exempt) {
    return {
      allowed: true,
      policy,
      usedCount: 0,
      usedBytes: 0,
      remainingCount: Number.MAX_SAFE_INTEGER,
      remainingBytes: Number.MAX_SAFE_INTEGER
    };
  }

  try {
    const db = getDb();
    ensureUploadLedgerTable(db);
    const usage = queryWindowUsage(db, user.uid, nowMs, policy.windowMs);
    const remainingCount = Math.max(0, policy.maxCount - usage.usedCount);
    const remainingBytes = Math.max(0, policy.maxBytes - usage.usedBytes);
    const estBytes = Math.max(0, Math.floor(Number(opts.estimatedBytes) || 0));

    if (usage.usedCount >= policy.maxCount) {
      return {
        allowed: false,
        httpStatus: 429,
        code: 'UPLOAD_QUOTA_EXCEEDED',
        error: formatUploadQuotaExceededMessage(policy, 'count', usage),
        retryAfterSeconds: computeRetryAfterSeconds(usage.oldestAt, policy.windowMs, nowMs),
        policy,
        usedCount: usage.usedCount,
        usedBytes: usage.usedBytes,
        remainingCount: 0,
        remainingBytes
      };
    }

    if (usage.usedBytes >= policy.maxBytes || (estBytes > 0 && usage.usedBytes + estBytes > policy.maxBytes)) {
      return {
        allowed: false,
        httpStatus: 429,
        code: 'UPLOAD_QUOTA_EXCEEDED',
        error: formatUploadQuotaExceededMessage(policy, 'bytes', usage),
        retryAfterSeconds: computeRetryAfterSeconds(usage.oldestAt, policy.windowMs, nowMs),
        policy,
        usedCount: usage.usedCount,
        usedBytes: usage.usedBytes,
        remainingCount,
        remainingBytes
      };
    }

    return {
      allowed: true,
      policy,
      usedCount: usage.usedCount,
      usedBytes: usage.usedBytes,
      remainingCount,
      remainingBytes
    };
  } catch (err) {
    console.error('[uploadQuota] Pre-flight check failed (fail-closed):', err);
    return {
      allowed: false,
      httpStatus: 503,
      code: 'UPLOAD_QUOTA_UNAVAILABLE',
      error: '上传配额服务暂时不可用，请稍后重试',
      retryAfterSeconds: 30,
      policy,
      usedCount: 0,
      usedBytes: 0,
      remainingCount: 0,
      remainingBytes: 0
    };
  }
}

/**
 * 在最终落盘前通过 SQLite IMMEDIATE 事务原子校验并扣减用户 24 小时上传配额（防并发 TOCTOU 绕过）
 */
export function reserveUserUploadQuota(
  user: Pick<
    UserEntity,
    'uid' | 'account' | 'is_admin' | 'phone_hash' | 'phone_masked' | 'phone_bound_at' | 'created_at'
  >,
  opts: {
    bytes: number;
    uploadType?: string;
    mimeType?: string;
    filename?: string;
    nowMs?: number;
  }
): UploadQuotaReservationResult {
  const nowMs =
    typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) && opts.nowMs > 0
      ? Math.floor(opts.nowMs)
      : Date.now();
  const policy = resolveUploadQuotaPolicy(user, nowMs);

  if (policy.exempt) {
    return {
      allowed: true,
      ledgerId: null,
      policy,
      usedCount: 0,
      usedBytes: 0,
      remainingCount: Number.MAX_SAFE_INTEGER,
      remainingBytes: Number.MAX_SAFE_INTEGER
    };
  }

  const safeBytes = Math.max(1, Math.floor(Number(opts.bytes) || 0));

  try {
    const db = getDb();
    ensureUploadLedgerTable(db);

    const tx = db.transaction((): UploadQuotaReservationResult => {
      const usage = queryWindowUsage(db, user.uid, nowMs, policy.windowMs);

      if (usage.usedCount + 1 > policy.maxCount) {
        return {
          allowed: false,
          httpStatus: 429,
          code: 'UPLOAD_QUOTA_EXCEEDED',
          error: formatUploadQuotaExceededMessage(policy, 'count', usage),
          retryAfterSeconds: computeRetryAfterSeconds(usage.oldestAt, policy.windowMs, nowMs),
          policy,
          usedCount: usage.usedCount,
          usedBytes: usage.usedBytes,
          remainingCount: 0,
          remainingBytes: Math.max(0, policy.maxBytes - usage.usedBytes)
        };
      }

      if (usage.usedBytes + safeBytes > policy.maxBytes) {
        return {
          allowed: false,
          httpStatus: 429,
          code: 'UPLOAD_QUOTA_EXCEEDED',
          error: formatUploadQuotaExceededMessage(policy, 'bytes', usage),
          retryAfterSeconds: computeRetryAfterSeconds(usage.oldestAt, policy.windowMs, nowMs),
          policy,
          usedCount: usage.usedCount,
          usedBytes: usage.usedBytes,
          remainingCount: Math.max(0, policy.maxCount - usage.usedCount),
          remainingBytes: Math.max(0, policy.maxBytes - usage.usedBytes)
        };
      }

      const info = db
        .prepare(
          `INSERT INTO user_upload_ledger (uid, bytes, upload_type, mime_type, filename, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          user.uid,
          safeBytes,
          String(opts.uploadType || 'post').slice(0, 32),
          String(opts.mimeType || '').slice(0, 64),
          String(opts.filename || '').slice(0, 128),
          nowMs
        );

      const newUsedCount = usage.usedCount + 1;
      const newUsedBytes = usage.usedBytes + safeBytes;
      return {
        allowed: true,
        ledgerId: Number(info.lastInsertRowid),
        policy,
        usedCount: newUsedCount,
        usedBytes: newUsedBytes,
        remainingCount: Math.max(0, policy.maxCount - newUsedCount),
        remainingBytes: Math.max(0, policy.maxBytes - newUsedBytes)
      };
    });

    const result = tx.immediate();

    if (result.allowed && Math.random() < 0.02) {
      try {
        db.prepare('DELETE FROM user_upload_ledger WHERE created_at < ?').run(
          nowMs - UPLOAD_LEDGER_RETENTION_MS
        );
      } catch {}
    }

    return result;
  } catch (err) {
    console.error('[uploadQuota] Reserve quota failed (fail-closed):', err);
    return {
      allowed: false,
      httpStatus: 503,
      code: 'UPLOAD_QUOTA_UNAVAILABLE',
      error: '上传配额服务暂时不可用，请稍后重试',
      retryAfterSeconds: 30,
      policy,
      usedCount: 0,
      usedBytes: 0,
      remainingCount: 0,
      remainingBytes: 0
    };
  }
}

/**
 * 落盘失败或请求异常回滚时释放已预扣的上传配额记录
 */
export function releaseUserUploadQuotaReservation(ledgerId: number | null | undefined): void {
  if (!ledgerId || ledgerId <= 0) return;
  try {
    const db = getDb();
    ensureUploadLedgerTable(db);
    db.prepare('DELETE FROM user_upload_ledger WHERE id = ?').run(ledgerId);
  } catch (err) {
    console.error('[uploadQuota] Release reservation failed:', err);
  }
}
