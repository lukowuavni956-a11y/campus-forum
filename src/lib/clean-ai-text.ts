// src/lib/clean-ai-text.ts

/**
 * 将 AI 输出中的 Markdown 格式符号（# 标题、**加粗**、* 列表、`反引号`、[文本](链接)、--- 分割线、| 表格 | 等）
 * 清洗为适合校园论坛评论区、通知预览与私聊气泡直接阅读的自然纯文本格式。
 */
export function cleanAiPlainText(input: string): string {
  if (!input) return '';

  // 0. 清除可能残留的内部工具标签
  const withoutTools = input.replace(/<jw_tool>[\s\S]*?<\/jw_tool>/gi, '');

  // 1. 拆分多行代码块：去掉 ```lang 围栏符号但保留内部代码换行与缩进，避免误伤代码内部的符号
  const segments = withoutTools.split(/(```[\s\S]*?```)/g);

  const cleanedSegments = segments.map((seg) => {
    if (seg.startsWith('```') && seg.endsWith('```')) {
      return seg
        .replace(/^```[a-zA-Z0-9_+-]*[ \t]*\r?\n?/, '')
        .replace(/\r?\n?[ \t]*```$/, '');
    }

    let s = seg.replace(/\r\n/g, '\n');

    // 移除不成对残留的 ``` 行
    s = s.replace(/^\s*```[a-zA-Z0-9_+-]*\s*$/gm, '');

    // 2. 移除水平分割线 (--- / *** / ___ / ===)
    s = s.replace(/^\s*(?:---+|\*\*\*+|___+|===+)\s*$/gm, '');

    // 3. 处理 Markdown 表格：移除对齐分隔行 (| :--- | --- |)，并将表格行转为清爽的「 ｜ 」分隔
    s = s.replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/gm, '');
    s = s.replace(/^\s*\|(.+)\|\s*$/gm, (_m, rowBody: string) => {
      return rowBody
        .split('|')
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(' ｜ ');
    });

    // 4. 移除行首 ATX 标题井号 (### 1. 标题 -> 1. 标题)，不误伤 #校园达人秀 这种无空格的话题标签
    s = s.replace(/^\s*#{1,6}\s+/gm, '');
    s = s.replace(/^\s*#{2,6}(?=\d)/gm, '');

    // 5. 移除行首引用符号 (> 引用 / >> 引用 -> 引用)
    s = s.replace(/^\s*(?:>\s*)+/gm, '');

    // 6. 任务列表与无序列表行首 (* 条目 / - 条目 / + 条目) 统一转为中文圆点「· 」
    s = s.replace(/^(\s*)[\*\-+]\s+\[[xX]\]\s+/gm, '$1· [已完成] ');
    s = s.replace(/^(\s*)[\*\-+]\s+\[\s\]\s+/gm, '$1· ');
    s = s.replace(/^(\s*)[\*\-+]\s+/gm, '$1· ');

    // 7. 展开 Markdown 图片 ![alt](url) 与链接 [标签](url)
    s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, '$2');
    s = s.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+|tw_[A-Za-z0-9_-]+)\)/g,
      (_m, label, rawUrl) => {
        const cleanLabel = String(label || '').trim();
        let cleanUrl = String(rawUrl || '').trim();
        if (/^tw_[A-Za-z0-9_-]+$/.test(cleanUrl)) {
          cleanUrl = `/tweet/${cleanUrl}`;
        }
        if (
          !cleanLabel ||
          cleanLabel === cleanUrl ||
          cleanUrl.endsWith(cleanLabel) ||
          /^(传送门|链接|查看原帖|点击查看|原帖|原帖链接|直达|直达链接|帖子链接|link)$/i.test(
            cleanLabel
          )
        ) {
          return cleanUrl;
        }
        return `${cleanLabel} ${cleanUrl}`;
      }
    );

    // 8. 循环两轮剥离嵌套粗斜体、加粗、下划线加粗、删除线包裹符 (***text*** / **text** / __text__ / ~~text~~)
    for (let pass = 0; pass < 2; pass++) {
      s = s.replace(/\*\*\*((?:[^\n*]|\*(?!\*\*))+)\*\*\*/g, '$1');
      s = s.replace(/\*\*((?:[^\n*]|\*(?!\*))+)\*\*/g, '$1');
      s = s.replace(/(^|[^\w])__((?:[^\n_]|_(?!_))+?)__(?=$|[^\w])/gm, '$1$2');
      s = s.replace(/~~((?:[^\n~]|~(?!~))+)~~/g, '$1');
    }

    // 若某一行因截断或模型漏闭合残留单个孤立的 **，一并清除
    s = s
      .split('\n')
      .map((line) => (line.includes('**') ? line.replace(/\*\*/g, '') : line))
      .join('\n');

    // 9. 移除成对单星号斜体（严格要求紧贴非空白字符，避开 3 * 4 = 12 等算式）
    s = s.replace(
      /(^|[\s（(“"'，。：；！？、])\*([^*\s][^*\n]{0,80}?[^*\s]|[^*\s])\*(?=$|[\s）)”"'，。：；！？、])/gm,
      '$1$2'
    );

    // 10. 移除行内反引号 (`@jw` -> @jw)
    s = s.replace(/`+([^`\n]+)`+/g, '$1');

    return s;
  });

  return cleanedSegments
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
