// src/pages/api/clubs/[clubKey]/follow.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { toggleFollowClub } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  try {
    const rawFollow = req.body?.follow;
    const result = toggleFollowClub({
      clubKey: String(req.query.clubKey || ''),
      userId: viewer.user.uid,
      follow: typeof rawFollow === 'boolean' ? rawFollow : undefined
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
