// src/pages/api/study/v1/chat/completions.ts
/**
 * Campus Study (DeepTutor) 专用 OpenAI 兼容计量与手机号门禁网关
 * - 接收来自 jw-study-api (127.0.0.1:8001) 的标准 /v1/chat/completions 请求（含 tools / reasoning_effort / vision / stream）
 * - 通过 X-Campus-Uid 请求头精准定位当前论坛用户，强校验：
 *   1) 账号未封禁
 *   2) 已完成手机号绑定（未绑定返回 HTTP 403，提示前往 https://campus.example.com/settings?tab=phone）
 *   3) 本周美元额度未超上限（未认证 $20/周，黑V/金V $50/周，蓝V $100/周）
 * - 严格仅允许管理员在后台为对应通道多选启用的模型（Kimi 3.1 Pro / DeepSeek V4 / Gemini 4），并将旧会话模型名无缝归一化
 * - 注入 stream_options: { include_usage: true } 并实时将单次调用费 + 官方真实 API Token 费记入 ai_usage_logs
 */
import http from 'http';
import https from 'https';
import type { NextApiRequest, NextApiResponse } from 'next';
import { JW_BOT_UID, YHF_BOT_UID } from '@lib/ai-bots';
import { isProtectedAdminUser, isSystemBotAccount } from '@server/adminAuth';
import {
  DEFAULT_AI_MODEL,
  isDeepSeekV4ModelId,
  isKimiModelId,
  isValidStudyGatewayKey,
  normalizeRequestedReasoningEffort,
  normalizeSupportedModelId,
  resolveModelTemperature,
  resolveModelUpstreams
} from '@server/aiModelSettings';
import {
  beginStudyAiCallWithUpfrontFee,
  cancelStudyAiCallUpfrontFee,
  estimateTokensFromText,
  finalizeStudyAiCallUsage,
  getModelPerCallFeeMicros
} from '@server/aiQuota';
import { findUserByUid, recordUserActivity } from '@server/dao/userDao';
import {
  extractClientDeviceContext,
  findActiveBanForDevice,
  findActiveBanForIp
} from '@server/ipBan';
import { checkRateLimit, getClientIp } from '@server/rateLimit';
import {
  applyStudyCors,
  authenticateStudyUser,
  isTrustedInternalStudyCaller,
  resolveStudyTierAndModel
} from '@server/studyCors';
import type { UserEntity } from '@server/types/db';

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '32mb'
    },
    responseLimit: false
  }
};

type FlushableResponse = NextApiResponse & {
  flushHeaders?: () => void;
  flush?: () => void;
};

function buildModelFallbackChain(primaryModel: string, allowedModels: string[]): string[] {
  const clean = normalizeSupportedModelId(
    primaryModel,
    allowedModels[0] || DEFAULT_AI_MODEL
  );
  const maxPerCallFee = getModelPerCallFeeMicros(clean);
  const sameOrCheaperFallbacks = allowedModels.filter(
    (m) => getModelPerCallFeeMicros(m) <= maxPerCallFee
  );
  return Array.from(new Set([clean, ...sameOrCheaperFallbacks]));
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function estimatePayloadPromptTokens(messages: unknown): number {
  if (!Array.isArray(messages)) return 0;
  let textAcc = '';
  let images = 0;
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const content = (m as { content?: unknown }).content;
    if (typeof content === 'string') {
      textAcc += content;
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (!part || typeof part !== 'object') continue;
        const p = part as { type?: string; text?: string };
        if (p.type === 'text' && typeof p.text === 'string') textAcc += p.text;
        else if (p.type === 'image_url') images += 1;
      }
    }
    const toolCalls = (m as { tool_calls?: unknown }).tool_calls;
    if (Array.isArray(toolCalls)) {
      textAcc += JSON.stringify(toolCalls);
    }
  }
  return estimateTokensFromText(textAcc) + images * 280;
}

class UpstreamConnectError extends Error {
  readonly isConnectFailure = true;
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamConnectError';
  }
}

function openUpstream(
  endpointUrl: string,
  apiKey: string,
  payloadBuf: Buffer,
  tcpConnectTimeoutMs: number,
  headerTimeoutMs: number,
  sessionAffinity?: string
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  stream: http.IncomingMessage;
  req: http.ClientRequest;
}> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(endpointUrl);
    } catch (e) {
      reject(e);
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    let settled = false;
    let tcpConnected = false;

    const tcpTimer = setTimeout(() => {
      if (!settled && !tcpConnected) {
        settled = true;
        upstreamReq.destroy(new UpstreamConnectError(`TCP connect timeout to ${endpointUrl}`));
        reject(new UpstreamConnectError(`TCP connect timeout to ${endpointUrl}`));
      }
    }, tcpConnectTimeoutMs);

    const headerTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        clearTimeout(tcpTimer);
        upstreamReq.destroy(new Error(`Upstream response header timeout (${headerTimeoutMs}ms) from ${endpointUrl}`));
        reject(new Error(`Upstream response header timeout (${headerTimeoutMs}ms) from ${endpointUrl}`));
      }
    }, headerTimeoutMs);

    const reqHeaders: Record<string, string> = {
      'User-Agent': 'OpenAI/v1',
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json; charset=utf-8',
      Accept: 'text/event-stream, application/json',
      'Content-Length': String(payloadBuf.length)
    };
    if (sessionAffinity) {
      reqHeaders['x-session-affinity'] = sessionAffinity;
    }

    const upstreamReq = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        headers: reqHeaders
      },
      (upstreamRes) => {
        settled = true;
        clearTimeout(tcpTimer);
        clearTimeout(headerTimer);
        resolve({
          statusCode: upstreamRes.statusCode ?? 0,
          headers: upstreamRes.headers,
          stream: upstreamRes,
          req: upstreamReq
        });
      }
    );

    upstreamReq.on('socket', (socket) => {
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 15000);
      if (!socket.connecting) {
        tcpConnected = true;
        clearTimeout(tcpTimer);
      } else {
        socket.once('connect', () => {
          tcpConnected = true;
          clearTimeout(tcpTimer);
        });
      }
    });

    upstreamReq.setTimeout(360000, () => {
      upstreamReq.destroy(new Error('Upstream stream idle timeout'));
    });

    upstreamReq.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(tcpTimer);
      clearTimeout(headerTimer);
      if (!settled) {
        settled = true;
        const isConnErr =
          !tcpConnected ||
          err.code === 'ECONNREFUSED' ||
          err.code === 'EHOSTUNREACH' ||
          err.code === 'ENETUNREACH' ||
          err.code === 'ENOTFOUND';
        reject(isConnErr ? new UpstreamConnectError(err.message) : err);
      }
    });

    upstreamReq.write(payloadBuf);
    upstreamReq.end();
  });
}

function readStreamText(stream: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer | string) => {
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    });
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', reject);
  });
}

const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;
const CAMPUS_UID_RE = /^\d{6,20}$/;

function isSafeImageDataUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 16 * 1024 * 1024) return false;
  return SAFE_IMAGE_DATA_URL_RE.test(trimmed);
}

const ALLOWED_OPENAI_ROLES = new Set([
  'system',
  'developer',
  'user',
  'assistant',
  'tool'
]);

function sanitizeOpenAiMessages(
  rawMessages: unknown
):
  | { ok: true; messages: Array<Record<string, unknown>> }
  | { ok: false; code: string; error: string } {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return { ok: false, code: 'INVALID_MESSAGES', error: 'messages 必须为非空数组' };
  }

  const sanitized: Array<Record<string, unknown>> = [];
  for (const item of rawMessages.slice(-80)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, code: 'INVALID_MESSAGES', error: 'messages 元素格式无效' };
    }
    const msg = item as Record<string, unknown>;
    const role = typeof msg.role === 'string' ? msg.role.trim() : '';
    if (!ALLOWED_OPENAI_ROLES.has(role)) {
      return {
        ok: false,
        code: 'INVALID_MESSAGE_ROLE',
        error: `不支持的消息角色: ${role || '(empty)'}`
      };
    }

    const cleanMsg: Record<string, unknown> = { role };

    if (typeof msg.name === 'string' && msg.name.trim()) {
      cleanMsg.name = msg.name.trim().slice(0, 64);
    }

    if (typeof msg.content === 'string') {
      cleanMsg.content = msg.content.slice(0, 200000);
    } else if (msg.content === null) {
      cleanMsg.content = null;
    } else if (Array.isArray(msg.content)) {
      const parts: Array<Record<string, unknown>> = [];
      let imageCount = 0;
      for (const part of msg.content) {
        if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
        const p = part as Record<string, unknown>;
        if (p.type === 'text' && typeof p.text === 'string') {
          parts.push({ type: 'text', text: p.text.slice(0, 200000) });
        } else if (p.type === 'image_url') {
          const imgObj =
            p.image_url && typeof p.image_url === 'object' && !Array.isArray(p.image_url)
              ? (p.image_url as Record<string, unknown>)
              : null;
          if (!imgObj || !isSafeImageDataUrl(imgObj.url)) {
            return {
              ok: false,
              code: 'INVALID_IMAGE_URL',
              error: 'image_url 仅支持 png/jpeg/jpg/gif/webp 格式的 Base64 Data URL'
            };
          }
          imageCount += 1;
          if (imageCount > 8) {
            return {
              ok: false,
              code: 'TOO_MANY_IMAGES',
              error: '单条消息最多包含 8 张图片'
            };
          }
          const cleanImg: Record<string, unknown> = { url: imgObj.url.trim() };
          if (
            typeof imgObj.detail === 'string' &&
            (imgObj.detail === 'auto' || imgObj.detail === 'low' || imgObj.detail === 'high')
          ) {
            cleanImg.detail = imgObj.detail;
          }
          parts.push({ type: 'image_url', image_url: cleanImg });
        }
      }
      cleanMsg.content = parts;
    } else if (msg.content !== undefined) {
      return { ok: false, code: 'INVALID_MESSAGE_CONTENT', error: '消息 content 格式无效' };
    }

    if (role === 'assistant') {
      if (typeof msg.reasoning_content === 'string') {
        cleanMsg.reasoning_content = msg.reasoning_content.slice(0, 200000);
      }
      if (Array.isArray(msg.tool_calls)) {
        cleanMsg.tool_calls = msg.tool_calls.slice(0, 64);
      }
    }

    if (role === 'tool') {
      if (typeof msg.tool_call_id === 'string' && msg.tool_call_id.trim()) {
        cleanMsg.tool_call_id = msg.tool_call_id.trim().slice(0, 128);
      }
    }

    sanitized.push(cleanMsg);
  }

  return { ok: true, messages: sanitized };
}

function stripImagesFromOpenAiMessages(
  messages: Array<Record<string, unknown>>
): Array<Record<string, unknown>> {
  return messages.map((msg) => {
    if (!Array.isArray(msg.content)) return msg;
    const textParts = (msg.content as Array<Record<string, unknown>>).filter(
      (part) => part && part.type !== 'image_url'
    );
    return {
      ...msg,
      content:
        textParts.length > 0
          ? textParts
          : [{ type: 'text', text: '（当前模型不支持图片输入，请基于文本上下文回答）' }]
    };
  });
}

function isUpstreamQuotaOrAuthError(statusCode: number, errText: string): boolean {
  if (statusCode !== 401 && statusCode !== 402 && statusCode !== 403) return false;
  return /quota|balance|insufficient|credit|pre_consume|billing|api[_ -]?key|unauthorized|invalid_api_key/i.test(
    errText
  );
}

/**
 * 将未识别的上游 4xx 错误体统一脱敏，防止向客户端泄露第三方中转商域名、账单或内部栈信息
 */
function buildSanitizedUpstreamClientError(errText: string): string {
  let safeMessage = '请求参数或输入内容未被模型通道接受，请调整输入内容或切换模型后重试。';
  if (/context_length|maximum context|too long|token limit|max_tokens/i.test(errText)) {
    safeMessage = '输入内容或历史会话上下文超出模型窗口上限，请精简提问内容或开启新对话后重试。';
  } else if (/content_policy|safety|moderation|sensitive|unsafe|policy/i.test(errText)) {
    safeMessage = '请求内容触发模型安全合规策略拦截，请调整表述后重试。';
  } else if (/image|vision|multimodal|media/i.test(errText)) {
    safeMessage = '当前模型通道不支持该图片或多模态格式，请移除图片或切换支持视觉的模型后重试。';
  }
  return JSON.stringify({
    error: {
      message: safeMessage,
      type: 'invalid_request_error',
      code: 'UPSTREAM_REQUEST_REJECTED'
    }
  });
}

function minOutputTokensForEffort(effort: string): number {
  if (effort === 'max' || effort === 'xhigh') return 16384;
  if (effort === 'high') return 12288;
  return 0;
}

function buildWhitelistedOpenAiPayload(
  rawBody: Record<string, unknown>,
  sanitizedMessages: Array<Record<string, unknown>>,
  effectiveEffort: string,
  wantStream: boolean,
  targetModel: string,
  upstreamModelId = targetModel
): Record<string, unknown> {
  const outboundMessages = isDeepSeekV4ModelId(targetModel)
    ? stripImagesFromOpenAiMessages(sanitizedMessages)
    : sanitizedMessages;

  const basePayload: Record<string, unknown> = {
    model: upstreamModelId,
    messages: outboundMessages,
    reasoning_effort: effectiveEffort,
    stream: wantStream
  };

  if (isKimiModelId(targetModel)) {
    basePayload.temperature = 1;
  } else if (typeof rawBody.temperature === 'number' && Number.isFinite(rawBody.temperature)) {
    basePayload.temperature = resolveModelTemperature(rawBody.temperature, targetModel, 0.4);
  }
  if (typeof rawBody.top_p === 'number' && Number.isFinite(rawBody.top_p)) {
    basePayload.top_p = Math.max(0, Math.min(1, rawBody.top_p));
  }
  if (typeof rawBody.presence_penalty === 'number' && Number.isFinite(rawBody.presence_penalty)) {
    basePayload.presence_penalty = Math.max(-2, Math.min(2, rawBody.presence_penalty));
  }
  if (typeof rawBody.frequency_penalty === 'number' && Number.isFinite(rawBody.frequency_penalty)) {
    basePayload.frequency_penalty = Math.max(-2, Math.min(2, rawBody.frequency_penalty));
  }
  if (typeof rawBody.seed === 'number' && Number.isInteger(rawBody.seed)) {
    basePayload.seed = rawBody.seed;
  }

  const floorTokens = minOutputTokensForEffort(effectiveEffort);

  if (typeof rawBody.max_tokens === 'number' && Number.isFinite(rawBody.max_tokens) && rawBody.max_tokens >= 1) {
    let mt = Math.min(65536, Math.round(rawBody.max_tokens));
    if (floorTokens > 0 && mt < floorTokens) {
      mt = floorTokens;
    }
    basePayload.max_tokens = mt;
  }

  if (
    typeof rawBody.max_completion_tokens === 'number' &&
    Number.isFinite(rawBody.max_completion_tokens) &&
    rawBody.max_completion_tokens >= 1
  ) {
    let mct = Math.min(65536, Math.round(rawBody.max_completion_tokens));
    if (floorTokens > 0 && mct < floorTokens) {
      mct = floorTokens;
    }
    basePayload.max_completion_tokens = mct;
  }

  if (typeof rawBody.stop === 'string') {
    basePayload.stop = rawBody.stop.slice(0, 256);
  } else if (Array.isArray(rawBody.stop)) {
    const stops = rawBody.stop
      .filter((s): s is string => typeof s === 'string')
      .map((s) => s.slice(0, 256))
      .slice(0, 8);
    if (stops.length > 0) basePayload.stop = stops;
  }

  if (Array.isArray(rawBody.tools) && rawBody.tools.length > 0) {
    basePayload.tools = rawBody.tools.slice(0, 64);
  }
  if (
    typeof rawBody.tool_choice === 'string' ||
    (rawBody.tool_choice && typeof rawBody.tool_choice === 'object' && !Array.isArray(rawBody.tool_choice))
  ) {
    basePayload.tool_choice = rawBody.tool_choice;
  }
  if (typeof rawBody.parallel_tool_calls === 'boolean') {
    basePayload.parallel_tool_calls = rawBody.parallel_tool_calls;
  }
  if (
    rawBody.response_format &&
    typeof rawBody.response_format === 'object' &&
    !Array.isArray(rawBody.response_format)
  ) {
    basePayload.response_format = rawBody.response_format;
  }
  if (wantStream) {
    basePayload.stream_options = { include_usage: true };
  }

  return basePayload;
}

function sendOpenAiError(
  res: NextApiResponse,
  status: number,
  message: string,
  code: string,
  type = 'permission_error'
): void {
  res.status(status).json({
    error: {
      message,
      type,
      code
    }
  });
}

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (applyStudyCors(req, res)) return;

  if (req.method !== 'POST') {
    sendOpenAiError(res, 405, 'Method Not Allowed', 'method_not_allowed', 'invalid_request_error');
    return;
  }

  let targetUser: UserEntity | null = null;
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (bearer && isValidStudyGatewayKey(bearer)) {
    if (!isTrustedInternalStudyCaller(req)) {
      sendOpenAiError(
        res,
        403,
        '内部网关密钥仅限受信任内部服务直连调用',
        'INTERNAL_GATEWAY_FORBIDDEN'
      );
      return;
    }
    const rawUid = req.headers['x-campus-uid'];
    const campusUid = (Array.isArray(rawUid) ? rawUid[0] : rawUid || '').trim();
    if (!campusUid) {
      sendOpenAiError(
        res,
        403,
        '缺少校园论坛用户身份标识，请刷新 Campus Study 页面重新登录。',
        'MISSING_CAMPUS_UID'
      );
      return;
    }
    if (
      !CAMPUS_UID_RE.test(campusUid) ||
      campusUid === JW_BOT_UID ||
      campusUid === YHF_BOT_UID
    ) {
      sendOpenAiError(res, 403, '非法的校园论坛用户身份标识。', 'INVALID_CAMPUS_UID');
      return;
    }
    const found = findUserByUid(campusUid);
    if (!found || isSystemBotAccount(found)) {
      sendOpenAiError(res, 403, '未找到对应的校园论坛账号，请重新登录。', 'USER_NOT_FOUND');
      return;
    }
    if (found.is_banned === 1) {
      sendOpenAiError(res, 403, '您的论坛账号已被封禁，禁止使用 AI 服务。', 'USER_BANNED');
      return;
    }
    if (!isProtectedAdminUser(found)) {
      const foundExt = found as UserEntity & {
        last_ip?: string | null;
        register_ip?: string | null;
        last_device_id?: string | null;
        register_device_id?: string | null;
        hw_fingerprint?: string | null;
      };
      const reqDeviceCtx = extractClientDeviceContext(req);
      const storedDeviceCtx = {
        deviceId: foundExt.last_device_id || foundExt.register_device_id || null,
        hwFp: foundExt.hw_fingerprint || null
      };
      if (findActiveBanForDevice(reqDeviceCtx) || findActiveBanForDevice(storedDeviceCtx)) {
        sendOpenAiError(
          res,
          403,
          '当前设备已被管理员封禁，禁止使用 AI 服务。',
          'DEVICE_BANNED'
        );
        return;
      }
      const reqIp = getClientIp(req);
      if (
        findActiveBanForIp(reqIp, { includeSharedProtect: false }) ||
        findActiveBanForIp(foundExt.last_ip, { includeSharedProtect: false })
      ) {
        sendOpenAiError(
          res,
          403,
          '当前网络 IP 已被管理员封禁，禁止使用 AI 服务。',
          'IP_BANNED'
        );
        return;
      }
    }
    const uidRate = checkRateLimit(`study_v1_chat_uid_${found.uid}`, 120, 60_000);
    if (!uidRate.allowed) {
      sendOpenAiError(
        res,
        429,
        `请求过于频繁，请 ${uidRate.retryAfterSeconds} 秒后再试`,
        'RATE_LIMITED',
        'rate_limit_error'
      );
      return;
    }
    recordUserActivity(found.uid, false);
    targetUser = found;
  } else {
    const active = authenticateStudyUser(req, res);
    if (!active) return;
    const clientIp = getClientIp(req);
    const ipRate = checkRateLimit(`study_v1_chat_ip_${clientIp}`, 90, 60_000);
    if (!ipRate.allowed) {
      sendOpenAiError(
        res,
        429,
        `请求过于频繁，请 ${ipRate.retryAfterSeconds} 秒后再试`,
        'RATE_LIMITED',
        'rate_limit_error'
      );
      return;
    }
    const uidRate = checkRateLimit(`study_v1_chat_uid_${active.user.uid}`, 60, 60_000);
    if (!uidRate.allowed) {
      sendOpenAiError(
        res,
        429,
        `请求过于频繁，请 ${uidRate.retryAfterSeconds} 秒后再试`,
        'RATE_LIMITED',
        'rate_limit_error'
      );
      return;
    }
    targetUser = active.user;
  }

  const tierInfo = resolveStudyTierAndModel(targetUser);
  const allowedModels =
    tierInfo.assignedModels.length > 0 ? tierInfo.assignedModels : [DEFAULT_AI_MODEL];

  const rawBody =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
  const msgCheck = sanitizeOpenAiMessages(rawBody.messages);
  if (!msgCheck.ok) {
    sendOpenAiError(res, 400, msgCheck.error, msgCheck.code, 'invalid_request_error');
    return;
  }

  const rawModel = typeof rawBody.model === 'string' ? rawBody.model.trim() : '';
  const normalizedRequested = normalizeSupportedModelId(rawModel, allowedModels[0]);
  const activeModel =
    tierInfo.isAdmin || allowedModels.includes(normalizedRequested)
      ? normalizedRequested
      : allowedModels[0];
  const wantStream = Boolean(rawBody.stream);
  const fallbackPromptTokens = Math.max(1, estimatePayloadPromptTokens(msgCheck.messages));
  const modelsToTry = buildModelFallbackChain(activeModel, allowedModels);

  const hasAvailableUpstream = modelsToTry.some((m) =>
    resolveModelUpstreams(m).some((u) => Boolean(u.apiKey))
  );
  if (!hasAvailableUpstream) {
    sendOpenAiError(
      res,
      503,
      'AI 模型上游密钥尚未配置，请联系管理员处理',
      'UPSTREAM_UNAVAILABLE',
      'server_error'
    );
    return;
  }

  // Campus Study 核心门禁与每次真实请求原子预扣前置费（防 Agent 并发穿透与中途断流逃费）
  const reservation = beginStudyAiCallWithUpfrontFee({
    user: targetUser,
    model: activeModel,
    estimatedPromptTokens: fallbackPromptTokens
  });
  if (!reservation.allowed) {
    sendOpenAiError(res, reservation.httpStatus, reservation.message, reservation.code);
    return;
  }
  const usageLogId = reservation.usageLogId;
  let usageReservationSettled = false;

  const rawAffinity = req.headers['x-session-affinity'];
  const sessionAffinity =
    (Array.isArray(rawAffinity) ? rawAffinity[0] : rawAffinity || '').trim() || undefined;

  const flushRes = res as FlushableResponse;
  let lastErr = '';
  const headerTimeout = 240000;

  try {
  modelLoop: for (let modelIdx = 0; modelIdx < modelsToTry.length; modelIdx++) {
    const candidateModel = modelsToTry[modelIdx];
    const candidateUpstreams = resolveModelUpstreams(candidateModel);

    upstreamLoop: for (let upIdx = 0; upIdx < candidateUpstreams.length; upIdx++) {
      const { baseUrl, apiKey, upstreamModel, provider } = candidateUpstreams[upIdx];
      if (!apiKey) {
        lastErr = `上游通道 ${candidateModel} 密钥未配置`;
        continue upstreamLoop;
      }
      const endpoint = `${baseUrl}/chat/completions`;
      const tcpConnectTimeout = baseUrl.includes('127.0.0.1') ? 5000 : 12000;
      const maxAttempts = modelIdx === 0 && upIdx === 0 ? 2 : 1;
      let currentEffort = normalizeRequestedReasoningEffort(
        rawBody.reasoning_effort,
        candidateModel
      );
      let dropStreamOptions = false;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const payloadForAttempt = buildWhitelistedOpenAiPayload(
          rawBody,
          msgCheck.messages,
          currentEffort,
          wantStream,
          candidateModel,
          upstreamModel
        );
        if (dropStreamOptions) {
          delete payloadForAttempt.stream_options;
        }
        const payloadBuf = Buffer.from(JSON.stringify(payloadForAttempt), 'utf8');

        try {
          const upstream = await openUpstream(
            endpoint,
            apiKey,
            payloadBuf,
            tcpConnectTimeout,
            headerTimeout,
            sessionAffinity
          );

          if (upstream.statusCode < 200 || upstream.statusCode >= 300) {
            const errText = await readStreamText(upstream.stream).catch(() => '');

            // 上游中转余额不足/密钥失效（401/402/403）时，不向学生泄露第三方余额细节，优先切换同模型备用通道，其次切至同价或更低前置费模型
            if (isUpstreamQuotaOrAuthError(upstream.statusCode, errText)) {
              console.error(
                `[study/v1/chat] Upstream quota/auth failure for ${candidateModel} (${provider}): HTTP ${upstream.statusCode} ${errText.slice(0, 220)}`
              );
              lastErr = `模型通道 ${candidateModel} 暂时不可用`;
              continue upstreamLoop;
            }

            lastErr = `HTTP ${upstream.statusCode} (${candidateModel}): ${errText.slice(0, 200)}`;

            // 若上游对 max/xhigh 档位返回 400，则自动降级思考档位（Kimi: max->high; 其他: max->xhigh->high）立即重试同通道
            if (
              upstream.statusCode === 400 &&
              /reasoning_effort|effort/i.test(errText) &&
              (currentEffort === 'max' || currentEffort === 'xhigh')
            ) {
              currentEffort = isKimiModelId(candidateModel)
                ? 'high'
                : currentEffort === 'max'
                ? 'xhigh'
                : 'high';
              attempt = Math.max(-1, attempt - 1);
              continue;
            }

            // 若上游兼容层拒绝 stream_options，则去掉 stream_options 立即重试同通道
            if (wantStream && upstream.statusCode === 400 && /stream_options/i.test(errText)) {
              dropStreamOptions = true;
              const retryPayload = { ...payloadForAttempt };
              delete retryPayload.stream_options;
              const retryBuf = Buffer.from(JSON.stringify(retryPayload), 'utf8');
              const retryUp = await openUpstream(
                endpoint,
                apiKey,
                retryBuf,
                tcpConnectTimeout,
                headerTimeout,
                sessionAffinity
              );
              if (retryUp.statusCode >= 200 && retryUp.statusCode < 300) {
                Object.assign(upstream, retryUp);
              } else {
                const retryErrText = await readStreamText(retryUp.stream).catch(() => '');
                if (isUpstreamQuotaOrAuthError(retryUp.statusCode, retryErrText)) {
                  console.error(
                    `[study/v1/chat] Upstream quota/auth failure on retry for ${candidateModel} (${provider}): HTTP ${retryUp.statusCode} ${retryErrText.slice(0, 220)}`
                  );
                  lastErr = `模型通道 ${candidateModel} 暂时不可用`;
                  continue upstreamLoop;
                }
                console.warn(
                  `[study/v1/chat] Upstream 4xx on stream_options retry (${candidateModel}/${provider}): HTTP ${retryUp.statusCode} ${retryErrText.slice(0, 220)}`
                );
                usageReservationSettled = true;
                cancelStudyAiCallUpfrontFee(usageLogId);
                res
                  .status(retryUp.statusCode)
                  .setHeader('Content-Type', 'application/json; charset=utf-8')
                  .end(buildSanitizedUpstreamClientError(retryErrText));
                return;
              }
            } else if (
              upstream.statusCode >= 400 &&
              upstream.statusCode < 500 &&
              upstream.statusCode !== 404 &&
              upstream.statusCode !== 408 &&
              upstream.statusCode !== 429
            ) {
              // 若该模型还有备用通道（如七牛云主通道遇到格式/限流差异时回退 Moonshot 官方直连），先试备用通道
              if (upIdx + 1 < candidateUpstreams.length) {
                console.warn(
                  `[study/v1/chat] Channel ${provider} returned HTTP ${upstream.statusCode} for ${candidateModel}, trying backup channel`
                );
                continue upstreamLoop;
              }
              console.warn(
                `[study/v1/chat] Upstream 4xx (${candidateModel}/${provider}): HTTP ${upstream.statusCode} ${errText.slice(0, 220)}`
              );
              usageReservationSettled = true;
              cancelStudyAiCallUpfrontFee(usageLogId);
              res
                .status(upstream.statusCode)
                .setHeader('Content-Type', 'application/json; charset=utf-8')
                .end(buildSanitizedUpstreamClientError(errText));
              return;
            } else {
              // 404 / 408 / 429 / 5xx：同通道先退避重试一次，仍失败则切同模型备用通道或备选模型
              if (attempt + 1 < maxAttempts) {
                await sleepMs(450);
                continue;
              }
              continue upstreamLoop;
            }
          }

          if (!wantStream) {
            const jsonText = await readStreamText(upstream.stream);
            let pTok = fallbackPromptTokens;
            let cTok = 0;
            try {
              const parsed = JSON.parse(jsonText);
              const rawP = Number(parsed?.usage?.prompt_tokens) || 0;
              const rawC = Number(parsed?.usage?.completion_tokens) || 0;
              const rawT = Number(parsed?.usage?.total_tokens) || 0;
              if (rawP > 0) pTok = rawP;
              const msgObj = parsed?.choices?.[0]?.message;
              const cText =
                (typeof msgObj?.content === 'string' ? msgObj.content : '') +
                (typeof msgObj?.reasoning_content === 'string' ? msgObj.reasoning_content : '') +
                (Array.isArray(msgObj?.tool_calls) ? JSON.stringify(msgObj.tool_calls) : '') +
                (msgObj?.function_call ? JSON.stringify(msgObj.function_call) : '');
              const effC = rawT > rawP && rawP > 0 ? Math.max(rawC, rawT - rawP) : rawC;
              cTok = effC > 0 ? effC : estimateTokensFromText(cText);
            } catch {
              // ignore non-JSON, keep fallbackPromptTokens so upfront fee + prompt token fee are settled
            }
            usageReservationSettled = true;
            finalizeStudyAiCallUsage({
              usageLogId,
              uid: targetUser.uid,
              phoneHash: targetUser.phone_hash,
              model: candidateModel,
              promptTokens: pTok,
              completionTokens: cTok
            });
            res.status(200).setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(jsonText);
            return;
          }

          res.status(200);
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store, no-cache, no-transform');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          if (typeof flushRes.flushHeaders === 'function') flushRes.flushHeaders();

          let clientClosed = false;
          let sseBuf = '';
          let usagePromptTokens = 0;
          let usageCompletionTokens = 0;
          let streamedChars = '';

          const parseSseLine = (line: string): void => {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) return;
            const rawJson = trimmed.slice(5).trim();
            if (!rawJson || rawJson === '[DONE]') return;
            try {
              const evt = JSON.parse(rawJson);
              if (evt?.usage) {
                const p = Number(evt.usage.prompt_tokens) || 0;
                const c = Number(evt.usage.completion_tokens) || 0;
                const t = Number(evt.usage.total_tokens) || 0;
                if (p > 0) usagePromptTokens = p;
                const effC = t > p && p > 0 ? Math.max(c, t - p) : c;
                if (effC > 0) usageCompletionTokens = effC;
              }
              const delta = evt?.choices?.[0]?.delta;
              if (delta && streamedChars.length < 200000) {
                if (typeof delta.content === 'string') streamedChars += delta.content;
                if (typeof delta.reasoning_content === 'string') streamedChars += delta.reasoning_content;
                if (Array.isArray(delta.tool_calls)) streamedChars += JSON.stringify(delta.tool_calls);
                if (delta.function_call) streamedChars += JSON.stringify(delta.function_call);
              }
            } catch {
              // ignore partial
            }
          };

          const onResClose = (): void => {
            if (clientClosed || res.writableEnded) return;
            clientClosed = true;
            try {
              upstream.req.destroy();
            } catch {
              // ignore
            }
          };
          res.on('close', onResClose);

          await new Promise<void>((resolve) => {
            let finished = false;
            const finalize = (): void => {
              if (finished) return;
              finished = true;
              res.off('close', onResClose);
              if (sseBuf) {
                parseSseLine(sseBuf);
                sseBuf = '';
              }
              const finalPromptTokens =
                usagePromptTokens > 0 ? usagePromptTokens : fallbackPromptTokens;
              const finalCompletionTokens =
                usageCompletionTokens > 0
                  ? usageCompletionTokens
                  : estimateTokensFromText(streamedChars);
              usageReservationSettled = true;
              finalizeStudyAiCallUsage({
                usageLogId,
                uid: targetUser!.uid,
                phoneHash: targetUser!.phone_hash,
                model: candidateModel,
                promptTokens: finalPromptTokens,
                completionTokens: finalCompletionTokens
              });
              resolve();
            };

            upstream.stream.on('data', (chunk: Buffer) => {
              sseBuf += chunk.toString('utf8');
              let nl = sseBuf.indexOf('\n');
              while (nl !== -1) {
                const line = sseBuf.slice(0, nl);
                sseBuf = sseBuf.slice(nl + 1);
                parseSseLine(line);
                nl = sseBuf.indexOf('\n');
              }
              if (clientClosed || res.writableEnded) return;
              try {
                res.write(chunk);
                if (typeof flushRes.flush === 'function') flushRes.flush();
              } catch {
                // ignore write after close
              }
            });
            upstream.stream.on('end', () => {
              finalize();
              if (!res.writableEnded) {
                try {
                  res.end();
                } catch {
                  // ignore
                }
              }
            });
            upstream.stream.on('error', () => {
              finalize();
              if (!res.writableEnded) {
                try {
                  res.end();
                } catch {
                  // ignore
                }
              }
            });
            upstream.stream.on('close', () => {
              finalize();
              if (!res.writableEnded) {
                try {
                  res.end();
                } catch {
                  // ignore
                }
              }
            });
          });
          return;
        } catch (err: unknown) {
          lastErr = err instanceof Error ? err.message : String(err);
          continue upstreamLoop;
        }
      }
    }
  }

  if (lastErr) {
    console.error(`[study/v1/chat] All upstream channels failed: ${lastErr.slice(0, 300)}`);
  }
  usageReservationSettled = true;
  cancelStudyAiCallUpfrontFee(usageLogId);
  sendOpenAiError(
    res,
    502,
    'AI 模型网关暂时繁忙或不可达，请稍后重试。',
    'UPSTREAM_UNAVAILABLE',
    'server_error'
  );
  } finally {
    if (!usageReservationSettled) {
      cancelStudyAiCallUpfrontFee(usageLogId);
    }
  }
}
