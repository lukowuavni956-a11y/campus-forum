// src/middleware.ts
/**
 * Edge 请求网关与初步认证拦截：
 * - Edge 运行时无法连接 SQLite，仅负责无状态 JWT HMAC-SHA256 验签、alg === 'HS256'、stage !== 'step1' 与 exp 校验。
 * - Node 端查库校验（token_version 吊销与 is_banned 封禁态）由 getAuthenticatedUser / authenticateActiveUser
 *   及各页面 getServerSideProps 负责；后续新增任何 SSR 页面必须调用 getAuthenticatedUser，禁止未经查库校验向 props 注入敏感数据。
 */
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

// 已知历史弱默认密钥摘要（SHA-256 hex），禁止在源码中出现明文默认密钥
const KNOWN_WEAK_JWT_SECRET_HASHES = new Set<string>([
  '4315a66b4ad3d0a5d26a636ca6d094522e8b4bef9ebf92482a60c3c067c1f0f7',
  '79a37d44d8a763df484868652af1cbed51820409d3384d44e8c7b7b95c0dd5a5',
  'ec485373b8e90b8e64163375339293c5c7ec4a2a9904046a0f9e0a32e7e0d5bc',
  '23f4d99f562bdf88d62b016cf99f0e32cc510c6f2cb567c3ff9db5639b2ee810',
  '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
  'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f'
]);

function getStudyGatewayKeys(): string[] {
  // 保持静态成员访问 process.env.*，以便 Next.js 12.3.0 MiddlewarePlugin 静态采集环境变量
  const rawGroups = [
    (process.env.STUDY_GATEWAY_KEYS || '').trim(),
    (process.env.INTERNAL_GATEWAY_KEYS || '').trim(),
    (process.env.JW_GATEWAY_API_KEY || '').trim()
  ];
  const keys = new Set<string>();
  for (const group of rawGroups) {
    if (!group) continue;
    for (const item of group.split(',')) {
      const clean = item.trim();
      if (clean) keys.add(clean);
    }
  }
  return Array.from(keys);
}

function constantTimeEqualEdge(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function isStudyGatewayRoute(pathname: string): boolean {
  return (
    pathname === '/api/study/v1/chat/completions' ||
    pathname === '/api/study/v1/models' ||
    pathname === '/api/study/quota'
  );
}

function isValidEdgeStudyGatewayKey(candidate: string | null): boolean {
  if (!candidate) return false;
  const keys = getStudyGatewayKeys();
  if (keys.length === 0) return false;
  let matched = false;
  for (const key of keys) {
    if (constantTimeEqualEdge(candidate, key)) {
      matched = true;
    }
  }
  return matched;
}

function isValidEdgeStreakInternalSecret(candidate: string | null): boolean {
  if (!candidate) return false;
  // 保持静态成员访问 process.env.STREAK_INTERNAL_SECRET 以便 Next 12 MiddlewarePlugin 静态采集
  const secret = (process.env.STREAK_INTERNAL_SECRET || '').trim();
  if (!secret || secret.length < 16) return false;
  return constantTimeEqualEdge(candidate.trim(), secret);
}

const PUBLIC_EXACT_PATHS = new Set<string>([
  '/',
  '/favicon.ico',
  '/favicon.svg',
  '/brand-logo.png',
  '/logo192.png',
  '/logo512.png',
  '/site.webmanifest',
  '/JW.apk',
  '/JW.apk.idsig',
  '/e2ee-bridge.html',
  '/robots.txt',
  '/sitemap.xml',
  '/c8f4a2e91b7d4063a5f19e82c3b47d10.txt',
  '/api/site-mode',
  '/api/study/auth',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/me',
  '/api/auth/session',
  '/api/auth/verify-nginx',
  '/api/auth/unauthorized',
  '/api/auth/register/challenge',
  '/api/auth/register/step1',
  '/api/auth/register/step2',
  '/api/auth/password-sms/send-code',
  '/api/auth/password-sms/change'
]);

const PUBLIC_PREFIXES = ['/_next/static/', '/_next/image', '/fonts/', '/assets/', '/streak-qr/'];

let cachedHmacKey: Promise<CryptoKey> | null = null;
let cachedSecretValue = '';

function getHmacKey(secret: string): Promise<CryptoKey> {
  if (!cachedHmacKey || cachedSecretValue !== secret) {
    cachedSecretValue = secret;
    const enc = new TextEncoder();
    cachedHmacKey = crypto.subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
  }
  return cachedHmacKey;
}

function base64UrlToUint8Array(b64url: string): Uint8Array | null {
  try {
    let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) {
      b64 += '=';
    }
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function getValidatedEdgeJwtSecret(): Promise<string | null> {
  // 保持静态成员访问 process.env.JWT_SECRET 与 process.env.NODE_ENV，以便 Next.js 12.3.0 MiddlewarePlugin 静态采集环境变量
  const raw = (process.env.JWT_SECRET || '').trim();
  const minLength = process.env.NODE_ENV === 'production' ? 32 : 16;
  if (!raw || raw.length < minLength) {
    return null;
  }
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    if (KNOWN_WEAK_JWT_SECRET_HASHES.has(hex)) {
      return null;
    }
  } catch {
    return null;
  }
  return raw;
}

async function verifyFullSessionJwt(
  token: string | null | undefined,
  jwtSecret: string
): Promise<boolean> {
  if (!token || typeof token !== 'string' || !jwtSecret) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;

  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return false;

  const headerBytes = base64UrlToUint8Array(headerB64);
  const sigBytes = base64UrlToUint8Array(sigB64);
  const payloadBytes = base64UrlToUint8Array(payloadB64);
  if (!headerBytes || !sigBytes || !payloadBytes) return false;

  try {
    const headerJson = new TextDecoder().decode(headerBytes);
    const header = JSON.parse(headerJson) as { alg?: unknown } | null;
    if (!header || typeof header !== 'object' || Array.isArray(header) || header.alg !== 'HS256') {
      return false;
    }

    const key = await getHmacKey(jwtSecret);
    const data = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const validSig = await crypto.subtle.verify('HMAC', key, sigBytes as BufferSource, data);
    if (!validSig) return false;

    const payloadJson = new TextDecoder().decode(payloadBytes);
    const payload = JSON.parse(payloadJson) as {
      uid?: unknown;
      stage?: unknown;
      exp?: unknown;
    } | null;

    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      typeof payload.uid !== 'string' ||
      !payload.uid.trim()
    ) {
      return false;
    }
    if (payload.stage === 'step1') {
      return false;
    }
    if (
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      payload.exp < Math.floor(Date.now() / 1000)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function extractRequestToken(req: NextRequest): string | null {
  const authHeader = req.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  const rawCookie = req.cookies.get('auth_token') as unknown;
  if (typeof rawCookie === 'string' && rawCookie.trim()) {
    return rawCookie.trim();
  }
  if (
    rawCookie &&
    typeof rawCookie === 'object' &&
    typeof (rawCookie as { value?: unknown }).value === 'string'
  ) {
    return ((rawCookie as { value: string }).value || '').trim() || null;
  }

  return null;
}

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT_PATHS.has(pathname)) return true;
  for (const prefix of PUBLIC_PREFIXES) {
    if (pathname.startsWith(prefix)) return true;
  }
  return false;
}

const ALLOWED_PUBLIC_REDIRECT_HOSTS = new Set<string>([
  'campus.example.com',
  'www.campus.example.com',
  'study.campus.example.com',
  'campus.example.com',
  'www.campus.example.com',
  'study.campus.example.com',
  '203.0.113.10'
]);

function normalizeWhitelistedHost(rawCandidate: string | null): string | null {
  if (!rawCandidate) return null;
  const first = rawCandidate.split(',')[0].trim().toLowerCase();
  if (!first || !/^[a-z0-9._-]+(?::\d{1,5})?$/.test(first)) return null;

  const [hostname, port] = first.split(':');
  const isProd = process.env.NODE_ENV === 'production';

  if (ALLOWED_PUBLIC_REDIRECT_HOSTS.has(hostname)) {
    if (!port || port === '443' || port === '80') {
      return hostname;
    }
    return null;
  }

  if (!isProd && (hostname === 'localhost' || hostname === '127.0.0.1')) {
    return port ? `${hostname}:${port}` : hostname;
  }

  return null;
}

function resolvePublicLoginUrl(req: NextRequest): URL {
  const isProd = process.env.NODE_ENV === 'production';
  const trustedHost =
    normalizeWhitelistedHost(req.headers.get('host')) ||
    normalizeWhitelistedHost(req.headers.get('x-forwarded-host'));

  if (trustedHost) {
    const rawProto = (req.headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
    const proto = isProd
      ? 'https'
      : rawProto === 'https' || rawProto === 'http'
      ? rawProto
      : req.nextUrl.protocol === 'http:'
      ? 'http'
      : 'https';
    try {
      return new URL(`${proto}://${trustedHost}/`);
    } catch {
      // 回退至默认公网安全地址
    }
  }

  if (!isProd) {
    const nextHost = normalizeWhitelistedHost(req.nextUrl.host);
    if (nextHost) {
      const loginUrl = req.nextUrl.clone();
      loginUrl.pathname = '/';
      loginUrl.search = '';
      return loginUrl;
    }
  }

  return new URL('https://campus.example.com/');
}

export async function middleware(req: NextRequest): Promise<NextResponse> {
  const { pathname } = req.nextUrl;

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  // Campus Study 内部服务凭网关密钥访问 /api/study/v1/chat/completions、/api/study/v1/models 与 /api/study/quota 时放行交由路由层做来源 + timingSafeEqual + UID 强校验
  if (isStudyGatewayRoute(pathname) && req.method === 'OPTIONS') {
    return NextResponse.next();
  }

  const token = extractRequestToken(req);
  if (token && isStudyGatewayRoute(pathname) && isValidEdgeStudyGatewayKey(token)) {
    return NextResponse.next();
  }

  // 一次性免登录扫码页只读轮询接口：仅允许 GET 且仅返回匿名临时二维码与状态（不涉及任何论坛用户信息）
  if (pathname === '/api/streak/qr-public' && req.method === 'GET') {
    return NextResponse.next();
  }

  // 内部续火花引擎回调 /api/streak/internal-event：凭强随机内部密钥放行至路由层做复验
  if (
    pathname === '/api/streak/internal-event' &&
    isValidEdgeStreakInternalSecret(req.headers.get('x-streak-internal-secret'))
  ) {
    return NextResponse.next();
  }

  const jwtSecret = await getValidatedEdgeJwtSecret();
  if (!jwtSecret) {
    // Next 12.3.0 allowMiddlewareResponseBody 为 false，缺失或弱密钥时必须返回零响应体 503 Fail-Closed
    return new NextResponse(null, { status: 503 });
  }

  const authenticated = await verifyFullSessionJwt(token, jwtSecret);

  if (authenticated) {
    return NextResponse.next();
  }

  // 未登录访问内部数据接口：统一重写至 401 UNAUTHORIZED（Next 12.3 标准零响应体改写）
  if (pathname.startsWith('/api/')) {
    const unauthUrl = req.nextUrl.clone();
    unauthUrl.pathname = '/api/auth/unauthorized';
    unauthUrl.search = '';
    return NextResponse.rewrite(unauthUrl);
  }

  // 未登录访问 /vpn 或任何站内页面：永久强制 307 跳转至真实公网 Origin 的 / 登录界面
  return NextResponse.redirect(resolvePublicLoginUrl(req), 307);
}
