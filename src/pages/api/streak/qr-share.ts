// src/pages/api/streak/qr-share.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { enforceAntiScraper } from '@server/rateLimit';
import { callStreakWorker, checkUserStreakAccess } from '@server/streakService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method !== 'POST' && req.method !== 'DELETE') {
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

  const aid = encodeURIComponent(gate.binding!.streak_account_id);

  if (req.method === 'DELETE') {
    const revokeRes = await callStreakWorker(`/api/login/share?account_id=${aid}`, {
      method: 'DELETE',
      timeoutMs: 6000
    });
    if (!revokeRes.ok) {
      return res.status(revokeRes.status || 503).json({
        success: false,
        error: revokeRes.error || '撤销免登录扫码页链接失败，请重试'
      });
    }
    return res.status(200).json({
      success: true,
      revoked: Number(revokeRes.data?.revoked) || 0,
      message: '已立即撤销一次性免登录扫码页链接'
    });
  }

  const workerRes = await callStreakWorker(`/api/login/share?account_id=${aid}`, {
    method: 'POST',
    timeoutMs: 8000
  });

  if (!workerRes.ok || !workerRes.data?.token) {
    return res.status(workerRes.status || 400).json({
      success: false,
      error: workerRes.error || '当前没有进行中的扫码会话，请先生成二维码'
    });
  }

  const token = String(workerRes.data.token);
  return res.status(200).json({
    success: true,
    token,
    path: `/streak-qr/${token}`,
    expiresIn: Number(workerRes.data.expires_in) || 180,
    expiresAt: Number(workerRes.data.expires_at) || Date.now() + 180_000
  });
}
