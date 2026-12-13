// src/pages/api/auth/unauthorized.ts
import type { NextApiRequest, NextApiResponse } from 'next';

export default function handler(_req: NextApiRequest, res: NextApiResponse): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.status(401).json({
    success: false,
    error: '请登录后继续访问',
    code: 'UNAUTHORIZED'
  });
}
