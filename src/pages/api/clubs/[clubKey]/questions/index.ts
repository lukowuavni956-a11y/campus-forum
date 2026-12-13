// src/pages/api/clubs/[clubKey]/questions/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getOptionalClubViewer, requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { listClubQuestions, createClubQuestion } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  const clubKey = String(req.query.clubKey || '');

  if (req.method === 'GET') {
    try {
      const viewer = getOptionalClubViewer(req, res);
      const questions = listClubQuestions({
        clubKey,
        viewerUid: viewer?.user.uid ?? null,
        isSysAdmin: viewer?.isSysAdmin ?? false,
        includeHiddenForManage:
          req.query.includeHidden === '1' || req.query.includeHidden === 'true'
      });
      res.status(200).json({ success: true, questions });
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
      const question = createClubQuestion({
        clubKey,
        askerUid: viewer.user.uid,
        isAnonymous: Boolean(b.isAnonymous),
        question: String(b.question || '')
      });
      res.status(200).json({ success: true, question });
    } catch (err) {
      handleClubApiError(res, err);
    }
    return;
  }

  res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
