// src/pages/api/streak/internal-event.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  getStreakBinding,
  parseUidFromStreakAccountId,
  recordStreakLog,
  updateStreakBindingMeta,
  verifyStreakInternalSecret
} from '@server/streakService';

function isInternalLoopbackRequest(req: NextApiRequest): boolean {
  // 严格拒绝经过反向代理（Nginx）转发的外部流量：内部容器直连 127.0.0.1:3000 绝不会带转发头
  if (
    req.headers['x-forwarded-for'] ||
    req.headers['x-real-ip'] ||
    req.headers['forwarded']
  ) {
    return false;
  }
  const remote = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  return remote === '127.0.0.1' || remote === '::1';
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  const secretHeader = req.headers['x-streak-internal-secret'];
  const secretVal = Array.isArray(secretHeader) ? secretHeader[0] : secretHeader;
  if (!verifyStreakInternalSecret(secretVal) || !isInternalLoopbackRequest(req)) {
    return res.status(403).json({ success: false, error: 'Forbidden' });
  }

  const {
    event,
    account_id,
    trigger,
    dry,
    ok_count,
    failed_count,
    skipped_count,
    logged_out,
    reason,
    at
  } = req.body || {};

  const uid = parseUidFromStreakAccountId(String(account_id || ''));
  if (!uid) {
    return res.status(400).json({ success: false, error: 'Invalid account_id' });
  }

  const binding = getStreakBinding(uid);
  if (!binding) {
    return res.status(200).json({ success: true, ignored: true });
  }

  const now = typeof at === 'number' && at > 0 ? at : Date.now();
  const isExpired = Boolean(logged_out || event === 'session_expired');
  const okCnt = Math.max(0, Number(ok_count) || 0);
  const failCnt = Math.max(0, Number(failed_count) || 0);
  const skipCnt = Math.max(0, Number(skipped_count) || 0);

  if (isExpired) {
    updateStreakBindingMeta(uid, {
      session_status: 'expired',
      last_run_at: now,
      last_run_ok: okCnt,
      last_run_failed: failCnt,
      last_run_skipped: skipCnt,
      last_error: String(reason || '抖音登录态已过期，请重新扫码'),
      expired_notified_at: now
    });
    recordStreakLog({
      uid,
      eventType: 'session_expired',
      triggerType: String(trigger || 'scheduled'),
      okCount: okCnt,
      failedCount: failCnt,
      skippedCount: skipCnt,
      loggedOut: true,
      detail: String(reason || '检测到抖音网页版登录态失效，已暂停自动发送并发送站内提醒')
    });
  } else {
    updateStreakBindingMeta(uid, {
      session_status: 'ok',
      last_run_at: now,
      last_run_ok: okCnt,
      last_run_failed: failCnt,
      last_run_skipped: skipCnt,
      last_error: failCnt > 0 ? `成功 ${okCnt} 人，失败 ${failCnt} 人` : '',
      expired_notified_at: null
    });
    recordStreakLog({
      uid,
      eventType: 'run_finished',
      triggerType: String(trigger || 'scheduled'),
      okCount: okCnt,
      failedCount: failCnt,
      skippedCount: skipCnt,
      loggedOut: false,
      detail: `${dry ? '[测试演练] ' : ''}成功 ${okCnt} 人，跳过 ${skipCnt} 人，失败 ${failCnt} 人`
    });
  }

  return res.status(200).json({ success: true });
}
