// src/components/chat/chat-message-bubble.tsx
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';
import { triggerManualOriginKeyBounce } from '@lib/client/crypto';
import { UserAvatar } from '@components/user/user-avatar';
import { cleanAiPlainText } from '@lib/clean-ai-text';
import type { DecryptedChatMessage } from '@lib/types/chat';

export const E2EE_MEDIA_PREFIX = '[E2EE_MEDIA]';

export interface ParsedE2EEMediaPayload {
  isMedia: boolean;
  mediaType?: 'image' | 'video';
  url?: string;
  mimeType?: string;
  isSticker?: boolean;
  stickerName?: string;
  text?: string;
}

export function parseE2EEMessageContent(plaintext?: string): ParsedE2EEMediaPayload {
  if (!plaintext) return { isMedia: false, text: '' };
  if (plaintext.startsWith(E2EE_MEDIA_PREFIX)) {
    try {
      const jsonStr = plaintext.slice(E2EE_MEDIA_PREFIX.length);
      const parsed = JSON.parse(jsonStr);
      if (parsed && typeof parsed.url === 'string') {
        const isVid =
          parsed.mediaType === 'video' ||
          parsed.mimeType?.includes('video') ||
          /\.(mp4|webm|mov|ogg|m4v)(\?|$)/i.test(parsed.url);
        const isSticker =
          Boolean(parsed.isSticker) || parsed.url.startsWith('/assets/stickers/');
        return {
          isMedia: true,
          mediaType: isVid ? 'video' : 'image',
          url: parsed.url,
          mimeType: parsed.mimeType,
          isSticker,
          stickerName:
            typeof parsed.stickerName === 'string' ? parsed.stickerName : undefined,
          text: parsed.text || ''
        };
      }
    } catch {}
  }
  return { isMedia: false, text: plaintext };
}

export function formatE2EEPreviewText(plaintext?: string, isZh = true): string {
  if (!plaintext) return isZh ? '加密私信' : 'Encrypted message';
  const parsed = parseE2EEMessageContent(plaintext);
  const cleanedText = parsed.text
    ? cleanAiPlainText(parsed.text).replace(/\s*\n+\s*/g, ' ').trim()
    : '';
  if (!parsed.isMedia) {
    return cleanedText || plaintext.replace(/\s*\n+\s*/g, ' ').trim();
  }
  if (parsed.isSticker) {
    const stickerLabel = isZh
      ? parsed.stickerName
        ? `[表情包] ${parsed.stickerName}`
        : '[表情包]'
      : '[Sticker]';
    return cleanedText ? `${stickerLabel} ${cleanedText}` : stickerLabel;
  }
  const tag =
    parsed.mediaType === 'video'
      ? isZh
        ? '[视频]'
        : '[Video]'
      : isZh
      ? '[图片]'
      : '[Photo]';
  return cleanedText ? `${tag} ${cleanedText}` : tag;
}

function formatExactClock(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function normalizeInternalPath(href: string): string | null {
  if (href.startsWith('/tweet/') || href.startsWith('/user/') || href.startsWith('/explore')) {
    return href;
  }
  try {
    const u = new URL(href);
    const isCurrentOrigin =
      typeof window !== 'undefined' && u.hostname === window.location.hostname;
    if (
      (u.hostname === 'campus.example.com' ||
        u.hostname === 'www.campus.example.com' ||
        u.hostname === 'campus.example.com' ||
        u.hostname === 'www.campus.example.com' ||
        u.hostname === '203.0.113.10' ||
        u.hostname === '203.0.113.11' ||
        isCurrentOrigin) &&
      (u.pathname.startsWith('/tweet/') || u.pathname.startsWith('/user/') || u.pathname.startsWith('/explore'))
    ) {
      return `${u.pathname}${u.search}`;
    }
  } catch {}
  return null;
}

function renderBoldSegments(segment: string, keyPrefix: string): ReactNode[] {
  const parts = segment.split(/(\*\*[^*\n]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={`${keyPrefix}-b-${idx}`} className='font-bold'>
          {part.slice(2, -2)}
        </strong>
      );
    }
    return part;
  });
}

function renderRichChatText(text: string, isMine: boolean): ReactNode {
  const tokenRegex =
    /(\[[^\]]+\]\((?:https?:\/\/[^\s)]+|\/(?:tweet|user)\/[A-Za-z0-9_.-]+)\)|https?:\/\/[^\s<>()]+|\/(?:tweet|user)\/[A-Za-z0-9_.-]+)/g;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const linkClass = isMine
    ? 'underline decoration-white/80 font-semibold hover:opacity-90 break-all'
    : 'text-[#1D9BF0] underline decoration-[#1D9BF0]/60 font-semibold hover:opacity-85 break-all';

  while ((match = tokenRegex.exec(text)) !== null) {
    const start = match.index;
    let rawToken = match[0];

    if (start > lastIndex) {
      nodes.push(...renderBoldSegments(text.slice(lastIndex, start), `t-${start}`));
    }

    let label = rawToken;
    let href = rawToken;
    let trailing = '';

    const mdMatch = rawToken.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (mdMatch) {
      label = mdMatch[1];
      href = mdMatch[2];
    } else {
      const punctMatch = rawToken.match(/[.,;!?，。；！？、）】]+$/);
      if (punctMatch) {
        trailing = punctMatch[0];
        href = rawToken.slice(0, -trailing.length);
        label = href;
      }
    }

    const internalPath = normalizeInternalPath(href);
    if (internalPath) {
      nodes.push(
        <Link href={internalPath} key={`lnk-${start}`}>
          <a className={linkClass} onClick={(e) => e.stopPropagation()}>
            {label}
          </a>
        </Link>
      );
    } else {
      nodes.push(
        <a
          key={`ext-${start}`}
          href={href}
          target='_blank'
          rel='noopener noreferrer'
          className={linkClass}
          onClick={(e) => e.stopPropagation()}
        >
          {label}
        </a>
      );
    }

    if (trailing) {
      nodes.push(trailing);
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(...renderBoldSegments(text.slice(lastIndex), `tail-${lastIndex}`));
  }

  return nodes;
}

interface ChatMessageBubbleProps {
  message: DecryptedChatMessage;
  isGroup?: boolean;
  isAnonymousChat?: boolean;
  peerAvatar?: string;
  peerNickname?: string;
  peerUsername?: string;
  showStatusLabel?: boolean;
  isFirstInGroup?: boolean;
  isLastInGroup?: boolean;
  onOpenInspector: (msg: DecryptedChatMessage) => void;
  onOpenKeyBackupModal: () => void;
  onOpenMediaGallery?: (url: string) => void;
  onRetryMessage?: (msg: DecryptedChatMessage) => Promise<boolean> | void;
  isSending?: boolean;
}

export function ChatMessageBubble({
  message,
  isGroup,
  isAnonymousChat,
  peerAvatar,
  peerNickname,
  peerUsername,
  showStatusLabel = false,
  isFirstInGroup = true,
  isLastInGroup = true,
  onOpenInspector,
  onOpenKeyBackupModal,
  onOpenMediaGallery,
  onRetryMessage,
  isSending = false
}: ChatMessageBubbleProps): JSX.Element {
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const isMine = message.isMine;

  const parsedContent =
    message.decryptStatus === 'SUCCESS'
      ? parseE2EEMessageContent(message.plaintext)
      : { isMedia: false, text: message.plaintext };

  const senderAccLower = String(message.senderAccount || '').toLowerCase();
  const peerAccLower = String(peerUsername || '').toLowerCase();
  const isAiBotMessage =
    message.senderId === '10000002' ||
    message.senderId === '10000003' ||
    senderAccLower === 'jw' ||
    senderAccLower === 'yhf' ||
    (!isMine && (peerAccLower === 'jw' || peerAccLower === 'yhf'));

  const displayPlainText = parsedContent.text
    ? isAiBotMessage
      ? cleanAiPlainText(parsedContent.text)
      : parsedContent.text
    : '';
  const isStandaloneSticker =
    message.decryptStatus === 'SUCCESS' &&
    Boolean(parsedContent.isSticker && parsedContent.url && !displayPlainText);

  const senderAvatarSrc =
    message.senderAvatar || peerAvatar || '/assets/avatars/default.png';
  const senderDisplayName =
    message.senderNickname || peerNickname || '同学';
  const senderTargetUsername = isAnonymousChat
    ? undefined
    : message.senderAccount || peerUsername || message.senderId || undefined;

  const shouldRenderStatus =
    isMine &&
    (showStatusLabel || message.status === 'SENDING' || message.status === 'FAILED');

  // 连发气泡圆角微调，单条消息保持完整圆润胶囊
  const bubbleRadiusClass = isMine
    ? !isFirstInGroup && !isLastInGroup
      ? 'rounded-[22px] rounded-r-[6px]'
      : !isFirstInGroup && isLastInGroup
      ? 'rounded-[22px] rounded-tr-[6px]'
      : isFirstInGroup && !isLastInGroup
      ? 'rounded-[22px] rounded-br-[6px]'
      : 'rounded-[22px]'
    : !isFirstInGroup && !isLastInGroup
    ? 'rounded-[22px] rounded-l-[6px]'
    : !isFirstInGroup && isLastInGroup
    ? 'rounded-[22px] rounded-tl-[6px]'
    : isFirstInGroup && !isLastInGroup
    ? 'rounded-[22px] rounded-bl-[6px]'
    : 'rounded-[22px]';

  const handleCopyText = () => {
    const textToCopy = displayPlainText || '';
    if (!textToCopy) return;
    navigator.clipboard?.writeText(textToCopy);
    toast.success('已复制消息文本');
  };

  const handleClickImage = (url?: string) => {
    if (!url) return;
    if (onOpenMediaGallery) {
      onOpenMediaGallery(url);
    } else {
      setLightboxImage(url);
    }
  };

  const hoverActionsNode = (
    <div className='hidden md:flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-150 mb-1 shrink-0 select-none'>
      <span className='px-1.5 text-[11px] font-mono text-[#8B98A5] dark:text-[#71767B]'>
        {formatExactClock(message.createdAt)}
      </span>
      {message.decryptStatus === 'SUCCESS' && parsedContent.text && (
        <button
          type='button'
          title='复制文本'
          onClick={handleCopyText}
          className='p-1 rounded-full text-[#536471] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] transition-colors'
        >
          <HeroIcon iconName='ClipboardDocumentIcon' className='h-3.5 w-3.5' />
        </button>
      )}
      <button
        type='button'
        title='密文检视器 (Ciphertext Inspector)'
        onClick={() => onOpenInspector(message)}
        className='p-1 rounded-full text-[#536471] dark:text-[#71767B] hover:text-[#1D9BF0] hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] transition-colors'
      >
        <HeroIcon iconName='LockClosedIcon' className='h-3.5 w-3.5' />
      </button>
    </div>
  );

  return (
    <div
      className={`group flex w-full px-4 sm:px-5 md:px-6 items-end gap-2 ${
        isLastInGroup ? 'mb-3' : 'mb-1'
      } ${isMine ? 'justify-end' : 'justify-start'}`}
    >
      {/* 兜底单图灯箱 */}
      {lightboxImage && (
        <div
          className='fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4 backdrop-blur-md'
          onClick={() => setLightboxImage(null)}
        >
          <button
            type='button'
            onClick={() => setLightboxImage(null)}
            className='absolute top-5 right-5 rounded-full bg-white/15 p-2.5 text-white hover:bg-white/25 transition'
          >
            <HeroIcon iconName='XMarkIcon' className='h-6 w-6' />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightboxImage}
            alt='Attachment preview'
            className='max-h-[85dvh] max-w-[92vw] rounded-2xl object-contain shadow-2xl'
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {/* 群聊他人消息左侧头像 */}
      {isGroup && !isMine && (
        <div className='w-8 shrink-0'>
          {isLastInGroup ? (
            <UserAvatar
              src={senderAvatarSrc}
              alt={senderDisplayName}
              username={senderTargetUsername}
              size={32}
              className='h-8 w-8 rounded-full hover:opacity-90 transition'
            />
          ) : null}
        </div>
      )}

      {/* 我方消息左侧悬停工具条（桌面含时间+复制+密文，移动端仅锁标） */}
      {isMine && (
        <>
          {hoverActionsNode}
          <button
            type='button'
            title='密文检视器'
            onClick={() => onOpenInspector(message)}
            className='md:hidden opacity-0 group-hover:opacity-100 focus:opacity-100 text-[#536471] dark:text-[#71767B] hover:text-[#1D9BF0] transition-opacity p-1 mb-1 shrink-0'
          >
            <HeroIcon iconName='LockClosedIcon' className='h-3.5 w-3.5' />
          </button>
        </>
      )}

      <div
        className={`relative max-w-[78%] sm:max-w-[68%] md:max-w-[64%] xl:max-w-[58%] flex flex-col ${
          isMine ? 'items-end' : 'items-start'
        }`}
      >
        {/* 群聊他人消息组首条显示发送者昵称 */}
        {isGroup && !isMine && isFirstInGroup && (
          <div className='mb-1 px-1'>
            <span className='text-[12px] font-medium text-[#536471] dark:text-[#71767B] truncate max-w-[200px] block'>
              {senderDisplayName}
            </span>
          </div>
        )}

        {/* 气泡本体：独立表情包采用爱语无底色透明贴纸渲染，普通消息保持经典黑白蓝圆角气泡 */}
        <div
          className={`relative ${bubbleRadiusClass} text-[15px] leading-[1.45] break-words transition-colors ${
            isStandaloneSticker
              ? 'p-0.5 bg-transparent'
              : parsedContent.isMedia
              ? parsedContent.text
                ? 'p-1.5'
                : 'p-1'
              : 'px-4 py-2.5'
          } ${
            isStandaloneSticker
              ? ''
              : isMine
              ? 'bg-[#1D9BF0] text-white'
              : 'bg-[#EFF3F4] text-[#0F1419] dark:bg-[#2F3336] dark:text-[#E7E9EA]'
          } ${
            message.decryptStatus === 'TAMPERED'
              ? '!border !border-[#F4212E] !bg-[#F4212E]/10 !text-[#F4212E] px-4 py-2.5'
              : message.decryptStatus === 'KEY_MISSING' || message.decryptStatus === 'KEY_MISMATCH'
              ? '!border !border-[#CFD9DE] dark:!border-[#2F3336] !bg-[#EFF3F4] dark:!bg-[#16181C] !text-[#0F1419] dark:!text-[#E7E9EA] px-4 py-2.5'
              : ''
          }`}
        >
          {/* 解密成功明文与加密媒体附件 */}
          {message.decryptStatus === 'SUCCESS' && (
            <div className='flex flex-col gap-1.5'>
              {parsedContent.isMedia && parsedContent.url && (
                parsedContent.isSticker ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={parsedContent.url}
                    alt={parsedContent.stickerName || '表情包'}
                    title={parsedContent.stickerName ? `[${parsedContent.stickerName}]` : '表情包'}
                    width={128}
                    height={128}
                    loading='lazy'
                    decoding='async'
                    onClick={() => handleClickImage(parsedContent.url)}
                    className='h-28 w-28 sm:h-32 sm:w-32 cursor-pointer rounded-xl object-contain transition-transform hover:scale-105 select-none block'
                  />
                ) : (
                  <div className='overflow-hidden rounded-[18px] max-w-[240px] sm:max-w-[290px] md:max-w-[330px] bg-black/5 dark:bg-black/30'>
                    {parsedContent.mediaType === 'video' ? (
                      <video
                        src={parsedContent.url}
                        controls
                        playsInline
                        preload='metadata'
                        className='max-h-[280px] md:max-h-[320px] w-full rounded-[18px] bg-black object-contain'
                      />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={parsedContent.url}
                        alt='Chat attachment'
                        loading='lazy'
                        decoding='async'
                        onClick={() => handleClickImage(parsedContent.url)}
                        className='max-h-[280px] md:max-h-[320px] w-auto max-w-full cursor-pointer rounded-[18px] object-contain transition hover:brightness-95 block'
                      />
                    )}
                  </div>
                )
              )}
              {displayPlainText && (
                <div
                  className={`whitespace-pre-wrap select-text ${
                    parsedContent.isMedia ? 'px-2.5 py-1' : ''
                  }`}
                >
                  {renderRichChatText(displayPlainText, isMine)}
                </div>
              )}
            </div>
          )}

          {/* 本地缺少私钥提示 */}
          {message.decryptStatus === 'KEY_MISSING' && (
            <div className='space-y-2 py-0.5'>
              <div className='flex items-center gap-1.5 text-[#0F1419] dark:text-[#E7E9EA] font-semibold text-xs'>
                <HeroIcon iconName='LockClosedIcon' className='h-4 w-4 text-[#1D9BF0] shrink-0' />
                <span>加密消息已锁定（当前设备未导入私钥）</span>
              </div>
              <div className='flex items-center gap-2'>
                <button
                  type='button'
                  onClick={onOpenKeyBackupModal}
                  className='text-[11px] px-3 py-1 rounded-full bg-[#1D9BF0] text-white font-bold hover:bg-[#1A8CD8] transition'
                >
                  导入私钥解锁
                </button>
                <button
                  type='button'
                  onClick={() => onOpenInspector(message)}
                  className='text-[11px] text-[#536471] dark:text-[#71767B] underline'
                >
                  查看密文
                </button>
              </div>
            </div>
          )}

          {/* 历史消息由旧设备密钥对加密提示（非篡改） */}
          {message.decryptStatus === 'KEY_MISMATCH' && (
            <div className='space-y-2 py-0.5'>
              <div className='flex items-center gap-1.5 text-[#0F1419] dark:text-[#E7E9EA] font-semibold text-xs'>
                <HeroIcon iconName='KeyIcon' className='h-4 w-4 text-[#536471] dark:text-[#71767B] shrink-0' />
                <span>此历史消息由旧设备或原域名密钥加密</span>
              </div>
              <div className='flex flex-wrap items-center gap-2'>
                <button
                  type='button'
                  onClick={triggerManualOriginKeyBounce}
                  className='text-[11px] px-3 py-1 rounded-full bg-[#1D9BF0] text-white font-bold hover:bg-[#1A8CD8] transition'
                >
                  同步原域名旧密钥
                </button>
                <button
                  type='button'
                  onClick={onOpenKeyBackupModal}
                  className='text-[11px] px-3 py-1 rounded-full bg-[#0F1419] dark:bg-white text-white dark:text-[#0F1419] font-bold hover:opacity-90 transition'
                >
                  导入备份码
                </button>
                <button
                  type='button'
                  onClick={() => onOpenInspector(message)}
                  className='text-[11px] text-[#536471] dark:text-[#71767B] underline'
                >
                  查看密文
                </button>
              </div>
            </div>
          )}

          {/* 密文被篡改或验签失败 */}
          {message.decryptStatus === 'TAMPERED' && (
            <div className='space-y-1 py-0.5'>
              <div className='flex items-center gap-1.5 font-bold text-xs'>
                <HeroIcon iconName='ExclamationTriangleIcon' className='h-4 w-4 shrink-0' />
                <span>消息完整性校验未通过</span>
              </div>
              <button
                type='button'
                onClick={() => onOpenInspector(message)}
                className='text-[11px] underline block opacity-90'
              >
                在密文检视器中查看
              </button>
            </div>
          )}

          {/* 解密中 */}
          {message.decryptStatus === 'DECRYPTING' && (
            <div className='flex items-center gap-1.5 text-xs opacity-80 animate-pulse'>
              <HeroIcon iconName='LockClosedIcon' className='h-3.5 w-3.5' />
              <span>解密中...</span>
            </div>
          )}
        </div>

        {/* 最新发出消息底部状态 */}
        {shouldRenderStatus && (
          <div className='mt-1 pr-1 text-[12px] leading-none text-[#536471] dark:text-[#71767B] select-none'>
            {message.status === 'SENDING' ? (
              <span>发送中...</span>
            ) : message.status === 'FAILED' ? (
              onRetryMessage ? (
                <button
                  type='button'
                  disabled={isSending}
                  onClick={() => void onRetryMessage(message)}
                  className='inline-flex items-center gap-1 text-[#F4212E] font-semibold hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
                >
                  <HeroIcon iconName='ArrowPathIcon' className='h-3 w-3' />
                  <span>发送失败 · 点击重试</span>
                </button>
              ) : (
                <span className='text-[#F4212E] font-medium'>发送失败</span>
              )
            ) : message.status === 'READ' ? (
              <span>已读</span>
            ) : (
              <span>{isGroup ? '已送达' : '已发送'}</span>
            )}
          </div>
        )}
      </div>

      {/* 对方消息右侧悬停工具条 */}
      {!isMine && (
        <>
          {hoverActionsNode}
          <button
            type='button'
            title='密文检视器'
            onClick={() => onOpenInspector(message)}
            className='md:hidden opacity-0 group-hover:opacity-100 focus:opacity-100 text-[#536471] dark:text-[#71767B] hover:text-[#1D9BF0] transition-opacity p-1 mb-1 shrink-0'
          >
            <HeroIcon iconName='LockClosedIcon' className='h-3.5 w-3.5' />
          </button>
        </>
      )}
    </div>
  );
}
