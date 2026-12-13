// src/pages/api/clubs/[clubKey]/apply.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { applyToJoinClub } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const viewer = requireClubViewer(req, res, { checkMuted: true });
  if (!viewer) return;

  try {
    const b = req.body || {};
    const result = applyToJoinClub({
      clubKey: String(req.query.clubKey || ''),
      userId: viewer.user.uid,
      realNameNote: String(b.realNameNote || ''),
      applyReason: b.applyReason ?? ''
    });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
