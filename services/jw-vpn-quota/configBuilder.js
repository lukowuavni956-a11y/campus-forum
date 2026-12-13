const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function parseKeyList(multiEnvName, singleEnvName, override) {
  let rawList = [];
  if (override !== undefined && override !== null) {
    if (Array.isArray(override)) {
      rawList = override.map((v) => String(v || '').trim()).filter(Boolean);
      return rawList;
    }
    const str = String(override).trim();
    if (str) {
      if (str.startsWith('[')) {
        const parsed = JSON.parse(str);
        if (Array.isArray(parsed)) {
          return parsed.map((v) => String(v || '').trim()).filter(Boolean);
        }
      }
      return str.split(',').map((v) => v.trim()).filter(Boolean);
    }
    return [];
  }

  const multiRaw = String(process.env[multiEnvName] || '').trim();
  if (multiRaw) {
    if (multiRaw.startsWith('[')) {
      const parsed = JSON.parse(multiRaw);
      if (Array.isArray(parsed)) {
        rawList = parsed.map((v) => String(v || '').trim()).filter(Boolean);
      }
    } else {
      rawList = multiRaw.split(',').map((v) => v.trim()).filter(Boolean);
    }
    if (rawList.length > 0) return rawList;
  }

  const singleRaw = String(process.env[singleEnvName] || '').trim();
  if (singleRaw) {
    return [singleRaw];
  }
  return [];
}

function getClientConfigKeys(override) {
  const keys = parseKeyList('JW_CLIENT_CONFIG_KEYS', 'JW_CLIENT_CONFIG_KEY', override);
  if (keys.length === 0) {
    throw new Error('[configBuilder] JW_CLIENT_CONFIG_KEY(S) is required (Fail-Closed)');
  }
  return keys;
}

function getClientAttestKeys(override) {
  const keys = parseKeyList('JW_CLIENT_ATTEST_KEYS', 'JW_CLIENT_ATTEST_KEY', override);
  if (keys.length === 0) {
    throw new Error('[configBuilder] JW_CLIENT_ATTEST_KEY(S) is required (Fail-Closed)');
  }
  return keys;
}

function assertClientKeysConfigured() {
  getClientConfigKeys();
  getClientAttestKeys();
}

const LEGACY_TW_UUID = process.env.VPN_LEGACY_PRIMARY_UUID || '00000000-0000-4000-8000-000000000001';
const LEGACY_US_UUID = process.env.VPN_LEGACY_SECONDARY_UUID || '00000000-0000-4000-8000-000000000002';
const STATIC_WHITELIST_UUID = process.env.VPN_STATIC_WHITELIST_UUID || '00000000-0000-4000-8000-000000000003';

const DEFAULT_TEMPLATE_CANDIDATES = [
  process.env.CAMPUS_VPN_TEMPLATE_PATH,
  path.join(__dirname, 'nodes-template.yaml'),
  '/opt/campus-vpn-quota/nodes-template.yaml',
].filter(Boolean);

let cachedTemplateMtime = 0;
let cachedTemplateText = null;

function loadMasterTemplate() {
  for (const candidate of DEFAULT_TEMPLATE_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) {
        const stat = fs.statSync(candidate);
        if (!cachedTemplateText || stat.mtimeMs !== cachedTemplateMtime) {
          cachedTemplateText = fs.readFileSync(candidate, 'utf8');
          cachedTemplateMtime = stat.mtimeMs;
        }
        return cachedTemplateText;
      }
    } catch {
      // try next candidate
    }
  }
  throw new Error('VPN master template not found (nodes-template.yaml)');
}

/**
 * Generates a per-session runtime Mihomo YAML:
 * 1. Injects the user's short-lived ephemeral VLESS UUID (105s TTL) into TW & US self-hosted nodes.
 * 2. Hardens local runtime settings (allow-lan: false, bind-address: 127.0.0.1).
 * 3. Ensures default proxy-groups prefer fast third-party nodes (`其他VPN` -> `⚡ 第三方最快自动`).
 */
function buildEphemeralMihomoYaml({ ephemeralUuid, platform, isDeveloper = false }) {
  const rawTemplate = loadMasterTemplate().replace(/\r\n/g, '\n');

  let yaml = rawTemplate
    .replaceAll(LEGACY_TW_UUID, ephemeralUuid)
    .replaceAll(LEGACY_US_UUID, ephemeralUuid)
    .replaceAll(STATIC_WHITELIST_UUID, ephemeralUuid)
    .replaceAll('{{JW_EPHEMERAL_UUID}}', ephemeralUuid);

  yaml = yaml
    .replace(/^allow-lan:\s*.*$/m, 'allow-lan: false')
    .replace(/^bind-address:\s*.*$/m, 'bind-address: 127.0.0.1');

  if (String(platform || '').toLowerCase() === 'android') {
    yaml = yaml
      .replace(/^find-process-mode:\s*.*$/m, 'find-process-mode: off')
      .replace(/^external-controller:\s*.*\n?/m, '');
  }

  const oldGroupsSnippet = [
    '- name: Campus 高速 VPN',
    '  type: select',
    '  proxies:',
    '  - Primary Node',
    '  - Secondary Node',
    '  - 其他VPN',
    '- name: 其他VPN',
    '  type: select',
    '  proxies:',
    '  - 🇭🇰 香港',
  ].join('\n');

  const newGroupsSnippet = [
    '- name: Campus 高速 VPN',
    '  type: select',
    '  proxies:',
    '  - 其他VPN',
    '  - ⚡ 第三方最快自动',
    '  - Primary Node',
    '  - Secondary Node',
    '- name: 其他VPN',
    '  type: select',
    '  proxies:',
    '  - ⚡ 第三方最快自动',
    '  - 🇭🇰 香港',
  ].join('\n');

  if (yaml.includes(oldGroupsSnippet)) {
    yaml = yaml.replace(oldGroupsSnippet, newGroupsSnippet);
  }

  const hkGroupAnchor = '- name: 🇭🇰 香港\n  type: url-test';
  const fastThirdPartyGroup = [
    '- name: ⚡ 第三方最快自动',
    '  type: url-test',
    '  proxies:',
    '  - 香港 HKT 家宽直连',
    '  - 香港 01 | AnyTLS',
    '  - 香港 直连 Anytls x0.5',
    '  - 新加坡 直连-GCP',
    '  - 新加坡 01 | AnyTLS',
    '  - 新加坡 直连 Anytls x0.5',
    '  - 日本 01 | AnyTLS',
    '  - 日本 01-三网优化-GPT',
    '  - 台湾 01 三网优化',
    '  - 韩国 01 | AnyTLS',
    '  - 香港 01 三网优化',
    '  url: https://www.gstatic.com/generate_204',
    '  interval: 600',
    '  tolerance: 180',
    '  lazy: true',
    '  hidden: true',
  ].join('\n');

  if (!yaml.includes('- name: ⚡ 第三方最快自动') && yaml.includes(hkGroupAnchor)) {
    yaml = yaml.replace(hkGroupAnchor, `${fastThirdPartyGroup}\n${hkGroupAnchor}`);
  }

  yaml = yaml.replace(
    '- name: GLOBAL\n  type: select\n  proxies:\n  - Campus 高速 VPN',
    '- name: GLOBAL\n  type: select\n  proxies:\n  - 其他VPN\n  - ⚡ 第三方最快自动\n  - Campus 高速 VPN'
  );

  if (!isDeveloper) {
    yaml = yaml.replace(/- name: Primary Node\n[\s\S]*?(?=\n- name: )/, '');
    yaml = yaml.replace(/^  - Primary Node\n/gm, '');
  }

  return yaml;
}

function encryptConfigEnvelope({ yamlText, uid, sessionId, clientNonce, configKeys }) {
  const keys = getClientConfigKeys(configKeys);
  const primaryConfigKey = keys[0];
  const cleanNonce = String(clientNonce || '').trim();
  if (cleanNonce.length < 12 || cleanNonce.length > 128) {
    throw new Error('invalid clientNonce');
  }
  const key = crypto
    .createHash('sha256')
    .update(`${primaryConfigKey}|${uid}|${sessionId}|${cleanNonce}`, 'utf8')
    .digest();
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(`${uid}:${sessionId}`, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(yamlText, 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    alg: 'AES-256-GCM',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: ciphertext.toString('base64'),
  };
}

function parseSemverParts(versionStr) {
  const cleaned = String(versionStr || '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0];
  const parts = cleaned.split('.').map((n) => Number.parseInt(n, 10) || 0);
  while (parts.length < 4) parts.push(0);
  return parts;
}

function isVersionAtLeast(actual, minimum) {
  const a = parseSemverParts(actual);
  const m = parseSemverParts(minimum);
  for (let i = 0; i < 4; i++) {
    if (a[i] > m[i]) return true;
    if (a[i] < m[i]) return false;
  }
  return true;
}

const MIN_CLIENT_VERSIONS = {
  windows: process.env.JW_MIN_WIN_VERSION || '2.2.6',
  android: process.env.JW_MIN_ANDROID_VERSION || '5.23.3.0',
  macos: process.env.JW_MIN_MAC_VERSION || '2.0.0',
};

const RELEASES_FILE_PATH = path.join(__dirname, 'client-releases.json');
let cachedReleasesMtime = 0;
let cachedReleasesObj = null;

function loadClientReleases() {
  try {
    if (fs.existsSync(RELEASES_FILE_PATH)) {
      const st = fs.statSync(RELEASES_FILE_PATH);
      if (!cachedReleasesObj || st.mtimeMs !== cachedReleasesMtime) {
        cachedReleasesObj = JSON.parse(fs.readFileSync(RELEASES_FILE_PATH, 'utf8'));
        cachedReleasesMtime = st.mtimeMs;
      }
      return cachedReleasesObj;
    }
  } catch (_) {}
  return {};
}

function getClientReleaseInfo(platform) {
  const key = String(platform || '').trim().toLowerCase();
  const all = loadClientReleases();
  const rel = all && all[key] ? all[key] : null;
  if (rel) return rel;
  if (key === 'android') {
    return {
      latestVersion: MIN_CLIENT_VERSIONS.android,
      minVersion: MIN_CLIENT_VERSIONS.android,
      forceUpdate: true,
      downloadUrl: 'https://campus.example.com/client-pkg/Campus-VPN-Android-latest.apk',
      backupDownloadUrl: 'https://203.0.113.10/client-pkg/Campus-VPN-Android-latest.apk',
      sha256: '',
      sizeBytes: 0,
      notes: '检测到必装修复更新，请在应用内直接升级安装。',
    };
  }
  return {
    latestVersion: MIN_CLIENT_VERSIONS.windows,
    minVersion: MIN_CLIENT_VERSIONS.windows,
    forceUpdate: true,
    downloadUrl: 'https://campus.example.com/client-pkg/Campus-VPN-Setup-x64-latest.exe',
    backupDownloadUrl: 'https://203.0.113.10/client-pkg/Campus-VPN-Setup-x64-latest.exe',
    sha256: '',
    sizeBytes: 0,
    notes: '检测到必装修复更新，请在应用内直接升级安装。',
  };
}

function getDirectDownloadUrlByUa(req) {
  const ua = String((req && req.headers && req.headers['user-agent']) || '');
  if (/android/i.test(ua)) {
    return getClientReleaseInfo('android').downloadUrl;
  }
  return getClientReleaseInfo('windows').downloadUrl;
}

function verifyClientAttestation(req, pathname, options = {}) {
  const attestKeys = getClientAttestKeys(options.attestKeys);

  const proto = String(req.headers['x-jw-client-protocol'] || '').trim();
  const platform = String(req.headers['x-jw-client-platform'] || '').trim().toLowerCase();
  const version = String(req.headers['x-jw-client-version'] || '').trim();
  const tsRaw = String(req.headers['x-jw-client-ts'] || '').trim();
  const sigRaw = String(req.headers['x-jw-client-sig'] || '').trim().toLowerCase();

  if (proto !== '2' || !platform || !version) {
    const fallbackPlatform = /android/i.test(String(req.headers['user-agent'] || '')) ? 'android' : 'windows';
    const rel = getClientReleaseInfo(fallbackPlatform);
    return {
      ok: false,
      code: 'CLIENT_UPGRADE_REQUIRED',
      platform: fallbackPlatform,
      release: rel,
      error: `旧版客户端已停用，正在为您直接下载最新版 v${rel.latestVersion} 覆盖安装（无需登录或跳转论坛）。`,
    };
  }

  const ts = Number.parseInt(tsRaw, 10);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 15 * 60 * 1000) {
    return {
      ok: false,
      code: 'CLIENT_CLOCK_OR_SIG_INVALID',
      platform,
      version,
      error: '客户端安全签名时钟偏移校验中，请重试连接。',
    };
  }

  const msg = `v2|${String(req.method || 'POST').toUpperCase()}|${pathname}|${tsRaw}|${platform}|${version}`;
  const aBuf = Buffer.from(sigRaw, 'utf8');
  let matched = false;
  for (const attestKey of attestKeys) {
    const expected = crypto
      .createHmac('sha256', attestKey)
      .update(msg, 'utf8')
      .digest('hex');
    const bBuf = Buffer.from(expected, 'utf8');
    if (aBuf.length === bBuf.length && crypto.timingSafeEqual(aBuf, bBuf)) {
      matched = true;
    }
  }

  if (!matched) {
    const rel = getClientReleaseInfo(platform);
    return {
      ok: false,
      code: 'CLIENT_UPGRADE_REQUIRED',
      platform,
      version,
      release: rel,
      error: `当前客户端版本已停用，请直接升级至官方最新版 v${rel.latestVersion}（无需跳转论坛）。`,
    };
  }

  const rel = getClientReleaseInfo(platform);
  const minVer = (rel && rel.minVersion) || MIN_CLIENT_VERSIONS[platform];
  if (!options.allowOutdatedVersion && (!minVer || !isVersionAtLeast(version, minVer))) {
    return {
      ok: false,
      code: 'CLIENT_UPGRADE_REQUIRED',
      platform,
      version,
      release: rel,
      error: `发现重要稳定性修复版本 (v${rel.latestVersion})！当前旧版 (v${version}) 已停用，无需打开论坛，点击即可直接高速下载覆盖升级。`,
    };
  }

  return { ok: true, platform, version, release: rel };
}

function isForumWebViewPageRequest(req) {
  const proto = String(req.headers['x-jw-client-protocol'] || '').trim();
  if (proto) return false;
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'same-origin') {
    return true;
  }
  const ua = String(req.headers['user-agent'] || '');
  const referer = String(req.headers['referer'] || '');
  if (
    ua.includes('; wv)') &&
    /https?:\/\/[^/]+\/(home|vpn|tweet|user|messages|clubs|notifications|settings|explore|people|announcements|bookmarks|admin|study)/i.test(referer)
  ) {
    return true;
  }
  return false;
}

function isLegacyClientRequest(req) {
  if (isForumWebViewPageRequest(req)) return false;
  const ua = String(req.headers['user-agent'] || '');
  const proto = String(req.headers['x-jw-client-protocol'] || '').trim();
  if (/JWApp\/1\./i.test(ua)) return true;
  if (/JWApp\//i.test(ua) && proto !== '2') return true;
  return false;
}

module.exports = {
  MIN_CLIENT_VERSIONS,
  getClientConfigKeys,
  getClientAttestKeys,
  assertClientKeysConfigured,
  buildEphemeralMihomoYaml,
  encryptConfigEnvelope,
  verifyClientAttestation,
  isLegacyClientRequest,
  isForumWebViewPageRequest,
  isVersionAtLeast,
  loadClientReleases,
  getClientReleaseInfo,
  getDirectDownloadUrlByUa,
};
