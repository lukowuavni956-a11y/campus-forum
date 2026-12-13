// src/pages/api/announcements/[id]/popup.ts
// POST { popup: boolean }：设为 / 取消弹窗公告（仅管理员；同一时间只有一个弹窗）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { requireAdmin } from '@server/adminAuth';
import { enforceAntiScraper } from '@server/rateLimit';
import { getAnnouncementRow, setAnnouncementPopup } from '@server/announcementStore';
import { parseIdParam } from '@server/announcementAuth';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }
  if (!enforceAntiScraper(req, res, { category: 'write' })) return;
  const auth = requireAdmin(req, res);
  if (!auth) return;

  const id = parseIdParam(req.query.id);
  if (!id) return res.status(400).json({ success: false, error: '公告 ID 不合法', code: 'VALIDATION_FAILED' });
  if (typeof req.body?.popup !== 'boolean') {
    return res.status(400).json({ success: false, error: '缺少 popup 参数', code: 'VALIDATION_FAILED' });
  }
  const popup: boolean = req.body.popup;

  try {
    const db = getDb();
    if (!getAnnouncementRow(db, id)) {
      return res.status(404).json({ success: false, error: '公告不存在或已删除', code: 'NOT_FOUND' });
    }
    db.transaction(() => setAnnouncementPopup(db, id, popup))();
    return res.status(200).json({
      success: true,
      isPopup: popup,
      message: popup ? '已设为弹窗公告，其他公告的弹窗已自动取消' : '已取消弹窗'
    });
  } catch (error) {
    console.error('Announcement popup error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
