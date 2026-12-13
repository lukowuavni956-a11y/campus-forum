// src/pages/api/feed/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { getForYouFeed, getFollowingFeed } from '@server/recommendation';
import { enforceAntiScraper } from '@server/rateLimit';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  if (!enforceAntiScraper(req, res, { category: 'feed' })) {
    return;
  }

  const auth = authenticateActiveUser(req, res);
  if (!auth) return;

  try {
    const tab = (req.query.tab as string) || 'for-you';
    const rawLimit = parseInt(req.query.limit as string, 10) || 25;
    const limit = Math.min(Math.max(1, rawLimit), 50);
    const cursor = req.query.cursor ? parseInt(req.query.cursor as string, 10) : undefined;
    const authorId = req.query.authorId as string | undefined;

    let jsonStr: string;
    if (tab === 'following') {
      jsonStr = await getFollowingFeed({ viewerUid: auth.user.uid, limit, cursor });
    } else {
      jsonStr = await getForYouFeed({ viewerUid: auth.user.uid, limit, cursor, authorId });
    }

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(jsonStr);
  } catch (error: any) {
    console.error('[API /api/feed Error]:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
