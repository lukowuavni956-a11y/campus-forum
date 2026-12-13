// src/lib/server/dao/reportDao.ts
import crypto from 'crypto';
import { getDb } from '../db';
import {
  isYhfBotHidden,
  buildExcludeYhfReportSql,
  isReportHiddenForYhf,
  isTweetIdHiddenForYhf
} from '../yhfFilter';

export type ReportCategory = 'portrait' | 'porn' | 'politics' | 'other';

export type ReportStatus =
  | 'PENDING'
  | 'PENDING_HUMAN'
  | 'AI_ACTIONED'
  | 'AI_DISMISSED'
  | 'HUMAN_ACTIONED'
  | 'HUMAN_DISMISSED';

export type AiAllowedAction = 'set_self' | 'mute_author';

export const REPORT_CATEGORY_LABELS: Record<ReportCategory, string> = {
  portrait: '侵犯肖像',
  porn: '色情内容',
  politics: '政治敏感',
  other: '其他原因'
};

export function isValidReportCategory(val: unknown): val is ReportCategory {
  return (
    val === 'portrait' ||
    val === 'porn' ||
    val === 'politics' ||
    val === 'other'
  );
}

export interface ReportEntity {
  id: string;
  tweet_id: string;
  root_tweet_id: string | null;
  is_comment: number;
  target_author_id: string;
  reporter_id: string;
  category: ReportCategory;
  detail: string;
  tweet_snapshot_text: string;
  tweet_snapshot_images: string;
  status: ReportStatus;
  ai_verdict: 'VIOLATION' | 'UNCERTAIN' | 'SAFE' | null;
  ai_confidence: number;
  ai_actions: string;
  ai_reason: string;
  admin_action: string;
  admin_note: string;
  resolved_by: string | null;
  created_at: number;
  updated_at: number;
}

export interface AdminReportItemDTO {
  id: string;
  tweetId: string;
  rootTweetId: string | null;
  isComment: boolean;
  category: ReportCategory;
  categoryLabel: string;
  detail: string;
  snapshotText: string;
  snapshotImages: string[];
  status: ReportStatus;
  aiVerdict: 'VIOLATION' | 'UNCERTAIN' | 'SAFE' | null;
  aiConfidence: number;
  aiActions: AiAllowedAction[];
  aiReason: string;
  adminAction: string;
  adminNote: string;
  resolvedBy: string | null;
  createdAt: number;
  updatedAt: number;
  reporter: {
    uid: string;
    account: string;
    nickname: string;
    avatarUrl: string;
  };
  targetAuthor: {
    uid: string;
    account: string;
    nickname: string;
    avatarUrl: string;
    isMuted: boolean;
    isBanned: boolean;
    isAdmin: boolean;
  };
  livePost: {
    exists: boolean;
    visibility: string;
    isAnonymous: boolean;
  };
}

export function createReport(input: {
  tweetId: string;
  rootTweetId: string | null;
  isComment: boolean;
  targetAuthorId: string;
  reporterId: string;
  category: ReportCategory;
  detail: string;
  tweetSnapshotText: string;
  tweetSnapshotImages: string[];
}): ReportEntity {
  const db = getDb();
  const now = Date.now();
  const id = `rep_${now}_${crypto.randomBytes(4).toString('hex')}`;

  db.prepare(
    `INSERT INTO reports (
      id, tweet_id, root_tweet_id, is_comment, target_author_id, reporter_id,
      category, detail, tweet_snapshot_text, tweet_snapshot_images,
      status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`
  ).run(
    id,
    input.tweetId,
    input.rootTweetId || input.tweetId,
    input.isComment ? 1 : 0,
    input.targetAuthorId,
    input.reporterId,
    input.category,
    input.detail.trim().slice(0, 500),
    input.tweetSnapshotText || '',
    JSON.stringify(input.tweetSnapshotImages || []),
    now,
    now
  );

  return getReportById(id)!;
}

export function getReportById(id: string): ReportEntity | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM reports WHERE id = ? LIMIT 1')
    .get(id) as ReportEntity | undefined;
  return row || null;
}

export function findRecentDuplicateReport(
  reporterId: string,
  tweetId: string,
  withinMs = 10 * 60 * 1000
): ReportEntity | null {
  const db = getDb();
  const cutoff = Date.now() - withinMs;
  const row = db
    .prepare(
      'SELECT * FROM reports WHERE reporter_id = ? AND tweet_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1'
    )
    .get(reporterId, tweetId, cutoff) as ReportEntity | undefined;
  return row || null;
}

export function updateReportAfterAI(
  id: string,
  patch: {
    status: ReportStatus;
    aiVerdict: 'VIOLATION' | 'UNCERTAIN' | 'SAFE';
    aiConfidence: number;
    aiActions: AiAllowedAction[];
    aiReason: string;
  }
): ReportEntity | null {
  const db = getDb();
  const now = Date.now();
  db.prepare(
    `UPDATE reports
     SET status = ?,
         ai_verdict = ?,
         ai_confidence = ?,
         ai_actions = ?,
         ai_reason = ?,
         updated_at = ?
     WHERE id = ?`
  ).run(
    patch.status,
    patch.aiVerdict,
    Math.max(0, Math.min(1, Number(patch.aiConfidence) || 0)),
    JSON.stringify(patch.aiActions || []),
    (patch.aiReason || '').slice(0, 1000),
    now,
    id
  );
  return getReportById(id);
}

export function resolveReportByAdmin(
  id: string,
  patch: {
    status: ReportStatus;
    adminAction: string;
    adminNote?: string;
    resolvedBy: string;
  }
): ReportEntity | null {
  const db = getDb();
  const now = Date.now();
  db.prepare(
    `UPDATE reports
     SET status = ?,
         admin_action = ?,
         admin_note = ?,
         resolved_by = ?,
         updated_at = ?
     WHERE id = ?`
  ).run(
    patch.status,
    patch.adminAction,
    (patch.adminNote || '').slice(0, 500),
    patch.resolvedBy,
    now,
    id
  );
  return getReportById(id);
}

export function getAdminReportCounts(): {
  pendingHumanCount: number;
  aiActionedCount: number;
  dismissedCount: number;
  humanResolvedCount: number;
  totalCount: number;
} {
  const db = getDb();
  try {
    const yhfWhere = isYhfBotHidden() ? `WHERE ${buildExcludeYhfReportSql('r')}` : '';
    const rows = db
      .prepare(`SELECT r.status, COUNT(*) as cnt FROM reports r ${yhfWhere} GROUP BY r.status`)
      .all() as Array<{ status: string; cnt: number }>;

    let pendingHumanCount = 0;
    let aiActionedCount = 0;
    let dismissedCount = 0;
    let humanResolvedCount = 0;
    let totalCount = 0;

    for (const r of rows) {
      const c = Number(r.cnt) || 0;
      totalCount += c;
      if (r.status === 'PENDING_HUMAN' || r.status === 'PENDING') {
        pendingHumanCount += c;
      } else if (r.status === 'AI_ACTIONED') {
        aiActionedCount += c;
      } else if (r.status === 'AI_DISMISSED') {
        dismissedCount += c;
      } else if (r.status === 'HUMAN_ACTIONED' || r.status === 'HUMAN_DISMISSED') {
        humanResolvedCount += c;
      }
    }

    return {
      pendingHumanCount,
      aiActionedCount,
      dismissedCount,
      humanResolvedCount,
      totalCount
    };
  } catch {
    return {
      pendingHumanCount: 0,
      aiActionedCount: 0,
      dismissedCount: 0,
      humanResolvedCount: 0,
      totalCount: 0
    };
  }
}

export function listReportsForAdmin(options: {
  filter?: 'all' | 'pending_human' | 'ai_actioned' | 'dismissed' | 'human_resolved';
  query?: string;
  page?: number;
  limit?: number;
}): {
  reports: AdminReportItemDTO[];
  total: number;
  counts: ReturnType<typeof getAdminReportCounts>;
} {
  const db = getDb();
  const page = Math.max(1, options.page || 1);
  const limit = Math.max(1, Math.min(options.limit || 100, 300));
  const offset = (page - 1) * limit;

  const conditions: string[] = [];
  const params: Record<string, unknown> = { limit, offset };

  if (isYhfBotHidden()) {
    conditions.push(buildExcludeYhfReportSql('r'));
  }

  if (options.filter === 'pending_human') {
    conditions.push("r.status IN ('PENDING_HUMAN', 'PENDING')");
  } else if (options.filter === 'ai_actioned') {
    conditions.push("r.status = 'AI_ACTIONED'");
  } else if (options.filter === 'dismissed') {
    conditions.push("r.status IN ('AI_DISMISSED', 'HUMAN_DISMISSED')");
  } else if (options.filter === 'human_resolved') {
    conditions.push("r.status IN ('HUMAN_ACTIONED', 'HUMAN_DISMISSED')");
  }

  if (options.query && options.query.trim()) {
    params.q = `%${options.query.trim()}%`;
    conditions.push(
      `(r.id LIKE @q OR r.tweet_id LIKE @q OR r.tweet_snapshot_text LIKE @q OR r.detail LIKE @q OR r.ai_reason LIKE @q
        OR tu.nickname LIKE @q OR tu.account LIKE @q OR tu.uid LIKE @q
        OR ru.nickname LIKE @q OR ru.account LIKE @q OR ru.uid LIKE @q)`
    );
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM reports r
       LEFT JOIN users tu ON r.target_author_id = tu.uid
       LEFT JOIN users ru ON r.reporter_id = ru.uid
       ${whereClause}`
    )
    .get(params) as { cnt: number } | undefined;

  const rows = db
    .prepare(
      `SELECT
         r.*,
         ru.account AS reporter_account,
         ru.nickname AS reporter_nickname,
         ru.avatar_url AS reporter_avatar,
         tu.account AS target_account,
         tu.nickname AS target_nickname,
         tu.avatar_url AS target_avatar,
         tu.is_muted AS target_is_muted,
         tu.is_banned AS target_is_banned,
         tu.is_admin AS target_is_admin,
         t.id AS live_tweet_id,
         t.visibility AS live_visibility,
         t.is_anonymous AS live_is_anonymous
       FROM reports r
       LEFT JOIN users ru ON r.reporter_id = ru.uid
       LEFT JOIN users tu ON r.target_author_id = tu.uid
       LEFT JOIN tweets t ON r.tweet_id = t.id
       ${whereClause}
       ORDER BY
         CASE WHEN r.status IN ('PENDING_HUMAN', 'PENDING') THEN 0 ELSE 1 END ASC,
         r.created_at DESC
       LIMIT @limit OFFSET @offset`
    )
    .all(params) as any[];

  const reports: AdminReportItemDTO[] = rows.map((row) => {
    let snapshotImages: string[] = [];
    try {
      const parsed = JSON.parse(row.tweet_snapshot_images || '[]');
      if (Array.isArray(parsed)) snapshotImages = parsed.filter(Boolean);
    } catch {}

    let aiActions: AiAllowedAction[] = [];
    try {
      const parsed = JSON.parse(row.ai_actions || '[]');
      if (Array.isArray(parsed)) {
        aiActions = parsed.filter(
          (a): a is AiAllowedAction => a === 'set_self' || a === 'mute_author'
        );
      }
    } catch {}

    const cat: ReportCategory = isValidReportCategory(row.category)
      ? row.category
      : 'other';

    return {
      id: row.id,
      tweetId: row.tweet_id,
      rootTweetId: row.root_tweet_id || row.tweet_id,
      isComment: row.is_comment === 1,
      category: cat,
      categoryLabel: REPORT_CATEGORY_LABELS[cat],
      detail: row.detail || '',
      snapshotText: row.tweet_snapshot_text || '',
      snapshotImages,
      status: row.status as ReportStatus,
      aiVerdict: row.ai_verdict || null,
      aiConfidence: Number(row.ai_confidence) || 0,
      aiActions,
      aiReason: row.ai_reason || '',
      adminAction: row.admin_action || '',
      adminNote: row.admin_note || '',
      resolvedBy: row.resolved_by || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      reporter: {
        uid: row.reporter_id,
        account: row.reporter_account || row.reporter_id,
        nickname: row.reporter_nickname || '校园用户',
        avatarUrl: row.reporter_avatar || '/assets/avatars/default.png'
      },
      targetAuthor: {
        uid: row.target_author_id,
        account: row.target_account || row.target_author_id,
        nickname: row.target_nickname || '未知作者',
        avatarUrl: row.target_avatar || '/assets/avatars/default.png',
        isMuted: row.target_is_muted === 1,
        isBanned: row.target_is_banned === 1,
        isAdmin: row.target_is_admin === 1 || row.target_author_id === '10000001'
      },
      livePost: {
        exists: Boolean(row.live_tweet_id && !isTweetIdHiddenForYhf(row.live_tweet_id, db)),
        visibility: row.live_visibility || 'deleted',
        isAnonymous: row.live_is_anonymous === 1
      }
    };
  }).filter((item, idx) => !isReportHiddenForYhf(rows[idx], db));

  return {
    reports,
    total: totalRow?.cnt || 0,
    counts: getAdminReportCounts()
  };
}
