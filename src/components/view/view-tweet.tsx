import { useState, useEffect } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { useAuth } from '@lib/context/auth-context';
import { useModal } from '@lib/hooks/useModal';
import { preventBubbling } from '@lib/utils';
import { getChannelConfig, normalizePostChannel } from '@lib/channels';
import { cleanAiPlainText } from '@lib/clean-ai-text';
import { Modal } from '@components/modal/modal';
import { TweetReplyModal } from '@components/modal/tweet-reply-modal';
import { EditVisibilityModal } from '@components/modal/edit-visibility-modal';
import { ImagePreview } from '@components/input/image-preview';
import { UserAvatar } from '@components/user/user-avatar';
import { UserTooltip } from '@components/user/user-tooltip';
import { UserName } from '@components/user/user-name';
import { UserUsername } from '@components/user/user-username';
import { HeroIcon } from '@components/ui/hero-icon';
import { variants } from '@components/tweet/tweet';
import { TweetActions } from '@components/tweet/tweet-actions';
import { RichTweetText } from '@components/ui/rich-text';
import { TweetStats } from '@components/tweet/tweet-stats';
import { TweetDate } from '@components/tweet/tweet-date';
import { Input } from '@components/input/input';
import type { RefObject } from 'react';
import type { User } from '@lib/types/user';
import type { Tweet, PostVisibility } from '@lib/types/tweet';

type ViewTweetProps = Tweet & {
  user: User;
  viewTweetRef?: RefObject<HTMLElement>;
};

export function ViewTweet(tweet: ViewTweetProps): JSX.Element {
  const {
    id: tweetId,
    text,
    images,
    parent,
    userLikes = [],
    createdBy,
    createdAt,
    userRetweets = [],
    userReplies = 0,
    viewTweetRef,
    user: tweetUserData
  } = tweet;

  const {
    id: ownerId = createdBy,
    name = 'User',
    username = 'user',
    verified = false,
    verifiedType = null,
    photoURL = '/assets/twitter-avatar.jpg'
  } = tweetUserData ?? {};

  const { user, isAdmin } = useAuth();

  const { open, openModal, closeModal } = useModal();
  const {
    open: visModalOpen,
    openModal: openVisModal,
    closeModal: closeVisModal
  } = useModal();
  const [currentVisibility, setCurrentVisibility] = useState<PostVisibility>(
    (tweet.visibility as PostVisibility) || 'public'
  );
  const [currentVisibilityLocked, setCurrentVisibilityLocked] = useState<boolean>(
    Boolean(tweet.visibilityLocked)
  );

  useEffect(() => {
    setCurrentVisibility((tweet.visibility as PostVisibility) || 'public');
    setCurrentVisibilityLocked(Boolean(tweet.visibilityLocked));
  }, [tweet.visibility, tweet.visibilityLocked]);

  useEffect(() => {
    const handleVisUpdated = (e: any) => {
      if (e.detail?.tweetId === tweetId && e.detail?.visibility) {
        setCurrentVisibility(e.detail.visibility);
        if (typeof e.detail?.visibilityLocked === 'boolean') {
          setCurrentVisibilityLocked(e.detail.visibilityLocked);
        }
      }
    };
    window.addEventListener('x-campus:post-visibility-updated', handleVisUpdated);
    return () => {
      window.removeEventListener('x-campus:post-visibility-updated', handleVisUpdated);
    };
  }, [tweetId]);

  const tweetLink = `/tweet/${tweetId}`;

  const userId = (user?.id || user?.uid) as string;

  const isOwner = Boolean(
    (tweet as any).isOwner ||
      (userId && (userId === createdBy || userId === ownerId)) ||
      (user?.username && username && user.username === username && !tweet.isAnonymous)
  );

  const reply = !!parent;

  const { id: parentId, username: parentUsername = username } = parent ?? {};

  return (
    <motion.article
      className={cn(
        `accent-tab h- relative flex cursor-default flex-col gap-3 border-b
         border-light-border px-4 py-3 outline-none dark:border-dark-border`,
        reply && 'scroll-m-[3.25rem] pt-0'
      )}
      {...variants}
      animate={{ ...variants.animate, transition: { duration: 0.2 } }}
      exit={undefined}
      ref={viewTweetRef}
    >
      <Modal
        className='flex items-start justify-center'
        modalClassName='bg-main-background rounded-2xl max-w-xl w-full mt-8 overflow-hidden'
        open={open}
        closeModal={closeModal}
      >
        <TweetReplyModal tweet={tweet} closeModal={closeModal} />
      </Modal>
      {(isAdmin || (isOwner && !currentVisibilityLocked)) && (
        <Modal
          className='flex items-center justify-center p-4'
          modalClassName='max-w-md bg-main-background w-full p-6 rounded-2xl border border-light-border dark:border-dark-border shadow-2xl'
          open={visModalOpen}
          closeModal={closeVisModal}
        >
          <EditVisibilityModal
            tweetId={tweetId}
            initialVisibility={currentVisibility}
            closeModal={closeVisModal}
            onUpdated={(nextVis, nextLocked) => {
              setCurrentVisibility(nextVis);
              if (typeof nextLocked === 'boolean') {
                setCurrentVisibilityLocked(nextLocked);
              }
            }}
          />
        </Modal>
      )}
      <div className='flex flex-col gap-2'>
        {reply && (
          <div className='flex w-12 items-center justify-center'>
            <i className='hover-animation h-2 w-0.5 bg-light-line-reply dark:bg-dark-line-reply' />
          </div>
        )}
        <div className='grid grid-cols-[auto,1fr] gap-3'>
          {tweet.isAnonymous ? (
            <div className='pointer-events-none'>
              <UserAvatar src={photoURL || '/assets/avatars/anonymous.png'} alt='Anonymous' />
            </div>
          ) : (
            <UserTooltip avatar {...tweetUserData}>
              <UserAvatar src={photoURL} alt={name} username={username} />
            </UserTooltip>
          )}
          <div className='flex min-w-0 justify-between'>
            <div className='flex flex-col truncate xs:overflow-visible xs:whitespace-normal'>
              {tweet.isAnonymous ? (
                <div className='flex items-center gap-1.5'>
                  <span className='font-bold text-light-primary dark:text-dark-primary text-base'>
                    {name || '匿名用户'}
                  </span>
                  <span className='inline-flex items-center gap-1 rounded-full bg-light-border/60 dark:bg-dark-border/60 px-2 py-0.5 text-xs text-light-secondary dark:text-dark-secondary font-medium'>
                    <HeroIcon iconName='ShieldCheckIcon' className='h-3.5 w-3.5 text-main-accent' />
                    <span>匿名模式</span>
                  </span>
                  <span className='text-light-secondary dark:text-dark-secondary text-sm'>
                    @anonymous
                  </span>
                </div>
              ) : (
                <>
                  <UserTooltip {...tweetUserData}>
                    <UserName
                      className='-mb-1'
                      name={name}
                      username={username}
                      verified={verified}
                      verifiedType={verifiedType}
                    />
                  </UserTooltip>
                  <UserTooltip {...tweetUserData}>
                    <UserUsername username={username} />
                  </UserTooltip>
                </>
              )}
            </div>
            <div className='flex items-center gap-1.5 px-1 shrink-0'>
              {!reply &&
                tweet.channel &&
                normalizePostChannel(tweet.channel) !== 'recommend' && (() => {
                  const chCfg = getChannelConfig(tweet.channel);
                  return (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold shrink-0',
                        chCfg.pillClass
                      )}
                    >
                      <HeroIcon iconName={chCfg.icon} className='h-3.5 w-3.5' />
                      <span>{chCfg.labelZh}</span>
                    </span>
                  );
                })()}
              {!reply &&
                (isAdmin || (isOwner && !currentVisibilityLocked) ? (
                  <button
                    type='button'
                    onClick={preventBubbling(openVisModal)}
                    title='点击修改可见范围'
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold shrink-0 transition cursor-pointer',
                      currentVisibility === 'public'
                        ? 'bg-light-border/60 text-light-secondary hover:bg-main-accent/15 hover:text-main-accent dark:bg-dark-border/60 dark:text-dark-secondary'
                        : currentVisibilityLocked
                        ? 'bg-amber-500/15 text-amber-600 hover:bg-amber-500/25 dark:text-amber-400'
                        : 'bg-main-accent/15 text-main-accent hover:bg-main-accent/25'
                    )}
                  >
                    <HeroIcon
                      iconName={
                        currentVisibility === 'public'
                          ? 'GlobeAmericasIcon'
                          : currentVisibility === 'same_grade'
                          ? 'AcademicCapIcon'
                          : currentVisibility === 'same_class'
                          ? 'UserGroupIcon'
                          : currentVisibility === 'followers'
                          ? 'UsersIcon'
                          : currentVisibility === 'self'
                          ? 'LockClosedIcon'
                          : 'UserPlusIcon'
                      }
                      className='h-3.5 w-3.5'
                    />
                    <span>
                      {currentVisibility === 'public'
                        ? '公开'
                        : currentVisibility === 'same_grade'
                        ? '仅同届'
                        : currentVisibility === 'same_class'
                        ? '仅同班'
                        : currentVisibility === 'followers'
                        ? '仅粉丝'
                        : currentVisibility === 'self'
                        ? currentVisibilityLocked
                          ? '仅自己 · 已锁定'
                          : '仅自己'
                        : '指定可见'}
                    </span>
                  </button>
                ) : currentVisibilityLocked ? (
                  <button
                    type='button'
                    onClick={preventBubbling(() => {
                      toast.error('该帖子已被管理员设为仅自己可见，无法自行调回公开');
                    })}
                    title='已被管理员锁定为仅自己可见'
                    className='inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-1 text-xs font-bold text-amber-600 dark:text-amber-400 shrink-0 cursor-not-allowed'
                  >
                    <HeroIcon iconName='LockClosedIcon' className='h-3.5 w-3.5' />
                    <span>仅自己 · 已锁定</span>
                  </button>
                ) : (
                  currentVisibility &&
                  currentVisibility !== 'public' && (
                    <span className='inline-flex items-center gap-1 rounded-full bg-main-accent/10 px-2.5 py-1 text-xs font-bold text-main-accent shrink-0'>
                      <HeroIcon
                        iconName={
                          currentVisibility === 'same_grade'
                            ? 'AcademicCapIcon'
                            : currentVisibility === 'same_class'
                            ? 'UserGroupIcon'
                            : currentVisibility === 'followers'
                            ? 'UsersIcon'
                            : currentVisibility === 'self'
                            ? 'LockClosedIcon'
                            : 'UserPlusIcon'
                        }
                        className='h-3.5 w-3.5'
                      />
                      <span>
                        {currentVisibility === 'same_grade'
                          ? '仅同届'
                          : currentVisibility === 'same_class'
                          ? '仅同班'
                          : currentVisibility === 'followers'
                          ? '仅粉丝'
                          : currentVisibility === 'self'
                          ? '仅自己'
                          : '指定可见'}
                      </span>
                    </span>
                  )
                ))}
              <TweetActions
                viewTweet
                isOwner={isOwner}
                ownerId={ownerId}
                tweetId={tweetId}
                parentId={parentId}
                username={username}
                hasImages={Boolean(images && images.length > 0)}
                createdBy={createdBy}
                isAnonymous={Boolean(tweet.isAnonymous)}
                visibility={currentVisibility}
                visibilityLocked={currentVisibilityLocked}
                recipientPublicKey={
                  (tweet.recipientPublicKey || tweet.author_public_key) as string | undefined
                }
                publicKeyFingerprint={
                  (tweet.author_public_key_fingerprint ||
                    tweet.authorPublicKeyFingerprint) as string | undefined
                }
                authorIsMuted={Boolean((tweet as any).authorIsMuted)}
                authorIsBanned={Boolean((tweet as any).authorIsBanned)}
                authorIsAdmin={Boolean(
                  tweetUserData?.isAdmin ||
                    String(username || '').toLowerCase() === 'admin' ||
                    ownerId === '10000001'
                )}
                authorIsSubAdmin={Boolean(
                  (tweet as any).authorIsSubAdmin || tweetUserData?.isSubAdmin
                )}
                initialStats={{
                  likes: tweet.stats?.likes ?? tweet.likeCount ?? userLikes.length,
                  views: tweet.stats?.views ?? tweet.viewCount ?? tweet.viewsCount ?? 0,
                  bookmarks: tweet.stats?.bookmarks ?? tweet.bookmarkCount ?? 0,
                  reposts: tweet.stats?.reposts ?? tweet.repostCount ?? userRetweets.length,
                  replies: tweet.stats?.replies ?? userReplies ?? 0
                }}
                initialTrafficMultiplier={
                  (tweet as any).trafficMultiplier != null
                    ? Number((tweet as any).trafficMultiplier)
                    : 1.0
                }
              />
            </div>
          </div>
        </div>
      </div>
      {reply && (
        <p className='text-light-secondary dark:text-dark-secondary'>
          回复{' '}
          <Link href={`/user/${parentUsername}`}>
            <a className='custom-underline text-main-accent'>
              @{parent?.name || parentUsername}
            </a>
          </Link>
        </p>
      )}
      <div>
        {text && (
          <p className='whitespace-pre-line break-words text-2xl'>
            <RichTweetText
              text={
                ownerId === '10000002' ||
                ownerId === '10000003' ||
                ['jw', 'yhf'].includes(String(username).toLowerCase())
                  ? cleanAiPlainText(text)
                  : text
              }
            />
          </p>
        )}
        {images && images.length > 0 && (
          <ImagePreview
            viewTweet
            imagesPreview={images}
            previewCount={images.length}
          />
        )}
        <div
          className='inner:hover-animation inner:border-b inner:border-light-border
                     dark:inner:border-dark-border'
        >
          <TweetDate viewTweet tweetLink={tweetLink} createdAt={createdAt} />
          <TweetStats
            viewTweet
            reply={reply}
            userId={userId}
            isOwner={isOwner}
            tweetId={tweetId}
            userLikes={userLikes}
            userRetweets={userRetweets}
            userReplies={userReplies}
            stats={tweet.stats}
            userInteractions={tweet.userInteractions}
            viewCount={tweet.viewCount || tweet.viewsCount}
            openModal={openModal}
          />
        </div>
        <Input reply parent={{ id: tweetId, username: username }} />
      </div>
    </motion.article>
  );
}
