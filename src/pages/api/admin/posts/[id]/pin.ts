// src/pages/api/admin/posts/[id]/pin.ts
// POST { pinned: boolean }：把帖子置顶到首页 / 取消置顶（仅管理员；最多 3 条；仅公开的主帖）
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import { requireAdmin } from '@server/adminAuth';
import { enforceAntiScraper } from '@server/rateLimit';
import { getTweetById } from '@server/dao/tweetDao';
import { PINNED_POSTS_MAX, pinPost, unpinPost } from '@server/announcementStore';
import { isTweetHiddenForYhf, isTweetIdHiddenForYhf } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }
  if (!enforceAntiScraper(req, res, { category: 'write' })) return;
  const auth = requireAdmin(req, res);
  if (!auth) return;

  const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const tweetId = typeof rawId === 'string' ? rawId : '';
  if (!tweetId || tweetId.length > 64) {
    return res.status(400).json({ success: false, error: '帖子 ID 不合法', code: 'VALIDATION_FAILED' });
  }
  if (typeof req.body?.pinned !== 'boolean') {
    return res.status(400).json({ success: false, error: '缺少 pinned 参数', code: 'VALIDATION_FAILED' });
  }
  const pinned: boolean = req.body.pinned;

  try {
    const db = getDb();

    if (!pinned) {
      if (isTweetIdHiddenForYhf(tweetId, db)) {
        return res.status(404).json({ success: false, error: '帖子不存在或已删除', code: 'POST_NOT_FOUND' });
      }
      const removed = unpinPost(db, tweetId);
      return res
        .status(200)
        .json({ success: true, pinned: false, message: removed ? '已取消首页置顶' : '该帖子当前没有置顶' });
    }

    const tweet = getTweetById(tweetId);
    if (!tweet || isTweetHiddenForYhf(tweet, db)) {
      return res.status(404).json({ success: false, error: '帖子不存在或已删除', code: 'POST_NOT_FOUND' });
    }
    if (tweet.parent_id) {
      return res.status(400).json({ success: false, error: '评论不能置顶，只能置顶主帖', code: 'NOT_A_POST' });
    }
    if ((tweet.visibility || 'public') !== 'public') {
      return res.status(400).json({ success: false, error: '只能置顶公开可见的帖子', code: 'NOT_PUBLIC' });
    }

    const result = db.transaction(() => pinPost(db, tweetId, auth.user.uid))();
    if (!result.ok) {
      if (result.code === 'ALREADY_PINNED') {
        // 重复置顶视为成功，避免在详情页 / 主页操作时出现「失败」提示
        return res.status(200).json({ success: true, pinned: true, message: '这个帖子已经在首页置顶中' });
      }
      return res.status(400).json({
        success: false,
        error: `首页最多置顶 ${PINNED_POSTS_MAX} 条帖子，请先取消其他置顶`,
        code: 'PIN_LIMIT_REACHED'
      });
    }
    return res.status(200).json({ success: true, pinned: true, message: '已置顶到首页' });
  } catch (error) {
    console.error('Pin post error:', error);
    return res.status(500).json({ success: false, error: '服务器内部错误', code: 'INTERNAL_SERVER_ERROR' });
  }
}
