// src/lib/server/aiQuota.ts
/**
 * 校园论坛 & Campus Study 统一 AI 服务准入（手机号绑定门禁）与每周美元限额计费引擎
 *
 * 规则：
 * 1. 仅在 Campus Study 学习工作台中使用 AI 服务必须绑定手机号，且仅 Campus Study 消耗每周美元余额；
 *    校园论坛内的所有功能（包括发帖、评论、点赞、群聊、加密私信以及 @jw 智能体）既无需绑定手机号，也不消耗任何每周余额。
 * 2. 每自然周（北京时间周一 00:00:00 重置）按认证等级统计 Campus Study 的 USD 消耗（以微美元 1 USD = 1_000_000 micros 整数记账）：
 *    - 未经认证用户：每周最多 $20.00
 *    - 经过认证用户 · 黑 V / 金 V：每周最多 $50.00
 *    - 经过认证用户 · 蓝 V：每周最多 $100.00
 * 3. 单次模型调用计费规则：
 *    - kimi-k3.1-pro：每次调用前置扣 $0.10，再叠加 $3.00 / 1M 输入与 $12.00 / 1M 输出 Token 费用
 *    - deepseek-v4-pro / deepseek-v4.1-flash：每次调用前置扣 $0.10，再叠加 DeepSeek 官方标准定价 10 倍的 Token 费用
 *    - gemini-4-hydrogen (4h)：每次调用前置扣 $1.00，再叠加 Google 官方真实 API Token 价格
 *    - 其他所有模型（如 gemini-4-argon / carbon / neon）：每次调用前置扣 $3.00，再叠加 Google 官方真实 API Token 价格
 */
import type Database from 'better-sqlite3';
import { isProtectedAdminUser } from './adminAuth';
import { resolveUserVerification } from './auth';
import { getDb } from './db';
import { isPhoneBindingConfigured } from './phone';
import { toPhoneBindingInfo } from './phoneBinding';
import { getSmsProvider } from './sms';
import type { UserEntity } from './types/db';

export const MICROS_PER_USD = 1_000_000;
export const KIMI_PRO_CALL_FEE_MICROS = 100_000; // $0.10
export const DEEPSEEK_V4_CALL_FEE_MICROS = 100_000; // $0.10
export const HYDROGEN_4H_CALL_FEE_MICROS = 1 * MICROS_PER_USD; // $1.00
export const OTHER_MODEL_CALL_FEE_MICROS = 3 * MICROS_PER_USD; // $3.00

// Google Gemini 4 Carbon / Argon 官方标准价生效时间点（2026-12-01 00:00:00 UTC）
const GEMINI4_STANDARD_PRICE_EFFECTIVE_UTC_MS = Date.UTC(2026, 11, 1, 0, 0, 0);

export type AiQuotaTier = 'unverified' | 'black' | 'gold' | 'blue';

export interface ModelTokenPricing {
  /** 每百万输入 Token 价格（微美元，即 $1.00 = 1_000_000） */
  inputMicrosPerMillion: number;
  /** 每百万输出 Token（含思考 Token）价格（微美元） */
  outputMicrosPerMillion: number;
}

export function isKimiModel(model: string): boolean {
  const clean = String(model || '').trim();
  return /kimi-?k?3(?:\.1)?-?pro/i.test(clean);
}

export function isDeepSeekV4Model(model: string): boolean {
  const clean = String(model || '').trim();
  return /deepseek-v4-pro|deepseek-v4(?:\.1)?-flash/i.test(clean);
}

export function isHydrogen4hModel(model: string): boolean {
  const clean = String(model || '').trim();
  return /gemini-4-hydrogen|(^|[/:\s_-])4h($|[/:\s_-])/i.test(clean);
}

export function getModelPerCallFeeMicros(model: string): number {
  if (isKimiModel(model)) return KIMI_PRO_CALL_FEE_MICROS;
  if (isDeepSeekV4Model(model)) return DEEPSEEK_V4_CALL_FEE_MICROS;
  if (isHydrogen4hModel(model)) return HYDROGEN_4H_CALL_FEE_MICROS;
  return OTHER_MODEL_CALL_FEE_MICROS;
}

/**
 * 各模型 Token 计价表（单位：微美元 / 1M Tokens）：
 * - deepseek-v4-pro (官方标准价 $1.32/$3.96 的 10 倍):    $13.20 / 1M 输入，$39.60 / 1M 输出
 * - deepseek-v4.1-flash (官方标准价 $0.30/$1.20 的 10 倍): $3.00 / 1M 输入，$12.00 / 1M 输出
 * - gemini-4-hydrogen (4h): $1.50 / 1M 输入，$7.50 / 1M 输出（含思考 Token）
 * - gemini-4-neon:          $3.00 / 1M 输入，$15.00 / 1M 输出（含思考 Token）
 * - gemini-4-carbon / argon: 2026-11-30 前官方首发价 $2.00 / $10.00；2026-12-01 起官方标准价 $4.00 / $20.00
 */
const DEFAULT_PRICING: ModelTokenPricing = {
  inputMicrosPerMillion: 3_000_000,
  outputMicrosPerMillion: 15_000_000
};

export function resolveModelPricing(
  model: string,
  nowMs = Date.now()
): ModelTokenPricing {
  const clean = String(model || '').trim();
  if (isKimiModel(clean)) {
    return { inputMicrosPerMillion: 3_000_000, outputMicrosPerMillion: 12_000_000 };
  }
  if (/deepseek-v4-pro/i.test(clean)) {
    return { inputMicrosPerMillion: 13_200_000, outputMicrosPerMillion: 39_600_000 };
  }
  if (/deepseek-v4(?:\.1)?-flash/i.test(clean)) {
    return { inputMicrosPerMillion: 3_000_000, outputMicrosPerMillion: 12_000_000 };
  }
  if (isHydrogen4hModel(clean)) {
    return { inputMicrosPerMillion: 1_500_000, outputMicrosPerMillion: 7_500_000 };
  }
  if (/gemini-4-neon/i.test(clean)) {
    return { inputMicrosPerMillion: 3_000_000, outputMicrosPerMillion: 15_000_000 };
  }
  if (/gemini-4-(?:carbon|argon)/i.test(clean)) {
    if (nowMs >= GEMINI4_STANDARD_PRICE_EFFECTIVE_UTC_MS) {
      return { inputMicrosPerMillion: 4_000_000, outputMicrosPerMillion: 20_000_000 };
    }
    return { inputMicrosPerMillion: 2_000_000, outputMicrosPerMillion: 10_000_000 };
  }
  return DEFAULT_PRICING;
}

export const MAX_TOKEN_COUNT_PER_CALL = 100_000_000;
export const MAX_LOG_MICROS = 1_000_000_000_000;

export function sanitizeNonNegativeInt(
  val: unknown,
  max = MAX_TOKEN_COUNT_PER_CALL
): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const rounded = Math.round(n);
  if (!Number.isFinite(rounded) || rounded <= 0) return 0;
  return Math.min(max, rounded);
}

export function sanitizeNowMs(nowMs?: number): number {
  return typeof nowMs === 'number' && Number.isFinite(nowMs) && nowMs > 0
    ? Math.floor(nowMs)
    : Date.now();
}

/**
 * 计算单次 AI 调用总费用（微美元整数）：
 * - deepseek-v4-pro / deepseek-v4.1-flash：单次前置扣 $0.10 + 10 倍官方定价 Token 费
 * - 4h (gemini-4-hydrogen)：单次前置扣 $1.00 + 官方真实 API Token 费用
 * - 其余模型：单次前置扣 $3.00 + 官方真实 API Token 费用
 */
export function calculateAiCallCostMicros(
  model: string,
  promptTokens: number,
  completionTokens: number,
  nowMs = Date.now()
): number {
  const safeNow = sanitizeNowMs(nowMs);
  const pTokens = sanitizeNonNegativeInt(promptTokens, MAX_TOKEN_COUNT_PER_CALL);
  const cTokens = sanitizeNonNegativeInt(completionTokens, MAX_TOKEN_COUNT_PER_CALL);
  if (pTokens === 0 && cTokens === 0) return 0;

  const perCallFeeMicros = getModelPerCallFeeMicros(model);
  const pricing = resolveModelPricing(model, safeNow);
  const rawTokenMicros =
    (pTokens * pricing.inputMicrosPerMillion + cTokens * pricing.outputMicrosPerMillion) /
    1_000_000;
  const safeTokenMicros =
    Number.isFinite(rawTokenMicros) && rawTokenMicros > 0
      ? Math.min(MAX_LOG_MICROS, Math.ceil(rawTokenMicros))
      : 0;
  return Math.min(MAX_LOG_MICROS, perCallFeeMicros + safeTokenMicros);
}

/**
 * 按文本字符长度兜底估算 Token 数（当流式响应被中途打断未返回 usage 时使用）
 */
export function estimateTokensFromText(text: string): number {
  const clean = String(text || '');
  if (!clean) return 0;
  let cjkChars = 0;
  let otherChars = 0;
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    if (code >= 0x2e80 && code <= 0x9fff) cjkChars++;
    else otherChars++;
  }
  return Math.max(1, Math.ceil(cjkChars * 1.5 + otherChars / 3.8));
}

/**
 * 计算北京时间 (UTC+8) 自然周窗口（周一 00:00:00 起，下周一 00:00:00 重置）
 */
export function getBeijingWeekWindow(nowMs = Date.now()): {
  weekKey: string;
  weekStartAt: number;
  resetAt: number;
} {
  const tzOffsetMs = 8 * 3600 * 1000;
  const bjDate = new Date(nowMs + tzOffsetMs);
  const utcDay = bjDate.getUTCDay(); // 0=周日, 1=周一, ..., 6=周六
  const daysSinceMonday = utcDay === 0 ? 6 : utcDay - 1;

  const mondayUtcMidnightMs = Date.UTC(
    bjDate.getUTCFullYear(),
    bjDate.getUTCMonth(),
    bjDate.getUTCDate() - daysSinceMonday,
    0,
    0,
    0,
    0
  );
  const weekStartAt = mondayUtcMidnightMs - tzOffsetMs;
  const resetAt = weekStartAt + 7 * 24 * 3600 * 1000;
  const weekKey = new Date(mondayUtcMidnightMs).toISOString().slice(0, 10);

  return { weekKey, weekStartAt, resetAt };
}

/**
 * 解析用户的每周 AI 限额等级与微美元上限：
 * - 未认证：$20.00 / 周
 * - 黑 V / 金 V：$50.00 / 周
 * - 蓝 V：$100.00 / 周
 */
export function resolveWeeklyQuotaTier(
  user?: {
    verified?: number | boolean | null;
    verified_type?: string | null;
    verifiedType?: string | null;
    is_admin?: number | boolean | null;
    account?: string | null;
    uid?: string | null;
  } | null
): {
  tier: AiQuotaTier;
  tierLabelZh: string;
  tierLabelEn: string;
  limitMicros: number;
  limitUsd: number;
} {
  const ver = resolveUserVerification(user);
  if (!ver.verified || !ver.verifiedType) {
    return {
      tier: 'unverified',
      tierLabelZh: '未认证用户',
      tierLabelEn: 'Unverified',
      limitMicros: 20 * MICROS_PER_USD,
      limitUsd: 20
    };
  }
  if (ver.verifiedType === 'blue') {
    return {
      tier: 'blue',
      tierLabelZh: '蓝 V 认证',
      tierLabelEn: 'Blue Verified',
      limitMicros: 100 * MICROS_PER_USD,
      limitUsd: 100
    };
  }
  if (ver.verifiedType === 'black') {
    return {
      tier: 'black',
      tierLabelZh: '黑 V 认证',
      tierLabelEn: 'Black Verified',
      limitMicros: 50 * MICROS_PER_USD,
      limitUsd: 50
    };
  }
  return {
    tier: 'gold',
    tierLabelZh: '金 V 认证',
    tierLabelEn: 'Gold Verified',
    limitMicros: 50 * MICROS_PER_USD,
    limitUsd: 50
  };
}

export function formatUsdFromMicros(micros: number): string {
  const usd = Math.max(0, micros) / MICROS_PER_USD;
  if (usd === 0) return '0.00';
  if (usd < 0.01) return usd.toFixed(4);
  return usd.toFixed(2);
}

export interface AiQuotaSummaryDto {
  phoneRequired: boolean;
  phoneBound: boolean;
  phoneMasked: string | null;
  smsBindingAvailable: boolean;
  tier: AiQuotaTier;
  tierLabelZh: string;
  tierLabelEn: string;
  weekKey: string;
  weekStartAt: number;
  resetAt: number;
  limitMicros: number;
  usedMicros: number;
  remainingMicros: number;
  limitUsd: number;
  usedUsd: number;
  remainingUsd: number;
  usedFormatted: string;
  limitFormatted: string;
  remainingFormatted: string;
  percentUsed: number;
  exhausted: boolean;
  canUseAi: boolean;
}

export function getWeeklyUsedMicrosStrict(
  uid: string,
  weekKey: string,
  phoneHash?: string | null
): number {
  const cleanUid = String(uid || '').trim();
  const cleanHash = typeof phoneHash === 'string' ? phoneHash.trim() : '';
  if (!cleanUid && !cleanHash) return 0;
  const db = getDb();
  let uidTotal = 0;
  if (cleanUid) {
    const uRow = db
      .prepare(
        "SELECT COALESCE(SUM(cost_micros), 0) AS total FROM ai_usage_logs WHERE uid = ? AND week_key = ? AND scope = 'study'"
      )
      .get(cleanUid, weekKey) as { total: number } | undefined;
    uidTotal = sanitizeNonNegativeInt(uRow?.total ?? 0, MAX_LOG_MICROS);
  }
  let phoneTotal = 0;
  if (cleanHash) {
    const pRow = db
      .prepare(
        "SELECT COALESCE(SUM(cost_micros), 0) AS total FROM ai_usage_logs WHERE phone_hash = ? AND week_key = ? AND scope = 'study'"
      )
      .get(cleanHash, weekKey) as { total: number } | undefined;
    phoneTotal = sanitizeNonNegativeInt(pRow?.total ?? 0, MAX_LOG_MICROS);
  }
  return Math.max(uidTotal, phoneTotal);
}

export function getWeeklyUsedMicros(
  uid: string,
  weekKey: string,
  phoneHash?: string | null
): number {
  try {
    return getWeeklyUsedMicrosStrict(uid, weekKey, phoneHash);
  } catch {
    return 0;
  }
}

export interface AiQuotaQueryOptions {
  /** 是否要求必须绑定手机号（仅 Campus Study 为 true，校园论坛全部功能为 false） */
  requirePhone?: boolean;
  nowMs?: number;
  strict?: boolean;
}

export function getUserAiQuotaSummary(
  user: UserEntity,
  nowMsOrOptions: number | AiQuotaQueryOptions = Date.now(),
  extraOptions?: { requirePhone?: boolean; strict?: boolean }
): AiQuotaSummaryDto {
  const opts: AiQuotaQueryOptions =
    typeof nowMsOrOptions === 'number'
      ? {
          nowMs: nowMsOrOptions,
          requirePhone: extraOptions?.requirePhone,
          strict: extraOptions?.strict
        }
      : nowMsOrOptions;
  const nowMs = sanitizeNowMs(opts.nowMs);
  const requirePhone = Boolean(opts.requirePhone);
  const strict = Boolean(opts.strict);

  const phoneInfo = toPhoneBindingInfo(user);
  const tierInfo = resolveWeeklyQuotaTier(user);
  const windowInfo = getBeijingWeekWindow(nowMs);
  const usedMicros = strict
    ? getWeeklyUsedMicrosStrict(user.uid, windowInfo.weekKey, user.phone_hash)
    : getWeeklyUsedMicros(user.uid, windowInfo.weekKey, user.phone_hash);
  const remainingMicros = Math.max(0, tierInfo.limitMicros - usedMicros);
  const rawPercent = tierInfo.limitMicros > 0 ? (usedMicros / tierInfo.limitMicros) * 100 : 100;
  const percentUsed = Math.min(100, Math.max(0, Number(rawPercent.toFixed(2))));
  const exhausted = usedMicros >= tierInfo.limitMicros;

  return {
    phoneRequired: requirePhone,
    phoneBound: phoneInfo.phoneBound,
    phoneMasked: phoneInfo.phoneMasked,
    smsBindingAvailable: isPhoneBindingConfigured() && Boolean(getSmsProvider()),
    tier: tierInfo.tier,
    tierLabelZh: tierInfo.tierLabelZh,
    tierLabelEn: tierInfo.tierLabelEn,
    weekKey: windowInfo.weekKey,
    weekStartAt: windowInfo.weekStartAt,
    resetAt: windowInfo.resetAt,
    limitMicros: tierInfo.limitMicros,
    usedMicros,
    remainingMicros,
    limitUsd: Number((tierInfo.limitMicros / MICROS_PER_USD).toFixed(4)),
    usedUsd: Number((usedMicros / MICROS_PER_USD).toFixed(6)),
    remainingUsd: Number((remainingMicros / MICROS_PER_USD).toFixed(6)),
    usedFormatted: formatUsdFromMicros(usedMicros),
    limitFormatted: tierInfo.limitUsd.toFixed(2),
    remainingFormatted: formatUsdFromMicros(remainingMicros),
    percentUsed,
    exhausted,
    canUseAi: (requirePhone ? phoneInfo.phoneBound : true) && !exhausted
  };
}

export type AiEligibilityResult =
  | { allowed: true; summary: AiQuotaSummaryDto }
  | {
      allowed: false;
      code:
        | 'PHONE_BINDING_REQUIRED'
        | 'AI_WEEKLY_QUOTA_EXCEEDED'
        | 'QUOTA_CHECK_UNAVAILABLE'
        | 'USER_BANNED';
      httpStatus: 403 | 503;
      message: string;
      summary: AiQuotaSummaryDto;
    };

function buildFallbackDeniedSummary(
  nowMs: number,
  requirePhone: boolean,
  user?: UserEntity | null
): AiQuotaSummaryDto {
  const emptyWindow = getBeijingWeekWindow(sanitizeNowMs(nowMs));
  const tierInfo = resolveWeeklyQuotaTier(user);
  const phoneInfo = user ? toPhoneBindingInfo(user) : { phoneBound: false, phoneMasked: null };
  return {
    phoneRequired: requirePhone,
    phoneBound: phoneInfo.phoneBound,
    phoneMasked: phoneInfo.phoneMasked,
    smsBindingAvailable: isPhoneBindingConfigured() && Boolean(getSmsProvider()),
    tier: tierInfo.tier,
    tierLabelZh: tierInfo.tierLabelZh,
    tierLabelEn: tierInfo.tierLabelEn,
    weekKey: emptyWindow.weekKey,
    weekStartAt: emptyWindow.weekStartAt,
    resetAt: emptyWindow.resetAt,
    limitMicros: tierInfo.limitMicros,
    usedMicros: 0,
    remainingMicros: 0,
    limitUsd: tierInfo.limitUsd,
    usedUsd: 0,
    remainingUsd: 0,
    usedFormatted: '0.00',
    limitFormatted: tierInfo.limitUsd.toFixed(2),
    remainingFormatted: '0.00',
    percentUsed: 0,
    exhausted: false,
    canUseAi: false
  };
}

function formatBeijingResetLabel(resetAt: number): string {
  const bj = new Date(resetAt + 8 * 3600 * 1000);
  const m = bj.getUTCMonth() + 1;
  const d = bj.getUTCDate();
  return `${m}月${d}日（周一）00:00`;
}

/**
 * 校验用户当前是否允许发起 AI 请求：
 * - requirePhone=true（仅 Campus Study）：同时强制校验手机号绑定 + 每周美元额度门禁
 * - requirePhone=false（校园论坛 @jw 等）：无需绑定手机号，仅校验每周美元额度门禁
 * 注意：返回的错误提示故意不包含英文 "quota" / "rate limit" / "429"，
 * 防止下游 SDK 将业务门禁误判为瞬时限流并重复重试。
 */
export function checkUserAiEligibility(
  user: UserEntity | null | undefined,
  nowMsOrOptions: number | AiQuotaQueryOptions = {}
): AiEligibilityResult {
  const opts: AiQuotaQueryOptions =
    typeof nowMsOrOptions === 'number' ? { nowMs: nowMsOrOptions } : nowMsOrOptions;
  const nowMs = sanitizeNowMs(opts.nowMs);
  const requirePhone = Boolean(opts.requirePhone);

  if (!user) {
    const dummySummary = buildFallbackDeniedSummary(nowMs, requirePhone, null);
    return {
      allowed: false,
      code: 'PHONE_BINDING_REQUIRED',
      httpStatus: 403,
      message: requirePhone
        ? '使用 Campus Study 需先登录并绑定手机号（前往校园论坛「设置 -> 手机绑定」完成验证，论坛其他功能无需绑定）。'
        : '请先登录校园论坛账号后再试。',
      summary: dummySummary
    };
  }

  if (user.is_banned === 1) {
    return {
      allowed: false,
      code: 'USER_BANNED',
      httpStatus: 403,
      message: '您的论坛账号已被封禁，禁止使用 Campus Study',
      summary: buildFallbackDeniedSummary(nowMs, requirePhone, user)
    };
  }

  let summary: AiQuotaSummaryDto;
  try {
    summary = getUserAiQuotaSummary(user, { nowMs, requirePhone, strict: true });
  } catch (err) {
    console.error('[aiQuota] checkUserAiEligibility failed (fail-closed):', err);
    return {
      allowed: false,
      code: 'QUOTA_CHECK_UNAVAILABLE',
      httpStatus: 503,
      message: '额度校验服务暂时不可用，请稍后重试。',
      summary: buildFallbackDeniedSummary(nowMs, requirePhone, user)
    };
  }

  if (requirePhone && !summary.phoneBound) {
    return {
      allowed: false,
      code: 'PHONE_BINDING_REQUIRED',
      httpStatus: 403,
      message:
        '使用 Campus Study 需先绑定手机号（校园论坛其他功能无需绑定也可正常使用）。请前往校园论坛「设置 -> 手机绑定」(https://campus.example.com/settings?tab=phone) 完成验证后再试。',
      summary
    };
  }

  if (summary.exhausted) {
    const resetText = formatBeijingResetLabel(summary.resetAt);
    const upgradeHint =
      summary.tier === 'unverified'
        ? '完成校园认证可提升每周额度（黑 V / 金 V 每周 $50.00，蓝 V 每周 $100.00）。'
        : summary.tier === 'black' || summary.tier === 'gold'
        ? '当前为认证每周 $50.00 档（蓝 V 认证每周 $100.00）。'
        : '当前已达蓝 V 最高档每周 $100.00 上限。';
    return {
      allowed: false,
      code: 'AI_WEEKLY_QUOTA_EXCEEDED',
      httpStatus: 403,
      message: `本周 Campus Study 额度已用完（${summary.tierLabelZh}：已用 $${summary.usedFormatted} / $${summary.limitFormatted}），将于北京时间 ${resetText} 自动重置（校园论坛内 @jw 智能体不消耗余额，仍可免费使用）。${upgradeHint}`,
      summary
    };
  }

  return { allowed: true, summary };
}

/**
 * 记录一次真实 Campus Study AI 模型调用的 Token 与美元消耗（仅 scope='study' 计费，校园论坛智能体不消耗余额）
 */
export function recordUserAiUsage(opts: {
  uid: string;
  phoneHash?: string | null;
  scope: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  nowMs?: number;
}): { costMicros: number; weekKey: string } {
  const now = sanitizeNowMs(opts.nowMs);
  const { weekKey } = getBeijingWeekWindow(now);
  if (opts.scope !== 'study') {
    return { costMicros: 0, weekKey };
  }
  const pTokens = sanitizeNonNegativeInt(opts.promptTokens, MAX_TOKEN_COUNT_PER_CALL);
  const cTokens = sanitizeNonNegativeInt(opts.completionTokens, MAX_TOKEN_COUNT_PER_CALL);
  const costMicros = calculateAiCallCostMicros(opts.model, pTokens, cTokens, now);

  if (!opts.uid || costMicros <= 0) {
    return { costMicros: 0, weekKey };
  }

  try {
    const db = getDb();
    let cleanHash = typeof opts.phoneHash === 'string' ? opts.phoneHash.trim() : '';
    if (!cleanHash) {
      const uRow = db
        .prepare('SELECT phone_hash FROM users WHERE uid = ? LIMIT 1')
        .get(opts.uid) as { phone_hash?: string | null } | undefined;
      cleanHash = typeof uRow?.phone_hash === 'string' ? uRow.phone_hash.trim() : '';
    }
    db.prepare(
      `INSERT INTO ai_usage_logs (uid, phone_hash, week_key, scope, model, prompt_tokens, completion_tokens, cost_micros, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      opts.uid,
      cleanHash || null,
      weekKey,
      String(opts.scope || 'ai').slice(0, 48),
      String(opts.model || 'unknown').slice(0, 96),
      pTokens,
      cTokens,
      costMicros,
      now
    );
  } catch (err) {
    console.error('[aiQuota] Failed to record AI usage:', err);
  }

  return { costMicros, weekKey };
}

export type StudyUpfrontReservationResult =
  | {
      allowed: true;
      usageLogId: number;
      upfrontMicros: number;
      summary: AiQuotaSummaryDto;
    }
  | {
      allowed: false;
      code:
        | 'PHONE_BINDING_REQUIRED'
        | 'AI_WEEKLY_QUOTA_EXCEEDED'
        | 'AI_CONCURRENT_LIMIT_EXCEEDED'
        | 'QUOTA_CHECK_UNAVAILABLE'
        | 'USER_BANNED';
      httpStatus: 403 | 429 | 503;
      message: string;
      summary: AiQuotaSummaryDto;
    };

export const MAX_CONCURRENT_STUDY_CALLS_PER_USER = 3;
const ACTIVE_STUDY_CALL_TTL_MS = 7 * 60 * 1000;

interface ActiveStudyCallEntry {
  uid: string;
  phoneHash: string;
  startedAt: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __campusStudyActiveCallsMap: Map<number, ActiveStudyCallEntry> | undefined;
}

function getStudyActiveCallsMap(): Map<number, ActiveStudyCallEntry> {
  if (!globalThis.__campusStudyActiveCallsMap) {
    globalThis.__campusStudyActiveCallsMap = new Map<number, ActiveStudyCallEntry>();
  }
  return globalThis.__campusStudyActiveCallsMap;
}

function pruneExpiredActiveStudyCalls(nowMs: number): Map<number, ActiveStudyCallEntry> {
  const map = getStudyActiveCallsMap();
  for (const [logId, entry] of map.entries()) {
    if (nowMs - entry.startedAt > ACTIVE_STUDY_CALL_TTL_MS) {
      map.delete(logId);
    }
  }
  return map;
}

function releaseActiveStudyCall(usageLogId: number): void {
  if (!usageLogId || usageLogId <= 0) return;
  getStudyActiveCallsMap().delete(usageLogId);
}

/**
 * 在发起每一次真实 Campus Study 模型请求（含 Agent 工具循环中的每一步子请求）前，
 * 通过 SQLite IMMEDIATE 事务原子复核用户最新状态与剩余额度并立即预扣当次前置费（$0.10 / $1.00 / $3.00）：
 * - 杜绝并发子 Agent 同时穿透余额上限（TOCTOU）
 * - 杜绝流式思考期间客户端中途断连逃逸前置费
 * - 数据库异常时严格 Fail-Closed（返回 503，绝不放行）
 * - 若上游未接受请求（连接失败或返回非 2xx 错误），由调用方调用 cancelStudyAiCallUpfrontFee 无损回滚
 */
export function beginStudyAiCallWithUpfrontFee(opts: {
  user: UserEntity | null | undefined;
  model: string;
  estimatedPromptTokens?: number;
  nowMs?: number;
}): StudyUpfrontReservationResult {
  const now = sanitizeNowMs(opts.nowMs);
  if (!opts.user) {
    return checkUserAiEligibility(null, { nowMs: now, requirePhone: true }) as Extract<
      AiEligibilityResult,
      { allowed: false }
    >;
  }
  const baseCheck = checkUserAiEligibility(opts.user, { nowMs: now, requirePhone: true });
  if (!baseCheck.allowed) {
    return baseCheck;
  }

  const snapshotUser = opts.user;
  const upfrontMicros = getModelPerCallFeeMicros(opts.model);
  const estPrompt = Math.max(
    1,
    sanitizeNonNegativeInt(opts.estimatedPromptTokens, MAX_TOKEN_COUNT_PER_CALL) || 1
  );
  // 纳入预估输入 Token 成本一并校验与冻结，防止仅剩最低前置费时并发刷长上下文透支额度
  const reservedMicros = Math.max(
    upfrontMicros,
    calculateAiCallCostMicros(opts.model, estPrompt, 0, now)
  );

  try {
    const db = getDb();
    const reserveTx = db.transaction((): StudyUpfrontReservationResult => {
      const latestUser = db
        .prepare('SELECT * FROM users WHERE uid = ? LIMIT 1')
        .get(snapshotUser.uid) as UserEntity | undefined;
      if (!latestUser || latestUser.is_banned === 1) {
        return {
          allowed: false,
          code: 'USER_BANNED',
          httpStatus: 403,
          message: '您的论坛账号异常或已被封禁，禁止使用 Campus Study',
          summary: buildFallbackDeniedSummary(now, true, latestUser ?? snapshotUser)
        };
      }

      const latestSummary = getUserAiQuotaSummary(latestUser, {
        nowMs: now,
        requirePhone: true,
        strict: true
      });
      if (!latestSummary.phoneBound) {
        return {
          allowed: false,
          code: 'PHONE_BINDING_REQUIRED',
          httpStatus: 403,
          message:
            '使用 Campus Study 需先绑定手机号（校园论坛其他功能无需绑定也可正常使用）。请前往校园论坛「设置 -> 手机绑定」(https://campus.example.com/settings?tab=phone) 完成验证后再试。',
          summary: latestSummary
        };
      }

      const cleanHash =
        typeof latestUser.phone_hash === 'string' ? latestUser.phone_hash.trim() : '';

      // 限制单用户（含同一绑定手机号）并发进行中的 AI 请求数，阻断多流并发透支
      const activeMap = pruneExpiredActiveStudyCalls(now);
      let activeCount = 0;
      for (const entry of activeMap.values()) {
        if (
          entry.uid === latestUser.uid ||
          (cleanHash && entry.phoneHash && entry.phoneHash === cleanHash)
        ) {
          activeCount += 1;
        }
      }
      if (activeCount >= MAX_CONCURRENT_STUDY_CALLS_PER_USER) {
        return {
          allowed: false,
          code: 'AI_CONCURRENT_LIMIT_EXCEEDED',
          httpStatus: 429,
          message: `当前您已有 ${activeCount} 个学习问答任务正在并行处理中，请等待前序回复完成后再发起新请求。`,
          summary: latestSummary
        };
      }

      if (latestSummary.exhausted || latestSummary.remainingMicros < reservedMicros) {
        const resetText = formatBeijingResetLabel(latestSummary.resetAt);
        const upgradeHint =
          latestSummary.tier === 'unverified'
            ? '完成校园认证可提升每周额度（黑 V / 金 V 每周 $50.00，蓝 V 每周 $100.00）。'
            : latestSummary.tier === 'black' || latestSummary.tier === 'gold'
            ? '当前为认证每周 $50.00 档（蓝 V 认证每周 $100.00）。'
            : '当前已达蓝 V 最高档每周 $100.00 上限。';
        const reservedFormatted = formatUsdFromMicros(reservedMicros);
        const msg = latestSummary.exhausted
          ? `本周 Campus Study 额度已用完（${latestSummary.tierLabelZh}：已用 $${latestSummary.usedFormatted} / $${latestSummary.limitFormatted}），将于北京时间 ${resetText} 自动重置（校园论坛内 @jw 智能体不消耗余额，仍可免费使用）。${upgradeHint}`
          : `当前剩余额度 $${latestSummary.remainingFormatted} 不足支付模型 ${opts.model} 的本次预估最低成本 ($${reservedFormatted})，可切换成本更低的模型、精简上下文或等待北京时间 ${resetText} 自动重置。${upgradeHint}`;
        return {
          allowed: false,
          code: 'AI_WEEKLY_QUOTA_EXCEEDED',
          httpStatus: 403,
          message: msg,
          summary: latestSummary
        };
      }

      const info = db
        .prepare(
          `INSERT INTO ai_usage_logs (uid, phone_hash, week_key, scope, model, prompt_tokens, completion_tokens, cost_micros, created_at)
           VALUES (?, ?, ?, 'study', ?, ?, 0, ?, ?)`
        )
        .run(
          latestUser.uid,
          cleanHash || null,
          latestSummary.weekKey,
          String(opts.model || 'unknown').slice(0, 96),
          estPrompt,
          reservedMicros,
          now
        );

      const usageLogId = Number(info.lastInsertRowid);
      activeMap.set(usageLogId, {
        uid: latestUser.uid,
        phoneHash: cleanHash,
        startedAt: now
      });

      return {
        allowed: true,
        usageLogId,
        upfrontMicros: reservedMicros,
        summary: latestSummary
      };
    });

    return reserveTx.immediate();
  } catch (err) {
    console.error('[aiQuota] beginStudyAiCallWithUpfrontFee failed (fail-closed):', err);
    return {
      allowed: false,
      code: 'QUOTA_CHECK_UNAVAILABLE',
      httpStatus: 503,
      message: '额度校验服务暂时不可用，请稍后重试。',
      summary: baseCheck.summary
    };
  }
}

/**
 * 真实请求完成后，将实际模型、真实输入/输出 Token 数与完整费用（前置费 + Token 费）写回预扣账单行
 */
export function finalizeStudyAiCallUsage(opts: {
  usageLogId: number;
  uid: string;
  phoneHash?: string | null;
  model: string;
  promptTokens: number;
  completionTokens: number;
  nowMs?: number;
}): { costMicros: number } {
  releaseActiveStudyCall(opts.usageLogId);
  const now = sanitizeNowMs(opts.nowMs);
  const pTokens = Math.max(
    1,
    sanitizeNonNegativeInt(opts.promptTokens, MAX_TOKEN_COUNT_PER_CALL) || 1
  );
  const cTokens = sanitizeNonNegativeInt(opts.completionTokens, MAX_TOKEN_COUNT_PER_CALL);
  const costMicros = calculateAiCallCostMicros(opts.model, pTokens, cTokens, now);

  if (!opts.usageLogId || opts.usageLogId <= 0) {
    recordUserAiUsage({
      uid: opts.uid,
      phoneHash: opts.phoneHash,
      scope: 'study',
      model: opts.model,
      promptTokens: pTokens,
      completionTokens: cTokens,
      nowMs: now
    });
    return { costMicros };
  }

  try {
    const info = getDb()
      .prepare(
        `UPDATE ai_usage_logs
         SET model = ?, prompt_tokens = ?, completion_tokens = ?, cost_micros = ?
         WHERE id = ?`
      )
      .run(String(opts.model || 'unknown').slice(0, 96), pTokens, cTokens, costMicros, opts.usageLogId);
    if (info.changes === 0) {
      recordUserAiUsage({
        uid: opts.uid,
        phoneHash: opts.phoneHash,
        scope: 'study',
        model: opts.model,
        promptTokens: pTokens,
        completionTokens: cTokens,
        nowMs: now
      });
    }
  } catch (err) {
    console.error('[aiQuota] finalizeStudyAiCallUsage failed:', err);
  }

  return { costMicros };
}

/**
 * 当上游网关未接受请求（TCP 超时或返回 4xx/5xx 错误）时，无损撤销当次前置费预扣记录
 */
export function cancelStudyAiCallUpfrontFee(usageLogId: number): void {
  releaseActiveStudyCall(usageLogId);
  if (!usageLogId || usageLogId <= 0) return;
  try {
    getDb().prepare('DELETE FROM ai_usage_logs WHERE id = ?').run(usageLogId);
  } catch (err) {
    console.error('[aiQuota] cancelStudyAiCallUpfrontFee failed:', err);
  }
}

// ============================================================================
// 校园论坛免费 AI（@jw 评论/私信回复、/api/reports 自动初审）防刷与防 Token 耗尽守卫
// 说明：不要求强制绑手机、不扣 Campus Study 美元额度；但对未绑手机账号（尤其是注册 <24h 新号）
// 施加 SQLite 持久化冷却与日上限，阻断批量脚本小号无限薅取上游 LLM Token。
// ============================================================================

export type ForumAiScope = 'jw_reply' | 'report_review';
export type ForumAiTier = 'admin' | 'verified_or_bound' | 'unbound_established' | 'unbound_new';

export interface ForumAiPolicy {
  tier: ForumAiTier;
  exempt: boolean;
  dailyLimit: number;
  cooldownMs: number;
  windowMs: number;
}

export type ForumAiQuotaResult =
  | {
      allowed: true;
      eventId: number | null;
      policy: ForumAiPolicy;
      usedToday: number;
      remainingToday: number;
      retryAfterSeconds: 0;
    }
  | {
      allowed: false;
      reasonCode:
        | 'FORUM_AI_COOLDOWN'
        | 'FORUM_AI_DAILY_LIMIT'
        | 'USER_BANNED'
        | 'QUOTA_CHECK_UNAVAILABLE';
      httpStatus: 403 | 429 | 503;
      message: string;
      policy: ForumAiPolicy;
      usedToday: number;
      remainingToday: number;
      retryAfterSeconds: number;
    };

export const FORUM_AI_WINDOW_MS = 24 * 60 * 60 * 1000;
export const FORUM_AI_NEW_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000;
const FORUM_AI_EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const forumAiInitializedDbs = new WeakSet<Database.Database>();

export function ensureForumAiUsageTable(db: Database.Database): void {
  if (forumAiInitializedDbs.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS forum_ai_usage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uid TEXT NOT NULL,
      scope TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_forum_ai_usage_uid_scope_time
      ON forum_ai_usage_events(uid, scope, created_at);
    CREATE INDEX IF NOT EXISTS idx_forum_ai_usage_time
      ON forum_ai_usage_events(created_at);
  `);
  forumAiInitializedDbs.add(db);
}

function normalizeForumTsMs(val: unknown): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e11 ? Math.floor(n * 1000) : Math.floor(n);
}

export function resolveForumAiPolicy(
  user:
    | Pick<
        UserEntity,
        | 'uid'
        | 'account'
        | 'is_admin'
        | 'verified'
        | 'verified_type'
        | 'phone_hash'
        | 'phone_masked'
        | 'phone_bound_at'
        | 'created_at'
      >
    | null
    | undefined,
  scope: ForumAiScope,
  nowMs = Date.now()
): ForumAiPolicy {
  const safeNow = sanitizeNowMs(nowMs);
  if (user && isProtectedAdminUser(user)) {
    return {
      tier: 'admin',
      exempt: true,
      dailyLimit: Number.MAX_SAFE_INTEGER,
      cooldownMs: 0,
      windowMs: FORUM_AI_WINDOW_MS
    };
  }

  const phoneBound = user ? toPhoneBindingInfo(user).phoneBound : false;
  const verified = user ? resolveUserVerification(user).verified : false;
  if (phoneBound || verified) {
    return scope === 'jw_reply'
      ? {
          tier: 'verified_or_bound',
          exempt: false,
          dailyLimit: 80,
          cooldownMs: 3_000,
          windowMs: FORUM_AI_WINDOW_MS
        }
      : {
          tier: 'verified_or_bound',
          exempt: false,
          dailyLimit: 20,
          cooldownMs: 10_000,
          windowMs: FORUM_AI_WINDOW_MS
        };
  }

  const createdAtMs = normalizeForumTsMs(user?.created_at);
  const isNewAccount = createdAtMs <= 0 || safeNow - createdAtMs < FORUM_AI_NEW_ACCOUNT_AGE_MS;

  if (isNewAccount) {
    return scope === 'jw_reply'
      ? {
          tier: 'unbound_new',
          exempt: false,
          dailyLimit: 3,
          cooldownMs: 60_000,
          windowMs: FORUM_AI_WINDOW_MS
        }
      : {
          tier: 'unbound_new',
          exempt: false,
          dailyLimit: 2,
          cooldownMs: 120_000,
          windowMs: FORUM_AI_WINDOW_MS
        };
  }

  return scope === 'jw_reply'
    ? {
        tier: 'unbound_established',
        exempt: false,
        dailyLimit: 8,
        cooldownMs: 60_000,
        windowMs: FORUM_AI_WINDOW_MS
      }
    : {
        tier: 'unbound_established',
        exempt: false,
        dailyLimit: 4,
        cooldownMs: 60_000,
        windowMs: FORUM_AI_WINDOW_MS
      };
}

function buildForumAiLimitMessage(
  scope: ForumAiScope,
  policy: ForumAiPolicy,
  reason: 'cooldown' | 'daily',
  retryAfterSeconds: number
): string {
  if (scope === 'report_review') {
    return '触发举报 AI 自动初审频次保护，已直接转交论坛管理员人工队列复核。';
  }
  if (reason === 'cooldown') {
    if (policy.tier === 'unbound_new' || policy.tier === 'unbound_established') {
      return `未绑定手机号账号触发 @jw 冷却中，请 ${retryAfterSeconds} 秒后再试（前往「设置 -> 手机绑定」绑定手机号可解除冷却限制）`;
    }
    return `触发 @jw 互动过于频繁，请 ${retryAfterSeconds} 秒后再试`;
  }
  if (policy.tier === 'unbound_new') {
    return `新注册未绑定手机号账号 24 小时内最多与 @jw 互动 ${policy.dailyLimit} 次（当前已达上限）。前往「设置 -> 手机绑定」绑定手机号可立即提升至 80 次/天，或明日再试。`;
  }
  if (policy.tier === 'unbound_established') {
    return `未绑定手机号账号 24 小时内最多与 @jw 互动 ${policy.dailyLimit} 次（当前已达上限）。前往「设置 -> 手机绑定」绑定手机号可立即提升至 80 次/天，或稍后再试。`;
  }
  return `您 24 小时内与 @jw 互动次数已达上限（${policy.dailyLimit} 次），请稍后再试。`;
}

function evaluateForumAiUsageRow(
  db: Database.Database,
  uid: string,
  scope: ForumAiScope,
  policy: ForumAiPolicy,
  now: number
):
  | { ok: true; usedToday: number }
  | {
      ok: false;
      reasonCode: 'FORUM_AI_COOLDOWN' | 'FORUM_AI_DAILY_LIMIT';
      retryAfterSeconds: number;
      usedToday: number;
      message: string;
    } {
  const since = now - policy.windowMs;
  const stats = db
    .prepare(
      `SELECT COUNT(*) AS cnt, MIN(created_at) AS oldest_at, MAX(created_at) AS latest_at
       FROM forum_ai_usage_events
       WHERE uid = ? AND scope = ? AND created_at > ?`
    )
    .get(uid, scope, since) as
    | { cnt?: number; oldest_at?: number | null; latest_at?: number | null }
    | undefined;

  const usedToday = Math.max(0, Number(stats?.cnt || 0));
  const latestAt = typeof stats?.latest_at === 'number' ? stats.latest_at : null;
  const oldestAt = typeof stats?.oldest_at === 'number' ? stats.oldest_at : null;

  if (policy.cooldownMs > 0 && latestAt && now - latestAt < policy.cooldownMs) {
    const retryAfterSeconds = Math.max(1, Math.ceil((latestAt + policy.cooldownMs - now) / 1000));
    return {
      ok: false,
      reasonCode: 'FORUM_AI_COOLDOWN',
      retryAfterSeconds,
      usedToday,
      message: buildForumAiLimitMessage(scope, policy, 'cooldown', retryAfterSeconds)
    };
  }

  if (usedToday >= policy.dailyLimit) {
    const retryAfterSeconds = oldestAt
      ? Math.max(1, Math.ceil((oldestAt + policy.windowMs - now) / 1000))
      : 3600;
    return {
      ok: false,
      reasonCode: 'FORUM_AI_DAILY_LIMIT',
      retryAfterSeconds,
      usedToday,
      message: buildForumAiLimitMessage(scope, policy, 'daily', retryAfterSeconds)
    };
  }

  return { ok: true, usedToday };
}

/**
 * 只读预检用户在校园论坛内触发 @jw 或举报 AI 初审是否处于冷却/日上限内（不落库记账）
 */
export function checkForumAiQuota(
  user:
    | Pick<
        UserEntity,
        | 'uid'
        | 'account'
        | 'is_admin'
        | 'is_banned'
        | 'verified'
        | 'verified_type'
        | 'phone_hash'
        | 'phone_masked'
        | 'phone_bound_at'
        | 'created_at'
      >
    | null
    | undefined,
  scope: ForumAiScope,
  nowMs = Date.now()
): ForumAiQuotaResult {
  const now = sanitizeNowMs(nowMs);
  const policy = resolveForumAiPolicy(user, scope, now);

  if (!user || user.is_banned === 1) {
    return {
      allowed: false,
      reasonCode: 'USER_BANNED',
      httpStatus: 403,
      message: '当前账号状态异常或已被封禁，无法触发 AI 互动',
      policy,
      usedToday: 0,
      remainingToday: 0,
      retryAfterSeconds: 60
    };
  }

  if (policy.exempt) {
    return {
      allowed: true,
      eventId: null,
      policy,
      usedToday: 0,
      remainingToday: Number.MAX_SAFE_INTEGER,
      retryAfterSeconds: 0
    };
  }

  try {
    const db = getDb();
    ensureForumAiUsageTable(db);
    const evaluated = evaluateForumAiUsageRow(db, user.uid, scope, policy, now);
    if (!evaluated.ok) {
      return {
        allowed: false,
        reasonCode: evaluated.reasonCode,
        httpStatus: 429,
        message: evaluated.message,
        policy,
        usedToday: evaluated.usedToday,
        remainingToday: Math.max(0, policy.dailyLimit - evaluated.usedToday),
        retryAfterSeconds: evaluated.retryAfterSeconds
      };
    }

    return {
      allowed: true,
      eventId: null,
      policy,
      usedToday: evaluated.usedToday,
      remainingToday: Math.max(0, policy.dailyLimit - evaluated.usedToday),
      retryAfterSeconds: 0
    };
  } catch (err) {
    console.error('[aiQuota] checkForumAiQuota failed (fail-closed):', err);
    return {
      allowed: false,
      reasonCode: 'QUOTA_CHECK_UNAVAILABLE',
      httpStatus: 503,
      message: 'AI 频次保护校验服务暂时不可用，请稍后再试',
      policy,
      usedToday: 0,
      remainingToday: 0,
      retryAfterSeconds: 30
    };
  }
}

/**
 * 原子校验并扣减一次校园论坛免费 AI（@jw / 举报初审）触发额度（IMMEDIATE 事务防并发穿透，DB 异常 Fail-Closed）
 */
export function consumeForumAiQuota(
  user:
    | Pick<
        UserEntity,
        | 'uid'
        | 'account'
        | 'is_admin'
        | 'is_banned'
        | 'verified'
        | 'verified_type'
        | 'phone_hash'
        | 'phone_masked'
        | 'phone_bound_at'
        | 'created_at'
      >
    | null
    | undefined,
  scope: ForumAiScope,
  nowMs = Date.now()
): ForumAiQuotaResult {
  const now = sanitizeNowMs(nowMs);
  const policy = resolveForumAiPolicy(user, scope, now);

  if (!user || user.is_banned === 1) {
    return {
      allowed: false,
      reasonCode: 'USER_BANNED',
      httpStatus: 403,
      message: '当前账号状态异常或已被封禁，无法触发 AI 互动',
      policy,
      usedToday: 0,
      remainingToday: 0,
      retryAfterSeconds: 60
    };
  }

  if (policy.exempt) {
    return {
      allowed: true,
      eventId: null,
      policy,
      usedToday: 0,
      remainingToday: Number.MAX_SAFE_INTEGER,
      retryAfterSeconds: 0
    };
  }

  try {
    const db = getDb();
    ensureForumAiUsageTable(db);

    const tx = db.transaction((): ForumAiQuotaResult => {
      const evaluated = evaluateForumAiUsageRow(db, user.uid, scope, policy, now);
      if (!evaluated.ok) {
        return {
          allowed: false,
          reasonCode: evaluated.reasonCode,
          httpStatus: 429,
          message: evaluated.message,
          policy,
          usedToday: evaluated.usedToday,
          remainingToday: Math.max(0, policy.dailyLimit - evaluated.usedToday),
          retryAfterSeconds: evaluated.retryAfterSeconds
        };
      }

      const info = db
        .prepare(
          `INSERT INTO forum_ai_usage_events (uid, scope, created_at)
           VALUES (?, ?, ?)`
        )
        .run(user.uid, scope, now);

      const newUsed = evaluated.usedToday + 1;
      return {
        allowed: true,
        eventId: Number(info.lastInsertRowid),
        policy,
        usedToday: newUsed,
        remainingToday: Math.max(0, policy.dailyLimit - newUsed),
        retryAfterSeconds: 0
      };
    });

    const result = tx.immediate();
    if (result.allowed && Math.random() < 0.02) {
      try {
        db.prepare('DELETE FROM forum_ai_usage_events WHERE created_at < ?').run(
          now - FORUM_AI_EVENT_RETENTION_MS
        );
      } catch {}
    }
    return result;
  } catch (err) {
    console.error('[aiQuota] consumeForumAiQuota failed (fail-closed):', err);
    return {
      allowed: false,
      reasonCode: 'QUOTA_CHECK_UNAVAILABLE',
      httpStatus: 503,
      message: 'AI 频次保护校验服务暂时不可用，请稍后再试',
      policy,
      usedToday: 0,
      remainingToday: 0,
      retryAfterSeconds: 30
    };
  }
}
