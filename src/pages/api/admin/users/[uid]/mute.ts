// src/pages/api/admin/users/[uid]/mute.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  requireAdminOrSubAdmin,
  isProtectedAdminUser,
  isSubAdminUser,
  isSystemBotAccount
} from '@server/adminAuth';
import { setMuteStatus, setBanStatus, findUserByAccountOrUid } from '@server/dao/userDao';
import { getTweetById } from '@server/dao/tweetDao';
import { recordSubAdminAuditLog } from '@server/dao/subAdminAuditDao';
import { invalidateFeedCache } from '@server/cache';
import {
  isYhfBotHidden,
  isYhfIdentifier,
  isYhfUserLike,
  isTweetHiddenForYhf
} from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const adminAuth = requireAdminOrSubAdmin(req, res);
  if (!adminAuth) return;

  const queryUid = req.query.uid || req.query.id;
  const { isMuted, tweetId, liftAll } = req.body || {};

  if (liftAll && !adminAuth.isFullAdmin) {
    return res.status(403).json({
      success: false,
      error: '仅超级管理员可执行解除全部惩罚（含解封账号）',
      code: 'SUB_ADMIN_SCOPE_LIMIT'
    });
  }

  const yhfHidden = isYhfBotHidden();
  let targetUid = Array.isArray(queryUid) ? queryUid[0] : queryUid;
  let penetratedAnonTweet = false;
  let matchedTweet: ReturnType<typeof getTweetById> = null;

  // 穿透惩处或解除帖子作者禁言机制
  if (tweetId) {
    const tweet = getTweetById(String(tweetId));
    if (yhfHidden && isTweetHiddenForYhf(tweet)) {
      return res.status(404).json({ success: false, error: '目标用户不存在', code: 'USER_NOT_FOUND' });
    }
    if (tweet && tweet.author_id) {
      matchedTweet = tweet;
      targetUid = tweet.author_id;
      penetratedAnonTweet = tweet.is_anonymous === 1;
    }
  }

  if (!targetUid || targetUid === 'anon') {
    return res.status(400).json({ success: false, error: '缺少目标用户 UID 或有效帖子 ID', code: 'VALIDATION_FAILED' });
  }

  if (yhfHidden && isYhfIdentifier(targetUid)) {
    return res.status(404).json({ success: false, error: '目标用户不存在', code: 'USER_NOT_FOUND' });
  }

  const targetUser = findUserByAccountOrUid(targetUid);
  if (!targetUser || (yhfHidden && isYhfUserLike(targetUser))) {
    return res.status(404).json({ success: false, error: '目标用户不存在', code: 'USER_NOT_FOUND' });
  }

  if (isProtectedAdminUser(targetUser)) {
    return res.status(403).json({
      success: false,
      error: '禁止对系统超级管理员执行禁言操作',
      code: 'OPERATION_DENIED'
    });
  }

  if (isSystemBotAccount(targetUser)) {
    return res.status(403).json({
      success: false,
      error: '禁止对系统内置智能体账号执行禁言操作',
      code: 'OPERATION_DENIED'
    });
  }

  if (!adminAuth.isFullAdmin) {
    if (targetUser.uid === adminAuth.user.uid) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权修改自身账号的禁言状态',
        code: 'OPERATION_DENIED'
      });
    }
    if (isSubAdminUser(targetUser)) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权禁言或操作其他子管理员账号',
        code: 'OPERATION_DENIED'
      });
    }
  }

  setMuteStatus(targetUser.uid, !!isMuted);
  if (liftAll && adminAuth.isFullAdmin) {
    setBanStatus(targetUser.uid, false);
  }

  if (!adminAuth.isFullAdmin) {
    recordSubAdminAuditLog({
      operator: adminAuth.user,
      actionType: isMuted ? 'MUTE_AUTHOR' : 'UNMUTE_AUTHOR',
      actionLabel: isMuted ? '禁言帖子作者' : '解除帖子作者禁言',
      targetTweetId: matchedTweet?.id || (tweetId ? String(tweetId) : null),
      targetTweetSnippet: matchedTweet?.text || '',
      targetAuthorUid: targetUser.uid,
      isAnonymousPost: penetratedAnonTweet,
      detailText: isMuted
        ? penetratedAnonTweet
          ? '针对匿名动态穿透禁言作者（子管理员端已脱敏）'
          : `禁言账号 @${targetUser.account}`
        : `解除 @${targetUser.account} 的禁言限制`
    });
  }

  invalidateFeedCache();

  // 对子管理员严格隐藏匿名帖作者真实 UID，彻底保护匿名发帖隐私
  const safeResponseUid =
    !adminAuth.isFullAdmin && penetratedAnonTweet ? 'anon' : targetUser.uid;

  return res.status(200).json({
    success: true,
    uid: safeResponseUid,
    isMuted: !!isMuted,
    isBanned: liftAll && adminAuth.isFullAdmin ? false : Boolean(targetUser.is_banned),
    message: isMuted ? '已成功禁言该作者' : '已解除该作者禁言'
  });
}
