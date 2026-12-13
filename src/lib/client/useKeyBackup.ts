// src/lib/client/useKeyBackup.ts
import { useState, useEffect, useCallback } from 'react';
import {
  hasLocalPrivateKey,
  getLocalKeyRecord,
  exportArmoredBackupCode,
  downloadKeyBackupFile,
  importAndRestoreKeyBackup,
  generateEcdhKeypair,
  exportPublicKey,
  exportPrivateKey,
  calculateFingerprint,
  saveLocalKeyRecord,
  loadActiveCryptoKeys,
  syncLocalKeysToAutoVault
} from './crypto';

export interface UseKeyBackupReturn {
  hasKey: boolean;
  fingerprint: string | null;
  publicKeyBase64: string | null;
  exportArmoredCode: () => string;
  downloadBackupFile: () => void;
  restoreFromInput: (rawInput: string | Record<string, unknown>) => Promise<{ success: boolean; fingerprint: string }>;
  regenerateNewKeypair: () => Promise<void>;
  refreshKeyStatus: () => void;
}

export function useKeyBackup(currentUid?: string): UseKeyBackupReturn {
  const [hasKey, setHasKey] = useState<boolean>(false);
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [publicKeyBase64, setPublicKeyBase64] = useState<string | null>(null);

  const checkStatus = useCallback(() => {
    if (!currentUid) {
      setHasKey(false);
      setFingerprint(null);
      setPublicKeyBase64(null);
      return;
    }
    const exists = hasLocalPrivateKey(currentUid);
    setHasKey(exists);
    if (exists) {
      const record = getLocalKeyRecord(currentUid);
      setFingerprint(record?.publicKeyFingerprint || null);
      setPublicKeyBase64(record?.publicKey || null);
    } else {
      setFingerprint(null);
      setPublicKeyBase64(null);
    }
  }, [currentUid]);

  useEffect(() => {
    checkStatus();

    const handleKeyChange = () => {
      checkStatus();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('storage', handleKeyChange);
      window.addEventListener('xcampus-key-restored', handleKeyChange);
      return () => {
        window.removeEventListener('storage', handleKeyChange);
        window.removeEventListener('xcampus-key-restored', handleKeyChange);
      };
    }
  }, [checkStatus]);

  const exportArmoredCode = useCallback(() => {
    if (!currentUid) throw new Error('未提供有效 UID');
    return exportArmoredBackupCode(currentUid);
  }, [currentUid]);

  const downloadBackupFile = useCallback(() => {
    if (!currentUid) throw new Error('未提供有效 UID');
    downloadKeyBackupFile(currentUid);
  }, [currentUid]);

  const restoreFromInput = useCallback(
    async (rawInput: string | Record<string, unknown>) => {
      if (!currentUid) throw new Error('请先登录再导入私钥');
      const res = await importAndRestoreKeyBackup(rawInput, currentUid);
      checkStatus();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid: currentUid } }));
      }
      return res;
    },
    [currentUid, checkStatus]
  );

  const regenerateNewKeypair = useCallback(async () => {
    if (!currentUid) throw new Error('未提供有效 UID');
    const pair = await generateEcdhKeypair();
    const [pubKey, privKey] = await Promise.all([
      exportPublicKey(pair.publicKey),
      exportPrivateKey(pair.privateKey)
    ]);
    const fp = await calculateFingerprint(pubKey);

    saveLocalKeyRecord({
      version: 1,
      uid: currentUid,
      publicKey: pubKey,
      publicKeyFingerprint: fp,
      privateKeyPkcs8: privKey,
      createdAt: Date.now()
    });

    await loadActiveCryptoKeys(currentUid);
    await syncLocalKeysToAutoVault(currentUid, true);
    checkStatus();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('xcampus-key-restored', { detail: { uid: currentUid } }));
    }
  }, [currentUid, checkStatus]);

  return {
    hasKey,
    fingerprint,
    publicKeyBase64,
    exportArmoredCode,
    downloadBackupFile,
    restoreFromInput,
    regenerateNewKeypair,
    refreshKeyStatus: checkStatus
  };
}
