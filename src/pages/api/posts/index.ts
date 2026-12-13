// src/pages/api/posts/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  getAuthenticatedUser,
  authenticateActiveUser,
  resolveUserVerification
} from '@server/auth';
import {
  STANDARD_API_POST_MAX_LIMIT,
  STANDARD_POST_CHAR_LIMIT,
  VERIFIED_POST_CHAR_LIMIT
} from '@lib/post-limits';
import {
  createTweet,
  getTweetById,
  maskTweetToDTO,
  canViewerSeeTweetChain,
  resolveReplyVisibilityFromParent
} from '@server/dao/tweetDao';
import { findUserByUid } from '@server/dao/userDao';
import { recordBatchImpressions } from '@server/dao/interactionDao';
import { getForYouFeed, getFollowingFeed, invalidateFeedCache } from '@server/recommendation';
import { sanitizeMediaOrWebUrl, enforceAntiScraper, getClientIp } from '@server/rateLimit';
import { checkPostSpamGuard, extractClientDeviceContext } from '@server/ipBan';
import { checkForumAiQuota } from '@server/aiQuota';
import { doesTextMentionJw, maybeTriggerJwCommentReply } from '@server/aiService';
import { doesTextMentionYhf, maybeTriggerYhfCommentReply } from '@server/aiyu/yhfService';
import { isTweetHiddenForYhf } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === 'GET') {
    return handleGetFeed(req, res);
  }
  if (req.method === 'POST') {
    return handleCreatePost(req, res);
  }
  return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
}

export { invalidateFeedCache };

/**
 * 处理帖子流获取 (委托给高性能混合推荐引擎)
 */
async function handleGetFeed(req: NextApiRequest, res: NextApiResponse) {
  try {
    const searchQuery = req.query.q as string | undefined;
    if (
      !enforceAntiScraper(req, res, {
        category: searchQuery ? 'search' : 'feed'
      })
    ) {
      return;
    }

    const tab = (req.query.tab as string) || 'for-you';
    const explicitChannel = req.query.channel as string | undefined;
    const subChannelTabs = ['campus_news', 'make_friends', 'confession_wall'];
    const resolvedChannel =
      explicitChannel && subChannelTabs.includes(explicitChannel)
        ? explicitChannel
        : subChannelTabs.includes(tab)
        ? tab
        : undefined;
    const rawLimit = parseInt(req.query.limit as string) || 25;
    const offset = req.query.offset !== undefined ? Math.max(0, parseInt(req.query.offset as string) || 0) : undefined;
    const cursor = req.query.cursor ? parseInt(req.query.cursor as string) : undefined;
    const authorId = req.query.authorId as string | undefined;
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true' || Boolean(req.query._t);
    const rawSeed = req.query.seed !== undefined ? parseInt(req.query.seed as string, 10) : NaN;
    const seed = Number.isFinite(rawSeed) ? rawSeed : undefined;
    const rawSessionTs = req.query.sessionTs !== undefined ? parseInt(req.query.sessionTs as string, 10) : NaN;
    const sessionTs = Number.isFinite(rawSessionTs) && rawSessionTs > 0 ? rawSessionTs : undefined;
    const rawReduceDup = req.query.reduceDup as string | undefined;
    const reduceDuplicate =
      rawReduceDup === '1' || rawReduceDup === 'true'
        ? true
        : rawReduceDup === '0' || rawReduceDup === 'false'
        ? false
        : undefined;

    const rawSeenHeader = req.headers['x-seen-posts'];
    const seenStr = Array.isArray(rawSeenHeader) ? rawSeenHeader[0] : rawSeenHeader || '';
    const clientSeenIds = seenStr
      ? seenStr
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && s.length <= 64)
          .slice(0, 220)
      : [];

    // 严格限制单次拉取条数上限为 50（原为 500，极易被爬虫利用单次拉空全库）
    const limit = Math.min(Math.max(1, rawLimit), 50);

    const session = getAuthenticatedUser(req);

    // 反批量爬虫深翻页保护：未登录访客最多翻阅前 80 条动态，防止匿名脚本全量翻页抓取
    if (!session?.uid && typeof offset === 'number' && offset >= 80) {
      return res.status(401).json({
        success: false,
        error: '请先登录校园账号以继续浏览更多历史动态',
        code: 'AUTH_REQUIRED_FOR_DEEP_PAGINATION',
        posts: [],
        nextCursor: null
      });
    }

    let jsonStr: string;
    if (tab === 'following') {
      jsonStr = await getFollowingFeed({ viewerUid: session?.uid, limit, offset, cursor, forceRefresh });
    } else {
      jsonStr = await getForYouFeed({
        viewerUid: session?.uid,
        limit,
        offset,
        cursor,
        authorId,
        channel: resolvedChannel,
        searchQuery,
        forceRefresh,
        seed,
        sessionTs,
        clientSeenIds,
        reduceDuplicate
      });
    }

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(jsonStr);
  } catch (error: any) {
    console.error('Feed retrieval error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}

/**
 * 处理发布帖子 (支持公开、局部可见与克制匿名模式，内置封禁与禁言合规拦截)
 */
async function handleCreatePost(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (!enforceAntiScraper(req, res, { category: 'write', maxPerMinute: 25 })) {
      return;
    }
    const auth = authenticateActiveUser(req, res, { checkMuted: true });
    if (!auth) return;
    const { user: author } = auth;

    const { text, images, isAnonymous, parentId, quoteId, tags, channel, visibility, allowedUids } = req.body || {};

    let parentTweetForReply: ReturnType<typeof getTweetById> = null;
    if (parentId) {
      const parentTweet = getTweetById(String(parentId));
      if (!parentTweet || isTweetHiddenForYhf(parentTweet)) {
        return res.status(404).json({
          success: false,
          error: '原帖不存在或已被删除',
          code: 'POST_NOT_FOUND'
        });
      }
      const parentAuthor = findUserByUid(parentTweet.author_id);
      if (!canViewerSeeTweetChain(parentTweet, parentAuthor, author)) {
        return res.status(403).json({
          success: false,
          error: '您无权查看或评论该局部可见帖子',
          code: 'FORBIDDEN'
        });
      }
      parentTweetForReply = parentTweet;
    }

    if (quoteId) {
      const quotedTweet = getTweetById(String(quoteId));
      if (!quotedTweet || isTweetHiddenForYhf(quotedTweet)) {
        return res.status(404).json({
          success: false,
          error: '转发的原帖不存在或已被删除',
          code: 'POST_NOT_FOUND'
        });
      }
      const quotedAuthor = findUserByUid(quotedTweet.author_id);
      if (!canViewerSeeTweetChain(quotedTweet, quotedAuthor, author)) {
        return res.status(403).json({
          success: false,
          error: '您无权引用转发该局部可见帖子',
          code: 'FORBIDDEN'
        });
      }
    }

    const trimmedText = typeof text === 'string' ? text.trim() : '';
    const imagesArr = Array.isArray(images) ? images : [];

    const isAdminAuthor =
      author.is_admin === 1 ||
      String(author.account || '').toLowerCase() === 'admin' ||
      author.uid === '10000001';
    const isVerifiedAuthor = Boolean(
      resolveUserVerification(author).verified || isAdminAuthor
    );
    const maxPostChars = isVerifiedAuthor
      ? VERIFIED_POST_CHAR_LIMIT
      : STANDARD_API_POST_MAX_LIMIT;

    // 分级长度限制校验：认证用户大幅提升至 5,000 字长文
    if (typeof text === 'string' && text.length > maxPostChars) {
      return res.status(400).json({
        success: false,
        error: isVerifiedAuthor
          ? `帖子内容超过认证长文上限（最多 ${VERIFIED_POST_CHAR_LIMIT.toLocaleString()} 字）`
          : `帖子内容超过最大长度限制（普通用户上限 ${STANDARD_POST_CHAR_LIMIT} 字，认证用户可发布 ${VERIFIED_POST_CHAR_LIMIT.toLocaleString()} 字长文）`,
        code: 'VALIDATION_FAILED',
        maxLength: maxPostChars
      });
    }

    // 规范化并严格白名单校验图片/视频地址列表（仅允许站内安全上传路径）
    const sanitizedImages: string[] = imagesArr
      .slice(0, 9)
      .map((item: any) => {
        const raw = typeof item === 'string' ? item : item && typeof item === 'object' ? item.src : '';
        return sanitizeMediaOrWebUrl(raw, { allowExternalHttp: false, maxLength: 256 }) || '';
      })
      .filter(Boolean);

    // 空内容校验：正文与有效媒体附件不得同时为空
    if (trimmedText.length === 0 && sanitizedImages.length === 0) {
      return res.status(400).json({
        success: false,
        error: '帖子正文或图片附件不能为空',
        code: 'EMPTY_POST'
      });
    }

    const clientIp = getClientIp(req);
    const deviceCtx = extractClientDeviceContext(req, res);
    const spamGuard = checkPostSpamGuard({
      uid: author.uid,
      rawIp: clientIp,
      deviceCtx,
      text: trimmedText,
      hasMedia: sanitizedImages.length > 0,
      userCreatedAt: author.created_at || 0,
      isAdmin: isAdminAuthor
    });
    if (!spamGuard.allowed) {
      return res.status(spamGuard.status || 429).json({
        success: false,
        error: spamGuard.error || '发送内容过于频繁，请稍后再试',
        code: spamGuard.code || 'SPAM_BLOCKED'
      });
    }

    const validVisibilities = ['public', 'followers', 'same_grade', 'same_class', 'custom', 'self'];
    const requestedVisibility = validVisibilities.includes(visibility) ? visibility : 'public';
    const requestedAllowedUids = Array.isArray(allowedUids) ? allowedUids.map(String) : [];

    const resolvedReplyVis = parentTweetForReply
      ? resolveReplyVisibilityFromParent(
          parentTweetForReply,
          author.uid,
          requestedVisibility,
          requestedAllowedUids
        )
      : { visibility: requestedVisibility, allowedUids: requestedAllowedUids };

    const validChannels = ['recommend', 'campus_news', 'make_friends', 'confession_wall'];
    const safeChannel =
      !parentId && typeof channel === 'string' && validChannels.includes(channel)
        ? channel
        : 'recommend';

    const isAnon = !!isAnonymous;
    const rawAnonPubKey =
      isAnon && typeof req.body?.anonPublicKey === 'string'
        ? req.body.anonPublicKey.trim()
        : null;
    const tweet = createTweet({
      authorId: author.uid,
      authorIp: clientIp,
      authorDeviceId: deviceCtx.deviceId || null,
      authorHwFp: deviceCtx.hwFp || null,
      text: typeof text === 'string' ? text : null, // 保留原始内容(含换行、Emoji、特殊字符)
      images: sanitizedImages,
      isAnonymous: isAnon,
      anonPublicKey: rawAnonPubKey || null,
      parentId: parentId || null,
      quoteId: quoteId || null,
      tags: Array.isArray(tags) ? tags : [],
      channel: safeChannel,
      visibility: resolvedReplyVis.visibility,
      allowedUids: resolvedReplyVis.allowedUids
    });

    const formattedPost = maskTweetToDTO(
      tweet,
      author,
      { liked: false, reposted: false, bookmarked: false },
      'zh',
      undefined,
      author.uid
    );

    if (parentId) {
      recordBatchImpressions(author.uid, [String(parentId)], [String(parentId)]);
    }

    invalidateFeedCache();

    const mentionsJw = doesTextMentionJw(tweet.text);
    let jwTriggered = false;
    let jwRateLimited = false;
    let jwRateLimitMessage: string | undefined;
    if (mentionsJw) {
      const jwQuota = checkForumAiQuota(author, 'jw_reply');
      if (jwQuota.allowed) {
        jwTriggered = true;
        void maybeTriggerJwCommentReply(tweet.id);
      } else {
        jwRateLimited = true;
        jwRateLimitMessage = jwQuota.message;
      }
    }
    const yhfTriggered = doesTextMentionYhf(tweet.text);
    if (yhfTriggered) {
      void maybeTriggerYhfCommentReply(tweet.id);
    }

    return res.status(201).json({
      success: true,
      jwTriggered,
      ...(jwRateLimited ? { jwRateLimited: true, jwRateLimitMessage } : {}),
      yhfTriggered,
      post: formattedPost,
      ...formattedPost
    });
  } catch (error: any) {
    console.error('Post creation error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
