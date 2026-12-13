// src/pages/api/auth/register/step1.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { generateUniqueNumericUid, isAccountTaken, reserveAccount } from '@server/dao/userDao';
import { enforceSameOriginWrite, hashPasswordAsync, signToken } from '@server/auth';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@server/passwordChange';
import { enforceAntiScraper, getClientIp } from '@server/rateLimit';
import { checkRegistrationGuard, extractClientDeviceContext } from '@server/ipBan';
import { isComplianceReviewModeEnabled } from '@server/siteGuardSettings';
import {
  checkActiveReservationQuota,
  computeStep2ChallengeProof,
  recordActiveReservation,
  verifyAndConsumeRegistrationChallenge
} from '@server/regChallenge';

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
  const regGuard = checkRegistrationGuard(clientIp, 'step1', deviceCtx);
  if (!regGuard.allowed) {
    if (regGuard.retryAfterSeconds) {
      res.setHeader('Retry-After', String(regGuard.retryAfterSeconds));
    }
    return res.status(regGuard.status || 429).json({
      success: false,
      error: regGuard.error || '注册操作受限',
      code: regGuard.code || 'REGISTER_RATE_LIMITED'
    });
  }

  try {
    const {
      account,
      password,
      nickname,
      avatar,
      challengeToken,
      powNonce,
      turnstileToken
    } = req.body || {};

    // 0. 必须携带挑战令牌与工作量证明答案（阻断无验证直调 step1）
    if (
      typeof challengeToken !== 'string' ||
      !challengeToken.trim() ||
      typeof powNonce !== 'string' ||
      !powNonce.trim()
    ) {
      return res.status(400).json({
        success: false,
        error: '缺少注册安全校验凭证，请刷新页面后重试',
        code: 'CHALLENGE_REQUIRED'
      });
    }

    // 1. 账号校验：非空、非纯空白，长度 3~32 字符，仅字母数字下划线
    if (!account || typeof account !== 'string') {
      return res.status(400).json({ success: false, error: '账号不能为空', code: 'VALIDATION_FAILED' });
    }
    const trimmedAccount = account.trim();
    if (trimmedAccount.length < 3 || trimmedAccount.length > 32 || !/^[a-zA-Z0-9_]{3,32}$/.test(trimmedAccount)) {
      return res.status(400).json({ success: false, error: '账号格式不合法，需为3-32位字母数字下划线', code: 'VALIDATION_FAILED' });
    }

    // 2. 密码校验：长度至少 8 位且不超过 64 位
    if (!password || typeof password !== 'string' || password.trim().length < PASSWORD_MIN_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `密码长度不能少于 ${PASSWORD_MIN_LENGTH} 位`,
        code: 'VALIDATION_FAILED'
      });
    }
    if (password.trim().length > PASSWORD_MAX_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `密码长度不能超过 ${PASSWORD_MAX_LENGTH} 位`,
        code: 'VALIDATION_FAILED'
      });
    }

    // 3. 昵称校验
    if (!nickname || typeof nickname !== 'string' || nickname.trim().length === 0) {
      return res.status(400).json({ success: false, error: '昵称不能为空', code: 'VALIDATION_FAILED' });
    }

    // 4. 校验并原子单次消费密码学挑战（HMAC 签名 + IP 绑定 + >=2s 停留 + SHA-256 PoW + 可选 Turnstile）
    const challengeRes = await verifyAndConsumeRegistrationChallenge({
      challengeToken,
      powNonce,
      turnstileToken,
      rawIp: clientIp
    });
    if (!challengeRes.ok) {
      return res.status(challengeRes.status).json({
        success: false,
        error: challengeRes.error,
        code: challengeRes.code,
        ...(challengeRes.retryAfterMs ? { retryAfterMs: challengeRes.retryAfterMs } : {})
      });
    }

    // 5. 限制单 IP / 单设备 15 分钟内活跃学号预留占位上限（防批量抢占学号）
    const reserveQuota = checkActiveReservationQuota({
      rawIp: clientIp,
      deviceId: deviceCtx.deviceId,
      hwFp: deviceCtx.hwFp
    });
    if (!reserveQuota.allowed) {
      if (reserveQuota.retryAfterSeconds) {
        res.setHeader('Retry-After', String(reserveQuota.retryAfterSeconds));
      }
      return res.status(reserveQuota.code === 'REGISTER_GUARD_UNAVAILABLE' ? 503 : 429).json({
        success: false,
        error: reserveQuota.error || '当前网络未完成注册占位过多，请稍后再试',
        code: reserveQuota.code || 'RESERVATION_QUOTA_EXCEEDED'
      });
    }

    // 6. 账号冲突校验（查重）
    if (isAccountTaken(trimmedAccount)) {
      return res.status(409).json({ success: false, error: '账号已被注册', code: 'ACCOUNT_EXISTS' });
    }

    // 7. 生成 8 位纯数字 UID
    const assignedUid = generateUniqueNumericUid();

    // 8. 异步密码加盐散列（非阻塞事件循环）
    const { hash, salt } = await hashPasswordAsync(password);

    // 9. 签发暂存 Token (有效 15 分钟，绑定设备指纹与已消费挑战证明，防跨脚本代注册及绕过挑战)
    const challengeVerifiedAt = Date.now();
    const challengeProof = computeStep2ChallengeProof({
      nonce: challengeRes.nonce,
      ip: challengeRes.ip,
      uid: assignedUid,
      account: trimmedAccount,
      did: deviceCtx.deviceId || '',
      hw: deviceCtx.hwFp || ''
    });

    const step1Token = signToken({
      stage: 'step1',
      uid: assignedUid,
      account: trimmedAccount,
      passwordHash: hash,
      passwordSalt: salt,
      nickname: nickname.trim(),
      avatar: avatar || '/assets/avatars/default.png',
      regIp: challengeRes.ip,
      regDid: deviceCtx.deviceId || null,
      regHw: deviceCtx.hwFp || null,
      challengeNonce: challengeRes.nonce,
      challengeIssuedAt: challengeRes.issuedAt,
      challengeVerifiedAt,
      challengeProof
    }, 900);

    // 10. 并发原子预留账号锁定 + 记录 IP/设备活跃预留配额
    const reserved = reserveAccount(trimmedAccount, assignedUid, step1Token, 900 * 1000);
    if (!reserved) {
      return res.status(409).json({ success: false, error: '账号已被占用或正在注册中', code: 'ACCOUNT_EXISTS' });
    }
    recordActiveReservation({
      account: trimmedAccount,
      rawIp: clientIp,
      deviceId: deviceCtx.deviceId,
      hwFp: deviceCtx.hwFp,
      step1Token,
      expiresInMs: 900 * 1000
    });

    return res.status(200).json({
      success: true,
      step1Token,
      assignedUid,
      uid: assignedUid,
      handle: `@${assignedUid}`
    });
  } catch (error: any) {
    console.error('Step 1 registration error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
