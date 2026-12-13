// src/lib/server/recommendation.ts
import { listTimelineTweets, maskTweetToDTO, canViewerSeeTweet } from './dao/tweetDao';
import { findUserByUid, findUsersMapByUids, getFollowingUids } from './dao/userDao';
import {
  getBatchInteractions,
  getUserFeedImpressions,
  recordBatchImpressions,
  type FeedImpressionRecord
} from './dao/interactionDao';
import {
  publicFeedCache,
  inflightFeedPromises,
  invalidateFeedCache,
  getCachedCandidatePool,
  setCachedCandidatePool
} from './cache';
import { isYhfBotHidden, isTweetHiddenForYhf } from './yhfFilter';
import type { TweetEntity, UserEntity, SanitizedTweetDTO } from './types/db';

export { invalidateFeedCache };

export interface FeedQueryParams {
  viewerUid?: string;
  limit?: number;
  offset?: number;
  cursor?: number;
  authorId?: string;
  channel?: string;
  searchQuery?: string;
  locale?: 'zh' | 'en';
  forceRefresh?: boolean;
  seed?: number;
  sessionTs?: number;
  clientSeenIds?: string[];
  reduceDuplicate?: boolean;
}

export interface FeedResult {
  success: boolean;
  posts: SanitizedTweetDTO[];
  items?: SanitizedTweetDTO[];
  nextCursor: number | null;
  nextOffset: number | null;
  totalCount: number;
  hasMore: boolean;
}

export interface TweetScoreBreakdown {
  evergreenScore: number;
  freshScore: number;
  combinedScore: number;
  isEvergreenEligible: boolean;
  isFreshWindow: boolean;
  isWaterPost: boolean;
  hasMedia: boolean;
  textLen: number;
  authorWeight: number;
  effectivePostMult: number;
}

export interface RankedFeedItem {
  tweet: TweetEntity;
  rankScore: number;
  sortMetric: number;
  track: 'own_fresh' | 'evergreen' | 'fresh' | 'light_seen' | 'deep_seen';
  breakdown: TweetScoreBreakdown;
}

// 黄金 7:3 槽位模板：每 10 条未读动态中 7 条高质常青精华 + 3 条近期活跃/探索新帖
// 位置 1,2,4,5,7,8,10 -> 精华；位置 3,6,9 -> 近期活跃新帖
const SLOT_PATTERN_10: ReadonlyArray<'evergreen' | 'fresh'> = [
  'evergreen',
  'evergreen',
  'fresh',
  'evergreen',
  'evergreen',
  'fresh',
  'evergreen',
  'evergreen',
  'fresh',
  'evergreen'
];

/**
 * 确定性 32 位哈希混淆（用于下拉刷新温和轮换 / 强力换一批）
 */
export function computeSeededJitter(seed: number, tweetId: string): number {
  let h = (2166136261 ^ (seed >>> 0)) >>> 0;
  for (let i = 0; i < tweetId.length; i++) {
    h ^= tweetId.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * 安全解析帖子媒体附件数量（图片/视频）
 */
function countTweetMedia(imagesRaw: string | null | undefined): number {
  if (!imagesRaw || imagesRaw === '[]' || imagesRaw === 'null') return 0;
  try {
    const parsed = JSON.parse(imagesRaw);
    return Array.isArray(parsed) ? parsed.filter(Boolean).length : 0;
  } catch {
    return 0;
  }
}

/**
 * 滑动窗口作者去重打散（排序后执行，彻底避免排序前误伤活跃创作者的历史神帖）
 * 匿名帖同样按真实 author_id 参与防连发，防止同一水帖账号借匿名连续刷屏
 */
export function declusterSameAuthor<T extends { tweet: TweetEntity }>(
  items: T[],
  windowSize = 4
): T[] {
  if (items.length <= 2) return items;
  const result: T[] = [];
  const pool = items.slice();

  while (pool.length > 0) {
    let chosenIdx = 0;
    const recentAuthors = new Set<string>();
    const start = Math.max(0, result.length - (windowSize - 1));
    for (let i = start; i < result.length; i++) {
      const prevAuthor = result[i].tweet.author_id;
      if (prevAuthor) {
        recentAuthors.add(prevAuthor);
      }
    }

    if (recentAuthors.size > 0) {
      const scanLimit = Math.min(pool.length, 16);
      for (let j = 0; j < scanLimit; j++) {
        const candAuthor = pool[j].tweet.author_id;
        if (!candAuthor || !recentAuthors.has(candAuthor)) {
          chosenIdx = j;
          break;
        }
      }
    }

    result.push(pool[chosenIdx]);
    pool.splice(chosenIdx, 1);
  }

  return result;
}

/**
 * 计算单帖双轨推荐分（常青精华分 + 实时活跃分）
 * - 移除旧版排序前 authorCountMap 历史发帖惩罚，拯救活跃创作者的爆款神帖
 * - 修复管理员单帖 traffic_multiplier（5x/10x/50x 长效生效，不再 24h 归零）
 * - 接入管理员用户级权重 author.traffic_weight（0 = 屏蔽推流；0.1~0.5 = 爱水帖降权；>1 = 优质创作者加权）
 * - 加入内容丰富度与纯短水帖识别，避免 0 赞 8 字水帖空降首屏
 */
export function scoreTweetForRecommendation(
  tweet: TweetEntity,
  author: UserEntity | null,
  viewer?: UserEntity | null,
  isFollowed = false,
  now = Date.now()
): TweetScoreBreakdown {
  const likes = Math.max(0, tweet.like_count || 0);
  const reposts = Math.max(0, tweet.repost_count || 0);
  const replies = Math.max(0, tweet.reply_count || 0);
  const bookmarks = Math.max(0, tweet.bookmark_count || 0);
  const views = Math.max(0, tweet.view_count || 0);

  const cleanText = (tweet.text || '').trim();
  const textLen = cleanText.length;
  const mediaCount = countTweetMedia(tweet.images);
  const hasMedia = mediaCount > 0;

  const deltaMs = Math.max(0, now - (tweet.created_at || now));
  const deltaHours = deltaMs / 3_600_000;
  const deltaDays = deltaHours / 24.0;

  // 1. 管理员单帖流量倍率（<= 0 隐藏；< 1 严格压制；> 1 对数平滑 + 35 天长效生效）
  const rawPostMult =
    tweet.traffic_multiplier != null ? Number(tweet.traffic_multiplier) : 1.0;
  const authorWeight =
    author?.traffic_weight != null && Number.isFinite(Number(author.traffic_weight))
      ? Math.max(0, Number(author.traffic_weight))
      : 1.0;

  if (rawPostMult <= 0) {
    return {
      evergreenScore: 0,
      freshScore: 0,
      combinedScore: 0,
      isEvergreenEligible: false,
      isFreshWindow: false,
      isWaterPost: true,
      hasMedia,
      textLen,
      authorWeight,
      effectivePostMult: 0
    };
  }

  let effectivePostMult = rawPostMult;
  if (rawPostMult > 1.0) {
    const longDecay = 1.0 / (1.0 + deltaDays / 90.0);
    // 平衡型长效提权（弱时间衰减，90 天半衰期）：
    // 5x -> ~1.55x(1d)/1.49x(30d), 10x -> ~1.79x/1.71x, 50x -> ~2.34x/2.20x
    effectivePostMult = 1.0 + Math.log2(rawPostMult) * 0.24 * (0.65 + 0.35 * longDecay);
  }

  // 防“1 赞 10 条自评”刷高评论分：当点赞很少时对评论计分做合理封顶，高赞热议帖不受影响
  const effectiveReplies = Math.min(replies, Math.max(3, likes * 3 + 2));

  // 2. 低质短水帖识别与内容丰富度系数
  const isWaterPost =
    !hasMedia &&
    textLen <= 14 &&
    likes <= 1 &&
    replies === 0 &&
    reposts === 0 &&
    bookmarks === 0 &&
    rawPostMult <= 1.0;

  const mediaBoost = mediaCount >= 2 ? 1.32 : mediaCount === 1 ? 1.22 : 1.0;
  let textFactor = 1.0;
  if (textLen >= 80) {
    textFactor = 1.22;
  } else if (textLen >= 35) {
    textFactor = 1.12;
  } else if (textLen >= 16) {
    textFactor = 1.0;
  } else if (!hasMedia) {
    // 真正爆火的校园金句/短梗（>= 8 赞或 >= 4 评）不误伤；普通短水帖显著压低
    if (likes >= 8 || effectiveReplies >= 4) {
      textFactor = 0.95;
    } else if (isWaterPost) {
      textFactor = 0.22;
    } else {
      textFactor = 0.65;
    }
  }
  const richnessFactor = mediaBoost * textFactor;

  // 3. 校园社交亲和度（关注、同班、同年级）— 匿名帖跳过真实作者社交关系加权，防止打分侧信道去匿名化
  const isAnon = tweet.is_anonymous === 1;
  const isSameClass =
    !isAnon &&
    !!(
      viewer &&
      author &&
      viewer.class_name &&
      author.class_name &&
      viewer.class_name === author.class_name
    );
  const isSameGrade =
    !isAnon &&
    !!(
      viewer &&
      author &&
      viewer.grade &&
      author.grade &&
      viewer.grade === author.grade
    );
  const affinity =
    1.0 +
    (!isAnon && isFollowed ? 0.18 : 0.0) +
    (isSameClass ? 0.12 : 0.0) +
    (isSameGrade ? 0.06 : 0.0);

  // 4. 常青精华分（面向低频发帖社区：极缓长尾衰减，让近 1~2 个月的神帖稳居前排）
  const evergreenEngRaw =
    likes * 3.0 + effectiveReplies * 5.0 + reposts * 4.5 + bookmarks * 6.5;
  const engMagnitude =
    Math.pow(Math.log1p(evergreenEngRaw), 1.45) * 6.0 + Math.sqrt(evergreenEngRaw) * 1.4;

  // 贝叶斯平滑互动率：发掘曝光少但赞评比极高的好帖
  const effectiveViews = Math.max(views, likes * 2);
  const bayesianEngRate =
    (likes + effectiveReplies * 1.8 + bookmarks * 2.0 + 1.2) / (effectiveViews + 28.0);
  const rateFactor = 0.75 + Math.min(1.15, bayesianEngRate * 3.8);

  // 极低时间权重衰减（120 天缓衰减、保底 0.72）：
  // 1~3 个月前的历史神帖几乎不受时间惩罚，新老用户只要没看过都能第一时间看到
  const evergreenDecay = 0.72 + 0.28 / Math.pow(1.0 + deltaDays / 120.0, 0.65);

  const evergreenScore =
    engMagnitude *
    rateFactor *
    richnessFactor *
    evergreenDecay *
    affinity *
    effectivePostMult *
    authorWeight;

  // 5. 实时活跃分（同样调低时间权重：近 14 天内重互动质量而非单纯拼发布早晚）
  let coldStartBonus: number;
  if (isWaterPost) {
    // 0 赞超短纯水帖不再空降 140 分毁首屏
    coldStartBonus = 1.0 / (1.0 + deltaHours * 2.0);
  } else if (hasMedia || textLen >= 25) {
    coldStartBonus = 16.0 / Math.pow(1.0 + deltaHours / 5.0, 1.25);
  } else {
    coldStartBonus = 8.0 / Math.pow(1.0 + deltaHours / 3.5, 1.3);
  }

  const recentEngRaw =
    likes * 3.5 + effectiveReplies * 4.5 + reposts * 4.5 + bookmarks * 5.0 + views * 0.03;
  // 按天（3 天阶梯、0.85 次方）温和衰减：2~5 天前的高赞图文热帖能稳赢 14 小时前的 1 赞平淡帖
  const recentEngScore =
    (2.0 + recentEngRaw * 1.8) / Math.pow(deltaDays / 3.0 + 1.0, 0.85);

  const freshScore =
    (coldStartBonus + recentEngScore) *
    richnessFactor *
    affinity *
    effectivePostMult *
    authorWeight;

  // 6. 精华池准入条件（过滤水帖与被管理员降权的水帖账号，除非单帖被管理员 5x+ 特批）
  const isEvergreenEligible =
    !isWaterPost &&
    (authorWeight >= 0.5 || rawPostMult >= 5.0) &&
    (likes >= 4 ||
      replies >= 3 ||
      bookmarks >= 1 ||
      rawPostMult >= 3.0 ||
      (hasMedia && likes >= 2) ||
      (textLen >= 50 && likes >= 2));

  const isFreshWindow = deltaDays <= 14.0;
  const combinedScore = Math.max(evergreenScore, freshScore);

  return {
    evergreenScore,
    freshScore,
    combinedScore,
    isEvergreenEligible,
    isFreshWindow,
    isWaterPost,
    hasMedia,
    textLen,
    authorWeight,
    effectivePostMult
  };
}

/**
 * 兼容旧导出签名：返回综合推荐分
 */
export function calculateRecommendationScore(
  tweet: TweetEntity,
  author: UserEntity | null,
  viewer?: UserEntity | null,
  isFollowed = false,
  _authorRankIndex = 1
): number {
  return scoreTweetForRecommendation(tweet, author, viewer, isFollowed).combinedScore;
}

/**
 * 从候选队列中挑选下一条符合「不重复 + 近 4 条不重作者 + 同屏渐进式作者多样性」的最优帖子
 * - 仅按当前信息流里“已经排出的次数”做渐进衰减（0.55^count），绝不误伤作者历史发帖数
 * - 这样每个作者的最强神帖都能 100% 拿满排位，同时防止单人在前 20 条霸屏 4~5 次
 */
function pickNextCandidate(
  queue: RankedFeedItem[],
  usedIds: Set<string>,
  placed: RankedFeedItem[],
  authorPlacedCount: Map<string, number>,
  options?: {
    authorWindow?: number;
    preferSubChannel?: boolean;
  }
): RankedFeedItem | null {
  const authorWindow = options?.authorWindow ?? 4;
  const recentAuthors = new Set<string>();
  const start = Math.max(0, placed.length - (authorWindow - 1));
  for (let i = start; i < placed.length; i++) {
    const aid = placed[i].tweet.author_id;
    if (aid) recentAuthors.add(aid);
  }

  let firstUnusedIdx = -1;
  let bestIdx = -1;
  let bestAdjustedScore = -1;
  let subChannelCandidateIdx = -1;
  let subChannelCandidateScore = -1;
  let scannedUnused = 0;
  const maxScan = 40;

  for (let i = 0; i < queue.length && scannedUnused < maxScan; i++) {
    const item = queue[i];
    if (usedIds.has(item.tweet.id)) continue;

    if (firstUnusedIdx < 0) {
      firstUnusedIdx = i;
    }

    const aid = item.tweet.author_id || '';
    const inRecentWindow = aid !== '' && recentAuthors.has(aid);
    const prevCount = aid ? authorPlacedCount.get(aid) || 0 : 0;
    // 当前榜单已出现过 N 次的作者按 0.55^N 温和让位给其他创作者（刷新看过后又恢复 100%）
    const diversityPenalty = Math.pow(0.55, prevCount) * (inRecentWindow ? 0.15 : 1.0);
    const adjustedScore = item.sortMetric * diversityPenalty;

    if (!inRecentWindow && adjustedScore > bestAdjustedScore) {
      bestAdjustedScore = adjustedScore;
      bestIdx = i;
    }

    // 多频道代表作微调：当首屏前几条全是默认频道时，提拔一条同档位的表白墙/交友/校园动态精华
    if (
      options?.preferSubChannel &&
      !inRecentWindow &&
      prevCount === 0 &&
      firstUnusedIdx >= 0
    ) {
      const ch = item.tweet.channel || 'recommend';
      if (ch !== 'recommend' && ch !== 'for-you') {
        const baseMetric = queue[firstUnusedIdx].sortMetric;
        if (item.sortMetric >= baseMetric * 0.5 && adjustedScore > subChannelCandidateScore) {
          subChannelCandidateScore = adjustedScore;
          subChannelCandidateIdx = i;
        }
      }
    }

    scannedUnused++;
  }

  const chosenIdx =
    subChannelCandidateIdx >= 0
      ? subChannelCandidateIdx
      : bestIdx >= 0
      ? bestIdx
      : firstUnusedIdx;
  if (chosenIdx < 0) return null;

  const chosen = queue[chosenIdx];
  usedIds.add(chosen.tweet.id);
  if (chosen.tweet.author_id) {
    authorPlacedCount.set(
      chosen.tweet.author_id,
      (authorPlacedCount.get(chosen.tweet.author_id) || 0) + 1
    );
  }
  return chosen;
}

/**
 * 7:3 黄金槽位混排器（针对所有未读帖子）
 * - 发帖人自己刚发的帖子（90s 内）永远置顶于 #1，保证发帖即时正反馈
 * - 其余未读帖子按 7 条高质常青精华 + 3 条近期活跃/探索新帖循环编排，同时执行 4 条窗口作者打散
 */
function buildUnseenHybridOrder(
  ownFresh: RankedFeedItem[],
  unseenAll: RankedFeedItem[],
  options: {
    allowChannelDiversity: boolean;
    seed?: number;
    extraShuffle: boolean;
  }
): RankedFeedItem[] {
  const { allowChannelDiversity, seed, extraShuffle } = options;

  const applyJitter = (score: number, tweetId: string): number => {
    if (seed === undefined) return score;
    const j = computeSeededJitter(seed, tweetId);
    // 常规下拉刷新 ±7% 温和波动；开启「强力换一批」时 ±22% 扩大探索
    return extraShuffle ? score * (0.82 + 0.44 * j) : score * (0.93 + 0.14 * j);
  };

  // 1. 构造常青精华队列
  const evergreenQueue: RankedFeedItem[] = unseenAll
    .filter((item) => item.breakdown.isEvergreenEligible)
    .map((item) => {
      const metric = applyJitter(item.breakdown.evergreenScore, `ev_${item.tweet.id}`);
      return {
        ...item,
        track: 'evergreen' as const,
        rankScore: Number(item.breakdown.evergreenScore.toFixed(4)),
        sortMetric: metric
      };
    })
    .sort((a, b) => {
      if (Math.abs(b.sortMetric - a.sortMetric) > 0.000001) return b.sortMetric - a.sortMetric;
      return b.tweet.created_at - a.tweet.created_at;
    });

  // 2. 构造近期活跃 & 优质探索队列（先近 14 天非水帖，再其余非水帖，纯短水帖垫底）
  const freshQueue: RankedFeedItem[] = unseenAll
    .map((item) => {
      const tierWeight = !item.breakdown.isWaterPost
        ? item.breakdown.isFreshWindow
          ? 1.0
          : 0.35
        : 0.05;
      const metric = applyJitter(item.breakdown.freshScore * tierWeight, `fr_${item.tweet.id}`);
      return {
        ...item,
        track: 'fresh' as const,
        rankScore: Number(item.breakdown.freshScore.toFixed(4)),
        sortMetric: metric
      };
    })
    .sort((a, b) => {
      // 硬隔离：在近期轨道中，非水帖优先于纯短水帖
      if (a.breakdown.isWaterPost !== b.breakdown.isWaterPost) {
        return a.breakdown.isWaterPost ? 1 : -1;
      }
      if (a.breakdown.isFreshWindow !== b.breakdown.isFreshWindow) {
        return a.breakdown.isFreshWindow ? -1 : 1;
      }
      if (Math.abs(b.sortMetric - a.sortMetric) > 0.000001) return b.sortMetric - a.sortMetric;
      return b.tweet.created_at - a.tweet.created_at;
    });

  const usedIds = new Set<string>();
  const authorPlacedCount = new Map<string, number>();
  const result: RankedFeedItem[] = [];

  // 先放自己刚发的帖子（90s 内）
  ownFresh.sort((a, b) => b.tweet.created_at - a.tweet.created_at);
  for (const item of ownFresh) {
    if (!usedIds.has(item.tweet.id)) {
      usedIds.add(item.tweet.id);
      if (item.tweet.author_id) {
        authorPlacedCount.set(
          item.tweet.author_id,
          (authorPlacedCount.get(item.tweet.author_id) || 0) + 1
        );
      }
      result.push(item);
    }
  }

  const targetTotal = usedIds.size + unseenAll.length;
  let slotIdx = 0;

  while (result.length < targetTotal) {
    const desiredTrack = SLOT_PATTERN_10[slotIdx % SLOT_PATTERN_10.length];
    const primaryQueue = desiredTrack === 'evergreen' ? evergreenQueue : freshQueue;
    const fallbackQueue = desiredTrack === 'evergreen' ? freshQueue : evergreenQueue;

    // 在主推荐流首屏第 5、第 8 位检查是否已有子频道代表作（表白墙/交友/校园动态）
    let preferSubChannel = false;
    if (allowChannelDiversity && desiredTrack === 'evergreen' && (slotIdx === 4 || slotIdx === 7)) {
      const hasSubChannelAlready = result.some((r) => {
        const ch = r.tweet.channel || 'recommend';
        return ch !== 'recommend' && ch !== 'for-you';
      });
      preferSubChannel = !hasSubChannelAlready;
    }

    let picked = pickNextCandidate(primaryQueue, usedIds, result, authorPlacedCount, {
      authorWindow: 4,
      preferSubChannel
    });
    if (!picked) {
      picked = pickNextCandidate(fallbackQueue, usedIds, result, authorPlacedCount, {
        authorWindow: 4,
        preferSubChannel: false
      });
    }
    if (!picked) break;

    result.push(picked);
    slotIdx++;
  }

  return result;
}

/**
 * 纯函数核心排榜器（生产接口与离线真实数据仿真共用同一份实现）
 */
export function buildHybridRankedFeed(input: {
  candidates: TweetEntity[];
  authorMap: Map<string, UserEntity>;
  viewer: UserEntity | null;
  viewerUid: string;
  followingSet: Set<string>;
  impressionMap: Map<string, FeedImpressionRecord>;
  isDiscoveryFeed: boolean;
  channel?: string;
  forceRefresh?: boolean;
  seed?: number;
  extraShuffle?: boolean;
  now?: number;
}): RankedFeedItem[] {
  const {
    candidates,
    authorMap,
    viewer,
    viewerUid,
    followingSet,
    impressionMap,
    isDiscoveryFeed,
    channel,
    forceRefresh,
    seed,
    extraShuffle = false,
    now = Date.now()
  } = input;

  // 非发现流（个人主页 / 站内搜索）：保留完整可见帖，不做已读沉底、不隐藏 0x 作者权重帖
  if (!isDiscoveryFeed) {
    const nonDiscovery: RankedFeedItem[] = [];
    for (const cand of candidates) {
      if (cand.parent_id) continue;
      if (isTweetHiddenForYhf(cand)) continue;
      if (cand.traffic_multiplier != null && cand.traffic_multiplier <= 0) continue;
      const author = authorMap.get(cand.author_id) || null;
      const isFollowed = followingSet.has(cand.author_id);
      if (!canViewerSeeTweet(cand, author, viewer, isFollowed)) continue;

      const breakdown = scoreTweetForRecommendation(cand, author, viewer, isFollowed, now);
      nonDiscovery.push({
        tweet: cand,
        rankScore: Number(breakdown.combinedScore.toFixed(4)),
        sortMetric: breakdown.combinedScore,
        track: 'evergreen',
        breakdown
      });
    }
    nonDiscovery.sort((a, b) => {
      if (Math.abs(b.sortMetric - a.sortMetric) > 0.000001) return b.sortMetric - a.sortMetric;
      return b.tweet.created_at - a.tweet.created_at;
    });
    return nonDiscovery;
  }

  // 发现流（为你推荐 / 各子频道 / 探索页）：
  // 1) 未读帖子进入 Bucket 0（7:3 常青精华 + 近期活跃混排）
  // 2) 看过 1 次未点击进入 Bucket 1（自动排在所有未读帖子后面）
  // 3) 看过多次或点击过进入 Bucket 2（排在最后）
  const ownFresh: RankedFeedItem[] = [];
  const unseenAll: RankedFeedItem[] = [];
  const bucket1LightSeen: RankedFeedItem[] = [];
  const bucket2DeepSeen: RankedFeedItem[] = [];

  for (const cand of candidates) {
    if (cand.parent_id) continue;
    if (isTweetHiddenForYhf(cand)) continue;
    if (cand.traffic_multiplier != null && cand.traffic_multiplier <= 0) continue;
    if ((cand.visibility || 'public') === 'self' && cand.author_id !== viewerUid) continue;

    const author = authorMap.get(cand.author_id) || null;
    if (author?.is_banned === 1) continue;

    // 用户级推荐权重为 0：该账号帖子不进他人推荐流（本人仍可见）
    const authorWeight =
      author?.traffic_weight != null ? Number(author.traffic_weight) : 1.0;
    if (authorWeight <= 0 && cand.author_id !== viewerUid) continue;

    const isFollowed = followingSet.has(cand.author_id);
    if (!canViewerSeeTweet(cand, author, viewer, isFollowed)) continue;

    const breakdown = scoreTweetForRecommendation(cand, author, viewer, isFollowed, now);
    if (breakdown.combinedScore <= 0 && cand.author_id !== viewerUid) continue;

    const imp = impressionMap.get(cand.id);
    const isJustCreatedBySelf =
      !forceRefresh &&
      viewerUid !== '' &&
      cand.author_id === viewerUid &&
      now - cand.created_at < 90_000 &&
      (!imp || imp.seenCount <= 1);

    if (isJustCreatedBySelf) {
      ownFresh.push({
        tweet: cand,
        rankScore: Number((breakdown.combinedScore + 1000).toFixed(4)),
        sortMetric: breakdown.combinedScore + 1000,
        track: 'own_fresh',
        breakdown
      });
    } else if (!imp) {
      unseenAll.push({
        tweet: cand,
        rankScore: Number(breakdown.combinedScore.toFixed(4)),
        sortMetric: breakdown.combinedScore,
        track: breakdown.isEvergreenEligible ? 'evergreen' : 'fresh',
        breakdown
      });
    } else {
      // 已看过的内容自动往后排，同时保留精品优先与冷却回流
      const baseQuality = Math.max(breakdown.evergreenScore, breakdown.freshScore * 0.8);
      const minutesSinceSeen = Math.max(0.05, (now - imp.lastSeenAt) / 60_000);
      const cooldownRecovery = Math.min(2.5, Math.log1p(minutesSinceSeen / 20.0));
      const jitterFactor =
        seed !== undefined
          ? (extraShuffle ? 0.65 + 0.7 * computeSeededJitter(seed, cand.id) : 0.9 + 0.2 * computeSeededJitter(seed, cand.id))
          : 1.0;

      if (!imp.clicked && imp.seenCount <= 1) {
        bucket1LightSeen.push({
          tweet: cand,
          rankScore: Number((baseQuality * 0.12).toFixed(4)),
          sortMetric:
            (0.25 + Math.log1p(baseQuality) * 0.65) * (0.08 + cooldownRecovery) * jitterFactor,
          track: 'light_seen',
          breakdown
        });
      } else {
        const fatigueDivisor = Math.pow(imp.seenCount + (imp.clicked ? 2.0 : 0), 1.35);
        bucket2DeepSeen.push({
          tweet: cand,
          rankScore: Number((baseQuality * 0.03).toFixed(4)),
          sortMetric:
            ((0.15 + Math.log1p(baseQuality) * 0.45) * (0.04 + cooldownRecovery) * jitterFactor) /
            fatigueDivisor,
          track: 'deep_seen',
          breakdown
        });
      }
    }
  }

  const unseenOrdered = buildUnseenHybridOrder(ownFresh, unseenAll, {
    allowChannelDiversity: !channel,
    seed,
    extraShuffle
  });

  const sortByMetricDesc = (a: RankedFeedItem, b: RankedFeedItem) => {
    if (Math.abs(b.sortMetric - a.sortMetric) > 0.000001) {
      return b.sortMetric - a.sortMetric;
    }
    return b.tweet.created_at - a.tweet.created_at;
  };

  bucket1LightSeen.sort(sortByMetricDesc);
  bucket2DeepSeen.sort(sortByMetricDesc);

  return [
    ...unseenOrdered,
    ...declusterSameAuthor(bucket1LightSeen, 3),
    ...declusterSameAuthor(bucket2DeepSeen, 3)
  ];
}

/**
 * 组装与打分 "For you" 推荐流
 * - 全员默认启用：7:3（常青精华 + 近期活跃）黄金混排 + 看过的内容自动往后排 + 作者防刷屏打散 + 用户级权重调控
 * - reduceDuplicate = true 时在刷新时叠加更强的随机轮换力度（换一批）
 */
export async function getForYouFeed(params: FeedQueryParams): Promise<string> {
  const limit = Math.min(params.limit || 25, 100);
  const offset = Math.max(0, params.offset || 0);
  const cursor = params.offset !== undefined ? undefined : params.cursor;
  const authorId = params.authorId;
  const channel =
    params.channel && params.channel !== 'recommend' && params.channel !== 'for-you'
      ? params.channel
      : '';
  const searchQuery = params.searchQuery ? params.searchQuery.trim() : '';
  const viewerUid = params.viewerUid || '';
  const locale = params.locale || 'zh';

  const viewer = viewerUid ? findUserByUid(viewerUid) : null;
  const isDiscoveryFeed = !authorId && !searchQuery;
  const extraShuffle =
    isDiscoveryFeed &&
    (params.reduceDuplicate !== undefined
      ? Boolean(params.reduceDuplicate)
      : viewer?.reduce_duplicate_recs === 1);

  const now = Date.now();
  const seed =
    typeof params.seed === 'number' && Number.isFinite(params.seed) ? params.seed : undefined;
  const sessionTs =
    typeof params.sessionTs === 'number' && params.sessionTs > 0 ? params.sessionTs : undefined;
  const clientSeenIds = Array.isArray(params.clientSeenIds) ? params.clientSeenIds : [];

  // 非发现流（个人主页或搜索）：走轻量短缓存
  if (!isDiscoveryFeed) {
    const excludeAnonymous = Boolean(authorId && authorId !== viewerUid);
    const yhfTag = isYhfBotHidden() ? 'yhfoff' : 'yhfon';
    const cacheKey = `for-you_query_${yhfTag}_${channel || 'all'}_${limit}_${offset}_${cursor || ''}_${authorId || ''}_${excludeAnonymous ? 'noanon' : 'all'}_${searchQuery}_${viewerUid || 'anon'}`;

    const cached = !params.forceRefresh ? publicFeedCache.get(cacheKey) : undefined;
    if (cached && now - cached.timestamp < 3000) {
      return cached.jsonStr;
    }

    let p = !params.forceRefresh ? inflightFeedPromises.get(cacheKey) : undefined;
    if (!p) {
      p = (async () => {
        const candidates = listTimelineTweets({
          cursor,
          limit: 2000,
          authorId,
          viewerUid: viewerUid || undefined,
          excludeAnonymous,
          channel: channel || undefined,
          searchQuery: searchQuery || undefined,
          onlyTopLevel: true
        }).filter((c) => !(excludeAnonymous && c.is_anonymous === 1));
        const candAuthorUids = Array.from(new Set(candidates.map((c) => c.author_id)));
        const authorMap = findUsersMapByUids(candAuthorUids);
        const followingSet = new Set<string>(viewerUid ? getFollowingUids(viewerUid) : []);

        const ranked = buildHybridRankedFeed({
          candidates,
          authorMap,
          viewer,
          viewerUid,
          followingSet,
          impressionMap: new Map(),
          isDiscoveryFeed: false,
          channel,
          forceRefresh: params.forceRefresh,
          now
        });

        const totalCount = ranked.length;
        const selected = ranked.slice(offset, offset + limit);
        const interactionMap = getBatchInteractions(
          viewerUid,
          selected.map((s) => s.tweet.id)
        );
        const formattedPosts = selected.map(({ tweet, rankScore }) => {
          const author = authorMap.get(tweet.author_id) || null;
          const interactions = interactionMap.get(tweet.id) || {
            liked: false,
            reposted: false,
            bookmarked: false
          };
          return maskTweetToDTO(tweet, author, interactions, locale, rankScore, viewerUid);
        });

        const nextCursor =
          formattedPosts.length > 0 ? formattedPosts[formattedPosts.length - 1].createdAt : null;
        const hasMore = offset + formattedPosts.length < totalCount;
        const nextOffset = hasMore ? offset + formattedPosts.length : null;

        const nonDiscoveryResult: FeedResult = {
          success: true,
          posts: formattedPosts,
          nextCursor,
          nextOffset,
          totalCount,
          hasMore
        };
        const jsonStr = JSON.stringify(nonDiscoveryResult);
        publicFeedCache.set(cacheKey, { timestamp: Date.now(), jsonStr });
        return jsonStr;
      })();
      inflightFeedPromises.set(cacheKey, p);
    }

    try {
      return await p;
    } finally {
      inflightFeedPromises.delete(cacheKey);
    }
  }

  // 发现流：记录前端刚上报的已看列表（全员生效）
  if (viewerUid && clientSeenIds.length > 0 && (offset === 0 || params.forceRefresh)) {
    recordBatchImpressions(viewerUid, clientSeenIds);
  }

  const fetchLimit = 2000;
  const yhfPoolTag = isYhfBotHidden() ? 'yhfoff' : 'yhfon';
  const poolKey = `pool_${yhfPoolTag}_${channel || 'all'}_${cursor || ''}`;
  let candidates: TweetEntity[];
  let authorMap: Map<string, UserEntity>;

  const cachedPool = !cursor ? getCachedCandidatePool(poolKey) : undefined;
  if (cachedPool) {
    candidates = cachedPool.candidates;
    authorMap = cachedPool.authorMap;
  } else {
    candidates = listTimelineTweets({
      cursor,
      limit: fetchLimit,
      channel: channel || undefined,
      onlyTopLevel: true
    });
    const candAuthorUids = Array.from(new Set(candidates.map((c) => c.author_id)));
    authorMap = findUsersMapByUids(candAuthorUids);
    if (!cursor) {
      setCachedCandidatePool(poolKey, candidates, authorMap);
    }
  }

  const followingSet = new Set<string>(viewerUid ? getFollowingUids(viewerUid) : []);
  const impressionMap: Map<string, FeedImpressionRecord> = getUserFeedImpressions(
    viewerUid,
    offset > 0 ? sessionTs : undefined
  );

  if (clientSeenIds.length > 0) {
    for (const rawId of clientSeenIds) {
      const tid = typeof rawId === 'string' ? rawId.trim() : '';
      if (!tid) continue;
      if (!impressionMap.has(tid)) {
        impressionMap.set(tid, {
          seenCount: 1,
          firstSeenAt: now,
          lastSeenAt: now,
          clicked: false
        });
      }
    }
  }

  const finalRanked = buildHybridRankedFeed({
    candidates,
    authorMap,
    viewer,
    viewerUid,
    followingSet,
    impressionMap,
    isDiscoveryFeed: true,
    channel,
    forceRefresh: params.forceRefresh,
    seed,
    extraShuffle,
    now
  });

  const totalCount = finalRanked.length;
  const selected = finalRanked.slice(offset, offset + limit);
  const tweetIds = selected.map((s) => s.tweet.id);
  const interactionMap = getBatchInteractions(viewerUid, tweetIds);

  const formattedPosts = selected.map(({ tweet, rankScore }) => {
    const author = authorMap.get(tweet.author_id) || null;
    const interactions = interactionMap.get(tweet.id) || {
      liked: false,
      reposted: false,
      bookmarked: false
    };
    return maskTweetToDTO(tweet, author, interactions, locale, rankScore, viewerUid);
  });

  const nextCursor =
    formattedPosts.length > 0 ? formattedPosts[formattedPosts.length - 1].createdAt : null;
  const hasMore = offset + formattedPosts.length < totalCount;
  const nextOffset = hasMore ? offset + formattedPosts.length : null;

  const result: FeedResult = {
    success: true,
    posts: formattedPosts,
    nextCursor,
    nextOffset,
    totalCount,
    hasMore
  };

  return JSON.stringify(result);
}

/**
 * 组装 "Following" 关注流 (严格按时间倒序，仅展示主帖，支持 Offset 分页)
 */
export async function getFollowingFeed(params: FeedQueryParams): Promise<string> {
  const limit = Math.min(params.limit || 40, 500);
  const offset = Math.max(0, params.offset || 0);
  const cursor = params.offset !== undefined ? undefined : params.cursor;
  const viewerUid = params.viewerUid || '';
  const locale = params.locale || 'zh';

  const yhfFollowTag = isYhfBotHidden() ? 'yhfoff' : 'yhfon';
  const cacheKey = `following_${yhfFollowTag}_${limit}_${offset}_${cursor || ''}_${viewerUid || 'anon'}`;
  const now = Date.now();

  const cached = !params.forceRefresh ? publicFeedCache.get(cacheKey) : undefined;
  if (cached && now - cached.timestamp < 5000) {
    return cached.jsonStr;
  }

  let p = !params.forceRefresh ? inflightFeedPromises.get(cacheKey) : undefined;
  if (!p) {
    p = (async () => {
      let rawTweets: TweetEntity[] = [];
      const fetchLimit = 2000;

      if (viewerUid) {
        const followingUids = getFollowingUids(viewerUid);
        if (followingUids.length === 0) {
          const emptyResult: FeedResult = {
            success: true,
            posts: [],
            nextCursor: null,
            nextOffset: null,
            totalCount: 0,
            hasMore: false
          };
          const jsonStr = JSON.stringify(emptyResult);
          publicFeedCache.set(cacheKey, { timestamp: Date.now(), jsonStr });
          return jsonStr;
        }

        rawTweets = listTimelineTweets({
          cursor,
          limit: fetchLimit,
          followingUids,
          onlyTopLevel: true,
          excludeAnonymous: true
        });
      } else {
        rawTweets = listTimelineTweets({
          cursor,
          limit: fetchLimit,
          onlyTopLevel: true,
          excludeAnonymous: true
        });
      }

      const viewer = viewerUid ? findUserByUid(viewerUid) : null;
      const authorUids = Array.from(new Set(rawTweets.map((t) => t.author_id)));
      const authorMap = findUsersMapByUids(authorUids);
      const visibleTweets = rawTweets.filter((t) => {
        if (t.parent_id) return false;
        if (t.is_anonymous === 1) return false;
        if (isTweetHiddenForYhf(t)) return false;
        if ((t.visibility || 'public') === 'self' && t.author_id !== viewerUid) return false;
        const author = authorMap.get(t.author_id) || null;
        if (author?.is_banned === 1) return false;
        return canViewerSeeTweet(t, author, viewer, true);
      });

      const totalCount = visibleTweets.length;
      const selectedTweets = visibleTweets.slice(offset, offset + limit);
      const interactionMap = getBatchInteractions(
        viewerUid,
        selectedTweets.map((t) => t.id)
      );

      const formattedPosts = selectedTweets.map((tweet) => {
        const author = authorMap.get(tweet.author_id) || null;
        const interactions = interactionMap.get(tweet.id) || {
          liked: false,
          reposted: false,
          bookmarked: false
        };
        return maskTweetToDTO(tweet, author, interactions, locale, undefined, viewerUid);
      });

      const nextCursor =
        formattedPosts.length > 0 ? formattedPosts[formattedPosts.length - 1].createdAt : null;
      const hasMore = offset + formattedPosts.length < totalCount;
      const nextOffset = hasMore ? offset + formattedPosts.length : null;

      const result: FeedResult = {
        success: true,
        posts: formattedPosts,
        nextCursor,
        nextOffset,
        totalCount,
        hasMore
      };

      const jsonStr = JSON.stringify(result);
      publicFeedCache.set(cacheKey, { timestamp: Date.now(), jsonStr });
      return jsonStr;
    })();

    inflightFeedPromises.set(cacheKey, p);
  }

  try {
    return await p;
  } finally {
    inflightFeedPromises.delete(cacheKey);
  }
}
