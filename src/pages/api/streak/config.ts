// src/pages/api/streak/config.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { enforceAntiScraper } from '@server/rateLimit';
import { callStreakWorker, checkUserStreakAccess } from '@server/streakService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST' && req.method !== 'PUT') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!enforceAntiScraper(req, res, { category: 'write', maxPerMinute: 20 })) {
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

  const { scheduleTime, jitterMinutes, messages, autoRunEnabled } = req.body || {};

  const payload: Record<string, unknown> = {};
  if (typeof scheduleTime === 'string') {
    const trimmed = scheduleTime.trim();
    const match = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!match) {
      return res.status(400).json({ success: false, error: '发送时间格式需为 HH:MM（如 21:00）' });
    }
    const hh = Number(match[1]);
    const mm = Number(match[2]);
    if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
      return res.status(400).json({ success: false, error: '发送时间需在 00:00 ~ 23:59 之间' });
    }
    payload.schedule_time = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }
  if (jitterMinutes !== undefined) {
    const j = Math.floor(Number(jitterMinutes));
    if (!Number.isFinite(j) || j < 0 || j > 60) {
      return res.status(400).json({ success: false, error: '随机错峰窗口需在 0 ~ 60 分钟之间' });
    }
    payload.jitter_minutes = j;
  }
  if (Array.isArray(messages)) {
    const cleanMsgs = messages
      .map((m: unknown) => String(m || '').trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 10);
    if (cleanMsgs.length === 0) {
      return res.status(400).json({ success: false, error: '请至少填写一条默认续火花文案' });
    }
    payload.messages = cleanMsgs;
  }
  if (typeof autoRunEnabled === 'boolean') {
    payload.auto_run_enabled = autoRunEnabled;
  }

  if (Object.keys(payload).length === 0) {
    return res.status(400).json({ success: false, error: '未提供需要保存的配置项' });
  }

  const aid = encodeURIComponent(gate.binding!.streak_account_id);
  const workerRes = await callStreakWorker(`/api/config?account_id=${aid}`, {
    method: 'PUT',
    body: { config: payload },
    timeoutMs: 10_000
  });

  if (!workerRes.ok) {
    return res.status(workerRes.status || 503).json({
      success: false,
      error: workerRes.error || '保存定时配置失败'
    });
  }

  return res.status(200).json({
    success: true,
    config: workerRes.data?.config || null,
    nextRun: workerRes.data?.next_run ?? null,
    message: '自动续火花配置已保存并立即生效'
  });
}
