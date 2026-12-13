// src/pages/api/admin/streak/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin } from '@server/adminAuth';
import {
  callStreakWorker,
  getStreakSettings,
  listAllStreakBindingsForAdmin,
  maskStreakProxyUrl,
  saveStreakSettingsToDb,
  syncStreakSettingsToWorker
} from '@server/streakService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method === 'GET') {
    const settings = getStreakSettings();
    const bindings = listAllStreakBindingsForAdmin();

    const [overviewRes, ipRes] = await Promise.all([
      callStreakWorker('/api/admin/overview', { timeoutMs: 6000 }),
      callStreakWorker('/api/ip-info', { timeoutMs: 6000 })
    ]);

    const workerOnline = overviewRes.ok;
    const workerAccountMap = new Map<string, any>();
    if (workerOnline && Array.isArray(overviewRes.data?.accounts)) {
      for (const acc of overviewRes.data.accounts) {
        if (acc?.id) workerAccountMap.set(String(acc.id), acc);
      }
    }

    // 仅向管理员展示脱敏运行指标，绝不暴露任何用户的抖音好友名称或消息内容
    const mergedBindings = bindings.map((b) => {
      const wAcc = workerAccountMap.get(b.streak_account_id);
      return {
        uid: b.uid,
        account: b.account,
        nickname: b.nickname,
        avatarUrl: b.avatar_url,
        phoneMasked: b.phone_masked,
        status: b.status,
        sessionStatus: wAcc?.session_status || b.session_status,
        hasCredentials: Boolean(wAcc?.state_file_exists),
        autoRunEnabled: wAcc ? Boolean(wAcc.auto_run_enabled) : true,
        scheduleTime: wAcc?.schedule_time || '--',
        nextRun: wAcc?.next_run || null,
        selectedCount:
          typeof wAcc?.selected_count === 'number' ? wAcc.selected_count : b.selected_count,
        totalContacts: typeof wAcc?.total_contacts === 'number' ? wAcc.total_contacts : 0,
        running: Boolean(wAcc?.running),
        lastRunAt: b.last_run_at,
        lastRunOk: b.last_run_ok,
        lastRunFailed: b.last_run_failed,
        lastError: b.last_error,
        createdAt: b.created_at,
        updatedAt: b.updated_at
      };
    });

    return res.status(200).json({
      success: true,
      workerOnline,
      workerError: workerOnline ? null : overviewRes.error || '引擎离线',
      settings: {
        ...settings,
        proxyUrl: maskStreakProxyUrl(settings.proxyUrl)
      },
      engine: overviewRes.ok ? overviewRes.data?.engine || null : null,
      ipInfo: ipRes.ok ? ipRes.data : null,
      bindings: mergedBindings,
      logsTail: overviewRes.ok ? overviewRes.data?.logs_tail || [] : []
    });
  }

  if (req.method === 'PUT' || req.method === 'POST') {
    const { enabled, requirePhone, maxUsers, maxFriendsPerUser, proxyUrl } = req.body || {};
    try {
      const updated = await saveStreakSettingsToDb({
        enabled: enabled !== undefined ? Boolean(enabled) : undefined,
        requirePhone: requirePhone !== undefined ? Boolean(requirePhone) : undefined,
        maxUsers: maxUsers !== undefined ? Number(maxUsers) : undefined,
        maxFriendsPerUser: maxFriendsPerUser !== undefined ? Number(maxFriendsPerUser) : undefined,
        proxyUrl: proxyUrl !== undefined ? String(proxyUrl) : undefined
      });
      const synced = await syncStreakSettingsToWorker(updated);
      return res.status(200).json({
        success: true,
        settings: {
          ...updated,
          proxyUrl: maskStreakProxyUrl(updated.proxyUrl)
        },
        syncedToWorker: synced,
        message: synced
          ? '自动续火花全局策略已保存并即时同步至引擎'
          : '配置已保存到数据库（引擎当前离线，启动后自动同步）'
      });
    } catch (err: any) {
      return res.status(400).json({
        success: false,
        error: err?.message || '配置参数无效'
      });
    }
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
