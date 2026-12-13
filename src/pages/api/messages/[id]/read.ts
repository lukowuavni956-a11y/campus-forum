// src/pages/api/messages/[id]/read.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser } from '@server/auth';
import { getDb } from '@server/db';
import { markMessagesAsRead } from '@server/dao/messageDao';
import { YHF_BOT_UID, isYhfBotHidden, isTweetIdHiddenForYhf } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = getAuthenticatedUser(req);
  if (!session || !session.uid) {
    return res.status(401).json({ success: false, error: '请登录后操作' });
  }

  if (req.method === 'POST') {
    try {
      const { id } = req.query;
      const targetId = (Array.isArray(id) ? id[0] : id) || req.body?.conversationId;

      if (!targetId || typeof targetId !== 'string') {
        return res.status(400).json({ success: false, error: '缺少有效的会话或消息 ID' });
      }

      if (isYhfBotHidden()) {
        const db = getDb();
        if (!targetId.startsWith('conv_group_') && targetId.includes(YHF_BOT_UID)) {
          return res.status(404).json({ success: false, error: '会话不存在' });
        }
        if (targetId.startsWith('conv_')) {
          const conv = db
            .prepare('SELECT is_group, user1_id, user2_id, anon_post_id FROM conversations WHERE id = ? LIMIT 1')
            .get(targetId) as
            | { is_group: number; user1_id: string; user2_id: string; anon_post_id?: string | null }
            | undefined;
          if (
            conv &&
            conv.is_group !== 1 &&
            (conv.user1_id === YHF_BOT_UID ||
              conv.user2_id === YHF_BOT_UID ||
              (conv.anon_post_id && isTweetIdHiddenForYhf(conv.anon_post_id, db)))
          ) {
            return res.status(404).json({ success: false, error: '会话不存在' });
          }
        } else {
          const msg = db
            .prepare('SELECT sender_id, recipient_id FROM direct_messages WHERE id = ? LIMIT 1')
            .get(targetId) as { sender_id: string; recipient_id: string } | undefined;
          if (msg && (msg.sender_id === YHF_BOT_UID || msg.recipient_id === YHF_BOT_UID)) {
            return res.status(404).json({ success: false, error: '消息不存在' });
          }
        }
      }

      const updatedCount = markMessagesAsRead(session.uid, targetId);

      return res.status(200).json({
        success: true,
        updatedCount
      });
    } catch (error: any) {
      console.error('Mark read error:', error);
      return res.status(500).json({
        success: false,
        error: '标记已读失败',
        code: 'INTERNAL_SERVER_ERROR'
      });
    }
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
