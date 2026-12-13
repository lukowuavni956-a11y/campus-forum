// src/lib/client/deviceGuard.ts
/**
 * 前端真实活跃状态感知（防后台挂机假在线）+ 多存储抗清除设备指纹与硬件环境摘要
 *
 * 1. 页面可见性与交互空闲检测：
 *    - 结合 Page Visibility API、VisibilityStateEntry 性能时间线与键鼠/触屏交互监听，
 *      超过 3 分钟无交互或切入后台标签页时判定为静默挂机，自动暂停轮询并停止虚增在线时长。
 * 2. 多通道自愈设备 ID (did) + 硬件渲染指纹 (hwFp)：
 *    - did 同步写入 localStorage、Cookie、window.name 与 IndexedDB，任一存活即可自动自愈；
 *    - hwFp 基于 WebGL GPU 渲染器、Canvas 2D 子像素摘要、Audio 特征与屏幕/核心数等硬件特征生成，
 *      切换任意数量 VPN/代理节点甚至开启无痕窗口均保持一致。
 */

export const USER_IDLE_THRESHOLD_MS = 3 * 60 * 1000; // 3 分钟无交互视为挂机空闲

const LS_DID_KEY = 'xc_did_v2';
const COOKIE_DID_KEY = 'xc_did';
const IDB_NAME = 'xc_guard_vault';
const IDB_STORE = 'meta';

let initialized = false;
let cachedDid = '';
let cachedHwFp = '';
let hwFpComputing: Promise<string> | null = null;

let pageLoadedAt = Date.now();
let lastInteractionAt = Date.now();
let interactionCount = 0;
let wasActivelyPresent = true;

// 兼容不支持 VisibilityStateEntry 的浏览器（如 Safari / Firefox）的前台累计兜底计时器
let fallbackVisibleAccumMs = 0;
let fallbackLastVisibleStartMs = Date.now();

const wakeListeners = new Set<() => void>();

function fnv1aHex(input: string, seed = 0x811c9dc5): string {
  let h1 = seed >>> 0;
  let h2 = (seed ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function randomHex(bytes = 16): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint8Array(bytes);
    crypto.getRandomValues(arr);
    return Array.from(arr)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let out = '';
  for (let i = 0; i < bytes; i++) {
    out += Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, '0');
  }
  return out;
}

function readCookie(name: string): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : '';
}

function writeCookie(name: string, val: string): void {
  if (typeof document === 'undefined') return;
  try {
    document.cookie = `${name}=${encodeURIComponent(val)}; Path=/; Max-Age=31536000; SameSite=Lax`;
  } catch {}
}

function readWindowNameDid(): string {
  if (typeof window === 'undefined') return '';
  try {
    const m = String(window.name || '').match(/__xc_did:([0-9a-f]{24,40})/);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

function writeWindowNameDid(did: string): void {
  if (typeof window === 'undefined') return;
  try {
    const current = String(window.name || '');
    if (current.includes('__xc_did:')) {
      window.name = current.replace(/__xc_did:[0-9a-f]{24,40}/, `__xc_did:${did}`);
    } else if (current.length < 512) {
      window.name = current ? `${current}|__xc_did:${did}` : `__xc_did:${did}`;
    }
  } catch {}
}

function syncIdbDid(currentCandidate: string): void {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return;
  try {
    const openReq = indexedDB.open(IDB_NAME, 1);
    openReq.onupgradeneeded = () => {
      const db = openReq.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    openReq.onsuccess = () => {
      try {
        const db = openReq.result;
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const getReq = store.get('did');
        getReq.onsuccess = () => {
          const existing = typeof getReq.result === 'string' ? getReq.result : '';
          if (/^[0-9a-f]{24,40}$/.test(existing)) {
            if (existing !== cachedDid) {
              cachedDid = existing;
              persistDidSync(existing);
            }
          } else if (currentCandidate) {
            store.put(currentCandidate, 'did');
          }
        };
      } catch {}
    };
  } catch {}
}

function persistDidSync(did: string): void {
  if (!did || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LS_DID_KEY, did);
  } catch {}
  writeCookie(COOKIE_DID_KEY, did);
  writeWindowNameDid(did);
}

export function getOrInitDeviceId(): string {
  if (typeof window === 'undefined') return '';
  if (cachedDid) return cachedDid;

  let candidate = '';
  try {
    candidate = window.localStorage.getItem(LS_DID_KEY) || '';
  } catch {}
  if (!/^[0-9a-f]{24,40}$/.test(candidate)) {
    candidate = readCookie(COOKIE_DID_KEY);
  }
  if (!/^[0-9a-f]{24,40}$/.test(candidate)) {
    candidate = readWindowNameDid();
  }
  if (!/^[0-9a-f]{24,40}$/.test(candidate)) {
    candidate = randomHex(16);
  }

  cachedDid = candidate;
  persistDidSync(candidate);
  syncIdbDid(candidate);
  return cachedDid;
}

function collectWebglSignal(): string {
  if (typeof document === 'undefined') return 'no-dom';
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl') as WebGLRenderingContext | null) ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) return 'no-webgl';
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const vendor = dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || '') : '';
    const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
    const maxTex = String(gl.getParameter(gl.MAX_TEXTURE_SIZE) || '');
    const maxCube = String(gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE) || '');
    const maxVert = String(gl.getParameter(gl.MAX_VERTEX_ATTRIBS) || '');
    return [vendor, renderer, maxTex, maxCube, maxVert].join('|');
  } catch {
    return 'webgl-err';
  }
}

function collectCanvasSignal(): string {
  if (typeof document === 'undefined') return 'no-canvas';
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 180;
    canvas.height = 42;
    const ctx = canvas.getContext('2d');
    if (!ctx) return 'no-2d';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#f60';
    ctx.fillRect(10, 4, 62, 20);
    ctx.fillStyle = '#069';
    ctx.font = '14px Arial, sans-serif';
    ctx.fillText('JWCampus#2026!☺', 6, 22);
    ctx.strokeStyle = 'rgba(120, 186, 176, 0.75)';
    ctx.beginPath();
    ctx.arc(130, 21, 14, 0, Math.PI * 1.65, false);
    ctx.stroke();
    return fnv1aHex(canvas.toDataURL(), 0x243f6a88);
  } catch {
    return 'canvas-err';
  }
}

async function computeSha256HexPrefix(text: string, hexLen = 24): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, hexLen);
    }
  } catch {}
  return (fnv1aHex(text, 0x811c9dc5) + fnv1aHex(text, 0xdeadbeef)).slice(0, hexLen);
}

export function getCachedHwFingerprint(): string {
  if (typeof window === 'undefined') return '';
  if (!cachedHwFp) {
    // 先同步计算确定性摘要保证首个请求即可携带，随后异步升级 SHA-256
    const raw = collectHardwareRawTraits();
    cachedHwFp = (fnv1aHex(raw, 0x811c9dc5) + fnv1aHex(raw, 0x1b873593)).slice(0, 24);
    void ensureHwFingerprintAsync();
  }
  return cachedHwFp;
}

function collectHardwareRawTraits(): string {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return '';
  const scr = typeof window.screen !== 'undefined' ? window.screen : ({} as Screen);
  // 屏幕长短边排序，避免手机横竖屏切换导致硬件指纹变化
  const w = Number(scr.width || 0);
  const h = Number(scr.height || 0);
  const screenPair = w >= h ? `${w}x${h}` : `${h}x${w}`;
  const colorDepth = Number(scr.colorDepth || 24);
  const cores = Number(navigator.hardwareConcurrency || 0);
  const mem = Number((navigator as any).deviceMemory || 0);
  const touch = Number(navigator.maxTouchPoints || 0);
  const platform = String(navigator.platform || '');
  const tz =
    typeof Intl !== 'undefined'
      ? String(Intl.DateTimeFormat().resolvedOptions().timeZone || '')
      : '';
  const langs = Array.isArray(navigator.languages)
    ? navigator.languages.slice(0, 3).join(',')
    : String(navigator.language || '');
  const webgl = collectWebglSignal();
  const canvas = collectCanvasSignal();

  return [screenPair, colorDepth, cores, mem, touch, platform, tz, langs, webgl, canvas].join('||');
}

export async function ensureHwFingerprintAsync(): Promise<string> {
  if (typeof window === 'undefined') return '';
  if (hwFpComputing) return hwFpComputing;
  hwFpComputing = (async () => {
    const raw = collectHardwareRawTraits();
    const digest = await computeSha256HexPrefix(`xc_hw_v2::${raw}`, 24);
    cachedHwFp = digest;
    return digest;
  })();
  return hwFpComputing;
}

export function isTabVisible(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState === 'visible';
}

export function isUserActivelyPresent(): boolean {
  if (typeof window === 'undefined') return true;
  initClientActivityGuard();
  if (!isTabVisible()) return false;
  return Date.now() - lastInteractionAt <= USER_IDLE_THRESHOLD_MS;
}

export function onUserWakeUp(listener: () => void): () => void {
  initClientActivityGuard();
  wakeListeners.add(listener);
  return () => {
    wakeListeners.delete(listener);
  };
}

function notifyWakeIfNeeded(): void {
  const nowPresent = isTabVisible() && Date.now() - lastInteractionAt <= USER_IDLE_THRESHOLD_MS;
  if (!wasActivelyPresent && nowPresent) {
    wasActivelyPresent = true;
    wakeListeners.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
  } else {
    wasActivelyPresent = nowPresent;
  }
}

/**
 * 依据 PerformanceTimeline visibility-state 条目计算页面处于可见态的累计毫秒数，
 * 并在不支持 VisibilityStateEntry 的浏览器中回退至手动可见态积分。
 */
export function getRawVisibleForegroundMs(): number {
  if (typeof window === 'undefined' || typeof performance === 'undefined') return 0;
  initClientActivityGuard();

  const entries =
    typeof performance.getEntriesByType === 'function'
      ? performance.getEntriesByType('visibility-state')
      : [];

  if (entries.length > 0) {
    let totalForegroundTime = 0;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].name === 'visible') {
        const start = entries[i].startTime;
        const end = i + 1 < entries.length ? entries[i + 1].startTime : performance.now();
        totalForegroundTime += Math.max(0, end - start);
      }
    }
    return totalForegroundTime;
  }

  // Fallback: Safari / Firefox 不支持 visibility-state 条目时，仅累加页面 visible 时段（排除 hidden 后台时间）
  const liveVisibleSlice = isTabVisible()
    ? Math.max(0, Date.now() - fallbackLastVisibleStartMs)
    : 0;
  return fallbackVisibleAccumMs + liveVisibleSlice;
}

export function initClientActivityGuard(): void {
  if (initialized || typeof window === 'undefined' || typeof document === 'undefined') return;
  initialized = true;

  const now = Date.now();
  pageLoadedAt = now;
  lastInteractionAt = now;
  fallbackLastVisibleStartMs = now;
  wasActivelyPresent = document.visibilityState === 'visible';

  getOrInitDeviceId();
  getCachedHwFingerprint();

  let lastMoveRecordAt = 0;
  const markInteracted = (isMove = false) => {
    const ts = Date.now();
    if (isMove && ts - lastMoveRecordAt < 3000) return;
    if (isMove) lastMoveRecordAt = ts;
    const previouslyPresent =
      document.visibilityState === 'visible' && ts - lastInteractionAt <= USER_IDLE_THRESHOLD_MS;
    lastInteractionAt = ts;
    interactionCount = Math.min(999999, interactionCount + 1);
    if (!previouslyPresent && document.visibilityState === 'visible') {
      wasActivelyPresent = false;
      notifyWakeIfNeeded();
    } else {
      wasActivelyPresent = document.visibilityState === 'visible';
    }
  };

  const onVisChange = () => {
    const ts = Date.now();
    if (document.visibilityState === 'visible') {
      fallbackLastVisibleStartMs = ts;
      lastInteractionAt = ts;
      wasActivelyPresent = false;
      notifyWakeIfNeeded();
    } else {
      fallbackVisibleAccumMs += Math.max(0, ts - fallbackLastVisibleStartMs);
      fallbackLastVisibleStartMs = ts;
      wasActivelyPresent = false;
    }
  };

  window.addEventListener('pointerdown', () => markInteracted(false), { passive: true });
  window.addEventListener('pointermove', () => markInteracted(true), { passive: true });
  window.addEventListener('keydown', () => markInteracted(false), { passive: true });
  window.addEventListener('input', () => markInteracted(false), { passive: true });
  window.addEventListener('click', () => markInteracted(false), { passive: true });
  window.addEventListener('touchstart', () => markInteracted(false), { passive: true });
  window.addEventListener('wheel', () => markInteracted(true), { passive: true });
  window.addEventListener('scroll', () => markInteracted(true), { passive: true });
  window.addEventListener('focus', () => markInteracted(false), { passive: true });
  document.addEventListener('visibilitychange', onVisChange);
}

export function getClientDwellMs(): number {
  if (typeof window === 'undefined') return 0;
  initClientActivityGuard();
  return Math.max(0, Date.now() - pageLoadedAt);
}

export function getClientInteractionCount(): number {
  if (typeof window === 'undefined') return 0;
  initClientActivityGuard();
  return interactionCount;
}

/**
 * 为同源 /api/* 请求生成设备指纹与客户端行为信号头
 */
export function buildClientGuardHeaders(method = 'GET'): Record<string, string> {
  if (typeof window === 'undefined') return {};
  initClientActivityGuard();
  const did = getOrInitDeviceId();
  const hwFp = getCachedHwFingerprint();
  const ts = Date.now();
  const dwellSec = Math.max(0, Math.floor((ts - pageLoadedAt) / 1000));
  const vis = isTabVisible() ? 1 : 0;
  const active = isUserActivelyPresent() ? 1 : 0;
  const m = String(method || 'GET').toUpperCase();
  const sigPayload = `${did}|${hwFp}|${ts}|${dwellSec}|${interactionCount}|${m}|${process.env.NEXT_PUBLIC_SIGNAL_SALT || 'campus-signal-salt'}`;
  const sig = fnv1aHex(sigPayload, 0x5bd1e995);

  const out: Record<string, string> = {};
  if (did) out['X-Device-Id'] = did;
  if (hwFp) out['X-Hw-Fp'] = hwFp;
  out['X-Client-Signals'] = `v2.${ts}.${dwellSec}.${interactionCount}.${vis}.${active}.${sig}`;
  return out;
}
