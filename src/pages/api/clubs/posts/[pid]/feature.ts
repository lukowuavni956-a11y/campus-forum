// src/pages/api/clubs/posts/[pid]/feature.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { toggleFeatureClubPost } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  try {
    const post = toggleFeatureClubPost({
      postId: Number(req.query.pid),
      actorUid: viewer.user.uid,
      isSysAdmin: viewer.isSysAdmin,
      isFeatured: typeof req.body?.isFeatured === 'boolean' ? req.body.isFeatured : undefined
    });
    res.status(200).json({ success: true, post });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
