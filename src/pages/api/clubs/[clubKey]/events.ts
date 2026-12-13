// src/pages/api/clubs/[clubKey]/events.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getOptionalClubViewer, requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { listClubEvents, createClubEvent, updateClubEvent } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  const clubKey = String(req.query.clubKey || '');

  if (req.method === 'GET') {
    try {
      const viewer = getOptionalClubViewer(req, res);
      const events = listClubEvents({
        clubKey,
        viewerUid: viewer?.user.uid ?? null,
        isSysAdmin: viewer?.isSysAdmin ?? false
      });
      res.status(200).json({ success: true, events });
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
      const event = createClubEvent({
        clubKey,
        actorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin,
        title: b.title,
        description: b.description ?? '',
        coverUrl: b.coverUrl ?? null,
        location: b.location,
        startTime: Number(b.startTime),
        endTime: Number(b.endTime),
        visibility: b.visibility,
        maxParticipants: b.maxParticipants ?? null
      });
      res.status(200).json({ success: true, event });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  if (req.method === 'PUT' || req.method === 'PATCH') {
    const viewer = requireClubViewer(req, res, { checkMuted: true });
    if (!viewer) return;
    try {
      const b = req.body || {};
      const event = updateClubEvent({
        clubKey,
        eventId: Number(b.eventId ?? req.query.eventId),
        actorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin,
        patch: {
          title: b.title,
          description: b.description,
          coverUrl: b.coverUrl,
          location: b.location,
          startTime: b.startTime,
          endTime: b.endTime,
          visibility: b.visibility,
          maxParticipants: b.maxParticipants,
          status: b.status
        }
      });
      res.status(200).json({ success: true, event });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
