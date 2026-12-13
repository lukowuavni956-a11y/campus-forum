// src/lib/navigation-cache.ts
import type { TweetWithUser } from './types/tweet';
import type { User } from './types/user';

const tweetDetailSeedMap = new Map<string, TweetWithUser>();
const tweetRepliesSeedMap = new Map<string, { items: TweetWithUser[]; ts: number }>();
const userProfileSeedMap = new Map<string, User>();
const fullUserProfileMap = new Map<string, { user: User; ts: number }>();
const userPostsSeedMap = new Map<string, { data: any; ts: number }>();

const inflightMap = new Map<string, Promise<any>>();

const PREFETCH_TTL_MS = 35_000;

function trimMap<K, V>(map: Map<K, V>, max: number): void {
  if (map.size > max) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
}

export function seedTweetDetail(tweet: TweetWithUser | null | undefined): void {
  if (!tweet || !tweet.id) return;
  tweetDetailSeedMap.set(String(tweet.id), tweet);
  trimMap(tweetDetailSeedMap, 150);
}

export function getSeededTweetDetail(tweetId: string | null | undefined): TweetWithUser | null {
  if (!tweetId) return null;
  return tweetDetailSeedMap.get(String(tweetId)) || null;
}

export function setSeededTweetReplies(
  tweetId: string | null | undefined,
  replies: TweetWithUser[]
): void {
  if (!tweetId) return;
  tweetRepliesSeedMap.set(String(tweetId), { items: replies, ts: Date.now() });
  trimMap(tweetRepliesSeedMap, 100);
}

export function getSeededTweetReplies(
  tweetId: string | null | undefined
): TweetWithUser[] | undefined {
  if (!tweetId) return undefined;
  const hit = tweetRepliesSeedMap.get(String(tweetId));
  return hit ? hit.items : undefined;
}

export function seedUserProfile(partialUser: Partial<User> | null | undefined): void {
  if (!partialUser) return;
  const username = partialUser.username || (partialUser as any).account || '';
  const id = partialUser.id || partialUser.uid || username;
  if (!id && !username) return;

  const existing =
    (username && userProfileSeedMap.get(username.toLowerCase())) ||
    (id && userProfileSeedMap.get(String(id).toLowerCase())) ||
    null;

  const merged: User = {
    id: String(partialUser.id || existing?.id || id),
    uid: partialUser.uid || existing?.uid || String(id),
    name:
      partialUser.name ||
      (partialUser as any).nickname ||
      existing?.name ||
      username ||
      '同学',
    username: username || existing?.username || String(id),
    bio: partialUser.bio ?? existing?.bio ?? '',
    photoURL:
      partialUser.photoURL ||
      partialUser.avatarUrl ||
      existing?.photoURL ||
      '/assets/avatars/default.png',
    coverPhotoURL: partialUser.coverPhotoURL ?? existing?.coverPhotoURL ?? null,
    verified: Boolean(partialUser.verified ?? existing?.verified),
    verifiedType:
      partialUser.verifiedType !== undefined
        ? partialUser.verifiedType
        : existing?.verifiedType ?? null,
    following: partialUser.following ?? existing?.following ?? [],
    followers: partialUser.followers ?? existing?.followers ?? [],
    createdAt: partialUser.createdAt ?? existing?.createdAt ?? Date.now(),
    updatedAt: partialUser.updatedAt ?? existing?.updatedAt ?? null,
    totalTweets: partialUser.totalTweets ?? existing?.totalTweets ?? 0,
    totalPhotos: partialUser.totalPhotos ?? existing?.totalPhotos ?? 0,
    pinnedTweet: partialUser.pinnedTweet ?? existing?.pinnedTweet ?? null,
    theme: partialUser.theme ?? existing?.theme ?? null,
    accent: partialUser.accent ?? existing?.accent ?? null,
    website: partialUser.website ?? existing?.website ?? null,
    location: partialUser.location ?? existing?.location ?? null,
    grade: (partialUser as any).grade ?? (existing as any)?.grade,
    className: (partialUser as any).className ?? (existing as any)?.className,
    gender: (partialUser as any).gender ?? (existing as any)?.gender,
    hideLikes: (partialUser as any).hideLikes ?? (existing as any)?.hideLikes,
    hideBookmarks: (partialUser as any).hideBookmarks ?? (existing as any)?.hideBookmarks
  } as User;

  if (merged.username) {
    userProfileSeedMap.set(merged.username.toLowerCase(), merged);
  }
  if (merged.id) {
    userProfileSeedMap.set(String(merged.id).toLowerCase(), merged);
  }
  if (merged.uid) {
    userProfileSeedMap.set(String(merged.uid).toLowerCase(), merged);
  }

  trimMap(userProfileSeedMap, 260);
}

export function getSeededUserProfile(key: string | null | undefined): User | null {
  if (!key) return null;
  const k = key.trim().toLowerCase();
  return fullUserProfileMap.get(k)?.user || userProfileSeedMap.get(k) || null;
}

export function cacheFullUserProfile(user: User | null | undefined): void {
  if (!user || !user.id) return;
  const entry = { user, ts: Date.now() };
  if (user.id) fullUserProfileMap.set(String(user.id).toLowerCase(), entry);
  if (user.uid) fullUserProfileMap.set(String(user.uid).toLowerCase(), entry);
  if (user.username) fullUserProfileMap.set(user.username.toLowerCase(), entry);
  seedUserProfile(user);
  trimMap(fullUserProfileMap, 180);
}

export function getCachedFullUserProfile(key: string | null | undefined): User | null {
  if (!key) return null;
  return fullUserProfileMap.get(key.trim().toLowerCase())?.user || null;
}

export function invalidateUserProfileCache(key?: string | null): void {
  if (!key) {
    fullUserProfileMap.clear();
    return;
  }
  fullUserProfileMap.delete(key.trim().toLowerCase());
}

export function cacheUserPostsSlice(
  identifier: string,
  type: string,
  data: any,
  aliases: (string | undefined)[] = []
): void {
  const entry = { data, ts: Date.now() };
  const keys = [identifier, ...aliases].filter(Boolean) as string[];
  for (const k of keys) {
    userPostsSeedMap.set(`${k.trim().toLowerCase()}::${type}`, entry);
  }
  trimMap(userPostsSeedMap, 200);
}

export function getCachedUserPostsSlice<T = any>(
  identifier: string | null | undefined,
  type: string
): T | undefined {
  if (!identifier) return undefined;
  const hit = userPostsSeedMap.get(`${identifier.trim().toLowerCase()}::${type}`);
  return hit ? (hit.data as T) : undefined;
}

/**
 * 去重并发获取/预取帖子详情与评论列表
 */
export function fetchTweetDetailShared(tweetId: string): Promise<TweetWithUser | null> {
  const cleanId = tweetId.trim();
  const flightKey = `tweet:${cleanId}`;
  const existing = inflightMap.get(flightKey);
  if (existing) return existing;

  const p = fetch(`/api/posts/${encodeURIComponent(cleanId)}`, { credentials: 'include' })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      const valid = data && data.id ? (data as TweetWithUser) : null;
      if (valid) seedTweetDetail(valid);
      return valid;
    })
    .catch(() => null)
    .finally(() => {
      inflightMap.delete(flightKey);
    });

  inflightMap.set(flightKey, p);
  return p;
}

export function fetchTweetRepliesShared(tweetId: string): Promise<TweetWithUser[]> {
  const cleanId = tweetId.trim();
  const flightKey = `replies:${cleanId}`;
  const existing = inflightMap.get(flightKey);
  if (existing) return existing;

  const p = fetch(`/api/posts/${encodeURIComponent(cleanId)}/replies`, {
    credentials: 'include'
  })
    .then((res) => (res.ok ? res.json() : []))
    .then((data) => {
      const list = Array.isArray(data) ? (data as TweetWithUser[]) : [];
      setSeededTweetReplies(cleanId, list);
      return list;
    })
    .catch(() => getSeededTweetReplies(cleanId) || [])
    .finally(() => {
      inflightMap.delete(flightKey);
    });

  inflightMap.set(flightKey, p);
  return p;
}

export function prefetchTweetBundle(tweetId: string | null | undefined): void {
  if (typeof window === 'undefined' || !tweetId) return;
  const cleanId = String(tweetId).trim();
  if (!cleanId) return;

  const cachedReplies = tweetRepliesSeedMap.get(cleanId);
  if (!cachedReplies || Date.now() - cachedReplies.ts > PREFETCH_TTL_MS) {
    void fetchTweetRepliesShared(cleanId);
  }
  if (!tweetDetailSeedMap.has(cleanId)) {
    void fetchTweetDetailShared(cleanId);
  }
}

/**
 * 去重并发获取/预取个人主页资料与首屏帖子流（消除串行瀑布流）
 */
export function fetchUserProfileShared(identifier: string): Promise<User | null> {
  const clean = identifier.trim();
  const flightKey = `user:${clean.toLowerCase()}`;
  const existing = inflightMap.get(flightKey);
  if (existing) return existing;

  const p = fetch(`/api/users/${encodeURIComponent(clean)}`, { credentials: 'include' })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (data && data.id) {
        cacheFullUserProfile(data as User);
        return data as User;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      inflightMap.delete(flightKey);
    });

  inflightMap.set(flightKey, p);
  return p;
}

export function fetchUserPostsShared(identifier: string, type = 'posts'): Promise<any> {
  const clean = identifier.trim();
  const flightKey = `userposts:${clean.toLowerCase()}:${type}`;
  const existing = inflightMap.get(flightKey);
  if (existing) return existing;

  const p = fetch(
    `/api/users/${encodeURIComponent(clean)}/posts?type=${encodeURIComponent(type)}`,
    { credentials: 'include' }
  )
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then((payload) => {
      cacheUserPostsSlice(clean, type, payload);
      return payload;
    })
    .finally(() => {
      inflightMap.delete(flightKey);
    });

  inflightMap.set(flightKey, p);
  return p;
}

export function prefetchUserBundle(identifier: string | null | undefined): void {
  if (typeof window === 'undefined' || !identifier || identifier === 'anonymous' || identifier === 'anon') {
    return;
  }
  const clean = identifier.trim();
  if (!clean) return;
  const lower = clean.toLowerCase();

  const cachedUser = fullUserProfileMap.get(lower);
  if (!cachedUser || Date.now() - cachedUser.ts > PREFETCH_TTL_MS) {
    void fetchUserProfileShared(clean);
  }
  const cachedPosts = userPostsSeedMap.get(`${lower}::posts`);
  if (!cachedPosts || Date.now() - cachedPosts.ts > PREFETCH_TTL_MS) {
    void fetchUserPostsShared(clean, 'posts').catch(() => {});
  }
}
