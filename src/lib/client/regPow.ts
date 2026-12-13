// src/lib/client/regPow.ts
/**
 * 浏览器端自托管注册 SHA-256 工作量证明求解器：
 * - 优先使用分批 WebCrypto (`crypto.subtle.digest`)，按时间片让出事件循环；
 * - 在不支持 WebCrypto 的环境（非安全上下文或旧 WebView）自动无缝回退至零额外分配的纯 JS FIPS 180-4 SHA-256；
 * - 16-bit 难度在主流浏览器与手机上约 80~350ms 静默完成，支持 AbortSignal 随时取消。
 */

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

export function encodeAsciiOrUtf8(str: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

/**
 * 纯 JS FIPS 180-4 SHA-256（通用字节数组入口，同时支持传入复用的 w/out 缓冲区以消除热点 GC）
 */
export function sha256PureJs(
  input: Uint8Array,
  scratchW?: Uint32Array,
  outBuf?: Uint8Array
): Uint8Array {
  const len = input.length;
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;

  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(input, 0);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = scratchW ?? new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = outBuf ?? new Uint8Array(32);
  out[0] = (h0 >>> 24) & 0xff;
  out[1] = (h0 >>> 16) & 0xff;
  out[2] = (h0 >>> 8) & 0xff;
  out[3] = h0 & 0xff;
  out[4] = (h1 >>> 24) & 0xff;
  out[5] = (h1 >>> 16) & 0xff;
  out[6] = (h1 >>> 8) & 0xff;
  out[7] = h1 & 0xff;
  out[8] = (h2 >>> 24) & 0xff;
  out[9] = (h2 >>> 16) & 0xff;
  out[10] = (h2 >>> 8) & 0xff;
  out[11] = h2 & 0xff;
  out[12] = (h3 >>> 24) & 0xff;
  out[13] = (h3 >>> 16) & 0xff;
  out[14] = (h3 >>> 8) & 0xff;
  out[15] = h3 & 0xff;
  out[16] = (h4 >>> 24) & 0xff;
  out[17] = (h4 >>> 16) & 0xff;
  out[18] = (h4 >>> 8) & 0xff;
  out[19] = h4 & 0xff;
  out[20] = (h5 >>> 24) & 0xff;
  out[21] = (h5 >>> 16) & 0xff;
  out[22] = (h5 >>> 8) & 0xff;
  out[23] = h5 & 0xff;
  out[24] = (h6 >>> 24) & 0xff;
  out[25] = (h6 >>> 16) & 0xff;
  out[26] = (h6 >>> 8) & 0xff;
  out[27] = h6 & 0xff;
  out[28] = (h7 >>> 24) & 0xff;
  out[29] = (h7 >>> 16) & 0xff;
  out[30] = (h7 >>> 8) & 0xff;
  out[31] = h7 & 0xff;
  return out;
}

/**
 * 零分配单块 ASCII SHA-256 极速路径（针对 <= 55 字节的 PoW 原像，直接在复用块上压缩）
 */
function sha256SingleBlockAsciiInto(
  asciiStr: string,
  block: Uint8Array,
  w: Uint32Array,
  out: Uint8Array
): void {
  const len = asciiStr.length;
  block.fill(0);
  for (let i = 0; i < len; i++) {
    block[i] = asciiStr.charCodeAt(i) & 0xff;
  }
  block[len] = 0x80;
  const bitLen = len << 3;
  block[60] = (bitLen >>> 24) & 0xff;
  block[61] = (bitLen >>> 16) & 0xff;
  block[62] = (bitLen >>> 8) & 0xff;
  block[63] = bitLen & 0xff;

  for (let i = 0; i < 16; i++) {
    const j = i << 2;
    w[i] = ((block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3]) >>> 0;
  }
  for (let i = 16; i < 64; i++) {
    const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
    const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
  }

  let a = 0x6a09e667;
  let b = 0xbb67ae85;
  let c = 0x3c6ef372;
  let d = 0xa54ff53a;
  let e = 0x510e527f;
  let f = 0x9b05688c;
  let g = 0x1f83d9ab;
  let h = 0x5be0cd19;

  for (let i = 0; i < 64; i++) {
    const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
    const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (S0 + maj) >>> 0;

    h = g;
    g = f;
    f = e;
    e = (d + temp1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) >>> 0;
  }

  const h0 = (0x6a09e667 + a) >>> 0;
  const h1 = (0xbb67ae85 + b) >>> 0;
  const h2 = (0x3c6ef372 + c) >>> 0;
  const h3 = (0xa54ff53a + d) >>> 0;
  out[0] = (h0 >>> 24) & 0xff;
  out[1] = (h0 >>> 16) & 0xff;
  out[2] = (h0 >>> 8) & 0xff;
  out[3] = h0 & 0xff;
  out[4] = (h1 >>> 24) & 0xff;
  out[5] = (h1 >>> 16) & 0xff;
  out[6] = (h1 >>> 8) & 0xff;
  out[7] = h1 & 0xff;
  out[8] = (h2 >>> 24) & 0xff;
  out[9] = (h2 >>> 16) & 0xff;
  out[10] = (h2 >>> 8) & 0xff;
  out[11] = h2 & 0xff;
  out[12] = (h3 >>> 24) & 0xff;
  out[13] = (h3 >>> 16) & 0xff;
  out[14] = (h3 >>> 8) & 0xff;
  out[15] = h3 & 0xff;
}

export function hasLeadingZeroBitsClient(bytes: Uint8Array, bits: number): boolean {
  if (bits <= 0) return true;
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

export interface PowSolveResult {
  powNonce: string;
  iterations: number;
  elapsedMs: number;
  engine: 'webcrypto' | 'js';
}

function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createAbortError(): Error {
  const err = new Error('POW_SOLVE_ABORTED');
  err.name = 'AbortError';
  return err;
}

async function solveWithPureJs(
  prefix: string,
  difficulty: number,
  signal?: AbortSignal,
  startCounter = 0,
  startedAt = Date.now()
): Promise<PowSolveResult> {
  let counter = startCounter;
  const maxIterations = 8_000_000;
  const block = new Uint8Array(64);
  const w = new Uint32Array(64);
  const out = new Uint8Array(32);
  let lastYieldAt = Date.now();

  while (counter - startCounter < maxIterations) {
    if (signal?.aborted) throw createAbortError();

    const end = counter + 4096;
    for (; counter < end; counter++) {
      const candidate = counter.toString(36);
      const msg = `${prefix}${candidate}`;
      if (msg.length <= 55) {
        sha256SingleBlockAsciiInto(msg, block, w, out);
      } else {
        sha256PureJs(encodeAsciiOrUtf8(msg), w, out);
      }
      if (hasLeadingZeroBitsClient(out, difficulty)) {
        return {
          powNonce: candidate,
          iterations: counter + 1,
          elapsedMs: Math.max(1, Date.now() - startedAt),
          engine: 'js'
        };
      }
    }

    const now = Date.now();
    if (now - lastYieldAt >= 20) {
      lastYieldAt = now;
      await yieldMacrotask();
    }
  }

  throw new Error('POW_SOLVE_LIMIT_REACHED');
}

/**
 * 异步求解注册工作量证明：优先 WebCrypto 分批并发求解，不可用或失败时自动回退至零分配纯 JS SHA-256
 */
export async function solveRegistrationPow(
  nonce: string,
  difficulty: number,
  signal?: AbortSignal
): Promise<PowSolveResult> {
  const startedAt = Date.now();
  const prefix = `xc_pow_v1:${nonce}:`;

  const hasWebCrypto =
    typeof crypto !== 'undefined' &&
    Boolean(crypto.subtle) &&
    typeof crypto.subtle.digest === 'function' &&
    typeof TextEncoder !== 'undefined';

  if (!hasWebCrypto) {
    return solveWithPureJs(prefix, difficulty, signal, 0, startedAt);
  }

  const encoder = new TextEncoder();
  const batchSize = 256;
  const maxIterations = 8_000_000;
  let counter = 0;
  let lastYieldAt = Date.now();

  try {
    while (counter < maxIterations) {
      if (signal?.aborted) throw createAbortError();

      const candidates = new Array<string>(batchSize);
      const tasks = new Array<Promise<ArrayBuffer>>(batchSize);
      for (let i = 0; i < batchSize; i++) {
        const candidate = (counter + i).toString(36);
        candidates[i] = candidate;
        tasks[i] = crypto.subtle.digest('SHA-256', encoder.encode(`${prefix}${candidate}`));
      }

      const digests = await Promise.all(tasks);
      if (signal?.aborted) throw createAbortError();

      for (let i = 0; i < digests.length; i++) {
        if (hasLeadingZeroBitsClient(new Uint8Array(digests[i]), difficulty)) {
          return {
            powNonce: candidates[i],
            iterations: counter + i + 1,
            elapsedMs: Math.max(1, Date.now() - startedAt),
            engine: 'webcrypto'
          };
        }
      }

      counter += batchSize;
      const now = Date.now();
      if (now - lastYieldAt >= 24) {
        lastYieldAt = now;
        await yieldMacrotask();
      }
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw err;
    }
    return solveWithPureJs(prefix, difficulty, signal, counter, startedAt);
  }

  throw new Error('POW_SOLVE_LIMIT_REACHED');
}
