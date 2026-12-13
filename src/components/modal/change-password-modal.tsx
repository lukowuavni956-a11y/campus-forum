import { useState } from 'react';
import { toast } from 'react-hot-toast';
import { useAuth, persistClientAuthSession } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
import { HeroIcon } from '@components/ui/hero-icon';
import { Button } from '@components/ui/button';
import type { FormEvent } from 'react';

type ChangePasswordModalProps = {
  closeModal: () => void;
};

export function ChangePasswordModal({
  closeModal
}: ChangePasswordModalProps): JSX.Element {
  const { user } = useAuth();
  const { isZh } = useI18n();

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showOld, setShowOld] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    if (!oldPassword) {
      toast.error(isZh ? '请输入当前原密码' : 'Please enter your current password');
      return;
    }
    if (newPassword.length < 6 || newPassword.length > 64) {
      toast.error(
        isZh
          ? '新密码长度需在 6 到 64 个字符之间'
          : 'New password must be 6-64 characters'
      );
      return;
    }
    if (newPassword === oldPassword) {
      toast.error(
        isZh
          ? '新密码不能与原密码相同'
          : 'New password must be different from old password'
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error(
        isZh
          ? '两次输入的新密码不一致'
          : 'New password and confirmation do not match'
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          oldPassword,
          newPassword
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(
          data.error ||
            (isZh ? '密码修改失败，请检查原密码' : 'Failed to change password')
        );
        return;
      }

      if (data.token && user) {
        persistClientAuthSession(user, data.token);
      }

      toast.success(
        data.message ||
          (isZh
            ? '密码修改成功，除当前设备外的所有其他登录设备已强制下线'
            : 'Password updated. All other devices have been logged out.')
      );
      closeModal();
    } catch {
      toast.error(isZh ? '网络错误，请稍后重试' : 'Network error, please try again');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className='flex flex-col gap-4 text-light-primary dark:text-dark-primary'>
      <div className='flex items-center justify-between border-b border-light-border pb-3 dark:border-dark-border'>
        <div className='flex items-center gap-2.5'>
          <div className='flex h-9 w-9 items-center justify-center rounded-full bg-main-accent/10 text-main-accent'>
            <HeroIcon className='h-5 w-5' iconName='KeyIcon' />
          </div>
          <div>
            <h2 className='text-lg font-bold leading-tight'>
              {isZh ? '修改登录密码' : 'Change Password'}
            </h2>
            <p className='text-xs text-light-secondary dark:text-dark-secondary'>
              {isZh
                ? '修改密码后，除当前设备外的所有其他登录设备将被立即踢下线'
                : 'Changing your password will immediately sign out all other devices'}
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

      <form onSubmit={handleSubmit} className='flex flex-col gap-3.5'>
        <div className='flex flex-col gap-1.5'>
          <label className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
            {isZh ? '当前原密码' : 'Current Password'}
          </label>
          <div className='relative'>
            <input
              type={showOld ? 'text' : 'password'}
              value={oldPassword}
              onChange={(e) => setOldPassword(e.target.value)}
              placeholder={isZh ? '请输入当前密码' : 'Enter current password'}
              autoComplete='current-password'
              className='w-full rounded-xl border border-light-border bg-transparent px-3.5 py-2.5 pr-10 text-sm text-light-primary outline-none transition focus:border-main-accent dark:border-dark-border dark:text-dark-primary'
            />
            <button
              type='button'
              onClick={() => setShowOld((v) => !v)}
              className='absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-light-secondary hover:text-light-primary dark:text-dark-secondary dark:hover:text-dark-primary'
            >
              {showOld ? (isZh ? '隐藏' : 'Hide') : isZh ? '显示' : 'Show'}
            </button>
          </div>
        </div>

        <div className='flex flex-col gap-1.5'>
          <label className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
            {isZh ? '新密码 (6-64位)' : 'New Password (6-64 chars)'}
          </label>
          <div className='relative'>
            <input
              type={showNew ? 'text' : 'password'}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={isZh ? '请输入新密码（至少 6 位）' : 'At least 6 characters'}
              autoComplete='new-password'
              className='w-full rounded-xl border border-light-border bg-transparent px-3.5 py-2.5 pr-10 text-sm text-light-primary outline-none transition focus:border-main-accent dark:border-dark-border dark:text-dark-primary'
            />
            <button
              type='button'
              onClick={() => setShowNew((v) => !v)}
              className='absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-light-secondary hover:text-light-primary dark:text-dark-secondary dark:hover:text-dark-primary'
            >
              {showNew ? (isZh ? '隐藏' : 'Hide') : isZh ? '显示' : 'Show'}
            </button>
          </div>
        </div>

        <div className='flex flex-col gap-1.5'>
          <label className='text-xs font-bold text-light-secondary dark:text-dark-secondary'>
            {isZh ? '确认新密码' : 'Confirm New Password'}
          </label>
          <input
            type={showNew ? 'text' : 'password'}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder={isZh ? '请再次输入新密码' : 'Re-enter new password'}
            autoComplete='new-password'
            className='w-full rounded-xl border border-light-border bg-transparent px-3.5 py-2.5 text-sm text-light-primary outline-none transition focus:border-main-accent dark:border-dark-border dark:text-dark-primary'
          />
        </div>

        <div className='rounded-xl bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-600 dark:text-amber-400'>
          {isZh
            ? '安全提示：确认修改后，当前设备将保持登录状态，其他手机、电脑或浏览器上的登录会话将立即失效并自动退出。'
            : 'Security notice: Your current device will remain signed in, while all other phones, computers, or browsers will be signed out immediately.'}
        </div>

        <div className='mt-2 flex items-center justify-end gap-2.5'>
          <Button
            type='button'
            onClick={closeModal}
            className='rounded-full border border-light-line-reply px-4 py-2 text-sm font-bold text-light-primary hover:bg-light-primary/10 dark:border-light-secondary dark:text-dark-primary dark:hover:bg-dark-primary/10'
          >
            {isZh ? '取消' : 'Cancel'}
          </Button>
          <Button
            type='submit'
            disabled={submitting}
            className='rounded-full bg-main-accent px-5 py-2 text-sm font-bold text-white transition hover:brightness-90 disabled:opacity-50'
          >
            {submitting
              ? isZh
                ? '正在更新...'
                : 'Updating...'
              : isZh
              ? '确认修改并踢出其他设备'
              : 'Update & Sign Out Others'}
          </Button>
        </div>
      </form>
    </div>
  );
}
