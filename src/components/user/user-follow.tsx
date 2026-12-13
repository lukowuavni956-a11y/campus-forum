// src/components/user/user-follow.tsx
import { useState, useEffect, useCallback } from 'react';
import { useUser } from '@lib/context/user-context';
import { SEO } from '@components/common/seo';
import { UserCards } from '@components/user/user-cards';
import type { User } from '@lib/types/user';

type UserFollowProps = {
  type: 'following' | 'followers' | 'mutual';
};

export function UserFollow({ type }: UserFollowProps): JSX.Element {
  const { user } = useUser();
  const { id, name, username } = (user ?? {}) as User;

  const [data, setData] = useState<User[] | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const fetchFollowList = useCallback(
    async (silent = false) => {
      const identifier = id || username;
      if (!identifier) return;
      if (!silent) setLoading(true);
      try {
        const res = await fetch(
          `/api/users/${encodeURIComponent(identifier)}?list=${type}`,
          { credentials: 'include' }
        );
        if (!res.ok) {
          setData([]);
          return;
        }
        const json = await res.json();
        const list = Array.isArray(json?.users)
          ? json.users
          : Array.isArray(json)
          ? json
          : [];
        setData(list);
      } catch {
        if (!silent) setData([]);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [id, username, type]
  );

  useEffect(() => {
    void fetchFollowList(false);
  }, [fetchFollowList]);

  useEffect(() => {
    const handleProfileUpdated = () => {
      void fetchFollowList(true);
    };
    window.addEventListener('x-campus:profile-updated', handleProfileUpdated);
    return () => {
      window.removeEventListener('x-campus:profile-updated', handleProfileUpdated);
    };
  }, [fetchFollowList]);

  const seoPrefix =
    type === 'following'
      ? `${name || ''} 正在关注的人`
      : type === 'followers'
      ? `关注 ${name || ''} 的人`
      : `与 ${name || ''} 互相关注的人`;

  return (
    <>
      <SEO title={`${seoPrefix} (@${username || ''}) / JW`} />
      <UserCards follow data={data} type={type} loading={loading} />
    </>
  );
}
