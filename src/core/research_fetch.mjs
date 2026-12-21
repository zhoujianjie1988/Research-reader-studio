import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { expandHomePath } from './config.mjs';
import { computeSourceAvailability, loadSourcesRegistry } from './sources.mjs';
import { resolveSecret } from './secrets.mjs';

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map((n) => parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

function isPrivateIpv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
    return true; // link-local fe80::/10
  }
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(lower);
  if (mapped) return isPrivateIpv4(mapped[1]);
  return false;
}

export function assertPublicHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw makeError('INVALID_URL', 'URL 不能为空');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw makeError('INVALID_URL', `无效 URL：${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw makeError('URL_BLOCKED_SSRF', `仅允许 http/https 协议，已拒绝：${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw makeError('URL_BLOCKED_SSRF', '禁止在 URL 中嵌入用户名或密码凭据');
  }
  const rawHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!rawHost) {
    throw makeError('INVALID_URL', 'URL 缺少主机名');
  }
  if (
    rawHost === 'localhost' ||
    rawHost.endsWith('.localhost') ||
    rawHost.endsWith('.local') ||
    rawHost.endsWith('.internal')
  ) {
    throw makeError('URL_BLOCKED_SSRF', `已拦截本机/内网域名：${rawHost}`);
  }
  const ipType = net.isIP(rawHost);
  if (ipType === 4 && isPrivateIpv4(rawHost)) {
    throw makeError('URL_BLOCKED_SSRF', `已拦截私有/回环 IPv4 地址：${rawHost}`);
  }
  if (ipType === 6 && isPrivateIpv6(rawHost)) {
    throw makeError('URL_BLOCKED_SSRF', `已拦截私有/回环 IPv6 地址：${rawHost}`);
  }
  return parsed.toString();
}

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = parseInt(n, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _m;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _m;
    });
}

export function htmlToCleanMarkdown(html) {
  const raw = String(html || '');
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : '';

  let body = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|iframe|nav|footer|header|aside)[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n')
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n')
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n### $1\n')
    .replace(/<h[4-6][^>]*>([\s\S]*?)<\/h[4-6]>/gi, '\n#### $1\n')
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_m, code) => `\n\`\`\`\n${code.replace(/<[^>]+>/g, '')}\n\`\`\`\n`)
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
    .replace(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => {
      const cleanLabel = label.replace(/<[^>]+>/g, '').trim();
      if (!cleanLabel) return '';
      if (/^https?:\/\//i.test(href)) return `[${cleanLabel}](${href})`;
      return cleanLabel;
    })
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|tr|blockquote)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  body = decodeHtmlEntities(body)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const markdown = title && !body.startsWith(`# ${title}`) ? `# ${title}\n\n${body}` : body;
  return { title, markdown };
}

function makeTimeoutSignal(timeoutMs) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return controller.signal;
}

function extractTitleFromMarkdown(md) {
  const lines = String(md || '').split('\n');
  for (const line of lines.slice(0, 12)) {
    const jina = /^Title:\s*(.+)$/i.exec(line.trim());
    if (jina) return jina[1].trim();
    const h1 = /^#\s+(.+)$/.exec(line.trim());
    if (h1) return h1[1].trim();
  }
  return '';
}

export async function fetchUrlReadable(
  rawUrl,
  { mode = 'auto', timeoutMs = 15000, maxChars = 60000, fetchImpl = globalThis.fetch } = {}
) {
  const safeUrl = assertPublicHttpUrl(rawUrl);
  const cappedMax = Math.max(1000, Math.min(Number(maxChars) || 60000, 200000));
  const fetchedAt = new Date().toISOString();
  let fallbackFrom = '';

  const finalize = (usedSource, title, fullText) => {
    const text = String(fullText || '').trim();
    const truncated = text.length > cappedMax;
    const markdown = truncated ? text.slice(0, cappedMax) + '\n\n…（已按长度上限截断）' : text;
    return {
      ok: true,
      url: safeUrl,
      usedSource,
      ...(fallbackFrom ? { fallbackFrom } : {}),
      title: title || extractTitleFromMarkdown(markdown) || safeUrl,
      markdown,
      charCount: text.length,
      truncated,
      fetchedAt,
    };
  };

  if (mode !== 'direct') {
    try {
      const jinaUrl = `https://r.jina.ai/${safeUrl}`;
      const res = await fetchImpl(jinaUrl, {
        headers: {
          Accept: 'text/markdown',
          'User-Agent': 'ResearchReaderStudio/0.6',
        },
        signal: makeTimeoutSignal(timeoutMs),
      });
      if (res && res.ok) {
        const text = await res.text();
        if (text && text.trim().length > 0) {
          return finalize('jina_reader', extractTitleFromMarkdown(text), text);
        }
        fallbackFrom = 'jina_reader (empty response)';
      } else {
        fallbackFrom = `jina_reader (HTTP ${res ? res.status : 'unknown'})`;
      }
    } catch (err) {
      fallbackFrom = `jina_reader (${err && err.message ? err.message : 'network error'})`;
    }
  }

  try {
    const res = await fetchImpl(safeUrl, {
      headers: {
        Accept: 'text/html,text/markdown,text/plain;q=0.9,*/*;q=0.1',
        'User-Agent': 'ResearchReaderStudio/0.6',
      },
      signal: makeTimeoutSignal(timeoutMs),
    });
    if (!res || !res.ok) {
      return {
        ok: false,
        code: 'FETCH_FAILED',
        url: safeUrl,
        ...(fallbackFrom ? { fallbackFrom } : {}),
        message: `网页抓取失败：HTTP ${res ? res.status : 'unknown'}`,
      };
    }
    const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
    if (
      contentType &&
      !contentType.includes('text/') &&
      !contentType.includes('json') &&
      !contentType.includes('xml') &&
      !contentType.includes('xhtml')
    ) {
      return {
        ok: false,
        code: 'UNSUPPORTED_BINARY_CONTENT',
        url: safeUrl,
        contentType,
        ...(fallbackFrom ? { fallbackFrom } : {}),
        message: `目标返回了二进制内容（${contentType}），建议先下载到本地再走本地 PDF 解析。`,
      };
    }
    const bodyText = await res.text();
    if (contentType.includes('html') || /^\s*<!doctype\s+html/i.test(bodyText) || /<html[\s>]/i.test(bodyText)) {
      const cleaned = htmlToCleanMarkdown(bodyText);
      return finalize('direct_http', cleaned.title, cleaned.markdown);
    }
    return finalize('direct_http', extractTitleFromMarkdown(bodyText), bodyText);
  } catch (err) {
    return {
      ok: false,
      code: 'FETCH_FAILED',
      url: safeUrl,
      ...(fallbackFrom ? { fallbackFrom } : {}),
      message: `网页抓取失败：${err && err.message ? err.message : String(err)}`,
    };
  }
}

export function reconstructOpenAlexAbstract(invertedIndex) {
  if (!invertedIndex || typeof invertedIndex !== 'object') return '';
  const positioned = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (Number.isInteger(pos) && pos >= 0) {
        positioned.push([pos, word]);
      }
    }
  }
  positioned.sort((a, b) => a[0] - b[0]);
  return positioned.map((pair) => pair[1]).join(' ').trim();
}

function normalizeOpenAlexId(id) {
  const s = String(id || '').trim();
  if (!s) return '';
  const m = /(W\d+)$/i.exec(s);
  return m ? m[1].toUpperCase() : s;
}

function formatOpenAlexWork(work) {
  if (!work || typeof work !== 'object') return null;
  const authors = Array.isArray(work.authorships)
    ? work.authorships
        .map((a) => a?.author?.display_name)
        .filter(Boolean)
        .slice(0, 8)
    : [];
  const oaId = normalizeOpenAlexId(work.id);
  const abstract = reconstructOpenAlexAbstract(work.abstract_inverted_index);
  return {
    id: oaId,
    doi: work.doi || '',
    title: work.display_name || work.title || '',
    year: work.publication_year || null,
    publicationDate: work.publication_date || '',
    citedByCount: Number(work.cited_by_count || 0),
    authors,
    venue: work.primary_location?.source?.display_name || '',
    landingPageUrl: work.primary_location?.landing_page_url || work.doi || work.id || '',
    pdfUrl: work.best_oa_location?.pdf_url || work.open_access?.oa_url || '',
    abstract: abstract.length > 1000 ? `${abstract.slice(0, 1000)}…` : abstract,
    referencedWorkIds: Array.isArray(work.referenced_works)
      ? work.referenced_works.map(normalizeOpenAlexId).filter(Boolean)
      : [],
  };
}

export async function searchOpenAlex({
  query,
  doi,
  workId,
  includeCitations = false,
  includeReferences = false,
  limit = 8,
  timeoutMs = 15000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const perPage = Math.max(1, Math.min(Number(limit) || 8, 25));
  const headers = {
    Accept: 'application/json',
    'User-Agent': 'ResearchReaderStudio/0.6 (mailto:research-reader@example.com)',
  };

  let primaryUrl = '';
  let isSingle = false;
  if (workId && String(workId).trim()) {
    const clean = normalizeOpenAlexId(workId);
    primaryUrl = `https://api.openalex.org/works/${encodeURIComponent(clean)}`;
    isSingle = true;
  } else if (doi && String(doi).trim()) {
    const cleanDoi = String(doi).trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
    primaryUrl = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(cleanDoi)}`;
    isSingle = true;
  } else if (query && String(query).trim()) {
    primaryUrl = `https://api.openalex.org/works?search=${encodeURIComponent(String(query).trim())}&per-page=${perPage}`;
  } else {
    throw makeError('INVALID_QUERY', '请至少提供 query、doi 或 workId 之一');
  }

  let works = [];
  try {
    const res = await fetchImpl(primaryUrl, { headers, signal: makeTimeoutSignal(timeoutMs) });
    if (!res || !res.ok) {
      return {
        ok: false,
        source: 'openalex',
        code: 'OPENALEX_HTTP_ERROR',
        message: `OpenAlex 请求失败：HTTP ${res ? res.status : 'unknown'}`,
      };
    }
    const json = await res.json();
    if (isSingle) {
      const formatted = formatOpenAlexWork(json);
      if (formatted) works = [formatted];
    } else if (Array.isArray(json?.results)) {
      works = json.results.map(formatOpenAlexWork).filter(Boolean);
    }
  } catch (err) {
    return {
      ok: false,
      source: 'openalex',
      code: 'OPENALEX_NETWORK_ERROR',
      message: `OpenAlex 请求异常：${err && err.message ? err.message : String(err)}`,
    };
  }

  let citations = [];
  let references = [];
  const primary = works[0] || null;

  if (primary && primary.id && includeCitations) {
    try {
      const citesUrl = `https://api.openalex.org/works?filter=cites:${encodeURIComponent(primary.id)}&sort=cited_by_count:desc&per-page=${perPage}`;
      const res = await fetchImpl(citesUrl, { headers, signal: makeTimeoutSignal(timeoutMs) });
      if (res && res.ok) {
        const json = await res.json();
        citations = Array.isArray(json?.results) ? json.results.map(formatOpenAlexWork).filter(Boolean) : [];
      }
    } catch {
      citations = [];
    }
  }

  if (primary && includeReferences && primary.referencedWorkIds.length > 0) {
    try {
      const ids = primary.referencedWorkIds.slice(0, perPage).join('|');
      const refUrl = `https://api.openalex.org/works?filter=openalex:${encodeURIComponent(ids)}&per-page=${perPage}`;
      const res = await fetchImpl(refUrl, { headers, signal: makeTimeoutSignal(timeoutMs) });
      if (res && res.ok) {
        const json = await res.json();
        references = Array.isArray(json?.results) ? json.results.map(formatOpenAlexWork).filter(Boolean) : [];
      }
    } catch {
      references = [];
    }
  }

  return {
    ok: true,
    source: 'openalex',
    count: works.length,
    works: works.map(({ referencedWorkIds: _drop, ...rest }) => rest),
    citations: citations.map(({ referencedWorkIds: _drop, ...rest }) => rest),
    references: references.map(({ referencedWorkIds: _drop, ...rest }) => rest),
  };
}

function getXmlTagText(block, tagName) {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = re.exec(block);
  if (!m) return '';
  return decodeHtmlEntities(m[1].replace(/\s+/g, ' ').trim());
}

export function parseArxivAtomXml(xml) {
  const entries = [];
  const re = /<entry>([\s\S]*?)<\/entry>/gi;
  let match;
  while ((match = re.exec(String(xml || ''))) !== null) {
    const block = match[1];
    const rawId = getXmlTagText(block, 'id');
    const idMatch = /arxiv\.org\/abs\/([^?\s#]+)/i.exec(rawId);
    const arxivId = idMatch ? idMatch[1] : rawId;
    const authors = [];
    const authRe = /<author>\s*<name>([\s\S]*?)<\/name>/gi;
    let am;
    while ((am = authRe.exec(block)) !== null) {
      authors.push(decodeHtmlEntities(am[1].replace(/\s+/g, ' ').trim()));
    }
    const catMatch = /<arxiv:primary_category[^>]*term=["']([^"']+)["']/i.exec(block);
    const pdfLinkMatch = /<link[^>]*title=["']pdf["'][^>]*href=["']([^"']+)["']/i.exec(block);
    const absUrl = rawId || (arxivId ? `https://arxiv.org/abs/${arxivId}` : '');
    const pdfUrl = pdfLinkMatch ? pdfLinkMatch[1] : arxivId ? `https://arxiv.org/pdf/${arxivId}` : '';

    entries.push({
      arxivId,
      title: getXmlTagText(block, 'title'),
      summary: getXmlTagText(block, 'summary'),
      published: getXmlTagText(block, 'published'),
      updated: getXmlTagText(block, 'updated'),
      authors: authors.slice(0, 10),
      primaryCategory: catMatch ? catMatch[1] : '',
      absUrl,
      pdfUrl,
    });
  }
  return entries;
}

export async function searchArxiv({
  query,
  arxivId,
  limit = 8,
  timeoutMs = 15000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const maxResults = Math.max(1, Math.min(Number(limit) || 8, 25));
  let url = '';
  if (arxivId && String(arxivId).trim()) {
    const clean = String(arxivId).trim().replace(/^arxiv:/i, '');
    url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(clean)}`;
  } else if (query && String(query).trim()) {
    url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(String(query).trim())}&start=0&max_results=${maxResults}&sortBy=relevance`;
  } else {
    throw makeError('INVALID_QUERY', '请至少提供 query 或 arxivId 之一');
  }

  try {
    const res = await fetchImpl(url, {
      headers: {
        Accept: 'application/atom+xml,text/xml;q=0.9',
        'User-Agent': 'ResearchReaderStudio/0.6',
      },
      signal: makeTimeoutSignal(timeoutMs),
    });
    if (!res || !res.ok) {
      return {
        ok: false,
        source: 'arxiv',
        code: 'ARXIV_HTTP_ERROR',
        message: `arXiv 请求失败：HTTP ${res ? res.status : 'unknown'}`,
      };
    }
    const xml = await res.text();
    const papers = parseArxivAtomXml(xml);
    return {
      ok: true,
      source: 'arxiv',
      count: papers.length,
      papers,
    };
  } catch (err) {
    return {
      ok: false,
      source: 'arxiv',
      code: 'ARXIV_NETWORK_ERROR',
      message: `arXiv 请求异常：${err && err.message ? err.message : String(err)}`,
    };
  }
}

function quickCountMarkdownFiles(rootDir, maxCount = 500) {
  let count = 0;
  const stack = [rootDir];
  while (stack.length > 0 && count < maxCount) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '_archive') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        count += 1;
        if (count >= maxCount) break;
      }
    }
  }
  return count;
}

export async function testSourceConnectivity(
  config,
  sourceId,
  { sourcesPath, secretsPath, timeoutMs = 8000, fetchImpl = globalThis.fetch, env = process.env } = {}
) {
  const start = Date.now();
  const registry = loadSourcesRegistry(config, { sourcesPath });
  const source = registry.sources.find((s) => s.id === String(sourceId || '').trim());
  if (!source) {
    return { ok: false, sourceId, latencyMs: 0, message: `未找到来源：${sourceId}` };
  }

  const avail = computeSourceAvailability(source, config, env, { secretsPath });

  if (source.id === 'local_vault' || source.kind === 'local_dir') {
    const dir = source.id === 'local_vault'
      ? path.resolve(expandHomePath(config?.vaultRoot || ''))
      : path.resolve(expandHomePath(source.localPath || ''));
    try {
      if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
        return {
          ok: false,
          sourceId: source.id,
          latencyMs: Date.now() - start,
          message: `目录不存在：${dir || '(空)'}`,
        };
      }
      const mdCount = quickCountMarkdownFiles(dir, 500);
      return {
        ok: true,
        sourceId: source.id,
        latencyMs: Date.now() - start,
        message: `目录可读，发现 ${mdCount}${mdCount >= 500 ? '+' : ''} 篇 Markdown`,
      };
    } catch (err) {
      return {
        ok: false,
        sourceId: source.id,
        latencyMs: Date.now() - start,
        message: `目录不可读：${err && err.message ? err.message : String(err)}`,
      };
    }
  }

  if (source.id === 'local_pdf' || source.id === 'host_web_search' || source.id === 'direct_http') {
    return {
      ok: true,
      sourceId: source.id,
      latencyMs: Date.now() - start,
      message:
        source.id === 'direct_http'
          ? '内置零依赖 HTML→Markdown 提取器就绪（含 SSRF 防护）'
          : '内置能力就绪，跟随本地/宿主环境运行',
    };
  }

  if (source.id === 'hf_papers') {
    const res = await searchHfPapers({ query: '', limit: 1, timeoutMs, fetchImpl });
    return {
      ok: Boolean(res.ok),
      sourceId: source.id,
      latencyMs: Date.now() - start,
      message: res.ok
        ? `Hugging Face Papers 连通正常（示例命中：${res.papers[0]?.title?.slice(0, 36) || '1 篇'}）`
        : res.message || 'Hugging Face Papers 探测失败',
    };
  }

  if (source.id === 'github_public') {
    const res = await searchGitHub({ query: 'vllm', type: 'repositories', limit: 1, timeoutMs, fetchImpl, env, secretsPath });
    return {
      ok: Boolean(res.ok),
      sourceId: source.id,
      latencyMs: Date.now() - start,
      message: res.ok
        ? `GitHub 搜索连通正常（示例：${res.items[0]?.fullName || '1 条'}）`
        : res.message || 'GitHub 探测失败',
    };
  }

  if (source.id === 'hacker_news') {
    const res = await searchHackerNews({ query: 'llm', limit: 1, timeoutMs, fetchImpl });
    return {
      ok: Boolean(res.ok),
      sourceId: source.id,
      latencyMs: Date.now() - start,
      message: res.ok
        ? `Hacker News 连通正常（示例：${res.hits[0]?.title?.slice(0, 36) || '1 条'}）`
        : res.message || 'Hacker News 探测失败',
    };
  }

  if (source.id === 'wikipedia') {
    const res = await searchWikipedia({ query: 'Transformer', lang: 'zh', limit: 1, timeoutMs, fetchImpl });
    return {
      ok: Boolean(res.ok),
      sourceId: source.id,
      latencyMs: Date.now() - start,
      message: res.ok
        ? `Wikipedia 连通正常（示例：${res.pages[0]?.title || '1 条'}）`
        : res.message || 'Wikipedia 探测失败',
    };
  }

  if (source.kind === 'site_whitelist') {
    const domains = Array.isArray(source.domains) ? source.domains : [];
    return {
      ok: domains.length > 0,
      sourceId: source.id,
      latencyMs: Date.now() - start,
      message:
        domains.length > 0
          ? `白名单有效（${domains.length} 个域名）：${domains.slice(0, 4).join(', ')}`
          : '尚未填写有效域名',
    };
  }

  if (source.id === 'openalex') {
    const res = await searchOpenAlex({ query: 'transformer', limit: 1, timeoutMs, fetchImpl });
    return {
      ok: Boolean(res.ok),
      sourceId: source.id,
      latencyMs: Date.now() - start,
      message: res.ok
        ? `OpenAlex 连通正常（示例命中：${res.works[0]?.title?.slice(0, 40) || '1 条'}）`
        : res.message || 'OpenAlex 探测失败',
    };
  }

  if (source.id === 'arxiv') {
    const res = await searchArxiv({ query: 'attention', limit: 1, timeoutMs, fetchImpl });
    return {
      ok: Boolean(res.ok),
      sourceId: source.id,
      latencyMs: Date.now() - start,
      message: res.ok
        ? `arXiv 连通正常（示例命中：${res.papers[0]?.arxivId || '1 篇'}）`
        : res.message || 'arXiv 探测失败',
    };
  }

  if (source.id === 'jina_reader') {
    const res = await fetchUrlReadable('https://en.wikipedia.org/wiki/Attention_Is_All_You_Need', {
      mode: 'auto',
      timeoutMs,
      maxChars: 2000,
      fetchImpl,
    });
    return {
      ok: Boolean(res.ok),
      sourceId: source.id,
      latencyMs: Date.now() - start,
      message: res.ok
        ? `读页连通正常（命中：${res.usedSource}${res.fallbackFrom ? `，已从 ${res.fallbackFrom} 降级` : ''}）`
        : res.message || 'Jina Reader 探测失败',
    };
  }

  // mcp / http sources: inspect local secrets.json + envVar cleanly without leaking secret values
  if (source.envVar) {
    const resolved = resolveSecret(source.envVar, { env, secretsPath });
    if (!resolved.configured) {
      return {
        ok: false,
        sourceId: source.id,
        latencyMs: Date.now() - start,
        message: `未配置 ${source.envVar}，可点击卡片「配置」直接填写并保存至本地密钥库。`,
      };
    }
    const keyLabel =
      resolved.source === 'secrets_file'
        ? `已配密钥 (${resolved.masked})`
        : `已配环境变量 (${resolved.masked})`;
    if (source.endpoint && /^https?:\/\//i.test(source.endpoint)) {
      try {
        const safe = assertPublicHttpUrl(source.endpoint);
        const res = await fetchImpl(safe, {
          method: 'HEAD',
          signal: makeTimeoutSignal(timeoutMs),
        });
        const reachable = Boolean(
          res && (res.ok || res.status === 204 || res.status === 401 || res.status === 403 || res.status === 405)
        );
        return {
          ok: reachable,
          sourceId: source.id,
          latencyMs: Date.now() - start,
          message: res
            ? `${keyLabel} · ${reachable ? '端点可达' : '端点返回异常'} (HTTP ${res.status})`
            : `${keyLabel} · 端点无响应`,
        };
      } catch (err) {
        return {
          ok: false,
          sourceId: source.id,
          latencyMs: Date.now() - start,
          message: `${keyLabel} · 端点探测失败：${err && err.message ? err.message : String(err)}`,
        };
      }
    }
    return {
      ok: true,
      sourceId: source.id,
      latencyMs: Date.now() - start,
      message:
        resolved.source === 'secrets_file'
          ? `已配本地密钥（${resolved.masked}，未发起计费请求）`
          : `已检测到环境变量 ${source.envVar}（${resolved.masked}，未发起计费请求）`,
    };
  }
  if (source.endpoint && /^https?:\/\//i.test(source.endpoint)) {
    try {
      const safe = assertPublicHttpUrl(source.endpoint);
      const res = await fetchImpl(safe, {
        method: 'HEAD',
        signal: makeTimeoutSignal(timeoutMs),
      });
      return {
        ok: Boolean(res && (res.ok || res.status === 204 || res.status === 401 || res.status === 403 || res.status === 405)),
        sourceId: source.id,
        latencyMs: Date.now() - start,
        message: res ? `端点可达（HTTP ${res.status}）` : '端点无响应',
      };
    } catch (err) {
      return {
        ok: false,
        sourceId: source.id,
        latencyMs: Date.now() - start,
        message: `端点探测失败：${err && err.message ? err.message : String(err)}`,
      };
    }
  }
  return {
    ok: avail.status === 'ready',
    sourceId: source.id,
    latencyMs: Date.now() - start,
    message: avail.detail || avail.statusLabel,
  };
}

export async function searchHfPapers({
  query = '',
  limit = 6,
  timeoutMs = 8000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const max = Math.max(1, Math.min(20, Number(limit) || 6));
  const cleanQuery = String(query || '').trim();
  const headers = { 'User-Agent': 'ResearchReaderStudio/0.9 (local-research-workbench)' };

  const normalizeItems = (arr) =>
    (Array.isArray(arr) ? arr : [])
      .map((entry) => {
        const paper = entry && entry.paper ? entry.paper : entry;
        if (!paper || typeof paper !== 'object') return null;
        const arxivId = String(paper.id || '').trim();
        return {
          arxivId,
          title: String(paper.title || entry?.title || '').trim(),
          summary: String(paper.summary || entry?.summary || '').trim().slice(0, 600),
          upvotes: Number(paper.upvotes ?? entry?.upvotes ?? 0),
          publishedAt: String(paper.publishedAt || entry?.publishedAt || '').trim(),
          url: arxivId ? `https://huggingface.co/papers/${arxivId}` : '',
          githubRepo: String(paper.githubRepo || '').trim(),
        };
      })
      .filter((item) => item && item.title);

  try {
    let url = `https://huggingface.co/api/daily_papers?limit=${Math.max(max, cleanQuery ? 25 : max)}`;
    if (cleanQuery) {
      url = `https://huggingface.co/api/papers/search?q=${encodeURIComponent(cleanQuery)}`;
    }
    let res = await fetchImpl(url, { headers, signal: makeTimeoutSignal(timeoutMs) });
    if ((!res || !res.ok) && cleanQuery) {
      url = `https://huggingface.co/api/daily_papers?limit=30`;
      res = await fetchImpl(url, { headers, signal: makeTimeoutSignal(timeoutMs) });
    }
    if (!res || !res.ok) {
      return {
        ok: false,
        papers: [],
        message: `Hugging Face Papers 请求失败（HTTP ${res ? res.status : 'ERR'}）`,
      };
    }
    const json = await res.json();
    let papers = normalizeItems(json);
    if (cleanQuery && url.includes('daily_papers')) {
      const qLower = cleanQuery.toLowerCase();
      papers = papers.filter((p) => `${p.title}\n${p.summary}`.toLowerCase().includes(qLower));
    }
    return {
      ok: true,
      query: cleanQuery,
      papers: papers.slice(0, max),
    };
  } catch (err) {
    return {
      ok: false,
      papers: [],
      message: `Hugging Face Papers 请求异常：${err && err.message ? err.message : String(err)}`,
    };
  }
}

export async function searchGitHub({
  query,
  type = 'repositories',
  limit = 6,
  timeoutMs = 8000,
  fetchImpl = globalThis.fetch,
  env = process.env,
  secretsPath,
} = {}) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) {
    return { ok: false, type, items: [], message: '请提供 GitHub 检索关键词' };
  }
  const kind = type === 'issues' ? 'issues' : 'repositories';
  const max = Math.max(1, Math.min(20, Number(limit) || 6));
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ResearchReaderStudio/0.9 (local-research-workbench)',
  };
  const token = resolveSecret('GITHUB_TOKEN', { env, secretsPath });
  if (token.configured && token.value) {
    headers.Authorization = `Bearer ${token.value}`;
  }

  try {
    const endpoint =
      kind === 'issues'
        ? `https://api.github.com/search/issues?q=${encodeURIComponent(cleanQuery)}&per_page=${max}`
        : `https://api.github.com/search/repositories?q=${encodeURIComponent(cleanQuery)}&per_page=${max}`;
    const res = await fetchImpl(endpoint, { headers, signal: makeTimeoutSignal(timeoutMs) });
    if (!res || !res.ok) {
      return {
        ok: false,
        type: kind,
        items: [],
        message: `GitHub 搜索失败（HTTP ${res ? res.status : 'ERR'}）`,
      };
    }
    const json = await res.json();
    const rawItems = Array.isArray(json?.items) ? json.items : [];
    const items = rawItems.slice(0, max).map((it) => ({
      title: String(it.title || it.full_name || it.name || '').trim(),
      fullName: String(it.full_name || it.repository_url?.split('/').slice(-2).join('/') || '').trim(),
      url: String(it.html_url || '').trim(),
      stars: Number(it.stargazers_count ?? 0),
      state: String(it.state || '').trim(),
      updatedAt: String(it.updated_at || '').trim(),
      snippet: String(it.description || it.body || '').replace(/\s+/g, ' ').trim().slice(0, 320),
    }));
    return {
      ok: true,
      type: kind,
      query: cleanQuery,
      totalCount: Number(json?.total_count ?? items.length),
      items,
    };
  } catch (err) {
    return {
      ok: false,
      type: kind,
      items: [],
      message: `GitHub 搜索异常：${err && err.message ? err.message : String(err)}`,
    };
  }
}

export async function searchHackerNews({
  query,
  tags = 'story',
  limit = 6,
  timeoutMs = 8000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) {
    return { ok: false, hits: [], message: '请提供 Hacker News 检索关键词' };
  }
  const max = Math.max(1, Math.min(20, Number(limit) || 6));
  const cleanTags = String(tags || 'story').trim() || 'story';
  const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(cleanQuery)}&tags=${encodeURIComponent(cleanTags)}&hitsPerPage=${max}`;

  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': 'ResearchReaderStudio/0.9 (local-research-workbench)' },
      signal: makeTimeoutSignal(timeoutMs),
    });
    if (!res || !res.ok) {
      return {
        ok: false,
        hits: [],
        message: `Hacker News 请求失败（HTTP ${res ? res.status : 'ERR'}）`,
      };
    }
    const json = await res.json();
    const hits = (Array.isArray(json?.hits) ? json.hits : []).slice(0, max).map((h) => {
      const objectId = String(h.objectID || '').trim();
      return {
        objectId,
        title: String(h.title || h.story_title || '').trim(),
        url: String(h.url || h.story_url || (objectId ? `https://news.ycombinator.com/item?id=${objectId}` : '')).trim(),
        hnUrl: objectId ? `https://news.ycombinator.com/item?id=${objectId}` : '',
        author: String(h.author || '').trim(),
        points: Number(h.points ?? 0),
        numComments: Number(h.num_comments ?? 0),
        createdAt: String(h.created_at || '').trim(),
        snippet: String(h.comment_text || h.story_text || '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 320),
      };
    });
    return {
      ok: true,
      query: cleanQuery,
      hits,
    };
  } catch (err) {
    return {
      ok: false,
      hits: [],
      message: `Hacker News 请求异常：${err && err.message ? err.message : String(err)}`,
    };
  }
}

export async function searchWikipedia({
  query,
  lang = 'zh',
  limit = 5,
  timeoutMs = 8000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) {
    return { ok: false, lang, pages: [], message: '请提供 Wikipedia 检索关键词' };
  }
  const safeLang = lang === 'en' ? 'en' : 'zh';
  const max = Math.max(1, Math.min(15, Number(limit) || 5));
  const url = `https://${safeLang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanQuery)}&format=json&srlimit=${max}`;

  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': 'ResearchReaderStudio/0.9 (local-research-workbench)' },
      signal: makeTimeoutSignal(timeoutMs),
    });
    if (!res || !res.ok) {
      return {
        ok: false,
        lang: safeLang,
        pages: [],
        message: `Wikipedia 请求失败（HTTP ${res ? res.status : 'ERR'}）`,
      };
    }
    const json = await res.json();
    const list = Array.isArray(json?.query?.search) ? json.query.search : [];
    const pages = list.slice(0, max).map((p) => {
      const title = String(p.title || '').trim();
      return {
        pageId: Number(p.pageid ?? 0),
        title,
        url: title ? `https://${safeLang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}` : '',
        snippet: String(p.snippet || '')
          .replace(/<[^>]+>/g, '')
          .replace(/\s+/g, ' ')
          .trim(),
      };
    });
    return {
      ok: true,
      lang: safeLang,
      query: cleanQuery,
      pages,
    };
  } catch (err) {
    return {
      ok: false,
      lang: safeLang,
      pages: [],
      message: `Wikipedia 请求异常：${err && err.message ? err.message : String(err)}`,
    };
  }
}
