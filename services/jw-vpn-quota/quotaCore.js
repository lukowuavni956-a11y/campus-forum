'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const PHONE_BIND_URL = 'https://campus.example.com/settings?tab=phone';
const PHONE_BIND_PATH = '/settings?tab=phone';
const VPN_DOWNLOAD_URL = 'https://campus.example.com/vpn';
const VPN_DOWNLOAD_PATH = '/vpn?force_update=1';

const GB_BYTES = 1024 * 1024 * 1024;
const WEB_LIMIT_GB = 1;
const VERIFIED_LIMIT_GB = 200;
const UNVERIFIED_LIMIT_GB = 30;
const WEB_LIMIT_BYTES = WEB_LIMIT_GB * GB_BYTES;                 // 1,073,741,824
const VERIFIED_LIMIT_BYTES = VERIFIED_LIMIT_GB * GB_BYTES;       // 214,748,364,800
const UNVERIFIED_LIMIT_BYTES = UNVERIFIED_LIMIT_GB * GB_BYTES;   // 32,212,254,720
const MAX_SINGLE_DELTA_BYTES = 50 * GB_BYTES;
const WEB_TICKET_TTL_MS = 2 * 3600 * 1000; // 2 小时短效票据

// 防逆向动态会话参数：60 秒一次心跳，离开专属客户端 105 秒（1分45秒，严格处于 1~2 分钟区间）原地作废
const SESSION_TTL_MS = Number(process.env.VPN_SESSION_TTL_MS || 105 * 1000);
const HEARTBEAT_INTERVAL_SEC = Number(process.env.VPN_HEARTBEAT_INTERVAL_SEC || 60);
const DEFAULT_MAX_SESSIONS = Number(process.env.VPN_DEFAULT_MAX_SESSIONS || 2);

const JWT_FORMAT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function base64UrlEncode(bufOrStr) {
  const buf = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr), 'utf8');
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  let base64 = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) base64 += '=';
  return Buffer.from(base64, 'base64').toString('utf8');
}

function getBeijingMonthKey(nowMs = Date.now()) {
  const bj = new Date(nowMs + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function resolveUserVerification(u) {
  if (!u) return { verified: false, verifiedType: null };
  const rawType = String(u.verified_type ?? u.verifiedType ?? '').trim().toLowerCase();
  if (rawType === 'blue' || rawType === 'black' || rawType === 'gold') {
    return { verified: true, verifiedType: rawType };
  }
  if (rawType === 'none') {
    return { verified: false, verifiedType: null };
  }
  if (u.verified === 1 || u.verified === true) {
    return { verified: true, verifiedType: 'blue' };
  }
  if (
    u.is_admin === 1 ||
    u.is_admin === true ||
    String(u.account || '').toLowerCase() === 'admin' ||
    String(u.uid || '') === '10000001'
  ) {
    return { verified: true, verifiedType: 'gold' };
  }
  return { verified: false, verifiedType: null };
}

function resolvePhoneBinding(u) {
  if (!u) return { phoneBound: false, phoneHash: null, phoneMasked: null, phoneBoundAt: null };
  const cleanHash = typeof u.phone_hash === 'string' ? u.phone_hash.trim() : '';
  const bound = cleanHash.length > 0;
  return {
    phoneBound: bound,
    phoneHash: bound ? cleanHash : null,
    phoneMasked: bound ? (u.phone_masked || null) : null,
    phoneBoundAt: bound ? (u.phone_bound_at ?? null) : null,
  };
}

function clampDelta(v) {
  const n = Math.floor(Number(v || 0));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, MAX_SINGLE_DELTA_BYTES);
}

function formatRevokeReason(reason) {
  switch (reason) {
    case 'HEARTBEAT_TIMEOUT':
      return '心跳验证超时（离开专属客户端超过 1~2 分钟），节点动态凭证已原地作废，请重新连接。';
    case 'ADMIN_KICK':
    case 'ADMIN_GLOBAL_RESET':
      return '管理员已强制断开并作废您当前的 VPN 会话凭证，如有疑问请联系管理员。';
    case 'VPN_BANNED':
      return '您的账号已被管理员限制使用 VPN 客户端。';
    case 'ACCOUNT_BANNED':
      return '您的论坛账号已被封禁，VPN 连接已立即作废断开。';
    case 'MAX_DEVICES_EXCEEDED':
      return '您的账号在其他新设备上发起了连接，当前旧会话凭证已自动作废。';
    case 'SESSION_REPLACED':
      return '当前设备已建立新连接，旧会话凭证已自动作废。';
    case 'QUOTA_EXCEEDED':
      return '本月 VPN 流量额度已用尽，会话凭证已自动作废。';
    case 'CLIENT_DISCONNECT':
      return 'VPN 会话已主动断开并销毁临时凭证。';
    default:
      return '当前 VPN 会话凭证已失效，请在专属客户端内重新连接。';
  }
}

function createQuotaStore({
  quotaDbPath,
  campusDbPath,
  jwtSecret,
  webVpnSecret,
  webVpnAppUrl = '/web/',
}) {
  if (!quotaDbPath) throw new Error('quotaDbPath is required');
  if (!campusDbPath) throw new Error('campusDbPath is required');
  if (!jwtSecret) throw new Error('jwtSecret is required');
  if (!webVpnSecret) throw new Error('webVpnSecret is required');

  fs.mkdirSync(path.dirname(quotaDbPath), { recursive: true });
  const quotaDb = new Database(quotaDbPath, { timeout: 5000 });
  quotaDb.pragma('journal_mode = WAL');
  quotaDb.pragma('synchronous = NORMAL');

  quotaDb.exec(`
    CREATE TABLE IF NOT EXISTS user_monthly_quota (
      uid TEXT NOT NULL,
      month_key TEXT NOT NULL,
      upload_bytes INTEGER NOT NULL DEFAULT 0,
      download_bytes INTEGER NOT NULL DEFAULT 0,
      web_upload_bytes INTEGER NOT NULL DEFAULT 0,
      web_download_bytes INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (uid, month_key)
    );
    CREATE TABLE IF NOT EXISTS usage_event_dedup (
      event_id TEXT PRIMARY KEY,
      uid TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dedup_created_at ON usage_event_dedup(created_at);
    CREATE TABLE IF NOT EXISTS user_vpn_onboarding (
      uid TEXT PRIMARY KEY,
      has_used_vpn INTEGER NOT NULL DEFAULT 0,
      first_used_at INTEGER,
      first_used_source TEXT,
      popup_dismissed_at INTEGER,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS phone_monthly_quota (
      phone_hash TEXT NOT NULL,
      month_key TEXT NOT NULL,
      upload_bytes INTEGER NOT NULL DEFAULT 0,
      download_bytes INTEGER NOT NULL DEFAULT 0,
      web_upload_bytes INTEGER NOT NULL DEFAULT 0,
      web_download_bytes INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (phone_hash, month_key)
    );
    CREATE TABLE IF NOT EXISTS vpn_user_controls (
      uid TEXT PRIMARY KEY,
      vpn_banned INTEGER NOT NULL DEFAULT 0,
      ban_reason TEXT,
      custom_limit_bytes INTEGER,
      max_sessions INTEGER NOT NULL DEFAULT 2,
      force_revoke_seq INTEGER NOT NULL DEFAULT 0,
      admin_note TEXT,
      updated_by TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vpn_client_sessions (
      session_id TEXT PRIMARY KEY,
      uid TEXT NOT NULL,
      ephemeral_uuid TEXT NOT NULL,
      client_platform TEXT NOT NULL,
      client_version TEXT NOT NULL,
      device_id TEXT,
      selected_node TEXT,
      client_ip TEXT,
      issued_at INTEGER NOT NULL,
      last_heartbeat_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      heartbeat_count INTEGER NOT NULL DEFAULT 0,
      upload_bytes INTEGER NOT NULL DEFAULT 0,
      download_bytes INTEGER NOT NULL DEFAULT 0,
      revoked_at INTEGER,
      revoke_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_vpn_sessions_uid_active
      ON vpn_client_sessions (uid, revoked_at, expires_at);
    CREATE INDEX IF NOT EXISTS idx_vpn_sessions_expiry
      ON vpn_client_sessions (revoked_at, expires_at);
  `);

  const cols = new Set(
    quotaDb
      .prepare('PRAGMA table_info(user_monthly_quota)')
      .all()
      .map((c) => c.name)
  );
  if (!cols.has('web_upload_bytes')) {
    quotaDb.exec('ALTER TABLE user_monthly_quota ADD COLUMN web_upload_bytes INTEGER NOT NULL DEFAULT 0');
  }
  if (!cols.has('web_download_bytes')) {
    quotaDb.exec('ALTER TABLE user_monthly_quota ADD COLUMN web_download_bytes INTEGER NOT NULL DEFAULT 0');
  }

  const initNow = Date.now();
  quotaDb
    .prepare(`
      INSERT INTO user_vpn_onboarding (uid, has_used_vpn, first_used_at, first_used_source, updated_at)
      SELECT DISTINCT uid, 1, ?, 'historical', ?
      FROM user_monthly_quota
      WHERE (upload_bytes + download_bytes) > 0
      ON CONFLICT(uid) DO UPDATE SET
        has_used_vpn = 1,
        first_used_at = COALESCE(user_vpn_onboarding.first_used_at, excluded.first_used_at),
        first_used_source = COALESCE(user_vpn_onboarding.first_used_source, excluded.first_used_source)
    `)
    .run(initNow, initNow);

  let campusDb = null;
  let campusHasProfileCols = null;
  function getCampusDb() {
    if (campusDb) return campusDb;
    campusDb = new Database(campusDbPath, { readonly: true, fileMustExist: true, timeout: 5000 });
    try {
      const uCols = new Set(campusDb.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
      campusHasProfileCols = uCols.has('avatar_url') && uCols.has('grade') && uCols.has('class_name');
    } catch (_) {
      campusHasProfileCols = false;
    }
    return campusDb;
  }

  function queryCampusUserByUid(uid) {
    const db = getCampusDb();
    const profileCols = campusHasProfileCols
      ? 'avatar_url, grade, class_name,'
      : 'NULL AS avatar_url, NULL AS grade, NULL AS class_name,';
    const sql = `
      SELECT uid, account, nickname, ${profileCols}
             verified, verified_type, is_admin, is_banned, token_version,
             phone_hash, phone_masked, phone_bound_at
      FROM users
      WHERE uid = ?
      LIMIT 1
    `;
    try {
      return db.prepare(sql).get(String(uid));
    } catch (_) {
      campusDb = null;
      return getCampusDb().prepare(sql).get(String(uid));
    }
  }

  function verifyForumJwt(token, nowMs = Date.now()) {
    if (!token || typeof token !== 'string' || !JWT_FORMAT_RE.test(token)) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedPayload, signature] = parts;
    const expectedSignature = crypto
      .createHmac('sha256', jwtSecret)
      .update(`${encodedHeader}.${encodedPayload}`)
      .digest('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');

    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expectedSignature);
    if (sigBuf.length !== expBuf.length) return null;
    if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

    try {
      const payload = JSON.parse(base64UrlDecode(encodedPayload));
      if (payload.exp && payload.exp < Math.floor(nowMs / 1000)) {
        return null;
      }
      return payload;
    } catch (_) {
      return null;
    }
  }

  function validateTokenAndGetUser(token, nowMs = Date.now()) {
    if (!token) {
      return { errorStatus: 401, errorCode: 'UNAUTHORIZED', errorMsg: '请先登录论坛账号' };
    }
    const cleanToken = token.startsWith('Bearer ') ? token.slice(7).trim() : token.trim();
    const session = verifyForumJwt(cleanToken, nowMs);
    if (!session || !session.uid) {
      return { errorStatus: 401, errorCode: 'INVALID_TOKEN', errorMsg: '登录凭证已过期或无效，请重新登录' };
    }
    if (session.stage === 'step1') {
      return { errorStatus: 401, errorCode: 'INCOMPLETE_AUTH', errorMsg: '请完成登录验证' };
    }

    const userRow = queryCampusUserByUid(session.uid);
    if (!userRow) {
      return { errorStatus: 404, errorCode: 'USER_NOT_FOUND', errorMsg: '论坛账号不存在' };
    }
    if (userRow.is_banned === 1) {
      return { errorStatus: 403, errorCode: 'USER_BANNED', errorMsg: '该论坛账号已被封禁' };
    }
    const dbVersion = userRow.token_version ?? 1;
    const tokVersion = session.tokenVersion ?? 1;
    if (tokVersion !== dbVersion) {
      return { errorStatus: 401, errorCode: 'TOKEN_REVOKED', errorMsg: '密码已修改，请重新登录' };
    }

    return { user: userRow, session, token: cleanToken };
  }

  function verifyWebSecret(candidate) {
    if (!candidate || typeof candidate !== 'string') return false;
    const a = Buffer.from(candidate.trim(), 'utf8');
    const b = Buffer.from(webVpnSecret, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  const stmtSelectControl = quotaDb.prepare(`
    SELECT uid, vpn_banned, ban_reason, custom_limit_bytes, max_sessions, force_revoke_seq, admin_note, updated_by, updated_at
    FROM vpn_user_controls
    WHERE uid = ?
  `);

  function getUserVpnControl(uid) {
    const cleanUid = String(uid || '');
    const row = stmtSelectControl.get(cleanUid);
    if (!row) {
      return {
        uid: cleanUid,
        vpnBanned: false,
        banReason: null,
        customLimitBytes: null,
        maxSessions: DEFAULT_MAX_SESSIONS,
        forceRevokeSeq: 0,
        adminNote: null,
        updatedBy: null,
        updatedAt: null,
      };
    }
    return {
      uid: row.uid,
      vpnBanned: Boolean(row.vpn_banned),
      banReason: row.ban_reason || null,
      customLimitBytes:
        row.custom_limit_bytes === null || row.custom_limit_bytes === undefined
          ? null
          : Math.max(0, Number(row.custom_limit_bytes)),
      maxSessions: Math.max(1, Math.min(10, Number(row.max_sessions || DEFAULT_MAX_SESSIONS))),
      forceRevokeSeq: Number(row.force_revoke_seq || 0),
      adminNote: row.admin_note || null,
      updatedBy: row.updated_by || null,
      updatedAt: row.updated_at || null,
    };
  }

  const stmtSelectQuota = quotaDb.prepare(`
    SELECT upload_bytes, download_bytes, web_upload_bytes, web_download_bytes, updated_at
    FROM user_monthly_quota
    WHERE uid = ? AND month_key = ?
  `);
  const stmtSelectAllUserQuota = quotaDb.prepare(`
    SELECT month_key, upload_bytes, download_bytes, web_upload_bytes, web_download_bytes, updated_at
    FROM user_monthly_quota
    WHERE uid = ?
  `);
  const stmtSelectPhoneQuota = quotaDb.prepare(`
    SELECT upload_bytes, download_bytes, web_upload_bytes, web_download_bytes, updated_at
    FROM phone_monthly_quota
    WHERE phone_hash = ? AND month_key = ?
  `);
  const stmtReplacePhoneQuota = quotaDb.prepare(`
    INSERT INTO phone_monthly_quota (phone_hash, month_key, upload_bytes, download_bytes, web_upload_bytes, web_download_bytes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(phone_hash, month_key) DO UPDATE SET
      upload_bytes = excluded.upload_bytes,
      download_bytes = excluded.download_bytes,
      web_upload_bytes = excluded.web_upload_bytes,
      web_download_bytes = excluded.web_download_bytes,
      updated_at = excluded.updated_at
  `);
  const stmtSelectTotalHist = quotaDb.prepare(`
    SELECT COALESCE(SUM(upload_bytes + download_bytes), 0) AS total_bytes
    FROM user_monthly_quota
    WHERE uid = ?
  `);
  const stmtSelectPhoneTotalHist = quotaDb.prepare(`
    SELECT COALESCE(SUM(upload_bytes + download_bytes), 0) AS total_bytes
    FROM phone_monthly_quota
    WHERE phone_hash = ?
  `);
  const stmtSelectOnboarding = quotaDb.prepare(`
    SELECT has_used_vpn, first_used_at, first_used_source, popup_dismissed_at
    FROM user_vpn_onboarding
    WHERE uid = ?
  `);
  const stmtMarkUsed = quotaDb.prepare(`
    INSERT INTO user_vpn_onboarding (uid, has_used_vpn, first_used_at, first_used_source, updated_at)
    VALUES (?, 1, ?, ?, ?)
    ON CONFLICT(uid) DO UPDATE SET
      has_used_vpn = 1,
      first_used_at = COALESCE(user_vpn_onboarding.first_used_at, excluded.first_used_at),
      first_used_source = COALESCE(user_vpn_onboarding.first_used_source, excluded.first_used_source),
      updated_at = excluded.updated_at
  `);
  const stmtDismissPopup = quotaDb.prepare(`
    INSERT INTO user_vpn_onboarding (uid, has_used_vpn, popup_dismissed_at, updated_at)
    VALUES (?, 0, ?, ?)
    ON CONFLICT(uid) DO UPDATE SET
      popup_dismissed_at = COALESCE(user_vpn_onboarding.popup_dismissed_at, excluded.popup_dismissed_at),
      updated_at = excluded.updated_at
  `);
  const stmtCheckDedup = quotaDb.prepare('SELECT 1 FROM usage_event_dedup WHERE event_id = ?');
  const stmtInsertDedup = quotaDb.prepare(
    'INSERT OR IGNORE INTO usage_event_dedup (event_id, uid, created_at) VALUES (?, ?, ?)'
  );
  const stmtUpsertClientUsage = quotaDb.prepare(`
    INSERT INTO user_monthly_quota (uid, month_key, upload_bytes, download_bytes, web_upload_bytes, web_download_bytes, updated_at)
    VALUES (?, ?, ?, ?, 0, 0, ?)
    ON CONFLICT(uid, month_key) DO UPDATE SET
      upload_bytes = user_monthly_quota.upload_bytes + excluded.upload_bytes,
      download_bytes = user_monthly_quota.download_bytes + excluded.download_bytes,
      updated_at = excluded.updated_at
  `);
  const stmtUpsertWebUsage = quotaDb.prepare(`
    INSERT INTO user_monthly_quota (uid, month_key, upload_bytes, download_bytes, web_upload_bytes, web_download_bytes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(uid, month_key) DO UPDATE SET
      upload_bytes = user_monthly_quota.upload_bytes + excluded.upload_bytes,
      download_bytes = user_monthly_quota.download_bytes + excluded.download_bytes,
      web_upload_bytes = user_monthly_quota.web_upload_bytes + excluded.web_upload_bytes,
      web_download_bytes = user_monthly_quota.web_download_bytes + excluded.web_download_bytes,
      updated_at = excluded.updated_at
  `);
  const stmtPruneDedup = quotaDb.prepare('DELETE FROM usage_event_dedup WHERE created_at < ?');

  function syncPhoneQuotaWithDelta(phoneHash, preUserRow, monthKey, deltaUp, deltaDown, deltaWebUp, deltaWebDown, nowMs) {
    if (!phoneHash) return;
    const uUp = Math.max(0, Number(preUserRow ? preUserRow.upload_bytes : 0));
    const uDown = Math.max(0, Number(preUserRow ? preUserRow.download_bytes : 0));
    const uWebUp = Math.max(0, Number(preUserRow ? preUserRow.web_upload_bytes : 0));
    const uWebDown = Math.max(0, Number(preUserRow ? preUserRow.web_download_bytes : 0));

    const pRow = stmtSelectPhoneQuota.get(phoneHash, monthKey);
    const pUp = Math.max(0, Number(pRow ? pRow.upload_bytes : 0));
    const pDown = Math.max(0, Number(pRow ? pRow.download_bytes : 0));
    const pWebUp = Math.max(0, Number(pRow ? pRow.web_upload_bytes : 0));
    const pWebDown = Math.max(0, Number(pRow ? pRow.web_download_bytes : 0));

    const useUserPool = (uUp + uDown) > (pUp + pDown);
    const baseUp = useUserPool ? uUp : pUp;
    const baseDown = useUserPool ? uDown : pDown;

    const useUserWeb = (uWebUp + uWebDown) > (pWebUp + pWebDown);
    const baseWebUp = useUserWeb ? uWebUp : pWebUp;
    const baseWebDown = useUserWeb ? uWebDown : pWebDown;

    stmtReplacePhoneQuota.run(
      phoneHash,
      monthKey,
      baseUp + deltaUp,
      baseDown + deltaDown,
      baseWebUp + deltaWebUp,
      baseWebDown + deltaWebDown,
      nowMs
    );
  }

  // 启动幂等回填：将当前已绑手机用户的存量月度流量按较大值同步至手机号账本
  try {
    const boundUsers = getCampusDb()
      .prepare("SELECT uid, TRIM(phone_hash) AS phone_hash FROM users WHERE phone_hash IS NOT NULL AND TRIM(phone_hash) != ''")
      .all();
    const backfillTx = quotaDb.transaction((rows) => {
      for (const bu of rows) {
        if (!bu.phone_hash) continue;
        const uMonths = stmtSelectAllUserQuota.all(String(bu.uid));
        for (const mRow of uMonths) {
          syncPhoneQuotaWithDelta(bu.phone_hash, mRow, mRow.month_key, 0, 0, 0, 0, mRow.updated_at || initNow);
        }
      }
    });
    if (boundUsers.length > 0) backfillTx(boundUsers);
  } catch (_) {}

  let opCounter = 0;
  function maybePruneDedup(nowMs) {
    if ((++opCounter % 200) === 0) {
      try {
        stmtPruneDedup.run(nowMs - 7 * 24 * 3600 * 1000);
      } catch (_) {}
    }
  }

  function resolveUserRow(uidOrRow) {
    if (uidOrRow && typeof uidOrRow === 'object' && uidOrRow.uid) return uidOrRow;
    const row = queryCampusUserByUid(uidOrRow);
    if (!row) {
      const err = new Error('论坛账号不存在');
      err.status = 404;
      err.code = 'USER_NOT_FOUND';
      throw err;
    }
    return row;
  }

  function getQuotaPayload(uidOrRow, nowMs = Date.now()) {
    const userRow = resolveUserRow(uidOrRow);
    const uid = String(userRow.uid);
    const monthKey = getBeijingMonthKey(nowMs);
    const ver = resolveUserVerification(userRow);
    const phone = resolvePhoneBinding(userRow);
    const control = getUserVpnControl(uid);

    const defaultLimitBytes = ver.verified ? VERIFIED_LIMIT_BYTES : UNVERIFIED_LIMIT_BYTES;
    const defaultLimitGb = ver.verified ? VERIFIED_LIMIT_GB : UNVERIFIED_LIMIT_GB;
    const hasCustomLimit = control.customLimitBytes !== null && control.customLimitBytes !== undefined;
    const limitBytes = hasCustomLimit ? control.customLimitBytes : defaultLimitBytes;
    const limitGb = hasCustomLimit
      ? Math.max(0, Math.round((limitBytes / GB_BYTES) * 10) / 10)
      : defaultLimitGb;

    const uRow = stmtSelectQuota.get(uid, monthKey);
    const uUp = Math.max(0, Number(uRow ? uRow.upload_bytes : 0));
    const uDown = Math.max(0, Number(uRow ? uRow.download_bytes : 0));
    const uWebUp = Math.max(0, Number(uRow ? uRow.web_upload_bytes : 0));
    const uWebDown = Math.max(0, Number(uRow ? uRow.web_download_bytes : 0));

    let uploadBytes = uUp;
    let downloadBytes = uDown;
    let webUploadBytes = uWebUp;
    let webDownloadBytes = uWebDown;

    if (phone.phoneBound && phone.phoneHash) {
      const pRow = stmtSelectPhoneQuota.get(phone.phoneHash, monthKey);
      if (pRow) {
        const pUp = Math.max(0, Number(pRow.upload_bytes || 0));
        const pDown = Math.max(0, Number(pRow.download_bytes || 0));
        if (pUp + pDown > uUp + uDown) {
          uploadBytes = pUp;
          downloadBytes = pDown;
        }
        const pWebUp = Math.max(0, Number(pRow.web_upload_bytes || 0));
        const pWebDown = Math.max(0, Number(pRow.web_download_bytes || 0));
        if (pWebUp + pWebDown > uWebUp + uWebDown) {
          webUploadBytes = pWebUp;
          webDownloadBytes = pWebDown;
        }
      }
    }

    const usedBytes = uploadBytes + downloadBytes;
    const remainingBytes = control.vpnBanned ? 0 : Math.max(0, limitBytes - usedBytes);
    const exceeded = Boolean(control.vpnBanned) || usedBytes >= limitBytes;

    const webUsedBytes = webUploadBytes + webDownloadBytes;
    const webCapRemaining = Math.max(0, WEB_LIMIT_BYTES - webUsedBytes);
    const poolConstraint = control.vpnBanned
      ? 0
      : phone.phoneBound
      ? remainingBytes
      : Math.max(0, Math.min(limitBytes, UNVERIFIED_LIMIT_BYTES) - usedBytes);
    const webRemainingBytes = Math.max(0, Math.min(webCapRemaining, poolConstraint));
    const webExceeded = Boolean(control.vpnBanned) || webRemainingBytes <= 0;

    const onb = stmtSelectOnboarding.get(uid);
    const histRow = stmtSelectTotalHist.get(uid);
    const phoneHistBytes =
      phone.phoneBound && phone.phoneHash
        ? Number((stmtSelectPhoneTotalHist.get(phone.phoneHash) || {}).total_bytes || 0)
        : 0;
    const totalHistoricalBytes = Math.max(Number(histRow ? histRow.total_bytes : 0), phoneHistBytes);
    const hasUsedVpn = Boolean((onb && onb.has_used_vpn === 1) || totalHistoricalBytes > 0);
    const popupDismissed = Boolean(onb && onb.popup_dismissed_at);
    const showOnboardingPopup = !hasUsedVpn && !popupDismissed;

    return {
      success: true,
      uid,
      account: userRow.account || '',
      nickname: userRow.nickname || '',
      phoneBound: phone.phoneBound,
      phoneMasked: phone.phoneMasked,
      phoneBoundAt: phone.phoneBoundAt,
      phoneBindUrl: PHONE_BIND_URL,
      verified: ver.verified,
      verifiedType: ver.verifiedType,
      tierLabel: control.vpnBanned
        ? 'VPN 已停用'
        : hasCustomLimit
        ? `管理员设定额度 (${limitGb} GB)`
        : ver.verified
        ? '校园认证用户'
        : '未认证用户',
      monthKey,
      uploadBytes,
      downloadBytes,
      usedBytes,
      limitBytes,
      limitGb,
      defaultLimitBytes,
      customLimitBytes: control.customLimitBytes,
      remainingBytes,
      exceeded,
      vpnBanned: control.vpnBanned,
      vpnBanReason: control.banReason,
      maxSessions: control.maxSessions,
      webUploadBytes,
      webDownloadBytes,
      webUsedBytes,
      webLimitBytes: WEB_LIMIT_BYTES,
      webLimitGb: WEB_LIMIT_GB,
      webRemainingBytes,
      webExceeded,
      hasUsedVpn,
      showOnboardingPopup,
      serverTimeMs: nowMs,
    };
  }

  const applyClientUsageTx = quotaDb.transaction(
    (uid, phoneHash, monthKey, deltaUp, deltaDown, scopedEventId, nowMs) => {
      if (scopedEventId) {
        if (stmtCheckDedup.get(scopedEventId)) return false;
        stmtInsertDedup.run(scopedEventId, uid, nowMs);
      }
      if (deltaUp > 0 || deltaDown > 0) {
        const preUserRow = stmtSelectQuota.get(uid, monthKey);
        stmtUpsertClientUsage.run(uid, monthKey, deltaUp, deltaDown, nowMs);
        syncPhoneQuotaWithDelta(phoneHash, preUserRow, monthKey, deltaUp, deltaDown, 0, 0, nowMs);
        stmtMarkUsed.run(uid, nowMs, 'client', nowMs);
      }
      return true;
    }
  );

  function recordClientUsage({ uid, deltaUploadBytes, deltaDownloadBytes, eventId, nowMs = Date.now() }) {
    const userRow = resolveUserRow(uid);
    const phone = resolvePhoneBinding(userRow);
    if (!phone.phoneBound || !phone.phoneHash) {
      const err = new Error('使用 Campus VPN 需先前往Campus Forum绑定手机号');
      err.status = 403;
      err.code = 'PHONE_BIND_REQUIRED';
      err.phoneBound = false;
      err.phoneBindUrl = PHONE_BIND_URL;
      throw err;
    }

    const cleanUid = String(userRow.uid);
    const deltaUp = clampDelta(deltaUploadBytes);
    const deltaDown = clampDelta(deltaDownloadBytes);
    const scopedEventId =
      typeof eventId === 'string' && eventId.trim().length > 0 && eventId.trim().length <= 128
        ? `${cleanUid}:cli:${eventId.trim()}`
        : null;

    const monthKey = getBeijingMonthKey(nowMs);
    applyClientUsageTx.immediate(cleanUid, phone.phoneHash, monthKey, deltaUp, deltaDown, scopedEventId, nowMs);
    maybePruneDedup(nowMs);
    return getQuotaPayload(userRow, nowMs);
  }

  const applyWebBatchTx = quotaDb.transaction((normalizedItems, monthKey, nowMs) => {
    for (const item of normalizedItems) {
      if (item.scopedEventId) {
        if (stmtCheckDedup.get(item.scopedEventId)) continue;
        stmtInsertDedup.run(item.scopedEventId, item.uid, nowMs);
      }
      if (item.deltaUp > 0 || item.deltaDown > 0) {
        const preUserRow = stmtSelectQuota.get(item.uid, monthKey);
        stmtUpsertWebUsage.run(
          item.uid,
          monthKey,
          item.deltaUp,
          item.deltaDown,
          item.deltaUp,
          item.deltaDown,
          nowMs
        );
        syncPhoneQuotaWithDelta(
          item.phoneHash,
          preUserRow,
          monthKey,
          item.deltaUp,
          item.deltaDown,
          item.deltaUp,
          item.deltaDown,
          nowMs
        );
        stmtMarkUsed.run(item.uid, nowMs, 'web', nowMs);
      }
    }
  });

  function recordWebUsageBatch(items, nowMs = Date.now()) {
    const list = Array.isArray(items) ? items : [];
    const monthKey = getBeijingMonthKey(nowMs);
    const normalized = [];
    const touchedUids = [];
    const seenUid = new Set();
    const userCache = new Map();

    function getCachedUser(uid) {
      if (!userCache.has(uid)) {
        userCache.set(uid, queryCampusUserByUid(uid));
      }
      return userCache.get(uid);
    }

    for (const raw of list) {
      if (!raw || !raw.uid) continue;
      const uid = String(raw.uid).trim();
      if (!uid) continue;
      const deltaUp = clampDelta(raw.deltaUploadBytes ?? raw.uploadDelta ?? 0);
      const deltaDown = clampDelta(raw.deltaDownloadBytes ?? raw.downloadDelta ?? 0);
      const scopedEventId =
        typeof raw.eventId === 'string' && raw.eventId.trim().length > 0 && raw.eventId.trim().length <= 128
          ? `${uid}:web:${raw.eventId.trim()}`
          : null;
      const uRow = deltaUp > 0 || deltaDown > 0 ? getCachedUser(uid) : null;
      const phoneHash = uRow ? resolvePhoneBinding(uRow).phoneHash : null;
      normalized.push({ uid, phoneHash, deltaUp, deltaDown, scopedEventId });
      if (!seenUid.has(uid)) {
        seenUid.add(uid);
        touchedUids.push(uid);
      }
    }

    if (normalized.length > 0) {
      applyWebBatchTx.immediate(normalized, monthKey, nowMs);
      maybePruneDedup(nowMs);
    }

    const results = [];
    for (const uid of touchedUids) {
      const userRow = getCachedUser(uid);
      if (!userRow) continue;
      const snap = getQuotaPayload(userRow, nowMs);
      results.push({
        uid: snap.uid,
        webUsedBytes: snap.webUsedBytes,
        webRemainingBytes: snap.webRemainingBytes,
        webExceeded: snap.webExceeded,
        usedBytes: snap.usedBytes,
        remainingBytes: snap.remainingBytes,
        exceeded: snap.exceeded,
      });
    }
    return results;
  }

  function updateOnboarding({ uid, action, source = 'popup', nowMs = Date.now() }) {
    const userRow = resolveUserRow(uid);
    const cleanUid = String(userRow.uid);
    const safeSource = String(source || 'popup').slice(0, 32);
    if (action === 'mark_used') {
      stmtMarkUsed.run(cleanUid, nowMs, safeSource, nowMs);
    } else if (action === 'dismiss') {
      stmtDismissPopup.run(cleanUid, nowMs, nowMs);
    } else {
      const err = new Error('无效的 onboarding action');
      err.status = 400;
      throw err;
    }
    return getQuotaPayload(userRow, nowMs);
  }

  function issueWebSessionTicket(uid, nowMs = Date.now()) {
    const userRow = resolveUserRow(uid);
    if (userRow.is_banned === 1) {
      const err = new Error('该论坛账号已被封禁');
      err.status = 403;
      err.code = 'USER_BANNED';
      throw err;
    }
    const cleanUid = String(userRow.uid);
    const control = getUserVpnControl(cleanUid);
    if (control.vpnBanned) {
      const err = new Error(
        control.banReason
          ? `您的 VPN 权限已被管理员停用：${control.banReason}`
          : '您的 VPN 权限已被管理员停用，如有疑问请联系管理员'
      );
      err.status = 403;
      err.code = 'VPN_BANNED';
      throw err;
    }

    stmtMarkUsed.run(cleanUid, nowMs, 'web', nowMs);

    const quota = getQuotaPayload(userRow, nowMs);
    const payload = {
      uid: cleanUid,
      account: quota.account,
      nickname: quota.nickname,
      monthKey: quota.monthKey,
      iat: nowMs,
      exp: nowMs + WEB_TICKET_TTL_MS,
      nonce: crypto.randomBytes(6).toString('hex'),
    };
    const encodedPayload = base64UrlEncode(JSON.stringify(payload));
    const sig = base64UrlEncode(
      crypto.createHmac('sha256', webVpnSecret).update(encodedPayload).digest()
    );
    const ticket = `${encodedPayload}.${sig}`;
    const baseAppUrl = webVpnAppUrl.endsWith('/') ? webVpnAppUrl : `${webVpnAppUrl}/`;

    return {
      success: true,
      ticket,
      expiresAt: payload.exp,
      appUrl: `${baseAppUrl}#ticket=${encodeURIComponent(ticket)}`,
      quota,
    };
  }

  function verifyWebSessionTicket(ticket, nowMs = Date.now()) {
    if (!ticket || typeof ticket !== 'string') return null;
    const parts = ticket.trim().split('.');
    if (parts.length !== 2) return null;
    const [encodedPayload, sig] = parts;
    if (!encodedPayload || !sig) return null;

    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', webVpnSecret).update(encodedPayload).digest()
    );
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    try {
      const payload = JSON.parse(base64UrlDecode(encodedPayload));
      if (!payload || !payload.uid || !payload.exp || Number(payload.exp) <= nowMs) {
        return null;
      }
      return payload;
    } catch (_) {
      return null;
    }
  }

  // --- v2 防逆向动态会话生命周期（60s 心跳续租 / 105s 无心跳原地作废） ---
  const stmtSelectActiveUserSessions = quotaDb.prepare(`
    SELECT * FROM vpn_client_sessions
    WHERE uid = ? AND revoked_at IS NULL AND expires_at > ?
    ORDER BY issued_at ASC
  `);
  const stmtInsertSession = quotaDb.prepare(`
    INSERT INTO vpn_client_sessions (
      session_id, uid, ephemeral_uuid, client_platform, client_version,
      device_id, selected_node, client_ip, issued_at, last_heartbeat_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtRevokeSessionById = quotaDb.prepare(`
    UPDATE vpn_client_sessions
    SET revoked_at = ?, revoke_reason = ?
    WHERE session_id = ? AND uid = ? AND revoked_at IS NULL
  `);
  const stmtSelectSession = quotaDb.prepare(`
    SELECT * FROM vpn_client_sessions WHERE session_id = ? AND uid = ?
  `);
  const stmtUpdateHeartbeat = quotaDb.prepare(`
    UPDATE vpn_client_sessions
    SET last_heartbeat_at = ?,
        expires_at = ?,
        heartbeat_count = heartbeat_count + 1,
        upload_bytes = upload_bytes + ?,
        download_bytes = download_bytes + ?,
        selected_node = COALESCE(?, selected_node),
        client_ip = COALESCE(?, client_ip)
    WHERE session_id = ? AND uid = ? AND revoked_at IS NULL
  `);

  const createSessionTxImmediate = quotaDb.transaction(
    ({ userRow, uid, platform, version, deviceId, selectedNode, clientIp, now }) => {
      const control = getUserVpnControl(uid);
      if (control.vpnBanned) {
        return {
          ok: false,
          status: 403,
          code: 'VPN_BANNED',
          error: control.banReason
            ? `您的 VPN 客户端权限已被管理员停用：${control.banReason}`
            : '您的 VPN 客户端权限已被管理员停用，如有疑问请联系管理员。',
        };
      }

      const quota = getQuotaPayload(userRow, now);
      if (quota.exceeded) {
        return {
          ok: false,
          status: 403,
          code: 'QUOTA_EXCEEDED',
          quota,
          error: `本月 VPN 流量已达上限 (${quota.limitGb} GB)，无法建立新连接。`,
        };
      }

      const evictedSessionIds = [];
      const active = stmtSelectActiveUserSessions.all(uid, now);
      const cleanDevice = deviceId ? String(deviceId).trim().slice(0, 96) : '';
      const remainingActive = [];

      for (const s of active) {
        if (cleanDevice && s.device_id === cleanDevice) {
          const r = stmtRevokeSessionById.run(now, 'SESSION_REPLACED', s.session_id, uid);
          if (r.changes > 0) evictedSessionIds.push(s.session_id);
        } else {
          remainingActive.push(s);
        }
      }

      while (remainingActive.length >= control.maxSessions) {
        const oldest = remainingActive.shift();
        const r = stmtRevokeSessionById.run(now, 'MAX_DEVICES_EXCEEDED', oldest.session_id, uid);
        if (r.changes > 0) evictedSessionIds.push(oldest.session_id);
      }

      const sessionId = `jws_${crypto.randomBytes(16).toString('hex')}`;
      const ephemeralUuid = crypto.randomUUID();
      const expiresAt = now + SESSION_TTL_MS;

      stmtInsertSession.run(
        sessionId,
        uid,
        ephemeralUuid,
        String(platform || 'unknown').slice(0, 32),
        String(version || '2.0.0').slice(0, 32),
        cleanDevice || null,
        selectedNode ? String(selectedNode).slice(0, 64) : null,
        clientIp ? String(clientIp).slice(0, 64) : null,
        now,
        now,
        expiresAt
      );

      stmtMarkUsed.run(uid, now, 'client', now);

      return {
        ok: true,
        sessionId,
        ephemeralUuid,
        expiresAt,
        evictedSessionIds,
        heartbeatIntervalSec: HEARTBEAT_INTERVAL_SEC,
        sessionTtlSec: Math.floor(SESSION_TTL_MS / 1000),
        quota,
      };
    }
  );

  function createClientSession({ uidOrRow, platform, version, deviceId, selectedNode, clientIp, nowMs = Date.now() }) {
    const userRow = resolveUserRow(uidOrRow);
    const uid = String(userRow.uid);

    if (userRow.is_banned === 1) {
      return { ok: false, status: 403, code: 'ACCOUNT_BANNED', error: '您的论坛账号已被封禁，无法使用 VPN' };
    }

    const phone = resolvePhoneBinding(userRow);
    if (!phone.phoneBound || !phone.phoneHash) {
      return {
        ok: false,
        status: 403,
        code: 'PHONE_BIND_REQUIRED',
        phoneBound: false,
        phoneBindUrl: PHONE_BIND_URL,
        error: '使用 Campus VPN 需先前往Campus Forum绑定手机号后再连接客户端。',
      };
    }

    return createSessionTxImmediate.immediate({
      userRow,
      uid,
      platform,
      version,
      deviceId,
      selectedNode,
      clientIp,
      now: nowMs,
    });
  }

  const heartbeatSessionTxImmediate = quotaDb.transaction(
    ({ userRow, uid, phone, sessionId, uploadBytes, downloadBytes, activeNode, clientIp, eventId, nowMs }) => {
      const session = sessionId ? stmtSelectSession.get(String(sessionId), uid) : null;

      if (!userRow || userRow.is_banned === 1) {
        let revoked = [];
        if (session && (session.revoked_at === null || session.revoked_at === undefined)) {
          const r = stmtRevokeSessionById.run(nowMs, 'ACCOUNT_BANNED', session.session_id, uid);
          if (r.changes > 0) revoked = [session.session_id];
        }
        return {
          ok: false,
          status: 403,
          code: 'ACCOUNT_BANNED',
          forceDisconnect: true,
          revokeSessionIds: revoked,
          error: formatRevokeReason('ACCOUNT_BANNED'),
        };
      }

      const control = getUserVpnControl(uid);
      if (control.vpnBanned) {
        let revoked = [];
        if (session && (session.revoked_at === null || session.revoked_at === undefined)) {
          const r = stmtRevokeSessionById.run(nowMs, 'VPN_BANNED', session.session_id, uid);
          if (r.changes > 0) revoked = [session.session_id];
        }
        return {
          ok: false,
          status: 403,
          code: 'VPN_BANNED',
          forceDisconnect: true,
          revokeSessionIds: revoked,
          error: control.banReason
            ? `管理员已停用您的 VPN 客户端：${control.banReason}`
            : formatRevokeReason('VPN_BANNED'),
        };
      }

      if (!phone.phoneBound || !phone.phoneHash) {
        let revoked = [];
        if (session && (session.revoked_at === null || session.revoked_at === undefined)) {
          const r = stmtRevokeSessionById.run(nowMs, 'CLIENT_DISCONNECT', session.session_id, uid);
          if (r.changes > 0) revoked = [session.session_id];
        }
        return {
          ok: false,
          status: 403,
          code: 'PHONE_BIND_REQUIRED',
          phoneBound: false,
          phoneBindUrl: PHONE_BIND_URL,
          forceDisconnect: true,
          revokeSessionIds: revoked,
          error: '检测到您的论坛账号已解绑手机号，当前 VPN 会话已断开。',
        };
      }

      if (!session) {
        return {
          ok: false,
          status: 403,
          code: 'SESSION_REVOKED',
          forceDisconnect: true,
          revokeSessionIds: [],
          error: '当前 VPN 会话不存在或已被销毁，请在专属客户端重新连接。',
        };
      }

      if (session.revoked_at !== null && session.revoked_at !== undefined) {
        return {
          ok: false,
          status: 403,
          code: session.revoke_reason === 'VPN_BANNED' ? 'VPN_BANNED' : 'SESSION_REVOKED',
          forceDisconnect: true,
          revokeSessionIds: [session.session_id],
          error: formatRevokeReason(session.revoke_reason),
        };
      }

      if (Number(session.expires_at) <= nowMs) {
        stmtRevokeSessionById.run(nowMs, 'HEARTBEAT_TIMEOUT', session.session_id, uid);
        return {
          ok: false,
          status: 403,
          code: 'SESSION_REVOKED',
          forceDisconnect: true,
          revokeSessionIds: [session.session_id],
          error: formatRevokeReason('HEARTBEAT_TIMEOUT'),
        };
      }

      const deltaUp = clampDelta(uploadBytes);
      const deltaDown = clampDelta(downloadBytes);
      let appliedUp = 0;
      let appliedDown = 0;
      if (deltaUp > 0 || deltaDown > 0) {
        const monthKey = getBeijingMonthKey(nowMs);
        const rawEvt =
          typeof eventId === 'string' && eventId.trim().length > 0 && eventId.trim().length <= 128
            ? eventId.trim()
            : `${session.session_id}_${session.heartbeat_count + 1}`;
        const scopedEventId = `${uid}:hb:${rawEvt}`;
        if (!stmtCheckDedup.get(scopedEventId)) {
          stmtInsertDedup.run(scopedEventId, uid, nowMs);
          const preUserRow = stmtSelectQuota.get(uid, monthKey);
          stmtUpsertClientUsage.run(uid, monthKey, deltaUp, deltaDown, nowMs);
          syncPhoneQuotaWithDelta(phone.phoneHash, preUserRow, monthKey, deltaUp, deltaDown, 0, 0, nowMs);
          stmtMarkUsed.run(uid, nowMs, 'client', nowMs);
          appliedUp = deltaUp;
          appliedDown = deltaDown;
        }
        maybePruneDedup(nowMs);
      }

      const quota = getQuotaPayload(userRow, nowMs);
      if (quota.exceeded) {
        stmtRevokeSessionById.run(nowMs, 'QUOTA_EXCEEDED', session.session_id, uid);
        return {
          ok: false,
          status: 403,
          code: 'QUOTA_EXCEEDED',
          forceDisconnect: true,
          revokeSessionIds: [session.session_id],
          quota,
          error: formatRevokeReason('QUOTA_EXCEEDED'),
        };
      }

      const newExpiresAt = nowMs + SESSION_TTL_MS;
      stmtUpdateHeartbeat.run(
        nowMs,
        newExpiresAt,
        appliedUp,
        appliedDown,
        activeNode ? String(activeNode).slice(0, 64) : null,
        clientIp ? String(clientIp).slice(0, 64) : null,
        session.session_id,
        uid
      );

      return {
        ok: true,
        sessionId: session.session_id,
        ephemeralUuid: session.ephemeral_uuid,
        expiresAt: newExpiresAt,
        heartbeatIntervalSec: HEARTBEAT_INTERVAL_SEC,
        sessionTtlSec: Math.floor(SESSION_TTL_MS / 1000),
        quota,
      };
    }
  );

  function heartbeatClientSession({
    uidOrRow,
    sessionId,
    uploadBytes = 0,
    downloadBytes = 0,
    activeNode = null,
    clientIp = null,
    eventId = null,
    nowMs = Date.now(),
  }) {
    const uid = String(typeof uidOrRow === 'object' ? uidOrRow.uid : uidOrRow || '');
    const userRow = uid ? queryCampusUserByUid(uid) : null;
    const phone = userRow ? resolvePhoneBinding(userRow) : { phoneBound: false, phoneHash: null };

    return heartbeatSessionTxImmediate.immediate({
      userRow,
      uid,
      phone,
      sessionId,
      uploadBytes,
      downloadBytes,
      activeNode,
      clientIp,
      eventId,
      nowMs,
    });
  }

  function disconnectClientSession({ uidOrRow, sessionId, uploadBytes = 0, downloadBytes = 0, eventId = null, nowMs = Date.now() }) {
    const uid = String(typeof uidOrRow === 'object' ? uidOrRow.uid : uidOrRow || '');
    if (uid && (Number(uploadBytes) > 0 || Number(downloadBytes) > 0)) {
      try {
        recordClientUsage({
          uid,
          deltaUploadBytes: uploadBytes,
          deltaDownloadBytes: downloadBytes,
          eventId: eventId || `disc_${sessionId || nowMs}`,
          nowMs,
        });
      } catch (_) {}
    }

    if (!sessionId || !uid) return { revokedSessionIds: [] };
    const session = stmtSelectSession.get(String(sessionId), uid);
    if (!session || (session.revoked_at !== null && session.revoked_at !== undefined)) {
      return { revokedSessionIds: [] };
    }
    const res = stmtRevokeSessionById.run(nowMs, 'CLIENT_DISCONNECT', session.session_id, uid);
    return { revokedSessionIds: res.changes > 0 ? [session.session_id] : [] };
  }

  const sweepExpiredTx = quotaDb.transaction((now) => {
    const rows = quotaDb
      .prepare(
        `SELECT session_id, uid FROM vpn_client_sessions WHERE revoked_at IS NULL AND expires_at <= ? LIMIT 500`
      )
      .all(now);
    if (rows.length > 0) {
      const upd = quotaDb.prepare(
        `UPDATE vpn_client_sessions SET revoked_at = ?, revoke_reason = 'HEARTBEAT_TIMEOUT' WHERE session_id = ? AND uid = ? AND revoked_at IS NULL`
      );
      for (const r of rows) {
        upd.run(now, r.session_id, r.uid);
      }
    }
    if (Math.random() < 0.02) {
      quotaDb
        .prepare(`DELETE FROM vpn_client_sessions WHERE revoked_at IS NOT NULL AND revoked_at < ?`)
        .run(now - 14 * 24 * 3600 * 1000);
    }
    return rows.map((r) => r.session_id);
  });

  function sweepExpiredSessions(nowMs = Date.now()) {
    return sweepExpiredTx(nowMs);
  }

  // --- 管理员 VPN 客户端管控台 ---
  function listAdminVpnUsers({ filter = 'all', search = '', limit = 100, nowMs = Date.now() } = {}) {
    const monthKey = getBeijingMonthKey(nowMs);
    const safeLimit = Math.max(1, Math.min(300, Number(limit) || 100));
    const q = String(search || '').trim().toLowerCase();

    const activeSessionsRows = quotaDb
      .prepare(
        `SELECT * FROM vpn_client_sessions WHERE revoked_at IS NULL AND expires_at > ? ORDER BY last_heartbeat_at DESC`
      )
      .all(nowMs);

    const recentSessionsRows = quotaDb
      .prepare(`SELECT * FROM vpn_client_sessions ORDER BY issued_at DESC LIMIT 400`)
      .all();

    const usageRows = quotaDb
      .prepare(`SELECT uid, upload_bytes, download_bytes, updated_at FROM user_monthly_quota WHERE month_key = ?`)
      .all(monthKey);

    const phoneUsageRows = quotaDb
      .prepare(`SELECT phone_hash, upload_bytes, download_bytes FROM phone_monthly_quota WHERE month_key = ?`)
      .all(monthKey);

    const controlRows = quotaDb.prepare(`SELECT * FROM vpn_user_controls`).all();

    const activeByUid = new Map();
    for (const s of activeSessionsRows) {
      const uid = String(s.uid);
      if (!activeByUid.has(uid)) activeByUid.set(uid, []);
      activeByUid.get(uid).push({
        sessionId: s.session_id,
        platform: s.client_platform,
        version: s.client_version,
        deviceId: s.device_id,
        selectedNode: s.selected_node || '⚡ 第三方最快自动',
        clientIp: s.client_ip,
        issuedAt: s.issued_at,
        lastHeartbeatAt: s.last_heartbeat_at,
        expiresAt: s.expires_at,
        remainingTtlSec: Math.max(0, Math.ceil((s.expires_at - nowMs) / 1000)),
        heartbeatCount: s.heartbeat_count,
        uploadBytes: s.upload_bytes,
        downloadBytes: s.download_bytes,
      });
    }

    const recentByUid = new Map();
    for (const s of recentSessionsRows) {
      const uid = String(s.uid);
      if (!recentByUid.has(uid)) recentByUid.set(uid, []);
      const arr = recentByUid.get(uid);
      if (arr.length < 5) {
        arr.push({
          sessionId: s.session_id,
          platform: s.client_platform,
          version: s.client_version,
          selectedNode: s.selected_node,
          clientIp: s.client_ip,
          issuedAt: s.issued_at,
          lastHeartbeatAt: s.last_heartbeat_at,
          expiresAt: s.expires_at,
          revokedAt: s.revoked_at,
          revokeReason: s.revoke_reason || (s.expires_at <= nowMs ? 'HEARTBEAT_TIMEOUT' : null),
          uploadBytes: s.upload_bytes,
          downloadBytes: s.download_bytes,
        });
      }
    }

    const usageByUid = new Map();
    let monthlyTotalBytes = 0;
    for (const u of usageRows) {
      const up = Math.max(0, Number(u.upload_bytes || 0));
      const down = Math.max(0, Number(u.download_bytes || 0));
      monthlyTotalBytes += up + down;
      usageByUid.set(String(u.uid), { up, down, updatedAt: u.updated_at });
    }

    const phoneUsageMap = new Map();
    for (const p of phoneUsageRows) {
      phoneUsageMap.set(String(p.phone_hash), {
        up: Math.max(0, Number(p.upload_bytes || 0)),
        down: Math.max(0, Number(p.download_bytes || 0)),
      });
    }

    const controlByUid = new Map();
    let bannedUsersCount = 0;
    for (const c of controlRows) {
      if (c.vpn_banned) bannedUsersCount += 1;
      controlByUid.set(String(c.uid), c);
    }

    const candidateUids = new Set([
      ...activeByUid.keys(),
      ...usageByUid.keys(),
      ...controlByUid.keys(),
      ...recentByUid.keys(),
    ]);

    const forumUserMap = new Map();
    try {
      const allForumUsers = getCampusDb()
        .prepare(
          `SELECT uid, account, nickname, avatar_url, grade, class_name,
                  verified, verified_type, is_admin, is_banned,
                  phone_hash, phone_masked, created_at
           FROM users
           ORDER BY created_at DESC`
        )
        .all();
      for (const fu of allForumUsers) {
        const uid = String(fu.uid);
        forumUserMap.set(uid, fu);
        if (q || (typeof fu.phone_hash === 'string' && fu.phone_hash.trim())) {
          candidateUids.add(uid);
        }
      }
    } catch (_) {
      campusDb = null;
    }

    const combined = [];
    for (const uid of candidateUids) {
      const fu = forumUserMap.get(uid);
      const ctrl = controlByUid.get(uid);
      const uUsage = usageByUid.get(uid);
      const activeList = activeByUid.get(uid) || [];
      const recentList = recentByUid.get(uid) || [];
      const ver = resolveUserVerification(fu);
      const phone = resolvePhoneBinding(fu);

      let up = uUsage ? uUsage.up : 0;
      let down = uUsage ? uUsage.down : 0;
      if (phone.phoneBound && phone.phoneHash && phoneUsageMap.has(phone.phoneHash)) {
        const pu = phoneUsageMap.get(phone.phoneHash);
        if (pu.up + pu.down > up + down) {
          up = pu.up;
          down = pu.down;
        }
      }

      const usedBytes = up + down;
      const defaultLimit = ver.verified ? VERIFIED_LIMIT_BYTES : UNVERIFIED_LIMIT_BYTES;
      const customLimit =
        ctrl && ctrl.custom_limit_bytes !== null && ctrl.custom_limit_bytes !== undefined
          ? Math.max(0, Number(ctrl.custom_limit_bytes))
          : null;
      const effectiveLimit = customLimit !== null ? customLimit : defaultLimit;
      const vpnBanned = Boolean(ctrl?.vpn_banned);
      const maxSessions = Math.max(1, Math.min(10, Number(ctrl?.max_sessions || DEFAULT_MAX_SESSIONS)));
      const lastSessionTs = recentList[0]?.lastHeartbeatAt || 0;
      const lastActiveAt = Math.max(uUsage?.updatedAt || 0, lastSessionTs, ctrl?.updated_at || 0);
      const classLabel = [fu?.grade, fu?.class_name].filter(Boolean).join(' ') || null;

      const item = {
        uid,
        name: fu?.nickname || fu?.account || uid,
        username: fu?.account || uid,
        studentId: classLabel,
        email: ver.verified ? '校园认证 (200 GB)' : '未认证 (30 GB)',
        avatarUrl: fu?.avatar_url || null,
        phoneBound: phone.phoneBound,
        phoneMasked: phone.phoneMasked,
        forumBanned: Boolean(fu?.is_banned),
        isAdmin: Boolean(fu?.is_admin),
        vpnBanned,
        banReason: ctrl?.ban_reason || null,
        adminNote: ctrl?.admin_note || null,
        customLimitBytes: customLimit,
        effectiveLimitBytes: effectiveLimit,
        uploadBytes: up,
        downloadBytes: down,
        usedBytes,
        usagePercent:
          effectiveLimit > 0
            ? Math.min(100, Number(((usedBytes / effectiveLimit) * 100).toFixed(1)))
            : 100,
        maxSessions,
        online: activeList.length > 0,
        activeSessionCount: activeList.length,
        activeSessions: activeList,
        recentSessions: recentList,
        lastActiveAt: lastActiveAt || null,
      };

      if (filter === 'online' && !item.online) continue;
      if (filter === 'banned' && !item.vpnBanned && !item.forumBanned && item.customLimitBytes === null) continue;
      if (filter === 'high_usage' && item.usedBytes <= 0) continue;

      if (q) {
        const hay = [
          item.uid,
          item.name,
          item.username,
          item.studentId,
          item.email,
          item.phoneMasked,
          item.banReason,
          item.adminNote,
          ...activeList.map((s) => `${s.clientIp || ''} ${s.selectedNode || ''} ${s.platform || ''}`),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) continue;
      }

      combined.push(item);
    }

    combined.sort((a, b) => {
      if (filter === 'high_usage') {
        return b.usedBytes - a.usedBytes || b.activeSessionCount - a.activeSessionCount;
      }
      if (a.online !== b.online) return a.online ? -1 : 1;
      if (a.vpnBanned !== b.vpnBanned) return a.vpnBanned ? -1 : 1;
      if (b.usedBytes !== a.usedBytes) return b.usedBytes - a.usedBytes;
      return (b.lastActiveAt || 0) - (a.lastActiveAt || 0);
    });

    return {
      summary: {
        yearMonth: monthKey,
        onlineSessions: activeSessionsRows.length,
        onlineUsers: activeByUid.size,
        monthlyActiveUsers: usageRows.length,
        bannedUsers: bannedUsersCount,
        monthlyTotalBytes,
        heartbeatIntervalSec: HEARTBEAT_INTERVAL_SEC,
        sessionTtlSec: Math.floor(SESSION_TTL_MS / 1000),
        defaultLimitBytes: UNVERIFIED_LIMIT_BYTES,
      },
      users: combined.slice(0, safeLimit),
      totalMatched: combined.length,
    };
  }

  const adminActionTx = quotaDb.transaction(
    ({ action, uid, sessionId, reason, customLimitBytes, maxSessions, adminNote, adminUid, now }) => {
      const cleanUid = uid ? String(uid) : '';
      const revokedSessionIds = [];

      const revokeAllForUser = (revokeCode) => {
        const rows = quotaDb
          .prepare(`SELECT session_id FROM vpn_client_sessions WHERE uid = ? AND revoked_at IS NULL`)
          .all(cleanUid);
        for (const r of rows) {
          const res = stmtRevokeSessionById.run(now, revokeCode, r.session_id, cleanUid);
          if (res.changes > 0) revokedSessionIds.push(r.session_id);
        }
      };

      if (action === 'kick') {
        revokeAllForUser('ADMIN_KICK');
        quotaDb
          .prepare(
            `INSERT INTO vpn_user_controls (uid, force_revoke_seq, updated_by, updated_at)
             VALUES (?, 1, ?, ?)
             ON CONFLICT(uid) DO UPDATE SET
               force_revoke_seq = vpn_user_controls.force_revoke_seq + 1,
               updated_by = excluded.updated_by,
               updated_at = excluded.updated_at`
          )
          .run(cleanUid, adminUid || 'admin', now);
      } else if (action === 'kick_session') {
        if (sessionId && cleanUid) {
          const res = stmtRevokeSessionById.run(now, 'ADMIN_KICK', String(sessionId), cleanUid);
          if (res.changes > 0) revokedSessionIds.push(String(sessionId));
        }
      } else if (action === 'ban') {
        const cleanReason = String(reason || '涉嫌滥用或违规导出配置').trim().slice(0, 200);
        revokeAllForUser('VPN_BANNED');
        quotaDb
          .prepare(
            `INSERT INTO vpn_user_controls (uid, vpn_banned, ban_reason, force_revoke_seq, updated_by, updated_at)
             VALUES (?, 1, ?, 1, ?, ?)
             ON CONFLICT(uid) DO UPDATE SET
               vpn_banned = 1,
               ban_reason = excluded.ban_reason,
               force_revoke_seq = vpn_user_controls.force_revoke_seq + 1,
               updated_by = excluded.updated_by,
               updated_at = excluded.updated_at`
          )
          .run(cleanUid, cleanReason, adminUid || 'admin', now);
      } else if (action === 'unban') {
        quotaDb
          .prepare(
            `INSERT INTO vpn_user_controls (uid, vpn_banned, ban_reason, updated_by, updated_at)
             VALUES (?, 0, NULL, ?, ?)
             ON CONFLICT(uid) DO UPDATE SET
               vpn_banned = 0,
               ban_reason = NULL,
               updated_by = excluded.updated_by,
               updated_at = excluded.updated_at`
          )
          .run(cleanUid, adminUid || 'admin', now);
      } else if (action === 'set_policy') {
        const existing = getUserVpnControl(cleanUid);
        const nextLimit =
          customLimitBytes === undefined ? existing.customLimitBytes : customLimitBytes;
        const nextMaxSessions =
          maxSessions === undefined || maxSessions === null
            ? existing.maxSessions
            : Math.max(1, Math.min(10, Math.floor(Number(maxSessions) || DEFAULT_MAX_SESSIONS)));
        const nextNote =
          adminNote === undefined
            ? existing.adminNote
            : adminNote
            ? String(adminNote).trim().slice(0, 200)
            : null;

        quotaDb
          .prepare(
            `INSERT INTO vpn_user_controls (uid, custom_limit_bytes, max_sessions, admin_note, updated_by, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(uid) DO UPDATE SET
               custom_limit_bytes = excluded.custom_limit_bytes,
               max_sessions = excluded.max_sessions,
               admin_note = excluded.admin_note,
               updated_by = excluded.updated_by,
               updated_at = excluded.updated_at`
          )
          .run(cleanUid, nextLimit, nextMaxSessions, nextNote, adminUid || 'admin', now);

        try {
          const snap = getQuotaPayload(cleanUid, now);
          if (snap.exceeded) {
            revokeAllForUser('QUOTA_EXCEEDED');
          }
        } catch (_) {}
      } else if (action === 'reset_usage') {
        const monthKey = getBeijingMonthKey(now);
        const fu = queryCampusUserByUid(cleanUid);
        const phone = resolvePhoneBinding(fu);
        quotaDb
          .prepare(
            `UPDATE user_monthly_quota
             SET upload_bytes = 0, download_bytes = 0, web_upload_bytes = 0, web_download_bytes = 0, updated_at = ?
             WHERE uid = ? AND month_key = ?`
          )
          .run(now, cleanUid, monthKey);
        if (phone.phoneBound && phone.phoneHash) {
          quotaDb
            .prepare(
              `UPDATE phone_monthly_quota
               SET upload_bytes = 0, download_bytes = 0, web_upload_bytes = 0, web_download_bytes = 0, updated_at = ?
               WHERE phone_hash = ? AND month_key = ?`
            )
            .run(now, phone.phoneHash, monthKey);
        }
      } else if (action === 'kick_all_online') {
        const allOnline = quotaDb
          .prepare(`SELECT session_id, uid FROM vpn_client_sessions WHERE revoked_at IS NULL`)
          .all();
        for (const r of allOnline) {
          const res = stmtRevokeSessionById.run(now, 'ADMIN_GLOBAL_RESET', r.session_id, r.uid);
          if (res.changes > 0) revokedSessionIds.push(r.session_id);
        }
      } else {
        const err = new Error(`不支持的管控操作: ${action}`);
        err.status = 400;
        throw err;
      }

      return { revokedSessionIds };
    }
  );

  function performAdminVpnAction(params) {
    const now = Date.now();
    let customLimitBytes = undefined;
    if (params.customLimitGb !== undefined) {
      if (params.customLimitGb === null || params.customLimitGb === '') {
        customLimitBytes = null;
      } else {
        const gb = Number(params.customLimitGb);
        if (!Number.isFinite(gb) || gb < 0 || gb > 10240) {
          const err = new Error('流量上限必须在 0 ~ 10240 GB 之间');
          err.status = 400;
          throw err;
        }
        customLimitBytes = Math.round(gb * GB_BYTES);
      }
    }

    return adminActionTx({
      ...params,
      customLimitBytes,
      now,
    });
  }

  const JUMP_TICKET_TTL_MS = 60 * 1000;
  const MAX_JUMP_TICKETS = 5000;
  const jumpTickets = new Map();

  function pruneJumpTickets(nowMs) {
    for (const [key, entry] of jumpTickets.entries()) {
      if (!entry || entry.expiresAt <= nowMs) {
        jumpTickets.delete(key);
      }
    }
    while (jumpTickets.size >= MAX_JUMP_TICKETS) {
      const oldestKey = jumpTickets.keys().next().value;
      if (!oldestKey) break;
      jumpTickets.delete(oldestKey);
    }
  }

  function issueJumpTicket(uid, token, nowMs = Date.now()) {
    const cleanUid = String(uid || '').trim();
    const cleanToken = String(token || '').trim();
    if (!cleanUid || !cleanToken) {
      throw new Error('uid and token are required for jump ticket');
    }
    pruneJumpTickets(nowMs);
    const ticket = crypto.randomBytes(24).toString('base64url');
    const expiresAt = nowMs + JUMP_TICKET_TTL_MS;
    jumpTickets.set(ticket, { uid: cleanUid, token: cleanToken, expiresAt });
    return { ticket, expiresAt, expiresInSec: 60 };
  }

  function consumeJumpTicket(ticket, nowMs = Date.now()) {
    const cleanTicket = String(ticket || '').trim();
    if (!cleanTicket || cleanTicket.length > 128) return null;
    const entry = jumpTickets.get(cleanTicket);
    if (!entry) return null;
    // 原子核销即删，严禁重放
    jumpTickets.delete(cleanTicket);
    if (entry.expiresAt <= nowMs) return null;
    return entry;
  }

  function close() {
    jumpTickets.clear();
    try {
      if (campusDb) campusDb.close();
    } catch (_) {}
    try {
      quotaDb.close();
    } catch (_) {}
  }

  return {
    sessionTtlMs: SESSION_TTL_MS,
    heartbeatIntervalSec: HEARTBEAT_INTERVAL_SEC,
    queryCampusUserByUid,
    validateTokenAndGetUser,
    verifyWebSecret,
    getUserVpnControl,
    getQuotaPayload,
    recordClientUsage,
    recordWebUsageBatch,
    updateOnboarding,
    issueWebSessionTicket,
    verifyWebSessionTicket,
    issueJumpTicket,
    consumeJumpTicket,
    createClientSession,
    heartbeatClientSession,
    disconnectClientSession,
    sweepExpiredSessions,
    listAdminVpnUsers,
    performAdminVpnAction,
    close,
  };
}

module.exports = {
  PHONE_BIND_URL,
  PHONE_BIND_PATH,
  VPN_DOWNLOAD_URL,
  VPN_DOWNLOAD_PATH,
  GB_BYTES,
  WEB_LIMIT_GB,
  WEB_LIMIT_BYTES,
  VERIFIED_LIMIT_GB,
  VERIFIED_LIMIT_BYTES,
  UNVERIFIED_LIMIT_GB,
  UNVERIFIED_LIMIT_BYTES,
  WEB_TICKET_TTL_MS,
  SESSION_TTL_MS,
  HEARTBEAT_INTERVAL_SEC,
  getBeijingMonthKey,
  resolveUserVerification,
  resolvePhoneBinding,
  createQuotaStore,
};
