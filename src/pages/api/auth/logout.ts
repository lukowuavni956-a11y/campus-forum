// src/pages/api/auth/logout.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  clearAuthCookie,
  enforceSameOriginWrite,
  getAuthenticatedUser,
  markUserOffline
} from '@server/auth';
import { getDb } from '@server/db';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({
      success: false,
      error: 'Method Not Allowed',
      code: 'METHOD_NOT_ALLOWED'
    });
  }

  if (!enforceSameOriginWrite(req, res, { allowBearerWithoutCookie: true })) {
    return;
  }

  const session = getAuthenticatedUser(req, { skipActivityTouch: true });
  if (session?.uid) {
    const now = Date.now();
    try {
      const db = getDb();
      db.prepare(
        'UPDATE users SET token_version = COALESCE(token_version, 1) + 1, last_seen_at = ?, updated_at = ? WHERE uid = ?'
      ).run(now, now, session.uid);
    } catch (err) {
      console.error('[logout] Failed to increment token_version:', err);
    }
    markUserOffline(session.uid);
  }
  clearAuthCookie(res, req);
  return res.status(200).json({ success: true, message: '已安全退出登录' });
}
