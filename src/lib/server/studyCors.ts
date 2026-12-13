// src/lib/server/studyCors.ts
import { isProtectedAdminUser } from './adminAuth';
import { resolveUserVerification, verifyToken } from './auth';
import { getActiveAiModels } from './aiModelSettings';
import { getUserAiQuotaSummary, type AiQuotaSummaryDto } from './aiQuota';
import { findUserByUid, recordUserActivity } from './dao/userDao';
import {
  doesIpMatchRule,
  extractClientDeviceContext,
  findActiveBanForDevice,
  findActiveBanForIp,
  normalizeIp,
  touchUserDevice,
  touchUserIp
} from './ipBan';
import { getClientIp } from './rateLimit';
import type { NextApiRequest, NextApiResponse } from 'next';
import type { UserEntity } from './types/db';

const DEFAULT_PRODUCTION_STUDY_ORIGINS = new Set([
  'https://campus.example.com',
  'https://www.campus.example.com',
  'https://study.campus.example.com',
  'https://203.0.113.10',
  'https://campus.example.com',
  'https://www.campus.example.com',
  'https://study.campus.example.com'
]);

function getConfiguredStudyOrigins(): Set<string> {
  const out = new Set<string>();
  const raw = (process.env.STUDY_ALLOWED_ORIGINS || '').trim();
  if (!raw) return out;
  for (const part of raw.split(',')) {
    const item = part.trim();
    if (!item || item === '*') continue;
    try {
      const parsed = new URL(item);
      if (parsed.username || parsed.password) continue;
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      out.add(parsed.origin);
    } catch {
      // 忽略无效 origin 配置
    }
  }
  return out;
}

export function isTrustedStudyOrigin(origin: string): boolean {
  const clean = typeof origin === 'string' ? origin.trim() : '';
  if (!clean || clean === 'null' || /[\x00-\x1f\x7f\s]/.test(clean)) return false;
  if (DEFAULT_PRODUCTION_STUDY_ORIGINS.has(clean)) return true;
  if (getConfiguredStudyOrigins().has(clean)) return true;
  try {
    const parsed = new URL(clean);
    if (parsed.username || parsed.password) return false;
    if (parsed.origin !== clean) return false;

    const host = parsed.hostname.toLowerCase();
    if (
      process.env.NODE_ENV !== 'production' &&
      (host === 'localhost' || host === '127.0.0.1') &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function hasNonEmptyHeaderValue(val: string | string[] | undefined): boolean {
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.some((item) => typeof item === 'string' && item.trim().length > 0);
  return false;
}

function matchesTrustedGatewayIpRule(ip: string, rule: string): boolean {
  return doesIpMatchRule(ip, rule);
}

/**
 * 校验请求是否来自受信任的内部 Study 网关调用方（如本机直连 127.0.0.1 的 jw-study-api）：
 * - 真实 TCP socket.remoteAddress 必须为本机环回或显式配置的 TRUSTED_STUDY_GATEWAY_IPS
 * - 必须拒绝携带任意反向代理头（x-forwarded-for / x-real-ip / cf-connecting-ip / x-forwarded-host / forwarded）的请求，
 *   防止公网客户端经 Nginx 转发后伪装成 127.0.0.1 绕过来源校验。
 */
export function isTrustedInternalStudyCaller(req: NextApiRequest): boolean {
  const rawAddr =
    req.socket?.remoteAddress ||
    (req as unknown as { connection?: { remoteAddress?: string } }).connection?.remoteAddress;
  const socketIp = normalizeIp(rawAddr);
  if (!socketIp) return false;

  const proxyHeaders = [
    'x-forwarded-for',
    'x-real-ip',
    'cf-connecting-ip',
    'x-forwarded-host',
    'forwarded'
  ] as const;
  for (const h of proxyHeaders) {
    if (hasNonEmptyHeaderValue(req.headers?.[h])) {
      return false;
    }
  }

  if (socketIp === '127.0.0.1' || socketIp === '::1' || socketIp.startsWith('127.')) {
    return true;
  }

  const rawAllowed = (process.env.TRUSTED_STUDY_GATEWAY_IPS || '').trim();
  if (!rawAllowed) return false;
  for (const part of rawAllowed.split(',')) {
    let rule = part.trim().toLowerCase();
    if (!rule) continue;
    if (rule.startsWith('::ffff:')) rule = rule.slice(7);
    if (!rule.includes('/')) rule = normalizeIp(rule);
    if (rule && matchesTrustedGatewayIpRule(socketIp, rule)) {
      return true;
    }
  }
  return false;
}

/**
 * 为 Campus Study 跨源/同源请求附加严格白名单 CORS 与安全响应头（禁止 * + credentials 反模式）
 * 若请求为 OPTIONS 预检请求，直接响应 204 并返回 true
 */
export function applyStudyCors(req: NextApiRequest, res: NextApiResponse): boolean {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  res.setHeader('Vary', 'Origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');

  if (origin && isTrustedStudyOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Requested-With, X-Background-Poll'
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'X-JW-Study-Model, X-JW-Study-Tier'
    );
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return true;
  }
  return false;
}

export interface StudyUserProfileDto {
  uid: string;
  account: string;
  nickname: string;
  avatarUrl: string;
  verified: boolean;
  verifiedType: 'blue' | 'black' | 'gold' | null;
  isAdmin: boolean;
  isMuted: boolean;
  grade: string;
  className: string;
  bio: string;
  tier: 'verified' | 'standard';
  model: string;
  assignedModel: string;
  assignedModels: string[];
  unlimited: boolean;
  phoneBound: boolean;
  phoneMasked: string | null;
  aiQuota: AiQuotaSummaryDto;
}

export function resolveStudyTierAndModel(user: UserEntity): {
  verified: boolean;
  verifiedType: 'blue' | 'black' | 'gold' | null;
  isAdmin: boolean;
  tier: 'verified' | 'standard';
  assignedModel: string;
  assignedModels: string[];
  unlimited: boolean;
} {
  const isAdmin = isProtectedAdminUser(user);
  const ver = resolveUserVerification(user);
  const isVerifiedTier = Boolean(ver.verified || isAdmin);
  const assignedModels = isVerifiedTier
    ? getActiveAiModels('study_verified')
    : getActiveAiModels('study_free');
  const assignedModel = assignedModels[0] || 'gemini-4-hydrogen';
  return {
    verified: isVerifiedTier,
    verifiedType: ver.verifiedType,
    isAdmin,
    tier: isVerifiedTier ? 'verified' : 'standard',
    assignedModel,
    assignedModels,
    unlimited: false
  };
}

export function buildStudyUserProfile(user: UserEntity): StudyUserProfileDto {
  const tierInfo = resolveStudyTierAndModel(user);
  const aiQuota = getUserAiQuotaSummary(user, { requirePhone: true });
  const nickname = user.nickname && user.nickname.trim() ? user.nickname : user.account || user.uid;
  const avatarUrl =
    user.avatar_url && user.avatar_url.trim() ? user.avatar_url : '/assets/twitter-avatar.jpg';
  return {
    uid: user.uid,
    account: user.account,
    nickname,
    avatarUrl,
    verified: tierInfo.verified,
    verifiedType: tierInfo.verifiedType,
    isAdmin: tierInfo.isAdmin,
    isMuted: user.is_muted === 1,
    grade: user.grade ?? '',
    className: user.class_name ?? '',
    bio: user.bio ?? '',
    tier: tierInfo.tier,
    model: tierInfo.assignedModel,
    assignedModel: tierInfo.assignedModel,
    assignedModels: tierInfo.assignedModels,
    unlimited: tierInfo.unlimited,
    phoneBound: aiQuota.phoneBound,
    phoneMasked: aiQuota.phoneMasked,
    aiQuota
  };
}

/**
 * 专为 Campus Study 网关定制的实时身份与风控守卫：
 * - 优先检测账号封禁 (USER_BANNED) / 设备封禁 (DEVICE_BANNED) / IP 封禁 (IP_BANNED)，确保被封号用户立即返回 403 而非被 getAuthenticatedUser 吞为 401
 * - 允许被禁言同学 (is_muted === 1) 正常在 Campus Study 自习
 */
export function authenticateStudyUser(
  req: NextApiRequest,
  res: NextApiResponse,
  options: { probe?: boolean } = {}
): { user: UserEntity } | null {
  const isProbe = Boolean(options.probe);
  const clientIp = getClientIp(req);
  const deviceCtx = extractClientDeviceContext(req, res);

  let rawToken: string | null = null;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer '))
    rawToken = authHeader.substring(7).trim();
  else if (req.cookies && req.cookies.auth_token)
    rawToken = req.cookies.auth_token;

  const decoded = rawToken
    ? verifyToken<{ uid?: string; stage?: string; tokenVersion?: number }>(rawToken)
    : null;

  const user =
    decoded && decoded.uid && decoded.stage !== 'step1'
      ? findUserByUid(decoded.uid)
      : null;

  if (user && user.is_banned === 1) {
    res.status(403).json({
      success: false,
      authenticated: false,
      banned: true,
      error: '您的论坛账号已被封禁，禁止使用 Campus Study',
      code: 'USER_BANNED'
    });
    return null;
  }

  const isAdmin = isProtectedAdminUser(user);

  if (!isAdmin) {
    if (findActiveBanForDevice(deviceCtx)) {
      res.status(403).json({
        success: false,
        authenticated: false,
        banned: true,
        error: '当前设备已被管理员封禁，禁止使用 Campus Study',
        code: 'DEVICE_BANNED'
      });
      return null;
    }
    if (findActiveBanForIp(clientIp, { includeSharedProtect: false })) {
      res.status(403).json({
        success: false,
        authenticated: false,
        banned: true,
        error: '当前网络 IP 已被管理员封禁，禁止使用 Campus Study',
        code: 'IP_BANNED'
      });
      return null;
    }
  }

  const dbVersion = user ? user.token_version ?? 1 : 1;
  const tokenVersion = decoded ? decoded.tokenVersion ?? 1 : 1;
  const isValidSession = Boolean(
    decoded &&
      decoded.uid &&
      decoded.stage !== 'step1' &&
      user &&
      tokenVersion === dbVersion
  );

  if (!isValidSession || !user) {
    if (isProbe)
      res.status(200).json({
        success: true,
        authenticated: false,
        user: null
      });
    else
      res.status(401).json({
        success: false,
        error: '请先登录校园论坛账号',
        code: 'UNAUTHORIZED'
      });
    return null;
  }

  if (!isProbe) {
    recordUserActivity(user.uid, false);
    touchUserIp(user.uid, clientIp);
    touchUserDevice(user.uid, deviceCtx);
  }

  return { user };
}
