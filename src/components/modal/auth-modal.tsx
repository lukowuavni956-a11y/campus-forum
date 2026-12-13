import { useState, useEffect } from 'react';
import { LoginModalContent } from '@components/auth/login-modal-content';
import { RegisterModalContent } from '@components/auth/register-modal-content';
import { Modal } from './modal';

export type AuthModalProps = {
  open: boolean;
  initialView?: 'login' | 'register';
  closeModal: () => void;
};

export function AuthModal({
  open,
  initialView = 'login',
  closeModal
}: AuthModalProps): JSX.Element {
  const [view, setView] = useState<'login' | 'register'>(initialView);
  const [reviewMode, setReviewMode] = useState<boolean>(true);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch('/api/site-mode', { credentials: 'include' })
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && typeof d?.reviewMode === 'boolean') {
          setReviewMode(d.reviewMode);
          if (d.reviewMode) {
            setView('login');
          } else {
            setView(initialView);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setView('login');
      });
    return () => {
      cancelled = true;
    };
  }, [open, initialView]);

  return (
    <Modal
      open={open}
      closeModal={closeModal}
      className='flex items-center justify-center p-3 sm:p-4'
      modalClassName='w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl bg-main-background text-light-primary dark:text-dark-primary shadow-2xl border border-light-border dark:border-[#2F3336] p-5 sm:p-8'
    >
      {view === 'login' || reviewMode ? (
        <LoginModalContent
          allowRegister={!reviewMode}
          onSwitchToRegister={() => {
            if (!reviewMode) setView('register');
          }}
          onSuccess={closeModal}
          onClose={closeModal}
        />
      ) : (
        <RegisterModalContent
          onSwitchToLogin={() => setView('login')}
          onSuccess={closeModal}
          onClose={closeModal}
        />
      )}
    </Modal>
  );
}
