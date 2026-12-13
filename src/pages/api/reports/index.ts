// src/pages/api/reports/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { getDb } from '@server/db';
import { getTweetById, canViewerSeeTweetChain } from '@server/dao/tweetDao';
import { findUserByUid } from '@server/dao/userDao';
import {
  createReport,
  findRecentDuplicateReport,
  isValidReportCategory,
  REPORT_CATEGORY_LABELS,
  updateReportAfterAI
} from '@server/dao/reportDao';
import { isProtectedAdminUser, isSystemBotAccount } from '@server/adminAuth';
import { isOfficialAiBotUid } from '@server/seed';
import { consumeForumAiQuota } from '@server/aiQuota';
import { evaluateReportWithAI } from '@server/aiService';
import { enforceAntiScraper } from '@server/rateLimit';
import { isTweetHiddenForYhf } from '@server/yhfFilter';

function resolveRootId(startId: string): string {
  const db = getDb();
  const stmt = db.prepare('SELECT id, parent_id FROM tweets WHERE id = ? LIMIT 1');
  let curr: string | null = startId;
  let root = startId;
  let depth = 0;
  while (curr && depth < 30) {
    const row = stmt.get(curr) as { id: string; parent_id: string | null } | undefined;
    if (!row) break;
    root = row.id;
    if (!row.parent_id) break;
    curr = row.parent_id;
    depth++;
  }
  return root;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  if (!enforceAntiScraper(req, res, { category: 'write', maxPerMinute: 15 })) {
    return;
  }

  const auth = authenticateActiveUser(req, res, { checkMuted: false });
  if (!auth) return;
  const { user: reporter } = auth;

  try {
    const { tweetId, category, detail } = req.body || {};
    const cleanTweetId = typeof tweetId === 'string' ? tweetId.trim() : '';
    const cleanDetail = typeof detail === 'string' ? detail.trim().slice(0, 500) : '';

    if (!cleanTweetId) {
      return res.status(400).json({ success: false, error: '缺少举报目标内容 ID' });
    }

    if (!isValidReportCategory(category)) {
      return res.status(400).json({
        success: false,
        error: '请选择有效的举报原因（侵犯肖像、色情内容、政治敏感、其他原因）'
      });
    }

    if (category === 'other' && cleanDetail.length < 2) {
      return res.status(400).json({
        success: false,
        error: '选择「其他原因」时，请简要填写具体违规说明'
      });
    }

    const targetTweet = getTweetById(cleanTweetId);
    if (!targetTweet || isTweetHiddenForYhf(targetTweet)) {
      return res.status(404).json({ success: false, error: '该帖子或评论不存在或已被删除' });
    }

    const targetAuthor = findUserByUid(targetTweet.author_id);
    if (!canViewerSeeTweetChain(targetTweet, targetAuthor, reporter)) {
      return res.status(404).json({ success: false, error: '该帖子或评论不存在或已被删除' });
    }

    if (targetTweet.author_id === reporter.uid) {
      return res.status(400).json({ success: false, error: '不能举报自己发布的内容' });
    }

    const duplicate = findRecentDuplicateReport(reporter.uid, cleanTweetId, 10 * 60 * 1000);
    if (duplicate) {
      return res.status(429).json({
        success: false,
        error: '您近期已举报过该内容，举报已推送至管理员处理，请勿重复提交'
      });
    }

    let snapshotImages: string[] = [];
    try {
      const parsed = JSON.parse(targetTweet.images || '[]');
      if (Array.isArray(parsed)) {
        snapshotImages = parsed
          .map((it: any) => (typeof it === 'string' ? it : it?.src || ''))
          .filter(Boolean);
      }
    } catch {}

    const rootTweetId = targetTweet.parent_id
      ? resolveRootId(targetTweet.parent_id)
      : targetTweet.id;

    const created = createReport({
      tweetId: targetTweet.id,
      rootTweetId,
      isComment: Boolean(targetTweet.parent_id),
      targetAuthorId: targetTweet.author_id,
      reporterId: reporter.uid,
      category,
      detail: cleanDetail,
      tweetSnapshotText: targetTweet.text || '',
      tweetSnapshotImages: snapshotImages
    });

    const isProtectedTarget =
      !targetAuthor ||
      isProtectedAdminUser(targetAuthor) ||
      isSystemBotAccount(targetAuthor) ||
      targetTweet.author_id === '10000001' ||
      isOfficialAiBotUid(targetTweet.author_id);

    const RECENT_TARGET_AI_REVIEW_WINDOW_MS = 15 * 60 * 1000;
    const recentTargetReviewed = !isProtectedTarget
      ? (getDb()
          .prepare(
            `SELECT id FROM reports
             WHERE tweet_id = ?
               AND id != ?
               AND ai_verdict IS NOT NULL
               AND ai_confidence > 0
               AND created_at >= ?
             LIMIT 1`
          )
          .get(targetTweet.id, created.id, Date.now() - RECENT_TARGET_AI_REVIEW_WINDOW_MS) as
          | { id: string }
          | undefined)
      : undefined;

    let aiResult: Awaited<ReturnType<typeof evaluateReportWithAI>>;
    let aiSkippedByQuota = false;

    if (recentTargetReviewed) {
      aiSkippedByQuota = true;
      aiResult = {
        status: 'PENDING_HUMAN',
        aiVerdict: 'UNCERTAIN',
        aiConfidence: 0,
        aiActions: [],
        aiReason: '该内容近期已完成 AI 初审，本条举报已直接汇总至管理员人工队列复核。'
      };
      updateReportAfterAI(created.id, {
        status: 'PENDING_HUMAN',
        aiVerdict: 'UNCERTAIN',
        aiConfidence: 0,
        aiActions: [],
        aiReason: aiResult.aiReason
      });
    } else if (!isProtectedTarget) {
      const reportAiQuota = consumeForumAiQuota(reporter, 'report_review');
      if (!reportAiQuota.allowed) {
        aiSkippedByQuota = true;
        aiResult = {
          status: 'PENDING_HUMAN',
          aiVerdict: 'UNCERTAIN',
          aiConfidence: 0,
          aiActions: [],
          aiReason: `触发举报 AI 自动初审频次保护（${reportAiQuota.reasonCode}），已直接转交管理员人工队列复核。`
        };
        updateReportAfterAI(created.id, {
          status: 'PENDING_HUMAN',
          aiVerdict: 'UNCERTAIN',
          aiConfidence: 0,
          aiActions: [],
          aiReason: aiResult.aiReason
        });
      } else {
        aiResult = await evaluateReportWithAI(created.id);
      }
    } else {
      aiResult = await evaluateReportWithAI(created.id);
    }

    let userNotice = '举报已提交并推送给管理员。';
    if (aiSkippedByQuota) {
      userNotice = '举报已收到！当前已为您直接转交论坛管理员人工复核队列。';
    } else if (aiResult.status === 'AI_ACTIONED') {
      const actionLabels: string[] = [];
      if (aiResult.aiActions.includes('set_self')) actionLabels.push('设为仅自己可见');
      if (aiResult.aiActions.includes('mute_author')) actionLabels.push('禁言作者');
      userNotice = `AI 审核判定违规，已自动执行「${actionLabels.join(' + ')}」，并已同步推送给管理员复核。`;
    } else if (aiResult.status === 'PENDING_HUMAN') {
      userNotice = '举报已收到！该情况需进一步核实，AI 已转交论坛管理员人工裁决。';
    } else {
      userNotice = '举报已收到！AI 初审暂未发现明显违规，已同步推送给管理员人工复查。';
    }

    return res.status(201).json({
      success: true,
      reportId: created.id,
      category,
      categoryLabel: REPORT_CATEGORY_LABELS[category],
      status: aiResult.status,
      aiActions: aiResult.aiActions,
      aiSkippedByQuota,
      message: userNotice
    });
  } catch (error: any) {
    console.error('[POST /api/reports] error:', error);
    return res.status(500).json({
      success: false,
      error: '提交举报失败，请稍后重试',
      code: 'INTERNAL_SERVER_ERROR'
    });
  }
}
