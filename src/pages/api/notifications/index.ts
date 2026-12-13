// src/pages/api/notifications/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser } from '@server/auth';
import { getDb } from '@server/db';
import { canViewerSeeTweetChain, getTweetById } from '@server/dao/tweetDao';
import { findUserByUid } from '@server/dao/userDao';
import {
  REPORT_CATEGORY_LABELS,
  isValidReportCategory,
  type ReportCategory
} from '@server/dao/reportDao';
import { extractMentionedHandles } from '@lib/mentions';
import { getUserActivelyViewedConversations } from '@server/typingStore';
import {
  YHF_BOT_UID,
  isYhfBotHidden,
  isYhfIdentifier,
  isYhfUserLike,
  doesTextContainYhfTrace,
  buildExcludeYhfTweetSql,
  buildExcludeYhfUserSql,
  buildExcludeYhfReportSql,
  isReportHiddenForYhf,
  isTweetIdHiddenForYhf
} from '@server/yhfFilter';

export interface NotificationDTO {
  id: string;
  type:
    | 'LIKE'
    | 'REPOST'
    | 'BOOKMARK'
    | 'REPLY'
    | 'MENTION'
    | 'FOLLOW'
    | 'MESSAGE'
    | 'GROUP_INVITE'
    | 'REPORT'
    | 'SUB_ADMIN_AUDIT'
    | 'SYSTEM';
  createdAt: number;
  actor: {
    uid: string;
    account: string;
    nickname: string;
    avatar: string;
    isAnonymous?: boolean;
  };
  isCommentMention?: boolean;
  targetTweetId?: string;
  targetTweetContent?: string;
  replyContent?: string;
  conversationId?: string;
  isUnread?: boolean;
  groupName?: string;
  groupRoomCode?: string;
  href: string;
}

interface SimpleTweetNode {
  id: string;
  parent_id: string | null;
  author_id: string;
  text: string | null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

  const session = getAuthenticatedUser(req, { skipActivityTouch: true, res });
  if (!session || !session.uid) {
    return res.status(401).json({ success: false, error: '未登录或会话已失效', notifications: [], latestCreatedAt: 0 });
  }

  const db = getDb();
  const uid = session.uid;
  const viewerEntity = findUserByUid(uid);
  const items: NotificationDTO[] = [];
  const yhfHidden = isYhfBotHidden();
  const notYhfActorSql = yhfHidden ? `AND ${buildExcludeYhfUserSql('u')}` : '';
  const notYhfTweetTSql = yhfHidden ? `AND ${buildExcludeYhfTweetSql('t')}` : '';
  const notYhfTweetRSql = yhfHidden ? `AND ${buildExcludeYhfTweetSql('r')}` : '';

  const tweetVisibilityCache = new Map<string, boolean>();
  const isTweetChainVisible = (tweetId: string | null | undefined): boolean => {
    if (!tweetId) return false;
    if (tweetVisibilityCache.has(tweetId)) {
      return Boolean(tweetVisibilityCache.get(tweetId));
    }
    const entity = getTweetById(tweetId);
    if (!entity || (yhfHidden && isTweetIdHiddenForYhf(tweetId, db))) {
      tweetVisibilityCache.set(tweetId, false);
      return false;
    }
    const author = findUserByUid(entity.author_id);
    const visible = canViewerSeeTweetChain(entity, author, viewerEntity);
    tweetVisibilityCache.set(tweetId, visible);
    return visible;
  };

  // 辅助工具：向上追溯任意评论/子回复的根主帖 ID 与祖先作者链
  const tweetNodeCache = new Map<string, SimpleTweetNode | null>();
  const getTweetNodeStmt = db.prepare(
    'SELECT id, parent_id, author_id, text FROM tweets WHERE id = ?'
  );

  const getTweetNode = (id: string | null | undefined): SimpleTweetNode | null => {
    if (!id) return null;
    if (tweetNodeCache.has(id)) {
      return tweetNodeCache.get(id) || null;
    }
    try {
      const row = getTweetNodeStmt.get(id) as SimpleTweetNode | undefined;
      const val = row || null;
      tweetNodeCache.set(id, val);
      return val;
    } catch {
      tweetNodeCache.set(id, null);
      return null;
    }
  };

  const resolveRootAndAncestors = (startId: string | null | undefined): {
    rootNode: SimpleTweetNode | null;
    ancestorAuthorIds: Set<string>;
  } => {
    const ancestorAuthorIds = new Set<string>();
    let curr = getTweetNode(startId);
    let rootNode: SimpleTweetNode | null = curr;
    let depth = 0;
    while (curr && depth < 30) {
      rootNode = curr;
      if (curr.author_id) {
        ancestorAuthorIds.add(curr.author_id);
      }
      if (!curr.parent_id) break;
      curr = getTweetNode(curr.parent_id);
      depth++;
    }
    return { rootNode, ancestorAuthorIds };
  };

  try {
    // 0. 群聊邀请待同意提醒 (conversation_members role = 'INVITED')
    try {
      const groupInvites = db.prepare(`
        SELECT cm.conversation_id, cm.joined_at,
               c.group_name, c.group_avatar,
               u.uid AS owner_uid, u.account AS owner_account, u.nickname AS owner_nickname, u.avatar_url AS owner_avatar
        FROM conversation_members cm
        JOIN conversations c ON cm.conversation_id = c.id
        LEFT JOIN users u ON c.group_owner_id = u.uid
        WHERE cm.user_id = ? AND cm.role = 'INVITED' AND c.is_group = 1
          ${yhfHidden ? `AND COALESCE(c.group_owner_id, '') != '${YHF_BOT_UID}'` : ''}
        ORDER BY cm.joined_at DESC
      `).all(uid) as any[];

      for (const row of groupInvites) {
        items.push({
          id: `ginvite_${row.conversation_id}`,
          type: 'GROUP_INVITE',
          createdAt: row.joined_at || Date.now(),
          actor: {
            uid: row.owner_uid || 'group',
            account: row.owner_account || 'group',
            nickname: row.owner_nickname || '群主',
            avatar: row.owner_avatar || row.group_avatar || '/assets/avatars/default.png'
          },
          conversationId: row.conversation_id,
          groupName: row.group_name || '校园加密群聊',
          groupRoomCode: '',
          targetTweetContent: `群聊名称：${row.group_name || '校园加密群聊'}（必须经过您的同意才会加入该群聊）`,
          href: '/messages'
        });
      }
    } catch (e) {
      console.warn('[Notifications API] groupInvites query skipped:', e);
    }

    // 1. 收到点赞、转发或收藏 (interactions -> tweets)
    try {
      const interactions = db.prepare(`
        SELECT i.id, i.type, i.created_at, i.tweet_id,
               t.text AS tweet_content, t.parent_id AS tweet_parent_id,
               u.uid AS actor_uid, u.account AS actor_account, u.nickname AS actor_nickname, u.avatar_url AS actor_avatar
        FROM interactions i
        JOIN tweets t ON i.tweet_id = t.id
        JOIN users u ON i.user_id = u.uid
        WHERE t.author_id = ? AND i.user_id != ? AND i.type IN ('LIKE', 'REPOST', 'BOOKMARK')
          ${notYhfActorSql} ${notYhfTweetTSql}
        ORDER BY i.created_at DESC
        LIMIT 40
      `).all(uid, uid) as any[];

      for (const row of interactions) {
        if (yhfHidden && isTweetIdHiddenForYhf(row.tweet_id, db)) continue;
        if (!isTweetChainVisible(row.tweet_id)) continue;
        const { rootNode } = resolveRootAndAncestors(row.tweet_id);
        const targetRootId = rootNode?.id || row.tweet_id;
        if (yhfHidden && isTweetIdHiddenForYhf(targetRootId, db)) continue;
        if (!isTweetChainVisible(targetRootId)) continue;
        items.push({
          id: `inter_${row.id}`,
          type: row.type === 'REPOST' ? 'REPOST' : row.type === 'BOOKMARK' ? 'BOOKMARK' : 'LIKE',
          createdAt: row.created_at,
          actor: {
            uid: row.actor_uid,
            account: row.actor_account,
            nickname: row.actor_nickname,
            avatar: row.actor_avatar || '/assets/avatars/default.png'
          },
          targetTweetId: targetRootId,
          targetTweetContent: row.tweet_content || rootNode?.text || '图片/视频动态',
          href: `/tweet/${targetRootId}`
        });
      }
    } catch (e) {
      console.warn('[Notifications API] interactions query error:', e);
    }

    // 1.5 收到 @ 提及提醒 (主帖或评论正文中包含 @当前账号 或 @当前UID)
    const mentionedTweetIds = new Set<string>();
    try {
      const viewerAccountLower = (viewerEntity?.account || session.account || '').toLowerCase();
      const viewerUidLower = uid.toLowerCase();

      if (viewerAccountLower || viewerUidLower) {
        const mentionCandidates = db.prepare(`
          SELECT t.id AS tweet_id, t.parent_id, t.author_id, t.text AS tweet_text, t.created_at,
                 t.is_anonymous, t.visibility, t.allowed_uids,
                 u.uid AS actor_uid, u.account AS actor_account, u.nickname AS actor_nickname, u.avatar_url AS actor_avatar
          FROM tweets t
          LEFT JOIN users u ON t.author_id = u.uid
          WHERE t.text LIKE '%@%' AND t.author_id != ?
            ${yhfHidden ? `AND t.author_id != '${YHF_BOT_UID}'` : ''}
            ${notYhfTweetTSql}
          ORDER BY t.created_at DESC
          LIMIT 300
        `).all(uid) as any[];

        let matchedMentions = 0;
        for (const row of mentionCandidates) {
          if (matchedMentions >= 40) break;
          if (yhfHidden && (row.author_id === YHF_BOT_UID || isTweetIdHiddenForYhf(row.tweet_id, db))) {
            continue;
          }
          const handles = extractMentionedHandles(row.tweet_text);
          if (
            handles.length === 0 ||
            (!handles.includes(viewerAccountLower) && !handles.includes(viewerUidLower))
          ) {
            continue;
          }

          const isComment = Boolean(row.parent_id);
          const { rootNode } = isComment
            ? resolveRootAndAncestors(row.parent_id)
            : { rootNode: null };
          const targetRootId = isComment ? (rootNode?.id || row.parent_id) : row.tweet_id;

          // 校验当前帖子、直接父级及根帖完整可见性链，防止非公开或管理端锁定的帖子/评论通过 @ 泄露
          if (!isTweetChainVisible(row.tweet_id)) {
            continue;
          }
          if (isComment && !isTweetChainVisible(targetRootId)) {
            continue;
          }

          matchedMentions++;
          mentionedTweetIds.add(row.tweet_id);

          const isAnon = row.is_anonymous === 1;
          const directParent = isComment ? getTweetNode(row.parent_id) : null;

          items.push({
            id: `mention_${row.tweet_id}`,
            type: 'MENTION',
            isCommentMention: isComment,
            createdAt: row.created_at,
            actor: {
              uid: isAnon ? 'anonymous' : (row.actor_uid || row.author_id),
              account: isAnon ? 'anonymous' : (row.actor_account || row.author_id),
              nickname: isAnon ? '匿名用户' : (row.actor_nickname || '校园同学'),
              avatar: isAnon
                ? '/assets/avatars/anonymous.png'
                : (row.actor_avatar || '/assets/avatars/default.png'),
              isAnonymous: isAnon
            },
            targetTweetId: targetRootId,
            targetTweetContent: isComment
              ? (directParent?.text || rootNode?.text || undefined)
              : undefined,
            replyContent: row.tweet_text,
            href: `/tweet/${targetRootId}`
          });
        }
      }
    } catch (e) {
      console.warn('[Notifications API] mentions query error:', e);
    }

    // 2. 收到评论与多级子回复 (不仅通知直接父评论作者，也同时通知原帖作者及上级评论作者)
    try {
      const recentReplies = db.prepare(`
        SELECT r.id AS reply_id, r.parent_id, r.author_id, r.text AS reply_content, r.created_at, r.is_anonymous,
               u.uid AS actor_uid, u.account AS actor_account, u.nickname AS actor_nickname, u.avatar_url AS actor_avatar
        FROM tweets r
        LEFT JOIN users u ON r.author_id = u.uid
        WHERE r.parent_id IS NOT NULL AND r.author_id != ?
          ${yhfHidden ? `AND r.author_id != '${YHF_BOT_UID}'` : ''}
          ${notYhfTweetRSql}
        ORDER BY r.created_at DESC
        LIMIT 350
      `).all(uid) as any[];

      let matchedReplies = 0;
      for (const row of recentReplies) {
        if (matchedReplies >= 40) break;
        // 若同一条评论已作为更明确的 MENTION 提醒推送，则避免重复展示两条相同内容
        if (mentionedTweetIds.has(row.reply_id)) continue;
        if (yhfHidden && (row.author_id === YHF_BOT_UID || isTweetIdHiddenForYhf(row.reply_id, db))) {
          continue;
        }
        const directParent = getTweetNode(row.parent_id);
        if (!directParent) continue;

        const { rootNode, ancestorAuthorIds } = resolveRootAndAncestors(row.parent_id);
        if (!ancestorAuthorIds.has(uid)) continue;
        const targetRootId = rootNode?.id || directParent.id;
        if (yhfHidden && isTweetIdHiddenForYhf(targetRootId, db)) continue;
        if (!isTweetChainVisible(row.reply_id) || !isTweetChainVisible(targetRootId)) {
          continue;
        }

        matchedReplies++;
        const isAnon = row.is_anonymous === 1;
        items.push({
          id: `reply_${row.reply_id}`,
          type: 'REPLY',
          createdAt: row.created_at,
          actor: {
            uid: isAnon ? 'anonymous' : (row.actor_uid || row.author_id),
            account: isAnon ? 'anonymous' : (row.actor_account || row.author_id),
            nickname: isAnon ? '匿名用户' : (row.actor_nickname || '校园同学'),
            avatar: isAnon
              ? '/assets/avatars/anonymous.png'
              : (row.actor_avatar || '/assets/avatars/default.png'),
            isAnonymous: isAnon
          },
          targetTweetId: targetRootId,
          targetTweetContent: directParent.text || rootNode?.text || '原帖动态',
          replyContent: row.reply_content,
          href: `/tweet/${targetRootId}`
        });
      }
    } catch (e) {
      console.warn('[Notifications API] replies query error:', e);
    }

    // 3. 新增粉丝关注 (follows)
    try {
      const follows = db.prepare(`
        SELECT f.created_at,
               u.uid AS actor_uid, u.account AS actor_account, u.nickname AS actor_nickname, u.avatar_url AS actor_avatar
        FROM follows f
        JOIN users u ON f.follower_id = u.uid
        WHERE f.following_id = ? AND f.follower_id != ?
          ${notYhfActorSql}
        ORDER BY f.created_at DESC
        LIMIT 25
      `).all(uid, uid) as any[];

      for (const row of follows) {
        items.push({
          id: `follow_${row.actor_uid}_${row.created_at}`,
          type: 'FOLLOW',
          createdAt: row.created_at,
          actor: {
            uid: row.actor_uid,
            account: row.actor_account,
            nickname: row.actor_nickname,
            avatar: row.actor_avatar || '/assets/avatars/default.png'
          },
          href: `/user/${row.actor_account}`
        });
      }
    } catch (e) {
      console.warn('[Notifications API] follows query error:', e);
    }

    let userPinEnabled = 0;
    let userChatClearedAt = 0;
    let userCreatedAt = 1700000000000;
    try {
      const uMeta = db
        .prepare(
          'SELECT created_at, COALESCE(e2ee_pin_enabled, 0) AS pin_enabled, COALESCE(e2ee_chat_cleared_at, 0) AS cleared_at FROM users WHERE uid = ? LIMIT 1'
        )
        .get(uid) as { created_at: number; pin_enabled: number; cleared_at: number } | undefined;
      if (uMeta) {
        userPinEnabled = uMeta.pin_enabled || 0;
        userChatClearedAt = uMeta.cleared_at || 0;
        userCreatedAt = uMeta.created_at || 1700000000000;
      }
    } catch {}

    // 4. 收到加密私信提醒 (仅推送真正未读、且当前未在前台聊天窗打开查看的会话消息；已查看消息绝不重复推送)
    try {
      const activeViewedConvs = getUserActivelyViewedConversations(uid);
      const activeConvQuery =
        typeof req.query.activeConvId === 'string' ? req.query.activeConvId.trim() : '';
      if (activeConvQuery) {
        activeViewedConvs.add(activeConvQuery);
      }
      const activePeerQuery =
        typeof req.query.activePeer === 'string' ? req.query.activePeer.trim().toLowerCase() : '';

      const unreadDms = db.prepare(`
        SELECT m.id, m.conversation_id, m.created_at, m.status, c.is_anonymous_chat, c.is_group, c.group_name,
               u.uid AS actor_uid, u.account AS actor_account, u.nickname AS actor_nickname, u.avatar_url AS actor_avatar
        FROM direct_messages m
        JOIN conversations c ON m.conversation_id = c.id
        LEFT JOIN users u ON m.sender_id = u.uid
        WHERE m.recipient_id = ? AND m.sender_id != ? AND m.created_at > ? AND m.status != 'READ'
          ${yhfHidden ? `AND m.sender_id != '${YHF_BOT_UID}' AND (c.is_group = 1 OR (c.user1_id != '${YHF_BOT_UID}' AND c.user2_id != '${YHF_BOT_UID}'))` : ''}
        ORDER BY m.created_at DESC
        LIMIT 80
      `).all(uid, uid, userChatClearedAt) as any[];

      const groupedByConv = new Map<string, { latest: any; count: number }>();
      for (const row of unreadDms) {
        if (!row.conversation_id || activeViewedConvs.has(row.conversation_id)) {
          continue;
        }
        if (
          activePeerQuery &&
          row.is_anonymous_chat !== 1 &&
          (String(row.actor_uid || '').toLowerCase() === activePeerQuery ||
            String(row.actor_account || '').toLowerCase() === activePeerQuery)
        ) {
          continue;
        }
        const existing = groupedByConv.get(row.conversation_id);
        if (existing) {
          existing.count += 1;
        } else {
          groupedByConv.set(row.conversation_id, { latest: row, count: 1 });
        }
      }

      groupedByConv.forEach(({ latest: row, count }) => {
        const isAnon = row.is_anonymous_chat === 1;
        items.push({
          id: `dm_${row.id}`,
          type: 'MESSAGE',
          createdAt: row.created_at,
          conversationId: row.conversation_id,
          isUnread: true,
          actor: {
            uid: isAnon ? 'anonymous' : (row.actor_uid || 'peer'),
            account: isAnon ? 'anonymous' : (row.actor_account || 'peer'),
            nickname: isAnon ? '匿名同学' : (row.actor_nickname || '同学'),
            avatar: isAnon
              ? '/assets/avatars/anonymous.png'
              : (row.actor_avatar || '/assets/avatars/default.png'),
            isAnonymous: isAnon
          },
          targetTweetContent:
            count > 1
              ? `🔒 发来 ${count} 条未读端到端加密私信，点击前往解密查看`
              : '🔒 发来一条未读端到端加密私信，点击前往解密查看',
          href: `/messages/${encodeURIComponent(row.conversation_id)}`
        });
      });
    } catch (e) {
      console.warn('[Notifications API] dms query error:', e);
    }

    // 4.5 举报与 AI 审核实时推送：所有举报一律推送给管理员；同时向举报人/受处置作者反馈结果
    try {
      const currentViewer = findUserByUid(uid);
      const isViewerAdmin = Boolean(
        currentViewer?.is_admin === 1 ||
          String(currentViewer?.account || '').toLowerCase() === 'admin' ||
          uid === '10000001'
      );

      if (isViewerAdmin) {
        const yhfRepWhere = yhfHidden ? `WHERE ${buildExcludeYhfReportSql('r')}` : '';
        const adminReports = db
          .prepare(`
            SELECT r.*,
                   ru.uid AS reporter_uid, ru.account AS reporter_account, ru.nickname AS reporter_nickname, ru.avatar_url AS reporter_avatar,
                   tu.account AS target_account, tu.nickname AS target_nickname
            FROM reports r
            LEFT JOIN users ru ON r.reporter_id = ru.uid
            LEFT JOIN users tu ON r.target_author_id = tu.uid
            ${yhfRepWhere}
            ORDER BY r.updated_at DESC
            LIMIT 40
          `)
          .all() as any[];

        for (const rep of adminReports) {
          if (yhfHidden && isReportHiddenForYhf(rep, db)) continue;
          const catKey: ReportCategory = isValidReportCategory(rep.category)
            ? rep.category
            : 'other';
          const catLabel = REPORT_CATEGORY_LABELS[catKey];
          let statusTag = '⏳ 待人工裁决';
          if (rep.status === 'AI_ACTIONED') {
            let acts: string[] = [];
            try {
              const parsed = JSON.parse(rep.ai_actions || '[]');
              if (Array.isArray(parsed)) {
                acts = parsed.map((a) =>
                  a === 'set_self' ? '仅自己可见' : a === 'mute_author' ? '禁言作者' : a
                );
              }
            } catch {}
            statusTag = `🤖 AI 已自动执行：${acts.join(' + ') || '违规限制'}`;
          } else if (rep.status === 'AI_DISMISSED') {
            statusTag = '✅ AI 初审未见违规（可人工复核）';
          } else if (rep.status === 'HUMAN_ACTIONED') {
            statusTag = `🛡️ 人工已处置：${rep.admin_action || '已处理'}`;
          } else if (rep.status === 'HUMAN_DISMISSED') {
            statusTag = `✔️ 人工已结案：${rep.admin_action || '驳回举报'}`;
          }

          items.push({
            id: `admin_rep_${rep.id}_${rep.updated_at}`,
            type: 'REPORT',
            createdAt: rep.updated_at || rep.created_at,
            actor: {
              uid: rep.reporter_uid || rep.reporter_id,
              account: rep.reporter_account || rep.reporter_id,
              nickname: rep.reporter_nickname || '举报同学',
              avatar: rep.reporter_avatar || '/assets/avatars/default.png'
            },
            targetTweetId: rep.tweet_id || undefined,
            replyContent: `【${catLabel}】${statusTag}${
              rep.ai_reason ? ` · AI意见：${rep.ai_reason}` : ''
            }`,
            targetTweetContent: `被举报作者：${rep.target_nickname || '未知'} (@${
              rep.target_account || rep.target_author_id
            })｜内容摘要：${(rep.tweet_snapshot_text || '（图片动态）').slice(0, 120)}`,
            href: '/admin?tab=reports'
          });
        }

        // 4.6 子管理员一切管控操作实时推送给总管理员
        try {
          const subAdminLogs = db
            .prepare(
              `
              SELECT l.*,
                     ou.avatar_url AS op_live_avatar,
                     ou.nickname AS op_live_nickname
              FROM sub_admin_audit_logs l
              LEFT JOIN users ou ON l.operator_uid = ou.uid
              WHERE l.operator_uid != ?
              ORDER BY l.created_at DESC
              LIMIT 45
            `
            )
            .all(uid) as any[];

          for (const log of subAdminLogs) {
            if (
              yhfHidden &&
              (isYhfIdentifier(log.operator_uid) ||
                isYhfIdentifier(log.target_author_uid) ||
                isYhfIdentifier(log.target_author_account) ||
                (log.target_tweet_id && isTweetIdHiddenForYhf(log.target_tweet_id, db)))
            ) {
              continue;
            }
            const authorSummary = log.target_author_uid
              ? `目标作者：${log.target_author_nickname || '未知'} (@${
                  log.target_author_account || log.target_author_uid
                })${log.is_anonymous_post === 1 ? ' [匿名帖真实身份]' : ''}`
              : '';
            const snippetSummary = log.target_tweet_snippet
              ? `${authorSummary ? '｜' : ''}动态摘要：${String(log.target_tweet_snippet).slice(
                  0,
                  120
                )}`
              : '';

            items.push({
              id: `sub_audit_${log.id}`,
              type: 'SUB_ADMIN_AUDIT',
              createdAt: Number(log.created_at) || Date.now(),
              actor: {
                uid: log.operator_uid,
                account: log.operator_account,
                nickname: `${log.op_live_nickname || log.operator_nickname} (@${log.operator_account})`,
                avatar:
                  log.op_live_avatar || log.operator_avatar || '/assets/avatars/default.png'
              },
              targetTweetId: log.target_tweet_id || undefined,
              replyContent: `🛡️ 子管理员操作推送：${log.action_label}${
                log.detail_text ? ` · ${log.detail_text}` : ''
              }`,
              targetTweetContent:
                authorSummary || snippetSummary
                  ? `${authorSummary}${snippetSummary}`
                  : undefined,
              href: '/admin?tab=sub_audit'
            });
          }
        } catch (subErr) {
          console.warn('[Notifications API] sub_admin_audit_logs query error:', subErr);
        }
      } else {
        // 普通用户：查看自己发起举报的审核进度 + 自身内容若被处置的合规提醒
        const myReports = db
          .prepare(`
            SELECT * FROM reports
            WHERE reporter_id = ? AND ${buildExcludeYhfReportSql('reports')}
            ORDER BY updated_at DESC
            LIMIT 15
          `)
          .all(uid) as any[];

        for (const rep of myReports) {
          if (yhfHidden && isReportHiddenForYhf(rep, db)) continue;
          const catKey: ReportCategory = isValidReportCategory(rep.category)
            ? rep.category
            : 'other';
          const catLabel = REPORT_CATEGORY_LABELS[catKey];
          let feedback = '举报已推送给管理员，正在等待人工复核。';
          if (rep.status === 'AI_ACTIONED') {
            feedback = '感谢反馈！AI 审核已核实违规并对该内容采取限制措施，同时已同步管理员。';
          } else if (rep.status === 'HUMAN_ACTIONED') {
            feedback = `感谢反馈！管理员已完成人工处理（${rep.admin_action || '违规处置'}）。`;
          } else if (rep.status === 'AI_DISMISSED' || rep.status === 'HUMAN_DISMISSED') {
            feedback = '您提交的举报已完成审核，暂未发现明显违规，管理员将持续关注社区生态。';
          }
          items.push({
            id: `my_rep_${rep.id}_${rep.updated_at}`,
            type: 'SYSTEM',
            createdAt: rep.updated_at || rep.created_at,
            actor: {
              uid: '10000001',
              account: 'admin',
              nickname: 'JW 审核中心',
              avatar: '/assets/avatars/jw-ai.svg'
            },
            targetTweetId: rep.tweet_id || undefined,
            replyContent: `举报反馈【${catLabel}】：${feedback}`,
            targetTweetContent: (rep.tweet_snapshot_text || '（图片动态）').slice(0, 100),
            href: `/tweet/${rep.root_tweet_id || rep.tweet_id}`
          });
        }

        const actionedAgainstMe = db
          .prepare(`
            SELECT * FROM reports
            WHERE target_author_id = ? AND status IN ('AI_ACTIONED', 'HUMAN_ACTIONED') AND ${buildExcludeYhfReportSql('reports')}
            ORDER BY updated_at DESC
            LIMIT 10
          `)
          .all(uid) as any[];

        for (const rep of actionedAgainstMe) {
          if (yhfHidden && isReportHiddenForYhf(rep, db)) continue;
          const catKey: ReportCategory = isValidReportCategory(rep.category)
            ? rep.category
            : 'other';
          const catLabel = REPORT_CATEGORY_LABELS[catKey];
          let measureText = rep.admin_action || '';
          if (!measureText && rep.status === 'AI_ACTIONED') {
            try {
              const acts = JSON.parse(rep.ai_actions || '[]');
              const labels: string[] = [];
              if (Array.isArray(acts) && acts.includes('set_self')) labels.push('设为仅自己可见');
              if (Array.isArray(acts) && acts.includes('mute_author')) labels.push('账号禁言');
              measureText = labels.join(' + ');
            } catch {}
          }
          items.push({
            id: `mod_notice_${rep.id}_${rep.updated_at}`,
            type: 'SYSTEM',
            createdAt: rep.updated_at || rep.created_at,
            actor: {
              uid: '10000001',
              account: 'admin',
              nickname: 'JW 社区治理',
              avatar: '/assets/avatars/jw-ai.svg'
            },
            targetTweetId: rep.tweet_id || undefined,
            replyContent: `社区违规提醒：您的内容因涉及「${catLabel}」已被执行「${
              measureText || '仅自己可见'
            }」。如有异议可联系管理员申诉。`,
            targetTweetContent: (rep.tweet_snapshot_text || '（图片动态）').slice(0, 100),
            href: `/tweet/${rep.root_tweet_id || rep.tweet_id}`
          });
        }
      }
    } catch (e) {
      console.warn('[Notifications API] reports query error:', e);
    }

    // 4.5 自动续火花登录过期提醒（仅在登录态失效后展示，避免错过每天续火花）
    try {
      const streakRow = db
        .prepare(
          `SELECT session_status, expired_notified_at, last_error
           FROM douyin_streak_bindings
           WHERE uid = ? AND status = 'active' AND session_status = 'expired' AND expired_notified_at IS NOT NULL
           LIMIT 1`
        )
        .get(uid) as
        | { session_status?: string; expired_notified_at?: number | null; last_error?: string }
        | undefined;
      if (streakRow && streakRow.expired_notified_at) {
        items.push({
          id: `streak_expired_${uid}_${streakRow.expired_notified_at}`,
          type: 'SYSTEM',
          createdAt: Number(streakRow.expired_notified_at),
          actor: {
            uid: '10000001',
            account: 'admin',
            nickname: 'JW 自动续火花',
            avatar: '/assets/avatars/jw-ai.svg'
          },
          replyContent:
            '🔥 您的抖音自动续火花登录态已失效，定时任务已暂停。请点击前往「自动续火花」重新扫码，避免火花中断。',
          targetTweetContent: streakRow.last_error
            ? String(streakRow.last_error).slice(0, 120)
            : '抖音网页版 Cookie 会定期失效，重新扫码后即可自动恢复续火花。',
          href: '/streak'
        });
      }
    } catch {
      // 忽略尚未迁移或表不存在场景
    }

    const visibleItems = yhfHidden
      ? items.filter(
          (item) =>
            !isYhfUserLike(item.actor) &&
            !doesTextContainYhfTrace(item.replyContent) &&
            !doesTextContainYhfTrace(item.targetTweetContent) &&
            !(item.targetTweetId && isTweetIdHiddenForYhf(item.targetTweetId, db))
        )
      : items;

    // 计算真实用户互动通知的最新时间戳（不含保底系统提示，供未读角标比对）
    const latestCreatedAt = visibleItems.reduce(
      (maxTs, item) => (item.createdAt > maxTs ? item.createdAt : maxTs),
      0
    );

    // 5. 系统安全通知保底
    try {
      visibleItems.push({
        id: `sys_pin_${uid}`,
        type: 'SYSTEM',
        createdAt: userCreatedAt,
        actor: {
          uid: '10000001',
          account: 'admin',
          nickname: 'JW 安全中心',
          avatar: '/assets/twitter-avatar.jpg'
        },
        targetTweetContent: userPinEnabled === 1
          ? '您的端到端加密通信 PIN 码已激活，所有私信均受 ECDH P-256 与 AES-256-GCM 零知识保护。'
          : '欢迎来到 JW！私信默认采用 ECDH P-256 与 AES-256-GCM 端到端加密保护，您也可前往「设置」手动开启 6 位 PIN 码锁。',
        href: '/settings?tab=pin'
      });
    } catch {
      // 忽略系统通知查询异常
    }

    visibleItems.sort((a, b) => b.createdAt - a.createdAt);

    return res.status(200).json({
      success: true,
      latestCreatedAt,
      notifications: visibleItems.slice(0, 60)
    });
  } catch (err: any) {
    console.error('[Notifications API] error:', err);
    return res.status(200).json({ success: true, latestCreatedAt: 0, notifications: [] });
  }
}

