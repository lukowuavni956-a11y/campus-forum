// src/pages/api/admin/reports/[id].ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin, isProtectedAdminUser, isSystemBotAccount } from '@server/adminAuth';
import {
  getReportById,
  resolveReportByAdmin,
  getAdminReportCounts
} from '@server/dao/reportDao';
import {
  getTweetById,
  updateTweetVisibility,
  adminDeleteTweet
} from '@server/dao/tweetDao';
import { findUserByUid, setMuteStatus } from '@server/dao/userDao';
import { isOfficialAiBotUid } from '@server/seed';
import { invalidateFeedCache } from '@server/cache';
import { isReportHiddenForYhf, isTweetHiddenForYhf } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  const { id } = req.query;
  const reportId = Array.isArray(id) ? id[0] : id;
  if (!reportId) {
    return res.status(400).json({ success: false, error: '缺少举报记录 ID' });
  }

  const report = getReportById(reportId);
  if (!report || isReportHiddenForYhf(report)) {
    return res.status(404).json({ success: false, error: '举报记录不存在' });
  }

  const { action, note } = req.body || {};
  const adminNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';

  const rawTweet = getTweetById(report.tweet_id);
  const tweet = rawTweet && !isTweetHiddenForYhf(rawTweet) ? rawTweet : null;
  const targetAuthor =
    findUserByUid(report.target_author_id) ||
    (tweet?.author_id && tweet.author_id !== report.target_author_id
      ? findUserByUid(tweet.author_id)
      : null);

  const isProtectedAuthor = Boolean(
    isProtectedAdminUser(targetAuthor) ||
      isSystemBotAccount(targetAuthor) ||
      report.target_author_id === '10000001' ||
      isOfficialAiBotUid(report.target_author_id) ||
      (tweet?.author_id &&
        (tweet.author_id === '10000001' || isOfficialAiBotUid(tweet.author_id)))
  );

  const isPunishmentAction =
    action === 'mute_author' ||
    action === 'set_self' ||
    action === 'set_self_and_mute' ||
    action === 'delete_post';

  if (isProtectedAuthor && isPunishmentAction) {
    return res.status(403).json({
      success: false,
      code: 'OPERATION_DENIED',
      error: '不能对系统管理员或官方系统账号执行该处罚操作'
    });
  }

  try {
    let status: 'HUMAN_ACTIONED' | 'HUMAN_DISMISSED' = 'HUMAN_ACTIONED';
    let actionSummary = '';

    switch (action) {
      case 'set_self': {
        if (tweet) {
          updateTweetVisibility(tweet.id, 'self', [], {
            lockVisibility: true,
            lockedByUid: adminAuth.user.uid
          });
        }
        actionSummary = '人工设为仅自己可见';
        status = 'HUMAN_ACTIONED';
        break;
      }
      case 'mute_author': {
        if (isProtectedAuthor) {
          return res.status(403).json({
            success: false,
            code: 'OPERATION_DENIED',
            error: '不能对系统管理员或官方系统账号执行该处罚操作'
          });
        }
        setMuteStatus(report.target_author_id, true);
        actionSummary = '人工禁言作者';
        status = 'HUMAN_ACTIONED';
        break;
      }
      case 'set_self_and_mute': {
        if (tweet) {
          updateTweetVisibility(tweet.id, 'self', [], {
            lockVisibility: true,
            lockedByUid: adminAuth.user.uid
          });
        }
        if (!isProtectedAuthor) {
          setMuteStatus(report.target_author_id, true);
          actionSummary = '人工设为仅自己可见 + 禁言作者';
        } else {
          actionSummary = '人工设为仅自己可见';
        }
        status = 'HUMAN_ACTIONED';
        break;
      }
      case 'delete_post': {
        if (tweet) {
          adminDeleteTweet(tweet.id);
        }
        actionSummary = '人工删除违规内容';
        status = 'HUMAN_ACTIONED';
        break;
      }
      case 'restore': {
        if (tweet) {
          updateTweetVisibility(tweet.id, 'public', [], {
            lockVisibility: false,
            lockedByUid: null
          });
        }
        if (!isProtectedAuthor && targetAuthor) {
          setMuteStatus(report.target_author_id, false);
        }
        actionSummary = '人工撤销处置（恢复公开并解除禁言）';
        status = 'HUMAN_DISMISSED';
        break;
      }
      case 'dismiss': {
        actionSummary = '人工驳回举报（判定正常）';
        status = 'HUMAN_DISMISSED';
        break;
      }
      default:
        return res.status(400).json({ success: false, error: '不支持的审核处置动作' });
    }

    const updated = resolveReportByAdmin(report.id, {
      status,
      adminAction: actionSummary,
      adminNote,
      resolvedBy: adminAuth.user.account || adminAuth.user.uid
    });

    invalidateFeedCache();

    return res.status(200).json({
      success: true,
      report: updated,
      actionSummary,
      counts: getAdminReportCounts()
    });
  } catch (err: any) {
    console.error('[POST /api/admin/reports/[id]] error:', err);
    return res.status(500).json({
      success: false,
      error: '执行审核操作失败'
    });
  }
}
