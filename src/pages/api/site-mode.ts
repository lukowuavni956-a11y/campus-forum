// src/pages/api/site-mode.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { isComplianceReviewModeEnabled } from '@server/siteGuardSettings';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return res.status(200).json({
    success: true,
    reviewMode: isComplianceReviewModeEnabled(req)
  });
}
