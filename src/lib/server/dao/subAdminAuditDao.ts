// src/lib/server/dao/subAdminAuditDao.ts
import { getDb } from '../db';
import { findUserByUid } from './userDao';
import {
  YHF_BOT_UID,
  YHF_BOT_ACCOUNT,
  YHF_BOT_NAME_ZH,
  isYhfBotHidden,
  buildExcludeYhfTweetSql,
  isTweetIdHiddenForYhf
} from '../yhfFilter';
import type { UserEntity } from '../types/db';

export type SubAdminAuditActionType =
  | 'LOCK_SELF'
  | 'UNLOCK_SELF'
  | 'SET_TRAFFIC'
  | 'SET_USER_WEIGHT'
  | 'MUTE_AUTHOR'
  | 'UNMUTE_AUTHOR'
  | 'GRANT_SUB_ADMIN'
  | 'REVOKE_SUB_ADMIN'
  | 'PIN_POST'
  | 'UNPIN_POST'
  | 'ANNOUNCEMENT_CREATE'
  | 'ANNOUNCEMENT_EDIT'
  | 'ANNOUNCEMENT_DELETE'
  | 'ANNOUNCEMENT_PIN'
  | 'ANNOUNCEMENT_UNPIN'
  | 'ANNOUNCEMENT_POPUP_ON'
  | 'ANNOUNCEMENT_POPUP_OFF';

export interface RecordSubAdminAuditInput {
  operator: Pick<UserEntity, 'uid' | 'account' | 'nickname' | 'avatar_url'>;
  actionType: SubAdminAuditActionType;
  actionLabel: string;
  targetTweetId?: string | null;
  targetTweetSnippet?: string | null;
  targetAuthorUid?: string | null;
  isAnonymousPost?: boolean;
  detailText?: string;
}

export interface SubAdminAuditLogItem {
  id: number;
  operatorUid: string;
  operatorAccount: string;
  operatorNickname: string;
  operatorAvatar: string;
  operatorIsSubAdmin: boolean;
  actionType: SubAdminAuditActionType;
  actionLabel: string;
  targetTweetId: string | null;
  targetTweetSnippet: string;
  targetAuthorUid: string | null;
  targetAuthorAccount: string | null;
  targetAuthorNickname: string | null;
  isAnonymousPost: boolean;
  detailText: string;
  createdAt: number;
  liveTweetExists: boolean;
  liveVisibility: string | null;
  liveVisibilityLocked: boolean;
  liveTrafficMultiplier: number | null;
  liveAuthorMuted: boolean;
}

export function recordSubAdminAuditLog(input: RecordSubAdminAuditInput): number | null {
  try {
    const db = getDb();
    const targetAuthor = input.targetAuthorUid ? findUserByUid(input.targetAuthorUid) : undefined;
    const cleanSnippet = String(input.targetTweetSnippet || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180);

    const res = db
      .prepare(
        `
        INSERT INTO sub_admin_audit_logs (
          operator_uid, operator_account, operator_nickname, operator_avatar,
          action_type, action_label,
          target_tweet_id, target_tweet_snippet,
          target_author_uid, target_author_account, target_author_nickname,
          is_anonymous_post, detail_text, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
      )
      .run(
        input.operator.uid,
        input.operator.account,
        input.operator.nickname || input.operator.account,
        input.operator.avatar_url || '/assets/avatars/default.png',
        input.actionType,
        input.actionLabel,
        input.targetTweetId || null,
        cleanSnippet,
        input.targetAuthorUid || null,
        targetAuthor?.account || null,
        targetAuthor?.nickname || null,
        input.isAnonymousPost ? 1 : 0,
        String(input.detailText || '').slice(0, 300),
        Date.now()
      );
    return Number(res.lastInsertRowid) || null;
  } catch (err) {
    console.error('[subAdminAuditDao] recordSubAdminAuditLog failed:', err);
    return null;
  }
}

export function listSubAdminAuditLogs(options: {
  query?: string;
  page?: number;
  limit?: number;
  onlySubAdminActions?: boolean;
} = {}): {
  logs: SubAdminAuditLogItem[];
  total: number;
  last24hCount: number;
} {
  const db = getDb();
  const page = Math.max(1, options.page || 1);
  const limit = Math.min(200, Math.max(1, options.limit || 80));
  const offset = (page - 1) * limit;

  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (isYhfBotHidden()) {
    conditions.push(`(
      COALESCE(l.operator_uid, '') != '${YHF_BOT_UID}'
      AND COALESCE(l.target_author_uid, '') != '${YHF_BOT_UID}'
      AND LOWER(COALESCE(l.target_author_account, '')) != '${YHF_BOT_ACCOUNT}'
      AND LOWER(COALESCE(l.target_tweet_snippet, '')) NOT LIKE '%@yhf%'
      AND COALESCE(l.target_tweet_snippet, '') NOT LIKE '%${YHF_BOT_NAME_ZH}%'
      AND LOWER(COALESCE(l.detail_text, '')) NOT LIKE '%@yhf%'
      AND COALESCE(l.detail_text, '') NOT LIKE '%${YHF_BOT_NAME_ZH}%'
      AND (
        l.target_tweet_id IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM tweets _ysa_tw
          WHERE _ysa_tw.id = l.target_tweet_id
            AND NOT ${buildExcludeYhfTweetSql('_ysa_tw')}
        )
      )
    )`);
  }

  if (options.onlySubAdminActions) {
    conditions.push(`l.action_type NOT IN ('GRANT_SUB_ADMIN', 'REVOKE_SUB_ADMIN')`);
  }

  if (options.query && options.query.trim()) {
    const kw = `%${options.query.trim()}%`;
    conditions.push(
      `(l.operator_account LIKE ? OR l.operator_nickname LIKE ? OR l.operator_uid LIKE ? OR l.target_author_account LIKE ? OR l.target_author_nickname LIKE ? OR l.target_tweet_id LIKE ? OR l.target_tweet_snippet LIKE ? OR l.action_label LIKE ?)`
    );
    params.push(kw, kw, kw, kw, kw, kw, kw, kw);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sub_admin_audit_logs l ${whereSql}`)
    .get(...params) as { cnt: number };

  const since24h = Date.now() - 24 * 3600 * 1000;
  const yhf24hClause = isYhfBotHidden()
    ? `AND COALESCE(operator_uid, '') != '${YHF_BOT_UID}' AND COALESCE(target_author_uid, '') != '${YHF_BOT_UID}' AND LOWER(COALESCE(target_author_account, '')) != '${YHF_BOT_ACCOUNT}'`
    : '';
  const last24hRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM sub_admin_audit_logs WHERE created_at >= ? AND action_type NOT IN ('GRANT_SUB_ADMIN', 'REVOKE_SUB_ADMIN') ${yhf24hClause}`
    )
    .get(since24h) as { cnt: number };

  const rows = db
    .prepare(
      `
      SELECT l.*,
             ou.is_sub_admin AS op_is_sub_admin,
             ou.avatar_url AS op_live_avatar,
             ou.nickname AS op_live_nickname,
             t.id AS live_tweet_id,
             t.visibility AS live_visibility,
             t.visibility_locked AS live_visibility_locked,
             t.traffic_multiplier AS live_traffic_multiplier,
             tu.is_muted AS live_author_muted
      FROM sub_admin_audit_logs l
      LEFT JOIN users ou ON l.operator_uid = ou.uid
      LEFT JOIN tweets t ON l.target_tweet_id = t.id
      LEFT JOIN users tu ON l.target_author_uid = tu.uid
      ${whereSql}
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT ? OFFSET ?
    `
    )
    .all(...params, limit, offset) as any[];

  const logs: SubAdminAuditLogItem[] = rows.map((r) => ({
    id: Number(r.id),
    operatorUid: r.operator_uid,
    operatorAccount: r.operator_account,
    operatorNickname: r.op_live_nickname || r.operator_nickname,
    operatorAvatar: r.op_live_avatar || r.operator_avatar || '/assets/avatars/default.png',
    operatorIsSubAdmin: r.op_is_sub_admin === 1,
    actionType: r.action_type as SubAdminAuditActionType,
    actionLabel: r.action_label,
    targetTweetId: r.target_tweet_id || null,
    targetTweetSnippet: r.target_tweet_snippet || '',
    targetAuthorUid: r.target_author_uid || null,
    targetAuthorAccount: r.target_author_account || null,
    targetAuthorNickname: r.target_author_nickname || null,
    isAnonymousPost: r.is_anonymous_post === 1,
    detailText: r.detail_text || '',
    createdAt: Number(r.created_at),
    liveTweetExists: Boolean(r.live_tweet_id && !isTweetIdHiddenForYhf(r.live_tweet_id, db)),
    liveVisibility: r.live_visibility || null,
    liveVisibilityLocked: r.live_visibility_locked === 1,
    liveTrafficMultiplier:
      r.live_traffic_multiplier != null ? Number(r.live_traffic_multiplier) : null,
    liveAuthorMuted: r.live_author_muted === 1
  }));

  return {
    logs,
    total: totalRow?.cnt || 0,
    last24hCount: last24hRow?.cnt || 0
  };
}
