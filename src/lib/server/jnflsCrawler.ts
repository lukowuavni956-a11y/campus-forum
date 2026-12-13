// src/lib/server/jnflsCrawler.ts
import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import { getDb } from './db';

export const JNFLS_BASE_URL = process.env.SCHOOL_PORTAL_BASE_URL || 'https://school.example.edu';
const DEFAULT_JNFLS_ALLOWED_DOMAINS = ['school.example.edu', 'example.edu'] as const;
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const MAX_CRAWL_RESPONSE_BYTES = 8 * 1024 * 1024; // 8MB

export type DnsLookupFn = (
  hostname: string,
  options: dns.LookupAllOptions
) => Promise<dns.LookupAddress[]>;

export function makeSsrfBlockedError(message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = 'ERR_SSRF_BLOCKED';
  return err;
}

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    acc = ((acc << 8) | n) >>> 0;
  }
  return acc >>> 0;
}

function isForbiddenIpv4Uint32(u32: number): boolean {
  if ((u32 & 0xff000000) >>> 0 === 0x00000000) return true; // 0.0.0.0/8
  if ((u32 & 0xff000000) >>> 0 === 0x0a000000) return true; // 10.0.0.0/8
  if ((u32 & 0xffc00000) >>> 0 === 0x64400000) return true; // 100.64.0.0/10 CGNAT
  if ((u32 & 0xff000000) >>> 0 === 0x7f000000) return true; // 127.0.0.0/8
  if ((u32 & 0xffff0000) >>> 0 === 0xa9fe0000) return true; // 169.254.0.0/16 Link-local & Metadata
  if ((u32 & 0xfff00000) >>> 0 === 0xac100000) return true; // 172.16.0.0/12
  if ((u32 & 0xffffff00) >>> 0 === 0xc0000000) return true; // 192.0.0.0/24
  if ((u32 & 0xffffff00) >>> 0 === 0xc0000200) return true; // 192.0.2.0/24
  if ((u32 & 0xffffff00) >>> 0 === 0xc6336400) return true; // 198.51.100.0/24
  if ((u32 & 0xffffff00) >>> 0 === 0xcb007100) return true; // 203.0.113.0/24
  if ((u32 & 0xffff0000) >>> 0 === 0xc0a80000) return true; // 192.168.0.0/16
  if ((u32 & 0xfffe0000) >>> 0 === 0xc6120000) return true; // 198.18.0.0/15
  if ((u32 & 0xe0000000) >>> 0 === 0xe0000000) return true; // >= 224.0.0.0
  return false;
}

function expandIpv6Hextets(rawIp: string): number[] | null {
  let ip = rawIp.toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  if (ip.includes('.')) {
    const lastColon = ip.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4Part = ip.slice(lastColon + 1);
    const u32 = parseIpv4ToUint32(v4Part);
    if (u32 === null) return null;
    const hi = ((u32 >>> 16) & 0xffff).toString(16);
    const lo = (u32 & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblParts = ip.split('::');
  if (dblParts.length > 2) return null;

  const left = dblParts[0] ? dblParts[0].split(':') : [];
  const right = dblParts.length === 2 && dblParts[1] ? dblParts[1].split(':') : [];

  if (dblParts.length === 1 && left.length !== 8) return null;
  if (dblParts.length === 2 && left.length + right.length >= 8) return null;

  const missing = 8 - (left.length + right.length);
  const full =
    dblParts.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;

  if (full.length !== 8) return null;
  const nums: number[] = [];
  for (const h of full) {
    if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
    nums.push(parseInt(h, 16));
  }
  return nums;
}

export function isForbiddenIp(ipString: string): boolean {
  if (!ipString || typeof ipString !== 'string') return true;
  const trimmed = ipString.trim().replace(/^\[|\]$/g, '');
  if (!trimmed) return true;

  const ipVersion = net.isIP(trimmed);
  if (ipVersion === 4) {
    const u32 = parseIpv4ToUint32(trimmed);
    if (u32 === null) return true;
    return isForbiddenIpv4Uint32(u32);
  }

  if (ipVersion === 6) {
    const h = expandIpv6Hextets(trimmed);
    if (!h) return true;

    const first7Zero = h.slice(0, 7).every((x) => x === 0);
    if (first7Zero && (h[7] === 0 || h[7] === 1)) return true; // :: / ::1

    const first5Zero = h.slice(0, 5).every((x) => x === 0);
    if (first5Zero && (h[5] === 0xffff || h[5] === 0x0000)) {
      const mappedV4 = (((h[6] & 0xffff) << 16) | (h[7] & 0xffff)) >>> 0;
      if (isForbiddenIpv4Uint32(mappedV4)) return true;
    }

    // 64:ff9b::/96 (NAT64)
    if (
      h[0] === 0x0064 &&
      h[1] === 0xff9b &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0
    ) {
      const nat64V4 = (((h[6] & 0xffff) << 16) | (h[7] & 0xffff)) >>> 0;
      if (isForbiddenIpv4Uint32(nat64V4)) return true;
    }

    if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-local
    if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // 2001:db8::/32
    return false;
  }

  return true;
}

const BLOCKED_HOST_SUFFIXES = [
  'localhost',
  '.localhost',
  '.local',
  '.internal',
  'metadata.google.internal',
  'metadata'
];

export async function resolveSafeTargetHost(
  hostname: string,
  lookupFn: DnsLookupFn = (host, opts) => dns.promises.lookup(host, opts)
): Promise<{ address: string; family: 4 | 6 }> {
  if (!hostname || typeof hostname !== 'string') {
    throw makeSsrfBlockedError('目标主机名无效');
  }
  const cleanHost = hostname.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!cleanHost) {
    throw makeSsrfBlockedError('目标主机名为空');
  }

  for (const suf of BLOCKED_HOST_SUFFIXES) {
    if (cleanHost === suf || (suf.startsWith('.') && cleanHost.endsWith(suf))) {
      throw makeSsrfBlockedError(`禁止访问内部主机名: ${cleanHost}`);
    }
  }

  const literalFamily = net.isIP(cleanHost);
  if (literalFamily === 4 || literalFamily === 6) {
    if (isForbiddenIp(cleanHost)) {
      throw makeSsrfBlockedError(`禁止连接内网或保留地址: ${cleanHost}`);
    }
    return { address: cleanHost, family: literalFamily as 4 | 6 };
  }

  let records = await lookupFn(cleanHost, { all: true, verbatim: true });
  if (!Array.isArray(records)) {
    records = records ? [records] : [];
  }
  if (records.length === 0) {
    throw makeSsrfBlockedError(`无法解析主机名: ${cleanHost}`);
  }

  for (const rec of records) {
    const addr = rec && rec.address ? String(rec.address) : '';
    if (isForbiddenIp(addr)) {
      throw makeSsrfBlockedError(`DNS 解析包含受限内网地址 (${cleanHost} -> ${addr})`);
    }
  }

  const chosen = records[0];
  const fam = chosen.family === 6 || net.isIP(chosen.address) === 6 ? 6 : 4;
  return { address: chosen.address, family: fam };
}

export function getAllowedJnflsDomains(): string[] {
  const domains = new Set<string>(DEFAULT_JNFLS_ALLOWED_DOMAINS);
  const raw = (process.env.JNFLS_ALLOWED_DOMAINS || '').trim();
  if (raw) {
    for (const part of raw.split(',')) {
      const host = part.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
      if (!host || host.includes('*') || net.isIP(host) !== 0) continue;
      if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal')
      ) {
        continue;
      }
      if (!DOMAIN_LABEL_RE.test(host) || !/\.[a-z]{2,}$/.test(host)) continue;
      domains.add(host);
    }
  }
  return Array.from(domains);
}

export function isAllowedJnflsHostname(hostname: string): boolean {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!host || net.isIP(host) !== 0) return false;
  const allowed = getAllowedJnflsDomains();
  return allowed.some((d) => host === d || host.endsWith(`.${d}`));
}

export interface JnflsColumnDef {
  key: string;
  name: string;
  aliases: string[];
  path: string;
  kind: 'static' | 'dynamic' | 'mixed';
}

/**
 * 示例校园官网 (https://school.example.edu/) 全站核心栏目注册表
 * 已涵盖顶部导航栏、移动端菜单及首页聚合模块的所有真实栏目（自动穿透 JS 跳转页）
 */
export const JNFLS_COLUMNS: JnflsColumnDef[] = [
  {
    key: 'home',
    name: '官网首页',
    aliases: ['首页', '主页', '官网', '学校简介', '建校', '占地', '保送资格'],
    path: '/',
    kind: 'mixed'
  },
  {
    key: 'overview',
    name: '学校概况',
    aliases: ['学校总览', '概况', '总览', '学校介绍', '办学理念', '校训', '历史沿革', '校园简介'],
    path: '/col/col13110/index.html',
    kind: 'static'
  },
  {
    key: 'leadership',
    name: '管理团队',
    aliases: ['领导', '校长', '书记', '副校长', '林宝磊', '逄坤敬', '丁森', '校领导', '管理层'],
    path: '/col/col13105/index.html',
    kind: 'static'
  },
  {
    key: 'curriculum',
    name: '课程架构',
    aliases: ['课程', '课程体系', '外语特色', '多语种', '小语种', '德语', '法语', '日语', '俄语', '西班牙语'],
    path: '/col/col13111/index.html',
    kind: 'static'
  },
  {
    key: 'achievements',
    name: '办学成就',
    aliases: ['成就', '荣誉', '获奖', '成绩', '喜报', '保送', '竞赛'],
    path: '/col/col13104/index.html',
    kind: 'dynamic'
  },
  {
    key: 'campus_life',
    name: '多彩校园',
    aliases: ['校园风光', '校园环境', '多彩', '校园生活'],
    path: '/col/col13109/index.html',
    kind: 'dynamic'
  },
  {
    key: 'party',
    name: '党建工作',
    aliases: ['党建', '党委', '支部', '党员', '团委'],
    path: '/col/col155/index.html',
    kind: 'dynamic'
  },
  {
    key: 'news',
    name: '学校新闻',
    aliases: ['校园新闻', '新闻', '动态', '最新新闻', '近期新闻'],
    path: '/col/col153/index.html',
    kind: 'dynamic'
  },
  {
    key: 'notices',
    name: '通知公告',
    aliases: ['通知', '公告', '公示', '招标'],
    path: '/col/col13093/index.html',
    kind: 'dynamic'
  },
  {
    key: 'campus_announcements',
    name: '校园公告与食谱',
    aliases: ['校园公告', '食谱', '食堂', '菜单', '吃什么', '招聘', '人才引进'],
    path: '/col/col215/index.html',
    kind: 'dynamic'
  },
  {
    key: 'teachers',
    name: '优秀教师',
    aliases: ['教师', '老师', '名师', '师资', '教师风采', '教师频道'],
    path: '/col/col154/index.html',
    kind: 'dynamic'
  },
  {
    key: 'teacher_growth',
    name: '教师成长',
    aliases: ['教研', '教师发展', '培训', '名师工作室'],
    path: '/col/col13120/index.html',
    kind: 'static'
  },
  {
    key: 'students',
    name: '优秀学子',
    aliases: ['学子', '学生', '学生天地', '榜样'],
    path: '/col/col13096/index.html',
    kind: 'dynamic'
  },
  {
    key: 'activities',
    name: '精彩活动',
    aliases: ['活动', '社团', '艺术节', '外语节', '读书节', '体育节', '科技节'],
    path: '/col/col158/index.html',
    kind: 'dynamic'
  },
  {
    key: 'alumni',
    name: '校友风采',
    aliases: ['校友', '毕业生', '历届'],
    path: '/col/col13098/index.html',
    kind: 'dynamic'
  },
  {
    key: 'international',
    name: '国际交流',
    aliases: ['国际', '留学', '国际课程', 'AP', 'A-Level', '海外'],
    path: '/col/col13131/index.html',
    kind: 'static'
  },
  {
    key: 'sister_schools',
    name: '友好学校',
    aliases: ['友好', '姊妹校', '国际互动', '互访'],
    path: '/col/col13119/index.html',
    kind: 'static'
  },
  {
    key: 'junior_admission',
    name: '初中招生',
    aliases: ['招生', '招生专栏', '小升初', '主校区分校', '初中报名', '招生简章'],
    path: '/col/col194/index.html',
    kind: 'dynamic'
  },
  {
    key: 'senior_admission',
    name: '高中招生',
    aliases: ['中考', '高中报名', '指标生', '统招生', '自主测试', '推荐生', '国际部招生'],
    path: '/col/col193/index.html',
    kind: 'dynamic'
  },
  {
    key: 'feeder_bases',
    name: '生源基地',
    aliases: ['生源', '基地校'],
    path: '/col/col13172/index.html',
    kind: 'dynamic'
  }
];

export interface JnflsPageRecord {
  url: string;
  col_key: string;
  col_name: string;
  page_type: 'overview' | 'article';
  title: string;
  pub_date: string;
  summary: string;
  content: string;
  images_json: string;
  updated_at: number;
}

let tableInitialized = false;
let activeWarmPromise: Promise<void> | null = null;
let lastFullWarmAt = 0;

function ensureJnflsTable(): void {
  if (tableInitialized) return;
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS jnfls_pages (
      url TEXT PRIMARY KEY,
      col_key TEXT NOT NULL,
      col_name TEXT NOT NULL,
      page_type TEXT NOT NULL DEFAULT 'article',
      title TEXT NOT NULL,
      pub_date TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      images_json TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_jnfls_pages_col ON jnfls_pages(col_key, pub_date DESC);
    CREATE INDEX IF NOT EXISTS idx_jnfls_pages_updated ON jnfls_pages(updated_at DESC);
  `);
  tableInitialized = true;
}

export function normalizeJnflsUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return JNFLS_BASE_URL + '/';
  if (/[\x00-\x1f\x7f]/.test(trimmed) || trimmed.includes('\\')) {
    throw makeSsrfBlockedError('URL 包含非法控制字符或反斜杠');
  }

  const hasExplicitScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
  const isProtoRelative = trimmed.startsWith('//');

  if (hasExplicitScheme || isProtoRelative) {
    let u: URL;
    try {
      u = new URL(isProtoRelative ? `https:${trimmed}` : trimmed);
    } catch {
      throw makeSsrfBlockedError(`非法 URL 格式: ${trimmed.slice(0, 120)}`);
    }

    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw makeSsrfBlockedError(`禁止使用非 HTTP(S) 协议: ${u.protocol}`);
    }
    if (u.username || u.password) {
      throw makeSsrfBlockedError('禁止 URL 中包含凭据信息');
    }
    const allowedPort =
      u.port === '' ||
      (u.protocol === 'http:' && u.port === '80') ||
      (u.protocol === 'https:' && u.port === '443');
    if (!allowedPort) {
      throw makeSsrfBlockedError(`禁止访问非标准端口: ${u.port}`);
    }

    const host = u.hostname.toLowerCase().replace(/\.+$/, '');
    if (!isAllowedJnflsHostname(host)) {
      throw makeSsrfBlockedError(`目标域名不在校园网允许白名单内: ${host}`);
    }

    if (host === 'school.example.edu' || host === 'example.edu') {
      return `${JNFLS_BASE_URL}${u.pathname}${u.search}`;
    }
    if (host.endsWith('.example.edu')) {
      return `https://${host}${u.pathname}${u.search}`;
    }
    return `${u.protocol}//${host}${u.pathname}${u.search}`;
  }

  let resolved: URL;
  try {
    resolved = new URL(trimmed.startsWith('/') ? trimmed : `/${trimmed}`, JNFLS_BASE_URL);
  } catch {
    throw makeSsrfBlockedError(`非法相对路径: ${trimmed.slice(0, 120)}`);
  }
  if (
    resolved.username ||
    resolved.password ||
    !isAllowedJnflsHostname(resolved.hostname.toLowerCase())
  ) {
    throw makeSsrfBlockedError('相对路径解析结果越界');
  }
  return `${JNFLS_BASE_URL}${resolved.pathname}${resolved.search}`;
}

function tryNormalizeJnflsUrl(rawUrl: string): string | null {
  try {
    return normalizeJnflsUrl(rawUrl);
  } catch {
    return null;
  }
}

export interface FetchJnflsBufferOptions {
  lookupFn?: DnsLookupFn;
  maxBytes?: number;
  requestGet?: (
    url: string,
    opts: https.RequestOptions,
    cb: (res: http.IncomingMessage) => void
  ) => http.ClientRequest;
}

export async function fetchJnflsBuffer(
  urlOrPath: string,
  timeoutMs = 15000,
  redirectDepth = 0,
  options: FetchJnflsBufferOptions = {}
): Promise<Buffer> {
  if (redirectDepth > 5) {
    throw makeSsrfBlockedError('Too many redirects on school.example.edu');
  }
  const fullUrl = normalizeJnflsUrl(urlOrPath);
  const parsed = new URL(fullUrl);
  const safeTarget = await resolveSafeTargetHost(parsed.hostname, options.lookupFn);
  const maxBytes =
    typeof options.maxBytes === 'number' &&
    Number.isFinite(options.maxBytes) &&
    options.maxBytes > 0
      ? Math.min(options.maxBytes, MAX_CRAWL_RESPONSE_BYTES)
      : MAX_CRAWL_RESPONSE_BYTES;

  const pinnedLookup = (
    _hostname: string,
    opts:
      | dns.LookupOneOptions
      | dns.LookupAllOptions
      | ((
          err: NodeJS.ErrnoException | null,
          address: string | dns.LookupAddress[],
          family?: number
        ) => void),
    cb?: (
      err: NodeJS.ErrnoException | null,
      address: string | dns.LookupAddress[],
      family?: number
    ) => void
  ): void => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (!callback) return;
    const wantAll = typeof opts === 'object' && opts !== null && Boolean(opts.all);
    if (wantAll) {
      callback(null, [{ address: safeTarget.address, family: safeTarget.family }]);
    } else {
      callback(null, safeTarget.address, safeTarget.family);
    }
  };

  return new Promise((resolve, reject) => {
    const isHttps = parsed.protocol === 'https:';
    const modGet = options.requestGet || (isHttps ? https.get : http.get);
    let settled = false;
    let req: http.ClientRequest;

    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      reject(err);
    };

    const succeed = (buf: Buffer): void => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      resolve(buf);
    };

    const totalTimer = setTimeout(() => {
      const err = new Error(`Wall-clock timeout after ${timeoutMs}ms fetching ${fullUrl}`);
      try {
        req?.destroy(err);
      } catch {
        // ignore
      }
      fail(err);
    }, Math.max(timeoutMs, 500));

    const reqOpts: https.RequestOptions = {
      agent: false,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      lookup: pinnedLookup as unknown as https.RequestOptions['lookup'],
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/json,application/xhtml+xml,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Connection: 'close'
      },
      ...(isHttps ? { rejectUnauthorized: true, servername: parsed.hostname } : {})
    };

    req = modGet(fullUrl, reqOpts, (res) => {
      const status = res.statusCode || 0;
      const isRedirect =
        status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
      if (isRedirect && typeof res.headers.location === 'string' && res.headers.location.trim()) {
        res.resume();
        if (settled) return;
        settled = true;
        clearTimeout(totalTimer);
        let nextTarget: string;
        try {
          nextTarget = new URL(res.headers.location.trim(), fullUrl).toString();
        } catch (urlErr) {
          reject(makeSsrfBlockedError(`非法重定向 Location: ${String(urlErr)}`));
          return;
        }
        fetchJnflsBuffer(nextTarget, timeoutMs, redirectDepth + 1, options).then(resolve, reject);
        return;
      }

      if (status !== 200) {
        res.resume();
        fail(new Error(`HTTP ${status} fetching ${fullUrl}`));
        return;
      }

      const contentLen = Number(res.headers['content-length'] || 0);
      if (Number.isFinite(contentLen) && contentLen > maxBytes) {
        const sizeErr = new Error(`Response Content-Length (${contentLen}) exceeds limit (${maxBytes})`);
        res.destroy(sizeErr);
        req.destroy(sizeErr);
        fail(sizeErr);
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      res.on('data', (c: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
        totalBytes += buf.length;
        if (totalBytes > maxBytes) {
          const sizeErr = new Error(`Response body exceeded maxBytes (${maxBytes})`);
          res.destroy(sizeErr);
          req.destroy(sizeErr);
          fail(sizeErr);
          return;
        }
        chunks.push(buf);
      });
      res.on('end', () => succeed(Buffer.concat(chunks)));
      res.on('error', fail);
    });

    req.setTimeout(timeoutMs, () => {
      const err = new Error(`Timeout after ${timeoutMs}ms fetching ${fullUrl}`);
      req.destroy(err);
      fail(err);
    });
    req.on('error', fail);
  });
}

export async function fetchJnflsHtmlFollowJsRedirect(
  urlOrPath: string,
  timeoutMs = 15000,
  options: FetchJnflsBufferOptions = {}
): Promise<{ finalUrl: string; html: string }> {
  let currentUrl = normalizeJnflsUrl(urlOrPath);
  for (let hop = 0; hop < 3; hop++) {
    const buf = await fetchJnflsBuffer(currentUrl, timeoutMs, 0, options);
    const html = buf.toString('utf8');
    if (html.length < 3600) {
      const jsMatch =
        html.match(/(?:window\.)?location\.(?:href|replace)\s*(?:=|\()\s*["']([^"']+)["']/i) ||
        html.match(/http-equiv=["']refresh["'][^>]*content=["'][^"']*url=([^"'>\s]+)/i);
      if (jsMatch && jsMatch[1]) {
        let resolvedNext: string;
        try {
          resolvedNext = new URL(jsMatch[1].trim(), currentUrl).toString();
        } catch {
          throw makeSsrfBlockedError('HTML/JS 重定向目标 URL 无效');
        }
        const safeNext = normalizeJnflsUrl(resolvedNext);
        if (hop >= 2) {
          throw makeSsrfBlockedError('Too many HTML/JS redirects on school.example.edu');
        }
        currentUrl = safeNext;
        continue;
      }
    }
    return { finalUrl: currentUrl, html };
  }
  throw makeSsrfBlockedError('Too many HTML/JS redirects on school.example.edu');
}

function decodeHtmlEntities(raw: string): string {
  return String(raw || '')
    .replace(/&quot;/gi, '“')
    .replace(/&ldquo;|&#8220;/gi, '“')
    .replace(/&rdquo;|&#8221;/gi, '”')
    .replace(/&lsquo;|&#8216;/gi, '‘')
    .replace(/&rsquo;|&#8217;/gi, '’')
    .replace(/&mdash;|&#8212;/gi, '——')
    .replace(/&ndash;|&#8211;/gi, '—')
    .replace(/&middot;|&#183;/gi, '·')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 31 ? String.fromCodePoint(n) : '';
    });
}

function extractCleanBlocksFromHtml(html: string): string[] {
  const withoutNoise = String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');

  const withBreaks = withoutNoise.replace(
    /<\/?(?:p|div|li|tr|h1|h2|h3|h4|h5|h6|br|section|article|td|th)[^>]*>/gi,
    '\n'
  );
  const rawLines = decodeHtmlEntities(withBreaks.replace(/<[^>]+>/g, ' '))
    .split(/\r?\n+/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);

  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const line of rawLines) {
    if (line.length < 2) continue;
    if (
      /^(?:查看详情|查看更多|向下滚动探索更多|返回顶部|上一篇|下一篇|关闭窗口|打印本页)$/.test(
        line
      )
    ) {
      continue;
    }
    if (/鲁ICP备|鲁公网安备|版权所有.*示例校园|网站标识码/.test(line)) {
      continue;
    }
    if (seen.has(line) && line.length < 30) continue;
    seen.add(line);
    cleaned.push(line);
  }
  return cleaned;
}

const DECORATIVE_IMG_BLACKLIST = [
  'icon',
  'logo',
  '2506161542',
  '2506171401',
  '2506181026',
  '2506290011',
  'example_col_notice_0000000000001',
  'example_col_news_000000000000002',
  'example_col_campus_0000000000003'
];

function extractContentImageUrls(html: string): string[] {
  // 若存在文章正文容器 newsp_editor_top，优先提取正文内的高清原图链接与 img
  const editorMatch = String(html || '').match(
    /<div[^>]*class=["'][^"']*newsp_editor_top[^"']*["'][^>]*>([\s\S]*?)<div[^>]*class=["'][^"']*newsp_editor_btm/i
  );
  const scopeHtml = editorMatch ? editorMatch[1] : String(html || '');

  const rawCandidates: string[] = [];
  for (const hm of scopeHtml.matchAll(
    /<a[^>]+href=["']([^"']+\.(?:jpg|jpeg|png|webp)(?:\?[^"']*)?)["']/gi
  )) {
    if (hm[1]) rawCandidates.push(hm[1]);
  }
  for (const m of scopeHtml.matchAll(
    /<img[^>]+src=["']([^"']+\.(?:jpg|jpeg|png|webp)(?:\?[^"']*)?)["']/gi
  )) {
    if (m[1]) rawCandidates.push(m[1]);
  }

  const urls: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawCandidates) {
    const lower = raw.toLowerCase();
    if (DECORATIVE_IMG_BLACKLIST.some((bad) => lower.includes(bad))) continue;
    const full = tryNormalizeJnflsUrl(raw);
    if (!full || seen.has(full)) continue;
    seen.add(full);
    urls.push(full);
  }
  return urls.slice(0, 8);
}

interface DiscoveredArticleStub {
  url: string;
  titleHint: string;
  dateHint: string;
  summaryHint: string;
  coverImg?: string;
}

function extractArticleStubsFromHtml(html: string): DiscoveredArticleStub[] {
  const stubs: DiscoveredArticleStub[] = [];
  const seen = new Set<string>();

  // 1. 先解析 <li> 或 <a> 块级卡片，提取带日期与摘要的新闻项
  const liBlocks = [...String(html || '').matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)];
  for (const lm of liBlocks) {
    const block = lm[1];
    const hrefMatch = block.match(/href=["']([^"']*\/art\/(?:\d+\/)+art_[^"' >]+\.html)["']/i);
    if (!hrefMatch) continue;
    const fullUrl = tryNormalizeJnflsUrl(hrefMatch[1]);
    if (!fullUrl || seen.has(fullUrl)) continue;
    seen.add(fullUrl);

    const titleAttr = block.match(/title=["']([^"']{3,})["']/i);
    const blockLines = extractCleanBlocksFromHtml(block);
    const dateMatch = block.match(/20\d{2}[-./]\d{1,2}[-./]\d{1,2}/);
    const imgMatch = block.match(/<img[^>]+src=["']([^"']+)["']/i);

    const titleHint = titleAttr
      ? decodeHtmlEntities(titleAttr[1]).trim()
      : blockLines.find((l) => l.length >= 5 && !/^20\d{2}[-./]/.test(l)) || '';
    const summaryHint = blockLines
      .filter((l) => l !== titleHint && !/^20\d{2}[-./]\d{1,2}/.test(l))
      .join(' ')
      .slice(0, 260);

    stubs.push({
      url: fullUrl,
      titleHint,
      dateHint: dateMatch ? dateMatch[0].replace(/[./]/g, '-') : '',
      summaryHint,
      coverImg: imgMatch ? tryNormalizeJnflsUrl(imgMatch[1]) ?? undefined : undefined
    });
  }

  // 2. 补充提取散落在正文中（如首页校园公告、食谱、招生简章横幅）的直接 <a href=".../art/..."> 链接
  const anchorMatches = [
    ...String(html || '').matchAll(
      /<a[^>]+href=["']([^"']*\/art\/(?:\d+\/)+art_[^"' >]+\.html)["'][^>]*>([\s\S]*?)<\/a>/gi
    )
  ];
  for (const am of anchorMatches) {
    const fullUrl = tryNormalizeJnflsUrl(am[1]);
    if (!fullUrl || seen.has(fullUrl)) continue;
    seen.add(fullUrl);
    const anchorText = extractCleanBlocksFromHtml(am[2]).join(' ').trim();
    stubs.push({
      url: fullUrl,
      titleHint: anchorText !== '查看详情' ? anchorText : '',
      dateHint: '',
      summaryHint: ''
    });
  }

  return stubs;
}

function savePageRecord(record: JnflsPageRecord): void {
  ensureJnflsTable();
  const db = getDb();
  db.prepare(
    `
    INSERT INTO jnfls_pages (
      url, col_key, col_name, page_type, title, pub_date, summary, content, images_json, updated_at
    ) VALUES (
      @url, @col_key, @col_name, @page_type, @title, @pub_date, @summary, @content, @images_json, @updated_at
    )
    ON CONFLICT(url) DO UPDATE SET
      col_key = excluded.col_key,
      col_name = excluded.col_name,
      page_type = excluded.page_type,
      title = excluded.title,
      pub_date = CASE WHEN excluded.pub_date != '' THEN excluded.pub_date ELSE jnfls_pages.pub_date END,
      summary = CASE WHEN excluded.summary != '' THEN excluded.summary ELSE jnfls_pages.summary END,
      content = CASE WHEN LENGTH(excluded.content) >= LENGTH(jnfls_pages.content) OR excluded.content != '' THEN excluded.content ELSE jnfls_pages.content END,
      images_json = CASE WHEN excluded.images_json != '[]' THEN excluded.images_json ELSE jnfls_pages.images_json END,
      updated_at = excluded.updated_at
  `
  ).run(record);
}

export function resolveJnflsColumn(nameOrKey?: string | null): JnflsColumnDef | null {
  if (!nameOrKey) return null;
  const q = String(nameOrKey).trim().toLowerCase();
  if (!q || q === 'all' || q === '全部') return null;

  for (const col of JNFLS_COLUMNS) {
    if (col.key.toLowerCase() === q || col.name.toLowerCase() === q) return col;
    if (q.includes(col.path.toLowerCase())) return col;
  }
  for (const col of JNFLS_COLUMNS) {
    if (col.name.toLowerCase().includes(q) || q.includes(col.name.toLowerCase())) return col;
    if (col.aliases.some((al) => q.includes(al.toLowerCase()) || al.toLowerCase().includes(q))) {
      return col;
    }
  }
  return null;
}

function guessColumnsForSearchQuery(query: string): JnflsColumnDef[] {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [JNFLS_COLUMNS[0], JNFLS_COLUMNS.find((c) => c.key === 'news')!];

  const matched: JnflsColumnDef[] = [];
  for (const col of JNFLS_COLUMNS) {
    if (
      q.includes(col.name.toLowerCase()) ||
      col.aliases.some((al) => q.includes(al.toLowerCase()))
    ) {
      matched.push(col);
    }
  }
  return matched;
}

/**
 * 读取并解析单篇校园官网文章或详情页（优先使用新鲜缓存，支持实时抓取）
 */
export async function readJnflsArticlePage(
  urlOrPath: string,
  options: {
    colKey?: string;
    colName?: string;
    dateHint?: string;
    forceRefresh?: boolean;
  } = {}
): Promise<JnflsPageRecord | null> {
  ensureJnflsTable();
  const fullUrl = normalizeJnflsUrl(urlOrPath);
  const db = getDb();

  if (!options.forceRefresh) {
    const cached = db
      .prepare('SELECT * FROM jnfls_pages WHERE url = ? LIMIT 1')
      .get(fullUrl) as JnflsPageRecord | undefined;
    if (
      cached &&
      cached.content &&
      (cached.content.length > 80 || cached.content.includes('以高清图表/食谱图片呈现'))
    ) {
      return cached;
    }
  }

  try {
    const { finalUrl, html } = await fetchJnflsHtmlFollowJsRedirect(fullUrl, 14000);
    const metaTitle =
      html.match(/<meta\s+name=["']ArticleTitle["']\s+content=["']([^"']*)["']/i)?.[1] ||
      html.match(/<meta\s+name=["']ColumnName["']\s+content=["']([^"']*)["']/i)?.[1] ||
      html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ||
      '';
    const metaColName =
      html.match(/<meta\s+name=["']ColumnName["']\s+content=["']([^"']*)["']/i)?.[1] || '';
    const metaPubDate =
      html.match(/<meta\s+name=["']PubDate["']\s+content=["']([^"']*)["']/i)?.[1] || '';

    const cleanTitle = decodeHtmlEntities(metaTitle)
      .replace(/\s*[-_|]\s*示例校园.*$/i, '')
      .replace(/\|\|/g, ' · ')
      .trim();

    const pubDate =
      options.dateHint ||
      (metaPubDate ? metaPubDate.trim().slice(0, 10) : '') ||
      html.match(/20\d{2}-\d{2}-\d{2}/)?.[0] ||
      '';

    const images = extractContentImageUrls(html);
    const isArticle = /\/art\/\d+\//.test(finalUrl);

    // 若为具体文章详情页，优先提取 newsp_editor_top 正文区域，避免混入顶部导航栏词条
    const editorBodyMatch = isArticle
      ? html.match(
          /<div[^>]*class=["'][^"']*newsp_editor_top[^"']*["'][^>]*>([\s\S]*?)<div[^>]*class=["'][^"']*newsp_editor_btm/i
        )
      : null;

    let allBlocks: string[] = [];
    if (editorBodyMatch) {
      allBlocks = extractCleanBlocksFromHtml(editorBodyMatch[1]);
    } else {
      const pBlocks = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
        .map((m) => extractCleanBlocksFromHtml(m[1]).join(' '))
        .map((s) => s.trim())
        .filter(
          (s) =>
            s.length >= 4 &&
            !/示例校园新版网站|鲁ICP备|版权所有|扫一扫关注/.test(s)
        );
      allBlocks =
        pBlocks.join('\n').length >= 120 ? pBlocks : extractCleanBlocksFromHtml(html);
    }

    let content = allBlocks.join('\n').slice(0, 8000).trim();
    if (isArticle && content.length < 60 && images.length > 0) {
      content = `${cleanTitle || '官网通知'}${
        pubDate ? `（发布日期：${pubDate}）` : ''
      }。本篇官网文章主体以高清图表/食谱图片呈现（共 ${images.length} 张配图）。`;
    }

    const summary =
      allBlocks
        .filter((b) => b.length >= 12)
        .slice(0, 3)
        .join(' ')
        .slice(0, 280) || content.slice(0, 240);

    const resolvedCol = resolveJnflsColumn(options.colKey || metaColName);

    const record: JnflsPageRecord = {
      url: finalUrl,
      col_key: options.colKey || resolvedCol?.key || (isArticle ? 'news' : 'overview'),
      col_name:
        options.colName ||
        decodeHtmlEntities(metaColName).trim() ||
        resolvedCol?.name ||
        '示例校园官网',
      page_type: isArticle ? 'article' : 'overview',
      title: cleanTitle || options.colName || '示例校园官网页面',
      pub_date: pubDate,
      summary: summary || content.slice(0, 240),
      content,
      images_json: JSON.stringify(images),
      updated_at: Date.now()
    };

    if (record.content.length > 0 || record.title.length > 0) {
      savePageRecord(record);
    }
    return record;
  } catch (err) {
    if ((err as { code?: string })?.code === 'ERR_SSRF_BLOCKED') {
      throw err;
    }
    console.warn('[JNFLS Crawler] Failed reading page:', fullUrl, (err as any)?.message);
    return null;
  }
}

/**
 * 爬取指定校园官网栏目（同时支持静态总览栏目与 JPAAS queryData 动态分页文章列表）
 */
export async function crawlJnflsColumn(
  colDef: JnflsColumnDef,
  options: { maxPages?: number; maxArticleDetails?: number; searchTitle?: string } = {}
): Promise<JnflsPageRecord[]> {
  ensureJnflsTable();
  const maxPages = Math.min(Math.max(options.maxPages ?? 1, 1), 4);
  const maxArticleDetails = Math.min(Math.max(options.maxArticleDetails ?? 8, 2), 20);
  const searchTitle = String(options.searchTitle || '').trim();
  const results: JnflsPageRecord[] = [];

  try {
    const { finalUrl, html } = await fetchJnflsHtmlFollowJsRedirect(colDef.path, 15000);
    // 注意：JPAAS 页面中 queryData 外层常为双引号、内层为单引号（如 queryData="{'parseType':'bulidstatic',...}"），必须按同种外引号配对匹配！
    const qMatches = [...html.matchAll(/queryData=(?:"([^"]+)"|'([^']+)')/gi)];

    // 1. 静态或混合栏目（如首页、学校概况、管理团队、课程架构、教师成长、国际交流、友好学校）：保存整页结构化正文
    if (
      !searchTitle &&
      (colDef.kind === 'static' || colDef.kind === 'mixed' || qMatches.length === 0)
    ) {
      const blocks = extractCleanBlocksFromHtml(html);
      const bodyText = blocks.join('\n').slice(0, 9000).trim();
      const imgs = extractContentImageUrls(html);
      if (bodyText.length > 20) {
        const overviewRecord: JnflsPageRecord = {
          url: finalUrl,
          col_key: colDef.key,
          col_name: colDef.name,
          page_type: 'overview',
          title: `示例校园 · ${colDef.name}`,
          pub_date: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10),
          summary: blocks.slice(0, 5).join(' ').slice(0, 280),
          content: bodyText,
          images_json: JSON.stringify(imgs),
          updated_at: Date.now()
        };
        savePageRecord(overviewRecord);
        results.push(overviewRecord);
      }
    }

    // 2. 收集静态 HTML 内嵌的文章链接 + JPAAS queryData 动态接口分页/检索文章链接
    const allStubs: DiscoveredArticleStub[] = searchTitle ? [] : [...extractArticleStubsFromHtml(html)];
    const seenUrls = new Set(allStubs.map((s) => s.url));

    for (const qm of qMatches) {
      let qObj: Record<string, string> | null = null;
      try {
        const rawAttr = qm[1] || qm[2] || '';
        qObj = JSON.parse(decodeHtmlEntities(rawAttr).replace(/“|”/g, '"').replace(/'/g, '"'));
      } catch {
        qObj = null;
      }
      if (!qObj || qObj.parseType === 'bulid') continue;

      for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
        try {
          const cleanQObj = { ...qObj };
          let params: string;
          if (pageNo === 1 && !searchTitle) {
            params = new URLSearchParams(cleanQObj).toString();
          } else {
            delete cleanQObj.editType;
            const paramJsonObj: Record<string, any> = {
              pageNo,
              pageSize: '10'
            };
            if (searchTitle) {
              paramJsonObj.search = JSON.stringify({
                title: searchTitle,
                deploytime: ''
              });
            }
            params = new URLSearchParams({
              ...cleanQObj,
              paramJson: JSON.stringify(paramJsonObj)
            }).toString();
          }
          const unitRaw = (
            await fetchJnflsBuffer(
              `/api-gateway/jpaas-publish-server/front/page/build/unit?${params}`,
              14000
            )
          ).toString('utf8');
          const unitJson = JSON.parse(unitRaw);
          const unitHtml = String(unitJson?.data?.html || '');
          if (!unitHtml) continue;
          for (const stub of extractArticleStubsFromHtml(unitHtml)) {
            if (!seenUrls.has(stub.url)) {
              seenUrls.add(stub.url);
              allStubs.push(stub);
            }
          }
        } catch (unitErr) {
          console.warn(
            `[JNFLS Crawler] Unit fetch warning (${colDef.name} p${pageNo}):`,
            (unitErr as any)?.message
          );
        }
      }
    }

    // 先把列表页已经发现的所有文章标题与摘要写入索引（秒级覆盖几十篇标题）
    const db = getDb();
    for (const stub of allStubs) {
      if (!stub.titleHint) continue;
      const existing = db
        .prepare('SELECT content FROM jnfls_pages WHERE url = ? LIMIT 1')
        .get(stub.url) as { content: string } | undefined;
      if (!existing) {
        savePageRecord({
          url: stub.url,
          col_key: colDef.key,
          col_name: colDef.name,
          page_type: 'article',
          title: stub.titleHint,
          pub_date: stub.dateHint || '',
          summary: stub.summaryHint || stub.titleHint,
          content: stub.summaryHint ? `${stub.titleHint}\n${stub.summaryHint}` : stub.titleHint,
          images_json: stub.coverImg ? JSON.stringify([stub.coverImg]) : '[]',
          updated_at: Date.now()
        });
      }
    }

    // 并发拉取前 N 篇文章完整正文与高清配图
    const detailTargets = allStubs.slice(0, maxArticleDetails);
    const batchSize = 4;
    for (let i = 0; i < detailTargets.length; i += batchSize) {
      const slice = detailTargets.slice(i, i + batchSize);
      const fetched = await Promise.all(
        slice.map((stub) =>
          readJnflsArticlePage(stub.url, {
            colKey: colDef.key,
            colName: colDef.name,
            dateHint: stub.dateHint
          })
        )
      );
      for (const rec of fetched) {
        if (rec) results.push(rec);
      }
    }
  } catch (err) {
    console.warn(`[JNFLS Crawler] Column crawl failed (${colDef.name}):`, (err as any)?.message);
  }

  return results;
}

/**
 * 全站索引预热：自动爬取校园官网所有静态总览栏目与核心动态栏目，存入 SQLite 持久化知识库
 */
export async function ensureJnflsSiteIndexWarm(options: {
  quickOnly?: boolean;
} = {}): Promise<void> {
  ensureJnflsTable();
  const db = getDb();
  const countRow = db.prepare('SELECT COUNT(*) as c FROM jnfls_pages').get() as { c: number };
  const now = Date.now();

  if (countRow.c >= 90 && now - lastFullWarmAt < 2 * 3600 * 1000) {
    return;
  }

  if (activeWarmPromise) {
    if (countRow.c === 0) {
      await activeWarmPromise;
    }
    return;
  }

  activeWarmPromise = (async () => {
    try {
      const priorityKeys = options.quickOnly
        ? ['home', 'overview', 'leadership', 'curriculum', 'news', 'campus_announcements', 'notices', 'junior_admission', 'senior_admission']
        : JNFLS_COLUMNS.map((c) => c.key);

      const colsToCrawl = JNFLS_COLUMNS.filter((c) => priorityKeys.includes(c.key));
      const concurrency = 3;
      for (let i = 0; i < colsToCrawl.length; i += concurrency) {
        const group = colsToCrawl.slice(i, i + concurrency);
        await Promise.all(
          group.map((col) =>
            crawlJnflsColumn(col, {
              maxPages: col.key === 'news' ? 2 : 1,
              maxArticleDetails: col.kind === 'static' ? 3 : 6
            })
          )
        );
      }
      if (!options.quickOnly) {
        lastFullWarmAt = Date.now();
      }
    } catch (e) {
      console.warn('[JNFLS Crawler] Background warm error:', (e as any)?.message);
    } finally {
      activeWarmPromise = null;
    }
  })();

  if (countRow.c < 8) {
    await activeWarmPromise;
  }
}

/**
 * 搜索示例校园官网全站内容（结合本地持久化索引 + 按需实时爬取对应栏目）
 */
export async function searchJnflsWebsite(params: {
  query?: string;
  column?: string;
  limit?: number;
}): Promise<{
  records: JnflsPageRecord[];
  formattedText: string;
  imageDataUrls: Array<{ title: string; dataUrl: string }>;
}> {
  ensureJnflsTable();
  const rawQuery = String(params.query || '').trim();
  const explicitCol = resolveJnflsColumn(params.column);
  const limit = Math.min(Math.max(Number(params.limit) || 6, 1), 12);

  const db = getDb();
  const totalCached = (db.prepare('SELECT COUNT(*) as c FROM jnfls_pages').get() as { c: number })
    .c;

  // 若知识库冷启动，先快速索引核心栏目；后台继续全量爬取剩余全部栏目
  if (totalCached < 10) {
    await ensureJnflsSiteIndexWarm({ quickOnly: true });
    void ensureJnflsSiteIndexWarm({ quickOnly: false });
  } else {
    void ensureJnflsSiteIndexWarm({ quickOnly: false });
  }

  // 若指定了特定栏目或查询词命中特定栏目（且该栏目文章数不足 3 篇或最近 45 分钟未更新），实时爬取最新数据
  const targetCols = explicitCol ? [explicitCol] : guessColumnsForSearchQuery(rawQuery);
  for (const col of targetCols.slice(0, 2)) {
    const latestRow = db
      .prepare(
        'SELECT MAX(updated_at) as lastTs, COUNT(*) as cnt FROM jnfls_pages WHERE col_key = ?'
      )
      .get(col.key) as { lastTs: number | null; cnt: number };
    const minExpected = col.kind === 'dynamic' ? 3 : 1;
    if (
      (latestRow?.cnt || 0) < minExpected ||
      !latestRow.lastTs ||
      Date.now() - latestRow.lastTs > 45 * 60 * 1000
    ) {
      await crawlJnflsColumn(col, { maxPages: 1, maxArticleDetails: 6 });
    }
  }

  const tokens = rawQuery
    .replace(/示例校园|示例校园|校园|学校官网|官网/g, ' ')
    .split(/[\s,，。！？、/\\|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 1)
    .slice(0, 6);

  const candidateRows = db
    .prepare(
      `
      SELECT * FROM jnfls_pages
      ${explicitCol ? 'WHERE col_key = @colKey' : ''}
      ORDER BY pub_date DESC, updated_at DESC
      LIMIT 350
    `
    )
    .all({ colKey: explicitCol?.key }) as JnflsPageRecord[];

  type ScoredPage = { rec: JnflsPageRecord; score: number };
  const scored: ScoredPage[] = [];

  for (const rec of candidateRows) {
    const titleLow = rec.title.toLowerCase();
    const colLow = rec.col_name.toLowerCase();
    const bodyLow = `${rec.summary}\n${rec.content}`.toLowerCase();

    let score = 0;
    if (tokens.length === 0) {
      score = rec.page_type === 'overview' ? 25 : 20;
    } else {
      for (const tk of tokens) {
        const low = tk.toLowerCase();
        if (titleLow.includes(low)) score += 38;
        if (colLow.includes(low)) score += 26;
        if (bodyLow.includes(low)) {
          score += 18;
          // 统计出现频次加分
          const occurrences = bodyLow.split(low).length - 1;
          score += Math.min(occurrences * 3, 15);
        }
      }
      // 若整串原词直接命中
      if (rawQuery.length >= 2) {
        const rq = rawQuery.toLowerCase();
        if (titleLow.includes(rq)) score += 45;
        else if (bodyLow.includes(rq)) score += 25;
      }
    }

    if (targetCols.some((c) => c.key === rec.col_key)) {
      score += 14;
    }
    if (rec.pub_date && /^202[5-9]/.test(rec.pub_date)) {
      score += 5;
    }

    if (tokens.length === 0 || score > 0) {
      scored.push({ rec, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || b.rec.pub_date.localeCompare(a.rec.pub_date));
  let picked = scored.slice(0, limit).map((s) => s.rec);

  // 若无直接关键词命中，兜底返回官网概况 + 最新新闻，确保 AI 拥有真实背景
  if (picked.length === 0 && candidateRows.length > 0) {
    picked = candidateRows.slice(0, Math.min(4, limit));
  }

  const lines: string[] = [
    `【示例校园官网 (${JNFLS_BASE_URL}) 实时爬取检索结果 · 共命中 ${picked.length} 条】`,
    `支持栏目概览：官网首页、学校概况、管理团队、课程架构、办学成就、学校新闻、通知公告、校园公告与食谱、优秀教师、教师成长、优秀学子、精彩活动、校友风采、国际交流、友好学校、初中招生、高中招生、生源基地、党建工作、多彩校园`
  ];

  for (const item of picked) {
    const snippetMax = item.page_type === 'overview' ? 1100 : 520;
    const excerpt = (item.content || item.summary || '')
      .replace(/\s*\n+\s*/g, ' / ')
      .slice(0, snippetMax);
    lines.push(
      [
        `- 【${item.col_name}】${item.title}${item.pub_date ? ` (${item.pub_date})` : ''}`,
        `  官网链接：${item.url}`,
        `  内容摘录：${excerpt}${
          (item.content || '').length > snippetMax ? '……（如需阅读全文可调用 read_jnfls_page）' : ''
        }`
      ].join('\n')
    );
  }

  const imageDataUrls = await extractChartImagesForRecords(picked.slice(0, 2));

  return {
    records: picked,
    formattedText: lines.join('\n'),
    imageDataUrls
  };
}

async function fetchSingleRemoteImageAsDataUrl(imgs: string[]): Promise<string | null> {
  // 优先取体积适中的清晰图（若有 -800 预览图与超大原图，按顺序尝试 < 5MB 的首张有效图）
  for (const imgUrl of imgs) {
    try {
      const buf = await fetchJnflsBuffer(imgUrl, 9000);
      if (buf.length > 2048 && buf.length < 5 * 1024 * 1024) {
        let mime = 'image/jpeg';
        if (buf[0] === 0x89 && buf[1] === 0x50) mime = 'image/png';
        else if (buf.slice(0, 4).toString('ascii') === 'RIFF') mime = 'image/webp';
        return `data:${mime};base64,${buf.toString('base64')}`;
      }
    } catch {
      // 尝试下一候选图
    }
  }
  return null;
}

async function extractChartImagesForRecords(
  records: JnflsPageRecord[]
): Promise<Array<{ title: string; dataUrl: string }>> {
  const out: Array<{ title: string; dataUrl: string }> = [];
  for (const rec of records) {
    if (out.length >= 2) break;
    if (!rec.content.includes('以高清图表/食谱图片呈现') && !/食谱|课表|日程/.test(rec.title)) {
      continue;
    }
    let imgs: string[] = [];
    try {
      imgs = JSON.parse(rec.images_json || '[]');
    } catch {
      imgs = [];
    }
    if (imgs.length === 0) continue;
    const dUrl = await fetchSingleRemoteImageAsDataUrl(imgs);
    if (dUrl) {
      out.push({ title: rec.title, dataUrl: dUrl });
    }
  }
  return out;
}

/**
 * 实时浏览某个指定栏目的最新内容（支持翻页 page=1,2,3...）
 */
export async function browseJnflsColumnRealtime(params: {
  column: string;
  page?: number;
  limit?: number;
}): Promise<{
  formattedText: string;
  imageDataUrls: Array<{ title: string; dataUrl: string }>;
}> {
  const col =
    resolveJnflsColumn(params.column) ||
    JNFLS_COLUMNS.find((c) => c.key === 'news')!;
  const pageNo = Math.min(Math.max(Number(params.page) || 1, 1), 4);
  const limit = Math.min(Math.max(Number(params.limit) || 8, 1), 15);

  await crawlJnflsColumn(col, {
    maxPages: pageNo,
    maxArticleDetails: Math.min(limit, 8)
  });

  const db = getDb();
  const rows = db
    .prepare(
      `
      SELECT * FROM jnfls_pages
      WHERE col_key = ?
      ORDER BY CASE WHEN page_type = 'overview' THEN 0 ELSE 1 END ASC,
               pub_date DESC,
               updated_at DESC
      LIMIT ?
    `
    )
    .all(col.key, limit) as JnflsPageRecord[];

  if (rows.length === 0) {
    return {
      formattedText: `【示例校园官网 · ${col.name}】暂时未抓取到公开条目（栏目地址：${JNFLS_BASE_URL}${col.path}）。`,
      imageDataUrls: []
    };
  }

  const imageDataUrls = await extractChartImagesForRecords(rows.slice(0, 2));

  return {
    formattedText: [
      `【示例校园官网栏目实时爬取：${col.name} (${JNFLS_BASE_URL}${col.path})】`,
      ...rows.map((r) => {
        const maxLen = r.page_type === 'overview' ? 1600 : 420;
        const body = (r.content || r.summary || '').replace(/\s*\n+\s*/g, '\n  ').slice(0, maxLen);
        return [
          `· ${r.title}${r.pub_date ? ` [${r.pub_date}]` : ''}`,
          `  链接：${r.url}`,
          `  内容：${body}${(r.content || '').length > maxLen ? '……' : ''}`
        ].join('\n');
      })
    ].join('\n\n'),
    imageDataUrls
  };
}

/**
 * 读取单篇官网页面完整全文 + 可选下载文章内配图转 Base64 供多模态视觉识别
 */
export async function readJnflsPageWithVision(params: {
  urlOrTitle: string;
  inspectImages?: boolean;
}): Promise<{
  textOutput: string;
  imageDataUrls: string[];
}> {
  ensureJnflsTable();
  const target = String(params.urlOrTitle || '').trim();
  const imageDataUrls: string[] = [];
  if (!target) {
    return { textOutput: '【read_jnfls_page】请提供校园官网链接或文章标题关键词。', imageDataUrls };
  }

  let record: JnflsPageRecord | null = null;
  const looksLikeUrlOrPath =
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target) ||
    target.startsWith('//') ||
    target.startsWith('/');
  if (looksLikeUrlOrPath) {
    record = await readJnflsArticlePage(target, { forceRefresh: false });
  } else {
    const escapedTarget = target.replace(/[\\%_]/g, '\\$&');
    const db = getDb();
    const matched = db
      .prepare(
        "SELECT * FROM jnfls_pages WHERE title LIKE ? ESCAPE '\\' ORDER BY pub_date DESC LIMIT 1"
      )
      .get(`%${escapedTarget}%`) as JnflsPageRecord | undefined;
    if (matched) {
      record = await readJnflsArticlePage(matched.url, {
        colKey: matched.col_key,
        colName: matched.col_name,
        dateHint: matched.pub_date
      });
    }
  }

  if (!record) {
    return {
      textOutput: `【read_jnfls_page】未能读取到「${target}」对应的校园官网页面，请先通过 search_jnfls_website 确认准确链接。`,
      imageDataUrls
    };
  }

  let imgs: string[] = [];
  try {
    imgs = JSON.parse(record.images_json || '[]');
  } catch {
    imgs = [];
  }

  if (params.inspectImages !== false && imgs.length > 0) {
    for (const imgUrl of imgs.slice(0, 2)) {
      try {
        const buf = await fetchJnflsBuffer(imgUrl, 9000);
        if (buf.length > 2048 && buf.length < 6 * 1024 * 1024) {
          let mime = 'image/jpeg';
          if (buf[0] === 0x89 && buf[1] === 0x50) mime = 'image/png';
          else if (buf.slice(0, 4).toString('ascii') === 'RIFF') mime = 'image/webp';
          imageDataUrls.push(`data:${mime};base64,${buf.toString('base64')}`);
        }
      } catch {
        // 忽略单张远端图片加载超时
      }
    }
  }

  const fullText = (record.content || record.summary || '').slice(0, 5000);
  return {
    textOutput: [
      `【示例校园官网全文读取：${record.title}】`,
      `所属栏目：${record.col_name} | 日期：${record.pub_date || '官网常驻'} | 原始网址：${record.url}`,
      `正文全文：\n${fullText}`,
      imgs.length > 0 ? `页面配图：共 ${imgs.length} 张（${imgs.slice(0, 3).join(' , ')}）` : ''
    ]
      .filter(Boolean)
      .join('\n'),
    imageDataUrls
  };
}
