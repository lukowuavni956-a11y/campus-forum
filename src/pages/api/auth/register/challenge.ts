// src/pages/api/auth/register/challenge.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { enforceAntiScraper, getClientIp } from '@server/rateLimit';
import { extractClientDeviceContext } from '@server/ipBan';
import { isComplianceReviewModeEnabled } from '@server/siteGuardSettings';
import { issueRegistrationChallenge } from '@server/regChallenge';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');

  if (req.method !== 'GET') {
    return res.status(405).json({
      success: false,
      error: 'Method Not Allowed',
      code: 'METHOD_NOT_ALLOWED'
    });
  }

  if (isComplianceReviewModeEnabled(req)) {
    return res.status(403).json({
      success: false,
      error: '当前仅限内部已有成员登录，暂不开放新账号注册',
      code: 'REGISTER_DISABLED'
    });
  }

  if (
    !enforceAntiScraper(req, res, {
      category: 'auth',
      maxPerMinute: 20,
      bucketKey: 'reg_challenge',
      skipPenaltyBox: true
    })
  ) {
    return;
  }

  try {
    const clientIp = getClientIp(req);
    // 提前签发服务端签名 HttpOnly 设备令牌 Cookie (xc_dtoken)，便于后续区分真实浏览器与脚本
    extractClientDeviceContext(req, res);
    const challenge = issueRegistrationChallenge(clientIp);
    return res.status(200).json({
      success: true,
      ...challenge
    });
  } catch (err) {
    console.error('[register/challenge] Failed to issue challenge:', err);
    return res.status(503).json({
      success: false,
      error: '安全验证服务暂时不可用，请稍后重试',
      code: 'CHALLENGE_SERVICE_UNAVAILABLE'
    });
  }
}
