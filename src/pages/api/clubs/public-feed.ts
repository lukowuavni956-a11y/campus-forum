// src/pages/api/clubs/public-feed.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getOptionalClubViewer, handleClubApiError } from '@server/clubsAuth';
import { listPublicSquareFeed } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  try {
    const viewer = getOptionalClubViewer(req, res);
    const rawFilter = String(req.query.filter || 'all');
    const filter =
      rawFilter === 'following' || rawFilter === 'featured' ? rawFilter : 'all';

    const data = listPublicSquareFeed({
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
}
