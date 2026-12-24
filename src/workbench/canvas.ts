export type MarkdownBlockKind =
  | 'heading'
  | 'callout'
  | 'table'
  | 'html'
  | 'code'
  | 'math'
  | 'list'
  | 'notes'
  | 'hr'
  | 'paragraph';

export type MarkdownBlock = {
  id: string;
  kind: MarkdownBlockKind;
  startLine: number; // 0-based inclusive
  endLine: number; // 0-based inclusive
  raw: string;
  headingLevel?: number;
  lang?: string;
  protected?: boolean;
};

export type DiffLine = {
  kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx';
  text: string;
};

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  return /^\|?[\s:-]+(\|[\s:-]+)+\|?$/.test(trimmed) && trimmed.includes('-');
}

export function parseMarkdownBlocks(body: string): MarkdownBlock[] {
  const norm = String(body || '').replace(/\r\n/g, '\n');
  if (!norm.trim()) return [];
  const lines = norm.split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;
  let seq = 0;

  const push = (
    kind: MarkdownBlockKind,
    startLine: number,
    endLine: number,
    extra?: Partial<Pick<MarkdownBlock, 'headingLevel' | 'lang' | 'protected'>>
  ) => {
    seq += 1;
    blocks.push({
      id: `blk_${seq}_${startLine}`,
      kind,
      startLine,
      endLine,
      raw: lines.slice(startLine, endLine + 1).join('\n'),
      ...extra,
    });
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    // Protected user notes block by markers
    if (/^<!--\s*USER_NOTES_START\s*-->$/.test(trimmed)) {
      const start = i;
      i += 1;
      while (i < lines.length && !/^<!--\s*USER_NOTES_END\s*-->$/.test(lines[i].trim())) {
        i += 1;
      }
      const end = Math.min(i, lines.length - 1);
      push('notes', start, end, { protected: true });
      i = end + 1;
      continue;
    }

    // Protected user notes heading section
    if (/^##\s+个人批注与追问\s*$/.test(trimmed)) {
      const start = i;
      i += 1;
      while (i < lines.length && !/^#{1,2}\s+/.test(lines[i])) {
        i += 1;
      }
      let end = i - 1;
      while (end > start && !lines[end].trim()) {
        end -= 1;
      }
      push('notes', start, end, { protected: true, headingLevel: 2 });
      continue;
    }

    // Fenced code or Mermaid
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})\s*([^\s]*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0].repeat(3);
      const lang = fenceMatch[2].toLowerCase();
      const start = i;
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        i += 1;
      }
      const end = Math.min(i, lines.length - 1);
      push('code', start, end, { lang });
      i = end + 1;
      continue;
    }

    // Block math $$...$$
    if (trimmed.startsWith('$$')) {
      const start = i;
      if (trimmed.length > 2 && trimmed.endsWith('$$')) {
        push('math', start, start);
        i += 1;
        continue;
      }
      i += 1;
      while (i < lines.length && !lines[i].trim().endsWith('$$')) {
        i += 1;
      }
      const end = Math.min(i, lines.length - 1);
      push('math', start, end);
      i = end + 1;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      push('hr', i, i);
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      push('heading', i, i, { headingLevel: headingMatch[1].length });
      i += 1;
      continue;
    }

    // Blockquote / Obsidian callout
    if (trimmed.startsWith('>')) {
      const start = i;
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        i += 1;
      }
      push('callout', start, i - 1);
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const start = i;
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        i += 1;
      }
      push('table', start, i - 1);
      continue;
    }

    // List
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const start = i;
      i += 1;
      while (i < lines.length) {
        const cur = lines[i];
        if (!cur.trim()) break;
        if (/^\s*([-*+]|\d+\.)\s+/.test(cur) || /^\s{2,}\S/.test(cur)) {
          i += 1;
        } else {
          break;
        }
      }
      push('list', start, i - 1);
      continue;
    }

    // Inline HTML / SVG visual block (keep multi-line blocks intact even across blank lines)
    const htmlOpenMatch = /^<(div|figure|svg|section|details|table)(?=\s|>|\/)/i.exec(trimmed);
    if (htmlOpenMatch) {
      const tagName = htmlOpenMatch[1].toLowerCase();
      const openRe = new RegExp(`<${tagName}(?=\\s|>|\\/)[^>]*>`, 'gi');
      const closeRe = new RegExp(`</${tagName}\\s*>`, 'gi');
      const start = i;
      let depth = 0;
      while (i < lines.length) {
        const curLine = lines[i];
        const opens = curLine.match(openRe) || [];
        for (const tag of opens) {
          if (!/\/\s*>$/.test(tag)) depth += 1;
        }
        const closes = curLine.match(closeRe) || [];
        depth -= closes.length;
        i += 1;
        if (depth <= 0) break;
      }
      push('html', start, Math.min(i - 1, lines.length - 1));
      continue;
    }

    // Paragraph
    const start = i;
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s|>|```|~~~|\$\$|-{3,}|\*{3,}|_{3,}|[-*+]\s|\d+\.\s|<!--\s*USER_NOTES|<(?:div|figure|svg|section|details|table)(?=\s|>|\/))/i.test(
        lines[i].trim()
      ) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      i += 1;
    }
    push('paragraph', start, i - 1);
  }

  return blocks;
}

export function replaceBlockLines(
  body: string,
  startLine: number,
  endLine: number,
  nextBlockText: string
): string {
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const hadTrailingNewline = body.endsWith('\n');
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const replacementLines = String(nextBlockText || '').replace(/\r\n/g, '\n').split('\n');
  const safeStart = Math.max(0, Math.min(startLine, lines.length));
  const safeEnd = Math.max(safeStart, Math.min(endLine, lines.length - 1));
  const nextLines = [
    ...lines.slice(0, safeStart),
    ...replacementLines,
    ...lines.slice(safeEnd + 1),
  ];
  let joined = nextLines.join(eol);
  if (hadTrailingNewline && !joined.endsWith('\n')) {
    joined += eol;
  }
  return joined;
}

export function parseUnifiedDiffLines(diff: string): DiffLine[] {
  if (!diff || !diff.trim()) return [];
  return diff.replace(/\r\n/g, '\n').split('\n').map((text) => {
    if (text.startsWith('--- ') || text.startsWith('+++ ')) return { kind: 'meta', text };
    if (text.startsWith('@@ ')) return { kind: 'hunk', text };
    if (text.startsWith('+')) return { kind: 'add', text };
    if (text.startsWith('-')) return { kind: 'del', text };
    return { kind: 'ctx', text };
  });
}

export function appendNoteToBody(body: string, quote: string, note: string, stamp?: string): string {
  const cleanQuote = quote.trim().replace(/\s+/g, ' ').slice(0, 480);
  const cleanNote = note.trim();
  const ts = stamp || new Date().toISOString().slice(0, 16).replace('T', ' ');
  const entry = cleanNote
    ? `- [${ts}] > ${cleanQuote}\n  - 批注：${cleanNote}`
    : `- [${ts}] > ${cleanQuote}`;

  const markerRe = /(<!--\s*USER_NOTES_START\s*-->[\s\S]*?<!--\s*USER_NOTES_END\s*-->)/;
  if (markerRe.test(body)) {
    return body.replace(markerRe, (block) =>
      block.replace(/<!--\s*USER_NOTES_END\s*-->/, (endTag) => `\n${entry}\n${endTag}`)
    );
  }
  const headingRe = /(^##\s+个人批注与追问[\s\S]*?)(?=^##\s+|(?![\s\S]))/m;
  if (headingRe.test(body)) {
    return body.replace(headingRe, (sec) => `${sec.trimEnd()}\n${entry}\n`);
  }
  const sep = body.endsWith('\n') ? '\n' : '\n\n';
  return `${body}${sep}## 个人批注与追问\n<!-- USER_NOTES_START -->\n${entry}\n<!-- USER_NOTES_END -->\n`;
}

export function extractContext(body: string, selectedText: string, radius = 240): string {
  const needle = selectedText.trim();
  if (!needle) return '';
  const idx = body.indexOf(needle);
  if (idx === -1) return '';
  const start = Math.max(0, idx - radius);
  const end = Math.min(body.length, idx + needle.length + radius);
  return body.slice(start, end).trim();
}

export function findNearestHeadingInBody(body: string, selectedText: string): string {
  const needle = selectedText.trim();
  if (!needle) return '';
  const idx = body.indexOf(needle);
  if (idx === -1) return '';
  const before = body.slice(0, idx).split(/\r?\n/);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const m = before[i].match(/^(#{2,3})\s+(.+?)\s*$/);
    if (m) return m[2].trim();
  }
  return '';
}
