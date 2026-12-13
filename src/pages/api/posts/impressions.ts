// src/pages/api/posts/impressions.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser } from '@server/auth';
import { recordBatchImpressions } from '@server/dao/interactionDao';
import { enforceAntiScraper } from '@server/rateLimit';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  if (!enforceAntiScraper(req, res, { category: 'feed', maxPerMinute: 120 })) {
    return;
  }

  try {
    let payload: any = req.body;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch {
        payload = {};
      }
    }

    const tweetIds = Array.isArray(payload?.tweetIds) ? payload.tweetIds : [];
    const clickedIds = Array.isArray(payload?.clickedIds) ? payload.clickedIds : [];

    const session = getAuthenticatedUser(req);
    if (session?.uid && (tweetIds.length > 0 || clickedIds.length > 0)) {
      recordBatchImpressions(session.uid, tweetIds, clickedIds);
    }

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      success: true,
      recorded: tweetIds.length
    });
  } catch (error) {
    return res.status(200).json({ success: true, recorded: 0 });
  }
}
