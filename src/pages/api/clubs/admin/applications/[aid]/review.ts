// src/pages/api/clubs/admin/applications/[aid]/review.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubSystemAdmin, handleClubApiError } from '@server/clubsAuth';
import { reviewClubApplication } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const admin = requireClubSystemAdmin(req, res);
  if (!admin) return;

  try {
    const result = reviewClubApplication({
      applicationId: Number(req.query.aid),
      reviewerUid: admin.user.uid,
      decision: req.body?.decision,
      remark: req.body?.remark,
      slugOverride: req.body?.slugOverride
    });
    res.status(200).json({
      success: true,
      application: result.application,
      club: result.club
    });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
