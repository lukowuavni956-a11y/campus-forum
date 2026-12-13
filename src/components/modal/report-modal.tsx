// src/components/modal/report-modal.tsx
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { toast } from 'react-hot-toast';
import cn from 'clsx';
import { HeroIcon } from '@components/ui/hero-icon';
import {
  registerOpenModal,
  normalizePathname
} from '@lib/dom-scroll-guard';

export type ReportCategoryOption = 'portrait' | 'porn' | 'politics' | 'other';

interface ReportModalProps {
  open: boolean;
  tweetId: string;
  isComment?: boolean;
  onClose: () => void;
}

const REPORT_OPTIONS: ReadonlyArray<{
  value: ReportCategoryOption;
  label: string;
  desc: string;
}> = [
  {
    value: 'portrait',
    label: '侵犯肖像',
    desc: '未经本人允许发布他人照片、恶意丑化肖像或曝光个人隐私'
  },
  {
    value: 'porn',
    label: '色情内容',
    desc: '低俗露骨图文、淫秽擦边或不良色情引流内容'
  },
  {
    value: 'politics',
    label: '政治敏感',
    desc: '违反法律法规的敏感政治言论、恶意煽动或有害信息'
  },
  {
    value: 'other',
    label: '其他原因',
    desc: '恶意人身攻击辱骂、刷屏诈骗广告或其他违反社区公约行为'
  }
];

export function ReportModal({
  open,
  tweetId,
  isComment = false,
  onClose
}: ReportModalProps): JSX.Element | null {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [category, setCategory] = useState<ReportCategoryOption>('portrait');
  const [detail, setDetail] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    return registerOpenModal();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const currentPath = normalizePathname(router.asPath);
    const handleRouteChangeStart = (
      nextUrl: string,
      options?: { shallow?: boolean }
    ) => {
      const nextPath = normalizePathname(nextUrl);
      if (options?.shallow && nextPath === currentPath) return;
      const dialog = dialogRef.current;
      if (dialog?.open) {
        dialog.close();
      }
      onCloseRef.current();
    };
    router.events.on('routeChangeStart', handleRouteChangeStart);
    return () => {
      router.events.off('routeChangeStart', handleRouteChangeStart);
    };
  }, [open, router.asPath, router.events]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      }
    } else if (dialog.open) {
      dialog.close();
    }

    return () => {
      if (dialog.open) {
        dialog.close();
      }
    };
  }, [open]);

  const handleClose = () => {
    if (submitting) return;
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    }
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const trimmedDetail = detail.trim();
    if (category === 'other' && trimmedDetail.length < 2) {
      toast.error('选择「其他原因」时，请简要填写具体说明');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          tweetId,
          category,
          detail: trimmedDetail
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '提交举报失败');
      }

      toast.success(data.message || '举报已提交并推送给管理员', {
        duration: 5000
      });

      // 若 AI 审核已当场将该违规内容设为「仅自己可见」，立即从当前信息流/评论区移除
      if (Array.isArray(data.aiActions) && data.aiActions.includes('set_self')) {
        window.dispatchEvent(
          new CustomEvent('x-campus:post-deleted', { detail: { tweetId } })
        );
      }

      setDetail('');
      setCategory('portrait');
      const dialog = dialogRef.current;
      if (dialog?.open) {
        dialog.close();
      }
      onClose();
    } catch (err: any) {
      toast.error(err.message || '提交举报失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as any)}
      onClose={() => {
        if (!submitting) onClose();
      }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          handleClose();
        }
      }}
      className='xcampus-native-dialog m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-light-border bg-main-background p-0 text-light-primary shadow-2xl outline-none dark:border-dark-border dark:text-dark-primary'
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className='flex flex-col gap-4 p-5 sm:p-6'
      >
        <div className='flex items-start justify-between gap-3'>
          <div className='flex items-center gap-2.5'>
            <div className='flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-rose-500/10 text-rose-500'>
              <HeroIcon iconName='FlagIcon' className='h-5 w-5' />
            </div>
            <div>
              <h2 className='text-base font-extrabold leading-tight'>
                举报该{isComment ? '评论' : '帖子'}
              </h2>
              <p className='mt-0.5 text-xs text-light-secondary dark:text-dark-secondary'>
                AI 实时初审 + 全部推送管理员复核，疑难情况由人工裁决
              </p>
            </div>
          </div>
          <button
            type='button'
            disabled={submitting}
            onClick={handleClose}
            aria-label='关闭举报窗口'
            className='rounded-full p-1.5 text-light-secondary transition hover:bg-light-primary/10 hover:text-light-primary dark:text-dark-secondary dark:hover:bg-dark-primary/10 dark:hover:text-dark-primary'
          >
            <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
          </button>
        </div>

        <fieldset className='flex flex-col gap-2 border-0 p-0 m-0' disabled={submitting}>
          <legend className='mb-1.5 text-xs font-bold text-light-secondary dark:text-dark-secondary'>
            请选择举报原因
          </legend>
          {REPORT_OPTIONS.map((opt) => {
            const selected = category === opt.value;
            return (
              <label
                key={opt.value}
                className={cn(
                  'flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors',
                  selected
                    ? 'border-main-accent bg-main-accent/[0.06] dark:bg-main-accent/[0.12]'
                    : 'border-light-border hover:bg-main-sidebar-background dark:border-dark-border'
                )}
              >
                <input
                  type='radio'
                  name='reportCategory'
                  value={opt.value}
                  checked={selected}
                  onChange={() => setCategory(opt.value)}
                  className='xcampus-accent-control mt-0.5 h-4 w-4 shrink-0 cursor-pointer'
                />
                <div className='min-w-0 flex-1'>
                  <div className='text-sm font-bold text-light-primary dark:text-dark-primary'>
                    {opt.label}
                  </div>
                  <div className='mt-0.5 text-xs leading-relaxed text-light-secondary dark:text-dark-secondary'>
                    {opt.desc}
                  </div>
                </div>
              </label>
            );
          })}
        </fieldset>

        <div className='flex flex-col gap-1.5'>
          <label
            htmlFor={`report-detail-${tweetId}`}
            className='text-xs font-bold text-light-secondary dark:text-dark-secondary'
          >
            补充说明{category === 'other' ? '（必填）' : '（选填，有助于 AI 与管理员准确核实）'}
          </label>
          <textarea
            id={`report-detail-${tweetId}`}
            rows={3}
            maxLength={500}
            disabled={submitting}
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
            placeholder={
              category === 'portrait'
                ? '例如：图中第2张未经本人同意拍摄并公开发布，请协助处理...'
                : category === 'other'
                ? '请简要描述具体违规情况...'
                : '可补充具体违规位置或背景说明（选填）...'
            }
            className='w-full resize-none rounded-xl border border-light-border bg-main-sidebar-background px-3 py-2 text-sm text-light-primary outline-none transition focus:border-main-accent dark:border-dark-border dark:text-dark-primary'
          />
        </div>

        <div className='flex items-center justify-end gap-2.5 pt-1'>
          <button
            type='button'
            disabled={submitting}
            onClick={handleClose}
            className='rounded-full border border-light-border px-4 py-2 text-xs font-bold text-light-primary transition hover:bg-light-primary/5 disabled:opacity-50 dark:border-dark-border dark:text-dark-primary'
          >
            取消
          </button>
          <button
            type='submit'
            disabled={submitting}
            className='inline-flex items-center gap-1.5 rounded-full bg-rose-500 px-5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-rose-600 disabled:opacity-60 cursor-pointer'
          >
            {submitting ? (
              <>
                <HeroIcon iconName='ArrowPathIcon' className='h-3.5 w-3.5 animate-spin' />
                <span>AI 审核与推送中...</span>
              </>
            ) : (
              <span>提交举报</span>
            )}
          </button>
        </div>
      </form>
    </dialog>
  );
}
