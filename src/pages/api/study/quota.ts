// src/pages/api/study/quota.ts
// GET：供 Campus Study 后端或前端实时查询指定用户的手机号绑定与每周 AI 额度明细
import type { NextApiRequest, NextApiResponse } from 'next';
import { isSystemBotAccount } from '@server/adminAuth';
import { isValidStudyGatewayKey } from '@server/aiModelSettings';
import { getUserAiQuotaSummary } from '@server/aiQuota';
import { findUserByUid } from '@server/dao/userDao';
import { checkRateLimit } from '@server/rateLimit';
import {
  applyStudyCors,
  authenticateStudyUser,
  isTrustedInternalStudyCaller
} from '@server/studyCors';

const CAMPUS_UID_RE = /^\d{6,20}$/;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (applyStudyCors(req, res)) return;

  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  // 支持内部服务凭网关密钥 + X-Campus-Uid 直接查询（供 jw-study-api 同机零延迟调用）
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  const rawUidHeader = req.headers['x-campus-uid'];
  const campusUid = (Array.isArray(rawUidHeader) ? rawUidHeader[0] : rawUidHeader || '').trim();

  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token && isValidStudyGatewayKey(token)) {
      if (!isTrustedInternalStudyCaller(req)) {
        return res.status(403).json({
          success: false,
          error: '内部网关密钥仅限受信任内部服务直连调用',
          code: 'INTERNAL_GATEWAY_FORBIDDEN'
        });
      }
      if (!campusUid || !CAMPUS_UID_RE.test(campusUid)) {
        return res.status(400).json({
          success: false,
          error: '非法的校园论坛用户身份标识',
          code: 'INVALID_CAMPUS_UID'
        });
      }
      const rate = checkRateLimit(`study_quota_uid_${campusUid}`, 120, 60_000);
      if (!rate.allowed) {
        return res.status(429).json({
          success: false,
          error: `请求过于频繁，请 ${rate.retryAfterSeconds} 秒后再试`,
          code: 'RATE_LIMITED'
        });
      }
      const user = findUserByUid(campusUid);
      if (!user || user.is_banned === 1 || isSystemBotAccount(user)) {
        return res.status(404).json({ success: false, error: '用户不存在或已封禁' });
      }
      return res.status(200).json({
        success: true,
        quota: getUserAiQuotaSummary(user, { requirePhone: true })
      });
    }
  }

  // 否则按标准论坛用户 Token / Cookie 鉴权
  const active = authenticateStudyUser(req, res);
  if (!active) return;

  const userRate = checkRateLimit(`study_quota_user_${active.user.uid}`, 60, 60_000);
  if (!userRate.allowed) {
    return res.status(429).json({
      success: false,
      error: `请求过于频繁，请 ${userRate.retryAfterSeconds} 秒后再试`,
      code: 'RATE_LIMITED'
    });
  }

  return res.status(200).json({
    success: true,
    quota: getUserAiQuotaSummary(active.user, { requirePhone: true })
  });
}
