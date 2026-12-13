// src/pages/api/admin/site-mode.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin } from '@server/adminAuth';
import { getSiteReviewModeState, setSiteReviewMode } from '@server/siteGuardSettings';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  const auth = requireAdmin(req, res);
  if (!auth) return;

  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method === 'GET') {
    const state = getSiteReviewModeState(true);
    return res.status(200).json({
      success: true,
      ...state
    });
  }

  if (req.method === 'POST') {
    const { reviewMode } = (req.body || {}) as { reviewMode?: unknown };
    if (typeof reviewMode !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: '参数错误：reviewMode 必须为布尔值'
      });
    }

    const actor = auth.user.account || auth.user.uid || 'admin';
    const next = setSiteReviewMode(reviewMode, actor);
    return res.status(200).json({
      success: true,
      message: reviewMode
        ? '已开启过审防护模式：暂关新用户注册、未登录仅展示纯净内部登录页并隐藏全部站内页面'
        : '已恢复原版开放模式：开放新用户注册并恢复原版登录欢迎页',
      ...next
    });
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
