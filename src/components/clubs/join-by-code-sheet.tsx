// src/components/clubs/join-by-code-sheet.tsx
import { useId, useState } from 'react';
import { useRouter } from 'next/router';
import toast from 'react-hot-toast';
import { clubsApiFetch } from '@lib/clubs/client';
import { ResponsiveSheet } from './responsive-sheet';
import { ClubIconKey, ClubIconSpinner } from './icons';
import type { ClubDetailDTO } from '@lib/clubs/types';
import type { FormEvent } from 'react';

interface JoinByCodeSheetProps {
  open: boolean;
  onClose: () => void;
  isZh: boolean;
  onJoined?: (club: ClubDetailDTO) => void;
}

export function JoinByCodeSheet({
  open,
  onClose,
  isZh,
  onJoined
}: JoinByCodeSheetProps): JSX.Element {
  const router = useRouter();
  const codeId = useId();
  const noteId = useId();
  const [code, setCode] = useState('');
  const [realNameNote, setRealNameNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const cleaned = code.replace(/\s+/g, '').toUpperCase();
    if (cleaned.length !== 6) {
      toast.error(isZh ? '请输入完整的 6 位邀请口令' : 'Please enter a 6-character code');
      return;
    }

    setSubmitting(true);
    try {
      const res = await clubsApiFetch<{
        success: true;
        club: ClubDetailDTO;
        alreadyMember: boolean;
      }>('/api/clubs/join-by-code', {
        method: 'POST',
        body: {
          code: cleaned,
          realNameNote: realNameNote.trim() || null
        }
      });

      toast.success(
        res.alreadyMember
          ? isZh
            ? `您已是「${res.club.name}」正式成员`
            : `Already a member of ${res.club.name}`
          : isZh
          ? `已成功加入「${res.club.name}」`
          : `Joined ${res.club.name}`
      );
      setCode('');
      setRealNameNote('');
      onJoined?.(res.club);
      onClose();
      const targetPath = `/clubs/${res.club.slug}`;
      const currentCleanPath = router.asPath.split('?')[0].split('#')[0];
      if (currentCleanPath !== targetPath) {
        void router.push(targetPath);
      }
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '口令校验失败' : 'Invalid invite code'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ResponsiveSheet
      open={open}
      onClose={onClose}
      title={isZh ? '凭 6 位邀请口令入团' : 'Join via Invite Code'}
      subtitle={
        isZh
          ? '输入社长或招新现场提供的 6 位动态口令，免审直通正式社员身份'
          : 'Enter the 6-character code shared by club officers for instant membership'
      }
      maxWidthClass='md:max-w-[440px]'
    >
      <form onSubmit={handleSubmit} className='space-y-4'>
        <div>
          <label
            htmlFor={codeId}
            className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
          >
            {isZh ? '6 位社团口令' : '6-Character Code'}
          </label>
          <input
            id={codeId}
            type='text'
            value={code}
            onChange={(e) =>
              setCode(
                e.target.value
                  .replace(/[^a-zA-Z0-9]/g, '')
                  .toUpperCase()
                  .slice(0, 6)
              )
            }
            maxLength={6}
            autoComplete='off'
            spellCheck={false}
            placeholder='A7K9M2…'
            className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-center font-mono text-[20px] font-semibold uppercase tracking-[0.32em] text-zinc-900 placeholder:tracking-normal placeholder:text-zinc-400 focus:border-zinc-900 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-300 dark:focus:bg-[#09090B]'
          />
        </div>

        <div>
          <label
            htmlFor={noteId}
            className='block text-[13px] font-medium text-zinc-700 dark:text-zinc-300'
          >
            {isZh ? '班级与实名备注（选填）' : 'Class & Real Name Note (Optional)'}
          </label>
          <input
            id={noteId}
            type='text'
            value={realNameNote}
            onChange={(e) => setRealNameNote(e.target.value)}
            maxLength={80}
            placeholder={isZh ? '如：高一 3 班 李明（仅社长与副社长可见）…' : 'e.g. G10-3 Alex (Visible to leaders only)…'}
            className='mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-300 sm:text-[13px]'
          />
          <p className='mt-1 text-[11px] text-zinc-500 dark:text-zinc-400'>
            {isZh
              ? '严格隐私保护：实名备注仅本社正/副社长核对花名册可见，不对普通成员公开。'
              : 'Privacy protected: only visible to the club President and Vice Presidents.'}
          </p>
        </div>

        <div className='flex justify-end gap-2 pt-2'>
          <button
            type='button'
            onClick={onClose}
            className='rounded-full border border-zinc-200 px-4 py-2 text-[13px] font-medium text-zinc-600 transition hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800'
          >
            {isZh ? '取消' : 'Cancel'}
          </button>
          <button
            type='submit'
            disabled={submitting || code.trim().length !== 6}
            className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-5 py-2 text-[13px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-45 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
          >
            {submitting ? (
              <ClubIconSpinner className='h-4 w-4 animate-spin' />
            ) : (
              <ClubIconKey className='h-4 w-4' />
            )}
            <span>{isZh ? '立即验证入团' : 'Verify & Join'}</span>
          </button>
        </div>
      </form>
    </ResponsiveSheet>
  );
}
