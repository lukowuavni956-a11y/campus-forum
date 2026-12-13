importScripts('/scramjet/scramjet.all.js');

const { ScramjetServiceWorker } = $scramjetLoadWorker();
const scramjet = new ScramjetServiceWorker();

let runtimeBootstrapped = false;
let bootstrapPromise = null;

function ensureValidScramjetIdb() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('$scramjet');
      req.onsuccess = () => {
        const db = req.result;
        const valid = Boolean(db.objectStoreNames && db.objectStoreNames.contains('config'));
        db.close();
        if (!valid) {
          const del = indexedDB.deleteDatabase('$scramjet');
          del.onsuccess = () => resolve(false);
          del.onerror = () => resolve(false);
          del.onblocked = () => resolve(false);
        } else {
          resolve(true);
        }
      };
      req.onerror = () => resolve(false);
    } catch (_) {
      resolve(false);
    }
  });
}

async function ensureScramjetReady() {
  if (runtimeBootstrapped && scramjet.config) {
    return true;
  }
  if (!bootstrapPromise) {
    bootstrapPromise = (async () => {
      const hasValidDb = await ensureValidScramjetIdb();
      if (!hasValidDb) {
        return false;
      }
      // Scramjet v1 内部监听到 postMessage({ scramjet$type: 'loadConfig' }) 时仅赋值 this.config，
      // 会导致 loadConfig() 因 if (this.config) return 提前返回而跳过 codec 编译与 WASM 加载。
      // 此处显式置空 scramjet.config，强制执行完整 loadConfig() 初始化。
      scramjet.config = undefined;
      await scramjet.loadConfig();
      if (scramjet.config) {
        runtimeBootstrapped = true;
        return true;
      }
      return false;
    })().finally(() => {
      bootstrapPromise = null;
    });
  }
  return bootstrapPromise;
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'CLAIM_CHECK') {
    self.clients.claim().catch(() => {});
  }
  if (event.data.scramjet$type === 'loadConfig') {
    runtimeBootstrapped = false;
  }
});

self.addEventListener('fetch', (event) => {
  let url;
  try {
    url = new URL(event.request.url);
  } catch (_) {
    return;
  }

  // 严格限定仅拦截被代理目标流量 (/web/service/* 或 /app/service/*) 与 wasm 文件
  // 绝不拦截 /web/ 或 /app/ 壳页面及静态脚本，彻底杜绝因 IndexedDB 状态导致的 ERR_FAILED 崩溃
  const isProxiedPath =
    url.origin === self.location.origin &&
    (url.pathname.startsWith('/web/service/') ||
      url.pathname.startsWith('/app/service/') ||
      url.pathname === '/scramjet/scramjet.wasm.wasm');

  if (!isProxiedPath) {
    return;
  }

  event.respondWith(
    (async () => {
      try {
        const ready = await ensureScramjetReady();
        if (ready && scramjet.config && scramjet.route(event)) {
          return await scramjet.fetch(event);
        }
        return await fetch(event.request);
      } catch (err) {
        console.error('[JW-WebVPN SW] proxied fetch error:', err);
        return new Response(
          '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>正在初始化代理通道</title><body style="font-family:system-ui,sans-serif;padding:24px;color:#334155"><h3>正在建立海外代理通道...</h3><p>首次初始化已完成，请点击上方工具栏「刷新」按钮重试。</p></body></html>',
          {
            status: 503,
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
              'X-JW-SW-Error': encodeURIComponent(String((err && err.message) || err || 'unknown')),
            },
          }
        );
      }
    })()
  );
});
