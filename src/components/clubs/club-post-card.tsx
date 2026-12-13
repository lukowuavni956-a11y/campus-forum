// src/components/clubs/club-post-card.tsx
import { useState, useId } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { clubsApiFetch } from '@lib/clubs/client';
import { formatClubCount, formatClubRelativeTime } from '@lib/clubs/i18n';
import {
  ClubSquircleAvatar,
  ClubCustomBadge,
  ClubMemberMicroBadge
} from './club-identity';
import { AlbumLightbox } from './album-lightbox';
import { ResponsiveSheet } from './responsive-sheet';
import {
  ClubIconHeart,
  ClubIconComment,
  ClubIconPin,
  ClubIconTrash,
  ClubIconLock,
  ClubIconSpinner
} from './icons';
import type { ClubPostDTO, ClubCommentDTO } from '@lib/clubs/types';
import type { FormEvent } from 'react';

interface ClubPostCardProps {
  post: ClubPostDTO;
  isZh: boolean;
  isLoggedIn: boolean;
  canFeature?: boolean;
  showClubContext?: boolean;
  onRequireAuth: () => void;
  onPostUpdated?: (updated: ClubPostDTO) => void;
  onPostDeleted?: (postId: number) => void;
}

export function ClubPostCard({
  post,
  isZh,
  isLoggedIn,
  canFeature = false,
  showClubContext = false,
  onRequireAuth,
  onPostUpdated,
  onPostDeleted
}: ClubPostCardProps): JSX.Element {
  const commentInputId = useId();
  const [liked, setLiked] = useState(post.viewerLiked);
  const [likeCount, setLikeCount] = useState(post.likeCount);
  const [commentCount, setCommentCount] = useState(post.commentCount);
  const [likeBusy, setLikeBusy] = useState(false);

  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [comments, setComments] = useState<ClubCommentDTO[]>([]);
  const [commentDraft, setCommentDraft] = useState('');
  const [commentSubmitting, setCommentSubmitting] = useState(false);

  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState(0);
  const [actionBusy, setActionBusy] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const handleToggleLike = async (): Promise<void> => {
    if (!isLoggedIn) {
      onRequireAuth();
      return;
    }
    if (likeBusy) return;
    const prevLiked = liked;
    const prevCount = likeCount;
    setLiked(!prevLiked);
    setLikeCount(Math.max(0, prevCount + (prevLiked ? -1 : 1)));
    setLikeBusy(true);

    try {
      const res = await clubsApiFetch<{ success: true; liked: boolean; likeCount: number }>(
        `/api/clubs/posts/${post.id}/like`,
        { method: 'POST' }
      );
      setLiked(res.liked);
      setLikeCount(res.likeCount);
    } catch (err: any) {
      setLiked(prevLiked);
      setLikeCount(prevCount);
      toast.error(err?.message || (isZh ? '点赞失败' : 'Failed to like'));
    } finally {
      setLikeBusy(false);
    }
  };

  const handleToggleComments = async (): Promise<void> => {
    const next = !commentsOpen;
    setCommentsOpen(next);
    if (next && comments.length === 0) {
      setCommentsLoading(true);
      try {
        const res = await clubsApiFetch<{ success: true; comments: ClubCommentDTO[] }>(
          `/api/clubs/posts/${post.id}/comments`
        );
        setComments(res.comments || []);
      } catch (err: any) {
        toast.error(err?.message || (isZh ? '获取评论失败' : 'Failed to load comments'));
      } finally {
        setCommentsLoading(false);
      }
    }
  };

  const handleSubmitComment = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!isLoggedIn) {
      onRequireAuth();
      return;
    }
    const trimmed = commentDraft.trim();
    if (!trimmed || commentSubmitting) return;

    setCommentSubmitting(true);
    try {
      const res = await clubsApiFetch<{ success: true; comment: ClubCommentDTO }>(
        `/api/clubs/posts/${post.id}/comments`,
        {
          method: 'POST',
          body: { content: trimmed }
        }
      );
      setComments((prev) => [...prev, res.comment]);
      setCommentCount((c) => c + 1);
      setCommentDraft('');
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '评论发布失败' : 'Failed to post comment'));
    } finally {
      setCommentSubmitting(false);
    }
  };

  const handleToggleFeature = async (): Promise<void> => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      const res = await clubsApiFetch<{ success: true; post: ClubPostDTO }>(
        `/api/clubs/posts/${post.id}/feature`,
        { method: 'POST' }
      );
      onPostUpdated?.(res.post);
      toast.success(
        res.post.isFeatured
          ? isZh
            ? '已设为精选推荐动态'
            : 'Pinned as featured'
          : isZh
          ? '已取消精选推荐'
          : 'Unpinned from featured'
      );
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '操作失败' : 'Action failed'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      await clubsApiFetch(`/api/clubs/posts/${post.id}`, { method: 'DELETE' });
      setConfirmDeleteOpen(false);
      onPostDeleted?.(post.id);
      toast.success(isZh ? '动态已删除' : 'Post deleted');
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '删除失败' : 'Delete failed'));
      setActionBusy(false);
    }
  };

  const mediaCount = post.mediaUrls.length;

  return (
    <article className='border-b border-zinc-200/80 px-4 py-4 transition-colors hover:bg-zinc-50/40 dark:border-zinc-800/90 dark:hover:bg-white/[0.015]'>
      {/* 顶部语境提示条：置顶或所属社团 */}
      {(post.isFeatured || post.visibility === 'MEMBERS_ONLY' || (showClubContext && !post.postAsClub)) && (
        <div className='mb-2 flex flex-wrap items-center gap-2 pl-[52px] text-[11px] font-medium text-zinc-500 dark:text-zinc-400'>
          {post.isFeatured && (
            <span className='inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-300'>
              <ClubIconPin className='h-3.5 w-3.5' />
              <span>{isZh ? '精选动态' : 'Featured'}</span>
            </span>
          )}
          {post.visibility === 'MEMBERS_ONLY' && (
            <span className='inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'>
              <ClubIconLock className='h-3 w-3' />
              <span>{isZh ? '社员专属可见' : 'Members Only'}</span>
            </span>
          )}
          {showClubContext && !post.postAsClub && (
            <Link href={`/clubs/${post.club.slug}`}>
              <a className='inline-flex items-center gap-1 transition hover:text-zinc-900 dark:hover:text-zinc-100'>
                <span>{isZh ? '发布于' : 'in'}</span>
                <span className='font-semibold text-zinc-700 dark:text-zinc-300'>
                  {post.club.name}
                </span>
              </a>
            </Link>
          )}
        </div>
      )}

      <div className='flex items-start gap-3'>
        {post.postAsClub ? (
          <Link href={`/clubs/${post.club.slug}`}>
            <a className='shrink-0'>
              <ClubSquircleAvatar
                name={post.club.name}
                src={post.club.avatarUrl}
                size={40}
              />
            </a>
          </Link>
        ) : (
          <Link href={`/user/${post.author.uid}`}>
            <a className='shrink-0'>
              <img
                src={post.author.avatarUrl}
                alt={post.author.nickname}
                width={40}
                height={40}
                loading='lazy'
                className='h-10 w-10 rounded-full object-cover ring-1 ring-black/[0.06] dark:ring-white/[0.1]'
              />
            </a>
          </Link>
        )}

        <div className='min-w-0 flex-1'>
          {/* 作者身份行 */}
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <div className='flex min-w-0 flex-wrap items-center gap-1.5'>
              {post.postAsClub ? (
                <>
                  <Link href={`/clubs/${post.club.slug}`}>
                    <a className='truncate text-[14px] font-semibold text-zinc-900 hover:underline dark:text-zinc-100'>
                      {post.club.name}
                    </a>
                  </Link>
                  <ClubCustomBadge
                    customBadgeUrl={post.club.customBadgeUrl}
                    badgeColor={post.club.badgeColor}
                    clubName={post.club.name}
                    size={15}
                  />
                  <span className='rounded-full border border-zinc-200/90 bg-zinc-100/80 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'>
                    {isZh ? '官方播报' : 'Official'}
                  </span>
                </>
              ) : (
                <>
                  <Link href={`/user/${post.author.uid}`}>
                    <a className='truncate text-[14px] font-semibold text-zinc-900 hover:underline dark:text-zinc-100'>
                      {post.author.nickname}
                    </a>
                  </Link>
                  <span className='truncate text-[12px] text-zinc-500 dark:text-zinc-400'>
                    @{post.author.account}
                  </span>
                  <ClubMemberMicroBadge
                    affiliation={post.authorAffiliation}
                    isZh={isZh}
                  />
                </>
              )}
              <span className='text-[12px] text-zinc-400 dark:text-zinc-500'>
                · {formatClubRelativeTime(post.createdAt, isZh)}
              </span>
            </div>

            {post.canManage && (
              <div className='flex items-center gap-1'>
                {canFeature && post.visibility === 'PUBLIC' && (
                  <button
                    type='button'
                    disabled={actionBusy}
                    onClick={handleToggleFeature}
                    title={isZh ? '切换精选推荐' : 'Toggle Featured'}
                    className={cn(
                      'inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition',
                      post.isFeatured
                        ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                        : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'
                    )}
                  >
                    <ClubIconPin className='h-3.5 w-3.5' />
                    <span>{post.isFeatured ? (isZh ? '已精选' : 'Pinned') : isZh ? '精选' : 'Pin'}</span>
                  </button>
                )}
                <button
                  type='button'
                  disabled={actionBusy}
                  onClick={() => setConfirmDeleteOpen(true)}
                  aria-label={isZh ? '删除该动态' : 'Delete post'}
                  className='inline-flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 transition hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400'
                >
                  <ClubIconTrash className='h-3.5 w-3.5' />
                </button>
              </div>
            )}
          </div>

          {/* 正文 */}
          {post.content && (
            <p className='mt-1.5 whitespace-pre-wrap break-words text-[14px] leading-[1.6] text-zinc-800 dark:text-zinc-200'>
              {post.content}
            </p>
          )}

          {/* 配图矩阵 */}
          {mediaCount > 0 && (
            <div
              className={cn(
                'mt-3 grid gap-1.5 overflow-hidden rounded-2xl border border-zinc-200/80 dark:border-zinc-800/90',
                mediaCount === 1 ? 'grid-cols-1 max-w-lg' : 'grid-cols-2'
              )}
            >
              {post.mediaUrls.slice(0, 4).map((url, idx) => (
                <button
                  key={`${url}-${idx}`}
                  type='button'
                  onClick={() => {
                    setLightboxIdx(idx);
                    setLightboxOpen(true);
                  }}
                  className={cn(
                    'group relative block overflow-hidden bg-zinc-100 dark:bg-zinc-900',
                    mediaCount === 1 ? 'aspect-[16/10]' : 'aspect-[4/3]'
                  )}
                >
                  <img
                    src={url}
                    alt={`${post.club.name} ${idx + 1}`}
                    width={640}
                    height={480}
                    loading='lazy'
                    className='h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]'
                  />
                  {idx === 3 && mediaCount > 4 && (
                    <span className='tabular-nums absolute inset-0 flex items-center justify-center bg-black/55 text-[18px] font-semibold text-white'>
                      +{mediaCount - 4}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          {/* 底部轻量交互条 */}
          <div className='mt-3 flex items-center gap-6 text-[12px] text-zinc-500 dark:text-zinc-400'>
            <button
              type='button'
              onClick={handleToggleLike}
              aria-pressed={liked}
              aria-label={
                isZh
                  ? `${liked ? '取消点赞' : '点赞'}（${likeCount}）`
                  : `${liked ? 'Unlike' : 'Like'} (${likeCount})`
              }
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:focus-visible:ring-zinc-200',
                liked
                  ? 'font-medium text-rose-600 dark:text-rose-400'
                  : 'hover:text-zinc-900 dark:hover:text-zinc-100'
              )}
            >
              <ClubIconHeart className='h-4 w-4' filled={liked} />
              <span className='tabular-nums'>{formatClubCount(likeCount, isZh)}</span>
            </button>

            <button
              type='button'
              onClick={handleToggleComments}
              aria-expanded={commentsOpen}
              aria-label={
                isZh ? `评论（${commentCount}）` : `Comments (${commentCount})`
              }
              className='inline-flex items-center gap-1.5 rounded-full py-1 transition-colors hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:hover:text-zinc-100 dark:focus-visible:ring-zinc-200'
            >
              <ClubIconComment className='h-4 w-4' />
              <span className='tabular-nums'>{formatClubCount(commentCount, isZh)}</span>
            </button>
          </div>

          {/* 展开式内联评论区 */}
          {commentsOpen && (
            <div className='mt-3 rounded-2xl border border-zinc-200/80 bg-zinc-50/70 p-3.5 dark:border-zinc-800/90 dark:bg-zinc-900/50'>
              {commentsLoading ? (
                <div className='space-y-2 py-1' aria-hidden='true'>
                  <div className='skeleton-shimmer h-8 w-full rounded-lg' />
                  <div className='skeleton-shimmer h-8 w-4/5 rounded-lg' />
                </div>
              ) : comments.length === 0 ? (
                <p className='py-1 text-[12px] text-zinc-500 dark:text-zinc-400'>
                  {isZh ? '暂无评论，写下第一条交流观点吧。' : 'No comments yet. Start the discussion.'}
                </p>
              ) : (
                <div className='space-y-2.5'>
                  {comments.map((c) => (
                    <div key={c.id} className='flex items-start gap-2.5 text-[13px]'>
                      <Link href={`/user/${c.author.uid}`}>
                        <a className='shrink-0 pt-0.5'>
                          <img
                            src={c.author.avatarUrl}
                            alt={c.author.nickname}
                            width={26}
                            height={26}
                            className='h-6 w-6 rounded-full object-cover'
                          />
                        </a>
                      </Link>
                      <div className='min-w-0 flex-1'>
                        <div className='flex flex-wrap items-center gap-1.5'>
                          <span className='font-semibold text-zinc-900 dark:text-zinc-100'>
                            {c.author.nickname}
                          </span>
                          <ClubMemberMicroBadge
                            affiliation={c.authorAffiliation}
                            isZh={isZh}
                          />
                          <span className='text-[11px] text-zinc-400'>
                            {formatClubRelativeTime(c.createdAt, isZh)}
                          </span>
                        </div>
                        <p className='mt-0.5 whitespace-pre-wrap break-words text-zinc-700 dark:text-zinc-300'>
                          {c.content}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={handleSubmitComment} className='mt-3 flex items-center gap-2'>
                <label htmlFor={commentInputId} className='sr-only'>
                  {isZh ? '撰写评论' : 'Write a comment'}
                </label>
                <input
                  id={commentInputId}
                  type='text'
                  value={commentDraft}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  maxLength={500}
                  placeholder={isZh ? '添加理性交流评论…' : 'Write a comment…'}
                  className='min-w-0 flex-1 rounded-full border border-zinc-200 bg-white px-3.5 py-1.5 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-[#09090B] dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[13px]'
                />
                <button
                  type='submit'
                  disabled={commentSubmitting || !commentDraft.trim()}
                  className='inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
                >
                  {commentSubmitting && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                  <span>{isZh ? '发送' : 'Reply'}</span>
                </button>
              </form>
            </div>
          )}
        </div>
      </div>

      <AlbumLightbox
        open={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
        title={post.club.name}
        images={post.mediaUrls}
        initialIndex={lightboxIdx}
        isZh={isZh}
      />

      <ResponsiveSheet
        open={confirmDeleteOpen}
        onClose={() => {
          if (!actionBusy) setConfirmDeleteOpen(false);
        }}
        title={isZh ? '确认删除社团动态' : 'Delete Club Post'}
        subtitle={
          isZh
            ? '删除后该动态及其所有评论将无法恢复。'
            : 'This post and its comments will be permanently removed.'
        }
        maxWidthClass='md:max-w-[400px]'
        isZh={isZh}
      >
        <div className='flex justify-end gap-2 pt-2'>
          <button
            type='button'
            autoFocus
            disabled={actionBusy}
            onClick={() => setConfirmDeleteOpen(false)}
            className='rounded-full border border-zinc-200 px-4 py-2 text-[13px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800'
          >
            {isZh ? '取消' : 'Cancel'}
          </button>
          <button
            type='button'
            disabled={actionBusy}
            onClick={handleDelete}
            className='inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-4 py-2 text-[13px] font-medium text-white transition hover:bg-rose-700 disabled:opacity-50'
          >
            {actionBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
            <span>{isZh ? '确认删除' : 'Delete'}</span>
          </button>
        </div>
      </ResponsiveSheet>
    </article>
  );
}
