// src/pages/api/posts/[id]/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser, authenticateActiveUser } from '@server/auth';
import { isFullAdminUser, isSubAdminUser } from '@server/adminAuth';
import { findUserByUid } from '@server/dao/userDao';
import { recordSubAdminAuditLog } from '@server/dao/subAdminAuditDao';
import {
  getTweetById,
  atomicCascadeDeleteTweet,
  maskTweetToDTO,
  canViewerSeeTweetChain,
  updateTweetVisibility
} from '@server/dao/tweetDao';
import { getBatchInteractions, recordView } from '@server/dao/interactionDao';
import { invalidateFeedCache } from '@server/cache';
import { enforceAntiScraper } from '@server/rateLimit';
import { isTweetHiddenForYhf } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const { id } = req.query;
  const tweetId = Array.isArray(id) ? id[0] : id;

  if (!tweetId) {
    return res.status(400).json({ success: false, error: '缺少帖子 ID', code: 'VALIDATION_FAILED' });
  }

  if (!enforceAntiScraper(req, res, { category: 'detail', resourceId: tweetId })) {
    return;
  }

  if (req.method === 'GET') {
    const tweet = getTweetById(tweetId);
    if (!tweet || isTweetHiddenForYhf(tweet)) {
      return res.status(404).json({ success: false, error: '帖子不存在或已被删除', code: 'POST_NOT_FOUND' });
    }

    const session = getAuthenticatedUser(req);
    const author = findUserByUid(tweet.author_id);
    const viewer = session?.uid ? findUserByUid(session.uid) || null : null;

    if (!canViewerSeeTweetChain(tweet, author, viewer)) {
      return res.status(403).json({ success: false, error: '该帖子设置了局部可见权限，您无权查看', code: 'FORBIDDEN' });
    }

    if (session?.uid) {
      try {
        recordView(session.uid, tweet.id);
      } catch {}
    }

    const interactions = session?.uid
      ? getBatchInteractions(session.uid, [tweet.id]).get(tweet.id) || { liked: false, reposted: false, bookmarked: false }
      : { liked: false, reposted: false, bookmarked: false };

    const formatted = maskTweetToDTO(tweet, author, interactions, 'zh', undefined, session?.uid);
    return res.status(200).json(formatted);
  }

  if (req.method === 'PATCH' || req.method === 'PUT') {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;
    const { session, user } = auth;
    const isFullAdmin = isFullAdminUser(user);
    const isSubAdmin = isSubAdminUser(user);
    const isOwner = Boolean(session?.uid);

    const tweet = getTweetById(tweetId);
    if (!tweet || isTweetHiddenForYhf(tweet)) {
      return res.status(404).json({ success: false, error: '帖子不存在', code: 'POST_NOT_FOUND' });
    }

    const isTweetAuthor = isOwner && tweet.author_id === session.uid;
    const isCurrentlyLocked = tweet.visibility_locked === 1;

    if (!isFullAdmin && !isSubAdmin && !isTweetAuthor) {
      return res.status(403).json({
        success: false,
        error: '仅帖子发布者本人或管理员可修改可见范围',
        code: 'FORBIDDEN'
      });
    }

    const { visibility, allowedUids, lockVisibility } = req.body || {};
    const validVisibilities = ['public', 'followers', 'same_grade', 'same_class', 'custom', 'self'];
    if (!visibility || !validVisibilities.includes(visibility)) {
      return res.status(400).json({ success: false, error: '无效的可见范围选项', code: 'VALIDATION_FAILED' });
    }

    if (visibility === 'custom' && (!Array.isArray(allowedUids) || allowedUids.length === 0)) {
      return res.status(400).json({
        success: false,
        error: '选择「指定同学可见」时，请至少选择一位同学',
        code: 'VALIDATION_FAILED'
      });
    }

    // 核心安全修复：被管理员/子管理员强制设为「仅自己可见」(visibility_locked = 1) 的帖子，作者本人严禁自行调回公开或其他范围！
    if (!isFullAdmin && isTweetAuthor && isCurrentlyLocked) {
      return res.status(403).json({
        success: false,
        error: '该帖子已被管理员设为仅自己可见，作者无法自行恢复公开或修改可见范围',
        code: 'VISIBILITY_LOCKED_BY_ADMIN'
      });
    }

    let nextLockFlag = false;
    let nextLockedByUid: string | null = null;

    if (isFullAdmin) {
      // 超管修改他人帖子设为 self（或显式传入 lockVisibility: true）时锁定；设为其他范围时自动解锁
      if (visibility === 'self' && (!isTweetAuthor || lockVisibility === true)) {
        nextLockFlag = true;
        nextLockedByUid = session.uid;
      } else {
        nextLockFlag = false;
        nextLockedByUid = null;
      }
    } else if (isSubAdmin && !isTweetAuthor) {
      // 子管理员操作他人帖子权限边界校验
      const targetAuthor = findUserByUid(tweet.author_id);
      if (isFullAdminUser(targetAuthor)) {
        return res.status(403).json({
          success: false,
          error: '子管理员无权操作超级管理员发布的帖子',
          code: 'OPERATION_DENIED'
        });
      }

      if (visibility === 'self') {
        nextLockFlag = true;
        nextLockedByUid = session.uid;
      } else if (visibility === 'public' && isCurrentlyLocked) {
        // 若该帖子是由超级管理员亲自锁定的，子管理员不能越权解锁；若由子管理员锁定，允许恢复公开
        const lockerUser = tweet.visibility_locked_by
          ? findUserByUid(tweet.visibility_locked_by)
          : null;
        if (isFullAdminUser(lockerUser)) {
          return res.status(403).json({
            success: false,
            error: '该帖子由超级管理员亲自锁定，子管理员无权解除锁定',
            code: 'LOCKED_BY_SUPER_ADMIN'
          });
        }
        nextLockFlag = false;
        nextLockedByUid = null;
      } else {
        return res.status(403).json({
          success: false,
          error: '子管理员仅可将他人帖子设为「仅自己可见」或解除子管理锁定',
          code: 'SUB_ADMIN_SCOPE_LIMIT'
        });
      }
    } else {
      // 作者本人修改自己未被锁定的帖子：不打管理锁标记
      nextLockFlag = false;
      nextLockedByUid = null;
    }

    const updated = updateTweetVisibility(
      tweetId,
      visibility,
      Array.isArray(allowedUids) ? allowedUids.map(String) : [],
      {
        lockVisibility: nextLockFlag,
        lockedByUid: nextLockedByUid
      }
    );

    if (!updated) {
      return res.status(500).json({ success: false, error: '更新可见范围失败', code: 'INTERNAL_SERVER_ERROR' });
    }

    if (!isFullAdmin && isSubAdmin && !isTweetAuthor) {
      recordSubAdminAuditLog({
        operator: user,
        actionType: visibility === 'self' ? 'LOCK_SELF' : 'UNLOCK_SELF',
        actionLabel:
          visibility === 'self'
            ? '将帖子设为仅自己可见（锁定）'
            : '解除帖子仅自己可见（恢复公开）',
        targetTweetId: tweetId,
        targetTweetSnippet: tweet.text || '（图片/视频动态）',
        targetAuthorUid: tweet.author_id,
        isAnonymousPost: tweet.is_anonymous === 1,
        detailText:
          visibility === 'self'
            ? `原可见状态：${tweet.visibility || 'public'} → 仅自己可见（作者不可自行调回）`
            : '已解除子管理员可见性锁定并恢复公开'
      });
    }

    invalidateFeedCache();

    const author = findUserByUid(updated.author_id);
    const formatted = maskTweetToDTO(updated, author, undefined, 'zh', undefined, session.uid);

    return res.status(200).json({
      success: true,
      visibility: updated.visibility || 'public',
      visibilityLocked: Boolean(updated.visibility_locked === 1),
      post: formatted
    });
  }

  if (req.method === 'DELETE') {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;
    const { session, user } = auth;
    // 严格仅限超级管理员或帖子作者本人删帖，子管理员不可删他人帖子
    const isFullAdmin = isFullAdminUser(user);

    const tweet = getTweetById(tweetId);
    if (!tweet || isTweetHiddenForYhf(tweet)) {
      return res.status(404).json({ success: false, error: '帖子不存在', code: 'POST_NOT_FOUND' });
    }

    if (!isFullAdmin && tweet.author_id !== session.uid) {
      return res.status(403).json({ success: false, error: '无权删除他人帖子', code: 'FORBIDDEN' });
    }

    const result = atomicCascadeDeleteTweet(tweetId, session.uid, isFullAdmin);
    if (!result.success) {
      return res.status(500).json({ success: false, error: result.errorMessage || '删除帖子失败', code: result.errorCode || 'INTERNAL_SERVER_ERROR' });
    }

    invalidateFeedCache();

    return res.status(200).json({ success: true, message: '帖子已成功删除' });
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
}
