// src/pages/api/messages/groups.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser, authenticateActiveUser } from '@server/auth';
import { isProtectedAdminUser } from '@server/adminAuth';
import { getDb } from '@server/db';
import { ensureAiBotAccounts, JW_BOT_UID, YHF_BOT_UID } from '@server/seed';
import {
  isYhfBotHidden,
  isYhfIdentifier,
  buildExcludeYhfUserSql
} from '@server/yhfFilter';
import {
  createGroupConversation,
  addMembersToGroup,
  acceptGroupInvite,
  declineGroupInvite,
  removeMemberFromGroup,
  disbandGroup,
  listCampusGroups,
  getGroupMembers,
  listUserConversationsWithDetails,
  GroupPermissionError
} from '@server/dao/messageDao';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = getAuthenticatedUser(req);
  if (!session || !session.uid) {
    return res.status(401).json({ success: false, error: '请登录后使用群聊功能' });
  }

  if (req.method === 'GET') {
    try {
      const db = getDb();
      const conversationId = req.query.conversationId as string | undefined;
      if (conversationId) {
        const myMembership = db
          .prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1')
          .get(conversationId, session.uid) as { role: string } | undefined;
        if (!myMembership) {
          return res.status(403).json({ success: false, error: '仅群成员可查看群成员列表' });
        }
        const members = getGroupMembers(conversationId);
        return res.status(200).json({ success: true, members });
      }

      const yhfHidden = isYhfBotHidden();
      ensureAiBotAccounts(db);
      const campusUsers = db
        .prepare(`
          SELECT uid, account, nickname, avatar_url as avatar, grade, class_name as className
          FROM users
          WHERE is_banned = 0
            AND ${buildExcludeYhfUserSql()}
          ORDER BY CASE
                     WHEN uid = '${JW_BOT_UID}' OR LOWER(account) = 'jw' THEN 0
                     ${yhfHidden ? '' : `WHEN uid = '${YHF_BOT_UID}' OR LOWER(account) = 'yhf' THEN 1`}
                     ELSE 2
                   END ASC,
                   created_at DESC
          LIMIT 100
        `)
        .all() as Array<{
        uid: string;
        account: string;
        nickname: string;
        avatar: string;
        grade: string;
        className: string;
      }>;

      const groups = listCampusGroups(session.uid);

      return res.status(200).json({
        success: true,
        groups,
        campusUsers: campusUsers.filter((u) => u.uid !== session.uid)
      });
    } catch (error: any) {
      console.error('Get groups error:', error);
      return res.status(500).json({ success: false, error: '获取群组信息失败', code: 'INTERNAL_SERVER_ERROR' });
    }
  }

  if (req.method === 'POST') {
    const auth = authenticateActiveUser(req, res);
    if (!auth) return;

    try {
      const { action, name, description, memberUids, conversationId, targetUid } = req.body || {};

      const yhfHidden = isYhfBotHidden();

      if (action === 'create') {
        const groupName = String(name || '').trim().slice(0, 40);
        if (!groupName) {
          return res.status(400).json({ success: false, error: '请输入群组名称' });
        }
        if (
          yhfHidden &&
          Array.isArray(memberUids) &&
          memberUids.some((m) => isYhfIdentifier(String(m)))
        ) {
          return res.status(404).json({ success: false, error: '目标用户不存在' });
        }
        const conversation = createGroupConversation(
          session.uid,
          groupName,
          Array.isArray(memberUids) ? memberUids : [],
          String(description || '').trim().slice(0, 200)
        );
        return res.status(201).json({
          success: true,
          conversation
        });
      }

      if (action === 'join' || action === 'accept_invite') {
        if (!conversationId) {
          return res.status(400).json({ success: false, error: '缺少群组 ID' });
        }
        acceptGroupInvite(conversationId, session.uid);
        const allConvs = listUserConversationsWithDetails(session.uid);
        const conversation = allConvs.find((c) => c.id === conversationId);
        return res.status(200).json({
          success: true,
          conversation
        });
      }

      if (action === 'decline_invite') {
        if (!conversationId) {
          return res.status(400).json({ success: false, error: '缺少群组 ID' });
        }
        declineGroupInvite(conversationId, session.uid);
        return res.status(200).json({
          success: true
        });
      }

      if (action === 'add_members') {
        if (!conversationId || !Array.isArray(memberUids) || memberUids.length === 0) {
          return res.status(400).json({ success: false, error: '请选择要邀请的群成员' });
        }
        if (yhfHidden && memberUids.some((m) => isYhfIdentifier(String(m)))) {
          return res.status(404).json({ success: false, error: '目标用户不存在' });
        }
        const db = getDb();
        const operatorMember = db
          .prepare("SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ? AND role != 'INVITED' LIMIT 1")
          .get(conversationId, session.uid) as { role: string } | undefined;
        if (!operatorMember) {
          return res.status(403).json({ success: false, error: '仅已加入该群的正式成员可邀请新成员' });
        }
        // 邀请他人入群必须经过对方同意，因此设为 INVITED 待同意状态
        const members = addMembersToGroup(conversationId, memberUids, true);
        return res.status(200).json({
          success: true,
          members
        });
      }

      if (action === 'leave' || action === 'remove_member') {
        if (!conversationId) {
          return res.status(400).json({ success: false, error: '缺少群组 ID' });
        }
        const effectiveTargetUid =
          action === 'leave'
            ? undefined
            : typeof targetUid === 'string' && targetUid.trim()
              ? targetUid.trim()
              : undefined;
        if (action === 'remove_member' && !effectiveTargetUid) {
          return res.status(400).json({ success: false, error: '缺少要移除的成员 UID' });
        }
        const isAdmin = isProtectedAdminUser(auth.user);
        const result = removeMemberFromGroup(conversationId, session.uid, effectiveTargetUid, isAdmin);
        return res.status(200).json({
          success: true,
          ...result
        });
      }

      if (action === 'disband') {
        if (!conversationId) {
          return res.status(400).json({ success: false, error: '缺少群组 ID' });
        }
        const isAdmin = isProtectedAdminUser(auth.user);
        const disbanded = disbandGroup(conversationId, session.uid, isAdmin);
        return res.status(200).json({
          success: disbanded
        });
      }

      return res.status(400).json({ success: false, error: '不支持的群组操作类型' });
    } catch (error: any) {
      if (error instanceof GroupPermissionError) {
        return res.status(403).json({ success: false, error: error.message, code: error.code });
      }
      console.error('Group operation error:', error);
      return res.status(500).json({ success: false, error: '群组操作失败', code: 'INTERNAL_SERVER_ERROR' });
    }
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
