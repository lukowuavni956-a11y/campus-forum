import Link from 'next/link';
import { UserAvatar } from '@components/user/user-avatar';
import { FollowButton } from '@components/ui/follow-button';
import {
  setSavedHomeScrollY,
  clearFeedScrollSnapshot
} from '@lib/scroll-restoration';
import { UserTooltip } from './user-tooltip';
import { UserName } from './user-name';
import { UserFollowing } from './user-following';
import { UserUsername } from './user-username';
import type { User } from '@lib/types/user';

type UserCardProps = User & {
  modal?: boolean;
  follow?: boolean;
};

export function UserCard(user: UserCardProps): JSX.Element {
  const { id, bio, name, modal, follow, username, verified, verifiedType, photoURL } = user;

  return (
    <Link href={`/user/${username}`} scroll={false}>
      <a
        onClick={() => {
          if (typeof window !== 'undefined' && username) {
            const path = window.location.pathname;
            if ((path === '/home' || path === '/') && window.scrollY > 0) {
              setSavedHomeScrollY(window.scrollY);
            }
            clearFeedScrollSnapshot(`/user/${username}`);
          }
        }}
        className='accent-tab hover-animation grid grid-cols-[auto,minmax(0,1fr)] gap-3 px-4
                   py-3 hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
      >
        <UserTooltip avatar {...user} modal={modal}>
          <UserAvatar src={photoURL} alt={name} username={username} />
        </UserTooltip>
        <div className='flex min-w-0 flex-col gap-1'>
          <div className='flex min-w-0 items-center justify-between gap-2'>
            <div className='flex min-w-0 flex-1 flex-col justify-center'>
              <UserTooltip {...user} modal={modal}>
                <UserName
                  className='-mb-0.5'
                  name={name}
                  username={username}
                  verified={verified}
                  verifiedType={verifiedType}
                />
              </UserTooltip>
              <div className='flex min-w-0 flex-wrap items-center gap-1 text-light-secondary dark:text-dark-secondary'>
                <UserTooltip {...user} modal={modal}>
                  <UserUsername username={username} />
                </UserTooltip>
                <UserFollowing userTargetId={id} />
              </div>
            </div>
            <div className='shrink-0'>
              <FollowButton userTargetId={id} userTargetUsername={username} />
            </div>
          </div>
          {follow && bio && <p className='whitespace-normal break-words'>{bio}</p>}
        </div>
      </a>
    </Link>
  );
}
