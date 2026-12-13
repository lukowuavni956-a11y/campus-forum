// src/components/chat/new-conversation-modal.tsx
import { useState, useEffect } from 'react';
import { Modal } from '@components/modal/modal';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';
import { UserAvatar } from '@components/user/user-avatar';
import { useI18n } from '@lib/i18n';

interface NewConversationModalProps {
  open: boolean;
  closeModal: () => void;
  onSelectUser: (user: {
    uid: string;
    account: string;
    nickname: string;
    avatarUrl: string;
    publicKey: string;
    publicKeyFingerprint: string;
  }) => void;
}

export function NewConversationModal({
  open,
  closeModal,
  onSelectUser
}: NewConversationModalProps): JSX.Element {
  const { t } = useI18n();
  const [keyword, setKeyword] = useState<string>('');
  const [searching, setSearching] = useState<boolean>(false);
  const [resultUser, setResultUser] = useState<any | null>(null);
  const [campusUsers, setCampusUsers] = useState<any[]>([]);
  const [loadingList, setLoadingList] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLoadingList(true);
    fetch('/api/messages/groups', { credentials: 'include' })
      .then((r) => r.json())
      .then((d) => {
        if (d.success && Array.isArray(d.campusUsers)) {
          setCampusUsers(d.campusUsers);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingList(false));
  }, [open]);

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = keyword.trim();
    if (!q) return;

    setSearching(true);
    setErrorMsg(null);
    setResultUser(null);

    try {
      const res = await fetch(`/api/users/${encodeURIComponent(q)}/public-key`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrorMsg(data.error || '未找到该用户，请确认 UID 或账号是否正确');
        return;
      }

      setResultUser({
        uid: data.uid,
        account: data.account,
        nickname: data.nickname || data.account,
        avatarUrl: data.avatarUrl || '/assets/avatars/default.png',
        publicKey: data.publicKey,
        publicKeyFingerprint: data.publicKeyFingerprint
      });
    } catch (err: any) {
      setErrorMsg('网络搜索失败，请稍后重试');
    } finally {
      setSearching(false);
    }
  };

  const handleQuickPick = async (u: any) => {
    setSearching(true);
    setErrorMsg(null);
    const avatarSrc = u.avatar || u.avatarUrl || '/assets/avatars/default.png';
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(u.uid)}/public-key`);
      const data = await res.json();
      onSelectUser({
        uid: u.uid,
        account: u.account,
        nickname: u.nickname || u.account,
        avatarUrl: avatarSrc,
        publicKey: data?.publicKey || '',
        publicKeyFingerprint: data?.publicKeyFingerprint || ''
      });
      closeModal();
    } catch {
      onSelectUser({
        uid: u.uid,
        account: u.account,
        nickname: u.nickname || u.account,
        avatarUrl: avatarSrc,
        publicKey: '',
        publicKeyFingerprint: ''
      });
      closeModal();
    } finally {
      setSearching(false);
    }
  };

  const handleConfirm = () => {
    if (resultUser) {
      onSelectUser(resultUser);
      closeModal();
    }
  };

  const filteredUsers = keyword.trim()
    ? campusUsers.filter(
        (u) =>
          (u.nickname || '').toLowerCase().includes(keyword.trim().toLowerCase()) ||
          (u.account || '').toLowerCase().includes(keyword.trim().toLowerCase()) ||
          (u.uid || '').includes(keyword.trim()) ||
          (u.className || '').toLowerCase().includes(keyword.trim().toLowerCase())
      )
    : [];

  return (
    <Modal
      open={open}
      closeModal={closeModal}
      modalClassName='max-w-md w-[94vw] max-h-[85dvh] flex flex-col bg-white dark:bg-black rounded-3xl p-5 sm:p-6 shadow-2xl border border-[#EFF3F4] dark:border-[#2F3336] overflow-hidden'
    >
      <div className='flex items-center justify-between border-b border-[#EFF3F4] dark:border-[#2F3336] pb-3.5 mb-4 shrink-0'>
        <div className='flex items-center gap-2.5'>
          <button
            onClick={closeModal}
            className='text-[#0F1419] dark:text-[#E7E9EA] p-1.5 -ml-1.5 rounded-full hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] transition'
          >
            <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
          </button>
          <div>
            <h2 className='text-base sm:text-lg font-extrabold text-[#0F1419] dark:text-[#E7E9EA] leading-tight'>
              {t('messages.modal_title_new') || '新私信'}
            </h2>
          </div>
        </div>
      </div>

      <form onSubmit={handleSearch} className='space-y-3 shrink-0'>
        <div className='relative flex items-center'>
          <HeroIcon
            iconName='MagnifyingGlassIcon'
            className='h-4 w-4 text-[#1D9BF0] absolute left-3.5 pointer-events-none'
          />
          <input
            type='text'
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              setErrorMsg(null);
            }}
            placeholder='搜索昵称、账号或 8 位数字 UID...'
            className='w-full rounded-full border border-[#CFD9DE] dark:border-[#2F3336] bg-[#EFF3F4] dark:bg-[#202327] py-2.5 pl-9 pr-20 text-sm text-[#0F1419] dark:text-[#E7E9EA] focus:outline-none focus:bg-white dark:focus:bg-black focus:border-[#1D9BF0] transition'
          />
          {keyword.trim() && (
            <Button
              type='submit'
              className='absolute right-1.5 bg-[#1D9BF0] hover:bg-[#1A8CD8] text-white px-3.5 py-1.5 rounded-full text-xs font-bold'
              disabled={searching}
            >
              {searching ? '查找中' : '查找'}
            </Button>
          )}
        </div>

        {errorMsg && (
          <div className='p-2.5 rounded-xl bg-[#F4212E]/10 text-[#F4212E] text-xs border border-[#F4212E]/20'>
            {errorMsg}
          </div>
        )}

        {resultUser && (
          <div
            onClick={handleConfirm}
            className='p-3.5 rounded-2xl border border-[#1D9BF0]/40 bg-[#1D9BF0]/5 hover:bg-[#1D9BF0]/10 transition-colors cursor-pointer space-y-2'
          >
            <div className='flex items-center gap-3'>
              <UserAvatar
                src={resultUser.avatarUrl}
                alt={resultUser.nickname}
                username={resultUser.account || resultUser.uid}
                className='h-11 w-11 rounded-full'
              />
              <div className='flex-1 min-w-0'>
                <div className='font-bold text-sm text-[#0F1419] dark:text-[#E7E9EA] flex items-center gap-1.5'>
                  {resultUser.nickname}
                </div>
                <div className='text-xs text-[#536471] dark:text-[#71767B] truncate'>
                  @{resultUser.account} · UID: {resultUser.uid}
                </div>
              </div>
              <span className='rounded-full bg-[#1D9BF0] px-3.5 py-1 text-xs font-bold text-white'>
                发私信
              </span>
            </div>
          </div>
        )}
      </form>

      {/* 校园通讯录搜索结果区 */}
      <div className='mt-3 flex-1 min-h-0 flex flex-col overflow-hidden'>
        <div className='text-[11px] font-bold text-[#536471] dark:text-[#71767B] mb-2 px-1 flex items-center justify-between'>
          <span>
            {keyword.trim() ? `搜索结果 (${filteredUsers.length})` : '联系人搜索'}
          </span>
          <span className='text-[10px] text-[#1D9BF0] flex items-center gap-0.5'>
            <HeroIcon iconName='LockClosedIcon' className='h-3 w-3' />
            端到端加密
          </span>
        </div>

        <div className='flex-1 overflow-y-auto divide-y divide-light-border/40 dark:divide-dark-border/40 rounded-2xl border border-light-border dark:border-dark-border bg-main-sidebar-background/30'>
          {!keyword.trim() ? (
            <div className='p-8 text-center text-xs text-light-secondary dark:text-dark-secondary space-y-2'>
              <HeroIcon iconName='MagnifyingGlassIcon' className='h-6 w-6 mx-auto opacity-40' />
              <p>请输入同学昵称、账号或 8 位 UID 搜索联系人</p>
            </div>
          ) : loadingList ? (
            <div className='p-6 text-center text-xs text-light-secondary dark:text-dark-secondary'>
              正在检索校园通讯录...
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className='p-6 text-center text-xs text-light-secondary dark:text-dark-secondary'>
              没有匹配的同学，可点击右上角“精确查找”按 UID 搜索
            </div>
          ) : (
            filteredUsers.map((u) => (
              <button
                key={u.uid}
                type='button'
                onClick={() => handleQuickPick(u)}
                disabled={searching}
                className='w-full flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-light-primary/5 dark:hover:bg-dark-primary/5 active:bg-light-primary/10 transition text-left'
              >
                <div className='flex items-center gap-3 min-w-0'>
                  <UserAvatar
                    src={u.avatar || u.avatarUrl || '/assets/avatars/default.png'}
                    alt={u.nickname}
                    username={u.account}
                    size={38}
                  />
                  <div className='min-w-0'>
                    <div className='text-sm font-bold text-light-primary dark:text-dark-primary truncate flex items-center gap-1'>
                      <span className='truncate'>{u.nickname || u.account}</span>
                      {u.grade && (
                        <span className='shrink-0 rounded-md bg-light-primary/5 dark:bg-dark-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-light-secondary dark:text-dark-secondary'>
                          {u.grade}
                        </span>
                      )}
                    </div>
                    <div className='text-[11px] text-light-secondary dark:text-dark-secondary truncate'>
                      @{u.account} · UID {u.uid}
                    </div>
                  </div>
                </div>
                <span className='shrink-0 rounded-full bg-main-accent/10 text-main-accent px-2.5 py-1 text-xs font-bold'>
                  私聊
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
}
