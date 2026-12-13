// src/pages/api/clubs/[clubKey]/announcements.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { listClubAnnouncements, createClubAnnouncement } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  const clubKey = String(req.query.clubKey || '');

  if (req.method === 'GET') {
    const viewer = requireClubViewer(req, res);
    if (!viewer) return;
    try {
      const announcements = listClubAnnouncements({
        clubKey,
        viewerUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin
      });
      res.status(200).json({ success: true, announcements });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  if (req.method === 'POST') {
    const viewer = requireClubViewer(req, res, { checkMuted: true });
    if (!viewer) return;
    try {
      const b = req.body || {};
      const announcement = createClubAnnouncement({
        clubKey,
        actorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin,
        title: b.title,
        content: b.content,
        eventTime: b.eventTime ?? null,
        eventLocation: b.eventLocation ?? null,
        isPopup: Boolean(b.isPopup),
        isPinned: b.isPinned !== undefined ? Boolean(b.isPinned) : true
      });
      res.status(200).json({ success: true, announcement });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
