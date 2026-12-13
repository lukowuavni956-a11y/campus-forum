// src/components/chat/e2ee-pin-gate.tsx
import { useState, useRef, useEffect } from 'react';
import { toast } from 'react-hot-toast';
import { HeroIcon } from '@components/ui/hero-icon';
import { Button } from '@components/ui/button';
import {
  getLocalKeyRecord,
  saveLocalKeyRecord,
  removeLocalKeyRecord,
  loadActiveCryptoKeys,
  generateEcdhKeypair,
  exportPublicKey,
  exportPrivateKey,
  calculateFingerprint,
  encryptPrivateKeyWithPin,
  unlockPinVaultFromServer,
  setPinSessionUnlocked
} from '@lib/client/crypto';
import type { HistoricalKeyPairEntry } from '@lib/client/crypto';
import { clearE2EEMemoryCaches } from '@lib/client/useE2EEMessaging';

export interface PinVaultServerState {
  pinEnabled?: boolean;
  hasPin: boolean;
  pinLocked?: boolean;
  lockedUntil?: number;
  retryAfterSeconds?: number;
  salt: string | null;
  iv: string | null;
  encryptedPrivateKey: string | null;
  autoPrivateKey?: string | null;
  previousKeys?: HistoricalKeyPairEntry[];
  publicKey: string | null;
  publicKeyFingerprint: string | null;
}

interface E2EEPinGateProps {
  uid: string;
  account?: string;
  vaultState: PinVaultServerState;
  onUnlocked: () => void;
  forceSetupMode?: boolean;
  onCancelModal?: () => void;
}

function SixDigitPinBoxes({
  value,
  onChange,
  disabled,
  autoFocus
}: {
  value: string;
  onChange: (val: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
}): JSX.Element {
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] || '');

  useEffect(() => {
    if (autoFocus && inputRefs.current[0]) {
      inputRefs.current[0].focus();
    }
  }, [autoFocus]);

  const handleDigitChange = (index: number, raw: string) => {
    const clean = raw.replace(/\D/g, '');
    if (!clean) {
      const next = digits.slice();
      next[index] = '';
      onChange(next.join(''));
      return;
    }

    // 支持一次性粘贴多位数字
    if (clean.length > 1) {
      const merged = (value.slice(0, index) + clean).slice(0, 6);
      onChange(merged);
      const focusIdx = Math.min(merged.length, 5);
      inputRefs.current[focusIdx]?.focus();
      return;
    }

    const next = digits.slice();
    next[index] = clean[0];
    const joined = next.join('');
    onChange(joined);

    if (index < 5 && clean[0]) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      const next = digits.slice();
      next[index - 1] = '';
      onChange(next.join(''));
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  return (
    <div className='flex items-center justify-center gap-2 sm:gap-3'>
      {digits.map((digit, idx) => (
        <input
          key={idx}
          ref={(el) => {
            inputRefs.current[idx] = el;
          }}
          type='password'
          inputMode='numeric'
          pattern='[0-9]*'
          maxLength={6}
          disabled={disabled}
          value={digit}
          onChange={(e) => handleDigitChange(idx, e.target.value)}
          onKeyDown={(e) => handleKeyDown(idx, e)}
          aria-label={`PIN digit ${idx + 1}`}
          className='h-12 w-10 sm:h-14 sm:w-12 rounded-xl border-2 border-light-border dark:border-dark-border 
                     bg-main-sidebar-background text-center text-xl font-bold text-light-primary dark:text-dark-primary
                     focus:border-main-accent focus:outline-none focus:ring-2 focus:ring-main-accent/20 transition-all'
        />
      ))}
    </div>
  );
}

export function E2EEPinGate({
  uid,
  account,
  vaultState,
  onUnlocked,
  forceSetupMode = false,
  onCancelModal
}: E2EEPinGateProps): JSX.Element {
  const [mode, setMode] = useState<'setup' | 'unlock' | 'reset'>(
    forceSetupMode || !vaultState.hasPin ? 'setup' : 'unlock'
  );
  const [pin, setPin] = useState<string>('');
  const [confirmPin, setConfirmPin] = useState<string>('');
  const [resetPassword, setResetPassword] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(() =>
    vaultState.pinLocked && vaultState.retryAfterSeconds
      ? `PIN 验证失败次数过多，请 ${vaultState.retryAfterSeconds} 秒后再试`
      : null
  );

  const handleSetupSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMsg(null);

    if (!/^\d{6}$/.test(pin)) {
      setErrorMsg('请输入完整的 6 位数字 PIN 码');
      return;
    }
    if (pin !== confirmPin) {
      setErrorMsg('两次输入的 PIN 码不一致，请重新确认');
      return;
    }

    setSubmitting(true);
    try {
      let record = getLocalKeyRecord(uid);
      if (!record || !record.privateKeyPkcs8 || !record.publicKey) {
        const pair = await generateEcdhKeypair();
        const [pubKey, privKey] = await Promise.all([
          exportPublicKey(pair.publicKey),
          exportPrivateKey(pair.privateKey)
        ]);
        const fp = await calculateFingerprint(pubKey);
        record = {
          version: 1,
          uid,
          account,
          publicKey: pubKey,
          publicKeyFingerprint: fp,
          privateKeyPkcs8: privKey,
          createdAt: Date.now()
        };
        saveLocalKeyRecord(record);
      }

      const encrypted = await encryptPrivateKeyWithPin(record.privateKeyPkcs8, pin);

      const res = await fetch('/api/users/e2ee-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: 'enable',
          pinHash: encrypted.pinHash,
          salt: encrypted.salt,
          iv: encrypted.iv,
          encryptedPrivateKey: encrypted.encryptedPrivateKey,
          publicKey: record.publicKey,
          publicKeyFingerprint: record.publicKeyFingerprint
        })
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '保存加密通信 PIN 码失败');
      }

      saveLocalKeyRecord(
        {
          version: 2,
          uid,
          account,
          publicKey: record.publicKey,
          publicKeyFingerprint: await calculateFingerprint(record.publicKey),
          privateKeyPkcs8: record.privateKeyPkcs8,
          previousKeys: [],
          createdAt: Date.now()
        },
        { replaceHistory: true }
      );
      await loadActiveCryptoKeys(uid);
      setPinSessionUnlocked(uid, true);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid } }));
        window.dispatchEvent(
          new CustomEvent('xcampus-pin-state-changed', { detail: { uid, pinEnabled: true } })
        );
      }
      toast.success('加密通信 PIN 码已开启');
      onUnlocked();
    } catch (err: any) {
      setErrorMsg(err.message || '设置 PIN 码失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * 忘记 PIN 码重置（严格清除旧私钥缓存、轮换全新 ECDH 密钥对，并使此前所有聊天记录消失）
   */
  const handleForgotReset = async (disableAfterReset: boolean) => {
    setErrorMsg(null);

    if (!resetPassword) {
      setErrorMsg('请输入当前登录密码进行二次身份确认');
      return;
    }

    if (!disableAfterReset) {
      if (!/^\d{6}$/.test(pin)) {
        setErrorMsg('请输入完整的 6 位新数字 PIN 码');
        return;
      }
      if (pin !== confirmPin) {
        setErrorMsg('两次输入的新 PIN 码不一致，请重新确认');
        return;
      }
    }

    const confirmed =
      typeof window === 'undefined' ||
      window.confirm(
        disableAfterReset
          ? '确认重置并关闭 PIN 码吗？\n\n重置后您之前的全部聊天记录将会消失（自动清空且不可恢复），并生成全新的加密通信密钥。'
          : '确认重置新 PIN 码吗？\n\n忘记原 PIN 码重置后，您之前的全部聊天记录将会消失（自动清空且不可恢复），并生成全新的加密通信密钥。'
      );
    if (!confirmed) return;

    setSubmitting(true);
    try {
      // 1. 生成全新的 ECDH P-256 密钥对（先校验服务端身份，成功后再删本地旧密钥）
      const pair = await generateEcdhKeypair();
      const [pubKey, privKey] = await Promise.all([
        exportPublicKey(pair.publicKey),
        exportPrivateKey(pair.privateKey)
      ]);
      const fp = await calculateFingerprint(pubKey);

      let payload: Record<string, unknown>;
      if (disableAfterReset) {
        payload = {
          action: 'reset_forgot_pin',
          disablePin: true,
          password: resetPassword,
          privateKeyPkcs8: privKey,
          publicKey: pubKey,
          publicKeyFingerprint: fp
        };
      } else {
        const encrypted = await encryptPrivateKeyWithPin(privKey, pin);
        payload = {
          action: 'reset_forgot_pin',
          disablePin: false,
          password: resetPassword,
          pinHash: encrypted.pinHash,
          salt: encrypted.salt,
          iv: encrypted.iv,
          encryptedPrivateKey: encrypted.encryptedPrivateKey,
          publicKey: pubKey,
          publicKeyFingerprint: fp
        };
      }

      const res = await fetch('/api/users/e2ee-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '重置 PIN 码失败');
      }

      // 2. 服务端确认通过并落库后，再彻底清除本地旧密钥与解密缓存
      removeLocalKeyRecord(uid);
      clearE2EEMemoryCaches();
      setResetPassword('');

      saveLocalKeyRecord(
        {
          version: 2,
          uid,
          account,
          publicKey: pubKey,
          publicKeyFingerprint: fp,
          privateKeyPkcs8: privKey,
          previousKeys: [],
          createdAt: Date.now()
        },
        { replaceHistory: true }
      );

      await loadActiveCryptoKeys(uid);
      setPinSessionUnlocked(uid, !disableAfterReset);

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('xcampus-chat-history-cleared', { detail: { uid } }));
        window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid } }));
        window.dispatchEvent(
          new CustomEvent('xcampus-pin-state-changed', {
            detail: { uid, pinEnabled: !disableAfterReset }
          })
        );
      }

      toast.success(
        disableAfterReset
          ? '已重置并关闭 PIN 码，原聊天记录已清空'
          : '已重置新 PIN 码，原聊天记录已清空'
      );
      onUnlocked();
    } catch (err: any) {
      setErrorMsg(err.message || '重置 PIN 码失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnlockSubmit = async (e?: React.FormEvent, pinOverride?: string) => {
    if (e) e.preventDefault();
    const targetPin = pinOverride ?? pin;
    setErrorMsg(null);

    if (!/^\d{6}$/.test(targetPin)) {
      setErrorMsg('请输入 6 位数字 PIN 码');
      return;
    }

    if (!vaultState.hasPin && !vaultState.pinEnabled) {
      onUnlocked();
      return;
    }

    setSubmitting(true);
    try {
      const unlocked = await unlockPinVaultFromServer(targetPin, vaultState.salt);

      const localRecord = getLocalKeyRecord(uid);
      const publicKey = unlocked.publicKey || vaultState.publicKey || localRecord?.publicKey || '';
      const publicKeyFingerprint = publicKey ? await calculateFingerprint(publicKey) : '';

      saveLocalKeyRecord(
        {
          version: 2,
          uid,
          account,
          publicKey,
          publicKeyFingerprint,
          privateKeyPkcs8: unlocked.privateKeyPkcs8,
          previousKeys: [],
          createdAt: Date.now()
        },
        { replaceHistory: true }
      );

      await loadActiveCryptoKeys(uid);
      setPinSessionUnlocked(uid, true);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid } }));
        window.dispatchEvent(
          new CustomEvent('xcampus-pin-state-changed', { detail: { uid, pinEnabled: true } })
        );
      }
      toast.success('端到端加密信道已解锁');
      onUnlocked();
    } catch (err: any) {
      setErrorMsg(err.message || 'PIN 码错误，请重新输入');
      setPin('');
    } finally {
      setSubmitting(false);
    }
  };

  // 当解锁模式下输入满 6 位数字自动提交解锁
  useEffect(() => {
    if (mode === 'unlock' && pin.length === 6 && !submitting) {
      void handleUnlockSubmit(undefined, pin);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin, mode]);

  return (
    <div className='flex flex-1 flex-col items-center justify-center p-6 min-h-[70vh]'>
      <div className='w-full max-w-md rounded-3xl border border-light-border dark:border-dark-border bg-main-background p-6 sm:p-8 shadow-xl space-y-6 text-center'>
        <div className='mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-light-primary/10 dark:bg-white/10 text-light-primary dark:text-white'>
          <HeroIcon iconName='LockClosedIcon' className='h-8 w-8' />
        </div>

        {mode === 'setup' && (
          <>
            <div className='space-y-2'>
              <h2 className='text-xl sm:text-2xl font-extrabold text-light-primary dark:text-dark-primary'>
                开启加密通信 PIN 码
              </h2>
              <p className='text-xs sm:text-sm text-light-secondary dark:text-dark-secondary leading-relaxed'>
                设置 <strong>6 位数字 PIN 码</strong> 后，进入私信需验证 PIN 码解锁；若忘记 PIN 码执行重置，历史聊天记录将被清空。
              </p>
            </div>

            <form onSubmit={handleSetupSubmit} className='space-y-5'>
              <div className='space-y-2'>
                <label className='block text-xs font-bold text-light-secondary dark:text-dark-secondary'>
                  设置 6 位数字 PIN 码
                </label>
                <SixDigitPinBoxes
                  value={pin}
                  onChange={setPin}
                  disabled={submitting}
                  autoFocus
                />
              </div>

              <div className='space-y-2'>
                <label className='block text-xs font-bold text-light-secondary dark:text-dark-secondary'>
                  再次输入确认 PIN 码
                </label>
                <SixDigitPinBoxes
                  value={confirmPin}
                  onChange={setConfirmPin}
                  disabled={submitting}
                />
              </div>

              {errorMsg && (
                <div className='rounded-xl bg-red-500/10 border border-red-500/20 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400'>
                  {errorMsg}
                </div>
              )}

              <div className='flex flex-col gap-2 pt-2'>
                <Button
                  type='submit'
                  disabled={submitting || pin.length !== 6 || confirmPin.length !== 6}
                  className='w-full rounded-full bg-[#0F1419] dark:bg-white py-3 text-sm font-bold text-white dark:text-black hover:opacity-90 disabled:opacity-40 transition-all'
                >
                  {submitting ? '正在加密并保存...' : '确认开启 PIN 码'}
                </Button>
                {onCancelModal && (
                  <button
                    type='button'
                    onClick={onCancelModal}
                    className='text-xs text-light-secondary hover:underline py-1'
                  >
                    取消
                  </button>
                )}
              </div>
            </form>
          </>
        )}

        {mode === 'reset' && (
          <>
            <div className='space-y-2'>
              <h2 className='text-xl sm:text-2xl font-extrabold text-light-primary dark:text-dark-primary'>
                忘记 PIN 码重置
              </h2>
              <div className='rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-left text-xs text-amber-700 dark:text-amber-300 leading-relaxed'>
                <strong>安全提示：</strong>为防止他人绕过 PIN 码查看隐私消息，重置忘记的 PIN 码后，<strong>您之前的全部聊天记录将会消失（自动清空且不可恢复）</strong>，并为您重新生成全新的加密通信密钥。
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleForgotReset(false);
              }}
              className='space-y-4'
            >
              <div className='space-y-2 text-left'>
                <label className='block text-xs font-bold text-light-secondary dark:text-dark-secondary'>
                  当前登录密码（必填，用于二次身份确认）
                </label>
                <input
                  type='password'
                  autoComplete='current-password'
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  disabled={submitting}
                  placeholder='请输入当前账号的登录密码'
                  className='w-full rounded-xl border-2 border-light-border dark:border-dark-border bg-main-sidebar-background px-3.5 py-2.5 text-sm text-light-primary dark:text-dark-primary focus:border-main-accent focus:outline-none disabled:opacity-50'
                />
              </div>

              <div className='space-y-2'>
                <label className='block text-xs font-bold text-light-secondary dark:text-dark-secondary'>
                  设置新 6 位数字 PIN 码（可选）
                </label>
                <SixDigitPinBoxes
                  value={pin}
                  onChange={setPin}
                  disabled={submitting}
                  autoFocus
                />
              </div>

              <div className='space-y-2'>
                <label className='block text-xs font-bold text-light-secondary dark:text-dark-secondary'>
                  再次确认新 PIN 码
                </label>
                <SixDigitPinBoxes
                  value={confirmPin}
                  onChange={setConfirmPin}
                  disabled={submitting}
                />
              </div>

              {errorMsg && (
                <div className='rounded-xl bg-red-500/10 border border-red-500/20 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400'>
                  {errorMsg}
                </div>
              )}

              <div className='flex flex-col gap-2.5 pt-1'>
                <Button
                  type='submit'
                  disabled={submitting || pin.length !== 6 || confirmPin.length !== 6}
                  className='w-full rounded-full bg-[#0F1419] dark:bg-white py-3 text-sm font-bold text-white dark:text-black hover:opacity-90 disabled:opacity-40 transition-all'
                >
                  {submitting ? '正在重置并清空旧记录...' : '设置新 PIN 码并重置（清空聊天记录）'}
                </Button>

                <button
                  type='button'
                  disabled={submitting}
                  onClick={() => void handleForgotReset(true)}
                  className='w-full rounded-full border border-accent-red/40 bg-accent-red/10 py-2.5 text-xs font-bold text-accent-red hover:bg-accent-red/20 disabled:opacity-40 transition-all'
                >
                  重置并关闭 PIN 码保护（清空聊天记录）
                </button>

                <button
                  type='button'
                  disabled={submitting}
                  onClick={() => {
                    setPin('');
                    setConfirmPin('');
                    setResetPassword('');
                    setErrorMsg(null);
                    setMode('unlock');
                  }}
                  className='text-xs font-semibold text-light-secondary dark:text-dark-secondary hover:underline py-1'
                >
                  ← 返回输入原 PIN 码解锁
                </button>
              </div>
            </form>
          </>
        )}

        {mode === 'unlock' && (
          <>
            <div className='space-y-2'>
              <h2 className='text-xl sm:text-2xl font-extrabold text-light-primary dark:text-dark-primary'>
                输入加密通信 PIN 码
              </h2>
              <p className='text-xs sm:text-sm text-light-secondary dark:text-dark-secondary leading-relaxed'>
                请输入您的 <strong>6 位数字 PIN 码</strong> 以解锁端到端加密私钥并查看加密对话。
              </p>
            </div>

            <form onSubmit={(e) => handleUnlockSubmit(e)} className='space-y-5'>
              <div className='py-2'>
                <SixDigitPinBoxes
                  value={pin}
                  onChange={setPin}
                  disabled={submitting}
                  autoFocus
                />
              </div>

              {errorMsg && (
                <div className='rounded-xl bg-red-500/10 border border-red-500/20 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400'>
                  {errorMsg}
                </div>
              )}

              <Button
                type='submit'
                disabled={submitting || pin.length !== 6}
                className='w-full rounded-full bg-[#0F1419] dark:bg-white py-3 text-sm font-bold text-white dark:text-black hover:opacity-90 disabled:opacity-40 transition-all'
              >
                {submitting ? '正在校验并解密私钥...' : '解锁加密通信'}
              </Button>
            </form>

            <div className='border-t border-light-border dark:border-dark-border pt-4 flex items-center justify-between text-xs text-light-secondary dark:text-dark-secondary'>
              <span>忘记了 PIN 码？</span>
              <button
                type='button'
                onClick={() => {
                  setPin('');
                  setConfirmPin('');
                  setErrorMsg(null);
                  setMode('reset');
                }}
                className='font-semibold text-main-accent hover:underline'
              >
                重置 PIN 码（清空聊天记录）
              </button>
            </div>
          </>
        )}

        <div className='flex items-center justify-center gap-1.5 text-[11px] text-[#1D9BF0] font-medium pt-1'>
          <HeroIcon iconName='ShieldCheckIcon' className='h-4 w-4' />
          <span>ECDH P-256 + AES-256-GCM 零知识加密保护</span>
        </div>
      </div>
    </div>
  );
}
