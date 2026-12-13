// src/components/chat/conversation-list.tsx
import { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import { toast } from 'react-hot-toast';
import { UserAvatar } from '@components/user/user-avatar';
import { HeroIcon } from '@components/ui/hero-icon';
import { VerifiedBadge } from '@components/ui/verified-badge';
import { ConversationListSkeleton } from '@components/ui/skeleton';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { isYhfBotHidden, isYhfUserLike } from '@lib/ai-bots';
import { formatE2EEPreviewText } from './chat-message-bubble';
import type { ConversationItem } from '@lib/types/chat';

interface ConversationListProps {
  conversations: ConversationItem[];
  activeId: string | null;
  activePeerKey?: string | null;
  loading?: boolean;
  onSelectConversation: (conv: ConversationItem) => void;
  onSelectAiAgent?: (agent: 'jw' | 'yhf', existingConv?: ConversationItem) => void;
  onOpenNewConversationModal: () => void;
  onOpenGroupModal?: () => void;
  onOpenKeyBackupModal: () => void;
  onLockChat?: () => void;
  onChangePin?: () => void;
  onRefreshConversations?: () => void;
}

type FilterMode = 'all' | 'unread' | 'direct' | 'group';

export function formatTwitterChatTime(timestamp: number, isZh = true): string {
  if (!timestamp) return '';
  const now = Date.now();
  const diff = Math.max(0, now - timestamp);
  const mins = Math.floor(diff / (60 * 1000));
  if (mins < 1) return isZh ? '刚刚' : 'now';
  if (mins < 60) return isZh ? `${mins}分` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return isZh ? `${hours}小时` : `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return isZh ? `${days}天` : `${days}d`;
  const date = new Date(timestamp);
  const currentYear = new Date().getFullYear();
  if (date.getFullYear() === currentYear) {
    return isZh ? `${date.getMonth() + 1}月${date.getDate()}日` : `${date.getMonth() + 1}/${date.getDate()}`;
  }
  return isZh
    ? `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
    : date.toLocaleDateString();
}

export function ConversationList({
  conversations: rawConversations,
  activeId,
  activePeerKey = null,
  loading = false,
  onSelectConversation,
  onSelectAiAgent,
  onOpenNewConversationModal,
  onOpenGroupModal,
  onOpenKeyBackupModal,
  onLockChat,
  onRefreshConversations
}: ConversationListProps): JSX.Element {
  const conversations = isYhfBotHidden()
    ? rawConversations.filter((c) => !isYhfUserLike(c.peer))
    : rawConversations;
  const { user } = useAuth();
  const { isZh } = useI18n();
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [searchFocused, setSearchFocused] = useState<boolean>(false);
  const [tabFilter, setTabFilter] = useState<FilterMode>('all');
  const [filterMenuOpen, setFilterMenuOpen] = useState<boolean>(false);
  const [avatarMenuOpen, setAvatarMenuOpen] = useState<boolean>(false);
  const [composeMenuOpen, setComposeMenuOpen] = useState<boolean>(false);
  const [processingInviteId, setProcessingInviteId] = useState<string | null>(null);

  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const avatarMenuRef = useRef<HTMLDivElement | null>(null);
  const composeMenuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (filterMenuRef.current && !filterMenuRef.current.contains(target)) {
        setFilterMenuOpen(false);
      }
      if (avatarMenuRef.current && !avatarMenuRef.current.contains(target)) {
        setAvatarMenuOpen(false);
      }
      if (composeMenuRef.current && !composeMenuRef.current.contains(target)) {
        setComposeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const directUnreadCount = conversations
    .filter((c) => !(c.isGroup || c.peer.isGroup))
    .reduce((sum, c) => sum + (c.unreadCount || 0), 0);
  const groupUnreadCount = conversations
    .filter((c) => Boolean(c.isGroup || c.peer.isGroup))
    .reduce((sum, c) => sum + (c.unreadCount || 0), 0);
  const allUnreadCount = directUnreadCount + groupUnreadCount;

  const filterLabels: Record<FilterMode, string> = {
    all: isZh ? '全部' : 'All',
    unread: isZh ? '未读' : 'Unread',
    direct: isZh ? '私聊' : 'Direct',
    group: isZh ? '群聊' : 'Groups'
  };

  const filterOptions: ReadonlyArray<{ id: FilterMode; label: string; count: number }> = [
    { id: 'all', label: isZh ? '全部' : 'All', count: allUnreadCount },
    { id: 'unread', label: isZh ? '未读' : 'Unread', count: allUnreadCount },
    { id: 'direct', label: isZh ? '私聊' : 'Direct', count: directUnreadCount },
    { id: 'group', label: isZh ? '群聊' : 'Groups', count: groupUnreadCount }
  ];

  const handleRespondGroupInvite = async (
    e: React.MouseEvent,
    conv: ConversationItem,
    accept: boolean
  ) => {
    e.stopPropagation();
    setProcessingInviteId(conv.id);
    try {
      const res = await fetch('/api/messages/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: accept ? 'accept_invite' : 'decline_invite',
          conversationId: conv.id
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '操作失败');
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('x-campus:messages-read', { detail: { conversationId: conv.id } })
        );
      }
      if (accept) {
        toast.success(isZh ? `已加入「${conv.peer.nickname}」` : 'Joined group');
        onRefreshConversations?.();
        if (data.conversation) {
          onSelectConversation(data.conversation);
        } else {
          onSelectConversation({
            ...conv,
            myRole: 'MEMBER',
            unreadCount: 0,
            peer: { ...conv.peer, myRole: 'MEMBER' }
          });
        }
      } else {
        toast.success(isZh ? '已拒绝群聊邀请' : 'Declined group invite');
        onRefreshConversations?.();
      }
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    } finally {
      setProcessingInviteId(null);
    }
  };

  const filtered = conversations.filter((c) => {
    const isGrp = Boolean(c.isGroup || c.peer.isGroup);
    if (tabFilter === 'unread' && (c.unreadCount || 0) <= 0) return false;
    if (tabFilter === 'direct' && isGrp) return false;
    if (tabFilter === 'group' && !isGrp) return false;

    const term = searchTerm.trim().toLowerCase();
    if (!term) return true;
    const nickname = (c.peer.nickname || '').toLowerCase();
    const account = (c.peer.account || '').toLowerCase();
    const lastText = (c.lastMessage?.plaintext || '').toLowerCase();
    return nickname.includes(term) || account.includes(term) || lastText.includes(term);
  });

  const currentAvatar =
    (user as any)?.photoURL || (user as any)?.avatarUrl || (user as any)?.avatar || '/assets/avatars/default.png';
  const currentUsername = user?.username || (user as any)?.account || user?.id || '';

  return (
    <div className='relative flex flex-col h-full w-full bg-white dark:bg-black select-none'>
      {/* 手机与电脑统一顶部三栏对称导航栏：左头像 · 中「聊天」 · 右「全部 ⌄」筛选胶囊 */}
      <div className='grid grid-cols-[1fr_auto_1fr] items-center px-4 h-[54px] bg-white/95 dark:bg-black/95 backdrop-blur-md shrink-0 z-30'>
        <div className='relative justify-self-start' ref={avatarMenuRef}>
          <button
            type='button'
            onClick={() => setAvatarMenuOpen((prev) => !prev)}
            title={isZh ? '私信安全与设置' : 'Chat Settings'}
            className='flex items-center justify-center rounded-full ring-offset-2 focus:outline-none hover:opacity-90 active:scale-95 transition'
          >
            <UserAvatar
              src={currentAvatar}
              alt={user?.name || currentUsername || 'Me'}
              size={34}
              className='h-[34px] w-[34px] rounded-full'
            />
          </button>

          {avatarMenuOpen && (
            <div className='absolute left-0 mt-2 w-52 rounded-2xl bg-white dark:bg-[#16181C] border border-[#EFF3F4] dark:border-[#2F3336] shadow-[0_8px_30px_rgba(15,20,25,0.15)] dark:shadow-[0_8px_30px_rgba(255,255,255,0.08)] py-1.5 z-50 overflow-hidden'>
              {currentUsername && (
                <Link href={`/user/${currentUsername}`}>
                  <a
                    onClick={() => setAvatarMenuOpen(false)}
                    className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-3 transition-colors'
                  >
                    <HeroIcon iconName='UserIcon' className='h-4 w-4 text-[#536471] dark:text-[#71767B]' />
                    <span>{isZh ? '个人资料' : 'Profile'}</span>
                  </a>
                </Link>
              )}
              <Link href='/settings?tab=security'>
                <a
                  onClick={() => setAvatarMenuOpen(false)}
                  className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-3 transition-colors'
                >
                  <HeroIcon iconName='Cog6ToothIcon' className='h-4 w-4 text-[#1D9BF0]' />
                  <span>{isZh ? '设置和隐私' : 'Settings & Privacy'}</span>
                </a>
              </Link>
              <button
                type='button'
                onClick={() => {
                  setAvatarMenuOpen(false);
                  onOpenKeyBackupModal();
                }}
                className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-3 transition-colors'
              >
                <HeroIcon iconName='KeyIcon' className='h-4 w-4 text-[#1D9BF0]' />
                <span>{isZh ? '密钥备份与恢复' : 'Key Backup'}</span>
              </button>
              {onLockChat && (
                <button
                  type='button'
                  onClick={() => {
                    setAvatarMenuOpen(false);
                    onLockChat();
                  }}
                  className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-3 transition-colors border-t border-[#EFF3F4] dark:border-[#2F3336]'
                >
                  <HeroIcon iconName='LockClosedIcon' className='h-4 w-4 text-[#536471] dark:text-[#71767B]' />
                  <span>{isZh ? '锁定私信箱' : 'Lock Inbox'}</span>
                </button>
              )}
            </div>
          )}
        </div>

        <h1 className='text-[18px] font-bold tracking-tight text-[#0F1419] dark:text-[#E7E9EA] text-center'>
          {isZh ? '聊天' : 'Chat'}
        </h1>

        <div className='relative justify-self-end' ref={filterMenuRef}>
          <button
            type='button'
            onClick={() => setFilterMenuOpen((prev) => !prev)}
            className='inline-flex items-center gap-1 rounded-full border border-[#CFD9DE] dark:border-[#2F3336] bg-white dark:bg-black px-3.5 py-1 text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#16181C] active:scale-95 transition-all'
          >
            <span>{filterLabels[tabFilter]}</span>
            {tabFilter === 'all' && allUnreadCount > 0 && (
              <span className='h-1.5 w-1.5 rounded-full bg-[#1D9BF0]' />
            )}
            <HeroIcon iconName='ChevronDownIcon' className='h-4 w-4 text-[#0F1419] dark:text-[#E7E9EA]' />
          </button>

          {filterMenuOpen && (
            <div className='absolute right-0 mt-2 w-44 rounded-2xl bg-white dark:bg-[#16181C] border border-[#EFF3F4] dark:border-[#2F3336] shadow-[0_8px_30px_rgba(15,20,25,0.15)] dark:shadow-[0_8px_30px_rgba(255,255,255,0.08)] py-1.5 z-50 overflow-hidden'>
              {filterOptions.map((item) => {
                const active = tabFilter === item.id;
                return (
                  <button
                    key={item.id}
                    type='button'
                    onClick={() => {
                      setTabFilter(item.id);
                      setFilterMenuOpen(false);
                    }}
                    className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center justify-between transition-colors'
                  >
                    <div className='flex items-center gap-2'>
                      <span className={active ? 'font-bold' : ''}>{item.label}</span>
                      {item.count > 0 && (
                        <span className='px-1.5 py-0.2 rounded-full bg-[#1D9BF0] text-white text-[10px] font-bold'>
                          {item.count > 99 ? '99+' : item.count}
                        </span>
                      )}
                    </div>
                    {active && <HeroIcon iconName='CheckIcon' className='h-4 w-4 text-[#1D9BF0]' />}
                  </button>
                );
              })}

              <div className='my-1 border-t border-[#EFF3F4] dark:border-[#2F3336]' />

              <button
                type='button'
                onClick={() => {
                  setFilterMenuOpen(false);
                  onOpenNewConversationModal();
                }}
                className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-2.5 transition-colors'
              >
                <HeroIcon iconName='PlusIcon' className='h-4 w-4 text-[#1D9BF0]' />
                <span>{isZh ? '发起新私信' : 'New Message'}</span>
              </button>

              {onOpenGroupModal && (
                <button
                  type='button'
                  onClick={() => {
                    setFilterMenuOpen(false);
                    onOpenGroupModal();
                  }}
                  className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-2.5 transition-colors'
                >
                  <HeroIcon iconName='UserGroupIcon' className='h-4 w-4 text-[#1D9BF0]' />
                  <span>{isZh ? '校园群聊中心' : 'Campus Groups'}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 推特圆角胶囊搜索栏（未输入时居中放大镜 + 搜索，聚焦或输入后左对齐） */}
      <div className='px-4 pt-1 pb-2 bg-white dark:bg-black shrink-0'>
        <div
          onClick={() => searchInputRef.current?.focus()}
          className='relative flex items-center h-[40px] rounded-full bg-[#EFF3F4] dark:bg-[#202327] focus-within:bg-white dark:focus-within:bg-black focus-within:ring-1 focus-within:ring-[#1D9BF0] transition-all cursor-text'
        >
          {!searchFocused && !searchTerm ? (
            <div className='pointer-events-none absolute top-0 right-0 bottom-0 left-0 flex items-center justify-center gap-2 text-[#536471] dark:text-[#71767B]'>
              <HeroIcon iconName='MagnifyingGlassIcon' className='h-[18px] w-[18px]' />
              <span className='text-[15px]'>{isZh ? '搜索' : 'Search'}</span>
            </div>
          ) : (
            <HeroIcon
              iconName='MagnifyingGlassIcon'
              className='h-[18px] w-[18px] ml-3.5 text-[#1D9BF0] shrink-0 pointer-events-none'
            />
          )}

          <input
            ref={searchInputRef}
            type='text'
            value={searchTerm}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder={searchFocused ? (isZh ? '搜索私信或群聊' : 'Search Direct Messages') : ''}
            className={`w-full h-full bg-transparent text-[16px] md:text-[15px] text-[#0F1419] dark:text-[#E7E9EA] placeholder:text-[#536471] dark:placeholder:text-[#71767B] focus:outline-none ${
              searchFocused || searchTerm ? 'pl-2.5 pr-9' : 'px-4 opacity-0'
            }`}
          />

          {searchTerm && (
            <button
              type='button'
              onClick={(e) => {
                e.stopPropagation();
                setSearchTerm('');
                searchInputRef.current?.focus();
              }}
              className='absolute right-2.5 h-5 w-5 rounded-full bg-[#1D9BF0] text-white flex items-center justify-center hover:bg-[#1A8CD8] transition'
            >
              <HeroIcon iconName='XMarkIcon' className='h-3.5 w-3.5' />
            </button>
          )}
        </div>
      </div>

      {/* AI 智能体功能模块（位于搜索栏下方、会话列表上方） */}
      {(() => {
        const jwConv = conversations.find(
          (c) =>
            !(c.isGroup || c.peer.isGroup) &&
            !c.isAnonymousChat &&
            (c.peer.uid === '10000002' || String(c.peer.account || '').toLowerCase() === 'jw')
        );
        const yhfConv = conversations.find(
          (c) =>
            !(c.isGroup || c.peer.isGroup) &&
            !c.isAnonymousChat &&
            (c.peer.uid === '10000003' || String(c.peer.account || '').toLowerCase() === 'yhf')
        );
        const activeKeyLower = String(activePeerKey || '').trim().toLowerCase();
        const yhfHidden = isYhfBotHidden();
        const aiAgents = [
          {
            key: 'jw' as const,
            title: isZh ? 'JW 智能体' : 'JW AI',
            subtitle: isZh ? '@jw · 智能助手' : '@jw · Assistant',
            avatar: jwConv?.peer.avatar || '/assets/avatars/jw-ai.svg',
            icon: 'SparklesIcon' as const,
            badgeBg: 'bg-[#1D9BF0]',
            conv: jwConv,
            unread: jwConv?.unreadCount || 0,
            active: Boolean(
              (jwConv && activeId === jwConv.id) ||
                activeKeyLower === 'jw' ||
                activeKeyLower === '10000002'
            )
          },
          ...(yhfHidden
            ? []
            : [
                {
                  key: 'yhf' as const,
                  title: isZh ? 'AI 伴学助手' : 'Yuan Huafeng',
                  subtitle: isZh ? '@yhf · 专属伴聊' : '@yhf · AI Chat',
                  avatar: yhfConv?.peer.avatar || '/assets/avatars/yhf-ai.jpg',
                  icon: 'HeartIcon' as const,
                  badgeBg: 'bg-rose-500',
                  conv: yhfConv,
                  unread: yhfConv?.unreadCount || 0,
                  active: Boolean(
                    (yhfConv && activeId === yhfConv.id) ||
                      activeKeyLower === 'yhf' ||
                      activeKeyLower === '10000003'
                  )
                }
              ])
        ];

        return (
          <div className='px-4 pb-2.5 bg-white dark:bg-black border-b border-[#EFF3F4] dark:border-[#2F3336] shrink-0'>
            <div className='rounded-2xl bg-[#F7F9F9] dark:bg-[#16181C] border border-[#EFF3F4] dark:border-[#2F3336] p-2'>
              <div className='flex items-center justify-between px-1 pb-1.5'>
                <div className='flex items-center gap-1.5 text-[11px] font-bold text-[#536471] dark:text-[#71767B]'>
                  <HeroIcon iconName='SparklesIcon' className='h-3.5 w-3.5 text-[#1D9BF0] shrink-0' />
                  <span>{isZh ? 'AI 智能体' : 'AI Agents'}</span>
                </div>
                <span className='rounded-full bg-[#1D9BF0]/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#1D9BF0]'>
                  AI
                </span>
              </div>

              <div className={aiAgents.length > 1 ? 'grid grid-cols-2 gap-2' : 'grid grid-cols-1 gap-2'}>
                {aiAgents.map((agent) => (
                  <button
                    key={agent.key}
                    type='button'
                    onClick={() => {
                      if (onSelectAiAgent) {
                        onSelectAiAgent(agent.key, agent.conv);
                      } else if (agent.conv) {
                        onSelectConversation(agent.conv);
                      }
                    }}
                    className={`group flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-all active:scale-[0.98] min-w-0 border ${
                      agent.active
                        ? 'bg-white dark:bg-[#202327] border-[#1D9BF0]/60 ring-1 ring-[#1D9BF0]/25 shadow-sm'
                        : 'bg-white/90 dark:bg-black/50 border-[#EFF3F4] dark:border-[#2F3336] hover:border-[#CFD9DE] dark:hover:border-[#3E4348] hover:bg-white dark:hover:bg-[#202327]'
                    }`}
                  >
                    <div className='relative shrink-0'>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={agent.avatar}
                        alt={agent.title}
                        width={36}
                        height={36}
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (!img.dataset.fallback) {
                            img.dataset.fallback = '1';
                            img.src = '/assets/avatars/default.png';
                          }
                        }}
                        className='h-9 w-9 rounded-full object-cover border border-[#EFF3F4] dark:border-[#2F3336]'
                      />
                      {agent.unread > 0 ? (
                        <span className='absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#1D9BF0] px-1 text-[10px] font-bold leading-none text-white ring-2 ring-white dark:ring-black'>
                          {agent.unread > 99 ? '99+' : agent.unread}
                        </span>
                      ) : (
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full ring-2 ring-white dark:ring-black ${agent.badgeBg}`}
                        >
                          <HeroIcon iconName={agent.icon} className='h-2.5 w-2.5 text-white' solid />
                        </span>
                      )}
                    </div>

                    <div className='min-w-0 flex-1'>
                      <div className='flex items-center gap-1 min-w-0'>
                        <span className='truncate text-[13px] font-bold text-[#0F1419] dark:text-[#E7E9EA] leading-tight'>
                          {agent.title}
                        </span>
                        <VerifiedBadge verified verifiedType='blue' className='h-3.5 w-3.5 shrink-0' />
                      </div>
                      <div className='truncate text-[11px] text-[#536471] dark:text-[#71767B] leading-tight mt-0.5'>
                        {agent.subtitle}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        );
      })()}

      {/* 会话列表流 */}
      <div className='flex-1 overflow-y-auto pb-20'>
        {loading && conversations.length === 0 ? (
          <ConversationListSkeleton count={7} />
        ) : filtered.length === 0 ? (
          <div className='px-8 py-16 text-center space-y-4'>
            <div className='space-y-1.5'>
              <div className='text-[20px] font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
                {tabFilter === 'unread'
                  ? isZh
                    ? '没有未读私信'
                    : 'No unread messages'
                  : tabFilter === 'group'
                  ? isZh
                    ? '暂未加入校园群聊'
                    : 'No groups joined yet'
                  : isZh
                  ? '欢迎来到聊天'
                  : 'Welcome to your inbox'}
              </div>
              <p className='text-[14px] leading-relaxed max-w-[260px] mx-auto text-[#536471] dark:text-[#71767B]'>
                {tabFilter === 'group'
                  ? isZh
                    ? '创建或加入班级、社团加密群聊，与校园同学畅聊。'
                    : 'Create or discover encrypted campus group chats.'
                  : isZh
                  ? '向校友发送端到端加密私信，分享图片、视频或开启群组讨论。'
                  : 'Drop a line, share photos and more with private end-to-end encrypted conversations.'}
              </p>
            </div>
            <div className='flex items-center justify-center gap-2.5 pt-2'>
              <button
                type='button'
                onClick={onOpenNewConversationModal}
                className='inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] text-white text-[14px] font-bold transition-all active:scale-95'
              >
                <span>{isZh ? '写私信' : 'Write a message'}</span>
              </button>
              {onOpenGroupModal && (
                <button
                  type='button'
                  onClick={onOpenGroupModal}
                  className='inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full border border-[#CFD9DE] dark:border-[#2F3336] text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#16181C] text-[14px] font-bold transition-all active:scale-95'
                >
                  <span>{isZh ? '校园群聊' : 'Groups'}</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          filtered.map((conv) => {
            const isActive = activeId === conv.id;
            const isAnon = conv.isAnonymousChat;
            const isGroup = Boolean(conv.isGroup || conv.peer.isGroup);
            const isInvited = isGroup && (conv.myRole === 'INVITED' || conv.peer.myRole === 'INVITED');
            const peer = conv.peer;
            const hasUnread = (conv.unreadCount || 0) > 0;
            const peerTyping = (conv.typingUsers?.length || 0) > 0;

            const rawPreview = formatE2EEPreviewText(conv.lastMessage?.plaintext, isZh);
            const previewText = peerTyping
              ? isGroup
                ? `${conv.typingUsers![0].nickname} ${isZh ? '正在输入...' : 'is typing...'}`
                : isZh
                ? '对方正在输入...'
                : 'Typing...'
              : isInvited
              ? isZh
                ? '邀请你加入群聊，点击下方同意即可入群'
                : 'Group chat invitation — accept to join'
              : isGroup && conv.lastMessage?.senderNickname && conv.lastMessage?.plaintext
              ? `${conv.lastMessage.senderNickname}: ${rawPreview}`
              : rawPreview;

            return (
              <div
                key={conv.id}
                onClick={() => onSelectConversation(conv)}
                className={`flex items-center gap-3.5 px-4 py-3 cursor-pointer transition-colors relative ${
                  isActive
                    ? 'bg-[#EFF3F4]/80 dark:bg-[#16181C]'
                    : 'hover:bg-[#F7F9F9] dark:hover:bg-[#16181C]/70 active:bg-[#EFF3F4] dark:active:bg-[#202327]'
                }`}
              >
                {isActive && (
                  <span className='hidden md:block absolute right-0 top-0 bottom-0 w-[3px] bg-[#1D9BF0]' />
                )}

                <div className='relative shrink-0'>
                  {isGroup ? (
                    <div className='h-[52px] w-[52px] rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#1D9BF0] flex items-center justify-center border border-[#CFD9DE]/50 dark:border-[#2F3336]'>
                      <HeroIcon iconName='UserGroupIcon' className='h-6 w-6' />
                    </div>
                  ) : isAnon ? (
                    <div className='h-[52px] w-[52px] rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#0F1419] dark:text-[#E7E9EA] flex items-center justify-center border border-[#CFD9DE]/50 dark:border-[#2F3336]'>
                      <HeroIcon iconName='UserCircleIcon' className='h-7 w-7' />
                    </div>
                  ) : (
                    <UserAvatar
                      src={peer.avatar || '/assets/avatars/default.png'}
                      alt={peer.nickname}
                      size={52}
                      className='h-[52px] w-[52px] rounded-full'
                    />
                  )}
                </div>

                <div className='flex-1 min-w-0'>
                  <div className='flex items-baseline justify-between gap-2'>
                    <div className='flex items-center gap-1.5 min-w-0'>
                      <span
                        className={`text-[16px] text-[#0F1419] dark:text-[#E7E9EA] truncate ${
                          hasUnread ? 'font-bold' : 'font-semibold'
                        }`}
                      >
                        {peer.nickname || (isGroup ? '校园群聊' : isAnon ? '匿名同学' : '同学')}
                      </span>
                      {!isGroup && !isAnon && (
                        <VerifiedBadge
                          verified={peer.verified}
                          verifiedType={peer.verifiedType}
                          className='h-4 w-4 shrink-0'
                        />
                      )}
                      {isInvited ? (
                        <span className='shrink-0 px-1.5 py-0.5 rounded-full text-[10px] bg-[#1D9BF0]/12 text-[#1D9BF0] font-bold'>
                          {isZh ? '群邀请' : 'Invited'}
                        </span>
                      ) : isGroup ? (
                        <span className='shrink-0 px-1.5 py-0.5 rounded-full text-[11px] bg-[#EFF3F4] dark:bg-[#202327] text-[#536471] dark:text-[#71767B] font-medium'>
                          {conv.memberCount || peer.memberCount || 1}人
                        </span>
                      ) : isAnon ? (
                        <span className='shrink-0 px-1.5 py-0.5 rounded-full text-[10px] bg-[#EFF3F4] dark:bg-[#202327] text-[#536471] dark:text-[#71767B] font-medium'>
                          {isZh ? '匿名' : 'Anon'}
                        </span>
                      ) : null}
                    </div>
                    <span className='text-[14px] text-[#536471] dark:text-[#71767B] shrink-0'>
                      {formatTwitterChatTime(conv.lastMessageAt, isZh)}
                    </span>
                  </div>

                  <div className='flex items-center justify-between gap-2 mt-0.5'>
                    <p
                      className={`text-[15px] truncate ${
                        peerTyping
                          ? 'font-semibold text-[#1D9BF0]'
                          : hasUnread
                          ? 'font-semibold text-[#0F1419] dark:text-[#E7E9EA]'
                          : 'text-[#536471] dark:text-[#71767B]'
                      }`}
                    >
                      {previewText}
                    </p>
                    {hasUnread && (
                      <span className='shrink-0 flex h-[20px] min-w-[20px] items-center justify-center rounded-full bg-[#1D9BF0] px-1.5 text-[11px] font-bold text-white'>
                        {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
                      </span>
                    )}
                  </div>

                  {isInvited && (
                    <div className='mt-2.5 flex items-center gap-2'>
                      <button
                        type='button'
                        disabled={processingInviteId === conv.id}
                        onClick={(e) => void handleRespondGroupInvite(e, conv, true)}
                        className='rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-3.5 py-1 text-[12px] font-bold text-white transition disabled:opacity-50'
                      >
                        {isZh ? '同意加入' : 'Accept'}
                      </button>
                      <button
                        type='button'
                        disabled={processingInviteId === conv.id}
                        onClick={(e) => void handleRespondGroupInvite(e, conv, false)}
                        className='rounded-full border border-[#CFD9DE] dark:border-[#2F3336] bg-white dark:bg-black px-3.5 py-1 text-[12px] font-bold text-[#536471] dark:text-[#71767B] hover:text-[#F4212E] transition disabled:opacity-50'
                      >
                        {isZh ? '拒绝' : 'Decline'}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* 右下角推特蓝新消息浮动按钮（手机端与电脑端统一保留，对齐 p1） */}
      <div className='absolute bottom-4 right-4 z-20' ref={composeMenuRef}>
        {composeMenuOpen && (
          <div className='absolute bottom-16 right-0 w-44 rounded-[22px] bg-white dark:bg-[#16181C] border border-[#EFF3F4] dark:border-[#2F3336] shadow-[0_8px_30px_rgba(15,20,25,0.16)] dark:shadow-[0_8px_30px_rgba(255,255,255,0.08)] py-2 px-2 space-y-1'>
            <button
              type='button'
              onClick={() => {
                setComposeMenuOpen(false);
                onOpenNewConversationModal();
              }}
              className='w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl text-[14px] font-semibold text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4] dark:hover:bg-[#2F3336] transition-colors'
            >
              <span className='h-8 w-8 rounded-full bg-[#EFF3F4] dark:bg-[#2F3336] flex items-center justify-center text-[#0F1419] dark:text-[#E7E9EA] shrink-0'>
                <HeroIcon iconName='ChatBubbleOvalLeftEllipsisIcon' className='h-4 w-4' />
              </span>
              <span>{isZh ? '新私信' : 'New Message'}</span>
            </button>
            {onOpenGroupModal && (
              <button
                type='button'
                onClick={() => {
                  setComposeMenuOpen(false);
                  onOpenGroupModal();
                }}
                className='w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl text-[14px] font-semibold text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4] dark:hover:bg-[#2F3336] transition-colors'
              >
                <span className='h-8 w-8 rounded-full bg-[#EFF3F4] dark:bg-[#2F3336] flex items-center justify-center text-[#0F1419] dark:text-[#E7E9EA] shrink-0'>
                  <HeroIcon iconName='UserGroupIcon' className='h-4 w-4' />
                </span>
                <span>{isZh ? '群聊中心' : 'Groups'}</span>
              </button>
            )}
          </div>
        )}

        <button
          type='button'
          aria-label={isZh ? '发起新聊天' : 'New Chat'}
          onClick={() => {
            if (onOpenGroupModal) {
              setComposeMenuOpen((prev) => !prev);
            } else {
              onOpenNewConversationModal();
            }
          }}
          className='h-[52px] w-[52px] rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] text-white shadow-[0_4px_14px_rgba(29,155,240,0.38)] flex items-center justify-center active:scale-95 transition-all'
        >
          <HeroIcon iconName={composeMenuOpen ? 'XMarkIcon' : 'PlusIcon'} className='h-6 w-6 stroke-[2.2]' />
        </button>
      </div>
    </div>
  );
}
