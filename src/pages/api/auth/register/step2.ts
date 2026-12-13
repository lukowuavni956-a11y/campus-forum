// src/pages/api/auth/register/step2.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { getDb } from '@server/db';
import { createUser, recordUserActivity } from '@server/dao/userDao';
import { computeFingerprint } from '@server/dao/messageDao';
import { encryptAutoPrivateKey, normalizeSpkiBase64 } from '@server/e2eeAutoVault';
import { enforceSameOriginWrite, verifyToken, signToken, setAuthCookie } from '@server/auth';
import { enforceAntiScraper, getClientIp } from '@server/rateLimit';
import {
  checkRegistrationGuard,
  extractClientDeviceContext,
  touchUserDevice,
  touchUserIp
} from '@server/ipBan';
import { isComplianceReviewModeEnabled } from '@server/siteGuardSettings';
import { clearActiveReservation, verifyStep2ChallengeProof } from '@server/regChallenge';

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '8mb'
    }
  }
};

interface FfmpegSemaphoreState {
  active: number;
  readonly maxConcurrent: number;
  queue: Array<() => void>;
}

/**
 * 复用全进程统一的 ffmpeg 并发信号量池（与 upload.ts 共享 maxConcurrent=2），彻底杜绝并发子进程 CPU 耗尽与事件循环阻塞
 */
function getGlobalFfmpegSemaphore(): FfmpegSemaphoreState {
  const g = globalThis as unknown as { __xcampusFfmpegSemaphore?: FfmpegSemaphoreState };
  if (!g.__xcampusFfmpegSemaphore) {
    g.__xcampusFfmpegSemaphore = {
      active: 0,
      maxConcurrent: 2,
      queue: []
    };
  }
  return g.__xcampusFfmpegSemaphore;
}

async function withFfmpegSemaphore<T>(
  task: () => Promise<T>,
  maxQueueSize = 16,
  acquireTimeoutMs = 15000
): Promise<T> {
  const sem = getGlobalFfmpegSemaphore();
  if (sem.active >= sem.maxConcurrent) {
    if (sem.queue.length >= maxQueueSize) {
      throw new Error('FFMPEG_SEMAPHORE_QUEUE_FULL');
    }
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const wake = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const idx = sem.queue.indexOf(wake);
        if (idx >= 0) sem.queue.splice(idx, 1);
        reject(new Error('FFMPEG_SEMAPHORE_ACQUIRE_TIMEOUT'));
      }, acquireTimeoutMs);
      sem.queue.push(wake);
    });
  }

  sem.active += 1;
  try {
    return await task();
  } finally {
    sem.active = Math.max(0, sem.active - 1);
    const next = sem.queue.shift();
    if (next) next();
  }
}

function runFfmpegAsyncLimited(args: string[], timeoutMs = 8000): Promise<void> {
  return withFfmpegSemaphore(
    () =>
      new Promise<void>((resolve, reject) => {
        execFile(
          'ffmpeg',
          args,
          {
            timeout: timeoutMs,
            maxBuffer: 1024 * 1024,
            windowsHide: true
          },
          (err) => {
            if (err) {
              reject(err);
              return;
            }
            resolve();
          }
        );
      })
  );
}

function isValidRasterMagic(buffer: Buffer): boolean {
  if (buffer.length < 4) return false;
  // JPEG
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  // PNG
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return true;
  // GIF
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) return true;
  // WEBP
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return true;
  }
  return false;
}

type PreparedMedia =
  | { kind: 'path'; url: string }
  | { kind: 'buffer'; buffer: Buffer; ext: string; prefix: string }
  | null;

function prepareValidatedMedia(dataUriOrUrl: string | undefined | null, prefix: string): PreparedMedia {
  if (!dataUriOrUrl || typeof dataUriOrUrl !== 'string') return null;
  const trimmed = dataUriOrUrl.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^data:image\/(jpeg|jpg|png|webp|gif);base64,(.+)$/i);
  if (!match) {
    if (
      (trimmed.startsWith('/uploads/') || trimmed.startsWith('/assets/')) &&
      !trimmed.startsWith('//') &&
      !trimmed.includes('..') &&
      !/[\u0000-\u001F\u007F<>"'\\]/.test(trimmed) &&
      trimmed.length <= 256
    ) {
      return { kind: 'path', url: trimmed };
    }
    return null;
  }
  try {
    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0 || buffer.length > 4 * 1024 * 1024 || !isValidRasterMagic(buffer)) {
      return null;
    }
    return { kind: 'buffer', buffer, ext, prefix };
  } catch {
    return null;
  }
}

async function flushPreparedMedia(prepared: PreparedMedia, writtenFiles: string[]): Promise<string> {
  if (!prepared) return '';
  if (prepared.kind === 'path') return prepared.url;

  const { buffer, ext, prefix } = prepared;
  const uploadDir = path.join(process.cwd(), 'public', 'uploads');
  await fs.promises.mkdir(uploadDir, { recursive: true });
  const filename = `${prefix}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${ext}`;
  const targetPath = path.join(uploadDir, filename);
  await fs.promises.writeFile(targetPath, buffer);
  try {
    await fs.promises.chmod(targetPath, 0o644);
  } catch {}
  writtenFiles.push(targetPath);

  // 服务端异步压缩头像 (<=180px) 与横幅 (<=960px)，受最大 2 路信号量池和 8s 超时保护
  const minBytes = prefix === 'avatar' ? 15 * 1024 : 45 * 1024;
  if (buffer.length > minBytes && ext !== 'webp' && ext !== 'gif') {
    const maxW = prefix === 'avatar' ? 180 : 960;
    const tmpPath = `${targetPath}.opt.${ext}`;
    writtenFiles.push(tmpPath);
    try {
      await runFfmpegAsyncLimited(
        ['-y', '-i', targetPath, '-vf', `scale='min(${maxW},iw)':-2`, '-q:v', '6', tmpPath],
        8000
      );
      try {
        const newStat = await fs.promises.stat(tmpPath);
        if (newStat.size > 512 && newStat.size < buffer.length) {
          await fs.promises.rename(tmpPath, targetPath);
          try {
            await fs.promises.chmod(targetPath, 0o644);
          } catch {}
        } else {
          await fs.promises.unlink(tmpPath);
        }
      } catch {
        // tmpPath 不存在或读取失败时忽略，保留原文件
      }
    } catch {
      try {
        await fs.promises.unlink(tmpPath);
      } catch {}
    }
  }

  return `/uploads/${filename}`;
}

function cleanupWrittenFiles(writtenFiles: string[]): void {
  for (const filePath of writtenFiles) {
    try {
      if (filePath && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {}
  }
}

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

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  if (!enforceSameOriginWrite(req, res)) {
    return;
  }

  if (isComplianceReviewModeEnabled(req)) {
    return res.status(403).json({
      success: false,
      error: '当前仅限内部已有成员登录，暂不开放新账号注册',
      code: 'REGISTER_DISABLED'
    });
  }

  if (!enforceAntiScraper(req, res, { category: 'auth', maxPerMinute: 12 })) {
    return;
  }

  const clientIp = getClientIp(req);
  const deviceCtx = extractClientDeviceContext(req, res);
  const regGuard = checkRegistrationGuard(clientIp, 'step2', deviceCtx);
  if (!regGuard.allowed) {
    if (regGuard.retryAfterSeconds) {
      res.setHeader('Retry-After', String(regGuard.retryAfterSeconds));
    }
    return res.status(regGuard.status || 429).json({
      success: false,
      error: regGuard.error || '当前网络短时间内注册账号过多，请稍后再试',
      code: regGuard.code || 'REGISTER_QUOTA_EXCEEDED'
    });
  }

  const writtenFiles: string[] = [];
  try {
    const {
      step1Token,
      avatar,
      bannerUrl,
      coverPhotoURL,
      bio,
      gender,
      birthday,
      grade,
      publicKey,
      privateKeyPkcs8
    } = req.body || {};
    const className = req.body?.class ?? req.body?.className ?? '';

    // 1. 校验 step1Token 与设备指纹绑定（防跨脚本/跨设备转交 step1Token 批量代注册）
    if (!step1Token || typeof step1Token !== 'string') {
      return res.status(400).json({ success: false, error: '缺少 step1Token', code: 'INVALID_STEP1_TOKEN' });
    }
    const payload = verifyToken<any>(step1Token);
    if (!payload || payload.stage !== 'step1' || !payload.uid || !payload.account) {
      return res.status(400).json({ success: false, error: '注册会话已过期或无效，请返回第一步重试', code: 'INVALID_STEP1_TOKEN' });
    }

    const tokenDid = typeof payload.regDid === 'string' ? payload.regDid.trim() : '';
    const tokenHw = typeof payload.regHw === 'string' ? payload.regHw.trim() : '';
    const currDid = deviceCtx.deviceId || '';
    const currHw = deviceCtx.hwFp || '';
    if ((tokenDid && currDid !== tokenDid) || (tokenHw && currHw !== tokenHw)) {
      return res.status(403).json({
        success: false,
        error: '注册会话设备环境发生变化，请在同一浏览器重新发起注册',
        code: 'STEP1_DEVICE_MISMATCH'
      });
    }

    // 1.5 校验 Step 1 携带并绑定的密码学挑战证明（防伪造/跳过 Step 1 挑战）
    const proofCheck = verifyStep2ChallengeProof(payload);
    if (!proofCheck.ok) {
      return res.status(proofCheck.status).json({
        success: false,
        error: proofCheck.error,
        code: proofCheck.code
      });
    }

    // 2. 用 Node crypto 强校验合法 P-256 SPKI 公钥结构并规范化（在任何磁盘写操作之前执行）
    const cleanPublicKey = validateAndCanonicalizeP256PublicKey(publicKey);
    if (!cleanPublicKey) {
      return res.status(400).json({ success: false, error: '公钥不能为空或非合法的 P-256 加密公钥格式', code: 'VALIDATION_FAILED' });
    }

    // 3. 生日、年级、班级、头像、背景图、签名、性别纯内存校验与清洗（零磁盘写入、零 ffmpeg）
    let autoGrade = '';
    let autoClass = '';
    const accTrimmed = String(payload.account || '').trim();
    const m6 = accTrimmed.match(/^(\d{2})(\d{2})(\d{2})$/);
    const m8 = accTrimmed.match(/^20(\d{2})(\d{2})(\d{2})$/);
    const matched = m6 || m8;
    if (matched) {
      const yNum = parseInt(matched[1], 10);
      const cNum = parseInt(matched[2], 10);
      const sNum = parseInt(matched[3], 10);
      if (yNum >= 15 && yNum <= 35 && cNum >= 1 && cNum <= 99 && sNum >= 1 && sNum <= 99) {
        autoGrade = `${matched[1]}级`;
        autoClass = `${cNum}班`;
      }
    }

    const cleanBirthday =
      typeof birthday === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(birthday.trim())
        ? birthday.trim()
        : '';
    const cleanGrade = (typeof grade === 'string' && grade.trim()) ? grade.trim() : autoGrade;
    const cleanClassName = (typeof className === 'string' && className.trim()) ? className.trim() : autoClass;
    const cleanBio = typeof bio === 'string' ? bio.trim().slice(0, 160) : '';
    const cleanGender = typeof gender === 'string' ? gender.trim().slice(0, 16) : '';

    const rawAvatar = typeof avatar === 'string' && avatar.trim() ? avatar.trim() : payload.avatar;
    const preparedAvatar = prepareValidatedMedia(rawAvatar, 'avatar');

    const rawBanner =
      typeof bannerUrl === 'string' && bannerUrl.trim()
        ? bannerUrl.trim()
        : typeof coverPhotoURL === 'string' && coverPhotoURL.trim()
        ? coverPhotoURL.trim()
        : '';
    const preparedBanner = rawBanner ? prepareValidatedMedia(rawBanner, 'banner') : null;

    // 4. 在 IMMEDIATE 排他事务内执行账号/UID 唯一性检查与 step1Token 原子单次消费防重放
    const db = getDb();
    const now = Date.now();
    const tokenHash = crypto.createHash('sha256').update(step1Token).digest('hex');
    const tokenExpiresAt =
      typeof payload.exp === 'number' && Number.isFinite(payload.exp)
        ? payload.exp * 1000
        : now + 15 * 60 * 1000;

    const claimTx = db.transaction(() => {
      db.prepare('DELETE FROM consumed_step1_tokens WHERE expires_at < ?').run(now);
      db.prepare('DELETE FROM reserved_accounts WHERE expires_at < ?').run(now);

      const existingUser = db
        .prepare('SELECT 1 FROM users WHERE uid = ? OR account = ? COLLATE NOCASE LIMIT 1')
        .get(String(payload.uid), accTrimmed);
      if (existingUser) {
        return { conflict: true };
      }

      const reservedRow = db
        .prepare('SELECT token FROM reserved_accounts WHERE account = ? COLLATE NOCASE LIMIT 1')
        .get(accTrimmed) as { token: string } | undefined;
      if (reservedRow && reservedRow.token !== step1Token) {
        return { conflict: true };
      }

      const consumeRes = db
        .prepare(
          `INSERT OR IGNORE INTO consumed_step1_tokens (token_hash, uid, account, consumed_at, expires_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(tokenHash, String(payload.uid), accTrimmed, now, tokenExpiresAt);

      if (consumeRes.changes === 0) {
        return { conflict: true };
      }

      return { conflict: false };
    });

    const claimResult = claimTx.immediate();
    if (claimResult.conflict) {
      return res.status(409).json({
        success: false,
        error: '该用户已完成注册或账号已存在',
        code: 'USER_ALREADY_EXISTS'
      });
    }

    // 5. 仅在唯一性与防重放原子占位成功后，才异步落盘媒体文件并计算指纹/托管私钥
    const savedAvatarUrl = (await flushPreparedMedia(preparedAvatar, writtenFiles)) || '/assets/avatars/default.png';
    const savedBannerUrl = preparedBanner ? (await flushPreparedMedia(preparedBanner, writtenFiles)) || null : null;

    // 强制由服务端基于已校验 SPKI 公钥字节计算防伪指纹，忽略一切客户端自报指纹字符串
    const publicKeyFingerprint =
      computeFingerprint(cleanPublicKey) ||
      `FP: ${Array.from(crypto.createHash('sha256').update(Buffer.from(cleanPublicKey, 'base64')).digest().subarray(0, 16))
        .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
        .join(':')}`;

    const cleanPrivateKeyPkcs8 = normalizeSpkiBase64(privateKeyPkcs8);
    const e2eeAutoPrivateKey =
      cleanPrivateKeyPkcs8 && cleanPrivateKeyPkcs8.length >= 40
        ? encryptAutoPrivateKey(cleanPrivateKeyPkcs8, String(payload.uid))
        : null;

    // 6. 用户正式落库（同时持久化设备 ID、硬件指纹及初始免 PIN 私钥备份）
    const user = createUser({
      uid: payload.uid,
      account: payload.account,
      passwordHash: payload.passwordHash,
      passwordSalt: payload.passwordSalt,
      nickname: payload.nickname,
      avatarUrl: savedAvatarUrl,
      bannerUrl: savedBannerUrl,
      bio: cleanBio,
      gender: cleanGender,
      birthday: cleanBirthday,
      grade: cleanGrade,
      className: cleanClassName,
      publicKey: cleanPublicKey,
      publicKeyFingerprint,
      e2eeAutoPrivateKey,
      registerIp: clientIp || payload.regIp || null,
      registerDeviceId: deviceCtx.deviceId || payload.regDid || null,
      hwFingerprint: deviceCtx.hwFp || payload.regHw || null
    });

    clearActiveReservation(accTrimmed);
    recordUserActivity(user.uid, true);
    touchUserIp(user.uid, clientIp || payload.regIp, { isRegister: true, force: true });
    touchUserDevice(
      user.uid,
      {
        ...deviceCtx,
        deviceId: deviceCtx.deviceId || payload.regDid || '',
        hwFp: deviceCtx.hwFp || payload.regHw || ''
      },
      { isRegister: true, force: true }
    );

    // 7. 签发登录 Token
    const token = signToken({
      uid: user.uid,
      account: user.account,
      grade: user.grade,
      className: user.class_name,
      stage: 'full',
      tokenVersion: user.token_version ?? 1
    }, 30 * 86400);

    setAuthCookie(res, token, req);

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
      bio: user.bio || '',
      gender: user.gender || '',
      birthday: user.birthday || '',
      grade: user.grade || '',
      class: user.class_name || '',
      className: user.class_name || '',
      publicKey: user.public_key,
      publicKeyFingerprint: user.public_key_fingerprint,
      following: [] as string[],
      followers: [] as string[],
      followersCount: user.followers_count,
      followingCount: user.following_count,
      tweetsCount: user.tweets_count
    };

    return res.status(200).json({
      success: true,
      token,
      user: userDto
    });
  } catch (error: any) {
    cleanupWrittenFiles(writtenFiles);
    if (
      error?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
      error?.code === 'SQLITE_CONSTRAINT' ||
      (error?.message && error.message.includes('UNIQUE constraint failed'))
    ) {
      return res.status(409).json({
        success: false,
        error: '该用户已完成注册或账号已存在',
        code: 'USER_ALREADY_EXISTS'
      });
    }
    console.error('Step 2 registration error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
