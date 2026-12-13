// src/lib/client/crypto.ts
/**
 * JW Web Crypto 密码学核心工具库
 * 遵循 W3C Web Cryptography API 标准与 JW Spec R2/R5/F20-F25 规范
 * 算法：ECDH (P-256) 密钥协商 + SHA-256 公钥防伪指纹 + AES-256-GCM 端到端加解密
 */

export interface HistoricalKeyPairEntry {
  publicKey: string;
  privateKeyPkcs8: string;
  addedAt?: number;
}

export interface StoredE2EEKeyRecord {
  version: number;
  uid: string;
  account?: string;
  publicKey: string;
  publicKeyFingerprint: string;
  privateKeyPkcs8: string;
  previousKeys?: HistoricalKeyPairEntry[];
  createdAt: number;
  deviceLabel?: string;
}

export interface E2EEBackupBundle {
  xcampus_backup: true;
  type: 'e2ee_private_key_backup';
  version: number;
  uid: string;
  account?: string;
  publicKey: string;
  fingerprint: string;
  privateKeyPkcs8: string;
  previousKeys?: HistoricalKeyPairEntry[];
  exportedAt: number;
}

export interface PendingRegistrationKeys {
  uid: string;
  publicKey: string;
  publicKeyFingerprint: string;
  privateKeyPkcs8: string;
}

export interface MemoryCachedKey {
  uid: string;
  publicKey: CryptoKey;
  privateKey: CryptoKey;
  publicKeyBase64: string;
  fingerprint: string;
  historicalKeys: Map<string, CryptoKey>;
  previousKeysCount: number;
}

const STORAGE_PREFIX = 'xcampus_e2ee_keys_';
const ACTIVE_UID_KEY = 'xcampus_e2ee_active_uid';
const PENDING_STORAGE_KEY = 'xcampus_e2ee_pending';
const MAX_LOCAL_KEY_HISTORY = 24;

let activeMemoryKeyCache: MemoryCachedKey | null = null;
let pendingKeysMemory: PendingRegistrationKeys | null = null;
let seededFallbackCache: { publicKeyBase64: string; privateKey: CryptoKey; fingerprint: string; pkcs8Base64: string } | null = null;
const memoryKeyRecords = new Map<string, StoredE2EEKeyRecord>();
let memoryActiveUid: string | null = null;
const inflightAutoSyncMap = new Map<string, Promise<void>>();
const lastAutoSyncAtMap = new Map<string, number>();

import { getPureSubtleCrypto, pureGetRandomValues } from './pure-crypto-fallback';

/**
 * 规范化 Base64 密钥字符串（剥离 PEM 装甲头尾、空白换行、URL-safe 字符并补齐 = 填充）
 */
export function normalizeBase64Key(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  if (raw.startsWith('GROUP_KEY:')) {
    return `GROUP_KEY:${normalizeBase64Key(raw.slice('GROUP_KEY:'.length))}`;
  }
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

/**
 * 合并并去重历史密钥对列表（自动排除当前活跃公钥）
 */
export function mergeClientKeyHistory(
  existing: HistoricalKeyPairEntry[] | undefined,
  additions: Array<{ publicKey?: string | null; privateKeyPkcs8?: string | null; addedAt?: number }> | undefined,
  activePublicKey?: string | null
): HistoricalKeyPairEntry[] {
  const normActive = normalizeBase64Key(activePublicKey);
  const map = new Map<string, HistoricalKeyPairEntry>();

  const pushEntry = (item?: { publicKey?: string | null; privateKeyPkcs8?: string | null; addedAt?: number }) => {
    if (!item) return;
    const pub = normalizeBase64Key(item.publicKey);
    const priv = normalizeBase64Key(item.privateKeyPkcs8);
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
    for (const item of existing) pushEntry(item);
  }
  if (Array.isArray(additions)) {
    for (const item of additions) pushEntry(item);
  }

  return Array.from(map.values())
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
    .slice(0, MAX_LOCAL_KEY_HISTORY);
}

/**
 * 跨运行时获取 SubtleCrypto 接口 (支持 HTTPS/localhost 原生 WebCrypto、Node.js 测试环境，以及纯 HTTP IP 降级引擎)
 */
export function getSubtle(): SubtleCrypto {
  if (typeof window !== 'undefined' && window.crypto?.subtle) 
    return window.crypto.subtle;
  
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) 
    return globalThis.crypto.subtle;
  
  if (typeof window === 'undefined') {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const cryptoModule = require('crypto') as { webcrypto?: { subtle?: SubtleCrypto } };
      if (cryptoModule?.webcrypto?.subtle) 
        return cryptoModule.webcrypto.subtle;
    } catch {
      // 忽略并进入纯 JS 引擎兜底
    }
  }

  return getPureSubtleCrypto();
}

/**
 * 获取随机数生成器
 */
export function getRandomValues(array: Uint8Array): Uint8Array {
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) 
    return window.crypto.getRandomValues(array);
  
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) 
    return globalThis.crypto.getRandomValues(array);
  
  if (typeof window === 'undefined') {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const cryptoModule = require('crypto') as { webcrypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } };
      if (cryptoModule?.webcrypto?.getRandomValues) 
        return cryptoModule.webcrypto.getRandomValues(array);
    } catch {
      // 忽略并进入纯 JS 随机数兜底
    }
  }

  return pureGetRandomValues(array);
}

/**
 * 安全 ArrayBuffer 转 Base64 字符串
 */
export function bufferToBase64(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (typeof window === 'undefined') 
    return Buffer.from(bytes).toString('base64');
  
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, chunk as unknown as number[]);
  }
  return window.btoa(binary);
}

/**
 * 安全 Base64 转 ArrayBuffer（内置 PEM 头剥离与空白清洗容错）
 */
export function base64ToBuffer(base64: string): ArrayBuffer {
  const cleaned = normalizeBase64Key(base64);
  if (typeof window === 'undefined') {
    const buf = Buffer.from(cleaned, 'base64');
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  const binary = window.atob(cleaned);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) 
    bytes[i] = binary.charCodeAt(i);
  
  return bytes.buffer;
}

/**
 * 生成全新 ECDH P-256 密钥对
 */
export async function generateEcdhKeypair(): Promise<CryptoKeyPair> {
  const subtle = getSubtle();
  return await subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  );
}

/**
 * 导出公钥为 SPKI Base64 格式
 */
export async function exportPublicKey(publicKey: CryptoKey): Promise<string> {
  const subtle = getSubtle();
  const spkiBuffer = await subtle.exportKey('spki', publicKey);
  return bufferToBase64(spkiBuffer);
}

/**
 * 导出私钥为 PKCS8 Base64 格式
 */
export async function exportPrivateKey(privateKey: CryptoKey): Promise<string> {
  const subtle = getSubtle();
  const pkcs8Buffer = await subtle.exportKey('pkcs8', privateKey);
  return bufferToBase64(pkcs8Buffer);
}

/**
 * 从 SPKI Base64 导入公钥
 */
export async function importPublicKey(spkiBase64: string): Promise<CryptoKey> {
  const subtle = getSubtle();
  const buffer = base64ToBuffer(spkiBase64);
  return await subtle.importKey(
    'spki',
    buffer,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );
}

/**
 * 从 PKCS8 Base64 导入私钥
 */
export async function importPrivateKey(pkcs8Base64: string): Promise<CryptoKey> {
  const subtle = getSubtle();
  const buffer = base64ToBuffer(pkcs8Base64);
  return await subtle.importKey(
    'pkcs8',
    buffer,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey']
  );
}

/**
 * 计算 SPKI 公钥的规范 SHA-256 防伪展示指纹: "FP: XX:XX:..."
 */
export async function calculateFingerprint(spkiBase64: string): Promise<string> {
  const subtle = getSubtle();
  const spkiBuffer = base64ToBuffer(spkiBase64);
  const hashBuffer = await subtle.digest('SHA-256', spkiBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hexFingerprint = hashArray
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(':');
  return `FP: ${hexFingerprint}`;
}

/**
 * 计算 SPKI 公钥完整 64 位十六进制 SHA-256 散列值
 */
export async function calculateRawFingerprint(spkiBase64: string): Promise<string> {
  const subtle = getSubtle();
  const spkiBuffer = base64ToBuffer(spkiBase64);
  const hashBuffer = await subtle.digest('SHA-256', spkiBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 安全保存用户的 E2EE 密钥记录到 LocalStorage（自动保护旧私钥进入 previousKeys 密钥环，并立即失效旧内存缓存）
 */
export function saveLocalKeyRecord(
  record: StoredE2EEKeyRecord,
  options?: { replaceHistory?: boolean }
): void {
  if (typeof window === 'undefined') return;
  try {
    const storageKey = `${STORAGE_PREFIX}${record.uid}`;
    const normPub = normalizeBase64Key(record.publicKey);
    const normPriv = normalizeBase64Key(record.privateKeyPkcs8);

    let mergedPrevious = mergeClientKeyHistory(record.previousKeys, [], normPub);

    if (!options?.replaceHistory) {
      try {
        const existingRaw = window.localStorage.getItem(storageKey);
        if (existingRaw) {
          const oldRec = JSON.parse(existingRaw) as StoredE2EEKeyRecord;
          const oldAdditions: HistoricalKeyPairEntry[] = [];
          if (
            oldRec.publicKey &&
            oldRec.privateKeyPkcs8 &&
            oldRec.deviceLabel !== 'Pre-Seeded Campus Key'
          ) {
            oldAdditions.push({
              publicKey: oldRec.publicKey,
              privateKeyPkcs8: oldRec.privateKeyPkcs8,
              addedAt: oldRec.createdAt || Date.now()
            });
          }
          mergedPrevious = mergeClientKeyHistory(
            oldRec.previousKeys,
            [...oldAdditions, ...(record.previousKeys || [])],
            normPub
          );
        }
      } catch {
        // 忽略旧记录解析异常
      }
    }

    const toSave: StoredE2EEKeyRecord = {
      ...record,
      publicKey: normPub || record.publicKey,
      privateKeyPkcs8: normPriv || record.privateKeyPkcs8,
      previousKeys: mergedPrevious
    };

    // 关键修复：每次更新本地密钥记录时必须同步失效内存缓存，严防 loadActiveCryptoKeys 返回过期的旧 CryptoKey
    activeMemoryKeyCache = null;
    memoryKeyRecords.set(record.uid, toSave);
    memoryActiveUid = record.uid;

    try {
      window.localStorage.setItem(storageKey, JSON.stringify(toSave));
      window.localStorage.setItem(ACTIVE_UID_KEY, record.uid);
    } catch (storageErr) {
      // 无痕模式/WebView 存储配额受限时保留内存副本，避免本会话私信彻底失灵
      console.warn('[E2EE] localStorage write failed, kept in-memory fallback:', storageErr);
    }
  } catch (error) {
    console.error('[E2EE] Failed to save key record to localStorage:', error);
  }
}

const SEEDED_DEMO_UIDS = new Set([
  '10000003', '10000004',
  '10000005', '10000006', '10000007', '10000008'
]);

/**
 * 获取只读的历史种子演示密钥（仅用于历史种子加密消息兜底解密或未初始化演示号，绝不污染真实账号 LocalStorage）
 */
export async function getSeededFallbackCryptoKey(): Promise<{
  publicKeyBase64: string;
  privateKey: CryptoKey;
  fingerprint: string;
  pkcs8Base64: string;
} | null> {
  if (seededFallbackCache) return seededFallbackCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getSeededUserKeyBytes } = require('./pure-crypto-fallback') as typeof import('./pure-crypto-fallback');
    const { spkiBytes, pkcs8Bytes, fingerprintHex } = getSeededUserKeyBytes();
    const publicKeyBase64 = normalizeBase64Key(bufferToBase64(spkiBytes));
    const pkcs8Base64 = normalizeBase64Key(bufferToBase64(pkcs8Bytes));
    const privateKey = await importPrivateKey(pkcs8Base64);
    seededFallbackCache = {
      publicKeyBase64,
      privateKey,
      fingerprint: fingerprintHex,
      pkcs8Base64
    };
    return seededFallbackCache;
  } catch {
    return null;
  }
}

/**
 * 获取指定 UID 的本地密钥持久化记录（纯粹读取 LocalStorage，不在服务端同步前提前写入硬编码种子覆盖真实密钥）
 */
export function getLocalKeyRecord(uid: string): StoredE2EEKeyRecord | null {
  if (typeof window === 'undefined' || !uid) return null;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${uid}`);
    if (raw) {
      return JSON.parse(raw) as StoredE2EEKeyRecord;
    }
  } catch {
    // 读取存储异常时降级到内存记录
  }
  return memoryKeyRecords.get(uid) || null;
}

/**
 * 获取当前活跃用户的本地密钥记录
 */
export function getActiveKeyRecord(): StoredE2EEKeyRecord | null {
  if (typeof window === 'undefined') return null;
  let activeUid: string | null = null;
  try {
    activeUid = window.localStorage.getItem(ACTIVE_UID_KEY);
  } catch {}
  activeUid = activeUid || memoryActiveUid;
  if (!activeUid) return null;
  return getLocalKeyRecord(activeUid);
}

/**
 * 检查当前设备是否存在指定 UID 的本地私钥
 */
export function hasLocalPrivateKey(uid: string): boolean {
  const record = getLocalKeyRecord(uid);
  return Boolean(record && record.privateKeyPkcs8);
}

/**
 * 载入或恢复指定 UID 的活跃 CryptoKeyPair 及历史密钥环实例 (严格校验公钥与历史密钥数量防陈旧命中)
 */
export async function loadActiveCryptoKeys(uid: string): Promise<MemoryCachedKey | null> {
  const record = getLocalKeyRecord(uid);
  if (!record || !record.privateKeyPkcs8 || !record.publicKey) {
    if (activeMemoryKeyCache?.uid === uid) {
      activeMemoryKeyCache = null;
    }
    return null;
  }

  const normActivePub = normalizeBase64Key(record.publicKey);
  const prevEntries = Array.isArray(record.previousKeys) ? record.previousKeys : [];

  if (
    activeMemoryKeyCache &&
    activeMemoryKeyCache.uid === uid &&
    activeMemoryKeyCache.publicKeyBase64 === normActivePub &&
    activeMemoryKeyCache.previousKeysCount === prevEntries.length
  ) {
    return activeMemoryKeyCache;
  }

  const [privateKey, publicKey] = await Promise.all([
    importPrivateKey(record.privateKeyPkcs8),
    importPublicKey(normActivePub)
  ]);

  const historicalKeys = new Map<string, CryptoKey>();
  for (const item of prevEntries) {
    const hPub = normalizeBase64Key(item?.publicKey);
    const hPriv = normalizeBase64Key(item?.privateKeyPkcs8);
    if (!hPub || !hPriv || hPub === normActivePub) continue;
    try {
      const importedPriv = await importPrivateKey(hPriv);
      historicalKeys.set(hPub, importedPriv);
    } catch {
      // 忽略损坏的单条历史私钥
    }
  }

  activeMemoryKeyCache = {
    uid,
    privateKey,
    publicKey,
    publicKeyBase64: normActivePub,
    fingerprint: record.publicKeyFingerprint,
    historicalKeys,
    previousKeysCount: prevEntries.length
  };

  return activeMemoryKeyCache;
}

/**
 * 按目标公钥优先级返回当前账号全部可用候选私钥（优先精确匹配消息头公钥，其次活跃密钥与其余历史轮换密钥）
 */
export async function getAllCandidatePrivateKeys(
  uid: string,
  preferredMyPubBase64?: string | null
): Promise<Array<{ publicKeyBase64: string; privateKey: CryptoKey; isExactMatch: boolean }>> {
  const myKeys = await loadActiveCryptoKeys(uid);
  if (!myKeys) return [];

  const targetPub = normalizeBase64Key(preferredMyPubBase64);
  const candidates: Array<{ publicKeyBase64: string; privateKey: CryptoKey; isExactMatch: boolean }> = [];
  const seen = new Set<string>();

  if (targetPub) {
    if (myKeys.publicKeyBase64 === targetPub) {
      candidates.push({
        publicKeyBase64: myKeys.publicKeyBase64,
        privateKey: myKeys.privateKey,
        isExactMatch: true
      });
      seen.add(myKeys.publicKeyBase64);
    } else if (myKeys.historicalKeys.has(targetPub)) {
      candidates.push({
        publicKeyBase64: targetPub,
        privateKey: myKeys.historicalKeys.get(targetPub)!,
        isExactMatch: true
      });
      seen.add(targetPub);
    }
  }

  if (!seen.has(myKeys.publicKeyBase64)) {
    candidates.push({
      publicKeyBase64: myKeys.publicKeyBase64,
      privateKey: myKeys.privateKey,
      isExactMatch: false
    });
    seen.add(myKeys.publicKeyBase64);
  }

  myKeys.historicalKeys.forEach((privKey, pubKey) => {
    if (!seen.has(pubKey)) {
      candidates.push({
        publicKeyBase64: pubKey,
        privateKey: privKey,
        isExactMatch: false
      });
      seen.add(pubKey);
    }
  });

  return candidates;
}

/**
 * 用户退出登录时彻底清理内存缓存及本地缓存私钥/PIN 解锁态，杜绝共享浏览器残留私钥泄露
 */
export function clearActiveCryptoCache(): void {
  activeMemoryKeyCache = null;
  pendingKeysMemory = null;
  memoryKeyRecords.clear();
  memoryActiveUid = null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(ACTIVE_UID_KEY);
      const localKeysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith(STORAGE_PREFIX)) {
          localKeysToRemove.push(k);
        }
      }
      for (const k of localKeysToRemove) {
        window.localStorage.removeItem(k);
      }
    } catch {
      // 忽略存储清理异常
    }
    try {
      window.sessionStorage.removeItem(PENDING_STORAGE_KEY);
      const sessionKeysToRemove: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const k = window.sessionStorage.key(i);
        if (k && k.startsWith(PIN_UNLOCK_PREFIX)) {
          sessionKeysToRemove.push(k);
        }
      }
      for (const k of sessionKeysToRemove) {
        window.sessionStorage.removeItem(k);
      }
    } catch {
      // 忽略会话清理异常
    }
    window.dispatchEvent(new CustomEvent('xcampus-crypto-cache-cleared'));
  }
}

/**
 * 彻底移除本地旧密钥记录（用于忘记 PIN 码强制重置密钥与清空历史会话）
 */
export function removeLocalKeyRecord(uid: string): void {
  activeMemoryKeyCache = null;
  if (uid) {
    memoryKeyRecords.delete(uid);
    if (memoryActiveUid === uid) memoryActiveUid = null;
  }
  if (typeof window === 'undefined' || !uid) return;
  try {
    window.localStorage.removeItem(`${STORAGE_PREFIX}${uid}`);
    window.localStorage.removeItem(ACTIVE_UID_KEY);
  } catch {
    // 忽略
  }
}

/**
 * 注册流程协同：Step 1 成功后预生成 ECDH 密钥对并暂存
 */
export async function prepareRegistrationCryptoKeys(assignedUid: string): Promise<PendingRegistrationKeys> {
  const keyPair = await generateEcdhKeypair();
  const [publicKey, privateKeyPkcs8] = await Promise.all([
    exportPublicKey(keyPair.publicKey),
    exportPrivateKey(keyPair.privateKey)
  ]);
  const publicKeyFingerprint = await calculateFingerprint(publicKey);

  pendingKeysMemory = {
    uid: assignedUid,
    publicKey,
    publicKeyFingerprint,
    privateKeyPkcs8
  };

  if (typeof window !== 'undefined') 
    try {
      window.sessionStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(pendingKeysMemory));
    } catch {
      // 容错忽略
    }

  return pendingKeysMemory;
}

/**
 * 获取待提交的密钥注入参数 (供 Step 2 请求体组装，同步加密托管免密自动保险箱，杜绝换设备丢钥)
 */
export function getPendingRegistrationPublicKey(assignedUid: string): PendingRegistrationKeys | null {
  if (pendingKeysMemory && pendingKeysMemory.uid === assignedUid) 
    return pendingKeysMemory;

  if (typeof window !== 'undefined') 
    try {
      const raw = window.sessionStorage.getItem(PENDING_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as PendingRegistrationKeys;
        if (parsed.uid === assignedUid) {
          pendingKeysMemory = parsed;
          return parsed;
        }
      }
    } catch {
      // 容错忽略
    }

  return null;
}

/**
 * Step 2 注册落库成功后正式持久化私钥至 localStorage 并激活内存态缓存
 */
export async function commitRegistrationCryptoKeys(assignedUid: string, account?: string): Promise<void> {
  let pending = pendingKeysMemory;
  if (!pending || pending.uid !== assignedUid) 
    if (typeof window !== 'undefined') 
      try {
        const raw = window.sessionStorage.getItem(PENDING_STORAGE_KEY);
        if (raw) pending = JSON.parse(raw) as PendingRegistrationKeys;
      } catch {
        // 容错忽略
      }

  if (!pending || pending.uid !== assignedUid) {
    console.warn('[E2EE] No matching pending keys found to commit for UID:', assignedUid);
    return;
  }

  const record: StoredE2EEKeyRecord = {
    version: 1,
    uid: assignedUid,
    account,
    publicKey: pending.publicKey,
    publicKeyFingerprint: pending.publicKeyFingerprint,
    privateKeyPkcs8: pending.privateKeyPkcs8,
    previousKeys: [],
    createdAt: Date.now()
  };

  saveLocalKeyRecord(record);
  await loadActiveCryptoKeys(assignedUid);

  pendingKeysMemory = null;
  if (typeof window !== 'undefined') 
    window.sessionStorage.removeItem(PENDING_STORAGE_KEY);
}

/**
 * 导出用户私钥备份包对象（含历史轮换密钥环）
 */
export function exportKeyBackupBundle(uid: string): E2EEBackupBundle {
  const record = getLocalKeyRecord(uid);
  if (!record) 
    throw new Error('未找到当前用户的本地密钥记录，无法导出');

  return {
    xcampus_backup: true,
    type: 'e2ee_private_key_backup',
    version: 2,
    uid: record.uid,
    account: record.account,
    publicKey: record.publicKey,
    fingerprint: record.publicKeyFingerprint,
    privateKeyPkcs8: record.privateKeyPkcs8,
    previousKeys: record.previousKeys || [],
    exportedAt: Date.now()
  };
}

/**
 * 便携式密文备份码 (格式: XCBACKUP- + Base64(JSON))
 */
export function exportArmoredBackupCode(uid: string): string {
  const bundle = exportKeyBackupBundle(uid);
  const jsonStr = JSON.stringify(bundle);
  const encoded = bufferToBase64(new TextEncoder().encode(jsonStr));
  return `XCBACKUP-${encoded}`;
}

/**
 * 触发浏览器端下载备份 JSON 文件
 */
export function downloadKeyBackupFile(uid: string): void {
  if (typeof window === 'undefined') return;
  const bundle = exportKeyBackupBundle(uid);
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `xcampus-e2ee-key-${uid}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * 将本地活跃密钥及历史密钥环同步至服务端免 PIN 保险箱
 */
export async function syncLocalKeysToAutoVault(
  uid: string,
  forceRotate = false
): Promise<void> {
  if (!uid || typeof window === 'undefined') return;
  const rec = getLocalKeyRecord(uid);
  if (!rec || !rec.privateKeyPkcs8 || !rec.publicKey) return;

  try {
    const res = await fetch('/api/users/e2ee-pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        action: 'sync_auto_key',
        privateKeyPkcs8: rec.privateKeyPkcs8,
        publicKey: rec.publicKey,
        publicKeyFingerprint: rec.publicKeyFingerprint,
        previousKeys: rec.previousKeys || [],
        forceRotate
      })
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data?.success && data.publicKey && data.autoPrivateKey) {
      const serverPub = normalizeBase64Key(data.publicKey);
      const serverPriv = normalizeBase64Key(data.autoPrivateKey);
      const mergedPrev = mergeClientKeyHistory(
        rec.previousKeys,
        [
          ...(normalizeBase64Key(rec.publicKey) !== serverPub
            ? [{ publicKey: rec.publicKey, privateKeyPkcs8: rec.privateKeyPkcs8, addedAt: rec.createdAt }]
            : []),
          ...(Array.isArray(data.previousKeys) ? data.previousKeys : [])
        ],
        serverPub
      );
      if (
        serverPub !== normalizeBase64Key(rec.publicKey) ||
        mergedPrev.length !== (rec.previousKeys?.length || 0)
      ) {
        saveLocalKeyRecord(
          {
            version: 2,
            uid,
            account: rec.account,
            publicKey: serverPub,
            publicKeyFingerprint:
              data.publicKeyFingerprint || (await calculateFingerprint(serverPub)),
            privateKeyPkcs8: serverPriv,
            previousKeys: mergedPrev,
            createdAt: Date.now()
          },
          { replaceHistory: true }
        );
        await loadActiveCryptoKeys(uid);
      }
    }
  } catch {
    // 忽略弱网同步异常
  }
}

/**
 * 导入并恢复用户密钥 (支持导入当前活跃密钥或历史旧设备备份密钥并自动并入密钥环解锁旧消息)
 */
export async function importAndRestoreKeyBackup(
  rawInput: string | Record<string, unknown>,
  expectedUid: string
): Promise<{ success: boolean; fingerprint: string }> {
  let bundle: E2EEBackupBundle;

  try {
    if (typeof rawInput === 'string') {
      const trimmed = rawInput.trim();
      if (trimmed.startsWith('XCBACKUP-')) {
        const base64Part = trimmed.slice('XCBACKUP-'.length);
        const buffer = base64ToBuffer(base64Part);
        const decodedJson = new TextDecoder().decode(buffer);
        bundle = JSON.parse(decodedJson) as E2EEBackupBundle;
      } else 
        bundle = JSON.parse(trimmed) as E2EEBackupBundle;
    } else 
      bundle = rawInput as unknown as E2EEBackupBundle;
  } catch {
    throw new Error('备份数据解析失败，请确保格式正确');
  }

  if (!bundle || !bundle.xcampus_backup || bundle.type !== 'e2ee_private_key_backup') 
    throw new Error('无效的 JW 密钥备份文件');

  if (String(bundle.uid) !== String(expectedUid)) 
    throw new Error(`密钥归属用户 (@${bundle.uid}) 与当前登录账号 (@${expectedUid}) 不匹配`);

  const normBundlePub = normalizeBase64Key(bundle.publicKey);
  const normBundlePriv = normalizeBase64Key(bundle.privateKeyPkcs8);

  try {
    await importPrivateKey(normBundlePriv);
    await importPublicKey(normBundlePub);
  } catch {
    throw new Error('私钥或公钥数据损坏，无法通过 Web Crypto 校验');
  }

  const calculatedFp = await calculateFingerprint(normBundlePub);

  // 先尝试与服务端同步最新活跃密钥状态
  await ensureGlobalE2EEKeySync(expectedUid, bundle.account, true).catch(() => {});

  let serverPub = '';
  try {
    const res = await fetch(`/api/users/${expectedUid}/public-key`);
    if (res.ok) {
      const serverData = (await res.json()) as { publicKey?: string };
      serverPub = normalizeBase64Key(serverData.publicKey);
    }
  } catch {
    // 忽略网络异常
  }

  const existingLocal = getLocalKeyRecord(expectedUid);
  const hasActiveServerMatch = Boolean(
    serverPub &&
      serverPub !== normBundlePub &&
      existingLocal?.publicKey &&
      existingLocal?.privateKeyPkcs8 &&
      normalizeBase64Key(existingLocal.publicKey) === serverPub
  );

  if (hasActiveServerMatch && existingLocal) {
    // 导入的是旧设备历史密钥：保留当前活跃密钥不变，将导入的旧密钥无损并入 previousKeys 解锁全部旧聊天！
    const mergedPrev = mergeClientKeyHistory(
      existingLocal.previousKeys,
      [
        {
          publicKey: normBundlePub,
          privateKeyPkcs8: normBundlePriv,
          addedAt: bundle.exportedAt || Date.now()
        },
        ...(Array.isArray(bundle.previousKeys) ? bundle.previousKeys : [])
      ],
      existingLocal.publicKey
    );
    saveLocalKeyRecord(
      {
        ...existingLocal,
        previousKeys: mergedPrev
      },
      { replaceHistory: true }
    );
    await loadActiveCryptoKeys(expectedUid);
    await syncLocalKeysToAutoVault(expectedUid, false);
    return { success: true, fingerprint: calculatedFp };
  }

  const record: StoredE2EEKeyRecord = {
    version: 2,
    uid: String(expectedUid),
    account: bundle.account || existingLocal?.account,
    publicKey: normBundlePub,
    publicKeyFingerprint: calculatedFp,
    privateKeyPkcs8: normBundlePriv,
    previousKeys: bundle.previousKeys || [],
    createdAt: bundle.exportedAt ?? Date.now()
  };

  saveLocalKeyRecord(record);
  await loadActiveCryptoKeys(expectedUid);
  await syncLocalKeysToAutoVault(expectedUid, Boolean(serverPub && serverPub !== normBundlePub));

  return { success: true, fingerprint: calculatedFp };
}

/**
 * 导入群组共享 256 位 AES-GCM 对称密钥 (格式: GROUP_KEY:<base64> 或 32 字节 Base64)
 */
export async function importGroupAesKey(keyStr: string): Promise<CryptoKey> {
  const subtle = getSubtle();
  const base64 = keyStr.startsWith('GROUP_KEY:') ? keyStr.slice('GROUP_KEY:'.length) : keyStr;
  const rawBuffer = base64ToBuffer(base64);
  return await subtle.importKey(
    'raw',
    rawBuffer,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * 派生用于对称加密的 256 位 AES-GCM 共享密钥 (ECDH + AES-256-GCM)
 */
export async function deriveSharedKey(
  localPrivateKey: CryptoKey,
  peerPublicKey: CryptoKey
): Promise<CryptoKey> {
  const subtle = getSubtle();
  return await subtle.deriveKey(
    { name: 'ECDH', public: peerPublicKey },
    localPrivateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * 使用 AES-256-GCM 加密明文字符串
 */
export async function encryptMessage(
  sharedKey: CryptoKey,
  plaintext: string
): Promise<{ ciphertext: string; iv: string }> {
  const subtle = getSubtle();
  const iv = getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);

  const ciphertextBuffer = (await subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    sharedKey,
    encoded
  )) as ArrayBuffer;

  return {
    ciphertext: bufferToBase64(ciphertextBuffer),
    iv: bufferToBase64(iv)
  };
}

/**
 * 使用 AES-256-GCM 解密密文还原原始明文
 */
export async function decryptMessage(
  sharedKey: CryptoKey,
  ciphertextBase64: string,
  ivBase64: string
): Promise<string> {
  const subtle = getSubtle();
  const ciphertextBuffer = base64ToBuffer(ciphertextBase64);
  const ivBuffer = base64ToBuffer(ivBase64);

  const decryptedBuffer = (await subtle.decrypt(
    { name: 'AES-GCM', iv: ivBuffer, tagLength: 128 },
    sharedKey,
    ciphertextBuffer
  )) as ArrayBuffer;

  return new TextDecoder().decode(decryptedBuffer);
}

const PIN_UNLOCK_PREFIX = 'xcampus_e2ee_pin_unlocked_';

/**
 * 检查当前浏览器会话是否已通过 PIN 解锁加密通信
 */
export function isPinSessionUnlocked(uid?: string): boolean {
  if (!uid || typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(`${PIN_UNLOCK_PREFIX}${uid}`) === '1';
  } catch {
    return false;
  }
}

/**
 * 设置当前浏览器会话的 PIN 解锁状态
 */
export function setPinSessionUnlocked(uid: string, unlocked: boolean): void {
  if (!uid || typeof window === 'undefined') return;
  try {
    if (unlocked) {
      window.sessionStorage.setItem(`${PIN_UNLOCK_PREFIX}${uid}`, '1');
    } else {
      window.sessionStorage.removeItem(`${PIN_UNLOCK_PREFIX}${uid}`);
    }
  } catch {
    // 忽略
  }
}

export const PIN_PBKDF2_ITERATIONS = 600_000;
const PIN_PBKDF2_PREFIX = 'pbkdf2$';

/**
 * 从用户 PIN 码与盐值派生 256-bit AES-GCM 密钥与独立服务端校验摘要：
 * - 新设 PIN 采用标准 PBKDF2-HMAC-SHA256（600,000 轮，512-bit 输出双通道隔离派生 aesKey 与 pinHash）
 * - 平滑兼容旧版无前缀 2048 轮 SHA-256 存量用户解锁与迁移
 */
export async function derivePinKeyAndHash(
  pin: string,
  saltSpec: string
): Promise<{ aesKey: CryptoKey; pinHash: string }> {
  const subtle = getSubtle();
  const encoder = new TextEncoder();
  const pinBytes = encoder.encode(pin.trim());
  const trimmedSalt = String(saltSpec || '').trim();

  if (trimmedSalt.startsWith(PIN_PBKDF2_PREFIX)) {
    const parts = trimmedSalt.split('$');
    if (parts.length !== 3) {
      throw new Error('无效的 PIN 密钥派生参数');
    }
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 2_000_000) {
      throw new Error('PIN PBKDF2 迭代轮数超出安全范围');
    }
    const saltBytes = new Uint8Array(base64ToBuffer(parts[2]));
    if (saltBytes.length < 12) {
      throw new Error('PIN 盐值长度不足');
    }

    const baseKey = await subtle.importKey(
      'raw',
      pinBytes,
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const derivedBits = await subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: saltBytes,
        iterations,
        hash: 'SHA-256'
      },
      baseKey,
      512
    );
    const derivedBytes = new Uint8Array(derivedBits);
    const rawKeyBytes = derivedBytes.subarray(0, 32);
    const verifierMaterial = new Uint8Array(33);
    verifierMaterial.set(derivedBytes.subarray(32, 64), 0);
    verifierMaterial[32] = 0x02;
    const pinHashBuf = await subtle.digest('SHA-256', verifierMaterial);

    const aesKey = await subtle.importKey(
      'raw',
      rawKeyBytes,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
    return {
      aesKey,
      pinHash: bufferToBase64(pinHashBuf)
    };
  }

  // 兼容旧版 2048 轮存量 PIN 用户验证与平滑迁移
  const saltBytes = new Uint8Array(base64ToBuffer(trimmedSalt));
  let current = new Uint8Array(pinBytes.length + saltBytes.length);
  current.set(pinBytes, 0);
  current.set(saltBytes, pinBytes.length);

  for (let i = 0; i < 2048; i++) {
    const roundInput = new Uint8Array(current.length + saltBytes.length + 2);
    roundInput.set(current, 0);
    roundInput.set(saltBytes, current.length);
    roundInput[current.length + saltBytes.length] = (i >> 8) & 0xff;
    roundInput[current.length + saltBytes.length + 1] = i & 0xff;
    const digestBuf = await subtle.digest('SHA-256', roundInput);
    current = new Uint8Array(digestBuf);
  }

  const keySeed = new Uint8Array(current.length + 1);
  keySeed.set(current, 0);
  keySeed[current.length] = 0x01;
  const rawKeyBuf = await subtle.digest('SHA-256', keySeed);

  const hashSeed = new Uint8Array(current.length + 1);
  hashSeed.set(current, 0);
  hashSeed[current.length] = 0x02;
  const pinHashBuf = await subtle.digest('SHA-256', hashSeed);

  const aesKey = await subtle.importKey(
    'raw',
    rawKeyBuf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  return {
    aesKey,
    pinHash: bufferToBase64(pinHashBuf)
  };
}

/**
 * 使用用户设置的 PIN 码（600,000 轮 PBKDF2-HMAC-SHA256）加密本地私钥
 */
export async function encryptPrivateKeyWithPin(
  privateKeyPkcs8: string,
  pin: string
): Promise<{
  encryptedPrivateKey: string;
  iv: string;
  salt: string;
  pinHash: string;
}> {
  const saltBytes = getRandomValues(new Uint8Array(16));
  const salt = `${PIN_PBKDF2_PREFIX}${PIN_PBKDF2_ITERATIONS}$${bufferToBase64(saltBytes)}`;
  const { aesKey, pinHash } = await derivePinKeyAndHash(pin, salt);
  const { ciphertext: encryptedPrivateKey, iv } = await encryptMessage(
    aesKey,
    privateKeyPkcs8
  );
  return {
    encryptedPrivateKey,
    iv,
    salt,
    pinHash
  };
}

/**
 * 通过服务端 POST /api/users/e2ee-pin (action: 'unlock') 原子验密获取加密载荷并在本机解密私钥
 */
export async function unlockPinVaultFromServer(
  pin: string,
  initialSalt?: string | null
): Promise<{
  privateKeyPkcs8: string;
  pinHash: string;
  salt: string;
  publicKey: string | null;
  publicKeyFingerprint: string | null;
}> {
  let activeSalt = typeof initialSalt === 'string' ? initialSalt.trim() : '';
  if (!activeSalt) {
    const metaRes = await fetch('/api/users/e2ee-pin', { credentials: 'include' });
    const metaData = await metaRes.json().catch(() => ({}));
    if (!metaRes.ok || !metaData.success) {
      throw new Error(metaData.error || '无法读取加密通信状态，请稍后再试');
    }
    if (metaData.pinLocked) {
      const waitSec = Number(metaData.retryAfterSeconds) || 60;
      throw new Error(metaData.error || `PIN 验证失败次数过多，请 ${waitSec} 秒后再试`);
    }
    activeSalt = typeof metaData.salt === 'string' ? metaData.salt.trim() : '';
    if (!activeSalt) {
      throw new Error('未获取到 PIN 验证盐值，请刷新页面后重试');
    }
  }

  const { aesKey, pinHash } = await derivePinKeyAndHash(pin, activeSalt);
  const unlockRes = await fetch('/api/users/e2ee-pin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      action: 'unlock',
      pinHash
    })
  });
  const unlockData = await unlockRes.json().catch(() => ({}));
  if (
    !unlockRes.ok ||
    !unlockData.success ||
    !unlockData.encryptedPrivateKey ||
    !unlockData.iv
  ) {
    throw new Error(unlockData.error || 'PIN 码错误，无法解锁加密通信私钥');
  }

  try {
    const privateKeyPkcs8 = await decryptMessage(
      aesKey,
      String(unlockData.encryptedPrivateKey),
      String(unlockData.iv)
    );
    return {
      privateKeyPkcs8,
      pinHash,
      salt: String(unlockData.salt || activeSalt),
      publicKey: unlockData.publicKey || null,
      publicKeyFingerprint: unlockData.publicKeyFingerprint || null
    };
  } catch {
    throw new Error('PIN 码错误，无法解锁加密通信私钥');
  }
}

/**
 * 使用用户输入的 PIN 码解密还原私钥（当 GET 不再裸发密文载荷时自动走服务端原子验密）
 */
export async function decryptPrivateKeyWithPin(
  encryptedPrivateKey: string,
  iv: string,
  salt: string,
  pin: string
): Promise<string> {
  if (!encryptedPrivateKey || !iv) {
    const unlocked = await unlockPinVaultFromServer(pin, salt);
    return unlocked.privateKeyPkcs8;
  }
  const { aesKey } = await derivePinKeyAndHash(pin, salt);
  try {
    return await decryptMessage(aesKey, encryptedPrivateKey, iv);
  } catch {
    throw new Error('PIN 码错误，无法解锁加密通信私钥');
  }
}

/**
 * 校验用户输入的当前 PIN 码并同时返回解密后的私钥与 PIN 哈希（用于设置中修改或手动关闭 PIN 码）
 */
export async function decryptPrivateKeyAndHashWithPin(
  encryptedPrivateKey: string,
  iv: string,
  salt: string,
  pin: string
): Promise<{ privateKeyPkcs8: string; pinHash: string }> {
  if (!encryptedPrivateKey || !iv) {
    const unlocked = await unlockPinVaultFromServer(pin, salt);
    return {
      privateKeyPkcs8: unlocked.privateKeyPkcs8,
      pinHash: unlocked.pinHash
    };
  }
  const { aesKey, pinHash } = await derivePinKeyAndHash(pin, salt);
  try {
    const privateKeyPkcs8 = await decryptMessage(aesKey, encryptedPrivateKey, iv);
    return { privateKeyPkcs8, pinHash };
  } catch {
    throw new Error('PIN 码错误，无法解锁加密通信私钥');
  }
}

/**
 * 当 PIN 码默认关闭（pinEnabled = false）时，双向合并同步本机与服务端端到端密钥及历史密钥环，杜绝多端覆盖丢钥
 */
export async function ensurePinFreeE2EEKeys(
  uid: string,
  account: string | undefined,
  vaultData: {
    pinEnabled?: boolean;
    hasPin?: boolean;
    autoPrivateKey?: string | null;
    previousKeys?: HistoricalKeyPairEntry[];
    publicKey?: string | null;
    publicKeyFingerprint?: string | null;
  }
): Promise<void> {
  if (!uid || typeof window === 'undefined') return;
  if (vaultData.pinEnabled) return;

  const localRec = getLocalKeyRecord(uid);
  const hasRealLocal = Boolean(
    localRec?.privateKeyPkcs8 &&
      localRec?.publicKey &&
      localRec.deviceLabel !== 'Pre-Seeded Campus Key'
  );
  const localPub = hasRealLocal ? normalizeBase64Key(localRec!.publicKey) : '';
  const serverPub = normalizeBase64Key(vaultData.publicKey);
  const serverPriv = normalizeBase64Key(vaultData.autoPrivateKey);
  const serverHistory = Array.isArray(vaultData.previousKeys) ? vaultData.previousKeys : [];

  // 情况 1：服务端已托管有效的免 PIN 主私钥（可同时合并本机可能残留的旧注册私钥至历史密钥环自愈）
  if (serverPriv && serverPub) {
    const localDisplaced = Boolean(hasRealLocal && localPub !== serverPub);
    const mergedPrev = mergeClientKeyHistory(
      localRec?.previousKeys,
      [
        ...(localDisplaced
          ? [
              {
                publicKey: localPub,
                privateKeyPkcs8: localRec!.privateKeyPkcs8,
                addedAt: localRec!.createdAt
              }
            ]
          : []),
        ...serverHistory
      ],
      serverPub
    );

    const serverHistorySet = new Set(
      serverHistory.map((k) => normalizeBase64Key(k.publicKey)).filter(Boolean)
    );
    const hasUnsyncedHistoryForServer =
      localDisplaced || mergedPrev.some((k) => !serverHistorySet.has(k.publicKey));

    const needsLocalWrite =
      !hasRealLocal ||
      localPub !== serverPub ||
      mergedPrev.length !== (localRec?.previousKeys?.length || 0);

    if (needsLocalWrite) {
      const fp = vaultData.publicKeyFingerprint || (await calculateFingerprint(serverPub));
      saveLocalKeyRecord(
        {
          version: 2,
          uid,
          account: account || localRec?.account,
          publicKey: serverPub,
          publicKeyFingerprint: fp,
          privateKeyPkcs8: serverPriv,
          previousKeys: mergedPrev,
          createdAt: Date.now()
        },
        { replaceHistory: true }
      );
    }

    try {
      await loadActiveCryptoKeys(uid);
    } catch {
      // 若原本地记录损坏导致载入失败，直接用服务端有效密钥覆盖自愈
      const fp = vaultData.publicKeyFingerprint || (await calculateFingerprint(serverPub));
      saveLocalKeyRecord(
        {
          version: 2,
          uid,
          account: account || localRec?.account,
          publicKey: serverPub,
          publicKeyFingerprint: fp,
          privateKeyPkcs8: serverPriv,
          previousKeys: mergedPrev,
          createdAt: Date.now()
        },
        { replaceHistory: true }
      );
      await loadActiveCryptoKeys(uid);
    }

    if (hasUnsyncedHistoryForServer) {
      await syncLocalKeysToAutoVault(uid, false);
    }
    if (needsLocalWrite) {
      window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid } }));
    }
    return;
  }

  // 情况 2：服务端尚无免 PIN 托管私钥（如历史老注册账号），但当前设备本地存有真实私钥 -> 立即上云备份自愈
  if (hasRealLocal && localRec) {
    try {
      const mergedPrev = mergeClientKeyHistory(localRec.previousKeys, serverHistory, localPub);
      if (mergedPrev.length !== (localRec.previousKeys?.length || 0)) {
        saveLocalKeyRecord(
          {
            ...localRec,
            account: account || localRec.account,
            previousKeys: mergedPrev
          },
          { replaceHistory: true }
        );
      }
      await loadActiveCryptoKeys(uid);
      await syncLocalKeysToAutoVault(uid, false);
      return;
    } catch (corruptErr) {
      console.warn('[E2EE] Local private key corrupted during pin-free sync, regenerating:', corruptErr);
      removeLocalKeyRecord(uid);
    }
  }

  // 情况 3：若为系统预置演示账号且服务端公钥即为预置种子公钥，载入预置密钥并同步托管
  if (SEEDED_DEMO_UIDS.has(String(uid))) {
    const seeded = await getSeededFallbackCryptoKey();
    if (seeded && (!serverPub || serverPub === seeded.publicKeyBase64)) {
      saveLocalKeyRecord(
        {
          version: 2,
          uid: String(uid),
          account,
          publicKey: seeded.publicKeyBase64,
          publicKeyFingerprint: seeded.fingerprint,
          privateKeyPkcs8: seeded.pkcs8Base64,
          previousKeys: serverHistory,
          createdAt: Date.now(),
          deviceLabel: 'Pre-Seeded Campus Key'
        },
        { replaceHistory: true }
      );
      await loadActiveCryptoKeys(uid);
      await syncLocalKeysToAutoVault(uid, false);
      window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid } }));
      return;
    }
  }

  // 情况 4：本地与服务端均无可用私钥（全新设备且旧设备尚未上云同步）：生成新密钥对并同步
  const pair = await generateEcdhKeypair();
  const [pubKey, privKey] = await Promise.all([
    exportPublicKey(pair.publicKey),
    exportPrivateKey(pair.privateKey)
  ]);
  const fp = await calculateFingerprint(pubKey);
  saveLocalKeyRecord(
    {
      version: 2,
      uid,
      account,
      publicKey: pubKey,
      publicKeyFingerprint: fp,
      privateKeyPkcs8: privKey,
      previousKeys: serverHistory,
      createdAt: Date.now()
    },
    { replaceHistory: true }
  );
  await loadActiveCryptoKeys(uid);
  await syncLocalKeysToAutoVault(uid, false);
  window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid } }));
}

/**
 * 全局静默密钥自愈同步器（供 AuthContext 登录态就绪及解密重试时调用，无需用户先打开私信页即可自动上云备份注册私钥）
 */
export async function ensureGlobalE2EEKeySync(
  uid: string,
  account?: string,
  force = false
): Promise<void> {
  if (!uid || typeof window === 'undefined') return;
  initCrossOriginKeyRecoveryBridge();
  const now = Date.now();
  const lastAt = lastAutoSyncAtMap.get(uid) || 0;
  if (!force && now - lastAt < 30000) return;

  const existingPromise = inflightAutoSyncMap.get(uid);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    try {
      lastAutoSyncAtMap.set(uid, Date.now());
      const res = await fetch('/api/users/e2ee-pin', { credentials: 'include' });
      if (!res.ok) {
        lastAutoSyncAtMap.delete(uid);
        return;
      }
      const data = await res.json();
      if (data?.success && !data.pinEnabled) {
        await ensurePinFreeE2EEKeys(uid, account, data);
      }
    } catch {
      // 网络失败时清除节流时间戳，允许用户发消息时立即重试同步
      lastAutoSyncAtMap.delete(uid);
    } finally {
      inflightAutoSyncMap.delete(uid);
    }
  })();

  inflightAutoSyncMap.set(uid, task);
  return task;
}

let crossOriginBridgeInitialized = false;

/**
 * 显式受信任备份导入辅助（不再接受无签名 URL Hash 或裸 IP postMessage 自动注入）
 */
export async function absorbMigratedKeyRecords(rawRecords: unknown): Promise<boolean> {
  if (typeof window === 'undefined' || !Array.isArray(rawRecords) || rawRecords.length === 0) {
    return false;
  }

  let anyMerged = false;
  const affectedUids: string[] = [];
  const activeUid = window.localStorage.getItem(ACTIVE_UID_KEY);
  if (!activeUid) {
    return false;
  }

  for (const item of rawRecords) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as {
      uid?: string;
      account?: string;
      publicKey?: string;
      privateKeyPkcs8?: string;
      previousKeys?: HistoricalKeyPairEntry[];
      createdAt?: number;
    };
    const uid = String(rec.uid || '').trim();
    if (!uid || uid !== activeUid) continue;
    const migPub = normalizeBase64Key(rec.publicKey);
    const migPriv = normalizeBase64Key(rec.privateKeyPkcs8);
    if (!migPub || !migPriv) continue;

    try {
      await importPrivateKey(migPriv);
      await importPublicKey(migPub);
    } catch {
      continue;
    }

    const existing = getLocalKeyRecord(uid);
    if (existing && existing.publicKey && existing.privateKeyPkcs8) {
      const currPub = normalizeBase64Key(existing.publicKey);
      const mergedPrev = mergeClientKeyHistory(
        existing.previousKeys,
        [
          ...(migPub !== currPub
            ? [{ publicKey: migPub, privateKeyPkcs8: migPriv, addedAt: rec.createdAt || Date.now() }]
            : []),
          ...(Array.isArray(rec.previousKeys) ? rec.previousKeys : [])
        ],
        currPub
      );
      if (mergedPrev.length !== (existing.previousKeys?.length || 0)) {
        saveLocalKeyRecord(
          {
            ...existing,
            previousKeys: mergedPrev
          },
          { replaceHistory: true }
        );
        anyMerged = true;
        affectedUids.push(uid);
      }
    }
  }

  if (anyMerged) {
    for (const uid of affectedUids) {
      if (uid === activeUid) {
        await loadActiveCryptoKeys(uid);
        await syncLocalKeysToAutoVault(uid, false);
        window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid } }));
      }
    }
  }

  return anyMerged;
}

/**
 * 已移除无签名 #xc_e2ee_mig URL Hash 密钥注入与裸 IP 跨源信任桥（仅做地址栏残留参数清理，绝不导入未签名载荷）
 */
export function initCrossOriginKeyRecoveryBridge(): void {
  if (typeof window === 'undefined' || crossOriginBridgeInitialized) return;
  crossOriginBridgeInitialized = true;

  try {
    const rawHash = window.location.hash || '';
    if (rawHash.includes('xc_e2ee_mig=')) {
      const cleanHash = rawHash
        .replace(/([#&])xc_e2ee_mig=[A-Za-z0-9\-_+/=]+/g, '')
        .replace(/^&/, '#');
      const nextUrl =
        window.location.pathname +
        window.location.search +
        (cleanHash && cleanHash !== '#' ? cleanHash : '');
      window.history.replaceState(null, '', nextUrl);
    }
  } catch {
    // 忽略地址栏清理异常
  }
}

export async function tryAutoOriginKeyBounceRecovery(_uid: string): Promise<void> {
  // 已下线裸公网 IP 跨源自动回跳逻辑，统一走服务端认证保险箱与本地签名备份恢复
}

export function triggerManualOriginKeyBounce(): void {
  // 已下线裸公网 IP 跨源跳转逻辑
}

if (typeof window !== 'undefined') {
  initCrossOriginKeyRecoveryBridge();
}
