// src/pages/api/clubs/posts/[pid]/like.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { toggleLikeClubPost } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  try {
    const result = toggleLikeClubPost({
      postId: Number(req.query.pid),
      userId: viewer.user.uid,
      isSysAdmin: viewer.isSysAdmin
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
