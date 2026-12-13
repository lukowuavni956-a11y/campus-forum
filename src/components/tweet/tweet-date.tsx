import Link from 'next/link';
import cn from 'clsx';
import { formatDate } from '@lib/date';
import { ToolTip } from '@components/ui/tooltip';
import type { Tweet } from '@lib/types/tweet';

type TweetDateProps = Pick<Tweet, 'createdAt'> & {
  tweetLink: string;
  viewTweet?: boolean;
};

export function TweetDate({
  createdAt,
  tweetLink,
  viewTweet
}: TweetDateProps): JSX.Element {
  return (
    <div
      className={cn(
        'inline-flex shrink-0 items-center gap-1 leading-5',
        viewTweet && 'py-4'
      )}
    >
      {!viewTweet && <i className='not-italic'>·</i>}
      <div className='group relative inline-flex items-center'>
        <Link href={tweetLink} scroll={false}>
          <a
            className={cn(
              'custom-underline peer whitespace-nowrap leading-5',
              viewTweet && 'text-light-secondary dark:text-dark-secondary'
            )}
          >
            {formatDate(createdAt, viewTweet ? 'full' : 'tweet')}
          </a>
        </Link>
        <ToolTip
          className='translate-y-1 peer-focus:opacity-100 peer-focus-visible:visible
                     peer-focus-visible:delay-200'
          tip={formatDate(createdAt, 'full')}
        />
      </div>
    </div>
  );
}
