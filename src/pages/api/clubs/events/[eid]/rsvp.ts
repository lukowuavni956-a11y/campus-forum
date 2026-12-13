// src/pages/api/clubs/events/[eid]/rsvp.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { listClubEventRsvps, rsvpClubEvent } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  const eventId = Number(req.query.eid);

  if (req.method === 'GET') {
    const viewer = requireClubViewer(req, res);
    if (!viewer) return;
    try {
      const rsvps = listClubEventRsvps({
        eventId,
        actorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin
      });
      res.status(200).json({ success: true, rsvps });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  if (req.method === 'POST') {
    const hasNote = Boolean(String(req.body?.note || '').trim());
    const viewer = requireClubViewer(req, res, { checkMuted: hasNote });
    if (!viewer) return;
    try {
      const rawAction = String(req.body?.action || 'JOIN').toUpperCase();
      const action = rawAction === 'CANCEL' ? 'CANCEL' : 'JOIN';
      const event = rsvpClubEvent({
        eventId,
        userId: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin,
        action,
        note: req.body?.note ?? null
      });
      res.status(200).json({ success: true, event });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
