import { motion } from 'framer-motion';
import cn from 'clsx';
import { variants } from '@components/user/user-header';
import { useI18n } from '@lib/i18n';
import { UserNavLink } from './user-nav-link';

type UserNavProps = {
  follow?: boolean;
};

export function UserNav({ follow }: UserNavProps): JSX.Element {
  const { isZh } = useI18n();

  const allNavs = [
    [
      { name: isZh ? '帖子' : 'Posts', path: '' },
      { name: isZh ? '回复' : 'Replies', path: 'with_replies' },
      { name: isZh ? '媒体' : 'Media', path: 'media' },
      { name: isZh ? '喜欢' : 'Likes', path: 'likes' },
      { name: isZh ? '收藏' : 'Bookmarks', path: 'bookmarks' }
    ],
    [
      { name: isZh ? '正在关注' : 'Following', path: 'following' },
      { name: isZh ? '关注者' : 'Followers', path: 'followers' },
      { name: isZh ? '互相关注' : 'Mutual', path: 'mutual' }
    ]
  ] as const;

  const userNav = allNavs[+!!follow];

  return (
    <motion.nav
      className={cn(
        `hover-animation flex justify-between overflow-x-auto overflow-y-hidden no-scrollbar
         border-b border-light-border dark:border-dark-border`,
        follow && 'mt-1 mb-0.5'
      )}
      {...variants}
      exit={undefined}
    >
      {userNav.map(({ name, path }) => (
        <UserNavLink name={name} path={path} key={path} />
      ))}
    </motion.nav>
  );
}
