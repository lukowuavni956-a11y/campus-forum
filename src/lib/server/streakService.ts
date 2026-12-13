// src/lib/server/streakService.ts
import crypto from 'crypto';
import dns from 'dns';
import net from 'net';
import { getDb } from './db';
import type { UserEntity } from './types/db';

export interface StreakGlobalSettings {
  enabled: boolean;
  requirePhone: boolean;
  maxUsers: number;
  maxFriendsPerUser: number;
  proxyUrl: string;
}

export interface StreakBindingEntity {
  uid: string;
  streak_account_id: string;
  consent_accepted_at: number;
  status: 'active' | 'disabled_by_admin' | string;
  session_status: string;
  selected_count: number;
  last_run_at: number | null;
  last_run_ok: number;
  last_run_failed: number;
  last_run_skipped: number;
  last_error: string;
  expired_notified_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface StreakLogEntity {
  id: number;
  uid: string;
  event_type: string;
  trigger_type: string;
  ok_count: number;
  failed_count: number;
  skipped_count: number;
  logged_out: number;
  detail: string;
  created_at: number;
}

export function getStreakWorkerBaseUrl(): string {
  return (process.env.STREAK_WORKER_URL || 'http://127.0.0.1:8100').replace(/\/+$/, '');
}

export function getStreakInternalSecret(): string {
  return (process.env.STREAK_INTERNAL_SECRET || '').trim();
}

export function verifyStreakInternalSecret(candidate: string | undefined | null): boolean {
  const secret = getStreakInternalSecret();
  if (!secret || secret.length < 16 || !candidate) return false;
  const a = Buffer.from(candidate.trim(), 'utf8');
  const b = Buffer.from(secret, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * 确定性映射：每个校园论坛 UID 严格唯一对应一个引擎账号 ID，前端永远无法跨租户指定他人账号
 */
export function buildStreakAccountIdForUid(uid: string): string {
  const clean = String(uid || '').trim();
  if (!/^[0-9A-Za-z_-]{4,24}$/.test(clean)) {
    throw new Error('非法的用户 UID');
  }
  return `u_${clean}`;
}

export function parseUidFromStreakAccountId(accountId: string): string | null {
  const m = String(accountId || '').trim().match(/^u_([0-9A-Za-z_-]{4,24})$/);
  return m ? m[1] : null;
}

export function getStreakSettings(): StreakGlobalSettings {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT key, value FROM app_settings WHERE key IN (
        'streak_enabled',
        'streak_require_phone',
        'streak_max_users',
        'streak_max_friends_per_user',
        'streak_proxy_url'
      )`
    )
    .all() as Array<{ key: string; value: string }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));

  const enabled = (map.get('streak_enabled') ?? '1') !== '0';
  const requirePhone = (map.get('streak_require_phone') ?? '1') !== '0';
  const maxUsers = Math.max(1, Math.min(500, parseInt(map.get('streak_max_users') || '50', 10) || 50));
  const maxFriendsPerUser = Math.max(
    1,
    Math.min(30, parseInt(map.get('streak_max_friends_per_user') || '10', 10) || 10)
  );
  const proxyUrl = String(map.get('streak_proxy_url') || '').trim();

  return {
    enabled,
    requirePhone,
    maxUsers,
    maxFriendsPerUser,
    proxyUrl
  };
}

const PROXY_IP_BLOCKLIST = (() => {
  const bl = new net.BlockList();
  // IPv4 loopback, RFC1918 private, link-local / cloud metadata, CGNAT, multicast & reserved ranges
  bl.addSubnet('0.0.0.0', 8, 'ipv4');
  bl.addSubnet('10.0.0.0', 8, 'ipv4');
  bl.addSubnet('100.64.0.0', 10, 'ipv4');
  bl.addSubnet('127.0.0.0', 8, 'ipv4');
  bl.addSubnet('169.254.0.0', 16, 'ipv4');
  bl.addSubnet('172.16.0.0', 12, 'ipv4');
  bl.addSubnet('192.0.0.0', 24, 'ipv4');
  bl.addSubnet('192.0.2.0', 24, 'ipv4');
  bl.addSubnet('192.168.0.0', 16, 'ipv4');
  bl.addSubnet('198.18.0.0', 15, 'ipv4');
  bl.addSubnet('198.51.100.0', 24, 'ipv4');
  bl.addSubnet('203.0.113.0', 24, 'ipv4');
  bl.addSubnet('224.0.0.0', 4, 'ipv4');
  bl.addSubnet('240.0.0.0', 4, 'ipv4');
  // IPv6 loopback, unspecified, unique-local (fc00::/7 incl. fd00:ec2::254), link-local & multicast
  bl.addSubnet('::', 128, 'ipv6');
  bl.addSubnet('::1', 128, 'ipv6');
  bl.addSubnet('100::', 64, 'ipv6');
  bl.addSubnet('2001:db8::', 32, 'ipv6');
  bl.addSubnet('fc00::', 7, 'ipv6');
  bl.addSubnet('fe80::', 10, 'ipv6');
  bl.addSubnet('ff00::', 8, 'ipv6');
  return bl;
})();

function parseIpv6Groups(addr: string): number[] | null {
  let normalized = addr.toLowerCase();
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
    const ipv4Part = normalized.slice(lastColon + 1);
    if (net.isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split('.').map((n) => parseInt(n, 10));
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblParts = normalized.split('::');
  if (dblParts.length > 2) return null;
  const left = dblParts[0] ? dblParts[0].split(':') : [];
  const right = dblParts.length === 2 && dblParts[1] ? dblParts[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if ((dblParts.length === 1 && missing !== 0) || (dblParts.length === 2 && missing < 1)) {
    return null;
  }
  const full = dblParts.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (full.length !== 8) return null;

  const groups: number[] = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

function groupsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isDisallowedProxyIp(rawIp: string): boolean {
  const clean = String(rawIp || '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0];
  const family = net.isIP(clean);
  if (family === 4) {
    return PROXY_IP_BLOCKLIST.check(clean, 'ipv4');
  }
  if (family === 6) {
    if (PROXY_IP_BLOCKLIST.check(clean, 'ipv6')) return true;
    const g = parseIpv6Groups(clean);
    if (!g) return true;
    // IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96), NAT64 (64:ff9b::/96, 64:ff9b:1::/48)
    const isV4Mapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff;
    const isV4Compat = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    const isNat64 = g[0] === 0x0064 && g[1] === 0xff9b && (g[2] === 0 || g[2] === 1);
    if (isV4Mapped || isV4Compat || isNat64) {
      return PROXY_IP_BLOCKLIST.check(groupsToIpv4(g[6], g[7]), 'ipv4');
    }
    // 6to4 (2002::/16)
    if (g[0] === 0x2002) {
      return PROXY_IP_BLOCKLIST.check(groupsToIpv4(g[1], g[2]), 'ipv4');
    }
    // Teredo (2001:0000::/32) — client IPv4 is bitwise-inverted in g[6..7]
    if (g[0] === 0x2001 && g[1] === 0x0000) {
      return PROXY_IP_BLOCKLIST.check(groupsToIpv4(g[6] ^ 0xffff, g[7] ^ 0xffff), 'ipv4');
    }
    return false;
  }
  return true;
}

export function maskStreakProxyUrl(rawProxyUrl: string): string {
  const trimmed = String(rawProxyUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      parsed.username = '***';
      parsed.password = '***';
    }
    const serialized = parsed.toString();
    const hadExplicitPath = trimmed.replace(/^[a-zA-Z0-9+.-]+:\/\/[^/]+/, '').startsWith('/');
    if (parsed.pathname === '/' && !hadExplicitPath && !parsed.search && !parsed.hash) {
      return serialized.replace(/\/$/, '');
    }
    return serialized;
  } catch {
    return trimmed.replace(/^([a-zA-Z0-9+.-]+:\/\/)([^/\s@]+)@/, '$1***:***@');
  }
}

function resolveProxyUrlWithStoredCredentials(inputProxyUrl: string, currentProxyUrl: string): string {
  const trimmed = String(inputProxyUrl || '').trim();
  if (!trimmed) return '';

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('代理地址格式无效，请使用 http://、https:// 或 socks5:// 开头');
  }

  const decodedUser = (() => {
    try {
      return decodeURIComponent(parsed.username);
    } catch {
      return parsed.username;
    }
  })();
  const decodedPass = (() => {
    try {
      return decodeURIComponent(parsed.password);
    } catch {
      return parsed.password;
    }
  })();

  if (decodedUser === '***' || decodedPass === '***') {
    if (!currentProxyUrl) {
      throw new Error('请输入真实的代理认证凭据，勿提交脱敏占位符');
    }
    let curParsed: URL;
    try {
      curParsed = new URL(currentProxyUrl);
    } catch {
      throw new Error('请输入完整的代理认证凭据');
    }
    const sameEndpoint =
      curParsed.protocol === parsed.protocol &&
      curParsed.hostname.toLowerCase() === parsed.hostname.toLowerCase() &&
      curParsed.port === parsed.port;
    if (!sameEndpoint || (!curParsed.username && !curParsed.password)) {
      throw new Error('更改代理服务器地址时请重新填写完整的代理账号与密码');
    }
    if (decodedUser === '***') parsed.username = curParsed.username;
    if (decodedPass === '***') parsed.password = curParsed.password;
  }

  const serialized = parsed.toString();
  const hadExplicitPath = trimmed.replace(/^[a-zA-Z0-9+.-]+:\/\/[^/]+/, '').startsWith('/');
  if (parsed.pathname === '/' && !hadExplicitPath && !parsed.search && !parsed.hash) {
    return serialized.replace(/\/$/, '');
  }
  return serialized;
}

async function validateStreakProxyUrl(rawProxyUrl: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawProxyUrl);
  } catch {
    throw new Error('代理地址格式无效，请使用 http://、https:// 或 socks5:// 开头');
  }

  if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error('代理地址仅支持 http://、https://、socks5:// 协议');
  }

  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error('代理端口号无效');
    }
  }

  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw new Error('代理地址不应包含路径、查询参数或片段标识');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const isBlockedHostname =
    !host ||
    host === 'localhost' ||
    host === 'localhost.localdomain' ||
    host === 'ip6-localhost' ||
    host === 'ip6-loopback' ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost');

  if (isBlockedHostname) {
    throw new Error('安全策略禁止将本机、私网段或云元数据地址设为出口代理');
  }

  if (net.isIP(host) !== 0) {
    if (isDisallowedProxyIp(host)) {
      throw new Error('安全策略禁止将本机、私网段、保留网段或云元数据地址设为出口代理');
    }
    return;
  }

  const lookupWithTimeout = new Promise<dns.LookupAddress[]>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DNS_TIMEOUT')), 5000);
    dns.promises
      .lookup(host, { all: true, verbatim: true })
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });

  const resolvedIps = new Set<string>();
  try {
    const lookedUp = await lookupWithTimeout;
    for (const item of lookedUp) {
      if (item?.address) resolvedIps.add(item.address);
    }
  } catch {
    throw new Error('无法解析代理服务器域名，请检查代理域名是否有效且公网可达');
  }

  const [v4Res, v6Res] = await Promise.allSettled([
    dns.promises.resolve4(host),
    dns.promises.resolve6(host)
  ]);
  if (v4Res.status === 'fulfilled') {
    for (const ip of v4Res.value) resolvedIps.add(ip);
  }
  if (v6Res.status === 'fulfilled') {
    for (const ip of v6Res.value) resolvedIps.add(ip);
  }

  if (resolvedIps.size === 0) {
    throw new Error('代理服务器域名未解析出任何有效 IP 地址');
  }

  for (const ip of Array.from(resolvedIps)) {
    if (isDisallowedProxyIp(ip)) {
      throw new Error('安全策略禁止将解析到本机、私网段或云元数据地址的域名设为出口代理');
    }
  }
}

export async function saveStreakSettingsToDb(
  patch: Partial<StreakGlobalSettings>
): Promise<StreakGlobalSettings> {
  const db = getDb();
  const cur = getStreakSettings();
  const resolvedProxyUrl =
    patch.proxyUrl !== undefined
      ? resolveProxyUrlWithStoredCredentials(String(patch.proxyUrl || ''), cur.proxyUrl)
      : cur.proxyUrl;

  const next: StreakGlobalSettings = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    requirePhone: patch.requirePhone !== undefined ? Boolean(patch.requirePhone) : cur.requirePhone,
    maxUsers:
      patch.maxUsers !== undefined
        ? Math.max(1, Math.min(500, Math.floor(Number(patch.maxUsers) || 50)))
        : cur.maxUsers,
    maxFriendsPerUser:
      patch.maxFriendsPerUser !== undefined
        ? Math.max(1, Math.min(30, Math.floor(Number(patch.maxFriendsPerUser) || 10)))
        : cur.maxFriendsPerUser,
    proxyUrl: resolvedProxyUrl
  };

  if (next.proxyUrl) {
    await validateStreakProxyUrl(next.proxyUrl);
  }

  const now = Date.now();
  const stmt = db.prepare(
    'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  );
  stmt.run('streak_enabled', next.enabled ? '1' : '0', now);
  stmt.run('streak_require_phone', next.requirePhone ? '1' : '0', now);
  stmt.run('streak_max_users', String(next.maxUsers), now);
  stmt.run('streak_max_friends_per_user', String(next.maxFriendsPerUser), now);
  stmt.run('streak_proxy_url', next.proxyUrl, now);

  return next;
}

export function getStreakBinding(uid: string): StreakBindingEntity | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM douyin_streak_bindings WHERE uid = ? LIMIT 1')
    .get(uid) as StreakBindingEntity | undefined;
  return row || null;
}

export function countActiveStreakBindings(): number {
  const db = getDb();
  const row = db
    .prepare("SELECT COUNT(*) as count FROM douyin_streak_bindings WHERE status = 'active'")
    .get() as { count: number };
  return row ? row.count : 0;
}

export function upsertStreakBinding(
  uid: string,
  options?: { maxUsers?: number; isAdmin?: boolean }
): StreakBindingEntity {
  const db = getDb();
  const now = Date.now();
  const accountId = buildStreakAccountIdForUid(uid);

  const tx = db.transaction(() => {
    const existing = getStreakBinding(uid);
    if (existing) {
      db.prepare(
        'UPDATE douyin_streak_bindings SET consent_accepted_at = ?, updated_at = ? WHERE uid = ?'
      ).run(existing.consent_accepted_at || now, now, uid);
      return getStreakBinding(uid)!;
    }

    if (options?.maxUsers && !options?.isAdmin) {
      const currentActive = countActiveStreakBindings();
      if (currentActive >= options.maxUsers) {
        throw new Error(`STREAK_SLOTS_FULL:${currentActive}/${options.maxUsers}`);
      }
    }

    db.prepare(`
      INSERT INTO douyin_streak_bindings (
        uid, streak_account_id, consent_accepted_at, status, session_status,
        selected_count, last_run_at, last_run_ok, last_run_failed, last_run_skipped,
        last_error, expired_notified_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'active', 'unknown', 0, NULL, 0, 0, 0, '', NULL, ?, ?)
    `).run(uid, accountId, now, now, now);

    return getStreakBinding(uid)!;
  });

  return tx();
}

export function updateStreakBindingMeta(
  uid: string,
  patch: Partial<{
    status: string;
    session_status: string;
    selected_count: number;
    last_run_at: number | null;
    last_run_ok: number;
    last_run_failed: number;
    last_run_skipped: number;
    last_error: string;
    expired_notified_at: number | null;
  }>
): void {
  const db = getDb();
  const sets: string[] = ['updated_at = @updated_at'];
  const params: Record<string, unknown> = { uid, updated_at: Date.now() };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) {
      sets.push(`${k} = @${k}`);
      params[k] = v;
    }
  }
  db.prepare(`UPDATE douyin_streak_bindings SET ${sets.join(', ')} WHERE uid = @uid`).run(params);
}

export function deleteStreakBinding(uid: string): boolean {
  const db = getDb();
  const info = db.prepare('DELETE FROM douyin_streak_bindings WHERE uid = ?').run(uid);
  return info.changes > 0;
}

export function recordStreakLog(input: {
  uid: string;
  eventType: string;
  triggerType?: string;
  okCount?: number;
  failedCount?: number;
  skippedCount?: number;
  loggedOut?: boolean;
  detail?: string;
}): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO douyin_streak_logs (
      uid, event_type, trigger_type, ok_count, failed_count, skipped_count,
      logged_out, detail, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.uid,
    input.eventType,
    input.triggerType || 'manual',
    Math.max(0, input.okCount || 0),
    Math.max(0, input.failedCount || 0),
    Math.max(0, input.skippedCount || 0),
    input.loggedOut ? 1 : 0,
    String(input.detail || '').slice(0, 400),
    Date.now()
  );
}

export function getRecentStreakLogs(uid: string, limit = 15): StreakLogEntity[] {
  const db = getDb();
  return db
    .prepare(
      'SELECT * FROM douyin_streak_logs WHERE uid = ? ORDER BY created_at DESC LIMIT ?'
    )
    .all(uid, Math.max(1, Math.min(50, limit))) as StreakLogEntity[];
}

export function listAllStreakBindingsForAdmin(): Array<
  StreakBindingEntity & {
    account: string;
    nickname: string;
    avatar_url: string;
    phone_masked: string | null;
  }
> {
  const db = getDb();
  return db
    .prepare(`
      SELECT
        b.*,
        COALESCE(u.account, '') as account,
        COALESCE(u.nickname, '') as nickname,
        COALESCE(u.avatar_url, '/assets/avatars/default.png') as avatar_url,
        CASE WHEN u.phone_hash IS NOT NULL THEN u.phone_masked ELSE NULL END as phone_masked
      FROM douyin_streak_bindings b
      LEFT JOIN users u ON b.uid = u.uid
      ORDER BY b.updated_at DESC
    `)
    .all() as Array<
    StreakBindingEntity & {
      account: string;
      nickname: string;
      avatar_url: string;
      phone_masked: string | null;
    }
  >;
}

export interface StreakGateFailure {
  ok: false;
  status: number;
  code: string;
  error: string;
}

export interface StreakGateSuccess {
  ok: true;
  settings: StreakGlobalSettings;
  binding: StreakBindingEntity | null;
}

export function checkUserStreakAccess(
  user: UserEntity,
  options?: { requireExistingBinding?: boolean; checkingActivation?: boolean }
): StreakGateSuccess | StreakGateFailure {
  const settings = getStreakSettings();
  const isAdmin =
    user.is_admin === 1 ||
    String(user.account || '').toLowerCase() === 'admin' ||
    user.uid === '10000001';

  if (!settings.enabled && !isAdmin) {
    return {
      ok: false,
      status: 503,
      code: 'STREAK_DISABLED',
      error: '自动续火花服务当前已被管理员临时暂停维护，请稍后再试'
    };
  }

  if (settings.requirePhone && !user.phone_hash) {
    return {
      ok: false,
      status: 403,
      code: 'PHONE_BINDING_REQUIRED',
      error: '为防小号滥用云端浏览器资源，开通和使用自动续火花前请先绑定手机号'
    };
  }

  const binding = getStreakBinding(user.uid);
  if (binding && binding.status === 'disabled_by_admin') {
    return {
      ok: false,
      status: 403,
      code: 'STREAK_ACCOUNT_DISABLED',
      error: '您的自动续火花权限已被管理员停用，如有疑问请联系管理员'
    };
  }

  if (options?.requireExistingBinding && !binding) {
    return {
      ok: false,
      status: 400,
      code: 'STREAK_NOT_ACTIVATED',
      error: '请先阅读风险须知并开通自动续火花服务'
    };
  }

  if (options?.checkingActivation && !binding) {
    const activeCount = countActiveStreakBindings();
    if (activeCount >= settings.maxUsers && !isAdmin) {
      return {
        ok: false,
        status: 429,
        code: 'STREAK_SLOTS_FULL',
        error: '当前自动续火花服务繁忙，暂未开放新开通，请稍后再试'
      };
    }
  }

  return { ok: true, settings, binding };
}

export interface WorkerResponse<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
}

export async function callStreakWorker<T = any>(
  pathWithQuery: string,
  options?: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    timeoutMs?: number;
  }
): Promise<WorkerResponse<T>> {
  const secret = getStreakInternalSecret();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      data: null,
      error: '续火花引擎密钥未配置，请联系管理员'
    };
  }

  const url = `${getStreakWorkerBaseUrl()}${pathWithQuery.startsWith('/') ? '' : '/'}${pathWithQuery}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options?.timeoutMs ?? 20_000);

  try {
    const headers: Record<string, string> = {
      'X-Auth-Token': secret,
      Accept: 'application/json'
    };
    const init: RequestInit = {
      method: options?.method || 'GET',
      headers,
      signal: controller.signal
    };
    if (options?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }

    const res = await fetch(url, init);
    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const detail =
        (parsed && (parsed.detail || parsed.error || parsed.message)) ||
        `引擎返回异常 (${res.status})`;
      return {
        ok: false,
        status: res.status,
        data: parsed,
        error: String(detail)
      };
    }

    return {
      ok: true,
      status: res.status,
      data: parsed as T
    };
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      status: 503,
      data: null,
      error: isAbort
        ? '续火花引擎响应超时，请稍后再试'
        : '续火花引擎暂未启动或连接失败，请联系管理员检查服务状态'
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function syncStreakSettingsToWorker(settings: StreakGlobalSettings): Promise<boolean> {
  const res = await callStreakWorker('/api/admin/settings', {
    method: 'PUT',
    body: {
      global_enabled: settings.enabled,
      proxy_url: settings.proxyUrl,
      max_friends_per_user: settings.maxFriendsPerUser
    },
    timeoutMs: 8000
  });
  return res.ok;
}
