export type DocKind = 'managed' | 'template' | 'vault-note';

export type DocMeta = {
  docKind: DocKind;
  id: string;
  title: string;
  ingested: boolean;
  readStatus: 'unread' | 'reading' | 'read';
  reviewStatus: 'pending' | 'reviewed' | 'needs_revision';
  templateId: string;
  templateVersion: string;
  templateName: string;
  precision: string;
  domain: string;
  status: string;
  description: string;
  summaryFocus: string;
  searchDirections: string[];
  preferredSources: string[];
  tags: string[];
  sources: string[];
  sourceTitle: string;
  hasFrontmatter: boolean;
};

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;
const MARKER_RE = /(<!--\s*USER_NOTES_START\s*-->[\s\S]*?<!--\s*USER_NOTES_END\s*-->)/;
const HEADING_NOTES_RE = /(^##\s+个人批注与追问[\s\S]*?)(?=^##\s+|(?![\s\S]))/m;

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    try {
      if (trimmed.startsWith('"')) return JSON.parse(trimmed);
    } catch {
      // fall through
    }
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineArray(rawValue: string): string[] | null {
  const trimmed = rawValue.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
  } catch {
    // fallback simple comma split
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(',')
    .map((part) => stripQuotes(part))
    .filter(Boolean);
}

function parseFlatFields(yamlText: string): {
  scalars: Record<string, string>;
  arrays: Record<string, string[]>;
} {
  const scalars: Record<string, string> = {};
  const arrays: Record<string, string[]> = {};
  const lines = yamlText.split(/\r?\n/);
  let currentListKey = '';

  for (const line of lines) {
    const itemMatch = line.match(/^\s*-\s+(.+)$/);
    if (itemMatch && currentListKey) {
      if (!arrays[currentListKey]) arrays[currentListKey] = [];
      arrays[currentListKey].push(stripQuotes(itemMatch[1]));
      continue;
    }
    const kvMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kvMatch) {
      const key = kvMatch[1];
      const val = kvMatch[2] ?? '';
      currentListKey = '';
      if (!val.trim()) {
        currentListKey = key;
        arrays[key] = arrays[key] || [];
      } else {
        const inlineArr = parseInlineArray(val);
        if (inlineArr) {
          arrays[key] = inlineArr;
        } else {
          scalars[key] = stripQuotes(val);
        }
      }
    }
  }
  return { scalars, arrays };
}

export function splitDocFrontmatter(raw: string): {
  hasFrontmatter: boolean;
  frontmatterBlock: string;
  yamlText: string;
  body: string;
} {
  const match = raw.match(FM_RE);
  if (!match) {
    return {
      hasFrontmatter: false,
      frontmatterBlock: '',
      yamlText: '',
      body: raw,
    };
  }
  return {
    hasFrontmatter: true,
    frontmatterBlock: match[0],
    yamlText: match[1],
    body: raw.slice(match[0].length),
  };
}

/**
 * Rebuild full Markdown document replacing only the body while preserving
 * the exact YAML Frontmatter block verbatim (zero mutation to native notes).
 */
export function rebuildWithBody(raw: string, nextBody: string): string {
  const { hasFrontmatter, frontmatterBlock } = splitDocFrontmatter(raw);
  if (!hasFrontmatter) return nextBody;
  return `${frontmatterBlock}${nextBody}`;
}

export function parseDocMeta(raw: string): DocMeta {
  const { hasFrontmatter, yamlText, body } = splitDocFrontmatter(raw);
  const { scalars: fields, arrays } = hasFrontmatter
    ? parseFlatFields(yamlText)
    : { scalars: {}, arrays: {} };

  const id = fields.id || '';
  const templateId = fields.template_id || '';
  const docKind: DocKind = id ? 'managed' : templateId ? 'template' : 'vault-note';

  let title = '';
  if (docKind === 'template') {
    title = fields.name || fields.title || templateId || '提示词模板';
  } else {
    title = fields.title || '';
    if (!title) {
      const h1 = body.match(/^#\s+(.+?)\s*$/m);
      title = h1 ? h1[1].trim() : 'Obsidian 笔记';
    }
  }

  const readRaw = fields.read_status;
  const readStatus: DocMeta['readStatus'] =
    readRaw === 'reading' || readRaw === 'read' ? readRaw : 'unread';
  const reviewRaw = fields.review_status;
  const reviewStatus: DocMeta['reviewStatus'] =
    reviewRaw === 'reviewed' || reviewRaw === 'needs_revision' ? reviewRaw : 'pending';

  return {
    docKind,
    id,
    title,
    ingested: fields.ingested === 'true',
    readStatus,
    reviewStatus,
    templateId,
    templateVersion: fields.template_version || fields.version || '',
    templateName: fields.name || '',
    precision: fields.precision || '',
    domain: fields.domain || '',
    status: fields.status || 'active',
    description: fields.description || '',
    summaryFocus: fields.summary_focus || '',
    searchDirections: arrays.search_directions || [],
    preferredSources: arrays.preferred_sources || [],
    tags: arrays.tags || [],
    sources: arrays.sources || [],
    sourceTitle: fields.source_title || '',
    hasFrontmatter,
  };
}

function extractUserNotesSegment(text: string): { kind: 'marker' | 'heading'; content: string } | null {
  const m = text.match(MARKER_RE);
  if (m) return { kind: 'marker', content: m[1] };
  const h = text.match(HEADING_NOTES_RE);
  if (h) return { kind: 'heading', content: h[1].trimEnd() };
  return null;
}

/**
 * Three-way merge that prefers the latest outside document (e.g., an agent patch)
 * while preserving the user's concurrent edits to the protected USER_NOTES block.
 */
export function mergeMarkdownPreserveUserNotes(base: string, outside: string, mine: string): string {
  if (outside === base) return mine;
  if (mine === base) return outside;
  if (outside === mine) return outside;

  const baseNotes = extractUserNotesSegment(base);
  const mineNotes = extractUserNotesSegment(mine);
  const outsideNotes = extractUserNotesSegment(outside);

  const userChangedNotes =
    mineNotes !== null && (!baseNotes || mineNotes.content !== baseNotes.content);
  if (!userChangedNotes || !mineNotes) {
    return outside;
  }

  if (outsideNotes && outsideNotes.kind === 'marker' && mineNotes.kind === 'marker') {
    return outside.replace(MARKER_RE, () => mineNotes.content);
  }
  if (outsideNotes && outsideNotes.kind === 'heading' && mineNotes.kind === 'heading') {
    return outside.replace(HEADING_NOTES_RE, () => mineNotes.content);
  }
  if (outsideNotes && outsideNotes.kind === 'marker') {
    return outside.replace(MARKER_RE, () => mineNotes.content);
  }

  const sep = outside.endsWith('\n') ? '\n' : '\n\n';
  return `${outside}${sep}${mineNotes.content}\n`;
}

export function appendSelectionNote(raw: string, quote: string, note: string): string {
  const cleanQuote = quote.trim().replace(/\s+/g, ' ').slice(0, 500);
  const cleanNote = note.trim();
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const line = cleanNote
    ? `- [${stamp}] > ${cleanQuote}\n  - 批注：${cleanNote}`
    : `- [${stamp}] > ${cleanQuote}`;

  const markerMatch = raw.match(MARKER_RE);
  if (markerMatch) {
    const endTagRe = /<!--\s*USER_NOTES_END\s*-->/;
    return raw.replace(MARKER_RE, (block) =>
      block.replace(endTagRe, (endTag) => `\n${line}\n${endTag}`)
    );
  }

  const headingMatch = raw.match(HEADING_NOTES_RE);
  if (headingMatch) {
    return raw.replace(HEADING_NOTES_RE, (sec) => `${sec.trimEnd()}\n${line}\n`);
  }

  const sep = raw.endsWith('\n') ? '\n' : '\n\n';
  return `${raw}${sep}## 个人批注与追问\n<!-- USER_NOTES_START -->\n${line}\n<!-- USER_NOTES_END -->\n`;
}

export function extractSurroundingContext(raw: string, selectedText: string, radius = 240): string {
  const needle = selectedText.trim();
  if (!needle) return '';
  const body = splitDocFrontmatter(raw).body;
  const idx = body.indexOf(needle);
  if (idx === -1) return '';
  const start = Math.max(0, idx - radius);
  const end = Math.min(body.length, idx + needle.length + radius);
  return body.slice(start, end).trim();
}

export function findNearestHeading(raw: string, selectedText: string): string {
  const needle = selectedText.trim();
  if (!needle) return '';
  const body = splitDocFrontmatter(raw).body;
  const idx = body.indexOf(needle);
  if (idx === -1) return '';
  const before = body.slice(0, idx).split(/\r?\n/);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const m = before[i].match(/^(#{2,3})\s+(.+?)\s*$/);
    if (m) return m[2].trim();
  }
  return '';
}

export function startEditorSession() {
  if (!orca.document) {
    throw new Error('orca.document API is unavailable outside custom editor frames.');
  }
  return orca.document.session<string>({
    decode: (content) => (content.kind === 'text' ? content.text : ''),
    encode: (text) => ({ kind: 'text', text }),
    merge: (base, outside, mine) => mergeMarkdownPreserveUserNotes(base, outside, mine),
    debounceMs: 250,
  });
}
