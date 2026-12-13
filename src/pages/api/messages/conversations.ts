// src/pages/api/messages/conversations.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser } from '@server/auth';
import { listUserConversationsWithDetails } from '@server/dao/messageDao';
import {
  getConversationTypingUsers,
  getUserActivelyViewedConversations
} from '@server/typingStore';
import { YHF_BOT_UID, isYhfBotHidden } from '@server/yhfFilter';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = getAuthenticatedUser(req, {
    skipActivityTouch: req.method === 'GET',
    res
  });
  if (!session || !session.uid) {
    return res.status(401).json({ success: false, error: '请登录后查看会话列表' });
  }

  if (req.method === 'GET') {
    try {
      const activeViewed = getUserActivelyViewedConversations(session.uid);
      const yhfHidden = isYhfBotHidden();
      const rawConversations = listUserConversationsWithDetails(session.uid);
      const conversations = rawConversations.map((c: any) => {
        const rawTyping = getConversationTypingUsers(c.id, session.uid);
        const filteredTyping = yhfHidden
          ? rawTyping.filter((t) => t.uid !== YHF_BOT_UID)
          : rawTyping;
        const safeTyping = c.peer?.isAnonymous
          ? filteredTyping.map(() => ({ uid: 'anonymous', nickname: '匿名同学' }))
          : filteredTyping;
        return {
          ...c,
          unreadCount: activeViewed.has(c.id) && c.myRole !== 'INVITED' ? 0 : c.unreadCount,
          typingUsers: safeTyping
        };
      });
      return res.status(200).json({
        success: true,
        conversations
      });
    } catch (error: any) {
      console.error('List conversations error:', error);
      return res.status(500).json({
        success: false,
        error: '获取会话列表失败',
        code: 'INTERNAL_SERVER_ERROR'
      });
    }
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
