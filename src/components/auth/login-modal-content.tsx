import { useState } from 'react';
import { motion } from 'framer-motion';
import { useAuth } from '@lib/context/auth-context';
import { HeroIcon } from '@components/ui/hero-icon';
import { FloatingInput } from './floating-input';
import { XLogo } from './register-modal-content';

interface LoginModalContentProps {
  allowRegister?: boolean;
  onSwitchToRegister: () => void;
  onSuccess: () => void;
  onClose: () => void;
}

export function LoginModalContent({
  allowRegister = true,
  onSwitchToRegister,
  onSuccess,
  onClose
}: LoginModalContentProps): JSX.Element {
  const { login } = useAuth();
  const [accountOrUid, setAccountOrUid] = useState('');
  const [password, setPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [shake, setShake] = useState(false);

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setErrorMsg(undefined);

    const trimmedIdentifier = accountOrUid.trim();
    if (!trimmedIdentifier) {
      setErrorMsg('请输入你的登录账号或 8 位学号 UID');
      triggerShake();
      return;
    }

    if (!password) {
      setErrorMsg('请输入登录密码');
      triggerShake();
      return;
    }

    setLoading(true);

    try {
      await login(trimmedIdentifier, password);
      onSuccess();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '账号或密码错误，请核对后重试';
      setErrorMsg(msg);
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  const triggerShake = (): void => {
    setShake(true);
    setTimeout(() => setShake(false), 400);
  };

  return (
    <div className='flex flex-col w-full max-w-lg'>
      {/* 顶部操作条 */}
      <div className='flex items-center justify-between pb-4'>
        <button
          type='button'
          onClick={onClose}
          className='flex h-9 w-9 items-center justify-center rounded-full text-light-primary hover:bg-light-primary/10 dark:text-dark-primary dark:hover:bg-white/10 transition'
          aria-label='关闭'
        >
          <HeroIcon className='h-5 w-5' iconName='XMarkIcon' />
        </button>

        <div className='text-light-primary dark:text-dark-primary'>
          <XLogo className='h-7 w-7 fill-current' />
        </div>

        <div className='w-9' />
      </div>

      <motion.form
        onSubmit={handleSubmit}
        animate={shake ? { x: [-8, 8, -6, 6, -3, 3, 0] } : {}}
        transition={{ duration: 0.35 }}
        className='flex flex-col gap-5 pt-2'
      >
        <div className='flex flex-col gap-1'>
          <h2 className='text-2xl font-black tracking-tight text-light-primary dark:text-dark-primary'>
            登录 JW
          </h2>
          <p className='text-sm text-[#536471] dark:text-[#71767B]'>
            支持使用注册账号或自动生成的 8 位纯数字学号 (UID) 配合密码快捷登录。
          </p>
        </div>

        {errorMsg && (
          <div className='rounded-lg bg-accent-red/10 p-3 text-sm text-accent-red font-medium'>
            {errorMsg}
          </div>
        )}

        {/* 账号或 8 位 UID 输入 */}
        <FloatingInput
          id='login-account-or-uid'
          label='账号或 8 位数字学号 (UID)'
          value={accountOrUid}
          onChange={(e) => {
            setAccountOrUid(e.target.value);
            if (errorMsg) setErrorMsg(undefined);
          }}
          autoFocus
        />

        {/* 密码输入 */}
        <FloatingInput
          id='login-password'
          label='密码'
          type='password'
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (errorMsg) setErrorMsg(undefined);
          }}
        />

        {/* 提交登录按钮 */}
        <div className='mt-2 flex flex-col gap-4'>
          <button
            type='submit'
            disabled={loading}
            className='flex w-full items-center justify-center rounded-full bg-light-primary py-3 text-base font-bold text-white transition hover:opacity-90 active:scale-[0.99] disabled:opacity-50 dark:bg-white dark:text-black'
          >
            {loading ? (
              <div className='h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent' />
            ) : (
              '登录 (Sign In)'
            )}
          </button>

          {allowRegister && (
            <div className='flex items-center justify-center gap-1 text-sm text-[#536471] dark:text-[#71767B]'>
              <span>还没有校园账号？</span>
              <button
                type='button'
                onClick={onSwitchToRegister}
                className='font-bold text-main-accent hover:underline'
              >
                立即注册
              </button>
            </div>
          )}
        </div>
      </motion.form>
    </div>
  );
}
