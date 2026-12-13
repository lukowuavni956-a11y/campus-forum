// src/pages/api/users/theme.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser } from '@server/auth';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  // 主题设置主要保存在前端 localStorage，后端作为无状态响应
  return res.status(200).json({ success: true });
}
