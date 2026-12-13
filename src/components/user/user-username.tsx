import Link from 'next/link';
import cn from 'clsx';
import {
  setSavedHomeScrollY,
  clearFeedScrollSnapshot
} from '@lib/scroll-restoration';

type UserUsernameProps = {
  username: string;
  className?: string;
  disableLink?: boolean;
};

export function UserUsername({
  username,
  className,
  disableLink
}: UserUsernameProps): JSX.Element {
  return (
    <Link href={`/user/${username}`} scroll={false}>
      <a
        onClick={(e) => {
          if (!disableLink && username) {
            e.stopPropagation();
            if (typeof window !== 'undefined') {
              const path = window.location.pathname;
              if ((path === '/home' || path === '/') && window.scrollY > 0) {
                setSavedHomeScrollY(window.scrollY);
              }
              clearFeedScrollSnapshot(`/user/${username}`);
            }
          }
        }}
        className={cn(
          'inline-flex max-w-full items-center truncate leading-5 text-light-secondary dark:text-dark-secondary',
          className,
          disableLink && 'pointer-events-none'
        )}
        tabIndex={-1}
      >
        @{username}
      </a>
    </Link>
  );
}
