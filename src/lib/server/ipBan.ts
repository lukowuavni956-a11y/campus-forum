// src/lib/server/ipBan.ts
import crypto from 'crypto';
import net from 'net';
import type { IncomingMessage } from 'http';
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb, runTransaction } from './db';
import { invalidateFeedCache } from './cache';
import type { BannedIpEntity, BannedDeviceEntity } from './types/db';

interface SlidingBucket {
  timestamps: number[];
}

interface IpHopTracker {
  entries: Array<{ subnet: string; ts: number }>;
}

interface RecentSpamPostEntry {
  uid: string;
  ip: string;
  deviceId: string;
  hwFp: string;
  skeleton: string;
  trigrams: Set<string>;
  userCreatedAt: number;
  ts: number;
}

export interface ClientDeviceContext {
  deviceId: string;
  hwFp: string;
  hasSignedCookie: boolean;
  signedCookieCreatedAt?: number;
  hasValidClientSignals: boolean;
  dwellSec: number;
  interactionCount: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __campusBannedIpsCache: { rules: BannedIpEntity[]; loadedAt: number } | undefined;
  // eslint-disable-next-line no-var
  var __campusBannedDevicesCache: { rules: BannedDeviceEntity[]; loadedAt: number } | undefined;
  // eslint-disable-next-line no-var
  var __campusUserIpTouchMap: Map<string, { ip: string; ts: number }> | undefined;
  // eslint-disable-next-line no-var
  var __campusUserDeviceTouchMap: Map<string, { did: string; hw: string; ts: number }> | undefined;
  // eslint-disable-next-line no-var
  var __campusIpGuardBuckets: Map<string, SlidingBucket> | undefined;
  // eslint-disable-next-line no-var
  var __campusIpHopTrackers: Map<string, IpHopTracker> | undefined;
  // eslint-disable-next-line no-var
  var __campusVerifiedCookieDidsByIp: Map<string, Map<string, { createdAt: number; seenAt: number }>> | undefined;
  // eslint-disable-next-line no-var
  var __campusRecentPostFingerprints: RecentSpamPostEntry[] | undefined;
  // eslint-disable-next-line no-var
  var __campusDevDeviceHmacSecret: string | undefined;
}

const BAN_CACHE_TTL_MS = 3000;
const USER_IP_TOUCH_THROTTLE_MS = 60_000;
const DEVICE_COOKIE_NAME = 'xc_dtoken';
export const MAX_IPBAN_TOUCH_MAP_ENTRIES = 10_000;
export const MAX_IPBAN_GUARD_BUCKETS = 10_000;
export const MAX_IPBAN_HOP_TRACKERS = 10_000;
export const MAX_IPBAN_VERIFIED_COOKIE_IPS = 5_000;
export const REG_CLIENT_SIGNAL_MIN_DWELL_SEC = 2;
export const REG_CLIENT_SIGNAL_MIN_INTERACTIONS = 2;
export const DEFAULT_GLOBAL_REG_MAX_PER_HOUR = 25;

// 已知弱默认密钥摘要（SHA-256 hex），禁止在源码中硬编码任何明文默认密钥
const KNOWN_WEAK_SECRET_HASHES = new Set<string>([
  '4315a66b4ad3d0a5d26a636ca6d094522e8b4bef9ebf92482a60c3c067c1f0f7',
  '79a37d44d8a763df484868652af1cbed51820409d3384d44e8c7b7b95c0dd5a5',
  'ec485373b8e90b8e64163375339293c5c7ec4a2a9904046a0f9e0a32e7e0d5bc',
  '23f4d99f562bdf88d62b016cf99f0e32cc510c6f2cb567c3ff9db5639b2ee810',
  '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
  'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f'
]);

function isKnownWeakSecretValue(secret: string): boolean {
  const hash = crypto.createHash('sha256').update(secret).digest('hex');
  return KNOWN_WEAK_SECRET_HASHES.has(hash);
}

/**
 * 运行时获取设备令牌签名密钥（彻底与 JWT_SECRET 解耦，生产环境严格 Fail-Closed）
 */
export function getDeviceHmacSecret(): string {
  const raw = (process.env.DEVICE_HMAC_SECRET || '').trim();
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd) {
    if (!raw || raw.length < 32 || isKnownWeakSecretValue(raw)) {
      throw new Error(
        '[ipBan] DEVICE_HMAC_SECRET is missing, weak, or shorter than 32 chars in production (Fail-Closed)'
      );
    }
    return raw;
  }

  if (raw) {
    if (raw.length < 16 || isKnownWeakSecretValue(raw)) {
      throw new Error(
        '[ipBan] DEVICE_HMAC_SECRET is weak or shorter than 16 chars (Fail-Closed)'
      );
    }
    return raw;
  }

  if (!globalThis.__campusDevDeviceHmacSecret) {
    globalThis.__campusDevDeviceHmacSecret = crypto.randomBytes(32).toString('hex');
  }
  return globalThis.__campusDevDeviceHmacSecret;
}

function getGuardBuckets(): Map<string, SlidingBucket> {
  if (!globalThis.__campusIpGuardBuckets) {
    globalThis.__campusIpGuardBuckets = new Map<string, SlidingBucket>();
  }
  return globalThis.__campusIpGuardBuckets;
}

function getUserIpTouchMap(): Map<string, { ip: string; ts: number }> {
  if (!globalThis.__campusUserIpTouchMap) {
    globalThis.__campusUserIpTouchMap = new Map<string, { ip: string; ts: number }>();
  }
  return globalThis.__campusUserIpTouchMap;
}

function getUserDeviceTouchMap(): Map<string, { did: string; hw: string; ts: number }> {
  if (!globalThis.__campusUserDeviceTouchMap) {
    globalThis.__campusUserDeviceTouchMap = new Map<string, { did: string; hw: string; ts: number }>();
  }
  return globalThis.__campusUserDeviceTouchMap;
}

function getIpHopTrackers(): Map<string, IpHopTracker> {
  if (!globalThis.__campusIpHopTrackers) {
    globalThis.__campusIpHopTrackers = new Map<string, IpHopTracker>();
  }
  return globalThis.__campusIpHopTrackers;
}

function getVerifiedCookieDidsByIp(): Map<string, Map<string, { createdAt: number; seenAt: number }>> {
  if (!globalThis.__campusVerifiedCookieDidsByIp) {
    globalThis.__campusVerifiedCookieDidsByIp = new Map();
  }
  return globalThis.__campusVerifiedCookieDidsByIp;
}

function enforceBoundedMap<K, V>(
  map: Map<K, V>,
  maxEntries: number,
  isExpired?: (val: V) => boolean
): void {
  if (map.size < maxEntries) return;
  if (isExpired) {
    for (const [k, v] of map.entries()) {
      if (isExpired(v)) map.delete(k);
    }
  }
  if (map.size >= maxEntries) {
    for (const k of map.keys()) {
      map.delete(k);
      if (map.size < maxEntries) break;
    }
  }
}

export function getIpBanStoreSizes(): {
  userIpTouch: number;
  userDeviceTouch: number;
  guardBuckets: number;
  ipHopTrackers: number;
  verifiedCookieIps: number;
} {
  return {
    userIpTouch: getUserIpTouchMap().size,
    userDeviceTouch: getUserDeviceTouchMap().size,
    guardBuckets: getGuardBuckets().size,
    ipHopTrackers: getIpHopTrackers().size,
    verifiedCookieIps: getVerifiedCookieDidsByIp().size
  };
}

function recordVerifiedSignedCookieOnIp(
  rawIp: string,
  did: string,
  cookieCreatedAt: number,
  now = Date.now()
): void {
  const ip = normalizeIp(rawIp);
  if (!ip || isLoopbackIp(ip) || !did) return;
  const outer = getVerifiedCookieDidsByIp();
  let inner = outer.get(ip);
  if (!inner) {
    enforceBoundedMap(outer, MAX_IPBAN_VERIFIED_COOKIE_IPS, (m) => {
      for (const entry of m.values()) {
        if (now - entry.seenAt < 24 * 3600_000) return false;
      }
      return true;
    });
    inner = new Map();
    outer.set(ip, inner);
  }
  if (!inner.has(did) && inner.size >= 24) {
    for (const [k, v] of inner.entries()) {
      if (now - v.seenAt > 24 * 3600_000) inner.delete(k);
    }
    if (inner.size >= 24) {
      const oldestKey = inner.keys().next().value;
      if (oldestKey !== undefined) inner.delete(oldestKey);
    }
  }
  const prev = inner.get(did);
  inner.set(did, {
    createdAt: prev ? Math.min(prev.createdAt, cookieCreatedAt) : cookieCreatedAt,
    seenAt: now
  });
}

function getRecentPostFingerprints(): RecentSpamPostEntry[] {
  if (!globalThis.__campusRecentPostFingerprints) {
    globalThis.__campusRecentPostFingerprints = [];
  }
  return globalThis.__campusRecentPostFingerprints;
}

function fnv1aHexClientCompat(input: string, seed = 0x5bd1e995): string {
  let h1 = seed >>> 0;
  let h2 = (seed ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export function sanitizeHexId(raw: unknown, minLen = 16, maxLen = 48): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim().toLowerCase();
  if (clean.length < minLen || clean.length > maxLen) return '';
  if (!/^[0-9a-f]+$/.test(clean)) return '';
  return clean;
}

function signDeviceToken(did: string, hwFp: string, createdAt: number): string {
  const secret = getDeviceHmacSecret();
  const payload = `${did}.${hwFp || 'none'}.${createdAt}`;
  const sig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex')
    .slice(0, 24);
  return `${payload}.${sig}`;
}

function verifyDeviceToken(rawToken: string | undefined): {
  did: string;
  hwFp: string;
  createdAt: number;
} | null {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const parts = rawToken.trim().split('.');
  if (parts.length !== 4) return null;
  const [did, rawHw, rawTs, sig] = parts;
  const cleanDid = sanitizeHexId(did, 16, 48);
  if (!cleanDid) return null;
  const cleanHw = rawHw === 'none' ? '' : sanitizeHexId(rawHw, 16, 48);
  const createdAt = Number(rawTs);
  if (!Number.isFinite(createdAt) || createdAt <= 0) return null;

  try {
    const secret = getDeviceHmacSecret();
    const expected = crypto
      .createHmac('sha256', secret)
      .update(`${cleanDid}.${cleanHw || 'none'}.${createdAt}`)
      .digest('hex')
      .slice(0, 24);

    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      return null;
    }
    return { did: cleanDid, hwFp: cleanHw, createdAt };
  } catch {
    return null;
  }
}

function appendSetCookieHeader(res: NextApiResponse, cookieValue: string): void {
  try {
    const existing = res.getHeader('Set-Cookie');
    if (!existing) {
      res.setHeader('Set-Cookie', cookieValue);
    } else if (Array.isArray(existing)) {
      if (!existing.some((c) => String(c).startsWith(`${DEVICE_COOKIE_NAME}=`))) {
        res.setHeader('Set-Cookie', [...existing.map(String), cookieValue]);
      }
    } else {
      const prevStr = String(existing);
      if (!prevStr.startsWith(`${DEVICE_COOKIE_NAME}=`)) {
        res.setHeader('Set-Cookie', [prevStr, cookieValue]);
      }
    }
  } catch {}
}

/**
 * 提取并校验客户端多通道设备指纹上下文，同时签发防篡改 HttpOnly 设备绑定令牌 xc_dtoken
 * 优先信任服务端已签名的 HttpOnly Cookie，防止攻击者在控制台篡改 X-Device-Id 绕过封禁
 */
export function extractClientDeviceContext(
  req: NextApiRequest,
  res?: NextApiResponse
): ClientDeviceContext {
  const rawSignedCookie = req.cookies?.[DEVICE_COOKIE_NAME];
  const verifiedCookie = verifyDeviceToken(rawSignedCookie);

  const headerDid = sanitizeHexId(req.headers['x-device-id'], 16, 48);
  const cookieDid = sanitizeHexId(req.cookies?.xc_did, 16, 48);
  const headerHw = sanitizeHexId(req.headers['x-hw-fp'], 16, 48);

  const effectiveDid = verifiedCookie?.did || headerDid || cookieDid || '';
  const effectiveHw = verifiedCookie?.hwFp || headerHw || '';

  let hasValidClientSignals = false;
  let dwellSec = 0;
  let interactionCount = 0;

  const rawSignals =
    typeof req.headers['x-client-signals'] === 'string'
      ? req.headers['x-client-signals'].trim()
      : '';
  if (rawSignals.startsWith('v2.')) {
    const parts = rawSignals.split('.');
    if (parts.length === 7) {
      const ts = Number(parts[1]);
      const dw = Number(parts[2]);
      const ic = Number(parts[3]);
      const sig = parts[6];
      const method = String(req.method || 'GET').toUpperCase();
      if (
        Number.isFinite(ts) &&
        Math.abs(Date.now() - ts) < 10 * 60_000 &&
        Number.isFinite(dw) &&
        dw >= 0 &&
        dw <= 7 * 86400 &&
        Number.isFinite(ic) &&
        ic >= 0 &&
        ic <= 1_000_000
      ) {
        const checkDid = headerDid || effectiveDid;
        const expectedSig = fnv1aHexClientCompat(
          `${checkDid}|${headerHw}|${ts}|${dw}|${ic}|${method}|${process.env.SIGNAL_SALT || process.env.NEXT_PUBLIC_SIGNAL_SALT || 'campus-signal-salt'}`,
          0x5bd1e995
        );
        if (sig === expectedSig) {
          hasValidClientSignals = true;
          dwellSec = Math.floor(dw);
          interactionCount = Math.floor(ic);
        }
      }
    }
  }

  // 仅当存在真实服务端 HMAC 签名的 HttpOnly xc_dtoken Cookie 时，记录该 IP 观察到的可信设备数（绝不采信可伪造原始请求头）
  if (verifiedCookie?.did) {
    recordVerifiedSignedCookieOnIp(extractClientIp(req), verifiedCookie.did, verifiedCookie.createdAt);
  }

  // 若服务端尚未签发 HttpOnly 设备令牌或首次补齐了 hwFp，则自动种下防篡改 HttpOnly Cookie
  if (
    res &&
    effectiveDid &&
    (!verifiedCookie || (!verifiedCookie.hwFp && effectiveHw))
  ) {
    const tokenStr = signDeviceToken(
      effectiveDid,
      effectiveHw,
      verifiedCookie?.createdAt || Date.now()
    );
    const isSecure = shouldUseSecureCookie(req);
    const cookieLine = `${DEVICE_COOKIE_NAME}=${tokenStr}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${
      isSecure ? '; Secure' : ''
    }`;
    appendSetCookieHeader(res, cookieLine);
  }

  return {
    deviceId: effectiveDid,
    hwFp: effectiveHw,
    hasSignedCookie: Boolean(verifiedCookie),
    signedCookieCreatedAt: verifiedCookie?.createdAt,
    hasValidClientSignals,
    dwellSec,
    interactionCount
  };
}

/**
 * 低频持久化用户的设备 ID 与硬件渲染指纹（60 秒内存节流，零额外数据库压力）
 */
export function touchUserDevice(
  uid: string,
  ctx: ClientDeviceContext | null | undefined,
  options: { isRegister?: boolean; force?: boolean } = {}
): void {
  if (!uid || !ctx) return;
  const did = sanitizeHexId(ctx.deviceId, 16, 48);
  const hw = sanitizeHexId(ctx.hwFp, 16, 48);
  if (!did && !hw) return;

  const now = Date.now();
  const map = getUserDeviceTouchMap();
  const prev = map.get(uid);
  if (
    !options.force &&
    !options.isRegister &&
    prev &&
    prev.did === did &&
    prev.hw === hw &&
    now - prev.ts < USER_IP_TOUCH_THROTTLE_MS
  ) {
    return;
  }

  if (!map.has(uid)) {
    enforceBoundedMap(map, MAX_IPBAN_TOUCH_MAP_ENTRIES, (v) => now - v.ts > 3600_000);
  }
  map.set(uid, { did, hw, ts: now });

  try {
    const db = getDb();
    if (options.isRegister) {
      db.prepare(
        `UPDATE users
         SET register_device_id = COALESCE(register_device_id, ?),
             last_device_id = COALESCE(?, last_device_id),
             hw_fingerprint = COALESCE(?, hw_fingerprint)
         WHERE uid = ?`
      ).run(did || null, did || null, hw || null, uid);
    } else {
      db.prepare(
        `UPDATE users
         SET register_device_id = COALESCE(register_device_id, ?),
             last_device_id = COALESCE(?, last_device_id),
             hw_fingerprint = COALESCE(?, hw_fingerprint)
         WHERE uid = ?`
      ).run(did || null, did || null, hw || null, uid);
    }
  } catch {}
}

/**
 * 归一化 IP 字符串（剥离 ::ffff: 前缀、IPv4 端口后缀与多余空白）
 */
export function normalizeIp(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s || s.toLowerCase() === 'unknown') return '';

  if (s.startsWith('[')) {
    const endBracket = s.indexOf(']');
    if (endBracket > 1) {
      s = s.slice(1, endBracket);
    }
  }

  if (s.toLowerCase().startsWith('::ffff:')) {
    s = s.slice(7);
  }

  const colonCount = (s.match(/:/g) || []).length;
  if (colonCount === 1 && s.includes('.')) {
    s = s.split(':')[0];
  }

  s = s.trim().toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(s)) return '';
  return s;
}

/**
 * 判断是否为本地回环或空地址
 */
export function isLoopbackIp(ip: string): boolean {
  const clean = normalizeIp(ip);
  if (!clean) return true;
  return (
    clean === '127.0.0.1' ||
    clean === '::1' ||
    clean === '0.0.0.0' ||
    clean === '::' ||
    clean.startsWith('127.')
  );
}

/**
 * 提取 IP 所属粗粒度 /24 子网标识，用于识别 VPN/代理频繁跨节点跳 IP 行为
 */
export function getIpCoarseSubnet(rawIp: string): string {
  const ip = normalizeIp(rawIp);
  if (!ip || isLoopbackIp(ip)) return '';
  if (ip.includes('.')) {
    const p = ip.split('.');
    if (p.length === 4) return `${p[0]}.${p[1]}.${p[2]}.0/24`;
  }
  if (ip.includes(':')) {
    return ip.split(':').slice(0, 4).join(':') + '::/64';
  }
  return ip;
}

function recordAndCountSubnetsIn10m(subjectKey: string, rawIp: string): number {
  const subnet = getIpCoarseSubnet(rawIp);
  if (!subjectKey || !subnet) return 1;
  const now = Date.now();
  const trackers = getIpHopTrackers();
  let tracker = trackers.get(subjectKey);
  if (!tracker) {
    enforceBoundedMap(trackers, MAX_IPBAN_HOP_TRACKERS, (v) => {
      v.entries = v.entries.filter((e) => now - e.ts < 10 * 60_000);
      return v.entries.length === 0;
    });
    tracker = { entries: [] };
    trackers.set(subjectKey, tracker);
  }
  tracker.entries = tracker.entries.filter((e) => now - e.ts < 10 * 60_000);
  tracker.entries.push({ subnet, ts: now });
  return new Set(tracker.entries.map((e) => e.subnet)).size;
}

/**
 * 获取受信任反向代理 IP / CIDR 列表（默认仅包含本地环回 127.0.0.1 与 ::1，附加 TRUSTED_PROXY_IPS）
 */
export function getTrustedProxyRules(): string[] {
  const rules = new Set<string>(['127.0.0.1', '::1']);
  const raw = (process.env.TRUSTED_PROXY_IPS || '').trim();
  if (raw) {
    for (const part of raw.split(',')) {
      let item = part.trim().toLowerCase();
      if (!item) continue;
      if (item.startsWith('::ffff:')) {
        item = item.slice(7);
      }
      if (item.includes('/')) {
        rules.add(item);
      } else {
        const clean = normalizeIp(item);
        if (clean) rules.add(clean);
      }
    }
  }
  return Array.from(rules);
}

/**
 * 判断直连远端 IP 是否属于受信任反向代理
 */
export function isTrustedProxyIp(rawIp: string | null | undefined): boolean {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  if (ip === '127.0.0.1' || ip === '::1') return true;
  const rules = getTrustedProxyRules();
  for (const rule of rules) {
    if (ip === rule || doesIpMatchRule(ip, rule)) {
      return true;
    }
  }
  return false;
}

/**
 * 统一 Cookie Secure 策略：
 * 1. ALLOW_INSECURE_COOKIE === 'true' -> false（显式本地 HTTP 测试开关）
 * 2. FORCE_SECURE_COOKIE === 'true' -> true
 * 3. NODE_ENV === 'production' -> true
 * 4. 非生产环境：直连 TLS socket 或来自受信任代理且 x-forwarded-proto === 'https' -> true，否则 false
 */
export function shouldUseSecureCookie(req?: IncomingMessage | NextApiRequest): boolean {
  if (process.env.ALLOW_INSECURE_COOKIE === 'true') {
    return false;
  }
  if (process.env.FORCE_SECURE_COOKIE === 'true') {
    return true;
  }
  if (process.env.NODE_ENV === 'production') {
    return true;
  }
  if (!req) {
    return false;
  }
  const socket = req.socket as ({ encrypted?: boolean; remoteAddress?: string } | undefined);
  if (socket?.encrypted === true) {
    return true;
  }
  const rawSocketAddr =
    socket?.remoteAddress ||
    (req as { connection?: { remoteAddress?: string } }).connection?.remoteAddress;
  const socketIp = normalizeIp(rawSocketAddr);
  if (socketIp && isTrustedProxyIp(socketIp)) {
    const rawProto = req.headers?.['x-forwarded-proto'];
    const firstProto = (Array.isArray(rawProto) ? rawProto[0] : rawProto || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (firstProto === 'https') {
      return true;
    }
  }
  return false;
}

function getHeaderSingleIp(val: string | string[] | undefined): string {
  if (typeof val === 'string') return normalizeIp(val);
  if (Array.isArray(val) && val.length > 0) return normalizeIp(val[0]);
  return '';
}

/**
 * 提取请求真实客户端 IP：
 * 仅当直连 TCP 远端属于受信任反向代理（127.0.0.1 / ::1 / TRUSTED_PROXY_IPS）时，
 * 才按配置采信代理头；非受信任代理直连时一律忽略一切代理头，直接返回真实 socketIp。
 */
export function extractClientIp(req: NextApiRequest | IncomingMessage): string {
  const rawSocketAddr =
    req.socket?.remoteAddress ||
    (req as { connection?: { remoteAddress?: string } }).connection?.remoteAddress;
  const socketIp = normalizeIp(rawSocketAddr);

  if (!socketIp || !isTrustedProxyIp(socketIp)) {
    return socketIp || '127.0.0.1';
  }

  // 1. 仅当显式启用 TRUST_CF_CONNECTING_IP=true 时才采信 cf-connecting-ip
  if (process.env.TRUST_CF_CONNECTING_IP === 'true') {
    const cfClean = getHeaderSingleIp(req.headers['cf-connecting-ip']);
    if (cfClean && !isLoopbackIp(cfClean)) {
      return cfClean;
    }
  }

  // 2. 其次读取 x-real-ip（有效且规范化非空）
  const xRealClean = getHeaderSingleIp(req.headers['x-real-ip']);
  if (xRealClean && !isTrustedProxyIp(xRealClean)) {
    return xRealClean;
  }

  // 3. 其次解析 x-forwarded-for，从右向左跳过受信任代理 IP，取第一个非受信任代理的有效客户端 IP
  const rawXff = req.headers['x-forwarded-for'];
  const xffParts: string[] = [];
  if (typeof rawXff === 'string' && rawXff.trim()) {
    for (const part of rawXff.split(',')) {
      const clean = normalizeIp(part);
      if (clean) xffParts.push(clean);
    }
  } else if (Array.isArray(rawXff)) {
    for (const entry of rawXff) {
      if (typeof entry !== 'string') continue;
      for (const part of entry.split(',')) {
        const clean = normalizeIp(part);
        if (clean) xffParts.push(clean);
      }
    }
  }

  if (xffParts.length > 0) {
    for (let i = xffParts.length - 1; i >= 0; i--) {
      if (!isTrustedProxyIp(xffParts[i])) {
        return xffParts[i];
      }
    }
    return xffParts[0];
  }

  if (xRealClean) {
    return xRealClean;
  }

  return socketIp;
}

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    num = ((num << 8) | n) >>> 0;
  }
  return num >>> 0;
}

function uint32ToIpv4(num: number): string {
  return [
    (num >>> 24) & 255,
    (num >>> 16) & 255,
    (num >>> 8) & 255,
    num & 255
  ].join('.');
}

export function isProtectedSystemIp(ruleOrIp: string): boolean {
  const s = String(ruleOrIp || '').trim().toLowerCase();
  if (!s || s === 'unknown' || s === 'localhost') return true;
  const baseIp = s.split('/')[0].replace(/\.\*/g, '.0');
  if (
    baseIp === '127.0.0.1' ||
    baseIp === '::1' ||
    baseIp === '0.0.0.0' ||
    baseIp === '::' ||
    baseIp.startsWith('127.') ||
    (Boolean(process.env.SERVER_PUBLIC_IP) && baseIp === String(process.env.SERVER_PUBLIC_IP).trim().toLowerCase())
  ) {
    return true;
  }
  return false;
}

export function normalizeDeviceRule(
  rawInput: string
): { ruleKey: string | null; ruleType?: 'device' | 'hw'; error?: string } {
  const s = String(rawInput || '').trim().toLowerCase();
  if (s.startsWith('did:')) {
    const clean = sanitizeHexId(s.slice(4), 16, 48);
    if (!clean) return { ruleKey: null, error: '设备指纹 ID 格式不正确（示例：did:a1b2c3...）' };
    return { ruleKey: `did:${clean}`, ruleType: 'device' };
  }
  if (s.startsWith('hw:')) {
    const clean = sanitizeHexId(s.slice(3), 16, 48);
    if (!clean) return { ruleKey: null, error: '硬件指纹格式不正确（示例：hw:9f8e7d...）' };
    return { ruleKey: `hw:${clean}`, ruleType: 'hw' };
  }
  return { ruleKey: null };
}

export function normalizeIpRule(
  rawInput: string,
  forceSubnet24 = false
): { rule: string | null; error?: string } {
  let s = String(rawInput || '').trim().toLowerCase();
  if (!s) {
    return { rule: null, error: '请输入要封禁的目标（设备指纹 / 账号 / IP 地址或网段）' };
  }
  if (s.startsWith('::ffff:')) {
    s = s.slice(7);
  }

  const wildcard24 = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\*$/);
  if (wildcard24) {
    s = `${wildcard24[1]}.${wildcard24[2]}.${wildcard24[3]}.0/24`;
  } else {
    const wildcard16 = s.match(/^(\d{1,3})\.(\d{1,3})\.\*(?:\.\*)?$/);
    if (wildcard16) {
      s = `${wildcard16[1]}.${wildcard16[2]}.0.0/16`;
    }
  }

  if (forceSubnet24 && !s.includes('/') && s.includes('.')) {
    s = `${s}/24`;
  }

  if (s.includes('.')) {
    const [ipPart, prefixPart] = s.split('/');
    const ipInt = ipv4ToUint32(ipPart);
    if (ipInt === null) {
      return { rule: null, error: 'IPv4 地址格式不正确（示例：198.51.100.42 或 198.51.100.0/24）' };
    }
    if (prefixPart !== undefined) {
      if (!/^\d{1,2}$/.test(prefixPart)) {
        return { rule: null, error: 'CIDR 子网掩码位数无效' };
      }
      const prefix = Number(prefixPart);
      if (prefix < 16 || prefix > 32) {
        return { rule: null, error: '为防止误伤大面积网络，IPv4 网段掩码仅支持 /16 至 /32（推荐 /24）' };
      }
      if (prefix === 32) {
        const single = uint32ToIpv4(ipInt);
        if (isProtectedSystemIp(single)) {
          return { rule: null, error: '禁止封禁本地回环地址或服务器自身 IP' };
        }
        return { rule: single };
      }
      const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
      const netInt = (ipInt & mask) >>> 0;
      const canonical = `${uint32ToIpv4(netInt)}/${prefix}`;
      if (isProtectedSystemIp(canonical)) {
        return { rule: null, error: '禁止封禁本地回环网段或服务器所在网段' };
      }
      return { rule: canonical };
    }

    const single = uint32ToIpv4(ipInt);
    if (isProtectedSystemIp(single)) {
      return { rule: null, error: '禁止封禁本地回环地址或服务器自身 IP' };
    }
    return { rule: single };
  }

  if (s.includes(':')) {
    const [ip6Part, prefix6Part] = s.split('/');
    const clean6 = normalizeIp(ip6Part);
    if (!clean6 || net.isIP(clean6) !== 6) {
      return { rule: null, error: 'IPv6 地址格式无效' };
    }
    if (isProtectedSystemIp(clean6)) {
      return { rule: null, error: '禁止封禁本地回环 IPv6 地址' };
    }
    if (prefix6Part !== undefined) {
      if (!/^\d{1,3}$/.test(prefix6Part)) {
        return { rule: null, error: 'IPv6 CIDR 前缀位数无效' };
      }
      const p6 = Number(prefix6Part);
      if (!Number.isInteger(p6) || p6 < 48 || p6 > 128) {
        return { rule: null, error: 'IPv6 前缀范围仅支持 /48 至 /128' };
      }
      return { rule: p6 === 128 ? clean6 : `${clean6}/${p6}` };
    }
    return { rule: clean6 };
  }

  return { rule: null, error: '无效的 IP 地址或设备指纹格式' };
}

export function doesIpMatchRule(rawIp: string | null | undefined, rule: string): boolean {
  const ip = normalizeIp(rawIp);
  if (!ip || !rule) return false;
  const cleanRule = rule.trim().toLowerCase();
  if (ip === cleanRule) return true;

  const ipVer = net.isIP(ip);
  if (ipVer !== 4 && ipVer !== 6) return false;
  const ipType = ipVer === 6 ? 'ipv6' : 'ipv4';

  try {
    if (!cleanRule.includes('/')) {
      const ruleIp = normalizeIp(cleanRule);
      if (!ruleIp || net.isIP(ruleIp) !== ipVer) return false;
      const bl = new net.BlockList();
      bl.addAddress(ruleIp, ipType);
      return bl.check(ip, ipType);
    }

    const parts = cleanRule.split('/');
    if (parts.length !== 2) return false;
    const netIp = normalizeIp(parts[0]);
    if (!netIp || !/^\d{1,3}$/.test(parts[1])) return false;
    const prefix = Number(parts[1]);
    const netVer = net.isIP(netIp);
    if (netVer !== ipVer || !Number.isInteger(prefix)) return false;

    const maxPrefix = ipVer === 6 ? 128 : 32;
    if (prefix < 0 || prefix > maxPrefix) return false;

    const bl = new net.BlockList();
    bl.addSubnet(netIp, prefix, ipType);
    return bl.check(ip, ipType);
  } catch {
    return false;
  }
}

export function getActiveBannedIpRules(forceReload = false): BannedIpEntity[] {
  const now = Date.now();
  if (
    !forceReload &&
    globalThis.__campusBannedIpsCache &&
    now - globalThis.__campusBannedIpsCache.loadedAt < BAN_CACHE_TTL_MS
  ) {
    return globalThis.__campusBannedIpsCache.rules.filter(
      (r) => r.expires_at === null || r.expires_at > now
    );
  }

  try {
    const db = getDb();
    db.prepare('DELETE FROM banned_ips WHERE expires_at IS NOT NULL AND expires_at <= ?').run(now);
    const rows = db
      .prepare('SELECT * FROM banned_ips ORDER BY created_at DESC')
      .all() as BannedIpEntity[];
    globalThis.__campusBannedIpsCache = {
      rules: rows,
      loadedAt: now
    };
    return rows;
  } catch {
    return globalThis.__campusBannedIpsCache?.rules || [];
  }
}

export function getActiveBannedDeviceRules(forceReload = false): BannedDeviceEntity[] {
  const now = Date.now();
  if (
    !forceReload &&
    globalThis.__campusBannedDevicesCache &&
    now - globalThis.__campusBannedDevicesCache.loadedAt < BAN_CACHE_TTL_MS
  ) {
    return globalThis.__campusBannedDevicesCache.rules.filter(
      (r) => r.expires_at === null || r.expires_at > now
    );
  }

  try {
    const db = getDb();
    db.prepare('DELETE FROM banned_devices WHERE expires_at IS NOT NULL AND expires_at <= ?').run(now);
    const rows = db
      .prepare('SELECT * FROM banned_devices ORDER BY created_at DESC')
      .all() as BannedDeviceEntity[];
    globalThis.__campusBannedDevicesCache = {
      rules: rows,
      loadedAt: now
    };
    return rows;
  } catch {
    return globalThis.__campusBannedDevicesCache?.rules || [];
  }
}

export function invalidateBannedIpCache(): void {
  globalThis.__campusBannedIpsCache = undefined;
  globalThis.__campusBannedDevicesCache = undefined;
}

/**
 * 查询某 IP 是否处于管理员封禁黑名单中
 * @param includeSharedProtect 若为 false（默认用于已登录正常老账号日常访问/发言），则对处于 shared_protect 共享网络保护模式的校园网出口放行，仅拦截 strict 严格封禁 IP
 */
export function findActiveBanForIp(
  rawIp: string | null | undefined,
  options: { includeSharedProtect?: boolean } = {}
): BannedIpEntity | null {
  const ip = normalizeIp(rawIp);
  if (!ip || isLoopbackIp(ip)) return null;
  const rules = getActiveBannedIpRules(false);
  for (const item of rules) {
    if (doesIpMatchRule(ip, item.ip_rule)) {
      if (!options.includeSharedProtect && item.ban_mode === 'shared_protect') {
        continue;
      }
      return item;
    }
  }
  return null;
}

/**
 * 查询设备 ID 或硬件渲染指纹是否命中设备黑名单（无视攻击者切换任意 VPN/代理节点）
 */
export function findActiveBanForDevice(
  ctx: { deviceId?: string | null; hwFp?: string | null } | null | undefined
): BannedDeviceEntity | null {
  if (!ctx) return null;
  const did = sanitizeHexId(ctx.deviceId, 16, 48);
  const hw = sanitizeHexId(ctx.hwFp, 16, 48);
  if (!did && !hw) return null;

  const rules = getActiveBannedDeviceRules(false);
  for (const r of rules) {
    if (did && r.rule_key === `did:${did}`) return r;
    if (hw && r.rule_key === `hw:${hw}`) return r;
  }
  return null;
}

export function getActiveBannedIpsCount(): number {
  return getActiveBannedIpRules(false).length + getActiveBannedDeviceRules(false).length;
}

export function touchUserIp(
  uid: string,
  rawIp: string | null | undefined,
  options: { isRegister?: boolean; force?: boolean } = {}
): void {
  if (!uid) return;
  const ip = normalizeIp(rawIp);
  if (!ip || isLoopbackIp(ip)) return;

  const now = Date.now();
  const touchMap = getUserIpTouchMap();
  const prev = touchMap.get(uid);

  if (
    !options.force &&
    !options.isRegister &&
    prev &&
    prev.ip === ip &&
    now - prev.ts < USER_IP_TOUCH_THROTTLE_MS
  ) {
    return;
  }

  if (!touchMap.has(uid)) {
    enforceBoundedMap(touchMap, MAX_IPBAN_TOUCH_MAP_ENTRIES, (v) => now - v.ts > 3600_000);
  }
  touchMap.set(uid, { ip, ts: now });

  try {
    const db = getDb();
    if (options.isRegister) {
      db.prepare(
        'UPDATE users SET register_ip = COALESCE(register_ip, ?), last_ip = ? WHERE uid = ?'
      ).run(ip, ip, uid);
    } else {
      db.prepare('UPDATE users SET last_ip = ? WHERE uid = ?').run(ip, uid);
    }
  } catch {}
}

function recordSlidingAttempt(
  key: string,
  windowMs: number,
  maxCount: number,
  consume = true
): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const buckets = getGuardBuckets();
  let bucket = buckets.get(key);
  if (!bucket) {
    enforceBoundedMap(buckets, MAX_IPBAN_GUARD_BUCKETS, (b) => {
      b.timestamps = b.timestamps.filter((ts) => now - ts < 3600_000);
      return b.timestamps.length === 0;
    });
    bucket = { timestamps: [] };
    buckets.set(key, bucket);
  }
  bucket.timestamps = bucket.timestamps.filter((ts) => now - ts < windowMs);

  if (bucket.timestamps.length >= maxCount) {
    const oldest = bucket.timestamps[0] || now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  if (consume) {
    bucket.timestamps.push(now);
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * 文本归一化骨架与 3-gram 相似度计算（识别加随机数字/符号/空格/换代理换号变体刷屏）
 */
function buildSpamSkeleton(rawText: string): { skeleton: string; trigrams: Set<string> } {
  let s = String(rawText || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '');

  // 剥离刷屏脚本常见的末尾 2~6 位随机数字后缀（当主体长度 >= 6 时）
  if (s.length >= 9) {
    s = s.replace(/\d{2,6}$/, '');
  }

  const trigrams = new Set<string>();
  if (s.length <= 3) {
    if (s) trigrams.add(s);
  } else {
    for (let i = 0; i <= s.length - 3; i++) {
      trigrams.add(s.slice(i, i + 3));
    }
  }
  return { skeleton: s, trigrams };
}

function calcTrigramJaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const smaller = a.size <= b.size ? a : b;
  const larger = a.size <= b.size ? b : a;
  for (const g of smaller) {
    if (larger.has(g)) inter += 1;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * 统计某 IP 上活跃过的不同硬件设备数，判断是否为校园网 / 蜂窝基站共享 NAT 出口
 */
function countDistinctDevicesOnIp(ip: string): number {
  if (!ip || isLoopbackIp(ip)) return 1;
  try {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT DISTINCT COALESCE(hw_fingerprint, last_device_id, uid) AS dev_key
         FROM users
         WHERE (last_ip = ? OR register_ip = ?) AND is_banned = 0
         LIMIT 12`
      )
      .all(ip, ip) as Array<{ dev_key: string }>;
    return Math.max(1, rows.length);
  } catch {
    return 1;
  }
}

/**
 * 统计某 IP 上是否具备可信的校园网 / 共享 NAT 出口证据（仅依据服务端已签名 xc_dtoken Cookie 或存量 24h 以上正常老账号，绝不采信可伪造原始 X-Hw-Fp 头）
 */
function hasVerifiedCampusNatEvidence(
  db: ReturnType<typeof getDb>,
  ip: string,
  deviceCtx: ClientDeviceContext | null | undefined,
  now: number
): boolean {
  if (!ip || isLoopbackIp(ip)) return false;
  // 当前请求本身必须携带服务端 HMAC 校验通过的 xc_dtoken Cookie
  if (!deviceCtx?.hasSignedCookie) return false;

  // 证据 A：该 IP 上观测到 >= 3 个签发时间满 5 分钟以上的独立服务端签名 xc_dtoken Cookie
  const inner = getVerifiedCookieDidsByIp().get(ip);
  if (inner) {
    let matureVerifiedCount = 0;
    for (const entry of inner.values()) {
      if (now - entry.seenAt <= 24 * 3600_000 && now - entry.createdAt >= 5 * 60_000) {
        matureVerifiedCount += 1;
      }
    }
    if (matureVerifiedCount >= 3) {
      return true;
    }
  }

  // 证据 B：数据库内存在 >= 3 个注册满 24 小时的未封禁老同学账号曾使用过该 IP（无法被新号脚本伪造）
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT uid) AS cnt
       FROM users
       WHERE (last_ip = ? OR register_ip = ?)
         AND is_banned = 0
         AND created_at < ?`
    )
    .get(ip, ip, now - 24 * 3600_000) as { cnt: number } | undefined;
  return Number(row?.cnt ?? 0) >= 3;
}

function getGlobalRegistrationMaxPerHour(): number {
  const raw = Number(process.env.GLOBAL_REG_MAX_PER_HOUR);
  if (Number.isInteger(raw) && raw >= 5 && raw <= 200) {
    return raw;
  }
  return DEFAULT_GLOBAL_REG_MAX_PER_HOUR;
}

/**
 * 多维反批量机器注册守卫：
 * 1. 设备指纹 + 硬件指纹黑名单拦截（切任意 VPN/代理节点均无法绕过）
 * 2. 真实浏览器环境与行为信号校验（dwellSec >= 2 && interactionCount >= 2，拦截零交互脚本）
 * 3. 单设备/单硬件跨代理节点的跳 IP 检测与注册配额限制
 * 4. 全站滚动 1 小时全局注册速率熔断器（SQLite users.created_at，防分布式代理池批量建号）
 * 5. 严格单 IP 多窗口注册硬上限（3/10m, 5/1h, 10/24h；移除可被伪造 raw hwFp 触发的 3->8 放宽，仅对已验证签名 xc_dtoken 的校园 NAT 适度小幅放宽至 5/8/16）
 * 6. SQLite 异常严格 Fail-Closed（返回 503，绝不静默放行）
 */
export function checkRegistrationGuard(
  rawIp: string,
  stage: 'step1' | 'step2',
  deviceCtx?: ClientDeviceContext | null
): {
  allowed: boolean;
  status?: number;
  code?: string;
  error?: string;
  retryAfterSeconds?: number;
} {
  const ip = normalizeIp(rawIp);

  // 1. 设备或硬件指纹黑名单直接 403 熔断（防换代理节点绕过）
  const deviceBan = findActiveBanForDevice(deviceCtx);
  if (deviceBan) {
    return {
      allowed: false,
      status: 403,
      code: 'DEVICE_BANNED',
      error: '当前设备已被安全风控系统限制，禁止注册新账号'
    };
  }

  // 2. 严格封禁 IP 黑名单拦截；若为 shared_protect 共享网络模式，仅对无有效设备信号或同设备多号加强限制
  const strictIpBan = findActiveBanForIp(ip, { includeSharedProtect: false });
  if (strictIpBan) {
    return {
      allowed: false,
      status: 403,
      code: 'IP_BANNED',
      error: '当前网络环境已被管理员限制，禁止注册新账号'
    };
  }
  const sharedProtectBan = findActiveBanForIp(ip, { includeSharedProtect: true });

  // 3. 外网请求必须具备真实前端设备与行为签名，且满足基本人类停留时长与交互次数（拦截脚本伪造头/零交互批量刷号）
  if (ip && !isLoopbackIp(ip) && deviceCtx) {
    if (!deviceCtx.deviceId || !deviceCtx.hwFp || !deviceCtx.hasValidClientSignals) {
      return {
        allowed: false,
        status: 403,
        code: 'AUTOMATED_CLIENT_BLOCKED',
        error: '安全校验未通过：请使用正常浏览器或官方客户端完成注册（请勿使用自动化脚本）'
      };
    }
    if (
      deviceCtx.dwellSec < REG_CLIENT_SIGNAL_MIN_DWELL_SEC ||
      deviceCtx.interactionCount < REG_CLIENT_SIGNAL_MIN_INTERACTIONS
    ) {
      return {
        allowed: false,
        status: 403,
        code: 'AUTOMATED_CLIENT_SIGNALS_REJECTED',
        error: '操作过快或未检测到正常页面交互，请正常填写信息后重试'
      };
    }
  }

  const did = sanitizeHexId(deviceCtx?.deviceId, 16, 48);
  const hw = sanitizeHexId(deviceCtx?.hwFp, 16, 48);

  // 4. 跨代理节点跳 IP 检测：同一设备或同一硬件在 10 分钟内切换 >= 3 个不同 /24 网段发起注册 -> 立即拦截
  if (did) {
    const didSubnets = recordAndCountSubnetsIn10m(`reg_did:${did}`, ip);
    if (didSubnets >= 3) {
      return {
        allowed: false,
        status: 429,
        code: 'PROXY_ROTATION_BLOCKED',
        error: '检测到短时间内频繁切换代理节点注册账号，已触发风控保护，请关闭代理切换后重试',
        retryAfterSeconds: 600
      };
    }
  }
  if (hw) {
    const hwSubnets = recordAndCountSubnetsIn10m(`reg_hw:${hw}`, ip);
    if (hwSubnets >= 3) {
      return {
        allowed: false,
        status: 429,
        code: 'PROXY_ROTATION_BLOCKED',
        error: '检测到频繁变换网络节点批量注册，已触发设备级风控保护',
        retryAfterSeconds: 600
      };
    }
  }

  // 5. SQLite 持久化风控校验（全站注册速率熔断 + 单设备/单 IP 多窗口硬上限；DB 异常严格 Fail-Closed）
  const now = Date.now();
  let isVerifiedCampusNat = false;
  try {
    const db = getDb();

    // 5a. 全站滚动 1 小时全局注册速率熔断器（Step 1 & Step 2 均强制拦截，防分布式代理池批量建号）
    const globalMax1h = getGlobalRegistrationMaxPerHour();
    const globalRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM users WHERE created_at > ?')
      .get(now - 60 * 60_000) as { cnt: number } | undefined;
    if (Number(globalRow?.cnt ?? 0) >= globalMax1h) {
      return {
        allowed: false,
        status: 429,
        code: 'GLOBAL_REGISTER_CIRCUIT_OPEN',
        error: '当前全站新用户注册人数过多，系统已临时开启注册限流保护，请稍后再试',
        retryAfterSeconds: 600
      };
    }

    // 5b. 单设备 / 单硬件跨代理节点注册配额（Step 1 与 Step 2 均预检已完成注册数）
    if (did || hw) {
      const devRows = db
        .prepare(
          `SELECT created_at FROM users
           WHERE created_at > ?
             AND (
               (? != '' AND (register_device_id = ? OR last_device_id = ?))
               OR (? != '' AND hw_fingerprint = ?)
             )
           ORDER BY created_at DESC LIMIT 10`
        )
        .all(now - 60 * 60_000, did, did, did, hw, hw) as Array<{ created_at: number }>;

      if (devRows.length > 0 && now - devRows[0].created_at < 20_000) {
        const waitSec = Math.max(1, Math.ceil((20_000 - (now - devRows[0].created_at)) / 1000));
        return {
          allowed: false,
          status: 429,
          code: 'DEVICE_REGISTER_COOLDOWN',
          error: `同一设备注册过快，请等待 ${waitSec} 秒后再试`,
          retryAfterSeconds: waitSec
        };
      }

      const devIn10m = devRows.filter((r) => now - r.created_at < 10 * 60_000).length;
      const maxPerDev10m = sharedProtectBan ? 1 : 2;
      if (devIn10m >= maxPerDev10m) {
        return {
          allowed: false,
          status: 429,
          code: 'DEVICE_REGISTER_QUOTA',
          error: '当前设备 10 分钟内注册账号数已达风控上限（切换代理节点无效），请稍后再试',
          retryAfterSeconds: 300
        };
      }

      if (devRows.length >= 3) {
        return {
          allowed: false,
          status: 429,
          code: 'DEVICE_REGISTER_QUOTA',
          error: '当前设备 1 小时内注册小号数量已达上限，请勿批量注册',
          retryAfterSeconds: 600
        };
      }
    }

    // 5c. 严格单 IP 多窗口注册上限（3/10m, 5/1h, 10/24h；彻底移除可伪造 hwFp 放宽，仅对可信签名 Cookie 的校园共享出口提供小幅弹性 5/8/16）
    if (ip && !isLoopbackIp(ip)) {
      isVerifiedCampusNat = !sharedProtectBan && hasVerifiedCampusNatEvidence(db, ip, deviceCtx, now);

      const ipRows24h = db
        .prepare(
          'SELECT created_at FROM users WHERE register_ip = ? AND created_at > ? ORDER BY created_at DESC LIMIT 30'
        )
        .all(ip, now - 24 * 60 * 60_000) as Array<{ created_at: number }>;

      const ipMax10m = sharedProtectBan ? 2 : isVerifiedCampusNat ? 5 : 3;
      const ipMax1h = sharedProtectBan ? 3 : isVerifiedCampusNat ? 8 : 5;
      const ipMax24h = sharedProtectBan ? 6 : isVerifiedCampusNat ? 16 : 10;

      const in10m = ipRows24h.filter((r) => now - r.created_at < 10 * 60_000).length;
      if (in10m >= ipMax10m) {
        return {
          allowed: false,
          status: 429,
          code: 'REGISTER_QUOTA_EXCEEDED',
          error: '当前网络 10 分钟内注册账号数已达上限，请稍后再试',
          retryAfterSeconds: 300
        };
      }

      const in1h = ipRows24h.filter((r) => now - r.created_at < 60 * 60_000).length;
      if (in1h >= ipMax1h) {
        return {
          allowed: false,
          status: 429,
          code: 'REGISTER_QUOTA_EXCEEDED',
          error: '当前网络 1 小时内注册账号数已达上限，请稍后再试',
          retryAfterSeconds: 900
        };
      }

      if (ipRows24h.length >= ipMax24h) {
        return {
          allowed: false,
          status: 429,
          code: 'REGISTER_QUOTA_EXCEEDED',
          error: '当前网络 24 小时内注册账号数已达上限，请明天再试',
          retryAfterSeconds: 3600
        };
      }
    }
  } catch (err) {
    console.error('[ipBan] checkRegistrationGuard DB failure (fail-closed):', err);
    return {
      allowed: false,
      status: 503,
      code: 'REGISTER_GUARD_UNAVAILABLE',
      error: '注册安全校验服务暂时繁忙，请稍后重试',
      retryAfterSeconds: 30
    };
  }

  // 6. Step 1 内存滑动窗口限频（按设备优先 + 仅可信校园 NAT 小幅放宽）
  if (stage === 'step1') {
    if (did) {
      const devStep1 = recordSlidingAttempt(`reg_s1_did:${did}`, 10 * 60_000, 4, true);
      if (!devStep1.allowed) {
        return {
          allowed: false,
          status: 429,
          code: 'DEVICE_REGISTER_RATE_LIMITED',
          error: `当前设备发起注册过于频繁，请 ${devStep1.retryAfterSeconds} 秒后再试`,
          retryAfterSeconds: devStep1.retryAfterSeconds
        };
      }
    }
    if (hw) {
      const hwStep1 = recordSlidingAttempt(`reg_s1_hw:${hw}`, 10 * 60_000, 5, true);
      if (!hwStep1.allowed) {
        return {
          allowed: false,
          status: 429,
          code: 'DEVICE_REGISTER_RATE_LIMITED',
          error: '当前设备短时间内注册次数已达上限，请稍后再试',
          retryAfterSeconds: hwStep1.retryAfterSeconds
        };
      }
    }
    if (ip && !isLoopbackIp(ip)) {
      const ipLimit10m = sharedProtectBan ? 3 : isVerifiedCampusNat ? 12 : 6;
      const per10m = recordSlidingAttempt(`reg_s1_10m:${ip}`, 10 * 60_000, ipLimit10m, true);
      if (!per10m.allowed) {
        return {
          allowed: false,
          status: 429,
          code: 'REGISTER_RATE_LIMITED',
          error: '当前网络短时间内发起注册次数过多，请稍后再试',
          retryAfterSeconds: per10m.retryAfterSeconds
        };
      }
    }
    return { allowed: true };
  }

  // 7. Step 2 内存滑动补充防并发穿透
  if (did) {
    const memDev = recordSlidingAttempt(`reg_s2_did:${did}`, 10 * 60_000, 2, true);
    if (!memDev.allowed) {
      return {
        allowed: false,
        status: 429,
        code: 'DEVICE_REGISTER_QUOTA',
        error: '当前设备短时间内注册账号过多，请稍后再试',
        retryAfterSeconds: memDev.retryAfterSeconds
      };
    }
  }

  return { allowed: true };
}

/**
 * 升级版多维反刷帖与评论风控引擎：
 * 1. 设备 ID + 硬件指纹黑名单拦截（切代理节点、换小号、开无痕均无法绕过）
 * 2. 共享校园网出口保护（正常同学不受同 IP 违规者连坐误封，单设备独立限流）
 * 3. 代理多节点频繁跳 IP 实时检测（10 分钟跨 >=3 个 /24 网段自动收紧发帖冷却）
 * 4. 跨 IP / 跨小号的文本归一化骨架与 3-gram 相似度识别（防加随机数字/符号变体刷屏）
 * 5. 纯图无字高频轰炸拦截
 */
export function checkPostSpamGuard(params: {
  uid: string;
  rawIp: string;
  deviceCtx?: ClientDeviceContext | null;
  text: string;
  hasMedia: boolean;
  userCreatedAt: number;
  isAdmin?: boolean;
}): {
  allowed: boolean;
  status?: number;
  code?: string;
  error?: string;
} {
  if (params.isAdmin) {
    return { allowed: true };
  }

  const ip = normalizeIp(params.rawIp);
  const did = sanitizeHexId(params.deviceCtx?.deviceId, 16, 48);
  const hw = sanitizeHexId(params.deviceCtx?.hwFp, 16, 48);

  // 1. 设备/硬件黑名单强拦截（切代理无效）
  const deviceBan = findActiveBanForDevice(params.deviceCtx);
  if (deviceBan) {
    return {
      allowed: false,
      status: 403,
      code: 'DEVICE_BANNED',
      error: '当前设备已被风控系统封禁，禁止发布动态或评论'
    };
  }

  // 2. 严格 IP 黑名单拦截（shared_protect 模式下放行无违规记录的正常同学，仅对刚注册不到 1 小时的新号或异常无指纹客户端拦截）
  const strictIpBan = findActiveBanForIp(ip, { includeSharedProtect: false });
  if (strictIpBan) {
    return {
      allowed: false,
      status: 403,
      code: 'IP_BANNED',
      error: '当前网络 IP 已被管理员封禁，禁止发布动态或评论'
    };
  }
  const sharedIpBan = findActiveBanForIp(ip, { includeSharedProtect: true });
  const now = Date.now();
  const accountAgeMs = params.userCreatedAt > 0 ? Math.max(0, now - params.userCreatedAt) : 86400_000;

  if (sharedIpBan && (accountAgeMs < 60 * 60_000 || (!did && !hw))) {
    return {
      allowed: false,
      status: 403,
      code: 'SHARED_IP_NEW_ACCOUNT_RESTRICTED',
      error: '当前共享网络出口正处于反刷屏保护期，新注册账号暂缓发言'
    };
  }

  // 3. 拦截无客户端签名的纯脚本直接调发帖接口（仅当外网请求完全缺失设备指纹头时限制高频写操作）
  if (ip && !isLoopbackIp(ip) && params.deviceCtx && !did && !hw && !params.deviceCtx.hasValidClientSignals) {
    const rawScriptLimit = recordSlidingAttempt(`raw_no_fp_post:${params.uid}`, 60_000, 1, true);
    if (!rawScriptLimit.allowed) {
      return {
        allowed: false,
        status: 429,
        code: 'UNVERIFIED_CLIENT_THROTTLED',
        error: '客户端安全环境未就绪，请刷新页面后重试'
      };
    }
  }

  // 4. 代理频繁跳节点检测（同一账号或同一设备 10 分钟内跨 >= 3 个不同 /24 子网发帖）
  const uidSubnets = recordAndCountSubnetsIn10m(`post_uid:${params.uid}`, ip);
  const didSubnets = did ? recordAndCountSubnetsIn10m(`post_did:${did}`, ip) : 1;
  const hwSubnets = hw ? recordAndCountSubnetsIn10m(`post_hw:${hw}`, ip) : 1;
  const isProxyHopping = Math.max(uidSubnets, didSubnets, hwSubnets) >= 3;

  if (isProxyHopping) {
    const hopLimit = recordSlidingAttempt(
      `proxy_hop_cd:${did || hw || params.uid}`,
      45_000,
      1,
      true
    );
    if (!hopLimit.allowed) {
      return {
        allowed: false,
        status: 429,
        code: 'PROXY_HOPPING_RATE_LIMITED',
        error: `检测到网络代理节点频繁跳变，已启用防绕过限频保护，请 ${hopLimit.retryAfterSeconds} 秒后再试`
      };
    }
  }

  // 5. 账号年龄分级冷却 + 同设备/同硬件跨小号全局限频（换号 + 换代理均受同一设备桶约束）
  const isNewAccount = accountAgeMs < 2 * 60 * 60_000; // 注册不满 2 小时的新号
  try {
    const db = getDb();
    if (isNewAccount) {
      const recentUserTweets = db
        .prepare(
          'SELECT created_at FROM tweets WHERE author_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 6'
        )
        .all(params.uid, now - 10 * 60_000) as Array<{ created_at: number }>;

      if (recentUserTweets.length > 0 && now - recentUserTweets[0].created_at < 12_000) {
        const waitSec = Math.max(1, Math.ceil((12_000 - (now - recentUserTweets[0].created_at)) / 1000));
        return {
          allowed: false,
          status: 429,
          code: 'NEW_USER_POST_COOLDOWN',
          error: `新注册账号发言冷却中，请 ${waitSec} 秒后再发布`
        };
      }
      if (recentUserTweets.length >= 5) {
        return {
          allowed: false,
          status: 429,
          code: 'NEW_USER_BURST_LIMIT',
          error: '新账号短时间内发布过于频繁，请稍后再试'
        };
      }
    }
  } catch {}

  // 单账号突发上限
  const uidBurst = recordSlidingAttempt(`post_uid_1m:${params.uid}`, 60_000, 5, true);
  if (!uidBurst.allowed) {
    return {
      allowed: false,
      status: 429,
      code: 'USER_POST_RATE_LIMITED',
      error: `发送频率过快，请 ${uidBurst.retryAfterSeconds} 秒后再试`
    };
  }

  // 单设备 / 单硬件跨所有小号与所有代理 IP 的聚合上限（切 VPN 换号刷帖直接命中此处！）
  if (did) {
    const devBurst1m = recordSlidingAttempt(`post_did_1m:${did}`, 60_000, 6, true);
    const devBurst5m = recordSlidingAttempt(`post_did_5m:${did}`, 5 * 60_000, 14, true);
    if (!devBurst1m.allowed || !devBurst5m.allowed) {
      const wait = !devBurst1m.allowed ? devBurst1m.retryAfterSeconds : devBurst5m.retryAfterSeconds;
      return {
        allowed: false,
        status: 429,
        code: 'DEVICE_POST_RATE_LIMITED',
        error: `当前设备发言频率过高（切换账号或代理无效），请 ${wait} 秒后再试`
      };
    }
  }
  if (hw) {
    const hwBurst1m = recordSlidingAttempt(`post_hw_1m:${hw}`, 60_000, 8, true);
    if (!hwBurst1m.allowed) {
      return {
        allowed: false,
        status: 429,
        code: 'DEVICE_POST_RATE_LIMITED',
        error: `当前设备短时间内操作过于频繁，请 ${hwBurst1m.retryAfterSeconds} 秒后再试`
      };
    }
  }

  // 共享 IP 自适应突发阈值：若同 IP 有多台不同硬件设备（如学校 Wi-Fi），自动放宽 IP 总桶防止误伤同学
  if (ip && !isLoopbackIp(ip)) {
    const sharedDevices = countDistinctDevicesOnIp(ip);
    const ipMaxPerMin = sharedDevices >= 3 ? 24 : 8;
    const ipBurst = recordSlidingAttempt(`post_ip_1m:${ip}`, 60_000, ipMaxPerMin, true);
    if (!ipBurst.allowed) {
      return {
        allowed: false,
        status: 429,
        code: 'IP_POST_RATE_LIMITED',
        error: `当前网络发帖频率过高，请 ${ipBurst.retryAfterSeconds} 秒后再试`
      };
    }
  }

  // 6. 跨代理节点 / 跨小号的近似内容与纯图刷屏拦截
  const cleanText = String(params.text || '').trim();
  const recentPool = getRecentPostFingerprints();
  // 清理超过 15 分钟的滑动指纹
  while (recentPool.length > 0 && now - recentPool[0].ts > 15 * 60_000) {
    recentPool.shift();
  }

  if (cleanText.length === 0 && params.hasMedia) {
    const recentImageOnlyCount = recentPool.filter(
      (e) =>
        now - e.ts < 2 * 60_000 &&
        e.skeleton === '__MEDIA_ONLY__' &&
        (e.uid === params.uid || (did && e.deviceId === did) || (hw && e.hwFp === hw))
    ).length;
    if (recentImageOnlyCount >= 3) {
      return {
        allowed: false,
        status: 429,
        code: 'SPAM_MEDIA_FLOOD',
        error: '短时间内连续发送多条纯图片内容，请稍后再试'
      };
    }
    recentPool.push({
      uid: params.uid,
      ip,
      deviceId: did,
      hwFp: hw,
      skeleton: '__MEDIA_ONLY__',
      trigrams: new Set(),
      userCreatedAt: params.userCreatedAt || 0,
      ts: now
    });
    if (recentPool.length > 600) {
      recentPool.splice(0, recentPool.length - 600);
    }
    return { allowed: true };
  }

  if (cleanText.length > 0) {
    const { skeleton, trigrams } = buildSpamSkeleton(cleanText);
    if (skeleton.length >= 2) {
      let sameActorSimilarCount = 0;
      let globalCrossIpSimilarCount = 0;

      for (const item of recentPool) {
        if (item.skeleton === '__MEDIA_ONLY__') continue;
        const isExact = item.skeleton === skeleton;
        const isNearSimilar =
          !isExact &&
          skeleton.length >= 6 &&
          item.skeleton.length >= 6 &&
          calcTrigramJaccard(trigrams, item.trigrams) >= 0.8;

        if (!isExact && !isNearSimilar) continue;

        const isSameActor =
          item.uid === params.uid ||
          (did && item.deviceId === did) ||
          (hw && item.hwFp === hw);

        if (isSameActor && now - item.ts < 10 * 60_000) {
          sameActorSimilarCount += 1;
        }
        if (skeleton.length >= 5 && now - item.ts < 5 * 60_000) {
          globalCrossIpSimilarCount += 1;
        }
      }

      if (sameActorSimilarCount >= 2) {
        return {
          allowed: false,
          status: 429,
          code: 'SPAM_DUPLICATE_CONTENT',
          error: '请勿重复或变体刷屏发送高度相似的内容'
        };
      }

      // 即使攻击者同时换号 + 换代理节点 + 清空设备存储，5 分钟内全站出现 >= 3 条雷同刷屏模板也直接熔断！
      if (globalCrossIpSimilarCount >= 3 && (isNewAccount || isProxyHopping)) {
        return {
          allowed: false,
          status: 429,
          code: 'SPAM_COORDINATED_FLOOD',
          error: '系统检测到疑似多节点批量雷同刷屏内容，已自动拦截'
        };
      }

      recentPool.push({
        uid: params.uid,
        ip,
        deviceId: did,
        hwFp: hw,
        skeleton,
        trigrams,
        userCreatedAt: params.userCreatedAt || 0,
        ts: now
      });
      if (recentPool.length > 600) {
        recentPool.splice(0, recentPool.length - 600);
      }
    }
  }

  return { allowed: true };
}

function recalibrateCountsAfterPurge(db: ReturnType<typeof getDb>): void {
  db.exec(`
    DELETE FROM interactions WHERE tweet_id NOT IN (SELECT id FROM tweets);
    UPDATE users SET
      tweets_count = (SELECT COUNT(*) FROM tweets WHERE tweets.author_id = users.uid);
    UPDATE tweets SET
      like_count = (SELECT COUNT(*) FROM interactions WHERE interactions.tweet_id = tweets.id AND interactions.type = 'LIKE'),
      repost_count = (SELECT COUNT(*) FROM interactions WHERE interactions.tweet_id = tweets.id AND interactions.type = 'REPOST') + (SELECT COUNT(*) FROM tweets AS q WHERE q.quote_id = tweets.id),
      bookmark_count = (SELECT COUNT(*) FROM interactions WHERE interactions.tweet_id = tweets.id AND interactions.type = 'BOOKMARK'),
      reply_count = (SELECT COUNT(*) FROM tweets AS r WHERE r.parent_id = tweets.id);
  `);
}

export function purgePostsByUserUids(targetUids: string[]): number {
  const cleanUids = Array.from(new Set(targetUids.filter(Boolean)));
  if (cleanUids.length === 0) return 0;

  const deletedCount = runTransaction((db) => {
    const placeholders = cleanUids.map(() => '?').join(',');
    const allToDelete = db
      .prepare(
        `
        WITH RECURSIVE spam_tree AS (
          SELECT id FROM tweets WHERE author_id IN (${placeholders})
          UNION
          SELECT c.id FROM tweets c INNER JOIN spam_tree st ON c.parent_id = st.id
        )
        SELECT id FROM spam_tree
      `
      )
      .all(...cleanUids) as { id: string }[];

    if (allToDelete.length === 0) return 0;

    const delTweetStmt = db.prepare('DELETE FROM tweets WHERE id = ?');
    let count = 0;
    for (const row of allToDelete) {
      count += delTweetStmt.run(row.id).changes;
    }

    recalibrateCountsAfterPurge(db);
    return count;
  });

  if (deletedCount > 0) {
    invalidateFeedCache();
  }
  return deletedCount;
}

/**
 * 智能多维封禁与清理（设备指纹锁定防代理绕过 + 共享校园网出口防误封保护）：
 * - 自动拉黑目标的 device_id 与 hw_fingerprint（即使攻击者用代理换 100 个 IP 仍被拦截，并穿透揪出该设备在其他代理 IP 下注册的所有小号！）
 * - 自动识别共享 IP：若同 IP 下存在不同硬件设备的正常同学，自动启用 shared_protect 模式，绝不误封无辜同学账号与帖子！
 */
export function banIpAndCleanup(options: {
  ipRule?: string | null;
  deviceRules?: string[];
  reason?: string;
  bannedBy?: string;
  durationHours?: number | null;
  banAssociatedUsers?: boolean;
  deleteAssociatedPosts?: boolean;
  extraTargetUids?: string[];
  strictIpBan?: boolean;
}): {
  ipRule: string | null;
  banMode: 'strict' | 'shared_protect' | 'device_only';
  bannedDeviceRules: string[];
  expiresAt: number | null;
  bannedUsersCount: number;
  deletedPostsCount: number;
  protectedInnocentCount: number;
  affectedAccounts: string[];
} {
  let rule: string | null = null;
  if (options.ipRule && options.ipRule.trim()) {
    const normalized = normalizeIpRule(options.ipRule, false);
    if (!normalized.rule) {
      throw new Error(normalized.error || '无效的 IP 封禁规则');
    }
    rule = normalized.rule;
  }

  const now = Date.now();
  const expiresAt =
    options.durationHours && options.durationHours > 0
      ? now + Math.round(options.durationHours * 3600_000)
      : null;
  const reason = (options.reason || '恶意刷帖 / 批量小号违规').trim().slice(0, 200);
  const bannedBy = (options.bannedBy || 'admin').trim();
  const banUsers = options.banAssociatedUsers !== false;
  const deletePosts = options.deleteAssociatedPosts !== false;

  const result = runTransaction((db) => {
    const seedUids = new Set<string>((options.extraTargetUids || []).filter(Boolean));
    const targetDids = new Set<string>();
    const targetHws = new Set<string>();

    for (const rawDevRule of options.deviceRules || []) {
      const parsed = normalizeDeviceRule(rawDevRule);
      if (parsed.ruleKey && parsed.ruleType === 'device') {
        targetDids.add(parsed.ruleKey.slice(4));
      } else if (parsed.ruleKey && parsed.ruleType === 'hw') {
        targetHws.add(parsed.ruleKey.slice(3));
      }
    }

    // 1. 提取目标违规账号关联的设备 ID 与硬件指纹
    if (seedUids.size > 0) {
      const ph = Array.from(seedUids)
        .map(() => '?')
        .join(',');
      const seedUserRows = db
        .prepare(
          `SELECT uid, register_device_id, last_device_id, hw_fingerprint
           FROM users
           WHERE uid IN (${ph}) AND is_admin = 0 AND LOWER(account) != 'admin' AND uid != '10000001'`
        )
        .all(...Array.from(seedUids)) as Array<{
        uid: string;
        register_device_id: string | null;
        last_device_id: string | null;
        hw_fingerprint: string | null;
      }>;

      for (const r of seedUserRows) {
        if (r.register_device_id) targetDids.add(r.register_device_id);
        if (r.last_device_id) targetDids.add(r.last_device_id);
        if (r.hw_fingerprint) targetHws.add(r.hw_fingerprint);
      }

      const seedTweetDevRows = db
        .prepare(
          `SELECT DISTINCT author_device_id, author_hw_fp
           FROM tweets
           WHERE author_id IN (${ph})`
        )
        .all(...Array.from(seedUids)) as Array<{
        author_device_id: string | null;
        author_hw_fp: string | null;
      }>;
      for (const r of seedTweetDevRows) {
        if (r.author_device_id) targetDids.add(r.author_device_id);
        if (r.author_hw_fp) targetHws.add(r.author_hw_fp);
      }
    }

    // 2. 检索全库普通用户，区分「同设备跨代理小号」与「同 IP 但不同设备的无辜同学」
    const candidateUsers = db
      .prepare(
        `SELECT uid, account, is_admin, is_banned, register_ip, last_ip,
                register_device_id, last_device_id, hw_fingerprint, created_at
         FROM users
         WHERE is_admin = 0 AND LOWER(account) != 'admin' AND uid NOT IN ('10000001', '10000002', '10000003')`
      )
      .all() as Array<{
      uid: string;
      account: string;
      is_admin: number;
      is_banned: number;
      register_ip: string | null;
      last_ip: string | null;
      register_device_id: string | null;
      last_device_id: string | null;
      hw_fingerprint: string | null;
      created_at: number;
    }>;

    const tweetAuthorRows = db
      .prepare(
        `SELECT DISTINCT author_id, author_ip, author_device_id, author_hw_fp
         FROM tweets
         WHERE (author_ip IS NOT NULL AND author_ip != '')
            OR (author_device_id IS NOT NULL AND author_device_id != '')
            OR (author_hw_fp IS NOT NULL AND author_hw_fp != '')`
      )
      .all() as Array<{
      author_id: string;
      author_ip: string | null;
      author_device_id: string | null;
      author_hw_fp: string | null;
    }>;

    const uidsMatchingIp = new Set<string>();
    const uidsMatchingDeviceFromTweets = new Set<string>();

    for (const r of tweetAuthorRows) {
      if (rule && r.author_ip && doesIpMatchRule(r.author_ip, rule)) {
        uidsMatchingIp.add(r.author_id);
      }
      if (
        (r.author_device_id && targetDids.has(r.author_device_id)) ||
        (r.author_hw_fp && targetHws.has(r.author_hw_fp))
      ) {
        uidsMatchingDeviceFromTweets.add(r.author_id);
      }
    }

    const ipMatchedUsers = rule
      ? candidateUsers.filter(
          (u) =>
            doesIpMatchRule(u.register_ip, rule!) ||
            doesIpMatchRule(u.last_ip, rule!) ||
            uidsMatchingIp.has(u.uid)
        )
      : [];

    const hasDeviceAnchor = targetDids.size > 0 || targetHws.size > 0;
    const isSameDeviceUser = (u: (typeof candidateUsers)[number]): boolean => {
      if (seedUids.has(u.uid)) return true;
      if (uidsMatchingDeviceFromTweets.has(u.uid)) return true;
      if (u.register_device_id && targetDids.has(u.register_device_id)) return true;
      if (u.last_device_id && targetDids.has(u.last_device_id)) return true;
      if (u.hw_fingerprint && targetHws.has(u.hw_fingerprint)) return true;
      return false;
    };

    // 检查该 IP 下是否存在「与目标设备完全不同」的无辜正常同学
    const innocentOnSameIp = ipMatchedUsers.filter((u) => {
      if (isSameDeviceUser(u)) return false;
      if (u.is_banned === 1) return false;
      // 若对方拥有明确的不同设备指纹，或者已有明确的目标账号且对方是早先正常注册的同学 -> 判定为共享网络无辜同学！
      if (hasDeviceAnchor && (u.hw_fingerprint || u.last_device_id || u.register_device_id)) {
        return true;
      }
      if (seedUids.size > 0 && now - u.created_at > 12 * 3600_000) {
        return true;
      }
      return false;
    });

    const isSharedIp = !options.strictIpBan && innocentOnSameIp.length > 0;
    const protectedInnocentCount = isSharedIp ? innocentOnSameIp.length : 0;

    // 3. 写入设备与硬件指纹黑名单（穿透一切代理节点切换！）
    const bannedDeviceRules: string[] = [];
    const upsertDevStmt = db.prepare(
      `INSERT INTO banned_devices (rule_key, rule_type, reason, banned_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(rule_key) DO UPDATE SET
         reason = excluded.reason,
         banned_by = excluded.banned_by,
         created_at = excluded.created_at,
         expires_at = excluded.expires_at`
    );

    for (const did of Array.from(targetDids)) {
      const rk = `did:${did}`;
      upsertDevStmt.run(rk, 'device', reason, bannedBy, now, expiresAt);
      bannedDeviceRules.push(rk);
    }
    for (const hw of Array.from(targetHws)) {
      const rk = `hw:${hw}`;
      upsertDevStmt.run(rk, 'hw', reason, bannedBy, now, expiresAt);
      bannedDeviceRules.push(rk);
    }

    // 4. 写入 IP 规则（若检测到学校/基站共享出口，自动设为 shared_protect 防误封模式！）
    let banMode: 'strict' | 'shared_protect' | 'device_only' = 'device_only';
    if (rule) {
      banMode = isSharedIp ? 'shared_protect' : 'strict';
      db.prepare(
        `INSERT INTO banned_ips (ip_rule, ban_mode, reason, banned_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(ip_rule) DO UPDATE SET
           ban_mode = excluded.ban_mode,
           reason = excluded.reason,
           banned_by = excluded.banned_by,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`
      ).run(rule, banMode, reason, bannedBy, now, expiresAt);
    }

    // 5. 确定最终要级联封禁的关联小号集合：
    //    - 始终包含同设备/同硬件在【任意代理 IP】下注册的所有小号！
    //    - 仅当非共享 IP（独享/纯攻击 IP）且无设备误伤风险时，才连带同 IP 无指纹小号
    const innocentUidSet = new Set(innocentOnSameIp.map((u) => u.uid));
    const matchedUsers = candidateUsers.filter((u) => {
      if (isSameDeviceUser(u)) return true;
      if (!isSharedIp && rule) {
        if (innocentUidSet.has(u.uid)) return false;
        if (
          doesIpMatchRule(u.register_ip, rule) ||
          doesIpMatchRule(u.last_ip, rule) ||
          uidsMatchingIp.has(u.uid)
        ) {
          return true;
        }
      }
      return false;
    });

    const matchedUids = matchedUsers.map((u) => u.uid);
    const affectedAccounts = matchedUsers.map((u) => u.account);

    let bannedUsersCount = 0;
    if (banUsers && matchedUids.length > 0) {
      const banStmt = db.prepare(
        `UPDATE users
         SET is_banned = 1,
             token_version = COALESCE(token_version, 1) + 1,
             updated_at = ?
         WHERE uid = ? AND is_admin = 0 AND LOWER(account) != 'admin' AND uid != '10000001'`
      );
      for (const uid of matchedUids) {
        bannedUsersCount += banStmt.run(now, uid).changes;
      }
    }

    // 6. 精准清空违规账号与同设备所有刷屏动态/评论（绝不误删共享 IP 上无辜同学的帖子！）
    let deletedPostsCount = 0;
    if (deletePosts) {
      const seedTweetIds = new Set<string>();

      if (matchedUids.length > 0) {
        const ph = matchedUids.map(() => '?').join(',');
        const userTweets = db
          .prepare(`SELECT id FROM tweets WHERE author_id IN (${ph})`)
          .all(...matchedUids) as Array<{ id: string }>;
        for (const r of userTweets) seedTweetIds.add(r.id);
      }

      if (targetDids.size > 0 || targetHws.size > 0) {
        const devTweets = db
          .prepare(
            `SELECT t.id, t.author_device_id, t.author_hw_fp
             FROM tweets t
             LEFT JOIN users u ON t.author_id = u.uid
             WHERE COALESCE(u.is_admin, 0) = 0
               AND (t.author_device_id IS NOT NULL OR t.author_hw_fp IS NOT NULL)`
          )
          .all() as Array<{
          id: string;
          author_device_id: string | null;
          author_hw_fp: string | null;
        }>;
        for (const row of devTweets) {
          if (
            (row.author_device_id && targetDids.has(row.author_device_id)) ||
            (row.author_hw_fp && targetHws.has(row.author_hw_fp))
          ) {
            seedTweetIds.add(row.id);
          }
        }
      }

      // 仅当非共享出口时，才按纯 author_ip 清扫无主遗留帖
      if (!isSharedIp && rule) {
        const directIpTweets = db
          .prepare(
            `SELECT t.id, t.author_id, t.author_ip
             FROM tweets t
             LEFT JOIN users u ON t.author_id = u.uid
             WHERE t.author_ip IS NOT NULL
               AND COALESCE(u.is_admin, 0) = 0
               AND LOWER(COALESCE(u.account, '')) != 'admin'
               AND COALESCE(u.uid, t.author_id, '') != '10000001'`
          )
          .all() as Array<{ id: string; author_id: string; author_ip: string }>;
        for (const row of directIpTweets) {
          if (!innocentUidSet.has(row.author_id) && doesIpMatchRule(row.author_ip, rule)) {
            seedTweetIds.add(row.id);
          }
        }
      }

      if (seedTweetIds.size > 0) {
        const seedArr = Array.from(seedTweetIds);
        const allDeleteIds = new Set<string>(seedArr);
        for (let i = 0; i < seedArr.length; i += 200) {
          const chunk = seedArr.slice(i, i + 200);
          const ph = chunk.map(() => '?').join(',');
          const descendants = db
            .prepare(
              `
              WITH RECURSIVE spam_tree AS (
                SELECT id FROM tweets WHERE id IN (${ph})
                UNION
                SELECT c.id FROM tweets c INNER JOIN spam_tree st ON c.parent_id = st.id
              )
              SELECT id FROM spam_tree
            `
            )
            .all(...chunk) as Array<{ id: string }>;
          for (const d of descendants) {
            allDeleteIds.add(d.id);
          }
        }

        const delStmt = db.prepare('DELETE FROM tweets WHERE id = ?');
        for (const tid of Array.from(allDeleteIds)) {
          deletedPostsCount += delStmt.run(tid).changes;
        }
        recalibrateCountsAfterPurge(db);
      }
    }

    return {
      ipRule: rule,
      banMode,
      bannedDeviceRules,
      expiresAt,
      bannedUsersCount,
      deletedPostsCount,
      protectedInnocentCount,
      affectedAccounts: affectedAccounts.slice(0, 30)
    };
  });

  invalidateBannedIpCache();
  invalidateFeedCache();
  return result;
}

export function unbanIpRule(rawRule: string): boolean {
  const db = getDb();
  const trimmed = String(rawRule || '').trim().toLowerCase();
  if (!trimmed) return false;

  if (trimmed.startsWith('did:') || trimmed.startsWith('hw:')) {
    const changes = db
      .prepare('DELETE FROM banned_devices WHERE LOWER(rule_key) = ?')
      .run(trimmed).changes;
    invalidateBannedIpCache();
    return changes > 0;
  }

  let changes = db.prepare('DELETE FROM banned_ips WHERE LOWER(ip_rule) = ?').run(trimmed).changes;
  if (changes === 0) {
    const normalized = normalizeIpRule(trimmed, false);
    if (normalized.rule) {
      changes = db
        .prepare('DELETE FROM banned_ips WHERE LOWER(ip_rule) = ?')
        .run(normalized.rule.toLowerCase()).changes;
    }
  }
  invalidateBannedIpCache();
  return changes > 0;
}

export interface AdminBannedIpItem {
  ipRule: string;
  banMode: 'strict' | 'shared_protect' | string;
  reason: string;
  bannedBy: string;
  createdAt: number;
  expiresAt: number | null;
  matchedUserCount: number;
}

export interface AdminBannedDeviceItem {
  ruleKey: string;
  ruleType: string;
  reason: string;
  bannedBy: string;
  createdAt: number;
  expiresAt: number | null;
  matchedUserCount: number;
}

export interface AdminIpClusterItem {
  ip: string;
  accountCount: number;
  distinctDeviceCount: number;
  isSharedNetwork: boolean;
  bannedAccountCount: number;
  postCount: number;
  latestAt: number;
  isBanned: boolean;
  banMode: string | null;
  matchedRule: string | null;
  sampleAccounts: Array<{
    uid: string;
    account: string;
    nickname: string;
    isBanned: boolean;
  }>;
}

export interface AdminDeviceClusterItem {
  ruleKey: string;
  ruleType: 'device' | 'hw';
  accountCount: number;
  distinctIpCount: number;
  bannedAccountCount: number;
  postCount: number;
  latestAt: number;
  isBanned: boolean;
  sampleIps: string[];
  sampleAccounts: Array<{
    uid: string;
    account: string;
    nickname: string;
    isBanned: boolean;
  }>;
}

export function getAdminIpOverview(searchQuery?: string): {
  bannedIps: AdminBannedIpItem[];
  bannedDevices: AdminBannedDeviceItem[];
  ipClusters: AdminIpClusterItem[];
  deviceClusters: AdminDeviceClusterItem[];
} {
  const db = getDb();
  const activeRules = getActiveBannedIpRules(true);
  const activeDevRules = getActiveBannedDeviceRules(true);
  const q = (searchQuery || '').trim().toLowerCase();

  const allUsers = db
    .prepare(
      `SELECT uid, account, nickname, is_admin, is_banned, register_ip, last_ip,
              register_device_id, last_device_id, hw_fingerprint,
              created_at, COALESCE(last_seen_at, updated_at, created_at) as latest_at
       FROM users
       WHERE uid NOT IN ('10000002', '10000003')
       ORDER BY created_at DESC`
    )
    .all() as Array<{
    uid: string;
    account: string;
    nickname: string;
    is_admin: number;
    is_banned: number;
    register_ip: string | null;
    last_ip: string | null;
    register_device_id: string | null;
    last_device_id: string | null;
    hw_fingerprint: string | null;
    created_at: number;
    latest_at: number;
  }>;

  const tweetRows = db
    .prepare('SELECT author_id, author_ip, author_device_id, author_hw_fp, created_at FROM tweets')
    .all() as Array<{
    author_id: string;
    author_ip: string | null;
    author_device_id: string | null;
    author_hw_fp: string | null;
    created_at: number;
  }>;

  const userPrimaryIpMap = new Map<string, string>();
  const userPrimaryDevKeyMap = new Map<string, string>();

  const clusterMap = new Map<
    string,
    {
      uids: Set<string>;
      devKeys: Set<string>;
      users: Array<{ uid: string; account: string; nickname: string; isBanned: boolean }>;
      bannedCount: number;
      postCount: number;
      latestAt: number;
    }
  >();

  const devClusterMap = new Map<
    string,
    {
      ruleType: 'device' | 'hw';
      uids: Set<string>;
      ips: Set<string>;
      users: Array<{ uid: string; account: string; nickname: string; isBanned: boolean }>;
      bannedCount: number;
      postCount: number;
      latestAt: number;
    }
  >();

  const ensureIpCluster = (ip: string) => {
    let entry = clusterMap.get(ip);
    if (!entry) {
      entry = { uids: new Set(), devKeys: new Set(), users: [], bannedCount: 0, postCount: 0, latestAt: 0 };
      clusterMap.set(ip, entry);
    }
    return entry;
  };

  const ensureDevCluster = (ruleKey: string, ruleType: 'device' | 'hw') => {
    let entry = devClusterMap.get(ruleKey);
    if (!entry) {
      entry = {
        ruleType,
        uids: new Set(),
        ips: new Set(),
        users: [],
        bannedCount: 0,
        postCount: 0,
        latestAt: 0
      };
      devClusterMap.set(ruleKey, entry);
    }
    return entry;
  };

  for (const u of allUsers) {
    const ips = Array.from(
      new Set([normalizeIp(u.register_ip), normalizeIp(u.last_ip)].filter((x) => x && !isLoopbackIp(x)))
    );
    if (ips[0]) userPrimaryIpMap.set(u.uid, ips[0]);

    const devSignature = u.hw_fingerprint || u.last_device_id || u.register_device_id || `uid:${u.uid}`;
    const primaryClusterKey = u.hw_fingerprint
      ? `hw:${u.hw_fingerprint}`
      : u.last_device_id
      ? `did:${u.last_device_id}`
      : u.register_device_id
      ? `did:${u.register_device_id}`
      : '';

    if (primaryClusterKey) {
      userPrimaryDevKeyMap.set(u.uid, primaryClusterKey);
      const dc = ensureDevCluster(
        primaryClusterKey,
        primaryClusterKey.startsWith('hw:') ? 'hw' : 'device'
      );
      if (!dc.uids.has(u.uid)) {
        dc.uids.add(u.uid);
        dc.users.push({
          uid: u.uid,
          account: u.account,
          nickname: u.nickname,
          isBanned: u.is_banned === 1
        });
        if (u.is_banned === 1) dc.bannedCount += 1;
      }
      for (const ip of ips) dc.ips.add(ip);
      if (u.latest_at > dc.latestAt) dc.latestAt = u.latest_at;
    }

    for (const ip of ips) {
      const c = ensureIpCluster(ip);
      c.devKeys.add(devSignature);
      if (!c.uids.has(u.uid)) {
        c.uids.add(u.uid);
        c.users.push({
          uid: u.uid,
          account: u.account,
          nickname: u.nickname,
          isBanned: u.is_banned === 1
        });
        if (u.is_banned === 1) c.bannedCount += 1;
      }
      if (u.latest_at > c.latestAt) c.latestAt = u.latest_at;
    }
  }

  for (const t of tweetRows) {
    const ip = normalizeIp(t.author_ip) || userPrimaryIpMap.get(t.author_id) || '';
    if (ip && !isLoopbackIp(ip)) {
      const c = ensureIpCluster(ip);
      c.postCount += 1;
      if (t.created_at > c.latestAt) c.latestAt = t.created_at;
    }
    const dk = t.author_hw_fp
      ? `hw:${t.author_hw_fp}`
      : t.author_device_id
      ? `did:${t.author_device_id}`
      : userPrimaryDevKeyMap.get(t.author_id) || '';
    if (dk) {
      const dc = ensureDevCluster(dk, dk.startsWith('hw:') ? 'hw' : 'device');
      dc.postCount += 1;
      if (ip && !isLoopbackIp(ip)) dc.ips.add(ip);
      if (t.created_at > dc.latestAt) dc.latestAt = t.created_at;
    }
  }

  const bannedIps: AdminBannedIpItem[] = activeRules
    .filter((r) => !q || r.ip_rule.toLowerCase().includes(q) || r.reason.toLowerCase().includes(q))
    .map((r) => {
      let matchedUserCount = 0;
      for (const u of allUsers) {
        if (doesIpMatchRule(u.register_ip, r.ip_rule) || doesIpMatchRule(u.last_ip, r.ip_rule)) {
          matchedUserCount += 1;
        }
      }
      return {
        ipRule: r.ip_rule,
        banMode: r.ban_mode || 'strict',
        reason: r.reason,
        bannedBy: r.banned_by,
        createdAt: r.created_at,
        expiresAt: r.expires_at,
        matchedUserCount
      };
    });

  const bannedDevices: AdminBannedDeviceItem[] = activeDevRules
    .filter((r) => !q || r.rule_key.toLowerCase().includes(q) || r.reason.toLowerCase().includes(q))
    .map((r) => {
      const rawVal = r.rule_key.replace(/^(did:|hw:)/, '');
      let matchedUserCount = 0;
      for (const u of allUsers) {
        if (
          (r.rule_key.startsWith('did:') &&
            (u.register_device_id === rawVal || u.last_device_id === rawVal)) ||
          (r.rule_key.startsWith('hw:') && u.hw_fingerprint === rawVal)
        ) {
          matchedUserCount += 1;
        }
      }
      return {
        ruleKey: r.rule_key,
        ruleType: r.rule_type,
        reason: r.reason,
        bannedBy: r.banned_by,
        createdAt: r.created_at,
        expiresAt: r.expires_at,
        matchedUserCount
      };
    });

  const activeDevKeySet = new Set(activeDevRules.map((r) => r.rule_key.toLowerCase()));

  const deviceClusters: AdminDeviceClusterItem[] = Array.from(devClusterMap.entries())
    .map(([ruleKey, data]) => ({
      ruleKey,
      ruleType: data.ruleType,
      accountCount: data.uids.size,
      distinctIpCount: data.ips.size,
      bannedAccountCount: data.bannedCount,
      postCount: data.postCount,
      latestAt: data.latestAt,
      isBanned: activeDevKeySet.has(ruleKey.toLowerCase()),
      sampleIps: Array.from(data.ips).slice(0, 4),
      sampleAccounts: data.users.slice(0, 6)
    }))
    .filter((item) => {
      if (!q) return item.accountCount >= 2 || item.distinctIpCount >= 2 || item.isBanned;
      if (item.ruleKey.includes(q)) return true;
      if (item.sampleIps.some((ip) => ip.includes(q))) return true;
      return item.sampleAccounts.some(
        (a) =>
          a.account.toLowerCase().includes(q) ||
          a.nickname.toLowerCase().includes(q) ||
          a.uid.includes(q)
      );
    })
    .sort((a, b) => {
      if (b.accountCount !== a.accountCount) return b.accountCount - a.accountCount;
      if (b.distinctIpCount !== a.distinctIpCount) return b.distinctIpCount - a.distinctIpCount;
      return b.latestAt - a.latestAt;
    })
    .slice(0, 40);

  const ipClusters: AdminIpClusterItem[] = Array.from(clusterMap.entries())
    .map(([ip, data]) => {
      let matchedRule: string | null = null;
      let banMode: string | null = null;
      for (const r of activeRules) {
        if (doesIpMatchRule(ip, r.ip_rule)) {
          matchedRule = r.ip_rule;
          banMode = r.ban_mode || 'strict';
          break;
        }
      }
      const distinctDeviceCount = Math.max(1, data.devKeys.size);
      return {
        ip,
        accountCount: data.uids.size,
        distinctDeviceCount,
        isSharedNetwork: data.uids.size >= 2 && distinctDeviceCount >= 2,
        bannedAccountCount: data.bannedCount,
        postCount: data.postCount,
        latestAt: data.latestAt,
        isBanned: Boolean(matchedRule),
        banMode,
        matchedRule,
        sampleAccounts: data.users.slice(0, 6)
      };
    })
    .filter((item) => {
      if (!q) return true;
      if (item.ip.includes(q)) return true;
      return item.sampleAccounts.some(
        (a) =>
          a.account.toLowerCase().includes(q) ||
          a.nickname.toLowerCase().includes(q) ||
          a.uid.includes(q)
      );
    })
    .sort((a, b) => {
      if (b.accountCount !== a.accountCount) return b.accountCount - a.accountCount;
      if (b.postCount !== a.postCount) return b.postCount - a.postCount;
      return b.latestAt - a.latestAt;
    })
    .slice(0, 60);

  return { bannedIps, bannedDevices, ipClusters, deviceClusters };
}
