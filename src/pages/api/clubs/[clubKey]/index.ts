// src/pages/api/clubs/[clubKey]/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getOptionalClubViewer, requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { getClubDetail, updateClubInfo } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  const clubKey = String(req.query.clubKey || '');

  if (req.method === 'GET') {
    try {
      const viewer = getOptionalClubViewer(req, res);
      const club = getClubDetail({
        clubKey,
        viewerUid: viewer?.user.uid ?? null,
        isSysAdmin: viewer?.isSysAdmin ?? false
      });
      res.status(200).json({ success: true, club });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  if (req.method === 'PUT' || req.method === 'PATCH') {
    const viewer = requireClubViewer(req, res, { checkMuted: true });
    if (!viewer) return;
    try {
      const club = updateClubInfo({
        clubKey,
        actorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin,
        patch: req.body || {}
      });
      res.status(200).json({ success: true, club });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
