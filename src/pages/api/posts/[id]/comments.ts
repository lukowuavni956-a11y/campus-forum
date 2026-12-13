// src/pages/api/posts/[id]/comments.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser, resolveUserVerification } from '@server/auth';
import {
  STANDARD_COMMENT_CHAR_LIMIT,
  VERIFIED_COMMENT_CHAR_LIMIT
} from '@lib/post-limits';
import { findUserByUid } from '@server/dao/userDao';
import {
  getTweetById,
  createTweet,
  maskTweetToDTO,
  canViewerSeeTweetChain,
  resolveReplyVisibilityFromParent
} from '@server/dao/tweetDao';
import { recordBatchImpressions } from '@server/dao/interactionDao';
import { invalidateFeedCache } from '@server/cache';
import { sanitizeMediaOrWebUrl, enforceAntiScraper, getClientIp } from '@server/rateLimit';
import { checkPostSpamGuard, extractClientDeviceContext } from '@server/ipBan';
import { checkForumAiQuota } from '@server/aiQuota';
import { doesTextMentionJw, maybeTriggerJwCommentReply } from '@server/aiService';
import { doesTextMentionYhf, maybeTriggerYhfCommentReply } from '@server/aiyu/yhfService';
import { isTweetHiddenForYhf } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  if (!enforceAntiScraper(req, res, { category: 'write', maxPerMinute: 30 })) {
    return;
  }

  // 强合规拦截：封禁熔断 (403 USER_BANNED) 与禁言熔断 (403 USER_MUTED)
  const auth = authenticateActiveUser(req, res, { checkMuted: true });
  if (!auth) return;
  const { user } = auth;

  const { id } = req.query;
  const parentId = Array.isArray(id) ? id[0] : id;
  if (!parentId) {
    return res.status(400).json({ success: false, error: '缺少目标帖子 ID', code: 'VALIDATION_FAILED' });
  }

  const parentTweet = getTweetById(parentId);
  if (!parentTweet || isTweetHiddenForYhf(parentTweet)) {
    return res.status(404).json({ success: false, error: '目标帖子不存在或已被删除', code: 'POST_NOT_FOUND' });
  }

  const parentAuthor = findUserByUid(parentTweet.author_id);
  if (!canViewerSeeTweetChain(parentTweet, parentAuthor, user)) {
    return res.status(403).json({ success: false, error: '您无权查看或评论该局部可见帖子', code: 'FORBIDDEN' });
  }

  recordBatchImpressions(user.uid, [parentTweet.id], [parentTweet.id]);

  const { text, images, isAnonymous } = req.body || {};
  const trimmedText = typeof text === 'string' ? text.trim() : '';
  const rawImages = Array.isArray(images) ? images : [];
  const imagesArr = rawImages
    .map((item: any) => {
      const raw = typeof item === 'string' ? item : item && typeof item === 'object' ? item.src : '';
      return sanitizeMediaOrWebUrl(raw, { allowExternalHttp: false, maxLength: 256 }) || '';
    })
    .filter(Boolean);

  if (trimmedText.length === 0 && imagesArr.length === 0) {
    return res.status(400).json({ success: false, error: '评论内容不能为空', code: 'EMPTY_COMMENT' });
  }

  const isAdminUser =
    user.is_admin === 1 ||
    String(user.account || '').toLowerCase() === 'admin' ||
    user.uid === '10000001';
  const isVerifiedCommenter = Boolean(
    resolveUserVerification(user).verified || isAdminUser
  );
  const maxCommentChars = isVerifiedCommenter
    ? VERIFIED_COMMENT_CHAR_LIMIT
    : STANDARD_COMMENT_CHAR_LIMIT;

  if (trimmedText.length > maxCommentChars) {
    return res.status(400).json({
      success: false,
      error: isVerifiedCommenter
        ? `评论内容过长（认证用户最大 ${VERIFIED_COMMENT_CHAR_LIMIT.toLocaleString()} 字）`
        : `评论内容过长（普通用户最大 ${STANDARD_COMMENT_CHAR_LIMIT} 字，认证用户可发布 ${VERIFIED_COMMENT_CHAR_LIMIT.toLocaleString()} 字）`,
      code: 'VALIDATION_FAILED',
      maxLength: maxCommentChars
    });
  }

  const clientIp = getClientIp(req);
  const deviceCtx = extractClientDeviceContext(req, res);
  const spamGuard = checkPostSpamGuard({
    uid: user.uid,
    rawIp: clientIp,
    deviceCtx,
    text: trimmedText,
    hasMedia: imagesArr.length > 0,
    userCreatedAt: user.created_at || 0,
    isAdmin: isAdminUser
  });
  if (!spamGuard.allowed) {
    return res.status(spamGuard.status || 429).json({
      success: false,
      error: spamGuard.error || '发表评论过于频繁，请稍后再试',
      code: spamGuard.code || 'SPAM_BLOCKED'
    });
  }

  const replyVis = resolveReplyVisibilityFromParent(parentTweet, user.uid);

  const rawAnonPubKey =
    isAnonymous && typeof req.body?.anonPublicKey === 'string'
      ? req.body.anonPublicKey.trim()
      : null;

  const comment = createTweet({
    authorId: user.uid,
    authorIp: clientIp,
    authorDeviceId: deviceCtx.deviceId || null,
    authorHwFp: deviceCtx.hwFp || null,
    text: trimmedText,
    images: imagesArr,
    parentId: parentTweet.id,
    isAnonymous: !!isAnonymous,
    anonPublicKey: rawAnonPubKey || null,
    visibility: replyVis.visibility,
    allowedUids: replyVis.allowedUids
  });

  const formatted = maskTweetToDTO(comment, user, { liked: false, reposted: false, bookmarked: false }, 'zh', undefined, user.uid);

  invalidateFeedCache();

  const mentionsJw = doesTextMentionJw(comment.text);
  let jwTriggered = false;
  let jwRateLimited = false;
  let jwRateLimitMessage: string | undefined;
  if (mentionsJw) {
    const jwQuota = checkForumAiQuota(user, 'jw_reply');
    if (jwQuota.allowed) {
      jwTriggered = true;
      void maybeTriggerJwCommentReply(comment.id);
    } else {
      jwRateLimited = true;
      jwRateLimitMessage = jwQuota.message;
    }
  }
  const yhfTriggered = doesTextMentionYhf(comment.text);
  if (yhfTriggered) {
    void maybeTriggerYhfCommentReply(comment.id);
  }

  return res.status(201).json({
    success: true,
    jwTriggered,
    ...(jwRateLimited ? { jwRateLimited: true, jwRateLimitMessage } : {}),
    yhfTriggered,
    comment: formatted,
    post: formatted,
    ...formatted
  });
}
