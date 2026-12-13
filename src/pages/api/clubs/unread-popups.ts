// src/pages/api/clubs/unread-popups.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getOptionalClubViewer, handleClubApiError } from '@server/clubsAuth';
import { listUnreadPopupAnnouncements } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  try {
    const viewer = getOptionalClubViewer(req, res);
    if (!viewer) {
      res.status(200).json({ success: true, items: [] });
      return;
    }
    const rawClubFilter = String(req.query.clubKey ?? req.query.clubId ?? '').trim();
    const items = listUnreadPopupAnnouncements({
      userId: viewer.user.uid,
      clubKey: rawClubFilter || undefined
    });
    res.status(200).json({ success: true, items });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
