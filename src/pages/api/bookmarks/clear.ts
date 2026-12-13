// src/pages/api/bookmarks/clear.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser } from '@server/auth';
import { runTransaction } from '@server/db';
import { isYhfBotHidden, isTweetIdHiddenForYhf } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  const session = getAuthenticatedUser(req);
  if (!session || !session.uid) {
    return res.status(401).json({ success: false, error: '请先登录' });
  }

  const yhfHidden = isYhfBotHidden();

  runTransaction((db) => {
    // 找出所有该用户可见的收藏帖子以递减计数（隐藏态下绝不改动被屏蔽的AI 伴学助手关联历史记录）
    const rows = db
      .prepare("SELECT id, tweet_id FROM interactions WHERE user_id = ? AND type = 'BOOKMARK'")
      .all(session.uid) as { id: number; tweet_id: string }[];
    const visibleRows = yhfHidden
      ? rows.filter((r) => !isTweetIdHiddenForYhf(r.tweet_id, db))
      : rows;
    for (const r of visibleRows) {
      db.prepare('UPDATE tweets SET bookmark_count = MAX(0, bookmark_count - 1) WHERE id = ?').run(r.tweet_id);
      db.prepare('DELETE FROM interactions WHERE id = ?').run(r.id);
    }
  });

  return res.status(200).json({ success: true, message: '已清空全部书签' });
}
