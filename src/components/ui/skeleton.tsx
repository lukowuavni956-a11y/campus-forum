// src/components/ui/skeleton.tsx
import cn from 'clsx';

interface SkeletonBoneProps {
  className?: string;
}

export function SkeletonBone({ className }: SkeletonBoneProps): JSX.Element {
  return <div aria-hidden='true' className={cn('skeleton-shimmer rounded-md', className)} />;
}

interface TweetSkeletonCardProps {
  withMedia?: boolean;
  compact?: boolean;
  variantIndex?: number;
}

const TEXT_WIDTH_PATTERNS: readonly (readonly string[])[] = [
  ['w-[92%]', 'w-[78%]', 'w-[54%]'],
  ['w-[86%]', 'w-[62%]'],
  ['w-[95%]', 'w-[84%]', 'w-[68%]'],
  ['w-[76%]', 'w-[45%]']
];

export function TweetSkeletonCard({
  withMedia = false,
  compact = false,
  variantIndex = 0
}: TweetSkeletonCardProps): JSX.Element {
  const lines = TEXT_WIDTH_PATTERNS[variantIndex % TEXT_WIDTH_PATTERNS.length];

  return (
    <div
      aria-hidden='true'
      className={cn(
        'border-b border-light-border dark:border-dark-border px-4',
        compact ? 'py-3' : 'py-3.5'
      )}
    >
      <div className='grid grid-cols-[auto,1fr] gap-3'>
        <SkeletonBone
          className={cn(
            'shrink-0 rounded-full',
            compact ? 'h-10 w-10' : 'h-12 w-12'
          )}
        />
        <div className='flex min-w-0 flex-col gap-2.5 pt-0.5'>
          {/* 作者昵称 + 认证标 + @账号 + 时间 */}
          <div className='flex items-center justify-between gap-2'>
            <div className='flex items-center gap-2 min-w-0'>
              <SkeletonBone className='h-4 w-24 rounded-md' />
              <SkeletonBone className='h-3.5 w-16 rounded-md opacity-80' />
              <SkeletonBone className='h-3 w-10 rounded-md opacity-65' />
            </div>
            <SkeletonBone className='h-3.5 w-5 rounded-full opacity-60' />
          </div>

          {/* 帖子正文段落 */}
          <div className='flex flex-col gap-2'>
            {lines.slice(0, compact ? 2 : lines.length).map((widthCls, i) => (
              <SkeletonBone key={i} className={cn('h-3.5 rounded-md', widthCls)} />
            ))}
          </div>

          {/* 可选配图/视频占位框 */}
          {withMedia && !compact && (
            <SkeletonBone className='mt-1 h-48 sm:h-56 w-full rounded-2xl' />
          )}

          {/* 底部操作图标栏 */}
          <div className='mt-1 flex max-w-md items-center justify-between pr-4 pt-0.5'>
            <SkeletonBone className='h-4 w-10 rounded-full opacity-75' />
            <SkeletonBone className='h-4 w-10 rounded-full opacity-75' />
            <SkeletonBone className='h-4 w-10 rounded-full opacity-75' />
            <SkeletonBone className='h-4 w-12 rounded-full opacity-75' />
            <SkeletonBone className='h-4 w-6 rounded-full opacity-70' />
          </div>
        </div>
      </div>
    </div>
  );
}

interface FeedSkeletonProps {
  count?: number;
  showMedia?: boolean;
  compact?: boolean;
  className?: string;
}

export function FeedSkeleton({
  count = 5,
  showMedia = true,
  compact = false,
  className
}: FeedSkeletonProps): JSX.Element {
  return (
    <div role='status' aria-busy='true' aria-live='polite' className={cn('w-full', className)}>
      <span className='sr-only'>正在加载动态内容...</span>
      {Array.from({ length: count }).map((_, idx) => (
        <TweetSkeletonCard
          key={idx}
          variantIndex={idx}
          compact={compact}
          withMedia={showMedia && (idx === 1 || idx === 4)}
        />
      ))}
    </div>
  );
}

export function ReplyListSkeleton({ count = 3 }: { count?: number }): JSX.Element {
  return (
    <div role='status' aria-busy='true' aria-live='polite' className='w-full'>
      <span className='sr-only'>正在加载评论列表...</span>
      {Array.from({ length: count }).map((_, idx) => (
        <TweetSkeletonCard key={idx} variantIndex={idx + 1} compact />
      ))}
    </div>
  );
}

export function TweetDetailSkeleton(): JSX.Element {
  return (
    <div role='status' aria-busy='true' aria-live='polite' className='w-full'>
      <span className='sr-only'>正在加载帖子详情...</span>
      <div
        aria-hidden='true'
        className='flex flex-col gap-3.5 border-b border-light-border dark:border-dark-border px-4 py-3.5'
      >
        {/* 顶部作者信息栏 */}
        <div className='flex items-center justify-between gap-3'>
          <div className='flex items-center gap-3'>
            <SkeletonBone className='h-12 w-12 shrink-0 rounded-full' />
            <div className='flex flex-col gap-1.5'>
              <SkeletonBone className='h-4 w-28 rounded-md' />
              <SkeletonBone className='h-3.5 w-20 rounded-md opacity-75' />
            </div>
          </div>
          <SkeletonBone className='h-6 w-6 rounded-full opacity-70' />
        </div>

        {/* 主贴大字号正文 */}
        <div className='flex flex-col gap-2.5 pt-1'>
          <SkeletonBone className='h-4 w-[96%] rounded-md' />
          <SkeletonBone className='h-4 w-[88%] rounded-md' />
          <SkeletonBone className='h-4 w-[64%] rounded-md' />
        </div>

        {/* 配图占位 */}
        <SkeletonBone className='mt-0.5 h-56 sm:h-64 w-full rounded-2xl' />

        {/* 发布时间与浏览量 */}
        <div className='flex items-center gap-3 pt-1'>
          <SkeletonBone className='h-3.5 w-32 rounded-md opacity-75' />
          <SkeletonBone className='h-3.5 w-20 rounded-md opacity-75' />
        </div>

        {/* 互动统计分割栏 */}
        <div className='flex items-center gap-6 border-y border-light-border dark:border-dark-border py-3'>
          <SkeletonBone className='h-4 w-16 rounded-md' />
          <SkeletonBone className='h-4 w-16 rounded-md' />
          <SkeletonBone className='h-4 w-16 rounded-md' />
        </div>

        {/* 操作按钮栏 */}
        <div className='flex items-center justify-around py-1'>
          <SkeletonBone className='h-5 w-5 rounded-full opacity-75' />
          <SkeletonBone className='h-5 w-5 rounded-full opacity-75' />
          <SkeletonBone className='h-5 w-5 rounded-full opacity-75' />
          <SkeletonBone className='h-5 w-5 rounded-full opacity-75' />
          <SkeletonBone className='h-5 w-5 rounded-full opacity-75' />
        </div>

        {/* 快捷回复输入框骨架 */}
        <div className='flex items-center gap-3 border-t border-light-border dark:border-dark-border pt-3'>
          <SkeletonBone className='h-10 w-10 shrink-0 rounded-full' />
          <SkeletonBone className='h-9 flex-1 rounded-full opacity-70' />
          <SkeletonBone className='h-8 w-16 shrink-0 rounded-full' />
        </div>
      </div>

      {/* 下方评论列表骨架 */}
      <ReplyListSkeleton count={3} />
    </div>
  );
}

export function ProfileHeaderSkeleton({ showTabs = true }: { showTabs?: boolean }): JSX.Element {
  return (
    <div aria-hidden='true' className='w-full'>
      {/* 顶部封面横幅 */}
      <SkeletonBone className='mt-0.5 h-36 xs:h-48 sm:h-52 w-full rounded-none' />

      {/* 头像 + 右侧操作按钮 + 资料详情 */}
      <div className='relative flex flex-col gap-3 px-4 py-3'>
        <div className='flex justify-between items-start'>
          <div className='-mt-16 xs:-mt-20 sm:-mt-24 rounded-full bg-main-background p-1'>
            <SkeletonBone className='h-24 w-24 xs:h-28 xs:w-28 sm:h-32 sm:w-32 rounded-full' />
          </div>
          <div className='flex items-center gap-2 pt-1'>
            <SkeletonBone className='h-9 w-9 rounded-full' />
            <SkeletonBone className='h-9 w-24 rounded-full' />
          </div>
        </div>

        {/* 昵称与账号 */}
        <div className='flex flex-col gap-2 pt-1'>
          <SkeletonBone className='h-6 w-36 rounded-md' />
          <SkeletonBone className='h-3.5 w-24 rounded-md opacity-75' />
        </div>

        {/* 简介 */}
        <div className='flex flex-col gap-1.5 pt-0.5'>
          <SkeletonBone className='h-3.5 w-[82%] rounded-md' />
          <SkeletonBone className='h-3.5 w-[56%] rounded-md' />
        </div>

        {/* 校园年级班级徽章与注册日期 */}
        <div className='flex flex-wrap items-center gap-3 pt-0.5'>
          <SkeletonBone className='h-4 w-28 rounded-full opacity-80' />
          <SkeletonBone className='h-4 w-32 rounded-full opacity-75' />
        </div>

        {/* 关注与粉丝计数 */}
        <div className='flex items-center gap-5 pt-0.5'>
          <SkeletonBone className='h-4 w-20 rounded-md' />
          <SkeletonBone className='h-4 w-20 rounded-md' />
        </div>
      </div>

      {/* 个人主页 4 栏导航标签栏 */}
      {showTabs && (
        <div className='grid grid-cols-4 border-b border-light-border dark:border-dark-border h-[52px] px-2'>
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className='flex items-center justify-center relative'>
              <SkeletonBone className='h-4 w-12 rounded-md' />
              {i === 0 && (
                <div className='absolute bottom-0 h-1 w-14 rounded-full bg-main-accent/40' />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ProfilePageSkeleton({ feedCount = 4 }: { feedCount?: number }): JSX.Element {
  return (
    <div role='status' aria-busy='true' aria-live='polite' className='w-full'>
      <span className='sr-only'>正在加载个人主页...</span>
      <ProfileHeaderSkeleton showTabs />
      <FeedSkeleton count={feedCount} showMedia />
    </div>
  );
}

export function UserCardSkeletonList({
  count = 4,
  compact = false
}: {
  count?: number;
  compact?: boolean;
}): JSX.Element {
  return (
    <div role='status' aria-busy='true' aria-live='polite' className='w-full'>
      <span className='sr-only'>正在加载用户列表...</span>
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          aria-hidden='true'
          className={cn(
            'flex items-start justify-between gap-3 px-4',
            compact
              ? 'py-3'
              : 'py-3.5 border-b border-light-border dark:border-dark-border'
          )}
        >
          <div className='flex items-start gap-3 min-w-0 flex-1'>
            <SkeletonBone className='h-11 w-11 shrink-0 rounded-full' />
            <div className='flex flex-col gap-1.5 min-w-0 flex-1 pt-0.5'>
              <SkeletonBone className='h-4 w-24 rounded-md' />
              <SkeletonBone className='h-3 w-16 rounded-md opacity-75' />
              {!compact && <SkeletonBone className='mt-0.5 h-3.5 w-[78%] rounded-md opacity-85' />}
            </div>
          </div>
          <SkeletonBone className='h-8 w-20 shrink-0 rounded-full mt-1' />
        </div>
      ))}
    </div>
  );
}

export function NotificationSkeletonList({ count = 6 }: { count?: number }): JSX.Element {
  return (
    <div role='status' aria-busy='true' aria-live='polite' className='w-full'>
      <span className='sr-only'>正在加载通知列表...</span>
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          aria-hidden='true'
          className='flex items-start gap-3.5 border-b border-light-border dark:border-dark-border px-4 py-3.5'
        >
          <SkeletonBone className='mt-1 h-6 w-6 shrink-0 rounded-full opacity-75' />
          <div className='flex flex-1 flex-col gap-2 min-w-0'>
            <SkeletonBone className='h-9 w-9 rounded-full' />
            <SkeletonBone className='h-4 w-52 max-w-[85%] rounded-md' />
            <SkeletonBone
              className={cn(
                'h-3.5 rounded-md opacity-80',
                idx % 2 === 0 ? 'w-[84%]' : 'w-[62%]'
              )}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function TrendsSkeleton({
  count = 4,
  inTrendsPage = false
}: {
  count?: number;
  inTrendsPage?: boolean;
}): JSX.Element {
  return (
    <div
      role='status'
      aria-busy='true'
      aria-live='polite'
      className={cn('px-4 py-3 flex flex-col gap-4', inTrendsPage && 'mt-1')}
    >
      <span className='sr-only'>正在加载热门话题...</span>
      {!inTrendsPage && <SkeletonBone className='h-6 w-28 rounded-md mb-0.5' />}
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} aria-hidden='true' className='flex flex-col gap-1.5 py-0.5'>
          <SkeletonBone className='h-3 w-24 rounded-md opacity-70' />
          <SkeletonBone
            className={cn('h-4 rounded-md', idx % 2 === 0 ? 'w-40' : 'w-32')}
          />
          <SkeletonBone className='h-3 w-20 rounded-md opacity-70' />
        </div>
      ))}
    </div>
  );
}

export function ConversationListSkeleton({
  count = 7,
  compact = false
}: {
  count?: number;
  compact?: boolean;
}): JSX.Element {
  return (
    <div role='status' aria-busy='true' aria-live='polite' className='w-full'>
      <span className='sr-only'>正在加载会话列表...</span>
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          aria-hidden='true'
          className={cn(
            'flex items-center gap-3.5',
            compact ? 'px-3.5 py-2.5' : 'px-4 py-3'
          )}
        >
          <SkeletonBone
            className={cn(
              'shrink-0 rounded-full',
              compact ? 'h-10 w-10' : 'h-11 w-11'
            )}
          />
          <div className='flex min-w-0 flex-1 flex-col gap-2'>
            <div className='flex items-center justify-between gap-2'>
              <div className='flex items-center gap-1.5 min-w-0'>
                <SkeletonBone
                  className={cn(
                    'h-4 rounded-md',
                    idx % 3 === 0 ? 'w-28' : idx % 3 === 1 ? 'w-20' : 'w-24'
                  )}
                />
                {idx < 2 && <SkeletonBone className='h-3.5 w-3.5 rounded-full opacity-75' />}
              </div>
              <SkeletonBone className='h-3 w-10 shrink-0 rounded-md opacity-65' />
            </div>
            <SkeletonBone
              className={cn(
                'h-3.5 rounded-md opacity-75',
                idx % 2 === 0 ? 'w-[82%]' : 'w-[60%]'
              )}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ChatMessagesSkeleton(): JSX.Element {
  return (
    <div
      role='status'
      aria-busy='true'
      aria-live='polite'
      className='flex flex-1 flex-col justify-between overflow-hidden px-4 py-5 sm:px-6'
    >
      <span className='sr-only'>正在加载聊天记录...</span>
      {/* 顶部对端资料摘要骨架 */}
      <div aria-hidden='true' className='mx-auto flex flex-col items-center gap-2 pt-2 pb-4'>
        <SkeletonBone className='h-14 w-14 rounded-full' />
        <SkeletonBone className='h-4 w-28 rounded-md' />
        <SkeletonBone className='h-3 w-36 rounded-md opacity-70' />
      </div>

      {/* 聊天气泡骨架流 */}
      <div aria-hidden='true' className='flex flex-col gap-4 my-auto py-2'>
        <div className='mx-auto'>
          <SkeletonBone className='h-3 w-24 rounded-full opacity-60' />
        </div>
        <div className='flex items-end gap-2.5 max-w-[76%]'>
          <SkeletonBone className='h-8 w-8 shrink-0 rounded-full' />
          <SkeletonBone className='h-12 w-56 sm:w-64 rounded-2xl rounded-bl-sm' />
        </div>
        <div className='flex items-end justify-end'>
          <SkeletonBone className='h-10 w-48 sm:w-56 rounded-2xl rounded-br-sm opacity-85' />
        </div>
        <div className='flex items-end gap-2.5 max-w-[80%]'>
          <SkeletonBone className='h-8 w-8 shrink-0 rounded-full' />
          <SkeletonBone className='h-16 w-64 sm:w-80 rounded-2xl rounded-bl-sm' />
        </div>
        <div className='flex items-end justify-end'>
          <SkeletonBone className='h-11 w-40 sm:w-52 rounded-2xl rounded-br-sm opacity-85' />
        </div>
      </div>
    </div>
  );
}

export function ChatWindowSkeleton(): JSX.Element {
  return (
    <div
      aria-hidden='true'
      className='flex h-full w-full flex-col bg-white dark:bg-black overflow-hidden'
    >
      {/* 顶部栏骨架 */}
      <div className='flex h-[54px] md:h-[56px] shrink-0 items-center justify-between border-b border-[#EFF3F4] dark:border-[#2F3336] px-4 md:px-5'>
        <div className='flex items-center gap-2.5'>
          <SkeletonBone className='h-9 w-9 rounded-full shrink-0' />
          <div className='flex flex-col gap-1.5'>
            <SkeletonBone className='h-4 w-28 rounded-md' />
            <SkeletonBone className='hidden md:block h-3 w-36 rounded-md opacity-70' />
          </div>
        </div>
        <div className='flex items-center gap-2'>
          <SkeletonBone className='h-8 w-8 rounded-full opacity-75' />
          <SkeletonBone className='h-8 w-8 rounded-full opacity-75' />
          <SkeletonBone className='h-8 w-8 rounded-full opacity-75' />
        </div>
      </div>

      {/* 消息流骨架 */}
      <ChatMessagesSkeleton />

      {/* 底部输入栏骨架 */}
      <div className='flex shrink-0 items-center gap-2.5 px-3 py-2.5 sm:px-4 md:px-5 border-t border-[#EFF3F4]/60 dark:border-[#2F3336]/60'>
        <SkeletonBone className='h-10 w-10 shrink-0 rounded-full' />
        <SkeletonBone className='h-10 flex-1 rounded-full' />
      </div>
    </div>
  );
}

export function MessagesPageSkeleton({
  listWidth = 350,
  chatWidth = 640,
  showChatOnMobile = false,
  hasActiveTarget = false
}: {
  listWidth?: number;
  chatWidth?: number;
  showChatOnMobile?: boolean;
  hasActiveTarget?: boolean;
}): JSX.Element {
  return (
    <main
      role='status'
      aria-busy='true'
      aria-live='polite'
      style={
        {
          '--chat-list-w': `${listWidth}px`,
          '--chat-win-w': `${chatWidth}px`
        } as React.CSSProperties
      }
      className='relative flex w-full bg-white dark:bg-black overflow-hidden md:h-screen md:max-h-screen md:w-auto md:shrink-0 border-r border-[#EFF3F4] dark:border-[#2F3336]'
    >
      <span className='sr-only'>正在加载加密私信与智能体对话...</span>

      {/* 左栏：会话列表骨架 */}
      <section
        className={cn(
          'fixed inset-x-0 top-0 bottom-[53px] z-20 flex-col overflow-hidden bg-white dark:bg-black md:static md:z-auto md:h-full md:w-[var(--chat-list-w)] md:shrink-0 border-r border-[#EFF3F4] dark:border-[#2F3336]',
          showChatOnMobile ? 'hidden md:flex' : 'flex'
        )}
      >
        <div className='grid h-[54px] shrink-0 grid-cols-[1fr_auto_1fr] items-center px-4'>
          <SkeletonBone className='h-[34px] w-[34px] rounded-full justify-self-start' />
          <SkeletonBone className='h-5 w-14 rounded-md' />
          <SkeletonBone className='h-7 w-16 rounded-full justify-self-end' />
        </div>
        <div className='px-4 pt-1 pb-2 shrink-0'>
          <SkeletonBone className='h-[40px] w-full rounded-full' />
        </div>
        <div className='px-4 pb-2.5 border-b border-[#EFF3F4] dark:border-[#2F3336] shrink-0'>
          <div className='rounded-2xl bg-[#F7F9F9] dark:bg-[#16181C] border border-[#EFF3F4] dark:border-[#2F3336] p-2 space-y-1.5'>
            <div className='flex items-center justify-between px-1'>
              <SkeletonBone className='h-3 w-16 rounded-md opacity-70' />
              <SkeletonBone className='h-3.5 w-6 rounded-full opacity-60' />
            </div>
            <div className='grid grid-cols-2 gap-2'>
              <SkeletonBone className='h-[52px] w-full rounded-xl' />
              <SkeletonBone className='h-[52px] w-full rounded-xl' />
            </div>
          </div>
        </div>
        <ConversationListSkeleton count={6} />
      </section>

      {/* 右栏：聊天主视窗骨架 */}
      <section
        className={cn(
          showChatOnMobile
            ? 'fixed inset-x-0 top-0 bottom-0 z-40 flex w-full flex-col overflow-hidden bg-white dark:bg-black md:static md:z-auto md:h-full md:w-[var(--chat-win-w)] md:shrink-0'
            : 'hidden md:flex md:h-full md:w-[var(--chat-win-w)] md:shrink-0 md:flex-col overflow-hidden bg-white dark:bg-black'
        )}
      >
        {hasActiveTarget ? (
          <ChatWindowSkeleton />
        ) : (
          <div aria-hidden='true' className='mx-auto flex h-full w-full max-w-[420px] flex-col justify-center gap-4 px-10'>
            <SkeletonBone className='h-12 w-12 rounded-2xl' />
            <SkeletonBone className='h-8 w-48 rounded-lg' />
            <div className='flex flex-col gap-2'>
              <SkeletonBone className='h-4 w-full rounded-md opacity-80' />
              <SkeletonBone className='h-4 w-3/4 rounded-md opacity-75' />
            </div>
            <div className='flex items-center gap-3 pt-2'>
              <SkeletonBone className='h-11 w-28 rounded-full' />
              <SkeletonBone className='h-11 w-28 rounded-full opacity-80' />
            </div>
          </div>
        )}
      </section>
    </main>
  );
}

export function SettingsVaultSkeleton(): JSX.Element {
  return (
    <div role='status' aria-busy='true' aria-live='polite' className='space-y-4 py-2'>
      <span className='sr-only'>正在加载加密安全设置...</span>
      <div
        aria-hidden='true'
        className='flex items-center justify-between gap-4 rounded-xl border border-[#EFF3F4] dark:border-[#2F3336] p-4'
      >
        <div className='flex flex-1 flex-col gap-2'>
          <SkeletonBone className='h-4 w-44 rounded-md' />
          <SkeletonBone className='h-3.5 w-[80%] rounded-md opacity-75' />
        </div>
        <SkeletonBone className='h-6 w-6 shrink-0 rounded-md' />
      </div>
      <div aria-hidden='true' className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
        <SkeletonBone className='h-11 w-full rounded-xl' />
        <SkeletonBone className='h-11 w-full rounded-xl' />
      </div>
    </div>
  );
}

export function SettingsPageSkeleton(): JSX.Element {
  return (
    <div role='status' aria-busy='true' aria-live='polite' className='w-full'>
      <span className='sr-only'>正在加载设置和隐私...</span>
      <div
        aria-hidden='true'
        className='flex h-[54px] items-center gap-3 border-b border-light-border dark:border-dark-border px-4'
      >
        <SkeletonBone className='h-8 w-8 rounded-full' />
        <div className='flex flex-col gap-1.5'>
          <SkeletonBone className='h-4 w-28 rounded-md' />
          <SkeletonBone className='h-3 w-20 rounded-md opacity-70' />
        </div>
      </div>
      <div
        aria-hidden='true'
        className='flex items-center gap-2 border-b border-light-border dark:border-dark-border px-4 py-3'
      >
        <SkeletonBone className='h-8 w-24 rounded-full' />
        <SkeletonBone className='h-8 w-24 rounded-full opacity-80' />
        <SkeletonBone className='h-8 w-24 rounded-full opacity-80' />
      </div>
      <div aria-hidden='true' className='space-y-4 p-4'>
        {Array.from({ length: 3 }).map((_, idx) => (
          <div
            key={idx}
            className='rounded-2xl border border-light-border dark:border-dark-border p-4 space-y-3'
          >
            <div className='flex items-center gap-3'>
              <SkeletonBone className='h-10 w-10 rounded-full shrink-0' />
              <div className='flex flex-col gap-1.5 flex-1'>
                <SkeletonBone className='h-4 w-36 rounded-md' />
                <SkeletonBone className='h-3 w-56 max-w-full rounded-md opacity-75' />
              </div>
            </div>
            <SkeletonBone className='h-10 w-full rounded-xl opacity-85' />
            <SkeletonBone className='h-10 w-2/3 rounded-xl opacity-75' />
          </div>
        ))}
      </div>
    </div>
  );
}

export function AdminTableRowsSkeleton({
  cols = 7,
  rows = 6
}: {
  cols?: number;
  rows?: number;
}): JSX.Element {
  return (
    <>
      {Array.from({ length: rows }).map((_, rIdx) => (
        <tr key={rIdx} aria-hidden='true'>
          {Array.from({ length: cols }).map((__, cIdx) => (
            <td key={cIdx} className='p-3 align-middle'>
              {cIdx === 1 ? (
                <div className='flex items-center gap-2.5'>
                  <SkeletonBone className='h-9 w-9 shrink-0 rounded-full' />
                  <div className='flex flex-col gap-1.5'>
                    <SkeletonBone className='h-3.5 w-24 rounded-md' />
                    <SkeletonBone className='h-3 w-16 rounded-md opacity-70' />
                  </div>
                </div>
              ) : (
                <SkeletonBone
                  className={cn(
                    'h-4 rounded-md',
                    cIdx === 0
                      ? 'w-5'
                      : cIdx === cols - 1
                      ? 'ml-auto w-16 rounded-full'
                      : rIdx % 2 === 0
                      ? 'w-24'
                      : 'w-20'
                  )}
                />
              )}
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function AdminReportListSkeleton({ count = 3 }: { count?: number }): JSX.Element {
  return (
    <div role='status' aria-busy='true' aria-live='polite' className='flex flex-col gap-3.5'>
      <span className='sr-only'>正在加载举报与 AI 审核记录...</span>
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          aria-hidden='true'
          className='flex flex-col gap-3 rounded-2xl border border-light-border dark:border-dark-border p-4'
        >
          <div className='flex items-center justify-between gap-3'>
            <div className='flex items-center gap-2'>
              <SkeletonBone className='h-6 w-20 rounded-full' />
              <SkeletonBone className='h-5 w-28 rounded-full opacity-80' />
            </div>
            <SkeletonBone className='h-4 w-24 rounded-md opacity-70' />
          </div>
          <SkeletonBone className='h-14 w-full rounded-xl' />
          <SkeletonBone className='h-12 w-full rounded-xl opacity-80' />
          <div className='flex items-center justify-end gap-2 pt-1'>
            <SkeletonBone className='h-8 w-24 rounded-full' />
            <SkeletonBone className='h-8 w-24 rounded-full' />
          </div>
        </div>
      ))}
    </div>
  );
}

export function AdminDashboardSkeleton(): JSX.Element {
  return (
    <div
      role='status'
      aria-busy='true'
      aria-live='polite'
      className='w-full md:w-[600px] lg:w-[925px] shrink-0 min-h-screen border-x-0 border-light-border dark:border-dark-border md:border-x pb-24'
    >
      <span className='sr-only'>正在加载管理后台...</span>
      <div
        aria-hidden='true'
        className='flex h-[56px] items-center justify-between border-b border-light-border dark:border-dark-border px-4'
      >
        <div className='flex items-center gap-3'>
          <SkeletonBone className='h-8 w-8 rounded-full' />
          <SkeletonBone className='h-5 w-36 rounded-md' />
        </div>
        <SkeletonBone className='h-8 w-24 rounded-full' />
      </div>
      <div aria-hidden='true' className='p-4 space-y-5'>
        <div className='grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3'>
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className='rounded-2xl border border-light-border dark:border-dark-border p-3.5 space-y-2'
            >
              <SkeletonBone className='h-3.5 w-16 rounded-md opacity-75' />
              <SkeletonBone className='h-7 w-14 rounded-md' />
              <SkeletonBone className='h-3 w-20 rounded-md opacity-65' />
            </div>
          ))}
        </div>
        <SkeletonBone className='h-44 w-full rounded-2xl' />
        <div className='flex items-center gap-2 border-b border-light-border dark:border-dark-border pb-3'>
          <SkeletonBone className='h-9 w-28 rounded-full' />
          <SkeletonBone className='h-9 w-28 rounded-full opacity-80' />
          <SkeletonBone className='h-9 w-28 rounded-full opacity-80' />
          <SkeletonBone className='h-9 w-28 rounded-full opacity-80' />
        </div>
        <div className='rounded-2xl border border-light-border dark:border-dark-border overflow-hidden'>
          <table className='w-full'>
            <tbody>
              <AdminTableRowsSkeleton cols={6} rows={5} />
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function ProtectedPageSkeleton(): JSX.Element {
  return (
    <>
      <div className='flex min-h-screen w-full min-w-0 flex-col border-x-0 border-light-border pb-24 dark:border-dark-border xs:border-x md:flex-1 md:pb-20 lg:max-w-[740px] 2xl:max-w-[840px]'>
        <div
          aria-hidden='true'
          className='flex h-[53px] items-center gap-4 border-b border-light-border px-4 dark:border-dark-border'
        >
          <SkeletonBone className='h-8 w-8 rounded-full' />
          <div className='flex flex-col gap-1.5'>
            <SkeletonBone className='h-4 w-28 rounded-md' />
            <SkeletonBone className='h-3 w-16 rounded-md opacity-70' />
          </div>
        </div>
        <FeedSkeleton count={5} />
      </div>
      <aside
        aria-hidden='true'
        className='hidden w-[350px] shrink-0 flex-col gap-4 py-3 pl-6 pr-3 lg:flex xl:w-[360px] 2xl:w-[390px]'
      >
        <SkeletonBone className='h-[42px] w-full rounded-full' />
        <div className='rounded-2xl bg-main-sidebar-background'>
          <TrendsSkeleton count={4} />
        </div>
        <div className='rounded-2xl bg-main-sidebar-background pt-3 pb-2'>
          <div className='px-4 pb-1'>
            <SkeletonBone className='h-6 w-32 rounded-md' />
          </div>
          <UserCardSkeletonList count={3} compact />
        </div>
      </aside>
    </>
  );
}
