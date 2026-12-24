import { DOMPurify, MarkdownIt, hljs } from '../vendor/md-core.mjs';
import { renderToString as katexRender } from '../vendor/katex-bundle.mjs';
import { parseMarkdownBlocks, type MarkdownBlock } from '../workbench/canvas.ts';

export type MermaidRenderFn = (
  code: string,
  theme: 'dark' | 'light'
) => Promise<{ ok: boolean; svg?: string; message?: string }>;

export type AssetReadFn = (
  target: string
) => Promise<{ ok: boolean; dataUrl?: string; message?: string }>;

export interface RichRenderOptions {
  theme?: 'dark' | 'light';
  isMobile?: boolean;
  /** Map of normalized target keys (lowercase relPath / basename without .md) -> Vault relPath */
  vaultIndex?: Map<string, string>;
  renderMermaidFn?: MermaidRenderFn;
  readAssetFn?: AssetReadFn;
  onOpenWikilink?: (target: string, relPath?: string) => void;
  onToggleTask?: (lineIndex: number, checked: boolean) => void;
  onImageClick?: (dataUrl: string, alt: string) => void;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|avif)$/i;

const CALLOUT_META: Record<string, { label: string; icon: string; tone: string }> = {
  note: { label: '注记', icon: '✎', tone: 'info' },
  abstract: { label: '摘要', icon: '◈', tone: 'summary' },
  summary: { label: '核心总结', icon: '◈', tone: 'summary' },
  tldr: { label: 'TL;DR', icon: '◈', tone: 'summary' },
  info: { label: '信息', icon: 'ℹ', tone: 'info' },
  todo: { label: '待办', icon: '☑', tone: 'info' },
  tip: { label: '提示', icon: '✦', tone: 'ok' },
  hint: { label: '提示', icon: '✦', tone: 'ok' },
  important: { label: '重点', icon: '★', tone: 'accent' },
  success: { label: '完成', icon: '✓', tone: 'ok' },
  check: { label: '核验', icon: '✓', tone: 'ok' },
  done: { label: '已完成', icon: '✓', tone: 'ok' },
  question: { label: '问题', icon: '?', tone: 'warn' },
  help: { label: '疑问', icon: '?', tone: 'warn' },
  faq: { label: 'FAQ', icon: '?', tone: 'warn' },
  warning: { label: '警告', icon: '▲', tone: 'warn' },
  caution: { label: '谨慎', icon: '▲', tone: 'warn' },
  attention: { label: '注意', icon: '▲', tone: 'warn' },
  failure: { label: '失败', icon: '✕', tone: 'err' },
  fail: { label: '未通过', icon: '✕', tone: 'err' },
  missing: { label: '缺失', icon: '✕', tone: 'err' },
  danger: { label: '风险', icon: '!', tone: 'err' },
  error: { label: '错误', icon: '!', tone: 'err' },
  bug: { label: '缺陷', icon: '⚠', tone: 'err' },
  example: { label: '示例', icon: '▤', tone: 'accent' },
  quote: { label: '引用', icon: '❝', tone: 'muted' },
  cite: { label: '引述', icon: '❝', tone: 'muted' },
};

const mdEngine = new MarkdownIt({
  html: true,
  linkify: true,
  breaks: false,
  typographer: false,
  highlight(str: string, lang: string): string {
    const cleanLang = (lang || '').trim().split(/\s+/)[0].toLowerCase();
    if (cleanLang && hljs.getLanguage(cleanLang)) {
      try {
        return hljs.highlight(str, { language: cleanLang, ignoreIllegals: true }).value;
      } catch {
        // fall through
      }
    }
    return mdEngine.utils.escapeHtml(str);
  },
});

function escapeAttr(val: string): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeText(val: string): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildVaultLinkIndex(
  files: Array<{ relPath: string; fileName?: string; title?: string }>
): Map<string, string> {
  const index = new Map<string, string>();
  for (const f of files) {
    if (!f || !f.relPath) continue;
    const rel = f.relPath.replace(/\\/g, '/');
    const relNoExt = rel.replace(/\.md$/i, '');
    const base = (f.fileName || rel.split('/').pop() || '').replace(/\.md$/i, '');
    index.set(rel.toLowerCase(), rel);
    index.set(relNoExt.toLowerCase(), rel);
    if (base && !index.has(base.toLowerCase())) {
      index.set(base.toLowerCase(), rel);
    }
    if (f.title && !index.has(f.title.trim().toLowerCase())) {
      index.set(f.title.trim().toLowerCase(), rel);
    }
  }
  return index;
}

export function resolveWikilinkTarget(
  rawTarget: string,
  vaultIndex?: Map<string, string>
): string | undefined {
  if (!vaultIndex) return undefined;
  const target = String(rawTarget || '').split('|')[0].split('#')[0].trim();
  if (!target) return undefined;
  const key = target.replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();
  const baseKey = (key.split('/').pop() || key).toLowerCase();
  return vaultIndex.get(key) || vaultIndex.get(baseKey);
}

function sanitizeHtmlSafe(dirty: string): string {
  if (typeof window !== 'undefined' && typeof DOMPurify?.sanitize === 'function') {
    return DOMPurify.sanitize(dirty, {
      ALLOWED_TAGS: [
        'a', 'article', 'aside', 'b', 'blockquote', 'br', 'code', 'col', 'colgroup', 'dd',
        'del', 'details', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'footer',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'input', 'li',
        'mark', 'ol', 'p', 'pre', 's', 'section', 'span', 'strong', 'sub', 'summary', 'sup',
        'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul', 'button',
        'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
        'text', 'tspan', 'defs', 'marker', 'linearGradient', 'radialGradient', 'stop',
        'clipPath', 'title', 'desc',
      ],
      ALLOWED_ATTR: [
        'href', 'title', 'alt', 'src', 'class', 'id', 'style', 'open', 'type', 'checked',
        'colspan', 'rowspan', 'align', 'valign', 'scope', 'target', 'rel',
        'data-wikilink', 'data-relpath', 'data-asset-src', 'data-asset-alt', 'data-katex',
        'data-mermaid-id', 'data-line-index', 'data-copy-code', 'data-heading', 'width',
        'height', 'viewBox', 'xmlns', 'preserveAspectRatio', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
        'cx', 'cy', 'r', 'rx', 'ry', 'dx', 'dy', 'd', 'points', 'fill', 'fill-opacity',
        'fill-rule', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-dashoffset',
        'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'opacity', 'transform',
        'text-anchor', 'dominant-baseline', 'font-size', 'font-weight', 'font-family',
        'letter-spacing', 'marker-end', 'marker-start', 'markerWidth', 'markerHeight',
        'refX', 'refY', 'orient', 'offset', 'stop-color', 'stop-opacity', 'clip-path',
        'gradientUnits', 'role', 'aria-label',
      ],
      FORBID_TAGS: [
        'script', 'iframe', 'object', 'embed', 'form', 'textarea', 'select', 'foreignObject',
      ],
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur'],
      ALLOW_DATA_ATTR: false,
    });
  }
  // Node test fallback (no DOM window): strip script/iframe/foreignObject/handlers rigorously
  return dirty
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(href|src)\s*=\s*(['"])\s*javascript:[^'"]*\2/gi, '');
}

interface ProtectedSlot {
  key: string;
  html: string;
}

function protectCodeAndExtractObsidianSyntax(
  raw: string,
  options: RichRenderOptions,
  slots: ProtectedSlot[],
  mermaids: Array<{ id: string; code: string }>
): string {
  const pushSlot = (html: string): string => {
    const key = `@@OFMSLOT${slots.length}X@@`;
    slots.push({ key, html });
    return key;
  };

  // Preserve fenced code blocks & inline code verbatim before running Obsidian transforms
  const codeHolders: Array<{ key: string; raw: string }> = [];
  const holdCode = (segment: string): string => {
    const key = `@@OFMCODE${codeHolders.length}X@@`;
    codeHolders.push({ key, raw: segment });
    return key;
  };

  // Extract fenced blocks first
  let work = raw.replace(/(^|\n)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n\2(?=\n|$)/g, (_m, lead, fence, info, body) => {
    const lang = String(info || '').trim().split(/\s+/)[0].toLowerCase();
    if (lang === 'mermaid') {
      const mId = `mmd_${mermaids.length}`;
      mermaids.push({ id: mId, code: String(body || '').trim() });
      const placeholder = `<div class="ofm-mermaid-box" data-mermaid-id="${mId}"><div class="ofm-mermaid-head"><span class="ofm-code-lang">Mermaid</span><button type="button" class="ofm-mermaid-toggle" data-mermaid-id="${mId}">源码</button></div><div class="ofm-mermaid-canvas"><div class="ofm-mermaid-loading">正在渲染流程图…</div></div><pre class="ofm-mermaid-source" hidden><code>${escapeText(body)}</code></pre></div>`;
      return `${lead}${pushSlot(placeholder)}`;
    }
    return `${lead}${holdCode(`${fence}${info}\n${body}\n${fence}`)}`;
  });

  // Protect inline code spans
  work = work.replace(/(`+)([^\n`]+?)\1/g, (m) => holdCode(m));

  // Hide Obsidian comments %% ... %% in reading view (keeping on-disk .md untouched)
  work = work.replace(/%%[\s\S]*?%%/g, '');

  // Block math $$ ... $$ (single or multi-line)
  work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr) => {
    try {
      const rendered = katexRender(String(expr).trim(), {
        displayMode: true,
        throwOnError: false,
        strict: false,
        output: 'html',
      });
      return pushSlot(`<div class="ofm-math-block">${rendered}</div>`);
    } catch {
      return pushSlot(`<pre class="ofm-math-err">${escapeText(expr)}</pre>`);
    }
  });

  // Inline math $...$ (avoid matching currency like "$5 and $10")
  work = work.replace(/(?<![\\$\w])\$([^\n$]+?)\$(?!\d)/g, (full, expr) => {
    const trimmed = String(expr);
    if (!trimmed.trim() || /^\s|\s$/.test(trimmed)) return full;
    try {
      const rendered = katexRender(trimmed.trim(), {
        displayMode: false,
        throwOnError: false,
        strict: false,
        output: 'html',
      });
      return pushSlot(`<span class="ofm-math-inline">${rendered}</span>`);
    } catch {
      return pushSlot(`<code>${escapeText(full)}</code>`);
    }
  });

  // Obsidian embeds: ![[target|width_or_alias]]
  work = work.replace(/!\[\[([^\]]+)\]\]/g, (_m, inner) => {
    const parts = String(inner).split('|');
    const targetRaw = parts[0].trim();
    const opt = (parts[1] || '').trim();
    const targetPath = targetRaw.split('#')[0].trim();
    if (IMAGE_EXT_RE.test(targetPath)) {
      const widthAttr = /^\d+(?:x\d+)?$/.test(opt) ? ` style="max-width:${opt.split('x')[0]}px"` : '';
      const alt = widthAttr ? targetPath : opt || targetPath;
      return pushSlot(
        `<figure class="ofm-figure"><img class="ofm-img" data-asset-src="${escapeAttr(targetPath)}" data-asset-alt="${escapeAttr(alt)}" alt="${escapeAttr(alt)}"${widthAttr} /><figcaption class="ofm-figcaption">${escapeText(alt)}</figcaption></figure>`
      );
    }
    const [noteTarget, heading] = targetRaw.split('#');
    const resolved = resolveWikilinkTarget(noteTarget, options.vaultIndex);
    const label = opt || (heading ? `${noteTarget} › ${heading}` : noteTarget);
    return pushSlot(
      `<div class="ofm-embed-card"><span class="ofm-embed-tag">嵌入笔记</span><a class="ofm-wikilink ${resolved ? 'is-resolved' : 'is-unresolved'}" data-wikilink="${escapeAttr(targetRaw)}" data-relpath="${escapeAttr(resolved || '')}" data-heading="${escapeAttr(heading || '')}" href="#">${escapeText(label)}</a></div>`
    );
  });

  // Obsidian wikilinks: [[target|alias]] or [[target#heading]]
  work = work.replace(/\[\[([^\]]+)\]\]/g, (_m, inner) => {
    const parts = String(inner).split('|');
    const targetRaw = parts[0].trim();
    const alias = (parts[1] || '').trim();
    const [noteTarget, heading] = targetRaw.split('#');
    const resolved = resolveWikilinkTarget(noteTarget, options.vaultIndex);
    const display = alias || (heading ? `${noteTarget} › ${heading}` : noteTarget);
    const cls = resolved ? 'ofm-wikilink is-resolved' : 'ofm-wikilink is-unresolved';
    const title = resolved ? `打开 Vault 笔记：${resolved}` : `未在 Vault 中找到：${noteTarget}`;
    return pushSlot(
      `<a class="${cls}" href="#" title="${escapeAttr(title)}" data-wikilink="${escapeAttr(targetRaw)}" data-relpath="${escapeAttr(resolved || '')}" data-heading="${escapeAttr(heading || '')}">${escapeText(display)}</a>`
    );
  });

  // Footnote refs [^id] (ignore definition lines [^id]: ...)
  work = work.replace(/\[\^([a-zA-Z0-9_-]+)\](?!:)/g, (_m, id) => {
    return pushSlot(`<sup class="ofm-fn-ref">[${escapeText(id)}]</sup>`);
  });

  // Highlight ==text==
  work = work.replace(/==([^=\n]+?)==/g, (_m, inner) => {
    return pushSlot(`<mark class="ofm-mark">${escapeText(inner)}</mark>`);
  });

  // Tags #tag or #parent/child (must follow start/whitespace/punctuation, not hex color or heading)
  work = work.replace(
    /(^|[\s(（\[，。；：、])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu,
    (full, lead, tag) => {
      if (/^[0-9]+$/.test(tag)) return full;
      return `${lead}${pushSlot(`<span class="ofm-tag">#${escapeText(tag)}</span>`)}`;
    }
  );

  // Restore held code spans / fenced blocks
  for (const ch of codeHolders) {
    work = work.replace(ch.key, () => ch.raw);
  }

  return work;
}

function restoreSlots(html: string, slots: ProtectedSlot[]): string {
  let out = html;
  for (let i = slots.length - 1; i >= 0; i -= 1) {
    out = out.replace(slots[i].key, () => slots[i].html);
  }
  return out;
}

function decorateRenderedHtml(
  html: string,
  options: RichRenderOptions
): string {
  // Rewrite non-http markdown images into lazy Vault asset placeholders (skip tags already carrying data-asset-src)
  let out = html.replace(/<img([^>]*?\s)src="([^"]+)"([^>]*)>/gi, (full, pre, src, post) => {
    if (/data-asset-src\s*=/i.test(full) || /^(https?:|data:)/i.test(src)) return full;
    const altMatch = /alt="([^"]*)"/i.exec(full);
    const alt = altMatch ? altMatch[1] : '';
    return `<img${pre}data-asset-src="${escapeAttr(src)}" data-asset-alt="${escapeAttr(alt)}"${post}>`;
  });

  // Enhance fenced code blocks with header & copy button
  out = out.replace(
    /<pre><code(?:\s+class="language-([^"]+)")?>([\s\S]*?)<\/code><\/pre>/gi,
    (_m, langRaw, codeHtml) => {
      const lang = (langRaw || 'text').toLowerCase();
      return `<div class="ofm-code-box"><div class="ofm-code-head"><span class="ofm-code-lang">${escapeText(lang)}</span><button type="button" class="ofm-copy-btn" data-copy-code="1">复制</button></div><pre class="md-pre"><code class="hljs language-${escapeAttr(lang)}">${codeHtml}</code></pre></div>`;
    }
  );

  // Wrap tables (GFM or sanitized HTML <table>) for horizontal scroll + sticky first column
  out = out.replace(/<table([\s\S]*?)<\/table>/gi, (match) => {
    const thCount = (match.match(/<th\b/gi) || []).length;
    const tableClass = match.replace(/^<table\b/i, '<table class="md-table"');
    if (options.isMobile && thCount >= 4) {
      return `<div class="ofm-table-holder"><div class="table-hint">首列已固定 · 向右滑看全部列 →</div><div class="md-table-wrap">${tableClass}</div></div>`;
    }
    return `<div class="md-table-wrap">${tableClass}</div>`;
  });

  return out;
}

function renderTaskListBlockHtml(
  raw: string,
  baseStartLine: number,
  options: RichRenderOptions,
  slots: ProtectedSlot[],
  mermaids: Array<{ id: string; code: string }>
): string {
  const lines = raw.split('\n');
  const ordered = /^\s*\d+\.\s+/.test(lines[0] || '');
  const tag = ordered ? 'ol' : 'ul';
  const items: string[] = [];
  let hasTask = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const taskMatch = /^\s*([-*+]|\d+\.)\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (taskMatch) {
      hasTask = true;
      const checked = taskMatch[2].toLowerCase() === 'x';
      const innerRaw = protectCodeAndExtractObsidianSyntax(taskMatch[3], options, slots, mermaids);
      const innerHtml = mdEngine.renderInline(innerRaw);
      const absLine = baseStartLine + i;
      const cbKey = `@@OFMSLOT${slots.length}X@@`;
      slots.push({
        key: cbKey,
        html: `<input type="checkbox" class="ofm-task-cb" data-line-index="${absLine}"${checked ? ' checked' : ''} />`,
      });
      items.push(
        `<li class="ofm-task-item ${checked ? 'is-checked' : ''}">${cbKey}<span>${innerHtml}</span></li>`
      );
    } else {
      const text = line.replace(/^\s*([-*+]|\d+\.)\s+/, '');
      const innerRaw = protectCodeAndExtractObsidianSyntax(text, options, slots, mermaids);
      const innerHtml = mdEngine.renderInline(innerRaw);
      items.push(`<li>${innerHtml}</li>`);
    }
  }
  if (!hasTask) return '';
  return `<${tag} class="md-list ofm-task-list">${items.join('')}</${tag}>`;
}

function renderCalloutBlockHtml(
  raw: string,
  options: RichRenderOptions,
  slots: ProtectedSlot[],
  mermaids: Array<{ id: string; code: string }>
): string | null {
  const lines = raw.split('\n');
  const headMatch = /^>\s*\[!([a-zA-Z0-9_-]+)\]([+-])?\s*(.*)$/.exec(lines[0] || '');
  if (!headMatch) return null;
  const rawType = headMatch[1].toLowerCase();
  const foldFlag = headMatch[2] || '';
  const meta = CALLOUT_META[rawType] || { label: rawType, icon: '◈', tone: 'info' };
  const customTitle = headMatch[3].trim();
  const titleText = customTitle || meta.label;
  const bodyLines = lines.slice(1).map((l) => l.replace(/^>\s?/, ''));
  const bodyPre = protectCodeAndExtractObsidianSyntax(bodyLines.join('\n'), options, slots, mermaids);
  const bodyRendered = mdEngine.render(bodyPre);
  const isOpen = foldFlag !== '-';
  const foldableClass = foldFlag ? 'is-foldable' : '';
  return `<details class="ofm-callout ofm-callout-${meta.tone} ${foldableClass}"${isOpen ? ' open' : ''}><summary class="ofm-callout-title"><span class="ofm-callout-icon">${meta.icon}</span><span class="ofm-callout-label">${escapeText(titleText)}</span></summary><div class="ofm-callout-body">${bodyRendered}</div></details>`;
}

export function renderRichMarkdownHtml(
  raw: string,
  options: RichRenderOptions & { baseStartLine?: number } = {}
): { html: string; mermaids: Array<{ id: string; code: string }> } {
  const slots: ProtectedSlot[] = [];
  const mermaids: Array<{ id: string; code: string }> = [];
  const baseLine = options.baseStartLine || 0;

  let html = '';
  const calloutHtml = renderCalloutBlockHtml(raw, options, slots, mermaids);
  if (calloutHtml) {
    html = calloutHtml;
  } else if (/^\s*([-*+]|\d+\.)\s+\[[ xX]\]\s+/.test(raw) || /\n\s*([-*+]|\d+\.)\s+\[[ xX]\]\s+/.test(raw)) {
    html = renderTaskListBlockHtml(raw, baseLine, options, slots, mermaids);
  }

  if (!html) {
    // Footnote definition line rendering
    const fnDefMatch = /^\[\^([a-zA-Z0-9_-]+)\]:\s*(.+)$/.exec(raw.trim());
    const trimmedRaw = raw.trim();
    const visualTagMatch = /^<(div|figure|svg|section|details|table)(?=\s|>|\/)/i.exec(trimmedRaw);
    const isWholeHtmlVisualBlock = Boolean(
      visualTagMatch &&
        (new RegExp(`</${visualTagMatch[1]}\\s*>$`, 'i').test(trimmedRaw) ||
          (visualTagMatch[1].toLowerCase() === 'svg' && /\/\s*>$/.test(trimmedRaw)))
    );

    if (isWholeHtmlVisualBlock) {
      html = trimmedRaw;
    } else if (fnDefMatch) {
      const pre = protectCodeAndExtractObsidianSyntax(fnDefMatch[2], options, slots, mermaids);
      html = `<div class="ofm-fn-def"><span class="ofm-fn-num">[${escapeText(fnDefMatch[1])}]</span> ${mdEngine.renderInline(pre)}</div>`;
    } else {
      const pre = protectCodeAndExtractObsidianSyntax(raw, options, slots, mermaids);
      html = mdEngine.render(pre);
    }
  }

  // First sanitize user markdown HTML (slots still contain inert placeholder tokens)
  const sanitized = sanitizeHtmlSafe(html);
  // Restore pre-escaped KaTeX / Mermaid / Wikilink / Mark / Tag / Image slots
  const restored = restoreSlots(sanitized, slots);
  const decorated = decorateRenderedHtml(restored, options);
  return { html: decorated, mermaids };
}

function wireInteractiveElements(
  root: HTMLElement,
  mermaids: Array<{ id: string; code: string }>,
  options: RichRenderOptions
): void {
  // Wikilinks
  if (options.onOpenWikilink) {
    root.querySelectorAll<HTMLAnchorElement>('a.ofm-wikilink').forEach((a) => {
      a.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const target = a.dataset.wikilink || a.textContent || '';
        const rel = a.dataset.relpath || undefined;
        options.onOpenWikilink?.(target, rel);
      });
    });
  }

  // Task checkboxes
  if (options.onToggleTask) {
    root.querySelectorAll<HTMLInputElement>('input.ofm-task-cb').forEach((cb) => {
      cb.addEventListener('click', (ev) => ev.stopPropagation());
      cb.addEventListener('change', () => {
        const lineIdx = Number(cb.dataset.lineIndex);
        if (Number.isFinite(lineIdx)) {
          options.onToggleTask?.(lineIdx, cb.checked);
        }
      });
    });
  }

  // Copy code buttons
  root.querySelectorAll<HTMLButtonElement>('button.ofm-copy-btn').forEach((btn) => {
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const box = btn.closest('.ofm-code-box');
      const codeEl = box?.querySelector('code');
      const txt = codeEl?.textContent || '';
      try {
        await navigator.clipboard.writeText(txt);
        const orig = btn.textContent;
        btn.textContent = '已复制';
        setTimeout(() => { btn.textContent = orig; }, 1200);
      } catch {
        btn.textContent = '复制失败';
      }
    });
  });

  // Table swipe dynamic hint on mobile
  if (options.isMobile) {
    root.querySelectorAll<HTMLElement>('.ofm-table-holder').forEach((holder) => {
      const hint = holder.querySelector<HTMLElement>('.table-hint');
      const wrap = holder.querySelector<HTMLElement>('.md-table-wrap');
      if (!hint || !wrap) return;
      wrap.addEventListener(
        'scroll',
        () => {
          const maxScroll = Math.max(0, wrap.scrollWidth - wrap.clientWidth);
          if (wrap.scrollLeft <= 4) hint.textContent = '首列已固定 · 向右滑看全部列 →';
          else if (maxScroll > 0 && wrap.scrollLeft >= maxScroll - 4) hint.textContent = '← 已到最右列，向左滑返回';
          else hint.textContent = '← 左右滑查看全部列 →';
        },
        { passive: true }
      );
    });
  }

  // Local image hydration + click-to-lightbox
  if (options.readAssetFn) {
    root.querySelectorAll<HTMLImageElement>('img[data-asset-src]').forEach((img) => {
      const src = img.dataset.assetSrc || '';
      if (!src) return;
      void options.readAssetFn?.(src).then((res) => {
        if (res && res.ok && res.dataUrl) {
          img.src = res.dataUrl;
          img.classList.add('is-loaded');
          if (options.onImageClick) {
            img.addEventListener('click', (ev) => {
              ev.stopPropagation();
              options.onImageClick?.(res.dataUrl!, img.dataset.assetAlt || img.alt || '');
            });
          }
        } else {
          const fig = img.closest('.ofm-figure');
          const msg = res?.message || `无法加载图片：${src}`;
          if (fig) {
            fig.classList.add('is-missing');
            const cap = fig.querySelector('.ofm-figcaption');
            if (cap) cap.textContent = msg;
          } else {
            img.alt = msg;
          }
        }
      });
    });
  }

  // Mermaid toggle + async worker-side SVG hydration
  root.querySelectorAll<HTMLElement>('.ofm-mermaid-box').forEach((box) => {
    const mId = box.dataset.mermaidId || '';
    const entry = mermaids.find((x) => x.id === mId);
    const canvasEl = box.querySelector<HTMLElement>('.ofm-mermaid-canvas');
    const srcEl = box.querySelector<HTMLElement>('.ofm-mermaid-source');
    const toggleBtn = box.querySelector<HTMLButtonElement>('.ofm-mermaid-toggle');
    if (toggleBtn && canvasEl && srcEl) {
      toggleBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const showingSource = !srcEl.hidden;
        srcEl.hidden = showingSource;
        canvasEl.hidden = !showingSource;
        toggleBtn.textContent = showingSource ? '源码' : '图示';
      });
    }
    if (!entry || !canvasEl) return;
    if (!options.renderMermaidFn) {
      canvasEl.hidden = true;
      if (srcEl) srcEl.hidden = false;
      if (toggleBtn) toggleBtn.hidden = true;
      return;
    }
    void options.renderMermaidFn(entry.code, options.theme === 'light' ? 'light' : 'dark').then((res) => {
      if (!box.isConnected) return;
      if (res && res.ok && res.svg && res.svg.trim().startsWith('<svg')) {
        canvasEl.innerHTML = res.svg;
      } else {
        canvasEl.innerHTML = `<div class="ofm-mermaid-err">图表渲染失败：${escapeText(res?.message || '未知错误')}（点击「源码」查看原始代码）</div>`;
        if (srcEl) srcEl.hidden = false;
        if (toggleBtn) toggleBtn.textContent = '隐藏源码';
      }
    });
  });
}

export function renderRichBlock(block: MarkdownBlock, options: RichRenderOptions = {}): HTMLElement {
  const raw = block.raw;
  if (block.kind === 'hr') {
    const hr = document.createElement('hr');
    hr.className = 'md-hr';
    return hr;
  }

  if (block.kind === 'notes') {
    const box = document.createElement('div');
    box.className = 'md-notes';
    const tag = document.createElement('div');
    tag.className = 'md-notes-tag';
    tag.textContent = '个人批注保护区（AI 修订默认只读）';
    box.appendChild(tag);
    const cleaned = raw
      .replace(/<!--\s*USER_NOTES_START\s*-->/g, '')
      .replace(/<!--\s*USER_NOTES_END\s*-->/g, '')
      .replace(/^\s*##\s*个人批注与追问\s*/m, '')
      .trim();
    const isEmpty = !cleaned || /^-\s*$/.test(cleaned);
    if (isEmpty) {
      const hint = document.createElement('div');
      hint.className = 'muted';
      hint.style.fontStyle = 'italic';
      hint.style.opacity = '0.82';
      hint.textContent = '暂无批注 — 划选上方段落点「记批注」，或双击此处手写笔记';
      box.appendChild(hint);
    } else {
      const inner = document.createElement('div');
      const { html, mermaids } = renderRichMarkdownHtml(cleaned, {
        ...options,
        baseStartLine: block.startLine,
      });
      inner.innerHTML = html;
      wireInteractiveElements(inner, mermaids, options);
      box.appendChild(inner);
    }
    return box;
  }

  const wrap = document.createElement('div');
  wrap.className = 'ofm-rich-block';
  const { html, mermaids } = renderRichMarkdownHtml(raw, {
    ...options,
    baseStartLine: block.startLine,
  });
  wrap.innerHTML = html;
  wireInteractiveElements(wrap, mermaids, options);
  return wrap;
}

export function renderRichDocument(
  container: HTMLElement,
  body: string,
  options: RichRenderOptions = {}
): void {
  container.innerHTML = '';
  const blocks = parseMarkdownBlocks(body);
  for (const blk of blocks) {
    const node = renderRichBlock(blk, options);
    container.appendChild(node);
  }
}

export function createBlockFormatToolbar(
  textarea: HTMLTextAreaElement,
  onMutate?: () => void
): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'blk-fmt-bar';
  const wrapSelection = (before: string, after: string, fallbackText = '文字') => {
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? start;
    const val = textarea.value;
    const selected = val.slice(start, end) || fallbackText;
    textarea.value = `${val.slice(0, start)}${before}${selected}${after}${val.slice(end)}`;
    textarea.focus();
    const cursorStart = start + before.length;
    textarea.setSelectionRange(cursorStart, cursorStart + selected.length);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    onMutate?.();
  };
  const prefixLine = (prefix: string) => {
    const start = textarea.selectionStart ?? 0;
    const val = textarea.value;
    const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    textarea.value = `${val.slice(0, lineStart)}${prefix}${val.slice(lineStart)}`;
    textarea.focus();
    textarea.setSelectionRange(start + prefix.length, start + prefix.length);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    onMutate?.();
  };
  const actions: Array<{ label: string; title: string; run: () => void }> = [
    { label: 'B', title: '加粗 **…**', run: () => wrapSelection('**', '**', '加粗文本') },
    { label: 'I', title: '斜体 *…*', run: () => wrapSelection('*', '*', '斜体文本') },
    { label: '高亮', title: '荧光高亮 ==…==', run: () => wrapSelection('==', '==', '重点') },
    { label: '代码', title: '行内代码', run: () => wrapSelection('`', '`', 'code') },
    { label: '双链', title: 'Obsidian 双链 [[…]]', run: () => wrapSelection('[[', ']]', '笔记标题') },
    { label: '引用', title: '引用块 > ', run: () => prefixLine('> ') },
    { label: 'Callout', title: '提示框 > [!summary]', run: () => prefixLine('> [!summary] 标题\n> ') },
    { label: '任务', title: '任务项 - [ ] ', run: () => prefixLine('- [ ] ') },
  ];
  for (const act of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'blk-fmt-btn';
    btn.textContent = act.label;
    btn.title = act.title;
    btn.addEventListener('mousedown', (ev) => ev.preventDefault()); // keep textarea selection
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      act.run();
    });
    bar.appendChild(btn);
  }
  return bar;
}

export async function copyMarkdownAsRichText(
  rawBody: string,
  renderedContainer?: HTMLElement | null
): Promise<{ ok: boolean; mode: 'rich' | 'plain' | 'failed' }> {
  const html = renderedContainer
    ? renderedContainer.innerHTML
    : renderRichMarkdownHtml(rawBody).html;
  try {
    if (
      typeof ClipboardItem !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function'
    ) {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([rawBody], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      return { ok: true, mode: 'rich' };
    }
  } catch {
    // fallback to plain text
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(rawBody);
      return { ok: true, mode: 'plain' };
    }
  } catch {
    // fallback to execCommand
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = rawBody;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return { ok, mode: ok ? 'plain' : 'failed' };
  } catch {
    return { ok: false, mode: 'failed' };
  }
}
