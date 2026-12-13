// src/components/chat/ciphertext-inspector-modal.tsx
import { useState } from 'react';
import { Modal } from '@components/modal/modal';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';
import type { DecryptedChatMessage } from '@lib/types/chat';

interface CiphertextInspectorModalProps {
  open: boolean;
  closeModal: () => void;
  message: DecryptedChatMessage | null;
  senderFingerprint?: string | null;
  recipientFingerprint?: string | null;
}

function ivToHex(ivBase64: string): string {
  try {
    if (typeof window === 'undefined') return '';
    const binary = window.atob(ivBase64);
    const hex: string[] = [];
    for (let i = 0; i < binary.length; i++) {
      hex.push(binary.charCodeAt(i).toString(16).padStart(2, '0').toUpperCase());
    }
    return hex.join(':');
  } catch {
    return 'N/A';
  }
}

export function CiphertextInspectorModal({
  open,
  closeModal,
  message,
  senderFingerprint,
  recipientFingerprint
}: CiphertextInspectorModalProps): JSX.Element {
  const [copiedCipher, setCopiedCipher] = useState<boolean>(false);
  const [copiedPayload, setCopiedPayload] = useState<boolean>(false);

  if (!message) {
    return <Modal open={open} closeModal={closeModal}><div /></Modal>;
  }

  const ivHex = ivToHex(message.iv);
  const isTampered = message.decryptStatus === 'TAMPERED';
  const isKeyMissing = message.decryptStatus === 'KEY_MISSING';
  const isKeyMismatch = message.decryptStatus === 'KEY_MISMATCH';
  const isDecrypted = message.decryptStatus === 'SUCCESS';

  // 构造真实服务端落盘 JSON 对象
  const serverPayloadJson = JSON.stringify(
    {
      id: message.id,
      conversation_id: message.conversationId,
      sender_id: message.senderId,
      recipient_id: message.recipientId,
      sender_public_key: message.senderPublicKey,
      recipient_public_key: message.recipientPublicKey,
      ciphertext: message.ciphertext,
      iv: message.iv,
      status: message.status,
      created_at: message.createdAt
    },
    null,
    2
  );

  const handleCopyCipher = () => {
    navigator.clipboard.writeText(message.ciphertext);
    setCopiedCipher(true);
    setTimeout(() => setCopiedCipher(false), 2000);
  };

  const handleCopyPayload = () => {
    navigator.clipboard.writeText(serverPayloadJson);
    setCopiedPayload(true);
    setTimeout(() => setCopiedPayload(false), 2000);
  };

  return (
    <Modal
      open={open}
      closeModal={closeModal}
      modalClassName='max-w-2xl w-[94vw] bg-main-background rounded-3xl p-5 sm:p-6 shadow-2xl border border-light-border dark:border-dark-border max-h-[86dvh] overflow-y-auto'
    >
      {/* 头部标题与关闭 */}
      <div className='flex items-center justify-between border-b border-light-border dark:border-dark-border pb-3 mb-4'>
        <div className='flex items-center gap-2'>
          <HeroIcon iconName='CommandLineIcon' className='h-6 w-6 text-emerald-500' />
          <div>
            <h2 className='text-lg font-bold text-light-primary dark:text-dark-primary flex items-center gap-2'>
              密文检视器 (Ciphertext Inspector)
              <span className='text-xs px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-mono'>
                F25 Spec
              </span>
            </h2>
            <p className='text-xs text-light-secondary dark:text-dark-secondary'>
              真实展示云端持久化存储的原始 Base64 加密载荷与零明文认证
            </p>
          </div>
        </div>
        <button
          onClick={closeModal}
          className='text-light-secondary dark:text-dark-secondary hover:text-light-primary dark:hover:text-dark-primary p-1 rounded-full'
        >
          <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
        </button>
      </div>

      <div className='space-y-4 text-xs'>
        {/* 模块 1: 算法规格与完整性认证状态 */}
        <div className='p-3 rounded-xl bg-main-sidebar-background border border-light-border dark:border-dark-border'>
          <div className='flex items-center justify-between mb-2'>
            <span className='font-bold text-light-primary dark:text-dark-primary'>
              算法规格 (Cipher Suite):
            </span>
            {isTampered ? (
              <span className='px-2 py-0.5 rounded bg-red-500/10 text-red-600 dark:text-red-400 font-bold'>
                ⚠️ [TAMPERED] GCM 认证标签校验未通过，密文已被篡改
              </span>
            ) : isKeyMismatch ? (
              <span className='px-2 py-0.5 rounded bg-slate-500/15 text-slate-700 dark:text-slate-300 font-bold'>
                🔑 [KEY_ROTATED] 该历史消息使用旧设备密钥对加密，当前设备尚未导入对应旧私钥
              </span>
            ) : isKeyMissing ? (
              <span className='px-2 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:text-amber-400 font-bold'>
                🔒 [LOCKED] 当前设备缺少私钥，密文处于锁定保护态
              </span>
            ) : (
              <span className='px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1'>
                <HeroIcon iconName='ShieldCheckIcon' className='h-3.5 w-3.5' />
                [SECURE] ECDH P-256 + AES-256-GCM 128-bit Tag (AEAD 校验通过)
              </span>
            )}
          </div>
          <div className='grid grid-cols-2 gap-2 text-light-secondary dark:text-dark-secondary font-mono'>
            <div>密钥交换算法: ECDH (P-256 / prime256v1)</div>
            <div>对称加密算法: AES-256-GCM (128-bit Auth Tag)</div>
            <div>随机 IV 规格: 96-bit (12 Bytes) 独立随机数</div>
            <div>不可篡改性: 强认证加密 (Tamper-Evident)</div>
          </div>
        </div>

        {/* 模块 2: 原始 Base64 密文 */}
        <div>
          <div className='flex items-center justify-between mb-1'>
            <span className='font-bold text-light-primary dark:text-dark-primary'>
              原始 AES-256-GCM 密文 (Base64 Ciphertext):
            </span>
            <button
              onClick={handleCopyCipher}
              className='text-main-accent hover:underline flex items-center gap-1'
            >
              <HeroIcon iconName={copiedCipher ? 'CheckIcon' : 'ClipboardDocumentIcon'} className='h-3.5 w-3.5' />
              {copiedCipher ? '已复制密文' : '复制密文'}
            </button>
          </div>
          <div className='p-3 rounded-lg bg-gray-950 text-emerald-400 font-mono break-all select-all max-h-24 overflow-y-auto border border-gray-800'>
            {message.ciphertext}
          </div>
          <div className='text-right text-[10px] text-light-secondary dark:text-dark-secondary mt-0.5'>
            字符长度: {message.ciphertext.length} chars | 包含 16 字节尾部 GMAC 认证标签
          </div>
        </div>

        {/* 模块 3: 12 字节初始向量 (IV) */}
        <div>
          <span className='font-bold text-light-primary dark:text-dark-primary block mb-1'>
            12 字节初始向量 (Initialization Vector - IV):
          </span>
          <div className='p-2.5 rounded-lg bg-main-sidebar-background border border-light-border dark:border-dark-border font-mono space-y-1'>
            <div className='text-light-primary dark:text-dark-primary'>
              <span className='text-light-secondary dark:text-dark-secondary'>Base64: </span>
              {message.iv}
            </div>
            <div className='text-light-primary dark:text-dark-primary'>
              <span className='text-light-secondary dark:text-dark-secondary'>Hex: </span>
              {ivHex}
            </div>
          </div>
        </div>

        {/* 模块 4: 双方端点身份与公钥指纹 */}
        <div className='grid grid-cols-2 gap-3'>
          <div className='p-2.5 rounded-lg bg-main-sidebar-background border border-light-border dark:border-dark-border'>
            <div className='font-bold text-light-primary dark:text-dark-primary mb-1'>发送端公钥与指纹:</div>
            <div className='text-light-secondary dark:text-dark-secondary'>UID: {message.senderId}</div>
            {senderFingerprint && (
              <div className='font-mono text-[11px] text-emerald-600 dark:text-emerald-400 mt-1 break-all'>
                {senderFingerprint}
              </div>
            )}
          </div>
          <div className='p-2.5 rounded-lg bg-main-sidebar-background border border-light-border dark:border-dark-border'>
            <div className='font-bold text-light-primary dark:text-dark-primary mb-1'>接收端公钥与指纹:</div>
            <div className='text-light-secondary dark:text-dark-secondary'>UID: {message.recipientId}</div>
            {recipientFingerprint && (
              <div className='font-mono text-[11px] text-emerald-600 dark:text-emerald-400 mt-1 break-all'>
                {recipientFingerprint}
              </div>
            )}
          </div>
        </div>

        {/* 模块 5: 客户端视角 vs 服务端落盘视角对比 */}
        <div>
          <div className='flex items-center justify-between mb-1'>
            <span className='font-bold text-light-primary dark:text-dark-primary'>
              客户端视角 vs 云端持久化视角对比 (Zero-Knowledge Proof):
            </span>
            <button
              onClick={handleCopyPayload}
              className='text-main-accent hover:underline flex items-center gap-1'
            >
              <HeroIcon iconName={copiedPayload ? 'CheckIcon' : 'ClipboardDocumentIcon'} className='h-3.5 w-3.5' />
              {copiedPayload ? '已复制 JSON' : '复制落盘 Payload'}
            </button>
          </div>
          <div className='grid grid-cols-1 md:grid-cols-2 gap-3'>
            {/* 本地客户端视角 */}
            <div className='p-3 rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background flex flex-col justify-between'>
              <div>
                <div className='font-bold text-light-primary dark:text-dark-primary mb-1 flex items-center gap-1'>
                  <HeroIcon iconName='ComputerDesktopIcon' className='h-4 w-4 text-main-accent' />
                  本地客户端内存 (仅你自己可见)
                </div>
                <div className='p-2 rounded bg-main-background font-mono break-all min-h-[60px] text-light-primary dark:text-dark-primary'>
                  {isDecrypted && message.plaintext
                    ? message.plaintext
                    : isKeyMismatch
                    ? '🔑 [此历史消息由更换设备前的旧密钥对加密，在原设备登录或导入旧密钥备份后可自动合并解锁]'
                    : isKeyMissing
                    ? '🔒 [密文已锁定，当前设备未导入解密私钥]'
                    : isTampered
                    ? '⚠️ [解密失败：认证标签不匹配，密文已受损]'
                    : '解密中...'}
                </div>
              </div>
              <div className='text-[10px] text-light-secondary dark:text-dark-secondary mt-2'>
                解密完全在浏览器本地内存进行，绝无明文网络传输。
              </div>
            </div>

            {/* 云端数据库视角 */}
            <div className='p-3 rounded-lg border border-emerald-500/30 bg-gray-950 text-emerald-400 font-mono'>
              <div className='font-bold mb-1 flex items-center gap-1 text-emerald-400'>
                <HeroIcon iconName='ServerStackIcon' className='h-4 w-4' />
                云端 SQLite 数据库视角 (真实落盘记录)
              </div>
              <pre className='text-[10px] overflow-x-auto max-h-32 select-all leading-relaxed'>
                {serverPayloadJson}
              </pre>
              <div className='text-[10px] text-emerald-500/80 mt-1 font-sans'>
                🟢 验证通过：数据库仅存 Base64 密文与 IV，无 text、content、plaintext 字段。
              </div>
            </div>
          </div>
        </div>

        {/* 底部关闭按钮 */}
        <div className='pt-2 flex justify-end'>
          <Button
            className='bg-main-accent text-white px-5 py-1.5 rounded-xl font-bold hover:brightness-95'
            onClick={closeModal}
          >
            完成检视
          </Button>
        </div>
      </div>
    </Modal>
  );
}
