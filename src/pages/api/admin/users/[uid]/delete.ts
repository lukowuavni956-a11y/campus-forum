// src/pages/api/admin/users/[uid]/delete.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin, isProtectedAdminUser, isSystemBotAccount } from '@server/adminAuth';
import {
  adminDeleteUsers,
  findUserByAccountOrUid,
  getBannedNonAdminUids
} from '@server/dao/userDao';
import { getTweetById } from '@server/dao/tweetDao';
import {
  isYhfBotHidden,
  isYhfIdentifier,
  isYhfUserLike,
  isTweetHiddenForYhf
} from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST' && req.method !== 'DELETE') {
    return res
      .status(405)
      .json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  const queryUid = req.query.uid || req.query.id;
  const pathParam = Array.isArray(queryUid) ? queryUid[0] : queryUid;
  const body = req.body || {};

  // 1. 批量删除模式：支持一键彻底删除全部已封禁账号 或 按勾选 UID 列表批量删除
  if (pathParam === 'batch' || body.deleteAllBanned || Array.isArray(body.uids)) {
    let targetUids: string[] = [];
    if (body.deleteAllBanned) {
      targetUids = getBannedNonAdminUids();
    } else if (Array.isArray(body.uids)) {
      targetUids = body.uids
        .map((u: unknown) => String(u || '').trim())
        .filter((u: string) => Boolean(u) && (!isYhfBotHidden() || !isYhfIdentifier(u)));
    }

    if (targetUids.length === 0) {
      return res.status(200).json({
        success: true,
        deletedUsersCount: 0,
        deletedPostsCount: 0,
        deletedAccounts: [],
        message: body.deleteAllBanned ? '当前没有待清理的已封禁账号' : '未选择要删除的账号'
      });
    }

    const result = adminDeleteUsers(targetUids);
    if (result.deletedUsersCount === 0 && result.skippedAdminCount > 0) {
      return res.status(403).json({
        success: false,
        error: '禁止删除系统超级管理员账号',
        code: 'OPERATION_DENIED'
      });
    }

    return res.status(200).json({
      success: true,
      ...result,
      message: `已永久删除 ${result.deletedUsersCount} 个账号，并清理关联动态/评论 ${result.deletedPostsCount} 条`
    });
  }

  const yhfHidden = isYhfBotHidden();

  // 2. 单个账号删除模式（支持从帖子穿透追溯真实作者 UID，含匿名帖）
  let targetIdentifier = pathParam;
  if (body.tweetId) {
    const tweet = getTweetById(String(body.tweetId));
    if (yhfHidden && isTweetHiddenForYhf(tweet)) {
      return res
        .status(404)
        .json({ success: false, error: '目标账号不存在或已被删除', code: 'USER_NOT_FOUND' });
    }
    if (tweet && tweet.author_id) {
      targetIdentifier = tweet.author_id;
    }
  }

  if (!targetIdentifier) {
    return res
      .status(400)
      .json({ success: false, error: '缺少目标用户 UID 或帖子 ID', code: 'VALIDATION_FAILED' });
  }

  if (yhfHidden && isYhfIdentifier(targetIdentifier)) {
    return res
      .status(404)
      .json({ success: false, error: '目标账号不存在或已被删除', code: 'USER_NOT_FOUND' });
  }

  const targetUser = findUserByAccountOrUid(targetIdentifier);
  if (!targetUser || (yhfHidden && isYhfUserLike(targetUser))) {
    return res
      .status(404)
      .json({ success: false, error: '目标账号不存在或已被删除', code: 'USER_NOT_FOUND' });
  }

  if (isProtectedAdminUser(targetUser)) {
    return res.status(403).json({
      success: false,
      error: '禁止删除系统超级管理员账号',
      code: 'OPERATION_DENIED'
    });
  }

  if (isSystemBotAccount(targetUser)) {
    return res.status(403).json({
      success: false,
      error: '禁止删除系统内置智能体账号',
      code: 'OPERATION_DENIED'
    });
  }

  const result = adminDeleteUsers([targetUser.uid]);

  return res.status(200).json({
    success: true,
    uid: targetUser.uid,
    account: targetUser.account,
    deletedUsersCount: result.deletedUsersCount,
    deletedPostsCount: result.deletedPostsCount,
    message: `已永久删除账号 @${targetUser.account}（同步清理 ${result.deletedPostsCount} 条动态/评论，原账号名已释放）`
  });
}
