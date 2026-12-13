// src/components/chat/chat-info-panel.tsx
import Link from 'next/link';
import { UserAvatar } from '@components/user/user-avatar';
import { HeroIcon } from '@components/ui/hero-icon';
import { VerifiedBadge } from '@components/ui/verified-badge';
import type { PeerUserInfo } from '@lib/types/chat';
import type { ImageData } from '@lib/types/file';

interface ChatInfoPanelProps {
  activePeer: PeerUserInfo | null;
  isGroup: boolean;
  memberCount: number;
  joinedDateLabel: string;
  peerProfileHref: string | null;
  displayFingerprint?: string | null;
  copiedFp: boolean;
  sharedMedia: ImageData[];
  isZh: boolean;
  onClose: () => void;
  onCopyFingerprint: () => void;
  onOpenInspector: () => void;
  onOpenKeyBackupModal: () => void;
  onOpenGroupDrawer: (tab: 'members' | 'invite') => void;
  onOpenMediaAtIndex: (index: number) => void;
}

export function ChatInfoPanel({
  activePeer,
  isGroup,
  memberCount,
  joinedDateLabel,
  peerProfileHref,
  displayFingerprint,
  copiedFp,
  sharedMedia,
  isZh,
  onClose,
  onCopyFingerprint,
  onOpenInspector,
  onOpenKeyBackupModal,
  onOpenGroupDrawer,
  onOpenMediaAtIndex
}: ChatInfoPanelProps): JSX.Element {
  return (
    <aside className='hidden lg:flex w-[280px] xl:w-[300px] shrink-0 h-full flex-col border-l border-[#EFF3F4] dark:border-[#2F3336] bg-white dark:bg-black select-none overflow-hidden'>
      {/* 顶栏 */}
      <div className='flex items-center justify-between px-4 h-[56px] border-b border-[#EFF3F4] dark:border-[#2F3336] shrink-0'>
        <h3 className='text-[16px] font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
          {isZh ? '会话详情' : 'Conversation Info'}
        </h3>
        <button
          type='button'
          onClick={onClose}
          title={isZh ? '收起侧栏' : 'Close panel'}
          className='p-1.5 rounded-full text-[#536471] dark:text-[#71767B] hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] transition'
        >
          <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
        </button>
      </div>

      <div className='flex-1 overflow-y-auto p-4 space-y-5'>
        {/* 资料卡片 */}
        <div className='flex flex-col items-center text-center pt-1 pb-4 border-b border-[#EFF3F4] dark:border-[#2F3336]'>
          {isGroup ? (
            <div className='h-16 w-16 rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#1D9BF0] flex items-center justify-center border border-[#CFD9DE]/50 dark:border-[#2F3336] mb-3'>
              <HeroIcon iconName='UserGroupIcon' className='h-8 w-8' />
            </div>
          ) : activePeer?.isAnonymous ? (
            <div className='h-16 w-16 rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#0F1419] dark:text-[#E7E9EA] flex items-center justify-center mb-3'>
              <HeroIcon iconName='UserCircleIcon' className='h-9 w-9' />
            </div>
          ) : (
            <UserAvatar
              src={activePeer?.avatar || '/assets/avatars/default.png'}
              alt={activePeer?.nickname || 'Peer'}
              username={activePeer?.account || activePeer?.uid}
              size={64}
              className='h-16 w-16 rounded-full mb-3'
            />
          )}

          <div className='flex items-center justify-center gap-1 max-w-full'>
            <span className='text-[16px] font-extrabold text-[#0F1419] dark:text-[#E7E9EA] truncate'>
              {activePeer?.nickname || (isGroup ? '校园群聊' : activePeer?.isAnonymous ? '匿名同学' : '同学')}
            </span>
            {!isGroup && !activePeer?.isAnonymous && (
              <VerifiedBadge
                verified={activePeer?.verified}
                verifiedType={activePeer?.verifiedType}
                className='h-4 w-4 shrink-0'
              />
            )}
          </div>

          {!isGroup && !activePeer?.isAnonymous && activePeer?.account && (
            <span className='text-[13px] text-[#536471] dark:text-[#71767B] mt-0.5'>
              @{activePeer.account}
            </span>
          )}

          <p className='text-[12px] text-[#536471] dark:text-[#71767B] mt-1.5 leading-relaxed'>
            {isGroup
              ? activePeer?.groupDescription || `${memberCount} 位成员 · 加密校园群聊`
              : joinedDateLabel || (isZh ? '端到端加密私信' : 'Encrypted Direct Message')}
          </p>

          {isGroup ? (
            <div className='mt-3 flex items-center gap-2 w-full'>
              <button
                type='button'
                onClick={() => onOpenGroupDrawer('members')}
                className='flex-1 rounded-full border border-[#CFD9DE] dark:border-[#2F3336] py-1.5 text-[12px] font-bold text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] transition'
              >
                {isZh ? `成员 (${memberCount})` : `Members (${memberCount})`}
              </button>
              <button
                type='button'
                onClick={() => onOpenGroupDrawer('invite')}
                className='flex-1 rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] py-1.5 text-[12px] font-bold text-white transition'
              >
                {isZh ? '+ 邀请同学' : '+ Invite'}
              </button>
            </div>
          ) : (
            peerProfileHref && (
              <Link href={peerProfileHref}>
                <a className='mt-3 inline-flex w-full items-center justify-center rounded-full border border-[#CFD9DE] dark:border-[#2F3336] py-1.5 text-[13px] font-bold text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] transition'>
                  {isZh ? '查看个人主页' : 'View Profile'}
                </a>
              </Link>
            )
          )}
        </div>

        {/* 聊天共享媒体库（点击支持手势/键盘多图切换） */}
        <div className='space-y-2.5 pb-4 border-b border-[#EFF3F4] dark:border-[#2F3336]'>
          <div className='flex items-center justify-between'>
            <span className='text-[13px] font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
              {isZh ? '聊天图片与视频' : 'Shared Media'}
            </span>
            <span className='text-[12px] font-mono text-[#536471] dark:text-[#71767B]'>
              {sharedMedia.length}
            </span>
          </div>

          {sharedMedia.length === 0 ? (
            <div className='rounded-2xl bg-[#F7F9F9] dark:bg-[#16181C] py-5 px-3 text-center text-[12px] text-[#536471] dark:text-[#71767B]'>
              {isZh ? '当前会话暂无图片或视频' : 'No media shared yet'}
            </div>
          ) : (
            <div className='grid grid-cols-3 gap-1.5'>
              {sharedMedia.slice(0, 12).map((item, idx) => {
                const isVid = item.type?.includes('video');
                return (
                  <button
                    key={`${item.src}_${idx}`}
                    type='button'
                    onClick={() => onOpenMediaAtIndex(idx)}
                    className='group relative aspect-square rounded-xl overflow-hidden bg-[#EFF3F4] dark:bg-[#16181C] border border-[#EFF3F4] dark:border-[#2F3336]'
                  >
                    {isVid ? (
                      <div className='h-full w-full flex items-center justify-center bg-neutral-900 text-white'>
                        <HeroIcon iconName='PlayIcon' className='h-5 w-5 text-[#1D9BF0]' solid />
                      </div>
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={item.src}
                        alt={item.alt}
                        className='h-full w-full object-cover group-hover:scale-105 transition duration-200'
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 端到端加密安全核验卡片 */}
        <div className='space-y-2.5'>
          <div className='flex items-center gap-1.5 text-[13px] font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
            <HeroIcon iconName='ShieldCheckIcon' className='h-4 w-4 text-[#1D9BF0]' />
            <span>{isZh ? '端到端加密保护' : 'End-to-End Encryption'}</span>
          </div>

          <div className='rounded-2xl bg-[#F7F9F9] dark:bg-[#16181C] border border-[#EFF3F4] dark:border-[#2F3336] p-3 space-y-2.5 text-[12px]'>
            <p className='text-[#536471] dark:text-[#71767B] leading-relaxed'>
              {isZh
                ? '消息采用 ECDH P-256 协商与 AES-256-GCM 加密，服务端零明文存储。'
                : 'Messages are encrypted locally using ECDH P-256 & AES-256-GCM.'}
            </p>

            {displayFingerprint && (
              <div className='pt-1 border-t border-[#EFF3F4] dark:border-[#2F3336]'>
                <div className='flex items-center justify-between mb-1'>
                  <span className='font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
                    {isZh ? '对端安全指纹' : 'Key Fingerprint'}
                  </span>
                  <button
                    type='button'
                    onClick={onCopyFingerprint}
                    className='text-[#1D9BF0] hover:underline font-bold text-[11px]'
                  >
                    {copiedFp ? (isZh ? '已复制' : 'Copied') : isZh ? '复制' : 'Copy'}
                  </button>
                </div>
                <div className='font-mono text-[11px] text-[#536471] dark:text-[#71767B] break-all'>
                  {displayFingerprint}
                </div>
              </div>
            )}
          </div>

          <div className='space-y-1 pt-1'>
            <button
              type='button'
              onClick={onOpenInspector}
              className='w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-[13px] font-semibold text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/80 dark:hover:bg-[#16181C] transition'
            >
              <span className='flex items-center gap-2.5'>
                <HeroIcon iconName='CommandLineIcon' className='h-4 w-4 text-[#1D9BF0]' />
                <span>{isZh ? '打开密文检视器' : 'Ciphertext Inspector'}</span>
              </span>
              <HeroIcon iconName='ChevronRightIcon' className='h-4 w-4 text-[#536471]' />
            </button>

            {!isGroup && (
              <button
                type='button'
                onClick={onOpenKeyBackupModal}
                className='w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-[13px] font-semibold text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/80 dark:hover:bg-[#16181C] transition'
              >
                <span className='flex items-center gap-2.5'>
                  <HeroIcon iconName='KeyIcon' className='h-4 w-4 text-[#1D9BF0]' />
                  <span>{isZh ? '密钥备份与恢复' : 'Key Backup'}</span>
                </span>
                <HeroIcon iconName='ChevronRightIcon' className='h-4 w-4 text-[#536471]' />
              </button>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
