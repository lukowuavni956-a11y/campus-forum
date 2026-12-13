import { useState, useEffect } from 'react';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { useAuth } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { preventBubbling } from '@lib/utils';
import { VISIBILITY_OPTIONS } from '@components/input/input-options';
import { HeroIcon } from '@components/ui/hero-icon';
import { Button } from '@components/ui/button';
import type { PostVisibility } from '@lib/types/tweet';

interface CustomTargetUser {
  uid: string;
  account: string;
  nickname: string;
  avatarUrl: string;
  grade?: string;
  className?: string;
}

type EditVisibilityModalProps = {
  tweetId: string;
  initialVisibility?: PostVisibility;
  closeModal: () => void;
  onUpdated?: (nextVisibility: PostVisibility, nextLocked?: boolean) => void;
};

export function EditVisibilityModal({
  tweetId,
  initialVisibility = 'public',
  closeModal,
  onUpdated
}: EditVisibilityModalProps): JSX.Element {
  const { user } = useAuth();
  const { isZh } = useI18n();

  const [selectedVis, setSelectedVis] = useState<PostVisibility>(initialVisibility || 'public');
  const [allowedUsers, setAllowedUsers] = useState<CustomTargetUser[]>([]);
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [userSearchResults, setUserSearchResults] = useState<CustomTargetUser[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setSelectedVis(initialVisibility || 'public');
  }, [initialVisibility]);

  useEffect(() => {
    if (selectedVis !== 'custom') return;
    const trimmed = userSearchQuery.trim();
    if (!trimmed) {
      setUserSearchResults([]);
      setSearchingUsers(false);
      return;
    }

    let cancelled = false;
    setSearchingUsers(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/users?q=${encodeURIComponent(trimmed)}&limit=15`, {
          credentials: 'include'
        });
        const data = await res.json();
        if (!cancelled && res.ok && data.success && Array.isArray(data.users)) {
          const currentUid = user?.id || user?.uid;
          setUserSearchResults(
            data.users.filter((u: CustomTargetUser) => u.uid !== currentUid)
          );
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setSearchingUsers(false);
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selectedVis, userSearchQuery, user?.id, user?.uid]);

  const toggleAllowedUser = (target: CustomTargetUser) => {
    setAllowedUsers((prev) => {
      const exists = prev.some((u) => u.uid === target.uid);
      if (exists) return prev.filter((u) => u.uid !== target.uid);
      return [...prev, target];
    });
  };

  const handleSave = async () => {
    if (saving) return;
    if (selectedVis === 'custom' && allowedUsers.length === 0) {
      toast.error(isZh ? '请至少搜索并选择一位允许查看的同学' : 'Please select at least one user');
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/posts/${encodeURIComponent(tweetId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          visibility: selectedVis,
          allowedUids: selectedVis === 'custom' ? allowedUsers.map((u) => u.uid) : []
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        toast.error(data.error || (isZh ? '修改可见范围失败' : 'Failed to update visibility'));
        return;
      }

      const opt = VISIBILITY_OPTIONS.find((o) => o.value === selectedVis) || VISIBILITY_OPTIONS[0];
      toast.success(
        isZh
          ? `帖子可见范围已修改为「${opt.labelZh}」`
          : `Visibility updated to "${opt.labelEn}"`
      );

      const nextLocked = Boolean(data.visibilityLocked);
      onUpdated?.(selectedVis, nextLocked);
      window.dispatchEvent(
        new CustomEvent('x-campus:post-visibility-updated', {
          detail: {
            tweetId,
            visibility: selectedVis,
            visibilityLocked: nextLocked
          }
        })
      );
      closeModal();
    } catch {
      toast.error(isZh ? '网络错误，请稍后重试' : 'Network error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className='flex flex-col gap-4 text-light-primary dark:text-dark-primary'
      onClick={preventBubbling()}
    >
      <div className='flex items-center justify-between border-b border-light-border pb-3 dark:border-dark-border'>
        <div className='flex items-center gap-2.5'>
          <div className='flex h-9 w-9 items-center justify-center rounded-full bg-main-accent/10 text-main-accent'>
            <HeroIcon className='h-5 w-5' iconName='GlobeAmericasIcon' />
          </div>
          <div>
            <h3 className='text-base font-extrabold leading-tight'>
              {isZh ? '修改帖子可见范围' : 'Edit Post Visibility'}
            </h3>
            <p className='text-xs text-light-secondary dark:text-dark-secondary'>
              {isZh ? '随时调整谁可以查看这条已发布的动态' : 'Choose who can view this published post'}
            </p>
          </div>
        </div>
        <button
          type='button'
          onClick={closeModal}
          className='rounded-full p-1.5 text-light-secondary transition hover:bg-light-primary/10 dark:text-dark-secondary dark:hover:bg-dark-primary/10'
        >
          <HeroIcon className='h-5 w-5' iconName='XMarkIcon' />
        </button>
      </div>

      <div className='flex flex-col gap-1.5 max-h-[55vh] overflow-y-auto pr-0.5'>
        {VISIBILITY_OPTIONS.map((opt) => {
          const active = selectedVis === opt.value;
          return (
            <button
              key={opt.value}
              type='button'
              onClick={() => setSelectedVis(opt.value)}
              className={cn(
                'flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-left transition',
                active
                  ? 'border-main-accent bg-main-accent/10'
                  : 'border-light-border hover:bg-light-primary/5 dark:border-dark-border dark:hover:bg-dark-primary/10'
              )}
            >
              <div className='flex items-center gap-3 min-w-0'>
                <div
                  className={cn(
                    'flex h-9 w-9 shrink-0 items-center justify-center rounded-full',
                    active
                      ? 'bg-main-accent text-white'
                      : 'bg-light-primary/10 text-light-secondary dark:bg-dark-primary/10 dark:text-dark-secondary'
                  )}
                >
                  <HeroIcon className='h-5 w-5' iconName={opt.icon} />
                </div>
                <div className='min-w-0'>
                  <div className='text-sm font-bold text-light-primary dark:text-dark-primary'>
                    {isZh ? opt.labelZh : opt.labelEn}
                  </div>
                  <div className='text-xs text-light-secondary dark:text-dark-secondary truncate'>
                    {isZh ? opt.descZh : opt.descEn}
                  </div>
                </div>
              </div>
              {active && (
                <HeroIcon className='h-5 w-5 shrink-0 text-main-accent' iconName='CheckCircleIcon' solid />
              )}
            </button>
          );
        })}

        {selectedVis === 'custom' && (
          <div className='mt-1 rounded-xl border border-light-border bg-light-primary/[0.02] p-3 space-y-2.5 dark:border-dark-border dark:bg-dark-primary/[0.03]'>
            <div className='flex items-center justify-between text-xs'>
              <span className='font-bold text-light-primary dark:text-dark-primary'>
                {isZh ? '搜索并添加可见同学' : 'Search & select allowed classmates'}
              </span>
              <span className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                {isZh ? `已选 ${allowedUsers.length} 人` : `${allowedUsers.length} selected`}
              </span>
            </div>

            {allowedUsers.length > 0 && (
              <div className='flex flex-wrap gap-1.5'>
                {allowedUsers.map((u) => (
                  <span
                    key={u.uid}
                    className='inline-flex items-center gap-1 rounded-full bg-main-accent/15 px-2.5 py-1 text-xs font-bold text-main-accent'
                  >
                    <span>{u.nickname}</span>
                    <button
                      type='button'
                      onClick={() => toggleAllowedUser(u)}
                      className='hover:opacity-75'
                    >
                      <HeroIcon iconName='XMarkIcon' className='h-3.5 w-3.5' />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className='relative'>
              <HeroIcon
                iconName='MagnifyingGlassIcon'
                className='absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-light-secondary'
              />
              <input
                type='text'
                value={userSearchQuery}
                onChange={(e) => setUserSearchQuery(e.target.value)}
                placeholder={isZh ? '输入同学昵称、账号或 UID 搜索...' : 'Search by nickname, account or UID...'}
                className='w-full rounded-xl border border-light-border bg-main-background py-1.5 pl-9 pr-3 text-xs text-light-primary outline-none focus:border-main-accent dark:border-dark-border dark:text-dark-primary'
              />
            </div>

            {userSearchQuery.trim() && (
              <div className='max-h-36 overflow-y-auto divide-y divide-light-border/40 rounded-xl border border-light-border/60 bg-main-background dark:divide-dark-border/40 dark:border-dark-border/60'>
                {searchingUsers ? (
                  <div className='p-3 text-center text-xs text-light-secondary'>
                    {isZh ? '正在搜索...' : 'Searching...'}
                  </div>
                ) : userSearchResults.length === 0 ? (
                  <div className='p-3 text-center text-xs text-light-secondary'>
                    {isZh ? '未找到匹配的同学' : 'No matching users found'}
                  </div>
                ) : (
                  userSearchResults.map((u) => {
                    const selected = allowedUsers.some((item) => item.uid === u.uid);
                    return (
                      <button
                        key={u.uid}
                        type='button'
                        onClick={() => toggleAllowedUser(u)}
                        className='flex w-full items-center justify-between px-3 py-2 text-left transition hover:bg-light-primary/5 dark:hover:bg-dark-primary/10'
                      >
                        <div className='flex items-center gap-2 min-w-0'>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={u.avatarUrl || '/assets/avatars/default.png'}
                            alt={u.nickname}
                            className='h-6 w-6 rounded-full object-cover shrink-0'
                          />
                          <div className='min-w-0'>
                            <div className='truncate text-xs font-bold text-light-primary dark:text-dark-primary'>
                              {u.nickname}
                            </div>
                            <div className='truncate text-[10px] text-light-secondary'>
                              @{u.account} {u.grade ? `· ${u.grade}` : ''} {u.className ? `· ${u.className}` : ''}
                            </div>
                          </div>
                        </div>
                        <div
                          className={cn(
                            'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                            selected
                              ? 'border-main-accent bg-main-accent text-white'
                              : 'border-light-secondary/50'
                          )}
                        >
                          {selected && <HeroIcon iconName='CheckIcon' className='h-3 w-3' />}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className='flex items-center justify-end gap-2 pt-1'>
        <Button
          type='button'
          onClick={closeModal}
          className='rounded-full border border-light-border px-4 py-2 text-xs font-bold text-light-primary hover:bg-light-primary/5 dark:border-dark-border dark:text-dark-primary'
        >
          {isZh ? '取消' : 'Cancel'}
        </Button>
        <Button
          type='button'
          disabled={saving}
          onClick={handleSave}
          className='rounded-full bg-main-accent px-5 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50'
        >
          {saving ? (isZh ? '保存中...' : 'Saving...') : isZh ? '确认修改' : 'Save Changes'}
        </Button>
      </div>
    </div>
  );
}
