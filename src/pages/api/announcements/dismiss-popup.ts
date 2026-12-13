// src/pages/api/announcements/dismiss-popup.ts
// POST { popupKey }：当前用户点「我知道了」，此弹窗不再弹出（重新设为弹窗后 popupKey 变化，会再次弹出）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { getAuthenticatedUser } from '@server/auth';
import { dismissPopup } from '@server/announcementStore';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }
  const popupKey = typeof req.body?.popupKey === 'string' ? req.body.popupKey : '';
  if (!/^\d{1,12}:\d{1,15}$/.test(popupKey)) {
    return res.status(400).json({ success: false, error: '参数不合法', code: 'VALIDATION_FAILED' });
  }
  try {
    const session = getAuthenticatedUser(req, { res });
    if (!session?.uid) {
      return res.status(401).json({ success: false, error: '未登录', code: 'UNAUTHORIZED' });
    }
    dismissPopup(getDb(), session.uid, popupKey);
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Announcement dismiss error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
