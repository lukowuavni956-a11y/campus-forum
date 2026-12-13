// src/pages/api/users/[id]/following.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import userProfileHandler from './index';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  req.query.list = 'following';
  return userProfileHandler(req, res);
}
