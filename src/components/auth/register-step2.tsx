import { useState, useRef, useEffect } from 'react';
import cn from 'clsx';
import {
  getPendingRegistrationPublicKey,
  prepareRegistrationCryptoKeys,
  commitRegistrationCryptoKeys
} from '@lib/client/crypto';
import { persistClientAuthSession } from '@lib/context/auth-context';
import { HeroIcon } from '@components/ui/hero-icon';
import { AvatarCropModal } from '@components/modal/avatar-crop-modal';
import { FloatingInput } from './floating-input';
import { PRESET_AVATARS } from './avatar-picker';
import { parseStudentIdFromAccount } from './register-step1';
import type { Step1FormData } from './register-step1';
import type { ChangeEvent } from 'react';

export interface Step2FormData {
  avatar: string;
  bannerUrl: string;
  bio: string;
  gender: string;
  birthday: string;
  grade: string;
  className: string;
}

interface Step2ApiResponse {
  success: boolean;
  token?: string;
  user?: unknown;
  error?: string;
  code?: string;
}

interface RegisterStep2Props {
  step1Data: Step1FormData;
  initialData: Step2FormData;
  onUpdateData?: (data: Step2FormData) => void;
  onBack: () => void;
  onInvalidateStep1?: () => void;
  onSuccess: () => void;
}

const PRESET_BANNERS: { id: string; label: string; color: string; dataUri: string }[] = [
  {
    id: 'none',
    label: '默认',
    color: '#CBD5E1',
    dataUri: ''
  },
  {
    id: 'campus-blue',
    label: '蓝韵',
    color: '#0284c7',
    dataUri:
      'data:image/svg+xml;utf8,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 200"><defs><linearGradient id="g1" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#0f172a"/><stop offset="50%" stop-color="#1e3a8a"/><stop offset="100%" stop-color="#0284c7"/></linearGradient></defs><rect width="600" height="200" fill="url(#g1)"/><circle cx="520" cy="40" r="90" fill="#38bdf8" fill-opacity="0.15"/><circle cx="100" cy="170" r="110" fill="#60a5fa" fill-opacity="0.12"/></svg>'
      )
  },
  {
    id: 'aurora-night',
    label: '极光',
    color: '#6366f1',
    dataUri:
      'data:image/svg+xml;utf8,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 200"><defs><linearGradient id="g2" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#111827"/><stop offset="50%" stop-color="#312e81"/><stop offset="100%" stop-color="#701a75"/></linearGradient></defs><rect width="600" height="200" fill="url(#g2)"/><circle cx="460" cy="150" r="100" fill="#c084fc" fill-opacity="0.16"/><circle cx="140" cy="40" r="70" fill="#818cf8" fill-opacity="0.15"/></svg>'
      )
  },
  {
    id: 'sunset-amber',
    label: '余晖',
    color: '#d97706',
    dataUri:
      'data:image/svg+xml;utf8,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 200"><defs><linearGradient id="g3" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#451a03"/><stop offset="50%" stop-color="#9a3412"/><stop offset="100%" stop-color="#d97706"/></linearGradient></defs><rect width="600" height="200" fill="url(#g3)"/><circle cx="480" cy="60" r="80" fill="#fde68a" fill-opacity="0.18"/></svg>'
      )
  }
];

const GENDER_OPTIONS = [
  { value: '', label: '保密' },
  { value: '男', label: '男' },
  { value: '女', label: '女' }
];

export function RegisterStep2({
  step1Data,
  initialData,
  onUpdateData,
  onBack,
  onInvalidateStep1,
  onSuccess
}: RegisterStep2Props): JSX.Element {
  const parsedStudent =
    step1Data.parsedStudent ?? parseStudentIdFromAccount(step1Data.account);

  const [avatar, setAvatar] = useState(
    initialData.avatar || step1Data.avatar || PRESET_AVATARS[0].svgDataUri
  );
  const [bannerUrl, setBannerUrl] = useState(initialData.bannerUrl || '');
  const [bio, setBio] = useState(initialData.bio || '');
  const [gender, setGender] = useState(initialData.gender || '');
  const [birthday, setBirthday] = useState(initialData.birthday || '');
  const [grade, setGrade] = useState(
    initialData.grade || parsedStudent?.grade || ''
  );
  const [className, setClassName] = useState(
    initialData.className || parsedStudent?.className || ''
  );

  // 当第一步账号解析出学号信息且当前未手动修改时，自动填入年级与班级
  useEffect(() => {
    if (parsedStudent) {
      if (!grade) setGrade(parsedStudent.grade);
      if (!className) setClassName(parsedStudent.className);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsedStudent?.summary]);

  const [cropRawImage, setCropRawImage] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const bannerInputRef = useRef<HTMLInputElement | null>(null);

  const syncFormData = (partial: Partial<Step2FormData>): void => {
    if (!onUpdateData) return;
    onUpdateData({
      avatar,
      bannerUrl,
      bio,
      gender,
      birthday,
      grade,
      className,
      ...partial
    });
  };

  const handleAvatarFileSelect = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const result = ev.target?.result as string;
      if (result) {
        setCropRawImage(result);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleBannerUpload = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const result = event.target?.result as string;
      if (!result) return;

      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          const targetW = 900;
          const targetH = 300;
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            const targetRatio = targetW / targetH;
            const srcRatio = img.width / img.height;
            let sx = 0,
              sy = 0,
              sw = img.width,
              sh = img.height;
            if (srcRatio > targetRatio) {
              sw = img.height * targetRatio;
              sx = (img.width - sw) / 2;
            } else {
              sh = img.width / targetRatio;
              sy = (img.height - sh) / 2;
            }
            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetW, targetH);
            const compressed = canvas.toDataURL('image/jpeg', 0.78);
            setBannerUrl(compressed);
            syncFormData({ bannerUrl: compressed });
            return;
          }
        } catch {
          // fallback
        }
        setBannerUrl(result);
        syncFormData({ bannerUrl: result });
      };
      img.onerror = () => {
        setBannerUrl(result);
        syncFormData({ bannerUrl: result });
      };
      img.src = result;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const submitRegistration = async (): Promise<void> => {
    if (loading) return;

    if (!step1Data.step1Token || !step1Data.assignedUid) {
      setGlobalError('注册会话已失效，请返回第一步重新确认');
      return;
    }

    setLoading(true);
    setGlobalError(undefined);

    try {
      let cryptoKeys = getPendingRegistrationPublicKey(step1Data.assignedUid);
      if (!cryptoKeys || !cryptoKeys.publicKey)
        cryptoKeys = await prepareRegistrationCryptoKeys(step1Data.assignedUid);

      const res = await fetch('/api/auth/register/step2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          step1Token: step1Data.step1Token,
          avatar: avatar || PRESET_AVATARS[0].svgDataUri,
          bannerUrl: bannerUrl || null,
          bio: bio.trim(),
          gender,
          birthday: birthday.trim(),
          grade: grade.trim() || parsedStudent?.grade || '',
          class: className.trim() || parsedStudent?.className || '',
          className: className.trim() || parsedStudent?.className || '',
          publicKey: cryptoKeys.publicKey,
          publicKeyFingerprint: cryptoKeys.publicKeyFingerprint,
          privateKeyPkcs8: cryptoKeys.privateKeyPkcs8
        })
      });

      const data = (await res.json()) as Step2ApiResponse;

      if (!res.ok || !data.success) {
        if (
          data.code === 'INVALID_STEP1_TOKEN' ||
          data.code === 'STEP1_DEVICE_MISMATCH' ||
          data.code === 'STEP2_CHALLENGE_PROOF_INVALID' ||
          data.code === 'STEP2_CHALLENGE_PROOF_EXPIRED'
        ) {
          onInvalidateStep1?.();
        }
        setGlobalError(data.error ?? '完成注册失败，请重试');
        setLoading(false);
        return;
      }

      persistClientAuthSession(data.user, data.token);
      await commitRegistrationCryptoKeys(step1Data.assignedUid, step1Data.account);
      onSuccess();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '网络连接异常，请稍后重试';
      setGlobalError(msg);
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    await submitRegistration();
  };

  return (
    <>
      <AvatarCropModal
        open={!!cropRawImage}
        imageSrc={cropRawImage}
        onClose={() => setCropRawImage(null)}
        onConfirm={(croppedDataUrl) => {
          setAvatar(croppedDataUrl);
          syncFormData({ avatar: croppedDataUrl });
          setCropRawImage(null);
        }}
      />

      <form onSubmit={handleSubmit} className='flex flex-col gap-3.5'>
        {/* 标题与右上角一键跳过 */}
        <div className='flex items-center justify-between gap-2'>
          <div>
            <h2 className='text-xl font-black tracking-tight text-light-primary dark:text-dark-primary'>
              完善主页与校园档案
            </h2>
            <p className='text-xs text-[#536471] dark:text-[#71767B]'>
              均可选填或直接跳过，支持自由框选裁剪头像
            </p>
          </div>
          <button
            type='button'
            disabled={loading}
            onClick={() => void submitRegistration()}
            className='shrink-0 rounded-full border border-light-border dark:border-[#2F3336] px-3 py-1 text-xs font-bold text-[#536471] dark:text-[#71767B] hover:bg-light-primary/5 hover:text-light-primary dark:hover:bg-white/5 dark:hover:text-white transition disabled:opacity-50'
          >
            跳过 →
          </button>
        </div>

        {globalError && (
          <div className='rounded-lg bg-accent-red/10 p-2.5 text-xs text-accent-red font-medium'>
            {globalError}
          </div>
        )}

        {/* 一体化个人主页预览卡片（集成背景图 + 头像上传裁剪 + 预设头像 + 学号徽章） */}
        <div className='overflow-hidden rounded-xl border border-light-border dark:border-[#2F3336] bg-light-primary/[0.02] dark:bg-white/[0.02]'>
          {/* 顶部背景横幅区 */}
          <div className='relative h-20 w-full bg-[#CFD9DE]/50 dark:bg-[#2F3336]/60 overflow-hidden'>
            {bannerUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={bannerUrl}
                alt='背景预览'
                className='h-full w-full object-cover'
              />
            )}

            {/* 左上角预设背景色点 */}
            <div className='absolute left-2.5 top-2.5 flex items-center gap-1.5 rounded-full bg-black/40 backdrop-blur-sm px-2 py-1'>
              {PRESET_BANNERS.map((b) => (
                <button
                  key={b.id}
                  type='button'
                  onClick={() => {
                    setBannerUrl(b.dataUri);
                    syncFormData({ bannerUrl: b.dataUri });
                  }}
                  title={`背景：${b.label}`}
                  style={{ backgroundColor: b.color }}
                  className={cn(
                    'h-3.5 w-3.5 rounded-full transition-transform',
                    bannerUrl === b.dataUri
                      ? 'ring-2 ring-white scale-110'
                      : 'opacity-75 hover:opacity-100'
                  )}
                />
              ))}
            </div>

            {/* 右上角上传自定义背景图 */}
            <input
              type='file'
              accept='image/png,image/jpeg,image/webp,image/gif'
              ref={bannerInputRef}
              onChange={handleBannerUpload}
              className='hidden'
            />
            <button
              type='button'
              onClick={() => bannerInputRef.current?.click()}
              className='absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full bg-black/55 backdrop-blur-sm px-2.5 py-1 text-[11px] font-medium text-white hover:bg-black/75 transition'
            >
              <HeroIcon className='h-3.5 w-3.5' iconName='PhotoIcon' />
              <span>上传背景</span>
            </button>
          </div>

          {/* 底部头像与预设切换栏 */}
          <div className='flex items-center justify-between gap-2 px-3 pb-3 pt-2'>
            <div className='flex items-center gap-2.5'>
              {/* 叠层圆形头像（点击触发上传并打开框选裁剪弹窗） */}
              <input
                type='file'
                accept='image/png,image/jpeg,image/webp,image/gif'
                ref={avatarInputRef}
                onChange={handleAvatarFileSelect}
                className='hidden'
              />
              <button
                type='button'
                onClick={() => avatarInputRef.current?.click()}
                title='点击上传并自由框选头像'
                className='group relative -mt-8 h-14 w-14 shrink-0 overflow-hidden rounded-full ring-2 ring-white dark:ring-black bg-main-background shadow-md'
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={avatar || PRESET_AVATARS[0].svgDataUri}
                  alt='当前头像'
                  className='h-full w-full object-cover'
                />
                <div className='absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity'>
                  <HeroIcon className='h-4 w-4 text-white' iconName='CameraIcon' />
                </div>
              </button>

              {/* 快捷预设小圆点 + 自定义按钮 */}
              <div className='flex flex-col gap-1'>
                <div className='flex items-center gap-1.5'>
                  {PRESET_AVATARS.slice(0, 5).map((preset) => (
                    <button
                      key={preset.id}
                      type='button'
                      onClick={() => {
                        setAvatar(preset.svgDataUri);
                        syncFormData({ avatar: preset.svgDataUri });
                      }}
                      title={preset.label}
                      className={cn(
                        'h-6 w-6 overflow-hidden rounded-full transition-transform',
                        avatar === preset.svgDataUri
                          ? 'ring-2 ring-light-primary dark:ring-white scale-110'
                          : 'opacity-65 hover:opacity-100'
                      )}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={preset.svgDataUri}
                        alt={preset.label}
                        className='h-full w-full object-cover'
                      />
                    </button>
                  ))}
                  <button
                    type='button'
                    onClick={() => avatarInputRef.current?.click()}
                    className='rounded-full border border-light-border dark:border-[#2F3336] px-2 py-0.5 text-[11px] font-medium text-light-primary dark:text-dark-primary hover:bg-light-primary/5 dark:hover:bg-white/5 transition'
                  >
                    自定义裁剪
                  </button>
                </div>
                <div className='flex items-center gap-1.5 text-[11px] text-[#536471] dark:text-[#71767B]'>
                  <span className='font-mono'>@{step1Data.assignedUid}</span>
                  {parsedStudent && (
                    <span className='rounded bg-main-accent/10 px-1.5 py-0.2 font-medium text-main-accent'>
                      {parsedStudent.summary}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 个性签名 */}
        <FloatingInput
          id='register-bio'
          label='个性签名 (选填)'
          value={bio}
          onChange={(e): void => {
            setBio(e.target.value);
            syncFormData({ bio: e.target.value });
          }}
          maxLength={160}
        />

        {/* 性别 与 出生日期 (并排等高紧凑行) */}
        <div className='grid grid-cols-2 gap-2.5'>
          <div className='flex flex-col justify-between rounded-lg border border-[#CFD9DE] dark:border-[#333639] px-3 py-1.5'>
            <span className='text-[11px] text-[#536471] dark:text-[#71767B]'>性别 (选填)</span>
            <div className='flex items-center gap-1 pt-0.5'>
              {GENDER_OPTIONS.map((opt) => (
                <button
                  key={opt.label}
                  type='button'
                  onClick={() => {
                    setGender(opt.value);
                    syncFormData({ gender: opt.value });
                  }}
                  className={cn(
                    'flex-1 rounded-full py-0.5 text-xs font-bold transition',
                    gender === opt.value
                      ? 'bg-light-primary text-white dark:bg-white dark:text-black'
                      : 'text-[#536471] dark:text-[#71767B] hover:bg-light-primary/5 dark:hover:bg-white/5'
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <FloatingInput
            id='register-birthday'
            label='出生日期 (选填)'
            type='date'
            value={birthday}
            onChange={(e): void => {
              setBirthday(e.target.value);
              syncFormData({ birthday: e.target.value });
            }}
          />
        </div>

        {/* 年级 与 班级（由第一步学号自动匹配，也可自由修改） */}
        <div className='grid grid-cols-2 gap-2.5'>
          <FloatingInput
            id='register-grade'
            label='入学年级 (如 24级)'
            value={grade}
            onChange={(e): void => {
              setGrade(e.target.value);
              syncFormData({ grade: e.target.value });
            }}
          />
          <FloatingInput
            id='register-class'
            label='所在班级 (如 1班)'
            value={className}
            onChange={(e): void => {
              setClassName(e.target.value);
              syncFormData({ className: e.target.value });
            }}
          />
        </div>

        {/* 底部操作按钮 */}
        <div className='mt-1 flex items-center gap-2.5'>
          <button
            type='button'
            onClick={onBack}
            disabled={loading}
            className='rounded-full border border-light-border dark:border-[#2F3336] px-4 py-2.5 text-sm font-bold text-light-primary dark:text-dark-primary transition hover:bg-light-primary/5 dark:hover:bg-white/5 active:scale-[0.99] disabled:opacity-50'
          >
            ← 上一步
          </button>

          <button
            type='submit'
            disabled={loading}
            className='flex-1 flex items-center justify-center rounded-full bg-light-primary py-2.5 text-sm sm:text-base font-bold text-white transition hover:opacity-90 active:scale-[0.99] disabled:opacity-50 dark:bg-white dark:text-black'
          >
            {loading ? (
              <div className='h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent' />
            ) : (
              '完成注册进入社区'
            )}
          </button>
        </div>
      </form>
    </>
  );
}
