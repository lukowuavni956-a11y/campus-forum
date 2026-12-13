import { useState, useEffect } from 'react';
import Link from 'next/link';
import { toast } from 'react-hot-toast';
import cn from 'clsx';
import { useUser } from '@lib/context/user-context';
import { useModal } from '@lib/hooks/useModal';
import { updateUserData, uploadImages } from '@lib/firebase/utils';
import { sleep } from '@lib/utils';
import { getImagesData } from '@lib/validation';
import { Modal } from '@components/modal/modal';
import { EditProfileModal } from '@components/modal/edit-profile-modal';
import { AvatarCropModal } from '@components/modal/avatar-crop-modal';
import { Button } from '@components/ui/button';
import { HeroIcon } from '@components/ui/hero-icon';
import { InputField } from '@components/input/input-field';
import type { ChangeEvent, KeyboardEvent } from 'react';
import type { FilesWithId } from '@lib/types/file';
import type { User, EditableData, EditableUserData } from '@lib/types/user';
import type { InputFieldProps } from '@components/input/input-field';

type RequiredInputFieldProps = Omit<InputFieldProps, 'handleChange'> & {
  inputId: EditableData;
};

type UserImages = Record<
  Extract<EditableData, 'photoURL' | 'coverPhotoURL'>,
  FilesWithId
>;

type TrimmedTexts = Pick<
  EditableUserData,
  Exclude<EditableData, 'photoURL' | 'coverPhotoURL'>
>;

type UserEditProfileProps = {
  hide?: boolean;
};

export function UserEditProfile({ hide }: UserEditProfileProps): JSX.Element {
  const { user } = useUser();
  const { open, openModal, closeModal } = useModal();

  const [loading, setLoading] = useState(false);
  const [cropImageSrc, setCropImageSrc] = useState<string | null>(null);

  const {
    bio,
    name,
    website,
    location,
    photoURL,
    coverPhotoURL,
    hideLikes: initialHideLikes,
    hideBookmarks: initialHideBookmarks
  } = user as User;

  const [editUserData, setEditUserData] = useState<EditableUserData>({
    bio,
    name,
    website,
    photoURL,
    location,
    coverPhotoURL
  });
  const [hideLikes, setHideLikes] = useState<boolean>(Boolean(initialHideLikes));
  const [hideBookmarks, setHideBookmarks] = useState<boolean>(Boolean(initialHideBookmarks));

  useEffect(() => {
    setHideLikes(Boolean(initialHideLikes));
    setHideBookmarks(Boolean(initialHideBookmarks));
  }, [initialHideLikes, initialHideBookmarks]);

  const [userImages, setUserImages] = useState<UserImages>({
    photoURL: [],
    coverPhotoURL: []
  });

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => cleanImage, []);

  const inputNameError = !editUserData.name?.trim()
    ? "Name can't be blank"
    : '';

  const updateData = async (): Promise<void> => {
    setLoading(true);

    const userId = user?.id as string;

    const { photoURL, coverPhotoURL: coverURL } = userImages;

    const [newPhotoURL, newCoverPhotoURL] = await Promise.all([
      uploadImages(userId, photoURL, 'avatar'),
      uploadImages(userId, coverURL, 'banner')
    ]);

    const newImages: Partial<Pick<User, 'photoURL' | 'coverPhotoURL'>> = {
      coverPhotoURL:
        coverPhotoURL === editUserData.coverPhotoURL
          ? coverPhotoURL
          : newCoverPhotoURL?.[0].src ?? null,
      ...(newPhotoURL && { photoURL: newPhotoURL[0].src })
    };

    const trimmedKeys: Readonly<EditableData[]> = [
      'name',
      'bio',
      'location',
      'website'
    ];

    const trimmedTexts = trimmedKeys.reduce(
      (acc, curr) => ({ ...acc, [curr]: editUserData[curr]?.trim() ?? null }),
      {} as TrimmedTexts
    );

    const newUserData: Readonly<EditableUserData> = {
      ...editUserData,
      ...trimmedTexts,
      ...newImages
    };

    await sleep(300);

    await updateUserData(userId, {
      ...newUserData,
      hideLikes,
      hideBookmarks
    });

    window.dispatchEvent(new CustomEvent('x-campus:profile-updated'));

    closeModal();

    cleanImage();

    setLoading(false);
    setEditUserData(newUserData);

    toast.success('个人资料与隐私设置已更新');
  };

  const editImage =
    (type: 'cover' | 'profile') =>
    (e: ChangeEvent<HTMLInputElement>): void => {
      const files = e.target.files;
      const imagesData = getImagesData(files);

      if (!imagesData) {
        toast.error('请选择有效的图片文件');
        return;
      }

      const { imagesPreviewData, selectedImagesData } = imagesData;

      if (type === 'profile') {
        setCropImageSrc(imagesPreviewData[0].src);
        e.target.value = '';
        return;
      }

      const targetKey = 'coverPhotoURL';
      const newImage = imagesPreviewData[0].src;

      setEditUserData({
        ...editUserData,
        [targetKey]: newImage
      });

      setUserImages({
        ...userImages,
        [targetKey]: selectedImagesData
      });
    };

  const removeCoverImage = (): void => {
    setEditUserData({
      ...editUserData,
      coverPhotoURL: null
    });

    setUserImages({
      ...userImages,
      coverPhotoURL: []
    });

    URL.revokeObjectURL(editUserData.coverPhotoURL ?? '');
  };

  const cleanImage = (): void => {
    const imagesKey: Readonly<Partial<EditableData>[]> = [
      'photoURL',
      'coverPhotoURL'
    ];

    imagesKey.forEach((image) =>
      URL.revokeObjectURL(editUserData[image] ?? '')
    );

    setUserImages({
      photoURL: [],
      coverPhotoURL: []
    });
  };

  const resetUserEditData = (): void => {
    setEditUserData({
      bio,
      name,
      website,
      photoURL,
      location,
      coverPhotoURL
    });
    setHideLikes(Boolean(initialHideLikes));
    setHideBookmarks(Boolean(initialHideBookmarks));
  };

  const handleChange =
    (key: EditableData) =>
    ({
      target: { value }
    }: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setEditUserData({ ...editUserData, [key]: value });

  const handleKeyboardShortcut = ({
    key,
    target,
    ctrlKey
  }: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
    if (ctrlKey && key === 'Enter' && !inputNameError) {
      target.blur();
      void updateData();
    }
  };

  const inputFields: Readonly<RequiredInputFieldProps[]> = [
    {
      label: '昵称',
      inputId: 'name',
      inputValue: editUserData.name,
      inputLimit: 50,
      errorMessage: inputNameError
    },
    {
      label: '个人签名',
      inputId: 'bio',
      inputValue: editUserData.bio,
      inputLimit: 160,
      useTextArea: true
    },
    {
      label: '年级 / 班级',
      inputId: 'location',
      inputValue: editUserData.location,
      inputLimit: 30
    },
    {
      label: '个人链接',
      inputId: 'website',
      inputValue: editUserData.website,
      inputLimit: 100
    }
  ];

  return (
    <form className={cn(hide && 'hidden md:block')}>
      <Modal
        modalClassName='relative bg-main-background rounded-2xl max-w-xl w-full h-[672px] overflow-hidden'
        open={open}
        closeModal={closeModal}
      >
        <EditProfileModal
          name={name}
          loading={loading}
          photoURL={editUserData.photoURL}
          coverPhotoURL={editUserData.coverPhotoURL}
          inputNameError={inputNameError}
          editImage={editImage}
          closeModal={closeModal}
          updateData={updateData}
          removeCoverImage={removeCoverImage}
          resetUserEditData={resetUserEditData}
        >
          <AvatarCropModal
            open={!!cropImageSrc}
            imageSrc={cropImageSrc}
            onClose={() => setCropImageSrc(null)}
            onConfirm={(croppedDataUrl, croppedFile) => {
              const fileWithId = Object.assign(croppedFile, {
                id: `crop_${Date.now()}`
              });
              setEditUserData({
                ...editUserData,
                photoURL: croppedDataUrl
              });
              setUserImages({
                ...userImages,
                photoURL: [fileWithId]
              });
              setCropImageSrc(null);
            }}
          />
          {inputFields.map((inputData) => (
            <InputField
              {...inputData}
              handleChange={handleChange(inputData.inputId)}
              handleKeyboardShortcut={handleKeyboardShortcut}
              key={inputData.inputId}
            />
          ))}
          <div className='mt-2 rounded-xl border border-light-border dark:border-dark-border p-4 space-y-3'>
            <p className='text-sm font-bold text-light-primary dark:text-dark-primary'>
              主页隐私与账号设置
            </p>
            <label className='flex items-center justify-between cursor-pointer select-none'>
              <div>
                <p className='text-sm font-medium text-light-primary dark:text-dark-primary'>
                  隐藏我的「喜欢」列表
                </p>
                <p className='text-xs text-light-secondary dark:text-dark-secondary'>
                  开启后仅自己可见主页上的喜欢内容
                </p>
              </div>
              <input
                type='checkbox'
                checked={hideLikes}
                onChange={(e) => setHideLikes(e.target.checked)}
                className='h-5 w-5 accent-main-accent rounded cursor-pointer'
              />
            </label>
            <label className='flex items-center justify-between cursor-pointer select-none pt-2 border-t border-light-border dark:border-dark-border'>
              <div>
                <p className='text-sm font-medium text-light-primary dark:text-dark-primary'>
                  隐藏我的「收藏」列表
                </p>
                <p className='text-xs text-light-secondary dark:text-dark-secondary'>
                  开启后仅自己可见主页上的收藏内容
                </p>
              </div>
              <input
                type='checkbox'
                checked={hideBookmarks}
                onChange={(e) => setHideBookmarks(e.target.checked)}
                className='h-5 w-5 accent-main-accent rounded cursor-pointer'
              />
            </label>
            <div className='flex items-center justify-between pt-2.5 border-t border-light-border dark:border-dark-border'>
              <div>
                <p className='text-sm font-medium text-light-primary dark:text-dark-primary'>
                  密码与加密通信 PIN 码
                </p>
                <p className='text-xs text-light-secondary dark:text-dark-secondary'>
                  统一在「设置和隐私」中安全管理密码与 PIN 码
                </p>
              </div>
              <Link href='/settings'>
                <a
                  onClick={closeModal}
                  className='inline-flex items-center gap-1.5 rounded-full border border-main-accent/40 bg-main-accent/10 px-3.5 py-1.5 text-xs font-bold text-main-accent hover:bg-main-accent/20 transition'
                >
                  <HeroIcon className='h-4 w-4' iconName='Cog8ToothIcon' />
                  <span>前往设置</span>
                </a>
              </Link>
            </div>
          </div>
        </EditProfileModal>
      </Modal>
      <Button
        className='dark-bg-tab self-start border border-light-line-reply px-4 py-1.5 font-bold
                   hover:bg-light-primary/10 active:bg-light-primary/20 dark:border-light-secondary
                   dark:hover:bg-dark-primary/10 dark:active:bg-dark-primary/20'
        onClick={openModal}
      >
        编辑个人资料
      </Button>
    </form>
  );
}
