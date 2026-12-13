// src/lib/server/aiModelSettings.ts
/**
 * 管理员可多选配置的 AI 智能体模型设置（@jw 智能体 / @yhf AI 伴学助手 / AI 举报审核 / Campus Study 认证与普通通道 独立配置）
 * - Gemini 4 系列对话模型路由至 https://generativelanguage.googleapis.com/v1beta/openai
 * - DeepSeek V4 系列（deepseek-v4-pro / deepseek-v4.1-flash）路由至 https://api.deepseek.com/v1
 * - Kimi 3.1 Pro（kimi-k3.1-pro）优先走七牛云 MaaS（https://api.qnaigc.com/v1 -> moonshotai/kimi-k3.1-pro），失败/限额时自动容灾回退至 Moonshot 官方直连（https://api.moonshot.cn/v1 -> kimi-k3.1-pro）
 * - 支持每个作用域多选多个模型（持久化为 JSON 数组，向后兼容旧版单字符串与旧后缀命名），3 秒内存缓存即时生效
 */
import crypto from 'crypto';
import http from 'http';
import https from 'https';
import { isYhfBotHidden } from '@lib/ai-bots';
import { getDb } from './db';

export type AiBotScope = 'jw' | 'yhf' | 'moderation' | 'study_verified' | 'study_free';

export type AiReasoningEffort =
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max';

export const DEFAULT_HIGHEST_REASONING_EFFORT: AiReasoningEffort = 'max';

export const REASONING_EFFORT_FALLBACK_ORDER: readonly AiReasoningEffort[] = [
  'max',
  'xhigh',
  'high'
];

const VALID_REASONING_EFFORTS = new Set<AiReasoningEffort>([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
]);

/**
 * 返回指定模型的默认最高思考档位（Kimi 3.1 Pro 默认 high，其余模型默认 max）
 */
export function resolveHighestReasoningEffort(modelId?: string): AiReasoningEffort {
  if (isKimiModelId(modelId)) {
    return 'high';
  }
  return DEFAULT_HIGHEST_REASONING_EFFORT;
}

/**
 * 归一化请求的思考档位：
 * - Kimi 3.1 Pro 仅接受 low / high / max（xhigh->max, medium->high, none/minimal->low）
 * - 其余模型未显式传入或为空时一律默认使用最高思考档位（max）
 */
export function normalizeRequestedReasoningEffort(
  raw: unknown,
  modelId?: string
): AiReasoningEffort {
  let effort: AiReasoningEffort = resolveHighestReasoningEffort(modelId);
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean === 'minimum') {
      effort = 'minimal';
    } else if (VALID_REASONING_EFFORTS.has(clean as AiReasoningEffort)) {
      effort = clean as AiReasoningEffort;
    }
  }
  if (isKimiModelId(modelId)) {
    if (effort === 'xhigh' || effort === 'max') return 'max';
    if (effort === 'medium' || effort === 'high') return 'high';
    return 'low';
  }
  return effort;
}

/**
 * 按模型协议约束归一化采样温度：
 * - Moonshot kimi-k3.1-pro 严格仅允许 temperature = 1（其他值上游直接报 400）
 */
export function resolveModelTemperature(
  requested: number | undefined,
  modelId?: string,
  fallback = 0.4
): number {
  if (isKimiModelId(modelId)) {
    return 1;
  }
  if (typeof requested === 'number' && Number.isFinite(requested)) {
    return Math.max(0, Math.min(2, requested));
  }
  return fallback;
}

export const AI_BOT_SCOPES: AiBotScope[] = [
  'jw',
  'yhf',
  'moderation',
  'study_verified',
  'study_free'
];

export function getUpstreamAiBaseUrl(): string {
  const raw = (process.env.JW_AI_BASE_URL || process.env.UPSTREAM_AI_BASE_URL || '').trim();
  return (raw || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, '');
}

export function getUpstreamAiApiKey(): string {
  return (process.env.UPSTREAM_AI_API_KEY || process.env.JW_AI_API_KEY || '').trim();
}

export function getDeepSeekAiBaseUrl(): string {
  const raw = (
    process.env.JW_DEEPSEEK_BASE_URL ||
    process.env.DEEPSEEK_AI_BASE_URL ||
    ''
  ).trim();
  return (raw || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
}

export function getDeepSeekAiApiKey(): string {
  return (process.env.DEEPSEEK_AI_API_KEY || process.env.JW_DEEPSEEK_API_KEY || '').trim();
}

export function getKimiAiBaseUrl(): string {
  const raw = (
    process.env.JW_KIMI_BASE_URL ||
    process.env.KIMI_AI_BASE_URL ||
    process.env.MOONSHOT_AI_BASE_URL ||
    ''
  ).trim();
  return (raw || 'https://api.moonshot.cn/v1').replace(/\/+$/, '');
}

export function getKimiAiApiKey(): string {
  return (
    process.env.KIMI_AI_API_KEY ||
    process.env.JW_KIMI_API_KEY ||
    process.env.MOONSHOT_AI_API_KEY ||
    ''
  ).trim();
}

export function getQiniuAiBaseUrl(): string {
  const raw = (process.env.QINIU_AI_BASE_URL || process.env.JW_QINIU_BASE_URL || '').trim();
  return (raw || 'https://api.qnaigc.com/v1').replace(/\/+$/, '');
}

export function getQiniuAiApiKey(): string {
  return (process.env.QINIU_AI_API_KEY || process.env.JW_QINIU_API_KEY || '').trim();
}

export function getQiniuKimiUpstreamModel(): string {
  const raw = (process.env.QINIU_KIMI_MODEL || '').trim();
  return raw || 'moonshotai/kimi-k3.1-pro';
}

export function getInternalGatewayKeys(): string[] {
  const rawGroups = [
    (process.env.INTERNAL_GATEWAY_KEYS || '').trim(),
    (process.env.STUDY_GATEWAY_KEYS || '').trim(),
    (process.env.JW_GATEWAY_API_KEY || '').trim()
  ];
  const keys = new Set<string>();
  for (const group of rawGroups) {
    if (!group) continue;
    for (const part of group.split(',')) {
      const clean = part.trim();
      if (clean) keys.add(clean);
    }
  }
  return Array.from(keys);
}

export function isValidStudyGatewayKey(candidate: string): boolean {
  const clean = String(candidate || '').trim();
  if (!clean) return false;
  const keys = getInternalGatewayKeys();
  if (keys.length === 0) return false;

  const candidateDigest = crypto.createHash('sha256').update(clean, 'utf8').digest();
  let matched = false;
  for (const key of keys) {
    const keyDigest = crypto.createHash('sha256').update(key, 'utf8').digest();
    if (crypto.timingSafeEqual(candidateDigest, keyDigest)) {
      matched = true;
    }
  }
  return matched;
}

export const FALLBACK_GEMINI4_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-argon',
  'gemini-4-carbon',
  'gemini-4-neon'
] as const;

export const DEEPSEEK_V4_MODELS = [
  'deepseek-v4-pro',
  'deepseek-v4.1-flash'
] as const;

export const KIMI_MODELS = ['kimi-k3.1-pro'] as const;

const DEEPSEEK_V4_SET = new Set<string>(DEEPSEEK_V4_MODELS);
const KIMI_MODEL_SET = new Set<string>(KIMI_MODELS);

// 仅生成图片、向量或语音、不适合对话的模型不在可选列表中展示
const NON_CHAT_MODEL_RE = /image|embedding|tts|imagen|veo|banana/i;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-/]{1,95}$/;
const GEMINI_4_PREFIX_RE = /^gemini-4-/i;

export function isPlausibleModelId(raw: unknown): raw is string {
  return typeof raw === 'string' && MODEL_ID_RE.test(raw.trim());
}

export function isDeepSeekV4ModelId(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  return DEEPSEEK_V4_SET.has(raw.trim().toLowerCase());
}

export function isKimiModelId(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  return KIMI_MODEL_SET.has(raw.trim().toLowerCase());
}

/**
 * 校验是否为合法的 Gemini 4 系列对话模型 ID
 */
export function isGemini4ChatModelId(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const clean = raw.trim();
  return (
    MODEL_ID_RE.test(clean) &&
    GEMINI_4_PREFIX_RE.test(clean) &&
    !NON_CHAT_MODEL_RE.test(clean)
  );
}

/**
 * 校验是否为全站允许提供的对话模型（Gemini 4 系列 + DeepSeek V4 系列 + Kimi 3.1 Pro）
 */
export function isSupportedChatModelId(raw: unknown): raw is string {
  return isGemini4ChatModelId(raw) || isDeepSeekV4ModelId(raw) || isKimiModelId(raw);
}

export interface ResolvedModelUpstream {
  baseUrl: string;
  apiKey: string;
  upstreamModel: string;
  provider: 'qiniu-kimi' | 'kimi' | 'deepseek' | 'gemini4';
}

/**
 * 按模型 ID 解析有序的上游候选通道链（支持同模型多通道自动容灾）：
 * - kimi-k3.1-pro：优先七牛云 MaaS（moonshotai/kimi-k3.1-pro），未配置或额度耗尽时无缝回退 Moonshot 官方（kimi-k3.1-pro）
 */
export function resolveModelUpstreams(modelId: string): ResolvedModelUpstream[] {
  const clean = String(modelId || '').trim().replace(/^.*\//, '').toLowerCase();
  if (KIMI_MODEL_SET.has(clean) || /^kimi-?k?3/i.test(clean)) {
    const chain: ResolvedModelUpstream[] = [];
    const qiniuKey = getQiniuAiApiKey();
    if (qiniuKey) {
      chain.push({
        baseUrl: getQiniuAiBaseUrl(),
        apiKey: qiniuKey,
        upstreamModel: getQiniuKimiUpstreamModel(),
        provider: 'qiniu-kimi'
      });
    }
    const moonshotKey = getKimiAiApiKey();
    if (moonshotKey) {
      chain.push({
        baseUrl: getKimiAiBaseUrl(),
        apiKey: moonshotKey,
        upstreamModel: 'kimi-k3.1-pro',
        provider: 'kimi'
      });
    }
    if (chain.length > 0) return chain;
    return [
      {
        baseUrl: getKimiAiBaseUrl(),
        apiKey: '',
        upstreamModel: 'kimi-k3.1-pro',
        provider: 'kimi'
      }
    ];
  }
  if (DEEPSEEK_V4_SET.has(clean) || /^deepseek-v4/i.test(clean)) {
    return [
      {
        baseUrl: getDeepSeekAiBaseUrl(),
        apiKey: getDeepSeekAiApiKey(),
        upstreamModel: clean,
        provider: 'deepseek'
      }
    ];
  }
  return [
    {
      baseUrl: getUpstreamAiBaseUrl(),
      apiKey: getUpstreamAiApiKey(),
      upstreamModel: clean,
      provider: 'gemini4'
    }
  ];
}

/**
 * 按模型 ID 解析首选上游 Base URL、API Key 与真实上游模型名
 */
export function resolveModelUpstream(modelId: string): ResolvedModelUpstream {
  return resolveModelUpstreams(modelId)[0];
}

/**
 * 将模型名无缝归一化为当前支持的 Gemini 4 / DeepSeek V4 / Kimi 3.1 Pro 标准模型 ID
 */
export function normalizeSupportedModelId(raw: unknown, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const stripped = raw.trim().replace(/^.*\//, '');
  if (!stripped) return fallback;

  if (/^kimi-?k?3(?:\.1)?-?pro(?:$|[-_])/i.test(stripped)) {
    return 'kimi-k3.1-pro';
  }
  if (/^deepseek-v4-pro(?:$|[-_])/i.test(stripped)) {
    return 'deepseek-v4-pro';
  }
  if (/^deepseek-v4(?:\.1)?-flash(?:$|[-_])/i.test(stripped)) {
    return 'deepseek-v4.1-flash';
  }
  if (/^gemini-4-hydrogen(?:$|[-_])/i.test(stripped) || /^4h$/i.test(stripped)) {
    return 'gemini-4-hydrogen';
  }
  if (/^gemini-4-carbon(?:$|[-_])/i.test(stripped)) {
    return 'gemini-4-carbon';
  }
  if (/^gemini-4-argon(?:$|[-_])/i.test(stripped)) {
    return 'gemini-4-argon';
  }
  if (/^gemini-4-neon(?:$|[-_])/i.test(stripped)) {
    return 'gemini-4-neon';
  }
  if (/^gemini-3/i.test(stripped)) {
    return 'gemini-4-hydrogen';
  }
  if (isGemini4ChatModelId(stripped)) {
    return stripped.toLowerCase();
  }
  return fallback;
}

// 兼容旧导入名
export const normalizeGemini4ModelId = normalizeSupportedModelId;

const envJwModel = normalizeSupportedModelId(process.env.JW_AI_MODEL, 'gemini-4-hydrogen');
const envStudyVerified = normalizeSupportedModelId(
  process.env.JW_STUDY_VERIFIED_MODEL,
  'gemini-4-carbon'
);
const envStudyFree = normalizeSupportedModelId(
  process.env.JW_STUDY_FREE_MODEL,
  'gemini-4-hydrogen'
);

export const DEFAULT_AI_MODEL = envJwModel || 'gemini-4-hydrogen';
export const DEFAULT_STUDY_VERIFIED_MODEL = envStudyVerified || 'gemini-4-carbon';
export const DEFAULT_STUDY_FREE_MODEL = envStudyFree || 'gemini-4-hydrogen';

export const SCOPE_DEFAULT_MODELS_LIST: Record<AiBotScope, string[]> = {
  jw: [DEFAULT_AI_MODEL],
  yhf: [DEFAULT_AI_MODEL],
  moderation: [DEFAULT_AI_MODEL],
  study_verified: Array.from(
    new Set([
      'kimi-k3.1-pro',
      DEFAULT_STUDY_VERIFIED_MODEL,
      'gemini-4-argon',
      'gemini-4-neon',
      'gemini-4-hydrogen',
      'deepseek-v4-pro',
      'deepseek-v4.1-flash'
    ])
  ),
  study_free: [DEFAULT_STUDY_FREE_MODEL]
};

export const SCOPE_DEFAULT_MODELS: Record<AiBotScope, string> = {
  jw: SCOPE_DEFAULT_MODELS_LIST.jw[0],
  yhf: SCOPE_DEFAULT_MODELS_LIST.yhf[0],
  moderation: SCOPE_DEFAULT_MODELS_LIST.moderation[0],
  study_verified: SCOPE_DEFAULT_MODELS_LIST.study_verified[0],
  study_free: SCOPE_DEFAULT_MODELS_LIST.study_free[0]
};

const settingKey = (scope: AiBotScope): string => `ai_model_${scope}`;

let settingsCache: { ts: number; map: Record<AiBotScope, string[]> } | null = null;
let relayModelsCache: {
  ts: number;
  ids: string[];
  live: boolean;
  deepseekOnline: boolean;
  kimiOnline: boolean;
  kimiQiniuOnline: boolean;
  kimiMoonshotOnline: boolean;
} | null = null;

export function isValidAiScope(raw: unknown): raw is AiBotScope {
  if (raw === 'yhf' && isYhfBotHidden()) return false;
  return typeof raw === 'string' && (AI_BOT_SCOPES as string[]).includes(raw);
}

function parseStoredScopeModels(rawValue: unknown, scope: AiBotScope): string[] {
  const fallback = [...SCOPE_DEFAULT_MODELS_LIST[scope]];
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    return fallback;
  }
  const trimmed = rawValue.trim();
  let rawItems: unknown[] = [];

  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        rawItems = parsed;
      }
    } catch {
      rawItems = [];
    }
  } else if (trimmed.includes(',')) {
    rawItems = trimmed.split(',');
  } else {
    rawItems = [trimmed];
  }

  const normalized: string[] = [];
  for (const item of rawItems) {
    const clean = normalizeSupportedModelId(item, '');
    if (clean && isSupportedChatModelId(clean) && !normalized.includes(clean)) {
      normalized.push(clean);
    }
  }

  return normalized.length > 0 ? normalized : fallback;
}

function readAllSettings(): Record<AiBotScope, string[]> {
  const now = Date.now();
  if (settingsCache && now - settingsCache.ts < 3000) return settingsCache.map;
  const map: Record<AiBotScope, string[]> = {
    jw: [...SCOPE_DEFAULT_MODELS_LIST.jw],
    yhf: [...SCOPE_DEFAULT_MODELS_LIST.yhf],
    moderation: [...SCOPE_DEFAULT_MODELS_LIST.moderation],
    study_verified: [...SCOPE_DEFAULT_MODELS_LIST.study_verified],
    study_free: [...SCOPE_DEFAULT_MODELS_LIST.study_free]
  };
  try {
    const rows = getDb()
      .prepare("SELECT key, value FROM app_settings WHERE key LIKE 'ai_model_%'")
      .all() as Array<{ key: string; value: string }>;
    for (const row of rows) {
      const scope = row.key.replace(/^ai_model_/, '');
      if (isValidAiScope(scope) || scope === 'yhf') {
        const typedScope = scope as AiBotScope;
        if ((AI_BOT_SCOPES as string[]).includes(typedScope)) {
          map[typedScope] = parseStoredScopeModels(row.value, typedScope);
        }
      }
    }
  } catch {
    // app_settings 表尚未迁移完成时回退默认模型列表
  }
  settingsCache = { ts: now, map };
  return map;
}

/**
 * 获取指定作用域当前启用的全部模型列表（管理员多选结果，按优先级排列，至少包含 1 个模型）
 */
export function getActiveAiModels(scope: AiBotScope = 'jw'): string[] {
  const list = readAllSettings()[scope];
  if (Array.isArray(list) && list.length > 0) {
    return [...list];
  }
  return [...(SCOPE_DEFAULT_MODELS_LIST[scope] || [DEFAULT_AI_MODEL])];
}

/**
 * 获取指定作用域当前首选模型（列表第 1 项）
 */
export function getActiveAiModel(scope: AiBotScope = 'jw'): string {
  return getActiveAiModels(scope)[0] || SCOPE_DEFAULT_MODELS[scope] || DEFAULT_AI_MODEL;
}

export interface AiModelScopeSettingDto {
  scope: AiBotScope;
  model: string;
  models: string[];
  updatedAt: number | null;
  updatedBy: string | null;
}

export function getAllAiModelSettings(): AiModelScopeSettingDto[] {
  const current = readAllSettings();
  const meta = new Map<string, { updated_at: number; updated_by: string | null }>();
  try {
    const rows = getDb()
      .prepare("SELECT key, updated_at, updated_by FROM app_settings WHERE key LIKE 'ai_model_%'")
      .all() as Array<{ key: string; updated_at: number; updated_by: string | null }>;
    for (const r of rows) meta.set(r.key, { updated_at: r.updated_at, updated_by: r.updated_by });
  } catch {
    // 忽略
  }
  const visibleScopes = isYhfBotHidden()
    ? AI_BOT_SCOPES.filter((s) => s !== 'yhf')
    : AI_BOT_SCOPES;
  return visibleScopes.map((scope) => {
    const m = meta.get(settingKey(scope));
    const models =
      current[scope] && current[scope].length > 0
        ? [...current[scope]]
        : [...SCOPE_DEFAULT_MODELS_LIST[scope]];
    return {
      scope,
      model: models[0],
      models,
      updatedAt: m?.updated_at ?? null,
      updatedBy: m?.updated_by ?? null
    };
  });
}

export function setActiveAiModels(
  scope: AiBotScope,
  models: string[],
  updatedBy: string
): string[] {
  const normalized: string[] = [];
  for (const raw of models) {
    const clean = normalizeSupportedModelId(raw, '');
    if (clean && isSupportedChatModelId(clean) && !normalized.includes(clean)) {
      normalized.push(clean);
    }
  }
  if (normalized.length === 0) {
    throw new Error('至少需要选择 1 个有效的模型');
  }
  const serialized = JSON.stringify(normalized);
  getDb()
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at, updated_by)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
    )
    .run(settingKey(scope), serialized, Date.now(), updatedBy);
  settingsCache = null;
  return normalized;
}

export function setActiveAiModel(scope: AiBotScope, model: string, updatedBy: string): void {
  setActiveAiModels(scope, [model], updatedBy);
}

interface RelayModelsPayload {
  data?: Array<{ id?: unknown }>;
}

function fetchModelsFromEndpoint(
  baseUrl: string,
  apiKey: string,
  timeoutMs = 5000
): Promise<string[]> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(`${baseUrl}/models`);
    } catch (e) {
      reject(e);
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
          'User-Agent': 'OpenAI/v1'
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer | string) => {
          chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        });
        res.on('end', () => {
          try {
            const status = res.statusCode ?? 0;
            if (status < 200 || status >= 300) {
              reject(new Error(`HTTP ${status}`));
              return;
            }
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RelayModelsPayload;
            const list = Array.isArray(data.data) ? data.data : [];
            const ids = list
              .map((m) => (typeof m.id === 'string' ? m.id.trim() : ''))
              .filter((id): id is string => isPlausibleModelId(id));
            resolve(ids);
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('upstream models timeout')));
    req.on('error', reject);
    req.end();
  });
}

const PREFERRED_MODEL_ORDER: Record<string, number> = {
  'kimi-k3.1-pro': 0,
  'deepseek-v4-pro': 1,
  'deepseek-v4.1-flash': 2,
  'gemini-4-hydrogen': 3,
  'gemini-4-argon': 4,
  'gemini-4-carbon': 5,
  'gemini-4-neon': 6
};

/**
 * 获取当前全部可用的对话模型列表（Kimi 3.1 Pro + DeepSeek V4 系列 + Gemini 4 系列，60 秒缓存）
 */
export async function listAvailableAiModels(
  force = false
): Promise<{
  ids: string[];
  live: boolean;
  deepseekOnline: boolean;
  kimiOnline: boolean;
  kimiQiniuOnline: boolean;
  kimiMoonshotOnline: boolean;
}> {
  const now = Date.now();
  if (!force && relayModelsCache && now - relayModelsCache.ts < 60000) {
    return {
      ids: relayModelsCache.ids,
      live: relayModelsCache.live,
      deepseekOnline: relayModelsCache.deepseekOnline,
      kimiOnline: relayModelsCache.kimiOnline,
      kimiQiniuOnline: relayModelsCache.kimiQiniuOnline,
      kimiMoonshotOnline: relayModelsCache.kimiMoonshotOnline
    };
  }

  const upstreamKey = getUpstreamAiApiKey();
  const deepseekKey = getDeepSeekAiApiKey();
  const qiniuKey = getQiniuAiApiKey();
  const kimiKey = getKimiAiApiKey();

  const [geminiRes, deepseekRes, qiniuRes, kimiRes] = await Promise.allSettled([
    upstreamKey
      ? fetchModelsFromEndpoint(getUpstreamAiBaseUrl(), upstreamKey, 5500)
      : Promise.resolve<string[]>([]),
    deepseekKey
      ? fetchModelsFromEndpoint(getDeepSeekAiBaseUrl(), deepseekKey, 4500)
      : Promise.resolve<string[]>([]),
    qiniuKey
      ? fetchModelsFromEndpoint(getQiniuAiBaseUrl(), qiniuKey, 4500)
      : Promise.resolve<string[]>([]),
    kimiKey
      ? fetchModelsFromEndpoint(getKimiAiBaseUrl(), kimiKey, 4500)
      : Promise.resolve<string[]>([])
  ]);

  let geminiIds: string[] = [];
  let live = false;
  if (geminiRes.status === 'fulfilled') {
    geminiIds = geminiRes.value.filter((id) => isGemini4ChatModelId(id));
    live = geminiIds.length > 0;
  }
  if (!live) {
    geminiIds = [...FALLBACK_GEMINI4_MODELS];
  }

  const deepseekOnline =
    deepseekRes.status === 'fulfilled' && deepseekRes.value.length > 0;
  const qiniuTargetModel = getQiniuKimiUpstreamModel().toLowerCase();
  const kimiQiniuOnline =
    qiniuRes.status === 'fulfilled' &&
    qiniuRes.value.some((id) => id.toLowerCase() === qiniuTargetModel || /kimi-k3\.1-pro$/i.test(id));
  const kimiMoonshotOnline =
    kimiRes.status === 'fulfilled' &&
    kimiRes.value.some((id) => /^kimi-k3\.1-pro$/i.test(id));
  const kimiOnline = kimiQiniuOnline || kimiMoonshotOnline;

  const chatIds = Array.from(
    new Set(
      [...KIMI_MODELS, ...DEEPSEEK_V4_MODELS, ...geminiIds].filter((id) =>
        isSupportedChatModelId(id)
      )
    )
  );
  chatIds.sort((a, b) => {
    const oa = PREFERRED_MODEL_ORDER[a] ?? 99;
    const ob = PREFERRED_MODEL_ORDER[b] ?? 99;
    if (oa !== ob) return oa - ob;
    return a.localeCompare(b);
  });

  relayModelsCache = {
    ts: now,
    ids: chatIds,
    live,
    deepseekOnline,
    kimiOnline,
    kimiQiniuOnline,
    kimiMoonshotOnline
  };
  return {
    ids: chatIds,
    live,
    deepseekOnline,
    kimiOnline,
    kimiQiniuOnline,
    kimiMoonshotOnline
  };
}
