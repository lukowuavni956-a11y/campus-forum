// src/lib/server/cache.ts
import type { TweetEntity, UserEntity } from './types/db';

export interface FeedCacheItem {
  timestamp: number;
  jsonStr: string;
}

export interface RawCandidatePoolCacheItem {
  timestamp: number;
  candidates: TweetEntity[];
  authorMap: Map<string, UserEntity>;
}

export const MAX_CACHE_ENTRIES = 100;
export const CACHE_TTL_MS = 5000;
export const RAW_POOL_TTL_MS = 2500;

class BoundedFeedCache extends Map<string, FeedCacheItem> {
  override set(key: string, value: FeedCacheItem): this {
    if (this.size >= MAX_CACHE_ENTRIES && !this.has(key)) {
      const oldestKey = this.keys().next().value;
      if (oldestKey !== undefined) {
        this.delete(oldestKey);
      }
    }
    return super.set(key, value);
  }

  override get(key: string): FeedCacheItem | undefined {
    const item = super.get(key);
    if (!item) return undefined;
    if (Date.now() - item.timestamp > CACHE_TTL_MS) {
      this.delete(key);
      return undefined;
    }
    return item;
  }
}

export const publicFeedCache = new BoundedFeedCache();
export const inflightFeedPromises = new Map<string, Promise<string>>();
export const rawCandidatePoolCache = new Map<string, RawCandidatePoolCacheItem>();

export function getCachedFeed(key: string): string | null {
  const item = publicFeedCache.get(key);
  return item ? item.jsonStr : null;
}

export function setCachedFeed(key: string, jsonStr: string): void {
  publicFeedCache.set(key, { timestamp: Date.now(), jsonStr });
}

export function getCachedCandidatePool(key: string): RawCandidatePoolCacheItem | undefined {
  const item = rawCandidatePoolCache.get(key);
  if (!item) return undefined;
  if (Date.now() - item.timestamp > RAW_POOL_TTL_MS) {
    rawCandidatePoolCache.delete(key);
    return undefined;
  }
  return item;
}

export function setCachedCandidatePool(
  key: string,
  candidates: TweetEntity[],
  authorMap: Map<string, UserEntity>
): void {
  if (rawCandidatePoolCache.size >= 20 && !rawCandidatePoolCache.has(key)) {
    const oldest = rawCandidatePoolCache.keys().next().value;
    if (oldest !== undefined) rawCandidatePoolCache.delete(oldest);
  }
  rawCandidatePoolCache.set(key, {
    timestamp: Date.now(),
    candidates,
    authorMap
  });
}

export function invalidateFeedCache(): void {
  publicFeedCache.clear();
  inflightFeedPromises.clear();
  rawCandidatePoolCache.clear();
}
