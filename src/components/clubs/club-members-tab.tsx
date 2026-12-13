// src/components/clubs/club-members-tab.tsx
import { useState, useId } from 'react';
import Link from 'next/link';
import { ClubRolePill } from './club-identity';
import { ClubIconSearch, ClubIconUsers } from './icons';
import type { ClubMemberDTO } from '@lib/clubs/types';

interface ClubMembersTabProps {
  members: ClubMemberDTO[];
  loading: boolean;
  isZh: boolean;
}

export function ClubMembersTab({
  members,
  loading,
  isZh
}: ClubMembersTabProps): JSX.Element {
  const searchId = useId();
  const [filterQ, setFilterQ] = useState('');

  if (loading) {
    return (
      <div className='space-y-2.5 p-4' aria-hidden='true'>
        <div className='skeleton-shimmer h-14 w-full rounded-2xl' />
        <div className='skeleton-shimmer h-14 w-full rounded-2xl' />
        <div className='skeleton-shimmer h-14 w-full rounded-2xl' />
      </div>
    );
  }

  const normalized = filterQ.trim().toLowerCase();
  const filtered = normalized
    ? members.filter(
        (m) =>
          m.user.nickname.toLowerCase().includes(normalized) ||
          m.user.account.toLowerCase().includes(normalized) ||
          (m.titleLabel && m.titleLabel.toLowerCase().includes(normalized)) ||
          (m.realNameNote && m.realNameNote.toLowerCase().includes(normalized))
      )
    : members;

  const roleSections: Array<{
    key: 'LEADER' | 'VICE_LEADER' | 'OFFICER' | 'MEMBER';
    title: string;
    items: ClubMemberDTO[];
    grid: boolean;
  }> = [
    {
      key: 'LEADER',
      title: isZh ? '社团长' : 'President',
      items: filtered.filter((m) => m.memberRole === 'LEADER'),
      grid: true
    },
    {
      key: 'VICE_LEADER',
      title: isZh ? '副社长' : 'Vice Presidents',
      items: filtered.filter((m) => m.memberRole === 'VICE_LEADER'),
      grid: true
    },
    {
      key: 'OFFICER',
      title: isZh ? '骨干干事' : 'Officers',
      items: filtered.filter((m) => m.memberRole === 'OFFICER'),
      grid: true
    },
    {
      key: 'MEMBER',
      title: isZh ? '正式社员' : 'Members',
      items: filtered.filter((m) => m.memberRole === 'MEMBER'),
      grid: false
    }
  ];

  return (
    <div className='p-4 space-y-5'>
      <div className='relative'>
        <label htmlFor={searchId} className='sr-only'>
          {isZh ? '检索社团成员' : 'Search members'}
        </label>
        <ClubIconSearch className='pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400' />
        <input
          id={searchId}
          type='search'
          value={filterQ}
          onChange={(e) => setFilterQ(e.target.value)}
          autoComplete='off'
          placeholder={isZh ? '按昵称、账号或社团职务检索成员…' : 'Filter members by name or title…'}
          className='w-full rounded-xl border border-zinc-200/90 bg-zinc-50/70 py-2 pl-9 pr-3.5 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#121215] dark:text-zinc-100 sm:text-[13px]'
        />
      </div>

      {filtered.length === 0 ? (
        <div className='flex flex-col items-center justify-center py-12 text-center'>
          <ClubIconUsers className='h-6 w-6 text-zinc-400' />
          <p className='mt-2 text-[13px] text-zinc-500 dark:text-zinc-400'>
            {isZh ? '未找到匹配的正式成员' : 'No matching members found'}
          </p>
        </div>
      ) : (
        <>
          {roleSections
            .filter((sec) => sec.items.length > 0)
            .map((sec) => (
              <section key={sec.key}>
                <h3 className='mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400'>
                  {sec.title} ({sec.items.length})
                </h3>
                {sec.grid ? (
                  <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-2'>
                    {sec.items.map((m) => (
                      <Link key={m.id} href={`/user/${m.user.uid}`}>
                        <a className='flex items-center justify-between gap-3 rounded-2xl border border-zinc-200/80 bg-white p-3 transition hover:border-zinc-300 dark:border-zinc-800/90 dark:bg-[#121215] dark:hover:border-zinc-700'>
                          <div className='flex min-w-0 items-center gap-2.5'>
                            <img
                              src={m.user.avatarUrl}
                              alt={m.user.nickname}
                              width={38}
                              height={38}
                              className='h-9 w-9 shrink-0 rounded-full object-cover'
                            />
                            <div className='min-w-0'>
                              <p className='truncate text-[13px] font-semibold text-zinc-900 dark:text-zinc-100'>
                                {m.user.nickname}
                              </p>
                              <p className='truncate text-[11px] text-zinc-500 dark:text-zinc-400'>
                                @{m.user.account}
                                {m.realNameNote ? ` · ${m.realNameNote}` : ''}
                              </p>
                            </div>
                          </div>
                          <ClubRolePill
                            role={m.memberRole}
                            titleLabel={m.titleLabel}
                            isZh={isZh}
                          />
                        </a>
                      </Link>
                    ))}
                  </div>
                ) : (
                  <div className='divide-y divide-zinc-200/70 rounded-2xl border border-zinc-200/80 bg-white dark:divide-zinc-800/80 dark:border-zinc-800/90 dark:bg-[#121215]'>
                    {sec.items.map((m) => (
                      <Link key={m.id} href={`/user/${m.user.uid}`}>
                        <a className='flex items-center justify-between gap-3 px-4 py-3 transition hover:bg-zinc-50/70 dark:hover:bg-white/[0.02]'>
                          <div className='flex min-w-0 items-center gap-2.5'>
                            <img
                              src={m.user.avatarUrl}
                              alt={m.user.nickname}
                              width={34}
                              height={34}
                              className='h-8 w-8 shrink-0 rounded-full object-cover'
                            />
                            <div className='min-w-0'>
                              <p className='truncate text-[13px] font-medium text-zinc-900 dark:text-zinc-100'>
                                {m.user.nickname}
                              </p>
                              <p className='truncate text-[11px] text-zinc-500 dark:text-zinc-400'>
                                @{m.user.account}
                                {m.realNameNote ? ` · ${m.realNameNote}` : ''}
                              </p>
                            </div>
                          </div>
                          <ClubRolePill
                            role={m.memberRole}
                            titleLabel={m.titleLabel}
                            isZh={isZh}
                          />
                        </a>
                      </Link>
                    ))}
                  </div>
                )}
              </section>
            ))}
        </>
      )}
    </div>
  );
}
