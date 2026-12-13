// src/pages/api/clubs/[clubKey]/transfer-leadership.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { transferClubLeadership } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  try {
    const targetUid = String(req.body?.targetUid || req.body?.nextLeaderUid || '');
    const result = transferClubLeadership({
      clubKey: String(req.query.clubKey || ''),
      actorUid: viewer.user.uid,
      isSysAdmin: viewer.isSysAdmin,
      targetUid
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
