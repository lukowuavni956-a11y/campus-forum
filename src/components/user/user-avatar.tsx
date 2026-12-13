import Link from 'next/link';
import cn from 'clsx';
import {
  setSavedHomeScrollY,
  clearFeedScrollSnapshot
} from '@lib/scroll-restoration';
import { seedUserProfile, prefetchUserBundle } from '@lib/navigation-cache';

type UserAvatarProps = {
  src: string;
  alt: string;
  size?: number;
  username?: string;
  className?: string;
};

const MONO_ADMIN_AVATAR =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="50" fill="#0F1419"/><polygon points="50,20 78,36 50,52 22,36" fill="#FFFFFF"/><polygon points="22,40 50,56 50,82 22,66" fill="#D1D5DB"/><polygon points="78,40 50,56 50,82 78,66" fill="#9CA3AF"/></svg>'
  );

const MONO_ANON_AVATAR =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="50" fill="#272C30"/><path d="M25 46 L75 46 L68 30 L56 35 L50 28 L44 35 L32 30 Z" fill="#E7E9EA"/><circle cx="38" cy="58" r="8" fill="none" stroke="#E7E9EA" stroke-width="3.5"/><circle cx="62" cy="58" r="8" fill="none" stroke="#E7E9EA" stroke-width="3.5"/><line x1="46" y1="58" x2="54" y2="58" stroke="#E7E9EA" stroke-width="3.5"/></svg>'
  );

const MONO_DEFAULT_AVATAR =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="50" fill="#18181B"/><circle cx="50" cy="38" r="16" fill="#F4F4F5"/><path d="M24 84 C24 66 76 66 76 84" fill="#F4F4F5"/></svg>'
  );

function resolveAvatarSrc(src?: string, alt?: string, username?: string): string {
  if (!src) return MONO_DEFAULT_AVATAR;
  if (
    src.includes('anonymous') ||
    alt === 'Anonymous' ||
    alt === '匿名用户' ||
    alt === '匿名同学'
  ) {
    return MONO_ANON_AVATAR;
  }
  if (
    src === '/assets/avatars/default.png' ||
    src === '/assets/twitter-avatar.jpg' ||
    src.endsWith('/default.png')
  ) {
    if (username === 'admin' || alt?.includes('超管')) {
      return MONO_ADMIN_AVATAR;
    }
    return MONO_DEFAULT_AVATAR;
  }
  return src;
}

export function UserAvatar({
  src,
  alt,
  size,
  username,
  className
}: UserAvatarProps): JSX.Element {
  const pictureSize = size ?? 48;
  const resolvedSrc = resolveAvatarSrc(src, alt, username);

  return (
    <Link href={username ? `/user/${username}` : '#'} scroll={false}>
      <a
        onMouseEnter={() => {
          if (username) prefetchUserBundle(username);
        }}
        onTouchStart={() => {
          if (username) prefetchUserBundle(username);
        }}
        onClick={(e) => {
          if (username) {
            e.stopPropagation();
            seedUserProfile({
              username,
              name: alt || username,
              photoURL: src
            });
            prefetchUserBundle(username);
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
          'blur-picture flex shrink-0 self-start overflow-hidden rounded-full transition-transform duration-150 active:scale-95',
          !username && 'pointer-events-none',
          className
        )}
        style={{ width: pictureSize, height: pictureSize }}
        tabIndex={username ? 0 : -1}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className='h-full w-full rounded-full object-cover'
          width={pictureSize}
          height={pictureSize}
          src={resolvedSrc}
          alt={alt || 'User avatar'}
          loading='lazy'
          decoding='async'
        />
      </a>
    </Link>
  );
}
