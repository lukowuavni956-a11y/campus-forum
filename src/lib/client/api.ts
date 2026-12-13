// src/lib/client/api.ts
import type { User } from '@lib/types/user';
import type { ImagesPreview, FilesWithId } from '@lib/types/file';

/**
 * 基础 fetch 封装
 */
async function request<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...init?.headers
    }
  });
  if (!res.ok) {
    const errorBody = await res.json().catch(() => ({}));
    throw new Error(errorBody.error || errorBody.message || `Request failed with status ${res.status}`);
  }
  return res.json();
}

// 1. 用户资料与鉴权相关
export async function checkUsernameAvailability(username: string): Promise<boolean> {
  try {
    const res = await request<{ success: boolean; available?: boolean }>(`/api/users/check?username=${encodeURIComponent(username)}`);
    return !!res.available;
  } catch {
    return false;
  }
}

export async function updateUserData(userId: string, data: Partial<User>): Promise<void> {
  await request('/api/users/profile', {
    method: 'PATCH',
    body: JSON.stringify(data)
  });
}

export async function updateUserTheme(userId: string, themeData: { theme?: string; accent?: string }): Promise<void> {
  await request('/api/users/theme', {
    method: 'POST',
    body: JSON.stringify(themeData)
  });
}

export async function updateUsername(userId: string, username?: string): Promise<void> {
  await request('/api/users/profile', {
    method: 'PATCH',
    body: JSON.stringify({ username, nickname: username })
  });
}

export async function manageFollow(type: 'follow' | 'unfollow', userId: string, targetUserId: string): Promise<void> {
  await request('/api/users/follow', {
    method: 'POST',
    body: JSON.stringify({ targetUserId, action: type })
  });
}

// 2. 帖子互动相关
export async function removeTweet(tweetId: string): Promise<void> {
  await request(`/api/posts/${tweetId}`, { method: 'DELETE' });
}

export async function managePinnedTweet(type: 'pin' | 'unpin', userId: string, tweetId: string): Promise<void> {
  await request('/api/users/profile', {
    method: 'PATCH',
    body: JSON.stringify({ pinned_tweet_id: type === 'pin' ? tweetId : null })
  });
}

export function manageLike(type: 'like' | 'unlike', userId: string, tweetId: string) {
  return async (): Promise<void> => {
    await request(`/api/posts/${tweetId}/actions`, {
      method: 'POST',
      body: JSON.stringify({ action: type })
    });
  };
}

export function manageRetweet(type: 'retweet' | 'unretweet', userId: string, tweetId: string) {
  return async (): Promise<void> => {
    await request(`/api/posts/${tweetId}/actions`, {
      method: 'POST',
      body: JSON.stringify({ action: type === 'retweet' ? 'repost' : 'unrepost' })
    });
  };
}

export async function manageBookmark(type: 'bookmark' | 'unbookmark', userId: string, tweetId: string): Promise<void> {
  await request('/api/bookmarks', {
    method: type === 'bookmark' ? 'POST' : 'DELETE',
    body: JSON.stringify({ tweetId })
  });
}

export async function clearAllBookmarks(userId: string): Promise<void> {
  await request('/api/bookmarks/clear', { method: 'POST' });
}

import { compressImageClient, type ImageCompressMode } from '@lib/client/image-compressor';

// 3. 本地多媒体文件上传（客户端 Canvas 自动压缩 + 服务端双重压缩）
export async function uploadImages(
  userId: string,
  files: FilesWithId,
  mode: ImageCompressMode = 'post'
): Promise<ImagesPreview | null> {
  if (!files || !files.length) return null;
  const compressedFiles = await Promise.all(
    files.map((item) => compressImageClient(item, mode))
  );
  const formData = new FormData();
  compressedFiles.forEach((item) => {
    formData.append('file', item);
  });

  const res = await fetch(`/api/upload?type=${encodeURIComponent(mode)}`, {
    method: 'POST',
    credentials: 'include',
    body: formData
  });

  if (!res.ok) {
    throw new Error('Failed to upload media files');
  }
  const data = await res.json();
  return (data.images || [{ id: data.url, src: data.url, alt: 'Uploaded image' }]) as ImagesPreview;
}

// 4. 统计管理空实现（服务端由事务直接处理）
export async function manageReply(...args: any[]): Promise<void> {}
export async function manageTotalTweets(...args: any[]): Promise<void> {}
export async function manageTotalPhotos(...args: any[]): Promise<void> {}
export async function getCollectionCount(...args: any[]): Promise<number> { return 0; }
