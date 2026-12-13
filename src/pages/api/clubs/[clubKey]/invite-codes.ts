// src/pages/api/clubs/[clubKey]/invite-codes.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { getActiveInviteCode, createOrResetInviteCode } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  const clubKey = String(req.query.clubKey || '');
  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  if (req.method === 'GET') {
    try {
      const inviteCode = getActiveInviteCode({
        clubKey,
        actorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin
      });
      res.status(200).json({ success: true, inviteCode });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  if (req.method === 'POST') {
    try {
      const b = req.body || {};
      const inviteCode = createOrResetInviteCode({
        clubKey,
        actorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin,
        maxUses: b.maxUses ?? null,
        expiresAt: b.expiresAt ?? null,
        revokeOnly: Boolean(b.revokeOnly)
      });
      res.status(200).json({ success: true, inviteCode });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
