// src/components/chat/group-modal.tsx
import { useState, useEffect, useCallback } from 'react';
import { toast } from 'react-hot-toast';
import { Modal } from '@components/modal/modal';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';
import { UserAvatar } from '@components/user/user-avatar';
import { useI18n } from '@lib/i18n';
import type { ConversationItem } from '@lib/types/chat';

interface CampusUserOption {
  uid: string;
  account: string;
  nickname: string;
  avatar: string;
  grade: string;
  className: string;
}

interface CampusGroupSummary {
  id: string;
  groupName: string;
  groupDescription: string;
  groupOwnerId: string | null;
  memberCount: number;
  isMember: boolean;
  isInvited?: boolean;
  createdAt: number;
}

interface GroupModalProps {
  open: boolean;
  closeModal: () => void;
  onGroupReady: (conv: ConversationItem) => void;
}

export function GroupModal({
  open,
  closeModal,
  onGroupReady
}: GroupModalProps): JSX.Element {
  const { isZh } = useI18n();
  const [activeTab, setActiveTab] = useState<'create' | 'discover'>('discover');
  const [groupName, setGroupName] = useState<string>('');
  const [groupDescription, setGroupDescription] = useState<string>('');
  const [selectedUids, setSelectedUids] = useState<string[]>([]);
  const [userSearch, setUserSearch] = useState<string>('');

  const [campusUsers, setCampusUsers] = useState<CampusUserOption[]>([]);
  const [campusGroups, setCampusGroups] = useState<CampusGroupSummary[]>([]);
  const [loadingData, setLoadingData] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const loadGroupsAndUsers = useCallback(async () => {
    setLoadingData(true);
    try {
      const res = await fetch('/api/messages/groups', { credentials: 'include' });
      const data = await res.json();
      if (res.ok && data.success) {
        const groupsList: CampusGroupSummary[] = data.groups || [];
        setCampusUsers(data.campusUsers || []);
        setCampusGroups(groupsList);
        if (groupsList.length === 0) {
          setActiveTab('create');
        }
      }
    } catch {
      // ignore
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadGroupsAndUsers();
    }
  }, [open, loadGroupsAndUsers]);

  const toggleMember = (uid: string) => {
    setSelectedUids((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = groupName.trim();
    if (!trimmedName) {
      toast.error(isZh ? '请输入群组名称' : 'Please enter a group name');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/messages/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: 'create',
          name: trimmedName,
          description: groupDescription.trim(),
          memberUids: selectedUids
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '创建群组失败');
      }

      toast.success(
        isZh
          ? selectedUids.length > 0
            ? `群组「${trimmedName}」创建成功，已发送入群邀请！`
            : `群组「${trimmedName}」创建成功！`
          : 'Group created!'
      );
      setGroupName('');
      setGroupDescription('');
      setSelectedUids([]);
      closeModal();
      if (data.conversation) {
        onGroupReady(data.conversation);
      }
    } catch (err: any) {
      toast.error(err.message || '创建群组失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleJoinGroup = async (groupId: string) => {
    setSubmitting(true);
    try {
      const res = await fetch('/api/messages/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: 'join',
          conversationId: groupId
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '加入群组失败');
      }
      toast.success(isZh ? '已进入群聊' : 'Joined group');
      closeModal();
      if (data.conversation) {
        onGroupReady(data.conversation);
      }
    } catch (err: any) {
      toast.error(err.message || '加入群组失败');
    } finally {
      setSubmitting(false);
    }
  };

  const filteredUsers = userSearch.trim()
    ? campusUsers.filter((u) => {
        const q = userSearch.trim().toLowerCase();
        return (
          u.nickname.toLowerCase().includes(q) ||
          u.account.toLowerCase().includes(q) ||
          u.uid.toLowerCase().includes(q) ||
          (u.className || '').toLowerCase().includes(q)
        );
      })
    : [];

  const selectedUserObjects = campusUsers.filter((u) => selectedUids.includes(u.uid));

  return (
    <Modal
      open={open}
      closeModal={closeModal}
      modalClassName='max-w-lg w-[94vw] sm:w-full max-h-[88dvh] flex flex-col bg-white dark:bg-black rounded-3xl p-4 sm:p-6 shadow-2xl border border-[#EFF3F4] dark:border-[#2F3336] overflow-hidden'
    >
      <div className='flex items-center justify-between border-b border-[#EFF3F4] dark:border-[#2F3336] pb-3 mb-3.5 shrink-0'>
        <div className='flex items-center gap-2.5'>
          <div className='h-9 w-9 rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#1D9BF0] flex items-center justify-center'>
            <HeroIcon iconName='UserGroupIcon' className='h-5 w-5' />
          </div>
          <div>
            <h2 className='text-base sm:text-lg font-extrabold text-[#0F1419] dark:text-[#E7E9EA] leading-tight'>
              {isZh ? '校园群聊中心' : 'Campus Groups'}
            </h2>
            <p className='text-[11px] text-[#536471] dark:text-[#71767B]'>
              {isZh ? 'AES-256-GCM 端到端加密群组通信' : 'End-to-End Encrypted Group Chats'}
            </p>
          </div>
        </div>
        <button
          type='button'
          onClick={closeModal}
          className='text-[#536471] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] p-1.5 rounded-full hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] transition'
        >
          <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
        </button>
      </div>

      <div className='grid grid-cols-2 gap-1.5 mb-3.5 bg-[#EFF3F4] dark:bg-[#16181C] p-1 rounded-full shrink-0'>
        <button
          type='button'
          onClick={() => setActiveTab('discover')}
          className={`py-2 rounded-full text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
            activeTab === 'discover'
              ? 'bg-white dark:bg-black text-[#0F1419] dark:text-[#E7E9EA] shadow-xs'
              : 'text-[#536471] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA]'
          }`}
        >
          <span>{isZh ? `发现群聊 (${campusGroups.length})` : `Discover (${campusGroups.length})`}</span>
        </button>
        <button
          type='button'
          onClick={() => setActiveTab('create')}
          className={`py-2 rounded-full text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
            activeTab === 'create'
              ? 'bg-white dark:bg-black text-[#1D9BF0] shadow-xs'
              : 'text-[#536471] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA]'
          }`}
        >
          <HeroIcon iconName='PlusIcon' className='h-3.5 w-3.5' />
          <span>{isZh ? '创建新群组' : 'Create Group'}</span>
        </button>
      </div>

      {activeTab === 'create' ? (
        <form onSubmit={handleCreateGroup} className='flex-1 min-h-0 flex flex-col space-y-3.5 overflow-y-auto pr-0.5'>
          <div className='grid grid-cols-1 sm:grid-cols-2 gap-3 shrink-0'>
            <div>
              <label className='text-xs font-bold text-[#536471] dark:text-[#71767B] block mb-1'>
                {isZh ? '群组名称 *' : 'Group Name *'}
              </label>
              <input
                type='text'
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder={isZh ? '例如：校园2024级交流群' : 'Enter group name'}
                maxLength={40}
                className='w-full rounded-xl border border-[#CFD9DE] dark:border-[#2F3336] bg-white dark:bg-black py-2 px-3 text-xs sm:text-sm text-[#0F1419] dark:text-[#E7E9EA] focus:outline-none focus:border-[#1D9BF0]'
              />
            </div>

            <div>
              <label className='text-xs font-bold text-[#536471] dark:text-[#71767B] block mb-1'>
                {isZh ? '群简介 / 群公告 (选填)' : 'Description (Optional)'}
              </label>
              <input
                type='text'
                value={groupDescription}
                onChange={(e) => setGroupDescription(e.target.value)}
                placeholder={isZh ? '一句话介绍群聊主题...' : 'Short group description...'}
                maxLength={100}
                className='w-full rounded-xl border border-[#CFD9DE] dark:border-[#2F3336] bg-white dark:bg-black py-2 px-3 text-xs sm:text-sm text-[#0F1419] dark:text-[#E7E9EA] focus:outline-none focus:border-[#1D9BF0]'
              />
            </div>
          </div>

          <div className='flex-1 min-h-0 flex flex-col space-y-2'>
            <div className='flex items-center justify-between'>
              <label className='text-xs font-bold text-[#536471] dark:text-[#71767B]'>
                {isZh ? `选择初始群成员 (已选 ${selectedUids.length} 人)` : `Invite Members (${selectedUids.length})`}
              </label>
              {selectedUids.length > 0 && (
                <button
                  type='button'
                  onClick={() => setSelectedUids([])}
                  className='text-[11px] font-bold text-[#1D9BF0] hover:underline'
                >
                  {isZh ? '清空选择' : 'Clear All'}
                </button>
              )}
            </div>

            {selectedUserObjects.length > 0 && (
              <div className='flex items-center gap-1.5 overflow-x-auto pb-1 shrink-0'>
                {selectedUserObjects.map((u) => (
                  <button
                    key={u.uid}
                    type='button'
                    onClick={() => toggleMember(u.uid)}
                    className='inline-flex items-center gap-1.5 pl-1 pr-2 py-0.5 rounded-full bg-[#1D9BF0]/12 text-[#1D9BF0] border border-[#1D9BF0]/25 text-[11px] font-bold shrink-0'
                  >
                    <UserAvatar src={u.avatar || '/assets/avatars/default.png'} alt={u.nickname} size={18} />
                    <span className='max-w-[80px] truncate'>{u.nickname}</span>
                    <HeroIcon iconName='XMarkIcon' className='h-3 w-3 opacity-70' />
                  </button>
                ))}
              </div>
            )}

            <div className='relative flex items-center shrink-0'>
              <HeroIcon
                iconName='MagnifyingGlassIcon'
                className='h-4 w-4 absolute left-3.5 text-[#536471] pointer-events-none'
              />
              <input
                type='text'
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder={isZh ? '搜索同学昵称、账号或 UID...' : 'Search users by name or UID...'}
                className='w-full rounded-full border border-[#CFD9DE] dark:border-[#2F3336] bg-[#EFF3F4] dark:bg-[#202327] pl-9 pr-3 py-1.5 text-xs text-[#0F1419] dark:text-[#E7E9EA] focus:outline-none focus:bg-white dark:focus:bg-black focus:border-[#1D9BF0]'
              />
            </div>

            <div className='max-h-44 sm:max-h-48 overflow-y-auto rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] divide-y divide-[#EFF3F4] dark:divide-[#2F3336]'>
              {!userSearch.trim() ? (
                <div className='p-6 text-center text-xs text-[#536471] dark:text-[#71767B] space-y-1.5'>
                  <HeroIcon iconName='MagnifyingGlassIcon' className='h-5 w-5 mx-auto opacity-40' />
                  <p>{isZh ? '输入同学昵称、账号或 UID 搜索并添加入群成员' : 'Enter name or UID to search members'}</p>
                </div>
              ) : loadingData ? (
                <div className='p-6 text-center text-xs text-[#536471] dark:text-[#71767B]'>检索同学列表中...</div>
              ) : filteredUsers.length === 0 ? (
                <div className='p-6 text-center text-xs text-[#536471] dark:text-[#71767B]'>
                  {isZh ? '未找到匹配的同学，可直接点击下方创建群组' : 'No matching users'}
                </div>
              ) : (
                filteredUsers.map((u) => {
                  const checked = selectedUids.includes(u.uid);
                  return (
                    <div
                      key={u.uid}
                      onClick={() => toggleMember(u.uid)}
                      className={`flex items-center justify-between px-3.5 py-2.5 cursor-pointer transition ${
                        checked
                          ? 'bg-[#1D9BF0]/10'
                          : 'hover:bg-[#F7F9F9] dark:hover:bg-[#16181C]'
                      }`}
                    >
                      <div className='flex items-center gap-2.5 min-w-0'>
                        <UserAvatar
                          src={u.avatar || '/assets/avatars/default.png'}
                          alt={u.nickname}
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
                      <div
                        className={`h-5 w-5 rounded-full flex items-center justify-center border shrink-0 transition-all ${
                          checked
                            ? 'bg-[#1D9BF0] border-[#1D9BF0] text-white'
                            : 'border-[#CFD9DE] dark:border-[#2F3336]'
                        }`}
                      >
                        {checked && <HeroIcon iconName='CheckIcon' className='h-3.5 w-3.5' />}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className='flex justify-end gap-2 pt-2 border-t border-[#EFF3F4] dark:border-[#2F3336] shrink-0'>
            <Button
              type='button'
              onClick={closeModal}
              className='px-4 py-2 rounded-full text-xs font-bold border border-[#CFD9DE] dark:border-[#2F3336] text-[#0F1419] dark:text-[#E7E9EA]'
            >
              {isZh ? '取消' : 'Cancel'}
            </Button>
            <Button
              type='submit'
              disabled={submitting || !groupName.trim()}
              className='px-5 py-2 rounded-full text-xs font-bold bg-[#1D9BF0] text-white hover:bg-[#1A8CD8] disabled:opacity-50'
            >
              {submitting ? (isZh ? '创建中...' : 'Creating...') : (isZh ? '立即创建群组' : 'Create Group')}
            </Button>
          </div>
        </form>
      ) : (
        <div className='flex-1 min-h-0 flex flex-col space-y-2.5 overflow-y-auto pr-0.5'>
          {loadingData ? (
            <div className='p-8 text-center text-xs text-[#536471] dark:text-[#71767B]'>正在加载校园群组...</div>
          ) : campusGroups.length === 0 ? (
            <div className='p-8 text-center space-y-3'>
              <div className='h-12 w-12 rounded-full bg-[#EFF3F4] dark:bg-[#202327] text-[#1D9BF0] flex items-center justify-center mx-auto'>
                <HeroIcon iconName='UserGroupIcon' className='h-6 w-6' />
              </div>
              <div className='text-sm font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
                {isZh ? '目前还没有校园群组' : 'No groups yet'}
              </div>
              <p className='text-xs text-[#536471] dark:text-[#71767B] max-w-xs mx-auto'>
                {isZh ? '点击上方「创建新群组」建立第一个校园群聊吧！' : 'Create the first campus group!'}
              </p>
              <Button
                type='button'
                onClick={() => setActiveTab('create')}
                className='px-5 py-2 rounded-full bg-[#1D9BF0] text-white text-xs font-bold hover:bg-[#1A8CD8]'
              >
                {isZh ? '+ 立即创建群组' : '+ Create Group'}
              </Button>
            </div>
          ) : (
            campusGroups.map((g) => (
              <div
                key={g.id}
                className='flex items-center justify-between gap-3 p-3.5 rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] bg-[#F7F9F9] dark:bg-[#16181C] hover:bg-[#EFF3F4]/70 dark:hover:bg-[#202327] transition-all'
              >
                <div className='flex items-center gap-3 min-w-0 flex-1'>
                  <div className='h-11 w-11 rounded-full bg-white dark:bg-black text-[#1D9BF0] flex items-center justify-center shrink-0 border border-[#CFD9DE]/50 dark:border-[#2F3336]'>
                    <HeroIcon iconName='UserGroupIcon' className='h-5 w-5' />
                  </div>
                  <div className='min-w-0 flex-1'>
                    <div className='flex items-center gap-1.5'>
                      <span className='font-bold text-sm text-[#0F1419] dark:text-[#E7E9EA] truncate'>
                        {g.groupName}
                      </span>
                      <span className='px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[#1D9BF0]/12 text-[#1D9BF0] shrink-0'>
                        {g.memberCount} 人
                      </span>
                    </div>
                    <div className='text-xs text-[#536471] dark:text-[#71767B] truncate mt-0.5'>
                      {g.groupDescription || (isZh ? '校园端到端加密交流群' : 'Encrypted Campus Group')}
                    </div>
                  </div>
                </div>

                <Button
                  type='button'
                  disabled={submitting}
                  onClick={() => handleJoinGroup(g.id)}
                  className={`shrink-0 px-4 py-1.5 rounded-full text-xs font-bold transition-all active:scale-95 ${
                    g.isMember
                      ? 'bg-[#0F1419] text-white dark:bg-[#EFF3F4] dark:text-[#0F1419]'
                      : 'bg-[#1D9BF0] text-white hover:bg-[#1A8CD8]'
                  }`}
                >
                  {g.isMember ? (isZh ? '进入群聊' : 'Open') : (isZh ? '+ 加入' : '+ Join')}
                </Button>
              </div>
            ))
          )}
        </div>
      )}
    </Modal>
  );
}
