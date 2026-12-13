// src/pages/api/streak/unbind.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { enforceAntiScraper } from '@server/rateLimit';
import {
  callStreakWorker,
  deleteStreakBinding,
  getStreakBinding,
  recordStreakLog
} from '@server/streakService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!enforceAntiScraper(req, res, { category: 'write', maxPerMinute: 10 })) {
    return;
  }

  const auth = authenticateActiveUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const binding = getStreakBinding(user.uid);
  if (!binding) {
    return res.status(200).json({ success: true, message: '当前尚未开通自动续火花服务' });
  }

  const aid = encodeURIComponent(binding.streak_account_id);
  const workerRes = await callStreakWorker(`/api/accounts/${aid}`, {
    method: 'DELETE',
    timeoutMs: 12_000
  });

  // 若任务正在运行导致 409，先重置再重试删除，确保用户随时可彻底销毁凭证
  if (!workerRes.ok && workerRes.status === 409) {
    await callStreakWorker(`/api/reset-running?account_id=${aid}`, {
      method: 'POST',
      timeoutMs: 6000
    });
    await callStreakWorker(`/api/accounts/${aid}`, {
      method: 'DELETE',
      timeoutMs: 12_000
    });
  }

  deleteStreakBinding(user.uid);
  recordStreakLog({
    uid: user.uid,
    eventType: 'unbind',
    triggerType: 'manual',
    detail: '用户主动解绑并彻底销毁加密登录凭证与好友台账'
  });

  return res.status(200).json({
    success: true,
    message: '已成功解绑并彻底清除您的抖音登录凭证与好友数据'
  });
}
