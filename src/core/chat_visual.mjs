import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertWithinRoot, expandHomePath, listVaultDirs } from './config.mjs';
import { splitFrontmatter } from './frontmatter.mjs';
import { atomicWriteFile } from './ingest.mjs';
import { getArticleById, getLibraryStats, readVaultFile, scanLibrary } from './library.mjs';
import { renderMermaidDiagram } from './mermaid.mjs';
import { listSourcesWithStatus } from './sources.mjs';
import { getTemplate, listTemplates } from './templates.mjs';

const USER_NOTES_START_RE = /<!--\s*USER_NOTES_START\s*-->/;
const USER_NOTES_END_RE = /<!--\s*USER_NOTES_END\s*-->/;
const USER_NOTES_HEADING_RE = /^##\s+个人批注与追问\s*$/;
const MAX_VISUAL_BYTES = 480_000;
const MAX_MERMAID_BLOCKS = 6;
const MAX_MERMAID_SVG_BYTES = 160_000;

let katexRenderPromise = null;

async function loadKatexRender() {
  if (!katexRenderPromise) {
    katexRenderPromise = import('../vendor/katex-bundle.mjs')
      .then((mod) => (typeof mod?.renderToString === 'function' ? mod.renderToString : null))
      .catch(() => null);
  }
  return katexRenderPromise;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHref(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  if (url.startsWith('#')) return url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return url;
    }
  } catch {
    return '';
  }
  return '';
}

function sectionAnchorId(code) {
  return `sec-${String(code || '').replace(/^§/, '').replace(/\./g, '-')}`;
}

export function listNumberedSections(body) {
  const source = typeof body === 'string' ? body : '';
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let inFence = false;
  let fenceChar = '';
  let inProtectedMarkers = false;
  let h2Count = 0;
  let h3Count = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      continue;
    }
    if (inFence) continue;

    if (USER_NOTES_START_RE.test(line)) {
      inProtectedMarkers = true;
      continue;
    }
    if (USER_NOTES_END_RE.test(line)) {
      inProtectedMarkers = false;
      continue;
    }
    if (inProtectedMarkers) continue;
    if (USER_NOTES_HEADING_RE.test(line)) {
      break;
    }

    const hMatch = /^(#{2,3})\s+(.+?)\s*$/.exec(line);
    if (!hMatch) continue;
    const level = hMatch[1].length;
    const text = hMatch[2].trim();
    if (level === 2) {
      h2Count += 1;
      h3Count = 0;
      sections.push({
        code: `§${h2Count}`,
        level: 2,
        text,
        headingLine: line.trimEnd(),
        startLine: i + 1,
      });
    } else if (level === 3) {
      h3Count += 1;
      sections.push({
        code: `§${h2Count}.${h3Count}`,
        level: 3,
        text,
        headingLine: line.trimEnd(),
        startLine: i + 1,
      });
    }
  }

  return sections;
}

export function resolveSectionHeadingByCode(body, query) {
  const clean = String(query || '').trim();
  const match = /^(?:§|S)\s*(\d+(?:\.\d+)?)$/i.exec(clean);
  if (!match) return null;
  const targetCode = `§${match[1]}`;
  return listNumberedSections(body).find((s) => s.code === targetCode) || null;
}

function extractMermaidBlocks(markdown) {
  const stripped = String(markdown || '').replace(/\r\n/g, '\n').replace(/%%[\s\S]*?%%/g, '');
  const lines = stripped.split('\n');
  const seen = new Set();
  const blocks = [];
  let i = 0;

  while (i < lines.length && blocks.length < MAX_MERMAID_BLOCKS) {
    const trimmed = lines[i].trim();
    const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (!fenceMatch) {
      i += 1;
      continue;
    }
    const fenceMarker = fenceMatch[1][0];
    const fenceLen = fenceMatch[1].length;
    const lang = fenceMatch[2].trim().split(/\s+/)[0].toLowerCase();
    const codeLines = [];
    i += 1;
    while (i < lines.length) {
      const endTrim = lines[i].trim();
      if (
        endTrim.startsWith(fenceMarker.repeat(fenceLen)) &&
        new RegExp(`^\\${fenceMarker}{${fenceLen},}\\s*$`).test(endTrim)
      ) {
        i += 1;
        break;
      }
      codeLines.push(lines[i]);
      i += 1;
    }
    if (lang === 'mermaid') {
      const code = codeLines.join('\n').trim();
      if (code && !seen.has(code)) {
        seen.add(code);
        blocks.push(code);
      }
    }
  }
  return blocks;
}

function toVerticalMermaidIfWide(code) {
  const src = String(code || "").trim();
  // Convert horizontal LR/RL flowcharts to vertical TD/TB for crisp 390px mobile reading
  return src.replace(/^((?:flowchart|graph)\s+)(?:LR|RL)\b/i, "$1TD");
}

function normalizeMermaidSvgForMobile(svg) {
  if (typeof svg !== "string") return svg;
  // Remove external Google Fonts @import so inline chat cards stay 100% offline with zero network attempts
  let out = svg.replace(/@import\s+url\([^)]*\);?\s*/gi, "");
  const vb = /viewBox="([0-9.\s-]+)"/i.exec(out);
  if (!vb) return out;
  const parts = vb[1].trim().split(/\s+/).map(Number);
  if (parts.length !== 4 || !Number.isFinite(parts[2]) || !Number.isFinite(parts[3])) return out;
  const natW = Math.round(parts[2]);
  const natH = Math.round(parts[3]);
  const isVertical = natH >= natW * 0.7 || natW <= 440;
  // Preserve existing SVG theme custom properties (--bg, --fg, --line, --accent, --muted, --surface, --border)
  return out.replace(/<svg\b([^>]*)>/i, (_m, attrs) => {
    const styleMatch = /\sstyle="([^"]*)"/i.exec(attrs);
    const existing = styleMatch ? styleMatch[1].replace(/;?\s*$/, ";") : "";
    const sizing = isVertical ? `width:100%;max-width:${natW}px;height:auto;` : `width:${natW}px;max-width:none;height:auto;`;
    if (styleMatch) {
      return `<svg${attrs.replace(/\sstyle="[^"]*"/i, ` style="${existing}${sizing}"`)}>`;
    }
    return `<svg${attrs} style="${sizing}">`;
  });
}

function isSafeSvg(svg) {
  return typeof svg === 'string' && svg.trim().startsWith('<svg') && !/<script\b/i.test(svg);
}

function sanitizeInlineVisualHtml(rawHtml) {
  let out = String(rawHtml || '').trim();
  if (!out) return '';
  // Remove active/dangerous container elements and their contents
  out = out.replace(
    /<(script|iframe|object|embed|form|textarea|select|style|link|meta|base|foreignObject)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
    ''
  );
  out = out.replace(
    /<(script|iframe|object|embed|form|textarea|select|style|link|meta|base|foreignObject)\b[^>]*\/?>/gi,
    ''
  );
  // Strip inline event handlers (onclick, onerror, onload, ...)
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  // Neutralize dangerous URL schemes in href / src / xlink:href / style
  out = out.replace(
    /\s+(href|src|xlink:href)\s*=\s*(["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html):[\s\S]*?\2/gi,
    ''
  );
  out = out.replace(/url\(\s*['"]?\s*(?:javascript|vbscript):[^)]*\)/gi, 'none');
  out = out.replace(/expression\s*\([^)]*\)/gi, '');
  // Ensure embedded <svg> scales cleanly on narrow mobile viewports
  out = out.replace(/<svg\b([^>]*)>/gi, (_m, attrs) => {
    if (/max-width\s*:/i.test(attrs)) return `<svg${attrs}>`;
    const styleMatch = /\sstyle="([^"]*)"/i.exec(attrs);
    if (styleMatch) {
      const existing = styleMatch[1].replace(/;?\s*$/, ';');
      return `<svg${attrs.replace(/\sstyle="[^"]*"/i, ` style="${existing}max-width:100%;height:auto;display:block;"`)}>`;
    }
    return `<svg${attrs} style="max-width:100%;height:auto;display:block;">`;
  });
  return out;
}

async function preRenderMermaidBlocks(markdown) {
  const blocks = extractMermaidBlocks(markdown);
  if (blocks.length === 0) return {};
  const map = {};
  let totalBytes = 0;
  for (const code of blocks) {
    try {
      const renderCode = toVerticalMermaidIfWide(code);
      const [lightRes, darkRes] = await Promise.all([
        renderMermaidDiagram(renderCode, { theme: 'light' }),
        renderMermaidDiagram(renderCode, { theme: 'dark' }),
      ]);
      const lightSvg = lightRes?.ok && isSafeSvg(lightRes.svg) ? normalizeMermaidSvgForMobile(lightRes.svg) : '';
      const darkSvg = darkRes?.ok && isSafeSvg(darkRes.svg) ? normalizeMermaidSvgForMobile(darkRes.svg) : '';
      if (!lightSvg && !darkSvg) continue;
      const pairBytes = Buffer.byteLength(lightSvg, 'utf8') + Buffer.byteLength(darkSvg, 'utf8');
      if (totalBytes + pairBytes > MAX_MERMAID_SVG_BYTES) continue;
      totalBytes += pairBytes;
      map[code] = { light: lightSvg, dark: darkSvg };
    } catch {
      // Fallback to code block for this diagram
    }
  }
  return map;
}

function tryRenderKatexMathMl(expr, displayMode, katexRender) {
  if (typeof katexRender !== 'function') return '';
  try {
    const rendered = katexRender(expr, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      output: 'mathml',
    });
    if (
      typeof rendered === 'string' &&
      rendered.includes('<math') &&
      !/<script\b/i.test(rendered)
    ) {
      return rendered;
    }
  } catch {
    return '';
  }
  return '';
}

function renderInline(rawText, { katexRender = null } = {}) {
  const tokens = [];
  const stash = (html) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000T${idx}\u0000`;
  };

  let s = String(rawText ?? '');
  s = s.replace(/%%[\s\S]*?%%/g, '');

  // Inline code first so contents are never further parsed
  s = s.replace(/`([^`\n]+)`/g, (_m, code) => stash(`<code>${escapeHtml(code)}</code>`));

  // Inline math $...$ (avoid matching currency like $5 and $10)
  s = s.replace(/(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$/g, (_m, expr) => {
    const mathml = tryRenderKatexMathMl(expr, false, katexRender);
    if (mathml) {
      return stash(`<span class="math-rendered">${mathml}</span>`);
    }
    return stash(`<span class="math-inline">${escapeHtml(expr)}</span>`);
  });

  // Image markdown ![alt](src) -> clean filename chip (no external requests / base64)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt, src) => {
    let rawName = path.basename(String(src).split('?')[0]) || String(alt || 'image');
    try {
      rawName = decodeURIComponent(rawName);
    } catch {
      // keep rawName if malformed percent-encoding
    }
    const label = alt ? `${alt} · ${rawName}` : rawName;
    return stash(`<span class="img-chip">🖼 ${escapeHtml(label)}</span>`);
  });

  // Obsidian image embed ![[file.png|320]]
  s = s.replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (_m, target) => {
    const name = path.basename(String(target).trim()) || String(target).trim();
    return stash(`<span class="img-chip">🖼 ${escapeHtml(name)}</span>`);
  });

  // Markdown links [text](url) — supports escaped brackets in label & single-level balanced parens in URL
  s = s.replace(/\[((?:\\.|[^\]])+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_m, rawLabel, rawUrl) => {
    const label = rawLabel.replace(/\\([\\[\]])/g, '$1');
    const safeUrl = sanitizeHref(rawUrl);
    if (!safeUrl) return escapeHtml(label);
    return stash(
      `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`
    );
  });

  // Wikilinks [[note|alias]]
  s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target, alias) => {
    const text = (alias || target).trim();
    return stash(`<span class="wikilink">${escapeHtml(text)}</span>`);
  });

  // Escape remaining raw text
  s = escapeHtml(s);

  // Highlight ==text==
  s = s.replace(/==([^=\n]+)==/g, '<mark class="hl">$1</mark>');

  // Bold & italic
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');

  // Strikethrough
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');

  // Amber pill for 待核实
  s = s.replace(/待核实/g, '<span class="pending-tag">待核实</span>');

  // Hashtag pills (#AI/论文) — avoid matching &#39; or anchor text
  s = s.replace(/(^|[\s（(])#([\p{L}\p{N}_/-]+)/gu, (_m, lead, tag) => {
    if (/^\d+$/.test(tag)) return `${lead}#${tag}`;
    return `${lead}<span class="hash-tag">#${tag}</span>`;
  });

  return s.replace(/\u0000T(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] ?? '');
}

function splitTableCells(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparator(line) {
  if (!line || !line.includes('|')) return false;
  const cells = splitTableCells(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseAlignments(sepLine) {
  return splitTableCells(sepLine).map((c) => {
    if (c.startsWith(':') && c.endsWith(':')) return 'center';
    if (c.endsWith(':')) return 'right';
    return 'left';
  });
}

function calloutClass(type) {
  const t = String(type || '').toLowerCase();
  if (['warning', 'caution', 'danger', 'bug', 'failure'].includes(t)) return 'callout-warn';
  if (['tip', 'success', 'check', 'done'].includes(t)) return 'callout-ok';
  if (['summary', 'abstract', 'tldr'].includes(t)) return 'callout-accent';
  return 'callout-info';
}

function extractUserNotesSection(body) {
  const norm = String(body || '').replace(/\r\n/g, '\n');
  const lines = norm.split('\n');
  let splitIdx = -1;
  let inFence = false;
  let fenceChar = '';

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      continue;
    }
    if (inFence) continue;
    if (USER_NOTES_HEADING_RE.test(line) || USER_NOTES_START_RE.test(line)) {
      splitIdx = i;
      break;
    }
  }

  if (splitIdx === -1) return { mainBody: norm, notesBody: '' };
  return {
    mainBody: lines.slice(0, splitIdx).join('\n').trimEnd(),
    notesBody: lines.slice(splitIdx).join('\n'),
  };
}

function renderMarkdownBlocks(
  markdown,
  { title = '', sectionByLine = new Map(), kind = 'article', katexRender = null, mermaidSvgs = null } = {}
) {
  const stripped = String(markdown || '').replace(/\r\n/g, '\n').replace(/%%[\s\S]*?%%/g, '');
  const lines = stripped.split('\n');
  const out = [];
  let i = 0;
  let skippedTopH1 = false;
  const normTitle = String(title || '').trim();
  const inlineOpts = { katexRender };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code blocks & pre-rendered Mermaid SVGs
    const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fenceMatch) {
      const fenceMarker = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const lang = fenceMatch[2].trim().split(/\s+/)[0] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length) {
        const endTrim = lines[i].trim();
        if (
          endTrim.startsWith(fenceMarker.repeat(fenceLen)) &&
          new RegExp(`^\\${fenceMarker}{${fenceLen},}\\s*$`).test(endTrim)
        ) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      const codeText = codeLines.join('\n');
      const codeTrimmed = codeText.trim();
      const svgPair =
        lang.toLowerCase() === 'mermaid' && mermaidSvgs && typeof mermaidSvgs === 'object'
          ? mermaidSvgs[codeTrimmed]
          : null;
      if (svgPair && (svgPair.light || svgPair.dark)) {
        const lightSvg = svgPair.light || svgPair.dark;
        const darkSvg = svgPair.dark || svgPair.light;
        out.push(
          `<div class="mermaid-box"><div class="code-lang mermaid-head"><span>流程图（Mermaid）</span><span class="mermaid-hint">纵向适配 · 可横滑</span></div><div class="mermaid-canvas"><div class="mermaid-svg mermaid-light">${lightSvg}</div><div class="mermaid-svg mermaid-dark">${darkSvg}</div></div></div>`
        );
      } else {
        const label = lang.toLowerCase() === 'mermaid' ? 'Mermaid 图表' : lang || '代码';
        out.push(
          `<div class="code-box"><div class="code-lang">${escapeHtml(label)}</div><pre><code>${escapeHtml(codeText)}</code></pre></div>`
        );
      }
      continue;
    }

    // Display math $$...$$
    if (trimmed.startsWith('$$')) {
      let expr = '';
      if (trimmed.length > 4 && trimmed.endsWith('$$')) {
        expr = trimmed.slice(2, -2).trim();
        i += 1;
      } else {
        const mathLines = [];
        const firstRest = trimmed.slice(2);
        if (firstRest.trim()) mathLines.push(firstRest);
        i += 1;
        while (i < lines.length) {
          const lt = lines[i].trim();
          if (lt.endsWith('$$')) {
            const lastRest = lt.slice(0, -2);
            if (lastRest.trim()) mathLines.push(lastRest);
            i += 1;
            break;
          }
          mathLines.push(lines[i]);
          i += 1;
        }
        expr = mathLines.join('\n').trim();
      }
      const mathml = tryRenderKatexMathMl(expr, true, katexRender);
      if (mathml) {
        out.push(
          `<div class="math-block math-rendered-block"><div class="code-lang">公式</div><div class="math-display">${mathml}</div></div>`
        );
      } else {
        out.push(
          `<div class="math-block"><div class="code-lang">公式</div><pre>${escapeHtml(expr)}</pre></div>`
        );
      }
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr />');
      i += 1;
      continue;
    }

    // Headings
    const hMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      const text = hMatch[2].trim();
      if (level === 1 && !skippedTopH1 && normTitle && text === normTitle) {
        skippedTopH1 = true;
        i += 1;
        continue;
      }
      const sec = sectionByLine.get(i + 1);
      if (sec && (level === 2 || level === 3)) {
        const idAttr = sectionAnchorId(sec.code);
        const editCmd = kind === 'template' ? `改提示词 ${sec.code}：` : `改 ${sec.code}：`;
        out.push(
          `<h${level} id="${escapeHtml(idAttr)}" class="sec-h"><span class="sec-title-grp"><span class="sec-code">${escapeHtml(sec.code)}</span><span>${renderInline(text, inlineOpts)}</span></span><button type="button" class="sec-edit-btn" data-cmd="${escapeHtml(editCmd)}">改 ${escapeHtml(sec.code)}</button></h${level}>`
        );
      } else {
        out.push(`<h${level}>${renderInline(text, inlineOpts)}</h${level}>`);
      }
      i += 1;
      continue;
    }

    // Blockquote & Obsidian Callouts
    if (/^>\s?/.test(trimmed)) {
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const first = qLines[0] || '';
      const cMatch = /^\[!([a-zA-Z-]+)\]([+-])?\s*(.*)$/.exec(first);
      if (cMatch) {
        const cType = cMatch[1];
        const foldFlag = cMatch[2] || '+';
        const cTitle = cMatch[3].trim() || cType.toUpperCase();
        const innerLines = qLines.slice(1).filter((l) => l.trim().length > 0);
        const bodyHtml = innerLines.map((l) => `<p>${renderInline(l, inlineOpts)}</p>`).join('');
        const openAttr = foldFlag === '-' ? '' : ' open';
        out.push(
          `<details class="callout ${calloutClass(cType)}"${openAttr}><summary>${escapeHtml(cTitle)}</summary><div class="callout-body">${bodyHtml}</div></details>`
        );
      } else {
        const bodyHtml = qLines
          .filter((l) => l.trim().length > 0)
          .map((l) => `<p>${renderInline(l, inlineOpts)}</p>`)
          .join('');
        out.push(`<blockquote>${bodyHtml}</blockquote>`);
      }
      continue;
    }

    // GFM Tables
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableCells(line);
      const aligns = parseAlignments(lines[i + 1]);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableCells(lines[i]));
        i += 1;
      }
      const thHtml = headers
        .map(
          (h, idx) =>
            `<th style="text-align:${aligns[idx] || 'left'}">${renderInline(h, inlineOpts)}</th>`
        )
        .join('');
      const trHtml = rows
        .map((r) => {
          const tds = headers
            .map(
              (_h, idx) =>
                `<td style="text-align:${aligns[idx] || 'left'}">${renderInline(r[idx] ?? '', inlineOpts)}</td>`
            )
            .join('');
          return `<tr>${tds}</tr>`;
        })
        .join('');
      out.push(
        `${headers.length >= 4 ? '<div class="tbl-hint">左右滑动查看完整列 →</div>' : ''}<div class="tbl-wrap"><table><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`
      );
      continue;
    }

    // Safe inline HTML / SVG visual blocks (KPI cards, mechanism SVGs, comparison panels)
    const visualOpenMatch = /^<(div|figure|svg|section|details|table)(?=\s|>|\/)/i.exec(trimmed);
    if (visualOpenMatch) {
      const tagName = visualOpenMatch[1].toLowerCase();
      const openRe = new RegExp(`<${tagName}(?=\\s|>|\\/)[^>]*>`, 'gi');
      const closeRe = new RegExp(`</${tagName}\\s*>`, 'gi');
      const htmlLines = [];
      let depth = 0;
      while (i < lines.length) {
        const curLine = lines[i];
        htmlLines.push(curLine);
        const opens = curLine.match(openRe) || [];
        for (const tag of opens) {
          if (!/\/\s*>$/.test(tag)) depth += 1;
        }
        const closes = curLine.match(closeRe) || [];
        depth -= closes.length;
        i += 1;
        if (depth <= 0) break;
      }
      const cleanVisual = sanitizeInlineVisualHtml(htmlLines.join('\n'));
      if (cleanVisual) {
        out.push(`<div class="inline-visual-block">${cleanVisual}</div>`);
      }
      continue;
    }

    // Lists & task checklists
    if (/^(\s*)(?:[-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const items = [];
      while (i < lines.length && /^(\s*)(?:[-*+]|\d+\.)\s+/.test(lines[i])) {
        const itemRaw = lines[i].replace(/^\s*(?:[-*+]|\d+\.)\s+/, '');
        const taskMatch = /^\[([ xX])\]\s*(.*)$/.exec(itemRaw);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === 'x';
          items.push(
            `<li class="task-item"><span class="task-box${checked ? ' done' : ''}">${checked ? '✓' : ''}</span><span>${renderInline(taskMatch[2], inlineOpts)}</span></li>`
          );
        } else {
          items.push(`<li>${renderInline(itemRaw, inlineOpts)}</li>`);
        }
        i += 1;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }

    // Paragraph (coalesce consecutive non-block lines)
    const pLines = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      const nt = next.trim();
      if (
        !nt ||
        /^(`{3,}|~{3,})/.test(nt) ||
        nt.startsWith('$$') ||
        /^(#{1,6})\s+/.test(next) ||
        /^>\s?/.test(nt) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nt) ||
        /^(\s*)(?:[-*+]|\d+\.)\s+/.test(next) ||
        /^<(?:div|figure|svg|section|details|table)(?=\s|>|\/)/i.test(nt) ||
        (next.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      pLines.push(nt);
      i += 1;
    }
    out.push(`<p>${renderInline(pLines.join('\n'), inlineOpts).replace(/\n/g, '<br />')}</p>`);
  }

  return out.join('\n');
}

function renderUserNotesCard(notesBody, inlineOpts) {
  if (!notesBody) return '';
  const cleaned = notesBody
    .split('\n')
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        l !== '-' &&
        !USER_NOTES_HEADING_RE.test(l) &&
        !USER_NOTES_START_RE.test(l) &&
        !USER_NOTES_END_RE.test(l)
    );
  const content =
    cleaned.length > 0
      ? cleaned.map((l) => `<p>${renderInline(l.replace(/^-\s+/, '• '), inlineOpts)}</p>`).join('')
      : '<p class="notes-empty">暂无个人批注（点下方「批注：…」复制发送即可追加）</p>';
  return `<section class="notes-card"><div class="notes-title">个人批注与追问（只读保护区）</div>${content}</section>`;
}

const SHARED_VISUAL_CSS = `
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--background, #ffffff);
    color: var(--foreground, #171717);
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif);
    font-size: 14.5px;
    line-height: 1.65;
    -webkit-text-size-adjust: 100%;
    overflow-wrap: break-word;
  }
  .cv-wrap {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .cv-head {
    background: var(--card, #f7f7f9);
    color: var(--card-foreground, #171717);
    border: 1px solid var(--border, rgba(128, 128, 128, 0.24));
    border-radius: var(--radius, 10px);
    padding: 16px;
  }
  .cv-mobile-hint {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin-bottom: 8px;
    padding: 5px 9px;
    border-radius: 6px;
    font-size: 11.5px;
    line-height: 1.42;
    background: var(--secondary, #ececf0);
    color: var(--secondary-foreground, #18181b);
    border: 1px solid var(--border, rgba(128, 128, 128, 0.22));
  }
  .cv-mobile-hint-icon {
    flex-shrink: 0;
  }
  .cv-title {
    margin: 0;
    font-size: 18px;
    line-height: 1.38;
    font-weight: 700;
  }
  .cv-sub {
    margin: 6px 0 0;
    font-size: 12.5px;
    color: var(--muted-foreground, #52525b);
  }
  .cv-badges {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 10px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11.5px;
    line-height: 1.4;
    border: 1px solid var(--border, rgba(128, 128, 128, 0.26));
    background: var(--muted, #f0f0f4);
    color: var(--muted-foreground, #52525b);
    white-space: nowrap;
  }
  .badge-primary {
    background: var(--primary, #18181b);
    color: var(--primary-foreground, #ffffff);
    border-color: transparent;
    font-weight: 600;
  }
  .badge-ok {
    color: color-mix(in srgb, #16a34a 75%, var(--foreground, #171717));
    border-color: rgba(22, 163, 74, 0.44);
    background: rgba(22, 163, 74, 0.14);
    font-weight: 600;
  }
  @media (prefers-color-scheme: dark) {
    .badge-ok {
      color: #86efac;
      border-color: rgba(74, 222, 128, 0.45);
      background: rgba(74, 222, 128, 0.16);
    }
  }
  :root[data-cv-theme="dark"] .badge-ok {
    color: #86efac;
    border-color: rgba(74, 222, 128, 0.45);
    background: rgba(74, 222, 128, 0.16);
  }
  :root[data-cv-theme="light"] .badge-ok {
    color: #15803d;
    border-color: rgba(21, 128, 61, 0.4);
    background: rgba(21, 128, 61, 0.12);
  }
  .badge-warn {
    color: color-mix(in srgb, #d97706 72%, var(--foreground, #171717));
    border-color: rgba(217, 119, 6, 0.46);
    background: rgba(217, 119, 6, 0.14);
  }
  .toc, .wb-fold {
    background: var(--card, #f7f7f9);
    border: 1px solid var(--border, rgba(128, 128, 128, 0.22));
    border-radius: var(--radius, 10px);
    padding: 10px 14px;
  }
  .toc summary, .wb-fold summary {
    cursor: pointer;
    font-size: 13px;
    font-weight: 600;
    color: var(--foreground, #171717);
    list-style: none;
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .toc summary::-webkit-details-marker, .wb-fold summary::-webkit-details-marker { display: none; }
  .toc summary::before, .wb-fold summary::before {
    content: "▸";
    display: inline-block;
    width: 12px;
    font-size: 14px;
    font-weight: 700;
    line-height: 1;
    color: var(--foreground, #171717);
    opacity: 0.78;
    flex-shrink: 0;
  }
  .toc[open] > summary::before, .wb-fold[open] > summary::before { content: "▾"; }
  .toc-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--border, rgba(128, 128, 128, 0.2));
  }
  .toc-item {
    display: flex;
    align-items: baseline;
    gap: 8px;
    font-size: 13px;
    color: var(--foreground, #171717);
    text-decoration: none;
  }
  .toc-item.lvl-3 {
    padding-left: 14px;
    font-size: 12.5px;
    color: var(--muted-foreground, #52525b);
  }
  .cv-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .cv-body h1 { font-size: 17px; margin: 10px 0 2px; font-weight: 700; }
  .cv-body h2 {
    font-size: 15.5px;
    margin: 14px 0 4px;
    padding-bottom: 5px;
    border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.24));
    font-weight: 700;
  }
  .cv-body h3 { font-size: 14px; margin: 10px 0 2px; font-weight: 600; }
  .cv-body h4, .cv-body h5, .cv-body h6 { font-size: 13.5px; margin: 8px 0 2px; font-weight: 600; }
  .sec-h {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: nowrap;
  }
  .sec-title-grp {
    display: flex;
    align-items: baseline;
    gap: 7px;
    flex-wrap: nowrap;
    min-width: 0;
    flex: 1 1 auto;
  }
  .sec-title-grp > span:last-child {
    min-width: 0;
    overflow-wrap: break-word;
  }
  .sec-code {
    display: inline-block;
    flex-shrink: 0;
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size: 11px;
    font-weight: 600;
    line-height: 1.35;
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--secondary, #ececf0);
    color: var(--secondary-foreground, #18181b);
    border: 1px solid var(--border, rgba(128, 128, 128, 0.28));
  }
  .sec-edit-btn {
    flex-shrink: 0;
    appearance: none;
    border: 1px solid var(--border, rgba(128, 128, 128, 0.3));
    background: var(--muted, #f0f0f4);
    color: var(--foreground, #171717);
    border-radius: 999px;
    padding: 3px 9px;
    font-size: 11px;
    line-height: 1.4;
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    cursor: pointer;
    margin-top: 2px;
    white-space: nowrap;
  }
  .sec-edit-btn:hover, .cv-cmd:hover {
    background: var(--accent, #e4e4e7);
    color: var(--accent-foreground, #18181b);
  }
  .sec-edit-btn.copied, .cv-cmd.copied {
    background: var(--primary, #18181b);
    color: var(--primary-foreground, #ffffff);
    border-color: transparent;
  }
  .cv-body p { margin: 0; }
  .cv-body ul, .cv-body ol { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 4px; }
  .cv-body li.task-item { list-style: none; margin-left: -20px; display: flex; align-items: flex-start; gap: 7px; }
  .task-box {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 15px;
    height: 15px;
    margin-top: 4px;
    border-radius: 4px;
    border: 1.5px solid var(--muted-foreground, #64748b);
    font-size: 10px;
    font-weight: 700;
    flex-shrink: 0;
  }
  .task-box.done {
    background: #15803d;
    border-color: #15803d;
    color: #ffffff;
  }
  .cv-body hr { border: none; border-top: 1px solid var(--border, rgba(128, 128, 128, 0.24)); margin: 6px 0; }
  .cv-body blockquote {
    margin: 0;
    padding: 10px 14px;
    border-left: 3px solid var(--border, rgba(128, 128, 128, 0.45));
    background: var(--card, #f7f7f9);
    border-radius: 0 var(--radius, 8px) var(--radius, 8px) 0;
    color: var(--muted-foreground, #52525b);
  }
  .cv-body a { color: var(--chart-1, #2563eb); text-decoration: none; border-bottom: 1px solid currentColor; }
  .cv-body code {
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size: 0.88em;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--muted, #f0f0f4);
    border: 1px solid var(--border, rgba(128, 128, 128, 0.2));
  }
  .code-box, .math-block, .mermaid-box {
    background: var(--card, #f7f7f9);
    border: 1px solid var(--border, rgba(128, 128, 128, 0.24));
    border-radius: var(--radius, 8px);
    overflow: hidden;
  }
  .code-lang {
    padding: 4px 12px;
    font-size: 11px;
    font-weight: 600;
    color: var(--muted-foreground, #52525b);
    background: var(--muted, #f0f0f4);
    border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.2));
  }
  .code-box pre, .math-block pre {
    margin: 0;
    padding: 10px 12px;
    overflow-x: auto;
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size: 12.5px;
    line-height: 1.5;
  }
  .math-block pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .math-display {
    padding: 12px 10px;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    font-size: 14px;
    color: var(--foreground, #171717);
  }
  .math-rendered {
    display: inline-block;
    padding: 0 2px;
    color: var(--foreground, #171717);
  }
  .math-rendered math, .math-display math {
    font-size: 1em;
    color: inherit;
  }
  .mermaid-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .mermaid-hint {
    font-size: 10.5px;
    font-weight: 500;
    color: var(--muted-foreground, #52525b);
    white-space: nowrap;
  }
  .mermaid-box {
    min-width: 0;
    width: 100%;
  }
  .mermaid-canvas {
    width: 100%;
    max-width: 100%;
    min-width: 0;
    padding: 12px 10px;
    overflow-x: auto;
    overflow-y: hidden;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: thin;
  }
  .mermaid-svg svg {
    max-width: 100%;
    height: auto;
    display: block;
    margin: 0 auto;
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif);
  }
  .mermaid-svg svg rect {
    stroke-width: 1.4px;
  }
  .mermaid-svg svg polyline.edge-pattern,
  .mermaid-svg svg path.edge-pattern,
  .mermaid-svg svg path[marker-end],
  .mermaid-svg svg polyline[marker-end] {
    stroke-width: 1.8px;
  }
  .mermaid-dark { display: none; }
  @media (prefers-color-scheme: dark) {
    .mermaid-light { display: none; }
    .mermaid-dark { display: block; }
  }
  :root[data-cv-theme="dark"] .mermaid-light { display: none; }
  :root[data-cv-theme="dark"] .mermaid-dark { display: block; }
  :root[data-cv-theme="light"] .mermaid-light { display: block; }
  :root[data-cv-theme="light"] .mermaid-dark { display: none; }
  .code-box pre code { background: transparent; border: none; padding: 0; font-size: inherit; }
  .math-inline {
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size: 0.9em;
    padding: 0 4px;
    border-radius: 4px;
    background: var(--muted, #f0f0f4);
  }
  .hl {
    background: rgba(250, 204, 21, 0.34);
    color: var(--foreground, #171717);
    padding: 0 3px;
    border-radius: 3px;
  }
  .hash-tag, .wikilink, .img-chip {
    display: inline-block;
    font-size: 0.86em;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--secondary, #ececf0);
    color: var(--secondary-foreground, #18181b);
    border: 1px solid var(--border, rgba(128, 128, 128, 0.26));
    line-height: 1.45;
  }
  .pending-tag {
    display: inline-block;
    font-size: 0.84em;
    font-weight: 600;
    padding: 0 6px;
    border-radius: 999px;
    color: color-mix(in srgb, #d97706 68%, var(--foreground, #171717));
    background: rgba(217, 119, 6, 0.16);
    border: 1px solid rgba(217, 119, 6, 0.48);
  }
  .callout {
    border: 1px solid var(--border, rgba(128, 128, 128, 0.24));
    border-left-width: 3.5px;
    border-radius: var(--radius, 8px);
    background: var(--card, #f7f7f9);
    overflow: hidden;
  }
  .callout-accent { border-left-color: var(--chart-1, #2563eb); }
  .callout-ok { border-left-color: #16a34a; }
  .callout-warn { border-left-color: #d97706; }
  .callout-info { border-left-color: var(--muted-foreground, #71717a); }
  .callout summary {
    cursor: pointer;
    padding: 8px 12px;
    font-size: 13px;
    font-weight: 600;
    list-style: none;
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .callout summary::-webkit-details-marker { display: none; }
  .callout summary::before {
    content: "▸";
    display: inline-block;
    width: 12px;
    font-size: 14px;
    font-weight: 700;
    line-height: 1;
    color: var(--foreground, #171717);
    opacity: 0.78;
    flex-shrink: 0;
  }
  .callout[open] > summary::before { content: "▾"; }
  .callout-body {
    padding: 0 12px 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 13.5px;
  }
  .tbl-hint {
    font-size: 11px;
    color: var(--muted-foreground, #52525b);
    margin: 0 0 -6px;
    text-align: right;
  }
  .tbl-wrap {
    width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: thin;
    border: 1px solid var(--border, rgba(128, 128, 128, 0.26));
    border-radius: var(--radius, 8px);
    background: var(--card, #f7f7f9);
    box-shadow: inset -10px 0 10px -10px rgba(0, 0, 0, 0.25);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    min-width: 300px;
  }
  th, td {
    padding: 6px 7px;
    border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.2));
    border-right: 1px solid var(--border, rgba(128, 128, 128, 0.14));
    vertical-align: top;
    line-height: 1.42;
  }
  th:last-child, td:last-child { border-right: none; }
  tr:last-child td { border-bottom: none; }
  th {
    background: var(--muted, #f0f0f4);
    font-weight: 600;
    white-space: normal;
  }
  .notes-card {
    border: 1px dashed var(--border, rgba(128, 128, 128, 0.42));
    border-radius: var(--radius, 10px);
    background: var(--card, #f7f7f9);
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 13.5px;
  }
  .notes-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--muted-foreground, #52525b);
  }
  .notes-card p { margin: 0; }
  .notes-empty { color: var(--muted-foreground, #52525b); font-style: italic; font-size: 12.5px; }
  .trunc-note {
    padding: 10px 12px;
    border-radius: var(--radius, 8px);
    border: 1px solid rgba(217, 119, 6, 0.4);
    background: rgba(217, 119, 6, 0.12);
    color: color-mix(in srgb, #d97706 72%, var(--foreground, #171717));
    font-size: 12.5px;
  }
  .cv-actions {
    background: var(--card, #f7f7f9);
    border: 1px solid var(--border, rgba(128, 128, 128, 0.24));
    border-radius: var(--radius, 10px);
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 9px;
  }
  .cv-actions-title {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--foreground, #171717);
  }
  .cv-cmd-group {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .cv-group-label {
    font-size: 11px;
    color: var(--muted-foreground, #52525b);
  }
  .cv-cmd-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .cv-cmd {
    appearance: none;
    cursor: pointer;
    font-size: 12px;
    line-height: 1.35;
    min-height: 36px;
    padding: 6px 12px;
    border-radius: 999px;
    background: var(--muted, #f0f0f4);
    color: var(--foreground, #171717);
    border: 1px solid var(--border, rgba(128, 128, 128, 0.28));
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif);
    white-space: normal;
    text-align: center;
    max-width: 100%;
    overflow-wrap: anywhere;
  }
  .cv-cmd-primary {
    background: var(--primary, #18181b);
    color: var(--primary-foreground, #ffffff);
    border-color: transparent;
    font-weight: 600;
  }
  .cv-cmd-primary:hover {
    opacity: 0.9;
    background: var(--primary, #18181b);
    color: var(--primary-foreground, #ffffff);
  }
  .cv-copy-bar {
    display: none;
    flex-direction: column;
    gap: 5px;
    padding: 9px 10px;
    border-radius: 8px;
    background: var(--secondary, #ececf0);
    border: 1px solid var(--border, rgba(128, 128, 128, 0.3));
  }
  .cv-copy-bar.show { display: flex; }
  .copy-msg {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--foreground, #171717);
  }
  .copy-input {
    width: 100%;
    padding: 5px 8px;
    font-size: 12.5px;
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    border-radius: 6px;
    border: 1px solid var(--input, rgba(128, 128, 128, 0.36));
    background: var(--background, #ffffff);
    color: var(--foreground, #171717);
  }
  .wb-section {
    background: var(--card, #f7f7f9);
    border: 1px solid var(--border, rgba(128, 128, 128, 0.24));
    border-radius: var(--radius, 10px);
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 9px;
  }
  .wb-sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .wb-sec-title {
    font-size: 13.5px;
    font-weight: 700;
    color: var(--foreground, #171717);
  }
  .wb-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 8px;
  }
  .wb-item {
    border: 1px solid var(--border, rgba(128, 128, 128, 0.22));
    border-radius: 8px;
    padding: 10px;
    background: var(--background, #ffffff);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .wb-item-title {
    font-size: 13px;
    font-weight: 600;
    line-height: 1.45;
    color: var(--foreground, #171717);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .wb-item-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    align-items: center;
    font-size: 11.5px;
    color: var(--muted-foreground, #52525b);
  }
  .wb-empty {
    font-size: 12.5px;
    color: var(--muted-foreground, #52525b);
    padding: 4px 0;
  }
  .wb-depth-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .inline-visual-block {
    margin: 12px 0;
    max-width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }
  .inline-visual-block svg {
    max-width: 100%;
    height: auto;
    display: block;
  }
  @media (max-width: 430px) {
    .cv-head, .cv-actions, .wb-section { padding: 12px; }
    .cv-title { font-size: 16.5px; }
    .cv-badges { gap: 5px; }
    .badge { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
    .sec-h { flex-wrap: wrap; row-gap: 4px; }
    .wb-sec-head { flex-wrap: wrap; row-gap: 6px; }
    .cv-cmd-row { gap: 6px; }
    .cv-cmd { min-height: 38px; padding: 7px 12px; font-size: 12.5px; }
    .wb-item { padding: 9px 10px; }
  }
`;

const SHARED_VISUAL_SCRIPT = `<script id="rr-cv-script">
(function () {
  function syncTheme() {
    try {
      var cs = (getComputedStyle(document.documentElement).colorScheme || '').toLowerCase();
      if (cs.indexOf('dark') !== -1) {
        document.documentElement.setAttribute('data-cv-theme', 'dark');
      } else if (cs.indexOf('light') !== -1) {
        document.documentElement.setAttribute('data-cv-theme', 'light');
      } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        document.documentElement.setAttribute('data-cv-theme', 'dark');
      } else {
        document.documentElement.setAttribute('data-cv-theme', 'light');
      }
    } catch (e) {}
  }
  syncTheme();
  if (typeof MutationObserver === 'function') {
    try {
      new MutationObserver(syncTheme).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['style', 'class', 'data-theme']
      });
    } catch (e) {}
  }
  if (window.matchMedia) {
    try {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', syncTheme);
    } catch (e) {}
  }

  function showCopyBar(cmd, copied) {
    var bar = document.getElementById('cv-copy-bar');
    if (!bar) return;
    var msg = bar.querySelector('.copy-msg');
    var input = bar.querySelector('.copy-input');
    if (msg) {
      msg.textContent = copied
        ? '已复制口令，粘贴到对话框发送：'
        : '长按或选中下方口令，粘贴到对话框发送：';
    }
    if (input) {
      input.value = cmd;
      input.focus();
      input.select();
    }
    bar.classList.add('show');
  }

  function fallbackCopy(cmd) {
    try {
      var ta = document.createElement('textarea');
      ta.value = cmd;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try { ta.setSelectionRange(0, cmd.length); } catch (e) {}
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return Boolean(ok);
    } catch (e) {
      return false;
    }
  }

  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-cmd]') : null;
    if (!btn) return;
    var cmd = btn.getAttribute('data-cmd') || '';
    if (!cmd) return;
    btn.classList.add('copied');
    setTimeout(function () { btn.classList.remove('copied'); }, 900);
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(cmd).then(
        function () { showCopyBar(cmd, true); },
        function () { showCopyBar(cmd, fallbackCopy(cmd)); }
      );
    } else {
      showCopyBar(cmd, fallbackCopy(cmd));
    }
  });
})();
</script>`;

function renderActionFooterHtml({ kind, ingested, defaultDir, storageDir = '' }) {
  const dirLabel = escapeHtml(defaultDir || 'orca_文章解读');
  const ingestedLabel = storageDir ? `✓ 已入库 · ${escapeHtml(storageDir)}` : '✓ 已入库';
  let groupsHtml = '';

  if (kind === 'template') {
    groupsHtml = `
      <div class="cv-cmd-group">
        <div class="cv-group-label">提示词快捷操作</div>
        <div class="cv-cmd-row">
          <button type="button" class="cv-cmd cv-cmd-primary" data-cmd="设为默认">★ 设为默认</button>
          <button type="button" class="cv-cmd" data-cmd="改提示词 §1：">改提示词 §1：…</button>
          <button type="button" class="cv-cmd" data-cmd="提示词">全部提示词</button>
          <button type="button" class="cv-cmd" data-cmd="工作台">工作台</button>
        </div>
      </div>`;
  } else if (kind === 'article' && ingested === false) {
    groupsHtml = `
      <div class="cv-cmd-group">
        <div class="cv-group-label">入库至：${dirLabel}</div>
        <div class="cv-cmd-row">
          <button type="button" class="cv-cmd cv-cmd-primary" data-cmd="已审入库">✓ 已审入库</button>
          <button type="button" class="cv-cmd" data-cmd="入库">📥 入库</button>
          <button type="button" class="cv-cmd" data-cmd="看完入库">看完入库</button>
          <button type="button" class="cv-cmd" data-cmd="已读">已读</button>
          <button type="button" class="cv-cmd" data-cmd="已审">已审</button>
        </div>
      </div>
      <div class="cv-cmd-group">
        <div class="cv-group-label">按节修改、追问与批注</div>
        <div class="cv-cmd-row">
          <button type="button" class="cv-cmd" data-cmd="改 §1：">改 §1：…</button>
          <button type="button" class="cv-cmd" data-cmd="追问 §1（不改原文）：">追问 §1：…</button>
          <button type="button" class="cv-cmd" data-cmd="批注：">批注：…</button>
        </div>
      </div>
      <div class="cv-cmd-group">
        <div class="cv-group-label">手机工作台</div>
        <div class="cv-cmd-row">
          <button type="button" class="cv-cmd" data-cmd="工作台">工作台</button>
          <button type="button" class="cv-cmd" data-cmd="提示词">提示词</button>
          <button type="button" class="cv-cmd" data-cmd="检索源">检索源</button>
        </div>
      </div>`;
  } else {
    const statusGroupTitle =
      kind === 'article' && ingested === true
        ? `状态与修订（${ingestedLabel}）`
        : '状态与修订';
    groupsHtml = `
      <div class="cv-cmd-group">
        <div class="cv-group-label">${statusGroupTitle}</div>
        <div class="cv-cmd-row">
          <button type="button" class="cv-cmd" data-cmd="已读">已读</button>
          <button type="button" class="cv-cmd" data-cmd="已审">已审</button>
          <button type="button" class="cv-cmd" data-cmd="改 §1：">改 §1：…</button>
          <button type="button" class="cv-cmd" data-cmd="追问 §1（不改原文）：">追问 §1：…</button>
          <button type="button" class="cv-cmd" data-cmd="批注：">批注：…</button>
        </div>
      </div>
      <div class="cv-cmd-group">
        <div class="cv-group-label">手机工作台</div>
        <div class="cv-cmd-row">
          <button type="button" class="cv-cmd" data-cmd="工作台">工作台</button>
          <button type="button" class="cv-cmd" data-cmd="提示词">提示词</button>
          <button type="button" class="cv-cmd" data-cmd="检索源">检索源</button>
        </div>
      </div>`;
  }

  return `<footer class="cv-actions">
    <div class="cv-actions-title">手机快捷口令（点按钮复制，粘贴到对话框发送）</div>
    ${groupsHtml}
    <div id="cv-copy-bar" class="cv-copy-bar" role="status" aria-live="polite">
      <div class="copy-msg"></div>
      <input type="text" class="copy-input" readonly aria-label="快捷口令" />
    </div>
  </footer>`;
}

function buildHtmlDocument({
  title,
  subtitle,
  kind,
  ingested,
  badgesHtml,
  tocHtml,
  bodyHtml,
  notesHtml,
  defaultDir,
  storageDir = '',
  truncated,
}) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>${SHARED_VISUAL_CSS}</style>
</head>
<body>
<div class="cv-wrap">
  <header class="cv-head">
    <div class="cv-mobile-hint"><span class="cv-mobile-hint-icon">📱</span><span>手机直接在此阅读与点选口令 · 无需点开下方 .md</span></div>
    <h1 class="cv-title">${escapeHtml(title)}</h1>
    ${subtitle ? `<p class="cv-sub">${escapeHtml(subtitle)}</p>` : ''}
    ${badgesHtml ? `<div class="cv-badges">${badgesHtml}</div>` : ''}
  </header>
  ${tocHtml}
  <main class="cv-body">
    ${bodyHtml}
    ${truncated ? '<div class="trunc-note">正文较长，预览卡已按 512 KB 上限截断；请查阅对应 Markdown 文档或在对话中按 §N 查看。</div>' : ''}
  </main>
  ${notesHtml}
  ${renderActionFooterHtml({ kind, ingested, defaultDir, storageDir })}
</div>
${SHARED_VISUAL_SCRIPT}
</body>
</html>
`;
}

export function renderChatVisualHtml({
  title = '研读预览',
  subtitle = '',
  kind = 'article',
  ingested = undefined,
  badges = [],
  body = '',
  defaultDir = 'orca_文章解读',
  storageDir = '',
  sections,
  katexRender = null,
  mermaidSvgs = null,
} = {}) {
  const { mainBody, notesBody } = extractUserNotesSection(body);
  const numbered = Array.isArray(sections) ? sections : listNumberedSections(mainBody);
  const sectionByLine = new Map();
  for (const s of numbered) sectionByLine.set(s.startLine, s);

  const badgesHtml = (Array.isArray(badges) ? badges : [])
    .filter((b) => b && b.label)
    .map((b) => {
      const cls =
        b.tone === 'primary'
          ? 'badge badge-primary'
          : b.tone === 'ok'
            ? 'badge badge-ok'
            : b.tone === 'warn'
              ? 'badge badge-warn'
              : 'badge';
      return `<span class="${cls}">${escapeHtml(b.label)}</span>`;
    })
    .join('');

  const tocHint = kind === 'template' ? '改提示词 §N：…' : '改 §N：…';
  const tocHtml =
    numbered.length > 0
      ? `<details class="toc"><summary>章节速跳（共 ${numbered.length} 节 · 回复「${tocHint}」定向修改）</summary><div class="toc-list">${numbered
          .map(
            (s) =>
              `<a class="toc-item lvl-${s.level}" href="#${escapeHtml(sectionAnchorId(s.code))}"><span class="sec-code">${escapeHtml(s.code)}</span><span>${escapeHtml(s.text)}</span></a>`
          )
          .join('')}</div></details>`
      : '';

  const notesHtml = kind === 'template' ? '' : renderUserNotesCard(notesBody, { katexRender });
  const renderOpts = { title, sectionByLine, kind, katexRender, mermaidSvgs };
  let workingBody = mainBody;
  let html = buildHtmlDocument({
    title,
    subtitle,
    kind,
    ingested,
    badgesHtml,
    tocHtml,
    bodyHtml: renderMarkdownBlocks(workingBody, renderOpts),
    notesHtml,
    defaultDir,
    storageDir,
    truncated: false,
  });

  if (Buffer.byteLength(html, 'utf8') > MAX_VISUAL_BYTES) {
    let ratio = 0.7;
    while (Buffer.byteLength(html, 'utf8') > MAX_VISUAL_BYTES && workingBody.length > 200) {
      const cut = Math.max(200, Math.floor(workingBody.length * ratio));
      workingBody = workingBody.slice(0, cut);
      html = buildHtmlDocument({
        title,
        subtitle,
        kind,
        ingested,
        badgesHtml,
        tocHtml,
        bodyHtml: renderMarkdownBlocks(workingBody, renderOpts),
        notesHtml,
        defaultDir,
        storageDir,
        truncated: true,
      });
      ratio *= 0.75;
    }
  }

  return html;
}

function readStatusLabel(status) {
  if (status === 'read') return '已读';
  if (status === 'reading') return '在读';
  return '未读';
}

function reviewStatusLabel(status) {
  if (status === 'reviewed') return '已审';
  if (status === 'needs_revision') return '待修订';
  return '待审';
}

export function renderWorkbenchVisualHtml({
  title = '📱 手机研读工作台',
  stats = {},
  drafts = [],
  recentIngested = [],
  templates = [],
  defaultTemplateId = '',
  defaultTemplateVersion = '',
  sourcesSnapshot = null,
  defaultDir = '文章研读',
  vaultRoot = '',
  workspaceHost = null,
  syncConfig = null,
  requireConfirmOnWrite = true,
  pendingProposalIds = [],
} = {}) {
  const safeDrafts = Array.isArray(drafts) ? drafts : [];
  const safeRecent = (Array.isArray(recentIngested) ? recentIngested : []).slice(0, 6);
  const safeTemplates = (Array.isArray(templates) ? templates : []).filter(
    (t) => t && t.status !== 'archived'
  );
  const pendingCount = Array.isArray(pendingProposalIds) ? pendingProposalIds.length : 0;
  const wsMode = workspaceHost?.mode === 'remote' ? 'remote' : 'local';
  const wsHost = workspaceHost?.host || '127.0.0.1';
  const syncEnabled = Boolean(syncConfig?.enabled && syncConfig?.remoteHost);
  const syncDirLabel =
    syncConfig?.direction === 'pull'
      ? '单向拉取'
      : syncConfig?.direction === 'bidirectional'
        ? '双向增量'
        : '单向推送';

  const statBadges = [
    `<span class="badge badge-warn">草稿 ${Number(stats.drafts ?? safeDrafts.length)}</span>`,
    `<span class="badge">未读 ${Number(stats.unread ?? 0)}</span>`,
    `<span class="badge badge-warn">待审 ${Number(stats.pendingReview ?? 0)}</span>`,
    `<span class="badge badge-ok">已入库 ${Number(stats.ingested ?? safeRecent.length)}</span>`,
    `<span class="badge">入库至：${escapeHtml(defaultDir || '文章研读')}</span>`,
    `<span class="badge badge-primary">${wsMode === 'remote' ? `☁️ ${escapeHtml(wsHost)}` : `🗂️ ${escapeHtml(wsHost)}`}</span>`,
    ...(syncEnabled ? [`<span class="badge badge-ok">🔄 同步已启用</span>`] : []),
    ...(pendingCount > 0 ? [`<span class="badge badge-primary">待确认修改 ${pendingCount}</span>`] : []),
  ].join('');

  const draftsHtml =
    safeDrafts.length === 0
      ? '<div class="wb-empty">草稿箱当前为空。直接发 PDF、网页链接或观点即可开始新研读。</div>'
      : safeDrafts
          .map((d, idx) => {
            const num = idx + 1;
            const tplLabel = d.templateId
              ? `${d.templateId}${d.templateVersion ? `@${d.templateVersion}` : ''}`
              : '';
            return `<div class="wb-item">
              <div class="wb-item-title">${num}. ${escapeHtml(d.title || d.id)}</div>
              <div class="wb-item-meta">
                <span class="badge">${escapeHtml(readStatusLabel(d.readStatus))}</span>
                <span class="badge ${d.reviewStatus === 'reviewed' ? 'badge-ok' : 'badge-warn'}">${escapeHtml(reviewStatusLabel(d.reviewStatus))}</span>
                ${tplLabel ? `<span class="badge badge-primary">${escapeHtml(tplLabel)}</span>` : ''}
              </div>
              <div class="cv-cmd-row">
                <button type="button" class="cv-cmd" data-cmd="看 ${num}">看 ${num}</button>
                <button type="button" class="cv-cmd cv-cmd-primary" data-cmd="已审入库 ${num}">✓ 已审入库 ${num}</button>
                <button type="button" class="cv-cmd" data-cmd="入库 ${num}">入库 ${num}</button>
              </div>
            </div>`;
          })
          .join('');

  const ingestAllBtn =
    safeDrafts.length >= 2
      ? '<button type="button" class="cv-cmd cv-cmd-primary" data-cmd="全部入库">全部入库</button>'
      : '';

  const recentHtml =
    safeRecent.length === 0
      ? '<div class="wb-empty">暂无已入库文档。</div>'
      : `<div class="wb-list">${safeRecent
          .map(
            (a) => `<div class="wb-item">
              <div class="wb-item-title">${escapeHtml(a.title || a.id)}</div>
              <div class="wb-item-meta">
                <span class="badge badge-ok">${a.storageDir ? `✓ 已入库 · ${escapeHtml(a.storageDir)}` : '✓ 已入库'}</span>
                <span class="badge">${escapeHtml(readStatusLabel(a.readStatus))}</span>
                <span class="badge ${a.reviewStatus === 'reviewed' ? 'badge-ok' : 'badge-warn'}">${escapeHtml(reviewStatusLabel(a.reviewStatus))}</span>
              </div>
              <div class="cv-cmd-row">
                <button type="button" class="cv-cmd" data-cmd="看 ${escapeHtml(a.id)}">查看卡片</button>
              </div>
            </div>`
          )
          .join('')}</div>`;

  const templatesHtml =
    safeTemplates.length === 0
      ? '<div class="wb-empty">暂无启用中的提示词模板。</div>'
      : `<div class="wb-list">${safeTemplates
          .map((t, idx) => {
            const num = idx + 1;
            const isDefault =
              defaultTemplateId &&
              t.templateId === defaultTemplateId &&
              (!defaultTemplateVersion || t.version === defaultTemplateVersion);
            return `<div class="wb-item">
              <div class="wb-item-title">${num}. ${escapeHtml(t.name || t.templateId)}${isDefault ? ' <span class="badge badge-primary">★ 默认</span>' : ''}</div>
              <div class="wb-item-meta">
                <span class="badge">${escapeHtml(`${t.templateId}@${t.version}`)}</span>
                ${t.precision ? `<span class="badge">${escapeHtml(t.precision)}</span>` : ''}
              </div>
              <div class="cv-cmd-row">
                <button type="button" class="cv-cmd" data-cmd="看提示词 ${num}">看提示词 ${num}</button>
                ${!isDefault ? `<button type="button" class="cv-cmd" data-cmd="默认 ${num}">默认 ${num}</button>` : ''}
              </div>
            </div>`;
          })
          .join('')}</div>`;

  const allSources = Array.isArray(sourcesSnapshot?.sources) ? sourcesSnapshot.sources : [];
  const sourceItems = allSources.filter((s) => (s.category || 'source') !== 'engine');
  const engineItems = allSources.filter((s) => s.category === 'engine');
  const readySourceItems = sourceItems
    .filter((s) => s.status === 'ready')
    .sort((a, b) => (a.triggerMode === 'always' ? 0 : 1) - (b.triggerMode === 'always' ? 0 : 1));
  const readyEngineItems = engineItems
    .filter((s) => s.status === 'ready')
    .sort((a, b) => (a.id === 'host_web_search' ? -1 : b.id === 'host_web_search' ? 1 : 0));
  const readySources = readySourceItems.length;
  const readyEngines = readyEngineItems.length;
  const depth = sourcesSnapshot?.researchDepth === 'deep' ? 'deep' : 'standard';
  const engineBadgesHtml = readyEngineItems
    .map((s) => `<span class="badge">${escapeHtml(s.name)}</span>`)
    .join('');
  const localVaultSrc = allSources.find((s) => s.id === 'local_vault');
  const localScopeHtml =
    localVaultSrc && localVaultSrc.resolvedLocalPath
      ? `<div class="wb-item">
          <div class="wb-item-meta"><span>🔒 本地只读检索路径：${escapeHtml(localVaultSrc.resolvedLocalPath)}${
            Array.isArray(localVaultSrc.readOnlyDirs) && localVaultSrc.readOnlyDirs.length > 0
              ? `（细化：${escapeHtml(localVaultSrc.readOnlyDirs.join(' / '))}）`
              : '（全库只读）'
          }</span></div>
        </div>`
      : '';
  const sourceBadgesHtml = readySourceItems
    .map((s) =>
      s.triggerMode === 'deep_only'
        ? `<span class="badge">${escapeHtml(s.name)} · 深度</span>`
        : `<span class="badge badge-ok">${escapeHtml(s.name)} · 必跑</span>`
    )
    .join('');

  const syncSummaryHtml = syncConfig?.remoteHost
    ? `<div class="wb-item">
        <div class="wb-item-title">🔄 云端同步：${escapeHtml(syncConfig.remoteUser || 'root')}@${escapeHtml(syncConfig.remoteHost)}:${escapeHtml(String(syncConfig.remotePort || 22))}</div>
        <div class="wb-item-meta">
          <span class="badge">${escapeHtml(syncConfig.remotePath || '未填路径')}</span>
          <span class="badge badge-primary">${escapeHtml(syncDirLabel)}</span>
          <span class="badge">${syncConfig.intervalMinutes > 0 ? `每 ${syncConfig.intervalMinutes} 分钟` : '仅手动'}</span>
        </div>
        ${syncConfig.lastSyncMessage ? `<div class="wb-empty">${escapeHtml(syncConfig.lastSyncMessage)}</div>` : ''}
        <div class="cv-cmd-row">
          <button type="button" class="cv-cmd cv-cmd-primary" data-cmd="立即同步">🔄 立即同步</button>
          <button type="button" class="cv-cmd" data-cmd="同步状态">查看同步状态</button>
        </div>
      </div>`
    : '<div class="wb-empty">尚未配置云端文件同步（可在桌面端「工作目录与文件同步」中填写）。</div>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>${SHARED_VISUAL_CSS}</style>
</head>
<body>
<div class="cv-wrap">
  <header class="cv-head">
    <div class="cv-mobile-hint"><span class="cv-mobile-hint-icon">📱</span><span>点任意按钮复制口令，粘贴到对话框发送即可操作</span></div>
    <h1 class="cv-title">${escapeHtml(title)}</h1>
    <div class="cv-badges">${statBadges}</div>
  </header>

  <section class="wb-section">
    <div class="wb-sec-head">
      <div class="wb-sec-title">📦 待处理草稿（${safeDrafts.length}）</div>
      ${ingestAllBtn}
    </div>
    ${draftsHtml}
  </section>

  <details class="wb-fold">
    <summary>🗂️ 工作目录与文件同步（${wsMode === 'remote' ? '云端' : escapeHtml(wsHost)}${syncEnabled ? ' · 同步已启用' : ''}）</summary>
    <div class="wb-list">
      <div class="wb-item">
        <div class="wb-item-title">${wsMode === 'remote' ? '☁️ 云端工作目录' : '🗂️ 本机工作目录'}（${escapeHtml(wsHost)}）</div>
        <div class="wb-item-meta">
          <span class="badge">${escapeHtml(vaultRoot || '已配置')}</span>
          <span class="badge ${requireConfirmOnWrite ? 'badge-ok' : 'badge-warn'}">${wsMode === 'remote' ? '云端账号决定权限' : requireConfirmOnWrite ? '✓ 统一权限 · 操作前确认' : '统一权限'}</span>
        </div>
      </div>
      ${syncSummaryHtml}
    </div>
  </details>

  <details class="wb-fold"${safeDrafts.length === 0 ? ' open' : ''}>
    <summary>📚 最近已入库（${safeRecent.length}）</summary>
    ${recentHtml}
  </details>

  <details class="wb-fold">
    <summary>🧩 启用中提示词（${safeTemplates.length}）</summary>
    ${templatesHtml}
  </details>

  <details class="wb-fold">
    <summary>🔍 检索范围与深度（智能体自带 ${readyEngines}/${engineItems.length} · 专用源 ${readySources}/${sourceItems.length}）</summary>
    <div class="wb-list">
      <div class="wb-item">
        <div class="wb-item-meta"><span>一、智能体自带能力（极速主通道 · 含 Google / 全网）</span></div>
        <div class="cv-cmd-row">${engineBadgesHtml || '<span class="wb-empty">无</span>'}</div>
      </div>
      <div class="wb-item">
        <div class="wb-item-meta"><span>二、专用数据源（插件直连 · 免 Key）</span></div>
        <div class="cv-cmd-row">${sourceBadgesHtml || '<span class="wb-empty">无</span>'}</div>
      </div>
      ${localScopeHtml}
      <div class="wb-empty">标准模式：只跑智能体自带 + 本地 Vault（极速）<br />深度模式：额外启用 OpenAlex / arXiv / GitHub</div>
      <div class="wb-depth-row">
        <div class="wb-item-meta">
          <span>当前深度：</span>
          <span class="badge badge-primary">${depth === 'deep' ? '深度 (deep)' : '标准 (standard)'}</span>
        </div>
        <div class="cv-cmd-row">
          <button type="button" class="cv-cmd${depth === 'standard' ? ' cv-cmd-primary' : ''}" data-cmd="标准">标准</button>
          <button type="button" class="cv-cmd${depth === 'deep' ? ' cv-cmd-primary' : ''}" data-cmd="深度">深度</button>
          <button type="button" class="cv-cmd" data-cmd="检索源">查看详情</button>
        </div>
      </div>
    </div>
  </details>

  <div id="cv-copy-bar" class="cv-copy-bar" role="status" aria-live="polite">
    <div class="copy-msg"></div>
    <input type="text" class="copy-input" readonly aria-label="快捷口令" />
  </div>
</div>
${SHARED_VISUAL_SCRIPT}
</body>
</html>
`;
}

function makeVisualSlug(raw, fallback = 'note') {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return cleaned || fallback;
}

function sanitizeDirectiveTitle(raw) {
  let out = String(raw || '研读预览')
    .replace(/[\\"\r\n{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (out.length > 60) {
    out = out.slice(0, 60);
    const lastCode = out.charCodeAt(out.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      out = out.slice(0, -1);
    }
    out = out.trim();
  }
  return out || '研读预览';
}

export async function writeChatVisualFile(config, payload = {}) {
  const rawScratch = String(payload.scratchDir || process.env.ORCA_CHAT_SCRATCH_DIR || '').trim();
  if (!rawScratch) {
    return {
      ok: false,
      skipped: true,
      code: 'NO_CHAT_SCRATCH_DIR',
      message:
        'ORCA_CHAT_SCRATCH_DIR 未设置：MCP 子进程默认不继承该变量。请先在 shell 运行 `printenv ORCA_CHAT_SCRATCH_DIR` 取得路径后作为 scratchDir 参数传入，或在 shell 直接运行 `node bin/research-cli.mjs visual render`。',
    };
  }

  const scratchRoot = path.resolve(expandHomePath(rawScratch));
  fs.mkdirSync(scratchRoot, { recursive: true });

  if (payload.view === 'workbench') {
    const stats = getLibraryStats(config);
    const drafts = scanLibrary(config, { ingested: 'false', includeArchived: false });
    const recentIngested = scanLibrary(config, { ingested: 'true', includeArchived: false })
      .sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0))
      .slice(0, 6);
    const templates = listTemplates(config).filter((t) => t.status !== 'archived');
    const sourcesSnapshot = listSourcesWithStatus(config);
    const displayTitle = payload.title ? String(payload.title).trim() : '📱 手机研读工作台';
    const html = renderWorkbenchVisualHtml({
      title: displayTitle,
      stats,
      drafts,
      recentIngested,
      templates,
      defaultTemplateId: config.defaultTemplateId || config.defaultTemplate || '',
      defaultTemplateVersion: config.defaultTemplateVersion || '',
      sourcesSnapshot,
      defaultDir: config.defaultDir || '文章研读',
      vaultRoot: config.vaultRoot || '',
      workspaceHost: config.workspaceHost || null,
      syncConfig: config.syncConfig || null,
      requireConfirmOnWrite: config.requireConfirmOnWrite !== false,
      pendingProposalIds: Array.isArray(payload.pendingProposalIds) ? payload.pendingProposalIds : [],
    });
    const rand = crypto.randomBytes(2).toString('hex');
    const fileName = `rr-workbench-${rand}.html`;
    const filePath = path.join(scratchRoot, fileName);
    assertWithinRoot(filePath, scratchRoot);
    atomicWriteFile(filePath, html);
    const directive = `::orca-visual{file="${fileName}" title="${sanitizeDirectiveTitle(displayTitle)}"}`;
    return {
      ok: true,
      kind: 'workbench',
      targetId: 'workbench',
      title: displayTitle,
      fileName,
      filePath,
      directive,
      stats,
      draftCount: drafts.length,
      templateCount: templates.length,
      byteLength: Buffer.byteLength(html, 'utf8'),
    };
  }

  let kind = 'article';
  let ingested = undefined;
  let storageDir = '';
  let targetId = '';
  let displayTitle = '';
  let subtitle = '';
  let badges = [];
  let body = '';

  if (payload.id) {
    const art = getArticleById(config, String(payload.id).trim(), {
      includeBody: true,
      includeArchived: true,
    });
    if (!art) {
      return {
        ok: false,
        code: 'TARGET_NOT_FOUND',
        message: `Article not found: ${payload.id}`,
      };
    }
    kind = 'article';
    ingested = Boolean(art.ingested);
    storageDir = art.storageDir || '';
    targetId = art.id;
    displayTitle = payload.title ? String(payload.title).trim() : art.title;
    subtitle = art.sourceTitle && art.sourceTitle !== displayTitle ? art.sourceTitle : art.id;
    badges = [
      {
        label: art.ingested ? (art.storageDir ? `✓ 已入库 · ${art.storageDir}` : '✓ 已入库') : '📦 草稿',
        tone: art.ingested ? 'ok' : 'warn',
      },
      { label: readStatusLabel(art.readStatus) },
      {
        label: reviewStatusLabel(art.reviewStatus),
        tone: art.reviewStatus === 'reviewed' ? 'ok' : 'warn',
      },
    ];
    if (art.templateId) {
      badges.push({
        label: `${art.templateId}${art.templateVersion ? `@${art.templateVersion}` : ''}`,
        tone: 'primary',
      });
    }
    body = art.body || '';
  } else if (payload.relPath) {
    const rf = readVaultFile(config, String(payload.relPath).trim());
    if (!rf.ok) {
      return {
        ok: false,
        code: rf.code || 'TARGET_NOT_FOUND',
        message: rf.message || `Vault note not found: ${payload.relPath}`,
      };
    }
    kind = rf.kind === 'managed' && rf.article ? 'article' : 'vault-note';
    ingested = kind === 'article' ? Boolean(rf.article?.ingested) : undefined;
    storageDir = kind === 'article' ? rf.article?.storageDir || '' : '';
    targetId = rf.article?.id || rf.relPath;
    displayTitle = payload.title
      ? String(payload.title).trim()
      : rf.title || path.basename(rf.relPath).replace(/\.md$/i, '');
    subtitle = rf.relPath;
    badges =
      kind === 'article' && rf.article
        ? [
            {
              label: rf.article.ingested
                ? rf.article.storageDir
                  ? `✓ 已入库 · ${rf.article.storageDir}`
                  : '✓ 已入库'
                : '📦 草稿',
              tone: rf.article.ingested ? 'ok' : 'warn',
            },
            { label: readStatusLabel(rf.article.readStatus) },
            { label: reviewStatusLabel(rf.article.reviewStatus) },
          ]
        : [{ label: 'Vault 原生笔记', tone: 'primary' }];
    body = rf.body || '';
  } else if (payload.templateId) {
    const tpl = getTemplate(config, String(payload.templateId).trim(), payload.templateVersion || undefined);
    if (!tpl) {
      return {
        ok: false,
        code: 'TARGET_NOT_FOUND',
        message: `Template not found: ${payload.templateId}${payload.templateVersion ? `@${payload.templateVersion}` : ''}`,
      };
    }
    kind = 'template';
    targetId = `${tpl.templateId}@${tpl.version}`;
    displayTitle = payload.title ? String(payload.title).trim() : tpl.name;
    subtitle = tpl.summaryFocus || tpl.description || targetId;
    badges = [
      { label: targetId, tone: 'primary' },
      ...(tpl.precision ? [{ label: tpl.precision }] : []),
      { label: tpl.status === 'active' ? '启用中' : '已归档', tone: tpl.status === 'active' ? 'ok' : 'warn' },
    ];
    body = tpl.body || '';
  } else {
    return {
      ok: false,
      code: 'MISSING_TARGET',
      message: 'Provide one of: view: "workbench", id, relPath, or templateId',
    };
  }

  const split = splitFrontmatter(body);
  const cleanBody = split.hasFrontmatter ? split.body : body;
  const sections = listNumberedSections(cleanBody);
  const [katexRender, mermaidSvgs] = await Promise.all([
    loadKatexRender(),
    preRenderMermaidBlocks(cleanBody),
  ]);
  const html = renderChatVisualHtml({
    title: displayTitle,
    subtitle,
    kind,
    ingested,
    badges,
    body: cleanBody,
    defaultDir: config.defaultDir || 'orca_文章解读',
    storageDir,
    sections,
    katexRender,
    mermaidSvgs,
  });

  const slug = makeVisualSlug(targetId, kind);
  const rand = crypto.randomBytes(2).toString('hex');
  const fileName = `rr-${slug}-${rand}.html`;
  const filePath = path.join(scratchRoot, fileName);
  assertWithinRoot(filePath, scratchRoot);
  atomicWriteFile(filePath, html);

  const safeTitle = sanitizeDirectiveTitle(displayTitle);
  const directive = `::orca-visual{file="${fileName}" title="${safeTitle}"}`;
  return {
    ok: true,
    kind,
    targetId,
    title: displayTitle,
    fileName,
    filePath,
    directive,
    sections: sections.map(({ code, level, text }) => ({ code, level, text })),
    byteLength: Buffer.byteLength(html, 'utf8'),
  };
}
