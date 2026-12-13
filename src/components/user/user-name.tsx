import cn from 'clsx';
import Link from 'next/link';
import { VerifiedBadge } from '@components/ui/verified-badge';
import {
  setSavedHomeScrollY,
  clearFeedScrollSnapshot
} from '@lib/scroll-restoration';
import type { VerifiedType } from '@lib/types/user';

type UserNameProps = {
  tag?: keyof JSX.IntrinsicElements;
  name: string;
  verified: boolean;
  verifiedType?: VerifiedType | string | null;
  username?: string;
  className?: string;
  iconClassName?: string;
};

export function UserName({
  tag,
  name,
  verified,
  verifiedType,
  username,
  className,
  iconClassName
}: UserNameProps): JSX.Element {
  const CustomTag = tag ? tag : 'p';

  return (
    <Link href={username ? `/user/${username}` : '#'} scroll={false}>
      <a
        onClick={(e) => {
          if (username) {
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
          'inline-flex max-w-full items-center gap-1 truncate font-bold leading-5',
          username ? 'custom-underline' : 'pointer-events-none',
          className
        )}
        tabIndex={username ? 0 : -1}
      >
        <CustomTag className='truncate'>{name}</CustomTag>
        <VerifiedBadge
          verified={verified}
          verifiedType={verifiedType}
          className={iconClassName ?? 'h-5 w-5'}
        />
      </a>
    </Link>
  );
}
