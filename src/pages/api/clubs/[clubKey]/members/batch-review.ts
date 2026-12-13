// src/pages/api/clubs/[clubKey]/members/batch-review.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { batchReviewJoinApplicants } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  try {
    const b = req.body || {};
    const result = batchReviewJoinApplicants({
      clubKey: String(req.query.clubKey || ''),
      actorUid: viewer.user.uid,
      isSysAdmin: viewer.isSysAdmin,
      targetUids: Array.isArray(b.targetUids)
        ? b.targetUids
        : Array.isArray(b.userIds)
        ? b.userIds
        : [],
      decision: b.decision
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
