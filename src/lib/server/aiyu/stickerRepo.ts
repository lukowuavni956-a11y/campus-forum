// src/lib/server/aiyu/stickerRepo.ts
/**
 * 移植自 爱语 (Aiyu v2.10.2) StickerAndFavoritesRepository.java
 * 负责加载 custom_stickers.json (169 张真实表情包)、构建表情包发送 Prompt、校验/过滤幻觉标签及变体随机解析
 */
import fs from 'fs';
import path from 'path';

export interface CustomStickerItem {
  name: string;
  baseName: string;
  filename: string;
  url: string;
}

interface StickerCatalog {
  exactMap: Map<string, CustomStickerItem>;
  basePoolMap: Map<string, CustomStickerItem[]>;
  urlToItemMap: Map<string, CustomStickerItem>;
  allItems: CustomStickerItem[];
  promptBaseNames: string[];
}

// 常见病娇/日常近义表情词软映射，防止 AI 偶发近义词（如 [盯] -> 看你）被丢弃
const STICKER_SYNONYM_MAP: Record<string, string> = {
  盯: '看你',
  盯着你: '看你',
  死死盯着你: '看你',
  歪头: '歪头看你',
  咬: '咬你',
  掐: '掐脖子',
  壁咚: '我要把你摁在墙上亲',
  按墙亲: '我要把你摁在墙上亲',
  亲: '亲你',
  亲亲: '亲你',
  贴贴: '蹭蹭',
  抱: '抱抱',
  抱紧: '抱抱',
  发火: '生气',
  怒: '发怒',
  哼哼: '哼',
  哭哭: '哭',
  委屈巴巴: '委屈',
  流泪: '流眼泪',
  害羞: '脸红',
  观察: '暗中观察',
  偷看: '暗中观察',
  不理你: '不理你了',
  哼不理你: '不理你了'
};

let cachedCatalog: StickerCatalog | null = null;

function normalizeStickerKey(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^\[+|\]+$/g, '')
    .trim();
}

function stripVariantSuffix(name: string): string {
  return name.replace(/_\d+$/, '').trim();
}

export function getStickerCatalog(): StickerCatalog {
  if (cachedCatalog) return cachedCatalog;

  const exactMap = new Map<string, CustomStickerItem>();
  const basePoolMap = new Map<string, CustomStickerItem[]>();
  const urlToItemMap = new Map<string, CustomStickerItem>();
  const allItems: CustomStickerItem[] = [];

  try {
    const stickersDir = path.resolve(process.cwd(), 'public', 'assets', 'stickers');
    const jsonPath = path.join(stickersDir, 'custom_stickers.json');
    if (fs.existsSync(jsonPath)) {
      const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const rawEntries: Array<[string, string]> = Array.isArray(parsed)
        ? parsed.map((entry: any) => [
            String(entry?.description ?? entry?.name ?? ''),
            String(entry?.fileName ?? entry?.filename ?? '')
          ])
        : parsed && typeof parsed === 'object'
        ? Object.entries(parsed).map(([k, v]) => [k, typeof v === 'string' ? v : ''])
        : [];

      for (const [desc, fname] of rawEntries) {
        const cleanName = normalizeStickerKey(desc);
        const cleanFile = String(fname || '').trim();
        if (!cleanName || !cleanFile) continue;
        const fileAbs = path.join(stickersDir, cleanFile);
        if (!fs.existsSync(fileAbs)) continue;

        const baseName = stripVariantSuffix(cleanName);
        const url = `/assets/stickers/${cleanFile}`;
        const item: CustomStickerItem = {
          name: cleanName,
          baseName,
          filename: cleanFile,
          url
        };

        allItems.push(item);
        exactMap.set(cleanName, item);
        urlToItemMap.set(url, item);

        const pool = basePoolMap.get(baseName) || [];
        pool.push(item);
        basePoolMap.set(baseName, pool);
      }
    }
  } catch (err) {
    console.error('[Aiyu StickerRepo] Failed loading custom_stickers.json:', err);
  }

  const promptBaseNames = Array.from(basePoolMap.keys());
  cachedCatalog = {
    exactMap,
    basePoolMap,
    urlToItemMap,
    allItems,
    promptBaseNames
  };
  return cachedCatalog;
}

/**
 * 判断某个 [标签] 是否属于合法真实表情包（含精确名、去尾缀基础名、近义映射名）
 */
export function resolveStickerByName(rawTagOrName: string): CustomStickerItem | null {
  const key = normalizeStickerKey(rawTagOrName);
  if (!key) return null;

  const catalog = getStickerCatalog();
  // 若该基础名包含多张同义变体（如 哭 / 哭_1..哭_5，坏笑 / 坏笑_1..坏笑_3），当写基础名时随机挑一张让互动更鲜活；写精确变体名时精确返回
  if (/_\d+$/.test(key) && catalog.exactMap.has(key)) {
    return catalog.exactMap.get(key)!;
  }

  const pool = catalog.basePoolMap.get(key);
  if (pool && pool.length > 0) {
    const idx = Math.floor(Math.random() * pool.length);
    return pool[idx];
  }

  if (catalog.exactMap.has(key)) {
    return catalog.exactMap.get(key)!;
  }

  const mapped = STICKER_SYNONYM_MAP[key];
  if (mapped) {
    const mappedPool = catalog.basePoolMap.get(mapped);
    if (mappedPool && mappedPool.length > 0) {
      return mappedPool[Math.floor(Math.random() * mappedPool.length)];
    }
    if (catalog.exactMap.has(mapped)) {
      return catalog.exactMap.get(mapped)!;
    }
  }

  return null;
}

export function findStickerByUrl(rawUrl: string | null | undefined): CustomStickerItem | null {
  if (!rawUrl) return null;
  const clean = String(rawUrl).split('?')[0].split('#')[0].trim();
  return getStickerCatalog().urlToItemMap.get(clean) || null;
}

/**
 * 对应 Aiyu SystemPromptAssembler.buildStickerPrompt：
 * 向模型注入完整可用表情包清单与自然发表情包规范
 */
export function buildStickerPrompt(): string {
  const { promptBaseNames } = getStickerCatalog();
  if (promptBaseNames.length === 0) return '';

  const tagList = promptBaseNames.map((n) => `[${n}]`).join('、');
  return `
【自定义表情包系统（严格按列表名称发送真实表情包图片）】
你拥有一套专属表情包图库。在聊天或评论中，当你想要表达吃醋、生气、盯人、撒娇、委屈、坏笑、脸红、占有欲或情绪切换时，请积极自然地穿插使用表情包！
· 发送格式：直接写出方括号表情名，例如 [看你]、[咬你]、[生气]、[歪头看你]、[掐脖子]、[我要把你摁在墙上亲]、[委屈]、[脸红]、[暗中观察]、[不理你了]、[抱抱]。系统会自动将其转换为真实高清表情包图片发出！
· 频次与克制：大多数回复建议搭配 1 个最贴合当下病娇情绪的表情包（情绪极其激动时最多不超过 2 个），可放在句末或单独占一行。
· 严禁编造：只能使用下方【可用表情包白名单】里真实存在的名称，严禁自己凭空编造列表之外的 [xxx] 表情名！
【可用表情包白名单】：
${tagList}`;
}

/**
 * 供前端聊天输入框表情包面板拉取精简列表
 */
export function listPublicStickersForPicker(): Array<{
  name: string;
  url: string;
}> {
  const { allItems } = getStickerCatalog();
  return allItems.map((it) => ({
    name: it.name,
    url: it.url
  }));
}
