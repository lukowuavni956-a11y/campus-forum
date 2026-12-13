// src/lib/firebase/collections.ts - 移除外部 Firebase 依赖，保留强类型接口
import type { CollectionReference } from 'firebase/firestore';
import type { User } from '@lib/types/user';
import type { Tweet } from '@lib/types/tweet';
import type { Bookmark } from '@lib/types/bookmark';
import type { Stats } from '@lib/types/stats';

export const usersCollection = { id: 'users', withConverter: () => usersCollection } as unknown as CollectionReference<User>;
export const tweetsCollection = { id: 'tweets', withConverter: () => tweetsCollection } as unknown as CollectionReference<Tweet>;

export function userBookmarksCollection(id: string): CollectionReference<Bookmark> {
  return { id: `users/${id}/bookmarks`, withConverter: () => ({}) } as unknown as CollectionReference<Bookmark>;
}

export function userStatsCollection(id: string): CollectionReference<Stats> {
  return { id: `users/${id}/stats`, withConverter: () => ({}) } as unknown as CollectionReference<Stats>;
}
