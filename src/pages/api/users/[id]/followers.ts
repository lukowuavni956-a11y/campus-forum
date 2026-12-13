// src/pages/api/users/[id]/followers.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import userProfileHandler from './index';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  req.query.list = 'followers';
  return userProfileHandler(req, res);
}
