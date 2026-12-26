import {
  appendSelectionNote,
  extractSurroundingContext,
  findNearestHeading,
  parseDocMeta,
  rebuildWithBody,
  splitDocFrontmatter,
  startEditorSession,
  type DocMeta,
} from './sync.ts';
import {
  buildVaultLinkIndex,
  copyMarkdownAsRichText,
  createBlockFormatToolbar,
  renderRichBlock,
  type RichRenderOptions,
} from '../shared/md-renderer.ts';
import {
  parseMarkdownBlocks,
  parseUnifiedDiffLines,
  replaceBlockLines,
  type MarkdownBlock,
} from '../workbench/canvas.ts';
import {
  applyFormatToBlockSelection,
  applyTextareaFormat,
  applyTextareaValuePreservingUndo,
  createUndoHistory,
  handleMarkdownTabIndent,
  matchMarkdownShortcut,
  matchUndoRedoShortcut,
  MD_FORMAT_LABELS,
  type MdFormatKind,
} from './md-format.ts';
import type {
  EditorResolveContextOutput,
  PartialSourceOverlapItem,
  PendingPatchProposal,
} from '../protocol';

type EditorMode = 'review' | 'source';
type PopoverMode = 'refine' | 'ask';

type RefinePreset = {
  label: string;
  instruction?: string;
  kind: 'refine' | 'ask' | 'note';
};

const ARTICLE_PRESETS: RefinePreset[] = [
  { label: '精炼表达', instruction: '保持核心证据与数值不变，精炼这段表达，去除冗余套话。', kind: 'refine' },
  { label: '核查/补反例', instruction: '核查这段中的数据口径、推导前提，补充可能的反例、局限或边界条件。', kind: 'refine' },
  { label: '展开推导', instruction: '把这段背后的关键逻辑、假设条件或推导步骤展开说明得更清楚。', kind: 'refine' },
  { label: '加概念注解', instruction: '保持主线精炼，在合适位置补充 1 处 Obsidian `> [!note] 概念小贴士` 平实书面语解释关键术语。', kind: 'refine' },
  { label: '记入个人批注', kind: 'note' },
];

const ASK_PRESETS: RefinePreset[] = [
  { label: '大白话解释', instruction: '请用平实清晰的中文解释这段核心含义，举一个容易理解的例子。', kind: 'ask' },
  { label: '拆前提与漏洞', instruction: '这段结论依赖哪些隐含前提？在真实场景下最容易在哪些边界失效？', kind: 'ask' },
  { label: '对我有何启发', instruction: '结合这套方法，给我 2 条可以借鉴到实际工程或工作流里的具体启发。', kind: 'ask' },
];

const TEMPLATE_PRESETS: RefinePreset[] = [
  { label: '更聚焦初读', instruction: '让初读聚焦与核心问题更锋利、可验证，减少泛泛而谈。', kind: 'refine' },
  { label: '补扩展检索', instruction: '补充 1–2 条更具穿透力的扩展检索方向（如反例、消融、跨界案例）。', kind: 'refine' },
  { label: '精简约束', instruction: '删掉重复约束，保留最关键的硬要求，提高可执行性。', kind: 'refine' },
  { label: '强化反例核查', instruction: '强化证据分级与反例核查要求，避免顺着作者叙事下结论。', kind: 'refine' },
];

let currentMode: EditorMode = 'review';
let popoverMode: PopoverMode = 'refine';
let selectedText = '';
let selectionRect: DOMRect | null = null;
let lastReadingSelection: ReadingSelectionInfo | null = null;
let statusTimer: ReturnType<typeof setTimeout> | null = null;
let sessionRef: Awaited<ReturnType<typeof startEditorSession>> | null = null;
let liveCtx: EditorResolveContextOutput | null = null;
let editingBlockId: string | null = null;
let editingSelectNeedle = '';
let stripMode: 'none' | 'reanalyze' | 'vault-ask' = 'none';
let lintSummaryText = '';
let refreshCtxTimer: ReturnType<typeof setTimeout> | null = null;
let focusPingTimer: ReturnType<typeof setTimeout> | null = null;
let moreMenuOpen = false;
let ctxMenuOpen = false;
let verDiffOpen = false;
let verDiffFrom = '';
let verDiffTo = '';
let verDiffText = '';
const docHistory = createUndoHistory<string>(60);

function commitDocumentChange(nextRaw: string): void {
  if (!sessionRef) return;
  const prev = sessionRef.value;
  if (nextRaw === prev) return;
  docHistory.record(prev);
  sessionRef.change(nextRaw);
}

function performDocumentUndo(): boolean {
  if (!sessionRef || sessionRef.readOnly) return false;
  const prev = docHistory.undo(sessionRef.value);
  if (prev === null) {
    setBanner('info', '没有可撤销的操作');
    return false;
  }
  editingBlockId = null;
  editingSelectNeedle = '';
  sessionRef.change(prev);
  renderActiveView(prev);
  setBanner('info', '已撤销（按 ⇧⌘Z 可重做）');
  return true;
}

function performDocumentRedo(): boolean {
  if (!sessionRef || sessionRef.readOnly) return false;
  const next = docHistory.redo(sessionRef.value);
  if (next === null) {
    setBanner('info', '没有可重做的操作');
    return false;
  }
  editingBlockId = null;
  editingSelectNeedle = '';
  sessionRef.change(next);
  renderActiveView(next);
  setBanner('info', '已重做');
  return true;
}

function isCoarsePointer(): boolean {
  return window.matchMedia('(hover: none), (pointer: coarse)').matches;
}

function autoGrowTextarea(ta: HTMLTextAreaElement): void {
  ta.style.height = 'auto';
  const maxPx = Math.min(520, Math.max(220, Math.round(window.innerHeight * 0.62)));
  const target = Math.max(76, Math.min(ta.scrollHeight + 4, maxPx));
  ta.style.height = `${target}px`;
}

function bindMarkdownTextareaShortcuts(
  ta: HTMLTextAreaElement,
  onMutate?: () => void
): void {
  ta.addEventListener('keydown', (ev) => {
    if (ev.key === 'Tab') {
      ev.preventDefault();
      const start = ta.selectionStart ?? 0;
      const end = ta.selectionEnd ?? start;
      const next = handleMarkdownTabIndent(ta.value, start, end, ev.shiftKey);
      applyTextareaValuePreservingUndo(ta, next.value, next.selectionStart, next.selectionEnd);
      onMutate?.();
      return;
    }
    const fmt = matchMarkdownShortcut(ev);
    if (!fmt) return;
    ev.preventDefault();
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? start;
    const next = applyTextareaFormat(ta.value, start, end, fmt);
    applyTextareaValuePreservingUndo(ta, next.value, next.selectionStart, next.selectionEnd);
    onMutate?.();
  });
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

type BannerAction = {
  label: string;
  onClick: (btn: HTMLButtonElement) => void | Promise<void>;
  className?: string;
};

function formatPartialOverlapHint(overlaps?: PartialSourceOverlapItem[]): string {
  if (!Array.isArray(overlaps) || overlaps.length === 0) return '';
  const titles = overlaps
    .slice(0, 2)
    .map((o) => `《${o.title}》`)
    .join('、');
  const more = overlaps.length > 2 ? ` 等 ${overlaps.length} 篇` : '';
  return `（注：与 ${titles}${more} 共享部分参考来源）`;
}

function setBanner(
  kind: 'info' | 'success' | 'warning' | 'error',
  text: string,
  ttl = 5000,
  opts?: { dismissible?: boolean; actions?: BannerAction[] }
): void {
  const bar = document.getElementById('rr-banner');
  if (!bar) return;
  bar.className = `rr-banner rr-banner-${kind}`;
  bar.replaceChildren();
  bar.appendChild(el('span', 'rr-banner-text', text));
  const hasActions = Boolean(opts?.actions && opts.actions.length > 0);
  const dismissible = opts?.dismissible !== false;
  if (hasActions || dismissible) {
    const controls = el('div', 'rr-banner-controls');
    if (opts?.actions) {
      for (const action of opts.actions) {
        const btn = el('button', action.className || 'rr-banner-action', action.label);
        btn.type = 'button';
        btn.addEventListener('click', () => void action.onClick(btn));
        controls.appendChild(btn);
      }
    }
    if (dismissible) {
      const closeBtn = el('button', 'rr-banner-close', '×');
      closeBtn.type = 'button';
      closeBtn.title = '关闭提示';
      closeBtn.setAttribute('aria-label', '关闭提示');
      closeBtn.addEventListener('click', () => {
        if (statusTimer) {
          clearTimeout(statusTimer);
          statusTimer = null;
        }
        bar.hidden = true;
      });
      controls.appendChild(closeBtn);
    }
    bar.appendChild(controls);
  }
  bar.hidden = false;
  if (statusTimer) {
    clearTimeout(statusTimer);
    statusTimer = null;
  }
  if (ttl > 0) {
    statusTimer = setTimeout(() => {
      statusTimer = null;
      bar.hidden = true;
    }, ttl);
  }
}

function applyTheme(): void {
  const isLight = document.documentElement.classList.contains('light');
  document.documentElement.dataset.rrTheme = isLight ? 'light' : 'dark';
}

function getTheme(): 'light' | 'dark' {
  return document.documentElement.classList.contains('light') ? 'light' : 'dark';
}

function getEffectiveKind(meta: DocMeta): 'article' | 'template' | 'vault-note' {
  if (liveCtx?.kind === 'template' || meta.docKind === 'template') return 'template';
  if (liveCtx?.kind === 'article' || meta.docKind === 'managed') return 'article';
  return 'vault-note';
}

function buildVaultIndex(): Map<string, string> | undefined {
  if (!liveCtx?.vaultFiles || liveCtx.vaultFiles.length === 0) return undefined;
  return buildVaultLinkIndex(liveCtx.vaultFiles);
}

function setMoreMenuOpen(open: boolean): void {
  moreMenuOpen = open;
  const menu = document.getElementById('rr-more-menu');
  const btn = document.getElementById('rr-btn-more');
  if (menu) menu.hidden = !open;
  btn?.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function openLightbox(dataUrl: string, alt: string): void {
  const box = document.getElementById('rr-lightbox');
  const img = document.getElementById('rr-lightbox-img') as HTMLImageElement | null;
  const cap = document.getElementById('rr-lightbox-cap');
  if (!box || !img) return;
  img.src = dataUrl;
  img.alt = alt;
  if (cap) cap.textContent = alt || '';
  box.hidden = false;
}

function toggleTaskCheckbox(lineIndex: number, checked: boolean): void {
  if (!sessionRef || sessionRef.readOnly) return;
  const raw = sessionRef.value;
  const { body } = splitDocFrontmatter(raw);
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  if (lineIndex < 0 || lineIndex >= lines.length) return;
  const nextLine = checked
    ? lines[lineIndex].replace(/\[([ ])\]/, '[x]')
    : lines[lineIndex].replace(/\[([xX])\]/, '[ ]');
  if (nextLine === lines[lineIndex]) return;
  lines[lineIndex] = nextLine;
  const nextRaw = rebuildWithBody(raw, lines.join(eol));
  commitDocumentChange(nextRaw);
  renderActiveView(nextRaw);
}

function makeRichOptions(): RichRenderOptions {
  return {
    theme: getTheme(),
    vaultIndex: buildVaultIndex(),
    renderMermaidFn: (code, t) => orca.plugin.request('mermaid.render', { code, theme: t }),
    readAssetFn: (target) => orca.plugin.request('vault.readAsset', { target }),
    onOpenWikilink: (target, relPath) => {
      if (relPath) {
        void orca.plugin.request('editor.openTarget', { kind: 'vault-note', relPath });
      } else {
        setBanner('info', `Vault 中未找到对应笔记：[[${target}]]`);
      }
    },
    onToggleTask: (lineIdx, checked) => toggleTaskCheckbox(lineIdx, checked),
    onImageClick: (dataUrl, alt) => openLightbox(dataUrl, alt),
  };
}

function renderPropertiesCard(host: HTMLElement, meta: DocMeta): void {
  host.replaceChildren();
  const kind = getEffectiveKind(meta);
  if (kind === 'vault-note' && !meta.hasFrontmatter) return;

  const details = el('details', 'rr-props');
  const summary = el('summary');
  if (kind === 'template') {
    summary.appendChild(el('span', '', `提示词属性 · ${meta.templateId}@${meta.templateVersion || 'v1.0'}`));
    summary.appendChild(el('span', 'rr-badge', liveCtx?.template?.source === 'user' ? '用户目录' : '内置模板'));
  } else if (kind === 'article') {
    summary.appendChild(el('span', '', `研读元信息 · ${meta.id || '托管文档'}`));
    summary.appendChild(el('span', 'rr-badge', meta.templateId ? `${meta.templateId}@${meta.templateVersion || 'v1.0'}` : '未标模板'));
  } else {
    summary.appendChild(el('span', '', 'Frontmatter 属性（原生只读保护）'));
    summary.appendChild(el('span', 'rr-badge', 'Vault 原生'));
  }
  details.appendChild(summary);

  const grid = el('div', 'rr-props-grid');
  const addRow = (k: string, vals: string | string[]) => {
    const arr = Array.isArray(vals) ? vals.filter(Boolean) : vals ? [vals] : [];
    if (arr.length === 0) return;
    grid.appendChild(el('div', 'rr-props-k', k));
    const vWrap = el('div', 'rr-props-v');
    if (Array.isArray(vals)) {
      for (const item of arr) vWrap.appendChild(el('span', 'rr-badge', item));
    } else {
      vWrap.textContent = arr[0];
    }
    grid.appendChild(vWrap);
  };

  if (kind === 'template') {
    addRow('名称', liveCtx?.template?.name || meta.templateName || meta.title);
    addRow('精度定位', liveCtx?.template?.precision || meta.precision);
    addRow('领域', liveCtx?.template?.domain || meta.domain);
    addRow('初读聚焦', liveCtx?.template?.summaryFocus || meta.summaryFocus);
    addRow('扩展检索', liveCtx?.template?.searchDirections || meta.searchDirections);
    addRow('推荐来源', liveCtx?.template?.preferredSources || meta.preferredSources);
  } else if (kind === 'article') {
    addRow('原文题名', meta.sourceTitle);
    addRow('提示词', meta.templateId ? `${meta.templateId}@${meta.templateVersion || 'v1.0'}` : '');
    addRow('标签', meta.tags);
    addRow('来源', meta.sources);
    if (lintSummaryText) addRow('格式校验', lintSummaryText);
  } else {
    addRow('路径', liveCtx?.vaultNote?.relPath || '');
    addRow('标签', meta.tags);
  }

  if (grid.childElementCount > 0) {
    details.appendChild(grid);
    host.appendChild(details);
  }
}

function appendDiffLines(container: HTMLElement, diffText: string): void {
  const lines = parseUnifiedDiffLines(diffText || '');
  if (lines.length === 0) {
    container.appendChild(el('div', 'rr-diff-line rr-diff-meta', '（两个版本无文本差异）'));
    return;
  }
  for (const ln of lines) {
    const cls =
      ln.kind === 'add'
        ? 'rr-diff-line rr-diff-add'
        : ln.kind === 'del'
          ? 'rr-diff-line rr-diff-del'
          : ln.kind === 'hunk'
            ? 'rr-diff-line rr-diff-hunk'
            : ln.kind === 'meta'
              ? 'rr-diff-line rr-diff-meta'
              : 'rr-diff-line';
    container.appendChild(el('div', cls, ln.text || ' '));
  }
}

async function loadVersionDiff(templateId: string, fromVersion: string, toVersion: string): Promise<void> {
  verDiffFrom = fromVersion;
  verDiffTo = toVersion;
  const res = await orca.plugin.request('template.diff', {
    templateId,
    fromVersion,
    toVersion,
  });
  if (!res.ok) {
    setBanner('error', res.message || '版本对比失败');
    return;
  }
  verDiffText = res.diff || '';
  verDiffOpen = true;
  if (sessionRef) renderActiveView(sessionRef.value);
}

function renderVersionDiffCard(host: HTMLElement, meta: DocMeta): void {
  host.replaceChildren();
  const tpl = liveCtx?.template;
  if (!verDiffOpen || !tpl) return;
  const versions = tpl.allVersions || [tpl.version];

  const card = el('section', 'rr-diff-card');
  const head = el('div', 'rr-diff-head');
  head.appendChild(el('div', 'rr-diff-title', `版本差异对比 · ${tpl.templateId}`));

  const controls = el('div', 'rr-diff-actions');
  const fromSel = document.createElement('select');
  fromSel.className = 'rr-ver-select';
  fromSel.title = '选择基准旧版本';
  const toSel = document.createElement('select');
  toSel.className = 'rr-ver-select';
  toSel.title = '选择对比目标版本';
  for (const v of versions) {
    const o1 = el('option', '', v);
    o1.value = v;
    if (v === verDiffFrom) o1.selected = true;
    fromSel.appendChild(o1);
    const o2 = el('option', '', v);
    o2.value = v;
    if (v === verDiffTo) o2.selected = true;
    toSel.appendChild(o2);
  }
  const onChange = () => void loadVersionDiff(tpl.templateId, fromSel.value, toSel.value);
  fromSel.addEventListener('change', onChange);
  toSel.addEventListener('change', onChange);

  controls.appendChild(fromSel);
  controls.appendChild(el('span', 'rr-badge rr-badge-muted', '→'));
  controls.appendChild(toSel);

  const exitBtn = el('button', 'rr-ghost', '✕ 退出对比');
  exitBtn.addEventListener('click', () => {
    verDiffOpen = false;
    if (sessionRef) renderActiveView(sessionRef.value);
  });
  controls.appendChild(exitBtn);
  head.appendChild(controls);
  card.appendChild(head);

  const body = el('div', 'rr-diff-body is-full');
  appendDiffLines(body, verDiffText);
  card.appendChild(body);
  host.appendChild(card);
}

function renderDiffProposal(host: HTMLElement, meta: DocMeta): void {
  host.replaceChildren();
  const prop: PendingPatchProposal | null | undefined = liveCtx?.pendingProposal;
  if (!prop) return;

  const kind = getEffectiveKind(meta);
  const card = el('section', 'rr-diff-card');
  const head = el('div', 'rr-diff-head');
  const titleWrap = el('div');
  titleWrap.appendChild(
    el(
      'div',
      'rr-diff-title',
      kind === 'template'
        ? `待确认提示词修订（${prop.summary || prop.sectionHeading || 'Diff'}）`
        : `待确认修改提案（${prop.summary || prop.sectionHeading || 'Diff'}）`
    )
  );
  if (prop.conflict) {
    titleWrap.appendChild(el('div', 'rr-badge rr-badge-warn', '⚠ 检测到外部编辑冲突，请核对后再接受'));
  }
  head.appendChild(titleWrap);

  const btnRow = el('div', 'rr-diff-actions');
  if (kind === 'template' && liveCtx?.template) {
    const tpl = liveCtx.template;
    const applyOverwrite = el('button', 'rr-ok', '✓ 覆盖当前版');
    applyOverwrite.addEventListener('click', async () => {
      const res = await orca.plugin.request('template.acceptProposal', {
        templateId: tpl.templateId,
        version: tpl.version,
        mode: 'overwrite',
      });
      setBanner(res.ok ? 'success' : 'error', res.message || (res.ok ? '已应用提案' : '应用失败'));
      await refreshLiveContext();
    });
    const applyNewVer = el('button', 'rr-primary', '✓ 存为新版本');
    applyNewVer.addEventListener('click', async () => {
      const res = await orca.plugin.request('template.acceptProposal', {
        templateId: tpl.templateId,
        version: tpl.version,
        mode: 'new_version',
      });
      setBanner(res.ok ? 'success' : 'error', res.message || (res.ok ? '已存为新版本' : '应用失败'));
      await refreshLiveContext();
    });
    const rejectBtn = el('button', 'rr-danger', '✕ 拒绝');
    rejectBtn.addEventListener('click', async () => {
      const res = await orca.plugin.request('template.rejectProposal', {
        templateId: tpl.templateId,
        version: tpl.version,
      });
      setBanner(res.ok ? 'info' : 'error', res.message || '已拒绝提案');
      await refreshLiveContext();
    });
    btnRow.appendChild(applyOverwrite);
    btnRow.appendChild(applyNewVer);
    btnRow.appendChild(rejectBtn);
  } else if (meta.id) {
    const acceptBtn = el('button', 'rr-ok', '✓ 接受修改');
    acceptBtn.addEventListener('click', async () => {
      const res = await orca.plugin.request('article.acceptProposal', {
        id: meta.id,
        confirmConflict: Boolean(prop.conflict),
      });
      setBanner(res.ok ? 'success' : 'error', res.message || (res.ok ? '已接受修改' : '应用失败'));
      await refreshLiveContext();
    });
    const rejectBtn = el('button', 'rr-danger', '✕ 拒绝');
    rejectBtn.addEventListener('click', async () => {
      const res = await orca.plugin.request('article.rejectProposal', { id: meta.id });
      setBanner(res.ok ? 'info' : 'error', res.message || '已拒绝提案');
      await refreshLiveContext();
    });
    btnRow.appendChild(acceptBtn);
    btnRow.appendChild(rejectBtn);
  }
  head.appendChild(btnRow);
  card.appendChild(head);

  const body = el('div', 'rr-diff-body');
  appendDiffLines(body, prop.diff || '');
  card.appendChild(body);
  host.appendChild(card);
}

function updateToolbar(meta: DocMeta, overrides?: { ingested?: boolean; storageDir?: string }): void {
  const kind = getEffectiveKind(meta);
  const left = document.getElementById('rr-left-pills');
  const hf = document.getElementById('rr-hf-actions');
  const moreMenu = document.getElementById('rr-more-menu');
  if (!left || !hf || !moreMenu) return;

  left.replaceChildren();
  hf.replaceChildren();
  moreMenu.replaceChildren();

  const addMenuBtn = (label: string, title: string, onClick: () => void, disabled = false) => {
    const b = el('button', '', label);
    b.type = 'button';
    b.title = title;
    b.disabled = disabled;
    b.addEventListener('click', () => {
      setMoreMenuOpen(false);
      onClick();
    });
    moreMenu.appendChild(b);
  };

  if (kind === 'article' && meta.id) {
    const art = liveCtx?.article;
    const ingested = overrides?.ingested ?? (art ? art.ingested : meta.ingested);
    const storageDir = overrides?.storageDir ?? (art?.storageDir || '');
    const readStatus = art ? art.readStatus : meta.readStatus;
    const reviewStatus = art ? art.reviewStatus : meta.reviewStatus;

    const ingPill = el(
      'span',
      `rr-badge ${ingested ? 'rr-badge-ok' : 'rr-badge-draft'}`,
      ingested ? (storageDir ? `✓ 已入库 · ${storageDir}` : '✓ 已入库') : '📦 草稿'
    );
    ingPill.title = ingested
      ? storageDir
        ? `已正式归档入库到 Obsidian 目录「${storageDir}」`
        : '已正式归档入库到 Obsidian Vault'
      : '当前位于草稿箱，确认后点击右侧「入库」归档';
    left.appendChild(ingPill);

    const readBtn = el(
      'button',
      `rr-badge rr-badge-btn ${readStatus === 'read' ? 'rr-badge-ok' : 'rr-badge-accent'}`,
      readStatus === 'read' ? '✓ 已读' : readStatus === 'reading' ? '◑ 阅读中' : '○ 未读'
    );
    readBtn.type = 'button';
    readBtn.title = readStatus === 'read' ? '点击切换为「未读」（独立于审核态）' : '点击标记为「已读」（独立于审核态）';
    readBtn.addEventListener('click', async () => {
      const next = readStatus === 'read' ? 'unread' : 'read';
      const res = await orca.plugin.request('article.setStatus', { id: meta.id, readStatus: next });
      setBanner(res.ok ? 'success' : 'error', res.ok ? `已标为${next === 'read' ? '已读' : '未读'}` : res.message || '更新失败');
      await refreshLiveContext();
    });
    left.appendChild(readBtn);

    const revBtn = el(
      'button',
      `rr-badge rr-badge-btn ${reviewStatus === 'reviewed' ? 'rr-badge-ok' : 'rr-badge-warn'}`,
      reviewStatus === 'reviewed' ? '✓ 已审' : reviewStatus === 'needs_revision' ? '△ 待改' : '◎ 待审'
    );
    revBtn.type = 'button';
    revBtn.title = reviewStatus === 'reviewed' ? '点击切换为「待审」（独立于已读态）' : '点击标记为「已审」（独立于已读态）';
    revBtn.addEventListener('click', async () => {
      const next = reviewStatus === 'reviewed' ? 'pending' : 'reviewed';
      const res = await orca.plugin.request('article.setStatus', { id: meta.id, reviewStatus: next });
      setBanner(res.ok ? 'success' : 'error', res.ok ? `已标为${next === 'reviewed' ? '已审' : '待审'}` : res.message || '更新失败');
      await refreshLiveContext();
    });
    left.appendChild(revBtn);

    if (meta.templateId) {
      const tBadge = el('span', 'rr-badge rr-badge-muted', `${meta.templateId}@${meta.templateVersion || 'v1.0'}`);
      tBadge.title = '生成本文所用的提示词蓝图版本';
      left.appendChild(tBadge);
    }

    // High-frequency action: drafts show [入库至：dir ▾][📥 入库]; ingested articles show [在 Obsidian 中打开]
    if (!ingested) {
      const ig = el('span', 'rr-ingest-group');
      const igLabel = el('span', 'rr-ingest-label', '入库至：');
      const sel = document.createElement('select');
      sel.className = 'rr-dir-select';
      sel.title = '选择归档目标 Obsidian 目录';
      sel.setAttribute('aria-label', '归档目标目录');
      const defDir = liveCtx?.defaultDir || 'orca_文章解读';
      const dirs = Array.from(new Set([defDir, ...(liveCtx?.scanDirs || []), ...(liveCtx?.allDirs || [])]));
      for (const d of dirs) {
        const opt = el('option', '', d === defDir ? `${d}（默认）` : d);
        opt.value = d;
        if (d === defDir) opt.selected = true;
        sel.appendChild(opt);
      }
      const btnIngest = el('button', 'rr-primary', '📥 入库');
      btnIngest.type = 'button';
      btnIngest.title = '归档入库到所选 Obsidian 目录并自动清理同信源草稿';
      const runEditorIngest = async (
        targetDir: string,
        ingestOpts?: { allowDuplicate?: boolean; keepBoth?: boolean }
      ): Promise<boolean> => {
        let succeeded = false;
        sel.disabled = true;
        btnIngest.disabled = true;
        btnIngest.textContent = '入库中…';
        try {
          const res = await orca.plugin.request('article.ingest', {
            draftId: meta.id,
            targetDir,
            ...(ingestOpts?.allowDuplicate ? { allowDuplicate: true } : {}),
            ...(ingestOpts?.keepBoth ? { keepBoth: true } : {}),
          });
          if (res?.ok) {
            succeeded = true;
            const finalDir = res.article?.storageDir || targetDir;
            const finalId = res.article?.id || meta.id;
            if (liveCtx) {
              liveCtx = {
                ...liveCtx,
                article: res.article
                  ? res.article
                  : liveCtx.article
                    ? { ...liveCtx.article, id: finalId, ingested: true, isDraft: false, storageDir: finalDir }
                    : liveCtx.article,
              };
            }
            updateToolbar({ ...meta, id: finalId, ingested: true }, { ingested: true, storageDir: finalDir });
            const overlapNote = formatPartialOverlapHint(res.partialSourceOverlap);
            const okText = ingestOpts?.keepBoth
              ? `✓ 已保留两份并入库至「${finalDir}」${overlapNote}`
              : `✓ 已入库至「${finalDir}」（原草稿已清理）${overlapNote}`;
            setBanner('success', okText, 12000, { dismissible: true });
            try {
              await orca.plugin.request('editor.openTarget', { kind: 'article', id: finalId });
            } catch {
              // keep success state even if switching center editor tab fails
            }
            try {
              await refreshLiveContext();
            } catch {
              // keep optimistic ingested toolbar state and banner intact
            }
            return true;
          }
          if (res?.code === 'DUPLICATE_SOURCE') {
            const dupTitle = res.duplicateTitle || res.existing?.title || '';
            const conflictMsg = dupTitle
              ? `该主要来源已入库为《${dupTitle}》，默认不重复入库；如需保留两份可点击右侧按钮。`
              : res.error || res.message || '该主要来源已入库，默认不重复入库。';
            setBanner('warning', conflictMsg, 0, {
              dismissible: true,
              actions: [
                {
                  label: '仍保留两份入库',
                  onClick: async (retryBtn) => {
                    retryBtn.disabled = true;
                    retryBtn.textContent = '入库中…';
                    const ok = await runEditorIngest(targetDir, {
                      allowDuplicate: true,
                      keepBoth: true,
                    });
                    if (!ok) {
                      retryBtn.disabled = false;
                      retryBtn.textContent = '仍保留两份入库';
                    }
                  },
                },
              ],
            });
            return false;
          }
          const rawErr = res?.error || res?.message || '未知错误';
          const errMsg = rawErr.startsWith('入库失败') ? rawErr : `入库失败：${rawErr}`;
          setBanner('error', errMsg, 15000, { dismissible: true });
          return false;
        } catch (err) {
          setBanner(
            'error',
            `入库失败：${err instanceof Error ? err.message : String(err)}`,
            15000,
            { dismissible: true }
          );
          return false;
        } finally {
          if (!succeeded) {
            sel.disabled = false;
            btnIngest.disabled = false;
            btnIngest.textContent = '📥 入库';
          }
        }
      };
      btnIngest.addEventListener('click', () => {
        const targetDir = sel.value || defDir;
        void runEditorIngest(targetDir);
      });
      ig.appendChild(igLabel);
      ig.appendChild(sel);
      ig.appendChild(btnIngest);
      hf.appendChild(ig);
    } else {
      const btnOpenObsidian = el('button', 'rr-open-obsidian', '在 Obsidian 中打开');
      btnOpenObsidian.type = 'button';
      btnOpenObsidian.title = storageDir
        ? `在 Obsidian 中打开「${storageDir}」内的正式笔记`
        : '在 Obsidian 中打开这篇已入库笔记';
      btnOpenObsidian.addEventListener('click', async () => {
        btnOpenObsidian.disabled = true;
        try {
          const res = await orca.plugin.request('article.openInObsidian', { id: meta.id });
          setBanner(
            res?.ok ? 'success' : 'error',
            res?.message || (res?.ok ? '已在 Obsidian 中打开' : '打开 Obsidian 失败')
          );
        } catch (err) {
          setBanner('error', `打开 Obsidian 失败：${err instanceof Error ? err.message : String(err)}`);
        } finally {
          btnOpenObsidian.disabled = false;
        }
      });
      hf.appendChild(btnOpenObsidian);
    }

    addMenuBtn('✓ 校验格式', '检查 Frontmatter、公式、表格、双链与 Mermaid 合规性', () => {
      void (async () => {
        const res = await orca.plugin.request('article.lint', { id: meta.id });
        const errCnt = res.errors?.length || 0;
        const warnCnt = res.warnings?.length || 0;
        lintSummaryText = errCnt === 0 ? `✓ 通过（${warnCnt} 条提示）` : `✕ ${errCnt} 错误 / ${warnCnt} 提示`;
        setBanner(errCnt === 0 ? 'success' : 'warning', `格式校验：${lintSummaryText}`);
        if (sessionRef) renderActiveView(sessionRef.value);
      })();
    });
    addMenuBtn('↻ 换提示词重跑', '更换其他提示词蓝图重新分析本文', () => {
      stripMode = stripMode === 'reanalyze' ? 'none' : 'reanalyze';
      renderStrip(meta);
    });
    return;
  }

  if (kind === 'template') {
    const tpl = liveCtx?.template;
    const tid = tpl?.templateId || meta.templateId;
    const tver = tpl?.version || meta.templateVersion || 'v1.0';
    const versions = tpl?.allVersions || [tver];

    const kindBadge = el('span', 'rr-badge rr-badge-accent', '🧩 提示词');
    kindBadge.title = '提示词蓝图：存储在用户目录，不写入 Obsidian Vault';
    left.appendChild(kindBadge);

    if (tpl?.precision || meta.precision) {
      const pBadge = el('span', 'rr-badge rr-badge-draft', tpl?.precision || meta.precision);
      pBadge.title = '提示词分析精度定位';
      left.appendChild(pBadge);
    }

    if (versions.length >= 2) {
      const vSel = document.createElement('select');
      vSel.className = 'rr-ver-select';
      vSel.title = '切换查看该提示词的历史版本';
      for (const v of versions) {
        const o = el('option', '', v);
        o.value = v;
        if (v === tver) o.selected = true;
        vSel.appendChild(o);
      }
      vSel.addEventListener('change', () => {
        if (vSel.value && vSel.value !== tver) {
          void orca.plugin.request('editor.openTarget', {
            kind: 'template',
            templateId: tid,
            version: vSel.value,
          });
        }
      });
      left.appendChild(vSel);
    } else {
      const vBadge = el('span', 'rr-badge', tver);
      vBadge.title = '当前提示词版本号';
      left.appendChild(vBadge);
    }

    const srcBadge = el('span', 'rr-badge rr-badge-muted', tpl?.source === 'user' ? '用户' : '内置');
    srcBadge.title = tpl?.source === 'user' ? '保存在 ~/.research-reader/templates/' : '插件内置模板；保存时自动复制到用户目录';
    left.appendChild(srcBadge);

    if (tpl?.status === 'archived') {
      left.appendChild(el('span', 'rr-badge rr-badge-warn', '已归档'));
    }

    const btnDef = el(
      'button',
      tpl?.isDefault ? 'rr-ok' : '',
      tpl?.isDefault ? '★ 已默认' : '☆ 设默认'
    );
    btnDef.disabled = Boolean(tpl?.isDefault || (tpl && tpl.status !== 'active'));
    btnDef.title = tpl?.isDefault ? '当前已是默认提示词（已同步至对话框）' : '设为默认提示词并同步至对话框';
    btnDef.addEventListener('click', async () => {
      const res = await orca.plugin.request('template.setDefault', { templateId: tid, version: tver });
      setBanner(res.ok ? 'success' : 'error', res.message);
      await refreshLiveContext();
    });
    const btnSave = el('button', 'rr-primary', '💾 保存');
    btnSave.title = '保存当前版本（内置模板自动复制到用户目录，绝不修改只读原件）';
    btnSave.addEventListener('click', () => void saveTemplateFromEditor('overwrite'));
    hf.appendChild(btnDef);
    hf.appendChild(btnSave);

    addMenuBtn('＋ 存为新版本', '保留旧版并递增保存为新版本（如 v1.1）', () => {
      void saveTemplateFromEditor('new_version');
    });
    addMenuBtn('⎘ 复制副本', '以新名称复制为独立提示词模板', () => {
      void saveTemplateFromEditor('duplicate');
    });
    addMenuBtn(
      '⇄ 对比版本 Diff',
      versions.length >= 2 ? '在当前宽屏编辑区原地对比不同版本差异' : '当前模板仅 1 个版本，存为新版本后可对比',
      () => {
        const fromV = versions[Math.max(0, versions.length - 2)];
        const toV = versions[versions.length - 1];
        void loadVersionDiff(tid, fromV, toV);
      },
      versions.length < 2
    );
    moreMenu.appendChild(el('hr', 'rr-more-sep'));
    addMenuBtn(
      tpl?.status === 'archived' ? '↩ 恢复启用' : '🗄 归档',
      tpl?.status === 'archived' ? '将此提示词恢复为启用状态' : '归档此提示词（不再出现在默认推荐列表）',
      () => {
        void (async () => {
          const nextStatus = tpl?.status === 'archived' ? 'active' : 'archived';
          const res = await orca.plugin.request('template.setStatus', {
            templateId: tid,
            version: tver,
            status: nextStatus,
          });
          setBanner(res.ok ? 'success' : 'error', res.message || '操作失败');
          await refreshLiveContext();
        })();
      }
    );
    return;
  }

  // Native Vault note
  const relPath = liveCtx?.vaultNote?.relPath || '';
  const nativeBadge = el('span', 'rr-badge rr-badge-muted', '📝 Vault 原生');
  nativeBadge.title = 'Obsidian 原生笔记：仅编辑正文，绝不改动原有 Frontmatter';
  left.appendChild(nativeBadge);
  if (liveCtx?.vaultNote?.dir) {
    const dBadge = el('span', 'rr-badge', liveCtx.vaultNote.dir);
    dBadge.title = `所属目录：${liveCtx.vaultNote.relPath}`;
    left.appendChild(dBadge);
  }

  addMenuBtn('✦ 发给研读助手', '引用这篇笔记到左侧对话区继续分析或追问', () => {
    stripMode = stripMode === 'vault-ask' ? 'none' : 'vault-ask';
    renderStrip(meta);
  }, !relPath);
  addMenuBtn('📥 纳管进研读库', '无损补充研读三态 Frontmatter，纳入草稿/未读/待审统计', () => {
    void (async () => {
      const res = await orca.plugin.request('vault.adopt', { relPath });
      setBanner(res.ok ? 'success' : 'error', res.message || '纳管完成');
      await refreshLiveContext();
    })();
  }, !relPath);
}

function renderStrip(meta: DocMeta): void {
  const strip = document.getElementById('rr-strip');
  if (!strip) return;
  strip.replaceChildren();
  if (stripMode === 'none') {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;

  if (stripMode === 'reanalyze' && meta.id) {
    strip.appendChild(el('span', 'rr-badge rr-badge-accent', '选择提示词重跑'));
    const sel = document.createElement('select');
    const activeTpls = (liveCtx?.templates || []).filter((t) => t.status === 'active');
    for (const t of activeTpls) {
      const o = el('option', '', `${t.name} (${t.templateId}@${t.version})`);
      o.value = `${t.templateId}@@${t.version}`;
      if (t.templateId === meta.templateId && (!meta.templateVersion || t.version === meta.templateVersion)) {
        o.selected = true;
      }
      sel.appendChild(o);
    }
    const extraIn = el('input');
    extraIn.placeholder = '可选：补充关注点或额外检索方向…';
    const goBtn = el('button', 'rr-primary', '发送重跑');
    goBtn.addEventListener('click', async () => {
      const [tid, tver] = sel.value.split('@@');
      const res = await orca.plugin.request('article.reanalyze', {
        id: meta.id,
        templateId: tid,
        templateVersion: tver,
        extraDirection: extraIn.value.trim() || undefined,
      });
      stripMode = 'none';
      strip.hidden = true;
      setBanner(res.ok ? 'success' : 'warning', res.message);
    });
    const cancelBtn = el('button', 'rr-ghost', '取消');
    cancelBtn.addEventListener('click', () => {
      stripMode = 'none';
      strip.hidden = true;
    });
    strip.appendChild(sel);
    strip.appendChild(extraIn);
    strip.appendChild(goBtn);
    strip.appendChild(cancelBtn);
    return;
  }

  if (stripMode === 'vault-ask' && liveCtx?.vaultNote?.relPath) {
    const qIn = el('input');
    qIn.placeholder = '想让「研读助手」基于这篇 Obsidian 笔记做什么？（例如：提炼要点/查漏补缺）';
    const goBtn = el('button', 'rr-primary', '发送引用');
    goBtn.addEventListener('click', async () => {
      const res = await orca.plugin.request('vault.sendToBot', {
        relPath: liveCtx!.vaultNote!.relPath,
        instruction: qIn.value.trim() || '请结合这篇笔记给出结构化解读与可补充的研究方向。',
      });
      stripMode = 'none';
      strip.hidden = true;
      setBanner(res.ok ? 'success' : 'warning', res.message);
    });
    const cancelBtn = el('button', 'rr-ghost', '取消');
    cancelBtn.addEventListener('click', () => {
      stripMode = 'none';
      strip.hidden = true;
    });
    strip.appendChild(qIn);
    strip.appendChild(goBtn);
    strip.appendChild(cancelBtn);
  }
}

async function saveTemplateFromEditor(mode: 'overwrite' | 'new_version' | 'duplicate'): Promise<void> {
  if (!sessionRef) return;
  const meta = parseDocMeta(sessionRef.value);
  const tid = liveCtx?.template?.templateId || meta.templateId;
  const tver = liveCtx?.template?.version || meta.templateVersion || 'v1.0';
  if (!tid) {
    setBanner('warning', '未识别到 template_id，无法按模板保存。');
    return;
  }
  const res = await orca.plugin.request('template.saveRawFromEditor', {
    templateId: tid,
    version: tver,
    rawText: sessionRef.value,
    mode,
  });
  setBanner(res.ok ? 'success' : 'error', res.message || (res.ok ? '已保存提示词' : '保存失败'));
  if (res.ok) {
    await refreshLiveContext();
  }
}

function renderReviewBlocks(container: HTMLElement, raw: string, meta: DocMeta): void {
  container.replaceChildren();
  const { body } = splitDocFrontmatter(raw);
  const blocks = parseMarkdownBlocks(body);
  const richOpts = makeRichOptions();
  const kind = getEffectiveKind(meta);

  for (const blk of blocks) {
    const wrap = el('div', `rr-block${blk.protected ? ' is-protected' : ''}`);
    wrap.dataset.blockId = blk.id;
    wrap.dataset.blockKind = blk.kind;
    if (editingBlockId === blk.id && !sessionRef?.readOnly) {
      const editorBox = el('div', 'rr-block-editor');
      const ta = document.createElement('textarea');
      ta.value = blk.raw;
      let closed = false;
      const toolbar = createBlockFormatToolbar(ta, () => autoGrowTextarea(ta));
      bindMarkdownTextareaShortcuts(ta, () => autoGrowTextarea(ta));
      ta.addEventListener('input', () => autoGrowTextarea(ta));
      editorBox.appendChild(toolbar);
      editorBox.appendChild(ta);

      const foot = el('div', 'rr-block-editor-foot');
      foot.appendChild(el('span', 'rr-badge rr-badge-muted', '失焦/⌘Enter 自动保存 · Esc 取消 · ⌘B/⇧⌘H/⌘L 格式'));
      const btns = el('div', 'rr-right-actions');

      const commit = (silentIfUnchanged = false): string => {
        if (closed || !sessionRef) return sessionRef?.value || raw;
        closed = true;
        const latest = sessionRef.value;
        const changed = ta.value !== blk.raw;
        editingBlockId = null;
        editingSelectNeedle = '';
        if (!changed) {
          renderActiveView(latest);
          return latest;
        }
        const latestBody = splitDocFrontmatter(latest).body;
        const nextBody = replaceBlockLines(latestBody, blk.startLine, blk.endLine, ta.value);
        const nextRaw = rebuildWithBody(latest, nextBody);
        commitDocumentChange(nextRaw);
        renderActiveView(nextRaw);
        if (!silentIfUnchanged) {
          setBanner('success', kind === 'vault-note' ? '已保存修改（原 Frontmatter 未改动）' : '已保存段落修改');
        }
        return nextRaw;
      };

      const handoffBtn = el('button', 'rr-ghost', '✦ 转 AI 优化此块');
      handoffBtn.type = 'button';
      handoffBtn.addEventListener('mousedown', (ev) => ev.preventDefault());
      handoffBtn.addEventListener('click', () => {
        const draftVal = ta.value.trim();
        const rect = editorBox.getBoundingClientRect();
        const nextRaw = commit(true);
        if (!draftVal) return;
        popoverMode = 'refine';
        selectedText = draftVal;
        selectionRect = rect;
        updatePopover(parseDocMeta(nextRaw));
        const inputEl = document.getElementById('rr-refine-input') as HTMLInputElement | null;
        requestAnimationFrame(() => inputEl?.focus());
      });

      const cancelBtn = el('button', 'rr-ghost', '取消');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('mousedown', (ev) => ev.preventDefault());
      cancelBtn.addEventListener('click', () => {
        closed = true;
        editingBlockId = null;
        editingSelectNeedle = '';
        renderActiveView(sessionRef?.value || raw);
      });

      const saveBtn = el('button', 'rr-primary', '保存此块');
      saveBtn.type = 'button';
      saveBtn.addEventListener('mousedown', (ev) => ev.preventDefault());
      saveBtn.addEventListener('click', () => {
        commit(false);
      });

      ta.addEventListener('keydown', (ev) => {
        if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
          ev.preventDefault();
          commit(false);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          closed = true;
          editingBlockId = null;
          editingSelectNeedle = '';
          renderActiveView(sessionRef?.value || raw);
        }
      });

      // Seamless blur auto-save when focus truly leaves this block editor
      editorBox.addEventListener('focusout', () => {
        requestAnimationFrame(() => {
          if (closed) return;
          const active = document.activeElement;
          if (active && editorBox.contains(active)) return;
          if (ctxMenuOpen) return;
          commit(true);
        });
      });

      btns.appendChild(handoffBtn);
      btns.appendChild(cancelBtn);
      btns.appendChild(saveBtn);
      foot.appendChild(btns);
      editorBox.appendChild(foot);
      wrap.appendChild(editorBox);
      container.appendChild(wrap);
      requestAnimationFrame(() => {
        autoGrowTextarea(ta);
        ta.focus();
        if (editingSelectNeedle) {
          const idx = ta.value.indexOf(editingSelectNeedle);
          if (idx >= 0) {
            ta.setSelectionRange(idx, idx + editingSelectNeedle.length);
          }
          editingSelectNeedle = '';
        }
      });
      continue;
    }

    wrap.appendChild(renderRichBlock(blk, richOpts));

    const tools = el('div', 'rr-block-tools');
    if (blk.protected) {
      const pTag = el('span', 'rr-badge rr-badge-warn', '保护区');
      pTag.title = '个人批注保护区：默认只读不改';
      tools.appendChild(pTag);
    } else if (!sessionRef?.readOnly) {
      const editBtn = el('button', 'rr-block-btn', '✎');
      editBtn.type = 'button';
      editBtn.title = '就地编辑此块（失焦自动保存，支持 ⌘B/⇧⌘H/⌘L）';
      editBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeContextMenu();
        editingBlockId = blk.id;
        renderActiveView(sessionRef?.value || raw);
      });
      tools.appendChild(editBtn);

      const aiBtn = el('button', 'rr-block-btn', '✦');
      aiBtn.type = 'button';
      aiBtn.title = '对此块发起 AI 优化或追问';
      aiBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeContextMenu();
        popoverMode = 'refine';
        selectedText = blk.raw.trim();
        selectionRect = aiBtn.getBoundingClientRect();
        updatePopover(meta);
      });
      tools.appendChild(aiBtn);

      // Text-centric blocks support seamless double-click to edit; complex HTML/code/math stay protected
      const isDirectTextBlock =
        blk.kind === 'paragraph' ||
        blk.kind === 'heading' ||
        blk.kind === 'list' ||
        blk.kind === 'callout' ||
        blk.kind === 'table';
      if (isDirectTextBlock) {
        wrap.addEventListener('dblclick', () => {
          const sel = window.getSelection();
          if (sel && sel.toString().trim().length > 2) return;
          closeContextMenu();
          editingBlockId = blk.id;
          renderActiveView(sessionRef?.value || raw);
        });
      }
    }
    wrap.appendChild(tools);
    container.appendChild(wrap);
  }
}

function renderActiveView(raw: string): void {
  const meta = parseDocMeta(raw);
  updateToolbar(meta);

  const reviewWrap = document.getElementById('rr-review-wrap');
  const sourceWrap = document.getElementById('rr-source-wrap');
  const btnReview = document.getElementById('rr-mode-review');
  const btnSource = document.getElementById('rr-mode-source');

  if (reviewWrap) reviewWrap.hidden = currentMode !== 'review';
  if (sourceWrap) sourceWrap.hidden = currentMode !== 'source';

  for (const [btn, active] of [
    [btnReview, currentMode === 'review'],
    [btnSource, currentMode === 'source'],
  ] as const) {
    btn?.classList.toggle('active', active);
    btn?.setAttribute('aria-selected', active ? 'true' : 'false');
  }

  const { body } = splitDocFrontmatter(raw);
  if (currentMode === 'review') {
    const verHost = document.getElementById('rr-ver-diff-host');
    if (verHost) renderVersionDiffCard(verHost, meta);
    const diffHost = document.getElementById('rr-diff-host');
    if (diffHost) renderDiffProposal(diffHost, meta);
    const propsHost = document.getElementById('rr-review-props');
    if (propsHost) renderPropertiesCard(propsHost, meta);
    const content = document.getElementById('rr-review-content');
    if (content) {
      if (verDiffOpen) {
        content.replaceChildren();
      } else if (!body.trim()) {
        content.replaceChildren();
        const box = el('div', 'rr-banner rr-banner-info');
        box.style.margin = '12px 0';
        box.textContent = meta.hasFrontmatter
          ? '当前文档仅含 Frontmatter 元信息，正文为空；可切到 </> 查看字段，或在右上 ⋯ 菜单「发给研读助手」基于该笔记继续解读。'
          : '当前文档正文为空；可切到 </> 开始编写。';
        content.appendChild(box);
      } else {
        renderReviewBlocks(content, raw, meta);
      }
    }
  } else {
    const area = document.getElementById('rr-source-editor') as HTMLTextAreaElement | null;
    if (area && area.value !== raw) area.value = raw;
  }
}

function switchMode(mode: EditorMode): void {
  currentMode = mode;
  if (sessionRef) renderActiveView(sessionRef.value);
}

function populateQuickActions(meta: DocMeta): void {
  const quickBar = document.getElementById('rr-quick-actions');
  if (!quickBar) return;
  quickBar.replaceChildren();
  const kind = getEffectiveKind(meta);
  const presets =
    popoverMode === 'ask'
      ? ASK_PRESETS
      : kind === 'template'
        ? TEMPLATE_PRESETS
        : ARTICLE_PRESETS;
  for (const preset of presets) {
    if (preset.kind === 'note' && kind === 'template') continue;
    const btn = el('button', preset.kind === 'note' ? 'rr-chip rr-chip-note' : 'rr-chip', preset.label);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      if (preset.kind === 'note') {
        void saveQuickNote();
      } else if (preset.instruction) {
        void sendRefineInstruction(preset.instruction, preset.kind === 'ask' ? 'ask' : 'refine');
      }
    });
    quickBar.appendChild(btn);
  }
}

function syncPopoverModeUI(): void {
  const tabRefine = document.getElementById('rr-pop-mode-refine');
  const tabAsk = document.getElementById('rr-pop-mode-ask');
  const inputEl = document.getElementById('rr-refine-input') as HTMLInputElement | null;
  const sendBtn = document.getElementById('rr-send-refine');
  tabRefine?.classList.toggle('active', popoverMode === 'refine');
  tabRefine?.setAttribute('aria-selected', popoverMode === 'refine' ? 'true' : 'false');
  tabAsk?.classList.toggle('active', popoverMode === 'ask');
  tabAsk?.setAttribute('aria-selected', popoverMode === 'ask' ? 'true' : 'false');
  if (inputEl) {
    inputEl.placeholder =
      popoverMode === 'ask'
        ? '输入疑问（AI 仅解答不改原文），回车发送…'
        : '输入微调指令，回车发送…';
  }
  if (sendBtn) {
    sendBtn.textContent = popoverMode === 'ask' ? '追问' : '发送';
  }
}

function populatePopoverFormatRow(meta: DocMeta): void {
  const row = document.getElementById('rr-pop-fmt-row');
  if (!row) return;
  row.replaceChildren();
  if (!sessionRef || sessionRef.readOnly || currentMode !== 'review' || !lastReadingSelection) {
    row.hidden = true;
    return;
  }
  const blk = findBlockById(sessionRef.value, lastReadingSelection.blockId);
  if (!blk || blk.protected) {
    row.hidden = true;
    return;
  }
  row.hidden = false;
  const cachedSel = lastReadingSelection;
  const fmts: Array<{ label: string; kind: MdFormatKind }> = [
    { label: '== 高亮', kind: 'highlight' },
    { label: 'B 加粗', kind: 'bold' },
    { label: '` 代码', kind: 'code' },
    { label: '[[ 双链', kind: 'wikilink' },
    { label: '清格式', kind: 'clear' },
  ];
  for (const item of fmts) {
    const btn = el('button', 'rr-pop-fmt-btn', item.label);
    btn.type = 'button';
    btn.addEventListener('mousedown', (ev) => ev.preventDefault());
    btn.addEventListener('click', () => {
      const ok = applyReadingSelectionFormat(item.kind, cachedSel);
      if (ok) {
        selectedText = '';
        selectionRect = null;
        lastReadingSelection = null;
        const pop = document.getElementById('rr-popover');
        if (pop) pop.hidden = true;
      }
    });
    row.appendChild(btn);
  }
  if (docHistory.canUndo()) {
    const undoBtn = el('button', 'rr-pop-fmt-btn', '↶ 撤销');
    undoBtn.type = 'button';
    undoBtn.addEventListener('click', () => {
      performDocumentUndo();
      populatePopoverFormatRow(meta);
    });
    row.appendChild(undoBtn);
  }
}

function updatePopover(meta: DocMeta): void {
  const pop = document.getElementById('rr-popover');
  const quoteEl = document.getElementById('rr-selected-quote');
  const lenEl = document.getElementById('rr-selected-len');
  if (!pop || !quoteEl || !lenEl) return;

  if (!selectedText) {
    pop.hidden = true;
    return;
  }
  syncPopoverModeUI();
  populatePopoverFormatRow(meta);
  populateQuickActions(meta);
  const preview = selectedText.length > 140 ? `${selectedText.slice(0, 140)}…` : selectedText;
  lenEl.textContent =
    selectedText.length > 1200 ? `已选 ${selectedText.length} 字（建议 ≤1200 字）` : `已选 ${selectedText.length} 字`;
  quoteEl.textContent = preview;
  pop.hidden = false;

  if (selectionRect && !isCoarsePointer()) {
    const popW = Math.min(440, window.innerWidth - 24);
    const left = Math.max(12, Math.min(selectionRect.left, window.innerWidth - popW - 12));
    const preferTop = selectionRect.bottom + 10;
    const top =
      preferTop + 210 > window.innerHeight ? Math.max(12, selectionRect.top - 190) : preferTop;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }
}

function closeContextMenu(): void {
  ctxMenuOpen = false;
  const menu = document.getElementById('rr-ctx-menu');
  if (menu) {
    menu.hidden = true;
    menu.replaceChildren();
  }
}

type ReadingSelectionInfo = {
  text: string;
  rect: DOMRect | null;
  blockId: string | null;
  hintBefore: string;
  hintAfter: string;
};

function getActiveReadingSelection(): ReadingSelectionInfo | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const reviewRoot = document.getElementById('rr-review-content');
  if (!reviewRoot || !sel.anchorNode || !reviewRoot.contains(sel.anchorNode)) return null;
  const text = sel.toString().trim();
  if (!text) return null;

  const anchorEl =
    sel.anchorNode.nodeType === Node.ELEMENT_NODE
      ? (sel.anchorNode as HTMLElement)
      : sel.anchorNode.parentElement;
  const focusEl =
    sel.focusNode?.nodeType === Node.ELEMENT_NODE
      ? (sel.focusNode as HTMLElement)
      : sel.focusNode?.parentElement;
  const anchorBlock = anchorEl?.closest('.rr-block') as HTMLElement | null;
  const focusBlock = focusEl?.closest('.rr-block') as HTMLElement | null;
  const sameBlock = anchorBlock && focusBlock && anchorBlock === focusBlock ? anchorBlock : null;

  let hintBefore = '';
  let hintAfter = '';
  let rect: DOMRect | null = null;
  try {
    const range = sel.getRangeAt(0);
    rect = range.getBoundingClientRect();
    if (sameBlock) {
      const preRange = document.createRange();
      preRange.selectNodeContents(sameBlock);
      preRange.setEnd(range.startContainer, range.startOffset);
      hintBefore = preRange.toString().slice(-24);

      const postRange = document.createRange();
      postRange.selectNodeContents(sameBlock);
      postRange.setStart(range.endContainer, range.endOffset);
      hintAfter = postRange.toString().slice(0, 24);
    }
  } catch {
    // ignore range boundary edge cases
  }

  return {
    text,
    rect,
    blockId: sameBlock?.dataset.blockId || null,
    hintBefore,
    hintAfter,
  };
}

function findBlockById(raw: string, blockId: string | null): MarkdownBlock | null {
  if (!blockId) return null;
  const blocks = parseMarkdownBlocks(splitDocFrontmatter(raw).body);
  return blocks.find((b) => b.id === blockId) || null;
}

function applyReadingSelectionFormat(kind: MdFormatKind, selInfo?: ReadingSelectionInfo | null): boolean {
  if (!sessionRef || sessionRef.readOnly) {
    setBanner('warning', '当前文档为只读模式，无法修改格式。');
    return false;
  }
  const info = selInfo || getActiveReadingSelection();
  if (!info || !info.text) return false;

  const raw = sessionRef.value;
  const blk = findBlockById(raw, info.blockId);
  if (!blk) {
    setBanner('warning', '跨多个段落暂不支持直接套格式，请逐段修改或切到源码模式。');
    return false;
  }
  if (blk.protected) {
    setBanner('warning', '个人批注保护区不可直接套格式。');
    return false;
  }

  const res = applyFormatToBlockSelection(blk.raw, info.text, kind, info.hintBefore, info.hintAfter);
  if (!res.ok) {
    // Safe graceful fallback: open block editor and select the phrase for manual precision
    editingBlockId = blk.id;
    editingSelectNeedle = info.text.split('\n')[0] || '';
    renderActiveView(raw);
    setBanner(
      'info',
      res.reason === 'multiline'
        ? '选区跨多行，已展开当前块源码便于精确套格式。'
        : '选区含嵌套语法或重名，已展开当前块源码并定位。'
    );
    return true;
  }

  const body = splitDocFrontmatter(raw).body;
  const nextBody = replaceBlockLines(body, blk.startLine, blk.endLine, res.nextRaw);
  const nextRaw = rebuildWithBody(raw, nextBody);
  commitDocumentChange(nextRaw);
  window.getSelection()?.removeAllRanges();
  renderActiveView(nextRaw);
  const label = MD_FORMAT_LABELS[kind];
  setBanner('success', res.toggledOff ? `已取消${label}（⌘Z 可撤销）` : `已应用${label}（⌘Z 可撤销）`);
  return true;
}

function openObsidianContextMenu(ev: MouseEvent): void {
  if (!sessionRef || currentMode !== 'review') return;
  if (ev.shiftKey) return; // Hold Shift + Right-Click to keep OS native menu accessible
  const targetEl = ev.target instanceof HTMLElement ? ev.target : null;
  if (targetEl?.closest('textarea, input, .rr-block-editor')) return;

  const menu = document.getElementById('rr-ctx-menu');
  if (!menu) return;
  ev.preventDefault();
  closeContextMenu();

  const raw = sessionRef.value;
  const meta = parseDocMeta(raw);
  const docKind = getEffectiveKind(meta);
  const selInfo = getActiveReadingSelection();
  const blockEl = targetEl?.closest('.rr-block') as HTMLElement | null;
  const blk = findBlockById(raw, selInfo?.blockId || blockEl?.dataset.blockId || null);
  const canEditBlock = Boolean(blk && !blk.protected && !sessionRef.readOnly);
  const flipSubLeft = ev.clientX + 460 > window.innerWidth;

  const addSep = (parent: HTMLElement = menu) => {
    parent.appendChild(el('div', 'rr-ctx-sep'));
  };

  const addItem = (
    parent: HTMLElement,
    opts: {
      icon: string;
      label: string;
      kbd?: string;
      tone?: 'accent' | 'note';
      disabled?: boolean;
      onClick: () => void;
    }
  ) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `rr-ctx-item${opts.tone === 'accent' ? ' is-accent' : opts.tone === 'note' ? ' is-note' : ''}`;
    btn.disabled = Boolean(opts.disabled);
    const left = el('span', 'rr-ctx-item-left');
    left.appendChild(el('span', 'rr-ctx-icon', opts.icon));
    left.appendChild(el('span', '', opts.label));
    btn.appendChild(left);
    if (opts.kbd) btn.appendChild(el('span', 'rr-ctx-kbd', opts.kbd));
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeContextMenu();
      opts.onClick();
    });
    parent.appendChild(btn);
  };

  const addSubmenu = (icon: string, label: string, disabled = false): HTMLElement => {
    const wrap = el('div', `rr-ctx-sub-wrap${flipSubLeft ? ' flip-left' : ''}`);
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'rr-ctx-item';
    trigger.disabled = disabled;
    const left = el('span', 'rr-ctx-item-left');
    left.appendChild(el('span', 'rr-ctx-icon', icon));
    left.appendChild(el('span', '', label));
    trigger.appendChild(left);
    trigger.appendChild(el('span', 'rr-ctx-kbd', '▸'));
    trigger.addEventListener('mousedown', (e) => e.preventDefault());
    const sub = el('div', 'rr-ctx-sub');
    wrap.appendChild(trigger);
    wrap.appendChild(sub);
    menu.appendChild(wrap);
    return sub;
  };

  const openPopoverWith = (text: string, mode: PopoverMode, rect: DOMRect | null) => {
    popoverMode = mode;
    selectedText = text;
    selectionRect =
      rect ||
      ({
        left: ev.clientX,
        right: ev.clientX,
        top: ev.clientY,
        bottom: ev.clientY,
        width: 0,
        height: 0,
        x: ev.clientX,
        y: ev.clientY,
        toJSON: () => ({}),
      } as DOMRect);
    updatePopover(meta);
    const inputEl = document.getElementById('rr-refine-input') as HTMLInputElement | null;
    requestAnimationFrame(() => inputEl?.focus());
  };

  if (selInfo) {
    // Selection-scoped Obsidian-style context menu
    addItem(menu, {
      icon: '✦',
      label: 'AI 追问这段（不改原文）',
      tone: 'accent',
      onClick: () => openPopoverWith(selInfo.text, 'ask', selInfo.rect),
    });

    const refineSub = addSubmenu('✎', 'AI 优化这段');
    const presets = docKind === 'template' ? TEMPLATE_PRESETS : ARTICLE_PRESETS.filter((p) => p.kind === 'refine');
    for (const p of presets) {
      addItem(refineSub, {
        icon: '·',
        label: p.label,
        onClick: () => {
          selectedText = selInfo.text;
          if (p.instruction) void sendRefineInstruction(p.instruction, 'refine');
        },
      });
    }
    if (docKind !== 'template') {
      addItem(refineSub, {
        icon: '·',
        label: '转为信息图 / 小表',
        onClick: () => {
          selectedText = selInfo.text;
          void sendRefineInstruction(
            '将这段关键对比或机制改写为简洁的无脚本内联 HTML/SVG 信息图（或至多 1 张精简小表，数值列右对齐）。',
            'refine'
          );
        },
      });
    }
    addSep(refineSub);
    addItem(refineSub, {
      icon: '⌘',
      label: '自定义微调指令…',
      onClick: () => openPopoverWith(selInfo.text, 'refine', selInfo.rect),
    });

    if (docKind !== 'template') {
      addItem(menu, {
        icon: '📝',
        label: '记入个人批注',
        tone: 'note',
        onClick: () => {
          selectedText = selInfo.text;
          void saveQuickNote();
        },
      });
    }

    addSep();
    const fmtDisabled = !canEditBlock;
    addItem(menu, {
      icon: 'B',
      label: '加粗',
      kbd: '⌘B',
      disabled: fmtDisabled,
      onClick: () => applyReadingSelectionFormat('bold', selInfo),
    });
    addItem(menu, {
      icon: '==',
      label: '高亮',
      kbd: '⇧⌘H',
      disabled: fmtDisabled,
      onClick: () => applyReadingSelectionFormat('highlight', selInfo),
    });
    addItem(menu, {
      icon: '`',
      label: '行内代码',
      kbd: '⌘E',
      disabled: fmtDisabled,
      onClick: () => applyReadingSelectionFormat('code', selInfo),
    });
    addItem(menu, {
      icon: '[[',
      label: '转为双链',
      kbd: '⌘L',
      disabled: fmtDisabled,
      onClick: () => applyReadingSelectionFormat('wikilink', selInfo),
    });

    const moreFmt = addSubmenu('Aa', '更多格式', fmtDisabled);
    addItem(moreFmt, {
      icon: 'I',
      label: '斜体',
      kbd: '⌘I',
      disabled: fmtDisabled,
      onClick: () => applyReadingSelectionFormat('italic', selInfo),
    });
    addItem(moreFmt, {
      icon: 'S',
      label: '删除线',
      kbd: '⇧⌘X',
      disabled: fmtDisabled,
      onClick: () => applyReadingSelectionFormat('strike', selInfo),
    });
    addItem(moreFmt, {
      icon: '🔗',
      label: '转为外部链接',
      kbd: '⌘K',
      disabled: fmtDisabled,
      onClick: () => applyReadingSelectionFormat('link', selInfo),
    });
    addSep(moreFmt);
    addItem(moreFmt, {
      icon: '✕',
      label: '清除行内格式',
      disabled: fmtDisabled,
      onClick: () => applyReadingSelectionFormat('clear', selInfo),
    });

    addSep();
    addItem(menu, {
      icon: '✏',
      label: '编辑当前块源码',
      disabled: !canEditBlock,
      onClick: () => {
        if (!blk) return;
        editingBlockId = blk.id;
        editingSelectNeedle = selInfo.text.split('\n')[0] || '';
        renderActiveView(raw);
      },
    });
    addSep();
    addItem(menu, {
      icon: '⎘',
      label: '复制选中内容',
      kbd: '⌘C',
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(selInfo.text);
          setBanner('success', '已复制选中文本');
        } catch {
          setBanner('warning', '请按 ⌘C 复制选中文本');
        }
      },
    });
  } else {
    // Block-level context menu (no text selected)
    addItem(menu, {
      icon: '✏',
      label: '编辑当前块源码',
      disabled: !canEditBlock,
      onClick: () => {
        if (!blk) return;
        editingBlockId = blk.id;
        renderActiveView(raw);
      },
    });
    addItem(menu, {
      icon: '✦',
      label: 'AI 优化此块',
      tone: 'accent',
      disabled: !blk,
      onClick: () => {
        if (!blk) return;
        openPopoverWith(blk.raw.trim(), 'refine', blockEl?.getBoundingClientRect() || null);
      },
    });
    addItem(menu, {
      icon: '💬',
      label: 'AI 追问此块（不改原文）',
      tone: 'accent',
      disabled: !blk,
      onClick: () => {
        if (!blk) return;
        openPopoverWith(blk.raw.trim(), 'ask', blockEl?.getBoundingClientRect() || null);
      },
    });
    if (docKind !== 'template' && blk && !blk.protected) {
      addItem(menu, {
        icon: '📝',
        label: '摘录此块到个人批注',
        tone: 'note',
        onClick: () => {
          selectedText = blk.raw.trim();
          void saveQuickNote();
        },
      });
    }
    addSep();
    if (blk) {
      addItem(menu, {
        icon: '⎘',
        label: '复制此块 Markdown',
        onClick: async () => {
          try {
            await navigator.clipboard.writeText(blk.raw);
            setBanner('success', '已复制当前块 Markdown');
          } catch {
            setBanner('warning', '复制失败');
          }
        },
      });
    }
    addItem(menu, {
      icon: '📋',
      label: '带格式复制全文',
      onClick: async () => {
        const body = splitDocFrontmatter(raw).body;
        const container = document.getElementById('rr-review-content');
        const res = await copyMarkdownAsRichText(body, container);
        setBanner(res.ok ? 'success' : 'error', res.mode === 'rich' ? '已带格式复制全文' : '已复制 Markdown 全文');
      },
    });
  }

  if (!sessionRef.readOnly && (docHistory.canUndo() || docHistory.canRedo())) {
    addSep();
    if (docHistory.canUndo()) {
      addItem(menu, {
        icon: '↶',
        label: '撤销上一步',
        kbd: '⌘Z',
        onClick: () => {
          performDocumentUndo();
        },
      });
    }
    if (docHistory.canRedo()) {
      addItem(menu, {
        icon: '↷',
        label: '重做',
        kbd: '⇧⌘Z',
        onClick: () => {
          performDocumentRedo();
        },
      });
    }
  }

  menu.hidden = false;
  ctxMenuOpen = true;
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(ev.clientX, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(ev.clientY, window.innerHeight - rect.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function captureSelection(): void {
  if (!sessionRef) return;
  // On desktop (fine pointer), never auto-pop the heavy floating box on left-click select;
  // users use right-click / trackpad two-finger click or MD shortcuts cleanly without distraction.
  if (!isCoarsePointer()) return;
  const meta = parseDocMeta(sessionRef.value);
  if (currentMode === 'source') {
    const area = document.getElementById('rr-source-editor') as HTMLTextAreaElement | null;
    if (area && area.selectionEnd > area.selectionStart) {
      const picked = area.value.slice(area.selectionStart, area.selectionEnd).trim();
      if (picked) {
        popoverMode = 'refine';
        selectedText = picked;
        selectionRect = area.getBoundingClientRect();
        updatePopover(meta);
      }
    }
    return;
  }
  const selInfo = getActiveReadingSelection();
  if (!selInfo) return;
  popoverMode = 'refine';
  lastReadingSelection = selInfo;
  selectedText = selInfo.text;
  selectionRect = selInfo.rect;
  updatePopover(meta);
}

async function sendRefineInstruction(
  instruction: string,
  mode: PopoverMode = popoverMode
): Promise<void> {
  if (!sessionRef) return;
  const quote = selectedText.trim();
  const cleanInstr = instruction.trim();
  if (!quote) {
    setBanner('warning', mode === 'ask' ? '请先划选需要追问的段落。' : '请先划选需要微调的段落。');
    return;
  }
  if (!cleanInstr) {
    setBanner('warning', mode === 'ask' ? '请输入你的疑问，或点击快捷追问。' : '请输入微调指令，或点击快捷动作。');
    return;
  }
  const finalInstr =
    mode === 'ask'
      ? `【仅追问解答｜请针对所选片段直接用平实中文答疑，暂不要修改原文或生成 patch】\n${cleanInstr}`
      : cleanInstr;
  const raw = sessionRef.value;
  const meta = parseDocMeta(raw);
  const kind = getEffectiveKind(meta);
  const sectionHeading = findNearestHeading(raw, quote);
  const surroundingContext = extractSurroundingContext(raw, quote);

  setBanner('info', mode === 'ask' ? '正在向「研读助手」发送追问…' : '正在发送给「研读助手」Bot…');
  try {
    let ok = false;
    let msg = '';
    if (kind === 'template') {
      const tid = liveCtx?.template?.templateId || meta.templateId;
      const tver = liveCtx?.template?.version || meta.templateVersion || 'v1.0';
      const res = await orca.plugin.request('template.refineSelection', {
        templateId: tid,
        version: tver,
        selectedText: quote,
        instruction: finalInstr,
        surroundingContext,
        sectionHeading,
      });
      ok = res.ok;
      msg = res.message;
    } else if (kind === 'vault-note' && liveCtx?.vaultNote?.relPath) {
      const res = await orca.plugin.request('vault.sendToBot', {
        relPath: liveCtx.vaultNote.relPath,
        selectedText: quote,
        instruction: finalInstr,
      });
      ok = res.ok;
      msg = res.message;
    } else {
      const res = await orca.plugin.request('article.refineSelection', {
        id: meta.id || undefined,
        title: meta.title,
        selectedText: quote,
        instruction: finalInstr,
        surroundingContext,
        sectionHeading,
      });
      ok = res.ok;
      msg = res.message;
    }
    if (ok) {
      const inputEl = document.getElementById('rr-refine-input') as HTMLInputElement | null;
      if (inputEl) inputEl.value = '';
      selectedText = '';
      selectionRect = null;
      const pop = document.getElementById('rr-popover');
      if (pop) pop.hidden = true;
      setBanner(
        'success',
        msg ||
          (mode === 'ask'
            ? '已发送只读追问至研读助手，请在左侧对话查看解答（原文未改动）。'
            : '已发送至研读助手，提案生成后会在此处原地显示红绿 Diff。')
      );
    } else {
      setBanner('error', `发送失败：${msg}`);
    }
  } catch (err) {
    setBanner('error', `发送异常：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function saveQuickNote(): Promise<void> {
  if (!sessionRef || !selectedText.trim()) return;
  const inputEl = document.getElementById('rr-refine-input') as HTMLInputElement | null;
  const noteText = inputEl?.value.trim() || '';
  const updated = appendSelectionNote(sessionRef.value, selectedText, noteText);
  commitDocumentChange(updated);
  if (inputEl) inputEl.value = '';
  selectedText = '';
  selectionRect = null;
  const pop = document.getElementById('rr-popover');
  if (pop) pop.hidden = true;
  renderActiveView(updated);
  setBanner('success', '已将划词引用追加到文末「个人批注与追问」保护区。');
}

function notifyActiveTargetFocused(): void {
  if (!liveCtx || liveCtx.kind === 'unknown') return;
  if (focusPingTimer) clearTimeout(focusPingTimer);
  focusPingTimer = setTimeout(() => {
    focusPingTimer = null;
    if (!liveCtx || liveCtx.kind === 'unknown') return;
    if (liveCtx.kind === 'article' && liveCtx.article) {
      void orca.plugin.request('editor.notifyFocused', {
        kind: 'article',
        id: liveCtx.article.id,
        relPath: liveCtx.article.relPath || '',
        templateId: liveCtx.article.templateId || '',
        templateVersion: liveCtx.article.templateVersion || '',
        title: liveCtx.article.title,
        filePath: liveCtx.article.filePath,
      });
    } else if (liveCtx.kind === 'template' && liveCtx.template) {
      void orca.plugin.request('editor.notifyFocused', {
        kind: 'template',
        templateId: liveCtx.template.templateId,
        templateVersion: liveCtx.template.version,
        title: liveCtx.template.name,
        filePath: liveCtx.template.filePath,
      });
    } else if (liveCtx.kind === 'vault-note' && liveCtx.vaultNote) {
      void orca.plugin.request('editor.notifyFocused', {
        kind: 'vault-note',
        relPath: liveCtx.vaultNote.relPath,
        title: liveCtx.vaultNote.title,
      });
    }
  }, 150);
}

async function refreshLiveContext(): Promise<void> {
  if (!sessionRef) return;
  try {
    const ctx = await orca.plugin.request('editor.resolveContext', { rawText: sessionRef.value });
    if (ctx.ok) {
      liveCtx = ctx;
      renderActiveView(sessionRef.value);
    }
  } catch {
    // keep Frontmatter-parsed fallback state
  }
}

async function bootstrap(): Promise<void> {
  applyTheme();
  orca.on('theme', () => {
    applyTheme();
    if (sessionRef) renderActiveView(sessionRef.value);
  });

  document.getElementById('rr-mode-review')?.addEventListener('click', () => switchMode('review'));
  document.getElementById('rr-mode-source')?.addEventListener('click', () => switchMode('source'));

  document.getElementById('rr-btn-copy-rich')?.addEventListener('click', async () => {
    if (!sessionRef) return;
    const body = splitDocFrontmatter(sessionRef.value).body;
    const container = document.getElementById('rr-review-content');
    const res = await copyMarkdownAsRichText(body, container);
    setBanner(
      res.ok ? 'success' : 'error',
      res.mode === 'rich'
        ? '已带格式复制（可直接粘贴至飞书 / Notion / Word）'
        : res.ok
          ? '已复制 Markdown 纯文本'
          : '复制失败'
    );
  });

  document.getElementById('rr-btn-more')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setMoreMenuOpen(!moreMenuOpen);
  });
  document.addEventListener('click', (ev) => {
    if (!moreMenuOpen) return;
    const wrap = document.querySelector('.rr-more-wrap');
    if (wrap && ev.target instanceof Node && wrap.contains(ev.target)) return;
    setMoreMenuOpen(false);
  });

  document.getElementById('rr-clear-selection')?.addEventListener('click', () => {
    selectedText = '';
    selectionRect = null;
    lastReadingSelection = null;
    window.getSelection()?.removeAllRanges();
    const pop = document.getElementById('rr-popover');
    if (pop) pop.hidden = true;
  });

  document.getElementById('rr-pop-mode-refine')?.addEventListener('click', () => {
    popoverMode = 'refine';
    if (sessionRef) updatePopover(parseDocMeta(sessionRef.value));
  });
  document.getElementById('rr-pop-mode-ask')?.addEventListener('click', () => {
    popoverMode = 'ask';
    if (sessionRef) updatePopover(parseDocMeta(sessionRef.value));
  });

  const refineInput = document.getElementById('rr-refine-input') as HTMLInputElement | null;
  document.getElementById('rr-send-refine')?.addEventListener('click', () => {
    void sendRefineInstruction(refineInput?.value || '', popoverMode);
  });
  refineInput?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void sendRefineInstruction(refineInput.value, popoverMode);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      selectedText = '';
      selectionRect = null;
      const pop = document.getElementById('rr-popover');
      if (pop) pop.hidden = true;
    }
  });

  const reviewRoot = document.getElementById('rr-review-content');
  reviewRoot?.addEventListener('mouseup', () => {
    setTimeout(captureSelection, 20);
  });
  reviewRoot?.addEventListener('contextmenu', (ev) => {
    openObsidianContextMenu(ev);
  });

  // Dismiss context menu on outside click, scroll, blur, or Escape
  document.addEventListener('click', (ev) => {
    if (!ctxMenuOpen) return;
    const menu = document.getElementById('rr-ctx-menu');
    if (menu && ev.target instanceof Node && menu.contains(ev.target)) return;
    closeContextMenu();
  });
  document.getElementById('rr-review-wrap')?.addEventListener('scroll', () => {
    if (ctxMenuOpen) closeContextMenu();
  });
  window.addEventListener('blur', () => {
    if (ctxMenuOpen) closeContextMenu();
  });

  // Global Reading-Mode Undo/Redo (⌘Z / ⇧⌘Z) & Markdown shortcuts (⌘B, ⌘I, ⇧⌘H, ⌘E, ⇧⌘X, ⌘L, ⌘K)
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && ctxMenuOpen) {
      ev.preventDefault();
      closeContextMenu();
      return;
    }
    if (currentMode !== 'review' || !sessionRef || sessionRef.readOnly) return;
    const active = document.activeElement;
    if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || (active as HTMLElement).isContentEditable)) {
      return;
    }
    const undoRedo = matchUndoRedoShortcut(ev);
    if (undoRedo) {
      ev.preventDefault();
      closeContextMenu();
      if (undoRedo === 'undo') performDocumentUndo();
      else performDocumentRedo();
      return;
    }
    const fmt = matchMarkdownShortcut(ev);
    if (!fmt) return;
    const selInfo = getActiveReadingSelection();
    if (!selInfo) return;
    ev.preventDefault();
    closeContextMenu();
    applyReadingSelectionFormat(fmt, selInfo);
  });

  const sourceArea = document.getElementById('rr-source-editor') as HTMLTextAreaElement | null;
  sourceArea?.addEventListener('mouseup', () => setTimeout(captureSelection, 20));
  if (sourceArea) {
    bindMarkdownTextareaShortcuts(sourceArea);
  }
  sourceArea?.addEventListener('input', () => {
    if (sessionRef && !sessionRef.readOnly && sourceArea) {
      sessionRef.change(sourceArea.value);
      updateToolbar(parseDocMeta(sourceArea.value));
    }
  });

  document.getElementById('rr-lightbox')?.addEventListener('click', () => {
    const box = document.getElementById('rr-lightbox');
    if (box) box.hidden = true;
  });

  window.addEventListener('focus', () => notifyActiveTargetFocused());

  orca.on('library.changed', () => {
    if (refreshCtxTimer) clearTimeout(refreshCtxTimer);
    refreshCtxTimer = setTimeout(() => {
      refreshCtxTimer = null;
      void refreshLiveContext();
    }, 300);
  });

  try {
    sessionRef = await startEditorSession();
    renderActiveView(sessionRef.value);
    if (sourceArea) sourceArea.readOnly = sessionRef.readOnly;
    sessionRef.onReplace((next) => {
      docHistory.clearRedo();
      editingBlockId = null;
      editingSelectNeedle = '';
      renderActiveView(next);
      setBanner('info', '检测到外部更新，已合并（个人批注保护区已保留）。');
      void refreshLiveContext();
    });
    await refreshLiveContext();
  } catch (err) {
    setBanner('error', `无法初始化研读审阅器：${err instanceof Error ? err.message : String(err)}`);
  }
}

void bootstrap();
