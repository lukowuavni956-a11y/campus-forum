// src/pages/api/study/v1/models.ts
// OpenAI 兼容 /v1/models 代理端点（供 Campus Study 后端列取可用 Gemini 4 系列模型）
import type { NextApiRequest, NextApiResponse } from 'next';
import { isValidStudyGatewayKey, listAvailableAiModels } from '@server/aiModelSettings';
import { checkRateLimit, getClientIp } from '@server/rateLimit';
import { applyStudyCors, isTrustedInternalStudyCaller } from '@server/studyCors';

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
): Promise<void> {
  if (applyStudyCors(req, res)) return;
  if (req.method !== 'GET') {
    res.status(405).json({
      error: { message: 'Method Not Allowed', type: 'invalid_request_error' }
    });
    return;
  }

  const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!bearer || !isValidStudyGatewayKey(bearer)) {
    res.status(401).json({
      error: { message: 'Invalid API key', type: 'authentication_error' }
    });
    return;
  }

  if (!isTrustedInternalStudyCaller(req)) {
    res.status(403).json({
      error: {
        message: '内部网关密钥仅限受信任内部服务直连调用',
        type: 'permission_error',
        code: 'INTERNAL_GATEWAY_FORBIDDEN'
      }
    });
    return;
  }

  const rate = checkRateLimit(`study_v1_models_${getClientIp(req)}`, 120, 60_000);
  if (!rate.allowed) {
    res.status(429).json({
      error: {
        message: `请求过于频繁，请 ${rate.retryAfterSeconds} 秒后再试`,
        type: 'rate_limit_error',
        code: 'RATE_LIMITED'
      }
    });
    return;
  }

  const { ids } = await listAvailableAiModels();
  res.status(200).json({
    object: 'list',
    data: ids.map((id) => ({
      id,
      object: 'model',
      owned_by: id.startsWith('kimi')
        ? 'moonshot-kimi'
        : id.startsWith('deepseek')
        ? 'deepseek-v4'
        : 'google-gemini-4'
    }))
  });
}
