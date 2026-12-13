// src/pages/api/users/phone/index.ts
// GET：查询当前用户的手机号绑定状态（只返回脱敏号码）
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { isPhoneBindingConfigured } from '@server/phone';
import { getSmsProvider } from '@server/sms';
import { toPhoneBindingInfo } from '@server/phoneBinding';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }
  res.setHeader('Cache-Control', 'no-store');

  try {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;

    return res.status(200).json({
      success: true,
      enabled: isPhoneBindingConfigured() && Boolean(getSmsProvider()),
      ...toPhoneBindingInfo(auth.user)
    });
  } catch (error) {
    console.error('Phone status error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
