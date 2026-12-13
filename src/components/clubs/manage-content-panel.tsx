// src/components/clubs/manage-content-panel.tsx
import { useState, useEffect, useCallback, useId } from 'react';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { clubsApiFetch, buildClubsQuery } from '@lib/clubs/client';
import {
  getVisibilityLabel,
  formatClubRelativeTime
} from '@lib/clubs/i18n';
import { ResponsiveSheet } from './responsive-sheet';
import { AlbumLightbox } from './album-lightbox';
import { MultiImageUploader } from './media-uploader';
import {
  ClubIconPlus,
  ClubIconPhoto,
  ClubIconPin,
  ClubIconTrash,
  ClubIconSliders,
  ClubIconLock,
  ClubIconGlobe,
  ClubIconSpinner
} from './icons';
import type { FormEvent } from 'react';
import type { ClubAlbumDTO, ClubPostDTO } from '@lib/clubs/types';

interface ManageContentPanelProps {
  clubSlug: string;
  isZh: boolean;
  onDataMutated: () => Promise<void>;
}

export function ManageContentPanel({
  clubSlug,
  isZh,
  onDataMutated
}: ManageContentPanelProps): JSX.Element {
  const albumTitleId = useId();
  const albumDescId = useId();
  const albumSortId = useId();

  const [albums, setAlbums] = useState<ClubAlbumDTO[]>([]);
  const [albumsLoading, setAlbumsLoading] = useState(true);

  const [posts, setPosts] = useState<ClubPostDTO[]>([]);
  const [postsNextCursor, setPostsNextCursor] = useState<number | null>(null);
  const [postsLoading, setPostsLoading] = useState(true);
  const [postsMoreBusy, setPostsMoreBusy] = useState(false);
  const [postActionBusyId, setPostActionBusyId] = useState<number | null>(null);

  // 画廊弹窗新增 / 编辑
  const [albumSheetOpen, setAlbumSheetOpen] = useState(false);
  const [editingAlbum, setEditingAlbum] = useState<ClubAlbumDTO | null>(null);
  const [albumTitle, setAlbumTitle] = useState('');
  const [albumDesc, setAlbumDesc] = useState('');
  const [albumMediaUrls, setAlbumMediaUrls] = useState<string[]>([]);
  const [albumSortOrder, setAlbumSortOrder] = useState('0');
  const [albumSaveBusy, setAlbumSaveBusy] = useState(false);

  // 画廊灯箱预览 & 删除确认
  const [previewAlbum, setPreviewAlbum] = useState<ClubAlbumDTO | null>(null);
  const [deletingAlbum, setDeletingAlbum] = useState<ClubAlbumDTO | null>(null);
  const [deleteAlbumBusy, setDeleteAlbumBusy] = useState(false);

  // 动态删除确认
  const [deletingPost, setDeletingPost] = useState<ClubPostDTO | null>(null);
  const [deletePostBusy, setDeletePostBusy] = useState(false);

  const loadAlbums = useCallback(async () => {
    if (!clubSlug) return;
    setAlbumsLoading(true);
    try {
      const res = await clubsApiFetch<{ albums: ClubAlbumDTO[] }>(
        `/api/clubs/${encodeURIComponent(clubSlug)}/albums`
      );
      setAlbums(res.albums || []);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '加载精选画廊失败' : 'Failed to load albums'));
    } finally {
      setAlbumsLoading(false);
    }
  }, [clubSlug, isZh]);

  const loadPosts = useCallback(
    async (cursor?: number | null) => {
      if (!clubSlug) return;
      if (cursor) {
        setPostsMoreBusy(true);
      } else {
        setPostsLoading(true);
      }
      try {
        const qs = buildClubsQuery({
          filter: 'all_manage',
          limit: 20,
          cursor: cursor || undefined
        });
        const res = await clubsApiFetch<{
          posts: ClubPostDTO[];
          nextCursor: number | null;
        }>(`/api/clubs/${encodeURIComponent(clubSlug)}/posts${qs}`);
        if (cursor) {
          setPosts((prev) => [...prev, ...(res.posts || [])]);
        } else {
          setPosts(res.posts || []);
        }
        setPostsNextCursor(res.nextCursor ?? null);
      } catch (err: any) {
        toast.error(err?.message || (isZh ? '加载动态列表失败' : 'Failed to load posts'));
      } finally {
        setPostsLoading(false);
        setPostsMoreBusy(false);
      }
    },
    [clubSlug, isZh]
  );

  useEffect(() => {
    void loadAlbums();
    void loadPosts(null);
  }, [loadAlbums, loadPosts]);

  const openCreateAlbum = (): void => {
    setEditingAlbum(null);
    setAlbumTitle('');
    setAlbumDesc('');
    setAlbumMediaUrls([]);
    setAlbumSortOrder(String(albums.length));
    setAlbumSheetOpen(true);
  };

  const openEditAlbum = (album: ClubAlbumDTO): void => {
    setEditingAlbum(album);
    setAlbumTitle(album.title);
    setAlbumDesc(album.description || '');
    setAlbumMediaUrls(album.mediaUrls || []);
    setAlbumSortOrder(String(album.sortOrder ?? 0));
    setAlbumSheetOpen(true);
  };

  const handleSaveAlbum = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (albumSaveBusy) return;
    if (!albumTitle.trim()) {
      toast.error(isZh ? '请输入作品集标题' : 'Album title is required');
      return;
    }
    if (albumMediaUrls.length === 0) {
      toast.error(isZh ? '请至少上传 1 张作品图片' : 'Upload at least 1 photo');
      return;
    }

    setAlbumSaveBusy(true);
    try {
      const sortNum = parseInt(albumSortOrder, 10);
      const payload = {
        ...(editingAlbum ? { albumId: editingAlbum.id } : {}),
        title: albumTitle.trim(),
        description: albumDesc.trim() || null,
        coverUrl: albumMediaUrls[0],
        mediaUrls: albumMediaUrls,
        sortOrder: Number.isFinite(sortNum) ? sortNum : 0
      };

      await clubsApiFetch(`/api/clubs/${encodeURIComponent(clubSlug)}/albums`, {
        method: editingAlbum ? 'PUT' : 'POST',
        body: payload
      });

      toast.success(
        editingAlbum
          ? isZh
            ? '作品集已更新'
            : 'Album updated'
          : isZh
          ? '新作品集已发布至主页置顶画廊'
          : 'Album published'
      );
      setAlbumSheetOpen(false);
      await Promise.all([loadAlbums(), onDataMutated()]);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '保存失败' : 'Failed to save'));
    } finally {
      setAlbumSaveBusy(false);
    }
  };

  const handleConfirmDeleteAlbum = async (): Promise<void> => {
    if (!deletingAlbum || deleteAlbumBusy) return;
    setDeleteAlbumBusy(true);
    try {
      const qs = buildClubsQuery({ albumId: deletingAlbum.id });
      await clubsApiFetch(`/api/clubs/${encodeURIComponent(clubSlug)}/albums${qs}`, {
        method: 'DELETE'
      });
      toast.success(isZh ? '作品集已移除' : 'Album deleted');
      setDeletingAlbum(null);
      await Promise.all([loadAlbums(), onDataMutated()]);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '删除失败' : 'Delete failed'));
    } finally {
      setDeleteAlbumBusy(false);
    }
  };

  const handleToggleFeaturePost = async (post: ClubPostDTO): Promise<void> => {
    if (postActionBusyId) return;
    setPostActionBusyId(post.id);
    try {
      const res = await clubsApiFetch<{ post: ClubPostDTO }>(
        `/api/clubs/posts/${post.id}/feature`,
        {
          method: 'POST',
          body: { isFeatured: !post.isFeatured }
        }
      );
      setPosts((prev) => prev.map((p) => (p.id === post.id ? res.post : p)));
      toast.success(
        res.post.isFeatured
          ? isZh
            ? '已选入社团精选动态'
            : 'Featured'
          : isZh
          ? '已取消精选标识'
          : 'Unfeatured'
      );
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '操作失败' : 'Action failed'));
    } finally {
      setPostActionBusyId(null);
    }
  };

  const handleConfirmDeletePost = async (): Promise<void> => {
    if (!deletingPost || deletePostBusy) return;
    setDeletePostBusy(true);
    try {
      await clubsApiFetch(`/api/clubs/posts/${deletingPost.id}`, {
        method: 'DELETE'
      });
      setPosts((prev) => prev.filter((p) => p.id !== deletingPost.id));
      setDeletingPost(null);
      toast.success(isZh ? '动态已删除' : 'Post deleted');
      await onDataMutated();
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '删除失败' : 'Delete failed'));
    } finally {
      setDeletePostBusy(false);
    }
  };

  return (
    <div className='space-y-6'>
      {/* 置顶精选作品集管理 */}
      <section className='rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'>
        <div className='flex flex-col justify-between gap-3 sm:flex-row sm:items-center'>
          <div>
            <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
              {isZh ? '社团主页置顶精选画廊' : 'Pinned Showcase Albums'}
            </h3>
            <p className='mt-0.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
              {isZh
                ? '展示社团公演剧照、赛事获奖证书或代表作品。不设画廊组数上限，按排序权重升序排列。'
                : 'Highlight performances, awards, and works on the profile header. Unlimited albums.'}
            </p>
          </div>

          <button
            type='button'
            onClick={openCreateAlbum}
            className='inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-zinc-900 px-4 text-[12px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
          >
            <ClubIconPlus className='h-3.5 w-3.5' />
            <span>{isZh ? '新建作品集' : 'New Album'}</span>
          </button>
        </div>

        {albumsLoading ? (
          <div className='mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3' aria-hidden='true'>
            {Array.from({ length: 3 }).map((_, idx) => (
              <div key={idx} className='skeleton-shimmer aspect-[4/3] rounded-xl' />
            ))}
          </div>
        ) : albums.length === 0 ? (
          <div className='mt-4 rounded-xl border border-dashed border-zinc-200 px-4 py-8 text-center text-[13px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400'>
            {isZh
              ? '尚未创建精选作品集。点击右上角「新建作品集」上传社团代表作。'
              : 'No showcase albums yet. Click "New Album" to feature club photos.'}
          </div>
        ) : (
          <div className='mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3'>
            {albums.map((album) => (
              <div
                key={album.id}
                className='group flex flex-col overflow-hidden rounded-xl border border-zinc-200/80 bg-zinc-50/50 dark:border-zinc-800/90 dark:bg-zinc-900/40'
              >
                <button
                  type='button'
                  onClick={() => setPreviewAlbum(album)}
                  className='relative aspect-[16/10] w-full overflow-hidden bg-zinc-100 text-left dark:bg-zinc-900'
                >
                  <img
                    src={album.coverUrl}
                    alt={album.title}
                    width={400}
                    height={250}
                    className='h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]'
                  />
                  <span className='absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 tabular-nums text-[11px] font-medium text-white'>
                    <ClubIconPhoto className='h-3 w-3' />
                    {album.mediaUrls.length}
                  </span>
                  <span className='absolute left-2 top-2 rounded-full bg-black/65 px-2 py-0.5 tabular-nums text-[10px] font-medium text-zinc-200'>
                    #{album.sortOrder}
                  </span>
                </button>

                <div className='flex flex-1 flex-col justify-between p-3'>
                  <div>
                    <h4 className='line-clamp-1 text-[13px] font-semibold text-zinc-900 dark:text-zinc-100'>
                      {album.title}
                    </h4>
                    {album.description && (
                      <p className='mt-0.5 line-clamp-2 text-[12px] text-zinc-500 dark:text-zinc-400'>
                        {album.description}
                      </p>
                    )}
                  </div>

                  <div className='mt-3 flex items-center justify-between border-t border-zinc-200/70 pt-2.5 dark:border-zinc-800/80'>
                    <span className='tabular-nums text-[11px] text-zinc-400'>
                      {isZh ? `${album.likeCount} 赞` : `${album.likeCount} likes`}
                    </span>
                    <div className='flex items-center gap-1.5'>
                      <button
                        type='button'
                        onClick={() => openEditAlbum(album)}
                        className='inline-flex h-7 items-center gap-1 rounded-full border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
                      >
                        <ClubIconSliders className='h-3 w-3' />
                        <span>{isZh ? '编辑' : 'Edit'}</span>
                      </button>
                      <button
                        type='button'
                        onClick={() => setDeletingAlbum(album)}
                        aria-label={isZh ? '删除作品集' : 'Delete album'}
                        className='inline-flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400'
                      >
                        <ClubIconTrash className='h-3.5 w-3.5' />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 社团全部动态治理列表 */}
      <section className='rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'>
        <div>
          <h3 className='text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100'>
            {isZh ? '社团动态内容治理（公开与内部可见）' : 'Club Posts Governance'}
          </h3>
          <p className='mt-0.5 text-[12px] text-zinc-500 dark:text-zinc-400'>
            {isZh
              ? '一键将优秀动态选入「精选」专栏（不设精选条数上限），或清理不当内容。'
              : 'Feature standout posts without artificial limits or remove inappropriate posts.'}
          </p>
        </div>

        {postsLoading ? (
          <div className='mt-4 space-y-2.5' aria-hidden='true'>
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className='skeleton-shimmer h-20 w-full rounded-xl' />
            ))}
          </div>
        ) : posts.length === 0 ? (
          <div className='mt-4 rounded-xl border border-dashed border-zinc-200 px-4 py-8 text-center text-[13px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400'>
            {isZh ? '社团内暂无已发布的动态' : 'No posts in this club yet'}
          </div>
        ) : (
          <div className='mt-4 divide-y divide-zinc-200/80 rounded-xl border border-zinc-200/80 dark:divide-zinc-800/90 dark:border-zinc-800/90'>
            {posts.map((post) => (
              <div
                key={post.id}
                className='flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-start'
              >
                <div className='min-w-0 flex-1 space-y-1.5'>
                  <div className='flex flex-wrap items-center gap-2 text-[12px]'>
                    <span className='font-semibold text-zinc-900 dark:text-zinc-100'>
                      {post.postAsClub ? post.club.name : post.author.nickname}
                    </span>
                    {post.postAsClub && (
                      <span className='rounded-full bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'>
                        {isZh ? '官方代发' : 'Official'}
                      </span>
                    )}
                    <span className='inline-flex items-center gap-1 rounded-full border border-zinc-200 px-2 py-0.5 text-[10px] font-medium text-zinc-500 dark:border-zinc-700 dark:text-zinc-400'>
                      {post.visibility === 'MEMBERS_ONLY' ? (
                        <ClubIconLock className='h-2.5 w-2.5' />
                      ) : (
                        <ClubIconGlobe className='h-2.5 w-2.5' />
                      )}
                      {getVisibilityLabel(post.visibility, isZh)}
                    </span>
                    {post.isFeatured && (
                      <span className='inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300'>
                        <ClubIconPin className='h-2.5 w-2.5' />
                        {isZh ? '已精选' : 'Featured'}
                      </span>
                    )}
                    <span className='text-zinc-400'>
                      · {formatClubRelativeTime(post.createdAt, isZh)}
                    </span>
                  </div>

                  <p className='line-clamp-3 whitespace-pre-wrap text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-200'>
                    {post.content}
                  </p>

                  <div className='flex items-center gap-3 tabular-nums text-[11px] text-zinc-400'>
                    <span>
                      {isZh ? `${post.likeCount} 赞` : `${post.likeCount} likes`}
                    </span>
                    <span>
                      {isZh ? `${post.commentCount} 评论` : `${post.commentCount} comments`}
                    </span>
                    {post.mediaUrls.length > 0 && (
                      <span>
                        {isZh ? `${post.mediaUrls.length} 张配图` : `${post.mediaUrls.length} photos`}
                      </span>
                    )}
                  </div>
                </div>

                <div className='flex shrink-0 items-center gap-2'>
                  <button
                    type='button'
                    disabled={postActionBusyId === post.id}
                    onClick={() => void handleToggleFeaturePost(post)}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition disabled:opacity-50',
                      post.isFeatured
                        ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                        : 'border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
                    )}
                  >
                    <ClubIconPin className='h-3.5 w-3.5' />
                    <span>
                      {post.isFeatured
                        ? isZh
                          ? '取消精选'
                          : 'Unfeature'
                        : isZh
                        ? '设为精选'
                        : 'Feature'}
                    </span>
                  </button>

                  <button
                    type='button'
                    onClick={() => setDeletingPost(post)}
                    aria-label={isZh ? '删除动态' : 'Delete post'}
                    className='inline-flex h-8 w-8 items-center justify-center rounded-full border border-zinc-200 text-zinc-400 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 dark:border-zinc-800 dark:hover:border-rose-900 dark:hover:bg-rose-950/40 dark:hover:text-rose-400'
                  >
                    <ClubIconTrash className='h-3.5 w-3.5' />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {postsNextCursor && (
          <div className='mt-4 flex justify-center'>
            <button
              type='button'
              disabled={postsMoreBusy}
              onClick={() => void loadPosts(postsNextCursor)}
              className='inline-flex h-9 items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-4 text-[12px] font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
            >
              {postsMoreBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
              <span>{isZh ? '加载更多动态' : 'Load More Posts'}</span>
            </button>
          </div>
        )}
      </section>

      {/* 新建 / 编辑作品集抽屉 */}
      <ResponsiveSheet
        open={albumSheetOpen}
        onClose={() => setAlbumSheetOpen(false)}
        title={
          editingAlbum
            ? isZh
              ? '编辑精选作品集'
              : 'Edit Showcase Album'
            : isZh
            ? '新建精选作品集'
            : 'Create Showcase Album'
        }
      >
        <form onSubmit={handleSaveAlbum} className='space-y-4'>
          <div>
            <label
              htmlFor={albumTitleId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '作品集标题' : 'Album Title'} <span aria-hidden='true'>*</span>
            </label>
            <input
              id={albumTitleId}
              name='title'
              type='text'
              required
              maxLength={80}
              value={albumTitle}
              onChange={(e) => setAlbumTitle(e.target.value)}
              placeholder={isZh ? '例如：2026 校园艺术节专场公演' : 'e.g. 2026 Campus Art Festival'}
              className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
            />
          </div>

          <div>
            <label
              htmlFor={albumDescId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '作品说明（选填）' : 'Description'}
            </label>
            <textarea
              id={albumDescId}
              name='description'
              rows={2}
              maxLength={400}
              value={albumDesc}
              onChange={(e) => setAlbumDesc(e.target.value)}
              placeholder={isZh ? '补充拍摄背景、参赛信息或致谢名单…' : 'Optional context or credits…'}
              className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
            />
          </div>

          <div>
            <label
              htmlFor={albumSortId}
              className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
            >
              {isZh ? '展示排序权重（数字越小越靠前）' : 'Display Sort Order (lower first)'}
            </label>
            <input
              id={albumSortId}
              name='sortOrder'
              type='text'
              inputMode='numeric'
              value={albumSortOrder}
              onChange={(e) => setAlbumSortOrder(e.target.value.replace(/[^\d-]/g, ''))}
              className='mt-1.5 w-36 rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[16px] tabular-nums text-zinc-900 outline-none transition focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 sm:text-[14px]'
            />
          </div>

          <MultiImageUploader
            label={isZh ? '作品集高清图片（首张将作为画廊封面）' : 'Album Photos (first image as cover)'}
            urls={albumMediaUrls}
            onChange={setAlbumMediaUrls}
            maxCount={24}
            isZh={isZh}
          />

          <div className='flex items-center justify-end gap-2 pt-2'>
            <button
              type='button'
              onClick={() => setAlbumSheetOpen(false)}
              className='rounded-full px-4 py-2 text-[13px] font-medium text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
            <button
              type='submit'
              disabled={albumSaveBusy}
              className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
            >
              {albumSaveBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
              <span>{isZh ? '保存作品集' : 'Save Album'}</span>
            </button>
          </div>
        </form>
      </ResponsiveSheet>

      {/* 删除作品集确认模态框 */}
      <ResponsiveSheet
        open={Boolean(deletingAlbum)}
        onClose={() => setDeletingAlbum(null)}
        title={isZh ? '确认移除该作品集？' : 'Delete Album?'}
        maxWidthClass='md:max-w-[420px]'
      >
        {deletingAlbum && (
          <div className='space-y-4'>
            <p className='text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300'>
              {isZh
                ? `即将从主页置顶画廊移除「${deletingAlbum.title}」，操作不可撤销。`
                : `Delete showcase album "${deletingAlbum.title}"? This cannot be undone.`}
            </p>
            <div className='flex items-center justify-end gap-2'>
              <button
                type='button'
                autoFocus
                onClick={() => setDeletingAlbum(null)}
                className='rounded-full border border-zinc-200 bg-white px-4 py-2 text-[13px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type='button'
                disabled={deleteAlbumBusy}
                onClick={() => void handleConfirmDeleteAlbum()}
                className='inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-4 py-2 text-[13px] font-medium text-white transition hover:bg-rose-700 disabled:opacity-50'
              >
                {deleteAlbumBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                <span>{isZh ? '确认移除' : 'Delete'}</span>
              </button>
            </div>
          </div>
        )}
      </ResponsiveSheet>

      {/* 删除动态确认模态框 */}
      <ResponsiveSheet
        open={Boolean(deletingPost)}
        onClose={() => setDeletingPost(null)}
        title={isZh ? '确认删除该条社团动态？' : 'Delete Club Post?'}
        maxWidthClass='md:max-w-[420px]'
      >
        {deletingPost && (
          <div className='space-y-4'>
            <p className='text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300'>
              {isZh
                ? '删除后该动态及其附属评论将永久移除，无法恢复。'
                : 'This post and its comments will be permanently removed.'}
            </p>
            <div className='flex items-center justify-end gap-2'>
              <button
                type='button'
                autoFocus
                onClick={() => setDeletingPost(null)}
                className='rounded-full border border-zinc-200 bg-white px-4 py-2 text-[13px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type='button'
                disabled={deletePostBusy}
                onClick={() => void handleConfirmDeletePost()}
                className='inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-4 py-2 text-[13px] font-medium text-white transition hover:bg-rose-700 disabled:opacity-50'
              >
                {deletePostBusy && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
                <span>{isZh ? '确认删除' : 'Delete Post'}</span>
              </button>
            </div>
          </div>
        )}
      </ResponsiveSheet>

      <AlbumLightbox
        open={Boolean(previewAlbum)}
        onClose={() => setPreviewAlbum(null)}
        title={previewAlbum?.title}
        description={previewAlbum?.description}
        images={previewAlbum?.mediaUrls || []}
      />
    </div>
  );
}
