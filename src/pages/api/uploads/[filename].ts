// src/pages/api/uploads/[filename].ts
import type { NextApiRequest, NextApiResponse } from 'next';
import fs from 'fs';
import path from 'path';
import https from 'https';
import { execFile } from 'child_process';
import { getAuthenticatedUser } from '@server/auth';
import { findUserByUid } from '@server/dao/userDao';

export const config = {
  api: {
    responseLimit: false
  }
};

const MIME_MAP: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogg': 'video/ogg'
};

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

async function runFfmpegThumbAsync(args: string[], timeoutMs: number): Promise<void> {
  const sem = getGlobalFfmpegSemaphore();
  if (sem.active >= sem.maxConcurrent) {
    if (sem.queue.length >= 32) {
      throw new Error('FFMPEG_QUEUE_FULL');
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
        reject(new Error('FFMPEG_ACQUIRE_TIMEOUT'));
      }, 20000);
      sem.queue.push(wake);
    });
  }

  sem.active += 1;
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(
        'ffmpeg',
        args,
        { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
  } finally {
    sem.active = Math.max(0, sem.active - 1);
    const next = sem.queue.shift();
    if (next) next();
  }
}

async function ensureVideoThumbnail(videoPath: string, thumbPath: string): Promise<boolean> {
  if (fs.existsSync(thumbPath)) {
    try {
      const s = fs.lstatSync(thumbPath);
      if (!s.isSymbolicLink() && s.isFile() && s.size > 0) return true;
    } catch {}
  }
  if (!fs.existsSync(videoPath)) return false;

  try {
    const vStat = fs.lstatSync(videoPath);
    if (vStat.isSymbolicLink() || !vStat.isFile()) return false;
  } catch {
    return false;
  }

  try {
    await runFfmpegThumbAsync(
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
        '-q:v',
        '2',
        thumbPath
      ],
      8000
    );
    if (fs.existsSync(thumbPath) && fs.statSync(thumbPath).size > 0) {
      return true;
    }
  } catch {}

  try {
    await runFfmpegThumbAsync(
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
        '-q:v',
        '2',
        thumbPath
      ],
      8000
    );
    if (fs.existsSync(thumbPath) && fs.statSync(thumbPath).size > 0) {
      return true;
    }
  } catch {}

  return false;
}

// 本地开发预览时：若本地未下载对应线上媒体文件，自动按需拉取并缓存至本地 public/uploads
function tryFetchRemoteUploadInDev(safeFilename: string, destPath: string): Promise<boolean> {
  if (process.env.NODE_ENV === 'production') {
    return Promise.resolve(false);
  }
  const remoteBase = process.env.DEV_REMOTE_UPLOAD_ORIGIN || 'https://203.0.113.10';
  const remoteUrl = `${remoteBase}/uploads/${encodeURIComponent(safeFilename)}`;

  return new Promise((resolve) => {
    const req = https.get(
      remoteUrl,
      { rejectUnauthorized: false, timeout: 8000 },
      (remoteRes) => {
        if (remoteRes.statusCode !== 200) {
          remoteRes.resume();
          resolve(false);
          return;
        }
        try {
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          const tmpPath = `${destPath}.tmp_${process.pid}_${Date.now()}`;
          const out = fs.createWriteStream(tmpPath);
          remoteRes.pipe(out);
          out.on('finish', () => {
            out.close(() => {
              try {
                fs.renameSync(tmpPath, destPath);
                resolve(true);
              } catch {
                try {
                  fs.unlinkSync(tmpPath);
                } catch {}
                resolve(fs.existsSync(destPath));
              }
            });
          });
          out.on('error', () => {
            try {
              fs.unlinkSync(tmpPath);
            } catch {}
            resolve(false);
          });
        } catch {
          remoteRes.resume();
          resolve(false);
        }
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

export type ParsedByteRange =
  | { valid: true; start: number; end: number }
  | { valid: false };

export function parseHttpByteRange(rangeHeader: string, fileSize: number): ParsedByteRange {
  if (!Number.isSafeInteger(fileSize) || fileSize <= 0) {
    return { valid: false };
  }
  const trimmed = String(rangeHeader || '').trim();
  if (!trimmed || trimmed.includes(',')) {
    return { valid: false };
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) {
    return { valid: false };
  }
  const rawStart = match[1];
  const rawEnd = match[2];
  if (rawStart === '' && rawEnd === '') {
    return { valid: false };
  }

  // 后缀范围: bytes=-N
  if (rawStart === '') {
    const suffixLen = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) {
      return { valid: false };
    }
    const start = Math.max(0, fileSize - suffixLen);
    return { valid: true, start, end: fileSize - 1 };
  }

  // 标准或开放范围: bytes=start- 或 bytes=start-end
  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= fileSize) {
    return { valid: false };
  }
  if (rawEnd === '') {
    return { valid: true, start, end: fileSize - 1 };
  }
  const parsedEnd = Number(rawEnd);
  if (!Number.isSafeInteger(parsedEnd) || parsedEnd < start) {
    return { valid: false };
  }
  const end = Math.min(parsedEnd, fileSize - 1);
  return { valid: true, start, end };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).end();
  }

  // 登录态与实时查库封禁校验
  const session = getAuthenticatedUser(req, { skipActivityTouch: true, res });
  if (!session || !session.uid) {
    return res.status(401).end('Unauthorized');
  }
  const activeUser = findUserByUid(session.uid);
  if (!activeUser || activeUser.is_banned === 1) {
    return res.status(403).end('Forbidden');
  }

  const rawFilename = Array.isArray(req.query.filename)
    ? req.query.filename[0]
    : req.query.filename;

  if (!rawFilename) {
    return res.status(400).end('Bad Request');
  }

  // 防止路径穿越与特殊字符注入攻击
  const safeFilename = path.basename(rawFilename);
  if (!/^[a-zA-Z0-9._-]+$/.test(safeFilename) || safeFilename.includes('..')) {
    return res.status(400).end('Bad Request');
  }
  const uploadsDir = path.join(process.cwd(), 'public', 'uploads');
  let filePath = path.join(uploadsDir, safeFilename);

  const isThumbQuery = req.query.thumb === '1' || req.query.thumb === 'true';
  const isVideoPosterFile = /\.(mp4|mov|webm|m4v|ogg|3gp)\.jpg$/i.test(safeFilename);

  if (isThumbQuery || isVideoPosterFile) {
    const baseVideoName = isVideoPosterFile ? safeFilename.replace(/\.jpg$/i, '') : safeFilename;
    const videoPath = path.join(uploadsDir, baseVideoName);
    const thumbPath = `${videoPath}.jpg`;

    if (await ensureVideoThumbnail(videoPath, thumbPath)) {
      filePath = thumbPath;
    }
  }

  if (!fs.existsSync(filePath)) {
    const fetched = await tryFetchRemoteUploadInDev(safeFilename, filePath);
    if (!fetched || !fs.existsSync(filePath)) {
      return res.status(404).end('Not Found');
    }
  }

  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return res.status(404).end('Not Found');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_MAP[ext] || 'application/octet-stream';

  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");

  const rawRangeHeader = req.headers.range;
  const range = Array.isArray(rawRangeHeader) ? rawRangeHeader[0] : rawRangeHeader;
  if (range !== undefined && contentType.startsWith('video/')) {
    const parsedRange = parseHttpByteRange(range, stat.size);
    if (!parsedRange.valid) {
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      return res.status(416).end();
    }

    const { start, end } = parsedRange;
    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', chunkSize);
    res.setHeader('Content-Type', contentType);

    if (req.method === 'HEAD') {
      return res.end();
    }

    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500);
      }
      res.end();
    });
    stream.pipe(res);
    return;
  }

  res.setHeader('Content-Length', stat.size);
  if (req.method === 'HEAD') {
    return res.status(200).end();
  }

  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500);
    }
    res.end();
  });
  stream.pipe(res);
}
