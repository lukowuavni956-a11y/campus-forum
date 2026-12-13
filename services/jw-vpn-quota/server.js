'use strict';

const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const {
  PHONE_BIND_PATH,
  VPN_DOWNLOAD_URL,
  VPN_DOWNLOAD_PATH,
  getBeijingMonthKey,
  resolvePhoneBinding,
  createQuotaStore,
} = require('./quotaCore');
const {
  assertClientKeysConfigured,
  buildEphemeralMihomoYaml,
  encryptConfigEnvelope,
  verifyClientAttestation,
  isLegacyClientRequest,
  isVersionAtLeast,
  getClientReleaseInfo,
  getDirectDownloadUrlByUa,
} = require('./configBuilder');
const {
  assertNodeSyncConfigured,
  syncUpsertSession,
  syncRevokeSessions,
  getNodesLiveStatus,
} = require('./nodeSync');


function isDeveloperUser(user) {
  if (!user) return false;
  const acct = String(user.account || '').trim().toLowerCase();
  return Boolean(
    user.is_admin === 1 ||
    user.is_admin === true ||
    acct === 'admin' ||
    String(user.uid) === '10000001'
  );
}

const KNOWN_WEAK_JWT_SECRET_HASHES = new Set([
  '4315a66b4ad3d0a5d26a636ca6d094522e8b4bef9ebf92482a60c3c067c1f0f7',
  '79a37d44d8a763df484868652af1cbed51820409d3384d44e8c7b7b95c0dd5a5',
  'ec485373b8e90b8e64163375339293c5c7ec4a2a9904046a0f9e0a32e7e0d5bc',
  '23f4d99f562bdf88d62b016cf99f0e32cc510c6f2cb567c3ff9db5639b2ee810',
  '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
  'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f',
]);

function loadLocalEnvFile(envFilePath = path.join(__dirname, '.env')) {
  try {
    if (!fs.existsSync(envFilePath)) return;
    const lines = fs.readFileSync(envFilePath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const m = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/);
      if (!m) continue;
      const key = m[1];
      const val = m[2].trim().replace(/^['"]|['"]$/g, '');
      if (process.env[key] === undefined && val) {
        process.env[key] = val;
      }
    }
  } catch (_) {}
}

function readEnvFileVar(filePaths, keyName) {
  const re = new RegExp(`^\\s*${keyName}\\s*=\\s*(.+)\\s*$`);
  for (const fp of filePaths) {
    try {
      if (!fs.existsSync(fp)) continue;
      const lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        if (line.trim().startsWith('#')) continue;
        const m = line.match(re);
        if (m) {
          const val = m[1].trim().replace(/^['"]|['"]$/g, '');
          if (val) return val;
        }
      }
    } catch (_) {}
  }
  return null;
}

function loadJwtSecret(envFiles = [path.join(__dirname, '.env')]) {
  const raw = String(
    (process.env.JWT_SECRET && process.env.JWT_SECRET.trim()) ||
      readEnvFileVar(envFiles, 'JWT_SECRET') ||
      ''
  ).trim();

  if (!raw) {
    throw new Error('[jw-vpn-quota] FATAL: JWT_SECRET is required in env or .env (Fail-Closed)');
  }
  if (raw.length < 32) {
    throw new Error('[jw-vpn-quota] FATAL: JWT_SECRET must be at least 32 characters (Fail-Closed)');
  }
  if (process.env.JWT_STRICT_SECRET === '1') {
    const digest = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
    if (KNOWN_WEAK_JWT_SECRET_HASHES.has(digest)) {
      throw new Error('[jw-vpn-quota] FATAL: JWT_SECRET uses a banned weak/default value (Fail-Closed)');
    }
  }
  return raw;
}

function loadWebVpnSecret(
  envFiles = [path.join(__dirname, '.env')]
) {
  if (process.env.WEBVPN_SHARED_SECRET && process.env.WEBVPN_SHARED_SECRET.trim()) {
    return process.env.WEBVPN_SHARED_SECRET.trim();
  }
  return readEnvFileVar(envFiles, 'WEBVPN_SHARED_SECRET') || '';
}

function loadWebVpnAppUrl(
  envFiles = [path.join(__dirname, '.env')]
) {
  if (process.env.WEBVPN_APP_URL && process.env.WEBVPN_APP_URL.trim()) {
    return process.env.WEBVPN_APP_URL.trim();
  }
  return readEnvFileVar(envFiles, 'WEBVPN_APP_URL') || '/web/';
}

function extractToken(req, body = null) {
  const auth = req.headers['authorization'];
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  if (body && typeof body.token === 'string' && body.token.trim()) {
    const t = body.token.trim();
    return t.startsWith('Bearer ') ? t.slice(7).trim() : t;
  }
  const cookie = req.headers['cookie'];
  if (typeof cookie === 'string') {
    const m = cookie.match(/(?:^|;\s*)auth_token=([^;]+)/);
    if (m) return decodeURIComponent(m[1].trim());
  }
  return null;
}

function normalizeIp(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s || s.toLowerCase() === 'unknown') return '';

  if (s.startsWith('[')) {
    const endBracket = s.indexOf(']');
    if (endBracket > 1) {
      s = s.slice(1, endBracket);
    }
  }

  if (s.toLowerCase().startsWith('::ffff:')) {
    s = s.slice(7);
  }

  const colonCount = (s.match(/:/g) || []).length;
  if (colonCount === 1 && s.includes('.')) {
    s = s.split(':')[0];
  }

  s = s.trim().toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(s)) return '';
  return s;
}

function ipv4ToUint32(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    num = ((num << 8) | n) >>> 0;
  }
  return num >>> 0;
}

function doesIpMatchRule(ip, rule) {
  if (!ip || !rule) return false;
  if (ip === rule) return true;
  if (rule.includes('/')) {
    const [base, prefixRaw] = rule.split('/');
    const prefix = Number(prefixRaw);
    const ipNum = ipv4ToUint32(ip);
    const baseNum = ipv4ToUint32(base);
    if (ipNum !== null && baseNum !== null && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32) {
      const mask = prefix === 0 ? 0 : (~((1 << (32 - prefix)) - 1)) >>> 0;
      return (ipNum & mask) === (baseNum & mask);
    }
  }
  return false;
}

function getTrustedProxyRules() {
  const rules = new Set(['127.0.0.1', '::1']);
  const raw = (process.env.TRUSTED_PROXY_IPS || '').trim();
  if (raw) {
    for (const part of raw.split(',')) {
      let item = part.trim().toLowerCase();
      if (!item) continue;
      if (item.startsWith('::ffff:')) {
        item = item.slice(7);
      }
      if (item.includes('/')) {
        rules.add(item);
      } else {
        const clean = normalizeIp(item);
        if (clean) rules.add(clean);
      }
    }
  }
  return Array.from(rules);
}

function isTrustedProxyIp(rawIp) {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  if (ip === '127.0.0.1' || ip === '::1') return true;
  const rules = getTrustedProxyRules();
  for (const rule of rules) {
    if (doesIpMatchRule(ip, rule)) {
      return true;
    }
  }
  return false;
}

function isLoopbackIp(ip) {
  const clean = normalizeIp(ip);
  if (!clean) return true;
  return (
    clean === '127.0.0.1' ||
    clean === '::1' ||
    clean === '0.0.0.0' ||
    clean === '::' ||
    clean.startsWith('127.')
  );
}

function getHeaderSingleIp(val) {
  if (typeof val === 'string') return normalizeIp(val);
  if (Array.isArray(val) && val.length > 0) return normalizeIp(val[0]);
  return '';
}

function extractClientIp(req) {
  const rawSocketAddr =
    (req.socket && req.socket.remoteAddress) ||
    (req.connection && req.connection.remoteAddress);
  const socketIp = normalizeIp(rawSocketAddr);

  if (!socketIp || !isTrustedProxyIp(socketIp)) {
    return socketIp || '127.0.0.1';
  }

  if (process.env.TRUST_CF_CONNECTING_IP === 'true') {
    const cfClean = getHeaderSingleIp(req.headers['cf-connecting-ip']);
    if (cfClean && !isLoopbackIp(cfClean)) {
      return cfClean;
    }
  }

  const xRealClean = getHeaderSingleIp(req.headers['x-real-ip']);
  if (xRealClean && !isTrustedProxyIp(xRealClean)) {
    return xRealClean;
  }

  const rawXff = req.headers['x-forwarded-for'];
  const xffParts = [];
  if (typeof rawXff === 'string' && rawXff.trim()) {
    for (const part of rawXff.split(',')) {
      const clean = normalizeIp(part);
      if (clean) xffParts.push(clean);
    }
  } else if (Array.isArray(rawXff)) {
    for (const entry of rawXff) {
      if (typeof entry !== 'string') continue;
      for (const part of entry.split(',')) {
        const clean = normalizeIp(part);
        if (clean) xffParts.push(clean);
      }
    }
  }

  if (xffParts.length > 0) {
    for (let i = xffParts.length - 1; i >= 0; i--) {
      if (!isTrustedProxyIp(xffParts[i])) {
        return xffParts[i];
      }
    }
    return xffParts[0];
  }

  if (xRealClean) {
    return xRealClean;
  }

  return socketIp;
}

function shouldUseSecureCookie(req) {
  if (process.env.ALLOW_INSECURE_COOKIE === 'true') {
    return false;
  }
  if (process.env.FORCE_SECURE_COOKIE === 'true') {
    return true;
  }
  if (process.env.NODE_ENV === 'production') {
    return true;
  }
  if (!req) {
    return false;
  }
  if (req.socket && req.socket.encrypted === true) {
    return true;
  }
  const rawSocketAddr =
    (req.socket && req.socket.remoteAddress) ||
    (req.connection && req.connection.remoteAddress);
  const socketIp = normalizeIp(rawSocketAddr);
  if (socketIp && isTrustedProxyIp(socketIp)) {
    const rawProto = req.headers && req.headers['x-forwarded-proto'];
    const firstProto = (Array.isArray(rawProto) ? rawProto[0] : rawProto || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (firstProto === 'https') {
      return true;
    }
  }
  return false;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'Referrer-Policy': 'no-referrer',
    'Date': new Date().toUTCString(),
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendRedirectWithAuth(req, res, validToken, targetPath) {
  const headers = {
    Location: targetPath,
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'Referrer-Policy': 'no-referrer',
  };
  if (validToken) {
    const maxAge = 30 * 24 * 3600;
    const secureFlag = shouldUseSecureCookie(req) ? '; Secure' : '';
    const safeToken = encodeURIComponent(validToken);
    headers['Set-Cookie'] = `auth_token=${safeToken}; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=${maxAge}`;
  }
  res.writeHead(302, headers);
  res.end();
}

function readJsonBody(req, maxBytes = 131072) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let aborted = false;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > maxBytes) {
        aborted = true;
        req.destroy();
        const err = new Error('Payload too large');
        err.status = 413;
        reject(err);
      }
    });
    req.on('end', () => {
      if (aborted) return;
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        const err = new Error('Invalid JSON body');
        err.status = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function createQuotaHttpServer({ store, syncOps = null }) {
  const upsertNodeFn = (syncOps && syncOps.syncUpsertSession) || syncUpsertSession;
  const revokeNodeFn = (syncOps && syncOps.syncRevokeSessions) || syncRevokeSessions;
  const liveNodesFn = (syncOps && syncOps.getNodesLiveStatus) || getNodesLiveStatus;

  // 10s 后台巡检守护：任何超过 105 秒未发心跳的专属客户端会话立即原地作废并同步踢出 Xray 内存
  const watchdogTimer = setInterval(async () => {
    try {
      const expiredIds = store.sweepExpiredSessions();
      if (expiredIds.length > 0) {
        console.log(
          `[jw-vpn-quota] heartbeat timeout -> revoking ${expiredIds.length} session(s): ${expiredIds.join(', ')}`
        );
        await revokeNodeFn(expiredIds).catch((err) => {
          console.error('[jw-vpn-quota] watchdog node revoke warning:', err.message);
        });
      }
    } catch (err) {
      console.error('[jw-vpn-quota] watchdog error:', err);
    }
  }, 10_000);
  if (typeof watchdogTimer.unref === 'function') {
    watchdogTimer.unref();
  }

  return http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';

      if (req.method === 'GET' && (pathname === '/api/vpn/health' || pathname === '/healthz')) {
        return sendJson(res, 200, {
          success: true,
          status: 'ok',
          version: '2.0.0',
          phoneGateEnabled: true,
          webVpnEnabled: true,
          ephemeralHeartbeatEnabled: true,
          heartbeatIntervalSec: store.heartbeatIntervalSec,
          sessionTtlSec: Math.floor(store.sessionTtlMs / 1000),
          monthKey: getBeijingMonthKey(),
          serverTimeMs: Date.now(),
        });
      }


      if (req.method === 'GET' && pathname === '/api/vpn/client/update-manifest') {
        const att = verifyClientAttestation(req, '/api/vpn/client/update-manifest', { allowOutdatedVersion: true });
        if (!att.ok) {
          if (att.code !== 'CLIENT_UPGRADE_REQUIRED') {
            return sendJson(res, 403, {
              success: false,
              code: 'FORBIDDEN',
              error: 'Forbidden',
            });
          }
          const rel = att.release || getClientReleaseInfo(att.platform || 'windows');
          return sendJson(res, 403, {
            success: false,
            code: att.code,
            forceUpdate: true,
            latestVersion: rel.latestVersion,
            downloadUrl: rel.downloadUrl,
            backupDownloadUrl: rel.backupDownloadUrl,
            sha256: rel.sha256,
            sizeBytes: rel.sizeBytes,
            notes: rel.notes,
            serverTimeMs: Date.now(),
            error: att.error,
          });
        }
        const rel = getClientReleaseInfo(att.platform);
        const minVer = rel.minVersion || rel.latestVersion;
        const needsUpdate = !isVersionAtLeast(att.version, minVer);
        return sendJson(res, 200, {
          success: true,
          platform: att.platform,
          currentVersion: att.version,
          latestVersion: rel.latestVersion,
          minVersion: minVer,
          needsUpdate,
          forceUpdate: Boolean(needsUpdate && rel.forceUpdate !== false),
          downloadUrl: rel.downloadUrl,
          backupDownloadUrl: rel.backupDownloadUrl,
          sha256: rel.sha256,
          sizeBytes: rel.sizeBytes,
          notes: rel.notes,
          serverTimeMs: Date.now(),
        });
      }

      if (req.method === 'POST' && pathname === '/api/vpn/jump-ticket') {
        const body = await readJsonBody(req);
        const auth = store.validateTokenAndGetUser(extractToken(req, body));
        if (auth.errorStatus) {
          return sendJson(res, auth.errorStatus, {
            success: false,
            code: auth.errorCode,
            error: auth.errorMsg,
          });
        }
        const jt = store.issueJumpTicket(auth.user.uid, auth.token);
        return sendJson(res, 200, {
          success: true,
          ticket: jt.ticket,
          expiresAt: jt.expiresAt,
          expiresInSec: jt.expiresInSec,
          jumpPath: `/api/vpn/jump-bind-phone?ticket=${encodeURIComponent(jt.ticket)}`,
        });
      }

      if ((req.method === 'GET' || req.method === 'POST') && pathname === '/api/vpn/jump-bind-phone') {
        if (parsedUrl.searchParams.has('token')) {
          return sendJson(res, 400, {
            success: false,
            code: 'QUERY_TOKEN_FORBIDDEN',
            error: '禁止通过 URL Query 参数传递 JWT，请使用一次性 jump-ticket 或请求头鉴权。',
          });
        }

        const body = req.method === 'POST' ? await readJsonBody(req) : null;
        const ticketParam = (
          parsedUrl.searchParams.get('ticket') ||
          (body && typeof body.ticket === 'string' ? body.ticket : '') ||
          ''
        ).trim();

        let validToken = null;
        let alreadyBound = false;

        if (ticketParam) {
          const consumed = store.consumeJumpTicket(ticketParam);
          if (!consumed) {
            return sendJson(res, 401, {
              success: false,
              code: 'INVALID_OR_EXPIRED_TICKET',
              error: '跳转票据无效或已过期，请返回客户端重试。',
            });
          }
          const check = store.validateTokenAndGetUser(consumed.token);
          if (!check || check.errorStatus || !check.user || String(check.user.uid) !== consumed.uid) {
            return sendJson(res, (check && check.errorStatus) || 401, {
              success: false,
              code: (check && check.errorCode) || 'UNAUTHORIZED',
              error: (check && check.errorMsg) || '登录凭证无效',
            });
          }
          validToken = check.token;
          alreadyBound = resolvePhoneBinding(check.user).phoneBound;
        } else {
          const headerOrCookieToken = extractToken(req, null);
          const check = headerOrCookieToken ? store.validateTokenAndGetUser(headerOrCookieToken) : null;
          validToken = check && check.user ? check.token : null;
          alreadyBound = check && check.user ? resolvePhoneBinding(check.user).phoneBound : false;
        }

        if (alreadyBound) {
          const directPkgUrl = getDirectDownloadUrlByUa(req);
          return sendRedirectWithAuth(req, res, validToken, directPkgUrl);
        }

        return sendRedirectWithAuth(req, res, validToken, PHONE_BIND_PATH);
      }

      // 1. 海外 WebVPN 网关内部回调接口（X-WebVpn-Secret 鉴权）
      if (pathname === '/api/vpn/web-verify' || pathname === '/api/vpn/web-usage') {
        if (req.method !== 'POST') {
          return sendJson(res, 405, { success: false, error: 'Method Not Allowed' });
        }
        const secretHdr = req.headers['x-webvpn-secret'];
        if (!store.verifyWebSecret(typeof secretHdr === 'string' ? secretHdr : '')) {
          return sendJson(res, 403, { success: false, error: 'Forbidden' });
        }

        const body = await readJsonBody(req, 524288);
        if (pathname === '/api/vpn/web-verify') {
          let verifiedTicket = null;
          if (body.ticket) {
            verifiedTicket = store.verifyWebSessionTicket(String(body.ticket));
            if (!verifiedTicket) {
              return sendJson(res, 401, { success: false, error: 'Invalid or expired ticket' });
            }
          }
          const uid = String(body.uid || (verifiedTicket && verifiedTicket.uid) || '').trim();
          if (!uid) return sendJson(res, 400, { success: false, error: 'Missing uid' });
          const userRow = store.queryCampusUserByUid(uid);
          if (!userRow || userRow.is_banned === 1) {
            return sendJson(res, 200, {
              success: true,
              allowed: false,
              reason: !userRow ? 'USER_NOT_FOUND' : 'USER_BANNED',
              webRemainingBytes: 0,
              webExceeded: true,
            });
          }
          const control = store.getUserVpnControl(uid);
          if (control.vpnBanned) {
            return sendJson(res, 200, {
              success: true,
              allowed: false,
              reason: 'VPN_BANNED',
              webRemainingBytes: 0,
              webExceeded: true,
            });
          }
          const snap = store.getQuotaPayload(userRow);
          return sendJson(res, 200, {
            success: true,
            allowed: !snap.webExceeded,
            quota: snap,
            uid: snap.uid,
            account: snap.account,
            nickname: snap.nickname,
            webUsedBytes: snap.webUsedBytes,
            webLimitBytes: snap.webLimitBytes,
            webRemainingBytes: snap.webRemainingBytes,
            webExceeded: snap.webExceeded,
            usedBytes: snap.usedBytes,
            limitBytes: snap.limitBytes,
            remainingBytes: snap.remainingBytes,
            phoneBound: snap.phoneBound,
            verified: snap.verified,
          });
        }

        const items = Array.isArray(body.items)
          ? body.items
          : body.uid
          ? [body]
          : [];
        const results = store.recordWebUsageBatch(items);
        return sendJson(res, 200, { success: true, results });
      }

      // 2. 超级管理员 VPN 客户端管控台内部接口（X-WebVpn-Secret 鉴权，由 Next.js /api/admin/vpn/* 代理）
      if (pathname === '/api/vpn/admin/users' || pathname === '/api/vpn/admin/action') {
        const secretHdr = req.headers['x-webvpn-secret'];
        if (!store.verifyWebSecret(typeof secretHdr === 'string' ? secretHdr : '')) {
          return sendJson(res, 403, { success: false, error: 'Forbidden' });
        }

        if (pathname === '/api/vpn/admin/users') {
          if (req.method !== 'GET') {
            return sendJson(res, 405, { success: false, error: 'Method Not Allowed' });
          }
          const expiredIds = store.sweepExpiredSessions();
          if (expiredIds.length > 0) {
            revokeNodeFn(expiredIds).catch(() => {});
          }
          const filter = parsedUrl.searchParams.get('filter') || 'all';
          const search = parsedUrl.searchParams.get('search') || '';
          const limit = Number(parsedUrl.searchParams.get('limit') || 100);

          const [data, nodes] = await Promise.all([
            Promise.resolve(store.listAdminVpnUsers({ filter, search, limit })),
            liveNodesFn(),
          ]);

          return sendJson(res, 200, {
            success: true,
            ...data,
            nodes,
          });
        }

        if (req.method !== 'POST') {
          return sendJson(res, 405, { success: false, error: 'Method Not Allowed' });
        }
        const body = await readJsonBody(req);
        const action = String(body.action || '').trim();
        if (!action) {
          return sendJson(res, 400, { success: false, error: '缺少操作类型 (action)' });
        }
        if (action !== 'kick_all_online' && (!body.uid || typeof body.uid !== 'string')) {
          return sendJson(res, 400, { success: false, error: '缺少目标用户 uid' });
        }

        const result = store.performAdminVpnAction({
          action,
          uid: body.uid || null,
          sessionId: body.sessionId || null,
          reason: body.reason,
          customLimitGb: body.customLimitGb,
          maxSessions: body.maxSessions,
          adminNote: body.adminNote,
          adminUid: body.adminUid || 'admin',
        });

        if (result.revokedSessionIds && result.revokedSessionIds.length > 0) {
          await revokeNodeFn(result.revokedSessionIds).catch((err) => {
            console.error('[jw-vpn-quota] admin action node revoke warning:', err.message);
          });
        }

        return sendJson(res, 200, {
          success: true,
          revokedCount: result.revokedSessionIds.length,
          revokedSessionIds: result.revokedSessionIds,
        });
      }

      // 3. 旧版 v1 客户端流量上报接口永久废除（同时通过 PHONE_BIND_REQUIRED / phoneBound:false 立即踢掉存量在线旧版客户端）
      if (pathname === '/api/vpn/usage') {
        if (req.method !== 'POST') {
          return sendJson(res, 405, { success: false, error: 'Method Not Allowed' });
        }
        const directPkgUrl = getDirectDownloadUrlByUa(req);
        return sendJson(res, 403, {
          success: false,
          code: 'PHONE_BIND_REQUIRED',
          upgradeRequired: true,
          forceDisconnect: true,
          forceUpdate: true,
          phoneBound: false,
          phoneBindUrl: directPkgUrl,
          downloadUrl: directPkgUrl,
          serverTimeMs: Date.now(),
          error: '发现必装修复更新，正在直接为您下载最新客户端安装包（无需打开论坛）。',
        });
      }

      // 4. v2 专属客户端动态会话接口（严格验证协议头与 HMAC 签名）
      if (
        pathname === '/api/vpn/client/bootstrap' ||
        pathname === '/api/vpn/client/heartbeat' ||
        pathname === '/api/vpn/client/disconnect'
      ) {
        if (req.method !== 'POST') {
          return sendJson(res, 405, { success: false, error: 'Method Not Allowed' });
        }

        const body = await readJsonBody(req);

        if (pathname === '/api/vpn/client/disconnect') {
          const auth = store.validateTokenAndGetUser(extractToken(req, body));
          if (auth.errorStatus) {
            return sendJson(res, auth.errorStatus, {
              success: false,
              code: auth.errorCode,
              error: auth.errorMsg,
            });
          }
          const { revokedSessionIds } = store.disconnectClientSession({
            uidOrRow: auth.user,
            sessionId: body.sessionId,
            uploadBytes: body.uploadBytes ?? body.deltaUploadBytes ?? 0,
            downloadBytes: body.downloadBytes ?? body.deltaDownloadBytes ?? 0,
            eventId: body.eventId || null,
          });
          if (revokedSessionIds.length > 0) {
            await revokeNodeFn(revokedSessionIds).catch(() => {});
          }
          return sendJson(res, 200, {
            success: true,
            revoked: revokedSessionIds.length > 0,
            revokedSessionIds,
            quota: store.getQuotaPayload(auth.user),
          });
        }

        const att = verifyClientAttestation(req, pathname);
        if (!att.ok) {
          const rel = att.release || getClientReleaseInfo(att.platform || (/android/i.test(String(req.headers['user-agent'] || '')) ? 'android' : 'windows'));
          return sendJson(res, 403, {
            success: false,
            code: att.code,
            forceDisconnect: true,
            forceUpdate: att.code === 'CLIENT_UPGRADE_REQUIRED',
            latestVersion: rel.latestVersion,
            downloadUrl: rel.downloadUrl,
            backupDownloadUrl: rel.backupDownloadUrl,
            sha256: rel.sha256,
            sizeBytes: rel.sizeBytes,
            notes: rel.notes,
            serverTimeMs: Date.now(),
            error: att.error,
          });
        }

        const auth = store.validateTokenAndGetUser(extractToken(req, body));
        if (auth.errorStatus) {
          return sendJson(res, auth.errorStatus, {
            success: false,
            code: auth.errorCode,
            forceDisconnect: true,
            error: auth.errorMsg,
          });
        }

        if (pathname === '/api/vpn/client/bootstrap') {
          const clientNonce = String(body.clientNonce || '').trim();
          if (clientNonce.length < 12 || clientNonce.length > 128) {
            return sendJson(res, 400, {
              success: false,
              code: 'INVALID_NONCE',
              error: '缺少有效的客户端安全随机数 (clientNonce)',
            });
          }

          const created = store.createClientSession({
            uidOrRow: auth.user,
            platform: att.platform,
            version: att.version,
            deviceId: body.deviceId || null,
            selectedNode: body.selectedNode || null,
            clientIp: extractClientIp(req),
          });

          if (!created.ok) {
            return sendJson(res, created.status || 403, {
              success: false,
              code: created.code,
              forceDisconnect: true,
              phoneBound: created.phoneBound,
              phoneBindUrl: created.phoneBindUrl,
              quota: created.quota || null,
              error: created.error,
            });
          }

          if (created.evictedSessionIds && created.evictedSessionIds.length > 0) {
            revokeNodeFn(created.evictedSessionIds).catch((err) => {
              console.error('[jw-vpn-quota] evict old session warning:', err.message);
            });
          }

          try {
            await upsertNodeFn(created.sessionId, created.ephemeralUuid, created.expiresAt, { includeTaiwanGcp: isDeveloperUser(auth.user) });
          } catch (syncErr) {
            store.disconnectClientSession({ uidOrRow: auth.user, sessionId: created.sessionId });
            console.error('[jw-vpn-quota] bootstrap Xray sync failed:', syncErr);
            return sendJson(res, 503, {
              success: false,
              code: 'NODE_SYNC_FAILED',
              error: 'VPN 节点动态凭证下发繁忙，请稍后重试。',
            });
          }

          const yamlText = buildEphemeralMihomoYaml({
            ephemeralUuid: created.ephemeralUuid,
            platform: att.platform,
            isDeveloper: isDeveloperUser(auth.user),
          });
          const configEnvelope = encryptConfigEnvelope({
            yamlText,
            uid: String(auth.user.uid),
            sessionId: created.sessionId,
            clientNonce,
          });

          return sendJson(res, 200, {
            success: true,
            sessionId: created.sessionId,
            expiresAt: created.expiresAt,
            heartbeatIntervalSec: created.heartbeatIntervalSec,
            sessionTtlSec: created.sessionTtlSec,
            serverTimeMs: Date.now(),
            configEnvelope,
            quota: created.quota,
          });
        }

        // /api/vpn/client/heartbeat
        const hb = store.heartbeatClientSession({
          uidOrRow: auth.user,
          sessionId: body.sessionId,
          uploadBytes: body.uploadBytes ?? body.deltaUploadBytes ?? 0,
          downloadBytes: body.downloadBytes ?? body.deltaDownloadBytes ?? 0,
          activeNode: body.activeNode || null,
          clientIp: extractClientIp(req),
          eventId: body.eventId || null,
        });

        if (!hb.ok) {
          if (hb.revokeSessionIds && hb.revokeSessionIds.length > 0) {
            await revokeNodeFn(hb.revokeSessionIds).catch(() => {});
          }
          return sendJson(res, hb.status || 403, {
            success: false,
            code: hb.code,
            forceDisconnect: true,
            phoneBound: hb.phoneBound,
            phoneBindUrl: hb.phoneBindUrl,
            quota: hb.quota || null,
            error: hb.error,
          });
        }

        await upsertNodeFn(hb.sessionId, hb.ephemeralUuid, hb.expiresAt, { includeTaiwanGcp: isDeveloperUser(auth.user) }).catch((err) => {
          console.error('[jw-vpn-quota] heartbeat node renew warning:', err.message);
        });

        return sendJson(res, 200, {
          success: true,
          sessionValid: true,
          sessionId: hb.sessionId,
          expiresAt: hb.expiresAt,
          heartbeatIntervalSec: hb.heartbeatIntervalSec,
          sessionTtlSec: hb.sessionTtlSec,
          serverTimeMs: Date.now(),
          quota: hb.quota,
        });
      }

      // 5. 常规用户路由（网页端 /vpn 与新版 v2 客户端额度查询）
      const knownUserRoutes = new Set([
        '/api/vpn/quota',
        '/api/vpn/web-session',
        '/api/vpn/onboarding',
      ]);
      if (!knownUserRoutes.has(pathname)) {
        return sendJson(res, 404, { success: false, error: 'Not Found' });
      }

      if (pathname === '/api/vpn/quota' && req.method === 'GET') {
        if (isLegacyClientRequest(req)) {
          const isAnd = /android/i.test(String(req.headers['user-agent'] || ''));
          const rel = getClientReleaseInfo(isAnd ? 'android' : 'windows');
          return sendJson(res, 403, {
            success: false,
            code: 'CLIENT_UPGRADE_REQUIRED',
            forceDisconnect: true,
            forceUpdate: true,
            latestVersion: rel.latestVersion,
            downloadUrl: rel.downloadUrl,
            backupDownloadUrl: rel.backupDownloadUrl,
            sha256: rel.sha256,
            sizeBytes: rel.sizeBytes,
            notes: rel.notes,
            serverTimeMs: Date.now(),
            error: `发现必装修复版本 (v${rel.latestVersion})，正在直接下载覆盖更新（无需跳转论坛）。`,
          });
        }

        const isNativeClient = Boolean(req.headers['x-jw-client-protocol']);
        if (isNativeClient) {
          const att = verifyClientAttestation(req, '/api/vpn/quota');
          if (!att.ok) {
            const rel = att.release || getClientReleaseInfo(att.platform || 'windows');
            return sendJson(res, 403, {
              success: false,
              code: att.code,
              forceDisconnect: true,
              forceUpdate: att.code === 'CLIENT_UPGRADE_REQUIRED',
              latestVersion: rel.latestVersion,
              downloadUrl: rel.downloadUrl,
              backupDownloadUrl: rel.backupDownloadUrl,
              sha256: rel.sha256,
              sizeBytes: rel.sizeBytes,
              notes: rel.notes,
              serverTimeMs: Date.now(),
              error: att.error,
            });
          }
        }

        const auth = store.validateTokenAndGetUser(extractToken(req));
        if (auth.errorStatus) {
          return sendJson(res, auth.errorStatus, {
            success: false,
            code: auth.errorCode,
            error: auth.errorMsg,
          });
        }

        const payload = store.getQuotaPayload(auth.user);
        if (isNativeClient && payload.vpnBanned) {
          return sendJson(res, 403, {
            success: false,
            code: 'VPN_BANNED',
            forceDisconnect: true,
            error: payload.vpnBanReason
              ? `您的 VPN 客户端权限已被管理员停用：${payload.vpnBanReason}`
              : '您的 VPN 客户端权限已被管理员停用，如有疑问请联系管理员。',
          });
        }

        return sendJson(res, 200, payload);
      }

      const auth = store.validateTokenAndGetUser(extractToken(req));
      if (auth.errorStatus) {
        return sendJson(res, auth.errorStatus, {
          success: false,
          code: auth.errorCode,
          error: auth.errorMsg,
        });
      }

      if (req.method === 'POST' && pathname === '/api/vpn/web-session') {
        await readJsonBody(req);
        if (!isDeveloperUser(auth.user)) {
          return sendJson(res, 403, {
            success: false,
            code: 'DEV_ONLY_WEBVPN',
            error: '网页版轻量通道当前仅供开发者调试，请点击右侧「下载Campus VPN 客户端」使用全量 75+ 高速专线节点！',
          });
        }
        const sess = store.issueWebSessionTicket(auth.user);
        return sendJson(res, 200, sess);
      }

      if (req.method === 'POST' && pathname === '/api/vpn/onboarding') {
        const body = await readJsonBody(req);
        const action = String(body.action || 'dismiss');
        const source = String(body.source || 'popup');
        const snap = store.updateOnboarding({
          uid: auth.user,
          action,
          source,
        });
        return sendJson(res, 200, snap);
      }

      return sendJson(res, 405, { success: false, error: 'Method Not Allowed' });
    } catch (err) {
      if (err && err.status && err.status >= 400 && err.status < 500) {
        return sendJson(res, err.status, {
          success: false,
          code: err.code || 'BAD_REQUEST',
          error: err.message,
        });
      }
      console.error('[jw-vpn-quota] internal error:', err);
      return sendJson(res, 500, { success: false, error: '服务器内部错误' });
    }
  });
}

if (require.main === module) {
  loadLocalEnvFile(path.join(__dirname, '.env'));

  let jwtSecret;
  let webVpnSecret;
  try {
    jwtSecret = loadJwtSecret();
    webVpnSecret = loadWebVpnSecret();
    if (!webVpnSecret) {
      throw new Error('[jw-vpn-quota] FATAL: WEBVPN_SHARED_SECRET is required in env or .env');
    }
    assertClientKeysConfigured();
    assertNodeSyncConfigured();
  } catch (err) {
    console.error(err && err.message ? err.message : String(err));
    process.exit(1);
  }

  const PORT = Number(process.env.PORT || 3095);
  const HOST = process.env.HOST || '127.0.0.1';
  const CAMPUS_DB_PATH = process.env.CAMPUS_DB_PATH || '/opt/campus-forum/data/campus.db';
  const QUOTA_DB_DIR = process.env.QUOTA_DB_DIR || '/opt/campus-vpn-quota/data';
  const QUOTA_DB_PATH = path.join(QUOTA_DB_DIR, 'vpn_quota.db');

  const store = createQuotaStore({
    quotaDbPath: QUOTA_DB_PATH,
    campusDbPath: CAMPUS_DB_PATH,
    jwtSecret,
    webVpnSecret,
    webVpnAppUrl: loadWebVpnAppUrl(),
  });

  const srv = createQuotaHttpServer({ store });
  srv.listen(PORT, HOST, () => {
    console.log(
      `[jw-vpn-quota] v2.0.0 listening on http://${HOST}:${PORT} (month=${getBeijingMonthKey()}, heartbeat=60s, ttl=105s)`
    );
  });
}

module.exports = {
  createQuotaHttpServer,
  loadJwtSecret,
  loadWebVpnSecret,
  loadWebVpnAppUrl,
  extractClientIp,
  shouldUseSecureCookie,
  isTrustedProxyIp,
  normalizeIp,
};
