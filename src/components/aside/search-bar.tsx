import { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import cn from 'clsx';
import { HeroIcon } from '@components/ui/hero-icon';
import { VerifiedBadge } from '@components/ui/verified-badge';
import { Button } from '@components/ui/button';
import { UserAvatar } from '@components/user/user-avatar';
import { useI18n } from '@lib/i18n';
import type { ChangeEvent, DetailedHTMLProps, FormEvent, HTMLAttributes, KeyboardEvent } from 'react';
import type { VerifiedType } from '@lib/types/user';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      search: DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

interface QuickUserResult {
  uid: string;
  nickname: string;
  account: string;
  avatarUrl?: string;
  grade?: string;
  className?: string;
  verified?: boolean;
  verifiedType?: VerifiedType | null;
}

interface QuickPostResult {
  id: string;
  text?: string;
  author?: {
    nickname?: string;
    name?: string;
    account?: string;
  };
}

interface SearchBarProps {
  variant?: 'aside' | 'inline';
}

export function SearchBar({ variant = 'aside' }: SearchBarProps = {}): JSX.Element {
  const [inputValue, setInputValue] = useState('');
  const [focused, setFocused] = useState(false);
  const [userResults, setUserResults] = useState<QuickUserResult[]>([]);
  const [postResults, setPostResults] = useState<QuickPostResult[]>([]);
  const [searching, setSearching] = useState(false);

  const { push } = useRouter();
  const { isZh } = useI18n();

  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setFocused(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, []);

  useEffect(() => {
    const trimmed = inputValue.trim();
    if (!trimmed) {
      setUserResults([]);
      setPostResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const [uRes, pRes] = await Promise.all([
          fetch(`/api/users?q=${encodeURIComponent(trimmed)}&limit=5`, { credentials: 'include' }),
          fetch(`/api/posts?tab=for-you&limit=4&q=${encodeURIComponent(trimmed)}`, {
            credentials: 'include'
          })
        ]);
        const uData = uRes.ok ? await uRes.json() : { users: [] };
        const pData = pRes.ok ? await pRes.json() : { posts: [] };
        if (!cancelled) {
          setUserResults(Array.isArray(uData?.users) ? uData.users : []);
          const pList = Array.isArray(pData) ? pData : pData.posts || pData.tweets || [];
          setPostResults(pList.slice(0, 4));
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [inputValue]);

  const handleChange = ({
    target: { value }
  }: ChangeEvent<HTMLInputElement>): void => setInputValue(value);

  const handleSubmit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    if (inputValue.trim()) {
      setFocused(false);
      inputRef.current?.blur();
      void push(`/explore?q=${encodeURIComponent(inputValue.trim())}`);
    }
  };

  const clearInputValue = (focus?: boolean) => (): void => {
    if (focus) inputRef.current?.focus();
    else inputRef.current?.blur();

    setInputValue('');
  };

  const handleEscape = ({ key }: KeyboardEvent<HTMLInputElement>): void => {
    if (key === 'Escape') {
      setFocused(false);
      clearInputValue()();
    }
  };

  const trimmedQuery = inputValue.trim();

  return (
    <search
      className={cn(
        variant === 'aside'
          ? 'hover-animation sticky top-0 z-20 -my-2 bg-main-background py-2 block'
          : 'relative z-10 block w-full'
      )}
    >
      <form
        ref={containerRef}
        className='relative w-full'
        onSubmit={handleSubmit}
      >
        <label
          className={cn(
            'group flex items-center justify-between gap-3 rounded-full bg-main-search-background px-4 transition focus-within:bg-main-background focus-within:ring-2 focus-within:ring-main-accent',
            variant === 'inline' ? 'py-2' : 'py-2'
          )}
        >
          <i>
            <HeroIcon
              className='h-5 w-5 text-light-secondary transition-colors 
                         group-focus-within:text-main-accent dark:text-dark-secondary'
              iconName='MagnifyingGlassIcon'
            />
          </i>
          <input
            className='peer flex-1 bg-transparent text-sm outline-none 
                       placeholder:text-light-secondary dark:placeholder:text-dark-secondary'
            type='text'
            autoCorrect='off'
            autoCapitalize='none'
            spellCheck={false}
            enterKeyHint='search'
            placeholder={isZh ? '搜索帖子、用户昵称或话题...' : 'Search posts, users or topics...'}
            ref={inputRef}
            value={inputValue}
            onFocus={() => setFocused(true)}
            onChange={handleChange}
            onKeyUp={handleEscape}
          />
          <Button
            type='button'
            className={cn(
              'accent-tab scale-50 bg-main-accent p-1 opacity-0 transition hover:brightness-90 disabled:opacity-0',
              inputValue &&
                'scale-100 opacity-100 focus:scale-100 focus:opacity-100 peer-focus:scale-100 peer-focus:opacity-100'
            )}
            onClick={clearInputValue(true)}
            disabled={!inputValue}
          >
            <HeroIcon className='h-3 w-3 stroke-white' iconName='XMarkIcon' />
          </Button>
        </label>

        {/* 实时搜索下拉列表（同时展示用户昵称与帖子） */}
        {focused && trimmedQuery && (
          <div
            onTouchStart={(e) => e.stopPropagation()}
            onTouchMove={(e) => e.stopPropagation()}
            className={cn(
              'absolute left-0 right-0 z-30 max-h-[70vh] overflow-y-auto rounded-2xl border border-light-border bg-main-background shadow-2xl dark:border-dark-border',
              variant === 'inline' ? 'top-12' : 'top-14'
            )}
          >
            <button
              type='submit'
              className='flex w-full items-center gap-2.5 border-b border-light-border/70 px-4 py-3 text-left text-sm font-bold text-main-accent transition hover:bg-light-primary/5 dark:border-dark-border/70 dark:hover:bg-dark-primary/10'
            >
              <HeroIcon iconName='MagnifyingGlassIcon' className='h-4 w-4 shrink-0' />
              <span className='truncate'>
                {isZh ? `搜索 “${trimmedQuery}” 的全部帖子与用户` : `Search all for "${trimmedQuery}"`}
              </span>
            </button>

            {searching ? (
              <div className='p-4 text-center text-xs text-light-secondary dark:text-dark-secondary'>
                {isZh ? '正在检索用户与帖子...' : 'Searching...'}
              </div>
            ) : (
              <>
                {userResults.length > 0 && (
                  <div className='border-b border-light-border/70 py-1.5 dark:border-dark-border/70'>
                    <div className='px-4 py-1 text-[11px] font-bold text-light-secondary dark:text-dark-secondary'>
                      {isZh ? '用户 / 昵称' : 'Users'}
                    </div>
                    {userResults.map((u) => (
                      <Link href={`/user/${u.account || u.uid}`} key={u.uid}>
                        <a
                          onClick={() => {
                            setFocused(false);
                            inputRef.current?.blur();
                          }}
                          className='flex items-center gap-2.5 px-4 py-2 transition hover:bg-light-primary/5 dark:hover:bg-dark-primary/10'
                        >
                          <UserAvatar
                            src={u.avatarUrl || '/assets/avatars/default.png'}
                            alt={u.nickname}
                            size={34}
                          />
                          <div className='min-w-0 flex-1'>
                            <div className='flex items-center gap-1'>
                              <span className='truncate text-sm font-bold text-light-primary dark:text-dark-primary'>
                                {u.nickname}
                              </span>
                              <VerifiedBadge
                                verified={u.verified}
                                verifiedType={u.verifiedType}
                                className='h-4 w-4'
                              />
                            </div>
                            <div className='truncate text-xs text-light-secondary dark:text-dark-secondary'>
                              @{u.account} {u.grade ? `· ${u.grade}` : ''} {u.className ? `· ${u.className}` : ''}
                            </div>
                          </div>
                        </a>
                      </Link>
                    ))}
                  </div>
                )}

                {postResults.length > 0 && (
                  <div className='py-1.5'>
                    <div className='px-4 py-1 text-[11px] font-bold text-light-secondary dark:text-dark-secondary'>
                      {isZh ? '相关帖子' : 'Posts'}
                    </div>
                    {postResults.map((p) => (
                      <Link href={`/tweet/${p.id}`} key={p.id}>
                        <a
                          onClick={() => {
                            setFocused(false);
                            inputRef.current?.blur();
                          }}
                          className='flex flex-col gap-0.5 px-4 py-2 transition hover:bg-light-primary/5 dark:hover:bg-dark-primary/10'
                        >
                          <div className='truncate text-xs font-bold text-light-secondary dark:text-dark-secondary'>
                            {p.author?.nickname || p.author?.name || '用户'} (@{p.author?.account || 'user'})
                          </div>
                          <div className='line-clamp-2 text-xs text-light-primary dark:text-dark-primary'>
                            {p.text || (isZh ? '[媒体动态]' : '[Media post]')}
                          </div>
                        </a>
                      </Link>
                    ))}
                  </div>
                )}

                {userResults.length === 0 && postResults.length === 0 && (
                  <div className='p-4 text-center text-xs text-light-secondary dark:text-dark-secondary'>
                    {isZh ? '未找到匹配的用户或帖子' : 'No matching users or posts'}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </form>
    </search>
  );
}
