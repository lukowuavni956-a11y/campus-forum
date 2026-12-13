// src/pages/api/streak/run.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { enforceAntiScraper } from '@server/rateLimit';
import { callStreakWorker, checkUserStreakAccess } from '@server/streakService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!enforceAntiScraper(req, res, { category: 'write', maxPerMinute: 6 })) {
    return;
  }

  const auth = authenticateActiveUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const gate = checkUserStreakAccess(user, { requireExistingBinding: true });
  if (!gate.ok) {
    return res.status(gate.status).json({
      success: false,
      code: gate.code,
      error: gate.error
    });
  }

  const aid = encodeURIComponent(gate.binding!.streak_account_id);
  const action = String(req.body?.action || 'run').trim();

  if (action === 'reset') {
    const workerRes = await callStreakWorker(`/api/reset-running?account_id=${aid}`, {
      method: 'POST',
      timeoutMs: 8000
    });
    if (!workerRes.ok) {
      return res.status(workerRes.status || 503).json({
        success: false,
        error: workerRes.error || '重置运行状态失败'
      });
    }
    return res.status(200).json({ success: true, message: '已重置运行状态' });
  }

  const dry = Boolean(req.body?.dry);
  const workerRes = await callStreakWorker(`/api/run?account_id=${aid}`, {
    method: 'POST',
    body: { dry, dry_run: dry },
    timeoutMs: 12_000
  });

  if (!workerRes.ok) {
    return res.status(workerRes.status || 503).json({
      success: false,
      error: workerRes.error || '触发执行失败'
    });
  }

  return res.status(200).json({
    success: true,
    message: dry
      ? '已启动一次演练测试（不会真实发出消息），请稍后刷新查看结果'
      : '已立即开始为选中的好友续火花，请稍候查看执行日志'
  });
}
