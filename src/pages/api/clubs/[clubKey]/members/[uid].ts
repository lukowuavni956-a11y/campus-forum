// src/pages/api/clubs/[clubKey]/members/[uid].ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { updateClubMember } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'PUT' && req.method !== 'PATCH' && req.method !== 'DELETE' && req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  try {
    const b = req.body || {};
    const action = req.method === 'DELETE' ? 'REMOVE' : b.action;
    updateClubMember({
      clubKey: String(req.query.clubKey || ''),
      actorUid: viewer.user.uid,
      isSysAdmin: viewer.isSysAdmin,
      targetUid: String(req.query.uid || ''),
      action,
      memberRole: b.memberRole,
      titleLabel: b.titleLabel,
      realNameNote: b.realNameNote
    });
    res.status(200).json({ success: true });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
