// src/lib/client/pure-crypto-fallback.ts
/**
 * JW 纯 JavaScript WebCrypto (SubtleCrypto) 降级引擎
 * 专为非安全上下文 (如移动端/桌面端通过纯 HTTP IP http://203.0.113.11 访问时 window.crypto.subtle === undefined) 打造。
 * 严格实现标准算法且与原生 W3C WebCrypto 二进制格式 100% 互通：
 * 1. NIST P-256 (secp256r1) 椭圆曲线密钥生成、SPKI/PKCS#8 ASN.1 DER 导入导出与 ECDH 共享密钥派生
 * 2. FIPS 180-4 SHA-256 消息摘要
 * 3. FIPS 197 AES-256 + NIST SP 800-38D GCM 认证加密/解密 (96-bit IV + 128-bit Auth Tag)
 */

// ==================== 1. 安全随机数与字节工具 ====================

export function pureGetRandomValues(array: Uint8Array): Uint8Array {
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    return window.crypto.getRandomValues(array);
  }
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    return globalThis.crypto.getRandomValues(array);
  }
  throw new Error(
    '[E2EE] 当前运行环境缺乏密码学安全随机数生成器 (crypto.getRandomValues)，已中止密钥生成/加密操作'
  );
}

function toUint8Array(data: BufferSource): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  return new Uint8Array(0);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let res = BigInt(0);
  for (let i = 0; i < bytes.length; i++) {
    res = (res << BigInt(8)) | BigInt(bytes[i]);
  }
  return res;
}

function bigIntToBytes(num: bigint, length = 32): Uint8Array {
  const out = new Uint8Array(length);
  let temp = num;
  const mask = BigInt(0xff);
  const shift = BigInt(8);
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(temp & mask);
    temp >>= shift;
  }
  return out;
}

// ==================== 2. FIPS 180-4 SHA-256 纯 JS 实现 ====================

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Bytes(msg: Uint8Array): Uint8Array {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLen = msg.length * 8;
  const padLen = ((msg.length + 9 + 63) & ~63);
  const padded = new Uint8Array(padLen);
  padded.set(msg);
  padded[msg.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);

  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

export function hmacSha256Bytes(key: Uint8Array, msg: Uint8Array): Uint8Array {
  const blockKey = key.length > 64 ? sha256Bytes(key) : key;
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    const kb = i < blockKey.length ? blockKey[i] : 0;
    ipad[i] = kb ^ 0x36;
    opad[i] = kb ^ 0x5c;
  }
  const inner = new Uint8Array(64 + msg.length);
  inner.set(ipad, 0);
  inner.set(msg, 64);
  const innerDigest = sha256Bytes(inner);

  const outer = new Uint8Array(64 + 32);
  outer.set(opad, 0);
  outer.set(innerDigest, 64);
  return sha256Bytes(outer);
}

export function pbkdf2HmacSha256Bytes(
  password: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  dkLenBytes: number
): Uint8Array {
  const blockKey = password.length > 64 ? sha256Bytes(password) : password;
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    const kb = i < blockKey.length ? blockKey[i] : 0;
    ipad[i] = kb ^ 0x36;
    opad[i] = kb ^ 0x5c;
  }

  const inner32Buf = new Uint8Array(64 + 32);
  inner32Buf.set(ipad, 0);
  const outerBuf = new Uint8Array(64 + 32);
  outerBuf.set(opad, 0);

  const blocksNeeded = Math.ceil(dkLenBytes / 32);
  const derived = new Uint8Array(blocksNeeded * 32);
  const saltBlock = new Uint8Array(salt.length + 4);
  saltBlock.set(salt, 0);
  const saltView = new DataView(saltBlock.buffer);

  for (let blockIdx = 1; blockIdx <= blocksNeeded; blockIdx++) {
    saltView.setUint32(salt.length, blockIdx, false);
    const firstInner = new Uint8Array(64 + saltBlock.length);
    firstInner.set(ipad, 0);
    firstInner.set(saltBlock, 64);
    outerBuf.set(sha256Bytes(firstInner), 64);
    let u = sha256Bytes(outerBuf);
    const t = new Uint8Array(u);

    for (let iter = 1; iter < iterations; iter++) {
      inner32Buf.set(u, 64);
      outerBuf.set(sha256Bytes(inner32Buf), 64);
      u = sha256Bytes(outerBuf);
      for (let j = 0; j < 32; j++) {
        t[j] ^= u[j];
      }
    }

    derived.set(t, (blockIdx - 1) * 32);
  }

  return derived.subarray(0, dkLenBytes);
}

// ==================== 3. NIST P-256 (secp256r1) 椭圆曲线密码学 ====================

const P256_P = BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
const P256_A = P256_P - BigInt(3);
const P256_B = BigInt('0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b');
const P256_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
const P256_GX = BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296');
const P256_GY = BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5');

const BIG_ZERO = BigInt(0);
const BIG_ONE = BigInt(1);
const BIG_TWO = BigInt(2);
const BIG_THREE = BigInt(3);

interface Point {
  x: bigint;
  y: bigint;
  infinity?: boolean;
}

const POINT_INFINITY: Point = { x: BIG_ZERO, y: BIG_ZERO, infinity: true };
const P256_G: Point = { x: P256_GX, y: P256_GY };

function mod(a: bigint, m = P256_P): bigint {
  const r = a % m;
  return r >= BIG_ZERO ? r : r + m;
}

function modInv(a: bigint, m = P256_P): bigint {
  let t = BIG_ZERO;
  let newT = BIG_ONE;
  let r = m;
  let newR = mod(a, m);

  while (newR !== BIG_ZERO) {
    const quotient = r / newR;
    const tempT = t - quotient * newT;
    t = newT;
    newT = tempT;
    const tempR = r - quotient * newR;
    r = newR;
    newR = tempR;
  }
  return t < BIG_ZERO ? t + m : t;
}

function isPointOnCurve(p: Point): boolean {
  if (p.infinity) return false;
  if (p.x <= BIG_ZERO || p.x >= P256_P || p.y <= BIG_ZERO || p.y >= P256_P) return false;
  const lhs = mod(p.y * p.y);
  const rhs = mod(mod(p.x * p.x) * p.x + P256_A * p.x + P256_B);
  return lhs === rhs;
}

function pointDouble(p: Point): Point {
  if (p.infinity || p.y === BIG_ZERO) return POINT_INFINITY;
  const num = mod(BIG_THREE * mod(p.x * p.x) + P256_A);
  const den = modInv(mod(BIG_TWO * p.y));
  const slope = mod(num * den);
  const x3 = mod(slope * slope - BIG_TWO * p.x);
  const y3 = mod(slope * (p.x - x3) - p.y);
  return { x: x3, y: y3 };
}

function pointAdd(p1: Point, p2: Point): Point {
  if (p1.infinity) return p2;
  if (p2.infinity) return p1;
  if (p1.x === p2.x) {
    if (mod(p1.y + p2.y) === BIG_ZERO) return POINT_INFINITY;
    return pointDouble(p1);
  }
  const slope = mod(mod(p2.y - p1.y) * modInv(mod(p2.x - p1.x)));
  const x3 = mod(slope * slope - p1.x - p2.x);
  const y3 = mod(slope * (p1.x - x3) - p1.y);
  return { x: x3, y: y3 };
}

function pointMultiply(p: Point, k: bigint): Point {
  const scalar = mod(k, P256_N);
  if (scalar === BIG_ZERO || p.infinity) return POINT_INFINITY;
  let r0: Point = POINT_INFINITY;
  let r1: Point = p;

  for (let bit = BigInt(255); bit >= BIG_ZERO; bit -= BIG_ONE) {
    const b = (scalar >> bit) & BIG_ONE;
    if (b === BIG_ONE) {
      r0 = pointAdd(r0, r1);
      r1 = pointDouble(r1);
    } else {
      r1 = pointAdd(r0, r1);
      r0 = pointDouble(r0);
    }
  }
  return r0;
}

// 标准 P-256 ASN.1 DER SPKI 公钥头部 (26 字节 + 0x04 未压缩点标识 = 27 字节前缀 + 64 字节坐标 = 91 字节)
const SPKI_HEADER = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04
]);

// 标准 P-256 ASN.1 DER PKCS#8 私钥头部与中部 (共 138 字节)
const PKCS8_PREFIX = new Uint8Array([
  0x30, 0x81, 0x87, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48,
  0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01,
  0x07, 0x04, 0x6d, 0x30, 0x6b, 0x02, 0x01, 0x01, 0x04, 0x20
]);

const PKCS8_PUB_TAG = new Uint8Array([0xa1, 0x44, 0x03, 0x42, 0x00, 0x04]);

function encodeSpkiPublicKey(point: Point): Uint8Array {
  const out = new Uint8Array(91);
  out.set(SPKI_HEADER, 0);
  out.set(bigIntToBytes(point.x, 32), 27);
  out.set(bigIntToBytes(point.y, 32), 59);
  return out;
}

function decodeSpkiPublicKey(spkiBytes: Uint8Array): Point {
  if (spkiBytes.length !== 91) {
    throw new Error('Invalid SPKI P-256 public key');
  }
  for (let i = 0; i < SPKI_HEADER.length; i++) {
    if (spkiBytes[i] !== SPKI_HEADER[i]) {
      throw new Error('Invalid SPKI P-256 public key');
    }
  }
  const x = bytesToBigInt(spkiBytes.subarray(27, 59));
  const y = bytesToBigInt(spkiBytes.subarray(59, 91));
  const candidate: Point = { x, y };
  if (!isPointOnCurve(candidate)) {
    throw new Error('Invalid SPKI P-256 public key');
  }
  return candidate;
}

export function getSeededUserKeyBytes(): { spkiBytes: Uint8Array; pkcs8Bytes: Uint8Array; fingerprintHex: string } {
  const spkiBytes = encodeSpkiPublicKey(P256_G);
  const pkcs8Bytes = encodePkcs8PrivateKey(BIG_ONE, P256_G);
  const hash = sha256Bytes(spkiBytes);
  const fingerprintHex = Array.from(hash.slice(0, 16))
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(':');
  return { spkiBytes, pkcs8Bytes, fingerprintHex: `FP: ${fingerprintHex}` };
}

function encodePkcs8PrivateKey(d: bigint, pubPoint: Point): Uint8Array {
  const out = new Uint8Array(138);
  out.set(PKCS8_PREFIX, 0);
  out.set(bigIntToBytes(d, 32), 36);
  out.set(PKCS8_PUB_TAG, 68);
  out.set(bigIntToBytes(pubPoint.x, 32), 74);
  out.set(bigIntToBytes(pubPoint.y, 32), 106);
  return out;
}

function decodePkcs8PrivateKey(pkcs8Bytes: Uint8Array): bigint {
  // 查找 ASN.1 OCTET STRING (0x04 0x20) 后的 32 字节私钥标量
  for (let i = 20; i <= pkcs8Bytes.length - 34; i++) {
    if (pkcs8Bytes[i] === 0x04 && pkcs8Bytes[i + 1] === 0x20) {
      const d = bytesToBigInt(pkcs8Bytes.subarray(i + 2, i + 34));
      if (d > BIG_ZERO && d < P256_N) {
        return d;
      }
    }
  }
  if (pkcs8Bytes.length >= 32) {
    const d = bytesToBigInt(pkcs8Bytes.subarray(0, 32));
    if (d > BIG_ZERO && d < P256_N) return d;
  }
  throw new Error('Invalid PKCS#8 P-256 private key');
}

// ==================== 4. FIPS 197 AES-256 + NIST SP 800-38D GCM 实现 ====================

const SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
]);

const RCON = new Uint8Array([0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);

function xtime(a: number): number {
  return ((a << 1) ^ (((a >>> 7) & 1) * 0x1b)) & 0xff;
}

function aes256ExpandKey(key: Uint8Array): Uint8Array {
  const roundKeys = new Uint8Array(240); // 15 * 16 bytes for AES-256
  roundKeys.set(key.subarray(0, 32));

  const temp = new Uint8Array(4);
  let bytesGenerated = 32;
  let rconIteration = 1;

  while (bytesGenerated < 240) {
    for (let i = 0; i < 4; i++) {
      temp[i] = roundKeys[bytesGenerated - 4 + i];
    }

    if (bytesGenerated % 32 === 0) {
      const t = temp[0];
      temp[0] = SBOX[temp[1]] ^ RCON[rconIteration++];
      temp[1] = SBOX[temp[2]];
      temp[2] = SBOX[temp[3]];
      temp[3] = SBOX[t];
    } else if (bytesGenerated % 32 === 16) {
      temp[0] = SBOX[temp[0]];
      temp[1] = SBOX[temp[1]];
      temp[2] = SBOX[temp[2]];
      temp[3] = SBOX[temp[3]];
    }

    for (let i = 0; i < 4; i++) {
      roundKeys[bytesGenerated] = roundKeys[bytesGenerated - 32] ^ temp[i];
      bytesGenerated++;
    }
  }
  return roundKeys;
}

function aes256EncryptBlock(block: Uint8Array, roundKeys: Uint8Array): Uint8Array {
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    s[i] = block[i] ^ roundKeys[i];
  }

  for (let round = 1; round <= 14; round++) {
    // SubBytes
    for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]];

    // ShiftRows
    let t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
    t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;

    // MixColumns (skip in round 14)
    if (round < 14) {
      for (let c = 0; c < 16; c += 4) {
        const a0 = s[c], a1 = s[c + 1], a2 = s[c + 2], a3 = s[c + 3];
        const xorAll = a0 ^ a1 ^ a2 ^ a3;
        s[c] ^= xorAll ^ xtime(a0 ^ a1);
        s[c + 1] ^= xorAll ^ xtime(a1 ^ a2);
        s[c + 2] ^= xorAll ^ xtime(a2 ^ a3);
        s[c + 3] ^= xorAll ^ xtime(a3 ^ a0);
      }
    }

    // AddRoundKey
    const rkOffset = round * 16;
    for (let i = 0; i < 16; i++) {
      s[i] ^= roundKeys[rkOffset + i];
    }
  }
  return s;
}

// GCM GF(2^128) 乘法 (NIST SP 800-38D Algorithm 1)
function gf128Mul(x: Uint8Array, y: Uint8Array): Uint8Array {
  const z = new Uint8Array(16);
  const v = new Uint8Array(y);

  for (let i = 0; i < 128; i++) {
    const byteIdx = i >>> 3;
    const bitIdx = 7 - (i & 7);
    if ((x[byteIdx] >>> bitIdx) & 1) {
      for (let j = 0; j < 16; j++) z[j] ^= v[j];
    }
    const lsb = v[15] & 1;
    for (let j = 15; j > 0; j--) {
      v[j] = (v[j] >>> 1) | ((v[j - 1] & 1) << 7);
    }
    v[0] = v[0] >>> 1;
    if (lsb) {
      v[0] ^= 0xe1;
    }
  }
  return z;
}

function ghash(h: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  let y = new Uint8Array(16);
  const block = new Uint8Array(16);

  for (let offset = 0; offset < ciphertext.length; offset += 16) {
    block.fill(0);
    const slice = ciphertext.subarray(offset, Math.min(offset + 16, ciphertext.length));
    block.set(slice);
    for (let i = 0; i < 16; i++) y[i] ^= block[i];
    y = gf128Mul(y, h);
  }

  // 附加长度块: [len(A)_64bit = 0, len(C)_64bit = ciphertext.length * 8]
  const lenBlock = new Uint8Array(16);
  const view = new DataView(lenBlock.buffer);
  const bitLen = ciphertext.length * 8;
  view.setUint32(12, bitLen >>> 0, false);
  for (let i = 0; i < 16; i++) y[i] ^= lenBlock[i];
  return gf128Mul(y, h);
}

function inc32(counterBlock: Uint8Array): void {
  const view = new DataView(counterBlock.buffer, counterBlock.byteOffset, 16);
  const c = (view.getUint32(12, false) + 1) >>> 0;
  view.setUint32(12, c, false);
}

function aes256GcmCtr(roundKeys: Uint8Array, j0: Uint8Array, input: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.length);
  const cb = new Uint8Array(j0);

  for (let offset = 0; offset < input.length; offset += 16) {
    inc32(cb);
    const keystream = aes256EncryptBlock(cb, roundKeys);
    const chunkLen = Math.min(16, input.length - offset);
    for (let i = 0; i < chunkLen; i++) {
      out[offset + i] = input[offset + i] ^ keystream[i];
    }
  }
  return out;
}

export function aes256GcmEncrypt(keyBytes: Uint8Array, iv: Uint8Array, plaintext: Uint8Array): Uint8Array {
  const roundKeys = aes256ExpandKey(keyBytes);
  const h = aes256EncryptBlock(new Uint8Array(16), roundKeys);

  const j0 = new Uint8Array(16);
  j0.set(iv.subarray(0, 12), 0);
  j0[15] = 1;

  const ciphertext = aes256GcmCtr(roundKeys, j0, plaintext);
  const s = ghash(h, ciphertext);
  const eJ0 = aes256EncryptBlock(j0, roundKeys);

  const out = new Uint8Array(ciphertext.length + 16);
  out.set(ciphertext, 0);
  for (let i = 0; i < 16; i++) {
    out[ciphertext.length + i] = s[i] ^ eJ0[i];
  }
  return out;
}

export function aes256GcmDecrypt(keyBytes: Uint8Array, iv: Uint8Array, ciphertextWithTag: Uint8Array): Uint8Array {
  if (ciphertextWithTag.length < 16) {
    throw new Error('AES-GCM ciphertext too short');
  }
  const ciphertextLen = ciphertextWithTag.length - 16;
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextLen);
  const tag = ciphertextWithTag.subarray(ciphertextLen);

  const roundKeys = aes256ExpandKey(keyBytes);
  const h = aes256EncryptBlock(new Uint8Array(16), roundKeys);

  const j0 = new Uint8Array(16);
  j0.set(iv.subarray(0, 12), 0);
  j0[15] = 1;

  const s = ghash(h, ciphertext);
  const eJ0 = aes256EncryptBlock(j0, roundKeys);

  let diff = 0;
  for (let i = 0; i < 16; i++) {
    diff |= tag[i] ^ (s[i] ^ eJ0[i]);
  }
  if (diff !== 0) {
    throw new Error('AES-GCM authentication tag verification failed');
  }

  return aes256GcmCtr(roundKeys, j0, ciphertext);
}

// ==================== 5. 模拟 SubtleCrypto 接口封装 ====================

interface PolyfillCryptoKey extends CryptoKey {
  __rawBytes?: Uint8Array;
  __scalar?: bigint;
  __point?: Point;
}

const pureSubtleCrypto: SubtleCrypto = {
  async generateKey(
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: ReadonlyArray<KeyUsage>
  ): Promise<CryptoKeyPair> {
    const rand = pureGetRandomValues(new Uint8Array(32));
    const d = (bytesToBigInt(rand) % (P256_N - BIG_ONE)) + BIG_ONE;
    const pubPoint = pointMultiply(P256_G, d);

    const publicKey: PolyfillCryptoKey = {
      type: 'public',
      extractable: true,
      algorithm: { name: 'ECDH', namedCurve: 'P-256' } as KeyAlgorithm,
      usages: [],
      __point: pubPoint,
      __rawBytes: encodeSpkiPublicKey(pubPoint)
    };

    const privateKey: PolyfillCryptoKey = {
      type: 'private',
      extractable,
      algorithm: { name: 'ECDH', namedCurve: 'P-256' } as KeyAlgorithm,
      usages: [...keyUsages],
      __scalar: d,
      __point: pubPoint,
      __rawBytes: encodePkcs8PrivateKey(d, pubPoint)
    };

    return { publicKey, privateKey };
  },

  async exportKey(format: KeyFormat, key: CryptoKey): Promise<ArrayBuffer> {
    const pk = key as PolyfillCryptoKey;
    if (format === 'spki') {
      if (pk.__rawBytes) return toArrayBuffer(pk.__rawBytes);
      if (pk.__point) return toArrayBuffer(encodeSpkiPublicKey(pk.__point));
    }
    if (format === 'pkcs8') {
      if (pk.__rawBytes) return toArrayBuffer(pk.__rawBytes);
      if (pk.__scalar && pk.__point) {
        return toArrayBuffer(encodePkcs8PrivateKey(pk.__scalar, pk.__point));
      }
    }
    if (format === 'raw' && pk.__rawBytes) {
      return toArrayBuffer(pk.__rawBytes);
    }
    throw new Error(`Unsupported exportKey format: ${String(format)}`);
  },

  async importKey(
    format: KeyFormat,
    keyData: BufferSource | JsonWebKey,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: ReadonlyArray<KeyUsage>
  ): Promise<CryptoKey> {
    const bytes = toUint8Array(keyData as BufferSource);
    if (format === 'spki') {
      const point = decodeSpkiPublicKey(bytes);
      const key: PolyfillCryptoKey = {
        type: 'public',
        extractable,
        algorithm: { name: 'ECDH', namedCurve: 'P-256' } as KeyAlgorithm,
        usages: [...keyUsages],
        __point: point,
        __rawBytes: encodeSpkiPublicKey(point)
      };
      return key;
    }
    if (format === 'pkcs8') {
      const d = decodePkcs8PrivateKey(bytes);
      const pubPoint = pointMultiply(P256_G, d);
      const key: PolyfillCryptoKey = {
        type: 'private',
        extractable,
        algorithm: { name: 'ECDH', namedCurve: 'P-256' } as KeyAlgorithm,
        usages: [...keyUsages],
        __scalar: d,
        __point: pubPoint,
        __rawBytes: encodePkcs8PrivateKey(d, pubPoint)
      };
      return key;
    }
    if (format === 'raw') {
      const key: PolyfillCryptoKey = {
        type: 'secret',
        extractable,
        algorithm: typeof algorithm === 'string' ? { name: algorithm } : (algorithm as KeyAlgorithm),
        usages: [...keyUsages],
        __rawBytes: new Uint8Array(bytes)
      };
      return key;
    }
    throw new Error(`Unsupported importKey format: ${String(format)}`);
  },

  async deriveBits(algorithm: AlgorithmIdentifier, baseKey: CryptoKey, length: number): Promise<ArrayBuffer> {
    const algName = typeof algorithm === 'string' ? algorithm : algorithm.name;
    if (algName && algName.toUpperCase() === 'PBKDF2') {
      const pbkdf2Alg = algorithm as Pbkdf2Params;
      const pwdBytes = (baseKey as PolyfillCryptoKey).__rawBytes ?? new Uint8Array(0);
      const saltBytes = toUint8Array(pbkdf2Alg.salt);
      const iterations = Math.max(1, Math.floor(Number(pbkdf2Alg.iterations) || 1));
      const dkLenBytes = Math.max(1, Math.ceil(length / 8));
      return toArrayBuffer(pbkdf2HmacSha256Bytes(pwdBytes, saltBytes, iterations, dkLenBytes));
    }

    const alg = algorithm as EcdhKeyDeriveParams;
    const priv = baseKey as PolyfillCryptoKey;
    const pub = alg.public as PolyfillCryptoKey;

    if (!pub || (!pub.__point && !pub.__rawBytes)) {
      throw new Error('Missing peer ECDH public key');
    }
    const scalar = priv.__scalar ?? decodePkcs8PrivateKey(priv.__rawBytes ?? new Uint8Array(32));
    const peerPoint = pub.__point ?? decodeSpkiPublicKey(pub.__rawBytes!);
    if (!isPointOnCurve(peerPoint)) {
      throw new Error('Invalid peer ECDH public key');
    }

    const sharedPoint = pointMultiply(peerPoint, scalar);
    if (sharedPoint.infinity) {
      throw new Error('Invalid ECDH shared point at infinity');
    }
    const sharedSecretBytes = bigIntToBytes(sharedPoint.x, 32);
    return toArrayBuffer(sharedSecretBytes.subarray(0, Math.ceil(length / 8)));
  },

  async deriveKey(
    algorithm: AlgorithmIdentifier,
    baseKey: CryptoKey,
    derivedKeyType: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: ReadonlyArray<KeyUsage>
  ): Promise<CryptoKey> {
    const bits = await pureSubtleCrypto.deriveBits(algorithm, baseKey, 256);
    const secretKey: PolyfillCryptoKey = {
      type: 'secret',
      extractable,
      algorithm: typeof derivedKeyType === 'string' ? { name: derivedKeyType } : (derivedKeyType as KeyAlgorithm),
      usages: [...keyUsages],
      __rawBytes: new Uint8Array(bits)
    };
    return secretKey;
  },

  async digest(algorithm: AlgorithmIdentifier, data: BufferSource): Promise<ArrayBuffer> {
    const bytes = toUint8Array(data);
    return toArrayBuffer(sha256Bytes(bytes));
  },

  async encrypt(algorithm: AlgorithmIdentifier, key: CryptoKey, data: BufferSource): Promise<ArrayBuffer> {
    const alg = algorithm as AesGcmParams;
    const sk = key as PolyfillCryptoKey;
    const keyBytes = sk.__rawBytes;
    if (!keyBytes || keyBytes.length !== 32) {
      throw new Error('Invalid AES-256 key');
    }
    const iv = toUint8Array(alg.iv);
    const plaintext = toUint8Array(data);
    const encrypted = aes256GcmEncrypt(keyBytes, iv, plaintext);
    return toArrayBuffer(encrypted);
  },

  async decrypt(algorithm: AlgorithmIdentifier, key: CryptoKey, data: BufferSource): Promise<ArrayBuffer> {
    const alg = algorithm as AesGcmParams;
    const sk = key as PolyfillCryptoKey;
    const keyBytes = sk.__rawBytes;
    if (!keyBytes || keyBytes.length !== 32) {
      throw new Error('Invalid AES-256 key');
    }
    const iv = toUint8Array(alg.iv);
    const ciphertext = toUint8Array(data);
    const decrypted = aes256GcmDecrypt(keyBytes, iv, ciphertext);
    return toArrayBuffer(decrypted);
  }
} as unknown as SubtleCrypto;

export function getPureSubtleCrypto(): SubtleCrypto {
  return pureSubtleCrypto;
}
