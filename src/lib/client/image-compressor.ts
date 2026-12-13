// src/lib/client/image-compressor.ts

export type ImageCompressMode = 'avatar' | 'banner' | 'post';

interface CompressPreset {
  maxWidth: number;
  maxHeight: number;
  quality: number;
  skipBelowBytes: number;
}

const PRESETS: Record<ImageCompressMode, CompressPreset> = {
  avatar: {
    maxWidth: 200,
    maxHeight: 200,
    quality: 0.82,
    skipBelowBytes: 18 * 1024
  },
  banner: {
    maxWidth: 960,
    maxHeight: 360,
    quality: 0.8,
    skipBelowBytes: 55 * 1024
  },
  post: {
    maxWidth: 1080,
    maxHeight: 1440,
    quality: 0.78,
    skipBelowBytes: 70 * 1024
  }
};

/**
 * 浏览器端全自动图片压缩（支持头像、个人主页背景图、帖子配图）
 * 在上传前通过 Canvas 硬件加速缩放并编码为高压缩比 JPEG，大幅降低上传耗时与服务器带宽占用
 */
export async function compressImageClient(
  file: File,
  mode: ImageCompressMode = 'post'
): Promise<File> {
  if (typeof window === 'undefined' || !file || !file.type.startsWith('image/')) {
    return file;
  }
  // 动图 GIF 交由服务端 ffmpeg 调色板抽帧压缩，前端保持动图帧
  if (file.type === 'image/gif') {
    return file;
  }

  const preset = PRESETS[mode] || PRESETS.post;
  if (file.size <= preset.skipBelowBytes && file.type === 'image/jpeg') {
    return file;
  }

  return new Promise<File>((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      try {
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (!width || !height) {
          return resolve(file);
        }

        if (mode === 'avatar') {
          // 头像居中正方形裁剪至 200x200
          const targetSize = Math.min(preset.maxWidth, width, height);
          const canvas = document.createElement('canvas');
          canvas.width = targetSize;
          canvas.height = targetSize;
          const ctx = canvas.getContext('2d');
          if (!ctx) return resolve(file);
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(0, 0, targetSize, targetSize);
          const minSide = Math.min(width, height);
          const sx = Math.round((width - minSide) / 2);
          const sy = Math.round((height - minSide) / 2);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, targetSize, targetSize);
          canvas.toBlob(
            (blob) => {
              if (!blob || blob.size >= file.size) return resolve(file);
              const base = file.name.replace(/\.[^.]+$/, '') || 'avatar';
              resolve(
                new File([blob], `avatar_${base}.jpg`, {
                  type: 'image/jpeg',
                  lastModified: Date.now()
                })
              );
            },
            'image/jpeg',
            preset.quality
          );
          return;
        }

        // Banner 或 Post 按比例限制最大宽高
        const ratio = Math.min(preset.maxWidth / width, preset.maxHeight / height, 1);
        const outW = Math.max(1, Math.round(width * ratio));
        const outH = Math.max(1, Math.round(height * ratio));

        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(file);

        // 针对透明 PNG 填充白底后转存高压缩比 JPEG
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, outW, outH);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, outW, outH);

        canvas.toBlob(
          (blob) => {
            if (!blob || blob.size >= file.size) return resolve(file);
            const base = file.name.replace(/\.[^.]+$/, '') || mode;
            const prefix = mode === 'banner' ? 'banner_' : '';
            resolve(
              new File([blob], `${prefix}${base}.jpg`, {
                type: 'image/jpeg',
                lastModified: Date.now()
              })
            );
          },
          'image/jpeg',
          preset.quality
        );
      } catch {
        resolve(file);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };

    img.src = objectUrl;
  });
}
