// src/lib/server/regChallenge.ts
/**
 * 自托管密码学防脚本注册挑战（HMAC 签名 + 时间戳 + IP 绑定 + SHA-256 工作量证明 + 最小人类停留时长 + 单次消费防重放）
 * 并内置可选 Cloudflare Turnstile 服务端核验（配置 TURNSTILE_SECRET_KEY 时严格 Fail-Closed，未配置时平滑退化为自托管 PoW）
 * 以及 Step 1 学号预留配额追踪（防止单 IP / 单设备恶意抢占大量未注册学号）。
 */
import crypto from 'crypto';
import { getDb } from './db';
import { getDeviceHmacSecret, isLoopbackIp, normalizeIp, sanitizeHexId } from './ipBan';

export const REG_CHALLENGE_TTL_MS = 10 * 60 * 1000; // 10 分钟有效
export const REG_CHALLENGE_MIN_DWELL_MS = 2000; // 服务端强测最小人类停留时长 2 秒
export const REG_USED_CHALLENGE_RETENTION_MS = 25 * 60 * 1000; // 保留 25 分钟，覆盖 step1Token 15 分钟有效期
export const REG_DEFAULT_POW_DIFFICULTY = 16; // 16 leading zero bits (~65k SHA-256, 真实浏览器 ~100-350ms)
export const REG_MAX_ACTIVE_RESERVATIONS_PER_IP = 3;
export const REG_MAX_ACTIVE_RESERVATIONS_PER_DEVICE = 3;
export const REG_RESERVATION_WINDOW_MS = 15 * 60 * 1000;

export interface RegistrationChallengeIssue {
  challengeToken: string;
  nonce: string;
  difficulty: number;
  issuedAt: number;
  expiresAt: number;
  minDwellMs: number;
  turnstileSiteKey: string | null;
  turnstileRequired: boolean;
}

interface ChallengePayload {
  v: 1;
  n: string;
  iat: number;
  exp: number;
  d: number;
  iph: string;
}

export interface VerifiedChallengeResult {
  ok: true;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  difficulty: number;
  ip: string;
  turnstileVerified: boolean;
}

export interface RejectedChallengeResult {
  ok: false;
  status: number;
  code: string;
  error: string;
  retryAfterMs?: number;
}

let regTablesInitializedForDb: WeakSet<object> | null = null;

function getRegTablesInitSet(): WeakSet<object> {
  if (!regTablesInitializedForDb) {
    regTablesInitializedForDb = new WeakSet<object>();
  }
  return regTablesInitializedForDb;
}

/**
 * 惰性创建挑战单次消费表与 IP/设备预留配额表（不修改 db.ts）
 */
export function ensureRegChallengeTables(): void {
  const db = getDb();
  const initSet = getRegTablesInitSet();
  if (initSet.has(db)) return;

  db.exec(`
    CREATE TABLE IF NOT EXISTS reg_used_challenges (
      nonce TEXT PRIMARY KEY,
      ip TEXT NOT NULL,
      consumed_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reg_used_challenges_expires ON reg_used_challenges(expires_at);

    CREATE TABLE IF NOT EXISTS reg_ip_reservations (
      account TEXT PRIMARY KEY,
      ip TEXT NOT NULL,
      device_id TEXT NOT NULL DEFAULT '',
      hw_fp TEXT NOT NULL DEFAULT '',
      step1_token_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reg_ip_res_ip_exp ON reg_ip_reservations(ip, expires_at);
    CREATE INDEX IF NOT EXISTS idx_reg_ip_res_did_exp ON reg_ip_reservations(device_id, expires_at);
    CREATE INDEX IF NOT EXISTS idx_reg_ip_res_hw_exp ON reg_ip_reservations(hw_fp, expires_at);
    CREATE INDEX IF NOT EXISTS idx_reg_ip_res_expires ON reg_ip_reservations(expires_at);
  `);

  initSet.add(db);
}

function getChallengeSigningKey(): Buffer {
  const baseSecret = getDeviceHmacSecret();
  return crypto.createHmac('sha256', baseSecret).update('xcampus:reg-challenge-signing-key:v1').digest();
}

function getStep2ProofKey(): Buffer {
  const baseSecret = getDeviceHmacSecret();
  return crypto.createHmac('sha256', baseSecret).update('xcampus:reg-step2-proof-key:v1').digest();
}

function base64UrlEncodeBuf(buf: Buffer): string {
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecodeStr(b64u: string): string | null {
  try {
    let b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    return Buffer.from(b64, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

function computeIpBindingHash(rawIp: string): string {
  const cleanIp = normalizeIp(rawIp) || '127.0.0.1';
  return crypto
    .createHmac('sha256', getChallengeSigningKey())
    .update(`ip:${cleanIp}`)
    .digest('hex')
    .slice(0, 20);
}

export function getConfiguredPowDifficulty(): number {
  const raw = Number(process.env.REG_POW_DIFFICULTY);
  if (Number.isInteger(raw) && raw >= 12 && raw <= 22) {
    return raw;
  }
  return REG_DEFAULT_POW_DIFFICULTY;
}

export function getTurnstileConfig(): { siteKey: string | null; secretKey: string | null } {
  const siteKey = (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || '').trim() || null;
  const secretKey = (process.env.TURNSTILE_SECRET_KEY || '').trim() || null;
  return { siteKey, secretKey };
}

/**
 * 检查 SHA-256 字节数组是否满足前 bits 位全为 0
 */
export function hasLeadingZeroBits(bytes: Uint8Array, bits: number): boolean {
  if (!Number.isInteger(bits) || bits <= 0) return true;
  const fullBytes = Math.floor(bits / 8);
  const remBits = bits % 8;
  if (fullBytes > bytes.length || (fullBytes === bytes.length && remBits > 0)) {
    return false;
  }
  for (let i = 0; i < fullBytes; i++) {
    if (bytes[i] !== 0) return false;
  }
  if (remBits > 0) {
    const mask = (0xff << (8 - remBits)) & 0xff;
    if ((bytes[fullBytes] & mask) !== 0) return false;
  }
  return true;
}

export function verifyPowSolution(nonce: string, powNonce: string, difficulty: number): boolean {
  if (!nonce || typeof nonce !== 'string' || !/^[0-9a-f]{24,64}$/.test(nonce)) return false;
  if (!powNonce || typeof powNonce !== 'string' || !/^[0-9a-zA-Z_-]{1,32}$/.test(powNonce)) {
    return false;
  }
  const digest = crypto.createHash('sha256').update(`xc_pow_v1:${nonce}:${powNonce}`).digest();
  return hasLeadingZeroBits(digest, difficulty);
}

/**
 * 签发新的 IP 绑定单次注册挑战
 */
export function issueRegistrationChallenge(rawIp: string, now = Date.now()): RegistrationChallengeIssue {
  const nonce = crypto.randomBytes(16).toString('hex');
  const difficulty = getConfiguredPowDifficulty();
  const issuedAt = now;
  const expiresAt = issuedAt + REG_CHALLENGE_TTL_MS;
  const iph = computeIpBindingHash(rawIp);

  const payload: ChallengePayload = {
    v: 1,
    n: nonce,
    iat: issuedAt,
    exp: expiresAt,
    d: difficulty,
    iph
  };

  const encodedPayload = base64UrlEncodeBuf(Buffer.from(JSON.stringify(payload), 'utf8'));
  const sigBuf = crypto
    .createHmac('sha256', getChallengeSigningKey())
    .update(`v1.${encodedPayload}`)
    .digest();
  const sig = base64UrlEncodeBuf(sigBuf);
  const challengeToken = `v1.${encodedPayload}.${sig}`;

  const { siteKey, secretKey } = getTurnstileConfig();

  return {
    challengeToken,
    nonce,
    difficulty,
    issuedAt,
    expiresAt,
    minDwellMs: REG_CHALLENGE_MIN_DWELL_MS,
    turnstileSiteKey: siteKey,
    turnstileRequired: Boolean(secretKey)
  };
}

function parseAndVerifyChallengeToken(
  challengeToken: unknown,
  rawIp: string,
  now = Date.now()
): { ok: true; payload: ChallengePayload; cleanIp: string } | RejectedChallengeResult {
  if (typeof challengeToken !== 'string' || !challengeToken.trim()) {
    return {
      ok: false,
      status: 400,
      code: 'CHALLENGE_REQUIRED',
      error: '缺少注册安全验证令牌，请刷新页面后重试'
    };
  }

  const trimmed = challengeToken.trim();
  if (trimmed.length > 512) {
    return {
      ok: false,
      status: 400,
      code: 'CHALLENGE_INVALID',
      error: '安全验证令牌格式异常，请重新获取'
    };
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) {
    return {
      ok: false,
      status: 400,
      code: 'CHALLENGE_INVALID',
      error: '安全验证令牌无效，请刷新重试'
    };
  }

  const [, encodedPayload, providedSig] = parts;
  let expectedSig: string;
  try {
    const sigBuf = crypto
      .createHmac('sha256', getChallengeSigningKey())
      .update(`v1.${encodedPayload}`)
      .digest();
    expectedSig = base64UrlEncodeBuf(sigBuf);
  } catch (err) {
    console.error('[regChallenge] Signing key unavailable (fail-closed):', err);
    return {
      ok: false,
      status: 503,
      code: 'CHALLENGE_SERVICE_UNAVAILABLE',
      error: '安全验证服务暂时不可用，请稍后重试'
    };
  }

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return {
      ok: false,
      status: 403,
      code: 'CHALLENGE_INVALID',
      error: '安全验证签名校验失败，请刷新验证后重试'
    };
  }

  const decodedJson = base64UrlDecodeStr(encodedPayload);
  if (!decodedJson) {
    return {
      ok: false,
      status: 400,
      code: 'CHALLENGE_INVALID',
      error: '安全验证令牌损坏，请重新获取'
    };
  }

  let payload: ChallengePayload;
  try {
    const parsed = JSON.parse(decodedJson) as Partial<ChallengePayload>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.v !== 1 ||
      typeof parsed.n !== 'string' ||
      !/^[0-9a-f]{32}$/.test(parsed.n) ||
      typeof parsed.iat !== 'number' ||
      !Number.isFinite(parsed.iat) ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      typeof parsed.d !== 'number' ||
      !Number.isInteger(parsed.d) ||
      parsed.d < 12 ||
      parsed.d > 24 ||
      typeof parsed.iph !== 'string' ||
      !/^[0-9a-f]{20}$/.test(parsed.iph)
    ) {
      return {
        ok: false,
        status: 400,
        code: 'CHALLENGE_INVALID',
        error: '安全验证参数非法，请刷新重试'
      };
    }
    payload = parsed as ChallengePayload;
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'CHALLENGE_INVALID',
      error: '安全验证令牌解析失败，请重新获取'
    };
  }

  if (now > payload.exp) {
    return {
      ok: false,
      status: 403,
      code: 'CHALLENGE_EXPIRED',
      error: '安全验证已过期，请刷新验证后再提交'
    };
  }

  // 防未来时间戳伪造或时钟跳变
  if (payload.iat > now + 5000) {
    return {
      ok: false,
      status: 403,
      code: 'CHALLENGE_INVALID',
      error: '安全验证时间戳异常，请重新获取'
    };
  }

  const cleanIp = normalizeIp(rawIp) || '127.0.0.1';
  const expectedIpHash = computeIpBindingHash(cleanIp);
  const iphA = Buffer.from(payload.iph, 'utf8');
  const iphB = Buffer.from(expectedIpHash, 'utf8');
  if (iphA.length !== iphB.length || !crypto.timingSafeEqual(iphA, iphB)) {
    return {
      ok: false,
      status: 403,
      code: 'CHALLENGE_IP_MISMATCH',
      error: '当前网络环境发生变化，请刷新安全验证后重试'
    };
  }

  const elapsedMs = now - payload.iat;
  if (elapsedMs < REG_CHALLENGE_MIN_DWELL_MS) {
    return {
      ok: false,
      status: 403,
      code: 'CHALLENGE_TOO_FAST',
      error: '提交过快，请稍候片刻再完成注册',
      retryAfterMs: Math.max(100, REG_CHALLENGE_MIN_DWELL_MS - elapsedMs)
    };
  }

  return { ok: true, payload, cleanIp };
}

async function verifyCloudflareTurnstile(
  token: string,
  secretKey: string,
  remoteIp: string,
  idempotencyKey: string
): Promise<{ ok: true } | RejectedChallengeResult> {
  if (!token || typeof token !== 'string' || token.trim().length < 8 || token.trim().length > 4096) {
    return {
      ok: false,
      status: 403,
      code: 'TURNSTILE_REQUIRED',
      error: '请先完成人机安全验证后再提交'
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const form = new URLSearchParams();
    form.set('secret', secretKey);
    form.set('response', token.trim());
    if (remoteIp && !isLoopbackIp(remoteIp)) {
      form.set('remoteip', remoteIp);
    }
    if (idempotencyKey) {
      form.set('idempotency_key', idempotencyKey);
    }

    const endpoint =
      process.env.NODE_ENV !== 'production' && (process.env.TURNSTILE_SITEVERIFY_URL || '').trim()
        ? (process.env.TURNSTILE_SITEVERIFY_URL || '').trim()
        : 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: controller.signal
    });

    if (!resp.ok) {
      return {
        ok: false,
        status: 403,
        code: 'TURNSTILE_VERIFICATION_FAILED',
        error: '人机验证服务校验失败，请刷新后重试'
      };
    }

    const data = (await resp.json()) as { success?: unknown };
    if (data?.success !== true) {
      return {
        ok: false,
        status: 403,
        code: 'TURNSTILE_VERIFICATION_FAILED',
        error: '人机安全验证未通过，请重新验证'
      };
    }

    return { ok: true };
  } catch (err) {
    console.error('[regChallenge] Turnstile siteverify failed (fail-closed):', err);
    return {
      ok: false,
      status: 403,
      code: 'TURNSTILE_VERIFICATION_FAILED',
      error: '人机验证超时或连接异常，请稍后重试'
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 校验并原子消费 Step 1 注册挑战（HMAC 签名 + 未过期 + IP 绑定 + >=2s 停留时长 + SHA-256 PoW + 可选 Turnstile + SQLite 单次消费）
 */
export async function verifyAndConsumeRegistrationChallenge(params: {
  challengeToken: unknown;
  powNonce: unknown;
  turnstileToken?: unknown;
  rawIp: string;
  now?: number;
}): Promise<VerifiedChallengeResult | RejectedChallengeResult> {
  const now = params.now ?? Date.now();

  // 1. 校验签名、有效期、IP 绑定、最小人类停留时长
  const parsed = parseAndVerifyChallengeToken(params.challengeToken, params.rawIp, now);
  if (!parsed.ok) return parsed;

  const { payload, cleanIp } = parsed;

  // 2. 校验 SHA-256 工作量证明
  const cleanPowNonce = typeof params.powNonce === 'string' ? params.powNonce.trim() : '';
  if (!verifyPowSolution(payload.n, cleanPowNonce, payload.d)) {
    return {
      ok: false,
      status: 403,
      code: 'CHALLENGE_POW_INVALID',
      error: '安全校验计算未通过，请刷新页面后重试'
    };
  }

  // 3. 预检是否已被重放（避免已消费重放浪费外部 Turnstile 校验）
  try {
    ensureRegChallengeTables();
    const db = getDb();
    const alreadyUsed = db
      .prepare('SELECT 1 FROM reg_used_challenges WHERE nonce = ? LIMIT 1')
      .get(payload.n);
    if (alreadyUsed) {
      return {
        ok: false,
        status: 403,
        code: 'CHALLENGE_REPLAYED',
        error: '该安全验证已失效（不可重复使用），请重新验证后提交'
      };
    }
  } catch (err) {
    console.error('[regChallenge] DB replay pre-check failed (fail-closed):', err);
    return {
      ok: false,
      status: 503,
      code: 'CHALLENGE_SERVICE_UNAVAILABLE',
      error: '安全验证服务暂时繁忙，请稍后重试'
    };
  }

  // 4. 若服务端配置了 TURNSTILE_SECRET_KEY，则强制 Fail-Closed 校验 Turnstile
  const { secretKey } = getTurnstileConfig();
  let turnstileVerified = false;
  if (secretKey) {
    const tsToken = typeof params.turnstileToken === 'string' ? params.turnstileToken.trim() : '';
    const tsRes = await verifyCloudflareTurnstile(tsToken, secretKey, cleanIp, payload.n);
    if (!tsRes.ok) return tsRes;
    turnstileVerified = true;
  }

  // 5. SQLite 原子单次消费 nonce，彻底阻断并发与重放攻击
  try {
    ensureRegChallengeTables();
    const db = getDb();
    const retainUntil = Math.max(payload.exp, now + REG_USED_CHALLENGE_RETENTION_MS);

    const consumed = db.transaction(() => {
      db.prepare('DELETE FROM reg_used_challenges WHERE expires_at < ?').run(now);
      const res = db
        .prepare(
          `INSERT OR IGNORE INTO reg_used_challenges (nonce, ip, consumed_at, expires_at)
           VALUES (?, ?, ?, ?)`
        )
        .run(payload.n, cleanIp, now, retainUntil);
      return res.changes > 0;
    }).immediate();

    if (!consumed) {
      return {
        ok: false,
        status: 403,
        code: 'CHALLENGE_REPLAYED',
        error: '该安全验证已被使用，请刷新验证后重试'
      };
    }
  } catch (err) {
    console.error('[regChallenge] DB consume failed (fail-closed):', err);
    return {
      ok: false,
      status: 503,
      code: 'CHALLENGE_SERVICE_UNAVAILABLE',
      error: '安全验证状态写入失败，请稍后重试'
    };
  }

  return {
    ok: true,
    nonce: payload.n,
    issuedAt: payload.iat,
    expiresAt: payload.exp,
    difficulty: payload.d,
    ip: cleanIp,
    turnstileVerified
  };
}

/**
 * 为 Step 1 签发绑定到 Step 2 的独立密钥挑战证明（将 nonce/ip/uid/account/did/hw 密码学绑定）
 */
export function computeStep2ChallengeProof(params: {
  nonce: string;
  ip: string;
  uid: string;
  account: string;
  did?: string | null;
  hw?: string | null;
}): string {
  const cleanIp = normalizeIp(params.ip) || '127.0.0.1';
  const msg = [
    'v1',
    params.nonce,
    cleanIp,
    String(params.uid || '').trim(),
    String(params.account || '').trim().toLowerCase(),
    String(params.did || '').trim().toLowerCase(),
    String(params.hw || '').trim().toLowerCase()
  ].join('|');

  return crypto.createHmac('sha256', getStep2ProofKey()).update(msg).digest('hex');
}

/**
 * 在 Step 2 核验 step1Token 携带的挑战证明：
 * 1. 验证独立密钥 HMAC 证明与 uid/account/regIp/regDid/regHw 一致
 * 2. 验证服务端测量的停留时长 >= REG_CHALLENGE_MIN_DWELL_MS
 * 3. 验证 nonce 确实存在于 SQLite reg_used_challenges 中且 IP 一致（拒绝绕过 Step 1 或伪造/旧版 token）
 */
export function verifyStep2ChallengeProof(payload: {
  uid?: unknown;
  account?: unknown;
  regIp?: unknown;
  regDid?: unknown;
  regHw?: unknown;
  challengeNonce?: unknown;
  challengeIssuedAt?: unknown;
  challengeVerifiedAt?: unknown;
  challengeProof?: unknown;
}): { ok: true } | RejectedChallengeResult {
  const nonce = typeof payload.challengeNonce === 'string' ? payload.challengeNonce.trim() : '';
  const proof = typeof payload.challengeProof === 'string' ? payload.challengeProof.trim() : '';
  const issuedAt = typeof payload.challengeIssuedAt === 'number' ? payload.challengeIssuedAt : NaN;
  const verifiedAt = typeof payload.challengeVerifiedAt === 'number' ? payload.challengeVerifiedAt : NaN;
  const uid = typeof payload.uid === 'string' ? payload.uid.trim() : '';
  const account = typeof payload.account === 'string' ? payload.account.trim() : '';
  const regIp = normalizeIp(typeof payload.regIp === 'string' ? payload.regIp : '') || '127.0.0.1';
  const regDid = typeof payload.regDid === 'string' ? payload.regDid.trim() : '';
  const regHw = typeof payload.regHw === 'string' ? payload.regHw.trim() : '';

  if (
    !/^[0-9a-f]{32}$/.test(nonce) ||
    !/^[0-9a-f]{64}$/.test(proof) ||
    !Number.isFinite(issuedAt) ||
    !Number.isFinite(verifiedAt) ||
    verifiedAt - issuedAt < REG_CHALLENGE_MIN_DWELL_MS
  ) {
    return {
      ok: false,
      status: 403,
      code: 'STEP2_CHALLENGE_PROOF_INVALID',
      error: '缺少有效的安全验证凭证，请返回第一步重新验证'
    };
  }

  let expectedProof: string;
  try {
    expectedProof = computeStep2ChallengeProof({
      nonce,
      ip: regIp,
      uid,
      account,
      did: regDid,
      hw: regHw
    });
  } catch (err) {
    console.error('[regChallenge] Step 2 proof key error (fail-closed):', err);
    return {
      ok: false,
      status: 503,
      code: 'CHALLENGE_SERVICE_UNAVAILABLE',
      error: '安全验证服务暂时不可用，请稍后重试'
    };
  }

  const a = Buffer.from(proof, 'utf8');
  const b = Buffer.from(expectedProof, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return {
      ok: false,
      status: 403,
      code: 'STEP2_CHALLENGE_PROOF_INVALID',
      error: '注册安全凭证校验失败，请返回第一步重新发起注册'
    };
  }

  try {
    ensureRegChallengeTables();
    const db = getDb();
    const row = db
      .prepare('SELECT ip, expires_at FROM reg_used_challenges WHERE nonce = ? LIMIT 1')
      .get(nonce) as { ip: string; expires_at: number } | undefined;

    if (!row || row.ip !== regIp || row.expires_at < Date.now()) {
      return {
        ok: false,
        status: 403,
        code: 'STEP2_CHALLENGE_PROOF_EXPIRED',
        error: '注册安全验证凭证已过期或无效，请返回第一步重新验证'
      };
    }
  } catch (err) {
    console.error('[regChallenge] Step 2 DB proof lookup failed (fail-closed):', err);
    return {
      ok: false,
      status: 503,
      code: 'CHALLENGE_SERVICE_UNAVAILABLE',
      error: '安全验证服务暂时繁忙，请稍后重试'
    };
  }

  return { ok: true };
}

/**
 * 校验当前 IP / 设备在 15 分钟窗口内未完成的活跃学号预留数是否超限（防批量占坑抢注学号）
 */
export function checkActiveReservationQuota(params: {
  rawIp: string;
  deviceId?: string | null;
  hwFp?: string | null;
  now?: number;
}): { allowed: boolean; retryAfterSeconds?: number; error?: string; code?: string } {
  const now = params.now ?? Date.now();
  const cleanIp = normalizeIp(params.rawIp) || '127.0.0.1';
  const cleanDid = sanitizeHexId(params.deviceId, 16, 48);
  const cleanHw = sanitizeHexId(params.hwFp, 16, 48);

  try {
    ensureRegChallengeTables();
    const db = getDb();

    // 同步清理已过期、已不在 reserved_accounts 中或已正式注册成功的预留记录
    db.prepare(
      `DELETE FROM reg_ip_reservations
       WHERE expires_at <= ?
          OR LOWER(account) NOT IN (SELECT LOWER(account) FROM reserved_accounts WHERE expires_at > ?)`
    ).run(now, now);

    const ipRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt, MIN(expires_at) AS min_exp
         FROM reg_ip_reservations
         WHERE ip = ? AND expires_at > ?`
      )
      .get(cleanIp, now) as { cnt: number; min_exp: number | null } | undefined;

    if (Number(ipRow?.cnt ?? 0) >= REG_MAX_ACTIVE_RESERVATIONS_PER_IP) {
      const retryAfterSeconds = ipRow?.min_exp
        ? Math.max(10, Math.ceil((ipRow.min_exp - now) / 1000))
        : 300;
      return {
        allowed: false,
        retryAfterSeconds,
        code: 'RESERVATION_QUOTA_EXCEEDED',
        error: '当前网络有过多未完成的注册占位，请先完成当前注册或稍后再试'
      };
    }

    if (cleanDid) {
      const didRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt, MIN(expires_at) AS min_exp
           FROM reg_ip_reservations
           WHERE device_id = ? AND expires_at > ?`
        )
        .get(cleanDid, now) as { cnt: number; min_exp: number | null } | undefined;

      if (Number(didRow?.cnt ?? 0) >= REG_MAX_ACTIVE_RESERVATIONS_PER_DEVICE) {
        const retryAfterSeconds = didRow?.min_exp
          ? Math.max(10, Math.ceil((didRow.min_exp - now) / 1000))
          : 300;
        return {
          allowed: false,
          retryAfterSeconds,
          code: 'RESERVATION_QUOTA_EXCEEDED',
          error: '当前设备有过多未完成的注册占位，请先完成注册或稍后再试'
        };
      }
    }

    if (cleanHw) {
      const hwRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt, MIN(expires_at) AS min_exp
           FROM reg_ip_reservations
           WHERE hw_fp = ? AND expires_at > ?`
        )
        .get(cleanHw, now) as { cnt: number; min_exp: number | null } | undefined;

      if (Number(hwRow?.cnt ?? 0) >= REG_MAX_ACTIVE_RESERVATIONS_PER_DEVICE) {
        const retryAfterSeconds = hwRow?.min_exp
          ? Math.max(10, Math.ceil((hwRow.min_exp - now) / 1000))
          : 300;
        return {
          allowed: false,
          retryAfterSeconds,
          code: 'RESERVATION_QUOTA_EXCEEDED',
          error: '当前设备有过多未完成的注册占位，请先完成注册或稍后再试'
        };
      }
    }

    return { allowed: true };
  } catch (err) {
    console.error('[regChallenge] Active reservation quota check failed (fail-closed):', err);
    return {
      allowed: false,
      retryAfterSeconds: 30,
      code: 'REGISTER_GUARD_UNAVAILABLE',
      error: '注册占位风控服务暂时繁忙，请稍后再试'
    };
  }
}

export function recordActiveReservation(params: {
  account: string;
  rawIp: string;
  deviceId?: string | null;
  hwFp?: string | null;
  step1Token: string;
  expiresInMs?: number;
  now?: number;
}): void {
  const now = params.now ?? Date.now();
  const cleanIp = normalizeIp(params.rawIp) || '127.0.0.1';
  const cleanDid = sanitizeHexId(params.deviceId, 16, 48);
  const cleanHw = sanitizeHexId(params.hwFp, 16, 48);
  const tokenHash = crypto.createHash('sha256').update(params.step1Token).digest('hex');
  const expiresAt = now + (params.expiresInMs ?? REG_RESERVATION_WINDOW_MS);

  try {
    ensureRegChallengeTables();
    const db = getDb();
    db.prepare(
      `INSERT INTO reg_ip_reservations (account, ip, device_id, hw_fp, step1_token_hash, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account) DO UPDATE SET
         ip = excluded.ip,
         device_id = excluded.device_id,
         hw_fp = excluded.hw_fp,
         step1_token_hash = excluded.step1_token_hash,
         created_at = excluded.created_at,
         expires_at = excluded.expires_at`
    ).run(params.account.trim().toLowerCase(), cleanIp, cleanDid, cleanHw, tokenHash, now, expiresAt);
  } catch (err) {
    console.error('[regChallenge] Failed to record active reservation:', err);
  }
}

export function clearActiveReservation(account: string): void {
  const trimmed = String(account || '').trim();
  if (!trimmed) return;
  try {
    ensureRegChallengeTables();
    const db = getDb();
    db.prepare('DELETE FROM reg_ip_reservations WHERE LOWER(account) = LOWER(?)').run(trimmed);
  } catch {}
}
