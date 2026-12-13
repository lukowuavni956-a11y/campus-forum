// src/lib/server/e2eeAutoVault.ts
import crypto from 'crypto';

export interface E2EEHistoricalKeyEntry {
  publicKey: string;
  privateKeyPkcs8: string;
  addedAt?: number;
}

export interface DecryptAutoPrivateKeyMetaResult {
  plaintext: string | null;
  usedLegacy: boolean;
  needsReencrypt: boolean;
}

export interface DecryptKeyHistoryMetaResult {
  entries: E2EEHistoricalKeyEntry[];
  usedLegacy: boolean;
  needsReencrypt: boolean;
}

const MAX_KEY_HISTORY = 24;

// 已知历史弱默认密钥摘要（SHA-256 hex），禁止在源码中出现明文默认密钥
const KNOWN_WEAK_VAULT_SECRET_HASHES = new Set<string>([
  '4315a66b4ad3d0a5d26a636ca6d094522e8b4bef9ebf92482a60c3c067c1f0f7',
  '79a37d44d8a763df484868652af1cbed51820409d3384d44e8c7b7b95c0dd5a5',
  'ec485373b8e90b8e64163375339293c5c7ec4a2a9904046a0f9e0a32e7e0d5bc',
  '23f4d99f562bdf88d62b016cf99f0e32cc510c6f2cb567c3ff9db5639b2ee810',
  '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
  'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f'
]);

/**
 * 运行时获取主加密保险箱密钥（彻底与 JWT_SECRET 解耦，缺失/弱密钥直接 Fail-Closed 抛错）
 */
export function getPrimaryVaultSecret(): string {
  const raw = (process.env.E2EE_AUTO_VAULT_KEY || '').trim();
  if (!raw) {
    throw new Error('[e2eeAutoVault] E2EE_AUTO_VAULT_KEY is not configured (Fail-Closed)');
  }
  const digest = crypto.createHash('sha256').update(raw).digest('hex');
  if (KNOWN_WEAK_VAULT_SECRET_HASHES.has(digest)) {
    throw new Error(
      '[e2eeAutoVault] E2EE_AUTO_VAULT_KEY uses a banned weak/default value (Fail-Closed)'
    );
  }
  const minLength = process.env.NODE_ENV === 'production' ? 32 : 16;
  if (raw.length < minLength) {
    throw new Error(
      `[e2eeAutoVault] E2EE_AUTO_VAULT_KEY must be at least ${minLength} characters (Fail-Closed)`
    );
  }
  return raw;
}

/**
 * 获取运维显式注入的历史迁移旧密钥列表（仅用于兼容解密 3 段式历史密文，源码绝不硬编码任何旧密钥）
 */
export function getLegacyVaultSecrets(): string[] {
  const raw = (process.env.E2EE_AUTO_VAULT_LEGACY_KEY || '').trim();
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const cleaned = part.trim();
    if (cleaned) seen.add(cleaned);
  }
  return Array.from(seen);
}

export function normalizeSpkiBase64(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  let cleaned = raw
    .replace(/-----BEGIN [A-Z0-9 ]+-----/gi, '')
    .replace(/-----END [A-Z0-9 ]+-----/gi, '')
    .replace(/\s+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  if (!cleaned) return '';
  const mod4 = cleaned.length % 4;
  if (mod4 === 2) cleaned += '==';
  else if (mod4 === 3) cleaned += '=';
  return cleaned;
}

export function deriveAutoVaultKey(uid: string, customSecret?: string): Buffer {
  const secret = customSecret !== undefined ? customSecret : getPrimaryVaultSecret();
  return crypto
    .createHash('sha256')
    .update(`${secret}:e2ee_auto_vault:${uid}`)
    .digest();
}

function decryptThreePartCipher(
  ivB64: string,
  tagB64: string,
  dataB64: string,
  uid: string,
  secret: string
): string | null {
  try {
    const key = deriveAutoVaultKey(uid, secret);
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivB64, 'base64')
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final()
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function encryptAutoPrivateKey(plainTextPayload: string, uid: string): string {
  const key = deriveAutoVaultKey(uid);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainTextPayload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2.${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptAutoPrivateKeyWithMeta(
  stored: string | null | undefined,
  uid: string
): DecryptAutoPrivateKeyMetaResult {
  // 必须在任何密码学 try/catch 之前强制校验主密钥配置，绝不可吞掉缺失/弱密钥异常返回 null
  const primarySecret = getPrimaryVaultSecret();

  if (!stored || typeof stored !== 'string') {
    return { plaintext: null, usedLegacy: false, needsReencrypt: false };
  }

  const parts = stored.split('.');

  // 4 段 v2 格式：仅使用主密钥 E2EE_AUTO_VAULT_KEY 解密
  if (parts.length === 4 && parts[0] === 'v2') {
    const plaintext = decryptThreePartCipher(parts[1], parts[2], parts[3], uid, primarySecret);
    return {
      plaintext,
      usedLegacy: false,
      needsReencrypt: false
    };
  }

  // 3 段历史格式：先尝试当前主密钥，失败后再尝试显式注入的 E2EE_AUTO_VAULT_LEGACY_KEY
  if (parts.length === 3) {
    const primaryPlain = decryptThreePartCipher(parts[0], parts[1], parts[2], uid, primarySecret);
    if (primaryPlain !== null) {
      return {
        plaintext: primaryPlain,
        usedLegacy: false,
        needsReencrypt: true
      };
    }

    const legacySecrets = getLegacyVaultSecrets();
    for (const legacySecret of legacySecrets) {
      const legacyPlain = decryptThreePartCipher(parts[0], parts[1], parts[2], uid, legacySecret);
      if (legacyPlain !== null) {
        return {
          plaintext: legacyPlain,
          usedLegacy: true,
          needsReencrypt: true
        };
      }
    }
  }

  return { plaintext: null, usedLegacy: false, needsReencrypt: false };
}

export function decryptAutoPrivateKey(
  stored: string | null | undefined,
  uid: string
): string | null {
  return decryptAutoPrivateKeyWithMeta(stored, uid).plaintext;
}

export function mergeKeyHistory(
  existing: E2EEHistoricalKeyEntry[],
  additions: Array<{
    publicKey?: string | null;
    privateKeyPkcs8?: string | null;
    addedAt?: number;
  }>,
  activePublicKey?: string | null
): E2EEHistoricalKeyEntry[] {
  const normActive = normalizeSpkiBase64(activePublicKey);
  const map = new Map<string, E2EEHistoricalKeyEntry>();

  const pushOne = (item?: {
    publicKey?: string | null;
    privateKeyPkcs8?: string | null;
    addedAt?: number;
  }) => {
    if (!item) return;
    const pub = normalizeSpkiBase64(item.publicKey);
    const priv = normalizeSpkiBase64(item.privateKeyPkcs8);
    if (!pub || !priv || pub.length < 40 || priv.length < 40) return;
    if (normActive && pub === normActive) return;
    const prev = map.get(pub);
    map.set(pub, {
      publicKey: pub,
      privateKeyPkcs8: priv,
      addedAt: item.addedAt || prev?.addedAt || Date.now()
    });
  };

  if (Array.isArray(existing)) {
    for (const item of existing) pushOne(item);
  }
  if (Array.isArray(additions)) {
    for (const item of additions) pushOne(item);
  }

  const all = Array.from(map.values()).sort(
    (a, b) => (b.addedAt || 0) - (a.addedAt || 0)
  );
  return all.slice(0, MAX_KEY_HISTORY);
}

export function decryptKeyHistoryWithMeta(
  stored: string | null | undefined,
  uid: string,
  activePublicKey?: string | null
): DecryptKeyHistoryMetaResult {
  const result = decryptAutoPrivateKeyWithMeta(stored, uid);
  if (!result.plaintext) {
    return { entries: [], usedLegacy: false, needsReencrypt: false };
  }
  try {
    const parsed = JSON.parse(result.plaintext);
    if (!Array.isArray(parsed)) {
      return { entries: [], usedLegacy: false, needsReencrypt: false };
    }
    return {
      entries: mergeKeyHistory([], parsed, activePublicKey),
      usedLegacy: result.usedLegacy,
      needsReencrypt: result.needsReencrypt
    };
  } catch {
    return { entries: [], usedLegacy: false, needsReencrypt: false };
  }
}

export function decryptKeyHistory(
  stored: string | null | undefined,
  uid: string,
  activePublicKey?: string | null
): E2EEHistoricalKeyEntry[] {
  return decryptKeyHistoryWithMeta(stored, uid, activePublicKey).entries;
}

export function encryptKeyHistory(
  entries: E2EEHistoricalKeyEntry[],
  uid: string,
  activePublicKey?: string | null
): string | null {
  const cleaned = mergeKeyHistory(entries, [], activePublicKey);
  if (cleaned.length === 0) return null;
  return encryptAutoPrivateKey(JSON.stringify(cleaned), uid);
}
