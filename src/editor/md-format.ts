export type MdFormatKind =
  | 'bold'
  | 'italic'
  | 'highlight'
  | 'code'
  | 'strike'
  | 'wikilink'
  | 'link'
  | 'clear';

export type TextareaFormatResult = {
  value: string;
  selectionStart: number;
  selectionEnd: number;
  toggledOff: boolean;
};

export type BlockSelectionFormatResult =
  | { ok: true; nextRaw: string; toggledOff: boolean }
  | { ok: false; reason: 'empty' | 'multiline' | 'not_found' | 'ambiguous' };

type WrapperSpec = {
  before: string;
  after: string;
  placeholder: string;
};

const WRAPPERS: Record<Exclude<MdFormatKind, 'link' | 'clear'>, WrapperSpec> = {
  bold: { before: '**', after: '**', placeholder: '加粗文本' },
  italic: { before: '*', after: '*', placeholder: '斜体文本' },
  highlight: { before: '==', after: '==', placeholder: '重点内容' },
  code: { before: '`', after: '`', placeholder: 'code' },
  strike: { before: '~~', after: '~~', placeholder: '删除内容' },
  wikilink: { before: '[[', after: ']]', placeholder: '笔记标题' },
};

function stripInlineFormatting(text: string): string {
  let out = String(text || '');
  // Unwrap repeated inline pairs safely from outside in
  let prev = '';
  let guard = 0;
  while (out !== prev && guard < 6) {
    prev = out;
    guard += 1;
    out = out
      .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
      .replace(/==([^=\n]+?)==/g, '$1')
      .replace(/~~([^~\n]+?)~~/g, '$1')
      .replace(/`([^`\n]+?)`/g, '$1')
      .replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '$1')
      .replace(/\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, '$2')
      .replace(/\[\[([^\]\n]+)\]\]/g, '$1')
      .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1');
  }
  return out;
}

function isWrappedOutside(
  value: string,
  start: number,
  end: number,
  before: string,
  after: string
): boolean {
  if (start < before.length || end + after.length > value.length) return false;
  if (value.slice(start - before.length, start) !== before) return false;
  if (value.slice(end, end + after.length) !== after) return false;
  // Prevent treating **text** as *text* when checking single-asterisk italic
  if (before === '*' && after === '*') {
    const charBefore = start >= 2 ? value[start - 2] : '';
    const charAfter = end + 1 < value.length ? value[end + 1] : '';
    if (charBefore === '*' && charAfter === '*') return false;
  }
  return true;
}

function isWrappedInside(selected: string, before: string, after: string): boolean {
  if (selected.length <= before.length + after.length) return false;
  if (!selected.startsWith(before) || !selected.endsWith(after)) return false;
  if (before === '*' && after === '*') {
    if (selected.startsWith('**') && selected.endsWith('**')) return false;
  }
  return true;
}

/**
 * Apply or toggle a Markdown inline format inside a textarea value.
 */
export function applyTextareaFormat(
  value: string,
  selStart: number,
  selEnd: number,
  kind: MdFormatKind
): TextareaFormatResult {
  const start = Math.max(0, Math.min(selStart, value.length));
  const end = Math.max(start, Math.min(selEnd, value.length));
  const selected = value.slice(start, end);

  if (kind === 'clear') {
    // Also strip wrappers immediately surrounding the selection
    let extStart = start;
    let extEnd = end;
    for (const spec of Object.values(WRAPPERS)) {
      if (isWrappedOutside(value, extStart, extEnd, spec.before, spec.after)) {
        extStart -= spec.before.length;
        extEnd += spec.after.length;
      }
    }
    const cleaned = stripInlineFormatting(value.slice(extStart, extEnd));
    return {
      value: `${value.slice(0, extStart)}${cleaned}${value.slice(extEnd)}`,
      selectionStart: extStart,
      selectionEnd: extStart + cleaned.length,
      toggledOff: cleaned !== value.slice(extStart, extEnd),
    };
  }

  if (kind === 'link') {
    const label = selected || '链接文字';
    const url = 'https://';
    const inserted = `[${label}](${url})`;
    const urlStart = start + 1 + label.length + 2;
    return {
      value: `${value.slice(0, start)}${inserted}${value.slice(end)}`,
      selectionStart: urlStart,
      selectionEnd: urlStart + url.length,
      toggledOff: false,
    };
  }

  const spec = WRAPPERS[kind];
  if (selected && isWrappedOutside(value, start, end, spec.before, spec.after)) {
    const nextStart = start - spec.before.length;
    const nextValue = `${value.slice(0, nextStart)}${selected}${value.slice(end + spec.after.length)}`;
    return {
      value: nextValue,
      selectionStart: nextStart,
      selectionEnd: nextStart + selected.length,
      toggledOff: true,
    };
  }

  if (selected && isWrappedInside(selected, spec.before, spec.after)) {
    const inner = selected.slice(spec.before.length, selected.length - spec.after.length);
    const nextValue = `${value.slice(0, start)}${inner}${value.slice(end)}`;
    return {
      value: nextValue,
      selectionStart: start,
      selectionEnd: start + inner.length,
      toggledOff: true,
    };
  }

  const body = selected || spec.placeholder;
  const nextValue = `${value.slice(0, start)}${spec.before}${body}${spec.after}${value.slice(end)}`;
  const nextStart = start + spec.before.length;
  return {
    value: nextValue,
    selectionStart: nextStart,
    selectionEnd: nextStart + body.length,
    toggledOff: false,
  };
}

/**
 * Apply Tab / Shift+Tab 2-space indentation to the current line or multi-line selection.
 */
export function handleMarkdownTabIndent(
  value: string,
  selStart: number,
  selEnd: number,
  isShift: boolean
): { value: string; selectionStart: number; selectionEnd: number } {
  const lineStart = value.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const rawEnd = value.indexOf('\n', selEnd);
  const blockEnd = rawEnd === -1 ? value.length : rawEnd;
  const chunk = value.slice(lineStart, blockEnd);
  const lines = chunk.split('\n');

  let firstDelta = 0;
  let totalDelta = 0;
  const nextLines = lines.map((line, idx) => {
    if (isShift) {
      const m = /^ {1,2}|^\t/.exec(line);
      if (!m) return line;
      const removed = m[0].length;
      if (idx === 0) firstDelta = -removed;
      totalDelta -= removed;
      return line.slice(removed);
    }
    if (idx === 0) firstDelta = 2;
    totalDelta += 2;
    return `  ${line}`;
  });

  const nextValue = `${value.slice(0, lineStart)}${nextLines.join('\n')}${value.slice(blockEnd)}`;
  const nextStart = Math.max(lineStart, selStart + firstDelta);
  const nextEnd = Math.max(nextStart, selEnd + totalDelta);
  return { value: nextValue, selectionStart: nextStart, selectionEnd: nextEnd };
}

function normalizeAnchorHint(raw: string): string {
  return String(raw || '')
    .replace(/[*`=~[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    out.push(idx);
    from = idx + 1;
  }
  return out;
}

/**
 * Safely apply or toggle an inline Markdown format on a plain-text selection made in Reading Mode.
 * Uses surrounding context hints to disambiguate duplicate phrases and refuses ambiguous writes.
 */
export function applyFormatToBlockSelection(
  blockRaw: string,
  selectedPlain: string,
  kind: MdFormatKind,
  hintBefore = '',
  hintAfter = ''
): BlockSelectionFormatResult {
  const needle = String(selectedPlain || '').trim();
  if (!needle) return { ok: false, reason: 'empty' };
  if (needle.includes('\n')) return { ok: false, reason: 'multiline' };

  const hits = findAllOccurrences(blockRaw, needle);
  if (hits.length === 0) {
    return { ok: false, reason: 'not_found' };
  }

  let chosen = -1;
  if (hits.length === 1) {
    chosen = hits[0];
  } else {
    const normBefore = normalizeAnchorHint(hintBefore).slice(-14);
    const normAfter = normalizeAnchorHint(hintAfter).slice(0, 14);
    let bestScore = -1;
    let tied = false;

    for (const pos of hits) {
      const ctxBefore = normalizeAnchorHint(blockRaw.slice(Math.max(0, pos - 36), pos));
      const ctxAfter = normalizeAnchorHint(blockRaw.slice(pos + needle.length, pos + needle.length + 36));
      let score = 0;
      if (normBefore && ctxBefore.endsWith(normBefore)) score += normBefore.length + 4;
      else if (normBefore && ctxBefore.includes(normBefore.slice(-6))) score += 3;
      if (normAfter && ctxAfter.startsWith(normAfter)) score += normAfter.length + 4;
      else if (normAfter && ctxAfter.includes(normAfter.slice(0, 6))) score += 3;

      if (score > bestScore) {
        bestScore = score;
        chosen = pos;
        tied = false;
      } else if (score === bestScore) {
        tied = true;
      }
    }

    if (tied || bestScore <= 0) {
      return { ok: false, reason: 'ambiguous' };
    }
  }

  const applied = applyTextareaFormat(blockRaw, chosen, chosen + needle.length, kind);
  return {
    ok: true,
    nextRaw: applied.value,
    toggledOff: applied.toggledOff,
  };
}

export type KeyEventLike = {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
};

/**
 * Match standard Obsidian/Markdown keyboard shortcuts (Cmd on macOS, Ctrl on Win/Linux).
 */
export function matchMarkdownShortcut(ev: KeyEventLike): MdFormatKind | null {
  const mod = Boolean(ev.metaKey || ev.ctrlKey);
  if (!mod || ev.altKey) return null;
  const k = String(ev.key || '').toLowerCase();
  if (!ev.shiftKey) {
    if (k === 'b') return 'bold';
    if (k === 'i') return 'italic';
    if (k === 'e') return 'code';
    if (k === 'k') return 'link';
    if (k === 'l') return 'wikilink';
    return null;
  }
  if (k === 'h') return 'highlight';
  if (k === 'x') return 'strike';
  return null;
}

export const MD_FORMAT_LABELS: Record<MdFormatKind, string> = {
  bold: '加粗',
  italic: '斜体',
  highlight: '高亮',
  code: '行内代码',
  strike: '删除线',
  wikilink: '双链',
  link: '外部链接',
  clear: '清除格式',
};

export type UndoHistory<T> = {
  record(prevSnapshot: T): void;
  undo(currentSnapshot: T): T | null;
  redo(currentSnapshot: T): T | null;
  canUndo(): boolean;
  canRedo(): boolean;
  clearRedo(): void;
};

/**
 * Bounded document-level Undo / Redo stack for Reading Mode & block-commit actions.
 */
export function createUndoHistory<T>(maxEntries = 60): UndoHistory<T> {
  const undoStack: T[] = [];
  const redoStack: T[] = [];
  return {
    record(prevSnapshot: T) {
      if (undoStack.length > 0 && undoStack[undoStack.length - 1] === prevSnapshot) return;
      undoStack.push(prevSnapshot);
      if (undoStack.length > maxEntries) undoStack.shift();
      redoStack.length = 0;
    },
    undo(currentSnapshot: T): T | null {
      if (undoStack.length === 0) return null;
      const prev = undoStack.pop()!;
      redoStack.push(currentSnapshot);
      if (redoStack.length > maxEntries) redoStack.shift();
      return prev;
    },
    redo(currentSnapshot: T): T | null {
      if (redoStack.length === 0) return null;
      const next = redoStack.pop()!;
      undoStack.push(currentSnapshot);
      if (undoStack.length > maxEntries) undoStack.shift();
      return next;
    },
    canUndo() {
      return undoStack.length > 0;
    },
    canRedo() {
      return redoStack.length > 0;
    },
    clearRedo() {
      redoStack.length = 0;
    },
  };
}

/**
 * Match Undo (⌘Z / Ctrl+Z) and Redo (⇧⌘Z / Ctrl+Shift+Z / Ctrl+Y).
 */
export function matchUndoRedoShortcut(ev: KeyEventLike): 'undo' | 'redo' | null {
  const mod = Boolean(ev.metaKey || ev.ctrlKey);
  if (!mod || ev.altKey) return null;
  const k = String(ev.key || '').toLowerCase();
  if (k === 'z') {
    return ev.shiftKey ? 'redo' : 'undo';
  }
  if (k === 'y' && !ev.shiftKey && ev.ctrlKey && !ev.metaKey) {
    return 'redo';
  }
  return null;
}

/**
 * Update a textarea value via minimal-range execCommand('insertText') so browser native
 * Cmd/Ctrl+Z undo stack stays intact across both typing and Markdown shortcut edits.
 */
export function applyTextareaValuePreservingUndo(
  ta: HTMLTextAreaElement,
  nextValue: string,
  nextStart: number,
  nextEnd: number
): void {
  const oldVal = ta.value;
  if (oldVal === nextValue) {
    ta.focus();
    ta.setSelectionRange(nextStart, nextEnd);
    return;
  }

  // Compute minimal differing slice [prefix, oldVal.length - suffix]
  let prefix = 0;
  const minLen = Math.min(oldVal.length, nextValue.length);
  while (prefix < minLen && oldVal[prefix] === nextValue[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldVal[oldVal.length - 1 - suffix] === nextValue[nextValue.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const replaceEnd = oldVal.length - suffix;
  const inserted = nextValue.slice(prefix, nextValue.length - suffix);

  ta.focus();
  let appliedViaExec = false;
  try {
    if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
      ta.setSelectionRange(prefix, replaceEnd);
      const ok = document.execCommand('insertText', false, inserted);
      appliedViaExec = Boolean(ok && ta.value === nextValue);
    }
  } catch {
    appliedViaExec = false;
  }

  if (!appliedViaExec) {
    ta.value = nextValue;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  ta.setSelectionRange(nextStart, nextEnd);
}
