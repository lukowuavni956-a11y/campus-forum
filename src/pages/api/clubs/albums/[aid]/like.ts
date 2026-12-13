// src/pages/api/clubs/albums/[aid]/like.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { toggleLikeClubAlbum } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  try {
    const result = toggleLikeClubAlbum({
      albumId: Number(req.query.aid),
      userId: viewer.user.uid
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
