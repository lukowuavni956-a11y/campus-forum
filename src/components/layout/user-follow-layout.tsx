import { motion } from 'framer-motion';
import { useUser } from '@lib/context/user-context';
import { useI18n } from '@lib/i18n';
import { UserCardSkeletonList } from '@components/ui/skeleton';
import { UserNav } from '@components/user/user-nav';
import { variants } from '@components/user/user-header';
import type { LayoutProps } from './common-layout';

export function UserFollowLayout({ children }: LayoutProps): JSX.Element {
  const { user: userData, loading } = useUser();
  const { isZh } = useI18n();

  return (
    <>
      {!userData ? (
        <motion.section {...variants}>
          {loading ? (
            <UserCardSkeletonList count={5} />
          ) : (
            <div className='w-full p-8 text-center'>
              <p className='text-3xl font-bold'>
                {isZh ? '此账号不存在' : 'This account doesn’t exist'}
              </p>
              <p className='text-light-secondary dark:text-dark-secondary'>
                {isZh ? '请尝试搜索其他校园用户。' : 'Try searching for another.'}
              </p>
            </div>
          )}
        </motion.section>
      ) : (
        <>
          <UserNav follow />
          {children}
        </>
      )}
    </>
  );
}
