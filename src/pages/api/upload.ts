// src/pages/api/upload.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { execFile } from 'child_process';
import Busboy from 'busboy';
import { authenticateActiveUser } from '@server/auth';
import { enforceAntiScraper } from '@server/rateLimit';
import {
  checkUserUploadQuotaPreFlight,
  formatUploadQuotaExceededMessage,
  releaseUserUploadQuotaReservation,
  reserveUserUploadQuota
} from '@server/uploadQuota';

interface FfmpegSemaphoreState {
  active: number;
  readonly maxConcurrent: number;
  queue: Array<() => void>;
}

function getGlobalFfmpegSemaphore(): FfmpegSemaphoreState {
  const g = globalThis as unknown as { __xcampusFfmpegSemaphore?: FfmpegSemaphoreState };
  if (!g.__xcampusFfmpegSemaphore) {
    g.__xcampusFfmpegSemaphore = {
      active: 0,
      maxConcurrent: 2,
      queue: []
    };
  }
  return g.__xcampusFfmpegSemaphore;
}

async function withFfmpegSemaphore<T>(
  task: () => Promise<T>,
  maxQueueSize = 32,
  acquireTimeoutMs = 45000
): Promise<T> {
  const sem = getGlobalFfmpegSemaphore();
  if (sem.active >= sem.maxConcurrent) {
    if (sem.queue.length >= maxQueueSize) {
      throw new Error('FFMPEG_SEMAPHORE_QUEUE_FULL');
    }
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const wake = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const idx = sem.queue.indexOf(wake);
        if (idx >= 0) sem.queue.splice(idx, 1);
        reject(new Error('FFMPEG_SEMAPHORE_ACQUIRE_TIMEOUT'));
      }, acquireTimeoutMs);
      sem.queue.push(wake);
    });
  }

  sem.active += 1;
  try {
    return await task();
  } finally {
    sem.active = Math.max(0, sem.active - 1);
    const next = sem.queue.shift();
    if (next) next();
  }
}

function runMediaBinaryLimited(
  bin: 'ffmpeg' | 'ffprobe',
  args: string[],
  timeoutMs: number
): Promise<string> {
  return withFfmpegSemaphore(
    () =>
      new Promise<string>((resolve, reject) => {
        execFile(
          bin,
          args,
          {
            encoding: 'utf8',
            timeout: timeoutMs,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true
          },
          (err, stdout) => {
            if (err) {
              reject(err);
              return;
            }
            resolve(stdout || '');
          }
        );
      })
  );
}

async function probeVideoStreamInfo(videoPath: string): Promise<{
  codecName: string;
  width: number;
  height: number;
} | null> {
  try {
    const out = await runMediaBinaryLimited(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,width,height',
        '-of',
        'json',
        videoPath
      ],
      5000
    );
    const parsed = JSON.parse(out || '{}');
    const stream = Array.isArray(parsed.streams) ? parsed.streams[0] : null;
    if (!stream) return null;
    return {
      codecName: String(stream.codec_name || '').toLowerCase(),
      width: Number(stream.width) || 0,
      height: Number(stream.height) || 0
    };
  } catch {
    return null;
  }
}

async function generateVideoThumbnail(videoPath: string): Promise<void> {
  const thumbPath = `${videoPath}.jpg`;
  try {
    await runMediaBinaryLimited(
      'ffmpeg',
      [
        '-hide_banner',
        '-nostats',
        '-loglevel',
        'error',
        '-y',
        '-ss',
        '0.1',
        '-i',
        videoPath,
        '-frames:v',
        '1',
        '-vf',
        "scale='min(640,iw)':-2",
        '-q:v',
        '6',
        thumbPath
      ],
      8000
    );
    await fs.promises.chmod(thumbPath, 0o644);
  } catch {
    try {
      await runMediaBinaryLimited(
        'ffmpeg',
        [
          '-hide_banner',
          '-nostats',
          '-loglevel',
          'error',
          '-y',
          '-i',
          videoPath,
          '-frames:v',
          '1',
          '-vf',
          "scale='min(640,iw)':-2",
          '-q:v',
          '6',
          thumbPath
        ],
        8000
      );
      await fs.promises.chmod(thumbPath, 0o644);
    } catch {}
  }
}

async function processUploadedVideo(videoPath: string, originalMime: string): Promise<void> {
  try {
    await fs.promises.chmod(videoPath, 0o644);
  } catch {}

  await generateVideoThumbnail(videoPath);

  const info = await probeVideoStreamInfo(videoPath);
  const statSize = await fs.promises
    .stat(videoPath)
    .then((s) => s.size)
    .catch(() => 0);

  const isMp4Mime =
    originalMime === 'video/mp4' ||
    originalMime === 'video/x-m4v' ||
    originalMime === 'application/mp4' ||
    originalMime === 'video/mp4v-es';

  // 若本身已是标准 H.264 MP4 且分辨率适中，异步受控无损重排 moov (faststart)
  if (isMp4Mime && info && info.codecName === 'h264' && info.width > 0 && info.width <= 1280) {
    const fastTmp = `${videoPath}.fast.mp4`;
    try {
      await runMediaBinaryLimited(
        'ffmpeg',
        [
          '-hide_banner',
          '-nostats',
          '-loglevel',
          'error',
          '-y',
          '-i',
          videoPath,
          '-c',
          'copy',
          '-movflags',
          '+faststart',
          fastTmp
        ],
        10000
      );
      if (fs.existsSync(fastTmp) && fs.statSync(fastTmp).size > 0) {
        await fs.promises.rename(fastTmp, videoPath);
        await fs.promises.chmod(videoPath, 0o644);
        return;
      }
    } catch {
      if (fs.existsSync(fastTmp)) {
        try {
          await fs.promises.unlink(fastTmp);
        } catch {}
      }
    }
  }

  const transcodeArgs = [
    '-hide_banner',
    '-nostats',
    '-loglevel',
    'error',
    '-y',
    '-i',
    videoPath,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '26',
    '-vf',
    "scale='min(960,iw)':-2",
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-movflags',
    '+faststart'
  ];

  // 对非标准 MP4 容器或中短视频，走异步受控快转 H.264 MP4（不阻塞 Node 主线程且受 2 路信号量限制）
  const needsImmediateTranscode =
    !isMp4Mime || (info && info.codecName !== 'h264' && statSize <= 35 * 1024 * 1024);
  if (needsImmediateTranscode && statSize <= 45 * 1024 * 1024) {
    const syncTmp = `${videoPath}.sync.mp4`;
    try {
      await runMediaBinaryLimited('ffmpeg', [...transcodeArgs, syncTmp], 30000);
      if (fs.existsSync(syncTmp) && fs.statSync(syncTmp).size > 0) {
        await fs.promises.rename(syncTmp, videoPath);
        await fs.promises.chmod(videoPath, 0o644);
        return;
      }
    } catch {
      if (fs.existsSync(syncTmp)) {
        try {
          await fs.promises.unlink(syncTmp);
        } catch {}
      }
    }
  }

  // 超大视频走后台异步 H.264 + AAC (faststart) 转码，同样纳入全局 2 路信号量池
  const tmpPath = `${videoPath}.h264.mp4`;
  void runMediaBinaryLimited('ffmpeg', [...transcodeArgs, tmpPath], 180000)
    .then(async () => {
      if (fs.existsSync(tmpPath)) {
        const stat = await fs.promises.stat(tmpPath);
        if (stat.size > 0) {
          await fs.promises.rename(tmpPath, videoPath);
          await fs.promises.chmod(videoPath, 0o644);
          return;
        }
        await fs.promises.unlink(tmpPath).catch(() => {});
      }
    })
    .catch(async () => {
      if (fs.existsSync(tmpPath)) {
        await fs.promises.unlink(tmpPath).catch(() => {});
      }
    });
}

async function processUploadedImage(
  imagePath: string,
  mime: string,
  uploadType = 'post'
): Promise<void> {
  try {
    await fs.promises.chmod(imagePath, 0o644);
    if (mime === 'image/webp' || mime === 'image/avif') return;
    const stat = await fs.promises.stat(imagePath);
    const base = path.basename(imagePath);
    const isAvatar = uploadType === 'avatar' || base.startsWith('avatar_');
    const isBanner = uploadType === 'banner' || base.startsWith('banner_');

    const minThreshold = isAvatar ? 15 * 1024 : isBanner ? 45 * 1024 : 65 * 1024;
    if (stat.size <= minThreshold) return;

    const maxW = isAvatar ? 180 : isBanner ? 960 : 1080;
    const ext = path.extname(imagePath).toLowerCase() || '.jpg';
    const tmpPath = `${imagePath}.opt${ext}`;

    const baseFlags = ['-hide_banner', '-nostats', '-loglevel', 'error', '-y', '-i', imagePath];
    const args =
      ext === '.png'
        ? [
            ...baseFlags,
            '-vf',
            `scale='min(${maxW},iw)':-2,split[s0][s1];[s0]palettegen=max_colors=256[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3`,
            tmpPath
          ]
        : ext === '.gif'
        ? [
            ...baseFlags,
            '-vf',
            "fps=12,scale='min(480,iw)':-2:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer",
            tmpPath
          ]
        : [...baseFlags, '-vf', `scale='min(${maxW},iw)':-2`, '-q:v', '6', tmpPath];

    if (isAvatar || isBanner) {
      try {
        await runMediaBinaryLimited('ffmpeg', args, 8000);
        if (fs.existsSync(tmpPath)) {
          const newStat = await fs.promises.stat(tmpPath);
          if (newStat.size > 512 && newStat.size < stat.size) {
            await fs.promises.rename(tmpPath, imagePath);
            await fs.promises.chmod(imagePath, 0o644);
            return;
          }
          await fs.promises.unlink(tmpPath).catch(() => {});
        }
      } catch {
        if (fs.existsSync(tmpPath)) {
          await fs.promises.unlink(tmpPath).catch(() => {});
        }
      }
      return;
    }

    void runMediaBinaryLimited('ffmpeg', args, 25000)
      .then(async () => {
        if (fs.existsSync(tmpPath)) {
          const newStat = await fs.promises.stat(tmpPath);
          if (newStat.size > 1024 && newStat.size < stat.size) {
            await fs.promises.rename(tmpPath, imagePath);
            await fs.promises.chmod(imagePath, 0o644);
            return;
          }
          await fs.promises.unlink(tmpPath).catch(() => {});
        }
      })
      .catch(async () => {
        if (fs.existsSync(tmpPath)) {
          await fs.promises.unlink(tmpPath).catch(() => {});
        }
      });
  } catch {}
}

export const config = {
  api: {
    bodyParser: false
  }
};

const MAX_FILE_SIZE = 150 * 1024 * 1024; // 150MB，全面适配安卓/苹果手机高清短视频流式直传
const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024; // JSON Base64 通道严格限制请求体 <= 25MB 防内存放大 OOM
const HEAD_SNIFF_BYTES = 1024; // 采样前 1KB 满足 MPEG-TS 连续 188B 偏移魔数校验

const ALLOWED_MIME_EXT_MAP: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/pjpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/bmp': '.bmp',
  // 视频统一输出为全端 WebView 原生支持的 .mp4 / .webm 后缀
  'video/mp4': '.mp4',
  'video/x-m4v': '.mp4',
  'video/mp4v-es': '.mp4',
  'application/mp4': '.mp4',
  'video/quicktime': '.mp4',
  'video/3gpp': '.mp4',
  'video/3gpp2': '.mp4',
  'video/webm': '.webm',
  'video/ogg': '.mp4',
  'video/x-matroska': '.mp4',
  'video/mkv': '.mp4',
  'video/avi': '.mp4',
  'video/x-msvideo': '.mp4',
  'video/msvideo': '.mp4',
  'video/mp2t': '.mp4',
  'video/mpeg': '.mp4',
  'video/hevc': '.mp4'
};

const EXT_TO_MIME_MAP: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogg': 'video/ogg',
  '.ogv': 'video/ogg',
  '.3gp': 'video/3gpp',
  '.3g2': 'video/3gpp2',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
  '.mts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg'
};

const ISO_BMFF_BOXES = new Set([
  'ftyp',
  'styp',
  'moov',
  'mdat',
  'wide',
  'free',
  'skip',
  'pnot',
  'uuid',
  'pdin',
  'meta',
  'junk'
]);

/**
 * 从文件头二进制签名自动嗅探真实 MIME（彻底解决 Android WebView content:// 无后缀且上报 octet-stream 问题）
 */
function sniffMimeFromMagicBytes(buffer: Buffer): string | null {
  if (!buffer || buffer.length < 4) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF8
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return 'image/gif';
  }
  // RIFF (WEBP or AVI)
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46
  ) {
    const fourcc = buffer.slice(8, 12).toString('ascii');
    if (fourcc === 'WEBP') return 'image/webp';
    if (fourcc === 'AVI ') return 'video/x-msvideo';
  }
  // BMP: BM (需排除普通文本 'BM'，校验文件大小字段合理性)
  if (buffer.length >= 14 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    const reserved = buffer.readUInt32LE(6);
    if (reserved === 0) return 'image/bmp';
  }
  // ISO BMFF (MP4 / MOV / 3GP / HEIC / AVIF)
  if (buffer.length >= 12) {
    const boxType = buffer.slice(4, 8).toString('ascii');
    if (ISO_BMFF_BOXES.has(boxType)) {
      const brand = buffer.slice(8, 12).toString('ascii').toLowerCase();
      if (brand === 'avif' || brand === 'avis') return 'image/avif';
      if (brand === 'heic' || brand === 'heix' || brand === 'mif1' || brand === 'msf1') {
        return 'image/heic';
      }
      if (brand === 'qt  ') return 'video/quicktime';
      return 'video/mp4';
    }
  }
  // EBML (WebM / Matroska MKV): 1A 45 DF A3
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    const headerAscii = buffer.toString('ascii').toLowerCase();
    return headerAscii.includes('webm') ? 'video/webm' : 'video/x-matroska';
  }
  // OGG: OggS
  if (buffer[0] === 0x4f && buffer[1] === 0x67 && buffer[2] === 0x67 && buffer[3] === 0x53) {
    return 'video/ogg';
  }
  // MPEG-PS: 00 00 01 BA / 00 00 01 B3
  if (
    buffer[0] === 0x00 &&
    buffer[1] === 0x00 &&
    buffer[2] === 0x01 &&
    (buffer[3] === 0xba || buffer[3] === 0xb3)
  ) {
    return 'video/mpeg';
  }
  // MPEG-TS: 0x47 sync byte at 0 and at least 2 consecutive 188-byte offsets (188, 376)
  if (
    buffer.length >= 377 &&
    buffer[0] === 0x47 &&
    buffer[188] === 0x47 &&
    buffer[376] === 0x47
  ) {
    return 'video/mp2t';
  }

  return null;
}

/**
 * 校验 Magic Bytes 二进制文件头签名（支持常见图片与安卓/苹果全系视频容器）
 */
function verifyMagicBytes(buffer: Buffer, mime: string): boolean {
  if (buffer.length < 3) return false;

  if (mime === 'image/jpeg' || mime === 'image/jpg' || mime === 'image/pjpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mime === 'image/png') {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (mime === 'image/gif') {
    return (
      buffer.length >= 4 &&
      buffer[0] === 0x47 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x38
    );
  }
  if (mime === 'image/webp') {
    if (buffer.length < 12) return false;
    const isRiff =
      buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46;
    const isWebp =
      buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50;
    return isRiff && isWebp;
  }
  if (mime === 'image/bmp') {
    if (buffer.length < 14 || buffer[0] !== 0x42 || buffer[1] !== 0x4d) return false;
    const reserved = buffer.readUInt32LE(6);
    const pixelOffset = buffer.readUInt32LE(10);
    return reserved === 0 && pixelOffset >= 14;
  }
  if (
    mime === 'video/mp4' ||
    mime === 'video/x-m4v' ||
    mime === 'video/mp4v-es' ||
    mime === 'application/mp4' ||
    mime === 'video/quicktime' ||
    mime === 'video/3gpp' ||
    mime === 'video/3gpp2' ||
    mime === 'video/hevc' ||
    mime === 'image/avif' ||
    mime === 'image/heic' ||
    mime === 'image/heif'
  ) {
    if (buffer.length < 8) return false;
    const boxType = buffer.slice(4, 8).toString('ascii');
    if (ISO_BMFF_BOXES.has(boxType)) return true;
    // 部分安卓相册会把 MKV/WebM/AVI 误标为 video/mp4，若真实头部为合法视频容器同样放行并交由后续转码
    const sniffed = sniffMimeFromMagicBytes(buffer);
    return Boolean(sniffed && sniffed.startsWith('video/'));
  }
  if (mime === 'video/webm' || mime === 'video/x-matroska' || mime === 'video/mkv') {
    if (
      buffer.length >= 4 &&
      buffer[0] === 0x1a &&
      buffer[1] === 0x45 &&
      buffer[2] === 0xdf &&
      buffer[3] === 0xa3
    ) {
      return true;
    }
    const sniffed = sniffMimeFromMagicBytes(buffer);
    return Boolean(sniffed && sniffed.startsWith('video/'));
  }
  if (mime === 'video/avi' || mime === 'video/x-msvideo' || mime === 'video/msvideo') {
    if (buffer.length < 12) return false;
    return (
      buffer[0] === 0x52 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x46 &&
      buffer.slice(8, 12).toString('ascii') === 'AVI '
    );
  }
  if (mime === 'video/ogg') {
    return (
      buffer.length >= 4 &&
      buffer[0] === 0x4f &&
      buffer[1] === 0x67 &&
      buffer[2] === 0x67 &&
      buffer[3] === 0x53
    );
  }
  if (mime === 'video/mpeg') {
    return (
      buffer.length >= 4 &&
      buffer[0] === 0x00 &&
      buffer[1] === 0x00 &&
      buffer[2] === 0x01 &&
      (buffer[3] === 0xba || buffer[3] === 0xb3)
    );
  }
  if (mime === 'video/mp2t') {
    return (
      buffer.length >= 377 &&
      buffer[0] === 0x47 &&
      buffer[188] === 0x47 &&
      buffer[376] === 0x47
    );
  }

  return false;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res
      .status(405)
      .json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  // 1. 上传频控与禁言/封禁强鉴权
  if (!enforceAntiScraper(req, res, { category: 'write', maxPerMinute: 20 })) {
    return;
  }
  const auth = authenticateActiveUser(req, res, { checkMuted: true });
  if (!auth) return;

  const contentType = req.headers['content-type'] || '';
  const declaredContentLength = Number(req.headers['content-length'] || 0);
  const estimatedPreFlightBytes = Number.isFinite(declaredContentLength) && declaredContentLength > 0
    ? contentType.includes('application/json')
      ? Math.max(0, Math.floor(declaredContentLength * 0.7) - 64 * 1024)
      : Math.max(0, Math.floor(declaredContentLength) - 64 * 1024)
    : 0;

  // 1.5 单用户 24 小时滚动上传配额前置校验（防磁盘打满 DoS；在读取大请求体或落盘前即刻拦截）
  const preflightQuota = checkUserUploadQuotaPreFlight(auth.user, {
    estimatedBytes: estimatedPreFlightBytes
  });
  if (!preflightQuota.allowed) {
    res.setHeader('Retry-After', String(preflightQuota.retryAfterSeconds));
    return res.status(preflightQuota.httpStatus).json({
      success: false,
      error: preflightQuota.error,
      code: preflightQuota.code,
      retryAfterSeconds: preflightQuota.retryAfterSeconds
    });
  }

  const rawType = String(req.query.type || 'post').toLowerCase();
  const uploadType = rawType === 'avatar' || rawType === 'banner' ? rawType : 'post';
  const filePrefix = uploadType === 'avatar' ? 'avatar_' : uploadType === 'banner' ? 'banner_' : '';

  const uploadDir = path.join(process.cwd(), 'public', 'uploads');
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }

  // 2. 支持 JSON Base64 快速通道（流读取实时累计字节数，超过 25MB 立即中断返回 413 防内存放大 DoS）
  if (contentType.includes('application/json')) {
    const declaredLen = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_JSON_BODY_BYTES) {
      res.setHeader('Connection', 'close');
      return res.status(413).json({
        success: false,
        error: '上传请求体超过 25MB 上限，大文件请使用表单流式上传',
        code: 'FILE_TOO_LARGE'
      });
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let exceeded = false;
    try {
      for await (const chunk of req) {
        const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += bufChunk.length;
        if (totalBytes > MAX_JSON_BODY_BYTES) {
          exceeded = true;
          break;
        }
        chunks.push(bufChunk);
      }
    } catch {
      if (!exceeded) {
        return res
          .status(400)
          .json({ success: false, error: '上传数据流读取异常', code: 'STREAM_ABORTED' });
      }
    }

    if (exceeded) {
      chunks.length = 0;
      res.setHeader('Connection', 'close');
      res.status(413).json({
        success: false,
        error: '上传请求体超过 25MB 上限，大文件请使用表单流式上传',
        code: 'FILE_TOO_LARGE'
      });
      req.destroy();
      return;
    }

    const bodyStr = Buffer.concat(chunks).toString('utf8');
    try {
      const parsed = JSON.parse(bodyStr);
      const { imageBase64, mimeType = 'image/png' } = parsed;
      if (!imageBase64 || typeof imageBase64 !== 'string') {
        return res
          .status(400)
          .json({ success: false, error: '缺少媒体 Base64 数据', code: 'INVALID_PAYLOAD' });
      }

      const cleanBase64 = imageBase64.replace(/^data:(image|video)\/[\w.+-]+;base64,/, '');
      const buffer = Buffer.from(cleanBase64, 'base64');

      if (buffer.length === 0) {
        return res
          .status(400)
          .json({ success: false, error: '上传文件内容为空', code: 'INVALID_PAYLOAD' });
      }

      if (buffer.length > MAX_JSON_BODY_BYTES) {
        return res
          .status(413)
          .json({ success: false, error: '上传文件超过 25MB 上限', code: 'FILE_TOO_LARGE' });
      }

      let lowerMime = (mimeType || '').toLowerCase();
      if (!ALLOWED_MIME_EXT_MAP[lowerMime]) {
        const sniffed = sniffMimeFromMagicBytes(buffer);
        if (sniffed) lowerMime = sniffed;
      }

      const ext = ALLOWED_MIME_EXT_MAP[lowerMime];
      if (!ext) {
        return res.status(415).json({
          success: false,
          error: '不支持的文件格式，请上传常见图片或视频',
          code: 'INVALID_FILE_TYPE'
        });
      }

      if (!verifyMagicBytes(buffer, lowerMime)) {
        return res.status(400).json({
          success: false,
          error: '文件头签名校验失败，拒绝非法文件',
          code: 'INVALID_FILE_HEADER'
        });
      }

      const safeFileName = `${filePrefix}${Date.now()}_${crypto
        .randomBytes(8)
        .toString('hex')}${ext}`;
      const targetPath = path.join(uploadDir, safeFileName);

      const quotaReservation = reserveUserUploadQuota(auth.user, {
        bytes: buffer.length,
        uploadType,
        mimeType: lowerMime,
        filename: safeFileName
      });
      if (!quotaReservation.allowed) {
        res.setHeader('Retry-After', String(quotaReservation.retryAfterSeconds));
        return res.status(quotaReservation.httpStatus).json({
          success: false,
          error: quotaReservation.error,
          code: quotaReservation.code,
          retryAfterSeconds: quotaReservation.retryAfterSeconds
        });
      }

      try {
        await fs.promises.writeFile(targetPath, buffer);
      } catch {
        releaseUserUploadQuotaReservation(quotaReservation.ledgerId);
        return res
          .status(500)
          .json({ success: false, error: '保存媒体文件失败', code: 'DISK_WRITE_ERROR' });
      }
      const isVideo = lowerMime.startsWith('video/') || lowerMime === 'application/mp4';
      if (isVideo) {
        await processUploadedVideo(targetPath, lowerMime);
      } else if (lowerMime.startsWith('image/')) {
        await processUploadedImage(targetPath, lowerMime, uploadType);
      }
      const outMime = isVideo && ext === '.mp4' ? 'video/mp4' : lowerMime;
      const url = `/uploads/${safeFileName}`;

      return res.status(200).json({
        success: true,
        url,
        urls: [url],
        images: [{ id: safeFileName, src: url, alt: safeFileName, type: outMime }],
        file: {
          url,
          filename: safeFileName,
          size: buffer.length,
          mimeType: outMime
        }
      });
    } catch {
      return res
        .status(400)
        .json({ success: false, error: '无效的 JSON 上传负载', code: 'INVALID_JSON' });
    }
  }

  // 3. 处理 multipart/form-data
  if (!contentType.includes('multipart/form-data')) {
    return res
      .status(400)
      .json({ success: false, error: '无效的请求 Content-Type', code: 'INVALID_CONTENT_TYPE' });
  }

  return new Promise<void>((resolve) => {
    let fileUploaded = false;
    let uploadError: {
      status: number;
      message: string;
      code: string;
      retryAfterSeconds?: number;
    } | null = null;
    let savedFileUrl = '';
    let savedFileName = '';
    let savedFileSize = 0;
    let savedMimeType = '';
    let requestFileCount = 0;
    let requestTotalBytes = 0;
    const committedArtifacts: Array<{ targetPath: string; ledgerId: number | null }> = [];
    const filePromises: Promise<void>[] = [];

    const busboy = Busboy({
      headers: req.headers,
      limits: {
        fileSize: MAX_FILE_SIZE,
        files: 4
      }
    });

    busboy.on('file', (_name, fileStream, info) => {
      if (uploadError) {
        fileStream.resume();
        return;
      }

      if (!preflightQuota.policy.exempt && requestFileCount >= preflightQuota.remainingCount) {
        uploadError = {
          status: 429,
          code: 'UPLOAD_QUOTA_EXCEEDED',
          message: formatUploadQuotaExceededMessage(preflightQuota.policy, 'count', {
            usedCount: preflightQuota.usedCount + requestFileCount,
            usedBytes: preflightQuota.usedBytes + requestTotalBytes
          }),
          retryAfterSeconds: 3600
        };
        fileStream.resume();
        return;
      }
      requestFileCount += 1;

      const filePromise = new Promise<void>((fileResolve) => {
        let settled = false;
        let abortedMidStream = false;
        const settleFile = () => {
          if (!settled) {
            settled = true;
            fileResolve();
          }
        };

        const { mimeType, filename } = info;
        let lowerMime = (mimeType || '').trim().toLowerCase();

        // 若 MIME 未识别（如 Android WebView content:// 上报 application/octet-stream 或 video/*），先尝试后缀推断
        if (!ALLOWED_MIME_EXT_MAP[lowerMime] && filename) {
          const fileExt = path.extname(filename).toLowerCase();
          if (EXT_TO_MIME_MAP[fileExt]) {
            lowerMime = EXT_TO_MIME_MAP[fileExt];
          }
        }

        const isDeferrableGenericMime =
          !lowerMime ||
          lowerMime === 'application/octet-stream' ||
          lowerMime === 'binary/octet-stream' ||
          lowerMime === 'video/*' ||
          lowerMime === 'image/*' ||
          lowerMime.startsWith('video/');

        if (!ALLOWED_MIME_EXT_MAP[lowerMime] && !isDeferrableGenericMime) {
          uploadError = {
            status: 415,
            message: '仅支持常见图片 (JPG/PNG/WEBP/GIF) 或视频 (MP4/MOV/MKV/WEBM/3GP)',
            code: 'INVALID_FILE_TYPE'
          };
          fileStream.resume();
          return settleFile();
        }

        const inferredPrefix =
          filePrefix ||
          (filename?.startsWith('avatar_')
            ? 'avatar_'
            : filename?.startsWith('banner_')
            ? 'banner_'
            : '');
        const randomBase = `${inferredPrefix}${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
        const tempPath = path.join(uploadDir, `${randomBase}.uploading`);
        const writeStream = fs.createWriteStream(tempPath);

        let bytesReceived = 0;
        let headBuffer = Buffer.alloc(0);

        fileStream.on('data', (data: Buffer) => {
          bytesReceived += data.length;
          requestTotalBytes += data.length;
          if (!preflightQuota.policy.exempt && !abortedMidStream && requestTotalBytes > preflightQuota.remainingBytes) {
            abortedMidStream = true;
            uploadError = {
              status: 429,
              code: 'UPLOAD_QUOTA_EXCEEDED',
              message: formatUploadQuotaExceededMessage(preflightQuota.policy, 'bytes', {
                usedCount: preflightQuota.usedCount,
                usedBytes: preflightQuota.usedBytes
              }),
              retryAfterSeconds: 3600
            };
            fileStream.unpipe(writeStream);
            writeStream.destroy();
            if (fs.existsSync(tempPath)) {
              try {
                fs.unlinkSync(tempPath);
              } catch {}
            }
            fileStream.resume();
            settleFile();
            return;
          }
          if (headBuffer.length < HEAD_SNIFF_BYTES) {
            headBuffer = Buffer.concat([
              headBuffer,
              data.slice(0, HEAD_SNIFF_BYTES - headBuffer.length)
            ]);
          }
        });

        fileStream.on('limit', () => {
          abortedMidStream = true;
          uploadError = {
            status: 413,
            message: '上传文件超过 150MB 上限',
            code: 'FILE_TOO_LARGE'
          };
          fileStream.unpipe(writeStream);
          writeStream.destroy();
          if (fs.existsSync(tempPath)) {
            try {
              fs.unlinkSync(tempPath);
            } catch {}
          }
          settleFile();
        });

        fileStream.on('error', (err) => {
          console.error('File stream error:', err);
          if (!abortedMidStream) {
            abortedMidStream = true;
            uploadError = {
              status: 500,
              message: '文件流读取失败',
              code: 'FILE_STREAM_ERROR'
            };
          }
          fileStream.unpipe(writeStream);
          writeStream.destroy();
          if (fs.existsSync(tempPath)) {
            try {
              fs.unlinkSync(tempPath);
            } catch {}
          }
          settleFile();
        });

        writeStream.on('error', (err) => {
          if (abortedMidStream) {
            settleFile();
            return;
          }
          console.error('Write stream error:', err);
          uploadError = {
            status: 500,
            message: '写入磁盘失败',
            code: 'DISK_WRITE_ERROR'
          };
          if (fs.existsSync(tempPath)) {
            try {
              fs.unlinkSync(tempPath);
            } catch {}
          }
          settleFile();
        });

        writeStream.on('finish', () => {
          void (async () => {
            try {
              if (abortedMidStream || uploadError) {
                if (fs.existsSync(tempPath)) {
                  await fs.promises.unlink(tempPath).catch(() => {});
                }
                return;
              }

              if (bytesReceived <= 0) {
                uploadError = {
                  status: 400,
                  message: '上传文件内容为空',
                  code: 'NO_FILE_UPLOADED'
                };
                if (fs.existsSync(tempPath)) {
                  await fs.promises.unlink(tempPath).catch(() => {});
                }
                return;
              }

              // 若客户端上报了泛化 MIME 或无后缀 URI，通过真实文件头二进制签名自动识别格式
              if (!ALLOWED_MIME_EXT_MAP[lowerMime]) {
                const sniffed = sniffMimeFromMagicBytes(headBuffer);
                if (sniffed && ALLOWED_MIME_EXT_MAP[sniffed]) {
                  lowerMime = sniffed;
                }
              }

              const finalExt = ALLOWED_MIME_EXT_MAP[lowerMime];
              if (!finalExt) {
                uploadError = {
                  status: 415,
                  message: '仅支持常见图片 (JPG/PNG/WEBP/GIF) 或视频 (MP4/MOV/MKV/WEBM/3GP)',
                  code: 'INVALID_FILE_TYPE'
                };
                if (fs.existsSync(tempPath)) {
                  await fs.promises.unlink(tempPath).catch(() => {});
                }
                return;
              }

              if (!verifyMagicBytes(headBuffer, lowerMime)) {
                const sniffed = sniffMimeFromMagicBytes(headBuffer);
                if (
                  sniffed &&
                  ALLOWED_MIME_EXT_MAP[sniffed] &&
                  verifyMagicBytes(headBuffer, sniffed)
                ) {
                  lowerMime = sniffed;
                } else {
                  uploadError = {
                    status: 400,
                    message: '文件头签名校验失败，拒绝非法文件',
                    code: 'INVALID_FILE_HEADER'
                  };
                  if (fs.existsSync(tempPath)) {
                    await fs.promises.unlink(tempPath).catch(() => {});
                  }
                  return;
                }
              }

              const resolvedExt = ALLOWED_MIME_EXT_MAP[lowerMime] || finalExt;
              const safeFileName = `${randomBase}${resolvedExt}`;
              const targetPath = path.join(uploadDir, safeFileName);

              const quotaReservation = reserveUserUploadQuota(auth.user, {
                bytes: bytesReceived,
                uploadType,
                mimeType: lowerMime,
                filename: safeFileName
              });
              if (!quotaReservation.allowed) {
                uploadError = {
                  status: quotaReservation.httpStatus,
                  message: quotaReservation.error,
                  code: quotaReservation.code,
                  retryAfterSeconds: quotaReservation.retryAfterSeconds
                };
                if (fs.existsSync(tempPath)) {
                  await fs.promises.unlink(tempPath).catch(() => {});
                }
                return;
              }

              try {
                await fs.promises.rename(tempPath, targetPath);
              } catch {
                releaseUserUploadQuotaReservation(quotaReservation.ledgerId);
                uploadError = {
                  status: 500,
                  message: '保存媒体文件失败',
                  code: 'DISK_WRITE_ERROR'
                };
                if (fs.existsSync(tempPath)) {
                  await fs.promises.unlink(tempPath).catch(() => {});
                }
                return;
              }

              committedArtifacts.push({
                targetPath,
                ledgerId: quotaReservation.ledgerId
              });

              const isVideo = lowerMime.startsWith('video/') || lowerMime === 'application/mp4';
              if (isVideo) {
                await processUploadedVideo(targetPath, lowerMime);
              } else if (lowerMime.startsWith('image/')) {
                await processUploadedImage(targetPath, lowerMime, uploadType);
              }

              const outMime = isVideo && resolvedExt === '.mp4' ? 'video/mp4' : lowerMime;
              savedFileUrl = `/uploads/${safeFileName}`;
              savedFileName = safeFileName;
              savedFileSize = bytesReceived;
              savedMimeType = outMime;
              fileUploaded = true;
            } finally {
              settleFile();
            }
          })();
        });

        fileStream.pipe(writeStream);
      });

      filePromises.push(filePromise);
    });

    busboy.on('error', (err: any) => {
      console.error('Busboy parsing error:', err);
      for (const art of committedArtifacts) {
        releaseUserUploadQuotaReservation(art.ledgerId);
        void fs.promises.unlink(art.targetPath).catch(() => {});
      }
      res
        .status(500)
        .json({ success: false, error: '文件上传处理异常', code: 'INTERNAL_SERVER_ERROR' });
      resolve();
    });

    busboy.on('finish', async () => {
      await Promise.all(filePromises);

      if (uploadError) {
        for (const art of committedArtifacts) {
          releaseUserUploadQuotaReservation(art.ledgerId);
          await fs.promises.unlink(art.targetPath).catch(() => {});
        }
        if (uploadError.retryAfterSeconds) {
          res.setHeader('Retry-After', String(uploadError.retryAfterSeconds));
        }
        res.status(uploadError.status).json({
          success: false,
          error: uploadError.message,
          code: uploadError.code,
          ...(uploadError.retryAfterSeconds
            ? { retryAfterSeconds: uploadError.retryAfterSeconds }
            : {})
        });
        return resolve();
      }

      if (!fileUploaded) {
        res
          .status(400)
          .json({ success: false, error: '未接收到有效文件', code: 'NO_FILE_UPLOADED' });
        return resolve();
      }

      res.status(200).json({
        success: true,
        url: savedFileUrl,
        urls: [savedFileUrl],
        images: [{ id: savedFileName, src: savedFileUrl, alt: savedFileName, type: savedMimeType }],
        file: {
          url: savedFileUrl,
          filename: savedFileName,
          size: savedFileSize,
          mimeType: savedMimeType
        }
      });
      resolve();
    });

    req.pipe(busboy);
  });
}
