// src/lib/channels.ts
import type { IconName } from '@components/ui/hero-icon';

export type PostChannelId =
  | 'recommend'
  | 'campus_news'
  | 'make_friends'
  | 'confession_wall';

export interface PostChannelConfig {
  id: PostChannelId;
  labelZh: string;
  tabLabelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
  icon: IconName;
  pillClass: string;
}

export const POST_CHANNELS: readonly PostChannelConfig[] = [
  {
    id: 'recommend',
    labelZh: '推荐页',
    tabLabelZh: '为你推荐',
    labelEn: 'For You',
    descZh: '全校综合推荐流，默认展示在主页推荐',
    descEn: 'Main campus recommendation feed',
    icon: 'SparklesIcon',
    pillClass: 'bg-[#1D9BF0]/10 text-[#1D9BF0]'
  },
  {
    id: 'campus_news',
    labelZh: '校园新闻',
    tabLabelZh: '校园新闻',
    labelEn: 'Campus News',
    descZh: '校园热点资讯、社团活动与通知速递（同步进入推荐页）',
    descEn: 'Campus news, events & announcements',
    icon: 'NewspaperIcon',
    pillClass: 'bg-[#1D9BF0]/15 text-[#1D9BF0]'
  },
  {
    id: 'make_friends',
    labelZh: '扩列',
    tabLabelZh: '扩列',
    labelEn: 'Connect',
    descZh: '认识新同学、寻找自习搭子与兴趣同好（同步进入推荐页）',
    descEn: 'Meet classmates & find hobby buddies',
    icon: 'UserPlusIcon',
    pillClass: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
  },
  {
    id: 'confession_wall',
    labelZh: '表白墙',
    tabLabelZh: '表白墙',
    labelEn: 'Confession Wall',
    descZh: '心动表白、校园捞人与暖心树洞（同步进入推荐页）',
    descEn: 'Campus crushes, shoutouts & confessions',
    icon: 'HeartIcon',
    pillClass: 'bg-pink-500/15 text-pink-600 dark:text-pink-400'
  }
];

export type SubChannelId = Exclude<PostChannelId, 'recommend'>;

export const SUB_CHANNELS = POST_CHANNELS.filter(
  (c): c is PostChannelConfig & { id: SubChannelId } => c.id !== 'recommend'
);

export const VALID_CHANNEL_IDS: readonly PostChannelId[] = [
  'recommend',
  'campus_news',
  'make_friends',
  'confession_wall'
];

export function normalizePostChannel(raw: unknown): PostChannelId {
  if (typeof raw === 'string' && VALID_CHANNEL_IDS.includes(raw as PostChannelId)) {
    return raw as PostChannelId;
  }
  return 'recommend';
}

export function getChannelConfig(channelId: unknown): PostChannelConfig {
  const norm = normalizePostChannel(channelId);
  return POST_CHANNELS.find((c) => c.id === norm) || POST_CHANNELS[0];
}

const PINNED_CHANNELS_STORAGE_KEY = 'xcampus_pinned_channels_v1';
const DEFAULT_PINNED_CHANNELS: PostChannelId[] = [
  'campus_news',
  'make_friends',
  'confession_wall'
];

let activeComposerDefaultChannel: PostChannelId = 'recommend';

export function setActiveComposerDefaultChannel(ch: PostChannelId): void {
  activeComposerDefaultChannel = normalizePostChannel(ch);
}

export function getActiveComposerDefaultChannel(): PostChannelId {
  return activeComposerDefaultChannel;
}

export function readPinnedSubChannels(): PostChannelId[] {
  if (typeof window === 'undefined') return DEFAULT_PINNED_CHANNELS;
  try {
    const raw = window.localStorage.getItem(PINNED_CHANNELS_STORAGE_KEY);
    if (!raw) return DEFAULT_PINNED_CHANNELS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_PINNED_CHANNELS;
    return parsed.filter(
      (id): id is PostChannelId =>
        id !== 'recommend' && VALID_CHANNEL_IDS.includes(id as PostChannelId)
    );
  } catch {
    return DEFAULT_PINNED_CHANNELS;
  }
}

export function writePinnedSubChannels(channels: PostChannelId[]): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = Array.from(
      new Set(
        channels.filter(
          (id): id is PostChannelId =>
            id !== 'recommend' && VALID_CHANNEL_IDS.includes(id)
        )
      )
    );
    window.localStorage.setItem(PINNED_CHANNELS_STORAGE_KEY, JSON.stringify(clean));
  } catch {}
}
