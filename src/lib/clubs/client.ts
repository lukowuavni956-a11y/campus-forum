// src/lib/clubs/client.ts

export class ClubClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ClubClientError';
    this.status = status;
    this.code = code;
  }
}

export function buildClubsQuery(
  params: Record<string, string | number | boolean | null | undefined>
): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (typeof v === 'boolean') {
      if (v) sp.set(k, '1');
    } else {
      sp.set(k, String(v));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export async function clubsApiFetch<T = any>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: Record<string, any>;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {};
  let serializedBody: string | undefined;

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(options.body);
  }

  const res = await fetch(url, {
    method,
    headers,
    body: serializedBody,
    credentials: 'include',
    signal: options.signal
  });

  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok || (payload && payload.success === false)) {
    throw new ClubClientError(
      res.status || 500,
      payload?.code || 'CLUB_API_ERROR',
      payload?.error || '请求失败，请稍后重试'
    );
  }

  return payload as T;
}

async function maybeRasterizeSvgToPng(file: File): Promise<File> {
  const isSvg =
    file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg');
  if (!isSvg || typeof window === 'undefined' || typeof document === 'undefined') {
    return file;
  }

  let svgBlob: Blob = file;
  let fallbackW = 256;
  let fallbackH = 256;
  try {
    let rawSvg = await file.text();
    const vbMatch = rawSvg.match(/viewBox\s*=\s*["']\s*[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i);
    if (vbMatch) {
      const vw = Number(vbMatch[1]);
      const vh = Number(vbMatch[2]);
      if (vw > 0 && vh > 0) {
        const ratio = vw / vh;
        if (ratio >= 1) {
          fallbackW = 256;
          fallbackH = Math.max(32, Math.round(256 / ratio));
        } else {
          fallbackH = 256;
          fallbackW = Math.max(32, Math.round(256 * ratio));
        }
      }
    }
    if (!/\bxmlns\s*=/.test(rawSvg)) {
      rawSvg = rawSvg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    if (!/<svg[^>]*\bwidth\s*=/i.test(rawSvg)) {
      rawSvg = rawSvg.replace(
        /<svg\b/i,
        `<svg width="${fallbackW}" height="${fallbackH}"`
      );
    }
    svgBlob = new Blob([rawSvg], { type: 'image/svg+xml;charset=utf-8' });
  } catch {
    svgBlob = file;
  }

  const objectUrl = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('SVG 解析失败'));
      el.src = objectUrl;
    });
    const natW = img.naturalWidth || fallbackW;
    const natH = img.naturalHeight || fallbackH;
    const size = Math.min(512, Math.max(256, natW, natH));
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    const scale = Math.min(size / natW, size / natH);
    const drawW = natW * scale;
    const drawH = natH * scale;
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(img, (size - drawW) / 2, (size - drawH) / 2, drawW, drawH);

    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((blob) => resolve(blob), 'image/png')
    );
    if (!pngBlob) return file;
    const baseName = file.name.replace(/\.svg$/i, '') || 'club-badge';
    return new File([pngBlob], `${baseName}.png`, { type: 'image/png' });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function uploadClubImageFile(
  file: File,
  uploadType: 'avatar' | 'banner' | 'post' = 'post'
): Promise<string> {
  const normalizedFile = await maybeRasterizeSvgToPng(file);
  const formData = new FormData();
  formData.append('file', normalizedFile);

  const res = await fetch(`/api/upload?type=${encodeURIComponent(uploadType)}`, {
    method: 'POST',
    body: formData,
    credentials: 'include'
  });

  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok || !payload?.url) {
    throw new ClubClientError(
      res.status || 400,
      'UPLOAD_FAILED',
      payload?.error || '图片上传失败，请检查文件格式与大小'
    );
  }

  return String(payload.url);
}
