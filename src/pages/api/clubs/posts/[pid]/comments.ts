// src/pages/api/clubs/posts/[pid]/comments.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getOptionalClubViewer, requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { listClubPostComments, createClubPostComment } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  const postId = Number(req.query.pid);

  if (req.method === 'GET') {
    try {
      const viewer = getOptionalClubViewer(req, res);
      const comments = listClubPostComments({
        postId,
        viewerUid: viewer?.user.uid ?? null,
        isSysAdmin: viewer?.isSysAdmin ?? false
      });
      res.status(200).json({ success: true, comments });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  if (req.method === 'POST') {
    const viewer = requireClubViewer(req, res, { checkMuted: true });
    if (!viewer) return;
    try {
      const comment = createClubPostComment({
        postId,
        authorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin,
        content: String(req.body?.content || '')
      });
      res.status(200).json({ success: true, comment });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
