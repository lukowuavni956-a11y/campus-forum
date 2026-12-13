// src/components/user/user-header.tsx
import { useRouter } from 'next/router';
import { AnimatePresence, motion } from 'framer-motion';
import { useUser } from '@lib/context/user-context';
import { useI18n } from '@lib/i18n';
import { isPlural } from '@lib/utils';
import { SkeletonBone } from '@components/ui/skeleton';
import { UserName } from './user-name';
import type { Variants } from 'framer-motion';

export const variants: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.4 } },
  exit: { opacity: 0, transition: { duration: 0.2 } }
};

export function UserHeader(): JSX.Element {
  const {
    pathname,
    query: { id }
  } = useRouter();

  const { user, loading } = useUser();
  const { isZh } = useI18n();

  const totalTweets = user?.totalTweets ?? 0;
  const totalPhotos = user?.totalPhotos ?? 0;

  const currentPage = pathname.split('/').pop() ?? '';

  const isInTweetPage = ['[id]', 'with_replies'].includes(currentPage);
  const isInFollowPage = ['following', 'followers', 'mutual'].includes(currentPage);

  return (
    <AnimatePresence mode='popLayout'>
      {loading ? (
        <motion.div
          className='-mb-1 flex flex-col gap-1.5'
          {...variants}
          key='loading'
        >
          <SkeletonBone className='-mt-0.5 h-5 w-28 rounded-md' />
          <SkeletonBone className='h-3.5 w-14 rounded-md opacity-75' />
        </motion.div>
      ) : !user ? (
        <motion.h2 className='text-xl font-bold' {...variants} key='not-found'>
          {isInFollowPage ? `@${id as string}` : isZh ? '用户' : 'User'}
        </motion.h2>
      ) : (
        <motion.div className='-mb-1 truncate' {...variants} key='found'>
          <UserName
            tag='h2'
            name={user.name}
            className='-mt-1 text-xl'
            iconClassName='w-6 h-6'
            verified={user.verified}
            verifiedType={user.verifiedType}
          />
          <p className='text-xs text-light-secondary dark:text-dark-secondary'>
            {isInFollowPage
              ? `@${user.username}`
              : isInTweetPage
              ? isZh
                ? `${totalTweets} 条帖子`
                : totalTweets
                ? `${totalTweets} ${`Tweet${isPlural(totalTweets)}`}`
                : 'No Tweet'
              : currentPage === 'media'
              ? isZh
                ? '媒体动态'
                : totalPhotos
                ? `${totalPhotos} Photo${isPlural(totalPhotos)}`
                : 'No Photo'
              : isZh
              ? `@${user.username}`
              : ''}
          </p>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
