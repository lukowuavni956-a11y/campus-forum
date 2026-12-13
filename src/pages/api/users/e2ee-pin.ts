// src/pages/api/users/e2ee-pin.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import crypto from 'crypto';
import { getAuthenticatedUser, authenticateActiveUser, verifyPassword } from '@server/auth';
import { getDb, runTransaction } from '@server/db';
import {
  encryptAutoPrivateKey,
  decryptAutoPrivateKeyWithMeta,
  decryptKeyHistoryWithMeta,
  encryptKeyHistory,
  mergeKeyHistory,
  normalizeSpkiBase64
} from '@server/e2eeAutoVault';
import { computeFingerprint } from '@server/dao/messageDao';
import { checkRateLimit, getClientIp } from '@server/rateLimit';
import { extractClientDeviceContext } from '@server/ipBan';
import { isPhoneBindingConfigured } from '@server/phone';
import { checkPhoneSecurityCooldown } from '@server/phoneBinding';
import { getSmsProvider } from '@server/sms';
import { verifyAndConsumeCode } from '@server/smsCode';

const SERVER_PIN_VERIFIER_PREFIX = 'sv1$';

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.length > 0;
}

function timingSafeEqualSecret(submitted: unknown, expected: unknown): boolean {
  if (!isNonEmptyString(submitted) || !isNonEmptyString(expected)) return false;
  const hSub = crypto.createHash('sha256').update(submitted, 'utf8').digest();
  const hExp = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(hSub, hExp) && submitted.length === expected.length;
}

/**
 * 服务端二次 scrypt 加盐摘要封装 PIN 验证器（存量未封装哈希平滑兼容并在解锁时自动升级）
 */
function hashPinVerifierForServer(clientPinHash: string): string {
  const clean = clientPinHash.trim();
  const srvSalt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.scryptSync(clean, srvSalt, 32).toString('hex');
  return `${SERVER_PIN_VERIFIER_PREFIX}${srvSalt}$${digest}`;
}

function verifyPinVerifierAgainstStored(
  submitted: unknown,
  stored: string | null | undefined
): { valid: boolean; needsServerUpgrade: boolean } {
  if (!isNonEmptyString(submitted) || !isNonEmptyString(stored)) {
    return { valid: false, needsServerUpgrade: false };
  }
  const cleanSub = submitted.trim();
  if (!cleanSub || cleanSub.length > 256) {
    return { valid: false, needsServerUpgrade: false };
  }
  if (stored.startsWith(SERVER_PIN_VERIFIER_PREFIX)) {
    const parts = stored.split('$');
    if (parts.length !== 3 || !parts[1] || !parts[2]) {
      return { valid: false, needsServerUpgrade: false };
    }
    try {
      const expectedBuf = Buffer.from(parts[2], 'hex');
      const actualBuf = crypto.scryptSync(cleanSub, parts[1], 32);
      if (expectedBuf.length !== actualBuf.length) {
        return { valid: false, needsServerUpgrade: false };
      }
      return {
        valid: crypto.timingSafeEqual(actualBuf, expectedBuf),
        needsServerUpgrade: false
      };
    } catch {
      return { valid: false, needsServerUpgrade: false };
    }
  }

  const legacyValid = timingSafeEqualSecret(cleanSub, stored);
  return {
    valid: legacyValid,
    needsServerUpgrade: legacyValid
  };
}

/**
 * 使用 Node crypto 校验合法的 ECDH P-256 SPKI 公钥结构并导出标准 DER Base64
 */
function validateAndCanonicalizeP256PublicKey(rawSpkiBase64: unknown): string | null {
  if (typeof rawSpkiBase64 !== 'string') return null;
  const cleaned = normalizeSpkiBase64(rawSpkiBase64);
  if (!cleaned) return null;
  try {
    const derBuf = Buffer.from(cleaned, 'base64');
    if (derBuf.length < 64 || derBuf.length > 256) return null;
    const keyObj = crypto.createPublicKey({
      key: derBuf,
      format: 'der',
      type: 'spki'
    });
    if (keyObj.asymmetricKeyType !== 'ec') return null;
    const namedCurve = keyObj.asymmetricKeyDetails?.namedCurve;
    if (namedCurve && namedCurve !== 'prime256v1' && namedCurve !== 'P-256') {
      return null;
    }
    const canonicalDer = keyObj.export({ format: 'der', type: 'spki' }) as Buffer;
    return canonicalDer.toString('base64');
  } catch {
    return null;
  }
}

/**
 * 强制在服务端基于已校验 SPKI 公钥字节重算防伪指纹，彻底忽略客户端自报指纹
 */
function computeServerPublicKeyFingerprint(cleanSpkiBase64: string): string {
  const computed = computeFingerprint(cleanSpkiBase64);
  if (computed) return computed;
  const digest = crypto
    .createHash('sha256')
    .update(Buffer.from(cleanSpkiBase64, 'base64'))
    .digest();
  const hex = Array.from(digest.subarray(0, 16))
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(':');
  return `FP: ${hex}`;
}

function computePinLockoutDurationMs(attempts: number): number {
  if (attempts < 5) return 0;
  if (attempts === 5) return 60 * 1000;
  if (attempts === 6) return 180 * 1000;
  if (attempts === 7) return 600 * 1000;
  return 1800 * 1000;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === 'GET') {
    const session = getAuthenticatedUser(req);
    if (!session || !session.uid) {
      return res.status(401).json({ success: false, error: '请先登录' });
    }

    const db = getDb();
    const now = Date.now();
    const row = db
      .prepare(`
        SELECT uid, public_key, public_key_fingerprint,
               COALESCE(e2ee_pin_enabled, 0) AS e2ee_pin_enabled,
               e2ee_pin_hash, e2ee_pin_salt, e2ee_pin_iv, e2ee_encrypted_private_key,
               COALESCE(e2ee_pin_failed_attempts, 0) AS e2ee_pin_failed_attempts,
               COALESCE(e2ee_pin_locked_until, 0) AS e2ee_pin_locked_until,
               e2ee_auto_private_key,
               e2ee_key_history,
               COALESCE(e2ee_chat_cleared_at, 0) AS e2ee_chat_cleared_at
        FROM users
        WHERE uid = ?
        LIMIT 1
      `)
      .get(session.uid) as
      | {
          uid: string;
          public_key: string | null;
          public_key_fingerprint: string | null;
          e2ee_pin_enabled: number;
          e2ee_pin_hash: string | null;
          e2ee_pin_salt: string | null;
          e2ee_pin_iv: string | null;
          e2ee_encrypted_private_key: string | null;
          e2ee_pin_failed_attempts: number;
          e2ee_pin_locked_until: number;
          e2ee_auto_private_key: string | null;
          e2ee_key_history: string | null;
          e2ee_chat_cleared_at: number;
        }
      | undefined;

    if (!row) {
      return res.status(404).json({ success: false, error: '用户不存在' });
    }

    const hasVaultPayload = Boolean(
      row.e2ee_pin_hash &&
        row.e2ee_pin_salt &&
        row.e2ee_pin_iv &&
        row.e2ee_encrypted_private_key
    );
    const pinEnabled = row.e2ee_pin_enabled === 1 && hasVaultPayload;
    const isPinLocked = pinEnabled && (row.e2ee_pin_locked_until || 0) > now;
    const retryAfterSeconds = isPinLocked
      ? Math.max(1, Math.ceil(((row.e2ee_pin_locked_until || 0) - now) / 1000))
      : 0;
    const cleanPub =
      validateAndCanonicalizeP256PublicKey(row.public_key) ||
      normalizeSpkiBase64(row.public_key) ||
      null;

    let autoPrivateKey: string | null = null;
    let previousKeys: ReturnType<typeof decryptKeyHistoryWithMeta>['entries'] = [];
    if (!pinEnabled) {
      const privMeta = decryptAutoPrivateKeyWithMeta(row.e2ee_auto_private_key, session.uid);
      const histMeta = decryptKeyHistoryWithMeta(row.e2ee_key_history, session.uid, cleanPub);
      autoPrivateKey = privMeta.plaintext;
      previousKeys = histMeta.entries;

      // 乐观 CAS 懒迁移：将历史 3 段格式自动托管密文静默升级为 v2. 格式，并发修改时零覆盖
      if ((privMeta.needsReencrypt && privMeta.plaintext) || histMeta.needsReencrypt) {
        const nextAutoCipher =
          privMeta.needsReencrypt && privMeta.plaintext
            ? encryptAutoPrivateKey(privMeta.plaintext, session.uid)
            : row.e2ee_auto_private_key;
        const nextHistCipher = histMeta.needsReencrypt
          ? encryptKeyHistory(histMeta.entries, session.uid, cleanPub)
          : row.e2ee_key_history;
        try {
          runTransaction((txDb) => {
            txDb
              .prepare(`
                UPDATE users
                SET e2ee_auto_private_key = ?,
                    e2ee_key_history = ?
                WHERE uid = ?
                  AND COALESCE(e2ee_pin_enabled, 0) = 0
                  AND e2ee_auto_private_key IS ?
                  AND e2ee_key_history IS ?
              `)
              .run(
                nextAutoCipher,
                nextHistCipher,
                session.uid,
                row.e2ee_auto_private_key,
                row.e2ee_key_history
              );
          });
        } catch (migrateErr) {
          console.warn('[e2ee-pin] Lazy migration skipped:', migrateErr);
        }
      }
    }

    // GET 绝不裸发 encryptedPrivateKey / iv，锁定时连同 salt 一并隐藏，彻底阻断离线穷举
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).json({
      success: true,
      pinEnabled,
      hasPin: pinEnabled,
      pinLocked: isPinLocked,
      lockedUntil: isPinLocked ? row.e2ee_pin_locked_until : 0,
      retryAfterSeconds,
      salt: pinEnabled && !isPinLocked ? row.e2ee_pin_salt || null : null,
      iv: null,
      encryptedPrivateKey: null,
      autoPrivateKey,
      previousKeys,
      publicKey: cleanPub,
      publicKeyFingerprint: cleanPub ? computeServerPublicKeyFingerprint(cleanPub) : null,
      chatClearedAt: row.e2ee_chat_cleared_at || 0
    });
  }

  if (req.method === 'POST') {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;
    const { session } = auth;

    const {
      action,
      pinHash,
      pinVerifier,
      currentPinHash,
      salt,
      iv,
      encryptedPrivateKey,
      privateKeyPkcs8,
      publicKey,
      previousKeys,
      forceRotate,
      disablePin,
      password,
      smsCode
    } = req.body || {};

    const db = getDb();
    const now = Date.now();

    const userRow = db
      .prepare(
        'SELECT uid, COALESCE(e2ee_pin_enabled, 0) AS e2ee_pin_enabled, e2ee_pin_hash FROM users WHERE uid = ? LIMIT 1'
      )
      .get(session.uid) as
      | { uid: string; e2ee_pin_enabled: number; e2ee_pin_hash: string | null }
      | undefined;

    if (!userRow) {
      return res.status(404).json({ success: false, error: '用户不存在' });
    }

    // 1. 免 PIN 默认关闭模式下：静默同步加密密钥与历史密钥环，保障手机/电脑多端无需输入 PIN 即可无损解密全部新旧消息
    if (action === 'sync_auto_key') {
      if (userRow.e2ee_pin_enabled === 1) {
        return res.status(400).json({
          success: false,
          error: '当前已启用 PIN 保护，禁止免密同步私钥'
        });
      }
      const cleanPriv = normalizeSpkiBase64(privateKeyPkcs8);
      if (!cleanPriv) {
        return res.status(400).json({ success: false, error: '缺少私钥同步数据' });
      }
      let cleanPub = '';
      if (isNonEmptyString(publicKey)) {
        const validatedPub = validateAndCanonicalizeP256PublicKey(publicKey);
        if (!validatedPub) {
          return res.status(400).json({
            success: false,
            error: '公钥格式无效（须为合法 P-256 SPKI 公钥）'
          });
        }
        cleanPub = validatedPub;
      }
      const incomingHistory = Array.isArray(previousKeys) ? previousKeys : [];

      const syncResult = runTransaction((txDb) => {
        const curr = txDb
          .prepare(
            'SELECT public_key, public_key_fingerprint, e2ee_auto_private_key, e2ee_key_history FROM users WHERE uid = ? LIMIT 1'
          )
          .get(session.uid) as {
          public_key: string | null;
          public_key_fingerprint: string | null;
          e2ee_auto_private_key: string | null;
          e2ee_key_history: string | null;
        };

        const currPub = normalizeSpkiBase64(curr?.public_key);
        const autoMeta = decryptAutoPrivateKeyWithMeta(curr?.e2ee_auto_private_key, session.uid);
        const histMeta = decryptKeyHistoryWithMeta(curr?.e2ee_key_history, session.uid);
        const existingAutoPriv = autoMeta.plaintext;
        const existingHistory = histMeta.entries;

        // 若服务端已存在有效活跃免密私钥，且当前客户端并非主动强制轮换 (forceRotate)，则拒绝用另一台设备的异构密钥覆盖主密钥，改为并入历史密钥环自愈
        if (currPub && existingAutoPriv && !forceRotate && cleanPub && cleanPub !== currPub) {
          const mergedHistory = mergeKeyHistory(
            existingHistory,
            [{ publicKey: cleanPub, privateKeyPkcs8: cleanPriv }, ...incomingHistory],
            currPub
          );
          const encryptedHistory = encryptKeyHistory(mergedHistory, session.uid, currPub);
          const nextAutoCipher = autoMeta.needsReencrypt
            ? encryptAutoPrivateKey(existingAutoPriv, session.uid)
            : curr.e2ee_auto_private_key;
          txDb
            .prepare(
              'UPDATE users SET e2ee_auto_private_key = ?, e2ee_key_history = ?, updated_at = ? WHERE uid = ?'
            )
            .run(nextAutoCipher, encryptedHistory, now, session.uid);

          const currFp = computeServerPublicKeyFingerprint(currPub);
          return {
            publicKey: currPub,
            publicKeyFingerprint: currFp,
            autoPrivateKey: existingAutoPriv,
            previousKeys: mergedHistory
          };
        }

        const finalPub = cleanPub || currPub;
        const finalFp = finalPub ? computeServerPublicKeyFingerprint(finalPub) : '';

        const additions = [...incomingHistory];
        if (currPub && existingAutoPriv && finalPub && currPub !== finalPub) {
          additions.push({ publicKey: currPub, privateKeyPkcs8: existingAutoPriv });
        }

        const mergedHistory = mergeKeyHistory(existingHistory, additions, finalPub);
        const encryptedHistory = encryptKeyHistory(mergedHistory, session.uid, finalPub);
        const wrapped = encryptAutoPrivateKey(cleanPriv, session.uid);

        if (finalPub) {
          txDb
            .prepare(`
              UPDATE users
              SET e2ee_auto_private_key = ?,
                  public_key = ?,
                  public_key_fingerprint = ?,
                  e2ee_key_history = ?,
                  updated_at = ?
              WHERE uid = ?
            `)
            .run(wrapped, finalPub, finalFp, encryptedHistory, now, session.uid);

          txDb
            .prepare(
              'UPDATE tweets SET anon_e2ee_public_key = ? WHERE author_id = ? AND is_anonymous = 1'
            )
            .run(finalPub, session.uid);
        } else {
          txDb
            .prepare(`
              UPDATE users
              SET e2ee_auto_private_key = ?,
                  e2ee_key_history = ?,
                  updated_at = ?
              WHERE uid = ?
            `)
            .run(wrapped, encryptedHistory, now, session.uid);
        }

        return {
          publicKey: finalPub || null,
          publicKeyFingerprint: finalFp || null,
          autoPrivateKey: cleanPriv,
          previousKeys: mergedHistory
        };
      });

      return res.status(200).json({
        success: true,
        pinEnabled: false,
        ...syncResult
      });
    }

    // 针对所有 PIN 敏感变更接口（关闭、重置、开启/修改）执行 IP + 设备双维限流
    const clientIp = getClientIp(req);
    const deviceCtx = extractClientDeviceContext(req, res);
    const ipRate = checkRateLimit(`e2ee_pin_ip_${clientIp}_${session.uid}`, 12, 5 * 60 * 1000);
    if (!ipRate.allowed) {
      res.setHeader('Retry-After', String(ipRate.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: `操作过于频繁，请 ${ipRate.retryAfterSeconds} 秒后再试`,
        code: 'RATE_LIMITED',
        retryAfterSeconds: ipRate.retryAfterSeconds
      });
    }
    if (deviceCtx?.deviceId) {
      const devRate = checkRateLimit(
        `e2ee_pin_dev_${deviceCtx.deviceId}_${session.uid}`,
        12,
        5 * 60 * 1000
      );
      if (!devRate.allowed) {
        res.setHeader('Retry-After', String(devRate.retryAfterSeconds));
        return res.status(429).json({
          success: false,
          error: `当前设备操作过于频繁，请 ${devRate.retryAfterSeconds} 秒后再试`,
          code: 'RATE_LIMITED',
          retryAfterSeconds: devRate.retryAfterSeconds
        });
      }
    }

    // 1.5 服务端原子验密解锁（仅当未锁定且 PIN 验证器匹配时才下发加密私钥载荷，彻底封死离线穷举）
    if (action === 'unlock') {
      const candidateVerifier = isNonEmptyString(pinHash)
        ? pinHash
        : isNonEmptyString(pinVerifier)
        ? pinVerifier
        : currentPinHash;
      if (!isNonEmptyString(candidateVerifier)) {
        return res.status(400).json({
          success: false,
          code: 'VALIDATION_FAILED',
          error: '缺少 PIN 码验证摘要'
        });
      }

      const unlockTx = db.transaction(() => {
        const currRow = db
          .prepare(`
            SELECT COALESCE(e2ee_pin_enabled, 0) AS e2ee_pin_enabled,
                   e2ee_pin_hash,
                   e2ee_pin_salt,
                   e2ee_pin_iv,
                   e2ee_encrypted_private_key,
                   public_key,
                   COALESCE(e2ee_pin_failed_attempts, 0) AS e2ee_pin_failed_attempts,
                   COALESCE(e2ee_pin_locked_until, 0) AS e2ee_pin_locked_until
            FROM users
            WHERE uid = ?
            LIMIT 1
          `)
          .get(session.uid) as
          | {
              e2ee_pin_enabled: number;
              e2ee_pin_hash: string | null;
              e2ee_pin_salt: string | null;
              e2ee_pin_iv: string | null;
              e2ee_encrypted_private_key: string | null;
              public_key: string | null;
              e2ee_pin_failed_attempts: number;
              e2ee_pin_locked_until: number;
            }
          | undefined;

        if (!currRow) {
          return { status: 404, code: 'USER_NOT_FOUND', error: '用户不存在' };
        }

        if (
          currRow.e2ee_pin_enabled !== 1 ||
          !currRow.e2ee_pin_hash ||
          !currRow.e2ee_pin_salt ||
          !currRow.e2ee_pin_iv ||
          !currRow.e2ee_encrypted_private_key
        ) {
          return {
            status: 400,
            code: 'PIN_NOT_ENABLED',
            error: '当前账号未启用加密通信 PIN 码'
          };
        }

        if (currRow.e2ee_pin_locked_until > now) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((currRow.e2ee_pin_locked_until - now) / 1000)
          );
          return {
            status: 429,
            code: 'E2EE_PIN_LOCKED',
            retryAfterSeconds,
            error: `PIN 验证失败次数过多，账号已被临时锁定，请 ${retryAfterSeconds} 秒后再试`
          };
        }

        const verifyRes = verifyPinVerifierAgainstStored(candidateVerifier, currRow.e2ee_pin_hash);
        if (!verifyRes.valid) {
          const nextAttempts = (currRow.e2ee_pin_failed_attempts || 0) + 1;
          const lockMs = computePinLockoutDurationMs(nextAttempts);
          const nextLockedUntil = lockMs > 0 ? now + lockMs : 0;
          db.prepare(
            'UPDATE users SET e2ee_pin_failed_attempts = ?, e2ee_pin_locked_until = ? WHERE uid = ?'
          ).run(nextAttempts, nextLockedUntil, session.uid);

          if (lockMs > 0) {
            const retryAfterSeconds = Math.max(1, Math.ceil(lockMs / 1000));
            return {
              status: 429,
              code: 'E2EE_PIN_LOCKED',
              retryAfterSeconds,
              error: `PIN 验证失败次数过多，请 ${retryAfterSeconds} 秒后再试`
            };
          }

          return {
            status: 403,
            code: 'INVALID_PIN',
            error: `PIN 码错误（剩余 ${Math.max(1, 5 - nextAttempts)} 次尝试机会后将临时锁定）`
          };
        }

        if (verifyRes.needsServerUpgrade) {
          const upgradedVerifier = hashPinVerifierForServer(String(candidateVerifier));
          db.prepare(
            'UPDATE users SET e2ee_pin_hash = ?, e2ee_pin_failed_attempts = 0, e2ee_pin_locked_until = 0 WHERE uid = ?'
          ).run(upgradedVerifier, session.uid);
        } else if (currRow.e2ee_pin_failed_attempts > 0 || currRow.e2ee_pin_locked_until > 0) {
          db.prepare(
            'UPDATE users SET e2ee_pin_failed_attempts = 0, e2ee_pin_locked_until = 0 WHERE uid = ?'
          ).run(session.uid);
        }

        const cleanPub =
          validateAndCanonicalizeP256PublicKey(currRow.public_key) ||
          normalizeSpkiBase64(currRow.public_key) ||
          null;

        return {
          status: 200,
          salt: currRow.e2ee_pin_salt,
          iv: currRow.e2ee_pin_iv,
          encryptedPrivateKey: currRow.e2ee_encrypted_private_key,
          publicKey: cleanPub,
          publicKeyFingerprint: cleanPub ? computeServerPublicKeyFingerprint(cleanPub) : null
        };
      });

      const unlockRes = unlockTx.immediate();
      if (unlockRes.status !== 200) {
        if (unlockRes.retryAfterSeconds) {
          res.setHeader('Retry-After', String(unlockRes.retryAfterSeconds));
        }
        return res.status(unlockRes.status).json({
          success: false,
          code: unlockRes.code,
          error: unlockRes.error,
          ...(unlockRes.retryAfterSeconds ? { retryAfterSeconds: unlockRes.retryAfterSeconds } : {})
        });
      }

      res.setHeader('Cache-Control', 'private, no-store');
      return res.status(200).json({
        success: true,
        pinEnabled: true,
        salt: unlockRes.salt,
        iv: unlockRes.iv,
        encryptedPrivateKey: unlockRes.encryptedPrivateKey,
        publicKey: unlockRes.publicKey,
        publicKeyFingerprint: unlockRes.publicKeyFingerprint
      });
    }

    // 2. 在设置中手动关闭 PIN 码（需通过原 PIN 码校验，无损保留原有聊天记录与密钥环）
    if (action === 'disable') {
      const disableTx = db.transaction(() => {
        const currRow = db
          .prepare(`
            SELECT COALESCE(e2ee_pin_enabled, 0) AS e2ee_pin_enabled,
                   e2ee_pin_hash,
                   COALESCE(e2ee_pin_failed_attempts, 0) AS e2ee_pin_failed_attempts,
                   COALESCE(e2ee_pin_locked_until, 0) AS e2ee_pin_locked_until,
                   public_key,
                   e2ee_key_history
            FROM users
            WHERE uid = ?
            LIMIT 1
          `)
          .get(session.uid) as
          | {
              e2ee_pin_enabled: number;
              e2ee_pin_hash: string | null;
              e2ee_pin_failed_attempts: number;
              e2ee_pin_locked_until: number;
              public_key: string | null;
              e2ee_key_history: string | null;
            }
          | undefined;

        if (!currRow) {
          return { status: 404, code: 'USER_NOT_FOUND', error: '用户不存在' };
        }

        if (currRow.e2ee_pin_enabled === 1 && currRow.e2ee_pin_hash) {
          if (currRow.e2ee_pin_locked_until > now) {
            const retryAfterSeconds = Math.max(
              1,
              Math.ceil((currRow.e2ee_pin_locked_until - now) / 1000)
            );
            return {
              status: 429,
              code: 'E2EE_PIN_LOCKED',
              retryAfterSeconds,
              error: `PIN 验证失败次数过多，账号已被临时锁定，请 ${retryAfterSeconds} 秒后再试`
            };
          }

          if (!verifyPinVerifierAgainstStored(currentPinHash, currRow.e2ee_pin_hash).valid) {
            const nextAttempts = (currRow.e2ee_pin_failed_attempts || 0) + 1;
            const lockMs = computePinLockoutDurationMs(nextAttempts);
            const nextLockedUntil = lockMs > 0 ? now + lockMs : 0;
            db.prepare(
              'UPDATE users SET e2ee_pin_failed_attempts = ?, e2ee_pin_locked_until = ? WHERE uid = ?'
            ).run(nextAttempts, nextLockedUntil, session.uid);

            if (lockMs > 0) {
              const retryAfterSeconds = Math.max(1, Math.ceil(lockMs / 1000));
              return {
                status: 429,
                code: 'E2EE_PIN_LOCKED',
                retryAfterSeconds,
                error: `PIN 验证失败次数过多，请 ${retryAfterSeconds} 秒后再试`
              };
            }

            return {
              status: 403,
              code: 'INVALID_PIN',
              error: '当前原 PIN 码校验失败，若忘记 PIN 码请使用重置功能'
            };
          }
        }

        const cleanPriv = normalizeSpkiBase64(privateKeyPkcs8);
        const wrapped = cleanPriv ? encryptAutoPrivateKey(cleanPriv, session.uid) : null;
        const currPub = normalizeSpkiBase64(currRow.public_key);
        const existingHistory = decryptKeyHistoryWithMeta(
          currRow.e2ee_key_history,
          session.uid,
          currPub
        ).entries;
        const mergedHistory = mergeKeyHistory(
          existingHistory,
          Array.isArray(previousKeys) ? previousKeys : [],
          currPub
        );
        const encryptedHistory = encryptKeyHistory(mergedHistory, session.uid, currPub);

        db.prepare(`
          UPDATE users
          SET e2ee_pin_enabled = 0,
              e2ee_pin_hash = NULL,
              e2ee_pin_salt = NULL,
              e2ee_pin_iv = NULL,
              e2ee_encrypted_private_key = NULL,
              e2ee_auto_private_key = COALESCE(?, e2ee_auto_private_key),
              e2ee_key_history = COALESCE(?, e2ee_key_history),
              e2ee_pin_failed_attempts = 0,
              e2ee_pin_locked_until = 0,
              updated_at = ?
          WHERE uid = ?
        `).run(wrapped, encryptedHistory, now, session.uid);

        return { status: 200 };
      });

      const disableRes = disableTx.immediate();
      if (disableRes.status !== 200) {
        if (disableRes.retryAfterSeconds) {
          res.setHeader('Retry-After', String(disableRes.retryAfterSeconds));
        }
        return res.status(disableRes.status).json({
          success: false,
          code: disableRes.code,
          error: disableRes.error,
          ...(disableRes.retryAfterSeconds ? { retryAfterSeconds: disableRes.retryAfterSeconds } : {})
        });
      }

      return res.status(200).json({
        success: true,
        pinEnabled: false,
        message: '已关闭加密通信 PIN 码保护'
      });
    }

    // 3. 忘记 PIN 码重置（强制二次身份认证：当前登录密码或已绑手机专用短信验证码）
    if (action === 'reset_forgot_pin') {
      const cleanPub = validateAndCanonicalizeP256PublicKey(publicKey);
      if (!cleanPub) {
        return res.status(400).json({
          success: false,
          error: '重置忘记的 PIN 码必须提供全新生成的合法 P-256 密钥对'
        });
      }
      const serverFp = computeServerPublicKeyFingerprint(cleanPub);

      const willDisable = Boolean(disablePin);
      if (
        !willDisable &&
        (!isNonEmptyString(pinHash) ||
          !isNonEmptyString(salt) ||
          !isNonEmptyString(iv) ||
          !isNonEmptyString(encryptedPrivateKey))
      ) {
        return res.status(400).json({
          success: false,
          error: '缺少新 PIN 码加密保险箱参数'
        });
      }

      const submittedPassword = typeof password === 'string' ? password : '';
      const submittedSmsCode = typeof smsCode === 'string' ? smsCode.trim() : '';
      if (!submittedPassword && !submittedSmsCode) {
        return res.status(400).json({
          success: false,
          code: 'SECONDARY_AUTH_REQUIRED',
          error: '重置 PIN 码必须提供当前登录密码（或已绑定手机短信验证码）进行二次身份确认'
        });
      }

      const resetTx = db.transaction(() => {
        const currRow = db
          .prepare(`
            SELECT uid, password_hash, password_salt, phone_hash, phone_bound_at, created_at,
                   COALESCE(e2ee_pin_failed_attempts, 0) AS e2ee_pin_failed_attempts,
                   COALESCE(e2ee_pin_locked_until, 0) AS e2ee_pin_locked_until
            FROM users
            WHERE uid = ?
            LIMIT 1
          `)
          .get(session.uid) as
          | {
              uid: string;
              password_hash: string;
              password_salt: string;
              phone_hash: string | null;
              phone_bound_at: number | null;
              created_at: number | null;
              e2ee_pin_failed_attempts: number;
              e2ee_pin_locked_until: number;
            }
          | undefined;

        if (!currRow) {
          return { status: 404, code: 'USER_NOT_FOUND', error: '用户不存在' };
        }

        if (currRow.e2ee_pin_locked_until > now) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((currRow.e2ee_pin_locked_until - now) / 1000)
          );
          return {
            status: 429,
            code: 'E2EE_PIN_LOCKED',
            retryAfterSeconds,
            error: `认证失败次数过多，账号已被临时锁定，请 ${retryAfterSeconds} 秒后再试`
          };
        }

        if (submittedPassword) {
          if (!verifyPassword(submittedPassword, currRow.password_salt, currRow.password_hash)) {
            const nextAttempts = (currRow.e2ee_pin_failed_attempts || 0) + 1;
            const lockMs = computePinLockoutDurationMs(nextAttempts);
            const nextLockedUntil = lockMs > 0 ? now + lockMs : 0;
            db.prepare(
              'UPDATE users SET e2ee_pin_failed_attempts = ?, e2ee_pin_locked_until = ? WHERE uid = ?'
            ).run(nextAttempts, nextLockedUntil, session.uid);

            if (lockMs > 0) {
              const retryAfterSeconds = Math.max(1, Math.ceil(lockMs / 1000));
              return {
                status: 429,
                code: 'E2EE_PIN_LOCKED',
                retryAfterSeconds,
                error: `登录密码校验失败次数过多，请 ${retryAfterSeconds} 秒后再试`
              };
            }

            return {
              status: 403,
              code: 'INVALID_LOGIN_PASSWORD',
              error: '当前登录密码校验失败，无法重置 PIN 码'
            };
          }
        } else {
          if (!isPhoneBindingConfigured() || !getSmsProvider()) {
            return {
              status: 400,
              code: 'PHONE_BINDING_DISABLED',
              error: '短信验证功能暂未启用，请使用当前登录密码进行确认'
            };
          }
          if (!currRow.phone_hash) {
            return {
              status: 400,
              code: 'PHONE_NOT_BOUND',
              error: '当前账号未绑定手机号，请使用当前登录密码进行确认'
            };
          }
          const cooldownCheck = checkPhoneSecurityCooldown(currRow, now);
          if (!cooldownCheck.allowed) {
            return {
              status: 403,
              code: 'PHONE_SECURITY_COOLDOWN',
              retryAfterSeconds: cooldownCheck.retryAfterSeconds,
              error: cooldownCheck.error
            };
          }
          const smsRes = verifyAndConsumeCode(db, {
            phoneHash: currRow.phone_hash,
            uid: session.uid,
            purpose: 'reset_e2ee_pin',
            code: submittedSmsCode,
            now
          });
          if (!smsRes.ok) {
            const nextAttempts = (currRow.e2ee_pin_failed_attempts || 0) + 1;
            const lockMs = computePinLockoutDurationMs(nextAttempts);
            const nextLockedUntil = lockMs > 0 ? now + lockMs : 0;
            db.prepare(
              'UPDATE users SET e2ee_pin_failed_attempts = ?, e2ee_pin_locked_until = ? WHERE uid = ?'
            ).run(nextAttempts, nextLockedUntil, session.uid);

            if (lockMs > 0) {
              const retryAfterSeconds = Math.max(1, Math.ceil(lockMs / 1000));
              return {
                status: 429,
                code: 'E2EE_PIN_LOCKED',
                retryAfterSeconds,
                error: `验证码失败次数过多，请 ${retryAfterSeconds} 秒后再试`
              };
            }

            return {
              status: smsRes.code === 'CODE_EXPIRED' || smsRes.code === 'CODE_NOT_FOUND' ? 400 : 403,
              code: smsRes.code,
              error: smsRes.error
            };
          }
        }

        if (willDisable) {
          const cleanPriv = normalizeSpkiBase64(privateKeyPkcs8);
          const wrapped = cleanPriv ? encryptAutoPrivateKey(cleanPriv, session.uid) : null;
          db.prepare(`
            UPDATE users
            SET e2ee_pin_enabled = 0,
                e2ee_pin_hash = NULL,
                e2ee_pin_salt = NULL,
                e2ee_pin_iv = NULL,
                e2ee_encrypted_private_key = NULL,
                e2ee_auto_private_key = ?,
                e2ee_key_history = NULL,
                e2ee_pin_failed_attempts = 0,
                e2ee_pin_locked_until = 0,
                public_key = ?,
                public_key_fingerprint = ?,
                e2ee_chat_cleared_at = ?,
                updated_at = ?
            WHERE uid = ?
          `).run(
            wrapped,
            cleanPub,
            serverFp,
            now,
            now,
            session.uid
          );
        } else {
          const serverPinVerifier = hashPinVerifierForServer(String(pinHash));
          db.prepare(`
            UPDATE users
            SET e2ee_pin_enabled = 1,
                e2ee_pin_hash = ?,
                e2ee_pin_salt = ?,
                e2ee_pin_iv = ?,
                e2ee_encrypted_private_key = ?,
                e2ee_auto_private_key = NULL,
                e2ee_key_history = NULL,
                e2ee_pin_failed_attempts = 0,
                e2ee_pin_locked_until = 0,
                public_key = ?,
                public_key_fingerprint = ?,
                e2ee_chat_cleared_at = ?,
                updated_at = ?
            WHERE uid = ?
          `).run(
            serverPinVerifier,
            String(salt),
            String(iv),
            String(encryptedPrivateKey),
            cleanPub,
            serverFp,
            now,
            now,
            session.uid
          );
        }

        db.prepare(
          'UPDATE tweets SET anon_e2ee_public_key = ? WHERE author_id = ? AND is_anonymous = 1'
        ).run(cleanPub, session.uid);

        // 清零历史未读状态，确保角标与旧记录同步消失
        db.prepare(
          "UPDATE direct_messages SET status = 'READ' WHERE recipient_id = ? AND created_at <= ? AND status != 'READ'"
        ).run(session.uid, now);
        db.prepare(
          'UPDATE conversation_members SET last_read_at = ? WHERE user_id = ? AND last_read_at < ?'
        ).run(now, session.uid, now);

        return { status: 200 };
      });

      const resetRes = resetTx.immediate();
      if (resetRes.status !== 200) {
        if (resetRes.retryAfterSeconds) {
          res.setHeader('Retry-After', String(resetRes.retryAfterSeconds));
        }
        return res.status(resetRes.status).json({
          success: false,
          code: resetRes.code,
          error: resetRes.error,
          ...(resetRes.retryAfterSeconds ? { retryAfterSeconds: resetRes.retryAfterSeconds } : {})
        });
      }

      return res.status(200).json({
        success: true,
        pinEnabled: !willDisable,
        chatClearedAt: now,
        message: willDisable
          ? '已重置并关闭 PIN 码，历史聊天记录已清空'
          : '已重置新 PIN 码，历史聊天记录已清空'
      });
    }

    // 4. 手动开启 PIN 码或凭原 PIN 码修改新 PIN 码（保留历史聊天记录）
    if (
      !isNonEmptyString(pinHash) ||
      !isNonEmptyString(salt) ||
      !isNonEmptyString(iv) ||
      !isNonEmptyString(encryptedPrivateKey)
    ) {
      return res.status(400).json({
        success: false,
        error: '缺少 PIN 加密密钥保险箱必要参数'
      });
    }

    let cleanPub: string | null = null;
    if (isNonEmptyString(publicKey)) {
      cleanPub = validateAndCanonicalizeP256PublicKey(publicKey);
      if (!cleanPub) {
        return res.status(400).json({
          success: false,
          error: '公钥格式无效（须为合法 P-256 SPKI 公钥）'
        });
      }
    }
    const serverPinVerifier = hashPinVerifierForServer(String(pinHash));
    const updateTx = db.transaction(() => {
      const currRow = db
        .prepare(`
          SELECT COALESCE(e2ee_pin_enabled, 0) AS e2ee_pin_enabled,
                 e2ee_pin_hash,
                 COALESCE(e2ee_pin_failed_attempts, 0) AS e2ee_pin_failed_attempts,
                 COALESCE(e2ee_pin_locked_until, 0) AS e2ee_pin_locked_until
          FROM users
          WHERE uid = ?
          LIMIT 1
        `)
        .get(session.uid) as
        | {
            e2ee_pin_enabled: number;
            e2ee_pin_hash: string | null;
            e2ee_pin_failed_attempts: number;
            e2ee_pin_locked_until: number;
          }
        | undefined;

      if (!currRow) {
        return { status: 404, code: 'USER_NOT_FOUND', error: '用户不存在' };
      }

      if (currRow.e2ee_pin_enabled === 1 && currRow.e2ee_pin_hash) {
        if (currRow.e2ee_pin_locked_until > now) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((currRow.e2ee_pin_locked_until - now) / 1000)
          );
          return {
            status: 429,
            code: 'E2EE_PIN_LOCKED',
            retryAfterSeconds,
            error: `PIN 验证失败次数过多，账号已被临时锁定，请 ${retryAfterSeconds} 秒后再试`
          };
        }

        if (!verifyPinVerifierAgainstStored(currentPinHash, currRow.e2ee_pin_hash).valid) {
          const nextAttempts = (currRow.e2ee_pin_failed_attempts || 0) + 1;
          const lockMs = computePinLockoutDurationMs(nextAttempts);
          const nextLockedUntil = lockMs > 0 ? now + lockMs : 0;
          db.prepare(
            'UPDATE users SET e2ee_pin_failed_attempts = ?, e2ee_pin_locked_until = ? WHERE uid = ?'
          ).run(nextAttempts, nextLockedUntil, session.uid);

          if (lockMs > 0) {
            const retryAfterSeconds = Math.max(1, Math.ceil(lockMs / 1000));
            return {
              status: 429,
              code: 'E2EE_PIN_LOCKED',
              retryAfterSeconds,
              error: `PIN 验证失败次数过多，请 ${retryAfterSeconds} 秒后再试`
            };
          }

          return {
            status: 403,
            code: 'INVALID_PIN',
            error: '原 PIN 码校验未通过，若忘记原 PIN 码请选择重置（重置后聊天记录将清空）'
          };
        }
      }

      if (cleanPub) {
        const serverFp = computeServerPublicKeyFingerprint(cleanPub);
        db.prepare(`
          UPDATE users
          SET e2ee_pin_enabled = 1,
              e2ee_pin_hash = ?,
              e2ee_pin_salt = ?,
              e2ee_pin_iv = ?,
              e2ee_encrypted_private_key = ?,
              e2ee_auto_private_key = NULL,
              e2ee_key_history = NULL,
              e2ee_pin_failed_attempts = 0,
              e2ee_pin_locked_until = 0,
              public_key = ?,
              public_key_fingerprint = ?,
              updated_at = ?
          WHERE uid = ?
        `).run(
          serverPinVerifier,
          salt,
          iv,
          encryptedPrivateKey,
          cleanPub,
          serverFp,
          now,
          session.uid
        );
        db.prepare(
          'UPDATE tweets SET anon_e2ee_public_key = ? WHERE author_id = ? AND is_anonymous = 1'
        ).run(cleanPub, session.uid);
      } else {
        db.prepare(`
          UPDATE users
          SET e2ee_pin_enabled = 1,
              e2ee_pin_hash = ?,
              e2ee_pin_salt = ?,
              e2ee_pin_iv = ?,
              e2ee_encrypted_private_key = ?,
              e2ee_auto_private_key = NULL,
              e2ee_key_history = NULL,
              e2ee_pin_failed_attempts = 0,
              e2ee_pin_locked_until = 0,
              updated_at = ?
          WHERE uid = ?
        `).run(
          serverPinVerifier,
          salt,
          iv,
          encryptedPrivateKey,
          now,
          session.uid
        );
      }

      return { status: 200 };
    });

    const updateRes = updateTx.immediate();
    if (updateRes.status !== 200) {
      if (updateRes.retryAfterSeconds) {
        res.setHeader('Retry-After', String(updateRes.retryAfterSeconds));
      }
      return res.status(updateRes.status).json({
        success: false,
        code: updateRes.code,
        error: updateRes.error,
        ...(updateRes.retryAfterSeconds ? { retryAfterSeconds: updateRes.retryAfterSeconds } : {})
      });
    }

    return res.status(200).json({
      success: true,
      pinEnabled: true,
      message: '加密通信 PIN 码已开启并同步加密私钥保险箱'
    });
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
