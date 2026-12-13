// src/pages/api/streak/state.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { enforceAntiScraper } from '@server/rateLimit';
import {
  callStreakWorker,
  getRecentStreakLogs,
  getStreakBinding,
  getStreakSettings,
  updateStreakBindingMeta
} from '@server/streakService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!enforceAntiScraper(req, res, { category: 'feed', maxPerMinute: 90 })) {
    return;
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const auth = authenticateActiveUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const settings = getStreakSettings();
  const binding = getStreakBinding(user.uid);
  const phoneBound = Boolean(user.phone_hash);
  const logs = getRecentStreakLogs(user.uid, 15);

  if (!binding) {
    const healthRes = await callStreakWorker('/api/health', { timeoutMs: 3500 });
    return res.status(200).json({
      success: true,
      workerOnline: healthRes.ok,
      policy: {
        enabled: settings.enabled,
        requirePhone: settings.requirePhone,
        phoneBound,
        phoneMasked: phoneBound ? user.phone_masked || null : null,
        maxFriendsPerUser: settings.maxFriendsPerUser,
        usingProxy: Boolean(settings.proxyUrl)
      },
      activated: false,
      binding: null,
      status: null,
      config: null,
      ledger: null,
      logs
    });
  }

  const aid = encodeURIComponent(binding.streak_account_id);
  let workerOnline = false;
  let statusData: any = null;
  let configData: any = null;
  let ledgerData: any = null;

  // 单次聚合请求获取 health + status + config + ledger（将原 4 次请求压缩为 1 次）
  let bundleRes = await callStreakWorker(`/api/account/bundle?account_id=${aid}`, {
    timeoutMs: 6000
  });

  if (!bundleRes.ok && bundleRes.status === 404) {
    await callStreakWorker('/api/accounts/ensure', {
      method: 'POST',
      body: { account_id: binding.streak_account_id, name: user.nickname || user.account },
      timeoutMs: 5000
    });
    bundleRes = await callStreakWorker(`/api/account/bundle?account_id=${aid}`, {
      timeoutMs: 6000
    });
  }

  if (bundleRes.ok && bundleRes.data) {
    workerOnline = true;
    const rawStatus = bundleRes.data.status || null;
    statusData = rawStatus
      ? {
          state_file_exists: Boolean(rawStatus.state_file_exists),
          session_status: rawStatus.session_status || 'unknown',
          running: Boolean(rawStatus.running),
          fetching: Boolean(rawStatus.fetching),
          next_run: rawStatus.next_run || null,
          last_run: rawStatus.last_run || null
        }
      : null;
    configData = bundleRes.data.config || null;
    ledgerData = bundleRes.data.ledger || null;

    // 同步状态摘要回 SQLite 供管理后台与通知中心读取
    if (statusData || ledgerData) {
      const nextSession = statusData?.session_status || binding.session_status;
      const nextSelected =
        typeof ledgerData?.selected_count === 'number'
          ? ledgerData.selected_count
          : binding.selected_count;
      if (nextSession !== binding.session_status || nextSelected !== binding.selected_count) {
        updateStreakBindingMeta(user.uid, {
          session_status: nextSession,
          selected_count: nextSelected,
          ...(nextSession === 'ok' ? { expired_notified_at: null, last_error: '' } : {})
        });
      }
    }
  }

  return res.status(200).json({
    success: true,
    workerOnline,
    policy: {
      enabled: settings.enabled,
      requirePhone: settings.requirePhone,
      phoneBound,
      phoneMasked: phoneBound ? user.phone_masked || null : null,
      maxFriendsPerUser: settings.maxFriendsPerUser,
      usingProxy: Boolean(settings.proxyUrl)
    },
    activated: true,
    binding: {
      status: binding.status,
      sessionStatus: statusData?.session_status || binding.session_status,
      selectedCount:
        typeof ledgerData?.selected_count === 'number'
          ? ledgerData.selected_count
          : binding.selected_count,
      lastRunAt: binding.last_run_at,
      lastRunOk: binding.last_run_ok,
      lastRunFailed: binding.last_run_failed,
      lastRunSkipped: binding.last_run_skipped,
      lastError: binding.last_error,
      createdAt: binding.created_at
    },
    status: statusData,
    config: configData,
    ledger: ledgerData,
    logs
  });
}
