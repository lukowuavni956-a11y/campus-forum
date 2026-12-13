// src/pages/api/clubs/join-by-code.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireClubViewer, handleClubApiError } from '@server/clubsAuth';
import { joinClubByInviteCode } from '@server/clubsCore';
import { enforceAntiScraper, getClientIp } from '@server/rateLimit';

type InviteAttemptMap = Map<string, number[]>;

function checkInviteBruteForceQuota(key: string, windowMs: number, maxAttempts: number): boolean {
  const g = globalThis as unknown as { __xcampusClubInviteRateMap?: InviteAttemptMap };
  if (!g.__xcampusClubInviteRateMap) {
    g.__xcampusClubInviteRateMap = new Map();
  }
  const store = g.__xcampusClubInviteRateMap;
  const now = Date.now();
  if (store.size > 3000) {
    store.forEach((list, k) => {
      const fresh = list.filter((ts) => now - ts < windowMs);
      if (fresh.length === 0) store.delete(k);
      else store.set(k, fresh);
    });
  }
  const prev = store.get(key) || [];
  const active = prev.filter((ts) => now - ts < windowMs);
  if (active.length >= maxAttempts) {
    store.set(key, active);
    return false;
  }
  active.push(now);
  store.set(key, active);
  return true;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  if (!enforceAntiScraper(req, res, { category: 'write', maxPerMinute: 10 })) {
    return;
  }

  const viewer = requireClubViewer(req, res);
  if (!viewer) return;

  const clientIp = getClientIp(req) || 'unknown';
  const uid = viewer.user.uid;
  const allowedByUid =
    checkInviteBruteForceQuota(`uid_10m:${uid}`, 10 * 60_000, 5) &&
    checkInviteBruteForceQuota(`uid_1h:${uid}`, 60 * 60_000, 15);
  const allowedByIp =
    checkInviteBruteForceQuota(`ip_10m:${clientIp}`, 10 * 60_000, 10) &&
    checkInviteBruteForceQuota(`ip_1h:${clientIp}`, 60 * 60_000, 30);

  if (!allowedByUid || !allowedByIp) {
    res.status(429).json({
      success: false,
      error: '邀请码验证尝试过于频繁，请稍后再试',
      code: 'INVITE_CODE_RATE_LIMITED'
    });
    return;
  }

  try {
    const result = joinClubByInviteCode({
      userId: viewer.user.uid,
      code: String(req.body?.code || ''),
      realNameNote: req.body?.realNameNote ?? null
    });
    res.status(200).json({
      success: true,
      club: result.club,
      alreadyMember: result.alreadyMember
    });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
