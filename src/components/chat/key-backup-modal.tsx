// src/components/chat/key-backup-modal.tsx
import { useState, useRef } from 'react';
import { Modal } from '@components/modal/modal';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';
import { useKeyBackup } from '@lib/client/useKeyBackup';
import { useI18n } from '@lib/i18n';

interface KeyBackupModalProps {
  open: boolean;
  closeModal: () => void;
  currentUid?: string;
}

export function KeyBackupModal({ open, closeModal, currentUid }: KeyBackupModalProps): JSX.Element {
  const { t } = useI18n();
  const {
    hasKey,
    fingerprint,
    exportArmoredCode,
    downloadBackupFile,
    restoreFromInput,
    regenerateNewKeypair
  } = useKeyBackup(currentUid);

  const [activeTab, setActiveTab] = useState<'export' | 'import'>('export');
  const [copied, setCopied] = useState<boolean>(false);
  const [showMask, setShowMask] = useState<boolean>(true);
  const [importText, setImportText] = useState<string>('');
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [importStatus, setImportStatus] = useState<{ success?: boolean; message?: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 导出单行代码
  let armoredCode = '';
  if (hasKey && currentUid) {
    try {
      armoredCode = exportArmoredCode();
    } catch {
      armoredCode = '';
    }
  }

  const handleCopy = () => {
    if (!armoredCode) return;
    navigator.clipboard.writeText(armoredCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const handleImportSubmit = async () => {
    if (!importText.trim()) return;
    setIsImporting(true);
    setImportStatus(null);
    try {
      const res = await restoreFromInput(importText.trim());
      setImportStatus({
        success: true,
        message: `私钥恢复成功！公钥指纹: ${res.fingerprint}，已原地解锁所有密文。`
      });
      setTimeout(() => {
        closeModal();
      }, 1800);
    } catch (err: any) {
      setImportStatus({
        success: false,
        message: err.message || '导入恢复失败，请检查备份数据格式与账号归属'
      });
    } finally {
      setIsImporting(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (content) {
        setImportText(content);
      }
    };
    reader.readAsText(file);
  };

  return (
    <Modal open={open} closeModal={closeModal} modalClassName='max-w-lg w-[94vw] max-h-[86dvh] overflow-y-auto bg-main-background rounded-3xl p-5 sm:p-6 shadow-2xl border border-light-border dark:border-dark-border'>
      <div className='flex items-center justify-between border-b border-light-border dark:border-dark-border pb-3 mb-4'>
        <div className='flex items-center gap-2'>
          <HeroIcon iconName='KeyIcon' className='h-6 w-6 text-main-accent' />
          <h2 className='text-lg font-bold text-light-primary dark:text-dark-primary'>
            {t('messages.key_modal_title') || '端到端加密私钥备份与恢复'}
          </h2>
        </div>
        <button
          onClick={closeModal}
          className='text-light-secondary dark:text-dark-secondary hover:text-light-primary dark:hover:text-dark-primary p-1 rounded-full'
        >
          <HeroIcon iconName='XMarkIcon' className='h-5 w-5' />
        </button>
      </div>

      {/* 选项卡切换 */}
      <div className='flex gap-2 p-1 bg-main-sidebar-background rounded-lg mb-4'>
        <button
          className={`flex-1 py-1.5 text-sm font-medium rounded-md transition-colors ${
            activeTab === 'export'
              ? 'bg-main-background text-light-primary dark:text-dark-primary shadow-sm font-bold'
              : 'text-light-secondary dark:text-dark-secondary hover:text-light-primary'
          }`}
          onClick={() => setActiveTab('export')}
        >
          {t('messages.tab_export') || '导出密钥备份'}
        </button>
        <button
          className={`flex-1 py-1.5 text-sm font-medium rounded-md transition-colors ${
            activeTab === 'import'
              ? 'bg-main-background text-light-primary dark:text-dark-primary shadow-sm font-bold'
              : 'text-light-secondary dark:text-dark-secondary hover:text-light-primary'
          }`}
          onClick={() => setActiveTab('import')}
        >
          {t('messages.tab_import') || '导入私钥恢复'}
        </button>
      </div>

      {activeTab === 'export' ? (
        <div className='space-y-4'>
          {fingerprint && (
            <div className='p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-600 dark:text-emerald-400'>
              <div className='font-semibold flex items-center gap-1.5'>
                <HeroIcon iconName='ShieldCheckIcon' className='h-4 w-4' />
                当前公钥指纹 (Verified Fingerprint):
              </div>
              <div className='font-mono mt-1 break-all'>{fingerprint}</div>
            </div>
          )}

          <div>
            <div className='flex items-center justify-between mb-1'>
              <label className='text-xs font-semibold text-light-secondary dark:text-dark-secondary'>
                便携式单行备份码 (Armored Backup Code):
              </label>
              <button
                type='button'
                onClick={() => setShowMask(!showMask)}
                className='text-xs text-main-accent hover:underline flex items-center gap-1'
              >
                <HeroIcon iconName={showMask ? 'EyeIcon' : 'EyeSlashIcon'} className='h-3.5 w-3.5' />
                {showMask ? '显示' : '隐藏防窥'}
              </button>
            </div>
            <div className='relative'>
              <textarea
                readOnly
                rows={3}
                value={showMask ? '••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••' : armoredCode}
                className='w-full font-mono text-xs p-2.5 rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background text-light-primary dark:text-dark-primary select-all resize-none'
              />
            </div>
          </div>

          <div className='flex gap-3 pt-2'>
            <Button
              className='flex-1 bg-main-accent text-white py-2 rounded-xl text-sm font-bold hover:brightness-95 flex items-center justify-center gap-1.5'
              onClick={handleCopy}
              disabled={!armoredCode}
            >
              <HeroIcon iconName={copied ? 'CheckIcon' : 'ClipboardDocumentIcon'} className='h-4 w-4' />
              {copied ? '已复制到剪贴板' : '一键复制备份码'}
            </Button>
            <Button
              className='flex-1 border border-light-border dark:border-dark-border text-light-primary dark:text-dark-primary py-2 rounded-xl text-sm font-bold hover:bg-light-primary/5 flex items-center justify-center gap-1.5'
              onClick={downloadBackupFile}
              disabled={!hasKey}
            >
              <HeroIcon iconName='ArrowDownTrayIcon' className='h-4 w-4' />
              下载 JSON 文件
            </Button>
          </div>

          <p className='text-xs text-light-secondary dark:text-dark-secondary leading-relaxed pt-1'>
            🔒 <strong>零知识安全声明</strong>：私钥由您的浏览器在本地生成，绝不会上传到服务器。请妥善保存此备份码或备份文件（可存入密码管理器）。换设备或清理缓存后需导入此私钥以解密历史私信。
          </p>
        </div>
      ) : (
        <div className='space-y-4'>
          <div>
            <div className='flex items-center justify-between mb-1'>
              <label className='text-xs font-semibold text-light-secondary dark:text-dark-secondary'>
                粘贴单行备份码或 JSON 格式:
              </label>
              <button
                type='button'
                onClick={() => fileInputRef.current?.click()}
                className='text-xs text-main-accent hover:underline flex items-center gap-1'
              >
                <HeroIcon iconName='DocumentArrowUpIcon' className='h-3.5 w-3.5' />
                上传备份文件
              </button>
              <input
                ref={fileInputRef}
                type='file'
                accept='.json,application/json'
                className='hidden'
                onChange={handleFileUpload}
              />
            </div>
            <textarea
              rows={4}
              placeholder='粘贴 XCBACKUP-... 或完整 JSON 密钥内容'
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              className='w-full font-mono text-xs p-2.5 rounded-lg border border-light-border dark:border-dark-border bg-main-sidebar-background text-light-primary dark:text-dark-primary resize-none focus:outline-none focus:border-main-accent'
            />
          </div>

          {importStatus && (
            <div
              className={`p-3 rounded-lg text-xs leading-relaxed ${
                importStatus.success
                  ? 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                  : 'bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400'
              }`}
            >
              {importStatus.message}
            </div>
          )}

          <div className='pt-2'>
            <Button
              className='w-full bg-main-accent text-white py-2 rounded-xl text-sm font-bold hover:brightness-95 flex items-center justify-center gap-1.5'
              onClick={handleImportSubmit}
              disabled={isImporting || !importText.trim()}
            >
              <HeroIcon iconName='ArrowPathIcon' className={`h-4 w-4 ${isImporting ? 'animate-spin' : ''}`} />
              {isImporting ? '校验并恢复中...' : '确认导入私钥'}
            </Button>
          </div>

          <div className='border-t border-light-border dark:border-dark-border pt-3'>
            <div className='flex items-center justify-between'>
              <span className='text-xs text-light-secondary dark:text-dark-secondary'>丢失旧私钥？</span>
              <button
                type='button'
                onClick={async () => {
                  if (confirm('警告：重新生成密钥对将导致无法解密此前的历史密文，确定生成吗？')) {
                    await regenerateNewKeypair();
                    closeModal();
                  }
                }}
                className='text-xs text-red-500 hover:underline'
              >
                重新生成新密钥对
              </button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
