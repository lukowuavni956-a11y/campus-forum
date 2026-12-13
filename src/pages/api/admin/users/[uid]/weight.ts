// src/pages/api/admin/users/[uid]/weight.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  requireAdminOrSubAdmin,
  isProtectedAdminUser,
  isSubAdminUser,
  isSystemBotAccount
} from '@server/adminAuth';
import { setUserTrafficWeight, findUserByAccountOrUid } from '@server/dao/userDao';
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
    return res
      .status(405)
      .json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const adminAuth = requireAdminOrSubAdmin(req, res);
  if (!adminAuth) return;

  const queryUid = req.query.uid || req.query.id;
  const { trafficWeight, tweetId, anonymousPostId } = req.body || {};

  const parsedWeight = Number(trafficWeight);
  if (
    trafficWeight === undefined ||
    trafficWeight === null ||
    !Number.isFinite(parsedWeight) ||
    parsedWeight < 0 ||
    parsedWeight > 10
  ) {
    return res.status(400).json({
      success: false,
      error: '用户推荐权重无效（需在 0 ~ 10 之间，0 表示不进推荐流，1.0 表示正常）',
      code: 'INVALID_WEIGHT'
    });
  }

  const normalizedWeight = Number(parsedWeight.toFixed(2));
  const yhfHidden = isYhfBotHidden();
  let targetUid = Array.isArray(queryUid) ? queryUid[0] : queryUid;
  let penetratedAnonTweet = false;
  let matchedTweet: ReturnType<typeof getTweetById> = null;
  const effectiveTweetId = tweetId || anonymousPostId;

  if (!adminAuth.isFullAdmin && (anonymousPostId || targetUid === 'anon')) {
    if (effectiveTweetId) {
      const checkTweet = getTweetById(String(effectiveTweetId));
      if (!checkTweet || checkTweet.is_anonymous === 1 || anonymousPostId) {
        return res.status(403).json({
          success: false,
          error: '仅主管理员可通过匿名帖调整作者推荐权重',
          code: 'SUB_ADMIN_ANON_WEIGHT_DENIED'
        });
      }
    } else {
      return res.status(403).json({
        success: false,
        error: '仅主管理员可通过匿名帖调整作者推荐权重',
        code: 'SUB_ADMIN_ANON_WEIGHT_DENIED'
      });
    }
  }

  // 支持从帖子列表按 tweetId 穿透调节作者权重（仅限主管理员可对匿名帖穿透修改真实作者权重）
  if (effectiveTweetId) {
    const tweet = getTweetById(String(effectiveTweetId));
    if (yhfHidden && isTweetHiddenForYhf(tweet)) {
      return res.status(404).json({ success: false, error: '目标用户不存在', code: 'USER_NOT_FOUND' });
    }
    if (tweet && tweet.author_id) {
      if (tweet.is_anonymous === 1 && !adminAuth.isFullAdmin) {
        return res.status(403).json({
          success: false,
          error: '仅主管理员可通过匿名帖调整作者推荐权重',
          code: 'SUB_ADMIN_ANON_WEIGHT_DENIED'
        });
      }
      matchedTweet = tweet;
      targetUid = tweet.author_id;
      penetratedAnonTweet = tweet.is_anonymous === 1;
    }
  }

  if (!targetUid || targetUid === 'anon') {
    return res
      .status(400)
      .json({ success: false, error: '缺少目标用户 UID 或有效帖子 ID', code: 'VALIDATION_FAILED' });
  }

  if (yhfHidden && isYhfIdentifier(targetUid)) {
    return res.status(404).json({ success: false, error: '目标用户不存在', code: 'USER_NOT_FOUND' });
  }

  const targetUser = findUserByAccountOrUid(targetUid);
  if (!targetUser || (yhfHidden && isYhfUserLike(targetUser))) {
    return res.status(404).json({ success: false, error: '目标用户不存在', code: 'USER_NOT_FOUND' });
  }

  if (!adminAuth.isFullAdmin) {
    if (targetUser.uid === adminAuth.user.uid) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权调整自身账号的推荐权重',
        code: 'OPERATION_DENIED'
      });
    }
    if (isProtectedAdminUser(targetUser)) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权调整超级管理员账号的推荐权重',
        code: 'OPERATION_DENIED'
      });
    }
    if (isSystemBotAccount(targetUser)) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权调整系统内置智能体的推荐权重',
        code: 'OPERATION_DENIED'
      });
    }
    if (isSubAdminUser(targetUser)) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权调整其他子管理员的推荐权重',
        code: 'OPERATION_DENIED'
      });
    }
  }

  const prevWeight =
    targetUser.traffic_weight != null ? Number(targetUser.traffic_weight) : 1.0;

  const updated = setUserTrafficWeight(targetUser.uid, normalizedWeight);
  if (!updated) {
    return res
      .status(500)
      .json({ success: false, error: '更新用户推荐权重失败', code: 'INTERNAL_SERVER_ERROR' });
  }

  if (!adminAuth.isFullAdmin) {
    recordSubAdminAuditLog({
      operator: adminAuth.user,
      actionType: 'SET_USER_WEIGHT',
      actionLabel: `调整用户推荐权重 ${prevWeight}x → ${normalizedWeight}x`,
      targetTweetId: matchedTweet?.id || (tweetId ? String(tweetId) : null),
      targetTweetSnippet: matchedTweet?.text || '',
      targetAuthorUid: targetUser.uid,
      isAnonymousPost: penetratedAnonTweet,
      detailText:
        normalizedWeight === 0
          ? '设为 0x（不进入推荐流）'
          : normalizedWeight < 1
          ? `水帖账号降权 (${normalizedWeight}x)`
          : normalizedWeight > 1
          ? `优质创作者加权 (${normalizedWeight}x)`
          : '恢复正常推荐权重 (1.0x)'
    });
  }

  invalidateFeedCache();

  const safeResponseUid =
    !adminAuth.isFullAdmin && penetratedAnonTweet ? 'anon' : targetUser.uid;
  const safeDisplayTarget =
    !adminAuth.isFullAdmin && penetratedAnonTweet ? '该匿名作者' : `@${targetUser.account}`;

  const desc =
    normalizedWeight === 0
      ? `已将 ${safeDisplayTarget} 推荐权重设为 0x（其帖子将不再进入推荐流）`
      : normalizedWeight < 1
      ? `已将 ${safeDisplayTarget} 推荐权重降为 ${normalizedWeight}x`
      : normalizedWeight > 1
      ? `已将 ${safeDisplayTarget} 推荐权重提升至 ${normalizedWeight}x`
      : `已将 ${safeDisplayTarget} 推荐权重恢复为正常 (1.0x)`;

  return res.status(200).json({
    success: true,
    uid: safeResponseUid,
    trafficWeight: normalizedWeight,
    message: desc
  });
}
