const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');

function getNodeSecret(overrideSecret) {
  const secret = String(
    overrideSecret !== undefined && overrideSecret !== null
      ? overrideSecret
      : process.env.JW_XRAY_NODE_SECRET || ''
  ).trim();
  if (!secret) {
    throw new Error('[nodeSync] JW_XRAY_NODE_SECRET is required (Fail-Closed)');
  }
  return secret;
}

function assertNodeSyncConfigured() {
  if (process.env.JW_XRAY_MOCK === '1') return;
  getNodeSecret();
}

function normalizeCertSha256(raw) {
  const hex = String(raw || '')
    .trim()
    .replace(/:/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
  if (!hex) return '';
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    throw new Error('[nodeSync] Invalid SHA-256 certificate fingerprint format');
  }
  return hex;
}

function loadCaCert(node) {
  const caFile = String((node && node.caFile) || process.env.JW_XRAY_TLS_CA_FILE || '').trim();
  if (!caFile) return undefined;
  return fs.readFileSync(caFile, 'utf8');
}

// 注：备用节点 203.0.113.20:80 当前不可达（2026-11-26 探测 TCP 超时），
// 故默认启用严格 TLS 校验（rejectUnauthorized: true）+ CA/SHA-256 指纹固定支持；
// 待节点恢复上线后，抓取其 agent.crt 指纹注入 JW_XRAY_NODE_US_CERT_SHA256 即可无缝恢复同步。
function getDefaultNodes() {
  return [
    {
      id: 'tw-changhua',
      label: 'Primary Node (203.0.113.10)',
      url: process.env.JW_XRAY_NODE_TW_URL || 'http://127.0.0.1:3096/internal/xray-sync',
    },
    {
      id: 'us-oregon',
      label: 'Secondary Node (203.0.113.20)',
      url: process.env.JW_XRAY_NODE_US_URL || 'https://203.0.113.20:80/internal/xray-sync',
      certSha256: process.env.JW_XRAY_NODE_US_CERT_SHA256 || '',
    },
  ];
}

function getConfiguredNodes() {
  if (process.env.JW_XRAY_NODES_JSON) {
    try {
      const parsed = JSON.parse(process.env.JW_XRAY_NODES_JSON);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      // fall through
    }
  }
  return getDefaultNodes();
}

function verifyPinnedFingerprint(peerCert, pinnedHex) {
  const actualHex =
    peerCert && typeof peerCert.fingerprint256 === 'string'
      ? peerCert.fingerprint256.replace(/:/g, '').toLowerCase()
      : '';
  if (!/^[0-9a-f]{64}$/.test(actualHex)) {
    return false;
  }
  const actualBuf = Buffer.from(actualHex, 'hex');
  const expectedBuf = Buffer.from(pinnedHex, 'hex');
  if (actualBuf.length !== 32 || expectedBuf.length !== 32) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function callNodeAgent(node, payload, timeoutMs = 4500, options = {}) {
  return new Promise((resolve, reject) => {
    let secret;
    let ca;
    let pinnedHex = '';
    try {
      secret = getNodeSecret(options.nodeSecret);
      pinnedHex = normalizeCertSha256((node && node.certSha256) || options.certSha256 || '');
      if (new URL(node.url).protocol === 'https:') {
        ca = loadCaCert(node);
      }
    } catch (cfgErr) {
      reject(cfgErr);
      return;
    }

    const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
    const ts = String(Date.now());
    const sig = crypto
      .createHmac('sha256', secret)
      .update(`${ts}.`)
      .update(rawBody)
      .digest('hex');

    const parsedUrl = new URL(node.url);
    const isHttps = parsedUrl.protocol === 'https:';
    const transport = isHttps ? https : http;

    const reqOptions = {
      protocol: parsedUrl.protocol,
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (isHttps ? 443 : 80),
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      method: 'POST',
      timeout: timeoutMs,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': rawBody.length,
        'X-JW-Node-Timestamp': ts,
        'X-JW-Node-Signature': sig,
        'User-Agent': 'JWQuotaSync/2.0',
      },
    };

    const deferWriteUntilPinVerified = isHttps && Boolean(pinnedHex) && !ca;
    if (isHttps) {
      reqOptions.agent = false;
      if (ca) {
        reqOptions.ca = ca;
        reqOptions.rejectUnauthorized = true;
        if (pinnedHex) {
          reqOptions.checkServerIdentity = (_host, cert) => {
            if (!verifyPinnedFingerprint(cert, pinnedHex)) {
              return new Error(`${node.id} TLS certificate SHA-256 fingerprint mismatch`);
            }
            return undefined;
          };
        }
      } else if (pinnedHex) {
        // 仅在显式配置了 64 位 SHA-256 叶子证书指纹且无自定义 CA 时，延后至 secureConnect 校验指纹后再发包
        reqOptions.rejectUnauthorized = false;
      } else {
        reqOptions.rejectUnauthorized = true;
      }
    }

    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = transport.request(reqOptions, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (settled) return;
        settled = true;
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(JSON.parse(text || '{}'));
          } catch {
            resolve({ ok: true });
          }
        } else {
          reject(new Error(`${node.id} HTTP ${res.statusCode}: ${text.slice(0, 180)}`));
        }
      });
    });

    if (deferWriteUntilPinVerified) {
      req.on('socket', (socket) => {
        socket.once('secureConnect', () => {
          const peerCert = typeof socket.getPeerCertificate === 'function'
            ? socket.getPeerCertificate(false)
            : null;
          if (!verifyPinnedFingerprint(peerCert, pinnedHex)) {
            const pinErr = new Error(`${node.id} TLS certificate SHA-256 fingerprint mismatch`);
            socket.destroy(pinErr);
            fail(pinErr);
            return;
          }
          req.write(rawBody);
          req.end();
        });
      });
    }

    req.on('timeout', () => {
      req.destroy(new Error(`${node.id} request timeout (${timeoutMs}ms)`));
    });
    req.on('error', (err) => fail(err));

    if (!deferWriteUntilPinVerified) {
      req.write(rawBody);
      req.end();
    }
  });
}

async function syncUpsertSession(sessionId, uuid, expiresAtMs, opts = {}) {
  const includeTaiwanGcp = Boolean(opts && opts.includeTaiwanGcp);
  if (process.env.JW_XRAY_MOCK === '1') {
    return { ok: true, results: [{ id: 'mock', ok: true }] };
  }
  const allNodes = getConfiguredNodes();
  const nodes = includeTaiwanGcp ? allNodes : allNodes.filter((n) => n.id !== 'tw-changhua');
  if (nodes.length === 0) return { ok: true, results: [] };
  const settled = await Promise.allSettled(
    nodes.map((node) =>
      callNodeAgent(node, {
        action: 'upsert',
        sessionId,
        uuid,
        expiresAtMs,
      })
    )
  );

  const results = settled.map((item, idx) => ({
    id: nodes[idx].id,
    label: nodes[idx].label,
    ok: item.status === 'fulfilled',
    data: item.status === 'fulfilled' ? item.value : null,
    error: item.status === 'rejected' ? String(item.reason?.message || item.reason) : null,
  }));

  const anyOk = results.some((r) => r.ok);
  if (!anyOk && includeTaiwanGcp) {
    const errText = results.map((r) => `${r.id}: ${r.error}`).join('; ');
    throw new Error(`Xray 节点同步失败: ${errText}`);
  }
  return { ok: true, results };
}

async function syncRevokeSessions(sessionIds) {
  const cleanIds = Array.from(new Set((sessionIds || []).map((s) => String(s || '').trim()).filter(Boolean)));
  if (cleanIds.length === 0) return { ok: true, results: [] };
  if (process.env.JW_XRAY_MOCK === '1') {
    return { ok: true, results: [{ id: 'mock', ok: true, revoked: cleanIds.length }] };
  }
  const nodes = getConfiguredNodes();
  const settled = await Promise.allSettled(
    nodes.map((node) =>
      callNodeAgent(
        node,
        {
          action: 'revoke',
          sessionIds: cleanIds,
        },
        4000
      )
    )
  );
  const results = settled.map((item, idx) => ({
    id: nodes[idx].id,
    label: nodes[idx].label,
    ok: item.status === 'fulfilled',
    error: item.status === 'rejected' ? String(item.reason?.message || item.reason) : null,
  }));
  return { ok: results.some((r) => r.ok), results };
}

async function getNodesLiveStatus() {
  if (process.env.JW_XRAY_MOCK === '1') {
    return [{ id: 'mock', label: 'Mock Node', online: true, activeSessions: 0, liveXrayUsers: 0 }];
  }
  const nodes = getConfiguredNodes();
  const settled = await Promise.allSettled(
    nodes.map((node) => callNodeAgent(node, { action: 'status' }, 3000))
  );
  return settled.map((item, idx) => {
    if (item.status === 'fulfilled') {
      return {
        id: nodes[idx].id,
        label: nodes[idx].label,
        online: true,
        activeSessions: Number(item.value?.activeSessions || 0),
        liveXrayUsers: Number(item.value?.liveXrayUsers || 0),
        serverTimeMs: Number(item.value?.serverTimeMs || 0),
      };
    }
    return {
      id: nodes[idx].id,
      label: nodes[idx].label,
      online: false,
      activeSessions: 0,
      liveXrayUsers: 0,
      error: String(item.reason?.message || item.reason),
    };
  });
}

module.exports = {
  getNodeSecret,
  assertNodeSyncConfigured,
  normalizeCertSha256,
  callNodeAgent,
  syncUpsertSession,
  syncRevokeSessions,
  getNodesLiveStatus,
};
