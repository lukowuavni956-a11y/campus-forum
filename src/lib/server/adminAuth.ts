// src/lib/server/adminAuth.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { enforceSameOriginWrite, getAuthenticatedUser } from './auth';
import { findUserByUid } from './dao/userDao';
import {
  extractClientDeviceContext,
  extractClientIp,
  findActiveBanForDevice,
  findActiveBanForIp
} from './ipBan';
import type { UserEntity } from './types/db';

/**
 * 判断目标用户是否属于受保护的超级管理员账号（不受 is_banned 状态影响，统一覆盖 is_admin === 1、account === 'admin' 与 uid === '10000001'）
 */
export function isProtectedAdminUser(
  user: Pick<UserEntity, 'uid' | 'account' | 'is_admin'> | null | undefined
): boolean {
  if (!user) return false;
  return Boolean(
    user.is_admin === 1 ||
      String(user.account || '').trim().toLowerCase() === 'admin' ||
      user.uid === '10000001'
  );
}

export function isFullAdminUser(user: UserEntity | null | undefined): boolean {
  if (!user || user.is_banned === 1) return false;
  return isProtectedAdminUser(user);
}

export function isSubAdminUser(user: UserEntity | null | undefined): boolean {
  if (!user || user.is_banned === 1) return false;
  if (isFullAdminUser(user)) return false;
  return user.is_sub_admin === 1;
}

export function isSystemBotAccount(user: UserEntity | null | undefined): boolean {
  if (!user) return false;
  return user.uid === '10000002' || user.uid === '10000003';
}

export function requireAdmin(
  req: NextApiRequest,
  res: NextApiResponse
): { user: UserEntity } | null {
  if (!enforceSameOriginWrite(req, res, { allowBearerWithoutCookie: true })) {
    return null;
  }

  const session = getAuthenticatedUser(req, { res });
  if (!session || !session.uid) {
    res.status(401).json({
      success: false,
      error: '未登录或会话已失效',
      code: 'UNAUTHORIZED'
    });
    return null;
  }

  const user = findUserByUid(session.uid);
  if (!user || !isFullAdminUser(user)) {
    res.status(403).json({
      success: false,
      error: '仅超级管理员可执行该操作',
      code: 'FORBIDDEN'
    });
    return null;
  }

  return { user };
}

export function requireAdminOrSubAdmin(
  req: NextApiRequest,
  res: NextApiResponse
): { user: UserEntity; isFullAdmin: boolean; isSubAdmin: boolean } | null {
  if (!enforceSameOriginWrite(req, res, { allowBearerWithoutCookie: true })) {
    return null;
  }

  const session = getAuthenticatedUser(req, { res });
  if (!session || !session.uid) {
    res.status(401).json({
      success: false,
      error: '未登录或会话已失效',
      code: 'UNAUTHORIZED'
    });
    return null;
  }

  const user = findUserByUid(session.uid);
  const fullAdmin = isFullAdminUser(user);
  const subAdmin = isSubAdminUser(user);

  if (!user || (!fullAdmin && !subAdmin)) {
    res.status(403).json({
      success: false,
      error: '需要管理员或子管理员权限',
      code: 'FORBIDDEN'
    });
    return null;
  }

  // 拦截已被主管理员禁言的子管理员，防止其利用子管理员接口自行解禁或篡改权重
  if (!fullAdmin && user.is_muted === 1) {
    res.status(403).json({
      success: false,
      error: '您的账号当前处于禁言状态，子管理员管理权限已暂停',
      code: 'USER_MUTED'
    });
    return null;
  }

  if (!fullAdmin) {
    const deviceCtx = extractClientDeviceContext(req, res);
    if (findActiveBanForDevice(deviceCtx)) {
      res.status(403).json({
        success: false,
        error: '当前设备已被管理员封禁，禁止执行管理操作',
        code: 'DEVICE_BANNED'
      });
      return null;
    }
    const clientIp = extractClientIp(req);
    if (findActiveBanForIp(clientIp, { includeSharedProtect: false })) {
      res.status(403).json({
        success: false,
        error: '当前网络 IP 已被管理员封禁，禁止执行管理操作',
        code: 'IP_BANNED'
      });
      return null;
    }
  }

  return {
    user,
    isFullAdmin: fullAdmin,
    isSubAdmin: subAdmin
  };
}
