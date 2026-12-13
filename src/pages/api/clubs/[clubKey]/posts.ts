// src/pages/api/clubs/[clubKey]/posts.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getOptionalClubViewer, requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { listClubPosts, createClubPost } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  const clubKey = String(req.query.clubKey || '');

  if (req.method === 'GET') {
    try {
      const viewer = getOptionalClubViewer(req, res);
      const rawVis = String(req.query.visibility || '').trim().toUpperCase();
      const rawFilter = String(req.query.filter || '').trim();
      const filter =
        rawVis === 'MEMBERS_ONLY'
          ? 'internal'
          : rawVis === 'PUBLIC' && !rawFilter
          ? 'public'
          : rawFilter === 'featured' || rawFilter === 'internal' || rawFilter === 'all_manage'
          ? rawFilter
          : 'public';

      const data = listClubPosts({
        clubKey,
        filter,
        viewerUid: viewer?.user.uid ?? null,
        isSysAdmin: viewer?.isSysAdmin ?? false,
        cursor: req.query.cursor ? Number(req.query.cursor) : null,
        limit: req.query.limit ? Number(req.query.limit) : 20
      });
      res.status(200).json({
        success: true,
        items: data.items,
        nextCursor: data.nextCursor
      });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  if (req.method === 'POST') {
    const viewer = requireClubViewer(req, res, { checkMuted: true });
    if (!viewer) return;
    try {
      const b = req.body || {};
      const post = createClubPost({
        clubKey,
        authorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin,
        postAsClub: Boolean(b.postAsClub),
        visibility: b.visibility,
        content: String(b.content || ''),
        mediaUrls: Array.isArray(b.mediaUrls) ? b.mediaUrls : []
      });
      res.status(200).json({ success: true, post });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
