import cn from 'clsx';
import { AnimatePresence, motion } from 'framer-motion';
import { StatsEmpty } from '@components/tweet/stats-empty';
import { UserCardSkeletonList } from '@components/ui/skeleton';
import { variants } from '@components/user/user-header';
import { UserCard } from './user-card';
import type { User } from '@lib/types/user';
import type { StatsType } from '@components/view/view-tweet-stats';
import type { StatsEmptyProps } from '@components/tweet/stats-empty';

type FollowType = 'following' | 'followers' | 'mutual';

type CombinedTypes = StatsType | FollowType;

type UserCardsProps = {
  data: User[] | null;
  type: CombinedTypes;
  follow?: boolean;
  loading: boolean;
};

type NoStatsData = Record<CombinedTypes, StatsEmptyProps>;

const allNoStatsData: Readonly<NoStatsData> = {
  retweets: {
    title: '暂无转发记录',
    imageData: { src: '/assets/no-retweets.png', alt: 'No retweets' },
    description: '转发感兴趣的校园动态后，记录将会显示在这里。'
  },
  likes: {
    title: '暂无喜欢记录',
    imageData: { src: '/assets/no-likes.png', alt: 'No likes' },
    description: '为你喜欢的帖子点赞后，将会显示在这里。'
  },
  following: {
    title: '暂未关注任何用户',
    description: '关注校园同学或官方账号后，他们将会显示在你的正在关注列表中。'
  },
  followers: {
    title: '暂时还没有关注者',
    imageData: { src: '/assets/no-followers.png', alt: 'No followers' },
    description: '当有其他同学关注该账号时，他们将会显示在这里。'
  },
  mutual: {
    title: '暂无互相关注的好友',
    imageData: { src: '/assets/no-followers.png', alt: 'No mutuals' },
    description: '当你与其他校园同学彼此关注后，你们的互相关注关系将会汇总显示在这里。'
  }
};

export function UserCards({
  data,
  type,
  follow,
  loading
}: UserCardsProps): JSX.Element {
  const noStatsData = allNoStatsData[type];
  const modal = ['retweets', 'likes'].includes(type);

  return (
    <section
      className={cn(
        modal && 'h-full overflow-y-auto [&>div:first-child>a]:mt-[52px]'
      )}
    >
      {loading ? (
        <div className={cn(modal && 'mt-[52px]')}>
          <UserCardSkeletonList count={5} compact={modal} />
        </div>
      ) : (
        <AnimatePresence mode='popLayout'>
          {data?.length ? (
            data.map((userData) => (
              <motion.div layout='position' key={userData.id} {...variants}>
                <UserCard {...userData} follow={follow} modal={modal} />
              </motion.div>
            ))
          ) : (
            <StatsEmpty {...noStatsData} modal={modal} />
          )}
        </AnimatePresence>
      )}
    </section>
  );
}
