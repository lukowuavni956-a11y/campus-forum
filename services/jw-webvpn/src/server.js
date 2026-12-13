'use strict';

const fs = require('fs');
const path = require('path');
const { createMeteredWispGateway } = require('./meteredWispServer');

function loadDotEnv(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch (_) {}
}

loadDotEnv(path.join(__dirname, '..', '.env'));

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3080);
const WEBVPN_SHARED_SECRET = process.env.WEBVPN_SHARED_SECRET || '';
const QUOTA_API_BASES = (process.env.QUOTA_API_BASES || 'https://203.0.113.11,https://campus.example.com')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if (!WEBVPN_SHARED_SECRET) {
  console.error('[jw-webvpn] Fatal: WEBVPN_SHARED_SECRET is required');
  process.exit(1);
}

const gateway = createMeteredWispGateway({
  webVpnSecret: WEBVPN_SHARED_SECRET,
  quotaApiBases: QUOTA_API_BASES,
});

gateway.server.listen(PORT, HOST, () => {
  console.log(`[jw-webvpn] Listening on http://${HOST}:${PORT} (quota bases: ${QUOTA_API_BASES.join(', ')})`);
});

async function gracefulExit(sig) {
  console.log(`[jw-webvpn] Received ${sig}, flushing usage to ledger...`);
  try {
    await gateway.close();
  } catch (_) {}
  process.exit(0);
}

process.on('SIGTERM', () => gracefulExit('SIGTERM'));
process.on('SIGINT', () => gracefulExit('SIGINT'));
