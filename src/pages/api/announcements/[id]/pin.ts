// src/pages/api/announcements/[id]/pin.ts
// POST { pinned: boolean }：置顶 / 取消置顶公告（仅管理员）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { requireAdmin } from '@server/adminAuth';
import { enforceAntiScraper } from '@server/rateLimit';
import { getAnnouncementRow, setAnnouncementPinned } from '@server/announcementStore';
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
  if (typeof req.body?.pinned !== 'boolean') {
    return res.status(400).json({ success: false, error: '缺少 pinned 参数', code: 'VALIDATION_FAILED' });
  }
  const pinned: boolean = req.body.pinned;

  try {
    const db = getDb();
    if (!getAnnouncementRow(db, id)) {
      return res.status(404).json({ success: false, error: '公告不存在或已删除', code: 'NOT_FOUND' });
    }
    setAnnouncementPinned(db, id, pinned);
    return res.status(200).json({ success: true, isPinned: pinned, message: pinned ? '公告已置顶' : '已取消置顶' });
  } catch (error) {
    console.error('Announcement pin error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
