// src/pages/api/streak/contacts.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateActiveUser } from '@server/auth';
import { enforceAntiScraper } from '@server/rateLimit';
import {
  callStreakWorker,
  checkUserStreakAccess,
  updateStreakBindingMeta
} from '@server/streakService';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!enforceAntiScraper(req, res, { category: 'write', maxPerMinute: 25 })) {
    return;
  }

  const auth = authenticateActiveUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const gate = checkUserStreakAccess(user, { requireExistingBinding: true });
  if (!gate.ok) {
    return res.status(gate.status).json({
      success: false,
      code: gate.code,
      error: gate.error
    });
  }

  const aid = encodeURIComponent(gate.binding!.streak_account_id);
  const action = String(req.body?.action || '').trim();

  if (action === 'sync') {
    const workerRes = await callStreakWorker(`/api/sync?account_id=${aid}`, {
      method: 'POST',
      timeoutMs: 12_000
    });
    if (!workerRes.ok) {
      return res.status(workerRes.status || 503).json({
        success: false,
        error: workerRes.error || '触发同步好友失败'
      });
    }
    return res.status(200).json({
      success: true,
      message: '已开始同步您的抖音火花好友列表，请稍候片刻...',
      ...workerRes.data
    });
  }

  if (action === 'select') {
    const rawNames = Array.isArray(req.body?.selectedNames) ? req.body.selectedNames : [];
    const selectedNames = Array.from(
      new Set(
        rawNames
          .map((x: unknown) => String(x || '').trim())
          .filter((s: string) => s.length > 0 && s.length <= 120)
      )
    );
    if (selectedNames.length > gate.settings.maxFriendsPerUser) {
      return res.status(400).json({
        success: false,
        error: `每人最多勾选 ${gate.settings.maxFriendsPerUser} 位自动续火花好友`
      });
    }

    const workerRes = await callStreakWorker(`/api/ledger/selection?account_id=${aid}`, {
      method: 'POST',
      body: { selected_names: selectedNames },
      timeoutMs: 10_000
    });
    if (!workerRes.ok) {
      return res.status(workerRes.status || 503).json({
        success: false,
        error: workerRes.error || '保存好友勾选失败'
      });
    }

    updateStreakBindingMeta(user.uid, { selected_count: selectedNames.length });
    return res.status(200).json({
      success: true,
      selectedCount: selectedNames.length,
      message: `已保存续火花名单（${selectedNames.length}/${gate.settings.maxFriendsPerUser} 位）`
    });
  }

  if (action === 'custom_message') {
    const displayName = String(req.body?.displayName || '').trim();
    const message = String(req.body?.message || '').trim().slice(0, 200);
    if (!displayName) {
      return res.status(400).json({ success: false, error: '缺少好友名称' });
    }
    const workerRes = await callStreakWorker(`/api/ledger/custom-message?account_id=${aid}`, {
      method: 'POST',
      body: { display_name: displayName, message },
      timeoutMs: 10_000
    });
    if (!workerRes.ok) {
      return res.status(workerRes.status || 503).json({
        success: false,
        error: workerRes.error || '保存专属文案失败'
      });
    }
    return res.status(200).json({
      success: true,
      message: message ? `已为「${displayName}」设置专属文案` : `已清除「${displayName}」的专属文案`
    });
  }

  return res.status(400).json({ success: false, error: '不支持的联系人操作类型' });
}
