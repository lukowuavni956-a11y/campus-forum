import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';

type UserFollowingProps = {
  userTargetId: string;
};

export function UserFollowing({
  userTargetId
}: UserFollowingProps): JSX.Element | null {
  const { user } = useAuth();
  const { isZh } = useI18n();

  if (!user || !userTargetId || user.id === userTargetId || user.uid === userTargetId) {
    return null;
  }

  const followsMe =
    Array.isArray(user.followers) && user.followers.includes(userTargetId);
  if (!followsMe) return null;

  const iFollow =
    Array.isArray(user.following) && user.following.includes(userTargetId);

  if (iFollow) {
    return (
      <span className='inline-flex items-center gap-0.5 rounded bg-main-accent/10 px-1.5 py-0.5 text-xs font-medium text-main-accent'>
        ⇄ {isZh ? '互相关注' : 'Mutuals'}
      </span>
    );
  }

  return (
    <span className='rounded bg-main-search-background px-1.5 py-0.5 text-xs text-light-secondary dark:text-dark-secondary'>
      {isZh ? '关注了你' : 'Follows you'}
    </span>
  );
}
