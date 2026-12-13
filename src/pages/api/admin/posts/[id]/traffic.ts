// src/pages/api/admin/posts/[id]/traffic.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  requireAdminOrSubAdmin,
  isFullAdminUser,
  isProtectedAdminUser,
  isSubAdminUser,
  isSystemBotAccount
} from '@server/adminAuth';
import { updateTweetAdminMetrics, getTweetById } from '@server/dao/tweetDao';
import { findUserByUid } from '@server/dao/userDao';
import { recordSubAdminAuditLog } from '@server/dao/subAdminAuditDao';
import { invalidateFeedCache } from '@server/cache';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const { id } = req.query;
  const tweetId = Array.isArray(id) ? id[0] : id;

  if (!tweetId) {
    return res.status(400).json({ success: false, error: '缺少帖子 ID', code: 'VALIDATION_FAILED' });
  }

  const adminAuth = requireAdminOrSubAdmin(req, res);
  if (!adminAuth) return;

  const tweet = getTweetById(tweetId);
  if (!tweet) {
    return res.status(404).json({ success: false, error: '目标帖子不存在', code: 'POST_NOT_FOUND' });
  }

  const {
    trafficMultiplier,
    likeCount,
    viewCount,
    bookmarkCount,
    repostCount,
    replyCount
  } = req.body || {};

  // 子管理员严格权限隔离：仅允许设置推流权重，禁止修改点赞/浏览/收藏/转发/评论数，且不可调控自身、超管或其他子管理员帖子
  if (!adminAuth.isFullAdmin) {
    const author = findUserByUid(tweet.author_id);
    if (tweet.author_id === adminAuth.user.uid || author?.uid === adminAuth.user.uid) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权调整自身帖子的推流权重',
        code: 'OPERATION_DENIED'
      });
    }
    if (isFullAdminUser(author) || (author && isProtectedAdminUser(author))) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权调整超级管理员帖子的推流权重',
        code: 'OPERATION_DENIED'
      });
    }
    if (author && isSubAdminUser(author)) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权调整其他子管理员帖子的推流权重',
        code: 'OPERATION_DENIED'
      });
    }
    if (author && isSystemBotAccount(author)) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权调整系统内置智能体帖子的推流权重',
        code: 'OPERATION_DENIED'
      });
    }

    const attemptsMetricsEdit =
      likeCount !== undefined ||
      viewCount !== undefined ||
      bookmarkCount !== undefined ||
      repostCount !== undefined ||
      replyCount !== undefined;
    if (attemptsMetricsEdit) {
      return res.status(403).json({
        success: false,
        error: '子管理员仅支持设置推流权重倍率，无权修改点赞/浏览等基础互动数值',
        code: 'SUB_ADMIN_SCOPE_LIMIT'
      });
    }

    if (trafficMultiplier === undefined) {
      return res.status(400).json({
        success: false,
        error: '请输入有效的推流权重倍率',
        code: 'VALIDATION_FAILED'
      });
    }
  }

  if (trafficMultiplier !== undefined) {
    const multiplier = Number(trafficMultiplier);
    if (isNaN(multiplier) || multiplier <= 0 || multiplier > 1000) {
      return res.status(400).json({
        success: false,
        error: '推流权重倍率无效（需在 0.01 ~ 1000 之间）',
        code: 'INVALID_MULTIPLIER'
      });
    }
  }

  const updated = updateTweetAdminMetrics(
    tweetId,
    adminAuth.isFullAdmin
      ? {
          trafficMultiplier,
          likeCount,
          viewCount,
          bookmarkCount,
          repostCount,
          replyCount
        }
      : {
          trafficMultiplier
        }
  );

  if (!updated) {
    return res.status(500).json({ success: false, error: '更新推流权重失败', code: 'INTERNAL_SERVER_ERROR' });
  }

  const prevMult = tweet.traffic_multiplier != null ? Number(tweet.traffic_multiplier) : 1.0;
  const nextMult = updated.traffic_multiplier != null ? Number(updated.traffic_multiplier) : 1.0;

  if (!adminAuth.isFullAdmin) {
    recordSubAdminAuditLog({
      operator: adminAuth.user,
      actionType: 'SET_TRAFFIC',
      actionLabel: `设置推流权重 ${prevMult}x → ${nextMult}x`,
      targetTweetId: tweetId,
      targetTweetSnippet: tweet.text || '（图片/视频动态）',
      targetAuthorUid: tweet.author_id,
      isAnonymousPost: tweet.is_anonymous === 1,
      detailText:
        nextMult > 1
          ? `推流加权 (${nextMult}x)`
          : nextMult < 1
          ? `推流降权压制 (${nextMult}x)`
          : '恢复常态推流权重 (1.0x)'
    });
  }

  invalidateFeedCache();

  const stats = {
    likes: updated.like_count,
    views: updated.view_count,
    bookmarks: updated.bookmark_count,
    reposts: updated.repost_count,
    replies: updated.reply_count
  };

  return res.status(200).json({
    success: true,
    id: tweetId,
    trafficMultiplier: updated.traffic_multiplier != null ? Number(updated.traffic_multiplier) : 1.0,
    stats,
    likeCount: updated.like_count,
    viewCount: updated.view_count,
    bookmarkCount: updated.bookmark_count,
    repostCount: updated.repost_count,
    replyCount: updated.reply_count,
    message:
      adminAuth.isFullAdmin &&
      (likeCount !== undefined || viewCount !== undefined || bookmarkCount !== undefined)
        ? '帖子推流权重与互动数据已同步更新'
        : `推流权重已调整为 ${updated.traffic_multiplier}x`
  });
}
