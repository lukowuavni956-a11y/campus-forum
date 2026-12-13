// src/pages/api/admin/reports/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin } from '@server/adminAuth';
import { listReportsForAdmin } from '@server/dao/reportDao';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const rawFilter = String(req.query.filter || 'all');
  const validFilters = ['all', 'pending_human', 'ai_actioned', 'dismissed', 'human_resolved'] as const;
  const filter = (validFilters as readonly string[]).includes(rawFilter)
    ? (rawFilter as typeof validFilters[number])
    : 'all';

  const query = typeof req.query.q === 'string' ? req.query.q : '';
  const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || '100'), 10) || 100));

  const data = listReportsForAdmin({ filter, query, page, limit });

  return res.status(200).json({
    success: true,
    ...data
  });
}
