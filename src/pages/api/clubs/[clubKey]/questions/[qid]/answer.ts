// src/pages/api/clubs/[clubKey]/questions/[qid]/answer.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { answerOrManageClubQuestion } from '@server/clubsContent';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const hasAnswerText = req.body?.answer !== undefined;
  const viewer = requireClubViewer(req, res, { checkMuted: hasAnswerText });
  if (!viewer) return;

  try {
    const b = req.body || {};
    const clubKey = String(req.query.clubKey || '');
    const question = answerOrManageClubQuestion({
      clubKey: clubKey || undefined,
      questionId: Number(req.query.qid),
      actorUid: viewer.user.uid,
      isSysAdmin: viewer.isSysAdmin,
      answer: b.answer,
      isPinned: typeof b.isPinned === 'boolean' ? b.isPinned : undefined,
      status: b.status
    });
    res.status(200).json({ success: true, question });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
