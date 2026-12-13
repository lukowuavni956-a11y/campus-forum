// src/lib/server/phone.ts
// 手机号规范化、哈希、加解密与脱敏工具（仅服务端使用）
import crypto from 'crypto';

const CN_MOBILE_REGEX = /^1[3-9]\d{9}$/;

const DEV_ENC_KEY = 'dev-only-phone-enc-key-do-not-use-in-production';
const DEV_HASH_KEY = 'dev-only-phone-hash-key-do-not-use-in-production';

/**
 * 生产环境必须配置 PHONE_ENC_KEY / PHONE_HASH_KEY（建议 `openssl rand -hex 32`）；
 * 未配置时手机号绑定功能整体关闭，不影响论坛其他功能。
 */
export function isPhoneBindingConfigured(): boolean {
  if (process.env.NODE_ENV !== 'production') return true;
  const enc = process.env.PHONE_ENC_KEY || '';
  const hash = process.env.PHONE_HASH_KEY || '';
  return enc.length >= 32 && hash.length >= 32;
}

function getEncKey(): Buffer {
  const raw = process.env.PHONE_ENC_KEY || (process.env.NODE_ENV !== 'production' ? DEV_ENC_KEY : '');
  if (!raw || raw.length < 32) {
    throw new Error('[phone] PHONE_ENC_KEY 未配置或长度不足 32 位');
  }
  // 统一派生为 32 字节 AES-256 密钥
  return crypto.createHash('sha256').update(raw).digest();
}

function getHashKey(): string {
  const raw = process.env.PHONE_HASH_KEY || (process.env.NODE_ENV !== 'production' ? DEV_HASH_KEY : '');
  if (!raw || raw.length < 32) {
    throw new Error('[phone] PHONE_HASH_KEY 未配置或长度不足 32 位');
  }
  return raw;
}

/**
 * 规范化中国大陆手机号：去除空格、横线、括号与 +86 / 0086 前缀。
 * 合法返回 11 位号码，否则返回 null。
 */
export function normalizeCnMobile(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let s = input.replace(/[\s\-()（）]/g, '');
  if (s.startsWith('+86')) s = s.slice(3);
  else if (s.startsWith('0086')) s = s.slice(4);
  else if (s.length === 13 && s.startsWith('86')) s = s.slice(2);
  return CN_MOBILE_REGEX.test(s) ? s : null;
}

/** HMAC-SHA256 哈希，用于唯一性校验与验证码记录关联（不可逆） */
export function hashPhone(phone: string): string {
  return crypto.createHmac('sha256', getHashKey()).update(`phone:${phone}`).digest('hex');
}

/** 验证码哈希（与手机号哈希使用不同的上下文前缀） */
export function hashSmsCode(phoneHash: string, code: string): string {
  return crypto.createHmac('sha256', getHashKey()).update(`code:${phoneHash}:${code}`).digest('hex');
}

/** AES-256-GCM 加密，输出 `v1:iv:tag:ciphertext`（均为 base64） */
export function encryptPhone(phone: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(phone, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join(':');
}

/** 解密；密文损坏或密钥不匹配时返回 null */
export function decryptPhone(payload: string | null | undefined): string | null {
  if (!payload) return null;
  try {
    const [version, ivB64, tagB64, dataB64] = payload.split(':');
    if (version !== 'v1' || !ivB64 || !tagB64 || !dataB64) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncKey(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

/** 脱敏：13812341234 -> 138****1234 */
export function maskPhone(phone: string): string {
  if (phone.length < 7) return '*'.repeat(phone.length);
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}
