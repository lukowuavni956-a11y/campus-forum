// src/components/modal/ip-domain-redirect-modal.tsx
const TARGET_DOMAIN = 'campus.example.com';
const LEGACY_DOMAIN = 'campus.example.com';
const NUMERIC_DIRECT_ORIGIN = 'https://203.0.113.10';

const IN_APP_SOCIAL_OR_MOBILE_BROWSER_RE =
  /\b(MicroMessenger|QQ\/|TIM\/|MQQBrowser|Weibo|DingTalk|Lark|Feishu|AlipayClient|Baiduboxapp|aweme|BytedanceWebview|Quark|UCBrowser|VivoBrowser|HeyTapBrowser|OppoBrowser|MiuiBrowser|HuaweiBrowser|SamsungBrowser|EdgA|Firefox|FxiOS|OPR\/)\b/i;

export function isOfficialRedirectDomain(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return (
    host === TARGET_DOMAIN ||
    host === `www.${TARGET_DOMAIN}` ||
    host === LEGACY_DOMAIN ||
    host === `www.${LEGACY_DOMAIN}`
  );
}

export function isNumericAccessHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
    return false;
  }
  if (
    host === TARGET_DOMAIN ||
    host.endsWith(`.${TARGET_DOMAIN}`) ||
    host === LEGACY_DOMAIN ||
    host.endsWith(`.${LEGACY_DOMAIN}`)
  ) {
    return false;
  }
  // IPv4 纯数字地址（如 203.0.113.11）
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return true;
  }
  // IPv6 数字地址
  if (host.includes(':')) {
    return true;
  }
  // 纯数字主域名（如 123456.com / 8888.top）
  const mainLabel = host.replace(/^www\./, '').split('.')[0] || '';
  if (/^\d+$/.test(mainLabel)) {
    return true;
  }
  return false;
}

/**
 * 检测当前是否运行在 JW 官方安卓客户端（JW.apk）或独立原生应用容器内。
 */
export function isNativeAppClient(customUserAgent?: string): boolean {
  if (typeof window === 'undefined' && !customUserAgent) {
    return false;
  }

  const ua =
    typeof customUserAgent === 'string'
      ? customUserAgent
      : typeof navigator !== 'undefined'
      ? navigator.userAgent || ''
      : '';

  if (/\bJWApp(?:\/[\w.-]+)?\b/i.test(ua)) {
    return true;
  }

  if (typeof window !== 'undefined') {
    const win = window as unknown as Record<string, unknown>;
    if (
      win.__JW_ANDROID_APP__ ||
      win.JWAndroidBridge ||
      win.ReactNativeWebView ||
      win.Capacitor ||
      win.cordova
    ) {
      return true;
    }
    try {
      if (
        window.matchMedia?.('(display-mode: standalone)')?.matches ||
        window.matchMedia?.('(display-mode: fullscreen)')?.matches ||
        (navigator as unknown as { standalone?: boolean }).standalone === true
      ) {
        return true;
      }
    } catch {
      // 忽略旧版内核 matchMedia 异常
    }
  }

  const isAndroid = /\bAndroid\b/i.test(ua);
  const isAndroidWebView =
    /(?:;\s*wv\)|\bwv\b)/i.test(ua) ||
    (/\bVersion\/\d+\.\d+\b/i.test(ua) && /\bChrome\/[\d.]+\b/i.test(ua));
  if (isAndroid && isAndroidWebView && !IN_APP_SOCIAL_OR_MOBILE_BROWSER_RE.test(ua)) {
    return true;
  }

  return false;
}

/**
 * 复制分享帖子链接时优先生成好记的官方域名（打开后将自动 302 秒跳至国内高速数字源站）
 */
export function getCanonicalShareOrigin(): string {
  if (typeof window === 'undefined') {
    return `https://${TARGET_DOMAIN}`;
  }
  if (isNumericAccessHostname(window.location.hostname)) {
    return `https://${TARGET_DOMAIN}`;
  }
  return window.location.origin;
}

export function buildNumericDirectUrl(): string {
  if (typeof window === 'undefined') {
    return NUMERIC_DIRECT_ORIGIN;
  }
  return `${NUMERIC_DIRECT_ORIGIN}${window.location.pathname}${window.location.search}${window.location.hash}`;
}

/**
 * 已取消“数字地址访问”弹窗提醒；
 * 当用户通过域名 campus.example.com / www.campus.example.com 进入时，前端兜底自动无感跳转至高速数字源站 https://203.0.113.11
 */
export function IpDomainRedirectModal(): null {
  return null;
}
