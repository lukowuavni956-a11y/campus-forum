// src/pages/api/announcements/[id]/index.ts
// PATCH：编辑公告  DELETE：删除公告（管理员可操作全部；子管理员只能操作自己发布的）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { requireAdminOrSubAdmin } from '@server/adminAuth';
import { enforceAntiScraper } from '@server/rateLimit';
import {
  applyPopupAfterEdit,
  deleteAnnouncement,
  getAnnouncementRow,
  toAnnouncementDTO,
  updateAnnouncement,
  validateAnnouncementInput
} from '@server/announcementStore';
import { auditSubAdminAction, canEditAnnouncement, parseIdParam } from '@server/announcementAuth';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'PATCH' && req.method !== 'DELETE') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }
  if (!enforceAntiScraper(req, res, { category: 'write' })) return;
  const auth = requireAdminOrSubAdmin(req, res);
  if (!auth) return;

  const id = parseIdParam(req.query.id);
  if (!id) return res.status(400).json({ success: false, error: '公告 ID 不合法', code: 'VALIDATION_FAILED' });

  try {
    const db = getDb();
    const row = getAnnouncementRow(db, id);
    if (!row) return res.status(404).json({ success: false, error: '公告不存在或已删除', code: 'NOT_FOUND' });

    if (!canEditAnnouncement(auth, row.author_uid)) {
      return res.status(403).json({ success: false, error: '子管理员只能编辑或删除自己发布的公告', code: 'FORBIDDEN' });
    }

    if (req.method === 'DELETE') {
      deleteAnnouncement(db, id);
      auditSubAdminAction(auth, 'ANNOUNCEMENT_DELETE', '删除公告', { snippet: row.title, detail: `公告 #${id}` });
      return res.status(200).json({ success: true, message: '公告已删除' });
    }

    const v = validateAnnouncementInput(req.body || {});
    if (!v.ok) return res.status(400).json({ success: false, error: v.error, code: 'VALIDATION_FAILED' });
    const popupAction = db.transaction(() => {
      updateAnnouncement(db, id, { title: v.title, content: v.content, images: v.images });
      // 正在弹窗的公告：管理员编辑后重新弹给所有人；子管理员编辑则取消弹窗
      return applyPopupAfterEdit(db, id, auth.isFullAdmin);
    })();
    auditSubAdminAction(auth, 'ANNOUNCEMENT_EDIT', '编辑公告', {
      snippet: v.title,
      detail: `公告 #${id}${popupAction === 'cancelled' ? '（该公告的弹窗已被自动取消）' : ''}`
    });

    const updated = getAnnouncementRow(db, id);
    const message =
      popupAction === 'repopped'
        ? '公告已更新，并会重新弹窗给所有用户'
        : popupAction === 'cancelled'
        ? '公告已更新；该公告的弹窗已取消，如需弹窗请联系管理员重新设置'
        : '公告已更新';
    return res.status(200).json({ success: true, item: updated ? toAnnouncementDTO(updated) : null, popupAction, message });
  } catch (error) {
    console.error('Announcement update error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
