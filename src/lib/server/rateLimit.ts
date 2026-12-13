// src/lib/server/rateLimit.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  extractClientIp,
  extractClientDeviceContext,
  findActiveBanForIp,
  findActiveBanForDevice,
  isLoopbackIp
} from './ipBan';
import { getAuthenticatedUser } from './auth';
import { getDb } from './db';

interface RateLimitRecord {
  count: number;
  resetAt: number;
}

interface EnumTrackerRecord {
  ids: Set<string>;
  resetAt: number;
}

export const MAX_RATE_LIMIT_BUCKETS = 10_000;
export const MAX_PENALTY_BOX_ENTRIES = 10_000;
export const MAX_ENUM_BUCKETS = 5_000;

const buckets = new Map<string, RateLimitRecord>();
const penaltyBox = new Map<string, number>();
const enumBuckets = new Map<string, EnumTrackerRecord>();

function enforceMapCap<K, V>(
  map: Map<K, V>,
  maxEntries: number,
  isExpired: (val: V) => boolean
): void {
  if (map.size < maxEntries) return;
  for (const [k, v] of map.entries()) {
    if (isExpired(v)) map.delete(k);
  }
  if (map.size >= maxEntries) {
    for (const k of map.keys()) {
      map.delete(k);
      if (map.size < maxEntries) break;
    }
  }
}

function setPenaltyBox(ip: string, blockedUntil: number, now: number): void {
  if (!penaltyBox.has(ip)) {
    enforceMapCap(penaltyBox, MAX_PENALTY_BOX_ENTRIES, (until) => until <= now);
  }
  penaltyBox.set(ip, blockedUntil);
}

/**
 * 读取当前内存限流结构大小（便于监控与单测校验容量上限）
 */
export function getRateLimitStoreSizes(): {
  buckets: number;
  penaltyBox: number;
  enumBuckets: number;
} {
  return {
    buckets: buckets.size,
    penaltyBox: penaltyBox.size,
    enumBuckets: enumBuckets.size
  };
}

const BOT_UA_REGEX =
  /(python-requests|python-urllib|urllib3|scrapy|httpx|aiohttp|pycurl|go-http-client|apache-httpclient|okhttp|libwww-perl|mechanize|colly|puppeteer|playwright|headlesschrome|phantomjs|selenium|webdriver|sqlmap|nikto|nmap|masscan|zgrab|nuclei|dirbuster|gobuster|ffuf|wfuzz|wget\/)/i;

/**
 * 提取客户端真实 IP
 */
export function getClientIp(req: NextApiRequest): string {
  return extractClientIp(req);
}

/**
 * 检查是否触发频率限制（未超限返回 true，超限返回 false 及剩余冷却秒数）
 */
export function checkRateLimit(
  key: string,
  maxAttempts: number,
  windowMs: number
): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const record = buckets.get(key);
  if (!record || record.resetAt <= now) {
    if (record) {
      buckets.delete(key);
    }
    enforceMapCap(buckets, MAX_RATE_LIMIT_BUCKETS, (v) => v.resetAt <= now);
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (record.count >= maxAttempts) {
    const retryAfterSeconds = Math.max(1, Math.ceil((record.resetAt - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  record.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * 只读检查某限流桶是否已达上限（不递增计数，适用于纯失败维度限流）
 */
export function isRateLimitExceeded(
  key: string,
  maxAttempts: number
): { exceeded: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const record = buckets.get(key);
  if (!record) return { exceeded: false, retryAfterSeconds: 0 };
  if (record.resetAt <= now) {
    buckets.delete(key);
    return { exceeded: false, retryAfterSeconds: 0 };
  }
  if (record.count >= maxAttempts) {
    const retryAfterSeconds = Math.max(1, Math.ceil((record.resetAt - now) / 1000));
    return { exceeded: true, retryAfterSeconds };
  }
  return { exceeded: false, retryAfterSeconds: 0 };
}

/**
 * 登录成功后清除对应限流计数
 */
export function resetRateLimit(key: string): void {
  buckets.delete(key);
}

/**
 * 管理员重置用户密码后，清理该账号/UID 可能触发的登录失败限流桶
 */
export function resetLoginRateLimitsForUser(account: string, uid: string): void {
  const lowerAcc = String(account || '').trim().toLowerCase();
  const cleanUid = String(uid || '').trim().toLowerCase();
  for (const key of Array.from(buckets.keys())) {
    if (!key.startsWith('login_')) continue;
    if ((lowerAcc && key.endsWith(`_${lowerAcc}`)) || (cleanUid && key.endsWith(`_${cleanUid}`))) {
      buckets.delete(key);
    }
  }
}

export type AntiScraperCategory = 'feed' | 'profile' | 'detail' | 'search' | 'auth' | 'write';

const CATEGORY_LIMITS: Record<AntiScraperCategory, number> = {
  feed: 90,
  profile: 90,
  detail: 100,
  search: 45,
  auth: 20,
  write: 30
};

/**
 * 综合反爬虫与防批量抓取守卫：
 * 1. 拦截自动化爬虫脚本 / 扫描器 User-Agent 及空 UA
 * 2. 检查 IP 惩罚黑名单（触发批量遍历或高频攻击的 IP 自动封禁冷却）
 * 3. 检测针对用户 ID / 帖子 ID 的批量遍历抓取（60秒内遍历超过 45 个不同 ID 自动封禁 120 秒）
 * 4. 滑动窗口速率限制
 * 返回 true 表示放行，返回 false 表示已直接向 res 写入 403/429 拦截响应。
 */
export function enforceAntiScraper(
  req: NextApiRequest,
  res: NextApiResponse,
  options: {
    category: AntiScraperCategory;
    maxPerMinute?: number;
    resourceId?: string;
    bucketKey?: string;
    skipPenaltyBox?: boolean;
    skipPersistentBanCheck?: boolean;
  }
): boolean {
  const now = Date.now();
  const ip = getClientIp(req);
  const ua = String(req.headers['user-agent'] || '').trim();
  const isExternal = !isLoopbackIp(ip);

  // 1. 拦截已知爬虫工具、自动化无头浏览器、扫描器与异常空 UA
  if (
    !ua ||
    ua.length < 8 ||
    BOT_UA_REGEX.test(ua) ||
    (isExternal && /^curl\//i.test(ua))
  ) {
    res.status(403).json({
      success: false,
      error: '检测到异常自动化脚本或爬虫客户端，拒绝访问',
      code: 'BOT_ACCESS_DENIED'
    });
    return false;
  }

  // 1.5 检查管理员持久封禁设备指纹与严格 IP 黑名单（注册/登录/发帖写接口强拦截，超管会话自动豁免）
  let deviceCtxForRate: ReturnType<typeof extractClientDeviceContext> | null = null;
  if (options.category === 'auth' || options.category === 'write') {
    deviceCtxForRate = extractClientDeviceContext(req, res);
    if (!options.skipPersistentBanCheck) {
      const activeDeviceBan = findActiveBanForDevice(deviceCtxForRate);
      const activeIpBan = findActiveBanForIp(ip, { includeSharedProtect: false });
      if (activeDeviceBan || activeIpBan) {
        let isAdminBypass = false;
        try {
          const sess = getAuthenticatedUser(req, { skipActivityTouch: true });
          if (sess?.uid) {
            const row = getDb()
              .prepare('SELECT is_admin, account FROM users WHERE uid = ? LIMIT 1')
              .get(sess.uid) as { is_admin?: number; account?: string } | undefined;
            if (
              row &&
              (row.is_admin === 1 ||
                String(row.account || '').toLowerCase() === 'admin' ||
                sess.uid === '10000001')
            ) {
              isAdminBypass = true;
            }
          }
        } catch {}

        if (!isAdminBypass) {
          if (activeDeviceBan) {
            res.status(403).json({
              success: false,
              error: '当前设备已被管理员封禁，禁止注册或发布内容',
              code: 'DEVICE_BANNED'
            });
            return false;
          }
          res.status(403).json({
            success: false,
            error: '当前网络 IP 已被管理员封禁，禁止注册或发布内容',
            code: 'IP_BANNED'
          });
          return false;
        }
      }
    }
  }

  // 2. 检查临时惩罚黑名单
  const blockedUntil = penaltyBox.get(ip);
  if (blockedUntil && blockedUntil > now) {
    const retryAfter = Math.max(1, Math.ceil((blockedUntil - now) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    res.status(429).json({
      success: false,
      error: `检测到批量抓取行为，当前 IP 已被临时限制访问，请 ${retryAfter} 秒后再试`,
      code: 'ANTI_SCRAPER_BLOCKED'
    });
    return false;
  } else if (blockedUntil) {
    penaltyBox.delete(ip);
  }

  // 3. 检测针对单一接口的批量 ID 遍历（如循环遍历 /api/users/[id] 或 /api/posts/[id]）
  if (options.resourceId) {
    const enumKey = `${options.category}:${ip}`;
    let tracker = enumBuckets.get(enumKey);
    if (!tracker || tracker.resetAt <= now) {
      if (tracker) enumBuckets.delete(enumKey);
      enforceMapCap(enumBuckets, MAX_ENUM_BUCKETS, (v) => v.resetAt <= now);
      tracker = { ids: new Set([options.resourceId]), resetAt: now + 60_000 };
      enumBuckets.set(enumKey, tracker);
    } else {
      if (tracker.ids.size < 64) {
        tracker.ids.add(options.resourceId);
      }
      if (tracker.ids.size > 45) {
        // 60秒内遍历超过 45 个不同资源 ID，判定为批量爬虫，封锁 120 秒
        setPenaltyBox(ip, now + 120_000, now);
        res.setHeader('Retry-After', '120');
        res.status(429).json({
          success: false,
          error: '检测到疑似批量遍历抓取数据行为，已触发反爬虫保护（冷却 120 秒）',
          code: 'ENUMERATION_DETECTED'
        });
        return false;
      }
    }
  }

  // 4. 接口分类频率限制（同时绑定 IP 与设备指纹，防止多代理节点轮换绕过限频）
  const limit = options.maxPerMinute ?? CATEGORY_LIMITS[options.category] ?? 80;
  const bucketScope = options.bucketKey || options.category;
  const { allowed, retryAfterSeconds } = checkRateLimit(
    `api:${bucketScope}:${ip}`,
    limit,
    60_000
  );
  if (!allowed) {
    // 若严重超限，加入 60 秒短期冷却（对独立隔离桶可选择仅按桶限流，避免校园共享 NAT IP 下单接口波及全站）
    if (!options.skipPenaltyBox) {
      setPenaltyBox(ip, now + 60_000, now);
    }
    res.setHeader('Retry-After', String(retryAfterSeconds));
    res.status(429).json({
      success: false,
      error: `请求频率过高，请 ${retryAfterSeconds} 秒后再试`,
      code: 'RATE_LIMITED'
    });
    return false;
  }

  if (deviceCtxForRate?.deviceId) {
    const devRate = checkRateLimit(
      `api_dev:${bucketScope}:${deviceCtxForRate.deviceId}`,
      limit,
      60_000
    );
    if (!devRate.allowed) {
      res.setHeader('Retry-After', String(devRate.retryAfterSeconds));
      res.status(429).json({
        success: false,
        error: `当前设备请求频率过高（切换代理无效），请 ${devRate.retryAfterSeconds} 秒后再试`,
        code: 'DEVICE_RATE_LIMITED'
      });
      return false;
    }
  }

  return true;
}

const DANGEROUS_URL_CHARS_RE = /[\u0000-\u001F\u007F<>"'\\]/;

/**
 * 校验并清洗用户提交的静态资源或外链 URL，拦截控制字符及 javascript: / data: / vbscript: / file: 等非安全协议
 */
export function sanitizeMediaOrWebUrl(
  rawUrl: unknown,
  options: { allowExternalHttp?: boolean; maxLength?: number } = {}
): string | null {
  if (typeof rawUrl !== 'string') return null;
  if (DANGEROUS_URL_CHARS_RE.test(rawUrl)) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const maxLen = options.maxLength || 500;
  if (trimmed.length > maxLen) return null;

  // 允许站内相对路径 (/uploads/... 或 /assets/...)
  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('/assets/')) {
    if (trimmed.startsWith('//') || trimmed.includes('..') || /\s/.test(trimmed)) return null;
    return trimmed;
  }

  if (options.allowExternalHttp) {
    if (trimmed.startsWith('//') || /\s/.test(trimmed)) {
      return null;
    }
    if (trimmed.includes(':')) {
      try {
        const parsed = new URL(trimmed);
        if (
          (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
          parsed.username ||
          parsed.password ||
          !parsed.hostname
        ) {
          return null;
        }
        return trimmed;
      } catch {
        return null;
      }
    }
    // 兼容用户个人资料 website 填写无协议纯域名（如 github.com/foo）
    if (!trimmed.includes('.')) return null;
    try {
      const parsed = new URL(`https://${trimmed}`);
      if (parsed.username || parsed.password || !parsed.hostname) return null;
      return trimmed;
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * 严格媒体 URL 白名单校验（用于社团封面、动态配图、头像、横幅、徽章等，禁止无协议相对域名与任何危险协议）
 */
export function sanitizeStrictMediaUrl(rawUrl: unknown, maxLength = 1024): string | null {
  if (typeof rawUrl !== 'string') return null;
  if (DANGEROUS_URL_CHARS_RE.test(rawUrl)) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.length > maxLength || /\s/.test(trimmed)) return null;

  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('/assets/')) {
    if (trimmed.startsWith('//') || trimmed.includes('..')) return null;
    return trimmed;
  }

  if (trimmed.startsWith('//')) return null;

  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password ||
      !parsed.hostname
    ) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}
