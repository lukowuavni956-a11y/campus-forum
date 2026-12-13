// src/pages/api/clubs/[clubKey]/dashboard.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { getClubManagementDashboard } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  try {
    const dashboard = getClubManagementDashboard({
      clubKey: String(req.query.clubKey || ''),
      actorUid: viewer.user.uid,
      isSysAdmin: viewer.isSysAdmin
    });
    res.status(200).json({ success: true, dashboard });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
