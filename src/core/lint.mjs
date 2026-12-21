import fs from 'node:fs';
import path from 'node:path';
import { splitFrontmatter } from './frontmatter.mjs';

const SUPPORTED_MERMAID_TYPES = new Set([
  'flowchart',
  'graph',
  'sequenceDiagram',
  'stateDiagram-v2',
  'classDiagram',
  'erDiagram',
  'xychart-beta',
]);

const PRIVACY_FORBIDDEN_RE = /\borca\s+artifacts\s+share\b/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|bmp|avif|pdf)$/i;
const MD_IMAGE_RE = /!\[[^\]]*\]\(([^)]+)\)/g;
const WIKI_EMBED_RE = /!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const WIKILINK_RE = /(?<!!)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const GFM_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function stripInlineCode(line) {
  return line.replace(/`+[^`]*`+/g, '');
}

function countTableColumns(line) {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return 0;
  let core = trimmed;
  if (core.startsWith('|')) core = core.slice(1);
  if (core.endsWith('|') && !core.endsWith('\\|')) core = core.slice(0, -1);

  let cols = 1;
  for (let i = 0; i < core.length; i += 1) {
    if (core[i] === '\\') {
      i += 1;
      continue;
    }
    if (core[i] === '|') cols += 1;
  }
  return cols;
}

function countUnescapedSingleDollars(line) {
  // Strip display math $$...$$ inline chunks first
  const withoutDouble = line.replace(/\$\$/g, '');
  let count = 0;
  for (let i = 0; i < withoutDouble.length; i += 1) {
    const ch = withoutDouble[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '$') count += 1;
  }
  return count;
}

function indexVaultFiles(vaultRoot) {
  const mdKeys = new Set();
  const assetNames = new Set();
  if (!vaultRoot || !fs.existsSync(vaultRoot)) return { mdKeys, assetNames };

  const skipDirs = new Set(['.obsidian', '.trash', '.git', 'node_modules']);

  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (skipDirs.has(entry.name) || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const lowerName = entry.name.toLowerCase();
        assetNames.add(lowerName);
        if (lowerName.endsWith('.md')) {
          const stem = entry.name.slice(0, -3).toLowerCase();
          mdKeys.add(stem);
          const relNoExt = path
            .relative(vaultRoot, full)
            .split(path.sep)
            .join('/')
            .slice(0, -3)
            .toLowerCase();
          mdKeys.add(relNoExt);
        }
      }
    }
  }

  walk(vaultRoot);
  return { mdKeys, assetNames };
}

function extractImageTarget(rawTarget) {
  let target = rawTarget.trim();
  if (target.startsWith('<') && target.includes('>')) {
    return target.slice(1, target.indexOf('>')).trim();
  }
  // Drop optional markdown link title: path "title"
  const titleMatch = /^(\S+)\s+["']/.exec(target);
  if (titleMatch) target = titleMatch[1];
  return target;
}

function checkMermaidBlock(blockLines, startLine, errors, warnings) {
  const firstMeaningful = blockLines.find((item) => {
    const t = item.text.trim();
    return t.length > 0 && !t.startsWith('%%');
  });

  if (!firstMeaningful) {
    errors.push({
      code: 'MERMAID_EMPTY_BLOCK',
      line: startLine,
      message: 'Mermaid code block is empty',
    });
    return;
  }

  const header = firstMeaningful.text.trim();
  const typeMatch = /^([A-Za-z0-9_-]+)/.exec(header);
  const diagramType = typeMatch ? typeMatch[1] : '';
  if (!SUPPORTED_MERMAID_TYPES.has(diagramType)) {
    errors.push({
      code: 'MERMAID_UNSUPPORTED_TYPE',
      line: firstMeaningful.line,
      message: `Unsupported Mermaid diagram type "${diagramType || header}"`,
    });
  }

  if (diagramType === 'flowchart' || diagramType === 'graph') {
    for (const item of blockLines) {
      const text = item.text;
      if (text.trim().startsWith('%%')) continue;
      // Match node brackets like id[Label (info)] without surrounding quotes
      // Exclude stadium ([( / ([) and cylinder ([( ) shapes
      const re = /[A-Za-z0-9_-]+\[([^\]\n]+)\]/g;
      let m;
      while ((m = re.exec(text)) !== null) {
        const beforeChar = m.index > 0 ? text[m.index - 1] : '';
        const inner = m[1].trim();
        if (beforeChar === '(') continue;
        if (inner.startsWith('"') && inner.endsWith('"')) continue;
        if (inner.startsWith('(') && inner.endsWith(')')) continue;
        if (inner.includes('(') || inner.includes(')')) {
          warnings.push({
            code: 'MERMAID_UNQUOTED_PAREN',
            line: item.line,
            message: `Mermaid node label contains parentheses without quotes: [${inner}]`,
          });
        }
      }
    }
  }
}

export function lintMarkdown(raw, { baseDir, vaultRoot } = {}) {
  const source = typeof raw === 'string' ? raw : '';
  const errors = [];
  const warnings = [];
  const stats = {
    formulas: 0,
    tables: 0,
    images: 0,
    mermaidBlocks: 0,
    wikilinks: 0,
    resolvedWikilinks: 0,
    unresolvedWikilinks: 0,
  };

  // Privacy redline applies across entire document including frontmatter
  const rawLines = source.split(/\r?\n/);
  for (let i = 0; i < rawLines.length; i += 1) {
    if (PRIVACY_FORBIDDEN_RE.test(rawLines[i])) {
      errors.push({
        code: 'PRIVACY_PUBLIC_SHARE_FORBIDDEN',
        line: i + 1,
        message: 'Forbidden public sharing command "orca artifacts share" detected',
      });
    }
  }

  const split = splitFrontmatter(source);
  const body = split.body;
  const headerLineOffset = split.hasFrontmatter
    ? source.slice(0, source.length - body.length).split(/\r?\n/).length - 1
    : 0;
  const lines = body.split(/\r?\n/);

  const vaultIndex = vaultRoot ? indexVaultFiles(vaultRoot) : null;

  let inFence = false;
  let fenceMarker = '';
  let fenceLang = '';
  let fenceStartLine = 0;
  let mermaidBuffer = [];

  let inMathBlock = false;
  let mathBlockStartLine = 0;
  let htmlTableDepth = 0;
  let lastHtmlTableLine = 0;
  let activeTableCols = 0;
  let expectingTableRows = false;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = headerLineOffset + i + 1;
    const line = lines[i];

    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
        fenceLang = fenceMatch[2].trim().split(/\s+/)[0].toLowerCase();
        fenceStartLine = lineNum;
        mermaidBuffer = [];
        expectingTableRows = false;
      } else if (marker === fenceMarker) {
        if (fenceLang === 'mermaid') {
          stats.mermaidBlocks += 1;
          checkMermaidBlock(mermaidBuffer, fenceStartLine, errors, warnings);
        }
        inFence = false;
        fenceMarker = '';
        fenceLang = '';
        mermaidBuffer = [];
      } else if (fenceLang === 'mermaid') {
        mermaidBuffer.push({ line: lineNum, text: line });
      }
      continue;
    }

    if (inFence) {
      if (fenceLang === 'mermaid') {
        mermaidBuffer.push({ line: lineNum, text: line });
      }
      continue;
    }

    // Track HTML table tags outside fences
    const openTables = (line.match(/<table(?:\s|>)/gi) || []).length;
    const closeTables = (line.match(/<\/table\s*>/gi) || []).length;
    if (openTables > 0) {
      htmlTableDepth += openTables;
      lastHtmlTableLine = lineNum;
    }
    if (closeTables > 0) {
      htmlTableDepth -= closeTables;
      if (htmlTableDepth < 0) {
        errors.push({
          code: 'HTML_TABLE_UNMATCHED_CLOSE',
          line: lineNum,
          message: 'Unmatched closing </table> tag',
        });
        htmlTableDepth = 0;
      }
    }

    // Strip inline code before prose checks (including $$ literals inside backticks)
    const cleanLine = stripInlineCode(line);

    // Track block LaTeX $$ delimiters
    const trimmedClean = cleanLine.trim();
    const dollarDoubleMatches = trimmedClean.match(/\$\$/g) || [];
    if (dollarDoubleMatches.length > 0) {
      if (inMathBlock) {
        inMathBlock = false;
        if (dollarDoubleMatches.length % 2 === 0) {
          inMathBlock = true;
          mathBlockStartLine = lineNum;
        }
      } else if (dollarDoubleMatches.length % 2 === 0) {
        stats.formulas += Math.floor(dollarDoubleMatches.length / 2);
      } else {
        inMathBlock = true;
        mathBlockStartLine = lineNum;
        stats.formulas += 1;
      }
      // Continue only if pure math line; allow trailing inline checks when closed on same line
      if (inMathBlock || /^\$\$[\s\S]*\$\$$/.test(trimmedClean)) continue;
    }

    if (inMathBlock) continue;

    // Inline LaTeX $ check
    const singleDollars = countUnescapedSingleDollars(cleanLine);
    if (singleDollars > 0) {
      stats.formulas += Math.floor(singleDollars / 2);
      if (singleDollars % 2 !== 0) {
        warnings.push({
          code: 'LATEX_UNBALANCED_INLINE',
          line: lineNum,
          message: 'Odd number of inline "$" delimiters on this line',
        });
      }
    }

    // GFM table detection
    const trimmed = line.trim();
    if (expectingTableRows) {
      if (trimmed.includes('|') && !GFM_SEP_RE.test(trimmed)) {
        const rowCols = countTableColumns(cleanLine);
        if (rowCols !== activeTableCols) {
          warnings.push({
            code: 'TABLE_ROW_COLUMN_MISMATCH',
            line: lineNum,
            message: `Table row has ${rowCols} columns; expected ${activeTableCols}`,
          });
        }
      } else if (!trimmed) {
        expectingTableRows = false;
        activeTableCols = 0;
      } else {
        expectingTableRows = false;
        activeTableCols = 0;
      }
    } else if (i + 1 < lines.length && trimmed.includes('|') && GFM_SEP_RE.test(lines[i + 1].trim())) {
      const headerCols = countTableColumns(cleanLine);
      const sepCols = countTableColumns(lines[i + 1]);
      stats.tables += 1;
      if (headerCols !== sepCols) {
        errors.push({
          code: 'TABLE_COLUMN_MISMATCH',
          line: lineNum,
          message: `Table header has ${headerCols} columns but separator row has ${sepCols}`,
        });
      }
      activeTableCols = headerCols;
      expectingTableRows = true;
      i += 1; // skip separator line
      continue;
    }

    // Markdown images ![alt](path)
    MD_IMAGE_RE.lastIndex = 0;
    let imgMatch;
    while ((imgMatch = MD_IMAGE_RE.exec(cleanLine)) !== null) {
      stats.images += 1;
      const target = extractImageTarget(imgMatch[1]);
      if (/^https?:\/\//i.test(target)) {
        warnings.push({
          code: 'IMAGE_EXTERNAL_URL',
          line: lineNum,
          target,
          message: `External image URL is not localized: ${target}`,
        });
      } else if (!/^data:/i.test(target) && baseDir) {
        let localTarget = target;
        if (/^file:\/\//i.test(localTarget)) {
          try {
            localTarget = decodeURIComponent(new URL(localTarget).pathname);
          } catch {
            localTarget = localTarget.replace(/^file:\/\//i, '');
          }
        } else {
          try {
            localTarget = decodeURIComponent(localTarget);
          } catch {
            // keep raw
          }
        }
        const resolved = path.isAbsolute(localTarget)
          ? localTarget
          : path.resolve(baseDir, localTarget);
        if (!fs.existsSync(resolved)) {
          errors.push({
            code: 'IMAGE_MISSING_LOCAL',
            line: lineNum,
            target,
            message: `Local image file not found: ${target}`,
          });
        }
      }
    }

    // Obsidian embed images ![[file]]
    WIKI_EMBED_RE.lastIndex = 0;
    let embedMatch;
    while ((embedMatch = WIKI_EMBED_RE.exec(cleanLine)) !== null) {
      stats.images += 1;
      const target = embedMatch[1].trim();
      if (baseDir || vaultRoot) {
        let found = false;
        if (baseDir) {
          if (fs.existsSync(path.resolve(baseDir, target))) found = true;
          else if (fs.existsSync(path.resolve(baseDir, 'assets', target))) found = true;
        }
        if (!found && vaultIndex) {
          const lowerBase = path.basename(target).toLowerCase();
          if (vaultIndex.assetNames.has(lowerBase)) found = true;
        }
        if (!found && (IMAGE_EXT_RE.test(target) || baseDir)) {
          errors.push({
            code: 'IMAGE_MISSING_LOCAL',
            line: lineNum,
            target,
            message: `Embedded asset not found: ![[${target}]]`,
          });
        }
      }
    }

    // Wikilinks [[note]]
    WIKILINK_RE.lastIndex = 0;
    let wlMatch;
    while ((wlMatch = WIKILINK_RE.exec(cleanLine)) !== null) {
      stats.wikilinks += 1;
      const target = wlMatch[1].trim().replace(/\\/g, '/').replace(/\.md$/i, '');
      if (vaultIndex) {
        const lowerTarget = target.toLowerCase();
        const lowerBase = path.posix.basename(lowerTarget);
        if (vaultIndex.mdKeys.has(lowerTarget) || vaultIndex.mdKeys.has(lowerBase)) {
          stats.resolvedWikilinks += 1;
        } else {
          stats.unresolvedWikilinks += 1;
          warnings.push({
            code: 'WIKILINK_UNRESOLVED',
            line: lineNum,
            target,
            message: `Unresolved wikilink: [[${target}]]`,
          });
        }
      }
    }
  }

  if (inMathBlock) {
    errors.push({
      code: 'LATEX_UNCLOSED_BLOCK',
      line: mathBlockStartLine,
      message: 'Unclosed block LaTeX "$$" delimiter',
    });
  }

  if (htmlTableDepth > 0) {
    errors.push({
      code: 'HTML_TABLE_UNCLOSED',
      line: lastHtmlTableLine,
      message: 'Unclosed HTML <table> tag',
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stats,
  };
}
