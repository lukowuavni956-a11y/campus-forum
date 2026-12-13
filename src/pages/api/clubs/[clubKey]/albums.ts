// src/pages/api/clubs/[clubKey]/albums.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getOptionalClubViewer, requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import {
  listClubAlbums,
  createClubAlbum,
  updateClubAlbum,
  deleteClubAlbum
} from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  const clubKey = String(req.query.clubKey || '');

  if (req.method === 'GET') {
    try {
      const viewer = getOptionalClubViewer(req, res);
      const albums = listClubAlbums({
        clubKey,
        viewerUid: viewer?.user.uid ?? null,
        isSysAdmin: viewer?.isSysAdmin ?? false
      });
      res.status(200).json({ success: true, albums });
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
      const album = createClubAlbum({
        clubKey,
        actorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin,
        title: b.title,
        description: b.description ?? null,
        coverUrl: b.coverUrl ?? null,
        mediaUrls: Array.isArray(b.mediaUrls) ? b.mediaUrls : [],
        sortOrder: b.sortOrder !== undefined ? Number(b.sortOrder) : 0
      });
      res.status(200).json({ success: true, album });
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
      const album = updateClubAlbum({
        clubKey,
        albumId: Number(b.albumId ?? req.query.albumId),
        actorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin,
        patch: {
          title: b.title,
          description: b.description,
          coverUrl: b.coverUrl,
          mediaUrls: b.mediaUrls,
          sortOrder: b.sortOrder
        }
      });
      res.status(200).json({ success: true, album });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  if (req.method === 'DELETE') {
    const viewer = requireClubViewer(req, res);
    if (!viewer) return;
    try {
      const albumId = Number(req.query.albumId ?? req.body?.albumId);
      const result = deleteClubAlbum({
        clubKey,
        albumId,
        actorUid: viewer.user.uid,
        isSysAdmin: viewer.isSysAdmin
      });
      res.status(200).json({ success: true, ...result });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
