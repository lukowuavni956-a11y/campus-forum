// src/pages/api/clubs/admin/[id]/governance.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubSystemAdmin, handleClubApiError } from '@server/clubsAuth';
import { adminUpdateClubGovernance } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'PUT' && req.method !== 'PATCH' && req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const admin = requireClubSystemAdmin(req, res);
  if (!admin) return;

  try {
    const b = req.body || {};
    const club = adminUpdateClubGovernance({
      clubId: Number(req.query.id),
      adminUid: admin.user.uid,
      patch: {
        customBadgeUrl: b.customBadgeUrl,
        badgeColor: b.badgeColor,
        status: b.status,
        ownerUserId: b.ownerUserId
      }
    });
    res.status(200).json({ success: true, club });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
