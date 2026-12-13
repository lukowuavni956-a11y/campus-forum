// src/pages/api/admin/ai-model.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin } from '@server/adminAuth';
import {
  DEFAULT_AI_MODEL,
  getAllAiModelSettings,
  isSupportedChatModelId,
  isValidAiScope,
  listAvailableAiModels,
  normalizeSupportedModelId,
  setActiveAiModels
} from '@server/aiModelSettings';
import { callGeminiFlashHigh } from '@server/aiService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const auth = requireAdmin(req, res);
  if (!auth) return;

  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method === 'GET') {
    const { ids, live, deepseekOnline, kimiOnline, kimiQiniuOnline, kimiMoonshotOnline } =
      await listAvailableAiModels(req.query.refresh === '1');
    return res.status(200).json({
      success: true,
      defaultModel: DEFAULT_AI_MODEL,
      relayOnline: live,
      deepseekOnline,
      kimiOnline,
      kimiQiniuOnline,
      kimiMoonshotOnline,
      models: ids,
      settings: getAllAiModelSettings()
    });
  }

  if (req.method === 'POST') {
    const { action, scope, model, models } = (req.body || {}) as {
      action?: string;
      scope?: unknown;
      model?: unknown;
      models?: unknown;
    };

    const { ids } = await listAvailableAiModels();

    // 连通性测试：用所选模型发一条极短请求，禁止回退默认模型，以便真实反映该模型可用性
    if (action === 'test') {
      const cleanModel = normalizeSupportedModelId(model, '');
      if (!cleanModel || !isSupportedChatModelId(cleanModel)) {
        return res.status(400).json({
          success: false,
          error: '仅支持测试 Kimi 3.1 Pro、DeepSeek V4 与 Gemini 4 指定模型'
        });
      }

      const startedAt = Date.now();
      try {
        const reply = await callGeminiFlashHigh({
          model: cleanModel,
          disableModelFallback: true,
          reasoningEffort: 'low',
          messages: [
            { role: 'system', content: '你是连通性测试助手，只回复“OK”两个字母。' },
            { role: 'user', content: 'ping' }
          ],
          temperature: 0,
          maxTokens: 1024,
          timeoutMs: 65000
        });
        return res.status(200).json({
          success: true,
          ok: true,
          latencyMs: Date.now() - startedAt,
          sample: reply.slice(0, 60)
        });
      } catch (err: any) {
        return res.status(200).json({
          success: true,
          ok: false,
          latencyMs: Date.now() - startedAt,
          error: String(err?.message || err).slice(0, 200)
        });
      }
    }

    if (!isValidAiScope(scope)) {
      return res.status(400).json({ success: false, error: '无效的智能体作用域' });
    }

    const rawCandidates: unknown[] = Array.isArray(models)
      ? models
      : model !== undefined
      ? [model]
      : [];

    const cleanModels: string[] = [];
    for (const item of rawCandidates) {
      const clean = normalizeSupportedModelId(item, '');
      if (!clean || !isSupportedChatModelId(clean)) {
        return res.status(400).json({
          success: false,
          error: `模型名称不受支持：${String(item)}`
        });
      }
      if (ids.length > 0 && !ids.includes(clean)) {
        return res.status(400).json({
          success: false,
          error: `模型 ${clean} 不在当前可用列表中`
        });
      }
      if (!cleanModels.includes(clean)) {
        cleanModels.push(clean);
      }
    }

    if (cleanModels.length === 0) {
      return res.status(400).json({ success: false, error: '请至少选择 1 个模型' });
    }

    setActiveAiModels(scope, cleanModels, auth.user.account || auth.user.uid);
    return res.status(200).json({
      success: true,
      settings: getAllAiModelSettings()
    });
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
