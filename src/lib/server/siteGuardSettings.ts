// src/lib/server/siteGuardSettings.ts
import { getDb } from './db';

export const COMPLIANCE_REVIEW_MODE_KEY = 'compliance_review_mode';

export interface SiteReviewModeState {
  reviewMode: boolean;
  source: 'db' | 'default';
  updatedAt: number | null;
  updatedBy: string | null;
}

let modeCache: { ts: number; state: SiteReviewModeState } | null = null;

function ensureAppSettingsTable(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      updated_by TEXT
    )
  `);
}

/**
 * 读取当前站点是否开启「过审防护模式」：
 * - 默认值：true（首次部署即默认开启：暂关公开注册、未登录展示纯净内部成员登录页、未登录拦截全部内部页面与 /vpn）
 * - 管理员可在 /admin 控制台一键切换为 false（立即恢复原版开放注册、分栏欢迎页与 APK 入口，无需重新构建或重启）
 */
export function getSiteReviewModeState(bypassCache = false): SiteReviewModeState {
  const now = Date.now();
  if (!bypassCache && modeCache && now - modeCache.ts < 1000) {
    return modeCache.state;
  }

  try {
    ensureAppSettingsTable();
    const row = getDb()
      .prepare('SELECT value, updated_at, updated_by FROM app_settings WHERE key = ? LIMIT 1')
      .get(COMPLIANCE_REVIEW_MODE_KEY) as
      | { value: string; updated_at: number; updated_by: string | null }
      | undefined;

    if (row) {
      const val = String(row.value || '').trim().toLowerCase();
      const reviewMode = val === '1' || val === 'true' || val === 'on';
      const state: SiteReviewModeState = {
        reviewMode,
        source: 'db',
        updatedAt: row.updated_at ?? null,
        updatedBy: row.updated_by ?? null
      };
      modeCache = { ts: now, state };
      return state;
    }
  } catch {
    // 数据库尚未初始化时回退默认安全态
  }

  const fallback: SiteReviewModeState = {
    reviewMode: true,
    source: 'default',
    updatedAt: null,
    updatedBy: null
  };
  modeCache = { ts: now, state: fallback };
  return fallback;
}

export function isLegacyAliyunDomainRequest(req?: {
  headers?: Record<string, string | string[] | undefined>;
}): boolean {
  if (!req || !req.headers) return false;
  const candidates: string[] = [];
  for (const raw of [req.headers.host, req.headers['x-forwarded-host']]) {
    if (typeof raw === 'string') {
      candidates.push(...raw.split(','));
    } else if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string') {
          candidates.push(...item.split(','));
        }
      }
    }
  }
  for (const entry of candidates) {
    const cleanHost = entry.trim().toLowerCase().replace(/:\d+$/, '');
    if (cleanHost === 'campus.example.com' || cleanHost.endsWith('.campus.example.com')) {
      return true;
    }
  }
  return false;
}

export function isComplianceReviewModeEnabled(req?: {
  headers?: Record<string, string | string[] | undefined>;
}): boolean {
  if (isLegacyAliyunDomainRequest(req)) {
    return true;
  }
  return getSiteReviewModeState(false).reviewMode;
}

export function setSiteReviewMode(reviewMode: boolean, updatedBy: string): SiteReviewModeState {
  ensureAppSettingsTable();
  const now = Date.now();
  const value = reviewMode ? '1' : '0';
  getDb()
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at, updated_by)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`
    )
    .run(COMPLIANCE_REVIEW_MODE_KEY, value, now, updatedBy);

  const nextState: SiteReviewModeState = {
    reviewMode,
    source: 'db',
    updatedAt: now,
    updatedBy
  };
  modeCache = { ts: now, state: nextState };
  return nextState;
}
