// src/pages/api/announcements/index.ts
// GET：公告列表（所有人可看，置顶在前）  POST：发布公告（管理员 / 子管理员）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { requireAdminOrSubAdmin } from '@server/adminAuth';
import { enforceAntiScraper } from '@server/rateLimit';
import {
  createAnnouncement,
  getAnnouncementRow,
  listAnnouncements,
  setAnnouncementPinned,
  setAnnouncementPopup,
  toAnnouncementDTO,
  validateAnnouncementInput
} from '@server/announcementStore';
import { auditSubAdminAction } from '@server/announcementAuth';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === 'GET') {
    if (!enforceAntiScraper(req, res, { category: 'feed' })) return;
    try {
      const limit = parseInt(String(req.query.limit || '20'), 10) || 20;
      const offset = parseInt(String(req.query.offset || '0'), 10) || 0;
      const { items, total } = listAnnouncements(getDb(), { limit, offset });
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({ success: true, items, total, offset, limit });
    } catch (error) {
      console.error('Announcements list error:', error);
      return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
    }
  }

  if (req.method === 'POST') {
    if (!enforceAntiScraper(req, res, { category: 'write' })) return;
    const auth = requireAdminOrSubAdmin(req, res);
    if (!auth) return;

    try {
      const v = validateAnnouncementInput(req.body || {});
      if (!v.ok) {
        return res.status(400).json({ success: false, error: v.error, code: 'VALIDATION_FAILED' });
      }
      const wantPinned = req.body?.isPinned === true;
      const wantPopup = req.body?.isPopup === true;
      // 置顶与弹窗仅管理员可设置；子管理员只能发布
      if ((wantPinned || wantPopup) && !auth.isFullAdmin) {
        return res.status(403).json({ success: false, error: '置顶和弹窗只有管理员可以设置', code: 'FORBIDDEN' });
      }

      const db = getDb();
      const id = db.transaction(() => {
        const newId = createAnnouncement(db, {
          title: v.title,
          content: v.content,
          images: v.images,
          authorUid: auth.user.uid
        });
        if (wantPinned) setAnnouncementPinned(db, newId, true);
        if (wantPopup) setAnnouncementPopup(db, newId, true);
        return newId;
      })();

      auditSubAdminAction(auth, 'ANNOUNCEMENT_CREATE', '发布公告', {
        snippet: v.title,
        detail: `公告 #${id}`
      });

      const row = getAnnouncementRow(db, id);
      return res.status(201).json({ success: true, item: row ? toAnnouncementDTO(row) : null, message: '公告已发布' });
    } catch (error) {
      console.error('Announcement create error:', error);
      return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
    }
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
}
