// src/pages/api/users/ai-quota.ts
// GET：查询当前登录用户的手机号绑定状态与本周 AI 美元额度明细
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { getUserAiQuotaSummary } from '@server/aiQuota';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;

    const summary = getUserAiQuotaSummary(auth.user);
    return res.status(200).json({
      success: true,
      quota: summary
    });
  } catch (err) {
    console.error('[api/users/ai-quota] error:', err);
    return res.status(500).json({ success: false, error: '服务器内部错误' });
  }
}
