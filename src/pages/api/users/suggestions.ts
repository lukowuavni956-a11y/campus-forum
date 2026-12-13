// src/pages/api/users/suggestions.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser, resolveUserVerification } from '@server/auth';
import { getDb } from '@server/db';
import { buildExcludeYhfUserSql } from '@server/yhfFilter';
import type { UserEntity } from '@server/types/db';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = getAuthenticatedUser(req);
  const currentUid = session?.uid || '';
  const limit = Math.min(parseInt(req.query.limit as string) || 5, 20);

  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM users 
    WHERE uid != ? AND is_banned = 0 AND ${buildExcludeYhfUserSql()}
    ORDER BY followers_count DESC, created_at DESC 
    LIMIT ?
  `).all(currentUid, limit) as UserEntity[];

  const users = rows.map((u) => ({
    id: u.uid,
    uid: u.uid,
    name: u.nickname,
    nickname: u.nickname,
    username: u.account,
    account: u.account,
    bio: u.bio,
    photoURL: u.avatar_url,
    avatar: u.avatar_url,
    coverPhotoURL: u.banner_url || null,
    verified: resolveUserVerification(u).verified,
    verifiedType: resolveUserVerification(u).verifiedType,
    followers: [],
    following: []
  }));

  return res.status(200).json(users);
}
