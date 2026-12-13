// src/pages/api/clubs/events/[eid]/checkin.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { checkinClubEventRsvp } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  try {
    const rsvp = checkinClubEventRsvp({
      eventId: Number(req.query.eid),
      actorUid: viewer.user.uid,
      targetUid: String(req.body?.targetUid || req.body?.userId || ''),
      isSysAdmin: viewer.isSysAdmin,
      undo: Boolean(req.body?.undo || req.body?.checkedIn === false)
    });
    res.status(200).json({ success: true, rsvp });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
