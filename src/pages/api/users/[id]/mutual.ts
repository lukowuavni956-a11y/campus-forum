// src/pages/api/users/[id]/mutual.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import userProfileHandler from './index';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  req.query.list = 'mutual';
  return userProfileHandler(req, res);
}
