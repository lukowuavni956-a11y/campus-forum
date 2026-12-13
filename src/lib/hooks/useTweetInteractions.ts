// src/lib/hooks/useTweetInteractions.ts
import { useState, useCallback, useRef, useEffect } from 'react';
import toast from 'react-hot-toast';
import { getCanonicalShareOrigin } from '@components/modal/ip-domain-redirect-modal';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';

export interface InteractionCounts {
  likes: number;
  reposts: number;
  replies: number;
  views: number;
  bookmarks: number;
}

export interface InteractionStates {
  liked: boolean;
  reposted: boolean;
  bookmarked: boolean;
}

export function useTweetInteractions(
  tweetId: string,
  initialCounts: InteractionCounts,
  initialStates: InteractionStates,
  onRequireAuth?: () => void
) {
  const { user } = useAuth();
  const { t } = useI18n();

  const [counts, setCounts] = useState<InteractionCounts>(initialCounts);
  const [states, setStates] = useState<InteractionStates>(initialStates);
  const [justLiked, setJustLiked] = useState(false);
  const isPendingRef = useRef({ like: false, repost: false, bookmark: false });

  // 监听针对当前帖子的评论发布、删除或管理员手动修改数据，实时同步各项互动指标
  useEffect(() => {
    const handlePostCreated = (e: any) => {
      const parentId = e.detail?.parentId || e.detail?.post?.parent?.id;
      if (parentId && parentId === tweetId) {
        setCounts((c) => ({ ...c, replies: c.replies + 1 }));
      }
    };
    const handlePostDeleted = (e: any) => {
      const parentId = e.detail?.parentId;
      if (parentId && parentId === tweetId) {
        setCounts((c) => ({ ...c, replies: Math.max(0, c.replies - 1) }));
      }
    };
    const handleStatsUpdated = (e: any) => {
      if (e.detail?.tweetId === tweetId && e.detail?.stats) {
        const s = e.detail.stats;
        setCounts((c) => ({
          likes: s.likes !== undefined ? Number(s.likes) : c.likes,
          views: s.views !== undefined ? Number(s.views) : c.views,
          bookmarks: s.bookmarks !== undefined ? Number(s.bookmarks) : c.bookmarks,
          reposts: s.reposts !== undefined ? Number(s.reposts) : c.reposts,
          replies: s.replies !== undefined ? Number(s.replies) : c.replies
        }));
      }
    };
    window.addEventListener('x-campus:post-created', handlePostCreated);
    window.addEventListener('x-campus:post-deleted', handlePostDeleted);
    window.addEventListener('x-campus:post-stats-updated', handleStatsUpdated);
    return () => {
      window.removeEventListener('x-campus:post-created', handlePostCreated);
      window.removeEventListener('x-campus:post-deleted', handlePostDeleted);
      window.removeEventListener('x-campus:post-stats-updated', handleStatsUpdated);
    };
  }, [tweetId]);

  // 1. 点赞乐观更新与微动效
  const handleLike = useCallback(async () => {
    if (!user) {
      onRequireAuth?.();
      return;
    }
    if (isPendingRef.current.like) return;
    isPendingRef.current.like = true;

    const prevLiked = states.liked;
    const nextLiked = !prevLiked;

    // 即时乐观变更
    setStates((s) => ({ ...s, liked: nextLiked }));
    setCounts((c) => ({ ...c, likes: Math.max(0, c.likes + (nextLiked ? 1 : -1)) }));
    if (nextLiked) {
      setJustLiked(true);
      setTimeout(() => setJustLiked(false), 600);
    }

    try {
      const res = await fetch(`/api/posts/${tweetId}/actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: nextLiked ? 'like' : 'unlike' })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Like failed');
      }
      if (data.counts) setCounts(data.counts);
      if (data.userInteractions) {
        setStates((s) => ({ ...s, liked: data.userInteractions.liked }));
      }
      window.dispatchEvent(
        new CustomEvent('x-campus:interaction-changed', {
          detail: {
            tweetId,
            type: 'LIKE',
            active: data.userInteractions ? data.userInteractions.liked : nextLiked
          }
        })
      );
    } catch (err: any) {
      // 网络或权限异常，自动安全回滚
      setStates((s) => ({ ...s, liked: prevLiked }));
      setCounts((c) => ({ ...c, likes: Math.max(0, c.likes + (prevLiked ? 1 : -1)) }));
      toast.error(err.message || t('tweet.error_action_failed'));
    } finally {
      isPendingRef.current.like = false;
    }
  }, [user, states.liked, tweetId, onRequireAuth, t]);

  // 2. 转发乐观更新与旋转动效
  const handleRepost = useCallback(async () => {
    if (!user) {
      onRequireAuth?.();
      return;
    }
    if (isPendingRef.current.repost) return;
    isPendingRef.current.repost = true;

    const prevReposted = states.reposted;
    const nextReposted = !prevReposted;

    setStates((s) => ({ ...s, reposted: nextReposted }));
    setCounts((c) => ({ ...c, reposts: Math.max(0, c.reposts + (nextReposted ? 1 : -1)) }));

    try {
      const res = await fetch(`/api/posts/${tweetId}/actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: nextReposted ? 'repost' : 'unrepost' })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Repost failed');
      if (data.counts) setCounts(data.counts);
      if (data.userInteractions) {
        setStates((s) => ({ ...s, reposted: data.userInteractions.reposted }));
      }
    } catch (err: any) {
      setStates((s) => ({ ...s, reposted: prevReposted }));
      setCounts((c) => ({ ...c, reposts: Math.max(0, c.reposts + (prevReposted ? 1 : -1)) }));
      toast.error(err.message || t('tweet.error_action_failed'));
    } finally {
      isPendingRef.current.repost = false;
    }
  }, [user, states.reposted, tweetId, onRequireAuth, t]);

  // 3. 独立收藏书签乐观更新
  const handleBookmark = useCallback(async () => {
    if (!user) {
      onRequireAuth?.();
      return;
    }
    if (isPendingRef.current.bookmark) return;
    isPendingRef.current.bookmark = true;

    const prevBookmarked = states.bookmarked;
    const nextBookmarked = !prevBookmarked;

    setStates((s) => ({ ...s, bookmarked: nextBookmarked }));
    setCounts((c) => ({ ...c, bookmarks: Math.max(0, c.bookmarks + (nextBookmarked ? 1 : -1)) }));

    toast.success(
      nextBookmarked ? t('tweet.bookmark_added') : t('tweet.bookmark_removed')
    );

    try {
      const res = await fetch(`/api/posts/${tweetId}/actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: nextBookmarked ? 'bookmark' : 'unbookmark' })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Bookmark failed');
      if (data.counts) setCounts(data.counts);
      if (data.userInteractions) {
        setStates((s) => ({ ...s, bookmarked: data.userInteractions.bookmarked }));
      }
      window.dispatchEvent(
        new CustomEvent('x-campus:interaction-changed', {
          detail: {
            tweetId,
            type: 'BOOKMARK',
            active: data.userInteractions ? data.userInteractions.bookmarked : nextBookmarked
          }
        })
      );
    } catch (err: any) {
      setStates((s) => ({ ...s, bookmarked: prevBookmarked }));
      setCounts((c) => ({ ...c, bookmarks: Math.max(0, c.bookmarks + (prevBookmarked ? 1 : -1)) }));
      toast.error(err.message || t('tweet.error_action_failed'));
    } finally {
      isPendingRef.current.bookmark = false;
    }
  }, [user, states.bookmarked, tweetId, onRequireAuth, t]);

  // 4. 分享链接至剪贴板
  const handleShare = useCallback(async () => {
    try {
      const origin = getCanonicalShareOrigin();
      const url = `${origin}/tweet/${tweetId}`;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = url;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      toast.success(t('tweet.copied'));
    } catch {
      toast.error('Copy failed');
    }
  }, [tweetId, t]);

  return {
    counts,
    states,
    justLiked,
    handleLike,
    handleRepost,
    handleBookmark,
    handleShare
  };
}
