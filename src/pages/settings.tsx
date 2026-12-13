// src/pages/settings.tsx
import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/router';
import cn from 'clsx';
import { toast } from 'react-hot-toast';
import { MainLayout } from '@components/layout/main-layout';
import { HomeLayout, ProtectedLayout } from '@components/layout/common-layout';
import { MainContainer } from '@components/home/main-container';
import { SEO } from '@components/common/seo';
import { HeroIcon } from '@components/ui/hero-icon';
import { VerifiedBadge } from '@components/ui/verified-badge';
import { Button } from '@components/ui/button';
import {
  SettingsPageSkeleton,
  SettingsVaultSkeleton
} from '@components/ui/skeleton';
import { InputThemeRadio } from '@components/input/input-theme-radio';
import { InputAccentRadio } from '@components/input/input-accent-radio';
import { KeyBackupModal } from '@components/chat/key-backup-modal';
import { MobileSidebar } from '@components/sidebar/mobile-sidebar';
import { PhoneBindingSection } from '@components/settings/phone-binding-section';
import { AiQuotaSection } from '@components/settings/ai-quota-section';
import { PasswordSmsForm } from '@components/settings/password-sms-form';
import { useAuth, persistClientAuthSession } from '@lib/context/auth-context';
import { useI18n } from '@lib/i18n';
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
  decryptPrivateKeyAndHashWithPin,
  ensurePinFreeE2EEKeys,
  isPinSessionUnlocked,
  setPinSessionUnlocked
} from '@lib/client/crypto';
import { clearE2EEMemoryCaches } from '@lib/client/useE2EEMessaging';
import {
  readReduceDuplicatePref,
  writeReduceDuplicatePref
} from '@lib/feed-impressions';
import type { ReactElement, ReactNode, FormEvent } from 'react';
import type { Theme, Accent } from '@lib/types/theme';
import type { PinVaultServerState } from '@components/chat/e2ee-pin-gate';

type SettingsSection = 'all' | 'password' | 'phone' | 'pin' | 'privacy';

const themes: Readonly<[Theme, string, string][]> = [
  ['light', '浅色模式', 'Default'],
  ['dark', '深色纯黑', 'Lights out'],
  ['system', '跟随系统', 'System']
];

const accentsColor: Readonly<Accent[]> = [
  'blue',
  'yellow',
  'pink',
  'purple',
  'orange',
  'green'
];

function PinInputRow({
  value,
  onChange,
  disabled
}: {
  value: string;
  onChange: (val: string) => void;
  disabled?: boolean;
}): JSX.Element {
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] || '');

  const handleDigitChange = (index: number, raw: string) => {
    const clean = raw.replace(/\D/g, '');
    if (!clean) {
      const next = digits.slice();
      next[index] = '';
      onChange(next.join(''));
      return;
    }
    if (clean.length > 1) {
      const merged = (value.slice(0, index) + clean).slice(0, 6);
      onChange(merged);
      const focusIdx = Math.min(merged.length, 5);
      inputRefs.current[focusIdx]?.focus();
      return;
    }
    const next = digits.slice();
    next[index] = clean[0];
    onChange(next.join(''));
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
    <div className='flex items-center gap-2 sm:gap-2.5'>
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
          className='h-11 w-10 sm:h-12 sm:w-11 rounded-xl border border-[#CFD9DE] dark:border-[#2F3336] bg-[#F7F9F9] dark:bg-[#16181C] text-center text-lg font-bold text-[#0F1419] dark:text-[#E7E9EA] focus:border-[#1D9BF0] focus:bg-white dark:focus:bg-black focus:outline-none focus:ring-2 focus:ring-[#1D9BF0]/20 transition-all'
        />
      ))}
    </div>
  );
}

export default function SettingsPage(): JSX.Element {
  const router = useRouter();
  const { user, loading: authLoading, refreshUser } = useAuth();
  const { locale, setLocale, isZh } = useI18n();

  const currentUid = (user?.uid || user?.id || '') as string;

  const [section, setSection] = useState<SettingsSection>('all');

  useEffect(() => {
    const tabParam = typeof router.query.tab === 'string' ? router.query.tab : '';
    if (tabParam === 'security' || tabParam === 'pin') {
      setSection('pin');
    } else if (tabParam === 'password') {
      setSection('password');
    } else if (tabParam === 'phone') {
      setSection('phone');
    } else if (tabParam === 'privacy') {
      setSection('privacy');
    }
  }, [router.query.tab]);

  // --- 1. 修改登录密码状态 ---
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  // 修改密码的验证方式：原密码 / 已绑定手机号短信验证码
  const [passwordVerifyMode, setPasswordVerifyMode] = useState<'old' | 'sms'>('old');

  // --- 2. 加密通信 PIN 码状态（默认关闭，可在设置中手动开启/关闭/修改/忘记重置） ---
  const [vaultLoading, setVaultLoading] = useState(true);
  const [vaultState, setVaultState] = useState<PinVaultServerState>({
    pinEnabled: false,
    hasPin: false,
    salt: null,
    iv: null,
    encryptedPrivateKey: null,
    autoPrivateKey: null,
    publicKey: null,
    publicKeyFingerprint: null
  });
  const [wantEnablePin, setWantEnablePin] = useState(false);
  const [pinSubMode, setPinSubMode] = useState<'modify' | 'disable' | 'reset'>('modify');
  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinResetPassword, setPinResetPassword] = useState('');
  const [savingPin, setSavingPin] = useState(false);
  const [isKeyModalOpen, setIsKeyModalOpen] = useState(false);
  const [sessionUnlocked, setSessionUnlocked] = useState(false);

  // --- 3. 隐私开关与推荐偏好状态 ---
  const [hideLikes, setHideLikes] = useState<boolean>(Boolean(user?.hideLikes));
  const [hideBookmarks, setHideBookmarks] = useState<boolean>(Boolean(user?.hideBookmarks));
  const [reduceDuplicateRecs, setReduceDuplicateRecs] = useState<boolean>(() =>
    readReduceDuplicatePref(user?.uid || user?.id, user?.reduceDuplicateRecs)
  );
  const [savingPrivacy, setSavingPrivacy] = useState(false);

  useEffect(() => {
    if (user) {
      setHideLikes(Boolean(user.hideLikes));
      setHideBookmarks(Boolean(user.hideBookmarks));
      setReduceDuplicateRecs(
        readReduceDuplicatePref(user.uid || user.id, user.reduceDuplicateRecs)
      );
    }
  }, [user]);

  const fetchPinVaultState = useCallback(async () => {
    if (!currentUid) {
      setVaultLoading(false);
      return;
    }
    try {
      const res = await fetch('/api/users/e2ee-pin', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        const enabled = Boolean(data.pinEnabled);
        setVaultState({
          pinEnabled: enabled,
          hasPin: enabled,
          salt: data.salt || null,
          iv: data.iv || null,
          encryptedPrivateKey: data.encryptedPrivateKey || null,
          autoPrivateKey: data.autoPrivateKey || null,
          publicKey: data.publicKey || null,
          publicKeyFingerprint: data.publicKeyFingerprint || null
        });
        setSessionUnlocked(Boolean(enabled && isPinSessionUnlocked(currentUid)));
        if (!enabled) {
          await ensurePinFreeE2EEKeys(currentUid, user?.account || user?.username, data);
        }
      }
    } catch {
      // ignore
    } finally {
      setVaultLoading(false);
    }
  }, [currentUid, user?.account, user?.username]);

  useEffect(() => {
    void fetchPinVaultState();
  }, [fetchPinVaultState]);

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (savingPassword) return;

    if (!oldPassword) {
      toast.error(isZh ? '请输入当前登录密码' : 'Enter current password');
      return;
    }
    if (newPassword.length < 6 || newPassword.length > 64) {
      toast.error(isZh ? '新密码长度需在 6 到 64 个字符之间' : 'Password must be 6-64 chars');
      return;
    }
    if (newPassword === oldPassword) {
      toast.error(isZh ? '新密码不能与原密码相同' : 'New password must differ');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error(isZh ? '两次输入的新密码不一致' : 'Passwords do not match');
      return;
    }

    setSavingPassword(true);
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ oldPassword, newPassword })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || (isZh ? '密码修改失败，请检查原密码' : 'Failed to update password'));
        return;
      }
      if (data.token && user) {
        persistClientAuthSession(user, data.token);
      }
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.success(
        data.message ||
          (isZh
            ? '登录密码已更新，其他登录设备已被强制下线'
            : 'Password updated and other sessions revoked')
      );
    } catch {
      toast.error(isZh ? '网络异常，请稍后重试' : 'Network error');
    } finally {
      setSavingPassword(false);
    }
  };

  const clearPinInputs = () => {
    setOldPin('');
    setNewPin('');
    setConfirmPin('');
    setPinResetPassword('');
  };

  const handleTogglePinMasterSwitch = (nextChecked: boolean) => {
    if (savingPin) return;
    clearPinInputs();
    if (!vaultState.pinEnabled) {
      setWantEnablePin(nextChecked);
    } else {
      setPinSubMode(nextChecked ? 'modify' : 'disable');
    }
  };

  /**
   * 手动开启 PIN 码保护 或 凭原 PIN 码修改新 PIN 码（无损保留原有聊天记录与加密密钥）
   */
  const handlePinEnableOrModifySubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (savingPin || !currentUid) return;

    const isModifyExisting = Boolean(vaultState.pinEnabled);

    if (isModifyExisting && !/^\d{6}$/.test(oldPin)) {
      toast.error(isZh ? '请输入完整的 6 位当前原 PIN 码' : 'Enter your current 6-digit PIN');
      return;
    }
    if (!/^\d{6}$/.test(newPin)) {
      toast.error(isZh ? '请输入完整的 6 位数字 PIN 码' : 'Enter a 6-digit PIN');
      return;
    }
    if (newPin !== confirmPin) {
      toast.error(isZh ? '两次输入的 PIN 码不一致' : 'PIN confirmation does not match');
      return;
    }
    if (isModifyExisting && oldPin === newPin) {
      toast.error(isZh ? '新 PIN 码不能与原 PIN 码相同' : 'New PIN must differ from current PIN');
      return;
    }

    setSavingPin(true);
    try {
      let privateKeyPkcs8 = '';
      let publicKey = '';
      let publicKeyFingerprint = '';
      let currentPinHash: string | undefined;

      if (isModifyExisting && vaultState.encryptedPrivateKey && vaultState.iv && vaultState.salt) {
        try {
          const unlocked = await decryptPrivateKeyAndHashWithPin(
            vaultState.encryptedPrivateKey,
            vaultState.iv,
            vaultState.salt,
            oldPin
          );
          privateKeyPkcs8 = unlocked.privateKeyPkcs8;
          currentPinHash = unlocked.pinHash;
        } catch {
          toast.error(
            isZh
              ? '当前原 PIN 码错误，请核对后重试；若已忘记原 PIN 码可使用下方重置功能'
              : 'Incorrect current PIN'
          );
          setSavingPin(false);
          return;
        }
        const localRec = getLocalKeyRecord(currentUid);
        publicKey = vaultState.publicKey || localRec?.publicKey || '';
        publicKeyFingerprint =
          vaultState.publicKeyFingerprint ||
          localRec?.publicKeyFingerprint ||
          (publicKey ? await calculateFingerprint(publicKey) : '');
      } else {
        // 默认关闭状态下首次手动开启 PIN 码：优先保护当前免密通信密钥对，原有聊天记录无缝保留
        await ensurePinFreeE2EEKeys(currentUid, user?.account || user?.username, vaultState);
        const existingLocal = getLocalKeyRecord(currentUid);
        if (existingLocal?.privateKeyPkcs8 && existingLocal?.publicKey) {
          privateKeyPkcs8 = existingLocal.privateKeyPkcs8;
          publicKey = existingLocal.publicKey;
          publicKeyFingerprint =
            existingLocal.publicKeyFingerprint || (await calculateFingerprint(publicKey));
        } else {
          const pair = await generateEcdhKeypair();
          const [pubKey, privKey] = await Promise.all([
            exportPublicKey(pair.publicKey),
            exportPrivateKey(pair.privateKey)
          ]);
          publicKey = pubKey;
          privateKeyPkcs8 = privKey;
          publicKeyFingerprint = await calculateFingerprint(pubKey);
        }
      }

      const encrypted = await encryptPrivateKeyWithPin(privateKeyPkcs8, newPin);

      const res = await fetch('/api/users/e2ee-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: isModifyExisting ? 'update' : 'enable',
          currentPinHash,
          pinHash: encrypted.pinHash,
          salt: encrypted.salt,
          iv: encrypted.iv,
          encryptedPrivateKey: encrypted.encryptedPrivateKey,
          publicKey,
          publicKeyFingerprint
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || '保存 PIN 码失败');
      }

      saveLocalKeyRecord({
        version: 2,
        uid: currentUid,
        account: user?.account || user?.username,
        publicKey,
        publicKeyFingerprint,
        privateKeyPkcs8,
        createdAt: Date.now()
      });

      await loadActiveCryptoKeys(currentUid);
      setPinSessionUnlocked(currentUid, true);
      setSessionUnlocked(true);
      setWantEnablePin(false);
      setPinSubMode('modify');
      clearPinInputs();
      await fetchPinVaultState();

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid: currentUid } }));
        window.dispatchEvent(
          new CustomEvent('xcampus-pin-state-changed', {
            detail: { uid: currentUid, pinEnabled: true }
          })
        );
      }

      toast.success(
        isModifyExisting
          ? isZh
            ? '加密通信 PIN 码已修改（原有聊天记录已无损保留）'
            : 'E2EE PIN updated successfully'
          : isZh
          ? '已开启加密通信 PIN 码保护'
          : 'E2EE PIN protection enabled'
      );
    } catch (err: any) {
      toast.error(err.message || (isZh ? 'PIN 码保存失败' : 'Failed to save PIN'));
    } finally {
      setSavingPin(false);
    }
  };

  /**
   * 凭当前原 PIN 码手动关闭 PIN 保护（无损保留原有聊天记录与密钥）
   */
  const handleDisablePinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (savingPin || !currentUid) return;

    if (!/^\d{6}$/.test(oldPin)) {
      toast.error(isZh ? '请输入完整的 6 位当前 PIN 码以确认关闭' : 'Enter your current 6-digit PIN');
      return;
    }

    if (!vaultState.encryptedPrivateKey || !vaultState.iv || !vaultState.salt) {
      return;
    }

    setSavingPin(true);
    try {
      let privateKeyPkcs8 = '';
      let currentPinHash = '';
      try {
        const unlocked = await decryptPrivateKeyAndHashWithPin(
          vaultState.encryptedPrivateKey,
          vaultState.iv,
          vaultState.salt,
          oldPin
        );
        privateKeyPkcs8 = unlocked.privateKeyPkcs8;
        currentPinHash = unlocked.pinHash;
      } catch {
        toast.error(
          isZh
            ? '当前 PIN 码错误；若已忘记 PIN 码请点击下方「忘记 PIN 码重置」'
            : 'Incorrect PIN'
        );
        setSavingPin(false);
        return;
      }

      const existingBeforeDisable = getLocalKeyRecord(currentUid);
      const res = await fetch('/api/users/e2ee-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action: 'disable',
          currentPinHash,
          privateKeyPkcs8,
          previousKeys: existingBeforeDisable?.previousKeys || []
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || '关闭 PIN 码失败');
      }

      const localRec = getLocalKeyRecord(currentUid);
      const publicKey = vaultState.publicKey || localRec?.publicKey || '';
      const publicKeyFingerprint =
        vaultState.publicKeyFingerprint ||
        localRec?.publicKeyFingerprint ||
        (publicKey ? await calculateFingerprint(publicKey) : '');

      if (publicKey && privateKeyPkcs8) {
        saveLocalKeyRecord({
          version: 1,
          uid: currentUid,
          account: user?.account || user?.username,
          publicKey,
          publicKeyFingerprint,
          privateKeyPkcs8,
          createdAt: Date.now()
        });
      }

      await loadActiveCryptoKeys(currentUid);
      setPinSessionUnlocked(currentUid, false);
      setSessionUnlocked(false);
      setWantEnablePin(false);
      setPinSubMode('modify');
      clearPinInputs();
      await fetchPinVaultState();

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid: currentUid } }));
        window.dispatchEvent(
          new CustomEvent('xcampus-pin-state-changed', {
            detail: { uid: currentUid, pinEnabled: false }
          })
        );
      }

      toast.success(
        isZh ? '已关闭 PIN 码保护，原有聊天记录已完整保留' : 'PIN protection disabled'
      );
    } catch (err: any) {
      toast.error(err.message || (isZh ? '关闭 PIN 码失败' : 'Failed to disable PIN'));
    } finally {
      setSavingPin(false);
    }
  };

  /**
   * 忘记原 PIN 码重置：清空此前全部聊天记录并生成全新加密密钥对
   * 支持「重置为新 PIN 码」或「重置并关闭 PIN 码」
   */
  const handleForgotPinReset = async (disableAfterReset: boolean) => {
    if (savingPin || !currentUid) return;

    if (!pinResetPassword) {
      toast.error(isZh ? '请输入当前登录密码进行身份确认' : 'Enter your current login password');
      return;
    }

    if (!disableAfterReset) {
      if (!/^\d{6}$/.test(newPin)) {
        toast.error(isZh ? '请输入完整的 6 位新数字 PIN 码' : 'Enter a 6-digit new PIN');
        return;
      }
      if (newPin !== confirmPin) {
        toast.error(isZh ? '两次输入的新 PIN 码不一致' : 'PIN confirmation does not match');
        return;
      }
    }

    const confirmed =
      typeof window === 'undefined' ||
      window.confirm(
        disableAfterReset
          ? isZh
            ? '确认重置并关闭 PIN 码吗？\n\n忘记原 PIN 码重置后，您之前的全部私信与群聊记录将会消失（自动清空且不可恢复），并生成全新的加密通信密钥。'
            : 'Reset and disable PIN? All previous chat history will disappear permanently.'
          : isZh
          ? '确认重置新 PIN 码吗？\n\n忘记原 PIN 码重置后，您之前的全部私信与群聊记录将会消失（自动清空且不可恢复），并生成全新的加密通信密钥。'
          : 'Reset PIN? All previous chat history will disappear permanently.'
      );
    if (!confirmed) return;

    setSavingPin(true);
    try {
      const pair = await generateEcdhKeypair();
      const [publicKey, privateKeyPkcs8] = await Promise.all([
        exportPublicKey(pair.publicKey),
        exportPrivateKey(pair.privateKey)
      ]);
      const publicKeyFingerprint = await calculateFingerprint(publicKey);

      let payload: Record<string, unknown>;
      if (disableAfterReset) {
        payload = {
          action: 'reset_forgot_pin',
          disablePin: true,
          password: pinResetPassword,
          privateKeyPkcs8,
          publicKey,
          publicKeyFingerprint
        };
      } else {
        const encrypted = await encryptPrivateKeyWithPin(privateKeyPkcs8, newPin);
        payload = {
          action: 'reset_forgot_pin',
          disablePin: false,
          password: pinResetPassword,
          pinHash: encrypted.pinHash,
          salt: encrypted.salt,
          iv: encrypted.iv,
          encryptedPrivateKey: encrypted.encryptedPrivateKey,
          publicKey,
          publicKeyFingerprint
        };
      }

      const res = await fetch('/api/users/e2ee-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload)
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || '重置 PIN 码失败');
      }

      // 服务端二次身份校验通过并落库后，再清除本地旧密钥与解密缓存，避免失败时误删用户密钥
      removeLocalKeyRecord(currentUid);
      clearE2EEMemoryCaches();

      saveLocalKeyRecord(
        {
          version: 2,
          uid: currentUid,
          account: user?.account || user?.username,
          publicKey,
          publicKeyFingerprint,
          privateKeyPkcs8,
          previousKeys: [],
          createdAt: Date.now()
        },
        { replaceHistory: true }
      );

      await loadActiveCryptoKeys(currentUid);
      setPinSessionUnlocked(currentUid, !disableAfterReset);
      setSessionUnlocked(!disableAfterReset);
      setWantEnablePin(false);
      setPinSubMode('modify');
      clearPinInputs();
      await fetchPinVaultState();

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('xcampus-chat-history-cleared', { detail: { uid: currentUid } })
        );
        window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid: currentUid } }));
        window.dispatchEvent(
          new CustomEvent('xcampus-pin-state-changed', {
            detail: { uid: currentUid, pinEnabled: !disableAfterReset }
          })
        );
      }

      toast.success(
        disableAfterReset
          ? isZh
            ? '已重置并关闭 PIN 码，原聊天记录已清空'
            : 'PIN reset & disabled; previous chat history cleared'
          : isZh
          ? '已重置新 PIN 码，原聊天记录已清空'
          : 'New PIN set; previous chat history cleared'
      );
    } catch (err: any) {
      toast.error(err.message || (isZh ? '重置 PIN 码失败' : 'Failed to reset PIN'));
    } finally {
      setSavingPin(false);
    }
  };

  const handleTogglePrivacy = async (
    field: 'hideLikes' | 'hideBookmarks' | 'reduceDuplicateRecs',
    nextVal: boolean
  ) => {
    if (savingPrivacy) return;
    if (field === 'hideLikes') setHideLikes(nextVal);
    if (field === 'hideBookmarks') setHideBookmarks(nextVal);
    if (field === 'reduceDuplicateRecs') {
      setReduceDuplicateRecs(nextVal);
      writeReduceDuplicatePref(currentUid, nextVal);
    }
    setSavingPrivacy(true);
    try {
      const res = await fetch('/api/users/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          hideLikes: field === 'hideLikes' ? nextVal : hideLikes,
          hideBookmarks: field === 'hideBookmarks' ? nextVal : hideBookmarks,
          reduceDuplicateRecs: field === 'reduceDuplicateRecs' ? nextVal : reduceDuplicateRecs
        })
      });
      if (!res.ok) throw new Error('保存失败');
      await refreshUser();
      if (field === 'reduceDuplicateRecs') {
        toast.success(
          nextVal
            ? isZh
              ? '已开启减少重复内容推荐'
              : 'Duplicate recommendation reduction enabled'
            : isZh
            ? '已恢复默认经典推荐算法'
            : 'Restored classic recommendation algorithm'
        );
      } else {
        toast.success(isZh ? '隐私设置已保存' : 'Privacy updated');
      }
    } catch {
      toast.error(isZh ? '保存设置失败' : 'Failed to update settings');
    } finally {
      setSavingPrivacy(false);
    }
  };

  const handleLockInboxNow = () => {
    if (!currentUid) return;
    setPinSessionUnlocked(currentUid, false);
    setSessionUnlocked(false);
    toast.success(isZh ? '已锁定私信箱，下次进入私信需重新输入 PIN 码' : 'Inbox locked');
  };

  if (authLoading) {
    return (
      <MainContainer>
        <SettingsPageSkeleton />
      </MainContainer>
    );
  }

  return (
    <MainContainer>
      <SEO title={`${isZh ? '设置和隐私' : 'Settings and privacy'} / JW`} />

      {/* 顶部栏（推特黑白蓝风格） */}
      <header className='sticky top-0 z-20 backdrop-blur-md bg-white/85 dark:bg-black/85 border-b border-[#EFF3F4] dark:border-[#2F3336]'>
        <div className='flex items-center justify-between px-4 h-[54px]'>
          <div className='flex items-center gap-3 min-w-0'>
            <button
              type='button'
              onClick={() => router.back()}
              className='rounded-full p-2 -ml-1.5 text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] transition'
              aria-label='Back'
            >
              <HeroIcon iconName='ArrowLeftIcon' className='h-5 w-5' />
            </button>
            <div className='md:hidden'>
              <MobileSidebar />
            </div>
            <div className='min-w-0'>
              <h1 className='text-[18px] font-extrabold leading-5 text-[#0F1419] dark:text-[#E7E9EA] truncate'>
                {isZh ? '设置和隐私' : 'Settings and privacy'}
              </h1>
              {user && (
                <div className='flex items-center gap-1 text-xs text-[#536471] dark:text-[#71767B] truncate'>
                  <span>@{user.account || user.username}</span>
                  <VerifiedBadge
                    verified={user.verified}
                    verifiedType={user.verifiedType}
                    className='h-3.5 w-3.5'
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 快捷分类胶囊栏 */}
        <div className='flex items-center gap-1.5 px-4 pb-2.5 overflow-x-auto no-scrollbar'>
          {(
            [
              { id: 'all', label: isZh ? '全部设置' : 'All' },
              { id: 'password', label: isZh ? '登录密码' : 'Password' },
              { id: 'phone', label: isZh ? '手机绑定' : 'Phone' },
              { id: 'pin', label: isZh ? '通信 PIN 与密钥' : 'E2EE PIN & Keys' },
              { id: 'privacy', label: isZh ? '隐私与外观' : 'Privacy & Display' }
            ] as const
          ).map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type='button'
                onClick={() => setSection(item.id)}
                className={cn(
                  'shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold transition-all',
                  active
                    ? 'bg-[#0F1419] text-white dark:bg-[#EFF3F4] dark:text-[#0F1419]'
                    : 'bg-[#EFF3F4] text-[#536471] hover:text-[#0F1419] dark:bg-[#16181C] dark:text-[#71767B] dark:hover:text-[#E7E9EA]'
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </header>

      <div className='flex flex-col gap-4 p-4 pb-24'>
        {/* 区块一：修改登录密码 */}
        {(section === 'all' || section === 'password') && (
          <section className='rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] bg-white dark:bg-black p-5 shadow-xs'>
            <div className='flex items-start justify-between gap-3 border-b border-[#EFF3F4] dark:border-[#2F3336] pb-3.5 mb-4'>
              <div className='flex items-center gap-3'>
                <div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1D9BF0]/10 text-[#1D9BF0]'>
                  <HeroIcon iconName='KeyIcon' className='h-5 w-5' />
                </div>
                <div>
                  <h2 className='text-base font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
                    {isZh ? '修改登录密码' : 'Change Login Password'}
                  </h2>
                  <p className='text-xs text-[#536471] dark:text-[#71767B] mt-0.5'>
                    {isZh
                      ? '更新账号密码后，当前设备保持在线，其余已登录设备将自动下线'
                      : 'Updating your password keeps this device signed in and logs out all others'}
                  </p>
                </div>
              </div>
              <button
                type='button'
                onClick={() => setShowPassword((v) => !v)}
                className='shrink-0 rounded-full border border-[#CFD9DE] dark:border-[#2F3336] px-3 py-1 text-xs font-bold text-[#536471] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] transition'
              >
                {showPassword ? (isZh ? '隐藏密码' : 'Hide') : isZh ? '显示密码' : 'Show'}
              </button>
            </div>

            <div className='mb-4 inline-flex items-center gap-0.5 rounded-full bg-[#EFF3F4] dark:bg-[#16181C] p-0.5'>
              {(
                [
                  { id: 'old', label: isZh ? '原密码验证' : 'Current password' },
                  { id: 'sms', label: isZh ? '短信验证码验证' : 'SMS code' }
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type='button'
                  onClick={() => setPasswordVerifyMode(m.id)}
                  className={cn(
                    'rounded-full px-3.5 py-1.5 text-xs font-bold transition-all',
                    passwordVerifyMode === m.id
                      ? 'bg-white text-[#0F1419] shadow-sm dark:bg-black dark:text-[#E7E9EA]'
                      : 'text-[#536471] hover:text-[#0F1419] dark:text-[#71767B] dark:hover:text-[#E7E9EA]'
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {passwordVerifyMode === 'sms' ? (
              <PasswordSmsForm
                isZh={isZh}
                showPassword={showPassword}
                onChanged={(token, message) => {
                  if (token && user) {
                    persistClientAuthSession(user, token);
                  }
                  toast.success(
                    message ||
                      (isZh
                        ? '登录密码已更新，其他登录设备已被强制下线'
                        : 'Password updated and other sessions revoked')
                  );
                }}
                onGoBindPhone={() => setSection('phone')}
              />
            ) : (
            <form onSubmit={handlePasswordSubmit} className='space-y-3.5'>
              <div>
                <label className='block text-xs font-bold text-[#536471] dark:text-[#71767B] mb-1.5'>
                  {isZh ? '当前原密码' : 'Current Password'}
                </label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={oldPassword}
                  onChange={(e) => setOldPassword(e.target.value)}
                  placeholder={isZh ? '请输入当前登录密码' : 'Enter current password'}
                  autoComplete='current-password'
                  className='w-full rounded-xl border border-[#CFD9DE] dark:border-[#2F3336] bg-[#F7F9F9] dark:bg-[#16181C] px-3.5 py-2.5 text-sm text-[#0F1419] dark:text-[#E7E9EA] outline-none focus:border-[#1D9BF0] focus:bg-white dark:focus:bg-black transition'
                />
              </div>

              <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
                <div>
                  <label className='block text-xs font-bold text-[#536471] dark:text-[#71767B] mb-1.5'>
                    {isZh ? '新密码（6-64 位）' : 'New Password (6-64 chars)'}
                  </label>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder={isZh ? '至少 6 位字符' : 'At least 6 characters'}
                    autoComplete='new-password'
                    className='w-full rounded-xl border border-[#CFD9DE] dark:border-[#2F3336] bg-[#F7F9F9] dark:bg-[#16181C] px-3.5 py-2.5 text-sm text-[#0F1419] dark:text-[#E7E9EA] outline-none focus:border-[#1D9BF0] focus:bg-white dark:focus:bg-black transition'
                  />
                </div>
                <div>
                  <label className='block text-xs font-bold text-[#536471] dark:text-[#71767B] mb-1.5'>
                    {isZh ? '确认新密码' : 'Confirm New Password'}
                  </label>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder={isZh ? '再次输入新密码' : 'Re-enter new password'}
                    autoComplete='new-password'
                    className='w-full rounded-xl border border-[#CFD9DE] dark:border-[#2F3336] bg-[#F7F9F9] dark:bg-[#16181C] px-3.5 py-2.5 text-sm text-[#0F1419] dark:text-[#E7E9EA] outline-none focus:border-[#1D9BF0] focus:bg-white dark:focus:bg-black transition'
                  />
                </div>
              </div>

              <div className='flex items-center justify-end pt-1'>
                <Button
                  type='submit'
                  disabled={savingPassword}
                  className='rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-6 py-2 text-sm font-bold text-white transition disabled:opacity-50'
                >
                  {savingPassword
                    ? isZh
                      ? '正在保存...'
                      : 'Saving...'
                    : isZh
                    ? '保存新登录密码'
                    : 'Update Password'}
                </Button>
              </div>
            </form>
            )}
          </section>
        )}

        {/* 区块：手机号绑定与 AI 每周额度 */}
        {(section === 'all' || section === 'phone') && (
          <>
            <PhoneBindingSection isZh={isZh} />
            <AiQuotaSection isZh={isZh} />
          </>
        )}

        {/* 区块二：加密通信 6 位 PIN 码与密钥管理（默认关闭，可在设置手动开启） */}
        {(section === 'all' || section === 'pin') && (
          <section className='rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] bg-white dark:bg-black p-5 shadow-xs'>
            <div className='flex flex-wrap items-start justify-between gap-3 border-b border-[#EFF3F4] dark:border-[#2F3336] pb-3.5 mb-4'>
              <div className='flex items-center gap-3'>
                <div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1D9BF0]/10 text-[#1D9BF0]'>
                  <HeroIcon iconName='LockClosedIcon' className='h-5 w-5' />
                </div>
                <div>
                  <div className='flex flex-wrap items-center gap-2'>
                    <h2 className='text-base font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
                      {isZh ? '加密通信 PIN 码' : 'Encrypted Chat PIN'}
                    </h2>
                    {!vaultLoading && (
                      <span
                        className={cn(
                          'rounded-full px-2.5 py-0.5 text-[11px] font-bold',
                          vaultState.pinEnabled
                            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                            : 'bg-[#EFF3F4] text-[#536471] dark:bg-[#16181C] dark:text-[#71767B]'
                        )}
                      >
                        {vaultState.pinEnabled
                          ? isZh
                            ? '已手动开启'
                            : 'PIN Active'
                          : isZh
                          ? '默认关闭'
                          : 'Off by default'}
                      </span>
                    )}
                  </div>
                  <p className='text-xs text-[#536471] dark:text-[#71767B] mt-0.5'>
                    {isZh
                      ? 'PIN 码默认关闭，进入私信免输入；如需门禁保护可在此手动开启 6 位数字 PIN 锁'
                      : 'PIN lock is disabled by default; manually enable a 6-digit PIN anytime'}
                  </p>
                </div>
              </div>

              {vaultState.publicKeyFingerprint && (
                <span className='rounded-full bg-[#EFF3F4] dark:bg-[#16181C] px-3 py-1 font-mono text-[11px] text-[#536471] dark:text-[#71767B]'>
                  指纹: {vaultState.publicKeyFingerprint.slice(0, 14)}...
                </span>
              )}
            </div>

            {vaultLoading ? (
              <SettingsVaultSkeleton />
            ) : (
              <div className='space-y-4'>
                {/* 手动开启 / 关闭 PIN 码主开关 */}
                <label className='flex min-h-[44px] items-center justify-between gap-4 rounded-xl border border-[#EFF3F4] dark:border-[#2F3336] bg-[#F7F9F9] dark:bg-[#16181C] px-4 py-3 cursor-pointer select-none'>
                  <div>
                    <div className='flex flex-wrap items-center gap-2'>
                      <p className='text-sm font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
                        {isZh ? '开启私信 PIN 码门禁保护' : 'Enable Chat PIN Lock'}
                      </p>
                      <span className='rounded-full bg-white dark:bg-black px-2 py-0.5 text-[10px] font-bold text-[#536471] dark:text-[#71767B] border border-[#EFF3F4] dark:border-[#2F3336]'>
                        {isZh ? '默认关闭' : 'Default Off'}
                      </span>
                    </div>
                    <p className='text-xs text-[#536471] dark:text-[#71767B] mt-0.5 leading-relaxed'>
                      {vaultState.pinEnabled
                        ? isZh
                          ? '当前已开启：每次新会话进入私信需验证 6 位 PIN 码；取消勾选可验证原 PIN 后关闭'
                          : 'Enabled: 6-digit PIN required on new sessions; uncheck to disable'
                        : isZh
                        ? '当前已关闭：进入私信与快捷聊天直接畅聊（端到端加密自动生效）；勾选可手动设置 PIN 码'
                        : 'Disabled: access encrypted chat directly without entering a PIN; check to set PIN'}
                    </p>
                  </div>
                  <input
                    type='checkbox'
                    checked={vaultState.pinEnabled ? pinSubMode !== 'disable' : wantEnablePin}
                    disabled={savingPin}
                    onChange={(e) => handleTogglePinMasterSwitch(e.target.checked)}
                    className='w-[1.25em] h-[1.25em] aspect-square m-0 shrink-0 accent-[#1D9BF0] rounded cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D9BF0] disabled:cursor-not-allowed disabled:opacity-50'
                  />
                </label>

                {/* 情况 A：当前未开启 PIN 码 */}
                {!vaultState.pinEnabled && !wantEnablePin && (
                  <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#EFF3F4] dark:border-[#2F3336] px-4 py-3'>
                    <div className='flex items-center gap-2 text-xs text-[#536471] dark:text-[#71767B]'>
                      <HeroIcon iconName='ShieldCheckIcon' className='h-4 w-4 shrink-0 text-[#1D9BF0]' />
                      <span>
                        {isZh
                          ? '端到端加密（ECDH P-256）已在后台自动保护您的私信，无需每次输入 PIN 码。'
                          : 'End-to-end encryption is active automatically without requiring a PIN.'}
                      </span>
                    </div>
                    <button
                      type='button'
                      onClick={() => {
                        clearPinInputs();
                        setWantEnablePin(true);
                      }}
                      className='rounded-full bg-[#0F1419] dark:bg-[#EFF3F4] px-4 py-1.5 text-xs font-bold text-white dark:text-[#0F1419] hover:opacity-90 transition'
                    >
                      {isZh ? '手动开启 PIN 码' : 'Set up PIN'}
                    </button>
                  </div>
                )}

                {/* 情况 B：当前未开启 PIN 码，用户勾选开关准备手动开启 */}
                {!vaultState.pinEnabled && wantEnablePin && (
                  <form
                    onSubmit={handlePinEnableOrModifySubmit}
                    className='space-y-4 rounded-xl border border-[#1D9BF0]/30 bg-[#1D9BF0]/5 p-4'
                  >
                    <div>
                      <label className='block text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA] mb-2'>
                        {isZh ? '设置 6 位数字 PIN 码' : 'Set 6-digit PIN'}
                      </label>
                      <PinInputRow value={newPin} onChange={setNewPin} disabled={savingPin} />
                    </div>

                    <div>
                      <label className='block text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA] mb-2'>
                        {isZh ? '再次输入确认 6 位 PIN 码' : 'Confirm 6-digit PIN'}
                      </label>
                      <PinInputRow value={confirmPin} onChange={setConfirmPin} disabled={savingPin} />
                    </div>

                    <p className='text-xs text-[#536471] dark:text-[#71767B] leading-relaxed'>
                      {isZh
                        ? '请牢记您的 6 位 PIN 码。若日后忘记 PIN 码并选择重置，您之前的聊天记录将会自动清空消失。'
                        : 'Remember your PIN. Resetting a forgotten PIN later will clear previous chat history.'}
                    </p>

                    <div className='flex flex-wrap items-center justify-end gap-2.5 pt-1'>
                      <button
                        type='button'
                        disabled={savingPin}
                        onClick={() => {
                          setWantEnablePin(false);
                          clearPinInputs();
                        }}
                        className='rounded-full border border-[#CFD9DE] dark:border-[#2F3336] px-4 py-2 text-xs font-bold text-[#536471] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] transition'
                      >
                        {isZh ? '取消' : 'Cancel'}
                      </button>
                      <Button
                        type='submit'
                        disabled={savingPin}
                        className='rounded-full bg-[#1D9BF0] hover:bg-[#1A8CD8] px-6 py-2 text-sm font-bold text-white transition disabled:opacity-50'
                      >
                        {savingPin
                          ? isZh
                            ? '正在开启...'
                            : 'Enabling...'
                          : isZh
                          ? '保存并开启 PIN 码'
                          : 'Enable PIN'}
                      </Button>
                    </div>
                  </form>
                )}

                {/* 情况 C：当前已开启 PIN 码 —— 支持「修改 PIN 码」、「关闭 PIN 码」、「忘记 PIN 码重置」 */}
                {vaultState.pinEnabled && (
                  <div className='space-y-4'>
                    <div className='flex flex-wrap items-center gap-2'>
                      {(
                        [
                          { id: 'modify', label: isZh ? '修改 PIN 码' : 'Change PIN' },
                          { id: 'disable', label: isZh ? '关闭 PIN 码' : 'Disable PIN' },
                          { id: 'reset', label: isZh ? '忘记 PIN 码重置' : 'Forgot PIN Reset' }
                        ] as const
                      ).map((tab) => {
                        const active = pinSubMode === tab.id;
                        const isDanger = tab.id === 'reset';
                        return (
                          <button
                            key={tab.id}
                            type='button'
                            onClick={() => {
                              setPinSubMode(tab.id);
                              clearPinInputs();
                            }}
                            className={cn(
                              'rounded-full px-3.5 py-1.5 text-xs font-bold transition-all',
                              active
                                ? isDanger
                                  ? 'bg-rose-600 text-white'
                                  : 'bg-[#0F1419] text-white dark:bg-[#EFF3F4] dark:text-[#0F1419]'
                                : isDanger
                                ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20'
                                : 'bg-[#EFF3F4] text-[#536471] hover:text-[#0F1419] dark:bg-[#16181C] dark:text-[#71767B] dark:hover:text-[#E7E9EA]'
                            )}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>

                    {/* 子模式 1：凭原 PIN 码修改新 PIN 码 */}
                    {pinSubMode === 'modify' && (
                      <form onSubmit={handlePinEnableOrModifySubmit} className='space-y-4'>
                        <div>
                          <label className='block text-xs font-bold text-[#536471] dark:text-[#71767B] mb-2'>
                            {isZh
                              ? '当前原 6 位 PIN 码（校验通过后无损保留聊天记录）'
                              : 'Current 6-digit PIN'}
                          </label>
                          <PinInputRow value={oldPin} onChange={setOldPin} disabled={savingPin} />
                        </div>

                        <div>
                          <label className='block text-xs font-bold text-[#536471] dark:text-[#71767B] mb-2'>
                            {isZh ? '设置新 6 位数字 PIN 码' : 'New 6-digit PIN'}
                          </label>
                          <PinInputRow value={newPin} onChange={setNewPin} disabled={savingPin} />
                        </div>

                        <div>
                          <label className='block text-xs font-bold text-[#536471] dark:text-[#71767B] mb-2'>
                            {isZh ? '再次输入确认新 PIN 码' : 'Confirm New 6-digit PIN'}
                          </label>
                          <PinInputRow
                            value={confirmPin}
                            onChange={setConfirmPin}
                            disabled={savingPin}
                          />
                        </div>

                        <div className='flex flex-wrap items-center justify-between gap-3 pt-1'>
                          <button
                            type='button'
                            onClick={() => {
                              setPinSubMode('reset');
                              clearPinInputs();
                            }}
                            className='text-xs font-bold text-rose-600 dark:text-rose-400 hover:underline'
                          >
                            {isZh
                              ? '忘记了当前 PIN 码？点此重置（聊天记录将清空）'
                              : 'Forgot PIN? Reset (clears chat history)'}
                          </button>

                          <Button
                            type='submit'
                            disabled={savingPin}
                            className='rounded-full bg-[#0F1419] dark:bg-[#EFF3F4] px-6 py-2 text-sm font-bold text-white dark:text-[#0F1419] hover:opacity-90 transition disabled:opacity-50'
                          >
                            {savingPin
                              ? isZh
                                ? '正在保存...'
                                : 'Saving...'
                              : isZh
                              ? '确认修改 PIN 码'
                              : 'Update PIN'}
                          </Button>
                        </div>
                      </form>
                    )}

                    {/* 子模式 2：凭原 PIN 码手动关闭 PIN 保护（保留聊天记录） */}
                    {pinSubMode === 'disable' && (
                      <form
                        onSubmit={handleDisablePinSubmit}
                        className='space-y-4 rounded-xl border border-[#EFF3F4] dark:border-[#2F3336] p-4'
                      >
                        <div>
                          <label className='block text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA] mb-1.5'>
                            {isZh
                              ? '输入当前 6 位 PIN 码以关闭门禁保护'
                              : 'Enter current 6-digit PIN to disable lock'}
                          </label>
                          <p className='text-xs text-[#536471] dark:text-[#71767B] mb-3'>
                            {isZh
                              ? '验证原 PIN 码关闭后，您现有的私信与群聊记录将 100% 完整保留，后续进入聊天无需再输入 PIN 码。'
                              : 'Verifying your PIN disables the lock while keeping all existing chat history intact.'}
                          </p>
                          <PinInputRow value={oldPin} onChange={setOldPin} disabled={savingPin} />
                        </div>

                        <div className='flex flex-wrap items-center justify-between gap-3 pt-1'>
                          <button
                            type='button'
                            onClick={() => {
                              setPinSubMode('reset');
                              clearPinInputs();
                            }}
                            className='text-xs font-bold text-rose-600 dark:text-rose-400 hover:underline'
                          >
                            {isZh
                              ? '忘记了 PIN 码？重置并关闭（清空聊天记录）'
                              : 'Forgot PIN? Reset & disable (clears chats)'}
                          </button>

                          <div className='flex items-center gap-2'>
                            <button
                              type='button'
                              disabled={savingPin}
                              onClick={() => {
                                setPinSubMode('modify');
                                clearPinInputs();
                              }}
                              className='rounded-full border border-[#CFD9DE] dark:border-[#2F3336] px-4 py-2 text-xs font-bold text-[#536471] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] transition'
                            >
                              {isZh ? '取消' : 'Cancel'}
                            </button>
                            <Button
                              type='submit'
                              disabled={savingPin}
                              className='rounded-full bg-[#0F1419] dark:bg-[#EFF3F4] px-5 py-2 text-sm font-bold text-white dark:text-[#0F1419] hover:opacity-90 transition disabled:opacity-50'
                            >
                              {savingPin
                                ? isZh
                                  ? '正在关闭...'
                                  : 'Disabling...'
                                : isZh
                                ? '验证并关闭 PIN 码'
                                : 'Disable PIN'}
                            </Button>
                          </div>
                        </div>
                      </form>
                    )}

                    {/* 子模式 3：忘记原 PIN 码重置（清空此前全部聊天记录） */}
                    {pinSubMode === 'reset' && (
                      <div className='space-y-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4'>
                        <div className='space-y-1'>
                          <p className='text-xs font-extrabold text-rose-600 dark:text-rose-400'>
                            {isZh
                              ? '安全警告：重置忘记的 PIN 码后，历史聊天记录将全部消失'
                              : 'Warning: Resetting a forgotten PIN clears all chat history'}
                          </p>
                          <p className='text-xs text-[#536471] dark:text-[#71767B] leading-relaxed'>
                            {isZh
                              ? '为保护端到端加密私密性、防止他人绕过 PIN 码查看您的消息，在未验证原 PIN 码的情况下重置，系统将自动销毁旧密钥、轮换全新 ECDH 密钥对，并永久清空您此前的所有聊天记录。'
                              : 'Without your current PIN, resetting rotates your E2EE keys and permanently clears all previous conversations and messages.'}
                          </p>
                        </div>

                        <div>
                          <label className='block text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA] mb-2'>
                            {isZh ? '当前登录密码（必填，用于二次身份确认）' : 'Current Login Password (Required)'}
                          </label>
                          <input
                            type='password'
                            autoComplete='current-password'
                            value={pinResetPassword}
                            onChange={(e) => setPinResetPassword(e.target.value)}
                            disabled={savingPin}
                            placeholder={isZh ? '请输入当前账号的登录密码' : 'Enter current login password'}
                            className='w-full rounded-xl border border-[#CFD9DE] dark:border-[#2F3336] bg-white dark:bg-black px-3.5 py-2 text-xs text-[#0F1419] dark:text-[#E7E9EA] focus:border-[#1D9BF0] focus:outline-none disabled:opacity-50'
                          />
                        </div>

                        <div>
                          <label className='block text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA] mb-2'>
                            {isZh
                              ? '设置新 6 位数字 PIN 码（若选择「重置并关闭 PIN 码」可免填）'
                              : 'New 6-digit PIN (optional if resetting & disabling PIN)'}
                          </label>
                          <PinInputRow value={newPin} onChange={setNewPin} disabled={savingPin} />
                        </div>

                        <div>
                          <label className='block text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA] mb-2'>
                            {isZh ? '再次输入确认新 PIN 码' : 'Confirm New 6-digit PIN'}
                          </label>
                          <PinInputRow
                            value={confirmPin}
                            onChange={setConfirmPin}
                            disabled={savingPin}
                          />
                        </div>

                        <div className='flex flex-wrap items-center justify-end gap-2.5 pt-1'>
                          <button
                            type='button'
                            disabled={savingPin}
                            onClick={() => void handleForgotPinReset(true)}
                            className='rounded-full border border-rose-500/40 bg-white dark:bg-black px-4 py-2 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition disabled:opacity-50'
                          >
                            {isZh
                              ? '重置并关闭 PIN 码（清空聊天记录）'
                              : 'Reset & Disable PIN (Clear Chats)'}
                          </button>
                          <Button
                            type='button'
                            disabled={savingPin}
                            onClick={() => void handleForgotPinReset(false)}
                            className='rounded-full bg-rose-600 hover:bg-rose-700 px-5 py-2 text-xs font-bold text-white transition disabled:opacity-50'
                          >
                            {savingPin
                              ? isZh
                                ? '正在重置...'
                                : 'Resetting...'
                              : isZh
                              ? '设置新 PIN 码并重置（清空聊天记录）'
                              : 'Set New PIN & Reset (Clear Chats)'}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 密钥备份与私信锁定辅助操作 */}
                <div className='mt-3 pt-3.5 border-t border-[#EFF3F4] dark:border-[#2F3336] flex flex-wrap items-center justify-between gap-2'>
                  <div className='flex flex-wrap items-center gap-2'>
                    <button
                      type='button'
                      onClick={() => setIsKeyModalOpen(true)}
                      className='inline-flex items-center gap-1.5 rounded-full border border-[#CFD9DE] dark:border-[#2F3336] px-3.5 py-1.5 text-xs font-bold text-[#0F1419] dark:text-[#E7E9EA] hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] transition'
                    >
                      <HeroIcon iconName='KeyIcon' className='h-4 w-4 text-[#1D9BF0]' />
                      <span>{isZh ? '加密私钥备份与导入' : 'Backup / Import Key'}</span>
                    </button>

                    {vaultState.pinEnabled && sessionUnlocked && (
                      <button
                        type='button'
                        onClick={handleLockInboxNow}
                        className='inline-flex items-center gap-1.5 rounded-full border border-[#CFD9DE] dark:border-[#2F3336] px-3.5 py-1.5 text-xs font-bold text-[#536471] dark:text-[#71767B] hover:text-[#0F1419] dark:hover:text-[#E7E9EA] hover:bg-[#EFF3F4] dark:hover:bg-[#16181C] transition'
                      >
                        <HeroIcon iconName='LockClosedIcon' className='h-4 w-4' />
                        <span>{isZh ? '立即锁定私信箱' : 'Lock Inbox Now'}</span>
                      </button>
                    )}
                  </div>

                  <span className='text-[11px] text-[#1D9BF0] font-medium'>
                    ECDH P-256 · AES-256-GCM
                  </span>
                </div>
              </div>
            )}
          </section>
        )}

        {/* 区块三：主页隐私与外观显示 */}
        {(section === 'all' || section === 'privacy') && (
          <>
            <section className='rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] bg-white dark:bg-black p-5 shadow-xs space-y-4'>
              <div className='flex items-center gap-3 border-b border-[#EFF3F4] dark:border-[#2F3336] pb-3'>
                <div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1D9BF0]/10 text-[#1D9BF0]'>
                  <HeroIcon iconName='ShieldCheckIcon' className='h-5 w-5' />
                </div>
                <div>
                  <h2 className='text-base font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
                    {isZh ? '个人主页隐私' : 'Profile Privacy'}
                  </h2>
                  <p className='text-xs text-[#536471] dark:text-[#71767B]'>
                    {isZh ? '控制其他同学访问你主页时的可见范围' : 'Control what others see on your profile'}
                  </p>
                </div>
              </div>

              <label className='flex min-h-[44px] items-center justify-between gap-4 cursor-pointer select-none'>
                <div>
                  <p className='text-sm font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
                    {isZh ? '隐藏我的「喜欢」列表' : 'Hide my Likes tab'}
                  </p>
                  <p className='text-xs text-[#536471] dark:text-[#71767B]'>
                    {isZh ? '开启后仅你自己可查看主页上的点赞记录' : 'Only you can view your liked posts'}
                  </p>
                </div>
                <input
                  type='checkbox'
                  checked={hideLikes}
                  disabled={savingPrivacy}
                  onChange={(e) => void handleTogglePrivacy('hideLikes', e.target.checked)}
                  className='w-[1.25em] h-[1.25em] aspect-square m-0 shrink-0 accent-[#1D9BF0] rounded cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D9BF0] disabled:cursor-not-allowed disabled:opacity-50'
                />
              </label>

              <label className='flex min-h-[44px] items-center justify-between gap-4 pt-3 border-t border-[#EFF3F4] dark:border-[#2F3336] cursor-pointer select-none'>
                <div>
                  <p className='text-sm font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
                    {isZh ? '隐藏我的「收藏」列表' : 'Hide my Bookmarks'}
                  </p>
                  <p className='text-xs text-[#536471] dark:text-[#71767B]'>
                    {isZh ? '开启后仅你自己可查看收藏内容' : 'Only you can view your bookmarked posts'}
                  </p>
                </div>
                <input
                  type='checkbox'
                  checked={hideBookmarks}
                  disabled={savingPrivacy}
                  onChange={(e) => void handleTogglePrivacy('hideBookmarks', e.target.checked)}
                  className='w-[1.25em] h-[1.25em] aspect-square m-0 shrink-0 accent-[#1D9BF0] rounded cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D9BF0] disabled:cursor-not-allowed disabled:opacity-50'
                />
              </label>
            </section>

            {/* 推荐流算法设置 */}
            <section className='rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] bg-white dark:bg-black p-5 shadow-xs space-y-4'>
              <div className='flex items-center gap-3 border-b border-[#EFF3F4] dark:border-[#2F3336] pb-3'>
                <div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1D9BF0]/10 text-[#1D9BF0]'>
                  <HeroIcon iconName='SparklesIcon' className='h-5 w-5' />
                </div>
                <div>
                  <h2 className='text-base font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
                    {isZh ? '推荐算法设置' : 'Recommendation Algorithm'}
                  </h2>
                  <p className='text-xs text-[#536471] dark:text-[#71767B]'>
                    {isZh
                      ? '默认已开启「精选 + 近期 7:3 混排」与「看过的内容自动往后排」'
                      : '7:3 curated + fresh ranking with automatic seen-post demotion is on by default'}
                  </p>
                </div>
              </div>

              <label className='flex min-h-[44px] items-center justify-between gap-4 cursor-pointer select-none'>
                <div>
                  <div className='flex items-center gap-2'>
                    <p className='text-sm font-bold text-[#0F1419] dark:text-[#E7E9EA]'>
                      {isZh ? '下拉刷新强力换一批' : 'Stronger refresh shuffle'}
                    </p>
                    <span className='rounded-full bg-[#EFF3F4] dark:bg-[#16181C] px-2 py-0.5 text-[10px] font-bold text-[#536471] dark:text-[#71767B]'>
                      {isZh ? '已默认看过后排' : 'Seen-demote on'}
                    </span>
                  </div>
                  <p className='text-xs text-[#536471] dark:text-[#71767B] leading-relaxed mt-0.5'>
                    {isZh
                      ? '系统已默认自动把看过的帖子往后排、优先推荐未读精华与新帖；开启后下拉刷新时会进一步加大随机换一批力度'
                      : 'Seen posts automatically rotate down by default; enable for stronger randomization when refreshing'}
                  </p>
                </div>
                <input
                  type='checkbox'
                  checked={reduceDuplicateRecs}
                  disabled={savingPrivacy}
                  onChange={(e) => void handleTogglePrivacy('reduceDuplicateRecs', e.target.checked)}
                  className='w-[1.25em] h-[1.25em] aspect-square m-0 shrink-0 accent-[#1D9BF0] rounded cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D9BF0] disabled:cursor-not-allowed disabled:opacity-50'
                />
              </label>
            </section>

            {/* 外观显示与语言 */}
            <section className='rounded-2xl border border-[#EFF3F4] dark:border-[#2F3336] bg-white dark:bg-black p-5 shadow-xs space-y-4'>
              <div className='flex items-center gap-3 border-b border-[#EFF3F4] dark:border-[#2F3336] pb-3'>
                <div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1D9BF0]/10 text-[#1D9BF0]'>
                  <HeroIcon iconName='PaintBrushIcon' className='h-5 w-5' />
                </div>
                <div>
                  <h2 className='text-base font-extrabold text-[#0F1419] dark:text-[#E7E9EA]'>
                    {isZh ? '显示、主题与语言' : 'Display, Theme & Language'}
                  </h2>
                  <p className='text-xs text-[#536471] dark:text-[#71767B]'>
                    {isZh ? '自定义深浅外观、主题强调色与界面语言' : 'Customize theme, accent color and language'}
                  </p>
                </div>
              </div>

              <div className='space-y-1.5'>
                <p className='text-xs font-bold text-[#536471] dark:text-[#71767B]'>
                  {isZh ? '界面语言 / Language' : 'Language'}
                </p>
                <div className='grid grid-cols-2 gap-2.5'>
                  <button
                    type='button'
                    onClick={() => setLocale('zh')}
                    className={cn(
                      'flex items-center justify-between rounded-xl border px-4 py-2.5 text-sm font-bold transition',
                      locale === 'zh'
                        ? 'border-[#1D9BF0] bg-[#1D9BF0]/10 text-[#1D9BF0]'
                        : 'border-[#EFF3F4] dark:border-[#2F3336] text-[#536471] dark:text-[#71767B]'
                    )}
                  >
                    <span>简体中文</span>
                    {locale === 'zh' && <HeroIcon iconName='CheckIcon' className='h-4 w-4' />}
                  </button>
                  <button
                    type='button'
                    onClick={() => setLocale('en')}
                    className={cn(
                      'flex items-center justify-between rounded-xl border px-4 py-2.5 text-sm font-bold transition',
                      locale === 'en'
                        ? 'border-[#1D9BF0] bg-[#1D9BF0]/10 text-[#1D9BF0]'
                        : 'border-[#EFF3F4] dark:border-[#2F3336] text-[#536471] dark:text-[#71767B]'
                    )}
                  >
                    <span>English</span>
                    {locale === 'en' && <HeroIcon iconName='CheckIcon' className='h-4 w-4' />}
                  </button>
                </div>
              </div>

              <div className='space-y-1.5'>
                <p className='text-xs font-bold text-[#536471] dark:text-[#71767B]'>
                  {isZh ? '主题强调色' : 'Accent Color'}
                </p>
                <div className='grid grid-cols-6 justify-items-center gap-2 rounded-2xl bg-[#F7F9F9] dark:bg-[#16181C] py-3'>
                  {accentsColor.map((accentColor) => (
                    <InputAccentRadio type={accentColor} key={accentColor} />
                  ))}
                </div>
              </div>

              <div className='space-y-1.5'>
                <p className='text-xs font-bold text-[#536471] dark:text-[#71767B]'>
                  {isZh ? '背景模式' : 'Background'}
                </p>
                <div className='grid grid-rows-3 xs:grid-cols-3 xs:grid-rows-none gap-2.5 rounded-2xl bg-[#F7F9F9] dark:bg-[#16181C] p-3'>
                  {themes.map(([themeType, labelZh, labelEn]) => (
                    <InputThemeRadio
                      type={themeType}
                      label={isZh ? labelZh : labelEn}
                      key={themeType}
                    />
                  ))}
                </div>
              </div>
            </section>
          </>
        )}
      </div>

      {currentUid && (
        <KeyBackupModal
          open={isKeyModalOpen}
          closeModal={() => setIsKeyModalOpen(false)}
          currentUid={currentUid}
        />
      )}
    </MainContainer>
  );
}

SettingsPage.getLayout = (page: ReactElement): ReactNode => (
  <MainLayout>
    <ProtectedLayout>
      <HomeLayout>{page}</HomeLayout>
    </ProtectedLayout>
  </MainLayout>
);
