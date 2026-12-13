// src/pages/api/clubs/applications/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { submitClubApplication, listMyClubApplications } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method === 'GET') {
    const viewer = requireClubViewer(req, res);
    if (!viewer) return;
    try {
      const applications = listMyClubApplications(viewer.user.uid);
      res.status(200).json({ success: true, applications });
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
      const application = submitClubApplication({
        applicantUid: viewer.user.uid,
        targetClubId: b.targetClubId ?? null,
        clubName: b.clubName,
        nameEn: b.nameEn ?? null,
        campusDivision: b.campusDivision,
        category: b.category,
        avatarUrl: b.avatarUrl ?? null,
        bio: b.bio ?? '',
        scheduleInfo: b.scheduleInfo ?? null,
        locationInfo: b.locationInfo ?? null,
        contactNote: b.contactNote,
        proofImages: Array.isArray(b.proofImages) ? b.proofImages : []
      });
      res.status(200).json({ success: true, application });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
