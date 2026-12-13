// src/lib/server/yhfFilter.ts
import {
  YHF_BOT_UID,
  YHF_BOT_ACCOUNT,
  YHF_BOT_NAME_ZH,
  isYhfBotHidden,
  isYhfIdentifier,
  isYhfUserLike,
  doesTextContainYhfTrace,
  doesTagsContainYhfTrace,
  buildExcludeYhfUserSql,
  buildDirectYhfTweetMatchSql,
  buildExcludeYhfTweetSql
} from '@lib/ai-bots';
import { getDb } from './db';

export {
  YHF_BOT_UID,
  YHF_BOT_ACCOUNT,
  YHF_BOT_NAME_ZH,
  isYhfBotHidden,
  isYhfIdentifier,
  isYhfUserLike,
  doesTextContainYhfTrace,
  doesTagsContainYhfTrace,
  buildExcludeYhfUserSql,
  buildDirectYhfTweetMatchSql,
  buildExcludeYhfTweetSql
};

interface MinimalTweetRow {
  id?: string;
  author_id?: string | null;
  text?: string | null;
  tags?: string | null;
  parent_id?: string | null;
  quote_id?: string | null;
}

function matchesDirectYhfRow(row: MinimalTweetRow | null | undefined): boolean {
  if (!row) return false;
  if (row.author_id === YHF_BOT_UID) return true;
  if (doesTextContainYhfTrace(row.text)) return true;
  if (doesTagsContainYhfTrace(row.tags)) return true;
  return false;
}

/**
 * 校验单条帖子/评论是否因AI 伴学助手可逆隐藏策略需要对外屏蔽（BFS 联合向上追溯 parent_id 与 quote_id 有向无环图）
 */
export function isTweetHiddenForYhf(
  tweet: MinimalTweetRow | null | undefined,
  customDb?: any
): boolean {
  if (!isYhfBotHidden() || !tweet) {
    return false;
  }
  if (matchesDirectYhfRow(tweet)) {
    return true;
  }

  if (!tweet.parent_id && !tweet.quote_id) {
    return false;
  }

  try {
    const db = customDb || getDb();
    const stmt = db.prepare(
      'SELECT id, author_id, text, tags, parent_id, quote_id FROM tweets WHERE id = ? LIMIT 1'
    );

    const visited = new Set<string>();
    if (tweet.id) visited.add(tweet.id);

    const queue: string[] = [];
    if (tweet.parent_id && !visited.has(tweet.parent_id)) {
      visited.add(tweet.parent_id);
      queue.push(tweet.parent_id);
    }
    if (tweet.quote_id && !visited.has(tweet.quote_id)) {
      visited.add(tweet.quote_id);
      queue.push(tweet.quote_id);
    }

    let steps = 0;
    while (queue.length > 0 && steps < 45) {
      const currId = queue.shift()!;
      steps++;
      const row = stmt.get(currId) as MinimalTweetRow | undefined;
      if (!row) continue;
      if (matchesDirectYhfRow(row)) return true;

      if (row.parent_id && !visited.has(row.parent_id)) {
        visited.add(row.parent_id);
        queue.push(row.parent_id);
      }
      if (row.quote_id && !visited.has(row.quote_id)) {
        visited.add(row.quote_id);
        queue.push(row.quote_id);
      }
    }
  } catch {
    return false;
  }

  return false;
}

export function isTweetIdHiddenForYhf(
  tweetId: string | null | undefined,
  customDb?: any
): boolean {
  if (!isYhfBotHidden() || !tweetId) return false;
  try {
    const db = customDb || getDb();
    const row = db
      .prepare('SELECT id, author_id, text, tags, parent_id, quote_id FROM tweets WHERE id = ? LIMIT 1')
      .get(tweetId) as MinimalTweetRow | undefined;
    if (!row) return false;
    return isTweetHiddenForYhf(row, db);
  } catch {
    return false;
  }
}

export interface MinimalReportRow {
  tweet_id?: string | null;
  root_tweet_id?: string | null;
  target_author_id?: string | null;
  reporter_id?: string | null;
  tweet_snapshot_text?: string | null;
  detail?: string | null;
}

/**
 * 校验单条举报记录是否涉及被隐藏的AI 伴学助手账号或其关联帖子
 */
export function isReportHiddenForYhf(
  report: MinimalReportRow | null | undefined,
  customDb?: any
): boolean {
  if (!isYhfBotHidden() || !report) return false;
  if (isYhfIdentifier(report.target_author_id) || isYhfIdentifier(report.reporter_id)) {
    return true;
  }
  if (doesTextContainYhfTrace(report.tweet_snapshot_text) || doesTextContainYhfTrace(report.detail)) {
    return true;
  }
  if (report.tweet_id && isTweetIdHiddenForYhf(report.tweet_id, customDb)) {
    return true;
  }
  if (
    report.root_tweet_id &&
    report.root_tweet_id !== report.tweet_id &&
    isTweetIdHiddenForYhf(report.root_tweet_id, customDb)
  ) {
    return true;
  }
  return false;
}

/**
 * 构建排除涉及AI 伴学助手的举报行 SQL 条件片段
 */
export function buildExcludeYhfReportSql(reportAlias = 'r'): string {
  if (!isYhfBotHidden()) {
    return '1 = 1';
  }
  const clean = reportAlias.trim();
  const p = clean ? `${clean}.` : '';
  return `(
    COALESCE(${p}target_author_id, '') != '${YHF_BOT_UID}'
    AND COALESCE(${p}reporter_id, '') != '${YHF_BOT_UID}'
    AND LOWER(COALESCE(${p}tweet_snapshot_text, '')) NOT LIKE '%@yhf%'
    AND COALESCE(${p}tweet_snapshot_text, '') NOT LIKE '%${YHF_BOT_NAME_ZH}%'
    AND LOWER(COALESCE(${p}tweet_snapshot_text, '')) NOT LIKE '%@${YHF_BOT_UID}%'
    AND LOWER(COALESCE(${p}detail, '')) NOT LIKE '%@yhf%'
    AND COALESCE(${p}detail, '') NOT LIKE '%${YHF_BOT_NAME_ZH}%'
    AND (
      ${p}tweet_id IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM tweets _yr_tw
        WHERE _yr_tw.id = ${p}tweet_id
          AND NOT ${buildExcludeYhfTweetSql('_yr_tw')}
      )
    )
    AND (
      ${p}root_tweet_id IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM tweets _yr_rt
        WHERE _yr_rt.id = ${p}root_tweet_id
          AND NOT ${buildExcludeYhfTweetSql('_yr_rt')}
      )
    )
  )`;
}
