// src/lib/post-limits.ts

/** 普通用户默认发帖字数上限 */
export const STANDARD_POST_CHAR_LIMIT = 280;

/** 普通用户从 Campus Study 分享学习成果时的字数上限 */
export const STANDARD_STUDY_SHARE_CHAR_LIMIT = 960;

/** 普通用户评论与楼中楼内联回复字数上限 */
export const STANDARD_COMMENT_CHAR_LIMIT = 500;

/** 普通用户服务端发帖接口兜底上限（兼容 Campus Study 分享卡片与普通回复） */
export const STANDARD_API_POST_MAX_LIMIT = 1000;

/** 认证用户（蓝V / 黑V / 金V / 管理员）长文发帖字数上限 */
export const VERIFIED_POST_CHAR_LIMIT = 5000;

/** 认证用户（蓝V / 黑V / 金V / 管理员）评论与回复字数上限 */
export const VERIFIED_COMMENT_CHAR_LIMIT = 5000;

/** 信息流卡片长文自动折叠字数与行数阈值（详情页始终完整展示） */
export const FEED_LONG_POST_CHAR_THRESHOLD = 320;
export const FEED_LONG_POST_LINE_THRESHOLD = 8;

export interface VerifiableUserLike {
  verified?: boolean | number | null;
  verifiedType?: string | null;
  verified_type?: string | null;
  isAdmin?: boolean | null;
  is_admin?: number | boolean | null;
  role?: string | null;
  account?: string | null;
  username?: string | null;
  uid?: string | null;
  id?: string | null;
}

/**
 * 判断用户是否享有认证长文发帖与长评特权（与全站认证徽章及 Campus Study 认证权益严格对齐）
 */
export function isVerifiedPostPrivilegeUser(
  user?: VerifiableUserLike | null,
  isAdminOverride?: boolean
): boolean {
  if (isAdminOverride) return true;
  if (!user) return false;

  const uid = String(user.uid ?? user.id ?? '').trim();
  const account = String(user.account ?? user.username ?? '')
    .trim()
    .toLowerCase();
  const isAdmin =
    user.isAdmin === true ||
    user.is_admin === 1 ||
    user.is_admin === true ||
    user.role === 'admin' ||
    account === 'admin' ||
    uid === '10000001';
  if (isAdmin) return true;

  const rawType = String(user.verifiedType ?? user.verified_type ?? '')
    .trim()
    .toLowerCase();
  if (rawType === 'blue' || rawType === 'black' || rawType === 'gold') {
    return true;
  }
  if (rawType === 'none') {
    return false;
  }
  return user.verified === true || user.verified === 1;
}

/**
 * 解析发帖/回复编辑器字数上限
 */
export function resolveComposerCharLimit(options: {
  isVerified: boolean;
  isStudyShareMode?: boolean;
}): number {
  if (options.isVerified) {
    return VERIFIED_POST_CHAR_LIMIT;
  }
  return options.isStudyShareMode
    ? STANDARD_STUDY_SHARE_CHAR_LIMIT
    : STANDARD_POST_CHAR_LIMIT;
}

/**
 * 解析内联评论/回复字数上限
 */
export function resolveInlineReplyCharLimit(isVerified: boolean): number {
  return isVerified ? VERIFIED_COMMENT_CHAR_LIMIT : STANDARD_COMMENT_CHAR_LIMIT;
}

/**
 * 生成信息流长文折叠预览（安全避开半截 URL、@提及 与 surrogate pair 表情符号）
 */
export function buildCollapsiblePostPreview(
  rawText: string,
  maxChars = FEED_LONG_POST_CHAR_THRESHOLD,
  maxLines = FEED_LONG_POST_LINE_THRESHOLD
): {
  shouldCollapse: boolean;
  previewText: string;
} {
  if (!rawText) {
    return { shouldCollapse: false, previewText: '' };
  }

  const lines = rawText.split('\n');
  const exceedsLines = lines.length > maxLines;
  const exceedsChars = rawText.length > maxChars;

  if (!exceedsLines && !exceedsChars) {
    return { shouldCollapse: false, previewText: rawText };
  }

  let candidate = exceedsLines ? lines.slice(0, maxLines).join('\n') : rawText;

  if (candidate.length > maxChars) {
    let cutIndex = maxChars;

    // 避免截断 UTF-16 高低代理对（Emoji）
    const prevCode = candidate.charCodeAt(cutIndex - 1);
    if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
      cutIndex -= 1;
    }

    // 若恰好落在 URL 或 @mention 中间，回退到该 token 起点（但保留至少 65% 预览长度）
    const minSafeCut = Math.floor(maxChars * 0.65);
    const tailWindow = candidate.slice(minSafeCut, cutIndex + 32);
    const tokenRegex = /(https?:\/\/[^\s<>()]+|@[A-Za-z0-9_.-]+)/g;
    let match: RegExpExecArray | null;
    while ((match = tokenRegex.exec(tailWindow)) !== null) {
      const tokenStart = minSafeCut + match.index;
      const tokenEnd = tokenStart + match[0].length;
      if (tokenStart < cutIndex && tokenEnd > cutIndex && tokenStart >= minSafeCut) {
        cutIndex = tokenStart;
        break;
      }
    }

    candidate = candidate.slice(0, cutIndex);
  }

  const cleaned = candidate.replace(/\s+$/u, '');
  return {
    shouldCollapse: true,
    previewText: `${cleaned}…`
  };
}
