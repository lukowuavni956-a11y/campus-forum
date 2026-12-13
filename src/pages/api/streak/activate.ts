// src/pages/api/streak/activate.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { enforceAntiScraper } from '@server/rateLimit';
import {
  buildStreakAccountIdForUid,
  callStreakWorker,
  checkUserStreakAccess,
  recordStreakLog,
  upsertStreakBinding
} from '@server/streakService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!enforceAntiScraper(req, res, { category: 'write', maxPerMinute: 12 })) {
    return;
  }

  const auth = authenticateActiveUser(req, res);
  if (!auth) return;
  const { user } = auth;

  if (!req.body?.acceptedRisk) {
    return res.status(400).json({
      success: false,
      code: 'CONSENT_REQUIRED',
      error: '请先阅读并勾选同意《自动续火花服务风险与隐私须知》'
    });
  }

  const gate = checkUserStreakAccess(user, { checkingActivation: true });
  if (!gate.ok) {
    return res.status(gate.status).json({
      success: false,
      code: gate.code,
      error: gate.error
    });
  }

  const accountId = buildStreakAccountIdForUid(user.uid);
  const workerRes = await callStreakWorker('/api/accounts/ensure', {
    method: 'POST',
    body: {
      account_id: accountId,
      name: `${user.nickname || user.account}`.slice(0, 40)
    },
    timeoutMs: 10_000
  });

  if (!workerRes.ok) {
    return res.status(workerRes.status || 503).json({
      success: false,
      error: workerRes.error || '初始化自动续火花服务失败，请稍后重试'
    });
  }

  const isAdmin =
    user.is_admin === 1 ||
    String(user.account || '').toLowerCase() === 'admin' ||
    user.uid === '10000001';

  let binding;
  try {
    binding = upsertStreakBinding(user.uid, {
      maxUsers: gate.settings.maxUsers,
      isAdmin
    });
  } catch (err: any) {
    if (String(err?.message || '').startsWith('STREAK_SLOTS_FULL:')) {
      return res.status(429).json({
        success: false,
        code: 'STREAK_SLOTS_FULL',
        error: '当前自动续火花服务繁忙，暂未开放新开通，请稍后再试'
      });
    }
    throw err;
  }
  recordStreakLog({
    uid: user.uid,
    eventType: 'bind',
    triggerType: 'manual',
    detail: '已同意风险须知并开通自动续火花服务'
  });

  return res.status(200).json({
    success: true,
    message: '已开通自动续火花服务，请继续扫码绑定抖音账号',
    binding: {
      status: binding.status,
      sessionStatus: binding.session_status,
      createdAt: binding.created_at
    }
  });
}
