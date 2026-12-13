// src/pages/api/posts/[id]/replies.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthenticatedUser } from '@server/auth';
import { findUserByUid, findUsersMapByUids } from '@server/dao/userDao';
import {
  getTweetById,
  canViewerSeeTweet,
  canViewerSeeTweetChain,
  listReplies,
  listSubRepliesForComments,
  maskTweetToDTO
} from '@server/dao/tweetDao';
import { getBatchInteractions } from '@server/dao/interactionDao';
import { isTweetHiddenForYhf } from '@server/yhfFilter';
import type { SanitizedTweetDTO, TweetEntity } from '@server/types/db';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const { id } = req.query;
  const tweetId = Array.isArray(id) ? id[0] : id;

  if (!tweetId) {
    return res.status(400).json({ success: false, error: '缺少帖子 ID' });
  }

  const session = getAuthenticatedUser(req);
  const parentTweet = getTweetById(tweetId);
  if (!parentTweet || isTweetHiddenForYhf(parentTweet)) {
    return res.status(404).json({ success: false, error: '帖子不存在或已被删除' });
  }

  const parentAuthor = findUserByUid(parentTweet.author_id);
  const viewer = session?.uid ? findUserByUid(session.uid) : null;
  if (!canViewerSeeTweetChain(parentTweet, parentAuthor, viewer)) {
    return res.status(403).json({ success: false, error: '无权查看该帖子的评论列表' });
  }

  const cursor = req.query.cursor ? parseInt(req.query.cursor as string) : undefined;
  const limit = Math.min(parseInt(req.query.limit as string) || 50, 100);

  const rawReplies = listReplies(tweetId, cursor, limit);
  const rawSubReplies = listSubRepliesForComments(rawReplies.map((r) => r.id));

  const allTweetIds = [
    ...rawReplies.map((r) => r.id),
    ...rawSubReplies.map((s) => s.id)
  ];
  const interactionMap = getBatchInteractions(session?.uid || '', allTweetIds);

  // 一次性批量查询全部评论及楼中楼回复作者，消除 N+1 数据库查询
  const allAuthorUids = Array.from(
    new Set([
      parentTweet.author_id,
      ...rawReplies.map((r) => r.author_id),
      ...rawSubReplies.map((s) => s.author_id)
    ])
  );
  const authorMap = findUsersMapByUids(allAuthorUids);
  if (parentAuthor) {
    authorMap.set(parentTweet.author_id, parentAuthor);
  }

  // 在内存中构建节点索引与父贴/父评论映射表，零额外 SQL 查询完成回复目标脱敏与中间隐藏节点阻断
  const nodeMap = new Map<string, TweetEntity>();
  const parentAuthorMap = new Map<
    string,
    { is_anonymous?: number; account?: string; nickname?: string }
  >();
  for (const t of [parentTweet, ...rawReplies, ...rawSubReplies]) {
    nodeMap.set(t.id, t);
    const a = authorMap.get(t.author_id);
    parentAuthorMap.set(t.id, {
      is_anonymous: t.is_anonymous,
      account: a?.account,
      nickname: a?.nickname
    });
  }

  const visibilityMemo = new Map<string, boolean>([[parentTweet.id, true]]);
  const isReplyTreeNodeVisible = (node: TweetEntity): boolean => {
    if (visibilityMemo.has(node.id)) {
      return Boolean(visibilityMemo.get(node.id));
    }
    const chain: TweetEntity[] = [];
    const visited = new Set<string>();
    let curr: TweetEntity | undefined = node;
    let hops = 0;
    let ok = true;
    while (curr && hops < 50) {
      if (curr.id === parentTweet.id) break;
      if (visibilityMemo.has(curr.id)) {
        ok = Boolean(visibilityMemo.get(curr.id));
        break;
      }
      if (visited.has(curr.id)) {
        ok = false;
        break;
      }
      visited.add(curr.id);
      chain.push(curr);
      const currAuthor = authorMap.get(curr.author_id) || findUserByUid(curr.author_id) || null;
      if (!canViewerSeeTweet(curr, currAuthor, viewer)) {
        ok = false;
        break;
      }
      const nextParentId: string | null = curr.parent_id;
      if (!nextParentId) {
        ok = curr.id === parentTweet.id;
        break;
      }
      if (nextParentId === parentTweet.id) break;
      curr = nodeMap.get(nextParentId) || getTweetById(nextParentId) || undefined;
      if (!curr) {
        ok = false;
        break;
      }
      hops++;
    }
    if (!ok) {
      visibilityMemo.set(node.id, false);
      return false;
    }
    for (const item of chain) {
      visibilityMemo.set(item.id, true);
    }
    return true;
  };

  // 按一级评论 ID 归组所有二次/多次回复（过滤仅自己可见等受限评论及其全部后代）
  const subRepliesMap = new Map<string, SanitizedTweetDTO[]>();
  for (const sub of rawSubReplies) {
    const subAuthor = authorMap.get(sub.author_id) || null;
    if (!isReplyTreeNodeVisible(sub)) {
      continue;
    }
    const subInteractions = interactionMap.get(sub.id) || {
      liked: false,
      reposted: false,
      bookmarked: false
    };
    const formattedSub = maskTweetToDTO(
      sub,
      subAuthor,
      subInteractions,
      'zh',
      undefined,
      session?.uid,
      parentAuthorMap
    );
    const list = subRepliesMap.get(sub.root_comment_id) || [];
    list.push(formattedSub);
    subRepliesMap.set(sub.root_comment_id, list);
  }

  const visibleRawReplies = rawReplies.filter((reply) => isReplyTreeNodeVisible(reply));

  const replies = visibleRawReplies.map((reply) => {
    const author = authorMap.get(reply.author_id) || null;
    const interactions = interactionMap.get(reply.id) || {
      liked: false,
      reposted: false,
      bookmarked: false
    };
    const formatted = maskTweetToDTO(
      reply,
      author,
      interactions,
      'zh',
      undefined,
      session?.uid,
      parentAuthorMap
    );
    formatted.subReplies = subRepliesMap.get(reply.id) || [];
    return formatted;
  });

  return res.status(200).json(replies);
}
