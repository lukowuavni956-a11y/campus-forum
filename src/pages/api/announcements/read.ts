// src/pages/api/announcements/read.ts
// POST：把当前用户的公告标记为全部已读（打开公告页时调用，侧边栏红点消失，同时将当前置顶公告记为已看）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { getAuthenticatedUser } from '@server/auth';
import {
  listPinnedAnnouncements,
  markAnnouncementsRead,
  markPinnedAnnouncementsSeen
} from '@server/announcementStore';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }
  try {
    const session = getAuthenticatedUser(req, { res });
    if (!session?.uid) {
      return res.status(401).json({ success: false, error: '未登录', code: 'UNAUTHORIZED' });
    }
    const db = getDb();
    markAnnouncementsRead(db, session.uid);
    const activePinKeys = listPinnedAnnouncements(db, 10)
      .map((a) => a.pinKey)
      .filter((k): k is string => Boolean(k));
    if (activePinKeys.length > 0) {
      markPinnedAnnouncementsSeen(db, session.uid, activePinKeys);
    }
    return res.status(200).json({ success: true, unreadCount: 0 });
  } catch (error) {
    console.error('Announcement read error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
