// src/pages/api/announcements/status.ts
// GET：当前用户的公告未读数与待显示的弹窗公告
// 未登录访客：未读数为 0，始终返回当前弹窗（是否已关闭由前端 localStorage 判断）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { getAuthenticatedUser } from '@server/auth';
import {
  countUnreadAnnouncements,
  getActivePopup,
  getUserAnnouncementState
} from '@server/announcementStore';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }
  res.setHeader('Cache-Control', 'no-store');

  try {
    // 后台轮询接口：不刷新在线心跳
    const session = getAuthenticatedUser(req, { skipActivityTouch: true, res });
    const db = getDb();
    const popup = getActivePopup(db);

    if (!session?.uid) {
      return res.status(200).json({ success: true, loggedIn: false, unreadCount: 0, popup });
    }

    const state = getUserAnnouncementState(db, session.uid);
    const unreadCount = countUnreadAnnouncements(db, state.lastReadAt);
    const showPopup = popup && popup.popupKey && popup.popupKey !== state.dismissedPopupKey ? popup : null;

    return res.status(200).json({ success: true, loggedIn: true, unreadCount, popup: showPopup });
  } catch (error) {
    console.error('Announcement status error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
