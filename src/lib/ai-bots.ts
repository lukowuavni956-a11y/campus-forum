// src/lib/ai-bots.ts
/**
 * 校园论坛官方 AI 智能体常量与「AI 伴学助手 (@yhf, UID: 10000003)」全站可逆隐藏总开关
 *
 * 设计原则：
 * - 严禁物理删除底层 SQLite 数据库中的历史行（users / tweets / follows / conversations / direct_messages）；
 * - 默认返回隐藏态 (`isYhfBotHidden() === true`)；
 * - 仅当环境变量 `NEXT_PUBLIC_ENABLE_YHF_BOT === '1'` 时返回 `false`，一键无损恢复全部功能与历史数据。
 */

export const JW_BOT_UID = '10000002';
export const JW_BOT_ACCOUNT = 'jw';

export const YHF_BOT_UID = '10000003';
export const YHF_BOT_ACCOUNT = 'yhf';
export const YHF_BOT_NAME_ZH = 'AI 伴学助手';

export function isYhfBotHidden(): boolean {
  return process.env.NEXT_PUBLIC_ENABLE_YHF_BOT !== '1';
}

export function isYhfIdentifier(idOrAccount: string | null | undefined): boolean {
  if (!idOrAccount) return false;
  const clean = String(idOrAccount).trim().replace(/^@+/, '').toLowerCase();
  return clean === YHF_BOT_UID || clean === YHF_BOT_ACCOUNT;
}

export function isYhfUserLike(
  user:
    | {
        uid?: string | number | null;
        id?: string | number | null;
        account?: string | null;
        username?: string | null;
      }
    | null
    | undefined
): boolean {
  if (!user) return false;
  return (
    (user.uid != null && isYhfIdentifier(String(user.uid))) ||
    (user.id != null && isYhfIdentifier(String(user.id))) ||
    isYhfIdentifier(user.account) ||
    isYhfIdentifier(user.username)
  );
}

export function doesTextContainYhfTrace(text: string | null | undefined): boolean {
  if (!text) return false;
  const low = text.toLowerCase();
  return (
    low.includes('@yhf') ||
    text.includes(YHF_BOT_NAME_ZH) ||
    low.includes(`@${YHF_BOT_UID}`)
  );
}

export function doesTagsContainYhfTrace(tags: string | null | undefined): boolean {
  if (!tags) return false;
  const low = tags.toLowerCase();
  return (
    tags.includes(YHF_BOT_NAME_ZH) ||
    low.includes('"yhf"') ||
    low.includes('#yhf') ||
    low.includes('@yhf') ||
    low.includes(YHF_BOT_UID)
  );
}

function colPrefix(tableAlias = ''): string {
  const clean = tableAlias.trim();
  return clean ? `${clean}.` : '';
}

/**
 * 构建排除AI 伴学助手用户行 (`uid = '10000003'` 或 `LOWER(account) = 'yhf'`) 的 SQL 布尔条件片段
 */
export function buildExcludeYhfUserSql(tableAlias = ''): string {
  if (!isYhfBotHidden()) {
    return '1 = 1';
  }
  const p = colPrefix(tableAlias);
  return `(${p}uid != '${YHF_BOT_UID}' AND LOWER(COALESCE(${p}account, '')) != '${YHF_BOT_ACCOUNT}')`;
}

/**
 * 单条 tweet 行自身命中AI 伴学助手痕迹的 SQL 表达式（供内部排除与父级/引用关联排除复用）
 */
export function buildDirectYhfTweetMatchSql(tableAlias = ''): string {
  const p = colPrefix(tableAlias);
  return `(
    ${p}author_id = '${YHF_BOT_UID}'
    OR LOWER(COALESCE(${p}text, '')) LIKE '%@yhf%'
    OR COALESCE(${p}text, '') LIKE '%${YHF_BOT_NAME_ZH}%'
    OR LOWER(COALESCE(${p}text, '')) LIKE '%@${YHF_BOT_UID}%'
    OR COALESCE(${p}tags, '') LIKE '%${YHF_BOT_NAME_ZH}%'
    OR LOWER(COALESCE(${p}tags, '')) LIKE '%"yhf"%'
  )`;
}

/**
 * 构建排除AI 伴学助手及其召唤/回复/引用关联帖子的统一 SQL 布尔条件片段
 * 采用主键索引驱动的递归 CTE 同时向上追溯 parent_id 与 quote_id 链（最高 30 层），
 * 确保任意深度的楼中楼回复、转发评论、评论转发均被 100% 屏蔽且零全表扫描开销。
 */
export function buildExcludeYhfTweetSql(tableAlias = ''): string {
  if (!isYhfBotHidden()) {
    return '1 = 1';
  }
  const clean = tableAlias.trim() || 'tweets';
  const p = `${clean}.`;
  return `(
    NOT ${buildDirectYhfTweetMatchSql(clean)}
    AND (
      (${p}parent_id IS NULL AND ${p}quote_id IS NULL)
      OR NOT EXISTS (
        WITH RECURSIVE _yhf_anc(id, parent_id, quote_id, author_id, text, tags, depth) AS (
          SELECT _yb.id, _yb.parent_id, _yb.quote_id, _yb.author_id, _yb.text, _yb.tags, 1
          FROM tweets _yb
          WHERE _yb.id IN (${p}parent_id, ${p}quote_id)
          UNION ALL
          SELECT _yp.id, _yp.parent_id, _yp.quote_id, _yp.author_id, _yp.text, _yp.tags, _ya.depth + 1
          FROM tweets _yp
          INNER JOIN _yhf_anc _ya ON _yp.id = _ya.parent_id
          WHERE _ya.parent_id IS NOT NULL AND _ya.depth < 30
          UNION ALL
          SELECT _yq.id, _yq.parent_id, _yq.quote_id, _yq.author_id, _yq.text, _yq.tags, _ya.depth + 1
          FROM tweets _yq
          INNER JOIN _yhf_anc _ya ON _yq.id = _ya.quote_id
          WHERE _ya.quote_id IS NOT NULL AND _ya.depth < 30
        )
        SELECT 1 FROM _yhf_anc WHERE ${buildDirectYhfTweetMatchSql('_yhf_anc')} LIMIT 1
      )
    )
  )`;
}
