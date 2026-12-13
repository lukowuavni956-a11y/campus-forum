// src/pages/api/clubs/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getOptionalClubViewer, handleClubApiError } from '@server/clubsAuth';
import { listClubsDirectory } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  try {
    const viewer = getOptionalClubViewer(req, res);
    const sortRaw = String(req.query.sort || 'hot');
    const sort = sortRaw === 'latest' || sortRaw === 'members' ? sortRaw : 'hot';
    const data = listClubsDirectory({
      viewerUid: viewer?.user.uid ?? null,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      campusDivision:
        typeof req.query.campusDivision === 'string' ? req.query.campusDivision : undefined,
      category: typeof req.query.category === 'string' ? req.query.category : undefined,
      recruitingOnly: req.query.recruitingOnly === '1' || req.query.recruitingOnly === 'true',
      sort
    });

    res.status(200).json({
      success: true,
      clubs: data.clubs,
      myJoinedClubs: data.myJoinedClubs,
      customCategories: data.customCategories,
      viewerIsSysAdmin: Boolean(viewer?.isSysAdmin)
    });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
