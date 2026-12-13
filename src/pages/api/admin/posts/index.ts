// src/pages/api/admin/posts/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdminOrSubAdmin } from '@server/adminAuth';
import { listPostsForAdmin, getAdminPostStats } from '@server/dao/tweetDao';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const adminAuth = requireAdminOrSubAdmin(req, res);
  if (!adminAuth) return;

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const query = typeof req.query.query === 'string' ? req.query.query : undefined;
  const page = parseInt(req.query.page as string, 10) || 1;
  const limit = parseInt(req.query.limit as string, 10) || 500;

  const { posts, total } = listPostsForAdmin({
    query,
    page,
    limit,
    forSubAdmin: !adminAuth.isFullAdmin
  });
  const postStats = getAdminPostStats();

  return res.status(200).json({
    success: true,
    posts,
    postStats,
    pagination: {
      total,
      page,
      limit
    }
  });
}
