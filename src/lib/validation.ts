import { getRandomId } from './random';
import type { FilesWithId, FileWithId, ImagesPreview } from './types/file';

const IMAGE_EXTENSIONS = [
  'apng',
  'avif',
  'gif',
  'jpg',
  'jpeg',
  'jfif',
  'pjpeg',
  'pjp',
  'png',
  'svg',
  'webp',
  'heic',
  'heif',
  'bmp'
] as const;

type ImageExtensions = typeof IMAGE_EXTENSIONS[number];

const VIDEO_EXTENSIONS = [
  'mp4',
  'm4v',
  'mov',
  'avi',
  'mkv',
  'webm',
  'ogg',
  'ogv',
  '3gp',
  '3g2',
  'ts',
  'mts',
  'm2ts',
  'mpeg',
  'mpg',
  'flv',
  'wmv'
] as const;

const MEDIA_EXTENSIONS = [...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS] as const;

type MediaExtensions = typeof MEDIA_EXTENSIONS[number];

export const MAX_IMAGE_BYTES = 50 * 1024 * 1024; // 50MB
export const MAX_VIDEO_BYTES = 150 * 1024 * 1024; // 150MB

function getFileExtension(name: string): string {
  if (!name || !name.includes('.')) return '';
  return (name.split('.').pop() || '').trim().toLowerCase();
}

function isAndroidContentUriFilename(name: string): boolean {
  if (!name) return true;
  if (!name.includes('.')) return true;
  // Android DocumentsUI / MediaStore 常见无后缀文件名，如 "video:10000234"、"msf:9921"
  return /^(video|image|media|msf|document)[:_]/i.test(name);
}

function isLikelyVideoFile(name: string, mimeType?: string, preferVideo = false): boolean {
  const lowerMime = (mimeType || '').toLowerCase();
  if (lowerMime.startsWith('video/') || lowerMime === 'application/mp4') return true;
  if (lowerMime.startsWith('image/')) return false;
  const ext = getFileExtension(name);
  if (ext && (VIDEO_EXTENSIONS as readonly string[]).includes(ext)) return true;
  if (ext && (IMAGE_EXTENSIONS as readonly string[]).includes(ext)) return false;
  if (/^video[:_]/i.test(name || '')) return true;
  if (/^image[:_]/i.test(name || '')) return false;
  return preferVideo;
}

function isValidImageExtension(
  extension: string,
  mimeType?: string
): extension is ImageExtensions {
  if (mimeType && mimeType.startsWith('image/')) return true;
  const ext = getFileExtension(extension);
  if (ext && IMAGE_EXTENSIONS.includes(ext as ImageExtensions)) return true;
  // 兼容 Android WebView content:// 选择器返回无后缀且无 MIME 的图片 URI
  if (
    (!mimeType || mimeType === 'application/octet-stream') &&
    isAndroidContentUriFilename(extension) &&
    !/^video[:_]/i.test(extension || '')
  ) {
    return true;
  }
  return false;
}

function isValidMediaExtension(
  extension: string,
  mimeType?: string
): extension is MediaExtensions {
  const lowerMime = (mimeType || '').toLowerCase();
  if (
    lowerMime &&
    (lowerMime.startsWith('image/') ||
      lowerMime.startsWith('video/') ||
      lowerMime === 'application/mp4')
  ) {
    return true;
  }
  const ext = getFileExtension(extension);
  if (ext && MEDIA_EXTENSIONS.includes(ext as MediaExtensions)) {
    return true;
  }
  // 兼容 Android WebView / 国产系统相册 content:// URI 无后缀文件名（交由后端 Magic Bytes 严格验签）
  if (
    (!lowerMime || lowerMime === 'application/octet-stream' || lowerMime === 'binary/octet-stream') &&
    isAndroidContentUriFilename(extension)
  ) {
    return true;
  }
  return false;
}

export function isValidImage(name: string, bytes: number, mimeType?: string): boolean {
  return bytes > 0 && isValidImageExtension(name, mimeType) && bytes <= MAX_IMAGE_BYTES;
}

export function isValidMedia(
  name: string,
  size: number,
  mimeType?: string,
  preferVideo = false
): boolean {
  if (size <= 0) return false;
  if (!isValidMediaExtension(name, mimeType)) return false;
  const isVid = isLikelyVideoFile(name, mimeType, preferVideo);
  return size <= (isVid ? MAX_VIDEO_BYTES : MAX_VIDEO_BYTES);
}

export function isValidUsername(
  username: string,
  value: string
): string | null {
  if (value.length < 4)
    return 'Your username must be longer than 4 characters.';
  if (value.length > 15)
    return 'Your username must be shorter than 15 characters.';
  if (!/^\w+$/i.test(value))
    return "Your username can only contain letters, numbers and '_'.";
  if (!/[a-z]/i.test(value)) return 'Include a non-number character.';
  if (value === username) return 'This is your current username.';

  return null;
}

type ImagesData = {
  imagesPreviewData: ImagesPreview;
  selectedImagesData: FilesWithId;
};

type ImagesDataOptions = {
  currentFiles?: number;
  allowUploadingVideos?: boolean;
  preferVideo?: boolean;
};

export function getImagesData(
  files: FileList | null,
  { currentFiles, allowUploadingVideos = true, preferVideo = false }: ImagesDataOptions = {}
): ImagesData | null {
  if (!files || !files.length) return null;

  const singleEditingMode = currentFiles === undefined;

  const rawImages =
    singleEditingMode ||
    !(currentFiles === 4 || files.length > 4 - currentFiles)
      ? Array.from(files).filter(({ name, size, type }) =>
          allowUploadingVideos
            ? isValidMedia(name, size, type, preferVideo)
            : isValidImage(name, size, type)
        )
      : null;

  if (!rawImages || !rawImages.length) return null;

  const imagesMeta = rawImages.map(({ name, type }) => {
    const randomId = getRandomId();
    const isVid = allowUploadingVideos && isLikelyVideoFile(name, type, preferVideo);
    const ext = getFileExtension(name);
    const hasCleanExt =
      Boolean(ext) &&
      (MEDIA_EXTENSIONS as readonly string[]).includes(ext) &&
      !/[:\\/]/.test(name);
    const fallbackExt = isVid ? 'mp4' : 'jpg';
    const normalizedName =
      !name || name === 'image.png' || !hasCleanExt ? `${randomId}.${fallbackExt}` : null;
    const normalizedMime =
      type && type !== 'application/octet-stream' && type !== 'binary/octet-stream'
        ? type
        : isVid
        ? 'video/mp4'
        : 'image/jpeg';

    return {
      id: randomId,
      name: normalizedName,
      mime: normalizedMime
    };
  });

  const imagesPreviewData = rawImages.map((image, index) => ({
    id: imagesMeta[index].id,
    src: URL.createObjectURL(image),
    alt: imagesMeta[index].name ?? image.name,
    type: imagesMeta[index].mime
  }));

  const selectedImagesData = rawImages.map((image, index) =>
    renameFile(image, imagesMeta[index].id, imagesMeta[index].name, imagesMeta[index].mime)
  );

  return { imagesPreviewData, selectedImagesData };
}

function renameFile(
  file: File,
  newId: string,
  newName: string | null,
  fallbackMime?: string
): FileWithId {
  const effectiveType =
    file.type && file.type !== 'application/octet-stream' ? file.type : fallbackMime || file.type;
  return Object.assign(
    newName || effectiveType !== file.type
      ? new File([file], newName || file.name || `${newId}.mp4`, {
          type: effectiveType,
          lastModified: file.lastModified
        })
      : file,
    { id: newId }
  );
}
