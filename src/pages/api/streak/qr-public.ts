// src/pages/api/streak/qr-public.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { enforceAntiScraper } from '@server/rateLimit';
import { callStreakWorker } from '@server/streakService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!enforceAntiScraper(req, res, { category: 'feed', maxPerMinute: 90 })) {
    return;
  }

  const rawToken = Array.isArray(req.query.token) ? req.query.token[0] : req.query.token;
  const token = String(rawToken || '').trim();
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) {
    return res.status(404).json({
      success: false,
      expired: true,
      error: '该临时扫码链接无效或已失效'
    });
  }

  const workerRes = await callStreakWorker(`/api/public/qr/${encodeURIComponent(token)}`, {
    timeoutMs: 6000
  });

  if (!workerRes.ok || !workerRes.data) {
    const isGone = workerRes.status === 404 || workerRes.status === 410;
    return res.status(isGone ? 404 : workerRes.status || 503).json({
      success: false,
      expired: isGone,
      error: isGone
        ? '该临时扫码链接已过期或已被撤销，请回到原页面重新生成'
        : workerRes.error || '暂时无法获取二维码，请稍后刷新'
    });
  }

  return res.status(200).json({
    success: true,
    status: workerRes.data.status || 'starting',
    stage: workerRes.data.stage || 'starting',
    qrcode: workerRes.data.qrcode || '',
    message: workerRes.data.message || '',
    expiresIn: Number(workerRes.data.expires_in) || 0
  });
}
