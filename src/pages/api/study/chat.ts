// src/pages/api/study/chat.ts
/**
 * Campus Study 零存储流式模型网关
 * - 强制校验校园论坛有效身份与实时封号/封设备/封IP状态（允许禁言同学自习）
 * - 真实 API Key 严格保留在服务端，前端 0 暴露
 * - 按认证状态强制锁定模型：已认证用户 -> study_verified (默认 gemini-4-argon-high，无限额)；未认证用户 -> study_free (默认 gemini-3.8-flash-high，防脚本死循环保护)
 * - 服务器 0 字节落盘：不存储任何提问、图片或回答内容
 */
import http from 'http';
import https from 'https';
import {
  DEFAULT_AI_MODEL,
  isDeepSeekV4ModelId,
  isKimiModelId,
  normalizeRequestedReasoningEffort,
  normalizeSupportedModelId,
  resolveModelTemperature,
  resolveModelUpstreams
} from '@server/aiModelSettings';
import {
  beginStudyAiCallWithUpfrontFee,
  cancelStudyAiCallUpfrontFee,
  checkUserAiEligibility,
  estimateTokensFromText,
  finalizeStudyAiCallUsage,
  getModelPerCallFeeMicros
} from '@server/aiQuota';
import { checkRateLimit } from '@server/rateLimit';
import {
  applyStudyCors,
  authenticateStudyUser,
  resolveStudyTierAndModel
} from '@server/studyCors';
import type { NextApiRequest, NextApiResponse } from 'next';

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '18mb'
    },
    responseLimit: false
  }
};

interface IncomingContentPart {
  type?: string;
  text?: string;
  image_url?: { url?: string };
}

interface IncomingMessage {
  role?: string;
  content?: string | IncomingContentPart[];
}

interface StudyChatRequestBody {
  model?: unknown;
  messages?: unknown;
  stream?: unknown;
  temperature?: unknown;
  reasoning_effort?: unknown;
  max_tokens?: unknown;
  maxTokens?: unknown;
}

type FlushableResponse = NextApiResponse & {
  flushHeaders?: () => void;
  flush?: () => void;
};

function readSafeChatBody(raw: unknown): StudyChatRequestBody {
  if (raw && typeof raw === 'object') return raw as StudyChatRequestBody;
  return {};
}

const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;

function isSafeImageDataUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 16 * 1024 * 1024) return false;
  return SAFE_IMAGE_DATA_URL_RE.test(trimmed);
}

function sanitizeMessages(raw: unknown): Array<{
  role: 'system' | 'user' | 'assistant';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
}> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{
    role: 'system' | 'user' | 'assistant';
    content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
  }> = [];

  for (const item of raw.slice(-40)) {
    if (!item || typeof item !== 'object') continue;
    const msg = item as IncomingMessage;
    const role =
      msg.role === 'system' || msg.role === 'assistant' || msg.role === 'user'
        ? msg.role
        : 'user';

    if (typeof msg.content === 'string') {
      const trimmed = msg.content.slice(0, 120000);
      if (trimmed.trim()) out.push({ role, content: trimmed });
      continue;
    }

    if (Array.isArray(msg.content)) {
      const parts: Array<
        { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
      > = [];
      let imageCount = 0;
      for (const p of msg.content) {
        if (!p || typeof p !== 'object') continue;
        if (p.type === 'text' && typeof p.text === 'string' && p.text.trim())
          parts.push({ type: 'text', text: p.text.slice(0, 120000) });
        else if (
          p.type === 'image_url' &&
          p.image_url &&
          isSafeImageDataUrl(p.image_url.url) &&
          imageCount < 6
        ) {
          imageCount += 1;
          parts.push({
            type: 'image_url',
            image_url: { url: p.image_url.url.trim() }
          });
        }
      }
      if (parts.length > 0) out.push({ role, content: parts });
    }
  }
  return out;
}

class UpstreamConnectError extends Error {
  readonly isConnectFailure = true;
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamConnectError';
  }
}

function openUpstreamRequest(
  endpointUrl: string,
  apiKey: string,
  payloadBuf: Buffer,
  tcpConnectTimeoutMs: number,
  headerTimeoutMs: number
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

    const upstreamReq = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        headers: {
          'User-Agent': 'OpenAI/v1',
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'text/event-stream, application/json',
          'Content-Length': String(payloadBuf.length)
        }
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

    upstreamReq.setTimeout(320000, () => {
      upstreamReq.destroy(new Error('Upstream stream read timeout'));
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

function readFullBody(stream: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer | string) => {
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    });
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', reject);
  });
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
): Promise<void> {
  if (applyStudyCors(req, res)) return;

  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  // 实时强校验论坛账号身份与封禁风控（禁言用户允许自习）
  const active = authenticateStudyUser(req, res);
  if (!active) return;

  // Campus Study 强制校验手机号绑定与每周美元额度门禁
  const eligibility = checkUserAiEligibility(active.user, { requirePhone: true });
  if (!eligibility.allowed) {
    res.status(eligibility.httpStatus).json({
      success: false,
      error: eligibility.message,
      code: eligibility.code,
      aiQuota: eligibility.summary
    });
    return;
  }

  const tierInfo = resolveStudyTierAndModel(active.user);

  const burst = checkRateLimit(`study_burst_${active.user.uid}`, 120, 60 * 1000);
  if (!burst.allowed) {
    res.status(429).json({
      success: false,
      error: `请求过于频繁，请 ${burst.retryAfterSeconds} 秒后再试`,
      code: 'RATE_LIMITED'
    });
    return;
  }

  const body = readSafeChatBody(req.body);
  const messages = sanitizeMessages(body.messages);
  if (messages.length === 0) {
    res.status(400).json({
      success: false,
      error: '提问内容不能为空',
      code: 'EMPTY_MESSAGES'
    });
    return;
  }

  const wantStream = body.stream !== false;
  const rawTemp = Number(body.temperature);
  const temperature = Number.isFinite(rawTemp)
    ? Math.max(0, Math.min(1.5, rawTemp))
    : 0.4;
  const rawMaxTokens = Number(body.max_tokens ?? body.maxTokens);
  const maxTokens =
    Number.isFinite(rawMaxTokens) && rawMaxTokens >= 64
      ? Math.min(32768, Math.round(rawMaxTokens))
      : undefined;

  const allowedModels =
    tierInfo.assignedModels.length > 0 ? tierInfo.assignedModels : [DEFAULT_AI_MODEL];
  const requestedModel = normalizeSupportedModelId(body.model, allowedModels[0]);
  const primaryModel =
    tierInfo.isAdmin || allowedModels.includes(requestedModel)
      ? requestedModel
      : allowedModels[0];
  const maxPerCallFee = getModelPerCallFeeMicros(primaryModel);
  const modelsToTry = Array.from(
    new Set([
      primaryModel,
      ...allowedModels.filter((m) => getModelPerCallFeeMicros(m) <= maxPerCallFee)
    ])
  );

  let inputEstimateText = '';
  let inputImageCount = 0;
  for (const m of messages) {
    if (typeof m.content === 'string') inputEstimateText += m.content;
    else {
      for (const p of m.content) {
        if (p.type === 'text') inputEstimateText += p.text;
        else inputImageCount++;
      }
    }
  }
  const fallbackPromptTokens = Math.max(
    1,
    estimateTokensFromText(inputEstimateText) + inputImageCount * 280
  );

  const hasAvailableUpstream = modelsToTry.some((m) =>
    resolveModelUpstreams(m).some((u) => Boolean(u.apiKey))
  );
  if (!hasAvailableUpstream) {
    res.status(503).json({
      success: false,
      error: 'AI 模型上游密钥尚未配置，请联系管理员处理',
      code: 'UPSTREAM_UNAVAILABLE'
    });
    return;
  }

  // 原子校验并预扣本次真实请求的前置费（上游失败时自动回滚）
  const reservation = beginStudyAiCallWithUpfrontFee({
    user: active.user,
    model: primaryModel,
    estimatedPromptTokens: fallbackPromptTokens
  });
  if (!reservation.allowed) {
    res.status(reservation.httpStatus).json({
      success: false,
      error: reservation.message,
      code: reservation.code,
      aiQuota: reservation.summary
    });
    return;
  }
  const usageLogId = reservation.usageLogId;

  const flushRes = res as FlushableResponse;
  let lastErrorText = '';
  const headerTimeout = 240000;

  for (const candidateModel of modelsToTry) {
    const candidateUpstreams = resolveModelUpstreams(candidateModel);
    for (let upIdx = 0; upIdx < candidateUpstreams.length; upIdx++) {
      try {
        const { baseUrl, apiKey, upstreamModel } = candidateUpstreams[upIdx];
        if (!apiKey) {
          lastErrorText = `Missing upstream API key for ${candidateModel}`;
          continue;
        }
        const endpoint = `${baseUrl}/chat/completions`;
        const tcpConnectTimeout = baseUrl.includes('127.0.0.1') ? 5000 : 12000;
        const initialEffort = normalizeRequestedReasoningEffort(
          body.reasoning_effort,
          candidateModel
        );
        const effortsToTry = isKimiModelId(candidateModel)
          ? initialEffort === 'max'
            ? (['max', 'high'] as const)
            : ([initialEffort] as const)
          : initialEffort === 'max'
          ? (['max', 'xhigh', 'high'] as const)
          : initialEffort === 'xhigh'
          ? (['xhigh', 'high'] as const)
          : ([initialEffort] as const);
        const effectiveTemp = resolveModelTemperature(temperature, candidateModel, 0.4);
        const outboundMessages = isDeepSeekV4ModelId(candidateModel)
          ? messages.map((m) =>
              Array.isArray(m.content)
                ? {
                    ...m,
                    content: (() => {
                      const textParts = m.content.filter((p) => p.type !== 'image_url');
                      return textParts.length > 0
                        ? textParts
                        : [{ type: 'text' as const, text: '（当前模型不支持图片输入，请基于文本上下文回答）' }];
                    })()
                  }
                : m
            )
          : messages;

        let matchedUpstream: Awaited<ReturnType<typeof openUpstreamRequest>> | null = null;
        for (let effIdx = 0; effIdx < effortsToTry.length; effIdx++) {
          const reasoningEffort = effortsToTry[effIdx];
          const minTokens =
            reasoningEffort === 'max' || reasoningEffort === 'xhigh'
              ? 16384
              : reasoningEffort === 'high'
              ? 12288
              : 0;
          const effectiveMaxTokens =
            maxTokens && minTokens > 0 ? Math.max(minTokens, maxTokens) : maxTokens;
          const payloadObj: Record<string, unknown> = {
            model: upstreamModel,
            messages: outboundMessages,
            reasoning_effort: reasoningEffort,
            temperature: effectiveTemp,
            stream: wantStream,
            ...(wantStream ? { stream_options: { include_usage: true } } : {}),
            ...(effectiveMaxTokens ? { max_tokens: effectiveMaxTokens } : {})
          };
          const payloadBuf = Buffer.from(JSON.stringify(payloadObj), 'utf8');
          const attemptRes = await openUpstreamRequest(
            endpoint,
            apiKey,
            payloadBuf,
            tcpConnectTimeout,
            headerTimeout
          );
          if (
            attemptRes.statusCode === 400 &&
            effIdx + 1 < effortsToTry.length
          ) {
            const errBody = await readFullBody(attemptRes.stream).catch(() => '');
            if (/reasoning_effort|effort/i.test(errBody)) {
              continue;
            }
            if (upIdx + 1 < candidateUpstreams.length) {
              break;
            }
            cancelStudyAiCallUpfrontFee(usageLogId);
            res.status(400).json({
              success: false,
              error: `AI 请求参数不受支持（HTTP 400 (${candidateModel}): ${errBody.slice(0, 120)}）`,
              code: 'INVALID_AI_REQUEST'
            });
            return;
          }
          matchedUpstream = attemptRes;
          break;
        }
        if (!matchedUpstream) continue;
        const upstream = matchedUpstream;

        if (upstream.statusCode < 200 || upstream.statusCode >= 300) {
          const errBody = await readFullBody(upstream.stream).catch(() => '');
          const isQuotaOrAuth =
            (upstream.statusCode === 401 || upstream.statusCode === 402 || upstream.statusCode === 403) &&
            /quota|balance|insufficient|credit|pre_consume|billing|api[_ -]?key|unauthorized|invalid_api_key/i.test(
              errBody
            );
          if (isQuotaOrAuth) {
            console.error(
              `[study/chat] Upstream quota/auth failure for ${candidateModel}: HTTP ${upstream.statusCode} ${errBody.slice(0, 220)}`
            );
            lastErrorText = `模型通道 ${candidateModel} 暂时不可用`;
            continue;
          }
          lastErrorText = `HTTP ${upstream.statusCode} (${candidateModel}): ${errBody.slice(0, 240)}`;
          // 若是客户端请求参数错误（4xx 非 404/408/429），优先尝试同模型备用通道，否则返回错误
          if (
            upstream.statusCode >= 400 &&
            upstream.statusCode < 500 &&
            upstream.statusCode !== 404 &&
            upstream.statusCode !== 408 &&
            upstream.statusCode !== 429
          ) {
            if (upIdx + 1 < candidateUpstreams.length) {
              continue;
            }
            cancelStudyAiCallUpfrontFee(usageLogId);
            res.status(upstream.statusCode).json({
              success: false,
              error: `AI 请求参数不受支持（${lastErrorText.slice(0, 120)}）`,
              code: 'INVALID_AI_REQUEST'
            });
            return;
          }
          continue;
        }

        res.setHeader('X-JW-Study-Model', candidateModel);
        res.setHeader('X-JW-Study-Tier', tierInfo.tier);

        if (!wantStream) {
          const jsonText = await readFullBody(upstream.stream);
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
              (Array.isArray(msgObj?.tool_calls) ? JSON.stringify(msgObj.tool_calls) : '');
            const effC = rawT > rawP && rawP > 0 ? Math.max(rawC, rawT - rawP) : rawC;
            cTok = effC > 0 ? effC : estimateTokensFromText(cText);
          } catch {
            // ignore parse error
          }
          finalizeStudyAiCallUsage({
            usageLogId,
            uid: active.user.uid,
            phoneHash: active.user.phone_hash,
            model: candidateModel,
            promptTokens: pTok,
            completionTokens: cTok
          });
          res.status(200).setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(jsonText);
          return;
        }

        // 流式 SSE 零缓冲直通转发（同时解析 SSE usage 事件记录真实消耗）
        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        if (typeof flushRes.flushHeaders === 'function') flushRes.flushHeaders();

        const metaEvent = JSON.stringify({
          type: 'jw_meta',
          model: candidateModel,
          requestedModel: tierInfo.assignedModel,
          tier: tierInfo.tier,
          unlimited: tierInfo.unlimited
        });
        res.write(`data: ${metaEvent}\n\n`);
        if (typeof flushRes.flush === 'function') flushRes.flush();

        let clientClosed = false;
        let sseBuf = '';
        let usagePromptTokens = 0;
        let usageCompletionTokens = 0;
        let streamedChars = '';

        const parseSseLine = (line: string): void => {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) return;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === '[DONE]') return;
          try {
            const evt = JSON.parse(payload);
            if (evt?.usage) {
              const p = Number(evt.usage.prompt_tokens) || 0;
              const c = Number(evt.usage.completion_tokens) || 0;
              const t = Number(evt.usage.total_tokens) || 0;
              if (p > 0) usagePromptTokens = p;
              const effC = t > p && p > 0 ? Math.max(c, t - p) : c;
              if (effC > 0) usageCompletionTokens = effC;
            }
            const delta = evt?.choices?.[0]?.delta;
            if (delta && streamedChars.length < 150000) {
              if (typeof delta.content === 'string') streamedChars += delta.content;
              if (typeof delta.reasoning_content === 'string') streamedChars += delta.reasoning_content;
              if (Array.isArray(delta.tool_calls)) streamedChars += JSON.stringify(delta.tool_calls);
            }
          } catch {
            // ignore partial/non-JSON frame
          }
        };

        const onResClose = (): void => {
          if (clientClosed || res.writableEnded) return;
          clientClosed = true;
          try {
            upstream.req.destroy();
          } catch {
            // ignore socket close race
          }
        };
        res.on('close', onResClose);

        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = (): void => {
            if (settled) return;
            settled = true;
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
            finalizeStudyAiCallUsage({
              usageLogId,
              uid: active.user.uid,
              phoneHash: active.user.phone_hash,
              model: candidateModel,
              promptTokens: finalPromptTokens,
              completionTokens: finalCompletionTokens
            });
            resolve();
          };
          upstream.stream.on('data', (chunk: Buffer) => {
            sseBuf += chunk.toString('utf8');
            let nlIdx = sseBuf.indexOf('\n');
            while (nlIdx !== -1) {
              const line = sseBuf.slice(0, nlIdx);
              sseBuf = sseBuf.slice(nlIdx + 1);
              parseSseLine(line);
              nlIdx = sseBuf.indexOf('\n');
            }
            if (clientClosed || res.writableEnded) return;
            try {
              res.write(chunk);
              if (typeof flushRes.flush === 'function') flushRes.flush();
            } catch {
              // ignore client disconnect during write
            }
          });
          upstream.stream.on('end', () => {
            finish();
            if (!res.writableEnded)
              try {
                res.end();
              } catch {
                // ignore end race
              }
          });
          upstream.stream.on('error', () => {
            finish();
            if (!res.writableEnded)
              try {
                res.end();
              } catch {
                // ignore stream error after close
              }
          });
        });
        return;
      } catch (err: unknown) {
        lastErrorText = err instanceof Error ? err.message : String(err);
      }
    }
  }

  cancelStudyAiCallUpfrontFee(usageLogId);
  res.status(502).json({
    success: false,
    error: `AI 学习引擎暂不可达，请稍后重试（${lastErrorText.slice(0, 120)}）`,
    code: 'UPSTREAM_UNAVAILABLE'
  });
}
