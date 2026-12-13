import { useEffect, useState } from 'react';
import { Tweet } from '@components/tweet/tweet';
import type { RefObject } from 'react';
import type { TweetWithUser } from '@lib/types/tweet';

type ViewParentTweetProps = {
  parentId: string;
  viewTweetRef: RefObject<HTMLElement>;
};

export function ViewParentTweet({
  parentId,
  viewTweetRef
}: ViewParentTweetProps): JSX.Element | null {
  const [data, setData] = useState<TweetWithUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!parentId) return;
    let cancelled = false;
    setLoading(true);
    fetch(`/api/posts/${encodeURIComponent(parentId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((tweet) => {
        if (!cancelled) {
          setData(tweet && tweet.id ? tweet : null);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setData(null);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [parentId]);

  useEffect(() => {
    if (!loading) viewTweetRef.current?.scrollIntoView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.id, loading]);

  if (loading) return null;
  if (!data)
    return (
      <div className='px-4 pt-3 pb-2'>
        <p
          className='rounded-2xl bg-main-sidebar-background py-3 px-4 
                     text-light-secondary dark:text-dark-secondary text-sm'
        >
          该帖子已被作者删除 · This post was deleted by the author.
        </p>
      </div>
    );

  return <Tweet parentTweet {...data} />;
}
