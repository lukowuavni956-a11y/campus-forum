import { useState, useEffect, useRef, useId } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { AnimatePresence, motion } from 'framer-motion';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { useAuth } from '@lib/context/auth-context';
import { useModal } from '@lib/hooks/useModal';
import { preventBubbling } from '@lib/utils';
import {
  saveFeedScrollSnapshot,
  clearFeedScrollSnapshot
} from '@lib/scroll-restoration';
import {
  seedTweetDetail,
  seedUserProfile,
  prefetchTweetBundle
} from '@lib/navigation-cache';
import { markTweetsSeen } from '@lib/feed-impressions';
import { getChannelConfig, normalizePostChannel } from '@lib/channels';
import { cleanAiPlainText } from '@lib/clean-ai-text';
import {
  buildCollapsiblePostPreview,
  isVerifiedPostPrivilegeUser,
  resolveInlineReplyCharLimit,
  VERIFIED_COMMENT_CHAR_LIMIT
} from '@lib/post-limits';
import { formatRelativeTime } from '@lib/i18n/format';
import { Modal } from '@components/modal/modal';
import { TweetReplyModal } from '@components/modal/tweet-reply-modal';
import { EditVisibilityModal } from '@components/modal/edit-visibility-modal';
import { ReportModal } from '@components/modal/report-modal';
import { ImagePreview } from '@components/input/image-preview';
import { UserAvatar } from '@components/user/user-avatar';
import { UserTooltip } from '@components/user/user-tooltip';
import { UserName } from '@components/user/user-name';
import { UserUsername } from '@components/user/user-username';
import { HeroIcon } from '@components/ui/hero-icon';
import { VerifiedBadge } from '@components/ui/verified-badge';
import { RichTweetText } from '@components/ui/rich-text';
import {
  MentionDropdown,
  useMentionAutocomplete
} from '@components/input/mention-dropdown';
import { TweetActions } from './tweet-actions';
import { TweetStatus } from './tweet-status';
import { TweetStats } from './tweet-stats';
import { TweetDate } from './tweet-date';
import type { Variants } from 'framer-motion';
import type { Tweet as TweetType, PostVisibility } from '@lib/types/tweet';
import type { User } from '@lib/types/user';

export type TweetProps = TweetType & {
  user: User;
  modal?: boolean;
  pinned?: boolean;
  profile?: User | null;
  parentTweet?: boolean;
  feedIndex?: number;
};

export const variants: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.15 } },
  exit: { opacity: 0, transition: { duration: 0.12 } }
};

export function Tweet(tweet: TweetProps): JSX.Element {
  const {
    id: tweetId,
    text,
    modal,
    images,
    parent,
    pinned,
    profile,
    userLikes = [],
    createdBy,
    createdAt,
    parentTweet,
    userReplies = 0,
    userRetweets = [],
    subReplies = [],
    feedIndex,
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
  const isVerifiedViewer = isVerifiedPostPrivilegeUser(user, isAdmin);
  const inlineReplyLimit = resolveInlineReplyCharLimit(isVerifiedViewer);
  const { pathname, asPath, push } = useRouter();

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
  const [replyTarget, setReplyTarget] = useState<TweetProps>(tweet);
  const [expandAllSubs, setExpandAllSubs] = useState(false);
  const [isTextExpanded, setIsTextExpanded] = useState(false);
  const [expandedSubIds, setExpandedSubIds] = useState<Record<string, boolean>>({});
  const [inlineReplyTarget, setInlineReplyTarget] = useState<{
    id: string;
    name: string;
    username: string;
  } | null>(null);
  const [inlineReplyText, setInlineReplyText] = useState('');
  const [submittingInlineReply, setSubmittingInlineReply] = useState(false);
  const inlineInputRef = useRef<HTMLTextAreaElement>(null);
  const postBodyId = useId();
  const inlineReplyInputId = useId();
  const inlineReplyHelpId = `${inlineReplyInputId}-help`;
  const isInlineReplyExceeded = inlineReplyText.length > inlineReplyLimit;
  const inlineMentionController = useMentionAutocomplete({
    inputRef: inlineInputRef,
    value: inlineReplyText,
    onChangeValue: setInlineReplyText,
    disabled: Boolean(!inlineReplyTarget || submittingInlineReply || !user)
  });

  const [replyBonus, setReplyBonus] = useState(0);

  useEffect(() => {
    setIsTextExpanded(false);
  }, [tweetId]);

  useEffect(() => {
    setReplyTarget(tweet);
    setCurrentVisibility((tweet.visibility as PostVisibility) || 'public');
    setCurrentVisibilityLocked(Boolean(tweet.visibilityLocked));
  }, [tweet]);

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

  useEffect(() => {
    if (modal || pathname === '/tweet/[id]') return;

    const handlePostCreated = (e: any) => {
      const createdPost = e.detail?.post;
      const targetParentId = e.detail?.parentId || createdPost?.parent?.id;
      if (createdPost && createdPost.id && targetParentId === tweetId) {
        setReplyBonus((prev) => prev + 1);
      }
    };

    window.addEventListener('x-campus:post-created', handlePostCreated);
    return () => {
      window.removeEventListener('x-campus:post-created', handlePostCreated);
    };
  }, [tweetId, modal, pathname]);

  const tweetLink = `/tweet/${tweetId}`;

  const userId = (user?.id || user?.uid) as string;

  const isOwner = Boolean(
    (tweet as any).isOwner ||
      (userId && (userId === createdBy || userId === ownerId)) ||
      (user?.username && username && user.username === username && !tweet.isAnonymous)
  );

  const { id: parentId, username: parentUsername = username, name: parentName } = parent ?? {};

  const {
    id: profileId,
    name: profileName,
    username: profileUsername
  } = profile ?? {};

  const reply = Boolean(
    parent ||
      (tweet as any).parentId ||
      (tweet as any).parent_id ||
      (pathname === '/tweet/[id]' && !parentTweet && !modal)
  );
  const tweetIsRetweeted =
    Array.isArray(userRetweets) && userRetweets.includes(profileId ?? '');

  const focusInlineReplyInput = (): void => {
    setTimeout(() => {
      if (inlineInputRef.current) {
        inlineInputRef.current.focus();
        inlineInputRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, 50);
  };

  const [reportSubTweetId, setReportSubTweetId] = useState<string | null>(null);

  const handleOpenReplyForSelf = (): void => {
    if (reply && !parentTweet && !modal) {
      setInlineReplyTarget({
        id: tweetId,
        name: tweet.isAnonymous ? '匿名用户' : name || username,
        username: tweet.isAnonymous ? 'anonymous' : username
      });
      focusInlineReplyInput();
      return;
    }
    setReplyTarget(tweet);
    openModal();
  };

  const handleOpenReplyForSub = (sub: TweetType): void => {
    const rawSubUser = (sub.user || sub.author) as any;
    const subAuthorName = sub.isAnonymous
      ? '匿名用户'
      : rawSubUser?.name || rawSubUser?.nickname || '用户';
    const subAuthorUsername = sub.isAnonymous
      ? 'anonymous'
      : rawSubUser?.username || rawSubUser?.account || 'user';

    if (reply && !parentTweet && !modal) {
      setInlineReplyTarget({
        id: sub.id,
        name: subAuthorName,
        username: subAuthorUsername
      });
      focusInlineReplyInput();
      return;
    }

    const subUser: User = {
      id: rawSubUser?.id || rawSubUser?.uid || sub.createdBy || 'anon',
      uid: rawSubUser?.uid || rawSubUser?.id || sub.createdBy || 'anon',
      name: subAuthorName,
      username: subAuthorUsername,
      photoURL: sub.isAnonymous
        ? '/assets/avatars/anonymous.png'
        : rawSubUser?.photoURL ||
          rawSubUser?.avatarUrl ||
          rawSubUser?.avatar ||
          '/assets/twitter-avatar.jpg',
      verified: Boolean(rawSubUser?.verified),
      verifiedType: rawSubUser?.verifiedType || null,
      bio: rawSubUser?.bio || '',
      following: [],
      followers: [],
      createdAt: null as any,
      updatedAt: null as any,
      totalTweets: 0,
      totalPhotos: 0,
      pinnedTweet: null,
      coverPhotoURL: null,
      theme: null,
      accent: null,
      website: null,
      location: null
    } as User;
    setReplyTarget({
      ...sub,
      user: subUser
    });
    openModal();
  };

  const handleSubmitInlineReply = async (e?: React.FormEvent | React.MouseEvent): Promise<void> => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (!inlineReplyTarget) return;
    const trimmed = inlineReplyText.trim();
    if (!trimmed) {
      toast.error('请输入回复内容');
      inlineInputRef.current?.focus();
      return;
    }
    if (inlineReplyText.length > inlineReplyLimit) {
      toast.error(
        isVerifiedViewer
          ? `回复内容超出上限（最多 ${inlineReplyLimit.toLocaleString()} 字）`
          : `回复内容超出上限（普通用户最多 ${inlineReplyLimit} 字，认证用户可发布 ${VERIFIED_COMMENT_CHAR_LIMIT.toLocaleString()} 字）`
      );
      inlineInputRef.current?.focus();
      return;
    }
    if (submittingInlineReply) return;

    const targetId = inlineReplyTarget.id;
    setSubmittingInlineReply(true);
    try {
      const res = await fetch('/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          text: trimmed,
          images: [],
          isAnonymous: false,
          visibility: 'public',
          parentId: targetId
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '回复失败');
      }

      const createdPost = data.post || data;
      setInlineReplyText('');
      setInlineReplyTarget(null);
      setExpandAllSubs(true);
      if (data.jwTriggered) {
        toast.success('✨ 已召唤 @jw，正在阅读全楼图文并思考回复...', { duration: 4500 });
      } else {
        toast.success('回复已发布');
      }

      window.dispatchEvent(
        new CustomEvent('x-campus:post-created', {
          detail: {
            post: createdPost,
            parentId: targetId,
            isReply: true,
            jwTriggered: Boolean(data.jwTriggered)
          }
        })
      );
    } catch (err: any) {
      toast.error(err.message || '回复发布失败');
    } finally {
      setSubmittingInlineReply(false);
    }
  };

  const handleDeleteSubReply = async (subId: string): Promise<void> => {
    try {
      const res = await fetch(`/api/posts/${encodeURIComponent(subId)}`, {
        method: 'DELETE',
        credentials: 'include'
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || '删除回复失败');
      }
      toast.success('回复已删除');
      window.dispatchEvent(
        new CustomEvent('x-campus:post-deleted', { detail: { tweetId: subId } })
      );
    } catch (err: any) {
      toast.error(err.message || '删除回复失败');
    }
  };

  const visibleSubReplies =
    expandAllSubs || subReplies.length <= 4 ? subReplies : subReplies.slice(0, 4);

  const isCommentItem = Boolean(reply && !parentTweet && !modal);

  const cardInnerContent = (
    <div className='grid grid-cols-[auto,1fr] gap-x-3 gap-y-1'>
      <AnimatePresence initial={false}>
        {modal ? null : pinned ? (
          <TweetStatus type='pin'>
            <p className='text-sm font-bold'>置顶帖子</p>
          </TweetStatus>
        ) : (
          tweetIsRetweeted && (
            <TweetStatus type='tweet'>
              <Link href={profileUsername as string}>
                <a className='custom-underline truncate text-sm font-bold'>
                  {userId === profileId ? '你' : profileName} 转发了
                </a>
              </Link>
            </TweetStatus>
          )
        )}
      </AnimatePresence>
      <div
        className='flex flex-col items-center gap-2'
        onClick={(e) => {
          e.stopPropagation();
          if (!tweet.isAnonymous && tweetUserData) {
            seedUserProfile(tweetUserData);
          }
        }}
      >
        {tweet.isAnonymous ? (
          <div className='pointer-events-none'>
            <UserAvatar src={photoURL || '/assets/avatars/anonymous.png'} alt='Anonymous' />
          </div>
        ) : (
          <UserTooltip avatar modal={modal} {...tweetUserData}>
            <UserAvatar src={photoURL} alt={name} username={username} />
          </UserTooltip>
        )}
        {parentTweet && (
          <i className='hover-animation h-full w-0.5 bg-light-line-reply dark:bg-dark-line-reply' />
        )}
      </div>
      <div className='flex min-w-0 flex-col'>
        <div className='flex items-center justify-between gap-2 text-light-secondary dark:text-dark-secondary'>
          <div
            className='flex min-w-0 items-center gap-x-1.5 gap-y-1 truncate leading-5 xs:flex-wrap xs:overflow-visible xs:whitespace-normal'
            onClick={(e) => {
              if (isCommentItem) {
                // 在评论列表中点击昵称/账号区域也触发回复该评论，防止误跳个人主页
                e.preventDefault();
                e.stopPropagation();
                handleOpenReplyForSelf();
              }
            }}
          >
            {tweet.isAnonymous ? (
              <>
                <span className='font-bold text-light-primary dark:text-dark-primary'>
                  {name || '匿名用户'}
                </span>
                <span className='inline-flex items-center gap-1 rounded-full bg-light-border/60 dark:bg-dark-border/60 px-2 py-0.5 text-xs text-light-secondary dark:text-dark-secondary font-medium'>
                  <HeroIcon iconName='ShieldCheckIcon' className='h-3.5 w-3.5 text-main-accent' />
                  <span>匿名模式</span>
                </span>
                <span className='text-light-secondary dark:text-dark-secondary'>
                  @anonymous
                </span>
              </>
            ) : isCommentItem || modal ? (
              <>
                <span className='flex items-center gap-1 truncate font-bold text-light-primary dark:text-dark-primary'>
                  <span className='truncate'>{name}</span>
                  <VerifiedBadge
                    verified={verified}
                    verifiedType={verifiedType}
                    className='h-5 w-5'
                  />
                </span>
                <span className='truncate text-light-secondary dark:text-dark-secondary'>
                  @{username}
                </span>
              </>
            ) : (
              <>
                <UserTooltip modal={modal} {...tweetUserData}>
                  <UserName
                    name={name}
                    username={username}
                    verified={verified}
                    verifiedType={verifiedType}
                    className='text-light-primary dark:text-dark-primary'
                  />
                </UserTooltip>
                <UserTooltip modal={modal} {...tweetUserData}>
                  <UserUsername username={username} />
                </UserTooltip>
              </>
            )}
            {isCommentItem || modal ? (
              <span className='text-xs text-light-secondary dark:text-dark-secondary'>
                · {formatRelativeTime(createdAt, 'zh')}
              </span>
            ) : (
              <TweetDate tweetLink={tweetLink} createdAt={createdAt} />
            )}
            {!reply &&
              !modal &&
              tweet.channel &&
              normalizePostChannel(tweet.channel) !== 'recommend' && (() => {
                const chCfg = getChannelConfig(tweet.channel);
                return (
                  <button
                    type='button'
                    onClick={preventBubbling(() => {
                      if (typeof window !== 'undefined') {
                        window.dispatchEvent(
                          new CustomEvent('x-campus:switch-channel', {
                            detail: { channel: chCfg.id }
                          })
                        );
                        if (window.location.pathname !== '/home' && window.location.pathname !== '/') {
                          void push(`/home?channel=${chCfg.id}`, undefined, { scroll: false });
                        }
                      }
                    })}
                    title={`点击浏览「${chCfg.labelZh}」频道`}
                    className={cn(
                      'inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-bold shrink-0 transition cursor-pointer hover:opacity-85',
                      chCfg.pillClass
                    )}
                  >
                    <HeroIcon iconName={chCfg.icon} className='h-3 w-3' />
                    <span>{chCfg.labelZh}</span>
                  </button>
                );
              })()}
            {!reply &&
              !modal &&
              (isAdmin || (isOwner && !currentVisibilityLocked) ? (
                <button
                  type='button'
                  onClick={preventBubbling(openVisModal)}
                  title='点击修改可见范围'
                  className={cn(
                    'inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-bold shrink-0 transition cursor-pointer',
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
                    className='h-3 w-3'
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
                  className='inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-600 dark:text-amber-400 shrink-0 cursor-not-allowed'
                >
                  <HeroIcon iconName='LockClosedIcon' className='h-3 w-3' />
                  <span>仅自己 · 已锁定</span>
                </button>
              ) : (
                currentVisibility &&
                currentVisibility !== 'public' && (
                  <span className='inline-flex items-center gap-0.5 rounded-full bg-main-accent/10 px-2 py-0.5 text-[11px] font-bold text-main-accent shrink-0'>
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
                      className='h-3 w-3'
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
          </div>
          <div className='flex items-center gap-1 px-1 shrink-0'>
            {isCommentItem && (
              <button
                type='button'
                onClick={preventBubbling(handleOpenReplyForSelf)}
                className='rounded-full bg-main-accent/10 px-2.5 py-0.5 text-xs font-bold text-main-accent hover:bg-main-accent/20 transition-colors'
              >
                回复
              </button>
            )}
            {!modal && (
              <TweetActions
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
                  replies: (tweet.stats?.replies ?? userReplies ?? 0) + replyBonus
                }}
                initialTrafficMultiplier={
                  (tweet as any).trafficMultiplier != null
                    ? Number((tweet as any).trafficMultiplier)
                    : 1.0
                }
                pinnedOnHome={Boolean(pinned)}
              />
            )}
          </div>
        </div>
        {(reply || modal) && (
          <p
            className={cn(
              'text-light-secondary dark:text-dark-secondary text-sm',
              modal && 'order-1 my-2'
            )}
          >
            回复{' '}
            <span className='font-medium text-main-accent'>
              @{modal ? name || username : parentName || parentUsername}
            </span>
          </p>
        )}
        {text && (() => {
          const displayText =
            ownerId === '10000002' ||
            ownerId === '10000003' ||
            ['jw', 'yhf'].includes(String(username).toLowerCase())
              ? cleanAiPlainText(text)
              : text;
          const previewInfo = !modal
            ? buildCollapsiblePostPreview(displayText)
            : { shouldCollapse: false, previewText: displayText };
          return (
            <div className='flex flex-col'>
              <p
                id={postBodyId}
                className='whitespace-pre-line break-words text-light-primary dark:text-dark-primary'
              >
                <RichTweetText
                  text={
                    previewInfo.shouldCollapse && !isTextExpanded
                      ? previewInfo.previewText
                      : displayText
                  }
                />
              </p>
              {previewInfo.shouldCollapse && (
                <button
                  type='button'
                  aria-expanded={isTextExpanded}
                  aria-controls={postBodyId}
                  onClick={preventBubbling(() => setIsTextExpanded((prev) => !prev))}
                  className='mt-1 inline-flex items-center gap-1 self-start rounded-sm text-sm font-bold text-main-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-main-accent'
                >
                  <span>
                    {isTextExpanded
                      ? '收起全文'
                      : `展开全文（共 ${displayText.length.toLocaleString()} 字）`}
                  </span>
                </button>
              )}
            </div>
          );
        })()}
        <div className='mt-1 flex flex-col gap-2'>
          {images && images.length > 0 && (
            <div onClick={(e) => e.stopPropagation()}>
              <ImagePreview
                tweet
                priority={feedIndex === 0}
                imagesPreview={images}
                previewCount={images.length}
              />
            </div>
          )}
          {!modal && (
            <TweetStats
              reply={reply}
              userId={userId}
              isOwner={isOwner}
              tweetId={tweetId}
              userLikes={userLikes}
              userReplies={userReplies + replyBonus}
              userRetweets={userRetweets}
              stats={
                tweet.stats
                  ? { ...tweet.stats, replies: (tweet.stats.replies ?? 0) + replyBonus }
                  : undefined
              }
              userInteractions={tweet.userInteractions}
              viewCount={tweet.viewCount || tweet.viewsCount}
              openModal={handleOpenReplyForSelf}
            />
          )}

          {/* 点击评论后直接展开的内联二次回复输入框 */}
          {!modal && inlineReplyTarget && (
            <form
              onSubmit={(e) => void handleSubmitInlineReply(e)}
              onClick={(e) => e.stopPropagation()}
              className='relative mt-1.5 flex flex-col gap-2 rounded-2xl border border-main-accent/40 bg-main-accent/[0.04] p-3 dark:bg-main-accent/[0.08]'
            >
              <div className='flex items-center justify-between gap-2 text-xs'>
                <span className='font-bold text-main-accent truncate'>
                  正在回复 @{inlineReplyTarget.name}
                </span>
                <div className='flex items-center gap-2.5 shrink-0'>
                  <span
                    id={inlineReplyHelpId}
                    className={cn(
                      'tabular-nums',
                      isInlineReplyExceeded
                        ? 'font-bold text-accent-red'
                        : isVerifiedViewer || inlineReplyText.length >= 100
                        ? 'text-light-secondary dark:text-dark-secondary'
                        : 'sr-only'
                    )}
                  >
                    {isInlineReplyExceeded
                      ? `超出 ${(inlineReplyText.length - inlineReplyLimit).toLocaleString()} 字`
                      : `${inlineReplyText.length.toLocaleString()} / ${inlineReplyLimit.toLocaleString()}`}
                  </span>
                  <button
                    type='button'
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      inlineMentionController.closeDropdown();
                      setInlineReplyTarget(null);
                      setInlineReplyText('');
                    }}
                    className='text-light-secondary hover:text-light-primary dark:text-dark-secondary dark:hover:text-dark-primary'
                  >
                    取消
                  </button>
                </div>
              </div>
              <div className='relative flex flex-col'>
                <label htmlFor={inlineReplyInputId} className='sr-only'>
                  {`回复 @${inlineReplyTarget.name}`}
                </label>
                <div className='flex items-end gap-1.5 sm:gap-2'>
                  <textarea
                    id={inlineReplyInputId}
                    ref={inlineInputRef}
                    rows={1}
                    value={inlineReplyText}
                    aria-invalid={isInlineReplyExceeded || undefined}
                    aria-describedby={inlineReplyHelpId}
                    aria-autocomplete='list'
                    aria-expanded={inlineMentionController.isOpen || undefined}
                    aria-controls={
                      inlineMentionController.isOpen
                        ? inlineMentionController.listboxId
                        : undefined
                    }
                    aria-activedescendant={inlineMentionController.activeOptionId}
                    onClick={() => inlineMentionController.syncCaret()}
                    onChange={(e) => {
                      const { value, selectionStart } = e.target;
                      setInlineReplyText(value);
                      inlineMentionController.syncCaret(value, selectionStart);
                    }}
                    onKeyUp={(e) => {
                      if (
                        e.key === 'ArrowLeft' ||
                        e.key === 'ArrowRight' ||
                        e.key === 'Home' ||
                        e.key === 'End'
                      ) {
                        inlineMentionController.syncCaret();
                      }
                    }}
                    onKeyDown={(e) => {
                      if (inlineMentionController.handleKeyDown(e)) {
                        return;
                      }
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        e.stopPropagation();
                        // IME 输入法安全保护：候选词确认时不误提交评论
                        if (e.nativeEvent.isComposing || e.keyCode === 229) {
                          return;
                        }
                        void handleSubmitInlineReply();
                      }
                    }}
                    placeholder={`回复 @${inlineReplyTarget.name}...（输入 @ 可提及同学，Shift+Enter 换行）`}
                    className='xcampus-autosize-textarea min-w-0 flex-1 resize-none rounded-xl border border-light-border bg-main-background px-3 py-2 text-sm text-light-primary outline-none focus:border-main-accent dark:border-dark-border dark:text-dark-primary'
                  />
                  <button
                    type='button'
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      inlineMentionController.triggerAtButton();
                    }}
                    aria-label='提及同学 @'
                    title='提及同学 @'
                    className='flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-light-border bg-main-background text-main-accent transition hover:bg-main-accent/10 dark:border-dark-border'
                  >
                    <HeroIcon iconName='AtSymbolIcon' className='h-4 w-4' />
                  </button>
                  <button
                    type='submit'
                    disabled={
                      submittingInlineReply ||
                      !inlineReplyText.trim() ||
                      isInlineReplyExceeded
                    }
                    className='shrink-0 rounded-full bg-main-accent px-4 py-2 text-xs font-bold text-white transition hover:opacity-90 disabled:opacity-50 cursor-pointer'
                  >
                    {submittingInlineReply ? '发送中...' : '发送回复'}
                  </button>
                </div>
                <MentionDropdown controller={inlineMentionController} />
              </div>
            </form>
          )}

          {/* 二次回复 / 楼中楼嵌套列表 */}
          {!modal && subReplies && subReplies.length > 0 && (
            <div
              className='mt-1.5 flex flex-col gap-2 rounded-2xl border border-light-border/70 bg-main-sidebar-background/60 p-3 dark:border-dark-border/70 dark:bg-zinc-900/50'
              onClick={(e) => e.stopPropagation()}
            >
              {visibleSubReplies.map((sub) => {
                const subUserRaw = (sub.user || sub.author) as any;
                const subAuthorName = sub.isAnonymous
                  ? '匿名用户'
                  : subUserRaw?.name || subUserRaw?.nickname || '用户';
                const subAuthorUsername = sub.isAnonymous
                  ? 'anonymous'
                  : subUserRaw?.username || subUserRaw?.account || 'user';
                const subAvatar = sub.isAnonymous
                  ? '/assets/avatars/anonymous.png'
                  : subUserRaw?.photoURL ||
                    subUserRaw?.avatarUrl ||
                    subUserRaw?.avatar ||
                    '/assets/twitter-avatar.jpg';
                const subTargetName =
                  sub.parent?.name || sub.parent?.username || name || username;
                const subIsOwner = Boolean(
                  (sub as any).isOwner ||
                    (userId &&
                      (userId === sub.createdBy ||
                        userId === subUserRaw?.id ||
                        userId === subUserRaw?.uid))
                );

                return (
                  <div
                    key={sub.id}
                    onClick={preventBubbling(() => handleOpenReplyForSub(sub))}
                    className='group flex items-start gap-2.5 rounded-xl px-2 py-1.5 transition-colors hover:bg-light-primary/5 dark:hover:bg-dark-primary/5 cursor-pointer'
                  >
                    <div
                      className='shrink-0 pt-0.5'
                      onClick={(e) => e.stopPropagation()}
                    >
                      <UserAvatar
                        src={subAvatar}
                        alt={subAuthorName}
                        username={sub.isAnonymous ? undefined : subAuthorUsername}
                        className='!h-6 !w-6'
                      />
                    </div>
                    <div className='min-w-0 flex-1 text-sm leading-relaxed'>
                      <div className='flex flex-wrap items-center justify-between gap-1'>
                        <div className='flex flex-wrap items-center gap-1'>
                          <span className='font-bold text-light-primary dark:text-dark-primary'>
                            {subAuthorName}
                          </span>
                          {!sub.isAnonymous && (
                            <VerifiedBadge
                              verified={Boolean(subUserRaw?.verified)}
                              verifiedType={subUserRaw?.verifiedType}
                              className='h-3.5 w-3.5'
                            />
                          )}
                          {sub.isAnonymous && (
                            <span className='rounded-full bg-light-border/70 px-1.5 py-0.2 text-[10px] text-light-secondary dark:bg-dark-border/70 dark:text-dark-secondary'>
                              匿名
                            </span>
                          )}
                          <span className='text-xs text-light-secondary dark:text-dark-secondary'>
                            回复
                          </span>
                          <span className='font-medium text-main-accent'>
                            @{subTargetName}
                          </span>
                          <span className='text-xs text-light-secondary dark:text-dark-secondary'>
                            · {formatRelativeTime(sub.createdAt, 'zh')}
                          </span>
                        </div>
                        <div className='flex items-center gap-2 shrink-0'>
                          <button
                            type='button'
                            onClick={preventBubbling(() => handleOpenReplyForSub(sub))}
                            className='rounded-full bg-main-accent/10 px-2 py-0.5 text-xs font-bold text-main-accent hover:bg-main-accent/20'
                          >
                            回复
                          </button>
                          {!subIsOwner && (
                            <button
                              type='button'
                              onClick={preventBubbling(() => {
                                if (!userId) {
                                  toast.error('请先登录后再提交举报');
                                  return;
                                }
                                setReportSubTweetId(sub.id);
                              })}
                              className='text-xs text-light-secondary hover:text-rose-500 dark:text-dark-secondary'
                            >
                              举报
                            </button>
                          )}
                          {(subIsOwner || isAdmin) && (
                            <button
                              type='button'
                              onClick={preventBubbling(() => {
                                void handleDeleteSubReply(sub.id);
                              })}
                              className='text-xs text-accent-red opacity-75 hover:opacity-100 hover:underline'
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </div>
                      {sub.text && (() => {
                        const subDisplayText =
                          sub.createdBy === '10000002' ||
                          sub.createdBy === '10000003' ||
                          ['jw', 'yhf'].includes(String(subAuthorUsername).toLowerCase())
                            ? cleanAiPlainText(sub.text)
                            : sub.text;
                        const subPreview = buildCollapsiblePostPreview(subDisplayText);
                        const isSubExpanded = Boolean(expandedSubIds[sub.id]);
                        const subBodyId = `${postBodyId}-sub-${sub.id}`;
                        return (
                          <div className='mt-0.5 flex flex-col'>
                            <p
                              id={subBodyId}
                              className='whitespace-pre-line break-words text-light-primary dark:text-dark-primary'
                            >
                              <RichTweetText
                                text={
                                  subPreview.shouldCollapse && !isSubExpanded
                                    ? subPreview.previewText
                                    : subDisplayText
                                }
                              />
                            </p>
                            {subPreview.shouldCollapse && (
                              <button
                                type='button'
                                aria-expanded={isSubExpanded}
                                aria-controls={subBodyId}
                                onClick={preventBubbling(() =>
                                  setExpandedSubIds((prev) => ({
                                    ...prev,
                                    [sub.id]: !prev[sub.id]
                                  }))
                                )}
                                className='mt-0.5 self-start text-xs font-bold text-main-accent hover:underline'
                              >
                                {isSubExpanded
                                  ? '收起回复'
                                  : `展开全文（共 ${subDisplayText.length.toLocaleString()} 字）`}
                              </button>
                            )}
                          </div>
                        );
                      })()}
                      {sub.images && sub.images.length > 0 && (
                        <div
                          className='mt-1.5 max-w-xs'
                          onClick={(e) => e.stopPropagation()}
                        >
                          <ImagePreview
                            tweet
                            imagesPreview={sub.images}
                            previewCount={sub.images.length}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {subReplies.length > 4 && (
                <button
                  type='button'
                  onClick={preventBubbling(() => setExpandAllSubs((prev) => !prev))}
                  className='mt-0.5 self-start px-2 text-xs font-bold text-main-accent hover:underline'
                >
                  {expandAllSubs
                    ? '收起部分回复'
                    : `展开全部 ${subReplies.length} 条二次回复`}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <motion.article
      data-tweet-id={!modal ? tweetId : undefined}
      className={cn(
        !modal && typeof feedIndex === 'number' && feedIndex >= 5 && 'feed-item-deferred'
      )}
      onClickCapture={(e) => {
        if (!modal && pathname !== '/tweet/[id]') {
          const top = Math.round(e.currentTarget.getBoundingClientRect().top);
          saveFeedScrollSnapshot(asPath || pathname, tweetId, top);
        }
      }}
      {...(!modal ? variants : {})}
      animate={{
        ...variants.animate,
        ...(parentTweet && { transition: { duration: 0.12 } })
      }}
    >
      {reportSubTweetId && (
        <ReportModal
          open={Boolean(reportSubTweetId)}
          tweetId={reportSubTweetId}
          isComment
          onClose={() => setReportSubTweetId(null)}
        />
      )}
      {open && (
        <Modal
          className='flex items-start justify-center'
          modalClassName='bg-main-background rounded-2xl max-w-xl w-full my-8 overflow-hidden'
          open={open}
          closeModal={closeModal}
        >
          <TweetReplyModal tweet={replyTarget} closeModal={closeModal} />
        </Modal>
      )}
      {visModalOpen && (isAdmin || (isOwner && !currentVisibilityLocked)) && (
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
      {isCommentItem || modal ? (
        <div
          className={cn(
            `accent-tab hover-card relative flex flex-col 
             gap-y-4 px-4 py-3 outline-none duration-200`,
            parentTweet
              ? 'mt-0.5 pt-2.5 pb-2'
              : 'border-b border-light-border dark:border-dark-border',
            isCommentItem && 'cursor-pointer'
          )}
          onClick={() => {
            if (isCommentItem) {
              handleOpenReplyForSelf();
            }
          }}
        >
          {cardInnerContent}
        </div>
      ) : (
        <Link href={tweetLink} scroll={false}>
          <a
            className={cn(
              `accent-tab hover-card relative flex flex-col 
               gap-y-4 px-4 py-3 outline-none duration-200 transition-transform active:scale-[0.994]`,
              parentTweet
                ? 'mt-0.5 pt-2.5 pb-2'
                : 'border-b border-light-border dark:border-dark-border'
            )}
            draggable={false}
            onMouseEnter={() => {
              seedTweetDetail(tweet as any);
              prefetchTweetBundle(tweetId);
            }}
            onTouchStart={() => {
              seedTweetDetail(tweet as any);
              prefetchTweetBundle(tweetId);
            }}
            onClick={(e) => {
              markTweetsSeen([tweetId], true, userId);
              seedTweetDetail(tweet as any);
              prefetchTweetBundle(tweetId);
              if (!tweet.isAnonymous && tweetUserData) {
                seedUserProfile(tweetUserData);
              }
              if (pathname !== '/tweet/[id]') {
                const top = Math.round(e.currentTarget.getBoundingClientRect().top);
                saveFeedScrollSnapshot(asPath || pathname, tweetId, top);
              }
              clearFeedScrollSnapshot(tweetLink);
            }}
          >
            {cardInnerContent}
          </a>
        </Link>
      )}
    </motion.article>
  );
}
