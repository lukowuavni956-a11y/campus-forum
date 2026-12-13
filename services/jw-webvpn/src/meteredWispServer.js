'use strict';

const crypto = require('crypto');
const dns = require('dns');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const path = require('path');
const { WebSocketServer } = require('ws');

const { scramjetPath } = require('@mercuryworkshop/scramjet/path');
const { baremuxPath } = require('@mercuryworkshop/bare-mux/node');
const { libcurlPath } = require('@mercuryworkshop/libcurl-transport');

const { resolveSafeTargetHost } = require('./ssrfGuard');
const { verifyWebSessionTicket } = require('./ticketVerifier');

const WISP_TYPE_CONNECT = 0x01;
const WISP_TYPE_DATA = 0x02;
const WISP_TYPE_CONTINUE = 0x03;
const WISP_TYPE_CLOSE = 0x04;

const WISP_STREAM_TCP = 0x01;

const WISP_CLOSE_VOLUNTARY = 0x02;
const WISP_CLOSE_NETWORK_ERR = 0x03;
const WISP_CLOSE_INVALID_INFO = 0x41;
const WISP_CLOSE_UNREACHABLE = 0x42;
const WISP_CLOSE_REFUSED = 0x44;
const WISP_CLOSE_BLOCKED = 0x47;
const WISP_CLOSE_THROTTLED = 0x48;

const INITIAL_BUFFER_PACKETS = 127;
const CONTINUE_BATCH_THRESHOLD = 32;
const MAX_DOWNSTREAM_CHUNK = 32 * 1024;
const DEFAULT_WEB_LIMIT_BYTES = 1024 * 1024 * 1024; // 1 GB

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function makeContinuePacket(streamId, bufferRemaining) {
  const buf = Buffer.allocUnsafe(9);
  buf.writeUInt8(WISP_TYPE_CONTINUE, 0);
  buf.writeUInt32LE(streamId >>> 0, 1);
  buf.writeUInt32LE(bufferRemaining >>> 0, 5);
  return buf;
}

function makeClosePacket(streamId, reasonCode) {
  const buf = Buffer.allocUnsafe(6);
  buf.writeUInt8(WISP_TYPE_CLOSE, 0);
  buf.writeUInt32LE(streamId >>> 0, 1);
  buf.writeUInt8(reasonCode & 0xff, 5);
  return buf;
}

function makeDataPacket(streamId, chunk) {
  const buf = Buffer.allocUnsafe(5 + chunk.length);
  buf.writeUInt8(WISP_TYPE_DATA, 0);
  buf.writeUInt32LE(streamId >>> 0, 1);
  chunk.copy(buf, 5);
  return buf;
}

function postJsonWithFallback(
  bases,
  urlPath,
  payload,
  secret,
  timeoutMs = 6000,
  allowInsecureQuotaTls = process.env.WEBVPN_INSECURE_QUOTA_TLS === '1'
) {
  const bodyBuf = Buffer.from(JSON.stringify(payload), 'utf8');

  const tryOne = (baseUrl) =>
    new Promise((resolve, reject) => {
      const parsed = new URL(urlPath, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
      const isHttps = parsed.protocol === 'https:';
      const transport = isHttps ? https : http;
      const req = transport.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (isHttps ? 443 : 80),
          path: parsed.pathname + parsed.search,
          method: 'POST',
          timeout: timeoutMs,
          rejectUnauthorized: !allowInsecureQuotaTls,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': bodyBuf.length,
            'X-WebVPN-Secret': secret,
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try {
              json = raw ? JSON.parse(raw) : {};
            } catch (_) {
              json = { raw };
            }
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(json);
            } else {
              const err = new Error(`Quota API HTTP ${res.statusCode}`);
              err.statusCode = res.statusCode;
              err.payload = json;
              reject(err);
            }
          });
        }
      );
      req.on('timeout', () => {
        req.destroy(new Error('Quota API request timeout'));
      });
      req.on('error', reject);
      req.write(bodyBuf);
      req.end();
    });

  return (async () => {
    let lastErr = null;
    for (const base of bases) {
      try {
        return await tryOne(base);
      } catch (err) {
        lastErr = err;
        if (err && (err.statusCode === 401 || err.statusCode === 403)) {
          throw err;
        }
      }
    }
    throw lastErr || new Error('All quota API bases failed');
  })();
}

function extractWispTicket(rawUrl) {
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    const qTicket = parsed.searchParams.get('ticket');
    if (qTicket) return qTicket.trim();

    // 兼容 /wisp/t/<encodedTicket>/ 路径形式（适配 libcurl-transport 要求 URL 以 / 结尾）
    const prefix = '/wisp/t/';
    if (parsed.pathname.startsWith(prefix)) {
      let rest = parsed.pathname.slice(prefix.length);
      if (rest.endsWith('/')) rest = rest.slice(0, -1);
      if (rest) return decodeURIComponent(rest).trim();
    }
    return null;
  } catch (_) {
    return null;
  }
}

function serveStaticFromDir(res, baseDir, subPath, extraHeaders = {}) {
  let cleanRel = subPath.replace(/^\/+/, '');
  if (!cleanRel || cleanRel.endsWith('/')) {
    cleanRel = `${cleanRel}index.html`;
  }
  const absBase = path.resolve(baseDir);
  const absTarget = path.resolve(absBase, cleanRel);
  if (absTarget !== absBase && !absTarget.startsWith(absBase + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let stat;
  try {
    stat = fs.statSync(absTarget);
  } catch (_) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(absTarget).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': ext === '.html' || absTarget.endsWith('sw.js') ? 'no-cache' : 'public, max-age=3600',
    ...extraHeaders,
  };
  res.writeHead(200, headers);
  fs.createReadStream(absTarget).pipe(res);
}

function sendJson(res, statusCode, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function createMeteredWispGateway({
  webVpnSecret,
  quotaApiBases = ['https://203.0.113.11', 'https://campus.example.com'],
  publicDir = path.join(__dirname, '..', 'public'),
  flushIntervalMs = 5000,
  flushByteThreshold = 2 * 1024 * 1024,
  allowLoopbackForTest = false,
  dnsLookupFn = dns.promises.lookup,
}) {
  if (!webVpnSecret) {
    throw new Error('webVpnSecret is required');
  }

  // uid -> { uid, account, nickname, phoneBound, verified, webLimitBytes, webUsedBytes, webRemainingBytes,
  //          usedBytes, limitBytes, remainingBytes, webExceeded, pendingUp, pendingDown, flushing, sockets: Set }
  const uidBuckets = new Map();

  function getOrCreateBucket(uid) {
    const key = String(uid);
    let b = uidBuckets.get(key);
    if (!b) {
      b = {
        uid: key,
        account: '',
        nickname: '',
        phoneBound: false,
        verified: false,
        webLimitBytes: DEFAULT_WEB_LIMIT_BYTES,
        webUsedBytes: 0,
        webRemainingBytes: DEFAULT_WEB_LIMIT_BYTES,
        usedBytes: 0,
        limitBytes: 30 * DEFAULT_WEB_LIMIT_BYTES,
        remainingBytes: 30 * DEFAULT_WEB_LIMIT_BYTES,
        webExceeded: false,
        hydratedAt: 0,
        pendingUp: 0,
        pendingDown: 0,
        flushing: null,
        sockets: new Set(),
      };
      uidBuckets.set(key, b);
    }
    return b;
  }

  function applyRemoteQuotaSnapshot(bucket, q) {
    if (!q) return;
    const unSynced = bucket.pendingUp + bucket.pendingDown;
    if (typeof q.account === 'string') bucket.account = q.account;
    if (typeof q.nickname === 'string') bucket.nickname = q.nickname;
    if (typeof q.phoneBound === 'boolean') bucket.phoneBound = q.phoneBound;
    if (typeof q.verified === 'boolean') bucket.verified = q.verified;
    if (Number.isFinite(q.webLimitBytes)) bucket.webLimitBytes = Number(q.webLimitBytes);
    if (Number.isFinite(q.limitBytes)) bucket.limitBytes = Number(q.limitBytes);

    const baseWebUsed = Math.max(0, Number(q.webUsedBytes || 0));
    const basePoolUsed = Math.max(0, Number(q.usedBytes || 0));
    const baseWebRem = Math.max(0, Number(q.webRemainingBytes ?? bucket.webLimitBytes - baseWebUsed));
    const basePoolRem = Math.max(0, Number(q.remainingBytes ?? bucket.limitBytes - basePoolUsed));

    bucket.webUsedBytes = baseWebUsed + unSynced;
    bucket.usedBytes = basePoolUsed + unSynced;
    bucket.webRemainingBytes = Math.max(0, baseWebRem - unSynced);
    bucket.remainingBytes = Math.max(0, basePoolRem - unSynced);
    bucket.webExceeded = Boolean(q.webExceeded) || bucket.webRemainingBytes <= 0;
    bucket.hydratedAt = Date.now();
  }

  async function hydrateBucketFromLedger(ticket, uid) {
    const bucket = getOrCreateBucket(uid);
    // 10 秒内已同步过且仍有余量时直接复用内存实时桶，降低高频多流握手延迟
    if (bucket.hydratedAt > 0 && Date.now() - bucket.hydratedAt < 10_000) {
      return bucket;
    }
    const resp = await postJsonWithFallback(
      quotaApiBases,
      '/api/vpn/web-verify',
      { uid: String(uid), ticket },
      webVpnSecret
    );
    if (resp && resp.allowed === false && (resp.reason === 'USER_BANNED' || resp.reason === 'USER_NOT_FOUND')) {
      const err = new Error(resp.reason);
      err.statusCode = 403;
      throw err;
    }
    const quotaSnap = resp && resp.quota ? resp.quota : resp;
    if (quotaSnap && typeof quotaSnap === 'object') {
      applyRemoteQuotaSnapshot(bucket, quotaSnap);
    }
    return bucket;
  }

  async function flushBucket(bucket) {
    if (!bucket) return;
    if (bucket.flushing) {
      return bucket.flushing;
    }
    if (bucket.pendingUp <= 0 && bucket.pendingDown <= 0) {
      return;
    }

    const snapUp = bucket.pendingUp;
    const snapDown = bucket.pendingDown;
    bucket.pendingUp = 0;
    bucket.pendingDown = 0;
    const eventId = crypto.randomBytes(12).toString('hex');

    const p = (async () => {
      try {
        const resp = await postJsonWithFallback(
          quotaApiBases,
          '/api/vpn/web-usage',
          {
            items: [
              {
                uid: bucket.uid,
                deltaUploadBytes: snapUp,
                deltaDownloadBytes: snapDown,
                eventId,
              },
            ],
          },
          webVpnSecret
        );
        if (resp && Array.isArray(resp.results)) {
          const r = resp.results.find((item) => String(item.uid) === bucket.uid);
          if (r) {
            applyRemoteQuotaSnapshot(bucket, r);
            if (bucket.webExceeded) {
              cutoffUidStreams(bucket);
            }
          }
        }
      } catch (_) {
        // 网络抖动时退回待刷缓冲，下一轮继续幂等重推
        bucket.pendingUp += snapUp;
        bucket.pendingDown += snapDown;
      } finally {
        bucket.flushing = null;
      }
    })();

    bucket.flushing = p;
    return p;
  }

  async function flushAllNow() {
    const tasks = [];
    for (const bucket of uidBuckets.values()) {
      if (bucket.flushing) {
        tasks.push(bucket.flushing);
      }
      if (bucket.pendingUp > 0 || bucket.pendingDown > 0) {
        tasks.push(flushBucket(bucket));
      }
    }
    await Promise.all(tasks);
    // 若刚才已有在途刷盘且期间又有新增字节，补刷一轮确保测试/停机时 0 残留
    const secondPass = [];
    for (const bucket of uidBuckets.values()) {
      if (bucket.pendingUp > 0 || bucket.pendingDown > 0) {
        secondPass.push(flushBucket(bucket));
      }
    }
    if (secondPass.length > 0) {
      await Promise.all(secondPass);
    }
  }

  function cutoffUidStreams(bucket) {
    bucket.webRemainingBytes = 0;
    bucket.webExceeded = true;
    for (const ctx of Array.from(bucket.sockets)) {
      ctx.terminateForQuota();
    }
    flushBucket(bucket).catch(() => {});
  }

  function chargeBytes(bucket, upDelta, downDelta) {
    const up = Math.max(0, Number(upDelta || 0));
    const down = Math.max(0, Number(downDelta || 0));
    const total = up + down;
    if (total <= 0) return !bucket.webExceeded;

    if (bucket.webExceeded || bucket.webRemainingBytes <= 0) {
      cutoffUidStreams(bucket);
      return false;
    }

    // 即便最后一帧冲破剩余额度，也将实际已消耗或封顶字节计入账本并立即熔断
    const billableTotal = Math.min(total, bucket.webRemainingBytes);
    const billableUp = Math.min(up, billableTotal);
    const billableDown = Math.max(0, billableTotal - billableUp);

    bucket.pendingUp += billableUp;
    bucket.pendingDown += billableDown;
    bucket.webUsedBytes += billableTotal;
    bucket.usedBytes += billableTotal;
    bucket.webRemainingBytes = Math.max(0, bucket.webRemainingBytes - total);
    bucket.remainingBytes = Math.max(0, bucket.remainingBytes - billableTotal);

    if (total > billableTotal || bucket.webRemainingBytes <= 0) {
      cutoffUidStreams(bucket);
      return false;
    }

    if (bucket.pendingUp + bucket.pendingDown >= flushByteThreshold) {
      flushBucket(bucket).catch(() => {});
    }
    return true;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url || '/', 'http://localhost');
      const pathname = parsed.pathname;

      if (pathname === '/health') {
        sendJson(res, 200, { ok: true, service: 'jw-webvpn', ts: Date.now() });
        return;
      }

      if (pathname === '/api/client-quota') {
        const ticket = parsed.searchParams.get('ticket') || '';
        const verified = verifyWebSessionTicket(ticket, webVpnSecret);
        if (!verified) {
          sendJson(res, 401, { error: 'TICKET_EXPIRED', message: '网页代理会话票据已过期' });
          return;
        }
        try {
          const bucket = await hydrateBucketFromLedger(ticket, verified.uid);
          sendJson(res, 200, {
            success: true,
            uid: bucket.uid,
            account: bucket.account || verified.account || '',
            nickname: bucket.nickname || verified.nickname || '',
            phoneBound: bucket.phoneBound,
            verified: bucket.verified,
            webUsedBytes: bucket.webUsedBytes,
            webLimitBytes: bucket.webLimitBytes,
            webRemainingBytes: bucket.webRemainingBytes,
            webExceeded: bucket.webExceeded,
            usedBytes: bucket.usedBytes,
            limitBytes: bucket.limitBytes,
            remainingBytes: bucket.remainingBytes,
          });
        } catch (err) {
          const status = err && err.statusCode ? err.statusCode : 502;
          sendJson(res, status, { error: 'QUOTA_SYNC_FAILED', message: '流量账本同步失败' });
        }
        return;
      }

      if (pathname === '/') {
        res.writeHead(302, { Location: '/web/' });
        res.end();
        return;
      }

      if (pathname === '/web') {
        res.writeHead(302, { Location: `/web/${parsed.search}` });
        res.end();
        return;
      }

      if (pathname.startsWith('/web/')) {
        const rel = pathname.slice('/web/'.length);
        const extra =
          rel === 'sw.js'
            ? { 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' }
            : { 'Cache-Control': 'no-cache' };
        serveStaticFromDir(res, publicDir, rel, extra);
        return;
      }

      if (pathname === '/app') {
        res.writeHead(302, { Location: `/app/${parsed.search}` });
        res.end();
        return;
      }

      if (pathname.startsWith('/app/')) {
        const rel = pathname.slice('/app/'.length);
        const extra =
          rel === 'sw.js'
            ? { 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' }
            : { 'Cache-Control': 'no-cache' };
        serveStaticFromDir(res, publicDir, rel, extra);
        return;
      }

      if (pathname.startsWith('/scramjet/')) {
        serveStaticFromDir(res, scramjetPath, pathname.slice('/scramjet/'.length));
        return;
      }

      if (pathname.startsWith('/baremux/')) {
        serveStaticFromDir(res, baremuxPath, pathname.slice('/baremux/'.length));
        return;
      }

      if (pathname.startsWith('/libcurl/')) {
        serveStaticFromDir(res, libcurlPath, pathname.slice('/libcurl/'.length));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (_) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end('Internal Server Error');
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    const pathname = (() => {
      try {
        return new URL(req.url || '/', 'http://localhost').pathname;
      } catch (_) {
        return '';
      }
    })();

    if (!pathname.startsWith('/wisp/')) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      handleWispConnection(ws, req);
    });
  });

  function handleWispConnection(ws, req) {
    const ticket = extractWispTicket(req.url || '');
    const verified = verifyWebSessionTicket(ticket, webVpnSecret);
    if (!verified) {
      ws.close(4401, 'TICKET_EXPIRED');
      return;
    }

    let closed = false;
    let ready = false;
    const preReadyFrames = [];
    const streams = new Map(); // streamId -> { sock, connected, queue: Buffer[], recvCount, closed }
    let bucket = null;

    function safeSend(buf) {
      if (closed || ws.readyState !== ws.OPEN) return;
      ws.send(buf, { binary: true });
    }

    function destroyAllStreams(sendCloseReason = null) {
      for (const [streamId, st] of streams.entries()) {
        st.closed = true;
        if (sendCloseReason !== null) {
          safeSend(makeClosePacket(streamId, sendCloseReason));
        }
        if (st.sock) {
          st.sock.destroy();
        }
      }
      streams.clear();
    }

    const socketCtx = {
      terminateForQuota() {
        if (closed) return;
        destroyAllStreams(WISP_CLOSE_THROTTLED);
        closed = true;
        try {
          ws.close(4403, 'WEB_QUOTA_EXCEEDED');
        } catch (_) {}
      },
    };

    const expiryDelay = Math.max(1000, Number(verified.exp) - Date.now());
    const expiryTimer = setTimeout(() => {
      if (closed) return;
      destroyAllStreams(WISP_CLOSE_VOLUNTARY);
      closed = true;
      try {
        ws.close(4401, 'TICKET_EXPIRED');
      } catch (_) {}
    }, Math.min(expiryDelay, 0x7fffffff));
    if (expiryTimer.unref) expiryTimer.unref();

    ws.on('close', () => {
      closed = true;
      clearTimeout(expiryTimer);
      destroyAllStreams(null);
      if (bucket) {
        bucket.sockets.delete(socketCtx);
      }
    });

    ws.on('error', () => {
      closed = true;
      clearTimeout(expiryTimer);
      destroyAllStreams(null);
      if (bucket) {
        bucket.sockets.delete(socketCtx);
      }
    });

    ws.on('message', (data, isBinary) => {
      if (closed || !isBinary) return;
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (!ready) {
        if (preReadyFrames.length < 64) preReadyFrames.push(buf);
        return;
      }
      processFrame(buf);
    });

    function closeSingleStream(streamId, reason) {
      const st = streams.get(streamId);
      if (!st) return;
      streams.delete(streamId);
      if (!st.closed) {
        st.closed = true;
        if (reason !== null) {
          safeSend(makeClosePacket(streamId, reason));
        }
      }
      if (st.sock) {
        st.sock.destroy();
      }
    }

    function handleConnectFrame(streamId, payload) {
      if (streamId === 0 || payload.length < 4) {
        safeSend(makeClosePacket(streamId, WISP_CLOSE_INVALID_INFO));
        return;
      }
      if (streams.has(streamId)) {
        closeSingleStream(streamId, WISP_CLOSE_INVALID_INFO);
      }
      if (streams.size >= 128) {
        safeSend(makeClosePacket(streamId, WISP_CLOSE_THROTTLED));
        return;
      }

      const streamType = payload.readUInt8(0);
      const port = payload.readUInt16LE(1);
      const hostname = payload.subarray(3).toString('utf8').trim();

      // 仅开放受控 TCP 流，拒绝 UDP 以确保 TLS/HTTP 流量严格经过逐帧计量与 SSRF 检查
      if (streamType !== WISP_STREAM_TCP || port < 1 || port > 65535 || !hostname) {
        safeSend(makeClosePacket(streamId, WISP_CLOSE_INVALID_INFO));
        return;
      }

      const st = {
        streamId,
        sock: null,
        connected: false,
        closed: false,
        queue: [],
        queuedBytes: 0,
        packetsSinceContinue: 0,
      };
      streams.set(streamId, st);

      resolveSafeTargetHost(hostname, dnsLookupFn, { allowLoopbackForTest })
        .then(({ address, family }) => {
          if (closed || st.closed || !streams.has(streamId)) return;

          const tcpSock = net.createConnection({
            host: address,
            port,
            family,
          });
          st.sock = tcpSock;
          tcpSock.setNoDelay(true);
          tcpSock.setTimeout(120_000);

          tcpSock.on('connect', () => {
            if (closed || st.closed) {
              tcpSock.destroy();
              return;
            }
            st.connected = true;
            if (st.queue.length > 0) {
              for (const chunk of st.queue) {
                tcpSock.write(chunk);
              }
              st.queue.length = 0;
              st.queuedBytes = 0;
              safeSend(makeContinuePacket(streamId, INITIAL_BUFFER_PACKETS));
              st.packetsSinceContinue = 0;
            }
          });

          tcpSock.on('data', (chunk) => {
            if (closed || st.closed) return;
            for (let offset = 0; offset < chunk.length; offset += MAX_DOWNSTREAM_CHUNK) {
              const slice = chunk.subarray(offset, Math.min(chunk.length, offset + MAX_DOWNSTREAM_CHUNK));
              if (!chargeBytes(bucket, 0, slice.length)) {
                return;
              }
              safeSend(makeDataPacket(streamId, slice));
            }
          });

          tcpSock.on('timeout', () => {
            closeSingleStream(streamId, WISP_CLOSE_NETWORK_ERR);
          });

          tcpSock.on('error', (err) => {
            const code = err && err.code === 'ECONNREFUSED' ? WISP_CLOSE_REFUSED : WISP_CLOSE_UNREACHABLE;
            closeSingleStream(streamId, code);
          });

          tcpSock.on('close', () => {
            if (streams.has(streamId)) {
              closeSingleStream(streamId, WISP_CLOSE_VOLUNTARY);
            }
          });
        })
        .catch((err) => {
          const reason = err && err.code === 'ERR_SSRF_BLOCKED' ? WISP_CLOSE_BLOCKED : WISP_CLOSE_UNREACHABLE;
          closeSingleStream(streamId, reason);
        });
    }

    function handleDataFrame(streamId, payload) {
      const st = streams.get(streamId);
      if (!st || st.closed) return;
      if (payload.length === 0) return;

      if (!chargeBytes(bucket, payload.length, 0)) {
        return;
      }

      if (!st.connected || !st.sock) {
        if (st.queuedBytes + payload.length > 512 * 1024) {
          closeSingleStream(streamId, WISP_CLOSE_THROTTLED);
          return;
        }
        st.queue.push(Buffer.from(payload));
        st.queuedBytes += payload.length;
        return;
      }

      const flushed = st.sock.write(payload);
      st.packetsSinceContinue += 1;
      if (flushed) {
        if (st.packetsSinceContinue >= CONTINUE_BATCH_THRESHOLD) {
          st.packetsSinceContinue = 0;
          safeSend(makeContinuePacket(streamId, INITIAL_BUFFER_PACKETS));
        }
      } else {
        st.sock.once('drain', () => {
          if (!closed && !st.closed) {
            st.packetsSinceContinue = 0;
            safeSend(makeContinuePacket(streamId, INITIAL_BUFFER_PACKETS));
          }
        });
      }
    }

    function processFrame(buf) {
      if (buf.length < 5) return;
      const frameType = buf.readUInt8(0);
      const streamId = buf.readUInt32LE(1);
      const payload = buf.subarray(5);

      if (frameType === WISP_TYPE_CONNECT) {
        handleConnectFrame(streamId, payload);
      } else if (frameType === WISP_TYPE_DATA) {
        handleDataFrame(streamId, payload);
      } else if (frameType === WISP_TYPE_CLOSE) {
        const st = streams.get(streamId);
        if (st) {
          st.closed = true;
          streams.delete(streamId);
          if (st.sock) st.sock.end();
        }
      }
    }

    hydrateBucketFromLedger(ticket, verified.uid)
      .then((b) => {
        if (closed) return;
        bucket = b;
        if (bucket.webExceeded || bucket.webRemainingBytes <= 0) {
          closed = true;
          ws.close(4403, 'WEB_QUOTA_EXCEEDED');
          return;
        }
        bucket.sockets.add(socketCtx);
        ready = true;
        // Wisp v1 标准握手：在 streamId = 0 上下发初始缓冲窗口大小
        safeSend(makeContinuePacket(0, INITIAL_BUFFER_PACKETS));
        while (preReadyFrames.length > 0 && !closed) {
          processFrame(preReadyFrames.shift());
        }
      })
      .catch((err) => {
        if (closed) return;
        closed = true;
        const closeCode = err && err.statusCode === 401 ? 4401 : err && err.statusCode === 403 ? 4403 : 4502;
        ws.close(closeCode, 'VERIFY_FAILED');
      });
  }

  const periodicFlushTimer = setInterval(() => {
    for (const bucket of uidBuckets.values()) {
      if (bucket.pendingUp > 0 || bucket.pendingDown > 0) {
        flushBucket(bucket).catch(() => {});
      }
    }
  }, flushIntervalMs);
  if (periodicFlushTimer.unref) periodicFlushTimer.unref();

  async function close() {
    clearInterval(periodicFlushTimer);
    await flushAllNow();
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch (_) {}
    }
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch (_) {
        resolve();
      }
    });
  }

  return {
    server,
    wss,
    uidBuckets,
    flushAllNow,
    close,
  };
}

module.exports = {
  createMeteredWispGateway,
  extractWispTicket,
};
