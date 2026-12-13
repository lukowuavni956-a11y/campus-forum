// src/pages/api/auth/verify-nginx.ts
import { getAuthenticatedUser } from '@server/auth';
import { findUserByUid } from '@server/dao/userDao';
import { isProtectedAdminUser } from '@server/adminAuth';
import {
  extractClientDeviceContext,
  extractClientIp,
  findActiveBanForDevice,
  findActiveBanForIp
} from '@server/ipBan';
import type { NextApiRequest, NextApiResponse } from 'next';

/**
 * Nginx auth_request 内部鉴权端点：
 * - 仅允许 GET / HEAD，其余方法返回 405 零响应体并带 Allow 头
 * - 严禁向 getAuthenticatedUser / extractClientDeviceContext 传入 res，杜绝写入 Set-Cookie / xc_dtoken
 * - 显式传入 skipActivityTouch: true，避免后台静态资源或代理鉴权请求刷新在线时长
 * - 任意异常均 Fail-Closed 返回 401 零响应体
 */
export default function handler(req: NextApiRequest, res: NextApiResponse): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.status(405).end();
    return;
  }

  try {
    const session = getAuthenticatedUser(req, { skipActivityTouch: true });
    if (!session || !session.uid) {
      res.status(401).end();
      return;
    }

    const user = findUserByUid(session.uid);
    if (!user || user.is_banned === 1) {
      res.status(401).end();
      return;
    }

    if (!isProtectedAdminUser(user)) {
      const deviceCtx = extractClientDeviceContext(req);
      if (findActiveBanForDevice(deviceCtx)) {
        res.status(401).end();
        return;
      }

      const clientIp = extractClientIp(req);
      if (findActiveBanForIp(clientIp, { includeSharedProtect: false })) {
        res.status(401).end();
        return;
      }
    }

    res.status(204).end();
  } catch {
    res.status(401).end();
  }
}
