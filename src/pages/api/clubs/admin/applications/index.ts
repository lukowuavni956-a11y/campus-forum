// src/pages/api/clubs/admin/applications/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubSystemAdmin, handleClubApiError } from '@server/clubsAuth';
import { listAdminClubApplications, listAdminAllClubs } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const admin = requireClubSystemAdmin(req, res);
  if (!admin) return;

  try {
    const rawStatus = String(req.query.status || 'ALL').toUpperCase();
    const status =
      rawStatus === 'PENDING' || rawStatus === 'APPROVED' || rawStatus === 'REJECTED'
        ? rawStatus
        : 'ALL';
    const applications = listAdminClubApplications({ status });
    const includeClubs = req.query.includeClubs === '1' || req.query.includeClubs === 'true';

    res.status(200).json({
      success: true,
      applications,
      ...(includeClubs ? { clubs: listAdminAllClubs() } : {})
    });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
