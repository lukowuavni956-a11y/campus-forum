// src/pages/api/clubs/announcements/[aid]/receipts.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { getClubAnnouncementReceipts } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  try {
    const receipts = getClubAnnouncementReceipts({
      announcementId: Number(req.query.aid),
      actorUid: viewer.user.uid,
      isSysAdmin: viewer.isSysAdmin
    });
    res.status(200).json({ success: true, receipts });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
