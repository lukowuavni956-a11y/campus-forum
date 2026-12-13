// src/pages/notifications.tsx
import { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { HomeLayout } from '@components/layout/common-layout';
import { MainLayout } from '@components/layout/main-layout';
import { MainContainer } from '@components/home/main-container';
import { SEO } from '@components/common/seo';
import { HeroIcon } from '@components/ui/hero-icon';
import { FollowButton } from '@components/ui/follow-button';
import { NotificationSkeletonList } from '@components/ui/skeleton';
import { RichTweetText } from '@components/ui/rich-text';
import { cleanAiPlainText } from '@lib/clean-ai-text';
import { UserAvatar } from '@components/user/user-avatar';
import { MobileSidebar } from '@components/sidebar/mobile-sidebar';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { formatDate } from '@lib/date';
import type { ReactElement, ReactNode } from 'react';
import type { NotificationDTO } from './api/notifications';

const PULL_TRIGGER_THRESHOLD = 52;

export default function NotificationsPage(): JSX.Element {
  const { user, loading: authLoading } = useAuth();
  const { t, locale } = useI18n();
  const [activeTab, setActiveTab] = useState<'all' | 'mentions'>('all');
  const [notifications, setNotifications] = useState<NotificationDTO[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [refreshSuccessTip, setRefreshSuccessTip] = useState<boolean>(false);
  const [handlingInviteId, setHandlingInviteId] = useState<string | null>(null);

  // 下拉刷新手势状态
  const [pullDistance, setPullDistance] = useState<number>(0);
  const touchStartYRef = useRef<number | null>(null);
  const touchStartXRef = useRef<number | null>(null);

  const uid = user?.uid || user?.id || '';

  const loadNotifications = useCallback(
    async (isPullRefresh = false) => {
      if (isPullRefresh) {
        setRefreshing(true);
      } else if (notifications.length === 0) {
        setLoading(true);
      }
      try {
        const res = await fetch(`/api/notifications?_t=${Date.now()}`, {
          credentials: 'include',
          cache: 'no-store'
        });
        const data = res.ok ? await res.json() : { notifications: [] };
        const list = Array.isArray(data.notifications) ? data.notifications : [];
        setNotifications(list);

        if (typeof window !== 'undefined' && uid) {
          localStorage.setItem(`xcampus_notif_seen_${uid}`, String(Date.now()));
          window.dispatchEvent(new CustomEvent('x-campus:notifications-read'));
        }

        if (isPullRefresh) {
          setRefreshSuccessTip(true);
          setTimeout(() => setRefreshSuccessTip(false), 1100);
        }
      } catch {
        if (!isPullRefresh && notifications.length === 0) {
          setNotifications([]);
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
        setPullDistance(0);
      }
    },
    [uid, notifications.length]
  );

  useEffect(() => {
    if (authLoading) return;
    void loadNotifications(false);
  }, [uid, authLoading]);

  useEffect(() => {
    const handleRefreshEvent = () => {
      void loadNotifications(true);
    };
    const handleMessagesRead = () => {
      void loadNotifications(false);
    };
    window.addEventListener('x-campus:notifications-refresh', handleRefreshEvent);
    window.addEventListener('x-campus:messages-read', handleMessagesRead);
    return () => {
      window.removeEventListener('x-campus:notifications-refresh', handleRefreshEvent);
      window.removeEventListener('x-campus:messages-read', handleMessagesRead);
    };
  }, [loadNotifications]);

  // 触摸下拉刷新处理
  const handleTouchStart = (e: React.TouchEvent) => {
    if (typeof window !== 'undefined' && window.scrollY <= 5 && !refreshing) {
      touchStartYRef.current = e.touches[0].clientY;
      touchStartXRef.current = e.touches[0].clientX;
    } else {
      touchStartYRef.current = null;
      touchStartXRef.current = null;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null || touchStartXRef.current === null || refreshing) return;
    if (typeof window !== 'undefined' && window.scrollY > 5) {
      touchStartYRef.current = null;
      setPullDistance(0);
      return;
    }
    const deltaY = e.touches[0].clientY - touchStartYRef.current;
    const deltaX = e.touches[0].clientX - touchStartXRef.current;

    if (deltaY > 10 && deltaY > Math.abs(deltaX) * 1.2) {
      const damped = Math.min(88, Math.round((deltaY - 10) * 0.45));
      setPullDistance(damped);
    } else if (deltaY <= 0) {
      setPullDistance(0);
    }
  };

  const handleTouchEnd = () => {
    if (touchStartYRef.current === null) return;
    touchStartYRef.current = null;
    touchStartXRef.current = null;
    if (pullDistance >= PULL_TRIGGER_THRESHOLD && !refreshing) {
      setPullDistance(46);
      void loadNotifications(true);
    } else {
      setPullDistance(0);
    }
  };

  const handleGroupInviteAction = async (
    e: React.MouseEvent,
    conversationId: string,
    action: 'accept_invite' | 'decline_invite'
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (handlingInviteId) return;
    setHandlingInviteId(conversationId);
    try {
      const res = await fetch('/api/messages/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, conversationId })
      });
      if (res.ok) {
        setNotifications((prev) =>
          prev.filter((n) => !(n.type === 'GROUP_INVITE' && n.conversationId === conversationId))
        );
      }
    } finally {
      setHandlingInviteId(null);
    }
  };

  const filtered =
    activeTab === 'all'
      ? notifications
      : notifications.filter(
          (n) =>
            n.type === 'MENTION' ||
            n.type === 'REPLY' ||
            n.type === 'MESSAGE' ||
            n.type === 'GROUP_INVITE' ||
            n.type === 'REPORT' ||
            n.type === 'SUB_ADMIN_AUDIT' ||
            n.type === 'SYSTEM'
        );

  const renderBadge = (type: NotificationDTO['type']) => {
    switch (type) {
      case 'LIKE':
        return (
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-pink-500/10 text-pink-500'>
            <HeroIcon iconName='HeartIcon' solid className='h-5 w-5' />
          </div>
        );
      case 'REPOST':
        return (
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-500'>
            <HeroIcon iconName='ArrowPathRoundedSquareIcon' className='h-5 w-5' />
          </div>
        );
      case 'BOOKMARK':
        return (
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-amber-500/10 text-amber-500'>
            <HeroIcon iconName='BookmarkIcon' solid className='h-5 w-5' />
          </div>
        );
      case 'MENTION':
        return (
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-sky-500/10 text-sky-500'>
            <HeroIcon iconName='AtSymbolIcon' className='h-5 w-5' />
          </div>
        );
      case 'REPLY':
        return (
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-main-accent/10 text-main-accent'>
            <HeroIcon iconName='ChatBubbleOvalLeftIcon' solid className='h-5 w-5' />
          </div>
        );
      case 'FOLLOW':
        return (
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-sky-500/10 text-sky-500'>
            <HeroIcon iconName='UserPlusIcon' solid className='h-5 w-5' />
          </div>
        );
      case 'GROUP_INVITE':
        return (
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-amber-500/10 text-amber-500'>
            <HeroIcon iconName='UserGroupIcon' solid className='h-5 w-5' />
          </div>
        );
      case 'MESSAGE':
        return (
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-purple-500/10 text-purple-500'>
            <HeroIcon iconName='LockClosedIcon' solid className='h-5 w-5' />
          </div>
        );
      case 'REPORT':
        return (
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-rose-500/15 text-rose-500'>
            <HeroIcon iconName='FlagIcon' solid className='h-5 w-5' />
          </div>
        );
      case 'SUB_ADMIN_AUDIT':
        return (
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'>
            <HeroIcon iconName='ShieldCheckIcon' solid className='h-5 w-5' />
          </div>
        );
      default:
        return (
          <div className='flex h-8 w-8 items-center justify-center rounded-full bg-amber-500/10 text-amber-500'>
            <HeroIcon iconName='ShieldCheckIcon' solid className='h-5 w-5' />
          </div>
        );
    }
  };

  const renderActionLabel = (item: NotificationDTO) => {
    if (locale === 'zh') {
      switch (item.type) {
        case 'LIKE':
          return '点赞了你的帖子';
        case 'REPOST':
          return '转发了你的帖子';
        case 'BOOKMARK':
          return '收藏了你的帖子';
        case 'MENTION':
          return item.isCommentMention ? '在评论中 @提到了你' : '在帖子中 @提到了你';
        case 'REPLY':
          return '评论/回复了你的动态';
        case 'FOLLOW':
          return '关注了你';
        case 'GROUP_INVITE':
          return `邀请你加入群聊「${item.groupName || '群聊'}」`;
        case 'MESSAGE':
          return '向你发送了加密私信';
        case 'REPORT':
          return '提交了一条举报（点击进入审核台）';
        case 'SUB_ADMIN_AUDIT':
          return '执行了子管理操作（点击复核或撤销）';
        default:
          return '系统安全通知';
      }
    }
    switch (item.type) {
      case 'LIKE':
        return 'liked your post';
      case 'REPOST':
        return 'reposted your post';
      case 'BOOKMARK':
        return 'bookmarked your post';
      case 'MENTION':
        return item.isCommentMention ? 'mentioned you in a comment' : 'mentioned you in a post';
      case 'REPLY':
        return 'replied to your post';
      case 'FOLLOW':
        return 'followed you';
      case 'GROUP_INVITE':
        return `invited you to join "${item.groupName || 'Group'}"`;
      case 'MESSAGE':
        return 'sent you an encrypted message';
      case 'SUB_ADMIN_AUDIT':
        return 'performed a sub-admin action (click to audit)';
      default:
        return 'security notification';
    }
  };

  return (
    <MainContainer>
      <SEO title={`${t('nav.notifications') || 'Notifications'} / JW`} />

      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
      >
        <header className='sticky top-0 z-20 border-b border-light-border bg-white/80 backdrop-blur-md dark:border-dark-border dark:bg-black/80'>
          <div className='flex items-center justify-between px-4 py-3'>
            <div className='flex items-center gap-3'>
              <div className='xs:hidden'>
                <MobileSidebar />
              </div>
              <h1 className='text-xl font-bold text-light-primary dark:text-dark-primary'>
                {t('nav.notifications') || 'Notifications'}
              </h1>
            </div>
            <div className='flex items-center gap-2'>
              <button
                type='button'
                onClick={() => void loadNotifications(true)}
                disabled={refreshing}
                className='inline-flex items-center justify-center rounded-full p-2 text-light-secondary hover:bg-light-primary/10 hover:text-light-primary dark:text-dark-secondary dark:hover:bg-dark-primary/10 dark:hover:text-dark-primary transition'
                title={locale === 'zh' ? '刷新通知' : 'Refresh notifications'}
              >
                <HeroIcon
                  iconName='ArrowPathIcon'
                  className={`h-5 w-5 ${refreshing ? 'animate-spin text-main-accent' : ''}`}
                />
              </button>
            </div>
          </div>

          <div className='flex h-[53px] w-full'>
            <button
              type='button'
              onClick={() => {
                if (activeTab === 'all') {
                  void loadNotifications(true);
                } else {
                  setActiveTab('all');
                }
              }}
              className='relative flex flex-1 items-center justify-center text-[15px] transition-colors hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
            >
              <span
                className={
                  activeTab === 'all'
                    ? 'font-bold text-light-primary dark:text-dark-primary'
                    : 'font-medium text-light-secondary dark:text-dark-secondary'
                }
              >
                {locale === 'zh' ? '全部' : 'All'}
              </span>
              {activeTab === 'all' && (
                <motion.div
                  layoutId='notifTabIndicator'
                  className='absolute bottom-0 h-[4px] w-14 rounded-full bg-[#1D9BF0]'
                  transition={{ type: 'spring', stiffness: 450, damping: 35 }}
                />
              )}
            </button>

            <button
              type='button'
              onClick={() => {
                if (activeTab === 'mentions') {
                  void loadNotifications(true);
                } else {
                  setActiveTab('mentions');
                }
              }}
              className='relative flex flex-1 items-center justify-center text-[15px] transition-colors hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
            >
              <span
                className={
                  activeTab === 'mentions'
                    ? 'font-bold text-light-primary dark:text-dark-primary'
                    : 'font-medium text-light-secondary dark:text-dark-secondary'
                }
              >
                {locale === 'zh' ? '提及与回复' : 'Mentions & Replies'}
              </span>
              {activeTab === 'mentions' && (
                <motion.div
                  layoutId='notifTabIndicator'
                  className='absolute bottom-0 h-[4px] w-20 rounded-full bg-[#1D9BF0]'
                  transition={{ type: 'spring', stiffness: 450, damping: 35 }}
                />
              )}
            </button>
          </div>
        </header>

        {/* 下拉刷新动态指示条 */}
        {(pullDistance > 0 || refreshing || refreshSuccessTip) && (
          <div
            style={{
              height: refreshSuccessTip ? 38 : refreshing ? 46 : pullDistance
            }}
            className='flex items-center justify-center overflow-hidden border-b border-light-border/60 dark:border-dark-border/60 bg-main-sidebar-background/60 text-xs font-bold text-main-accent transition-all duration-150'
          >
            {refreshSuccessTip ? (
              <span>✓ 已刷新最新通知</span>
            ) : refreshing ? (
              <div className='flex items-center gap-2'>
                <HeroIcon iconName='ArrowPathIcon' className='h-4 w-4 animate-spin' />
                <span>正在同步最新通知...</span>
              </div>
            ) : pullDistance >= PULL_TRIGGER_THRESHOLD ? (
              <span>↑ 松开立即刷新通知</span>
            ) : (
              <span className='text-light-secondary dark:text-dark-secondary'>↓ 下拉刷新通知</span>
            )}
          </div>
        )}

        <section className='divide-y divide-light-border dark:divide-dark-border pb-20 min-h-[60vh]'>
          {authLoading || loading ? (
            <NotificationSkeletonList count={6} />
          ) : !user ? (
            <div className='flex flex-col items-center justify-center p-12 text-center space-y-3'>
              <HeroIcon iconName='BellIcon' className='h-12 w-12 text-light-secondary' />
              <h2 className='text-lg font-bold text-light-primary dark:text-dark-primary'>
                {locale === 'zh' ? '请登录后查看校园互动通知' : 'Sign in to view notifications'}
              </h2>
            </div>
          ) : filtered.length === 0 ? (
            <div className='flex flex-col items-center justify-center p-12 text-center space-y-3 text-light-secondary dark:text-dark-secondary'>
              <HeroIcon iconName='BellIcon' className='h-12 w-12 opacity-60' />
              <h2 className='text-lg font-bold text-light-primary dark:text-dark-primary'>
                {locale === 'zh' ? '暂无新通知' : 'Nothing to see here — yet'}
              </h2>
              <p className='text-xs max-w-xs'>
                {locale === 'zh'
                  ? '当有同学点赞、转发、收藏、回复你的动态或向你发送端到端加密私信时，会第一时间显示在这里。'
                  : 'Likes, reposts, replies, and encrypted messages will show up here.'}
              </p>
            </div>
          ) : (
            filtered.map((item) => (
              <Link href={item.href} key={item.id}>
                <a className='flex items-start gap-3.5 px-4 py-3.5 transition-colors hover:bg-light-primary/[0.03] dark:hover:bg-dark-primary/[0.04]'>
                  <div className='mt-0.5 shrink-0'>{renderBadge(item.type)}</div>
                  <div className='flex-1 min-w-0 space-y-1.5'>
                    <div className='flex items-center justify-between gap-2'>
                      <div className='flex items-center gap-2 min-w-0'>
                        <UserAvatar
                          src={item.actor.avatar}
                          alt={item.actor.nickname}
                          size={32}
                          username={item.actor.isAnonymous ? undefined : item.actor.account}
                        />
                        <div className='text-sm truncate'>
                          <span className='font-bold text-light-primary dark:text-dark-primary'>
                            {item.actor.nickname}
                          </span>{' '}
                          <span className='text-light-secondary dark:text-dark-secondary'>
                            {renderActionLabel(item)}
                          </span>
                        </div>
                      </div>
                      <div className='flex items-center gap-2 shrink-0'>
                        <span className='text-xs text-light-secondary dark:text-dark-secondary'>
                          {formatDate(item.createdAt, 'tweet')}
                        </span>
                        {item.type === 'FOLLOW' && !item.actor.isAnonymous && item.actor.uid && (
                          <div onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}>
                            <FollowButton
                              userTargetId={item.actor.uid}
                              userTargetUsername={item.actor.account}
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    {item.replyContent && (
                      <p className='text-sm text-light-primary dark:text-dark-primary break-words'>
                        <RichTweetText
                          text={
                            item.actor.uid === '10000002' ||
                            item.actor.uid === '10000003' ||
                            ['jw', 'yhf'].includes(String(item.actor.account || '').toLowerCase())
                              ? cleanAiPlainText(item.replyContent)
                              : item.replyContent
                          }
                          disableLinks
                        />
                      </p>
                    )}

                    {item.targetTweetContent && (
                      <p className='text-xs text-light-secondary dark:text-dark-secondary line-clamp-2 rounded-xl bg-main-sidebar-background px-3 py-2 border border-light-border/60 dark:border-dark-border/60'>
                        <RichTweetText text={item.targetTweetContent} disableLinks />
                      </p>
                    )}

                    {item.type === 'GROUP_INVITE' && item.conversationId && (
                      <div className='flex items-center gap-2 pt-1'>
                        <button
                          type='button'
                          disabled={handlingInviteId === item.conversationId}
                          onClick={(e) =>
                            void handleGroupInviteAction(e, item.conversationId!, 'accept_invite')
                          }
                          className='px-3.5 py-1.5 rounded-full bg-[#1D9BF0] text-white text-xs font-bold hover:bg-[#1A8CD8] transition disabled:opacity-50'
                        >
                          {locale === 'zh' ? '同意加入' : 'Accept'}
                        </button>
                        <button
                          type='button'
                          disabled={handlingInviteId === item.conversationId}
                          onClick={(e) =>
                            void handleGroupInviteAction(e, item.conversationId!, 'decline_invite')
                          }
                          className='px-3.5 py-1.5 rounded-full border border-light-border dark:border-dark-border text-light-secondary dark:text-dark-secondary text-xs font-bold hover:bg-rose-500/10 hover:text-rose-500 hover:border-rose-500/30 transition disabled:opacity-50'
                        >
                          {locale === 'zh' ? '拒绝' : 'Decline'}
                        </button>
                      </div>
                    )}
                  </div>
                </a>
              </Link>
            ))
          )}
        </section>
      </div>
    </MainContainer>
  );
}

NotificationsPage.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>
    <HomeLayout>{page}</HomeLayout>
  </MainLayout>
);

