// src/pages/api/users/[id]/public-key.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { findUserByAccountOrUid, resolveUserVerification } from '@server/dao/userDao';
import { ensureAiBotAccounts, JW_BOT_UID, YHF_BOT_UID } from '@server/seed';
import { isYhfBotHidden, isYhfIdentifier, isYhfUserLike } from '@server/yhfFilter';
import { normalizeSpkiBase64 } from '@server/e2eeAutoVault';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  const { id } = req.query;
  const userIdentifier = Array.isArray(id) ? id[0] : id;

  if (!userIdentifier) {
    return res.status(400).json({ success: false, error: '缺少用户标识符' });
  }

  const yhfHidden = isYhfBotHidden();
  if (yhfHidden && isYhfIdentifier(userIdentifier)) {
    return res.status(404).json({ success: false, error: '用户不存在' });
  }

  const lowerId = userIdentifier.toLowerCase();
  if (
    lowerId === 'jw' ||
    userIdentifier === JW_BOT_UID ||
    (!yhfHidden && (lowerId === 'yhf' || userIdentifier === YHF_BOT_UID))
  ) {
    ensureAiBotAccounts();
  }

  const user = findUserByAccountOrUid(userIdentifier);
  if (!user || (yhfHidden && isYhfUserLike(user))) {
    return res.status(404).json({ success: false, error: '用户不存在' });
  }

  const ver = resolveUserVerification(user);
  const normalizedPub = normalizeSpkiBase64(user.public_key) || user.public_key;

  res.setHeader('Cache-Control', 'private, no-store');
  return res.status(200).json({
    success: true,
    uid: user.uid,
    account: user.account,
    nickname: user.nickname,
    avatarUrl: user.avatar_url,
    bio: user.bio || '',
    joinedAt: user.created_at || null,
    verified: ver.verified,
    verifiedType: ver.verifiedType,
    publicKey: normalizedPub,
    publicKeyFingerprint: user.public_key_fingerprint
  });
}
