// src/pages/api/admin/users/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin } from '@server/adminAuth';
import {
  listUsersForAdmin,
  getBannedNonAdminUids,
  isUserCurrentlyOnline,
  getEffectiveLastSeenAt,
  resolveUserVerification
} from '@server/dao/userDao';
import { getDb } from '@server/db';
import { findActiveBanForIp, isLoopbackIp, normalizeIp } from '@server/ipBan';
import { buildExcludeYhfUserSql } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const query = typeof req.query.query === 'string' ? req.query.query : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status : 'all';
  const page = parseInt(req.query.page as string, 10) || 1;
  const limit = parseInt(req.query.limit as string, 10) || 20;

  const { users, total } = listUsersForAdmin({ query, status, page, limit });

  // 统计各 IP 下关联的账号总数，方便管理员一眼识别同 IP 批量注册小号群
  const ipAccountCountMap = new Map<string, number>();
  try {
    const ipRows = getDb()
      .prepare(
        `SELECT uid, register_ip, last_ip FROM users WHERE (register_ip IS NOT NULL OR last_ip IS NOT NULL) AND ${buildExcludeYhfUserSql()}`
      )
      .all() as Array<{ uid: string; register_ip?: string | null; last_ip?: string | null }>;
    for (const r of ipRows) {
      const seenForUser = new Set<string>();
      for (const raw of [r.register_ip, r.last_ip]) {
        const clean = normalizeIp(raw);
        if (clean && !isLoopbackIp(clean)) {
          seenForUser.add(clean);
        }
      }
      for (const ip of Array.from(seenForUser)) {
        ipAccountCountMap.set(ip, (ipAccountCountMap.get(ip) || 0) + 1);
      }
    }
  } catch {}

  const sanitizedUsers = users.map((u) => {
    const ver = resolveUserVerification(u);
    const lastSeenAt = getEffectiveLastSeenAt(u.uid, u.last_seen_at);
    const isOnline = u.is_banned !== 1 && isUserCurrentlyOnline(u.uid, u.last_seen_at);
    const registerIp =
      u.register_ip && !isLoopbackIp(u.register_ip) ? normalizeIp(u.register_ip) : null;
    const lastIp = u.last_ip && !isLoopbackIp(u.last_ip) ? normalizeIp(u.last_ip) : null;
    const primaryIp = lastIp || registerIp;
    const ipBanned = Boolean(
      (lastIp && findActiveBanForIp(lastIp)) || (registerIp && findActiveBanForIp(registerIp))
    );
    const sameIpAccountCount = primaryIp ? ipAccountCountMap.get(primaryIp) || 1 : 0;

    return {
      id: u.id,
      uid: u.uid,
      account: u.account,
      nickname: u.nickname,
      avatarUrl: u.avatar_url,
      grade: u.grade,
      className: u.class_name,
      publicKeyFingerprint: u.public_key_fingerprint,
      registerIp,
      lastIp,
      ipBanned,
      sameIpAccountCount,
      // 仅下发脱敏号码，管理员不可见完整手机号
      phoneMasked: u.phone_hash ? u.phone_masked || null : null,
      isAdmin: u.account === 'admin' || u.is_admin === 1 || u.uid === '10000001',
      isSubAdmin:
        u.is_sub_admin === 1 &&
        !(u.account === 'admin' || u.is_admin === 1 || u.uid === '10000001'),
      isMuted: u.is_muted === 1,
      isBanned: u.is_banned === 1,
      trafficWeight: u.traffic_weight != null ? Number(u.traffic_weight) : 1.0,
      tweetsCount: u.tweets_count || 0,
      verified: ver.verified,
      verifiedType: ver.verifiedType,
      isOnline,
      lastSeenAt,
      createdAt: u.created_at
    };
  });

  const bannedTotal = getBannedNonAdminUids().length;

  return res.status(200).json({
    success: true,
    users: sanitizedUsers,
    bannedTotal,
    pagination: {
      total,
      page,
      limit
    }
  });
}
