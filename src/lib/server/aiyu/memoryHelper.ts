// src/lib/server/aiyu/memoryHelper.ts
/**
 * 移植自 爱语 (Aiyu v2.10.2) MemoryHelper.java
 * 实现第一人称主观日记记忆库、yy年M月d日 自动日期前缀、[PINNED] 置顶记忆、
 * <add:...> / <delete:...> 动态维护以及 <search:关键词> 四因子模糊加权召回 (阈值 >= 60)
 */
import { getDb } from '../db';

export interface AiyuMemoryRow {
  id: number;
  bot_uid: string;
  user_uid: string;
  content: string;
  is_pinned: number;
  created_at: number;
}

const PINNED_TAG = '[PINNED] ';
const FUZZY_SEARCH_THRESHOLD = 60;
const PROMPT_RECENT_MEMORY_LIMIT = 18;

let memoryTableReady = false;

function ensureMemoryTable(): void {
  if (memoryTableReady) return;
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS aiyu_memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bot_uid TEXT NOT NULL,
      user_uid TEXT NOT NULL,
      content TEXT NOT NULL,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_aiyu_mem_bot_user ON aiyu_memories(bot_uid, user_uid, is_pinned DESC, created_at ASC);
  `);
  memoryTableReady = true;
}

function getBeijingShortDatePrefix(): string {
  const bj = new Date(Date.now() + 8 * 3600 * 1000);
  const yy = String(bj.getUTCFullYear()).slice(-2);
  const m = bj.getUTCMonth() + 1;
  const d = bj.getUTCDate();
  return `${yy}年${m}月${d}日 `;
}

export function stripPinnedAndDatePrefix(raw: string): string {
  return String(raw || '')
    .replace(/^\[PINNED\]\s*/i, '')
    .replace(/^\d{2,4}年\d{1,2}月\d{1,2}日\s*/, '')
    .trim();
}

export function ensureDatePrefix(raw: string): string {
  const cleaned = String(raw || '').replace(/^\[PINNED\]\s*/i, '').trim();
  if (/^\d{2,4}年\d{1,2}月\d{1,2}日\s+/.test(cleaned)) {
    return cleaned;
  }
  return `${getBeijingShortDatePrefix()}${cleaned}`;
}

/**
 * 标准 Levenshtein 编辑距离
 */
function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function normalizedSimilarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 100;
  const dist = levenshteinDistance(a, b);
  return Math.round(((maxLen - dist) / maxLen) * 100);
}

/**
 * 对应 Aiyu MemoryHelper.computeFuzzyWeightedScore：
 * 1. 精确子串命中 -> 100
 * 2. 全串 Levenshtein 归一化相似度
 * 3. 滑动窗口局部比率 (Partial Ratio)
 * 4. 字符集覆盖率 (Character Overlap Ratio)
 * 最终得分 = max(fullSim, round(0.45 * partialSim + 0.55 * charOverlap))
 */
export function computeFuzzyWeightedScore(memoryText: string, keyword: string): number {
  const hay = stripPinnedAndDatePrefix(memoryText).toLowerCase();
  const needle = String(keyword || '').trim().toLowerCase();
  if (!hay || !needle) return 0;

  if (hay.includes(needle)) {
    return 100;
  }

  const fullSim = normalizedSimilarity(hay, needle);

  // 滑动窗口 Partial Ratio
  let partialSim = 0;
  const winLen = needle.length;
  if (hay.length <= winLen) {
    partialSim = fullSim;
  } else {
    const step = hay.length > 80 ? 2 : 1;
    for (let i = 0; i <= hay.length - winLen; i += step) {
      const sub = hay.slice(i, i + winLen);
      const sim = normalizedSimilarity(sub, needle);
      if (sim > partialSim) partialSim = sim;
      if (partialSim >= 96) break;
    }
  }

  // 字符集重叠度
  const hayChars = new Set(Array.from(hay));
  const needleChars = Array.from(new Set(Array.from(needle)));
  let hitCount = 0;
  for (const ch of needleChars) {
    if (hayChars.has(ch)) hitCount++;
  }
  const charOverlap =
    needleChars.length > 0 ? Math.round((hitCount / needleChars.length) * 100) : 0;

  const weighted = Math.round(0.45 * partialSim + 0.55 * charOverlap);
  return Math.max(fullSim, weighted);
}

export function listAllMemories(botUid: string, userUid: string): AiyuMemoryRow[] {
  ensureMemoryTable();
  const db = getDb();
  return db
    .prepare(
      `SELECT * FROM aiyu_memories
       WHERE bot_uid = ? AND user_uid = ?
       ORDER BY is_pinned DESC, id ASC`
    )
    .all(botUid, userUid) as AiyuMemoryRow[];
}

export function addUserMemory(
  botUid: string,
  userUid: string,
  rawContent: string,
  pinned = false
): boolean {
  ensureMemoryTable();
  const cleanBody = stripPinnedAndDatePrefix(rawContent);
  if (!cleanBody || cleanBody.length < 2) return false;

  const existing = listAllMemories(botUid, userUid);
  // 去重：若已有相似度 >= 88 的同义记忆则跳过重复写入
  for (const row of existing) {
    const prevBody = stripPinnedAndDatePrefix(row.content);
    if (prevBody === cleanBody || normalizedSimilarity(prevBody, cleanBody) >= 88) {
      return false;
    }
  }

  const formatted = ensureDatePrefix(cleanBody).slice(0, 260);
  const db = getDb();
  db.prepare(
    `INSERT INTO aiyu_memories (bot_uid, user_uid, content, is_pinned, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(botUid, userUid, formatted, pinned ? 1 : 0, Date.now());
  return true;
}

/**
 * 按 Prompt 中展示的 1-based 序号删除单条非置顶记忆（对齐 Aiyu <delete:序号> 安全防呆）
 */
export function deleteUserMemoryByPromptIndex(
  botUid: string,
  userUid: string,
  oneBasedIndex: number
): boolean {
  if (!Number.isFinite(oneBasedIndex) || oneBasedIndex < 1) return false;
  const visibleList = getPromptVisibleMemories(botUid, userUid);
  const target = visibleList[oneBasedIndex - 1];
  if (!target || target.is_pinned === 1) {
    return false;
  }
  const db = getDb();
  const res = db
    .prepare('DELETE FROM aiyu_memories WHERE id = ? AND bot_uid = ? AND user_uid = ? AND is_pinned = 0')
    .run(target.id, botUid, userUid);
  return res.changes > 0;
}

/**
 * 获取当前直接挂载进 System Prompt 的置顶记忆 + 最近 N 条短期记忆
 */
export function getPromptVisibleMemories(botUid: string, userUid: string): AiyuMemoryRow[] {
  const all = listAllMemories(botUid, userUid);
  const pinned = all.filter((m) => m.is_pinned === 1);
  const normal = all.filter((m) => m.is_pinned !== 1);
  const recentNormal =
    normal.length > PROMPT_RECENT_MEMORY_LIMIT
      ? normal.slice(normal.length - PROMPT_RECENT_MEMORY_LIMIT)
      : normal;
  return [...pinned, ...recentNormal];
}

export function formatPromptMemorySection(botUid: string, userUid: string): string {
  const all = listAllMemories(botUid, userUid);
  const visible = getPromptVisibleMemories(botUid, userUid);
  const olderArchivedCount = Math.max(0, all.length - visible.length);

  if (visible.length === 0) {
    return '（当前与对方尚无已记录的专属记忆，聊天中得知对方喜好、年级班级、近况或重要约定时请主动用 <add:内容> 记在心里）';
  }

  const lines = visible.map((row, idx) => {
    const prefix = row.is_pinned === 1 ? PINNED_TAG : '';
    return `${idx + 1}. ${prefix}${row.content}`;
  });

  if (olderArchivedCount > 0) {
    lines.push(
      `（另有 ${olderArchivedCount} 条更早的历史日记归档在深层记忆库中，随时可用 <search:关键词> 回想起来）`
    );
  }
  return lines.join('\n');
}

/**
 * 对应 Aiyu MemoryHelper.searchMemories + {system:你回忆了一下} 格式化召回
 */
export function searchMemoriesAndFormatRecall(
  botUid: string,
  userUid: string,
  rawQuery: string
): string {
  const query = String(rawQuery || '').trim();
  if (!query) {
    return '{system:你回忆了一下，但没有想好要搜什么关键词。}';
  }

  const all = listAllMemories(botUid, userUid);
  const hits: Array<{ row: AiyuMemoryRow; score: number }> = [];

  // 支持按空格/逗号拆词联合打分
  const subQueries = query
    .split(/[\s,，、]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const row of all) {
    let bestScore = computeFuzzyWeightedScore(row.content, query);
    for (const sq of subQueries) {
      if (sq.length >= 2) {
        bestScore = Math.max(bestScore, computeFuzzyWeightedScore(row.content, sq));
      }
    }
    if (bestScore >= FUZZY_SEARCH_THRESHOLD) {
      hits.push({ row, score: bestScore });
    }
  }

  hits.sort((a, b) => b.score - a.score || b.row.created_at - a.row.created_at);
  const topHits = hits.slice(0, 8);

  if (topHits.length === 0) {
    return `{system:你仔细回想了一下关于“${query}”的事，但暂时没有找到相关的旧记忆。请顺着当前对话自然回应对方，不要提及系统检索过程。}`;
  }

  return [
    `{system:你回忆了一下关于“${query}”的点滴}`,
    ...topHits.map((h, i) => `${i + 1}. ${h.row.content}`),
    `请将上述回忆自然融入你接下来的病娇语气回复中，严禁暴露 {system:...} 或内部标签。`
  ].join('\n');
}
