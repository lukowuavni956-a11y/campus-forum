// src/pages/api/stickers.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { listPublicStickersForPicker } from '@server/aiyu/stickerRepo';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  const stickers = listPublicStickersForPicker();
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.status(200).json({
    success: true,
    stickers
  });
}
