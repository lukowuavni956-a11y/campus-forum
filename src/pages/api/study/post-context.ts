// src/pages/api/study/post-context.ts
import { findUserByUid } from '@server/dao/userDao';
import { canViewerSeeTweetChain, getTweetById } from '@server/dao/tweetDao';
import {
  formatBeijingTime,
  formatSafeAuthorName,
  loadLocalMediaAsDataUrl,
  parseJsonImages
} from '@server/aiService';
import { checkRateLimit } from '@server/rateLimit';
import { applyStudyCors, authenticateStudyUser } from '@server/studyCors';
import { isTweetHiddenForYhf } from '@server/yhfFilter';
import type { NextApiRequest, NextApiResponse } from 'next';

const TWEET_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export default function handler(req: NextApiRequest, res: NextApiResponse): void {
  if (applyStudyCors(req, res)) return;

  if (req.method !== 'GET') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const active = authenticateStudyUser(req, res);
  if (!active) return;

  const rate = checkRateLimit(`study_post_ctx_${active.user.uid}`, 60, 60_000);
  if (!rate.allowed) {
    res.status(429).json({
      success: false,
      error: `请求过于频繁，请 ${rate.retryAfterSeconds} 秒后再试`,
      code: 'RATE_LIMITED'
    });
    return;
  }

  const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const tweetId = String(rawId ?? '').trim();
  if (!tweetId || !TWEET_ID_RE.test(tweetId)) {
    res.status(400).json({ success: false, error: '帖子 ID 格式无效', code: 'VALIDATION_FAILED' });
    return;
  }

  const tweet = getTweetById(tweetId);
  if (!tweet || isTweetHiddenForYhf(tweet)) {
    res.status(404).json({ success: false, error: '帖子不存在或已被删除', code: 'POST_NOT_FOUND' });
    return;
  }

  const author = findUserByUid(tweet.author_id) ?? null;
  if (!canViewerSeeTweetChain(tweet, author, active.user)) {
    res.status(403).json({
      success: false,
      error: '该帖子设置了可见权限限制，您无权导入解析',
      code: 'FORBIDDEN'
    });
    return;
  }

  const rawImages = parseJsonImages(tweet.images);
  const imageDataUrls: string[] = [];
  for (const imgUrl of rawImages.slice(0, 4)) {
    const dataUrl = loadLocalMediaAsDataUrl(imgUrl);
    if (dataUrl) imageDataUrls.push(dataUrl);
  }

  res.status(200).json({
    success: true,
    post: {
      id: tweet.id,
      text: tweet.text ?? '',
      authorName: formatSafeAuthorName(tweet.author_id, tweet.is_anonymous, author),
      createdAt: formatBeijingTime(tweet.created_at),
      channel: tweet.channel ?? 'recommend',
      url: `/tweet/${tweet.id}`,
      images: imageDataUrls,
      rawImageCount: rawImages.length
    }
  });
}
