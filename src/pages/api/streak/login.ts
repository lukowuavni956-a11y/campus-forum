// src/pages/api/streak/login.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { enforceAntiScraper } from '@server/rateLimit';
import {
  callStreakWorker,
  checkUserStreakAccess,
  updateStreakBindingMeta
} from '@server/streakService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  if (
    !enforceAntiScraper(req, res, {
      category: req.method === 'GET' ? 'feed' : 'write',
      maxPerMinute: req.method === 'GET' ? 120 : 15
    })
  ) {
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

  if (req.method === 'GET') {
    const workerRes = await callStreakWorker(`/api/login/status?account_id=${aid}`, {
      timeoutMs: 8000
    });
    if (!workerRes.ok) {
      return res.status(workerRes.status || 503).json({
        success: false,
        error: workerRes.error || '查询扫码状态失败'
      });
    }
    if (workerRes.data?.status === 'success') {
      updateStreakBindingMeta(user.uid, {
        session_status: 'ok',
        expired_notified_at: null,
        last_error: ''
      });
    }
    return res.status(200).json({ success: true, ...workerRes.data });
  }

  const action = String(req.body?.action || 'start').trim();
  if (!['start', 'start_sms', 'cancel', 'check', 'sms_send', 'sms_submit'].includes(action)) {
    return res.status(400).json({ success: false, error: '不支持的操作类型' });
  }

  // 启动授权前确保引擎账号已初始化
  if (action === 'start' || action === 'start_sms') {
    await callStreakWorker('/api/accounts/ensure', {
      method: 'POST',
      body: {
        account_id: gate.binding!.streak_account_id,
        name: `${user.nickname || user.account}`.slice(0, 40)
      },
      timeoutMs: 6000
    });
  }

  const force = Boolean(req.body?.force);
  let workerPath = `/api/login/${action}?account_id=${aid}`;
  let workerBody: Record<string, unknown> | undefined;
  if (action === 'start' && force) {
    workerPath = `/api/login/start?account_id=${aid}&force=true`;
  } else if (action === 'start_sms') {
    const cleanPhone = String(req.body?.phone || '').replace(/\D+/g, '');
    if (!/^1[3-9]\d{9}$/.test(cleanPhone)) {
      return res.status(400).json({ success: false, error: '请输入有效的 11 位中国大陆手机号' });
    }
    workerPath = `/api/login/start_sms?account_id=${aid}`;
    workerBody = { phone: cleanPhone };
  } else if (action === 'sms_send') {
    workerPath = `/api/login/sms/send?account_id=${aid}`;
  } else if (action === 'sms_submit') {
    workerPath = `/api/login/sms/submit?account_id=${aid}`;
    workerBody = { code: String(req.body?.code || '').trim() };
  }

  const workerRes = await callStreakWorker(workerPath, {
    method: 'POST',
    ...(workerBody ? { body: workerBody } : {}),
    timeoutMs: action === 'check' ? 130_000 : 15_000
  });

  if (!workerRes.ok) {
    return res.status(workerRes.status || 503).json({
      success: false,
      error: workerRes.error || '操作失败，请稍后重试'
    });
  }

  if (action === 'check' && workerRes.data?.status) {
    const nextStatus = String(workerRes.data.status);
    updateStreakBindingMeta(user.uid, {
      session_status: nextStatus,
      ...(nextStatus === 'ok'
        ? { expired_notified_at: null, last_error: '' }
        : nextStatus === 'expired'
        ? {
            expired_notified_at: Date.now(),
            last_error: String(workerRes.data.reason || '登录态已失效')
          }
        : {})
    });
  }

  return res.status(200).json({ success: true, ...workerRes.data });
}
