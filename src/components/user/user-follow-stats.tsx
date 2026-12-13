/* eslint-disable react-hooks/exhaustive-deps */

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useI18n } from '@lib/i18n';
import { NumberStats } from '@components/tweet/number-stats';
import type { User } from '@lib/types/user';

type UserFollowStatsProps = Pick<User, 'following' | 'followers'>;
type Stats = [string, string, number, number];

export function UserFollowStats({
  following = [],
  followers = []
}: UserFollowStatsProps): JSX.Element {
  const { isZh } = useI18n();
  const safeFollowing = Array.isArray(following) ? following : [];
  const safeFollowers = Array.isArray(followers) ? followers : [];

  const totalFollowing = safeFollowing.length;
  const totalFollowers = safeFollowers.length;
  const totalMutual = useMemo(() => {
    const followerSet = new Set(safeFollowers);
    return safeFollowing.filter((uid) => followerSet.has(uid)).length;
  }, [safeFollowing, safeFollowers]);

  const [{ currentFollowers, currentFollowing, currentMutual }, setCurrentStats] = useState({
    currentFollowing: totalFollowing,
    currentFollowers: totalFollowers,
    currentMutual: totalMutual
  });

  useEffect(() => {
    setCurrentStats({
      currentFollowing: totalFollowing,
      currentFollowers: totalFollowers,
      currentMutual: totalMutual
    });
  }, [totalFollowing, totalFollowers, totalMutual]);

  const followingMove = useMemo(
    () => (totalFollowing > currentFollowing ? -25 : 25),
    [totalFollowing]
  );

  const followersMove = useMemo(
    () => (totalFollowers > currentFollowers ? -25 : 25),
    [totalFollowers]
  );

  const mutualMove = useMemo(
    () => (totalMutual > currentMutual ? -25 : 25),
    [totalMutual]
  );

  const {
    query: { id }
  } = useRouter();

  const userPath = `/user/${id as string}`;

  const allStats: Readonly<Stats[]> = [
    [isZh ? '正在关注' : 'Following', `${userPath}/following`, followingMove, currentFollowing],
    [isZh ? '关注者' : 'Follower', `${userPath}/followers`, followersMove, currentFollowers],
    [isZh ? '互相关注' : 'Mutual', `${userPath}/mutual`, mutualMove, currentMutual]
  ];

  return (
    <div
      className='flex flex-wrap gap-4 text-light-secondary dark:text-dark-secondary
                 [&>a>div]:font-bold [&>a>div]:text-light-primary 
                 dark:[&>a>div]:text-dark-primary'
    >
      {allStats.map(([title, link, move, stats], index) => (
        <Link href={link} key={link}>
          <a
            className='hover-animation mt-0.5 mb-[3px] flex h-4 items-center gap-1 border-b 
                       border-b-transparent outline-none hover:border-b-light-primary 
                       focus-visible:border-b-light-primary dark:hover:border-b-dark-primary
                       dark:focus-visible:border-b-dark-primary'
          >
            <NumberStats move={move} stats={stats} alwaysShowStats />
            <p>{!isZh && index === 1 && stats > 1 ? `${title}s` : title}</p>
          </a>
        </Link>
      ))}
    </div>
  );
}
