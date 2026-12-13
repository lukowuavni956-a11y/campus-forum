// src/pages/api/admin/sub-admin-logs.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin } from '@server/adminAuth';
import { listSubAdminAuditLogs } from '@server/dao/subAdminAuditDao';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res
      .status(405)
      .json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  // 严格仅限总管理员查看子管理员全量操作审计（含匿名帖真实作者透视）
  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const query = typeof req.query.query === 'string' ? req.query.query : undefined;
  const page = parseInt(req.query.page as string, 10) || 1;
  const limit = parseInt(req.query.limit as string, 10) || 80;

  const { logs, total, last24hCount } = listSubAdminAuditLogs({
    query,
    page,
    limit
  });

  return res.status(200).json({
    success: true,
    logs,
    total,
    last24hCount
  });
}
