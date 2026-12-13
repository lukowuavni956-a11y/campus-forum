// src/pages/api/clubs/admin/seed.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubSystemAdmin, handleClubApiError } from '@server/clubsAuth';
import { seedUnclaimedClub } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const admin = requireClubSystemAdmin(req, res);
  if (!admin) return;

  try {
    const b = req.body || {};
    const club = seedUnclaimedClub({
      adminUid: admin.user.uid,
      name: b.name,
      nameEn: b.nameEn ?? null,
      slug: b.slug,
      category: b.category,
      campusDivision: b.campusDivision,
      avatarUrl: b.avatarUrl ?? null,
      bannerUrl: b.bannerUrl ?? null,
      bio: b.bio ?? '',
      scheduleInfo: b.scheduleInfo ?? null,
      locationInfo: b.locationInfo ?? null,
      badgeColor: b.badgeColor,
      customBadgeUrl: b.customBadgeUrl ?? null
    });
    res.status(200).json({ success: true, club });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
