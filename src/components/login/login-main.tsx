import { useState } from 'react';
import { useRouter } from 'next/router';
import { Button } from '@components/ui/button';
import { AuthModal } from '@components/modal/auth-modal';
import { useAuth } from '@lib/context/auth-context';

export function XBrandIcon({ className }: { className?: string }): JSX.Element {
  return (
    <svg className={className ?? 'h-8 w-8 fill-current'} viewBox='0 0 256 256' aria-hidden='true'>
      <g>
        <path d='M64 88c0-26.5 21.5-48 48-48h32c26.5 0 48 21.5 48 48v44c0 26.5-21.5 48-48 48h-22l-30 28v-28h-4c-13.3 0-24-10.7-24-24V88zm34 12a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm30 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24zm30 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24z' />
      </g>
    </svg>
  );
}

interface LoginMainProps {
  reviewMode?: boolean;
}

export function LoginMain({ reviewMode = true }: LoginMainProps): JSX.Element {
  const router = useRouter();
  const { login } = useAuth();
  const [modalOpen, setModalOpen] = useState(false);
  const [authView, setAuthView] = useState<'login' | 'register'>('login');

  // 纯净内部登录表单状态
  const [accountOrUid, setAccountOrUid] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const openAuth = (view: 'login' | 'register') => {
    setAuthView(reviewMode ? 'login' : view);
    setModalOpen(true);
  };

  const handleCleanLoginSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setErrorMsg(null);
    const trimmed = accountOrUid.trim();
    if (!trimmed) {
      setErrorMsg('请输入成员账号或 8 位数字 UID');
      return;
    }
    if (!password) {
      setErrorMsg('请输入登录密码');
      return;
    }
    setSubmitting(true);
    try {
      await login(trimmed, password);
      await router.replace('/home');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '账号或密码不正确，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  // 过审防护模式：纯净居中的内部学习协作空间登录卡片（无注册按钮、无仿 X 左右分栏、无未登录 APK 直链）
  if (reviewMode) {
    return (
      <main className='flex min-h-screen items-center justify-center bg-[#F7F9FA] px-4 py-12 text-[#0F1419] dark:bg-[#0F1419] dark:text-[#E7E9EA]'>
        <div className='w-full max-w-md rounded-2xl border border-[#E1E8ED] bg-white p-7 shadow-lg sm:p-9 dark:border-[#2F3336] dark:bg-[#16181C]'>
          <div className='flex flex-col items-center text-center'>
            <div className='flex h-12 w-12 items-center justify-center rounded-xl bg-[#1D9BF0]/10 text-[#1D9BF0]'>
              <XBrandIcon className='h-7 w-7 fill-current' />
            </div>
            <h1 className='mt-4 text-xl font-extrabold tracking-tight sm:text-2xl'>
              JW 学习交流空间
            </h1>
            <p className='mt-1.5 text-xs leading-relaxed text-[#536471] dark:text-[#8B98A5]'>
              内部成员知识整理与课程笔记空间，请使用已有账号登录
            </p>
          </div>

          <form onSubmit={(e) => void handleCleanLoginSubmit(e)} className='mt-6 flex flex-col gap-4'>
            {errorMsg && (
              <div className='rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-xs font-medium text-red-600 dark:text-red-400'>
                {errorMsg}
              </div>
            )}

            <div className='flex flex-col gap-1.5'>
              <label
                htmlFor='jw-internal-account'
                className='text-xs font-semibold text-[#536471] dark:text-[#8B98A5]'
              >
                成员账号 / 8 位 UID
              </label>
              <input
                id='jw-internal-account'
                type='text'
                autoComplete='username'
                value={accountOrUid}
                onChange={(e) => {
                  setAccountOrUid(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder='请输入已有成员账号或 UID'
                className='w-full rounded-xl border border-[#CFD9DE] bg-transparent px-3.5 py-2.5 text-sm outline-none transition focus:border-[#1D9BF0] dark:border-[#38444D]'
              />
            </div>

            <div className='flex flex-col gap-1.5'>
              <label
                htmlFor='jw-internal-password'
                className='text-xs font-semibold text-[#536471] dark:text-[#8B98A5]'
              >
                登录密码
              </label>
              <input
                id='jw-internal-password'
                type='password'
                autoComplete='current-password'
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder='请输入登录密码'
                className='w-full rounded-xl border border-[#CFD9DE] bg-transparent px-3.5 py-2.5 text-sm outline-none transition focus:border-[#1D9BF0] dark:border-[#38444D]'
              />
            </div>

            <button
              type='submit'
              disabled={submitting}
              className='mt-2 flex w-full items-center justify-center rounded-xl bg-[#1D9BF0] py-3 text-sm font-bold text-white shadow-sm transition hover:bg-[#1A8CD8] active:scale-[0.99] disabled:opacity-50'
            >
              {submitting ? '正在验证登录...' : '立即登录'}
            </button>
          </form>

          <p className='mt-6 text-center text-[11px] leading-relaxed text-[#8B98A5]'>
            当前仅面向已有内部成员开放访问，暂不提供外部自助注册。
          </p>
        </div>
      </main>
    );
  }

  // 原版开放模式（在管理员控制台点击「一键恢复原版开放模式」后立即呈现）
  return (
    <>
      <AuthModal
        open={modalOpen}
        initialView={authView}
        closeModal={() => setModalOpen(false)}
      />

      <main className='grid min-h-screen lg:grid-cols-[1fr,45vw] text-light-primary dark:text-dark-primary bg-main-background'>
        <div className='relative hidden items-center justify-center lg:flex bg-light-primary/5 dark:bg-white/5 border-r border-light-border dark:border-[#2F3336]'>
          <XBrandIcon className='h-80 w-80 text-light-primary dark:text-white' />
        </div>

        <div className='flex flex-col items-center justify-center gap-8 p-8 lg:items-start lg:p-16'>
          <div className='self-center lg:self-auto text-light-primary dark:text-white'>
            <XBrandIcon className='h-10 w-10 lg:h-12 lg:w-12 fill-current' />
          </div>

          <div className='flex max-w-sm flex-col gap-3.5 font-twitter-chirp-extended lg:max-w-md lg:gap-5 text-center lg:text-left'>
            <h1 className='text-4xl font-black tracking-tight lg:text-6xl'>
              Campus Forum
            </h1>
            <h2 className='text-xl font-bold lg:text-3xl text-[#536471] dark:text-[#71767B]'>
              Campus Forum · 此刻正在发生
            </h2>
            <p className='text-xs sm:text-sm font-normal leading-relaxed text-[#536471] dark:text-[#71767B]'>
              校园动态、表白墙、社团广场、端到端加密私信与实用校园工具，即刻加入Campus Forum。
            </p>
          </div>

          <div className='flex w-full max-w-xs flex-col gap-5'>
            <div className='grid gap-3 font-bold'>
              <Button
                className='w-full rounded-full bg-light-primary py-3 font-bold text-white transition hover:opacity-90 active:scale-[0.99] dark:bg-white dark:text-black shadow-sm'
                onClick={() => openAuth('register')}
              >
                创建校园账号
              </Button>

              <div className='grid w-full grid-cols-[1fr,auto,1fr] items-center gap-3 my-1.5'>
                <i className='border-b border-light-border dark:border-[#2F3336]' />
                <span className='text-xs text-[#536471] dark:text-[#71767B] uppercase tracking-wider font-semibold'>
                  或者
                </span>
                <i className='border-b border-light-border dark:border-[#2F3336]' />
              </div>

              <div className='flex flex-col gap-2'>
                <p className='text-sm font-bold text-light-primary dark:text-dark-primary'>
                  已有校园账号？
                </p>
                <Button
                  className='w-full rounded-full border border-light-border dark:border-[#536471] bg-transparent py-3 font-bold text-light-primary dark:text-white transition hover:bg-light-primary/5 dark:hover:bg-white/5 active:scale-[0.99]'
                  onClick={() => openAuth('login')}
                >
                  登录现有账号
                </Button>
              </div>

              <p className='mt-2 text-center lg:text-left text-xs font-normal text-[#536471] dark:text-[#71767B] leading-relaxed'>
                注册即表示同意《Campus Forum服务协议》与《端到端加密隐私政策》，你的通信数据受本地 Web Crypto 密钥原生保护。
              </p>

              <a
                href='/JW.apk?v=1.4.0'
                download='JW.apk'
                className='mt-2 flex w-full items-center justify-center gap-2 rounded-full border border-light-border dark:border-[#2F3336] bg-light-primary/[0.03] dark:bg-white/[0.04] py-2.5 text-xs font-bold text-light-primary dark:text-white transition hover:bg-light-primary/10 dark:hover:bg-white/10'
              >
                <span>📲 下载 Campus Forum安卓客户端 (APK)</span>
              </a>
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
