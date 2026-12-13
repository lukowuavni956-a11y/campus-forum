// src/components/clubs/club-qa-tab.tsx
import { useId, useState } from 'react';
import toast from 'react-hot-toast';
import cn from 'clsx';
import { clubsApiFetch } from '@lib/clubs/client';
import { formatClubRelativeTime } from '@lib/clubs/i18n';
import { ClubMemberMicroBadge } from './club-identity';
import { ClubIconQuestion, ClubIconPin, ClubIconSpinner } from './icons';
import type { ClubQuestionDTO } from '@lib/clubs/types';
import type { FormEvent } from 'react';

interface ClubQaTabProps {
  clubSlug: string;
  questions: ClubQuestionDTO[];
  loading: boolean;
  isZh: boolean;
  isLoggedIn: boolean;
  canManage: boolean;
  onRequireAuth: () => void;
  onQuestionCreated: (q: ClubQuestionDTO) => void;
  onQuestionUpdated: (q: ClubQuestionDTO) => void;
}

export function ClubQaTab({
  clubSlug,
  questions,
  loading,
  isZh,
  isLoggedIn,
  canManage,
  onRequireAuth,
  onQuestionCreated,
  onQuestionUpdated
}: ClubQaTabProps): JSX.Element {
  const askInputId = useId();
  const [questionText, setQuestionText] = useState('');
  const [isAnonymous, setIsAnonymous] = useState(true);
  const [asking, setAsking] = useState(false);

  const [replyingId, setReplyingId] = useState<number | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [replyBusy, setReplyBusy] = useState(false);

  const handleAsk = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!isLoggedIn) {
      onRequireAuth();
      return;
    }
    const trimmed = questionText.trim();
    if (!trimmed || asking) return;

    setAsking(true);
    try {
      const res = await clubsApiFetch<{ success: true; question: ClubQuestionDTO }>(
        `/api/clubs/${encodeURIComponent(clubSlug)}/questions`,
        {
          method: 'POST',
          body: {
            question: trimmed,
            isAnonymous
          }
        }
      );
      setQuestionText('');
      onQuestionCreated(res.question);
      toast.success(
        isZh
          ? '提问已送达干部咨询箱，回复后将公开展示'
          : 'Question submitted. It will be visible once answered.'
      );
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '提问失败' : 'Failed to ask'));
    } finally {
      setAsking(false);
    }
  };

  const handleReplySubmit = async (qid: number): Promise<void> => {
    if (!replyDraft.trim() || replyBusy) return;
    setReplyBusy(true);
    try {
      const res = await clubsApiFetch<{ success: true; question: ClubQuestionDTO }>(
        `/api/clubs/${encodeURIComponent(clubSlug)}/questions/${qid}/answer`,
        {
          method: 'POST',
          body: { answer: replyDraft.trim() }
        }
      );
      onQuestionUpdated(res.question);
      setReplyingId(null);
      setReplyDraft('');
      toast.success(isZh ? '已公开回复该提问' : 'Answer published');
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '回复失败' : 'Failed to answer'));
    } finally {
      setReplyBusy(false);
    }
  };

  const handleToggleFaqPin = async (q: ClubQuestionDTO): Promise<void> => {
    try {
      const res = await clubsApiFetch<{ success: true; question: ClubQuestionDTO }>(
        `/api/clubs/${encodeURIComponent(clubSlug)}/questions/${q.id}/answer`,
        {
          method: 'POST',
          body: { isPinned: !q.isPinned }
        }
      );
      onQuestionUpdated(res.question);
    } catch (err: any) {
      toast.error(err?.message || (isZh ? '操作失败' : 'Action failed'));
    }
  };

  return (
    <div className='p-4 space-y-4'>
      {/* 咨询提问框 */}
      <form
        onSubmit={handleAsk}
        className='rounded-2xl border border-zinc-200/80 bg-zinc-50/70 p-4 dark:border-zinc-800/90 dark:bg-[#121215]'
      >
        <label
          htmlFor={askInputId}
          className='block text-[13px] font-semibold text-zinc-900 dark:text-zinc-100'
        >
          {isZh ? '向社团提问 / 招新咨询' : 'Ask the Club'}
        </label>
        <textarea
          id={askInputId}
          rows={2}
          value={questionText}
          onChange={(e) => setQuestionText(e.target.value)}
          maxLength={800}
          placeholder={
            isZh
              ? '对招新门槛、训练强度、器材要求或活动时间有疑问？直接向社长与干事提问…'
              : 'Ask about auditions, equipment, schedules, or beginner friendliness…'
          }
          className='mt-2 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[16px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-[#09090B] dark:text-zinc-100 sm:text-[13px]'
        />
        <div className='mt-2.5 flex flex-wrap items-center justify-between gap-2'>
          <label className='inline-flex cursor-pointer items-center gap-2 text-[12px] text-zinc-600 dark:text-zinc-400'>
            <input
              type='checkbox'
              checked={isAnonymous}
              onChange={(e) => setIsAnonymous(e.target.checked)}
              className='xcampus-accent-control h-4 w-4 rounded border-zinc-300'
            />
            <span>
              {isZh
                ? '匿名提问（向社长及全体成员隐藏您的身份）'
                : 'Ask anonymously (hide your identity from club officers & public)'}
            </span>
          </label>

          <button
            type='submit'
            disabled={asking || !questionText.trim()}
            className='inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-4 py-1.5 text-[12px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200'
          >
            {asking && <ClubIconSpinner className='h-3.5 w-3.5 animate-spin' />}
            <span>{isZh ? '提交提问' : 'Submit Question'}</span>
          </button>
        </div>
      </form>

      {loading ? (
        <div className='space-y-3' aria-hidden='true'>
          <div className='skeleton-shimmer h-28 w-full rounded-2xl' />
          <div className='skeleton-shimmer h-28 w-full rounded-2xl' />
        </div>
      ) : questions.length === 0 ? (
        <div className='flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-200/90 py-12 px-6 text-center dark:border-zinc-800/90'>
          <div className='flex h-10 w-10 items-center justify-center rounded-2xl bg-zinc-100 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-300'>
            <ClubIconQuestion className='h-5 w-5' />
          </div>
          <p className='mt-3 text-[14px] font-semibold text-zinc-900 dark:text-zinc-100'>
            {isZh ? '暂无公开问答记录' : 'No public Q&A yet'}
          </p>
          <p className='mt-1 text-[12px] text-zinc-500 dark:text-zinc-400'>
            {isZh ? '支持匿名或实名提问，社团干部回复后将展示于此。' : 'Questions answered by club officers will appear here.'}
          </p>
        </div>
      ) : (
        <div className='space-y-3'>
          {questions.map((q) => (
            <div
              key={q.id}
              className='rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/90 dark:bg-[#121215]'
            >
              <div className='flex items-start justify-between gap-2'>
                <div className='flex flex-wrap items-center gap-2 text-[12px] text-zinc-500 dark:text-zinc-400'>
                  {q.isPinned && (
                    <span className='inline-flex items-center gap-1 rounded-full bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'>
                      <ClubIconPin className='h-3 w-3' />
                      <span>FAQ</span>
                    </span>
                  )}
                  <span className='font-medium text-zinc-700 dark:text-zinc-300'>
                    {q.isAnonymous || !q.asker
                      ? isZh
                        ? '匿名同学'
                        : 'Anonymous Student'
                      : q.asker.nickname}
                  </span>
                  {!q.isAnonymous && q.askerAffiliation && (
                    <ClubMemberMicroBadge affiliation={q.askerAffiliation} isZh={isZh} />
                  )}
                  <span>· {formatClubRelativeTime(q.createdAt, isZh)}</span>
                  {q.status === 'PENDING' && (
                    <span className='rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300'>
                      {isZh ? '待干部回复' : 'Pending Answer'}
                    </span>
                  )}
                </div>

                {canManage && (
                  <div className='flex items-center gap-1.5'>
                    {q.status === 'ANSWERED' && (
                      <button
                        type='button'
                        onClick={() => handleToggleFaqPin(q)}
                        className={cn(
                          'rounded-full px-2.5 py-1 text-[11px] font-medium transition',
                          q.isPinned
                            ? 'bg-zinc-200 text-zinc-900 dark:bg-zinc-700 dark:text-zinc-100'
                            : 'text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
                        )}
                      >
                        {q.isPinned ? (isZh ? '取消 FAQ' : 'Unpin FAQ') : isZh ? '设为 FAQ' : 'Pin FAQ'}
                      </button>
                    )}
                    <button
                      type='button'
                      onClick={() => {
                        setReplyingId(replyingId === q.id ? null : q.id);
                        setReplyDraft(q.answer || '');
                      }}
                      className='rounded-full border border-zinc-200 px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800'
                    >
                      {q.answer ? (isZh ? '修改回复' : 'Edit Answer') : isZh ? '回复' : 'Answer'}
                    </button>
                  </div>
                )}
              </div>

              <p className='mt-2 whitespace-pre-wrap text-[14px] font-medium text-zinc-900 dark:text-zinc-100'>
                Q: {q.question}
              </p>

              {q.answer && (
                <div className='mt-3 rounded-xl border border-zinc-200/70 bg-zinc-50/80 p-3 text-[13px] dark:border-zinc-800 dark:bg-zinc-900/70'>
                  <div className='flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400'>
                    <span className='font-semibold text-zinc-800 dark:text-zinc-200'>
                      {isZh ? '社团官方答复' : 'Club Response'}
                      {q.answerer ? ` · ${q.answerer.nickname}` : ''}
                    </span>
                    {q.answeredAt && <span>{formatClubRelativeTime(q.answeredAt, isZh)}</span>}
                  </div>
                  <p className='mt-1.5 whitespace-pre-wrap leading-relaxed text-zinc-700 dark:text-zinc-300'>
                    {q.answer}
                  </p>
                </div>
              )}

              {canManage && replyingId === q.id && (
                <div className='mt-3 space-y-2 border-t border-zinc-100 pt-3 dark:border-zinc-800'>
                  <textarea
                    rows={2}
                    value={replyDraft}
                    onChange={(e) => setReplyDraft(e.target.value)}
                    aria-label={isZh ? '填写官方答复' : 'Write official response'}
                    placeholder={isZh ? '输入公开答复内容…' : 'Write your official response…'}
                    className='w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[16px] text-zinc-900 focus:border-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-[#09090B] dark:text-zinc-100 sm:text-[13px]'
                  />
                  <div className='flex justify-end gap-2'>
                    <button
                      type='button'
                      onClick={() => setReplyingId(null)}
                      className='rounded-full px-3 py-1 text-[12px] text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                    >
                      {isZh ? '取消' : 'Cancel'}
                    </button>
                    <button
                      type='button'
                      disabled={replyBusy || !replyDraft.trim()}
                      onClick={() => handleReplySubmit(q.id)}
                      className='inline-flex items-center gap-1 rounded-full bg-zinc-900 px-3.5 py-1 text-[12px] font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900'
                    >
                      {replyBusy && <ClubIconSpinner className='h-3 w-3 animate-spin' />}
                      <span>{isZh ? '发布答复' : 'Publish Answer'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
