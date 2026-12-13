// src/pages/api/study/search.ts
/**
 * Campus Study 零存储实时检索网关（web_search + paper_search）
 * - 复刻原版 DeepTutor 的 web_search（实时网页/百科检索）与 paper_search（arXiv + OpenAlex 学术论文检索）
 * - 强制校园论坛登录态与封号/封设备/封IP实时拦截
 * - 服务器 0 字节落盘：不写入数据库、不记录用户检索词，仅无状态代理聚合公开学术与网页摘要
 */
import type dns from 'dns';
import http from 'http';
import https from 'https';
import { makeSsrfBlockedError, resolveSafeTargetHost } from '@server/jnflsCrawler';
import { checkRateLimit } from '@server/rateLimit';
import { applyStudyCors, authenticateStudyUser } from '@server/studyCors';
import { isYhfBotHidden, doesTextContainYhfTrace } from '@lib/ai-bots';
import type { NextApiRequest, NextApiResponse } from 'next';

export interface StudySearchHit {
  id: string;
  kind: 'web' | 'paper';
  source: 'arxiv' | 'openalex' | 'bing' | 'baike' | 'wikipedia';
  title: string;
  url: string;
  snippet: string;
  authors?: string[];
  year?: number;
  citedByCount?: number;
}

interface SearchRequestBody {
  q?: unknown;
  query?: unknown;
  tools?: unknown;
  limit?: unknown;
}

function readSearchBody(raw: unknown): SearchRequestBody {
  if (raw && typeof raw === 'object') return raw as SearchRequestBody;
  return {};
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchHttpsText(
  urlStr: string,
  timeoutMs: number,
  extraHeaders: Record<string, string> = {},
  redirectsLeft = 3
): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch (e) {
    throw e;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw makeSsrfBlockedError('Unsupported upstream protocol');
  }
  if (parsed.username || parsed.password) {
    throw makeSsrfBlockedError('Credentials in upstream URL are forbidden');
  }
  const allowedPort =
    parsed.port === '' ||
    (parsed.protocol === 'http:' && parsed.port === '80') ||
    (parsed.protocol === 'https:' && parsed.port === '443');
  if (!allowedPort) {
    throw makeSsrfBlockedError(`Non-standard upstream port forbidden: ${parsed.port}`);
  }

  const safeTarget = await resolveSafeTargetHost(parsed.hostname);
  const pinnedLookup = (
    _hostname: string,
    opts:
      | dns.LookupOneOptions
      | dns.LookupAllOptions
      | ((
          err: NodeJS.ErrnoException | null,
          address: string | dns.LookupAddress[],
          family?: number
        ) => void),
    cb?: (
      err: NodeJS.ErrnoException | null,
      address: string | dns.LookupAddress[],
      family?: number
    ) => void
  ): void => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (!callback) return;
    const wantAll = typeof opts === 'object' && opts !== null && Boolean(opts.all);
    if (wantAll) {
      callback(null, [{ address: safeTarget.address, family: safeTarget.family }]);
    } else {
      callback(null, safeTarget.address, safeTarget.family);
    }
  };

  return new Promise((resolve, reject) => {
    const transport = parsed.protocol === 'http:' ? http : https;
    const defaultPort = parsed.protocol === 'http:' ? 80 : 443;

    let settled = false;
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || defaultPort,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        lookup: pinnedLookup as unknown as https.RequestOptions['lookup'],
        ...(parsed.protocol === 'https:'
          ? { rejectUnauthorized: true, servername: parsed.hostname }
          : {}),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 CampusStudy/1.0',
          Accept: 'application/json, application/xml, text/xml, text/html, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          ...extraHeaders
        }
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (
          (status === 301 || status === 302 || status === 307 || status === 308) &&
          typeof res.headers.location === 'string'
        ) {
          settled = true;
          clearTimeout(timer);
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many upstream redirects'));
            return;
          }
          let redirectUrl: string;
          try {
            const nextParsed = new URL(res.headers.location, parsed);
            if (nextParsed.protocol !== 'https:' && nextParsed.protocol !== 'http:') {
              reject(makeSsrfBlockedError(`Blocked redirect protocol: ${nextParsed.protocol}`));
              return;
            }
            redirectUrl = nextParsed.toString();
          } catch (urlErr) {
            reject(urlErr);
            return;
          }
          fetchHttpsText(redirectUrl, timeoutMs, extraHeaders, redirectsLeft - 1).then(
            resolve,
            reject
          );
          return;
        }
        if (status < 200 || status >= 300) {
          settled = true;
          clearTimeout(timer);
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes <= 1_200_000) chunks.push(buf);
        });
        res.on('end', () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(Buffer.concat(chunks).toString('utf8'));
          }
        });
        res.on('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
        });
      }
    );

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        req.destroy(new Error('Upstream search timeout'));
        reject(new Error('Upstream search timeout'));
      }
    }, timeoutMs);

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    req.end();
  });
}

function reconstructInvertedAbstract(inverted: unknown): string {
  if (!inverted || typeof inverted !== 'object') return '';
  const pairs: Array<{ pos: number; word: string }> = [];
  for (const [word, positions] of Object.entries(inverted as Record<string, unknown>)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions)
      if (typeof pos === 'number' && Number.isFinite(pos)) pairs.push({ pos, word });
  }
  if (pairs.length === 0) return '';
  pairs.sort((a, b) => a.pos - b.pos);
  return pairs
    .slice(0, 140)
    .map((p) => p.word)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const ARXIV_LATEX_NOISE_RE =
  /\\(?:frac|dfrac|tfrac|sqrt|int|iint|iiint|oint|sum|prod|lim|left|right|cdot|times|div|pm|mp|partial|infty|nabla|leq|geq|neq|approx|equiv|sim|propto|subset|subseteq|in|notin|forall|exists|to|rightarrow|leftarrow|Rightarrow|Leftrightarrow|quad|qquad|hspace|vspace|displaystyle|textstyle|overline|underline|hat|bar|vec|tilde|dot|ddot|begin|end)\b/g;

const ACADEMIC_EN_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'are',
  'with',
  'from',
  'what',
  'how',
  'why',
  'can',
  'use',
  'using',
  'into',
  'about'
]);

const ALLOWED_TWO_CHAR_ACRONYMS = new Set([
  'AI',
  'RL',
  'ML',
  'CV',
  'LM',
  'QA',
  '3D',
  '2D',
  'KG',
  'IR',
  'OS',
  'DB'
]);

function stripInlineMathSymbols(raw: string): string {
  const unwrappedText = raw.replace(
    /\\(?:text|mathrm|mathbf|mathbb|mathcal|operatorname)\s*\{([^{}]*)\}/g,
    ' $1 '
  );
  const strippedMath = unwrappedText.replace(/\$\$[\s\S]*?\$\$|\$[^$]*\$/g, (mathBlock) => {
    const cleanInner = mathBlock
      .replace(/\\(?:begin|end)\s*\{[^{}]*\}/g, ' ')
      .replace(ARXIV_LATEX_NOISE_RE, ' ')
      .replace(/\\[a-zA-Z]+/g, ' ');
    const keptWords =
      cleanInner.match(/[\u4e00-\u9fff]{2,}|[a-zA-Z]{4,}/g)?.join(' ') ?? '';
    return ` ${keptWords} `;
  });
  return strippedMath
    .replace(/\\(?:begin|end)\s*\{[^{}]*\}/g, ' ')
    .replace(ARXIV_LATEX_NOISE_RE, ' ')
    .replace(/\\[a-zA-Z]+/g, (cmd) => ` ${cmd.slice(1)} `)
    .replace(/\$\$|\$/g, ' ')
    .replace(/[{}_^\\]/g, ' ');
}

function extractAcademicEnglishTokens(cleanedText: string): string[] {
  const candidates = cleanedText.match(/[a-zA-Z0-9.+-]+/g) ?? [];
  const seen = new Set<string>();
  const tokens: string[] = [];

  for (const rawTok of candidates) {
    if (/^\d{4}\.\d{4,5}(?:v\d+)?$/.test(rawTok)) {
      tokens.push(rawTok);
      continue;
    }
    const subParts = rawTok.split(/[^a-zA-Z0-9]+/).filter(Boolean);
    for (const part of subParts) {
      const lower = part.toLowerCase();
      if (ACADEMIC_EN_STOPWORDS.has(lower)) continue;
      const isLongEnough = /^[a-zA-Z]{3,}$/.test(part) || /^[a-zA-Z]+\d+$/.test(part);
      const isAcronym = ALLOWED_TWO_CHAR_ACRONYMS.has(part.toUpperCase());
      if (!isLongEnough && !isAcronym) continue;
      if (seen.has(lower)) continue;
      seen.add(lower);
      tokens.push(part);
      if (tokens.length >= 6) break;
    }
    if (tokens.length >= 6) break;
  }
  return tokens;
}

function buildArxivSearchQuery(raw: string): string {
  const clean = stripInlineMathSymbols(raw);
  const tokens = extractAcademicEnglishTokens(clean);
  if (tokens.length === 0) return '';
  return tokens.map((tok) => `all:${encodeURIComponent(tok)}`).join('+AND+');
}

function sanitizeOpenAlexQuery(raw: string): string {
  const stripped = stripInlineMathSymbols(raw)
    .replace(/^(?:定理|引理|推论|例题|题目|问题)\s*\d*\s*[:：]?\s*/i, '')
    .replace(/[:：;；<>[\]()（）]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const enTokens = extractAcademicEnglishTokens(stripped);
  const hasCjk = /[\u4e00-\u9fff]/.test(stripped);
  if (hasCjk && enTokens.length >= 2) return enTokens.join(' ');
  if (!hasCjk && enTokens.length >= 1) return enTokens.join(' ');
  return stripped;
}

async function searchArxivPapers(query: string, limit: number): Promise<StudySearchHit[]> {
  // arXiv Atom API 仅支持英文/ASCII 关键词检索；使用 +AND+ 布尔收窄避免 OR 全库扫描超时
  const arxivExpr = buildArxivSearchQuery(query);
  if (!arxivExpr) return [];
  const url = `https://export.arxiv.org/api/query?search_query=${arxivExpr}&start=0&max_results=${Math.min(
    8,
    limit
  )}&sortBy=relevance&sortOrder=descending`;

  const xml = await fetchHttpsText(url, 6000);
  const entries = xml.match(/<entry>([\s\S]*?)<\/entry>/gi) ?? [];
  const hits: StudySearchHit[] = [];

  for (let i = 0; i < entries.length && hits.length < limit; i++) {
    const entry = entries[i];
    const idMatch = entry.match(/<id>([\s\S]*?)<\/id>/i);
    const titleMatch = entry.match(/<title>([\s\S]*?)<\/title>/i);
    const summaryMatch = entry.match(/<summary>([\s\S]*?)<\/summary>/i);
    const pubMatch = entry.match(/<published>([\s\S]*?)<\/published>/i);
    const authorMatches = entry.match(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi) ?? [];

    const rawUrl = idMatch ? idMatch[1].trim().replace(/^http:/, 'https:') : '';
    const title = titleMatch ? decodeHtmlEntities(titleMatch[1]) : '';
    const snippet = summaryMatch ? decodeHtmlEntities(summaryMatch[1]).slice(0, 360) : '';
    if (!title || !rawUrl) continue;

    const authors = authorMatches
      .map((a) => {
        const m = a.match(/<name>([\s\S]*?)<\/name>/i);
        return m ? decodeHtmlEntities(m[1]) : '';
      })
      .filter(Boolean)
      .slice(0, 4);

    const year = pubMatch ? Number(pubMatch[1].trim().slice(0, 4)) : undefined;
    hits.push({
      id: `arxiv_${i}_${rawUrl.split('/').pop() ?? i}`,
      kind: 'paper',
      source: 'arxiv',
      title,
      url: rawUrl,
      snippet: snippet || 'arXiv preprint',
      authors,
      year: Number.isFinite(year) ? year : undefined
    });
  }
  return hits;
}

interface OpenAlexWork {
  id?: string;
  doi?: string | null;
  title?: string | null;
  display_name?: string | null;
  publication_year?: number | null;
  cited_by_count?: number | null;
  abstract_inverted_index?: Record<string, number[]> | null;
  primary_location?: {
    landing_page_url?: string | null;
  } | null;
  authorships?: Array<{
    author?: { display_name?: string | null } | null;
  }> | null;
}

interface OpenAlexResponse {
  results?: OpenAlexWork[];
}

async function searchOpenAlexPapers(query: string, limit: number): Promise<StudySearchHit[]> {
  const oaQuery = sanitizeOpenAlexQuery(query);
  if (!oaQuery) return [];
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(
    oaQuery
  )}&per-page=${Math.min(8, limit)}`;
  const text = await fetchHttpsText(url, 5500);
  const parsed = JSON.parse(text) as OpenAlexResponse;
  const works = Array.isArray(parsed.results) ? parsed.results : [];
  const hits: StudySearchHit[] = [];

  for (let i = 0; i < works.length && hits.length < limit; i++) {
    const w = works[i];
    const title = decodeHtmlEntities(String(w.display_name ?? w.title ?? ''));
    if (!title) continue;
    const landing = w.primary_location?.landing_page_url ?? w.doi ?? w.id ?? '';
    if (!landing) continue;
    const abstractText = reconstructInvertedAbstract(w.abstract_inverted_index);
    const authors = (w.authorships ?? [])
      .map((a) => String(a.author?.display_name ?? '').trim())
      .filter(Boolean)
      .slice(0, 4);
    const year = typeof w.publication_year === 'number' ? w.publication_year : undefined;
    const citedByCount = typeof w.cited_by_count === 'number' ? w.cited_by_count : undefined;

    hits.push({
      id: `oa_${i}_${String(w.id ?? i).split('/').pop() ?? i}`,
      kind: 'paper',
      source: 'openalex',
      title,
      url: landing,
      snippet:
        abstractText.slice(0, 360) ||
        `${authors.length ? `${authors.join(', ')} · ` : ''}${year ?? '学术文献'}${
          citedByCount ? `（被引 ${citedByCount} 次）` : ''
        }`,
      authors,
      year,
      citedByCount
    });
  }
  return hits;
}

async function searchBingWeb(query: string, limit: number): Promise<StudySearchHit[]> {
  const rssUrl = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&format=rss`;
  const hits: StudySearchHit[] = [];

  try {
    const rssXml = await fetchHttpsText(rssUrl, 4500);
    const items = rssXml.match(/<item>([\s\S]*?)<\/item>/gi) ?? [];
    for (let i = 0; i < items.length && hits.length < limit; i++) {
      const item = items[i];
      const tMatch = item.match(/<title>([\s\S]*?)<\/title>/i);
      const lMatch = item.match(/<link>([\s\S]*?)<\/link>/i);
      const dMatch = item.match(/<description>([\s\S]*?)<\/description>/i);
      const title = tMatch ? decodeHtmlEntities(tMatch[1]) : '';
      const link = lMatch ? decodeHtmlEntities(lMatch[1]) : '';
      const desc = dMatch ? decodeHtmlEntities(dMatch[1]).slice(0, 300) : '';
      if (title && link.startsWith('http'))
        hits.push({
          id: `bing_rss_${i}`,
          kind: 'web',
          source: 'bing',
          title,
          url: link,
          snippet: desc || title
        });
    }
  } catch {
    // fallback to HTML parsing below
  }

  if (hits.length > 0) return hits;

  const htmlUrl = `https://cn.bing.com/search?q=${encodeURIComponent(query)}`;
  const html = await fetchHttpsText(htmlUrl, 4500);
  const blocks = html.match(/<li class="b_algo"[\s\S]*?<\/li>/gi) ?? [];
  for (let i = 0; i < blocks.length && hits.length < limit; i++) {
    const block = blocks[i];
    const linkMatch = block.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const url = decodeHtmlEntities(linkMatch[1]);
    const title = decodeHtmlEntities(linkMatch[2]);
    const pMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = pMatch ? decodeHtmlEntities(pMatch[1]).slice(0, 300) : title;
    if (title && url.startsWith('http'))
      hits.push({
        id: `bing_html_${i}`,
        kind: 'web',
        source: 'bing',
        title,
        url,
        snippet
      });
  }
  return hits;
}

interface BaikeCardPayload {
  title?: string;
  abstract?: string;
  url?: string;
}

function distillSearchQuery(raw: string): string {
  let cleaned = stripInlineMathSymbols(raw)
    .replace(/[（(][^）)]{0,18}(?:字以内|字内|句话|简洁|简短)[^）)]*[）)]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const prefixRe =
    /^(?:你好[,，\s]*|请问|请帮我|帮我|麻烦|能否|可以|请)?\s*(?:用[一二两三四五六七八九十百\d]+句话|结合最新(?:研究|文献|论文|资料)|深入浅出地?|详细地?|简单地?|简要地?)?\s*(?:简述一下|简述|解释一下|解释|介绍一下|介绍|分析一下|分析|说明一下|说明|推导一下|推导|讲讲|阐述|总结一下|总结|谈谈|回答|求教|科普一下|什么是|如何理解)\s*/i;
  for (let i = 0; i < 2; i++) {
    const next = cleaned.replace(prefixRe, '').trim();
    if (next.length >= 2) cleaned = next;
  }

  const suffixRe = /(?:的作用是什么|的原理是什么|是什么|有哪些|怎么理解|吗|呢)[？?。！!\s]*$/;
  const strippedSuffix = cleaned.replace(suffixRe, '').trim();
  if (strippedSuffix.length >= 2) cleaned = strippedSuffix;

  cleaned = cleaned
    .replace(/^(?:定理|引理|推论|例题|题目|问题)\s*\d*\s*[:：]\s*/i, '')
    .replace(/[？?！!。；;:：]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length >= 2 ? cleaned : raw.replace(/\s+/g, ' ').trim();
}

async function searchBaiduBaike(query: string): Promise<StudySearchHit[]> {
  const segments = query
    .replace(/[？?！!。，,、：:；;（）()【】[\]]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((s) => s.length >= 2 && !/^(?:请问?|简述|解释|介绍|什么)$/.test(s));
  const cjkSeg = segments.find((s) => /[\u4e00-\u9fff]{2,}/.test(s));
  const cleanKey = cjkSeg ?? segments[0] ?? '';
  if (cleanKey.length < 2 || cleanKey.length > 36) return [];
  const url = `https://baike.baidu.com/api/openapi/BaikeLemmaCardApi?scope=103&format=json&appid=379020&bk_key=${encodeURIComponent(
    cleanKey
  )}&bk_length=500`;
  const raw = await fetchHttpsText(url, 3200);
  if (!raw || raw.trim() === '{}' || raw.trim().length < 10) return [];
  const data = JSON.parse(raw) as BaikeCardPayload;
  const title = decodeHtmlEntities(String(data.title ?? ''));
  const abstractText = decodeHtmlEntities(String(data.abstract ?? ''));
  if (!title || !abstractText) return [];
  const pageUrl =
    typeof data.url === 'string' && data.url.startsWith('http')
      ? data.url.replace(/^http:/, 'https:')
      : `https://baike.baidu.com/item/${encodeURIComponent(title)}`;
  return [
    {
      id: `baike_${title}`,
      kind: 'web',
      source: 'baike',
      title: `${title}（百科词条）`,
      url: pageUrl,
      snippet: abstractText.slice(0, 320)
    }
  ];
}

interface WikiSearchItem {
  pageid?: number;
  title?: string;
  snippet?: string;
}

interface WikiSearchResponse {
  query?: {
    search?: WikiSearchItem[];
  };
}

async function searchWikipedia(query: string, limit: number): Promise<StudySearchHit[]> {
  const isCjk = /[\u4e00-\u9fff]/.test(query);
  const host = isCjk ? 'zh.wikipedia.org' : 'en.wikipedia.org';
  const url = `https://${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    query
  )}&utf8=1&format=json&srlimit=${Math.min(4, limit)}`;
  const raw = await fetchHttpsText(url, 2200);
  const parsed = JSON.parse(raw) as WikiSearchResponse;
  const items = parsed.query?.search ?? [];
  return items
    .map((it, idx): StudySearchHit | null => {
      const title = decodeHtmlEntities(String(it.title ?? ''));
      if (!title) return null;
      return {
        id: `wiki_${it.pageid ?? idx}`,
        kind: 'web',
        source: 'wikipedia',
        title: `${title} - Wikipedia`,
        url: `https://${host}/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`,
        snippet: decodeHtmlEntities(String(it.snippet ?? '')).slice(0, 300) || title
      };
    })
    .filter((x): x is StudySearchHit => x !== null);
}

function deduplicateHits(items: StudySearchHit[], maxCount: number): StudySearchHit[] {
  const seen = new Set<string>();
  const out: StudySearchHit[] = [];
  for (const item of items) {
    const normKey = item.title.toLowerCase().replace(/[\s\W_]+/g, '').slice(0, 48) || item.url;
    if (seen.has(normKey)) continue;
    seen.add(normKey);
    out.push(item);
    if (out.length >= maxCount) break;
  }
  return out;
}

function parseRequestedTools(rawTools: unknown): { web: boolean; paper: boolean } {
  if (Array.isArray(rawTools)) {
    const joined = rawTools.map((t) => String(t)).join(',');
    return {
      web: joined.includes('web'),
      paper: joined.includes('paper')
    };
  }
  if (typeof rawTools === 'string' && rawTools.trim()) {
    const lower = rawTools.toLowerCase();
    if (lower === 'both' || lower === 'all') return { web: true, paper: true };
    return {
      web: lower.includes('web'),
      paper: lower.includes('paper')
    };
  }
  return { web: true, paper: false };
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
): Promise<void> {
  if (applyStudyCors(req, res)) return;

  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const active = authenticateStudyUser(req, res);
  if (!active) return;

  const rate = checkRateLimit(`study_search_${active.user.uid}`, 35, 60 * 1000);
  if (!rate.allowed) {
    res.status(429).json({
      success: false,
      error: `检索请求过于频繁，请 ${rate.retryAfterSeconds} 秒后重试`,
      code: 'RATE_LIMITED'
    });
    return;
  }

  const body = readSearchBody(req.body);
  const rawQuery =
    req.method === 'GET'
      ? Array.isArray(req.query.q)
        ? req.query.q[0]
        : req.query.q ?? req.query.query
      : body.q ?? body.query;
  const rawTrimmed = typeof rawQuery === 'string' ? rawQuery.trim().slice(0, 600) : '';

  if (!rawTrimmed) {
    res.status(400).json({
      success: false,
      error: '检索关键词不能为空',
      code: 'VALIDATION_FAILED'
    });
    return;
  }

  const query = distillSearchQuery(rawTrimmed).slice(0, 240).trim();

  const rawTools = req.method === 'GET' ? req.query.tools : body.tools;
  const tools = parseRequestedTools(rawTools);
  const rawLimit = Number(req.method === 'GET' ? req.query.limit : body.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(8, Math.round(rawLimit))) : 5;

  const webPromises: Array<Promise<StudySearchHit[]>> = [];
  const paperPromises: Array<Promise<StudySearchHit[]>> = [];

  if (tools.web) {
    webPromises.push(searchBingWeb(query, limit).catch(() => []));
    webPromises.push(searchBaiduBaike(query).catch(() => []));
    webPromises.push(searchWikipedia(query, 3).catch(() => []));
  }

  if (tools.paper) {
    paperPromises.push(searchArxivPapers(query, limit).catch(() => []));
    paperPromises.push(searchOpenAlexPapers(query, limit).catch(() => []));
  }

  const [webGroups, paperGroups] = await Promise.all([
    Promise.all(webPromises),
    Promise.all(paperPromises)
  ]);

  let webResults = deduplicateHits(webGroups.flat(), limit);
  let paperResults = deduplicateHits(paperGroups.flat(), limit);

  // 若启用了 web_search 但外部网页引擎因网络波动返回不足，自动补充 OpenAlex 权威学术词条保障检索可用性
  if (tools.web && webResults.length === 0) {
    const fallbackScholar =
      paperResults.length > 0
        ? paperResults
        : await searchOpenAlexPapers(query, Math.min(4, limit)).catch(() => []);
    webResults = fallbackScholar.slice(0, limit);
  }

  if (isYhfBotHidden()) {
    webResults = webResults.filter((h) => !doesTextContainYhfTrace(`${h.title} ${h.snippet}`));
    paperResults = paperResults.filter((h) => !doesTextContainYhfTrace(`${h.title} ${h.snippet}`));
  }

  const combined = deduplicateHits([...webResults, ...paperResults], limit * 2);

  res.status(200).json({
    success: true,
    query,
    results: combined,
    webCount: webResults.length,
    paperCount: paperResults.length
  });
}
