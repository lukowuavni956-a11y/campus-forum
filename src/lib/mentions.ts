// src/lib/mentions.ts

export interface ActiveMentionMatch {
  query: string;
  startIndex: number;
  endIndex: number;
}

export type RichTextSegment =
  | { type: 'text'; value: string }
  | { type: 'mention'; value: string; handle: string; linkable: boolean };

// 若 @ 前紧跟合法邮箱本地字符，则视为邮箱（如 user@qq.com），不触发 @ 提及
const EMAIL_LOCAL_CHAR_RE = /[A-Za-z0-9._%+-]/;

// 输入框检索词中若出现空白或句读分隔符，说明已结束当前 @ 输入
const MENTION_QUERY_STOP_RE = /[\s@，。！？；：,.!?;:()（）[\]【】<>《》"“”'‘’/\\]/;

// 帖文/评论渲染与服务端提取用的合法账号或 8 位数字 UID 规则
// 账号支持字母、数字、下划线（及少量种子账号中的 . / -，但末尾必须为字母数字或下划线）
const MENTION_TOKEN_SCAN_RE = /@([A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,30}[A-Za-z0-9_])?)/g;

/**
 * 检测输入框光标前是否处于正在输入 `@同学` 的状态
 */
export function detectActiveMentionQuery(
  text: string,
  caretPos: number
): ActiveMentionMatch | null {
  if (typeof text !== 'string' || caretPos < 1) return null;
  const safeCaret = Math.min(Math.max(0, caretPos), text.length);
  const beforeCaret = text.slice(0, safeCaret);

  const atIndex = beforeCaret.lastIndexOf('@');
  if (atIndex === -1) return null;

  // 若 @ 不是在开头，检查前一个字符是否为邮箱字符
  if (atIndex > 0) {
    const prevChar = beforeCaret[atIndex - 1];
    if (EMAIL_LOCAL_CHAR_RE.test(prevChar)) {
      return null;
    }
  }

  const rawQuery = beforeCaret.slice(atIndex + 1);
  if (rawQuery.length > 24) return null;
  if (MENTION_QUERY_STOP_RE.test(rawQuery)) return null;

  return {
    query: rawQuery,
    startIndex: atIndex,
    endIndex: safeCaret
  };
}

/**
 * 将帖子或评论正文拆分为普通文本段与 `@handle` 提及段（排除邮箱地址）
 */
export function tokenizeRichText(text: string): RichTextSegment[] {
  if (!text) return [];
  const segments: RichTextSegment[] = [];
  let lastIndex = 0;

  MENTION_TOKEN_SCAN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = MENTION_TOKEN_SCAN_RE.exec(text)) !== null) {
    const matchIndex = match.index;
    const fullToken = match[0];
    const handle = match[1];

    // 邮箱地址过滤：@ 前一字符若为 ASCII 字母/数字/._%+- 则不当作 @ 提及
    if (matchIndex > 0 && EMAIL_LOCAL_CHAR_RE.test(text[matchIndex - 1])) {
      continue;
    }

    if (matchIndex > lastIndex) {
      segments.push({
        type: 'text',
        value: text.slice(lastIndex, matchIndex)
      });
    }

    const lower = handle.toLowerCase();
    const linkable = lower !== 'anonymous' && lower !== 'anon';

    segments.push({
      type: 'mention',
      value: fullToken,
      handle,
      linkable
    });

    lastIndex = matchIndex + fullToken.length;
  }

  if (lastIndex < text.length) {
    segments.push({
      type: 'text',
      value: text.slice(lastIndex)
    });
  }

  return segments;
}

/**
 * 提取正文中被 `@` 提及的去重小写账号/UID 列表（供通知接口匹配）
 */
export function extractMentionedHandles(text: string | null | undefined): string[] {
  if (!text) return [];
  const segments = tokenizeRichText(text);
  const handles = new Set<string>();
  for (const seg of segments) {
    if (seg.type === 'mention' && seg.linkable) {
      handles.add(seg.handle.toLowerCase());
    }
  }
  return Array.from(handles);
}
