// src/components/modal/ai-phone-binding-modal.tsx
// 未绑定手机号时调用 AI 服务的全局拦截弹窗（支持一键直接跳转到设置页手机绑定卡片）
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { useI18n } from '@lib/i18n';
import { HeroIcon } from '@components/ui/hero-icon';
import {
  AI_PHONE_BIND_MODAL_EVENT,
  useAiQuotaRealtime,
  type AiPhoneModalDetail
} from '@lib/hooks/useAiQuotaRealtime';
import { PHONE_BINDING_OPEN_EVENT } from '@components/settings/phone-binding-section';

export function AiPhoneBindingModal(): JSX.Element {
  const router = useRouter();
  const { locale } = useI18n();
  const isZh = locale === 'zh';
  const { quota } = useAiQuotaRealtime();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [customReason, setCustomReason] = useState<string>('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = (): void => {
      dialog.returnValue = '';
      setCustomReason('');
    };
    dialog.addEventListener('close', handleClose);

    // Safari 兼容：当浏览器尚不支持 closedby="any" 时，仅在按下与抬起均位于弹窗外侧时关闭
    const supportsClosedBy = 'closedBy' in HTMLDialogElement.prototype;
    let pressedOutside = false;

    const isOutside = (e: PointerEvent): boolean => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    const onPointerDown = (e: PointerEvent): void => {
      if (!dialog.open) return;
      pressedOutside = isOutside(e);
    };

    const onPointerUp = (e: PointerEvent): void => {
      if (pressedOutside && isOutside(e)) {
        dialog.close('dismiss');
      }
      pressedOutside = false;
    };

    if (!supportsClosedBy) {
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      if (!supportsClosedBy) {
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      }
    };
  }, []);

  useEffect(() => {
    const handleOpenRequest = (evt: Event): void => {
      const customEvt = evt as CustomEvent<AiPhoneModalDetail>;
      if (customEvt.detail?.reason) {
        setCustomReason(customEvt.detail.reason);
      }
      const dialog = dialogRef.current;
      if (dialog && !dialog.open) {
        dialog.showModal();
      }
    };

    window.addEventListener(AI_PHONE_BIND_MODAL_EVENT, handleOpenRequest);
    return () => {
      window.removeEventListener(AI_PHONE_BIND_MODAL_EVENT, handleOpenRequest);
    };
  }, []);

  const handleJumpToBind = (): void => {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close('jump');
    }
    void router.push('/settings?tab=phone').then(() => {
      window.setTimeout(() => {
        window.dispatchEvent(new Event(PHONE_BINDING_OPEN_EVENT));
      }, 150);
    });
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby='xcampus-ai-phone-modal-title'
      // @ts-ignore HTML Living Standard closedby attribute
      closedby='any'
      className='xcampus-modal-dialog m-auto w-[calc(100vw-2rem)] max-w-md rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] bg-white dark:bg-[#16181C] p-0 text-[#0F1419] dark:text-[#E7E9EA] shadow-2xl'
    >
      <div className='p-5 sm:p-6 space-y-4'>
        <div className='flex items-start justify-between gap-3'>
          <div className='flex items-center gap-3'>
            <div className='flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400'>
              <HeroIcon iconName='DevicePhoneMobileIcon' className='h-6 w-6' />
            </div>
            <div>
              <h2
                id='xcampus-ai-phone-modal-title'
                className='text-base sm:text-lg font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'
              >
                {isZh ? '使用 Campus Study 需先绑定手机号' : 'Phone Verification Required for Campus Study'}
              </h2>
              <p className='text-xs text-[#536471] dark:text-[#71767B] mt-0.5'>
                {isZh ? '校园论坛其他功能（含 @jw）无需绑定也可正常使用' : 'All Campus Forum features work without binding'}
              </p>
            </div>
          </div>

          <form method='dialog'>
            <button
              type='submit'
              value='close'
              aria-label={isZh ? '关闭弹窗' : 'Close dialog'}
              className='rounded-full p-1.5 text-[#536471] hover:bg-[#EFF3F4] dark:text-[#71767B] dark:hover:bg-[#2F3336] transition'
            >
              <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
            </button>
          </form>
        </div>

        <div className='rounded-xl border border-amber-500/25 bg-amber-500/[0.07] px-3.5 py-3 text-xs sm:text-[13px] leading-relaxed text-[#0F1419] dark:text-[#E7E9EA]'>
          {customReason ||
            (isZh
              ? '使用 Campus Study 学习工作台前，请先绑定本人手机号。浏览帖子、发布动态、评论互动、同学私信以及论坛内的 @jw 均无需绑定。'
              : 'Please bind your mobile number before using Campus Study. All Campus Forum features (including @jw) do not require a phone number.')}
        </div>

        {quota && (
          <div className='flex items-center justify-between rounded-xl bg-[#F7F9F9] dark:bg-black/50 px-3.5 py-2.5 text-xs'>
            <span className='text-[#536471] dark:text-[#71767B]'>
              {isZh ? `绑定后即享额度（${quota.tierLabelZh}）` : `Weekly quota after binding (${quota.tierLabelEn})`}
            </span>
            <span className='font-mono font-extrabold text-[#00BA7C]'>
              ${quota.limitFormatted} / {isZh ? '周' : 'wk'}
            </span>
          </div>
        )}

        <div className='flex items-center justify-end gap-2.5 pt-1'>
          <form method='dialog'>
            <button
              type='submit'
              value='cancel'
              className='min-h-[42px] rounded-full border border-[#CFD9DE] dark:border-[#536471] px-4 py-2 text-xs sm:text-sm font-bold text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4] dark:hover:bg-[#2F3336] transition'
            >
              {isZh ? '暂不绑定' : 'Later'}
            </button>
          </form>
          <button
            type='button'
            autoFocus
            onClick={handleJumpToBind}
            className='min-h-[42px] inline-flex items-center gap-1.5 rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-5 py-2 text-xs sm:text-sm font-bold text-white shadow-xs transition active:scale-[0.98]'
          >
            <span>{isZh ? '立即去绑定手机号' : 'Bind Phone Now'}</span>
            <HeroIcon iconName='ArrowRightIcon' className='h-4 w-4' />
          </button>
        </div>
      </div>
    </dialog>
  );
}
