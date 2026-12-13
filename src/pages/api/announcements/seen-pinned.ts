// src/pages/api/announcements/seen-pinned.ts
// POST：记录当前用户已在首页看过某条置顶公告（下次刷新首页后该置顶公告不再重复展示）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { getAuthenticatedUser } from '@server/auth';
import { markPinnedAnnouncementsSeen, PIN_KEY_REGEX } from '@server/announcementStore';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }
  res.setHeader('Cache-Control', 'no-store');

  try {
    const session = getAuthenticatedUser(req, { skipActivityTouch: true, res });
    if (!session?.uid) {
      return res.status(200).json({ success: true, loggedIn: false });
    }
    const rawKeys = Array.isArray(req.body?.pinKeys) ? req.body.pinKeys : [];
    const validKeys = rawKeys
      .filter((k: unknown): k is string => typeof k === 'string' && PIN_KEY_REGEX.test(k))
      .slice(0, 10);
    if (validKeys.length > 0) {
      markPinnedAnnouncementsSeen(getDb(), session.uid, validKeys);
    }
    return res.status(200).json({ success: true, loggedIn: true });
  } catch (error) {
    console.error('Mark pinned announcement seen error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
