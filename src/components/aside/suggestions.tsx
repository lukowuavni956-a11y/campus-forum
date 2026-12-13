import { useState, useEffect } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { useI18n } from '@lib/i18n';
import { UserCard } from '@components/user/user-card';
import { UserCardSkeletonList } from '@components/ui/skeleton';
import { Error } from '@components/ui/error';
import { variants } from './aside-trends';
import type { User } from '@lib/types/user';

let cachedSidebarSuggestions: User[] | null = null;

export function Suggestions(): JSX.Element {
  const { isZh } = useI18n();
  const [suggestionsData, setSuggestionsData] = useState<User[] | null>(
    () => cachedSidebarSuggestions
  );
  const [suggestionsLoading, setSuggestionsLoading] = useState(
    () => !cachedSidebarSuggestions
  );

  useEffect(() => {
    let cancelled = false;
    fetch('/api/users/suggestions?limit=3')
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (!cancelled) {
          const list = Array.isArray(data) ? data : [];
          cachedSidebarSuggestions = list;
          setSuggestionsData(list);
          setSuggestionsLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          if (!cachedSidebarSuggestions) setSuggestionsData([]);
          setSuggestionsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section className='hover-animation rounded-2xl bg-main-sidebar-background'>
      {suggestionsLoading ? (
        <div className='pt-3 pb-2'>
          <div className='px-4 pb-1'>
            <div aria-hidden='true' className='skeleton-shimmer h-6 w-32 rounded-md' />
          </div>
          <UserCardSkeletonList count={3} compact />
        </div>
      ) : suggestionsData ? (
        <motion.div className='inner:px-4 inner:py-3' {...variants}>
          <h2 className='text-xl font-bold'>
            {isZh ? '推荐关注' : 'Who to follow'}
          </h2>
          {suggestionsData.map((userData) => (
            <UserCard {...userData} key={userData.id} />
          ))}
          <Link href='/people'>
            <a
              className='custom-button accent-tab hover-card block w-full rounded-2xl
                         rounded-t-none text-center text-main-accent'
            >
              {isZh ? '显示更多' : 'Show more'}
            </a>
          </Link>
        </motion.div>
      ) : (
        <Error />
      )}
    </section>
  );
}
