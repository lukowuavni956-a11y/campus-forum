import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { UserContextProvider } from '@lib/context/user-context';
import { useAuth } from '@lib/context/auth-context';
import { SEO } from '@components/common/seo';
import { MainContainer } from '@components/home/main-container';
import { MainHeader } from '@components/home/main-header';
import { UserHeader } from '@components/user/user-header';
import {
  getFeedScrollSnapshot,
  restoreFeedScrollPosition,
  lockScrollCapture,
  navigateBackSmart
} from '@lib/scroll-restoration';
import {
  getSeededUserProfile,
  getCachedFullUserProfile,
  cacheFullUserProfile,
  invalidateUserProfileCache,
  fetchUserProfileShared,
  fetchUserPostsShared
} from '@lib/navigation-cache';
import type { LayoutProps } from './common-layout';
import type { User } from '@lib/types/user';

function matchAuthUser(authUser: User | null, key: string): User | null {
  if (!authUser || !key) return null;
  const k = key.trim().toLowerCase();
  if (
    String(authUser.id || '').toLowerCase() === k ||
    String(authUser.uid || '').toLowerCase() === k ||
    String(authUser.username || '').toLowerCase() === k ||
    String((authUser as any).account || '').toLowerCase() === k
  ) {
    return authUser;
  }
  return null;
}

function resolveInitialSliceType(pathname: string): string | null {
  if (pathname.endsWith('/with_replies')) return 'with_replies';
  if (pathname.endsWith('/media')) return 'media';
  if (pathname.endsWith('/likes')) return 'likes';
  if (pathname.endsWith('/bookmarks')) return 'bookmarks';
  if (
    pathname.endsWith('/followers') ||
    pathname.endsWith('/following') ||
    pathname.endsWith('/mutual')
  ) {
    return null;
  }
  return 'posts';
}

export function UserDataLayout({ children }: LayoutProps): JSX.Element {
  const router = useRouter();
  const {
    query: { id },
    pathname,
    asPath
  } = router;
  const { user: authUser } = useAuth();

  const handleBack = useCallback(() => {
    navigateBackSmart(router, '/home');
  }, [router]);

  const userKey = typeof id === 'string' ? id : '';
  const matchedSelf = matchAuthUser(authUser, userKey);
  const cachedFull = getCachedFullUserProfile(userKey);
  const seededPeer = getSeededUserProfile(userKey);
  if (matchedSelf && !cachedFull) {
    cacheFullUserProfile(matchedSelf);
  }

  const [user, setUser] = useState<User | null>(() => {
    if (!userKey) return null;
    return cachedFull || matchedSelf || seededPeer;
  });
  const [loading, setLoading] = useState(
    () => !(userKey && (cachedFull || matchedSelf || seededPeer))
  );

  const fetchUser = useCallback(
    (silent = false, retryCount = 0) => {
      if (!id || typeof id !== 'string') return;
      const selfFallback = matchAuthUser(authUser, id);
      if (selfFallback && !getCachedFullUserProfile(id)) {
        cacheFullUserProfile(selfFallback);
      }
      if (!silent && !getCachedFullUserProfile(id) && !getSeededUserProfile(id)) {
        setLoading(true);
      }

      fetchUserProfileShared(id)
        .then((data) => {
          if (data && data.id) {
            setUser(data);
            setLoading(false);
          } else if (retryCount < 2) {
            setTimeout(() => fetchUser(silent, retryCount + 1), 500 * (retryCount + 1));
          } else {
            const fallback = getCachedFullUserProfile(id) || getSeededUserProfile(id);
            if (fallback) {
              setUser(fallback);
            } else if (!silent) {
              setUser(null);
            }
            setLoading(false);
          }
        })
        .catch(() => {
          if (retryCount < 2) {
            setTimeout(() => fetchUser(silent, retryCount + 1), 500 * (retryCount + 1));
            return;
          }
          const fallback = getCachedFullUserProfile(id) || getSeededUserProfile(id);
          if (fallback) {
            setUser(fallback);
            setLoading(false);
          } else if (!silent) {
            setUser(null);
            setLoading(false);
          }
        });
    },
    [id, authUser]
  );

  useEffect(() => {
    if (!userKey) return;
    const targetPath = asPath || `/user/${userKey}`;
    const snap = getFeedScrollSnapshot(targetPath);
    if (typeof window !== 'undefined') {
      if (snap) {
        restoreFeedScrollPosition(targetPath);
      } else {
        lockScrollCapture(500);
        window.scrollTo(0, 0);
      }
    }

    // 关键并发加速：与 /api/users/[id] 同一时刻并发预发起子标签帖子流请求，彻底消除串行瀑布流
    const sliceType = resolveInitialSliceType(pathname);
    if (sliceType) {
      void fetchUserPostsShared(userKey, sliceType).catch(() => {});
    }

    const cached =
      getCachedFullUserProfile(userKey) ||
      matchAuthUser(authUser, userKey) ||
      getSeededUserProfile(userKey);
    if (cached) {
      setUser(cached);
      setLoading(false);
      fetchUser(true);
    } else {
      fetchUser(false);
    }
  }, [userKey, pathname, asPath, authUser, fetchUser]);

  useEffect(() => {
    const handleProfileUpdated = () => {
      invalidateUserProfileCache(userKey);
      fetchUser(true);
    };
    const handleVerifiedUpdated = (e: any) => {
      const targetUid = e.detail?.uid;
      const verified = Boolean(e.detail?.verified);
      const verifiedType = e.detail?.verifiedType ?? null;
      if (targetUid) {
        setUser((prev) => {
          if (prev && (prev.id === targetUid || prev.uid === targetUid)) {
            const updated = { ...prev, verified, verifiedType };
            cacheFullUserProfile(updated);
            return updated;
          }
          return prev;
        });
      } else {
        fetchUser(true);
      }
    };
    window.addEventListener('x-campus:profile-updated', handleProfileUpdated);
    window.addEventListener('x-campus:user-verified-updated', handleVerifiedUpdated);
    return () => {
      window.removeEventListener('x-campus:profile-updated', handleProfileUpdated);
      window.removeEventListener('x-campus:user-verified-updated', handleVerifiedUpdated);
    };
  }, [fetchUser]);

  return (
    <UserContextProvider value={{ user, loading }}>
      {!user && !loading && <SEO title='User not found / JW' />}
      <MainContainer>
        <MainHeader useActionButton action={handleBack}>
          <UserHeader />
        </MainHeader>
        {children}
      </MainContainer>
    </UserContextProvider>
  );
}
