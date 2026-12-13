// src/components/chat/chat-window.tsx
import { useState, useRef, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { toast } from 'react-hot-toast';
import { UserAvatar } from '@components/user/user-avatar';
import { HeroIcon } from '@components/ui/hero-icon';
import { VerifiedBadge } from '@components/ui/verified-badge';
import { Button } from '@components/ui/button';
import { ChatMessagesSkeleton, SkeletonBone } from '@components/ui/skeleton';
import { useI18n } from '@lib/i18n';
import { Modal } from '@components/modal/modal';
import { ImageModal } from '@components/modal/image-modal';
import { ChatMessageBubble, E2EE_MEDIA_PREFIX, parseE2EEMessageContent } from './chat-message-bubble';
import { ChatInfoPanel } from './chat-info-panel';
import { CiphertextInspectorModal } from './ciphertext-inspector-modal';
import { compressImageClient } from '@lib/client/image-compressor';
import type { SendMessageOptions } from '@lib/client/useE2EEMessaging';
import type { DecryptedChatMessage, PeerUserInfo, GroupMemberInfo } from '@lib/types/chat';
import type { ImageData } from '@lib/types/file';

const QUICK_EMOJIS = [
  '😀', '😂', '🥹', '😍', '😎', '🤔', '😭', '🥳',
  '👍', '👏', '🙏', '🔥', '❤️', '✨', '🎉', '🤝',
  '📚', '🎓', '🏀', '☕', '🍉', '🚀', '💯', '🫡'
];

interface CampusUserCandidate {
  uid: string;
  account: string;
  nickname: string;
  avatar: string;
  grade?: string;
  className?: string;
}

interface ChatWindowProps {
  activePeer: PeerUserInfo | null;
  activeFingerprint: string | null;
  messages: DecryptedChatMessage[];
  messagesLoading?: boolean;
  peerLoading?: boolean;
  typingUsers?: Array<{ uid: string; nickname: string }>;
  hasKey: boolean;
  isSending: boolean;
  onSendMessage: (text: string, options?: SendMessageOptions) => Promise<boolean>;
  onRetryMessage?: (msg: DecryptedChatMessage) => Promise<boolean>;
  onTypingChange?: (isTyping: boolean) => void;
  onBackToList?: () => void;
  onOpenKeyBackupModal: () => void;
  onRefreshConversations?: () => void;
  currentUid?: string;
}

function formatJoinedDate(joinedAt?: number, isZh = true): string {
  if (!joinedAt) return '';
  const d = new Date(joinedAt);
  if (Number.isNaN(d.getTime())) return '';
  if (isZh) {
    return `加入于 ${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  }
  return `Joined ${d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`;
}

function formatMessageDividerTime(ts: number, isZh = true): string {
  const d = new Date(ts);
  const now = new Date();

  const isSameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();

  const h24 = d.getHours();
  const mins = String(d.getMinutes()).padStart(2, '0');
  const period = h24 >= 12 ? '下午' : '上午';
  const h12 = h24 % 12 || 12;

  if (!isZh) {
    const timeEn = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    if (isSameDay) return `Today ${timeEn}`;
    if (isYesterday) return `Yesterday ${timeEn}`;
    return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${timeEn}`;
  }

  const timeZh = `${h12}:${mins} ${period}`;
  if (isSameDay) return `今天 ${timeZh}`;
  if (isYesterday) return `昨天 ${timeZh}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${timeZh}`;
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${timeZh}`;
}

export function ChatWindow({
  activePeer,
  activeFingerprint,
  messages,
  messagesLoading = false,
  peerLoading = false,
  typingUsers = [],
  hasKey,
  isSending,
  onSendMessage,
  onRetryMessage,
  onTypingChange,
  onBackToList,
  onOpenKeyBackupModal,
  onRefreshConversations,
  currentUid
}: ChatWindowProps): JSX.Element {
  const { locale } = useI18n();
  const isZh = locale === 'zh';
  const [inputText, setInputText] = useState<string>('');
  const [selectedMediaFile, setSelectedMediaFile] = useState<File | null>(null);
  const [mediaPreviewUrl, setMediaPreviewUrl] = useState<string | null>(null);
  const [mediaIsVideo, setMediaIsVideo] = useState<boolean>(false);
  const [uploadingMedia, setUploadingMedia] = useState<boolean>(false);

  const [plusMenuOpen, setPlusMenuOpen] = useState<boolean>(false);
  const [emojiMenuOpen, setEmojiMenuOpen] = useState<boolean>(false);
  const [stickerCatalog, setStickerCatalog] = useState<Array<{ name: string; url: string }>>([]);
  const [stickerSearch, setStickerSearch] = useState<string>('');
  const [moreMenuOpen, setMoreMenuOpen] = useState<boolean>(false);
  const [desktopInfoOpen, setDesktopInfoOpen] = useState<boolean>(false);
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);
  const [showScrollBottomBtn, setShowScrollBottomBtn] = useState<boolean>(false);
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
  const [isListeningVoice, setIsListeningVoice] = useState<boolean>(false);

  const [copiedFp, setCopiedFp] = useState<boolean>(false);
  const [inspectingMsg, setInspectingMsg] = useState<DecryptedChatMessage | null>(null);
  const [isInspectorOpen, setIsInspectorOpen] = useState<boolean>(false);

  // 群成员管理与邀请弹窗状态
  const [isGroupInfoOpen, setIsGroupInfoOpen] = useState<boolean>(false);
  const [groupDrawerTab, setGroupDrawerTab] = useState<'members' | 'invite'>('members');
  const [groupMembers, setGroupMembers] = useState<GroupMemberInfo[]>([]);
  const [allCampusUsers, setAllCampusUsers] = useState<CampusUserCandidate[]>([]);
  const [inviteSearch, setInviteSearch] = useState<string>('');
  const [invitingUid, setInvitingUid] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const submitLockRef = useRef<boolean>(false);
  const dragCounterRef = useRef<number>(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const gifInputRef = useRef<HTMLInputElement | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const emojiMenuRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const speechRecRef = useRef<any>(null);

  const isGroup = Boolean(activePeer?.isGroup);
  const isAiPeer =
    !isGroup &&
    (activePeer?.uid === '10000002' ||
      activePeer?.uid === '10000003' ||
      activePeer?.account === 'jw' ||
      activePeer?.account === 'yhf');

  // 提取当前会话全部已解密媒体，支持点击任意聊天图片后手势/方向键多图连看
  const sharedMediaItems = useMemo<ImageData[]>(() => {
    const list: ImageData[] = [];
    for (const m of messages) {
      if (m.decryptStatus !== 'SUCCESS') continue;
      const parsed = parseE2EEMessageContent(m.plaintext);
      if (parsed.isMedia && parsed.url) {
        list.push({
          src: parsed.url,
          alt: parsed.text || '聊天媒体',
          type: parsed.mediaType === 'video' ? 'video/mp4' : 'image/jpeg'
        });
      }
    }
    return list;
  }, [messages]);

  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    messagesEndRef.current?.scrollIntoView({ behavior });
    setShowScrollBottomBtn(false);
    isNearBottomRef.current = true;
  };

  useEffect(() => {
    const lastMsg = messages[messages.length - 1];
    if (isNearBottomRef.current || lastMsg?.isMine) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length]);

  // 对方开始输入且当前处于底部附近时，自动平滑滚出「正在输入」气泡
  useEffect(() => {
    if (typingUsers.length > 0 && isNearBottomRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [typingUsers.length]);

  // 关键修复：手机端弹出软键盘导致消息滚动区高度缩小时，自动补偿 scrollTop，确保对面最新文字不被键盘遮挡
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let prevHeight = el.clientHeight;

    const observer = new ResizeObserver(() => {
      const nextHeight = el.clientHeight;
      const heightDelta = prevHeight - nextHeight;
      if (heightDelta > 20 && isNearBottomRef.current) {
        el.scrollTop = Math.max(0, el.scrollTop + heightDelta);
      }
      prevHeight = nextHeight;
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, [activePeer?.uid]);

  // 电脑端切换聊天对象时自动聚焦输入框并滚到底部
  useEffect(() => {
    isNearBottomRef.current = true;
    setShowScrollBottomBtn(false);
    setTimeout(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: 'auto' });
      if (typeof window !== 'undefined' && window.innerWidth >= 768) {
        textareaRef.current?.focus();
      }
    }, 30);
  }, [activePeer?.uid]);

  useEffect(() => {
    if (activePeer?.members) {
      setGroupMembers(activePeer.members);
    }
  }, [activePeer?.members]);

  useEffect(() => {
    return () => {
      if (mediaPreviewUrl) URL.revokeObjectURL(mediaPreviewUrl);
      if (speechRecRef.current) {
        try {
          speechRecRef.current.stop();
        } catch {}
      }
    };
  }, [mediaPreviewUrl]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (plusMenuRef.current && !plusMenuRef.current.contains(target)) {
        setPlusMenuOpen(false);
      }
      if (emojiMenuRef.current && !emojiMenuRef.current.contains(target)) {
        setEmojiMenuOpen(false);
      }
      if (moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!emojiMenuOpen || stickerCatalog.length > 0) return;
    fetch('/api/stickers')
      .then((r) => r.json())
      .then((d) => {
        if (d?.success && Array.isArray(d.stickers)) {
          setStickerCatalog(d.stickers);
        }
      })
      .catch(() => {});
  }, [emojiMenuOpen, stickerCatalog.length]);

  const handleSendStickerItem = async (st: { name: string; url: string }) => {
    if (submitLockRef.current || isSending || uploadingMedia || !keyUnlocked) return;
    submitLockRef.current = true;
    setEmojiMenuOpen(false);
    try {
      const cleanName = st.name.replace(/_\d+$/, '');
      const payload = `${E2EE_MEDIA_PREFIX}${JSON.stringify({
        url: st.url,
        mediaType: 'image',
        mimeType: 'image/png',
        isSticker: true,
        stickerName: cleanName
      })}`;
      await onSendMessage(payload);
    } finally {
      submitLockRef.current = false;
    }
  };

  const fetchLatestGroupDetails = async () => {
    if (!activePeer?.uid || !isGroup) return;
    try {
      const [grpRes, allRes] = await Promise.all([
        fetch(`/api/messages/groups?conversationId=${encodeURIComponent(activePeer.uid)}`, {
          credentials: 'include'
        }),
        fetch('/api/messages/groups', { credentials: 'include' })
      ]);
      const grpData = await grpRes.json();
      if (grpRes.ok && grpData.success && Array.isArray(grpData.members)) {
        setGroupMembers(grpData.members);
      }
      const allData = await allRes.json();
      if (allRes.ok && allData.success && Array.isArray(allData.campusUsers)) {
        setAllCampusUsers(allData.campusUsers);
      }
    } catch {}
  };

  const handleOpenGroupDrawer = (initialTab: 'members' | 'invite' = 'members') => {
    setGroupDrawerTab(initialTab);
    setIsGroupInfoOpen(true);
    void fetchLatestGroupDetails();
  };

  const handleInviteUserByUid = async (targetUid: string) => {
    if (!targetUid || !activePeer?.uid) return;
    setInvitingUid(targetUid);
    try {
      const res = await fetch('/api/messages/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: 'add_members',
          conversationId: activePeer.uid,
          memberUids: [targetUid]
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '邀请失败');
      }
      setGroupMembers(data.members || []);
      toast.success(isZh ? '已发送入群邀请，需对方同意后加入' : 'Invitation sent');
      onRefreshConversations?.();
    } catch (err: any) {
      toast.error(err.message || '邀请失败');
    } finally {
      setInvitingUid(null);
    }
  };

  const handleRespondMyGroupInvite = async (accept: boolean) => {
    if (!activePeer?.uid) return;
    try {
      const res = await fetch('/api/messages/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: accept ? 'accept_invite' : 'decline_invite',
          conversationId: activePeer.uid
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '操作失败');
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('x-campus:messages-read', { detail: { conversationId: activePeer.uid } })
        );
      }
      if (accept) {
        toast.success(isZh ? '已同意加入群聊' : 'Joined group');
        onRefreshConversations?.();
      } else {
        toast.success(isZh ? '已拒绝群聊邀请' : 'Declined group invite');
        onRefreshConversations?.();
        onBackToList?.();
      }
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    }
  };

  const handleLeaveOrDisbandGroup = async (disband = false) => {
    if (!activePeer?.uid) return;
    try {
      const res = await fetch('/api/messages/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: disband ? 'disband' : 'leave',
          conversationId: activePeer.uid
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '操作失败');
      }
      toast.success(disband ? '群组已解散' : '已退出群聊');
      setIsGroupInfoOpen(false);
      onRefreshConversations?.();
      onBackToList?.();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    }
  };

  const handleCopyFingerprint = () => {
    const fp = activeFingerprint || activePeer?.publicKeyFingerprint;
    if (!fp) return;
    navigator.clipboard.writeText(fp);
    setCopiedFp(true);
    toast.success(isZh ? '已复制公钥安全指纹' : 'Fingerprint copied');
    setTimeout(() => setCopiedFp(false), 2000);
  };

  const clearSelectedMedia = () => {
    if (mediaPreviewUrl) URL.revokeObjectURL(mediaPreviewUrl);
    setSelectedMediaFile(null);
    setMediaPreviewUrl(null);
    setMediaIsVideo(false);
    if (mediaInputRef.current) mediaInputRef.current.value = '';
    if (cameraInputRef.current) cameraInputRef.current.value = '';
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (gifInputRef.current) gifInputRef.current.value = '';
  };

  const handleSelectMediaFile = (file: File) => {
    const isVid =
      file.type.startsWith('video/') ||
      /\.(mp4|webm|mov|ogg|m4v)$/i.test(file.name);
    const isImg =
      file.type.startsWith('image/') ||
      /\.(jpg|jpeg|png|gif|webp|avif|heic|heif|bmp)$/i.test(file.name);

    if (!isVid && !isImg) {
      toast.error(isZh ? '目前仅支持发送图片、GIF 或视频附件' : 'Only image, GIF, or video files are supported');
      return;
    }

    if (file.size > 50 * 1024 * 1024) {
      toast.error(isZh ? '附件大小不能超过 50MB' : 'File size must be under 50MB');
      return;
    }

    if (mediaPreviewUrl) URL.revokeObjectURL(mediaPreviewUrl);
    const objUrl = URL.createObjectURL(file);
    setSelectedMediaFile(file);
    setMediaPreviewUrl(objUrl);
    setMediaIsVideo(isVid);
    setPlusMenuOpen(false);
  };

  const handleMediaInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleSelectMediaFile(file);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (e.clipboardData.files && e.clipboardData.files.length > 0) {
      const file = e.clipboardData.files[0];
      if (file.type.startsWith('image/') || file.type.startsWith('video/')) {
        e.preventDefault();
        handleSelectMediaFile(file);
      }
    }
  };

  const handleVoiceInput = () => {
    if (typeof window === 'undefined') return;
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      toast(isZh ? '当前浏览器暂不支持语音转文字输入' : 'Voice dictation is not supported in this browser');
      return;
    }
    if (isListeningVoice && speechRecRef.current) {
      speechRecRef.current.stop();
      setIsListeningVoice(false);
      return;
    }
    try {
      const rec = new SpeechRec();
      rec.lang = isZh ? 'zh-CN' : 'en-US';
      rec.interimResults = false;
      rec.onstart = () => {
        setIsListeningVoice(true);
        toast(isZh ? '正在聆听语音...' : 'Listening...');
      };
      rec.onresult = (event: any) => {
        const transcript = event.results?.[0]?.[0]?.transcript || '';
        if (transcript) {
          setInputText((prev) => (prev ? `${prev} ${transcript}` : transcript));
          textareaRef.current?.focus();
        }
      };
      rec.onerror = () => setIsListeningVoice(false);
      rec.onend = () => setIsListeningVoice(false);
      speechRecRef.current = rec;
      rec.start();
    } catch {
      setIsListeningVoice(false);
    }
  };

  const handleSend = async () => {
    const trimmed = inputText.trim();
    if (submitLockRef.current || (!trimmed && !selectedMediaFile) || isSending || uploadingMedia) {
      return;
    }
    submitLockRef.current = true;

    const textBackup = inputText;
    const fileToSend = selectedMediaFile;
    const isVid = mediaIsVideo;

    try {
      let payloadToSend = trimmed;

      if (fileToSend) {
        setUploadingMedia(true);
        let uploadFile = fileToSend;
        if (!isVid && fileToSend.type.startsWith('image/') && fileToSend.type !== 'image/gif') {
          try {
            uploadFile = await compressImageClient(fileToSend, 'post');
          } catch {
            uploadFile = fileToSend;
          }
        }
        const formData = new FormData();
        formData.append('file', uploadFile);
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const uploadTimer = controller ? setTimeout(() => controller.abort(), 30000) : null;
        let uploadRes: Response;
        try {
          uploadRes = await fetch('/api/upload', {
            method: 'POST',
            credentials: 'include',
            body: formData,
            ...(controller ? { signal: controller.signal } : {})
          });
        } catch (upErr: any) {
          throw new Error(
            upErr?.name === 'AbortError'
              ? isZh
                ? '媒体附件上传超时，请检查网络后重试'
                : 'Media upload timed out, please retry'
              : isZh
                ? '媒体附件上传失败，请检查网络后重试'
                : 'Failed to upload media attachment'
          );
        } finally {
          if (uploadTimer) clearTimeout(uploadTimer);
        }
        let uploadJson: any = null;
        try {
          uploadJson = await uploadRes.json();
        } catch {}

        if (!uploadRes.ok || !uploadJson?.url) {
          throw new Error(
            uploadJson?.error || (isZh ? '媒体附件上传失败' : 'Failed to upload media attachment')
          );
        }

        payloadToSend =
          E2EE_MEDIA_PREFIX +
          JSON.stringify({
            mediaType: isVid ? 'video' : 'image',
            url: uploadJson.url,
            mimeType: uploadJson.file?.mimeType || uploadFile.type,
            text: trimmed
          });
      }

      setInputText('');
      onTypingChange?.(false);
      clearSelectedMedia();
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }

      let bubbleCreated = false;
      const success = await onSendMessage(payloadToSend, {
        onBubbleCreated: () => {
          bubbleCreated = true;
        }
      });
      if (!success && !bubbleCreated) {
        // 发送前校验未通过（未生成可重试气泡）时完整还原文本与所选附件，绝不丢消息
        setInputText(textBackup);
        if (fileToSend) {
          setSelectedMediaFile(fileToSend);
          setMediaPreviewUrl(URL.createObjectURL(fileToSend));
          setMediaIsVideo(isVid);
        }
      }
    } catch (err: any) {
      toast.error(err.message || (isZh ? '发送失败' : 'Failed to send'));
    } finally {
      submitLockRef.current = false;
      setUploadingMedia(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || (e.nativeEvent as any).keyCode === 229) {
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setInputText(val);
    onTypingChange?.(val.trim().length > 0);
    e.target.style.height = 'auto';
    e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
  };

  const handleOpenInspectorForMessage = (msg: DecryptedChatMessage) => {
    setInspectingMsg(msg);
    setIsInspectorOpen(true);
  };

  const handleOpenInspectorHeader = () => {
    const latest = messages[messages.length - 1] || null;
    setInspectingMsg(latest);
    setIsInspectorOpen(true);
  };

  const displayFingerprint = activeFingerprint || activePeer?.publicKeyFingerprint;
  const keyUnlocked = isGroup
    ? activePeer?.myRole !== 'INVITED' && Boolean(activePeer?.publicKey)
    : hasKey;
  const canSend =
    keyUnlocked &&
    !isSending &&
    !uploadingMedia &&
    (Boolean(inputText.trim()) || Boolean(selectedMediaFile));

  const memberUidSet = new Set(groupMembers.map((m) => m.uid));
  const invitableUsers = inviteSearch.trim()
    ? allCampusUsers.filter((u) => {
        if (memberUidSet.has(u.uid)) return false;
        const q = inviteSearch.trim().toLowerCase();
        return (
          u.nickname.toLowerCase().includes(q) ||
          u.account.toLowerCase().includes(q) ||
          u.uid.toLowerCase().includes(q)
        );
      })
    : [];

  // 找到最新一条本人发出的消息 ID，用于精准显示底部「已读 / 已发送」
  let lastMineMessageId: string | null = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].isMine) {
      lastMineMessageId = messages[i].id;
      break;
    }
  }

  const peerProfileHref =
    !isGroup && !activePeer?.isAnonymous && (activePeer?.account || activePeer?.uid)
      ? `/user/${activePeer.account || activePeer.uid}`
      : null;

  const joinedDateLabel = formatJoinedDate(activePeer?.joinedAt, isZh);

  const handleOpenMediaByUrl = (url: string) => {
    const idx = sharedMediaItems.findIndex((item) => item.src === url);
    setGalleryIndex(idx >= 0 ? idx : 0);
  };

  const handleGalleryStep = (type: 'prev' | 'next') => () => {
    if (sharedMediaItems.length <= 1 || galleryIndex === null) return;
    setGalleryIndex((prev) => {
      const cur = prev ?? 0;
      return type === 'prev'
        ? (cur - 1 + sharedMediaItems.length) % sharedMediaItems.length
        : (cur + 1) % sharedMediaItems.length;
    });
  };

  const handleInsertEmoji = (emoji: string) => {
    setInputText((prev) => `${prev}${emoji}`);
    setEmojiMenuOpen(false);
    textareaRef.current?.focus();
  };

  const handleScrollMessages = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distFromBottom < 180;
    isNearBottomRef.current = near;
    setShowScrollBottomBtn(distFromBottom > 240);
  };

  const handleWindowDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!keyUnlocked) return;
    if (e.dataTransfer.types?.includes('Files')) {
      e.preventDefault();
      dragCounterRef.current += 1;
      setIsDraggingFile(true);
    }
  };

  const handleWindowDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!keyUnlocked) return;
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingFile(false);
    }
  };

  const handleWindowDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!keyUnlocked) return;
    if (e.dataTransfer.types?.includes('Files')) {
      e.preventDefault();
    }
  };

  const handleWindowDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!keyUnlocked) return;
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleSelectMediaFile(file);
    }
  };

  return (
    <div
      onDragEnter={handleWindowDragEnter}
      onDragLeave={handleWindowDragLeave}
      onDragOver={handleWindowDragOver}
      onDrop={handleWindowDrop}
      className='flex h-full w-full bg-white dark:bg-black relative overflow-hidden'
    >
      {/* 聊天内多图手势浏览弹窗 */}
      {galleryIndex !== null && sharedMediaItems[galleryIndex] && (
        <Modal
          className='flex items-center justify-center p-2 sm:p-4 overflow-hidden'
          modalClassName='flex justify-center w-full h-full items-center relative'
          open={galleryIndex !== null}
          closeModal={() => setGalleryIndex(null)}
          closePanelOnClick
        >
          <ImageModal
            tweet
            imageData={sharedMediaItems[galleryIndex]}
            images={sharedMediaItems}
            previewCount={sharedMediaItems.length}
            selectedIndex={galleryIndex}
            handleNextIndex={handleGalleryStep}
            onSelectIndex={setGalleryIndex}
            closeModal={() => setGalleryIndex(null)}
          />
        </Modal>
      )}

      {/* 电脑端拖拽图片/视频上传蒙层 */}
      {isDraggingFile && (
        <div className='pointer-events-none absolute inset-3 z-50 rounded-3xl border-2 border-dashed border-[#1D9BF0] bg-[#1D9BF0]/10 backdrop-blur-xs flex flex-col items-center justify-center gap-2 text-[#1D9BF0]'>
          <div className='h-14 w-14 rounded-full bg-white dark:bg-black shadow-md flex items-center justify-center'>
            <HeroIcon iconName='PhotoIcon' className='h-7 w-7 text-[#1D9BF0]' />
          </div>
          <p className='text-[16px] font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
            {isZh ? '松开鼠标添加图片或视频附件' : 'Drop photo or video to attach'}
          </p>
          <p className='text-xs text-[#536471] dark:text-[#71767B]'>
            {isZh ? '附件将通过端到端加密通道安全发送' : 'Sent via end-to-end encrypted channel'}
          </p>
        </div>
      )}

      {/* 主聊天列 */}
      <div className='flex flex-col flex-1 min-w-0 h-full relative overflow-hidden'>
      {/* 顶部栏：对齐推特私信（左返回箭头 + 头像 + 昵称；右语音 + 视频 + 侧栏开关 + 更多） */}
      <header className='flex items-center justify-between gap-2 px-3 sm:px-4 md:px-5 h-[54px] md:h-[56px] border-b border-[#EFF3F4] dark:border-[#2F3336] bg-white/95 dark:bg-black/95 backdrop-blur-md z-20 shrink-0'>
        <div className='flex items-center gap-2.5 min-w-0 flex-1'>
          {onBackToList && (
            <button
              type='button'
              onClick={onBackToList}
              aria-label='Back to conversations'
              className='md:hidden p-2 -ml-1.5 rounded-full hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] text-[#0F1419] dark:text-[#E7E9EA] active:scale-95 transition-all shrink-0'
            >
              <HeroIcon iconName='ArrowLeftIcon' className='h-5 w-5 stroke-[2]' />
            </button>
          )}

          <div
            onClick={isGroup ? () => handleOpenGroupDrawer('members') : undefined}
            className={`flex items-center gap-2.5 min-w-0 flex-1 ${
              isGroup ? 'cursor-pointer' : ''
            }`}
          >
            {peerLoading && !activePeer ? (
              <SkeletonBone className='h-[34px] w-[34px] md:h-[36px] md:w-[36px] rounded-full shrink-0' />
            ) : isGroup ? (
              <div className='h-[34px] w-[34px] md:h-[36px] md:w-[36px] rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#1D9BF0] flex items-center justify-center shrink-0 border border-[#CFD9DE]/50 dark:border-[#2F3336]'>
                <HeroIcon iconName='UserGroupIcon' className='h-4 w-4' />
              </div>
            ) : activePeer?.isAnonymous ? (
              <div className='h-[34px] w-[34px] md:h-[36px] md:w-[36px] rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#0F1419] dark:text-[#E7E9EA] flex items-center justify-center shrink-0'>
                <HeroIcon iconName='UserCircleIcon' className='h-5 w-5' />
              </div>
            ) : (
              <UserAvatar
                src={activePeer?.avatar || '/assets/avatars/default.png'}
                alt={activePeer?.nickname || 'Peer'}
                username={activePeer?.account || activePeer?.uid}
                size={36}
                className='h-[34px] w-[34px] md:h-[36px] md:w-[36px] rounded-full shrink-0 hover:opacity-90 transition'
              />
            )}

            <div className='min-w-0 flex flex-col justify-center'>
              {peerLoading && !activePeer ? (
                <div className='flex flex-col gap-1.5 py-0.5'>
                  <SkeletonBone className='h-4 w-28 rounded-md' />
                  <SkeletonBone className='hidden md:block h-3 w-36 rounded-md opacity-70' />
                </div>
              ) : (
                <>
                  <div className='min-w-0 flex items-center gap-1.5'>
                    <span className='font-bold text-[16px] md:text-[17px] leading-tight text-[#0F1419] dark:text-[#E7E9EA] truncate'>
                      {activePeer?.nickname ||
                        (isGroup ? '校园群聊' : activePeer?.isAnonymous ? '匿名同学' : '私信')}
                    </span>
                    {!isGroup && !activePeer?.isAnonymous && (
                      <VerifiedBadge
                        verified={activePeer?.verified}
                        verifiedType={activePeer?.verifiedType}
                        className='h-4 w-4 shrink-0'
                      />
                    )}
                    {isGroup && (
                      <span className='text-[13px] font-medium text-[#536471] dark:text-[#71767B] shrink-0'>
                        ({groupMembers.length || activePeer?.memberCount || 1})
                      </span>
                    )}
                  </div>
                  {typingUsers.length > 0 ? (
                    <div className='flex items-center gap-1.5 text-[12px] leading-tight text-[#1D9BF0] font-semibold truncate'>
                      <span className='inline-flex items-center gap-0.5 shrink-0'>
                        <span className='h-1.5 w-1.5 rounded-full bg-[#1D9BF0] animate-bounce [animation-delay:0ms]' />
                        <span className='h-1.5 w-1.5 rounded-full bg-[#1D9BF0] animate-bounce [animation-delay:150ms]' />
                        <span className='h-1.5 w-1.5 rounded-full bg-[#1D9BF0] animate-bounce [animation-delay:300ms]' />
                      </span>
                      <span className='truncate'>
                        {isGroup
                          ? isZh
                            ? `${typingUsers
                                .map((u) => u.nickname)
                                .slice(0, 2)
                                .join('、')} 正在输入...`
                            : `${typingUsers[0]?.nickname || 'Member'} is typing...`
                          : isZh
                          ? '对方正在输入...'
                          : 'Typing...'}
                      </span>
                    </div>
                  ) : (
                    <div className='hidden md:flex items-center gap-1.5 text-[12px] leading-tight text-[#536471] dark:text-[#71767B] truncate'>
                      {!isGroup && !activePeer?.isAnonymous && activePeer?.account && (
                        <span>@{activePeer.account} ·</span>
                      )}
                      <span className='inline-flex items-center gap-1 text-[#1D9BF0] font-medium'>
                        <HeroIcon iconName='LockClosedIcon' className='h-3 w-3' />
                        <span>{isZh ? '端到端加密' : 'E2EE'}</span>
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* 右侧图标栏：电话 · 视频 · 电脑端详情抽屉开关 · 更多菜单 */}
        <div className='flex items-center gap-1 sm:gap-1.5 shrink-0'>
          <button
            type='button'
            onClick={() =>
              toast(isZh ? '端到端加密语音通话即将推出' : 'Encrypted voice calls coming soon')
            }
            title={isZh ? '语音通话' : 'Voice Call'}
            className='p-2 rounded-full text-[#8B98A5] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#16181C] transition-colors'
          >
            <HeroIcon iconName='PhoneIcon' className='h-[20px] w-[20px]' />
          </button>

          <button
            type='button'
            onClick={() =>
              toast(isZh ? '端到端加密视频通话即将推出' : 'Encrypted video calls coming soon')
            }
            title={isZh ? '视频通话' : 'Video Call'}
            className='p-2 rounded-full text-[#8B98A5] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#16181C] transition-colors'
          >
            <HeroIcon iconName='VideoCameraIcon' className='h-[21px] w-[21px]' />
          </button>

          {/* 电脑端右侧会话详情与共享媒体侧栏开关 */}
          <button
            type='button'
            onClick={() => setDesktopInfoOpen((prev) => !prev)}
            title={isZh ? '展开/收起会话详情侧栏' : 'Toggle Conversation Details'}
            className={`hidden lg:flex p-2 rounded-full transition-colors ${
              desktopInfoOpen
                ? 'bg-[#1D9BF0]/12 text-[#1D9BF0]'
                : 'text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#16181C]'
            }`}
          >
            <HeroIcon iconName='InformationCircleIcon' className='h-[21px] w-[21px]' />
          </button>

          <div className='relative' ref={moreMenuRef}>
            <button
              type='button'
              onClick={() => setMoreMenuOpen((prev) => !prev)}
              title={isZh ? '会话详情与安全选项' : 'Conversation Info'}
              className='p-2 rounded-full text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#16181C] transition-colors'
            >
              <HeroIcon iconName='EllipsisHorizontalIcon' className='h-[22px] w-[22px] stroke-[2]' />
            </button>

            {moreMenuOpen && (
              <div className='absolute right-0 mt-1.5 w-56 rounded-2xl bg-white dark:bg-[#16181C] border border-[#EFF3F4] dark:border-[#2F3336] shadow-[0_8px_30px_rgba(15,20,25,0.16)] dark:shadow-[0_8px_30px_rgba(255,255,255,0.08)] py-1.5 z-50 overflow-hidden'>
                {peerProfileHref && (
                  <Link href={peerProfileHref}>
                    <a
                      onClick={() => setMoreMenuOpen(false)}
                      className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-3 transition-colors'
                    >
                      <HeroIcon iconName='UserIcon' className='h-4 w-4 text-[#536471] dark:text-[#71767B]' />
                      <span>{isZh ? '查看个人资料' : 'View Profile'}</span>
                    </a>
                  </Link>
                )}

                {isGroup && (
                  <>
                    <button
                      type='button'
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleOpenGroupDrawer('members');
                      }}
                      className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-3 transition-colors'
                    >
                      <HeroIcon iconName='UsersIcon' className='h-4 w-4 text-[#1D9BF0]' />
                      <span>{isZh ? '查看群成员' : 'Group Members'}</span>
                    </button>
                    <button
                      type='button'
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleOpenGroupDrawer('invite');
                      }}
                      className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-3 transition-colors'
                    >
                      <HeroIcon iconName='UserPlusIcon' className='h-4 w-4 text-[#1D9BF0]' />
                      <span>{isZh ? '邀请同学入群' : 'Invite to Group'}</span>
                    </button>
                  </>
                )}

                {displayFingerprint && (
                  <button
                    type='button'
                    onClick={() => {
                      handleCopyFingerprint();
                      setMoreMenuOpen(false);
                    }}
                    className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-3 transition-colors'
                  >
                    <HeroIcon
                      iconName={copiedFp ? 'CheckIcon' : 'ClipboardDocumentIcon'}
                      className='h-4 w-4 text-[#1D9BF0]'
                    />
                    <div className='min-w-0 flex-1'>
                      <div>{isZh ? '复制安全指纹' : 'Copy Fingerprint'}</div>
                      <div className='text-[11px] font-mono text-[#536471] dark:text-[#71767B] truncate'>
                        {displayFingerprint}
                      </div>
                    </div>
                  </button>
                )}

                <button
                  type='button'
                  onClick={() => {
                    setMoreMenuOpen(false);
                    handleOpenInspectorHeader();
                  }}
                  className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-3 transition-colors'
                >
                  <HeroIcon iconName='CommandLineIcon' className='h-4 w-4 text-[#536471] dark:text-[#71767B]' />
                  <span>{isZh ? '密文检视器' : 'Ciphertext Inspector'}</span>
                </button>

                {!isGroup && (
                  <button
                    type='button'
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onOpenKeyBackupModal();
                    }}
                    className='w-full px-4 py-2.5 text-left text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] flex items-center gap-3 transition-colors'
                  >
                    <HeroIcon iconName='KeyIcon' className='h-4 w-4 text-[#536471] dark:text-[#71767B]' />
                    <span>{isZh ? '密钥备份与恢复' : 'Key Backup'}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 缺少私钥提醒条 */}
      {!keyUnlocked && (
        <div className='bg-[#EFF3F4] dark:bg-[#16181C] border-y border-[#CFD9DE]/60 dark:border-[#2F3336] px-4 py-2.5 flex items-center justify-between text-xs text-[#0F1419] dark:text-[#E7E9EA] shrink-0'>
          <div className='flex items-center gap-2 min-w-0'>
            <HeroIcon iconName='LockClosedIcon' className='h-4 w-4 text-[#1D9BF0] shrink-0' />
            <span className='truncate'>当前设备未导入私钥，历史加密消息已锁定。</span>
          </div>
          <button
            type='button'
            onClick={onOpenKeyBackupModal}
            className='px-3 py-1 rounded-full bg-[#1D9BF0] text-white font-bold hover:bg-[#1A8CD8] shrink-0 ml-2 text-[11px] transition'
          >
            导入私钥
          </button>
        </div>
      )}

      {/* 消息滚动流：采用 mt-auto 使短会话自然贴底对齐（与推特参考图一致），长会话正常上下滚动 */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScrollMessages}
        className='flex-1 min-h-0 overflow-y-auto overscroll-contain flex flex-col'
      >
        {(messagesLoading || peerLoading) && messages.length === 0 ? (
          <ChatMessagesSkeleton />
        ) : isGroup && activePeer?.myRole === 'INVITED' ? (
          <div className='my-auto flex flex-col items-center justify-center p-8 text-center space-y-4'>
            <div className='p-4 rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#1D9BF0]'>
              <HeroIcon iconName='UserGroupIcon' className='h-8 w-8' />
            </div>
            <div className='space-y-1.5 max-w-xs'>
              <div className='text-[16px] font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
                {isZh
                  ? `收到「${activePeer?.nickname}」的群聊邀请`
                  : `Invited to join "${activePeer?.nickname}"`}
              </div>
              <p className='text-[13px] leading-relaxed text-[#536471] dark:text-[#71767B]'>
                {isZh
                  ? '同意后即可加入该加密校园群聊并查看讨论。'
                  : 'Accept below to join this encrypted campus group.'}
              </p>
            </div>
            <div className='flex items-center gap-3 pt-1'>
              <button
                type='button'
                onClick={() => void handleRespondMyGroupInvite(true)}
                className='rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-5 py-2 text-[13px] font-bold text-white transition active:scale-95'
              >
                {isZh ? '同意加入' : 'Accept'}
              </button>
              <button
                type='button'
                onClick={() => void handleRespondMyGroupInvite(false)}
                className='rounded-full border border-[#CFD9DE] dark:border-[#2F3336] px-5 py-2 text-[13px] font-bold text-[#536471] dark:text-[#71767B] hover:text-[#F4212E] transition active:scale-95'
              >
                {isZh ? '拒绝' : 'Decline'}
              </button>
            </div>
          </div>
        ) : (
          <div className='mt-auto pt-8 pb-2 flex flex-col'>
            {/* 会话顶部资料引导区（加入于 YYYY年M月D日 + 查看个人资料胶囊按钮） */}
            <div className='flex flex-col items-center text-center px-6 pb-5 select-none'>
              {isGroup ? (
                <>
                  <p className='text-[14px] text-[#536471] dark:text-[#71767B] max-w-sm'>
                    {activePeer?.groupDescription ||
                      (isZh
                        ? `${groupMembers.length || activePeer?.memberCount || 1} 位成员 · 端到端加密群聊`
                        : `${groupMembers.length || activePeer?.memberCount || 1} members · Encrypted group`)}
                  </p>
                  <div className='mt-3 flex items-center gap-2'>
                    <button
                      type='button'
                      onClick={() => handleOpenGroupDrawer('members')}
                      className='rounded-full bg-[#CFD9DE]/70 hover:bg-[#CFD9DE] dark:bg-[#2F3336] dark:hover:bg-[#3E4144] px-5 py-2 text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] transition-colors'
                    >
                      {isZh ? '查看群成员' : 'View Members'}
                    </button>
                    <button
                      type='button'
                      onClick={() => handleOpenGroupDrawer('invite')}
                      className='rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-4 py-2 text-[14px] font-medium text-white transition-colors'
                    >
                      {isZh ? '+ 邀请同学' : '+ Invite'}
                    </button>
                  </div>
                </>
              ) : activePeer?.isAnonymous ? (
                <p className='text-[14px] text-[#536471] dark:text-[#71767B]'>
                  {isZh
                    ? `匿名帖子 #${activePeer.anonPostId?.slice(-6) || ''} · 端到端加密私信`
                    : 'Anonymous Encrypted Chat'}
                </p>
              ) : (
                <>
                  <p className='text-[14px] text-[#536471] dark:text-[#71767B]'>
                    {joinedDateLabel ||
                      (activePeer?.account ? `@${activePeer.account}` : isZh ? '端到端加密私信' : 'Encrypted Chat')}
                  </p>
                  {peerProfileHref && (
                    <Link href={peerProfileHref}>
                      <a className='mt-3 inline-flex items-center justify-center rounded-full bg-[#CFD9DE]/70 hover:bg-[#CFD9DE] dark:bg-[#2F3336] dark:hover:bg-[#3E4144] px-5 py-2 text-[14px] font-medium text-[#0F1419] dark:text-[#E7E9EA] transition-colors'>
                        {isZh ? '查看个人资料' : 'View Profile'}
                      </a>
                    </Link>
                  )}
                </>
              )}
            </div>

            {/* 消息序列与居中时间分割线（如「今天 9:54 下午」） */}
            {messages.map((msg, idx) => {
              const prev = idx > 0 ? messages[idx - 1] : null;
              const next = idx < messages.length - 1 ? messages[idx + 1] : null;

              const showTimeDivider =
                !prev || msg.createdAt - prev.createdAt > 15 * 60 * 1000;
              const nextHasTimeDivider =
                !next || next.createdAt - msg.createdAt > 15 * 60 * 1000;

              const isFirstInGroup =
                showTimeDivider || !prev || prev.senderId !== msg.senderId;
              const isLastInGroup =
                nextHasTimeDivider || !next || next.senderId !== msg.senderId;

              return (
                <div key={msg.id}>
                  {showTimeDivider && (
                    <div className='my-3.5 text-center text-[13px] text-[#536471] dark:text-[#71767B] select-none'>
                      {formatMessageDividerTime(msg.createdAt, isZh)}
                    </div>
                  )}
                  <ChatMessageBubble
                    message={msg}
                    isGroup={isGroup}
                    isAnonymousChat={Boolean(activePeer?.isAnonymous)}
                    peerAvatar={activePeer?.avatar}
                    peerNickname={activePeer?.nickname}
                    peerUsername={
                      !activePeer?.isAnonymous
                        ? activePeer?.account || activePeer?.uid
                        : undefined
                    }
                    showStatusLabel={msg.id === lastMineMessageId}
                    isFirstInGroup={isFirstInGroup}
                    isLastInGroup={isLastInGroup}
                    onOpenInspector={handleOpenInspectorForMessage}
                    onOpenKeyBackupModal={onOpenKeyBackupModal}
                    onOpenMediaGallery={handleOpenMediaByUrl}
                    onRetryMessage={onRetryMessage}
                    isSending={isSending}
                  />
                </div>
              );
            })}

            {/* 对方正在输入实时跳动气泡 */}
            {typingUsers.length > 0 && (
              <div className='px-3 sm:px-4 mt-2 mb-1 flex items-end gap-2 select-none'>
                <div className='inline-flex items-center gap-2.5 rounded-[20px] rounded-bl-[5px] bg-[#EFF3F4] dark:bg-[#2F3336] px-4 py-2.5 shadow-2xs'>
                  <span className='inline-flex items-center gap-1'>
                    <span className='h-2 w-2 rounded-full bg-[#536471] dark:bg-[#8B98A5] animate-bounce [animation-delay:0ms]' />
                    <span className='h-2 w-2 rounded-full bg-[#536471] dark:bg-[#8B98A5] animate-bounce [animation-delay:150ms]' />
                    <span className='h-2 w-2 rounded-full bg-[#536471] dark:bg-[#8B98A5] animate-bounce [animation-delay:300ms]' />
                  </span>
                  <span className='text-[12px] font-medium text-[#536471] dark:text-[#8B98A5]'>
                    {isGroup
                      ? isZh
                        ? `${typingUsers
                            .map((u) => u.nickname)
                            .slice(0, 2)
                            .join('、')} 正在输入`
                        : `${typingUsers[0]?.nickname || 'Member'} typing`
                      : isZh
                      ? '对方正在输入'
                      : 'Typing'}
                  </span>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {/* 向上翻阅历史消息时的悬浮「回到底部」胶囊 */}
      {showScrollBottomBtn && (
        <button
          type='button'
          onClick={() => scrollToBottom('smooth')}
          className='absolute bottom-[74px] right-5 z-20 inline-flex items-center gap-1 rounded-full bg-white/95 dark:bg-[#16181C]/95 border border-[#CFD9DE] dark:border-[#2F3336] px-3.5 py-1.5 text-xs font-bold text-[#1D9BF0] shadow-lg backdrop-blur-md hover:bg-[#EFF3F4] dark:hover:bg-[#202327] transition active:scale-95'
        >
          <HeroIcon iconName='ArrowDownIcon' className='h-3.5 w-3.5 stroke-[2.5]' />
          <span>{isZh ? '回到底部' : 'Latest'}</span>
        </button>
      )}

      {/* 底部输入栏：手机端与电脑端统一采用左侧圆形「+」展开菜单 + 右侧纯净「私信」胶囊输入框（对标 p2） */}
      <div className='relative px-3 pt-2 pb-[max(0.7rem,env(safe-area-inset-bottom))] sm:px-4 md:px-5 sm:py-2.5 bg-white dark:bg-black shrink-0'>
        {/* 隐藏文件选择器 */}
        <input
          ref={mediaInputRef}
          type='file'
          accept='image/*,video/mp4,video/quicktime,video/webm,video/*'
          onChange={handleMediaInputChange}
          className='hidden'
        />
        <input
          ref={cameraInputRef}
          type='file'
          accept='image/*,video/*'
          capture='environment'
          onChange={handleMediaInputChange}
          className='hidden'
        />
        <input
          ref={fileInputRef}
          type='file'
          accept='image/*,video/mp4,video/quicktime,video/webm,video/*'
          onChange={handleMediaInputChange}
          className='hidden'
        />
        <input
          ref={gifInputRef}
          type='file'
          accept='image/gif,image/webp'
          onChange={handleMediaInputChange}
          className='hidden'
        />

        {/* 待发送媒体预览卡片 */}
        {mediaPreviewUrl && selectedMediaFile && (
          <div className='mb-2.5 flex items-center justify-between gap-3 rounded-2xl border border-[#CFD9DE] dark:border-[#2F3336] bg-[#F7F9F9] dark:bg-[#16181C] p-2'>
            <div className='flex items-center gap-3 min-w-0'>
              {mediaIsVideo ? (
                <video
                  src={mediaPreviewUrl}
                  className='h-14 w-14 rounded-xl bg-black object-cover shrink-0'
                  muted
                  playsInline
                />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={mediaPreviewUrl}
                  alt='Selected attachment'
                  className='h-14 w-14 rounded-xl object-cover shrink-0'
                />
              )}
              <div className='min-w-0'>
                <div className='truncate text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
                  {selectedMediaFile.name}
                </div>
                <div className='text-[11px] text-[#1D9BF0] font-medium'>
                  {(selectedMediaFile.size / 1024 / 1024).toFixed(2)} MB
                </div>
              </div>
            </div>
            <button
              type='button'
              onClick={clearSelectedMedia}
              className='rounded-full p-1.5 text-[#536471] dark:text-[#71767B] hover:bg-[#EFF3F4] dark:hover:bg-[#2F3336] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] transition shrink-0'
              title={isZh ? '移除附件' : 'Remove'}
            >
              <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
            </button>
          </div>
        )}

        <div className='flex items-end gap-2.5' ref={plusMenuRef}>
          {/* 悬浮附件菜单（对齐参考图 3：照片 · 相机 · 文件 · GIF） */}
          {plusMenuOpen && (
            <div className='absolute bottom-[58px] left-3 sm:left-4 z-40 w-[160px] rounded-[26px] bg-white dark:bg-[#16181C] border border-[#EFF3F4] dark:border-[#2F3336] shadow-[0_8px_28px_rgba(15,20,25,0.14)] dark:shadow-[0_8px_28px_rgba(255,255,255,0.08)] p-2.5 space-y-1.5 select-none'>
              <button
                type='button'
                onClick={() => mediaInputRef.current?.click()}
                className='w-full flex items-center gap-3 p-1.5 rounded-full hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] transition-colors text-left'
              >
                <span className='h-10 w-10 rounded-full bg-[#EFF3F4] dark:bg-[#2F3336] flex items-center justify-center text-[#0F1419] dark:text-[#E7E9EA] shrink-0'>
                  <HeroIcon iconName='PhotoIcon' className='h-5 w-5' />
                </span>
                <span className='text-[16px] font-medium text-[#0F1419] dark:text-[#E7E9EA]'>
                  {isZh ? '照片' : 'Photos'}
                </span>
              </button>

              <button
                type='button'
                onClick={() => cameraInputRef.current?.click()}
                className='w-full flex items-center gap-3 p-1.5 rounded-full hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] transition-colors text-left'
              >
                <span className='h-10 w-10 rounded-full bg-[#EFF3F4] dark:bg-[#2F3336] flex items-center justify-center text-[#0F1419] dark:text-[#E7E9EA] shrink-0'>
                  <HeroIcon iconName='CameraIcon' className='h-5 w-5' />
                </span>
                <span className='text-[16px] font-medium text-[#0F1419] dark:text-[#E7E9EA]'>
                  {isZh ? '相机' : 'Camera'}
                </span>
              </button>

              <button
                type='button'
                onClick={() => fileInputRef.current?.click()}
                className='w-full flex items-center gap-3 p-1.5 rounded-full hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] transition-colors text-left'
              >
                <span className='h-10 w-10 rounded-full bg-[#EFF3F4] dark:bg-[#2F3336] flex items-center justify-center text-[#0F1419] dark:text-[#E7E9EA] shrink-0'>
                  <HeroIcon iconName='DocumentIcon' className='h-5 w-5' />
                </span>
                <span className='text-[16px] font-medium text-[#0F1419] dark:text-[#E7E9EA]'>
                  {isZh ? '文件' : 'Files'}
                </span>
              </button>

              <button
                type='button'
                onClick={() => gifInputRef.current?.click()}
                className='w-full flex items-center gap-3 p-1.5 rounded-full hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] transition-colors text-left'
              >
                <span className='h-10 w-10 rounded-full bg-[#EFF3F4] dark:bg-[#2F3336] flex items-center justify-center text-[#0F1419] dark:text-[#E7E9EA] shrink-0'>
                  <span className='inline-flex items-center justify-center rounded-[5px] border-[1.6px] border-current px-1 py-0.2 text-[9px] font-extrabold leading-tight tracking-tight'>
                    GIF
                  </span>
                </span>
                <span className='text-[16px] font-medium text-[#0F1419] dark:text-[#E7E9EA]'>
                  GIF
                </span>
              </button>
              <button
                type='button'
                onClick={() => {
                  setPlusMenuOpen(false);
                  setEmojiMenuOpen(true);
                }}
                className='w-full flex items-center gap-3 p-1.5 rounded-full hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] transition-colors text-left'
              >
                <span className='h-10 w-10 rounded-full bg-[#EFF3F4] dark:bg-[#2F3336] flex items-center justify-center text-[#0F1419] dark:text-[#E7E9EA] shrink-0'>
                  <HeroIcon iconName='FaceSmileIcon' className='h-5 w-5' />
                </span>
                <span className='text-[16px] font-medium text-[#0F1419] dark:text-[#E7E9EA]'>
                  {isZh ? '表情包' : 'Stickers'}
                </span>
              </button>
            </div>
          )}

          {/* 专属表情包面板（169 张高清表情包一键加密发送） */}
          {emojiMenuOpen && (
            <div
              ref={emojiMenuRef}
              className='absolute bottom-[58px] left-3 right-3 sm:left-auto sm:right-4 sm:w-[340px] z-40 rounded-3xl bg-white dark:bg-[#16181C] border border-[#EFF3F4] dark:border-[#2F3336] shadow-[0_10px_32px_rgba(15,20,25,0.18)] dark:shadow-[0_10px_32px_rgba(255,255,255,0.08)] p-3 select-none'
            >
              <div className='flex items-center justify-between gap-2 mb-2'>
                <input
                  type='text'
                  value={stickerSearch}
                  onChange={(e) => setStickerSearch(e.target.value)}
                  placeholder={isZh ? '搜索表情包（如 咬你 / 生气 / 看你 / 抱抱）...' : 'Search stickers...'}
                  className='flex-1 rounded-full bg-[#EFF3F4] dark:bg-[#202327] px-3 py-1.5 text-xs text-[#0F1419] dark:text-[#E7E9EA] focus:outline-none'
                />
                <button
                  type='button'
                  onClick={() => setEmojiMenuOpen(false)}
                  className='p-1 rounded-full text-[#536471] hover:bg-[#EFF3F4] dark:hover:bg-[#202327]'
                >
                  <HeroIcon iconName='XMarkIcon' className='h-4 w-4' />
                </button>
              </div>
              <div className='flex items-center gap-1 overflow-x-auto pb-2 mb-2 border-b border-[#EFF3F4] dark:border-[#2F3336]'>
                {QUICK_EMOJIS.map((em) => (
                  <button
                    key={em}
                    type='button'
                    onClick={() => {
                      setInputText((prev) => prev + em);
                      textareaRef.current?.focus();
                    }}
                    className='px-1.5 py-0.5 rounded-lg hover:bg-[#EFF3F4] dark:hover:bg-[#202327] text-base shrink-0'
                  >
                    {em}
                  </button>
                ))}
              </div>
              <div className='grid grid-cols-4 gap-2 max-h-[220px] overflow-y-auto pr-0.5'>
                {stickerCatalog
                  .filter((s) =>
                    !stickerSearch.trim()
                      ? true
                      : s.name.toLowerCase().includes(stickerSearch.trim().toLowerCase())
                  )
                  .map((st) => (
                    <button
                      key={st.url}
                      type='button'
                      onClick={() => void handleSendStickerItem(st)}
                      title={st.name.replace(/_\d+$/, '')}
                      className='flex flex-col items-center justify-center rounded-2xl p-1.5 hover:bg-[#EFF3F4]/80 dark:hover:bg-[#202327] transition group'
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={st.url}
                        alt={st.name}
                        width={60}
                        height={60}
                        loading='lazy'
                        decoding='async'
                        {...({ fetchpriority: 'low' } as any)}
                        className='h-14 w-14 object-contain group-hover:scale-105 transition-transform'
                      />
                      <span className='mt-0.5 max-w-full truncate text-[10px] text-[#536471] dark:text-[#71767B]'>
                        {st.name.replace(/_\d+$/, '')}
                      </span>
                    </button>
                  ))}
              </div>
            </div>
          )}

          {/* 左侧独立圆形「+」按钮（手机端与电脑端统一样式，点击旋转为 × 并弹出照片/相机/文件/GIF） */}
          <button
            type='button'
            disabled={!keyUnlocked || isSending || uploadingMedia}
            onClick={() => setPlusMenuOpen((prev) => !prev)}
            aria-label={isZh ? '添加附件' : 'Add attachment'}
            className='h-[42px] w-[42px] rounded-full border border-[#CFD9DE] dark:border-[#2F3336] bg-white dark:bg-black flex items-center justify-center text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#16181C] disabled:opacity-40 active:scale-95 transition-all shrink-0'
          >
            <HeroIcon
              iconName='PlusIcon'
              className={`h-5 w-5 stroke-[2] transition-transform duration-200 ${
                plusMenuOpen ? 'rotate-45' : ''
              }`}
            />
          </button>

          {/* 右侧圆角胶囊输入框（text-[16px] 彻底杜绝移动端软键盘触发页面放大与上跳） */}
          <div className='flex-1 min-h-[42px] rounded-[22px] border border-[#CFD9DE] dark:border-[#2F3336] focus-within:border-[#1D9BF0] dark:focus-within:border-[#1D9BF0] bg-white dark:bg-black pl-4 pr-2 py-1.5 flex items-end gap-2 transition-colors'>
            <textarea
              ref={textareaRef}
              rows={1}
              value={inputText}
              onChange={handleTextareaChange}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onBlur={() => onTypingChange?.(false)}
              disabled={!keyUnlocked}
              placeholder={isZh ? '私信' : 'Message'}
              className='flex-1 bg-transparent text-[16px] md:text-[15px] text-[#0F1419] dark:text-[#E7E9EA] placeholder:text-[#536471] dark:placeholder:text-[#71767B] focus:outline-none resize-none max-h-36 py-1 leading-[1.35]'
            />

            <button
              type='button'
              disabled={!keyUnlocked || isSending || uploadingMedia}
              onClick={() => {
                setPlusMenuOpen(false);
                setEmojiMenuOpen((prev) => !prev);
              }}
              aria-label={isZh ? '发送表情包' : 'Stickers'}
              title={isZh ? '表情包' : 'Stickers'}
              className={`h-[30px] w-[30px] rounded-full flex items-center justify-center transition-colors shrink-0 ${
                emojiMenuOpen
                  ? 'text-[#1D9BF0] bg-[#1D9BF0]/10'
                  : 'text-[#536471] dark:text-[#71767B] hover:text-[#1D9BF0] hover:bg-[#EFF3F4] dark:hover:bg-[#16181C]'
              }`}
            >
              <HeroIcon iconName='FaceSmileIcon' className='h-5 w-5 stroke-[1.8]' />
            </button>

            {canSend || isSending || uploadingMedia ? (
              <button
                type='button'
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleSend}
                disabled={!canSend}
                aria-label={isZh ? '发送私信' : 'Send message'}
                className='h-[30px] w-[30px] rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] text-white flex items-center justify-center transition-all active:scale-95 disabled:opacity-50 shrink-0'
              >
                <HeroIcon
                  iconName={isSending || uploadingMedia ? 'ArrowPathIcon' : 'ArrowUpIcon'}
                  className={`h-4 w-4 stroke-[2.5] ${
                    isSending || uploadingMedia ? 'animate-spin' : ''
                  }`}
                />
              </button>
            ) : (
              <button
                type='button'
                disabled={!keyUnlocked}
                onClick={handleVoiceInput}
                aria-label={isZh ? '语音输入' : 'Voice input'}
                className={`h-[30px] w-[30px] rounded-full flex items-center justify-center transition-colors shrink-0 ${
                  isListeningVoice
                    ? 'bg-[#1D9BF0] text-white animate-pulse'
                    : 'text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4] dark:hover:bg-[#16181C]'
                }`}
              >
                <HeroIcon iconName='MicrophoneIcon' className='h-5 w-5 stroke-[1.8]' />
              </button>
            )}
          </div>
        </div>
      </div>
      </div>

      {/* 电脑端右侧可展开会话详情与聊天相册侧栏 */}
      {desktopInfoOpen && (
        <ChatInfoPanel
          activePeer={activePeer}
          isGroup={isGroup}
          memberCount={groupMembers.length || activePeer?.memberCount || 1}
          joinedDateLabel={joinedDateLabel}
          peerProfileHref={peerProfileHref}
          displayFingerprint={displayFingerprint}
          copiedFp={copiedFp}
          sharedMedia={sharedMediaItems}
          isZh={isZh}
          onClose={() => setDesktopInfoOpen(false)}
          onCopyFingerprint={handleCopyFingerprint}
          onOpenInspector={handleOpenInspectorHeader}
          onOpenKeyBackupModal={onOpenKeyBackupModal}
          onOpenGroupDrawer={handleOpenGroupDrawer}
          onOpenMediaAtIndex={(idx) => setGalleryIndex(idx)}
        />
      )}

      {/* 群组详情与成员管理弹窗（推特黑白蓝风格） */}
      {isGroup && (
        <Modal
          open={isGroupInfoOpen}
          closeModal={() => setIsGroupInfoOpen(false)}
          modalClassName='max-w-md w-[94vw] sm:w-full max-h-[86dvh] flex flex-col bg-white dark:bg-black rounded-3xl p-4 sm:p-6 shadow-2xl border border-[#EFF3F4] dark:border-[#2F3336] overflow-hidden'
        >
          <div className='flex items-start justify-between gap-3 pb-3.5 border-b border-[#EFF3F4] dark:border-[#2F3336] shrink-0'>
            <div className='flex items-center gap-3 min-w-0'>
              <div className='h-12 w-12 rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#1D9BF0] flex items-center justify-center shrink-0 border border-[#CFD9DE]/50 dark:border-[#2F3336]'>
                <HeroIcon iconName='UserGroupIcon' className='h-6 w-6' />
              </div>
              <div className='min-w-0'>
                <div className='flex items-center gap-1.5'>
                  <h3 className='text-base font-extrabold text-[#0F1419] dark:text-[#E7E9EA] truncate'>
                    {activePeer?.nickname}
                  </h3>
                  <span className='px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#1D9BF0]/12 text-[#1D9BF0] shrink-0'>
                    {groupMembers.filter((m) => m.role !== 'INVITED').length || 1} 人
                  </span>
                </div>
                <p className='text-xs text-[#536471] dark:text-[#71767B] truncate mt-0.5'>
                  {activePeer?.groupDescription || (isZh ? '端到端加密校园群聊' : 'Encrypted Campus Group')}
                </p>
              </div>
            </div>
            <button
              type='button'
              onClick={() => setIsGroupInfoOpen(false)}
              className='p-1.5 rounded-full text-[#536471] dark:text-[#71767B] hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] transition shrink-0'
            >
              <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
            </button>
          </div>

          <div className='grid grid-cols-2 gap-1.5 bg-[#EFF3F4] dark:bg-[#16181C] p-1 rounded-full my-3 shrink-0'>
            <button
              type='button'
              onClick={() => setGroupDrawerTab('members')}
              className={`py-1.5 rounded-full text-xs font-bold transition-all ${
                groupDrawerTab === 'members'
                  ? 'bg-white dark:bg-black text-[#0F1419] dark:text-[#E7E9EA] shadow-xs'
                  : 'text-[#536471] dark:text-[#71767B]'
              }`}
            >
              {isZh ? `群成员 (${groupMembers.length})` : `Members (${groupMembers.length})`}
            </button>
            <button
              type='button'
              onClick={() => setGroupDrawerTab('invite')}
              className={`py-1.5 rounded-full text-xs font-bold transition-all ${
                groupDrawerTab === 'invite'
                  ? 'bg-white dark:bg-black text-[#1D9BF0] shadow-xs'
                  : 'text-[#536471] dark:text-[#71767B]'
              }`}
            >
              {isZh ? '+ 邀请同学入群' : '+ Invite Classmates'}
            </button>
          </div>

          {groupDrawerTab === 'members' ? (
            <div className='flex-1 min-h-0 overflow-y-auto divide-y divide-[#EFF3F4] dark:divide-[#2F3336] border border-[#EFF3F4] dark:border-[#2F3336] rounded-2xl'>
              {groupMembers.map((m) => (
                <div key={m.uid} className='flex items-center justify-between px-3.5 py-2.5'>
                  <div className='flex items-center gap-3 min-w-0'>
                    <UserAvatar
                      src={m.avatar || '/assets/avatars/default.png'}
                      alt={m.nickname}
                      username={m.account || m.uid}
                      size={36}
                      className='h-9 w-9 rounded-full shrink-0 hover:opacity-90 transition'
                    />
                    <div className='min-w-0'>
                      <div className='flex items-center gap-1.5'>
                        <span className='text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA] truncate'>
                          {m.nickname}
                        </span>
                        {m.role === 'OWNER' ? (
                          <span className='px-1.5 py-0.2 rounded-full text-[10px] bg-[#0F1419] text-white dark:bg-[#E7E9EA] dark:text-[#0F1419] font-bold shrink-0'>
                            群主
                          </span>
                        ) : m.role === 'INVITED' ? (
                          <span className='px-1.5 py-0.2 rounded-full text-[10px] bg-[#1D9BF0]/12 text-[#1D9BF0] font-bold shrink-0'>
                            待同意
                          </span>
                        ) : (
                          <span className='px-1.5 py-0.2 rounded-full text-[10px] bg-[#EFF3F4] dark:bg-[#202327] text-[#536471] dark:text-[#71767B] font-medium shrink-0'>
                            成员
                          </span>
                        )}
                      </div>
                      <div className='text-[11px] text-[#536471] dark:text-[#71767B] truncate'>
                        @{m.account} · UID: {m.uid}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className='flex-1 min-h-0 flex flex-col space-y-2.5'>
              <div className='relative flex items-center shrink-0'>
                <HeroIcon
                  iconName='MagnifyingGlassIcon'
                  className='h-4 w-4 absolute left-3.5 text-[#536471] pointer-events-none'
                />
                <input
                  type='text'
                  value={inviteSearch}
                  onChange={(e) => setInviteSearch(e.target.value)}
                  placeholder={isZh ? '搜索同学昵称、账号或 8 位 UID...' : 'Search classmate name or UID...'}
                  className='w-full rounded-full border border-[#CFD9DE] dark:border-[#2F3336] bg-[#EFF3F4] dark:bg-[#202327] pl-9 pr-3 py-2 text-xs text-[#0F1419] dark:text-[#E7E9EA] focus:outline-none focus:bg-white dark:focus:bg-black focus:border-[#1D9BF0]'
                />
              </div>

              <div className='flex-1 min-h-0 overflow-y-auto divide-y divide-[#EFF3F4] dark:divide-[#2F3336] border border-[#EFF3F4] dark:border-[#2F3336] rounded-2xl'>
                {!inviteSearch.trim() ? (
                  <div className='p-6 text-center text-xs text-[#536471] dark:text-[#71767B] space-y-1.5'>
                    <HeroIcon iconName='MagnifyingGlassIcon' className='h-6 w-6 mx-auto opacity-40' />
                    <p>{isZh ? '请输入同学昵称、账号或 8 位 UID 搜索邀请' : 'Enter name, account or UID to search'}</p>
                  </div>
                ) : invitableUsers.length === 0 ? (
                  <div className='p-6 text-center text-xs text-[#536471] dark:text-[#71767B] space-y-2'>
                    <p>{isZh ? '未找到匹配同学，或该同学已在群内' : 'No matching users to invite'}</p>
                    {inviteSearch.trim() && (
                      <Button
                        type='button'
                        disabled={invitingUid !== null}
                        onClick={() => handleInviteUserByUid(inviteSearch.trim())}
                        className='px-4 py-1.5 rounded-full bg-[#1D9BF0] text-white text-xs font-bold'
                      >
                        {isZh ? `直接邀请 "${inviteSearch.trim()}"` : `Invite "${inviteSearch.trim()}"`}
                      </Button>
                    )}
                  </div>
                ) : (
                  invitableUsers.map((u) => (
                    <div key={u.uid} className='flex items-center justify-between px-3.5 py-2.5'>
                      <div className='flex items-center gap-2.5 min-w-0'>
                        <UserAvatar
                          src={u.avatar || '/assets/avatars/default.png'}
                          alt={u.nickname}
                          username={u.account || u.uid}
                          size={34}
                          className='h-8 w-8 rounded-full shrink-0'
                        />
                        <div className='min-w-0'>
                          <div className='text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA] truncate'>
                            {u.nickname}
                          </div>
                          <div className='text-[11px] text-[#536471] dark:text-[#71767B] truncate'>
                            @{u.account} · UID: {u.uid}
                          </div>
                        </div>
                      </div>
                      <Button
                        type='button'
                        disabled={invitingUid === u.uid}
                        onClick={() => handleInviteUserByUid(u.uid)}
                        className='shrink-0 px-3.5 py-1 rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] text-white text-xs font-bold disabled:opacity-50'
                      >
                        {invitingUid === u.uid ? '...' : isZh ? '+ 邀请' : '+ Invite'}
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          <div className='flex items-center justify-between pt-3 mt-3 border-t border-[#EFF3F4] dark:border-[#2F3336] shrink-0'>
            <button
              type='button'
              onClick={() => handleLeaveOrDisbandGroup(false)}
              className='px-4 py-2 rounded-full text-xs font-bold text-[#F4212E] bg-[#F4212E]/10 hover:bg-[#F4212E]/20 transition'
            >
              {isZh ? '退出该群聊' : 'Leave Group'}
            </button>
            {currentUid && activePeer?.groupOwnerId === currentUid && (
              <button
                type='button'
                onClick={() => handleLeaveOrDisbandGroup(true)}
                className='px-4 py-2 rounded-full text-xs font-bold bg-[#F4212E] text-white hover:opacity-90 transition'
              >
                {isZh ? '解散群组' : 'Disband Group'}
              </button>
            )}
          </div>
        </Modal>
      )}

      {/* 密文检视器模态框 */}
      <CiphertextInspectorModal
        open={isInspectorOpen}
        closeModal={() => setIsInspectorOpen(false)}
        message={inspectingMsg}
        senderFingerprint={inspectingMsg?.senderPublicKey ? displayFingerprint : null}
        recipientFingerprint={inspectingMsg?.recipientPublicKey ? displayFingerprint : null}
      />
    </div>
  );
}
