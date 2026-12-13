// src/pages/api/admin/streak/action.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin } from '@server/adminAuth';
import {
  callStreakWorker,
  deleteStreakBinding,
  getStreakBinding,
  recordStreakLog,
  updateStreakBindingMeta
} from '@server/streakService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  const uid = String(req.body?.uid || '').trim();
  const action = String(req.body?.action || '').trim();

  if (!uid || !['disable', 'enable', 'unbind'].includes(action)) {
    return res.status(400).json({ success: false, error: '缺少有效参数（uid / action）' });
  }

  const binding = getStreakBinding(uid);
  if (!binding) {
    return res.status(404).json({ success: false, error: '该用户未开通自动续火花' });
  }

  const aid = encodeURIComponent(binding.streak_account_id);

  if (action === 'disable') {
    updateStreakBindingMeta(uid, { status: 'disabled_by_admin' });
    await callStreakWorker(`/api/accounts/${aid}`, {
      method: 'PUT',
      body: { enabled: false },
      timeoutMs: 8000
    });
    recordStreakLog({
      uid,
      eventType: 'admin_disable',
      triggerType: 'admin',
      detail: '管理员已停用该账号的自动续火花定时任务'
    });
    return res.status(200).json({ success: true, message: '已停用该用户的自动续火花任务' });
  }

  if (action === 'enable') {
    updateStreakBindingMeta(uid, { status: 'active' });
    await callStreakWorker(`/api/accounts/${aid}`, {
      method: 'PUT',
      body: { enabled: true },
      timeoutMs: 8000
    });
    return res.status(200).json({ success: true, message: '已恢复该用户的自动续火花权限' });
  }

  // unbind：强制销毁凭证并释放名额
  await callStreakWorker(`/api/reset-running?account_id=${aid}`, { method: 'POST', timeoutMs: 6000 });
  await callStreakWorker(`/api/accounts/${aid}`, { method: 'DELETE', timeoutMs: 10_000 });
  deleteStreakBinding(uid);
  recordStreakLog({
    uid,
    eventType: 'unbind',
    triggerType: 'admin',
    detail: '管理员强制解绑并销毁加密凭证，释放席位'
  });

  return res.status(200).json({
    success: true,
    message: '已强制解绑并彻底销毁该用户的抖音凭证，席位已释放'
  });
}
