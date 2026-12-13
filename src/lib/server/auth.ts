// src/lib/server/auth.ts
import crypto from 'crypto';
import type { IncomingMessage } from 'http';
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from './db';
import {
  extractClientIp,
  extractClientDeviceContext,
  findActiveBanForIp,
  findActiveBanForDevice,
  normalizeIp,
  touchUserIp,
  touchUserDevice,
  shouldUseSecureCookie
} from './ipBan';
import type { UserEntity } from './types/db';

export { shouldUseSecureCookie };

const DEFAULT_ALLOWED_SITE_ORIGINS = new Set<string>([
  'https://campus.example.com',
  'https://www.campus.example.com',
  'https://study.campus.example.com',
  'https://203.0.113.10',
  'https://campus.example.com',
  'https://www.campus.example.com',
  'https://study.campus.example.com'
]);

function getConfiguredAllowedOrigins(): Set<string> {
  const out = new Set<string>();
  const rawSources = [
    process.env.ALLOWED_ORIGINS,
    process.env.STUDY_ALLOWED_ORIGINS,
    process.env.NEXT_PUBLIC_SITE_URL
  ];
  for (const src of rawSources) {
    if (!src) continue;
    for (const part of src.split(',')) {
      const trimmed = part.trim();
      if (!trimmed || trimmed === '*' || trimmed === 'null') continue;
      try {
        const parsed = new URL(trimmed);
        if (parsed.username || parsed.password) continue;
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
        out.add(parsed.origin);
      } catch {
        // 忽略无效配置
      }
    }
  }
  return out;
}

export function isAllowedSiteOrigin(rawOrigin: string): boolean {
  const clean = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
  if (!clean || clean === 'null' || /[\x00-\x1f\x7f\s]/.test(clean)) {
    return false;
  }
  if (DEFAULT_ALLOWED_SITE_ORIGINS.has(clean)) return true;
  if (getConfiguredAllowedOrigins().has(clean)) return true;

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

function hasHeaderValue(val: string | string[] | undefined): boolean {
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.some((v) => typeof v === 'string' && v.trim().length > 0);
  return false;
}

/**
 * 判定是否为无反向代理转发头的本机环回内部服务直连调用（如 127.0.0.1 上的 jw-study-api / jw-vpn-quota）
 */
export function isDirectLoopbackInternalCall(req: NextApiRequest): boolean {
  const proxyHeaders = [
    'x-forwarded-for',
    'x-real-ip',
    'cf-connecting-ip',
    'x-forwarded-host',
    'forwarded'
  ] as const;
  for (const h of proxyHeaders) {
    if (hasHeaderValue(req.headers?.[h])) {
      return false;
    }
  }
  const rawAddr =
    req.socket?.remoteAddress ||
    (req as unknown as { connection?: { remoteAddress?: string } }).connection?.remoteAddress;
  if (!rawAddr && process.env.NODE_ENV === 'test') {
    return true;
  }
  const socketIp = normalizeIp(rawAddr);
  return socketIp === '127.0.0.1' || socketIp === '::1' || socketIp.startsWith('127.');
}

/**
 * 统一写接口 CSRF Origin / Referer 防护守卫：
 * - GET / HEAD / OPTIONS 只读或预检请求直接放行
 * - 携带 Origin 头时必须精确匹配站点合法域名白名单（拒绝 Origin: null、跨站域或泛子域）
 * - 未携带 Origin 时回退核验 Referer 的 origin 是否在白名单内
 * - 无 Origin 且无 Referer 时：仅放行受信任本机环回直连调用，或显式纯 Authorization: Bearer（无 auth_token Cookie）的 API 客户端；一切无源头的 Cookie 写请求一律 403 拒绝
 */
export function enforceSameOriginWrite(
  req: NextApiRequest,
  res: NextApiResponse,
  options: { allowBearerWithoutCookie?: boolean } = {}
): boolean {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const rawOrigin = req.headers?.origin;
  const originStr = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
  if (typeof originStr === 'string' && originStr.trim().length > 0) {
    if (!isAllowedSiteOrigin(originStr.trim())) {
      res.status(403).json({
        success: false,
        error: '请求来源 (Origin) 未通过同源安全校验，操作已被拒绝',
        code: 'CSRF_ORIGIN_DENIED'
      });
      return false;
    }
    return true;
  }

  const rawReferer = req.headers?.referer;
  const refererStr = Array.isArray(rawReferer) ? rawReferer[0] : rawReferer;
  if (typeof refererStr === 'string' && refererStr.trim().length > 0) {
    let refOrigin = '';
    try {
      refOrigin = new URL(refererStr.trim()).origin;
    } catch {
      refOrigin = '';
    }
    if (!refOrigin || !isAllowedSiteOrigin(refOrigin)) {
      res.status(403).json({
        success: false,
        error: '请求引用来源 (Referer) 未通过同源安全校验，操作已被拒绝',
        code: 'CSRF_ORIGIN_DENIED'
      });
      return false;
    }
    return true;
  }

  if (isDirectLoopbackInternalCall(req)) {
    return true;
  }

  if (options.allowBearerWithoutCookie) {
    const authHeader = req.headers?.authorization;
    const hasBearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ') && authHeader.slice(7).trim().length > 0;
    const hasAuthCookie =
      Boolean(req.cookies?.auth_token) ||
      (typeof req.headers?.cookie === 'string' && /(?:^|;\s*)auth_token=/.test(req.headers.cookie));
    if (hasBearer && !hasAuthCookie) {
      return true;
    }
  }

  res.status(403).json({
    success: false,
    error: '缺少同源请求标识 (Origin/Referer)，已拒绝疑似跨站写操作',
    code: 'CSRF_ORIGIN_REQUIRED'
  });
  return false;
}

// 已知历史弱默认密钥摘要（SHA-256 hex），禁止在源码中出现明文默认密钥
const KNOWN_WEAK_JWT_SECRET_HASHES = new Set<string>([
  '4315a66b4ad3d0a5d26a636ca6d094522e8b4bef9ebf92482a60c3c067c1f0f7',
  '79a37d44d8a763df484868652af1cbed51820409d3384d44e8c7b7b95c0dd5a5',
  'ec485373b8e90b8e64163375339293c5c7ec4a2a9904046a0f9e0a32e7e0d5bc',
  '23f4d99f562bdf88d62b016cf99f0e32cc510c6f2cb567c3ff9db5639b2ee810',
  '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
  'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f'
]);

/**
 * 惰性运行时获取 JWT_SECRET（绝不在模块顶层求值抛错，保障 next build 编译期正常；运行期严格 Fail-Closed）
 */
export function getJwtSecret(): string {
  const raw = (process.env.JWT_SECRET || '').trim();
  if (!raw) {
    throw new Error('[Auth] JWT_SECRET is not configured (Fail-Closed)');
  }
  const digest = crypto.createHash('sha256').update(raw).digest('hex');
  if (KNOWN_WEAK_JWT_SECRET_HASHES.has(digest)) {
    throw new Error('[Auth] JWT_SECRET uses a banned weak/default value (Fail-Closed)');
  }
  const minLength = process.env.NODE_ENV === 'production' ? 32 : 16;
  if (raw.length < minLength) {
    throw new Error(
      `[Auth] JWT_SECRET must be at least ${minLength} characters (Fail-Closed)`
    );
  }
  return raw;
}

export const ONLINE_WINDOW_MS = 2 * 60 * 1000;

declare global {
  // eslint-disable-next-line no-var
  var __campusPresenceMap: Map<string, number> | undefined;
  // eslint-disable-next-line no-var
  var __campusOfflineSet: Set<string> | undefined;
  // eslint-disable-next-line no-var
  var __campusLastDbTouchMap: Map<string, number> | undefined;
}

function getPresenceMap(): Map<string, number> {
  if (!globalThis.__campusPresenceMap) {
    globalThis.__campusPresenceMap = new Map<string, number>();
  }
  return globalThis.__campusPresenceMap;
}

function getOfflineSet(): Set<string> {
  if (!globalThis.__campusOfflineSet) {
    globalThis.__campusOfflineSet = new Set<string>();
  }
  return globalThis.__campusOfflineSet;
}

function getLastDbTouchMap(): Map<string, number> {
  if (!globalThis.__campusLastDbTouchMap) {
    globalThis.__campusLastDbTouchMap = new Map<string, number>();
  }
  return globalThis.__campusLastDbTouchMap;
}

/**
 * 获取北京时间 (UTC+8) 的 YYYY-MM-DD 日期字符串
 */
export function getBeijingDateStr(ts = Date.now()): string {
  return new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * 记录用户在线活跃心跳、每日日活 (DAU) 与真实前台在线时长 (online_seconds)，内置 20 秒写库节流避免高频 IO
 */
export function recordUserActivity(
  uid: string,
  forceDbWrite = false,
  explicitForegroundSec?: number
): void {
  if (!uid) return;
  const now = Date.now();
  const presenceMap = getPresenceMap();
  const offlineSet = getOfflineSet();
  const lastTouchMap = getLastDbTouchMap();

  const prevPresence = presenceMap.get(uid) || 0;
  presenceMap.set(uid, now);
  offlineSet.delete(uid);

  const lastWrite = lastTouchMap.get(uid) || 0;
  if (!forceDbWrite && now - lastWrite < 20_000) {
    return;
  }

  let addOnlineSec = 0;
  const hasExplicitFg =
    typeof explicitForegroundSec === 'number' && Number.isFinite(explicitForegroundSec);
  if (hasExplicitFg) {
    addOnlineSec = Math.max(0, Math.min(120, Math.round(explicitForegroundSec!)));
  } else if (prevPresence > 0) {
    const gapSec = Math.round((now - prevPresence) / 1000);
    if (gapSec > 0 && gapSec <= 180) {
      addOnlineSec = Math.min(60, gapSec);
    } else {
      addOnlineSec = 15;
    }
  } else {
    addOnlineSec = 20;
  }

  lastTouchMap.set(uid, now);
  const persistSec = hasExplicitFg ? addOnlineSec : Math.max(15, addOnlineSec);

  try {
    const db = getDb();
    const dateStr = getBeijingDateStr(now);
    db.prepare('UPDATE users SET last_seen_at = ? WHERE uid = ?').run(now, uid);
    db.prepare(`
      INSERT INTO user_daily_activity (
        uid, activity_date, first_seen_at, last_seen_at, hit_count, online_seconds, last_active_ping_at
      )
      VALUES (?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(uid, activity_date) DO UPDATE SET
        last_seen_at = excluded.last_seen_at,
        hit_count = hit_count + 1,
        online_seconds = MIN(86400, online_seconds + excluded.online_seconds),
        last_active_ping_at = excluded.last_active_ping_at
    `).run(uid, dateStr, now, now, persistSec, now);
  } catch {
    // 忽略瞬时锁异常
  }
}

/**
 * 用户主动退出登录时标记离线并记录最后上线时间
 */
export function markUserOffline(uid: string): void {
  if (!uid) return;
  const now = Date.now();
  getOfflineSet().add(uid);
  getPresenceMap().set(uid, now);
  getLastDbTouchMap().set(uid, now);
  try {
    const db = getDb();
    db.prepare('UPDATE users SET last_seen_at = ? WHERE uid = ?').run(now, uid);
  } catch {}
}

/**
 * 彻底清除已删除账号在内存中的在线状态缓存
 */
export function clearUsersPresenceInMemory(uids: string[]): void {
  if (!uids || uids.length === 0) return;
  const presenceMap = getPresenceMap();
  const offlineSet = getOfflineSet();
  const lastTouchMap = getLastDbTouchMap();
  for (const uid of uids) {
    if (!uid) continue;
    presenceMap.delete(uid);
    offlineSet.delete(uid);
    lastTouchMap.delete(uid);
  }
}

/**
 * 获取用户最新的最后上线时间戳（融合内存实时心跳与数据库持久化记录）
 */
export function getEffectiveLastSeenAt(uid: string, dbLastSeenAt?: number | null): number | null {
  const memTs = getPresenceMap().get(uid) || 0;
  const dbTs = dbLastSeenAt || 0;
  const latest = Math.max(memTs, dbTs);
  return latest > 0 ? latest : null;
}

/**
 * 判断用户当前是否在线（2 分钟活跃窗口且未主动登出）
 */
export function isUserCurrentlyOnline(uid: string, dbLastSeenAt?: number | null): boolean {
  if (!uid || getOfflineSet().has(uid)) return false;
  const latest = getEffectiveLastSeenAt(uid, dbLastSeenAt);
  if (!latest) return false;
  return Date.now() - latest <= ONLINE_WINDOW_MS;
}

/**
 * 统一解析用户的蓝V / 黑V / 金V认证状态
 */
export function resolveUserVerification(
  u?: {
    verified?: number | boolean | null;
    verified_type?: string | null;
    verifiedType?: string | null;
    is_admin?: number | boolean | null;
    account?: string | null;
    uid?: string | null;
  } | null
): { verified: boolean; verifiedType: 'blue' | 'black' | 'gold' | null } {
  if (!u) return { verified: false, verifiedType: null };
  const rawType = String(u.verified_type ?? u.verifiedType ?? '')
    .trim()
    .toLowerCase();
  if (rawType === 'blue' || rawType === 'black' || rawType === 'gold') {
    return { verified: true, verifiedType: rawType };
  }
  if (rawType === 'none') {
    return { verified: false, verifiedType: null };
  }
  if (u.verified === 1 || u.verified === true) {
    return { verified: true, verifiedType: 'blue' };
  }
  if (
    u.is_admin === 1 ||
    u.is_admin === true ||
    String(u.account || '').toLowerCase() === 'admin' ||
    u.uid === '10000001'
  ) {
    return { verified: true, verifiedType: 'gold' };
  }
  return { verified: false, verifiedType: null };
}

export interface AuthSession {
  uid: string;
  account: string;
  grade?: string;
  className?: string;
  stage?: 'step1' | 'full';
  tokenVersion?: number;
  exp: number;
}

export interface ActiveUserGuardOptions {
  checkMuted?: boolean;
  actionName?: string;
}

/**
 * 统一合规拦截守卫：校验 Token 并强校验用户封禁与禁言状态
 * 熔断返回规则：
 * 1. 未登录 -> HTTP 401 Unauthorized, code: 'UNAUTHORIZED'
 * 2. 账号封禁 (is_banned === 1) -> HTTP 403 Forbidden, code: 'USER_BANNED'
 * 3. 账号禁言 (is_muted === 1 且 checkMuted=true) -> HTTP 403 Forbidden, code: 'USER_MUTED'
 */
export function authenticateActiveUser(
  req: NextApiRequest,
  res: NextApiResponse,
  options: ActiveUserGuardOptions = {}
): { user: UserEntity; session: AuthSession } | null {
  if (!enforceSameOriginWrite(req, res, { allowBearerWithoutCookie: true })) {
    return null;
  }

  const session = getAuthenticatedUser(req, { res });
  if (!session || !session.uid) {
    res.status(401).json({
      success: false,
      error: '请登录后继续操作',
      code: 'UNAUTHORIZED'
    });
    return null;
  }

  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE uid = ? LIMIT 1').get(session.uid) as UserEntity | undefined;
  if (!user) {
    res.status(404).json({
      success: false,
      error: '当前登录用户不存在或已被注销',
      code: 'USER_NOT_FOUND'
    });
    return null;
  }

  // 1. 封禁强熔断拦截 (最高优先级，拦截登录及所有写操作)
  if (user.is_banned === 1) {
    res.status(403).json({
      success: false,
      error: '您的账号已被管理员封禁，无法执行任何操作',
      code: 'USER_BANNED'
    });
    return null;
  }

  const clientIp = extractClientIp(req);
  const deviceCtx = extractClientDeviceContext(req, res);
  const isAdmin =
    user.is_admin === 1 ||
    String(user.account || '').toLowerCase() === 'admin' ||
    user.uid === '10000001';

  // 1.5 设备指纹黑名单 + 严格 IP 黑名单熔断拦截（超管豁免；shared_protect 校园共享出口不误伤正常同学）
  if (!isAdmin) {
    const devBan = findActiveBanForDevice(deviceCtx);
    if (devBan) {
      res.status(403).json({
        success: false,
        error: '当前设备已被管理员封禁，无法执行任何操作',
        code: 'DEVICE_BANNED'
      });
      return null;
    }

    const ipBan = findActiveBanForIp(clientIp, { includeSharedProtect: false });
    if (ipBan) {
      res.status(403).json({
        success: false,
        error: '当前网络 IP 已被管理员封禁，无法执行任何操作',
        code: 'IP_BANNED'
      });
      return null;
    }
  }

  touchUserIp(user.uid, clientIp);
  touchUserDevice(user.uid, deviceCtx);

  // 2. 禁言强熔断拦截 (针对发帖与发评)
  if (options.checkMuted && user.is_muted === 1) {
    res.status(403).json({
      success: false,
      error: '您已被管理员禁言，暂时无法发布内容或发表评论',
      code: 'USER_MUTED'
    });
    return null;
  }

  return { user, session };
}

/**
 * 原生 Base64Url 编解码
 */
function base64UrlEncode(str: string): string {
  return Buffer.from(str)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str: string): string {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) base64 += '=';
  return Buffer.from(base64, 'base64').toString('utf8');
}

/**
 * 签发自包含防篡改 Token (兼容 JWT 标准格式 header.payload.signature)
 */
export function signToken(payload: Record<string, any>, expiresInSeconds = 30 * 24 * 3600): string {
  const secret = getJwtSecret();
  const header = { alg: 'HS256', typ: 'JWT' };
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const fullPayload = { ...payload, exp, iat: Math.floor(Date.now() / 1000) };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(fullPayload));

  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${encodedHeader}.${encodedPayload}.${signature}`;
}

/**
 * 校验并解密 Token（缺失/弱密钥或结构异常均 Fail-Closed 返回 null）
 */
export function verifyToken<T = any>(token: string): T | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [encodedHeader, encodedPayload, signature] = parts;
  if (!encodedHeader || !encodedPayload || !signature) return null;

  try {
    const secret = getJwtSecret();
    const header = JSON.parse(base64UrlDecode(encodedHeader));
    if (!header || typeof header !== 'object' || Array.isArray(header) || header.alg !== 'HS256') {
      return null;
    }

    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(`${encodedHeader}.${encodedPayload}`)
      .digest('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');

    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expectedSignature);
    if (sigBuf.length !== expBuf.length) {
      return null;
    }

    // 时序安全比对防止侧信道攻击
    if (!crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    const payload = JSON.parse(base64UrlDecode(encodedPayload));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return null;
    }
    if (
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      payload.exp < Math.floor(Date.now() / 1000)
    ) {
      return null; // Token 缺少 exp、已过期或 exp 非法
    }
    return payload as T;
  } catch {
    return null;
  }
}

/**
 * 从请求提取登录用户态 (同时探测 Authorization Header 与 Cookie)
 * 当请求携带 X-Background-Poll: 1（后台静默轮询）或显式指定 skipActivityTouch 时，绝不刷新在线心跳与在线时长，防止挂机标签页伪造 24 小时全天在线
 */
export function getAuthenticatedUser(
  req: NextApiRequest,
  options: { skipActivityTouch?: boolean; res?: NextApiResponse } = {}
): AuthSession | null {
  let token: string | null = null;

  // 1. 优先提取 Authorization: Bearer <token>
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7).trim();
  }

  // 2. 备选提取 Cookie 中的 auth_token
  if (!token && req.cookies && req.cookies.auth_token) {
    token = req.cookies.auth_token;
  }

  if (!token) return null;
  const session = verifyToken<AuthSession>(token);
  if (!session || !session.uid || session.stage === 'step1') return null;

  // 强制查库校验 is_banned 与 token_version（修改密码或封禁后旧版本 Token 立即失效）
  try {
    const db = getDb();
    const row = db
      .prepare('SELECT token_version, is_banned FROM users WHERE uid = ? LIMIT 1')
      .get(session.uid) as { token_version?: number; is_banned?: number } | undefined;
    if (!row || row.is_banned === 1) return null;
    const dbVersion = row.token_version ?? 1;
    const tokenVersion = session.tokenVersion ?? 1;
    if (tokenVersion !== dbVersion) {
      return null;
    }

    const rawBg = req.headers['x-background-poll'];
    const isBgPoll =
      Boolean(options.skipActivityTouch) ||
      rawBg === '1' ||
      rawBg === 'true' ||
      (Array.isArray(rawBg) && (rawBg[0] === '1' || rawBg[0] === 'true'));

    if (!isBgPoll) {
      recordUserActivity(session.uid, false);
    }
    touchUserIp(session.uid, extractClientIp(req));
    const deviceCtx = extractClientDeviceContext(req, options.res);
    touchUserDevice(session.uid, deviceCtx);
  } catch {
    return null;
  }

  return session;
}

/**
 * 密码加盐散列（同步版本，保留供启动 seed 及后台同步事务使用）
 */
export function hashPassword(password: string, customSalt?: string): { hash: string; salt: string; combined: string } {
  const salt = customSalt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt, combined: `${salt}:${hash}` };
}

/**
 * 异步密码加盐散列（使用非阻塞 crypto.scrypt 卸载至 libuv 线程池，避免阻塞单进程 Node 事件循环）
 */
export function hashPasswordAsync(
  password: string,
  customSalt?: string
): Promise<{ hash: string; salt: string; combined: string }> {
  const salt = customSalt || crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      const hash = derivedKey.toString('hex');
      resolve({ hash, salt, combined: `${salt}:${hash}` });
    });
  });
}

/**
 * 密码校验（同步版本，支持 salt + hash 或 combined 格式）
 */
export function verifyPassword(password: string, saltOrCombined: string, expectedHash?: string): boolean {
  if (expectedHash) {
    if (!saltOrCombined || !/^[0-9a-f]+$/i.test(expectedHash) || expectedHash.length % 2 !== 0) {
      return false;
    }
    const calculated = crypto.scryptSync(password, saltOrCombined, 64);
    const b2 = Buffer.from(expectedHash, 'hex');
    if (calculated.length !== b2.length) return false;
    return crypto.timingSafeEqual(calculated, b2);
  }
  if (!saltOrCombined || !saltOrCombined.includes(':')) return false;
  const idx = saltOrCombined.indexOf(':');
  const salt = saltOrCombined.slice(0, idx);
  const originalHash = saltOrCombined.slice(idx + 1);
  if (!salt || !originalHash || !/^[0-9a-f]+$/i.test(originalHash) || originalHash.length % 2 !== 0) {
    return false;
  }
  const calculated = crypto.scryptSync(password, salt, 64);
  const b2 = Buffer.from(originalHash, 'hex');
  if (calculated.length !== b2.length) return false;
  return crypto.timingSafeEqual(calculated, b2);
}

/**
 * 异步密码校验（非阻塞 crypto.scrypt + 时序安全比对，支持 salt + hash 或 combined 格式）
 */
export function verifyPasswordAsync(
  password: string,
  saltOrCombined: string,
  expectedHash?: string
): Promise<boolean> {
  let salt = '';
  let targetHash = '';
  if (expectedHash) {
    salt = saltOrCombined;
    targetHash = expectedHash;
  } else {
    if (!saltOrCombined || !saltOrCombined.includes(':')) {
      return Promise.resolve(false);
    }
    const idx = saltOrCombined.indexOf(':');
    salt = saltOrCombined.slice(0, idx);
    targetHash = saltOrCombined.slice(idx + 1);
  }
  if (!salt || !targetHash || !/^[0-9a-f]+$/i.test(targetHash) || targetHash.length % 2 !== 0) {
    return Promise.resolve(false);
  }
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      const b2 = Buffer.from(targetHash, 'hex');
      if (derivedKey.length !== b2.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(derivedKey, b2));
    });
  });
}

function mergeAuthSetCookie(res: NextApiResponse, authCookieLine: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', authCookieLine);
    return;
  }
  const list = (Array.isArray(existing) ? existing.map(String) : [String(existing)]).filter(
    (c) => !c.startsWith('auth_token=')
  );
  list.push(authCookieLine);
  res.setHeader('Set-Cookie', list);
}

/**
 * 设置安全 HTTP-Only Cookie（依据 shouldUseSecureCookie 自动判定 Secure 标志，且不覆盖设备绑定 Cookie）
 */
export function setAuthCookie(
  res: NextApiResponse,
  token: string,
  req?: NextApiRequest | IncomingMessage
): void {
  const isSecure = shouldUseSecureCookie(req);
  const cookieValue = `auth_token=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}${
    isSecure ? '; Secure' : ''
  }`;
  mergeAuthSetCookie(res, cookieValue);
}

/**
 * 清除认证 Cookie（与 setAuthCookie 保持一致的 Secure 策略）
 */
export function clearAuthCookie(
  res: NextApiResponse,
  req?: NextApiRequest | IncomingMessage
): void {
  const isSecure = shouldUseSecureCookie(req);
  mergeAuthSetCookie(
    res,
    `auth_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isSecure ? '; Secure' : ''}`
  );
}
