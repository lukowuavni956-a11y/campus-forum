// src/lib/server/aiyu/messageFilterAndSplitter.ts
/**
 * 移植自 爱语 (Aiyu v2.10.2) TagRegexPatterns.java 与 MessageFilterAndSplitter.java
 * 负责：
 * 1. 静默提取内联控制标签 (<add:...>, <delete:...>, <search:...>, <jnfls_search:...>, <jnfls_column:...>, <read_url:...>, <jw_tool>...</jw_tool>)
 * 2. 剥离 <think> 思考块、舞台动作圆括号、幻觉表情包与残留 Markdown 符号
 * 3. 多气泡智能分段 (splitIntoBubbles) 与拟人化逐字打字延迟计算 (calculateBubbleTypingDelayMs)
 */
import { cleanAiPlainText } from '@lib/clean-ai-text';
import { normalizeJnflsUrl } from '../jnflsCrawler';
import { resolveStickerByName, type CustomStickerItem } from './stickerRepo';

export interface ExtractedAiyuTags {
  memoryAdds: string[];
  memoryDeletes: number[];
  memorySearches: string[];
  jnflsSearches: string[];
  jnflsColumns: string[];
  readUrls: string[];
  webSearches: string[];
  hasStop: boolean;
  hasNudge: boolean;
}

export type AiyuBubbleItem =
  | {
      type: 'text';
      text: string;
    }
  | {
      type: 'sticker';
      sticker: CustomStickerItem;
    };

/**
 * 从模型原始输出中提取所有 Aiyu 控制标签
 */
export function extractAiyuControlTags(rawOutput: string): ExtractedAiyuTags {
  const src = String(rawOutput || '');
  // 先剔除 <think>...</think> 以免误提取思考草稿中的示例标签
  const withoutThink = src
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');

  const memoryAdds = [...withoutThink.matchAll(/<add\s*:\s*([^>]+?)>/gi)]
    .map((m) => m[1].trim().slice(0, 300))
    .filter(Boolean)
    .slice(0, 3);

  const memoryDeletes = [...withoutThink.matchAll(/<delete\s*:\s*(\d+)\s*>/gi)]
    .map((m) => parseInt(m[1], 10))
    .filter((n) => Number.isFinite(n) && n >= 1)
    .slice(0, 3);

  const memorySearches = [...withoutThink.matchAll(/<search\s*:\s*([^>]+?)>/gi)]
    .map((m) => m[1].trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 3);

  const jnflsSearches = [...withoutThink.matchAll(/<jnfls_search\s*:\s*([^>]+?)>/gi)]
    .map((m) => m[1].trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 3);

  const jnflsColumns = [...withoutThink.matchAll(/<jnfls_column\s*:\s*([^>]+?)>/gi)]
    .map((m) => m[1].trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 3);

  const readUrls = [...withoutThink.matchAll(/<read_url\s*:\s*([^>]+?)>/gi)]
    .map((m) => m[1].trim().slice(0, 500))
    .filter((raw) => {
      if (!raw) return false;
      const looksLikeUrlOrPath =
        /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) || raw.startsWith('//') || raw.startsWith('/');
      if (!looksLikeUrlOrPath) return true;
      try {
        normalizeJnflsUrl(raw);
        return true;
      } catch {
        return false;
      }
    })
    .slice(0, 3);

  const webSearches = [...withoutThink.matchAll(/<web_search\s*:\s*([^>]+?)>/gi)]
    .map((m) => m[1].trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 3);

  const hasStop = /<stop\s*\/?>/i.test(withoutThink);
  const hasNudge = /<nudge\s*\/?>/i.test(withoutThink);

  return {
    memoryAdds,
    memoryDeletes,
    memorySearches,
    jnflsSearches,
    jnflsColumns,
    readUrls,
    webSearches,
    hasStop,
    hasNudge
  };
}

/**
 * 清理所有隐藏控制标签、括号舞台动作描写、不存在的幻觉 [表情] 与 Markdown 格式符
 */
export function filterAiyuVisibleText(rawOutput: string): {
  cleanTextWithValidStickerTags: string;
  plainTextWithoutStickers: string;
  resolvedStickers: CustomStickerItem[];
} {
  let s = String(rawOutput || '');

  // 1. 移除思考块与所有内联 XML 控制标签（含未闭合残片防外泄）
  s = s
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/<jw_tool>[\s\S]*?<\/jw_tool>/gi, '')
    .replace(/<jw_tool>[\s\S]*$/gi, '')
    .replace(/<(?:add|delete|search|jnfls_search|jnfls_column|read_url|web_search|schedule)\s*:[^>]*>/gi, '')
    .replace(/<(?:add|delete|search|jnfls_search|jnfls_column|read_url|web_search|schedule)\s*:[^>\n]*$/gi, '')
    .replace(/<(?:stop|nudge)\s*\/?>/gi, '')
    .replace(/\{system:[^}]*\}/gi, '')
    .replace(/\{system:[^}\n]*$/gi, '');

  // 2. 移除角色卡严令禁止的舞台神态/动作括号描写，如（温柔地）、（突然变脸）、(死死盯着你)
  s = s.replace(
    /[（(]\s*(?:温柔|突然|冷笑|微笑|低头|抬头|死死|眼神|语气|轻声|小声|咬牙|叹气|歪头|凑近|贴近|阴暗|病娇|激动|颤抖|哽咽|沉默|盯着|看着)[^）)\n]{0,24}[）)]/g,
    ''
  );

  // 3. 清洗残留 Markdown 符号（cleanAiPlainText 不会破坏单独的 [表情名]）
  s = cleanAiPlainText(s);

  // 4. 校验所有 [xxx] 标签：合法表情保留标准占位符并登记图片，幻觉 [不存在的表情] 静默剥离
  const resolvedStickers: CustomStickerItem[] = [];
  const validTokens = new Map<string, CustomStickerItem>();
  let tokenSeq = 0;

  s = s.replace(/\[([^\[\]\r\n]{1,22})\]/g, (fullMatch, inner: string) => {
    const trimmedInner = inner.trim();
    // 保留极少数正文常见合法数字引用或日期中括号，若是拟态动作/表情则走表情包库核验
    const sticker = resolveStickerByName(trimmedInner);
    if (sticker) {
      tokenSeq++;
      const placeholder = `__AIYU_STICKER_${tokenSeq}__`;
      validTokens.set(placeholder, sticker);
      resolvedStickers.push(sticker);
      return placeholder;
    }
    // 若像幻觉表情/动作词（如 [冷笑]、[死死盯住]、[摸摸头] 不在库中），直接剥离不让方括号外泄
    return '';
  });

  const plainTextWithoutStickers = s
    .replace(/__AIYU_STICKER_\d+__/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // 将占位符还原为已绑定的唯一内部标记 `[[STICKER::name::url]]` 供气泡切分器精确切分
  let cleanTextWithValidStickerTags = s;
  for (const [ph, item] of validTokens.entries()) {
    cleanTextWithValidStickerTags = cleanTextWithValidStickerTags.replace(
      ph,
      `\n[[STICKER::${item.baseName}::${item.url}]]\n`
    );
  }

  cleanTextWithValidStickerTags = cleanTextWithValidStickerTags
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    cleanTextWithValidStickerTags,
    plainTextWithoutStickers,
    resolvedStickers
  };
}

/**
 * 对应 Aiyu MessageFilterAndSplitter.splitIntoBubbles：
 * 按换行符与表情包标记拆分为自然连发的文字气泡与独立透明表情包气泡，并限制单轮最大气泡数 (默认 5)
 */
export function splitIntoBubbles(
  cleanTextWithValidStickerTags: string,
  maxBubbles = 5
): AiyuBubbleItem[] {
  const rawLines = String(cleanTextWithValidStickerTags || '')
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const rawItems: AiyuBubbleItem[] = [];
  let stickerCount = 0;

  for (const line of rawLines) {
    const stickerMatch = line.match(/^\[\[STICKER::([^:]+)::([^\]]+)\]\]$/);
    if (stickerMatch) {
      // 单轮最多发 2 张表情包，防止刷屏
      if (stickerCount < 2) {
        stickerCount++;
        const baseName = stickerMatch[1];
        const url = stickerMatch[2];
        const filename = url.split('/').pop() || '';
        rawItems.push({
          type: 'sticker',
          sticker: {
            name: baseName,
            baseName,
            filename,
            url
          }
        });
      }
      continue;
    }

    const cleanedLine = line.replace(/\[\[STICKER::[^\]]+\]\]/g, '').trim();
    if (!cleanedLine) continue;

    // 若单行过长（超过 95 字）且包含明显句末标点，做一次温和自然断句
    if (cleanedLine.length > 95) {
      const sentences = cleanedLine
        .split(/(?<=[！？!?。…])\s*/)
        .map((x) => x.trim())
        .filter(Boolean);
      if (sentences.length >= 2) {
        const mid = Math.ceil(sentences.length / 2);
        const firstHalf = sentences.slice(0, mid).join('');
        const secondHalf = sentences.slice(mid).join('');
        if (firstHalf) rawItems.push({ type: 'text', text: firstHalf });
        if (secondHalf) rawItems.push({ type: 'text', text: secondHalf });
        continue;
      }
    }

    rawItems.push({ type: 'text', text: cleanedLine });
  }

  // 若总气泡数超过 maxBubbles，优先合并相邻文字气泡，绝不丢字
  while (rawItems.length > maxBubbles) {
    let mergedAny = false;
    for (let i = rawItems.length - 2; i >= 0; i--) {
      if (rawItems[i].type === 'text' && rawItems[i + 1].type === 'text') {
        const mergedText = `${(rawItems[i] as any).text}\n${(rawItems[i + 1] as any).text}`;
        rawItems.splice(i, 2, { type: 'text', text: mergedText });
        mergedAny = true;
        break;
      }
    }
    if (!mergedAny) {
      rawItems.pop();
    }
  }

  return rawItems;
}

/**
 * 对应 Aiyu MessageFilterAndSplitter.calculateBubbleTypingDelayMs：
 * 文字按约 45ms/字计算拟真打字停顿（网页端钳制在 600ms ~ 2200ms 兼顾真实呼吸感与流畅度），表情包固定 550ms
 */
export function calculateBubbleTypingDelayMs(item: AiyuBubbleItem, bubbleIndex: number): number {
  if (bubbleIndex === 0) {
    // 第一条气泡在模型推理期间用户已经看到了「正在输入...」，因此首条立即发出无需额外干等
    return 80;
  }
  if (item.type === 'sticker') {
    return 550;
  }
  const charCount = Array.from(item.text).length;
  return Math.min(2200, Math.max(600, charCount * 45));
}
