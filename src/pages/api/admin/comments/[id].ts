// src/pages/api/admin/comments/[id].ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin, isProtectedAdminUser, isSystemBotAccount } from '@server/adminAuth';
import { adminDeleteTweet, getTweetById } from '@server/dao/tweetDao';
import { findUserByUid } from '@server/dao/userDao';
import { isOfficialAiBotUid } from '@server/seed';
import { invalidateFeedCache } from '@server/cache';
import { isTweetHiddenForYhf } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  // 1. 前置接入 requireAdmin 鉴权中间件：未携带 Token 返回 401，非管理员 Token 强拦截返回 403 Forbidden
  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) {
    return;
  }

  // 2. 仅响应 DELETE 请求，其他 HTTP 方法返回 405 Method Not Allowed
  if (req.method !== 'DELETE') {
    return res.status(405).json({
      success: false,
      error: 'Method Not Allowed',
      code: 'METHOD_NOT_ALLOWED'
    });
  }

  const { id } = req.query;
  const commentId = Array.isArray(id) ? id[0] : id;

  if (!commentId || typeof commentId !== 'string') {
    return res.status(400).json({
      success: false,
      error: '缺少评论 ID',
      code: 'VALIDATION_FAILED'
    });
  }

  try {
    // 3. 校验目标评论是否存在
    const comment = getTweetById(commentId);
    if (!comment || isTweetHiddenForYhf(comment)) {
      return res.status(404).json({
        success: false,
        error: '评论不存在或已被删除',
        code: 'COMMENT_NOT_FOUND'
      });
    }

    const author = findUserByUid(comment.author_id);
    if (
      comment.author_id !== adminAuth.user.uid &&
      (isProtectedAdminUser(author) ||
        isSystemBotAccount(author) ||
        comment.author_id === '10000001' ||
        isOfficialAiBotUid(comment.author_id))
    ) {
      return res.status(403).json({
        success: false,
        error: '禁止删除其他系统管理员或官方系统账号发布的评论',
        code: 'OPERATION_DENIED'
      });
    }

    // 4. 调用 DAO 级联删除该评论记录，并原子更新父帖回复数（减 1，防下溢）
    const deleted = adminDeleteTweet(commentId);
    if (!deleted) {
      return res.status(500).json({
        success: false,
        error: '删除评论失败',
        code: 'INTERNAL_SERVER_ERROR'
      });
    }

    // 5. 失效推荐流缓存
    invalidateFeedCache();

    // 6. 成功返回规范响应 { success: true, commentId: id, deleted: true }
    return res.status(200).json({
      success: true,
      commentId,
      deleted: true
    });
  } catch (error: any) {
    console.error('[Admin Comments Delete Error]:', error);
    return res.status(500).json({
      success: false,
      error: '服务器内部错误',
      code: 'INTERNAL_SERVER_ERROR'
    });
  }
}
