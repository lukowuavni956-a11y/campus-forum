import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useAuth } from '@lib/context/auth-context';
import { HeroIcon } from '@components/ui/hero-icon';
import { RegisterStep1 } from './register-step1';
import { RegisterStep2 } from './register-step2';
import type { Step1FormData } from './register-step1';
import type { Step2FormData } from './register-step2';

interface RegisterModalContentProps {
  onSwitchToLogin: () => void;
  onSuccess: () => void;
  onClose: () => void;
}

export function XLogo({ className }: { className?: string }): JSX.Element {
  return (
    <svg className={className ?? 'h-8 w-8 fill-current'} viewBox='0 0 256 256' aria-hidden='true'>
      <g>
        <path d='M64 88c0-26.5 21.5-48 48-48h32c26.5 0 48 21.5 48 48v44c0 26.5-21.5 48-48 48h-22l-30 28v-28h-4c-13.3 0-24-10.7-24-24V88zm34 12a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm30 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm30 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24z' />
      </g>
    </svg>
  );
}

const slideVariants = {
  enter: (direction: number) => ({
    x: direction > 0 ? 280 : -280,
    opacity: 0,
    scale: 0.98
  }),
  center: {
    x: 0,
    opacity: 1,
    scale: 1,
    transition: {
      x: { type: 'spring', stiffness: 350, damping: 32 },
      opacity: { duration: 0.22 },
      scale: { duration: 0.2 }
    }
  },
  exit: (direction: number) => ({
    x: direction < 0 ? 280 : -280,
    opacity: 0,
    scale: 0.98,
    transition: {
      x: { type: 'spring', stiffness: 350, damping: 32 },
      opacity: { duration: 0.18 },
      scale: { duration: 0.18 }
    }
  })
};

export function RegisterModalContent({
  onSwitchToLogin,
  onSuccess,
  onClose
}: RegisterModalContentProps): JSX.Element {
  const { refreshUser } = useAuth();
  const [step, setStep] = useState<1 | 2>(1);
  const [direction, setDirection] = useState<number>(1);

  // 状态暂存池：保证在步骤切换时不丢失任何已填写数据
  const [step1Data, setStep1Data] = useState<Step1FormData>({
    account: '',
    password: '',
    nickname: '',
    avatar: '',
    step1Token: null,
    assignedUid: null,
    handle: null
  });

  const [step2Data, setStep2Data] = useState<Step2FormData>({
    avatar: '',
    bannerUrl: '',
    bio: '',
    gender: '',
    birthday: '',
    grade: '',
    className: ''
  });

  const handleStep1Next = (data: Step1FormData): void => {
    setStep1Data(data);
    if (data.parsedStudent) {
      setStep2Data((prev) => ({
        ...prev,
        grade: prev.grade || data.parsedStudent?.grade || '',
        className: prev.className || data.parsedStudent?.className || ''
      }));
    }
    setDirection(1);
    setStep(2);
  };

  const handleStep2Back = (): void => {
    setDirection(-1);
    setStep(1);
  };

  const handleInvalidateStep1 = (): void => {
    setStep1Data((prev) => ({
      ...prev,
      step1Token: null,
      assignedUid: null,
      handle: null
    }));
  };

  const handleRegistrationComplete = async (): Promise<void> => {
    await refreshUser();
    onSuccess();
  };

  return (
    <div className='flex flex-col w-full max-w-lg'>
      {/* 顶部操作条 */}
      <div className='flex items-center justify-between pb-3'>
        <div className='w-9'>
          {step === 2 ? (
            <button
              type='button'
              onClick={handleStep2Back}
              className='flex h-9 w-9 items-center justify-center rounded-full text-light-primary hover:bg-light-primary/10 dark:text-dark-primary dark:hover:bg-white/10 transition'
              aria-label='返回第一步'
            >
              <HeroIcon className='h-5 w-5' iconName='ArrowLeftIcon' />
            </button>
          ) : (
            <button
              type='button'
              onClick={onClose}
              className='flex h-9 w-9 items-center justify-center rounded-full text-light-primary hover:bg-light-primary/10 dark:text-dark-primary dark:hover:bg-white/10 transition'
              aria-label='关闭'
            >
              <HeroIcon className='h-5 w-5' iconName='XMarkIcon' />
            </button>
          )}
        </div>

        <div className='text-light-primary dark:text-dark-primary'>
          <XLogo className='h-7 w-7 fill-current' />
        </div>

        <div className='w-12 text-right'>
          <span className='rounded-full bg-light-primary/5 dark:bg-white/10 px-2.5 py-1 text-xs font-bold text-[#536471] dark:text-[#71767B]'>
            {step} / 2
          </span>
        </div>
      </div>

      {/* 滑动表单容器（增加 px-1 防止输入框聚焦边框被 overflow-hidden 裁剪） */}
      <div className='relative overflow-hidden px-1 pt-1 pb-2'>
        <AnimatePresence initial={false} custom={direction} mode='wait'>
          {step === 1 ? (
            <motion.div
              key='step-1'
              custom={direction}
              variants={slideVariants}
              initial='enter'
              animate='center'
              exit='exit'
              className='w-full'
            >
              <RegisterStep1
                initialData={step1Data}
                onNext={handleStep1Next}
                onSwitchToLogin={onSwitchToLogin}
              />
            </motion.div>
          ) : (
            <motion.div
              key='step-2'
              custom={direction}
              variants={slideVariants}
              initial='enter'
              animate='center'
              exit='exit'
              className='w-full'
            >
              <RegisterStep2
                step1Data={step1Data}
                initialData={step2Data}
                onUpdateData={setStep2Data}
                onBack={handleStep2Back}
                onInvalidateStep1={handleInvalidateStep1}
                onSuccess={(): void => {
                  void handleRegistrationComplete();
                }}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
