import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { motion } from 'framer-motion';
import {
  PeopleLayout,
  ProtectedLayout
} from '@components/layout/common-layout';
import { MainLayout } from '@components/layout/main-layout';
import { SEO } from '@components/common/seo';
import { MainHeader } from '@components/home/main-header';
import { MainContainer } from '@components/home/main-container';
import { UserCard } from '@components/user/user-card';
import { UserCards } from '@components/user/user-cards';
import { UserCardSkeletonList } from '@components/ui/skeleton';
import { Error } from '@components/ui/error';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { variants } from '@components/aside/aside-trends';
import type { ReactElement, ReactNode } from 'react';
import type { User } from '@lib/types/user';

type PeopleTab = 'suggestions' | 'followers' | 'mutual';

const peopleMemoryCache: { users: User[] | null } = { users: null };

export default function People(): JSX.Element {
  const { user } = useAuth();
  const { isZh } = useI18n();
  const { back, query } = useRouter();

  const initialTab: PeopleTab =
    query.tab === 'mutual'
      ? 'mutual'
      : query.tab === 'followers'
      ? 'followers'
      : 'suggestions';

  const [activeTab, setActiveTab] = useState<PeopleTab>(initialTab);
  const [suggestions, setSuggestions] = useState<User[] | null>(
    () => peopleMemoryCache.users
  );
  const [suggestionsLoading, setSuggestionsLoading] = useState(
    () => !peopleMemoryCache.users
  );
  const [relationUsers, setRelationUsers] = useState<User[] | null>(null);
  const [relationLoading, setRelationLoading] = useState(false);

  useEffect(() => {
    if (query.tab === 'mutual' || query.tab === 'followers' || query.tab === 'suggestions') {
      setActiveTab(query.tab);
    }
  }, [query.tab]);

  useEffect(() => {
    let cancelled = false;
    if (!peopleMemoryCache.users) {
      setSuggestionsLoading(true);
    }
    fetch('/api/users/suggestions?limit=20')
      .then((res) => (res.ok ? res.json() : []))
      .then((users) => {
        if (!cancelled) {
          const list = Array.isArray(users) ? users : [];
          peopleMemoryCache.users = list;
          setSuggestions(list);
          setSuggestionsLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          if (!peopleMemoryCache.users) setSuggestions([]);
          setSuggestionsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const fetchRelationList = useCallback(
    async (tab: 'followers' | 'mutual', silent = false) => {
      const uid = user?.id || user?.uid || user?.username;
      if (!uid) return;
      if (!silent) setRelationLoading(true);
      try {
        const res = await fetch(
          `/api/users/${encodeURIComponent(uid)}?list=${tab}`,
          { credentials: 'include' }
        );
        const json = res.ok ? await res.json() : { users: [] };
        setRelationUsers(Array.isArray(json?.users) ? json.users : []);
      } catch {
        if (!silent) setRelationUsers([]);
      } finally {
        if (!silent) setRelationLoading(false);
      }
    },
    [user?.id, user?.uid, user?.username]
  );

  useEffect(() => {
    if (activeTab === 'followers' || activeTab === 'mutual') {
      void fetchRelationList(activeTab, false);
    }
  }, [activeTab, fetchRelationList]);

  useEffect(() => {
    const handleProfileUpdated = () => {
      if (activeTab === 'followers' || activeTab === 'mutual') {
        void fetchRelationList(activeTab, true);
      }
    };
    window.addEventListener('x-campus:profile-updated', handleProfileUpdated);
    return () => {
      window.removeEventListener('x-campus:profile-updated', handleProfileUpdated);
    };
  }, [activeTab, fetchRelationList]);

  const tabs: { key: PeopleTab; label: string }[] = [
    { key: 'suggestions', label: isZh ? '推荐关注' : 'Suggested' },
    { key: 'followers', label: isZh ? '关注我的' : 'Followers' },
    { key: 'mutual', label: isZh ? '互相关注' : 'Mutual' }
  ];

  return (
    <MainContainer>
      <SEO title={`${isZh ? '用户与互相关注' : 'Connect'} / JW`} />
      <MainHeader
        useActionButton
        title={isZh ? '发现与互关' : 'Connect'}
        action={back}
      />

      {user && (
        <nav className='flex h-[48px] w-full border-b border-light-border dark:border-dark-border'>
          {tabs.map((tab) => {
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type='button'
                onClick={() => setActiveTab(tab.key)}
                className='relative flex flex-1 items-center justify-center text-sm transition-colors hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
              >
                <span
                  className={
                    active
                      ? 'font-bold text-light-primary dark:text-dark-primary'
                      : 'font-medium text-light-secondary dark:text-dark-secondary'
                  }
                >
                  {tab.label}
                </span>
                {active && (
                  <motion.div
                    layoutId='peopleTabIndicator'
                    className='absolute bottom-0 h-[4px] w-14 rounded-full bg-main-accent'
                    transition={{ type: 'spring', stiffness: 450, damping: 35 }}
                  />
                )}
              </button>
            );
          })}
        </nav>
      )}

      {activeTab === 'suggestions' ? (
        <section>
          {suggestionsLoading ? (
            <UserCardSkeletonList count={6} />
          ) : !suggestions ? (
            <Error message={isZh ? '加载失败，请稍后重试' : 'Something went wrong'} />
          ) : (
            <motion.div className='mt-0.5' {...variants}>
              {suggestions.map((userData) => (
                <UserCard {...userData} key={userData.id} follow />
              ))}
            </motion.div>
          )}
        </section>
      ) : (
        <UserCards
          follow
          data={relationUsers}
          type={activeTab}
          loading={relationLoading}
        />
      )}
    </MainContainer>
  );
}

People.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>
    <ProtectedLayout>
      <PeopleLayout>{page}</PeopleLayout>
    </ProtectedLayout>
  </MainLayout>
);
