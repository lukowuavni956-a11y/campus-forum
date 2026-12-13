// src/pages/api/admin/posts/[id]/mute-author.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  requireAdminOrSubAdmin,
  isProtectedAdminUser,
  isSubAdminUser,
  isSystemBotAccount
} from '@server/adminAuth';
import { getTweetById } from '@server/dao/tweetDao';
import { findUserByUid, setMuteStatus } from '@server/dao/userDao';
import { recordSubAdminAuditLog } from '@server/dao/subAdminAuditDao';
import { invalidateFeedCache } from '@server/cache';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const adminAuth = requireAdminOrSubAdmin(req, res);
  if (!adminAuth) return;

  const { id } = req.query;
  const tweetId = Array.isArray(id) ? id[0] : id;
  if (!tweetId) {
    return res.status(400).json({ success: false, error: '缺少目标帖子 ID', code: 'VALIDATION_FAILED' });
  }
  const { isMuted = true } = req.body || {};

  const tweet = getTweetById(tweetId);
  if (!tweet) {
    return res.status(404).json({ success: false, error: '帖子不存在或已被删除', code: 'POST_NOT_FOUND' });
  }

  const realAuthorUid = tweet.author_id;
  const realAuthor = findUserByUid(realAuthorUid);
  if (!realAuthor) {
    return res.status(404).json({ success: false, error: '帖子作者不存在', code: 'USER_NOT_FOUND' });
  }

  if (isProtectedAdminUser(realAuthor)) {
    return res.status(403).json({ success: false, error: '禁止对系统超级管理员执行禁言', code: 'OPERATION_DENIED' });
  }

  if (isSystemBotAccount(realAuthor)) {
    return res.status(403).json({ success: false, error: '禁止对系统内置智能体账号执行禁言', code: 'OPERATION_DENIED' });
  }

  if (!adminAuth.isFullAdmin) {
    if (realAuthor.uid === adminAuth.user.uid) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权修改自身的禁言状态',
        code: 'OPERATION_DENIED'
      });
    }
    if (isSubAdminUser(realAuthor)) {
      return res.status(403).json({
        success: false,
        error: '子管理员无权禁言或操作其他子管理员',
        code: 'OPERATION_DENIED'
      });
    }
  }

  const updated = setMuteStatus(realAuthorUid, !!isMuted);
  if (!updated) {
    return res.status(500).json({ success: false, error: '更新禁言状态失败', code: 'INTERNAL_SERVER_ERROR' });
  }

  if (!adminAuth.isFullAdmin) {
    recordSubAdminAuditLog({
      operator: adminAuth.user,
      actionType: isMuted ? 'MUTE_AUTHOR' : 'UNMUTE_AUTHOR',
      actionLabel: isMuted ? '禁言帖子作者' : '解除帖子作者禁言',
      targetTweetId: tweetId,
      targetTweetSnippet: tweet.text || '（图片/视频动态）',
      targetAuthorUid: realAuthorUid,
      isAnonymousPost: tweet.is_anonymous === 1,
      detailText: isMuted
        ? tweet.is_anonymous === 1
          ? '针对匿名动态穿透禁言作者（子管理员端已脱敏）'
          : `禁言账号 @${realAuthor.account}`
        : `解除 @${realAuthor.account} 的禁言限制`
    });
  }

  invalidateFeedCache();

  const safeTargetUid =
    !adminAuth.isFullAdmin && tweet.is_anonymous === 1 ? 'anon' : realAuthorUid;

  return res.status(200).json({
    success: true,
    tweetId,
    targetUid: safeTargetUid,
    isMuted: !!isMuted,
    message: isMuted ? '已成功对该帖子作者执行禁言' : '已解除该帖子作者禁言'
  });
}
