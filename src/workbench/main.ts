import type {
  ArticleRecord,
  ArticleSectionItem,
  AttachmentMode,
  FileSyncConfig,
  LibrarySnapshot,
  LintResult,
  PartialSourceOverlapItem,
  PendingPatchProposal,
  ReadStatus,
  ResearchDepth,
  ResearchSourceItem,
  ResearchStage,
  ReviewStatus,
  SourceKind,
  SourceTriggerMode,
  SyncDirection,
  TemplateListItem,
  VaultFileEntry,
  WorkspaceHostConfig,
} from '../protocol';
import {
  appendNoteToBody,
  extractContext,
  findNearestHeadingInBody,
  parseMarkdownBlocks,
  parseUnifiedDiffLines,
  replaceBlockLines,
  type MarkdownBlock,
} from './canvas.ts';
import {
  buildVaultLinkIndex,
  copyMarkdownAsRichText,
  createBlockFormatToolbar,
  renderRichBlock,
  type RichRenderOptions,
} from '../shared/md-renderer.ts';
import {
  computeKeyboardInset,
  isTapGesture,
  normalizeLayoutPreference,
  resolveMobileMode,
  type LayoutPreference,
} from './layout.ts';

type ViewMode = 'home' | 'canvas';
type HomeTab = 'library' | 'templates' | 'sources';
type CanvasMode = 'review' | 'source';
type TemplateFilter = 'active' | 'all' | 'archived';

interface TemplateEditorDraft {
  mode: 'create' | 'edit';
  baseVersion: string;
  templateId: string;
  name: string;
  precision: string;
  domain: string;
  description: string;
  summaryFocus: string;
  searchDirectionsText: string;
  preferredSources: string[];
  matchKeywordsText: string;
  content: string;
  changelog: string;
  saveMode: 'overwrite' | 'new_version';
  newVersion: string;
}

interface SourceFormDraft {
  editingId: string;
  kind: 'site_whitelist' | 'mcp' | 'http' | 'local_dir';
  name: string;
  stage: ResearchStage;
  triggerMode: SourceTriggerMode;
  domainsText: string;
  endpoint: string;
  envVar: string;
  setupHint: string;
  localPath: string;
  roleSummary: string;
}

const PRECISION_OPTIONS = ['速览级', '硬核级', '工程级', '核查级', '调研级', '综合级', '创作级', '精读级'];

function precisionBadgeClass(precision?: string): string {
  const p = String(precision || '');
  if (p.includes('速览')) return 'prec-fast';
  if (p.includes('硬核')) return 'prec-hard';
  if (p.includes('工程')) return 'prec-eng';
  if (p.includes('核查')) return 'prec-check';
  if (p.includes('调研')) return 'prec-research';
  if (p.includes('综合')) return 'prec-cross';
  if (p.includes('创作')) return 'prec-creative';
  return 'accent';
}

function defaultTemplateBodyScaffold(name: string): string {
  return `# 模板：${name || '自定义研究模板'}\n\n> 继承关系：强制继承 \`kit/core/base-pipeline.md\` 与 \`kit/core/personal-style.md\`。\n\n## 初读总结与扩展检索蓝图\n\n- **初读总结方向**：...\n- **扩展检索方向**：...\n\n## 标准输出骨架\n\n\`\`\`markdown\n# <标题>\n\n> [!summary] 核心判断\n> ...\n\n## 1. 核心发现与证据表\n\n## 2. 边界与反例\n\n## 3. 证据溯源表\n\n<!-- USER_NOTES_START -->\n## 个人批注与追问\n\n- \n<!-- USER_NOTES_END -->\n\`\`\`\n`;
}

function emptySourceForm(kind: SourceFormDraft['kind'] = 'site_whitelist'): SourceFormDraft {
  return {
    editingId: '',
    kind,
    name: '',
    stage: kind === 'local_dir' ? 'private_custom' : 'web_deep',
    triggerMode: 'always',
    domainsText: '',
    endpoint: '',
    envVar: '',
    setupHint: '',
    localPath: '',
    roleSummary: '',
  };
}

type BannerAction = {
  label: string;
  onClick: (btn: HTMLButtonElement) => void | Promise<void>;
  variant?: 'default' | 'primary';
};

type BannerState = {
  tone: 'ok' | 'warn' | 'err' | 'accent';
  text: string;
  actions?: BannerAction[];
  persistent?: boolean;
};

const QUICK_CHIPS: Array<{ label: string; kind: 'refine' | 'note'; instruction?: string }> = [
  { label: '精炼', kind: 'refine', instruction: '保持核心证据和数值不变，精炼表达并去除套话。' },
  { label: '补反例', kind: 'refine', instruction: '核查数据口径与隐含假设，补充可能的反例、局限或边界条件。' },
  { label: '展开推导', kind: 'refine', instruction: '把这段背后的关键逻辑、前提条件或推导步骤展开说明。' },
  { label: '转表格', kind: 'refine', instruction: '将这段对比或要点改写为清晰的 Markdown 表格（数值列右对齐）。' },
  { label: '记批注', kind: 'note' },
];

const state: {
  snapshot: LibrarySnapshot | null;
  viewMode: ViewMode;
  homeTab: HomeTab;
  canvasMode: CanvasMode;
  banner: BannerState | null;
  searchQuery: string;
  quickFilter: null | 'draft' | 'unread' | 'pending';
  activeOpenedKey: string | null;
  filterIngested: string;
  filterRead: string;
  filterReview: string;
  expandedDirs: Set<string>;
  expandedInit: boolean;
  selectedDir: string | null;
  selectedTemplateKey: string;
  autoFollowLatest: boolean;
  latestAlertId: string | null;
  // Canvas document state
  activeNoteKind: 'managed' | 'vault-note' | 'template';
  activeTemplateDraft: TemplateEditorDraft | null;
  activeTemplateSource: 'bundled' | 'user';
  activeTemplateStatus: 'active' | 'archived';
  activeTemplateFilePath: string;
  activeTemplatePropsOpen: boolean;
  activeTemplateDirty: boolean;
  expandedReaderOpen: boolean;
  lightboxImg: { dataUrl: string; alt: string } | null;
  activeVaultRelPath: string | null;
  activeVaultDir: string;
  activeVaultTitle: string;
  activeVaultHasFrontmatter: boolean;
  activeArticleId: string | null;
  activeArticle: ArticleRecord | null;
  activeBody: string;
  activeSections: ArticleSectionItem[];
  activeProposal: PendingPatchProposal | null;
  editingBlockId: string | null;
  lintResult: LintResult | null;
  // Storage & Sync config editor state
  settingsOpen: boolean;
  advEnvOpen: boolean;
  storageDirty: boolean;
  storageVaultRoot: string;
  storageDefaultDir: string;
  storageDraftsDir: string;
  storageAttachmentMode: AttachmentMode;
  storageDefaultAgent: string;
  storageWsMode: 'local' | 'remote';
  storageWsHost: string;
  storageWsPort: string;
  storageWsUser: string;
  storageWsRemotePath: string;
  syncDirty: boolean;
  syncEnabled: boolean;
  syncDirection: SyncDirection;
  syncIntervalMinutes: number;
  syncRemoteHost: string;
  syncRemotePort: string;
  syncRemoteUser: string;
  syncRemotePath: string;
  syncAuthType: 'password' | 'key';
  syncPasswordInput: string;
  syncDeleteExtra: boolean;
  syncTesting: boolean;
  syncRunning: boolean;
  syncFeedback: { ok: boolean; message: string } | null;
  // Floating selection popover
  selText: string;
  selAnchorRect: { top: number; left: number; bottom: number } | null;
  popoverInput: string;
  sourceDraft: string;
  sourceDirty: boolean;
  // V6 Templates Editor & Diff
  templateFilter: TemplateFilter;
  tplEditor: TemplateEditorDraft | null;
  tplDiffOpen: boolean;
  tplDiffText: string;
  tplDiffFrom: string;
  tplDiffTo: string;
  tplDiffTitle: string;
  // V6 Sources Tab
  sourceFormOpen: boolean;
  sourceForm: SourceFormDraft;
  sourceTestResults: Record<string, { ok: boolean; latencyMs: number; message: string }>;
  sourceTestingId: string | null;
  // V9 Inline Source Config & Desktop Quick Create Prompt
  configuringSourceId: string | null;
  cfgApiKey: string;
  cfgEndpoint: string;
  cfgLocalPath: string;
  cfgReadOnlyDirs: string[];
  cfgTriggerMode: SourceTriggerMode;
  cfgNotes: string;
  cfgSaving: boolean;
  tplQuickCreateOpen: boolean;
  tplQuickCreateName: string;
  tplQuickCreatePrecision: string;
  tplQuickCreateFocus: string;
  // V6 Canvas Reanalyze Bar
  reanalyzeOpen: boolean;
  reanalyzeTemplateKey: string;
  reanalyzeExtraDir: string;
  reanalyzeKeepBoth: boolean;
  reanalyzeVersionSuffix: string;
  // V7 Desktop/Mobile Adaptive Shell (Codex Side Drawer)
  layoutPref: LayoutPreference;
  isMobile: boolean;
  mobileDrawerOpen: boolean;
  mobileActionsSheetOpen: boolean;
  mobileDiffSheetOpen: boolean;
  mobileTplDiffSheetOpen: boolean;
  mobileReanalyzeOpen: boolean;
  tappedBlockId: string | null;
  tplEditorDirty: boolean;
  sourceFormDirty: boolean;
  mobileDirtyWarn: boolean;
  confirmDeleteSourceId: string | null;
  savedCanvasScrollTop: number;
} = {
  snapshot: null,
  viewMode: 'home',
  homeTab: 'library',
  canvasMode: 'review',
  banner: null,
  searchQuery: '',
  quickFilter: null,
  activeOpenedKey: null,
  filterIngested: 'all',
  filterRead: 'all',
  filterReview: 'all',
  expandedDirs: new Set(['drafts', '__ws_root__']),
  expandedInit: false,
  selectedDir: null,
  selectedTemplateKey: '',
  autoFollowLatest: false,
  latestAlertId: null,
  activeNoteKind: 'managed',
  activeTemplateDraft: null,
  activeTemplateSource: 'user',
  activeTemplateStatus: 'active',
  activeTemplateFilePath: '',
  activeTemplatePropsOpen: false,
  activeTemplateDirty: false,
  expandedReaderOpen: false,
  lightboxImg: null,
  activeVaultRelPath: null,
  activeVaultDir: '',
  activeVaultTitle: '',
  activeVaultHasFrontmatter: false,
  activeArticleId: null,
  activeArticle: null,
  activeBody: '',
  activeSections: [],
  activeProposal: null,
  editingBlockId: null,
  lintResult: null,
  settingsOpen: false,
  advEnvOpen: false,
  storageDirty: false,
  storageVaultRoot: '',
  storageDefaultDir: '',
  storageDraftsDir: '',
  storageAttachmentMode: 'relative',
  storageDefaultAgent: 'auto',
  storageWsMode: 'local',
  storageWsHost: '127.0.0.1',
  storageWsPort: '22',
  storageWsUser: '',
  storageWsRemotePath: '',
  syncDirty: false,
  syncEnabled: false,
  syncDirection: 'push',
  syncIntervalMinutes: 0,
  syncRemoteHost: '',
  syncRemotePort: '22',
  syncRemoteUser: 'root',
  syncRemotePath: '',
  syncAuthType: 'password',
  syncPasswordInput: '',
  syncDeleteExtra: false,
  syncTesting: false,
  syncRunning: false,
  syncFeedback: null,
  selText: '',
  selAnchorRect: null,
  popoverInput: '',
  sourceDraft: '',
  sourceDirty: false,
  templateFilter: 'active',
  tplEditor: null,
  tplDiffOpen: false,
  tplDiffText: '',
  tplDiffFrom: '',
  tplDiffTo: '',
  tplDiffTitle: '',
  sourceFormOpen: false,
  sourceForm: emptySourceForm(),
  sourceTestResults: {},
  sourceTestingId: null,
  configuringSourceId: null,
  cfgApiKey: '',
  cfgEndpoint: '',
  cfgLocalPath: '',
  cfgReadOnlyDirs: [],
  cfgTriggerMode: 'always',
  cfgNotes: '',
  cfgSaving: false,
  tplQuickCreateOpen: false,
  tplQuickCreateName: '',
  tplQuickCreatePrecision: '调研级',
  tplQuickCreateFocus: '',
  reanalyzeOpen: false,
  reanalyzeTemplateKey: '',
  reanalyzeExtraDir: '',
  reanalyzeKeepBoth: false,
  reanalyzeVersionSuffix: '',
  layoutPref: 'auto',
  isMobile: false,
  mobileDrawerOpen: false,
  mobileActionsSheetOpen: false,
  mobileDiffSheetOpen: false,
  mobileTplDiffSheetOpen: false,
  mobileReanalyzeOpen: false,
  tappedBlockId: null,
  tplEditorDirty: false,
  sourceFormDirty: false,
  mobileDirtyWarn: false,
  confirmDeleteSourceId: null,
  savedCanvasScrollTop: 0,
};

let knownArticleVersions = new Map<string, number>();
let bannerTimer: ReturnType<typeof setTimeout> | null = null;
let popoverEl: HTMLElement | null = null;
let edgeScrollTimer: ReturnType<typeof setTimeout> | null = null;
let touchSelTimer: ReturnType<typeof setTimeout> | null = null;

function getUrlLayoutOverride(): string | null {
  try {
    return new URLSearchParams(window.location.search).get('layout');
  } catch {
    return null;
  }
}

function syncMobileMode(shouldRender = false): void {
  const coarsePointer = Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
  const noHover = Boolean(window.matchMedia?.('(hover: none)')?.matches);
  const next = resolveMobileMode(state.layoutPref, {
    coarsePointer,
    noHover,
    urlOverride: getUrlLayoutOverride(),
  });
  const changed = next !== state.isMobile;
  state.isMobile = next;
  document.documentElement.classList.toggle('is-mobile', next);
  if (changed && !next) {
    state.mobileDrawerOpen = false;
    state.mobileActionsSheetOpen = false;
    state.mobileDiffSheetOpen = false;
    state.mobileTplDiffSheetOpen = false;
    state.tappedBlockId = null;
    state.mobileDirtyWarn = false;
  }
  if (shouldRender && changed) render();
}

function updateKbInset(): void {
  const vv = window.visualViewport;
  if (!vv) {
    document.documentElement.style.setProperty('--kb-inset', '0px');
    return;
  }
  const inset = computeKeyboardInset(window.innerHeight, vv.height, vv.offsetTop);
  document.documentElement.style.setProperty('--kb-inset', `${inset}px`);
}

function closeMobileSubpage(force = false): void {
  const hasDirty =
    (state.tplEditor !== null && state.tplEditorDirty) ||
    (state.sourceFormOpen && state.sourceFormDirty);
  if (hasDirty && !force) {
    state.mobileDirtyWarn = true;
    render();
    return;
  }
  state.tplEditor = null;
  state.tplDiffOpen = false;
  state.sourceFormOpen = false;
  state.tplEditorDirty = false;
  state.sourceFormDirty = false;
  state.mobileDirtyWarn = false;
  render();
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
  tone: BannerState['tone'],
  text: string,
  autoHideMs = 5500,
  opts?: { actions?: BannerAction[]; persistent?: boolean }
): void {
  const persistent = opts?.persistent ?? autoHideMs <= 0;
  state.banner = {
    tone,
    text,
    actions: opts?.actions,
    persistent,
  };
  if (bannerTimer) {
    clearTimeout(bannerTimer);
    bannerTimer = null;
  }
  render();
  if (autoHideMs > 0 && !persistent) {
    bannerTimer = setTimeout(() => {
      bannerTimer = null;
      state.banner = null;
      render();
    }, autoHideMs);
  }
}

async function performWorkbenchIngest(
  draftId: string,
  targetDir: string,
  opts?: { allowDuplicate?: boolean; keepBoth?: boolean }
): Promise<boolean> {
  try {
    const res = await orca.plugin.request('article.ingest', {
      draftId,
      targetDir,
      ...(opts?.allowDuplicate ? { allowDuplicate: true } : {}),
      ...(opts?.keepBoth ? { keepBoth: true } : {}),
    });
    if (!res?.ok) {
      if (res?.code === 'DUPLICATE_SOURCE') {
        const dupTitle = res.duplicateTitle || res.existing?.title || '';
        const conflictText = dupTitle
          ? `该主要来源已入库为《${dupTitle}》，默认不重复入库；如需保留两份可点击右侧按钮。`
          : res.error || res.message || '该主要来源已入库，默认不重复入库。';
        setBanner('warn', conflictText, 0, {
          persistent: true,
          actions: [
            {
              label: '仍保留两份入库',
              onClick: async (retryBtn) => {
                retryBtn.disabled = true;
                retryBtn.textContent = '入库中…';
                const retriedOk = await performWorkbenchIngest(draftId, targetDir, {
                  allowDuplicate: true,
                  keepBoth: true,
                });
                if (!retriedOk) {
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
      const errText = rawErr.startsWith('入库失败') ? rawErr : `入库失败：${rawErr}`;
      setBanner('err', errText, 15000);
      return false;
    }
    const finalDir = res.article?.storageDir || targetDir;
    if (res.article?.id) state.activeArticleId = res.article.id;
    await loadSnapshot({ silent: true });
    await refreshActiveArticle();
    const overlapNote = formatPartialOverlapHint(res.partialSourceOverlap);
    const okText = opts?.keepBoth
      ? `✓ 已保留两份并入库至「${finalDir}」${overlapNote}`
      : `✓ 已入库至「${finalDir}」（原草稿已清理）${overlapNote}`;
    setBanner('ok', okText, 9000);
    return true;
  } catch (err) {
    setBanner('err', `入库失败：${err instanceof Error ? err.message : String(err)}`, 15000);
    return false;
  }
}

function clearSelection(): void {
  state.selText = '';
  state.selAnchorRect = null;
  state.popoverInput = '';
  removePopover();
}

function removePopover(): void {
  if (popoverEl) {
    popoverEl.remove();
    popoverEl = null;
  }
}

function appendInline(parent: HTMLElement, text: string): void {
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\[\[[^\]]+\]\]|\[(?:\\.|[^\]])+\]\((?:[^()\s]|\([^()\s]*\))+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parent.appendChild(el('code', 'md-inline-code', token.slice(1, -1)));
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parent.appendChild(el('strong', '', token.slice(2, -2)));
    } else if (token.startsWith('[[') && token.endsWith(']]')) {
      parent.appendChild(el('span', 'md-wikilink', token));
    } else if (token.startsWith('[')) {
      const m = token.match(/^\[((?:\\.|[^\]])+)\]\((.+)\)$/);
      const label = m ? m[1].replace(/\\([\\[\]])/g, '$1') : token;
      const rawUrl = m ? m[2].trim() : '';
      if (m && (/^https?:\/\//i.test(rawUrl) || /^mailto:/i.test(rawUrl))) {
        const a = el('a', 'md-link', label);
        a.href = rawUrl;
        a.addEventListener('click', (ev) => {
          ev.preventDefault();
          void orca.shell?.openExternal(rawUrl);
        });
        parent.appendChild(a);
      } else {
        parent.appendChild(el('span', 'md-wikilink', label));
      }
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parent.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((s) => s.trim());
}

function renderBlockPreview(block: MarkdownBlock): HTMLElement {
  const raw = block.raw;
  if (block.kind === 'hr') return el('hr', 'md-hr');

  if (block.kind === 'heading') {
    const level = Math.min(4, Math.max(1, block.headingLevel || 2));
    const h = el(`h${level}` as 'h1' | 'h2' | 'h3' | 'h4', `md-h${level}`);
    appendInline(h, raw.replace(/^#{1,4}\s+/, '').replace(/\s+#+\s*$/, '').trim());
    return h;
  }

  if (block.kind === 'notes') {
    const box = el('div', 'md-notes');
    box.appendChild(el('div', 'md-notes-tag', '个人批注与追问（保护区）'));
    const inner = raw
      .replace(/<!--\s*USER_NOTES_(START|END)\s*-->/g, '')
      .replace(/^##\s+个人批注与追问\s*/m, '')
      .trim();
    const meaningful = inner.replace(/^-\s*$/gm, '').trim();
    const p = el('div', 'md-p');
    p.style.whiteSpace = 'pre-wrap';
    if (meaningful) {
      p.textContent = inner;
    } else {
      p.style.fontStyle = 'italic';
      p.style.color = 'var(--muted)';
      p.textContent = '暂无个人批注（双击编辑，或划选正文一键记入）';
    }
    box.appendChild(p);
    return box;
  }

  if (block.kind === 'code') {
    const lines = raw.split('\n');
    const codeBody = lines.slice(1, lines.length > 1 && /^(`{3,}|~{3,})/.test(lines[lines.length - 1].trim()) ? -1 : undefined).join('\n');
    const box = el('div', 'md-code-box');
    const label = block.lang === 'mermaid' ? 'Mermaid 图表' : block.lang || 'code';
    box.appendChild(el('div', 'md-code-lang', label));
    const pre = el('pre', 'md-pre', codeBody);
    box.appendChild(pre);
    return box;
  }

  if (block.kind === 'math') {
    const box = el('div', 'md-code-box');
    box.appendChild(el('div', 'md-code-lang', 'LaTeX 公式'));
    box.appendChild(el('pre', 'md-pre', raw.replace(/^\$\$\s*|\s*\$\$$/g, '')));
    return box;
  }

  if (block.kind === 'callout') {
    const lines = raw.split('\n').map((l) => l.trim().replace(/^>\s?/, ''));
    const first = lines[0] || '';
    const m = first.match(/^\[!([a-zA-Z-]+)\]\s*(.*)$/);
    const isWarn = m && m[1].toLowerCase() === 'warning';
    const box = el('div', isWarn ? 'md-callout warn' : 'md-callout');
    if (m) {
      box.appendChild(el('div', 'md-callout-title', m[2] || m[1]));
      lines.shift();
    }
    for (const l of lines) {
      if (!l.trim()) continue;
      const p = el('p', 'md-p');
      appendInline(p, l);
      box.appendChild(p);
    }
    return box;
  }

  if (block.kind === 'table') {
    const lines = raw.split('\n');
    const headers = splitTableRow(lines[0] || '');
    const aligns = splitTableRow(lines[1] || '').map((c) => {
      if (c.startsWith(':') && c.endsWith(':')) return 'center';
      if (c.endsWith(':')) return 'right';
      return 'left';
    });
    const wrap = el('div', 'md-table-wrap');
    const table = el('table', 'md-table');
    const thead = el('thead');
    const hr = el('tr');
    headers.forEach((hText, idx) => {
      const th = el('th');
      th.style.textAlign = aligns[idx] || 'left';
      appendInline(th, hText);
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = el('tbody');
    for (let r = 2; r < lines.length; r += 1) {
      const cells = splitTableRow(lines[r]);
      const tr = el('tr');
      headers.forEach((_, idx) => {
        const td = el('td');
        td.style.textAlign = aligns[idx] || 'left';
        appendInline(td, cells[idx] || '');
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    if (state.isMobile && headers.length >= 4) {
      const holder = el('div');
      const hint = el('div', 'table-hint', '首列已固定 · 向右滑看全部列 →');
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
      holder.appendChild(hint);
      holder.appendChild(wrap);
      return holder;
    }
    return wrap;
  }

  if (block.kind === 'list') {
    const lines = raw.split('\n');
    const ordered = /^\s*\d+\.\s+/.test(lines[0] || '');
    const list = el(ordered ? 'ol' : 'ul', 'md-list');
    for (const l of lines) {
      if (!l.trim()) continue;
      const li = el('li');
      appendInline(li, l.replace(/^\s*([-*+]|\d+\.)\s+/, ''));
      list.appendChild(li);
    }
    return list;
  }

  const p = el('p', 'md-p');
  appendInline(p, raw.replace(/\n/g, ' '));
  return p;
}

function showFloatingPopover(): void {
  removePopover();
  if (!state.selText) return;
  if (!state.isMobile && !state.selAnchorRect) return;

  const pop = el('div', state.isMobile ? 'mobile-tap-bar sel-dock' : 'float-popover');
  const head = el('div', state.isMobile ? 'sel-head' : 'row between nowrap');
  head.appendChild(el('span', 'muted', `已选中 ${state.selText.length} 字`));
  const closeBtn = el('button', state.isMobile ? 'ghost sel-close-btn' : 'ghost', '✕');
  if (!state.isMobile) closeBtn.style.padding = '1px 5px';
  closeBtn.addEventListener('click', () => clearSelection());
  head.appendChild(closeBtn);
  pop.appendChild(head);

  const qPreview = state.selText.length > 90 ? `${state.selText.slice(0, 90)}…` : state.selText;
  pop.appendChild(el('div', 'float-quote', qPreview));

  const chips = el('div', 'chip-row');
  for (const chip of QUICK_CHIPS) {
    const btn = el('button', chip.kind === 'note' ? 'chip note' : 'chip', chip.label);
    btn.addEventListener('click', () => {
      if (chip.kind === 'note') {
        void saveSelectedAsNote(state.popoverInput);
      } else if (chip.instruction) {
        void sendSelectionRefine(chip.instruction);
      }
    });
    chips.appendChild(btn);
  }
  pop.appendChild(chips);

  const row = el('div', state.isMobile ? 'sel-input-row' : 'row nowrap');
  const input = el('input', state.isMobile ? '' : 'grow');
  input.placeholder = state.isMobile ? '输入微调意见…' : '输入微调意见（发送给研读助手）';
  input.value = state.popoverInput;
  input.addEventListener('input', () => {
    state.popoverInput = input.value;
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void sendSelectionRefine(input.value);
    } else if (ev.key === 'Escape') {
      clearSelection();
    }
  });
  const sendBtn = el('button', state.isMobile ? 'primary sel-send-btn' : 'primary', '发送');
  sendBtn.addEventListener('click', () => void sendSelectionRefine(input.value));
  row.appendChild(input);
  row.appendChild(sendBtn);
  pop.appendChild(row);

  if (!state.isMobile && state.selAnchorRect) {
    // Position near selection with viewport clamping on desktop
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popWidth = Math.min(330, vw - 16);
    const left = Math.max(8, Math.min(state.selAnchorRect.left, vw - popWidth - 8));
    const preferTop = state.selAnchorRect.top - 168;
    const top =
      preferTop >= 12
        ? preferTop
        : Math.min(vh - 180, Math.max(12, state.selAnchorRect.bottom + 8));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  popoverEl = pop;
  document.body.appendChild(pop);
}

async function loadSnapshot(options?: { silent?: boolean; detectNew?: boolean }): Promise<void> {
  try {
    const snap = await orca.plugin.request('library.snapshot', {});
    const prevKnown = new Map(knownArticleVersions);
    const nextKnown = new Map<string, number>();
    let newestChanged: ArticleRecord | null = null;
    for (const art of snap.articles) {
      const ver = art.mtimeMs || Date.parse(art.updatedAt) || 0;
      nextKnown.set(art.id, ver);
      if (options?.detectNew && prevKnown.size > 0) {
        const oldVer = prevKnown.get(art.id);
        if (oldVer === undefined || ver > oldVer) {
          if (!newestChanged || ver > (newestChanged.mtimeMs || 0)) {
            newestChanged = art;
          }
        }
      }
    }
    knownArticleVersions = nextKnown;
    state.snapshot = snap;

    if (!state.expandedInit) {
      state.expandedDirs.add('drafts');
      state.expandedDirs.add('__ws_root__');
      state.expandedDirs.add(snap.config.defaultDir);
      state.expandedInit = true;
    }

    if (!state.storageDirty) {
      state.storageVaultRoot = snap.config.vaultRoot;
      state.storageDefaultDir = snap.config.defaultDir;
      state.storageDraftsDir = snap.config.draftsDir;
      state.storageAttachmentMode = snap.config.attachmentMode;
      state.storageDefaultAgent = snap.config.defaultAgent || 'auto';
      const ws: Partial<WorkspaceHostConfig> = snap.config.workspaceHost || {};
      state.storageWsMode = ws.mode === 'remote' ? 'remote' : 'local';
      state.storageWsHost = ws.host || '127.0.0.1';
      state.storageWsPort = String(ws.port || 22);
      state.storageWsUser = ws.user || '';
      state.storageWsRemotePath = ws.remotePath || '';
    }
    if (!state.syncDirty) {
      const sc: Partial<FileSyncConfig> = snap.config.syncConfig || {};
      state.syncEnabled = Boolean(sc.enabled);
      state.syncDirection =
        sc.direction === 'pull' || sc.direction === 'bidirectional' ? sc.direction : 'push';
      state.syncIntervalMinutes = Number(sc.intervalMinutes || 0);
      state.syncRemoteHost = sc.remoteHost || '';
      state.syncRemotePort = String(sc.remotePort || 22);
      state.syncRemoteUser = sc.remoteUser || 'root';
      state.syncRemotePath = sc.remotePath || '';
      state.syncAuthType = sc.authType === 'key' ? 'key' : 'password';
      state.syncDeleteExtra = Boolean(sc.deleteExtra);
    }
    if (!snap.vaultExists) {
      state.settingsOpen = true;
    }

    if (snap.templates.length > 0 && !state.selectedTemplateKey) {
      const def =
        snap.templates.find(
          (t) =>
            t.templateId === snap.config.defaultTemplate &&
            (!snap.config.defaultTemplateVersion || t.version === snap.config.defaultTemplateVersion)
        ) || snap.templates[0];
      state.selectedTemplateKey = `${def.templateId}@${def.version}`;
    }

    // Keep open Canvas document synchronized with external writes / pending proposals
    if (state.viewMode === 'canvas') {
      if (state.activeNoteKind === 'managed' && state.activeArticleId) {
        const stillExists = snap.articles.some((a) => a.id === state.activeArticleId);
        if (!stillExists) {
          state.viewMode = 'home';
          state.activeArticleId = null;
        } else {
          await refreshActiveArticle({ keepSourceIfDirty: true });
        }
      } else if (state.activeNoteKind === 'vault-note' && state.activeVaultRelPath) {
        const res = await orca.plugin.request('vault.readFile', { relPath: state.activeVaultRelPath });
        if (!res.ok) {
          state.viewMode = 'home';
          state.activeVaultRelPath = null;
        } else if (!state.sourceDirty) {
          state.activeBody = res.body || '';
          state.sourceDraft = state.activeBody;
          state.activeSections = res.sections || [];
        }
      } else if (state.activeNoteKind === 'template' && state.activeTemplateDraft) {
        const key = `tpl:${state.activeTemplateDraft.templateId}@${state.activeTemplateDraft.baseVersion}`;
        state.activeProposal = snap.pendingProposals?.[key] || null;
      }
    }

    if (newestChanged && newestChanged.id !== state.activeArticleId) {
      if (state.autoFollowLatest) {
        await openCanvasArticle(newestChanged.id);
        setBanner('accent', `已自动打开最新更新：《${newestChanged.title}》`);
        return;
      }
      state.latestAlertId = newestChanged.id;
    }

    if (!options?.silent) render();
    else render();
  } catch (err) {
    setBanner('err', `加载文档库失败：${err instanceof Error ? err.message : String(err)}`, 0);
  }
}

async function refreshActiveArticle(opts?: { keepSourceIfDirty?: boolean }): Promise<void> {
  if (!state.activeArticleId) return;
  const res = await orca.plugin.request('article.getFull', { id: state.activeArticleId });
  if (!res.ok || !res.article) return;
  state.activeArticle = res.article;
  state.activeBody = res.body || '';
  state.activeSections = res.sections || [];
  state.activeProposal = res.pendingProposal || null;
  if (!(opts?.keepSourceIfDirty && state.sourceDirty)) {
    state.sourceDraft = state.activeBody;
    state.sourceDirty = false;
  }
}

function notifyMobileCanvasFocused(): void {
  if (!state.isMobile || state.viewMode !== 'canvas') return;
  if (state.activeNoteKind === 'managed' && state.activeArticle) {
    void orca.plugin
      .request('editor.notifyFocused', {
        kind: 'article',
        id: state.activeArticle.id,
        relPath: state.activeArticle.relPath || '',
        templateId: state.activeArticle.templateId || '',
        templateVersion: state.activeArticle.templateVersion || '',
        title: state.activeArticle.title,
        filePath: state.activeArticle.filePath,
      })
      .catch(() => {});
  } else if (state.activeNoteKind === 'vault-note' && state.activeVaultRelPath) {
    void orca.plugin
      .request('editor.notifyFocused', {
        kind: 'vault-note',
        relPath: state.activeVaultRelPath,
        title: state.activeVaultTitle || state.activeVaultRelPath,
      })
      .catch(() => {});
  } else if (
    state.activeNoteKind === 'template' &&
    state.activeTemplateDraft &&
    state.activeTemplateDraft.mode === 'edit'
  ) {
    void orca.plugin
      .request('editor.notifyFocused', {
        kind: 'template',
        templateId: state.activeTemplateDraft.templateId,
        templateVersion: state.activeTemplateDraft.baseVersion,
        title: state.activeTemplateDraft.name || state.activeTemplateDraft.templateId,
        filePath: state.activeTemplateFilePath || undefined,
      })
      .catch(() => {});
  }
}

async function openCanvasArticle(id: string): Promise<void> {
  if (!state.isMobile) {
    state.activeOpenedKey = `art:${id}`;
    state.latestAlertId = state.latestAlertId === id ? null : state.latestAlertId;
    const res = await orca.plugin.request('editor.openTarget', { kind: 'article', id });
    setBanner(res.ok ? 'accent' : 'err', res.message || (res.ok ? '已在中间编辑区打开' : '打开失败'));
    render();
    return;
  }
  clearSelection();
  state.editingBlockId = null;
  state.lintResult = null;
  state.activeNoteKind = 'managed';
  state.activeVaultRelPath = null;
  state.activeArticleId = id;
  state.sourceDirty = false;
  state.latestAlertId = state.latestAlertId === id ? null : state.latestAlertId;
  await refreshActiveArticle();
  state.viewMode = 'canvas';
  state.canvasMode = 'review';
  state.tappedBlockId = null;
  state.mobileDrawerOpen = false;
  state.mobileActionsSheetOpen = false;
  state.mobileDiffSheetOpen = false;
  state.mobileTplDiffSheetOpen = false;
  state.mobileReanalyzeOpen = false;
  notifyMobileCanvasFocused();
  render();
}

async function openCanvasVaultFile(relPath: string): Promise<void> {
  if (!state.isMobile) {
    state.activeOpenedKey = `vault:${relPath}`;
    const res = await orca.plugin.request('editor.openTarget', { kind: 'vault-note', relPath });
    setBanner(res.ok ? 'accent' : 'err', res.message || (res.ok ? '已在中间编辑区打开' : '打开失败'));
    render();
    return;
  }
  clearSelection();
  state.editingBlockId = null;
  state.lintResult = null;
  state.sourceDirty = false;
  const res = await orca.plugin.request('vault.readFile', { relPath });
  if (!res.ok) {
    setBanner('err', res.message || `打开笔记失败：${relPath}`);
    return;
  }
  if (state.isMobile) {
    // Also close side drawer cleanly when opening a native vault note
    state.mobileDrawerOpen = false;
    state.mobileActionsSheetOpen = false;
    state.mobileDiffSheetOpen = false;
    state.mobileTplDiffSheetOpen = false;
    state.tappedBlockId = null;
  }
  if (res.kind === 'managed' && res.article) {
    state.activeNoteKind = 'managed';
    state.activeArticleId = res.article.id;
    state.activeArticle = res.article;
    state.activeVaultRelPath = res.relPath;
    state.activeBody = res.body || '';
    state.activeSections = res.sections || [];
    state.activeProposal = res.pendingProposal || null;
  } else {
    state.activeNoteKind = 'vault-note';
    state.activeArticleId = null;
    state.activeArticle = null;
    state.activeProposal = null;
    state.activeVaultRelPath = res.relPath;
    state.activeVaultDir = res.dir || '';
    state.activeVaultTitle = res.title || relPath;
    state.activeVaultHasFrontmatter = Boolean(res.hasFrontmatter);
    state.activeBody = res.body || '';
    state.activeSections = res.sections || [];
  }
  state.sourceDraft = state.activeBody;
  state.viewMode = 'canvas';
  state.canvasMode = 'review';
  notifyMobileCanvasFocused();
  render();
}

async function saveBodyDirect(nextBody: string, successText = '已保存修改'): Promise<void> {
  if (state.activeNoteKind === 'template' && state.activeTemplateDraft) {
    state.activeBody = nextBody;
    state.sourceDraft = nextBody;
    state.sourceDirty = false;
    state.activeTemplateDraft.content = nextBody;
    state.activeTemplateDirty = true;
    state.editingBlockId = null;
    if (state.activeTemplateDraft.mode === 'edit') {
      await saveTemplateCanvas('overwrite', successText);
    } else {
      render();
      setBanner('accent', '段落已更新（点击顶栏「保存并新建」写入用户目录）');
    }
    return;
  }
  if (state.activeNoteKind === 'vault-note' && state.activeVaultRelPath) {
    const res = await orca.plugin.request('vault.saveFile', {
      relPath: state.activeVaultRelPath,
      body: nextBody,
    });
    if (!res.ok) {
      setBanner('err', `保存失败：${res.message || res.code || '未知错误'}`);
      return;
    }
    state.activeBody = nextBody;
    state.sourceDraft = nextBody;
    state.sourceDirty = false;
    state.editingBlockId = null;
    await loadSnapshot({ silent: true });
    setBanner('ok', successText);
    return;
  }
  if (!state.activeArticleId) return;
  const res = await orca.plugin.request('article.saveBody', {
    id: state.activeArticleId,
    body: nextBody,
  });
  if (!res.ok) {
    setBanner('err', `保存失败：${res.message || res.code || '未知错误'}`);
    return;
  }
  state.activeBody = nextBody;
  state.sourceDraft = nextBody;
  state.sourceDirty = false;
  if (res.article) state.activeArticle = res.article;
  state.editingBlockId = null;
  await loadSnapshot({ silent: true });
  setBanner('ok', successText);
}

async function saveSelectedAsNote(noteText: string): Promise<void> {
  if (!state.selText) return;
  if (state.activeNoteKind === 'managed' && !state.activeArticleId) return;
  if (state.activeNoteKind === 'vault-note' && !state.activeVaultRelPath) return;
  const updated = appendNoteToBody(state.activeBody, state.selText, noteText);
  clearSelection();
  await saveBodyDirect(updated, '已记入文末「个人批注与追问」保护区');
}

async function sendSelectionRefine(instruction: string): Promise<void> {
  const quote = state.selText.trim();
  const cleanInstr = instruction.trim();
  if (!quote || !cleanInstr) {
    setBanner('warn', '请先划选内容并输入微调指令');
    return;
  }
  const surrounding = extractContext(state.activeBody, quote);
  const heading = findNearestHeadingInBody(state.activeBody, quote);

  if (state.activeNoteKind === 'template' && state.activeTemplateDraft) {
    const td = state.activeTemplateDraft;
    if (td.mode !== 'edit') {
      setBanner('warn', '请先保存新建模板后再发给研读助手划词微调');
      return;
    }
    const res = await orca.plugin.request('template.refineSelection', {
      templateId: td.templateId,
      version: td.baseVersion,
      selectedText: quote,
      instruction: cleanInstr,
      sectionHeading: heading || undefined,
      surroundingContext: surrounding || undefined,
    });
    clearSelection();
    if (!res.ok) {
      setBanner('err', `发送微调失败：${res.message}`);
      return;
    }
    setBanner('accent', '已发给研读助手，模板提案生成后将在此处原地显示红绿 Diff');
    return;
  }

  if (state.activeNoteKind === 'vault-note' && state.activeVaultRelPath) {
    const payload: {
      relPath: string;
      title?: string;
      selectedText: string;
      instruction: string;
      surroundingContext?: string;
      sectionHeading?: string;
    } = {
      relPath: state.activeVaultRelPath,
      title: state.activeVaultTitle || state.activeVaultRelPath,
      selectedText: quote,
      instruction: cleanInstr,
    };
    if (surrounding) payload.surroundingContext = surrounding;
    if (heading) payload.sectionHeading = heading;
    const res = await orca.plugin.request('vault.sendToBot', payload);
    clearSelection();
    if (!res.ok) {
      setBanner('err', `发送失败：${res.message}`);
      return;
    }
    setBanner('accent', res.message || '已将选中片段发送给研读助手');
    return;
  }

  const payload: {
    id?: string;
    title?: string;
    selectedText: string;
    instruction: string;
    surroundingContext?: string;
    sectionHeading?: string;
  } = {
    title: state.activeArticle?.title || '研读文档',
    selectedText: quote,
    instruction: cleanInstr,
  };
  if (state.activeArticleId) payload.id = state.activeArticleId;
  if (surrounding) payload.surroundingContext = surrounding;
  if (heading) payload.sectionHeading = heading;

  const res = await orca.plugin.request('article.refineSelection', payload);
  clearSelection();
  if (!res.ok) {
    setBanner('err', `发送微调失败：${res.message}`);
    return;
  }
  setBanner('accent', '已发给研读助手，提案生成后将在此处原地显示红绿 Diff');
}

function getFilteredArticles(): ArticleRecord[] {
  const snap = state.snapshot;
  if (!snap) return [];
  const q = state.searchQuery.trim().toLowerCase();
  return snap.articles.filter((a) => {
    if (state.quickFilter === 'draft' && !(a.isDraft || !a.ingested)) return false;
    if (state.quickFilter === 'unread' && a.readStatus === 'read') return false;
    if (state.quickFilter === 'pending' && a.reviewStatus === 'reviewed') return false;
    if (q) {
      const hay = [a.title, a.sourceTitle, a.id, a.storageDir, ...(a.tags || [])].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function appendMetaBadges(container: HTMLElement, article: ArticleRecord): void {
  const grp = el('span', 'tree-meta-group');
  if (state.snapshot?.pendingProposals[article.id]) {
    grp.appendChild(el('span', 'tree-micro accent', 'Diff'));
  }
  if (article.externalModified) {
    grp.appendChild(el('span', 'tree-micro err', '外部已改'));
  }
  if (article.readStatus === 'unread') {
    grp.appendChild(el('span', 'tree-micro accent', '未读'));
  } else if (article.readStatus === 'reading') {
    grp.appendChild(el('span', 'tree-micro', '阅读中'));
  }
  if (article.reviewStatus === 'pending') {
    grp.appendChild(el('span', 'tree-micro warn', '待审'));
  } else if (article.reviewStatus === 'needs_revision') {
    grp.appendChild(el('span', 'tree-micro err', '待改'));
  }
  if (grp.childElementCount > 0) container.appendChild(grp);
}

function renderBanner(): HTMLElement | null {
  if (!state.banner) return null;
  const b = el('div', `banner ${state.banner.tone}`);
  b.appendChild(el('span', 'banner-text grow', state.banner.text));
  const controls = el('div', 'banner-controls');
  if (state.banner.actions && state.banner.actions.length > 0) {
    for (const act of state.banner.actions) {
      const btn = el(
        'button',
        act.variant === 'primary' ? 'banner-action primary' : 'banner-action',
        act.label
      );
      btn.type = 'button';
      btn.addEventListener('click', () => void act.onClick(btn));
      controls.appendChild(btn);
    }
  }
  const x = el('button', 'ghost banner-close', '×');
  x.type = 'button';
  x.title = '关闭提示';
  x.setAttribute('aria-label', '关闭提示');
  x.addEventListener('click', () => {
    if (bannerTimer) {
      clearTimeout(bannerTimer);
      bannerTimer = null;
    }
    state.banner = null;
    render();
  });
  controls.appendChild(x);
  b.appendChild(controls);
  return b;
}

function renderStatusFilterPills(container: HTMLElement, snap: LibrarySnapshot): void {
  const pills = el('div', 'pills');
  const toggleQuick = (key: 'draft' | 'unread' | 'pending') => {
    state.quickFilter = state.quickFilter === key ? null : key;
    render();
  };
  const mkFilterPill = (
    key: 'draft' | 'unread' | 'pending',
    cls: string,
    label: string,
    count: number
  ) => {
    const active = state.quickFilter === key;
    const b = el('button', `pill pill-btn ${count > 0 || active ? cls : ''}${active ? ' active' : ''}`, label);
    b.type = 'button';
    b.title = active ? '再次点击取消筛选' : `仅看${label.split(' ')[0]}`;
    b.addEventListener('click', () => toggleQuick(key));
    return b;
  };
  pills.appendChild(mkFilterPill('draft', 'draft', `草稿 ${snap.stats.drafts}`, snap.stats.drafts));
  pills.appendChild(mkFilterPill('unread', 'accent', `未读 ${snap.stats.unread}`, snap.stats.unread));
  pills.appendChild(mkFilterPill('pending', 'warn', `待审 ${snap.stats.pendingReview}`, snap.stats.pendingReview));
  const pendingCount = Object.keys(snap.pendingProposals || {}).length;
  if (pendingCount > 0) {
    pills.appendChild(el('span', 'pill accent', `待确认Diff ${pendingCount}`));
  }
  if (snap.stats.externalModified > 0) {
    pills.appendChild(el('span', 'pill err', `外部已改 ${snap.stats.externalModified}`));
  }
  container.appendChild(pills);
}

function renderHomeView(root: HTMLElement): void {
  const snap = state.snapshot;
  if (!snap) {
    root.appendChild(el('div', 'scroll-body', '正在加载文档库…'));
    return;
  }

  // Top Header
  const top = el('div', 'topbar');
  const titleWrap = el('div', 'topbar-title');
  titleWrap.appendChild(el('span', '', '📚'));
  titleWrap.appendChild(el('span', 'ellipsis', '研读工作台'));
  top.appendChild(titleWrap);

  const actions = el('div', 'topbar-actions');
  const currentDepth: ResearchDepth = snap.sourcesSnapshot?.researchDepth || 'standard';
  const depthSeg = el('div', 'seg-toggle');
  const stdBtn = el('button', `seg-btn ${currentDepth === 'standard' ? 'active' : ''}`, '标准');
  stdBtn.title = '标准研读：1 轮初读规划 + 1 轮并行扩搜';
  stdBtn.addEventListener('click', async () => {
    if (currentDepth === 'standard') return;
    const res = await orca.plugin.request('sources.updateSettings', { researchDepth: 'standard' });
    if (res.ok) await loadSnapshot({ silent: true });
    setBanner(res.ok ? 'ok' : 'err', res.message);
  });
  const deepBtn = el('button', `seg-btn ${currentDepth === 'deep' ? 'active deep' : ''}`, '深度');
  deepBtn.title = 'Deep Research 深度研究：启用 deep_only 扩展源与多轮追查';
  deepBtn.addEventListener('click', async () => {
    if (currentDepth === 'deep') return;
    const res = await orca.plugin.request('sources.updateSettings', { researchDepth: 'deep' });
    if (res.ok) await loadSnapshot({ silent: true });
    setBanner(res.ok ? 'ok' : 'err', res.message);
  });
  depthSeg.appendChild(stdBtn);
  depthSeg.appendChild(deepBtn);
  actions.appendChild(depthSeg);

  const autoBtn = state.isMobile
    ? null
    : el('button', state.autoFollowLatest ? 'active' : 'ghost', state.autoFollowLatest ? '自展' : '手动');
  if (autoBtn) {
    autoBtn.title = state.autoFollowLatest
      ? '自动展开已开启：左侧新稿生成后右侧自动进入 Canvas'
      : '自动展开已关闭：点击开启后左侧新稿生成时右侧自动进入 Canvas';
    autoBtn.addEventListener('click', () => {
      state.autoFollowLatest = !state.autoFollowLatest;
      void orca.storage.set('autoFollowLatest', state.autoFollowLatest);
      render();
    });
    actions.appendChild(autoBtn);
  }
  const refreshBtn = el('button', 'ghost', '↻');
  refreshBtn.title = '刷新工作台';
  refreshBtn.addEventListener('click', () => void loadSnapshot());
  actions.appendChild(refreshBtn);
  top.appendChild(actions);
  root.appendChild(top);

  const banner = renderBanner();
  if (banner) root.appendChild(banner);

  // 3 Tabs: 文档库 / 提示词 / 检索源
  const activeTplCount = snap.templates.filter((t) => t.status === 'active').length;
  const readySrcCount = (snap.sourcesSnapshot?.sources || []).filter((s) => s.status === 'ready').length;
  const tabs = el('div', 'tabs');
  const switchTab = (next: HomeTab) => {
    if (state.homeTab !== next && state.banner && state.banner.tone !== 'err' && !state.banner.persistent) {
      state.banner = null;
    }
    state.homeTab = next;
    render();
  };
  const tLib = el('button', state.homeTab === 'library' ? 'tab-btn active' : 'tab-btn', '文档库');
  tLib.addEventListener('click', () => switchTab('library'));
  const tTpl = el('button', state.homeTab === 'templates' ? 'tab-btn active' : 'tab-btn');
  tTpl.appendChild(document.createTextNode('提示词'));
  tTpl.appendChild(el('span', 'tab-count', `${activeTplCount}`));
  tTpl.addEventListener('click', () => switchTab('templates'));
  const tSrc = el('button', state.homeTab === 'sources' ? 'tab-btn active' : 'tab-btn');
  tSrc.appendChild(document.createTextNode('检索源'));
  tSrc.appendChild(el('span', 'tab-count', `${readySrcCount}`));
  tSrc.addEventListener('click', () => switchTab('sources'));
  tabs.appendChild(tLib);
  tabs.appendChild(tTpl);
  tabs.appendChild(tSrc);
  root.appendChild(tabs);

  const body = el('div', 'scroll-body');

  if (state.homeTab === 'library') {
    // Compact interactive status summary pills (1-click quick filter, zero extra height)
    renderStatusFilterPills(body, snap);

    // Latest generated/updated alert banner
    if (state.latestAlertId) {
      const latestArt = snap.articles.find((a) => a.id === state.latestAlertId);
      if (latestArt) {
        const alert = el('div', 'latest-alert');
        alert.appendChild(el('span', 'grow ellipsis', `刚更新：${latestArt.title}`));
        const openBtn = el('button', 'primary', '打开审阅');
        openBtn.addEventListener('click', () => void openCanvasArticle(latestArt.id));
        alert.appendChild(openBtn);
        body.appendChild(alert);
      }
    }

    renderLibraryTab(body, snap);
  } else if (state.homeTab === 'templates') {
    renderTemplatesTab(body, snap);
  } else {
    renderSourcesTab(body, snap);
  }
  root.appendChild(body);

  // Mobile Home subpage overlay for template editor / diff / add source
  if (state.isMobile && (state.tplEditor || state.tplDiffOpen || state.sourceFormOpen)) {
    const overlay = el('div', 'mobile-subpage-overlay');
    renderMobileSubpageContent(overlay, snap);
    root.appendChild(overlay);
  }
}

function renderLibraryTab(container: HTMLElement, snap: LibrarySnapshot): void {
  // First-Run Onboarding Banner if vault directory does not exist yet
  if (!snap.vaultExists) {
    const ob = el('div', 'onboarding-card');
    ob.appendChild(el('div', 'card-title', '首次使用引导：配置工作目录'));
    ob.appendChild(
      el(
        'div',
        'card-sub',
        '请在下方「工作目录与文件同步」中填写本机或云端工作目录路径，保存后即可开始研读与同步。'
      )
    );
    container.appendChild(ob);
  }

  const search = el('input');
  search.type = 'search';
  search.placeholder = state.isMobile ? '搜索工作目录文档…' : '搜索当前工作目录的文档与笔记…';
  search.value = state.searchQuery;
  search.addEventListener('input', () => {
    state.searchQuery = search.value;
    render();
  });
  container.appendChild(search);

  // Tree Box: combine managed research articles + native Obsidian .md files (read-only metadata)
  const activeFilter = state.quickFilter !== null;
  const filtered = getFilteredArticles();
  const drafts = filtered.filter((a) => a.isDraft || !a.ingested);
  const byDir = new Map<string, ArticleRecord[]>();
  const managedRelPaths = new Set<string>();
  for (const a of filtered) {
    if (a.isDraft || !a.ingested) continue;
    managedRelPaths.add(a.relPath);
    const d = a.storageDir || snap.config.defaultDir;
    const arr = byDir.get(d) || [];
    arr.push(a);
    byDir.set(d, arr);
  }

  const qLower = state.searchQuery.trim().toLowerCase();
  const nativeByDir = new Map<string, VaultFileEntry[]>();
  const matchingDirsForSearch = new Set<string>();
  if (!activeFilter) {
    for (const f of snap.vaultFiles || []) {
      if (f.isManaged || managedRelPaths.has(f.relPath)) continue;
      if (qLower && !`${f.title}\n${f.fileName}\n${f.relPath}`.toLowerCase().includes(qLower)) {
        continue;
      }
      const d = f.dir || '';
      const arr = nativeByDir.get(d) || [];
      arr.push(f);
      nativeByDir.set(d, arr);
      if (qLower && d) {
        const parts = d.split('/').filter(Boolean);
        for (let k = 1; k <= parts.length; k += 1) {
          matchingDirsForSearch.add(parts.slice(0, k).join('/'));
        }
      }
    }
  }
  if (qLower) {
    for (const d of byDir.keys()) {
      const parts = d.split('/').filter(Boolean);
      for (let k = 1; k <= parts.length; k += 1) {
        matchingDirsForSearch.add(parts.slice(0, k).join('/'));
      }
    }
  }

  const allDirs = new Set<string>(snap.dirs.map((d) => d.relDir));
  allDirs.add(snap.config.defaultDir);
  for (const s of snap.config.scanDirs) allDirs.add(s);
  for (const d of byDir.keys()) if (d) allDirs.add(d);
  for (const d of nativeByDir.keys()) if (d) allDirs.add(d);
  for (const d of Array.from(allDirs)) {
    const parts = d.split('/').filter(Boolean);
    for (let k = 1; k < parts.length; k += 1) {
      allDirs.add(parts.slice(0, k).join('/'));
    }
  }
  const childrenMap = new Map<string, string[]>();
  const topDirs: string[] = [];
  for (const d of allDirs) {
    const idx = d.lastIndexOf('/');
    if (idx === -1) topDirs.push(d);
    else {
      const parent = d.slice(0, idx);
      const list = childrenMap.get(parent) || [];
      list.push(d);
      childrenMap.set(parent, list);
    }
  }
  const sortDirs = (arr: string[]) =>
    arr.sort((a, b) => {
      const ad = a === snap.config.defaultDir;
      const bd = b === snap.config.defaultDir;
      if (ad !== bd) return ad ? -1 : 1;
      const as = snap.config.scanDirs.includes(a);
      const bs = snap.config.scanDirs.includes(b);
      if (as !== bs) return as ? -1 : 1;
      return a.localeCompare(b, 'zh-CN');
    });

  const treeBox = el('div', 'tree-box');
  const appendArticleRow = (art: ArticleRecord, depth: number) => {
    const isSel = state.activeOpenedKey === `art:${art.id}`;
    const row = el('div', `tree-row${isSel ? ' selected' : ''}`);
    row.style.paddingLeft = `${6 + depth * 14}px`;
    row.appendChild(el('span', 'tree-caret', '·'));
    row.appendChild(el('span', '', state.snapshot?.pendingProposals[art.id] ? '✨' : '📄'));
    row.appendChild(el('span', 'tree-label', art.title));
    appendMetaBadges(row, art);
    row.addEventListener('click', () => void openCanvasArticle(art.id));
    treeBox.appendChild(row);
  };

  const appendNativeFileRow = (file: VaultFileEntry, depth: number) => {
    const isSel = state.activeOpenedKey === `vault:${file.relPath}`;
    const row = el('div', `tree-row native-file${isSel ? ' selected' : ''}`);
    row.style.paddingLeft = `${6 + depth * 14}px`;
    row.appendChild(el('span', 'tree-caret', '·'));
    row.appendChild(el('span', '', '📝'));
    row.appendChild(el('span', 'tree-label', file.title || file.fileName));
    row.appendChild(el('span', 'badge native', '文档'));
    row.title = file.relPath;
    row.addEventListener('click', () => void openCanvasVaultFile(file.relPath));
    treeBox.appendChild(row);
  };

  // Drafts folder
  const draftsOpen = state.expandedDirs.has('drafts');
  const dRow = el('div', 'tree-row');
  dRow.appendChild(el('span', 'tree-caret', draftsOpen ? '▾' : '▸'));
  dRow.appendChild(el('span', '', '📦'));
  dRow.appendChild(el('span', 'tree-label', `草稿箱 (${drafts.length})`));
  dRow.addEventListener('click', () => {
    if (draftsOpen) state.expandedDirs.delete('drafts');
    else state.expandedDirs.add('drafts');
    render();
  });
  treeBox.appendChild(dRow);
  if (draftsOpen) {
    if (drafts.length === 0) {
      const empty = el('div', 'muted');
      empty.style.padding = '3px 26px';
      empty.textContent = '空（已入库文档不再留存草稿）';
      treeBox.appendChild(empty);
    } else {
      drafts.forEach((a) => appendArticleRow(a, 1));
    }
  }
  treeBox.appendChild(el('hr', 'tree-divider'));

  const renderDirNode = (relDir: string, depth: number) => {
    const isDef = relDir === snap.config.defaultDir;
    const inScan = isDef || snap.config.scanDirs.includes(relDir);
    const isOpen = state.expandedDirs.has(relDir) || matchingDirsForSearch.has(relDir);
    const subDirs = sortDirs(childrenMap.get(relDir) || []);
    const arts = byDir.get(relDir) || [];
    const nativeFiles = nativeByDir.get(relDir) || [];
    const totalHere = subDirs.length + arts.length + nativeFiles.length;
    const name = relDir.split('/').pop() || relDir;
    const row = el('div', `tree-row ${state.selectedDir === relDir ? 'selected' : ''}`);
    row.style.paddingLeft = `${6 + depth * 14}px`;
    const caret = el('span', 'tree-caret', totalHere > 0 ? (isOpen ? '▾' : '▸') : ' ');
    caret.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (state.expandedDirs.has(relDir)) state.expandedDirs.delete(relDir);
      else state.expandedDirs.add(relDir);
      render();
    });
    row.appendChild(caret);
    row.appendChild(el('span', '', isOpen ? '📂' : '📁'));
    row.appendChild(el('span', 'tree-label', name));
    if (isDef) row.appendChild(el('span', 'badge default', '默认'));
    else if (inScan) row.appendChild(el('span', 'badge accent', '已纳管'));
    const fileCount = arts.length + nativeFiles.length;
    row.appendChild(
      el('span', `tree-meta ${fileCount === 0 ? 'empty' : ''}`, `${fileCount}篇`)
    );
    if (!state.isMobile) {
      const obsIcon = el('button', 'tree-obs-btn', '↗');
      obsIcon.type = 'button';
      obsIcon.title = `在外部打开「${relDir}」`;
      obsIcon.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const res = await orca.plugin.request('article.openInObsidian', { relDir });
        setBanner(res.ok ? 'accent' : 'err', res.message);
      });
      row.appendChild(obsIcon);
    }
    row.addEventListener('click', () => {
      if (totalHere > 0) {
        if (state.expandedDirs.has(relDir)) state.expandedDirs.delete(relDir);
        else state.expandedDirs.add(relDir);
      }
      render();
    });
    treeBox.appendChild(row);
    if (isOpen) {
      subDirs.forEach((sd) => renderDirNode(sd, depth + 1));
      arts.forEach((a) => appendArticleRow(a, depth + 1));
      nativeFiles.forEach((f) => appendNativeFileRow(f, depth + 1));
    }
  };
  const wsRootName =
    (snap.config.vaultRoot || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '工作目录';
  const rootFiles = nativeByDir.get('') || [];
  const totalWsFiles =
    filtered.filter((a) => !a.isDraft && a.ingested).length +
    Array.from(nativeByDir.values()).reduce((sum, list) => sum + list.length, 0);
  const wsRootOpen = state.expandedDirs.has('__ws_root__') || matchingDirsForSearch.size > 0;
  const wsRootRow = el('div', 'tree-row');
  wsRootRow.style.paddingLeft = '6px';
  const wsCaret = el('span', 'tree-caret', topDirs.length + rootFiles.length > 0 ? (wsRootOpen ? '▾' : '▸') : ' ');
  wsRootRow.appendChild(wsCaret);
  wsRootRow.appendChild(el('span', '', wsRootOpen ? '📂' : '📁'));
  wsRootRow.appendChild(el('span', 'tree-label', wsRootName));
  wsRootRow.appendChild(el('span', 'badge accent', '工作目录'));
  const quickSyncCfg = snap.config.syncConfig;
  if (quickSyncCfg && quickSyncCfg.remoteHost && quickSyncCfg.remotePath) {
    const qSyncBtn = el(
      'button',
      'tree-sync-btn',
      state.syncRunning ? '同步中…' : '🔄 同步'
    );
    qSyncBtn.type = 'button';
    qSyncBtn.disabled = state.syncRunning || state.syncTesting;
    qSyncBtn.title = quickSyncCfg.lastSyncMessage
      ? `一键同步至 ${quickSyncCfg.remoteHost}:${quickSyncCfg.remotePath}（${quickSyncCfg.lastSyncMessage}）`
      : `一键同步至 ${quickSyncCfg.remoteHost}:${quickSyncCfg.remotePath}`;
    qSyncBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      state.syncRunning = true;
      render();
      const res = await orca.plugin.request('sync.run', {});
      state.syncRunning = false;
      state.syncFeedback = { ok: res.ok, message: res.message };
      if (res.ok) await loadSnapshot({ silent: true });
      setBanner(res.ok ? 'ok' : 'err', res.message);
      render();
    });
    wsRootRow.appendChild(qSyncBtn);
  }
  wsRootRow.appendChild(
    el('span', `tree-meta ${totalWsFiles === 0 ? 'empty' : ''}`, `${totalWsFiles}篇`)
  );
  wsRootRow.title = snap.config.vaultRoot || wsRootName;
  wsRootRow.addEventListener('click', () => {
    if (state.expandedDirs.has('__ws_root__')) state.expandedDirs.delete('__ws_root__');
    else state.expandedDirs.add('__ws_root__');
    render();
  });
  treeBox.appendChild(wsRootRow);

  if (wsRootOpen) {
    sortDirs(topDirs).forEach((d) => renderDirNode(d, 1));
    if (rootFiles.length > 0) {
      rootFiles.forEach((f) => appendNativeFileRow(f, 1));
    }
  }
  container.appendChild(treeBox);

  // Workspace Directory & File Sync Configuration (decoupled from Obsidian)
  const wsCfg = snap.config.workspaceHost || { mode: 'local', host: '127.0.0.1', port: 22, user: '', remotePath: '' };
  const syncCfg = snap.config.syncConfig || {
    enabled: false,
    direction: 'push' as SyncDirection,
    intervalMinutes: 0,
    remoteHost: '',
    remotePort: 22,
    remoteUser: 'root',
    remotePath: '',
    authType: 'password' as const,
    secretKey: 'SYNC_SSH_PASSWORD',
    deleteExtra: false,
    lastSyncAt: '',
    lastSyncStatus: '',
    lastSyncMessage: '',
  };

  const safeFold = el('details', 'fold');
  safeFold.open = state.settingsOpen;
  safeFold.addEventListener('toggle', () => {
    state.settingsOpen = safeFold.open;
  });
  const hostSummaryTag =
    wsCfg.mode === 'remote'
      ? `云端 ${wsCfg.host || '未填'}`
      : `${wsCfg.host || '127.0.0.1'}`;
  const syncSummaryTag = syncCfg.enabled && syncCfg.remoteHost ? ' · 同步已启用' : '';
  safeFold.appendChild(
    el('summary', '', `工作目录与文件同步（${hostSummaryTag}${syncSummaryTag}）`)
  );

  const form = el('div', 'field-group');
  form.style.gap = '10px';

  // === Card 1: Work Directory (Local 127.0.0.1 or Cloud Host) ===
  const wsBox = el('div', 'perm-box');
  const wsHead = el('div', 'perm-head');
  wsHead.appendChild(el('span', 'perm-title', '🗂️ 工作目录'));
  wsHead.appendChild(
    el(
      'span',
      `badge ${snap.vaultExists ? 'active' : ''}`,
      state.storageWsMode === 'remote'
        ? '☁️ 云端权限由账号决定'
        : snap.vaultExists
          ? '✓ 本地已连接'
          : '⚠ 保存时自动创建'
    )
  );
  wsBox.appendChild(wsHead);

  // Location Mode + Host Address
  const hostPair = el('div', 'row nowrap');
  const locModeGrp = el('div', 'field-group');
  locModeGrp.style.flex = '0 0 118px';
  locModeGrp.appendChild(el('div', 'field-label', '运行位置'));
  const locModeSel = el('select');
  for (const [val, lbl] of [
    ['local', '本机电脑'],
    ['remote', '云平台主机'],
  ]) {
    const o = el('option', '', lbl);
    o.value = val;
    if (state.storageWsMode === val) o.selected = true;
    locModeSel.appendChild(o);
  }
  locModeSel.addEventListener('change', () => {
    state.storageWsMode = locModeSel.value === 'remote' ? 'remote' : 'local';
    if (state.storageWsMode === 'local' && !state.storageWsHost) {
      state.storageWsHost = '127.0.0.1';
    }
    state.storageDirty = true;
    render();
  });
  locModeGrp.appendChild(locModeSel);

  const hostAddrGrp = el('div', 'field-group grow');
  hostAddrGrp.appendChild(el('div', 'field-label', '主机地址'));
  const hostAddrIn = el('input', 'code-mono');
  hostAddrIn.value = state.storageWsHost;
  hostAddrIn.placeholder = state.storageWsMode === 'remote' ? 'your-cloud-host.example.com' : '127.0.0.1';
  hostAddrIn.addEventListener('input', () => {
    state.storageWsHost = hostAddrIn.value;
    state.storageDirty = true;
  });
  hostAddrGrp.appendChild(hostAddrIn);
  hostPair.appendChild(locModeGrp);
  hostPair.appendChild(hostAddrGrp);
  wsBox.appendChild(hostPair);

  if (state.storageWsMode === 'remote') {
    const remMetaPair = el('div', 'row nowrap');
    const remUserGrp = el('div', 'field-group grow');
    remUserGrp.appendChild(el('div', 'field-label', '云端账号'));
    const remUserIn = el('input', 'code-mono');
    remUserIn.value = state.storageWsUser;
    remUserIn.placeholder = 'root';
    remUserIn.addEventListener('input', () => {
      state.storageWsUser = remUserIn.value;
      state.storageDirty = true;
    });
    remUserGrp.appendChild(remUserIn);

    const remPortGrp = el('div', 'field-group');
    remPortGrp.style.flex = '0 0 88px';
    remPortGrp.appendChild(el('div', 'field-label', '端口'));
    const remPortIn = el('input', 'code-mono');
    remPortIn.value = state.storageWsPort;
    remPortIn.placeholder = '22';
    remPortIn.addEventListener('input', () => {
      state.storageWsPort = remPortIn.value;
      state.storageDirty = true;
    });
    remPortGrp.appendChild(remPortIn);
    remMetaPair.appendChild(remUserGrp);
    remMetaPair.appendChild(remPortGrp);
    wsBox.appendChild(remMetaPair);

    const remPathGrp = el('div', 'field-group');
    remPathGrp.appendChild(el('div', 'field-label', '云端工作路径'));
    const remPathIn = el('input', 'code-mono');
    remPathIn.value = state.storageWsRemotePath;
    remPathIn.placeholder = '/root/autodl-tmp/orca';
    remPathIn.addEventListener('input', () => {
      state.storageWsRemotePath = remPathIn.value;
      state.storageDirty = true;
    });
    remPathGrp.appendChild(remPathIn);
    wsBox.appendChild(remPathGrp);
  }

  // Local mounted / working path
  const vrGroup = el('div', 'field-group');
  vrGroup.appendChild(
    el('div', 'field-label', state.storageWsMode === 'remote' ? '本地挂载 / 缓存目录路径' : '工作目录路径')
  );
  const vrIn = el('input', 'code-mono');
  vrIn.value = state.storageVaultRoot;
  vrIn.placeholder = '~/Documents/workspace';
  vrIn.addEventListener('input', () => {
    state.storageVaultRoot = vrIn.value;
    state.storageDirty = true;
  });
  vrGroup.appendChild(vrIn);
  wsBox.appendChild(vrGroup);

  // Default subdirectory inside workdir
  const ddGroup = el('div', 'field-group');
  ddGroup.appendChild(el('div', 'field-label', '默认写入子目录（工作目录内的子文件夹）'));
  const ddListId = 'rr-workdir-sub-options';
  const ddList = document.createElement('datalist');
  ddList.id = ddListId;
  for (const d of Array.from(allDirs).sort((a, b) => a.localeCompare(b, 'zh-CN'))) {
    const opt = document.createElement('option');
    opt.value = d;
    ddList.appendChild(opt);
  }
  const ddIn = el('input', 'code-mono');
  ddIn.setAttribute('list', ddListId);
  ddIn.value = state.storageDefaultDir;
  ddIn.placeholder = '文章研读';
  ddIn.addEventListener('input', () => {
    state.storageDefaultDir = ddIn.value;
    state.storageDirty = true;
  });
  ddGroup.appendChild(ddIn);
  ddGroup.appendChild(ddList);
  wsBox.appendChild(ddGroup);

  // Unified permission summary (no per-folder toggles!)
  if (state.storageWsMode === 'remote') {
    wsBox.appendChild(
      el(
        'div',
        'perm-sub',
        `☁️ 云端权限策略：智能体对云平台的操作权限由云平台账号（${state.storageWsUser || '当前账号'}）自行决定，工作台不重复叠加本地目录权限。`
      )
    );
  } else {
    wsBox.appendChild(
      el(
        'div',
        'perm-sub',
        '🛡️ 统一权限策略：当前工作目录下的全部文件夹与文件共享同一操作权限；对话中若涉及工作目录外的文件操作，将自动触发「人工确认 + 风险提示」双重确认。'
      )
    );
    const permConfirmRow = el('div', 'confirm-toggle-row');
    const permConfirmLbl = el('label');
    const permConfirmChk = document.createElement('input');
    permConfirmChk.type = 'checkbox';
    permConfirmChk.checked = snap.config.requireConfirmOnWrite !== false;
    permConfirmChk.addEventListener('change', async () => {
      const res = await orca.plugin.request('config.setRequireConfirm', {
        enabled: permConfirmChk.checked,
      });
      if (res.ok) await loadSnapshot({ silent: true });
      setBanner(res.ok ? 'ok' : 'err', res.message);
    });
    permConfirmLbl.appendChild(permConfirmChk);
    permConfirmLbl.appendChild(el('span', '', '智能体操作工作目录前弹出人工确认'));
    permConfirmRow.appendChild(permConfirmLbl);
    wsBox.appendChild(permConfirmRow);
  }

  const saveRow = el('div', 'row between');
  const saveCfgBtn = el('button', 'primary', '保存工作目录');
  saveCfgBtn.addEventListener('click', async () => {
    const parsedPort = Number(state.storageWsPort);
    const payload = {
      vaultRoot: state.storageVaultRoot.trim() || undefined,
      defaultDir: state.storageDefaultDir.trim() || undefined,
      draftsDir: state.storageDraftsDir.trim() || undefined,
      attachmentMode: state.storageAttachmentMode,
      defaultAgent: state.storageDefaultAgent,
      createVaultIfMissing: true,
      workspaceHost: {
        mode: state.storageWsMode,
        host: state.storageWsHost.trim() || '127.0.0.1',
        port: Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 22,
        user: state.storageWsUser.trim(),
        remotePath: state.storageWsRemotePath.trim(),
      },
    };
    const res = await orca.plugin.request('config.updateStorage', payload);
    if (!res.ok) {
      setBanner('err', res.message || '保存配置失败');
      return;
    }
    state.storageDirty = false;
    state.expandedInit = false;
    setBanner('ok', res.message || '工作目录配置已保存');
    await loadSnapshot();
  });
  const resetCfgBtn = el('button', 'ghost', '重置');
  resetCfgBtn.addEventListener('click', () => {
    state.storageDirty = false;
    state.storageVaultRoot = snap.config.vaultRoot;
    state.storageDefaultDir = snap.config.defaultDir;
    state.storageDraftsDir = snap.config.draftsDir;
    state.storageAttachmentMode = snap.config.attachmentMode;
    state.storageDefaultAgent = snap.config.defaultAgent || 'auto';
    state.storageWsMode = wsCfg.mode === 'remote' ? 'remote' : 'local';
    state.storageWsHost = wsCfg.host || '127.0.0.1';
    state.storageWsPort = String(wsCfg.port || 22);
    state.storageWsUser = wsCfg.user || '';
    state.storageWsRemotePath = wsCfg.remotePath || '';
    render();
  });
  saveRow.appendChild(saveCfgBtn);
  saveRow.appendChild(resetCfgBtn);
  wsBox.appendChild(saveRow);
  form.appendChild(wsBox);

  // === Card 2: File Sync (Incremental Sync, NOT Backup) ===
  const syncBox = el('div', 'perm-box');
  const syncHead = el('div', 'perm-head');
  syncHead.appendChild(
    el(
      'span',
      'perm-title',
      state.syncDirty ? '🔄 文件同步（增量同步 · 未保存）' : '🔄 文件同步（增量同步 · 非历史备份）'
    )
  );
  syncHead.appendChild(
    el(
      'span',
      `badge ${syncCfg.lastSyncStatus === 'ok' ? 'active' : ''}`,
      syncCfg.enabled
        ? syncCfg.intervalMinutes > 0
          ? `每 ${syncCfg.intervalMinutes} 分钟`
          : '手动触发'
        : '未启用'
    )
  );
  syncBox.appendChild(syncHead);
  syncBox.appendChild(
    el(
      'div',
      'perm-sub',
      '同步当前工作目录下的文件夹与文件到云平台指定子目录（只保留一份最新镜像，不堆积历史副本）；云端操作权限由所填账号自身决定。'
    )
  );

  const syncEnableRow = el('div', 'confirm-toggle-row');
  const syncEnableLbl = el('label');
  const syncEnableChk = document.createElement('input');
  syncEnableChk.type = 'checkbox';
  syncEnableChk.checked = state.syncEnabled;
  syncEnableChk.addEventListener('change', () => {
    state.syncEnabled = syncEnableChk.checked;
    state.syncDirty = true;
  });
  syncEnableLbl.appendChild(syncEnableChk);
  syncEnableLbl.appendChild(el('span', '', '启用定时文件同步'));
  syncEnableRow.appendChild(syncEnableLbl);
  syncBox.appendChild(syncEnableRow);

  const syncHostRow = el('div', 'row nowrap');
  const shGrp = el('div', 'field-group grow');
  shGrp.appendChild(el('div', 'field-label', '云端主机地址'));
  const shIn = el('input', 'code-mono');
  shIn.value = state.syncRemoteHost;
  shIn.placeholder = 'your-cloud-host.example.com';
  shIn.addEventListener('input', () => {
    state.syncRemoteHost = shIn.value;
    state.syncDirty = true;
  });
  shGrp.appendChild(shIn);

  const spGrp = el('div', 'field-group');
  spGrp.style.flex = '0 0 82px';
  spGrp.appendChild(el('div', 'field-label', '端口'));
  const spIn = el('input', 'code-mono');
  spIn.value = state.syncRemotePort;
  spIn.placeholder = '22';
  spIn.addEventListener('input', () => {
    state.syncRemotePort = spIn.value;
    state.syncDirty = true;
  });
  spGrp.appendChild(spIn);
  syncHostRow.appendChild(shGrp);
  syncHostRow.appendChild(spGrp);
  syncBox.appendChild(syncHostRow);

  const syncUserPathRow = el('div', 'row nowrap');
  const suGrp = el('div', 'field-group');
  suGrp.style.flex = '0 0 92px';
  suGrp.appendChild(el('div', 'field-label', '账号'));
  const suIn = el('input', 'code-mono');
  suIn.value = state.syncRemoteUser;
  suIn.placeholder = 'root';
  suIn.addEventListener('input', () => {
    state.syncRemoteUser = suIn.value;
    state.syncDirty = true;
  });
  suGrp.appendChild(suIn);

  const srpGrp = el('div', 'field-group grow');
  srpGrp.appendChild(el('div', 'field-label', '远端专属同步目录'));
  const srpIn = el('input', 'code-mono');
  srpIn.value = state.syncRemotePath;
  srpIn.placeholder = '/root/autodl-tmp/orca';
  srpIn.addEventListener('input', () => {
    state.syncRemotePath = srpIn.value;
    state.syncDirty = true;
  });
  srpGrp.appendChild(srpIn);
  syncUserPathRow.appendChild(suGrp);
  syncUserPathRow.appendChild(srpGrp);
  syncBox.appendChild(syncUserPathRow);

  // Direction & Interval
  const syncModeRow = el('div', 'row nowrap');
  const sdGrp = el('div', 'field-group grow');
  sdGrp.appendChild(el('div', 'field-label', '同步方向'));
  const sdSel = el('select');
  for (const [val, lbl] of [
    ['push', '单向推送（本机 → 云端）'],
    ['pull', '单向拉取（云端 → 本机）'],
    ['bidirectional', '双向增量同步（取新不删）'],
  ]) {
    const o = el('option', '', lbl);
    o.value = val;
    if (state.syncDirection === val) o.selected = true;
    sdSel.appendChild(o);
  }
  sdSel.addEventListener('change', () => {
    state.syncDirection =
      sdSel.value === 'pull' || sdSel.value === 'bidirectional' ? sdSel.value : 'push';
    state.syncDirty = true;
  });
  sdGrp.appendChild(sdSel);

  const siGrp = el('div', 'field-group');
  siGrp.style.flex = '0 0 116px';
  siGrp.appendChild(el('div', 'field-label', '同步周期'));
  const siSel = el('select');
  for (const [val, lbl] of [
    ['0', '仅手动'],
    ['15', '每 15 分钟'],
    ['60', '每 1 小时'],
    ['1440', '每天 1 次'],
  ]) {
    const o = el('option', '', lbl);
    o.value = val;
    if (String(state.syncIntervalMinutes) === val) o.selected = true;
    siSel.appendChild(o);
  }
  siSel.addEventListener('change', () => {
    state.syncIntervalMinutes = Number(siSel.value) || 0;
    state.syncDirty = true;
  });
  siGrp.appendChild(siSel);
  syncModeRow.appendChild(sdGrp);
  syncModeRow.appendChild(siGrp);
  syncBox.appendChild(syncModeRow);

  // Auth type & isolated password
  const syncAuthRow = el('div', 'row nowrap');
  const saGrp = el('div', 'field-group');
  saGrp.style.flex = '0 0 108px';
  saGrp.appendChild(el('div', 'field-label', '认证方式'));
  const saSel = el('select');
  for (const [val, lbl] of [
    ['password', 'SSH 密码'],
    ['key', 'SSH 密钥'],
  ]) {
    const o = el('option', '', lbl);
    o.value = val;
    if (state.syncAuthType === val) o.selected = true;
    saSel.appendChild(o);
  }
  saSel.addEventListener('change', () => {
    state.syncAuthType = saSel.value === 'key' ? 'key' : 'password';
    state.syncDirty = true;
    render();
  });
  saGrp.appendChild(saSel);
  syncAuthRow.appendChild(saGrp);

  if (state.syncAuthType === 'password') {
    const pwGrp = el('div', 'field-group grow');
    const pwLbl = el('div', 'field-label');
    pwLbl.appendChild(el('span', '', 'SSH 密码（仅存 0600 密钥库）'));
    if (snap.config.syncPasswordConfigured) {
      pwLbl.appendChild(el('span', 'badge active', snap.config.syncPasswordMasked || '已配置'));
    }
    pwGrp.appendChild(pwLbl);
    const pwIn = document.createElement('input');
    pwIn.type = 'password';
    pwIn.autocomplete = 'off';
    pwIn.value = state.syncPasswordInput;
    pwIn.placeholder = snap.config.syncPasswordConfigured ? '留空保持已有密码，或输入新密码…' : '输入 SSH 密码…';
    pwIn.addEventListener('input', () => {
      state.syncPasswordInput = pwIn.value;
      state.syncDirty = true;
    });
    pwGrp.appendChild(pwIn);
    syncAuthRow.appendChild(pwGrp);
  }
  syncBox.appendChild(syncAuthRow);

  const buildSyncPayload = (): Partial<FileSyncConfig> => {
    const p = Number(state.syncRemotePort);
    return {
      enabled: state.syncEnabled,
      direction: state.syncDirection,
      intervalMinutes: state.syncIntervalMinutes,
      remoteHost: state.syncRemoteHost.trim(),
      remotePort: Number.isInteger(p) && p >= 1 && p <= 65535 ? p : 22,
      remoteUser: state.syncRemoteUser.trim() || 'root',
      remotePath: state.syncRemotePath.trim(),
      authType: state.syncAuthType,
      deleteExtra: state.syncDeleteExtra,
    };
  };

  const syncActRow = el('div', 'sync-act-row');
  const saveSyncBtn = el('button', 'primary', '保存同步');
  saveSyncBtn.addEventListener('click', async () => {
    const res = await orca.plugin.request('sync.save', {
      syncConfig: buildSyncPayload(),
      syncPassword: state.syncPasswordInput.trim() || undefined,
    });
    state.syncPasswordInput = '';
    if (res.ok) {
      state.syncDirty = false;
      state.syncFeedback = { ok: true, message: res.message };
      await loadSnapshot({ silent: true });
    } else {
      state.syncFeedback = { ok: false, message: res.message };
    }
    setBanner(res.ok ? 'ok' : 'err', res.message);
    render();
  });

  const testSyncBtn = el('button', '', state.syncTesting ? '测通中…' : '测试连接');
  testSyncBtn.disabled = state.syncTesting || state.syncRunning;
  testSyncBtn.addEventListener('click', async () => {
    state.syncTesting = true;
    render();
    const res = await orca.plugin.request('sync.test', {
      syncConfig: buildSyncPayload(),
      syncPassword: state.syncPasswordInput.trim() || undefined,
    });
    state.syncTesting = false;
    state.syncFeedback = { ok: res.ok, message: res.message };
    setBanner(res.ok ? 'ok' : 'err', res.message);
    render();
  });

  const runSyncBtn = el('button', '', state.syncRunning ? '同步中…' : '立即同步');
  runSyncBtn.disabled = state.syncRunning || state.syncTesting;
  runSyncBtn.addEventListener('click', async () => {
    state.syncRunning = true;
    render();
    const res = await orca.plugin.request('sync.run', {
      syncConfig: buildSyncPayload(),
      syncPassword: state.syncPasswordInput.trim() || undefined,
    });
    state.syncRunning = false;
    state.syncFeedback = { ok: res.ok, message: res.message };
    if (res.ok) await loadSnapshot({ silent: true });
    setBanner(res.ok ? 'ok' : 'err', res.message);
    render();
  });

  syncActRow.appendChild(saveSyncBtn);
  syncActRow.appendChild(testSyncBtn);
  syncActRow.appendChild(runSyncBtn);
  if (state.syncAuthType === 'password' && snap.config.syncPasswordConfigured) {
    const clearPwBtn = el('button', 'danger', '清除密码');
    clearPwBtn.type = 'button';
    clearPwBtn.disabled = state.syncRunning || state.syncTesting;
    clearPwBtn.addEventListener('click', async () => {
      const res = await orca.plugin.request('sync.save', {
        syncConfig: buildSyncPayload(),
        clearSyncPassword: true,
      });
      state.syncPasswordInput = '';
      if (res.ok) await loadSnapshot({ silent: true });
      setBanner(res.ok ? 'warn' : 'err', res.ok ? '已从本机 0600 密钥库清除同步密码' : res.message);
      render();
    });
    syncActRow.appendChild(clearPwBtn);
  }
  syncBox.appendChild(syncActRow);

  const feedbackText =
    state.syncFeedback?.message ||
    (syncCfg.lastSyncMessage
      ? `上次同步（${syncCfg.lastSyncAt ? syncCfg.lastSyncAt.slice(0, 16).replace('T', ' ') : ''}）：${syncCfg.lastSyncMessage}`
      : '');
  if (feedbackText) {
    const fbOk = state.syncFeedback ? state.syncFeedback.ok : syncCfg.lastSyncStatus === 'ok';
    syncBox.appendChild(el('div', `test-result ${fbOk ? 'ok' : 'err'}`, feedbackText));
  }
  form.appendChild(syncBox);

  // === Card 3: Advanced Environment Settings (secondary fold, collapsed by default) ===
  const advFold = el('details', 'fold');
  advFold.open = state.advEnvOpen;
  advFold.addEventListener('toggle', () => {
    state.advEnvOpen = advFold.open;
  });
  advFold.appendChild(el('summary', '', '高级环境配置（草稿箱 · Agent · 界面模式）'));
  const advBody = el('div', 'field-group');
  advBody.style.gap = '8px';

  const drGroup = el('div', 'field-group');
  drGroup.appendChild(el('div', 'field-label', '草稿箱目录'));
  const drIn = el('input', 'code-mono');
  drIn.value = state.storageDraftsDir;
  drIn.placeholder = '~/.research-reader/drafts';
  drIn.addEventListener('input', () => {
    state.storageDraftsDir = drIn.value;
    state.storageDirty = true;
  });
  drGroup.appendChild(drIn);
  advBody.appendChild(drGroup);

  const pairRow = el('div', 'row nowrap');
  const amGroup = el('div', 'field-group grow');
  amGroup.appendChild(el('div', 'field-label', '附件模式'));
  const amSel = el('select');
  for (const [val, lbl] of [['relative', 'relative（相对路径）'], ['vault-wiki', 'vault-wiki（双链）']]) {
    const o = el('option', '', lbl);
    o.value = val;
    if (state.storageAttachmentMode === val) o.selected = true;
    amSel.appendChild(o);
  }
  amSel.addEventListener('change', () => {
    state.storageAttachmentMode = amSel.value === 'vault-wiki' ? 'vault-wiki' : 'relative';
    state.storageDirty = true;
  });
  amGroup.appendChild(amSel);

  const agGroup = el('div', 'field-group grow');
  agGroup.appendChild(el('div', 'field-label', '默认 Agent'));
  const agSel = el('select');
  for (const [val, lbl] of [
    ['auto', '自动 (Auto)'],
    ['codex', 'Codex'],
    ['claude', 'Claude Code'],
    ['dsh', 'DeepSeek Harness (dsh)'],
    ['antigravity', 'Antigravity'],
  ]) {
    const o = el('option', '', lbl);
    o.value = val;
    if (state.storageDefaultAgent === val) o.selected = true;
    agSel.appendChild(o);
  }
  agSel.addEventListener('change', () => {
    state.storageDefaultAgent = agSel.value;
    state.storageDirty = true;
  });
  agGroup.appendChild(agSel);
  pairRow.appendChild(amGroup);
  pairRow.appendChild(agGroup);
  advBody.appendChild(pairRow);

  const modeGroup = el('div', 'field-group');
  modeGroup.appendChild(el('label', 'field-label', '界面模式（切换即刻生效 · 默认自动探测）'));
  const modeSel = el('select');
  const modeOpts: Array<{ v: LayoutPreference; l: string }> = [
    { v: 'auto', l: '自动探测（推荐）' },
    { v: 'desktop', l: '桌面紧凑（顶部 3-Tab）' },
    { v: 'mobile', l: '手机触控（侧边抽屉）' },
  ];
  for (const mo of modeOpts) {
    const o = el('option', '', mo.l);
    o.value = mo.v;
    if (state.layoutPref === mo.v) o.selected = true;
    modeSel.appendChild(o);
  }
  modeSel.addEventListener('change', () => {
    state.layoutPref = normalizeLayoutPreference(modeSel.value);
    void orca.storage.set('layoutMode', state.layoutPref);
    syncMobileMode(false);
    render();
  });
  modeGroup.appendChild(modeSel);
  advBody.appendChild(modeGroup);

  const confirmRow = el('div', 'confirm-toggle-row');
  const confirmLbl = el('label');
  const confirmChk = document.createElement('input');
  confirmChk.type = 'checkbox';
  confirmChk.checked = snap.config.confirmTemplateBeforeRun !== false;
  confirmChk.addEventListener('change', async () => {
    const res = await orca.plugin.request('config.setConfirmTemplate', { enabled: confirmChk.checked });
    if (res.ok) await loadSnapshot({ silent: true });
    setBanner(res.ok ? 'ok' : 'err', res.message);
  });
  confirmLbl.appendChild(confirmChk);
  confirmLbl.appendChild(el('span', '', '解读前交互确认提示词（默认预选工作台当前项）'));
  confirmRow.appendChild(confirmLbl);
  advBody.appendChild(confirmRow);

  const note = el('div', 'muted');
  note.textContent = `配置文件：${snap.configPath}`;
  advBody.appendChild(note);

  advFold.appendChild(advBody);
  form.appendChild(advFold);

  safeFold.appendChild(form);
  container.appendChild(safeFold);
}

function splitNonEmptyLines(s: string): string[] {
  return s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
}

function splitCsvItems(s: string): string[] {
  return s.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
}

async function saveTemplateCanvas(mode: 'overwrite' | 'new_version', customMsg?: string): Promise<void> {
  const draft = state.activeTemplateDraft;
  if (!draft) return;
  const contentBody = state.canvasMode === 'source' ? state.sourceDraft : state.activeBody;
  if (draft.mode === 'create') {
    const res = await orca.plugin.request('template.create', {
      templateId: draft.templateId.trim(),
      version: (draft.newVersion || 'v1.0').trim(),
      name: draft.name.trim(),
      precision: draft.precision,
      domain: draft.domain || 'custom',
      description: draft.description.trim(),
      summaryFocus: draft.summaryFocus.trim(),
      searchDirections: splitNonEmptyLines(draft.searchDirectionsText),
      preferredSources: draft.preferredSources,
      matchKeywords: splitCsvItems(draft.matchKeywordsText),
      content: contentBody,
      changelog: draft.changelog.trim() || '初始创建',
      autoSuffix: true,
    });
    if (!res.ok || !res.templateId || !res.version) {
      setBanner('err', res.message || '新建失败');
      return;
    }
    state.selectedTemplateKey = `${res.templateId}@${res.version}`;
    draft.mode = 'edit';
    draft.templateId = res.templateId;
    draft.baseVersion = res.version;
    draft.name = res.name || draft.name;
    draft.newVersion = '';
    state.activeTemplateSource = 'user';
    state.activeTemplateStatus = 'active';
    state.activeTemplateFilePath = res.filePath || res.template?.filePath || '';
    state.activeTemplateDirty = false;
    state.sourceDirty = false;
    state.activeBody = res.template?.body || contentBody;
    state.sourceDraft = state.activeBody;
    await loadSnapshot({ silent: true });
    notifyMobileCanvasFocused();
    setBanner('ok', res.message || '已新建提示词蓝图');
    return;
  }

  const res = await orca.plugin.request('template.update', {
    templateId: draft.templateId,
    version: draft.baseVersion,
    mode,
    newVersion: mode === 'new_version' ? draft.newVersion.trim() || undefined : undefined,
    name: draft.name.trim(),
    precision: draft.precision,
    domain: draft.domain,
    description: draft.description.trim(),
    summaryFocus: draft.summaryFocus.trim(),
    searchDirections: splitNonEmptyLines(draft.searchDirectionsText),
    preferredSources: draft.preferredSources,
    matchKeywords: splitCsvItems(draft.matchKeywordsText),
    content: contentBody,
    changelog: draft.changelog.trim(),
  });
  if (!res.ok || !res.templateId || !res.version) {
    setBanner('err', res.message || '保存失败');
    return;
  }
  state.selectedTemplateKey = `${res.templateId}@${res.version}`;
  draft.baseVersion = res.version;
  draft.newVersion = '';
  state.activeTemplateSource = 'user';
  state.activeTemplateFilePath = res.filePath || res.template?.filePath || state.activeTemplateFilePath;
  state.activeTemplateDirty = false;
  state.sourceDirty = false;
  if (res.template?.body !== undefined) {
    state.activeBody = res.template.body;
    state.sourceDraft = state.activeBody;
  }
  await loadSnapshot({ silent: true });
  notifyMobileCanvasFocused();
  setBanner('ok', customMsg || res.message || '已保存');
}

async function duplicateTemplateCanvas(): Promise<void> {
  const draft = state.activeTemplateDraft;
  if (!draft) return;
  const contentBody = state.canvasMode === 'source' ? state.sourceDraft : state.activeBody;
  const res = await orca.plugin.request('template.create', {
    templateId: draft.templateId || 'custom-template',
    version: 'v1.0',
    name: draft.name.trim() || draft.templateId || '自定义提示词',
    precision: draft.precision,
    domain: draft.domain || 'custom',
    description: draft.description.trim(),
    summaryFocus: draft.summaryFocus.trim(),
    searchDirections: splitNonEmptyLines(draft.searchDirectionsText),
    preferredSources: draft.preferredSources,
    matchKeywords: splitCsvItems(draft.matchKeywordsText),
    content: contentBody,
    changelog: `复制自 ${draft.templateId}@${draft.baseVersion}`,
    autoSuffix: true,
  });
  if (!res.ok || !res.templateId || !res.version) {
    setBanner('err', res.message || '复制失败');
    return;
  }
  state.selectedTemplateKey = `${res.templateId}@${res.version}`;
  draft.mode = 'edit';
  draft.templateId = res.templateId;
  draft.baseVersion = res.version;
  draft.name = res.name || draft.name;
  draft.newVersion = '';
  state.activeTemplateSource = 'user';
  state.activeTemplateStatus = 'active';
  state.activeTemplateFilePath = res.filePath || res.template?.filePath || '';
  state.activeTemplateDirty = false;
  state.sourceDirty = false;
  if (res.template?.body !== undefined) {
    state.activeBody = res.template.body;
    state.sourceDraft = state.activeBody;
  }
  await loadSnapshot({ silent: true });
  notifyMobileCanvasFocused();
  setBanner('ok', res.message || `已复制新模板：${res.templateId}@${res.version}`);
}

function openTemplateEditorForCreate(): void {
  clearSelection();
  state.editingBlockId = null;
  state.tplDiffOpen = false;
  state.tplEditor = null;
  state.mobileDrawerOpen = false;
  state.mobileActionsSheetOpen = false;
  state.mobileDiffSheetOpen = false;
  state.mobileTplDiffSheetOpen = false;
  state.activeNoteKind = 'template';
  state.activeArticleId = null;
  state.activeArticle = null;
  state.activeVaultRelPath = null;
  state.activeProposal = null;
  state.activeTemplateFilePath = '';
  const scaffold = defaultTemplateBodyScaffold('自定义研究模板');
  state.activeTemplateDraft = {
    mode: 'create',
    baseVersion: 'v1.0',
    templateId: '',
    name: '',
    precision: '调研级',
    domain: 'custom',
    description: '',
    summaryFocus: '',
    searchDirectionsText: '',
    preferredSources: ['jina_reader', 'host_web_search', 'local_vault'],
    matchKeywordsText: '',
    content: scaffold,
    changelog: '初始创建',
    saveMode: 'overwrite',
    newVersion: 'v1.0',
  };
  state.activeTemplateSource = 'user';
  state.activeTemplateStatus = 'active';
  state.activeTemplatePropsOpen = true;
  state.activeTemplateDirty = false;
  state.activeBody = scaffold;
  state.sourceDraft = scaffold;
  state.sourceDirty = false;
  state.viewMode = 'canvas';
  state.canvasMode = 'review';
  render();
}

async function openTemplateEditorForEdit(tpl: TemplateListItem): Promise<void> {
  clearSelection();
  state.editingBlockId = null;
  state.tplDiffOpen = false;
  state.tplEditor = null;
  const res = await orca.plugin.request('template.get', {
    templateId: tpl.templateId,
    version: tpl.version,
  });
  if (!res.ok || !res.template) {
    setBanner('err', res.message || '加载模板详情失败');
    return;
  }
  const full = res.template;
  state.mobileDrawerOpen = false;
  state.mobileActionsSheetOpen = false;
  state.mobileDiffSheetOpen = false;
  state.mobileTplDiffSheetOpen = false;
  state.activeNoteKind = 'template';
  state.activeArticleId = null;
  state.activeArticle = null;
  state.activeVaultRelPath = null;
  state.activeTemplateFilePath = full.filePath || '';
  state.activeTemplateDraft = {
    mode: 'edit',
    baseVersion: full.version,
    templateId: full.templateId,
    name: full.name,
    precision: full.precision || '精读级',
    domain: full.domain || '',
    description: full.description || '',
    summaryFocus: full.summaryFocus || '',
    searchDirectionsText: (full.searchDirections || []).join('\n'),
    preferredSources: [...(full.preferredSources || [])],
    matchKeywordsText: (full.matchKeywords || []).join(', '),
    content: full.body || '',
    changelog: '',
    saveMode: 'overwrite',
    newVersion: '',
  };
  state.activeTemplateSource = full.source === 'bundled' ? 'bundled' : 'user';
  state.activeTemplateStatus = full.status === 'archived' ? 'archived' : 'active';
  state.activeTemplatePropsOpen = false;
  state.activeTemplateDirty = false;
  state.activeBody = full.body || '';
  state.sourceDraft = state.activeBody;
  state.sourceDirty = false;
  const pKey = `tpl:${full.templateId}@${full.version}`;
  state.activeProposal = state.snapshot?.pendingProposals?.[pKey] || null;
  state.viewMode = 'canvas';
  state.canvasMode = 'review';
  notifyMobileCanvasFocused();
  render();
}

function renderInlineDiffLines(container: HTMLElement, diffText: string): void {
  const lines = parseUnifiedDiffLines(diffText || '');
  if (lines.length === 0) {
    container.appendChild(el('div', 'diff-line diff-meta', '（两个版本内容完全一致，无差异）'));
    return;
  }
  for (const dl of lines) {
    const cls =
      dl.kind === 'add'
        ? 'diff-add'
        : dl.kind === 'del'
          ? 'diff-del'
          : dl.kind === 'hunk'
            ? 'diff-hunk'
            : 'diff-meta';
    container.appendChild(el('div', `diff-line ${cls}`, dl.text));
  }
}

function renderDirtyWarnBar(): HTMLElement {
  const bar = el('div', 'mobile-dirty-bar');
  bar.appendChild(el('span', '', '有未保存的修改'));
  const btns = el('div', 'row nowrap');
  const keepBtn = el('button', 'btn-subtle', '继续编辑');
  keepBtn.addEventListener('click', () => {
    state.mobileDirtyWarn = false;
    render();
  });
  const dropBtn = el('button', 'danger', '放弃修改');
  dropBtn.addEventListener('click', () => closeMobileSubpage(true));
  btns.appendChild(keepBtn);
  btns.appendChild(dropBtn);
  bar.appendChild(btns);
  return bar;
}

function renderMobileDrawerTabs(container: HTMLElement, snap: LibrarySnapshot): void {
  const activeTplCount = snap.templates.filter((t) => t.status === 'active').length;
  const readySrcCount = (snap.sourcesSnapshot?.sources || []).filter((s) => s.status === 'ready').length;
  const tabs = el('div', 'tabs');
  const switchTab = (next: HomeTab) => {
    if (state.homeTab !== next && state.banner && state.banner.tone !== 'err') state.banner = null;
    state.homeTab = next;
    state.confirmDeleteSourceId = null;
    render();
  };
  const tLib = el('button', state.homeTab === 'library' ? 'tab-btn active' : 'tab-btn', '文档库');
  tLib.addEventListener('click', () => switchTab('library'));
  const tTpl = el('button', state.homeTab === 'templates' ? 'tab-btn active' : 'tab-btn');
  tTpl.appendChild(document.createTextNode('提示词'));
  tTpl.appendChild(el('span', 'tab-count', `${activeTplCount}`));
  tTpl.addEventListener('click', () => switchTab('templates'));
  const tSrc = el('button', state.homeTab === 'sources' ? 'tab-btn active' : 'tab-btn');
  tSrc.appendChild(document.createTextNode('检索源'));
  tSrc.appendChild(el('span', 'tab-count', `${readySrcCount}`));
  tSrc.addEventListener('click', () => switchTab('sources'));
  tabs.appendChild(tLib);
  tabs.appendChild(tTpl);
  tabs.appendChild(tSrc);
  container.appendChild(tabs);
}

function renderMobileSubpageContent(wrap: HTMLElement, snap: LibrarySnapshot): boolean {
  const hasSub = Boolean(state.tplEditor || state.tplDiffOpen || state.sourceFormOpen);
  if (!hasSub) return false;
  const title = state.tplEditor
    ? state.tplEditor.mode === 'create'
      ? '新建提示词蓝图'
      : `编辑 ${state.tplEditor.templateId}@${state.tplEditor.baseVersion}`
    : state.tplDiffOpen
      ? state.tplDiffTitle || '版本差异对比'
      : state.sourceForm.editingId
        ? `编辑来源：${state.sourceForm.editingId}`
        : '新增自定义检索源';

  const head = el('div', 'drawer-subpage-head');
  const backBtn = el('button', 'ghost', '‹ 返回');
  backBtn.addEventListener('click', () => closeMobileSubpage(false));
  head.appendChild(backBtn);
  head.appendChild(el('div', 'drawer-subpage-title', title));
  const spacer = el('span', '', '');
  spacer.style.width = '52px';
  head.appendChild(spacer);
  wrap.appendChild(head);

  if (state.mobileDirtyWarn) {
    wrap.appendChild(renderDirtyWarnBar());
  }
  const b = renderBanner();
  if (b) wrap.appendChild(b);

  const body = el('div', 'mobile-drawer-body');
  const footer = el('div', 'drawer-sticky-footer');
  if (state.tplEditor) {
    renderTemplateEditorDrawer(body, snap, state.tplEditor, footer);
  } else if (state.tplDiffOpen) {
    const box = el('div', 'inline-drawer');
    const diffBox = el('div', 'tpl-diff-box');
    diffBox.style.maxHeight = 'none';
    renderInlineDiffLines(diffBox, state.tplDiffText);
    box.appendChild(diffBox);
    body.appendChild(box);
  } else if (state.sourceFormOpen) {
    renderSourceFormDrawer(body, snap, footer);
  }
  wrap.appendChild(body);
  if (footer.childNodes.length > 0) wrap.appendChild(footer);
  return true;
}

function renderMobileSideDrawer(root: HTMLElement, snap: LibrarySnapshot): void {
  const backdrop = el('div', 'mobile-drawer-backdrop');
  backdrop.addEventListener('click', (ev) => {
    if (ev.target !== backdrop) return;
    if (
      (state.tplEditor && state.tplEditorDirty) ||
      (state.sourceFormOpen && state.sourceFormDirty)
    ) {
      state.mobileDirtyWarn = true;
      render();
      return;
    }
    state.mobileDrawerOpen = false;
    state.mobileDirtyWarn = false;
    render();
  });

  const drawer = el('div', 'mobile-drawer');
  drawer.addEventListener('click', (ev) => ev.stopPropagation());

  if (!renderMobileSubpageContent(drawer, snap)) {
    const head = el('div', 'mobile-drawer-head');
    const titleWrap = el('div', 'topbar-title');
    titleWrap.appendChild(el('span', '', '📚'));
    titleWrap.appendChild(el('span', 'ellipsis', '研读工作台'));
    head.appendChild(titleWrap);

    const right = el('div', 'row nowrap');
    const currentDepth: ResearchDepth = snap.sourcesSnapshot?.researchDepth || 'standard';
    const depthSeg = el('div', 'seg-toggle');
    const stdBtn = el('button', `seg-btn ${currentDepth === 'standard' ? 'active' : ''}`, '标准');
    stdBtn.addEventListener('click', async () => {
      if (currentDepth === 'standard') return;
      const res = await orca.plugin.request('sources.updateSettings', { researchDepth: 'standard' });
      if (res.ok) await loadSnapshot({ silent: true });
      setBanner(res.ok ? 'ok' : 'err', res.message);
    });
    const deepBtn = el('button', `seg-btn ${currentDepth === 'deep' ? 'active deep' : ''}`, '深度');
    deepBtn.addEventListener('click', async () => {
      if (currentDepth === 'deep') return;
      const res = await orca.plugin.request('sources.updateSettings', { researchDepth: 'deep' });
      if (res.ok) await loadSnapshot({ silent: true });
      setBanner(res.ok ? 'ok' : 'err', res.message);
    });
    depthSeg.appendChild(stdBtn);
    depthSeg.appendChild(deepBtn);
    right.appendChild(depthSeg);

    const closeBtn = el('button', 'mobile-icon-btn', '✕');
    closeBtn.setAttribute('aria-label', '关闭操作台');
    closeBtn.addEventListener('click', () => {
      state.mobileDrawerOpen = false;
      render();
    });
    right.appendChild(closeBtn);
    head.appendChild(right);
    drawer.appendChild(head);

    renderMobileDrawerTabs(drawer, snap);
    const b = renderBanner();
    if (b) drawer.appendChild(b);

    const body = el('div', 'mobile-drawer-body');
    const footer = el('div', 'drawer-sticky-footer');
    if (state.homeTab === 'library') {
      renderStatusFilterPills(body, snap);
      if (state.latestAlertId) {
        const latestArt = snap.articles.find((a) => a.id === state.latestAlertId);
        if (latestArt) {
          const alert = el('div', 'latest-alert');
          alert.appendChild(el('span', 'grow ellipsis', `刚更新：${latestArt.title}`));
          const openBtn = el('button', 'primary', '打开审阅');
          openBtn.addEventListener('click', () => void openCanvasArticle(latestArt.id));
          alert.appendChild(openBtn);
          body.appendChild(alert);
        }
      }
      renderLibraryTab(body, snap);
    } else if (state.homeTab === 'templates') {
      renderTemplatesTab(body, snap);
    } else {
      renderSourcesTab(body, snap);
    }
    drawer.appendChild(body);
    if (footer.childNodes.length > 0) drawer.appendChild(footer);
  }

  backdrop.appendChild(drawer);
  root.appendChild(backdrop);
}

function renderTemplateEditorDrawer(
  container: HTMLElement,
  snap: LibrarySnapshot,
  draft: TemplateEditorDraft,
  footerHost?: HTMLElement
): void {
  const box = el('div', 'inline-drawer');
  box.addEventListener('input', () => { state.tplEditorDirty = true; });
  box.addEventListener('change', () => { state.tplEditorDirty = true; });
  if (!state.isMobile) {
    const head = el('div', 'row between');
    head.appendChild(
      el('div', 'card-title', draft.mode === 'create' ? '新建研究提示词蓝图' : `编辑提示词：${draft.templateId}@${draft.baseVersion}`)
    );
    const closeBtn = el('button', 'ghost', '收起');
    closeBtn.addEventListener('click', () => {
      state.tplEditor = null;
      state.tplEditorDirty = false;
      render();
    });
    head.appendChild(closeBtn);
    box.appendChild(head);
  }

  const g1 = el('div', 'form-grid-2');
  const nameGrp = el('div', 'field-group');
  nameGrp.appendChild(el('label', 'field-label', '直观名称（场景 · 动作）'));
  const nameIn = el('input');
  nameIn.placeholder = '如：竞品复盘 · 优势与风险拆解';
  nameIn.value = draft.name;
  nameIn.addEventListener('input', () => { draft.name = nameIn.value; });
  nameGrp.appendChild(nameIn);
  g1.appendChild(nameGrp);

  const precGrp = el('div', 'field-group');
  precGrp.appendChild(el('label', 'field-label', '精度标签'));
  const precSel = el('select');
  for (const p of PRECISION_OPTIONS) {
    const o = el('option', '', p);
    o.value = p;
    if (draft.precision === p) o.selected = true;
    precSel.appendChild(o);
  }
  precSel.addEventListener('change', () => { draft.precision = precSel.value; });
  precGrp.appendChild(precSel);
  g1.appendChild(precGrp);
  box.appendChild(g1);

  if (draft.mode === 'create') {
    const gId = el('div', 'form-grid-2');
    const idGrp = el('div', 'field-group');
    idGrp.appendChild(el('label', 'field-label', '模板 ID（英文/数字/-/_）'));
    const idIn = el('input');
    idIn.placeholder = '如：meeting-review';
    idIn.value = draft.templateId;
    idIn.addEventListener('input', () => { draft.templateId = idIn.value; });
    idGrp.appendChild(idIn);
    gId.appendChild(idGrp);

    const verGrp = el('div', 'field-group');
    verGrp.appendChild(el('label', 'field-label', '初始版本'));
    const verIn = el('input');
    verIn.placeholder = 'v1.0';
    verIn.value = draft.newVersion || 'v1.0';
    verIn.addEventListener('input', () => { draft.newVersion = verIn.value; });
    verGrp.appendChild(verIn);
    gId.appendChild(verGrp);
    box.appendChild(gId);
  }

  const sfGrp = el('div', 'field-group');
  sfGrp.appendChild(el('label', 'field-label', '① 初读总结方向（决定先抓什么）'));
  const sfIn = state.isMobile ? el('textarea') : el('input');
  if (state.isMobile) (sfIn as HTMLTextAreaElement).rows = 2;
  sfIn.placeholder = '一句话说明初步总结重点，会显示在对话区 4 行回执中';
  sfIn.value = draft.summaryFocus;
  sfIn.addEventListener('input', () => { draft.summaryFocus = sfIn.value; });
  sfGrp.appendChild(sfIn);
  box.appendChild(sfGrp);

  const sdGrp = el('div', 'field-group');
  sdGrp.appendChild(el('label', 'field-label', '② 扩展检索方向（每行一条）'));
  const sdArea = el('textarea');
  sdArea.rows = 3;
  sdArea.placeholder = '如：\nOpenAlex 前后引用溯源\nGitHub 复现与已知缺陷\n本地 Vault 历史笔记对照';
  sdArea.value = draft.searchDirectionsText;
  sdArea.addEventListener('input', () => { draft.searchDirectionsText = sdArea.value; });
  sdGrp.appendChild(sdArea);
  box.appendChild(sdGrp);

  const srcGrp = el('div', 'field-group');
  srcGrp.appendChild(el('label', 'field-label', '优先调用检索源（点击切换）'));
  const chipGroup = el('div', 'chip-group');
  const allSources = snap.sourcesSnapshot?.sources || [];
  for (const s of allSources) {
    const selected = draft.preferredSources.includes(s.id);
    const chip = el('button', `chip-btn ${selected ? 'selected' : ''}`, s.name);
    chip.type = 'button';
    chip.title = s.roleSummary;
    chip.addEventListener('click', () => {
      if (draft.preferredSources.includes(s.id)) {
        draft.preferredSources = draft.preferredSources.filter((x) => x !== s.id);
      } else {
        draft.preferredSources = [...draft.preferredSources, s.id];
      }
      render();
    });
    chipGroup.appendChild(chip);
  }
  srcGrp.appendChild(chipGroup);
  box.appendChild(srcGrp);

  const descGrp = el('div', 'field-group');
  descGrp.appendChild(el('label', 'field-label', '简介（适用场景）'));
  const descIn = state.isMobile ? el('textarea') : el('input');
  if (state.isMobile) (descIn as HTMLTextAreaElement).rows = 2;
  descIn.placeholder = '简明描述什么时候用这套提示词';
  descIn.value = draft.description;
  descIn.addEventListener('input', () => { draft.description = descIn.value; });
  descGrp.appendChild(descIn);
  box.appendChild(descGrp);

  const kwGrp = el('div', 'field-group');
  kwGrp.appendChild(el('label', 'field-label', '自动推荐关键词（逗号分隔）'));
  const kwIn = el('input');
  kwIn.placeholder = '如：竞品, 格局, pricing, landscape';
  kwIn.value = draft.matchKeywordsText;
  kwIn.addEventListener('input', () => { draft.matchKeywordsText = kwIn.value; });
  kwGrp.appendChild(kwIn);
  box.appendChild(kwGrp);

  const bodyGrp = el('div', 'field-group');
  bodyGrp.appendChild(el('label', 'field-label', '③ 提示词正文与输出骨架（Markdown，自动保留底座护栏）'));
  const bodyArea = el('textarea', 'mono');
  bodyArea.rows = 7;
  bodyArea.value = draft.content;
  bodyArea.addEventListener('input', () => { draft.content = bodyArea.value; });
  bodyGrp.appendChild(bodyArea);
  box.appendChild(bodyGrp);

  const clGrp = el('div', 'field-group');
  clGrp.appendChild(el('label', 'field-label', '变更说明（可选）'));
  const clIn = el('input');
  clIn.placeholder = '如：强化反例核查与本地笔记对照要求';
  clIn.value = draft.changelog;
  clIn.addEventListener('input', () => { draft.changelog = clIn.value; });
  clGrp.appendChild(clIn);
  box.appendChild(clGrp);

  const splitLines = (s: string) => s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const splitCsv = (s: string) => s.split(/[,，]/).map((x) => x.trim()).filter(Boolean);

  const btnRow = el('div', 'row');
  if (draft.mode === 'create') {
    const createBtn = el('button', 'primary', '保存并新建提示词');
    createBtn.addEventListener('click', async () => {
      const res = await orca.plugin.request('template.create', {
        templateId: draft.templateId.trim(),
        version: (draft.newVersion || 'v1.0').trim(),
        name: draft.name.trim(),
        precision: draft.precision,
        domain: draft.domain || 'custom',
        description: draft.description.trim(),
        summaryFocus: draft.summaryFocus.trim(),
        searchDirections: splitLines(draft.searchDirectionsText),
        preferredSources: draft.preferredSources,
        matchKeywords: splitCsv(draft.matchKeywordsText),
        content: draft.content,
        changelog: draft.changelog.trim() || '初始创建',
      });
      if (!res.ok) {
        setBanner('err', res.message || '新建失败');
        return;
      }
      state.selectedTemplateKey = `${res.templateId}@${res.version}`;
      state.tplEditor = null;
      state.tplEditorDirty = false;
      state.mobileDirtyWarn = false;
      await loadSnapshot({ silent: true });
      setBanner('ok', res.message || '已新建提示词');
    });
    btnRow.appendChild(createBtn);
  } else {
    const saveOverwrite = el('button', 'primary', '覆盖保存当前版本');
    saveOverwrite.addEventListener('click', async () => {
      const res = await orca.plugin.request('template.update', {
        templateId: draft.templateId,
        version: draft.baseVersion,
        mode: 'overwrite',
        name: draft.name.trim(),
        precision: draft.precision,
        domain: draft.domain,
        description: draft.description.trim(),
        summaryFocus: draft.summaryFocus.trim(),
        searchDirections: splitLines(draft.searchDirectionsText),
        preferredSources: draft.preferredSources,
        matchKeywords: splitCsv(draft.matchKeywordsText),
        content: draft.content,
        changelog: draft.changelog.trim(),
      });
      if (!res.ok) {
        setBanner('err', res.message || '保存失败');
        return;
      }
      state.selectedTemplateKey = `${res.templateId}@${res.version}`;
      if (res.diff) {
        state.tplDiffOpen = true;
        state.tplDiffText = res.diff;
        state.tplDiffTitle = `最近保存变更（${res.templateId}@${res.version}）`;
      }
      state.tplEditor = null;
      state.tplEditorDirty = false;
      state.mobileDirtyWarn = false;
      await loadSnapshot({ silent: true });
      setBanner('ok', res.message || '已保存');
    });
    const verIn = el('input');
    verIn.style.width = '72px';
    verIn.placeholder = '自动+0.1';
    verIn.value = draft.newVersion;
    verIn.addEventListener('input', () => { draft.newVersion = verIn.value; });
    const saveNewVer = el('button', 'active', '存为新版本');
    saveNewVer.addEventListener('click', async () => {
      const res = await orca.plugin.request('template.update', {
        templateId: draft.templateId,
        version: draft.baseVersion,
        mode: 'new_version',
        newVersion: draft.newVersion.trim() || undefined,
        name: draft.name.trim(),
        precision: draft.precision,
        domain: draft.domain,
        description: draft.description.trim(),
        summaryFocus: draft.summaryFocus.trim(),
        searchDirections: splitLines(draft.searchDirectionsText),
        preferredSources: draft.preferredSources,
        matchKeywords: splitCsv(draft.matchKeywordsText),
        content: draft.content,
        changelog: draft.changelog.trim(),
      });
      if (!res.ok) {
        setBanner('err', res.message || '另存新版本失败');
        return;
      }
      state.selectedTemplateKey = `${res.templateId}@${res.version}`;
      if (res.diff) {
        state.tplDiffOpen = true;
        state.tplDiffText = res.diff;
        state.tplDiffTitle = `版本差异：${draft.baseVersion} → ${res.version}`;
      }
      state.tplEditor = null;
      state.tplEditorDirty = false;
      state.mobileDirtyWarn = false;
      await loadSnapshot({ silent: true });
      setBanner('ok', res.message || '已存为新版本');
    });
    btnRow.appendChild(saveOverwrite);
    btnRow.appendChild(verIn);
    btnRow.appendChild(saveNewVer);
    if (footerHost) {
      const fRow1 = el('div', 'row nowrap');
      saveOverwrite.textContent = '保存当前版本';
      saveNewVer.textContent = '存为新版本';
      fRow1.appendChild(saveOverwrite);
      fRow1.appendChild(saveNewVer);
      const fRow2 = el('div', 'row nowrap');
      verIn.style.width = '';
      verIn.style.flex = '';
      verIn.style.minHeight = '36px';
      verIn.placeholder = '新版本号（可选，如 v1.1）';
      fRow2.appendChild(verIn);
      const cancelBtn = el('button', 'ghost compact', '取消');
      cancelBtn.addEventListener('click', () => {
        state.tplEditor = null;
        state.tplEditorDirty = false;
        state.mobileDirtyWarn = false;
        render();
      });
      fRow2.appendChild(cancelBtn);
      footerHost.appendChild(fRow1);
      footerHost.appendChild(fRow2);
      container.appendChild(box);
      return;
    }
  }
  const cancelBtn = el('button', 'ghost', '取消');
  cancelBtn.addEventListener('click', () => {
    state.tplEditor = null;
    state.tplEditorDirty = false;
    state.mobileDirtyWarn = false;
    render();
  });
  btnRow.appendChild(cancelBtn);
  if (footerHost) footerHost.appendChild(btnRow);
  else box.appendChild(btnRow);
  container.appendChild(box);
}

function renderTemplatesTab(container: HTMLElement, snap: LibrarySnapshot): void {
  const card = el('div', 'card');
  const defDisplay = snap.config.defaultTemplateVersion
    ? `${snap.config.defaultTemplate}@${snap.config.defaultTemplateVersion}`
    : snap.config.defaultTemplate;

  const headRow = el('div', 'row between');
  const headText = el('div', 'grow');
  headText.appendChild(el('div', 'card-title', '研究提示词蓝图'));
  headText.appendChild(
    el(
      'div',
      'card-sub',
      state.isMobile
        ? `当前默认：${defDisplay} · 点选编辑，右侧设默认`
        : `当前默认：${defDisplay} · 点选打开编辑区`
    )
  );
  headRow.appendChild(headText);
  const newBtn = el('button', 'primary', '+ 新建');
  newBtn.addEventListener('click', () => {
    if (state.isMobile) {
      openTemplateEditorForCreate();
    } else {
      state.tplQuickCreateOpen = !state.tplQuickCreateOpen;
      render();
    }
  });
  headRow.appendChild(newBtn);
  card.appendChild(headRow);

  if (!state.isMobile && state.tplQuickCreateOpen) {
    const qc = el('div', 'tpl-quick-create');
    const nameIn = el('input');
    nameIn.placeholder = '新提示词中文名（如：竞品拆解）';
    nameIn.value = state.tplQuickCreateName;
    nameIn.addEventListener('input', () => (state.tplQuickCreateName = nameIn.value));
    const pSel = el('select');
    for (const p of ['速览级', '调研级', '核查级', '工程级', '硬核级', '综合级', '创作级']) {
      const o = el('option', '', p);
      o.value = p;
      if (state.tplQuickCreatePrecision === p) o.selected = true;
      pSel.appendChild(o);
    }
    pSel.addEventListener('change', () => (state.tplQuickCreatePrecision = pSel.value));
    const fIn = el('input');
    fIn.placeholder = '可选：一句话初读聚焦…';
    fIn.value = state.tplQuickCreateFocus;
    fIn.addEventListener('input', () => (state.tplQuickCreateFocus = fIn.value));
    const btnRow = el('div', 'row');
    const okBtn = el('button', 'primary', '创建并在编辑区打开');
    okBtn.addEventListener('click', async () => {
      const cleanName = state.tplQuickCreateName.trim();
      if (!cleanName) {
        setBanner('warn', '请输入提示词名称');
        return;
      }
      const slug =
        cleanName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || `custom-${Date.now().toString(36)}`;
      const res = await orca.plugin.request('template.create', {
        templateId: slug,
        name: cleanName,
        version: 'v1.0',
        precision: state.tplQuickCreatePrecision,
        summaryFocus: state.tplQuickCreateFocus.trim(),
        content: defaultTemplateBodyScaffold(cleanName),
        autoSuffix: true,
      });
      if (!res.ok || !res.templateId) {
        setBanner('err', res.message || '创建提示词失败');
        return;
      }
      state.tplQuickCreateOpen = false;
      state.tplQuickCreateName = '';
      state.tplQuickCreateFocus = '';
      state.selectedTemplateKey = `${res.templateId}@${res.version || 'v1.0'}`;
      await loadSnapshot({ silent: true });
      const openRes = await orca.plugin.request('editor.openTarget', {
        kind: 'template',
        templateId: res.templateId,
        version: res.version || 'v1.0',
      });
      setBanner(openRes.ok ? 'ok' : 'warn', openRes.message || `已创建 ${res.templateId}`);
      render();
    });
    const cancelBtn = el('button', 'ghost', '取消');
    cancelBtn.addEventListener('click', () => {
      state.tplQuickCreateOpen = false;
      render();
    });
    btnRow.appendChild(okBtn);
    btnRow.appendChild(cancelBtn);
    qc.appendChild(nameIn);
    qc.appendChild(pSel);
    qc.appendChild(fIn);
    qc.appendChild(btnRow);
    card.appendChild(qc);
  }

  // A3: Pre-reading interactive prompt confirmation toggle (default ON)
  const confirmRow = el('div', 'confirm-toggle-row');
  const confirmLbl = el('label');
  const confirmChk = document.createElement('input');
  confirmChk.type = 'checkbox';
  confirmChk.checked = snap.config.confirmTemplateBeforeRun !== false;
  confirmChk.addEventListener('change', async () => {
    const res = await orca.plugin.request('config.setConfirmTemplate', { enabled: confirmChk.checked });
    if (res.ok) await loadSnapshot({ silent: true });
    setBanner(res.ok ? 'ok' : 'err', res.message);
  });
  confirmLbl.appendChild(confirmChk);
  confirmLbl.appendChild(el('span', '', '解读前确认提示词'));
  confirmRow.appendChild(confirmLbl);
  confirmRow.appendChild(
    el('span', 'muted', snap.config.confirmTemplateBeforeRun !== false ? '默认预选当前项' : '免确认直跑')
  );
  card.appendChild(confirmRow);

  // Filter chips: 启用中 / 全部 / 已归档
  const filterRow = el('div', 'chip-group');
  const filterOpts: Array<{ id: TemplateFilter; label: string }> = [
    { id: 'active', label: `启用中 (${snap.templates.filter((t) => t.status === 'active').length})` },
    { id: 'all', label: `全部 (${snap.templates.length})` },
    { id: 'archived', label: `已归档 (${snap.templates.filter((t) => t.status !== 'active').length})` },
  ];
  for (const fo of filterOpts) {
    const fBtn = el('button', `chip-btn ${state.templateFilter === fo.id ? 'selected' : ''}`, fo.label);
    fBtn.addEventListener('click', () => {
      state.templateFilter = fo.id;
      render();
    });
    filterRow.appendChild(fBtn);
  }
  card.appendChild(filterRow);

  const isDef = (t: TemplateListItem) =>
    t.templateId === snap.config.defaultTemplate &&
    (!snap.config.defaultTemplateVersion ? t.status === 'active' : t.version === snap.config.defaultTemplateVersion);

  const visible = snap.templates.filter((t) => {
    if (state.templateFilter === 'active') return t.status === 'active';
    if (state.templateFilter === 'archived') return t.status !== 'active';
    return true;
  });

  const scrollWrap = el('div', 'tpl-scroll-wrap');
  const scroll = el('div', 'tpl-scroll');
  let matchedSelected = false;
  let activeCardEl: HTMLElement | null = null;
  if (visible.length === 0) {
    scroll.appendChild(el('div', 'muted', '当前筛选下没有提示词模板。'));
  }
  for (const tpl of visible) {
    const key = `${tpl.templateId}@${tpl.version}`;
    if (key === state.selectedTemplateKey) matchedSelected = true;
    const btn = el('div', `tpl-item ${key === state.selectedTemplateKey ? 'active' : ''}`);
    btn.setAttribute('role', 'button');
    btn.tabIndex = 0;
    if (key === state.selectedTemplateKey) activeCardEl = btn;
    const header = el('div', 'tpl-header');
    header.appendChild(el('span', 'tpl-name', tpl.name));
    const badges = el('div', 'pills');
    if (tpl.precision) {
      badges.appendChild(el('span', `badge ${precisionBadgeClass(tpl.precision)}`, tpl.precision));
    }
    badges.appendChild(el('span', 'badge', tpl.version));
    if (isDef(tpl)) {
      badges.appendChild(el('span', 'badge default', '★ 默认'));
    } else if (tpl.status === 'active') {
      const defMini = el('button', 'tpl-set-def-btn', '设默认');
      defMini.type = 'button';
      defMini.title = '设为默认提示词并同步至对话框';
      defMini.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void (async () => {
          const res = await orca.plugin.request('template.setDefault', {
            templateId: tpl.templateId,
            version: tpl.version,
          });
          if (res.ok) await loadSnapshot({ silent: true });
          setBanner(res.ok ? 'ok' : 'err', res.message);
        })();
      });
      badges.appendChild(defMini);
    }
    if (tpl.status !== 'active') badges.appendChild(el('span', 'badge archived', '已归档'));
    else if (tpl.source === 'user') badges.appendChild(el('span', 'badge active', '自定义'));
    else badges.appendChild(el('span', 'badge', '内置'));
    header.appendChild(badges);
    btn.appendChild(header);
    btn.appendChild(el('div', 'tpl-id', `${tpl.templateId}@${tpl.version}`));
    if (tpl.summaryFocus) {
      const sLine = el('div', 'tpl-line');
      sLine.appendChild(el('strong', '', '初读：'));
      sLine.appendChild(document.createTextNode(tpl.summaryFocus));
      btn.appendChild(sLine);
    } else if (tpl.description) {
      btn.appendChild(el('div', 'tpl-desc', tpl.description));
    }
    if (tpl.searchDirections && tpl.searchDirections.length > 0) {
      const qLine = el('div', 'tpl-line');
      qLine.appendChild(el('strong', '', '检索：'));
      qLine.appendChild(document.createTextNode(tpl.searchDirections.slice(0, 3).join(' · ')));
      btn.appendChild(qLine);
    }
    const activateCard = () => {
      state.selectedTemplateKey = key;
      state.tplDiffOpen = false;
      if (!state.isMobile) {
        state.activeOpenedKey = `tpl:${key}`;
        void (async () => {
          const res = await orca.plugin.request('editor.openTarget', {
            kind: 'template',
            templateId: tpl.templateId,
            version: tpl.version,
          });
          setBanner(res.ok ? 'accent' : 'err', res.message);
        })();
        render();
      } else {
        void openTemplateEditorForEdit(tpl);
      }
    };
    btn.addEventListener('click', activateCard);
    btn.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        activateCard();
      }
    });
    scroll.appendChild(btn);
  }
  if (!matchedSelected && visible.length > 0) {
    state.selectedTemplateKey = `${visible[0].templateId}@${visible[0].version}`;
    activeCardEl = scroll.querySelector('.tpl-item');
    activeCardEl?.classList.add('active');
  }
  scrollWrap.appendChild(scroll);
  card.appendChild(scrollWrap);
  if (activeCardEl) {
    requestAnimationFrame(() => {
      try {
        activeCardEl?.scrollIntoView({ block: 'nearest' });
      } catch {
        // ignore if detached
      }
    });
  }

  // Both Desktop and Mobile omit the redundant 5-button bottom footer:
  // clicking a card opens it directly; inline 设默认 lives on each card;
  // 版本 Diff / 归档 / 新建版本 / 复制 live in the Center Editor (Desktop) or Canvas ⋯ sheet (Mobile).
  container.appendChild(card);

  // Mobile uses subpage overlay; Desktop opens prompts in the Center Editor instead of squeezing a drawer into the sidebar
  if (state.isMobile && state.tplEditor) {
    renderTemplateEditorDrawer(container, snap, state.tplEditor);
  }

  // Inline Diff Viewer (Desktop inline; Mobile renders in subpage overlay)
  if (!state.isMobile && state.tplDiffOpen) {
    const diffCard = el('div', 'inline-drawer');
    const dh = el('div', 'row between');
    dh.appendChild(el('div', 'card-title', state.tplDiffTitle || '版本差异对比'));
    const closeDiff = el('button', 'ghost', '关闭');
    closeDiff.addEventListener('click', () => {
      state.tplDiffOpen = false;
      render();
    });
    dh.appendChild(closeDiff);
    diffCard.appendChild(dh);
    const box = el('div', 'tpl-diff-box');
    renderInlineDiffLines(box, state.tplDiffText);
    diffCard.appendChild(box);
    container.appendChild(diffCard);
  }
}

function sourceStatusDotClass(status?: string): string {
  if (status === 'ready') return 'ready';
  if (status === 'needs_key' || status === 'needs_config') return 'warn';
  if (status === 'missing_path') return 'err';
  return 'off';
}

function sourceStatusPillClass(status?: string): string {
  if (status === 'ready') return 'ok';
  if (status === 'needs_key' || status === 'needs_config') return 'warn';
  if (status === 'missing_path') return 'err';
  return '';
}

function renderSourceFormDrawer(container: HTMLElement, snap: LibrarySnapshot, footerHost?: HTMLElement): void {
  const f = state.sourceForm;
  const box = el('div', 'inline-drawer');
  box.addEventListener('input', () => { state.sourceFormDirty = true; });
  box.addEventListener('change', () => { state.sourceFormDirty = true; });
  if (!state.isMobile) {
    const head = el('div', 'row between');
    head.appendChild(el('div', 'card-title', f.editingId ? `编辑来源：${f.editingId}` : '新增自定义检索源'));
    const closeBtn = el('button', 'ghost', '收起');
    closeBtn.addEventListener('click', () => {
      state.sourceFormOpen = false;
      state.sourceFormDirty = false;
      render();
    });
    head.appendChild(closeBtn);
    box.appendChild(head);
  }

  if (!f.editingId) {
    const kindRow = el('div', 'chip-group');
    const kindOpts: Array<{ id: SourceFormDraft['kind']; label: string }> = [
      { id: 'site_whitelist', label: '优先站点白名单' },
      { id: 'mcp', label: '外部 MCP 工具' },
      { id: 'http', label: 'HTTP 搜索 API' },
      { id: 'local_dir', label: '本地参考目录' },
    ];
    for (const ko of kindOpts) {
      const btn = el('button', `chip-btn ${f.kind === ko.id ? 'selected' : ''}`, ko.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        f.kind = ko.id;
        if (ko.id === 'local_dir') f.stage = 'private_custom';
        else if (f.stage === 'private_custom') f.stage = 'web_deep';
        render();
      });
      kindRow.appendChild(btn);
    }
    box.appendChild(kindRow);
  }

  const g1 = el('div', 'form-grid-2');
  const nameGrp = el('div', 'field-group');
  nameGrp.appendChild(el('label', 'field-label', '来源名称'));
  const nameIn = el('input');
  nameIn.placeholder = f.kind === 'site_whitelist' ? '如：OpenReview 评审' : f.kind === 'local_dir' ? '如：团队技术规范库' : '如：自定义搜索';
  nameIn.value = f.name;
  nameIn.addEventListener('input', () => { f.name = nameIn.value; });
  nameGrp.appendChild(nameIn);
  g1.appendChild(nameGrp);

  const stageGrp = el('div', 'field-group');
  stageGrp.appendChild(el('label', 'field-label', '所在环节'));
  const stageSel = el('select');
  stageSel.disabled = f.kind === 'local_dir';
  for (const st of snap.sourcesSnapshot.stages) {
    const o = el('option', '', st.shortTitle);
    o.value = st.id;
    if (f.stage === st.id) o.selected = true;
    stageSel.appendChild(o);
  }
  stageSel.addEventListener('change', () => { f.stage = stageSel.value as ResearchStage; });
  stageGrp.appendChild(stageSel);
  g1.appendChild(stageGrp);
  box.appendChild(g1);

  if (f.kind === 'site_whitelist') {
    const dGrp = el('div', 'field-group');
    dGrp.appendChild(el('label', 'field-label', '优先域名（逗号或换行分隔，不含 https://）'));
    const dIn = el('textarea');
    dIn.rows = 2;
    dIn.placeholder = 'openreview.net, huggingface.co, github.com';
    dIn.value = f.domainsText;
    dIn.addEventListener('input', () => { f.domainsText = dIn.value; });
    dGrp.appendChild(dIn);
    box.appendChild(dGrp);
  } else if (f.kind === 'local_dir') {
    const lGrp = el('div', 'field-group');
    lGrp.appendChild(el('label', 'field-label', '本地绝对路径（只读参考，支持 ~）'));
    const lIn = el('input');
    lIn.placeholder = '~/Documents/team-notes';
    lIn.value = f.localPath;
    lIn.addEventListener('input', () => { f.localPath = lIn.value; });
    lGrp.appendChild(lIn);
    box.appendChild(lGrp);
  } else {
    const epGrp = el('div', 'field-group');
    epGrp.appendChild(el('label', 'field-label', 'MCP / HTTP 端点或启动命令'));
    const epIn = el('input');
    epIn.placeholder = 'https://mcp.example.com/mcp 或 npx -y ...';
    epIn.value = f.endpoint;
    epIn.addEventListener('input', () => { f.endpoint = epIn.value; });
    epGrp.appendChild(epIn);
    box.appendChild(epGrp);

    const envGrp = el('div', 'field-group');
    envGrp.appendChild(el('label', 'field-label', '环境变量名（仅填名称，绝勿填明文 Key）'));
    const envIn = el('input');
    envIn.placeholder = '如：MY_SEARCH_API_KEY';
    envIn.value = f.envVar;
    envIn.addEventListener('input', () => { f.envVar = envIn.value; });
    envGrp.appendChild(envIn);
    box.appendChild(envGrp);
  }

  const rGrp = el('div', 'field-group');
  rGrp.appendChild(el('label', 'field-label', '这个来源在该环节做什么'));
  const rIn = el('input');
  rIn.placeholder = '一句话说明用途，便于团队和智能体按需调用';
  rIn.value = f.roleSummary;
  rIn.addEventListener('input', () => { f.roleSummary = rIn.value; });
  rGrp.appendChild(rIn);
  box.appendChild(rGrp);

  const actRow = el('div', 'row');
  const saveBtn = el('button', 'primary', f.editingId ? '保存修改' : '添加来源');
  saveBtn.addEventListener('click', async () => {
    const domains = f.domainsText
      .split(/[\s,;，；\n]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    const res = await orca.plugin.request('sources.upsert', {
      source: {
        ...(f.editingId ? { id: f.editingId } : {}),
        name: f.name.trim(),
        kind: f.kind as SourceKind,
        stage: f.stage,
        triggerMode: f.triggerMode,
        roleSummary: f.roleSummary.trim(),
        domains: f.kind === 'site_whitelist' ? domains : [],
        endpoint: f.kind === 'mcp' || f.kind === 'http' ? f.endpoint.trim() : '',
        envVar: f.kind === 'mcp' || f.kind === 'http' ? f.envVar.trim() : '',
        localPath: f.kind === 'local_dir' ? f.localPath.trim() : '',
      },
    });
    if (!res.ok) {
      setBanner('err', res.message || '保存失败');
      return;
    }
    state.sourceFormOpen = false;
    state.sourceFormDirty = false;
    state.mobileDirtyWarn = false;
    state.sourceForm = emptySourceForm();
    await loadSnapshot({ silent: true });
    setBanner('ok', res.message || '已保存自定义来源');
  });
  const cancelBtn = el('button', 'ghost', '取消');
  cancelBtn.addEventListener('click', () => {
    state.sourceFormOpen = false;
    state.sourceFormDirty = false;
    state.mobileDirtyWarn = false;
    render();
  });
  actRow.appendChild(saveBtn);
  actRow.appendChild(cancelBtn);
  if (footerHost) footerHost.appendChild(actRow);
  else box.appendChild(actRow);
  container.appendChild(box);
}

function renderSourcesTab(container: HTMLElement, snap: LibrarySnapshot): void {
  const srcSnap = snap.sourcesSnapshot;
  if (!srcSnap) {
    container.appendChild(el('div', 'muted', '正在加载检索源配置…'));
    return;
  }

  // Top Research Control Card (global topbar holds the single 标准/深度 toggle)
  const ctrl = el('div', 'card');
  const head = el('div', 'row between');
  const textWrap = el('div', 'grow');
  textWrap.appendChild(
    el(
      'div',
      'card-title',
      `深度研究流水线 · ${srcSnap.researchDepth === 'deep' ? '深度研究' : '标准研读'}`
    )
  );
  textWrap.appendChild(
    el(
      'div',
      'card-sub',
      srcSnap.researchDepth === 'deep'
        ? '全量深度查证：智能体自带 + 本地 Vault + OpenAlex / arXiv / GitHub'
        : '极速主通道：智能体自带 + 本地 Vault（0 外部慢 API，顶部可切深度）'
    )
  );
  head.appendChild(textWrap);
  const addBtn = el('button', 'primary', '+ 新增来源');
  addBtn.addEventListener('click', () => {
    state.sourceForm = emptySourceForm('site_whitelist');
    state.sourceFormOpen = true;
    render();
  });
  head.appendChild(addBtn);
  ctrl.appendChild(head);

  const confirmRow = el('div', 'row between');
  const confirmLbl = el('label', 'compact-check');
  const confirmChk = document.createElement('input');
  confirmChk.type = 'checkbox';
  confirmChk.checked = Boolean(srcSnap.confirmBeforeSearch);
  confirmChk.addEventListener('change', async () => {
    const res = await orca.plugin.request('sources.updateSettings', {
      confirmBeforeSearch: confirmChk.checked,
    });
    if (res.ok) await loadSnapshot({ silent: true });
    setBanner(res.ok ? 'ok' : 'err', res.message);
  });
  confirmLbl.appendChild(confirmChk);
  confirmLbl.appendChild(el('span', '', '检索前先确认初读摘要与查询计划'));
  confirmRow.appendChild(confirmLbl);
  ctrl.appendChild(confirmRow);
  container.appendChild(ctrl);

  if (!state.isMobile && state.sourceFormOpen) {
    renderSourceFormDrawer(container, snap);
  }

  // Two-tier layout: 一、智能体自带能力 (fast primary channel) → 二、专用数据源 (Vault always + overseas APIs deep_only)
  const AGENT_NATIVE_IDS = new Set(['host_web_search', 'local_pdf', 'direct_http']);
  const categories = srcSnap.categories && srcSnap.categories.length > 0
    ? srcSnap.categories
    : [
        {
          id: 'engine' as const,
          order: 1,
          title: '一、智能体自带能力',
          shortTitle: '智能体自带',
          description: '极速主通道：直接复用当前智能体自带功能（Codex / Antigravity），不重复造轮子，无需安装第三方工具或配置 Key。',
        },
        {
          id: 'source' as const,
          order: 2,
          title: '二、专用数据源',
          shortTitle: '专用数据源',
          description: '插件直连免 Key 数据源（可实时测通）：本机 Vault 默认必跑，学术/代码 API 默认仅深度模式按需启用，不拖慢日常研读。',
        },
      ];

  for (const cat of categories) {
    const items = srcSnap.sources.filter((s) => {
      const c =
        s.category ||
        (s.stage === 'extract' || s.id === 'host_web_search' || s.kind === 'mcp' || s.kind === 'http'
          ? 'engine'
          : 'source');
      return c === cat.id;
    });
    const readyCount = items.filter((s) => s.status === 'ready').length;
    const alwaysReady = items.filter((s) => s.status === 'ready' && s.triggerMode === 'always').length;
    const deepOnlyReady = items.filter((s) => s.status === 'ready' && s.triggerMode === 'deep_only').length;
    const group = el('div', 'stage-group');
    const stHead = el('div', 'stage-header');
    const stTitle = el('div', 'stage-title');
    stTitle.appendChild(el('span', '', cat.title));
    stTitle.appendChild(
      el(
        'span',
        'badge',
        cat.id === 'engine'
          ? `智能体自带 ${readyCount}/${items.length}`
          : deepOnlyReady > 0
            ? `标准 ${alwaysReady} · 深度 +${deepOnlyReady}`
            : `可用 ${readyCount}/${items.length}`
      )
    );
    stHead.appendChild(stTitle);
    stHead.appendChild(el('div', 'stage-desc', cat.description));
    group.appendChild(stHead);

    for (const s of items) {
      const isAgentNative = Boolean(s.builtin && AGENT_NATIVE_IDS.has(s.id));
      const isDeepOnlyReady = !isAgentNative && s.status === 'ready' && s.triggerMode === 'deep_only';
      const sCard = el('div', `source-card ${s.triggerMode === 'disabled' ? 'disabled' : ''}`);
      const top = el('div', 'source-top');
      const nameWrap = el('div', 'source-name-wrap');
      nameWrap.appendChild(el('span', `status-dot ${sourceStatusDotClass(s.status)}`));
      nameWrap.appendChild(el('span', 'source-name', s.name));
      top.appendChild(nameWrap);
      top.appendChild(
        el(
          'span',
          `pill pill-sm ${
            isAgentNative && s.status === 'ready'
              ? 'info'
              : isDeepOnlyReady
                ? 'draft'
                : sourceStatusPillClass(s.status)
          }`,
          s.statusLabel || s.status || '就绪'
        )
      );
      sCard.appendChild(top);

      sCard.appendChild(el('div', 'source-role', s.roleSummary));
      const rawHint =
        s.kind === 'site_whitelist' && s.domains.length > 0
          ? `域名：${s.domains.join(', ')}`
          : s.kind === 'local_dir' && s.localPath
            ? `路径：${s.localPath}`
            : s.setupHint || s.statusDetail || '';
      const detailText =
        rawHint === s.statusLabel
          ? ''
          : /^(api\.|export\.|https?:\/\/)/i.test(rawHint.trim())
            ? `端点：${rawHint.trim()}`
            : rawHint.replace(/^内置免配[（(](.+)[）)]$/, '端点：$1').trim();
      if (detailText) {
        sCard.appendChild(el('div', 'source-hint', detailText));
      }

      const acts = el('div', 'source-actions');
      const trigSel = el('select');
      trigSel.title = '触发策略';
      const trigOpts: Array<{ v: SourceTriggerMode; l: string }> = [
        { v: 'always', l: '默认启用' },
        { v: 'deep_only', l: '仅深度模式' },
        { v: 'disabled', l: '已停用' },
      ];
      for (const to of trigOpts) {
        const o = el('option', '', to.l);
        o.value = to.v;
        if (s.triggerMode === to.v) o.selected = true;
        trigSel.appendChild(o);
      }
      trigSel.addEventListener('change', async () => {
        const res = await orca.plugin.request('sources.upsert', {
          source: { id: s.id, triggerMode: trigSel.value as SourceTriggerMode },
        });
        if (res.ok) await loadSnapshot({ silent: true });
        setBanner(res.ok ? 'ok' : 'err', res.message);
      });
      acts.appendChild(trigSel);

      if (!isAgentNative) {
        const testBtn = el('button', '', state.sourceTestingId === s.id ? '测试中…' : '测通');
        testBtn.disabled = state.sourceTestingId === s.id;
        testBtn.addEventListener('click', async () => {
          state.sourceTestingId = s.id;
          render();
          const res = await orca.plugin.request('sources.test', { id: s.id });
          state.sourceTestingId = null;
          state.sourceTestResults[s.id] = {
            ok: res.ok,
            latencyMs: res.latencyMs,
            message: res.message,
          };
          render();
        });
        acts.appendChild(testBtn);
      } else {
        acts.appendChild(el('span', 'muted', '跟随宿主智能体'));
      }

      const isLocalVault = s.id === 'local_vault';
      const canConfigure =
        isLocalVault ||
        Boolean(s.envVar) ||
        s.kind === 'mcp' ||
        s.kind === 'http' ||
        s.status === 'needs_key' ||
        s.status === 'needs_config';
      if (canConfigure) {
        const isOpen = state.configuringSourceId === s.id;
        const needsSetup = s.status === 'needs_key' || s.status === 'needs_config';
        const cfgBtn = el(
          'button',
          needsSetup && !isOpen ? 'cfg-highlight' : isOpen ? 'active' : '',
          isOpen ? '收起' : isLocalVault ? '读取路径' : '配置'
        );
        cfgBtn.type = 'button';
        cfgBtn.addEventListener('click', () => {
          if (state.configuringSourceId === s.id) {
            state.configuringSourceId = null;
            state.cfgApiKey = '';
          } else {
            state.configuringSourceId = s.id;
            state.cfgApiKey = '';
            state.cfgEndpoint = s.endpoint || '';
            state.cfgLocalPath = s.localPath || s.resolvedLocalPath || '';
            state.cfgReadOnlyDirs = Array.isArray(s.readOnlyDirs) ? [...s.readOnlyDirs] : [];
            state.cfgTriggerMode = s.triggerMode;
            state.cfgNotes = s.notes || '';
          }
          render();
        });
        acts.appendChild(cfgBtn);
      }

      if (!s.builtin) {
        const editBtn = el('button', 'ghost', '编辑');
        editBtn.addEventListener('click', () => {
          state.sourceForm = {
            editingId: s.id,
            kind: (s.kind === 'builtin' ? 'http' : s.kind) as SourceFormDraft['kind'],
            name: s.name,
            stage: s.stage,
            triggerMode: s.triggerMode,
            domainsText: (s.domains || []).join(', '),
            endpoint: s.endpoint || '',
            envVar: s.envVar || '',
            setupHint: s.setupHint || '',
            localPath: s.localPath || '',
            roleSummary: s.roleSummary || '',
          };
          state.sourceFormOpen = true;
          render();
        });
        const isConfirmingDel = state.confirmDeleteSourceId === s.id;
        const delBtn = el('button', 'danger', isConfirmingDel ? '确认删除?' : '删除');
        delBtn.addEventListener('click', async () => {
          if (state.isMobile && !isConfirmingDel) {
            state.confirmDeleteSourceId = s.id;
            render();
            return;
          }
          state.confirmDeleteSourceId = null;
          const res = await orca.plugin.request('sources.delete', { id: s.id });
          if (res.ok) {
            delete state.sourceTestResults[s.id];
            await loadSnapshot({ silent: true });
          }
          setBanner(res.ok ? 'ok' : 'err', res.message);
        });
        acts.appendChild(editBtn);
        acts.appendChild(delBtn);
      }

      sCard.appendChild(acts);

      if (state.configuringSourceId === s.id) {
        const drawer = el('div', 'source-cfg-drawer');
        if (s.id === 'local_vault') {
          const metaRow = el('div', 'source-cfg-meta');
          metaRow.appendChild(el('span', '', '🔒 严格只读检索权限'));
          metaRow.appendChild(
            el(
              'span',
              'badge active',
              state.cfgReadOnlyDirs.length > 0
                ? `已细化 ${state.cfgReadOnlyDirs.length} 个子目录`
                : '默认读取整个根目录'
            )
          );
          drawer.appendChild(metaRow);

          drawer.appendChild(el('label', 'field-label', '本地 Obsidian 根目录（只读，留空自动探测）'));
          const lpIn = el('input', 'code-mono');
          lpIn.value = state.cfgLocalPath;
          lpIn.placeholder = '~/Documents/obsidian';
          lpIn.addEventListener('input', () => {
            state.cfgLocalPath = lpIn.value;
          });
          drawer.appendChild(lpIn);

          const availDirs = Array.isArray(s.availableSubdirs) ? s.availableSubdirs : [];
          if (availDirs.length > 0) {
            const subLabelRow = el('div', 'field-label');
            subLabelRow.appendChild(el('span', '', '细化只读子目录（不选则默认读取整个根目录）'));
            if (state.cfgReadOnlyDirs.length > 0) {
              const allBtn = el('button', 'ghost', '重置为全库');
              allBtn.type = 'button';
              allBtn.style.padding = '1px 6px';
              allBtn.style.fontSize = '11px';
              allBtn.addEventListener('click', () => {
                state.cfgReadOnlyDirs = [];
                render();
              });
              subLabelRow.appendChild(allBtn);
            }
            drawer.appendChild(subLabelRow);

            const chips = el('div', 'scan-chips');
            for (const dirName of availDirs) {
              const selected = state.cfgReadOnlyDirs.includes(dirName);
              const chip = el(
                'button',
                `scan-chip${selected ? ' active' : ''}`,
                selected ? `✓ ${dirName}` : dirName
              );
              chip.type = 'button';
              chip.addEventListener('click', () => {
                if (selected) {
                  state.cfgReadOnlyDirs = state.cfgReadOnlyDirs.filter((d) => d !== dirName);
                } else {
                  state.cfgReadOnlyDirs = [...state.cfgReadOnlyDirs, dirName];
                }
                render();
              });
              chips.appendChild(chip);
            }
            drawer.appendChild(chips);
          }
        } else {
          const metaRow = el('div', 'source-cfg-meta');
          metaRow.appendChild(el('span', '', s.envVar ? `密钥变量：${s.envVar}` : '无须 API Key'));
          if (s.envVar) {
            const statusTxt =
              s.keySource === 'secrets_file'
                ? `本地密钥库 ${s.keyMasked || '已配置'}`
                : s.keySource === 'env'
                  ? `环境变量 ${s.keyMasked || '已配置'}`
                  : '未配置';
            metaRow.appendChild(
              el('span', `badge ${s.keyConfigured ? 'active' : ''}`, statusTxt)
            );
          }
          drawer.appendChild(metaRow);

          if (s.setupHint) {
            drawer.appendChild(el('div', 'source-hint', `指引：${s.setupHint}`));
          }

          if (s.envVar) {
            const keyLabel = el('label', 'field-label', 'API Key（仅存 ~/.config/research-reader/secrets.json · 0600）');
            const keyIn = document.createElement('input');
            keyIn.type = 'password';
            keyIn.autocomplete = 'off';
            keyIn.value = state.cfgApiKey;
            keyIn.placeholder = s.keyConfigured ? '留空保持现有密钥，或输入新密钥覆盖…' : `粘贴 ${s.envVar}…`;
            keyIn.addEventListener('input', () => {
              state.cfgApiKey = keyIn.value;
            });
            drawer.appendChild(keyLabel);
            drawer.appendChild(keyIn);
          }

          const epLabel = el('label', 'field-label', '自定义 Endpoint / Base URL（可选）');
          const epIn = el('input', 'code-mono');
          epIn.value = state.cfgEndpoint;
          epIn.placeholder = s.endpoint || 'https://...';
          epIn.addEventListener('input', () => {
            state.cfgEndpoint = epIn.value;
          });
          drawer.appendChild(epLabel);
          drawer.appendChild(epIn);
        }

        const cfgTrigSel = document.createElement('select');
        for (const to of trigOpts) {
          const o = el('option', '', to.l);
          o.value = to.v;
          if (state.cfgTriggerMode === to.v) o.selected = true;
          cfgTrigSel.appendChild(o);
        }
        cfgTrigSel.addEventListener('change', () => {
          state.cfgTriggerMode = cfgTrigSel.value as SourceTriggerMode;
        });
        drawer.appendChild(el('label', 'field-label', '触发策略'));
        drawer.appendChild(cfgTrigSel);

        const doSave = async (testAfterSave: boolean) => {
          state.cfgSaving = true;
          const res = await orca.plugin.request('sources.configure', {
            id: s.id,
            apiKey: state.cfgApiKey.trim() || undefined,
            endpoint: s.id === 'local_vault' ? undefined : state.cfgEndpoint.trim(),
            localPath: s.id === 'local_vault' ? state.cfgLocalPath.trim() : undefined,
            readOnlyDirs: s.id === 'local_vault' ? [...state.cfgReadOnlyDirs] : undefined,
            triggerMode: state.cfgTriggerMode,
            notes: state.cfgNotes,
            testAfterSave,
          });
          state.cfgSaving = false;
          state.cfgApiKey = '';
          if (res.ok) {
            if (res.testResult) {
              state.sourceTestResults[s.id] = {
                ok: res.testResult.ok,
                latencyMs: res.testResult.latencyMs,
                message: res.testResult.message,
              };
            }
            state.configuringSourceId = null;
            await loadSnapshot({ silent: true });
            setBanner(res.testResult && !res.testResult.ok ? 'warn' : 'ok', res.message);
          } else {
            setBanner('err', res.message || '保存配置失败');
          }
          render();
        };

        const dBtns = el('div', 'row');
        const saveTestBtn = el('button', 'primary', state.cfgSaving ? '保存中…' : '保存并测通');
        saveTestBtn.disabled = state.cfgSaving;
        saveTestBtn.addEventListener('click', () => void doSave(true));
        const saveOnlyBtn = el('button', '', '仅保存');
        saveOnlyBtn.disabled = state.cfgSaving;
        saveOnlyBtn.addEventListener('click', () => void doSave(false));
        dBtns.appendChild(saveTestBtn);
        dBtns.appendChild(saveOnlyBtn);

        if (s.envVar && s.keySource === 'secrets_file') {
          const clrBtn = el('button', 'danger', '清除密钥');
          clrBtn.disabled = state.cfgSaving;
          clrBtn.addEventListener('click', async () => {
            const res = await orca.plugin.request('sources.configure', {
              id: s.id,
              clearApiKey: true,
            });
            state.cfgApiKey = '';
            if (res.ok) {
              await loadSnapshot({ silent: true });
              setBanner('warn', res.message);
            } else {
              setBanner('err', res.message || '清除失败');
            }
            render();
          });
          dBtns.appendChild(clrBtn);
        }

        const cancelCfgBtn = el('button', 'ghost', '取消');
        cancelCfgBtn.addEventListener('click', () => {
          state.configuringSourceId = null;
          state.cfgApiKey = '';
          render();
        });
        dBtns.appendChild(cancelCfgBtn);
        drawer.appendChild(dBtns);
        sCard.appendChild(drawer);
      }

      const tr = state.sourceTestResults[s.id];
      if (tr) {
        sCard.appendChild(
          el('div', `test-result ${tr.ok ? 'ok' : 'err'}`, `${tr.ok ? '✓' : '✕'} ${tr.latencyMs}ms · ${tr.message}`)
        );
      }
      group.appendChild(sCard);
    }

    container.appendChild(group);
  }
}

function toggleTaskLineInBody(body: string, lineIndex: number, checked: boolean): string {
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return body;
  lines[lineIndex] = checked
    ? lines[lineIndex].replace(/\[\s\]/, '[x]')
    : lines[lineIndex].replace(/\[[xX]\]/, '[ ]');
  return lines.join(eol);
}

function buildRichOptions(snap: LibrarySnapshot, isTemplate: boolean, isVaultNote: boolean, art: ArticleRecord | null): RichRenderOptions {
  const baseFilePath = isVaultNote
    ? (snap.config.vaultRoot && state.activeVaultRelPath ? `${snap.config.vaultRoot}/${state.activeVaultRelPath}` : '')
    : art?.filePath || '';
  return {
    theme: document.documentElement.classList.contains('light') ? 'light' : 'dark',
    isMobile: state.isMobile,
    vaultIndex: buildVaultLinkIndex(snap.vaultFiles || []),
    renderMermaidFn: (code, theme) => orca.plugin.request('mermaid.render', { code, theme }),
    readAssetFn: isTemplate
      ? undefined
      : (target) => orca.plugin.request('vault.readAsset', { target, baseFilePath }),
    onOpenWikilink: (target, relPath) => {
      if (relPath) {
        void openCanvasVaultFile(relPath);
      } else {
        setBanner('warn', `Vault 中未找到对应笔记：${target}`);
      }
    },
    onToggleTask: (lineIdx, checked) => {
      const nextBody = toggleTaskLineInBody(state.activeBody, lineIdx, checked);
      if (nextBody !== state.activeBody) {
        void saveBodyDirect(nextBody, checked ? '已勾选任务项' : '已取消勾选任务项');
      }
    },
    onImageClick: (dataUrl, alt) => {
      state.lightboxImg = { dataUrl, alt };
      render();
    },
  };
}

function renderCanvasPropertiesCard(
  snap: LibrarySnapshot,
  isVaultNote: boolean,
  isTemplate: boolean,
  art: ArticleRecord | null
): HTMLElement | null {
  if (isTemplate && state.activeTemplateDraft) {
    const td = state.activeTemplateDraft;
    const det = el('details', 'ofm-props-card');
    det.open = state.activeTemplatePropsOpen;
    det.addEventListener('toggle', () => {
      state.activeTemplatePropsOpen = det.open;
    });
    const sum = el('summary');
    sum.appendChild(
      el('span', 'ofm-props-id', `Properties · ${td.templateId || '未命名'}@${td.mode === 'create' ? td.newVersion || 'v1.0' : td.baseVersion}`)
    );
    sum.appendChild(
      el(
        'span',
        'muted ofm-props-src',
        state.activeTemplateSource === 'bundled' ? '内置（保存复制到用户目录）' : '用户目录 ~/.research-reader/templates'
      )
    );
    det.appendChild(sum);

    const body = el('div', 'ofm-props-body');
    body.addEventListener('input', () => { state.activeTemplateDirty = true; });
    body.addEventListener('change', () => { state.activeTemplateDirty = true; });

    const g1 = el('div', 'props-name-grid');
    const nameGrp = el('div', 'field-group');
    nameGrp.appendChild(el('label', 'field-label', '直观名称（场景 · 动作）'));
    const nameIn = el('input');
    nameIn.placeholder = '如：视频脚本 · 3-5分钟知识拆解';
    nameIn.value = td.name;
    nameIn.addEventListener('input', () => { td.name = nameIn.value; });
    nameGrp.appendChild(nameIn);
    g1.appendChild(nameGrp);

    const precGrp = el('div', 'field-group');
    precGrp.appendChild(el('label', 'field-label', '精度标签'));
    const precSel = el('select');
    for (const p of PRECISION_OPTIONS) {
      const o = el('option', '', p);
      o.value = p;
      if (td.precision === p) o.selected = true;
      precSel.appendChild(o);
    }
    precSel.addEventListener('change', () => { td.precision = precSel.value; });
    precGrp.appendChild(precSel);
    g1.appendChild(precGrp);
    body.appendChild(g1);

    if (td.mode === 'create') {
      const gId = el('div', 'form-grid-2');
      const idGrp = el('div', 'field-group');
      idGrp.appendChild(el('label', 'field-label', '模板 ID（重名自动加序号）'));
      const idIn = el('input');
      idIn.placeholder = '如：video-brief';
      idIn.value = td.templateId;
      idIn.addEventListener('input', () => { td.templateId = idIn.value; });
      idGrp.appendChild(idIn);
      gId.appendChild(idGrp);

      const verGrp = el('div', 'field-group');
      verGrp.appendChild(el('label', 'field-label', '初始版本'));
      const verIn = el('input');
      verIn.placeholder = 'v1.0';
      verIn.value = td.newVersion || 'v1.0';
      verIn.addEventListener('input', () => { td.newVersion = verIn.value; });
      verGrp.appendChild(verIn);
      gId.appendChild(verGrp);
      body.appendChild(gId);
    }

    const sfGrp = el('div', 'field-group');
    sfGrp.appendChild(el('label', 'field-label', '① 初读总结方向'));
    const sfIn = el('textarea');
    sfIn.rows = 2;
    sfIn.value = td.summaryFocus;
    sfIn.addEventListener('input', () => { td.summaryFocus = sfIn.value; });
    sfGrp.appendChild(sfIn);
    body.appendChild(sfGrp);

    const sdGrp = el('div', 'field-group');
    sdGrp.appendChild(el('label', 'field-label', '② 扩展检索方向（每行一条）'));
    const sdArea = el('textarea');
    sdArea.rows = 4;
    sdArea.value = td.searchDirectionsText;
    sdArea.addEventListener('input', () => { td.searchDirectionsText = sdArea.value; });
    sdGrp.appendChild(sdArea);
    body.appendChild(sdGrp);

    const srcGrp = el('div', 'field-group');
    srcGrp.appendChild(el('label', 'field-label', '优先调用检索源'));
    const chipGroup = el('div', 'chip-group');
    for (const s of snap.sourcesSnapshot?.sources || []) {
      const selected = td.preferredSources.includes(s.id);
      const chip = el('button', `chip-btn ${selected ? 'selected' : ''}`, s.name);
      chip.type = 'button';
      chip.addEventListener('click', () => {
        td.preferredSources = selected
          ? td.preferredSources.filter((x) => x !== s.id)
          : [...td.preferredSources, s.id];
        state.activeTemplateDirty = true;
        render();
      });
      chipGroup.appendChild(chip);
    }
    srcGrp.appendChild(chipGroup);
    body.appendChild(srcGrp);

    const dGrp = el('div', 'field-group');
    dGrp.appendChild(el('label', 'field-label', '简介与推荐关键词'));
    const descIn = el('textarea');
    descIn.rows = 2;
    descIn.placeholder = '适用场景简介';
    descIn.value = td.description;
    descIn.addEventListener('input', () => { td.description = descIn.value; });
    const kwIn = el('textarea');
    kwIn.rows = 2;
    kwIn.placeholder = '自动推荐关键词（逗号分隔）';
    kwIn.value = td.matchKeywordsText;
    kwIn.addEventListener('input', () => { td.matchKeywordsText = kwIn.value; });
    dGrp.appendChild(descIn);
    dGrp.appendChild(kwIn);
    body.appendChild(dGrp);

    det.appendChild(body);
    return det;
  }

  if (isVaultNote) {
    const det = el('details', 'ofm-props-card');
    const sum = el('summary');
    sum.appendChild(el('span', '', 'Properties · Obsidian 原生笔记'));
    sum.appendChild(el('span', 'muted', state.activeVaultHasFrontmatter ? '保留原 Frontmatter' : '无元数据'));
    det.appendChild(sum);
    const body = el('div', 'ofm-props-body');
    const kv = el('div', 'kv');
    kv.appendChild(el('div', 'kv-k', '路径'));
    kv.appendChild(el('div', 'kv-v code-mono', state.activeVaultRelPath || ''));
    body.appendChild(kv);
    det.appendChild(body);
    return det;
  }

  if (art) {
    const det = el('details', 'ofm-props-card');
    const sum = el('summary');
    sum.appendChild(
      el('span', '', `Properties · ${art.templateId ? `${art.templateId}@${art.templateVersion || 'v1.0'}` : art.sourceType || 'article'}`)
    );
    sum.appendChild(el('span', 'muted', art.tags.length > 0 ? `#${art.tags.slice(0, 2).join(' #')}` : art.id));
    det.appendChild(sum);
    const body = el('div', 'ofm-props-body');
    const kv = el('div', 'kv');
    const add = (k: string, v: string, mono = false) => {
      kv.appendChild(el('div', 'kv-k', k));
      kv.appendChild(el('div', mono ? 'kv-v code-mono' : 'kv-v', v));
    };
    add('ID', art.id, true);
    if (art.sourceTitle) add('原标题', art.sourceTitle);
    if (art.sources.length > 0) add('信源', art.sources.slice(0, 3).join(' · '));
    if (art.tags.length > 0) add('标签', art.tags.map((t) => `#${t}`).join('  '));
    body.appendChild(kv);
    det.appendChild(body);
    return det;
  }
  return null;
}

function renderCanvasView(root: HTMLElement): void {
  const snap = state.snapshot;
  const isVaultNote = state.activeNoteKind === 'vault-note';
  const isTemplate = state.activeNoteKind === 'template';
  const tplDraft = state.activeTemplateDraft;
  const art = state.activeArticle;
  if (
    !snap ||
    (!isVaultNote && !isTemplate && !art) ||
    (isVaultNote && !state.activeVaultRelPath) ||
    (isTemplate && !tplDraft)
  ) {
    state.viewMode = 'home';
    renderHomeView(root);
    return;
  }

  const displayTitle = isTemplate
    ? tplDraft!.name || (tplDraft!.mode === 'create' ? '新建提示词蓝图' : tplDraft!.templateId)
    : isVaultNote
      ? state.activeVaultTitle
      : art!.title;
  const tplProposalKey = isTemplate && tplDraft ? `tpl:${tplDraft.templateId}@${tplDraft.baseVersion}` : '';
  const activeProposal = isTemplate
    ? (tplProposalKey ? snap.pendingProposals?.[tplProposalKey] || state.activeProposal : null)
    : state.activeProposal;
  const isDefTpl = Boolean(
    isTemplate &&
      tplDraft &&
      tplDraft.mode === 'edit' &&
      tplDraft.templateId === snap.config.defaultTemplate &&
      (!snap.config.defaultTemplateVersion || tplDraft.baseVersion === snap.config.defaultTemplateVersion)
  );

  if (state.isMobile) {
    // ===== MOBILE CODEX-STYLE MAIN STAGE =====
    const mtb = el('div', 'mobile-canvas-topbar');
    const menuBtn = el('button', 'mobile-icon-btn', '☰');
    menuBtn.setAttribute('aria-label', '打开操作台');
    menuBtn.addEventListener('click', () => {
      const sc = root.querySelector('.canvas-scroll');
      if (sc) state.savedCanvasScrollTop = sc.scrollTop;
      state.mobileDrawerOpen = true;
      state.tappedBlockId = null;
      clearSelection();
      render();
    });
    mtb.appendChild(menuBtn);
    mtb.appendChild(el('div', 'mobile-canvas-title', displayTitle));
    if (state.canvasMode === 'source') {
      const backRev = el('button', 'btn-subtle', '阅读');
      backRev.addEventListener('click', () => {
        state.canvasMode = 'review';
        render();
      });
      mtb.appendChild(backRev);
    } else if (isTemplate && tplDraft && (tplDraft.mode === 'create' || state.activeTemplateDirty)) {
      const saveTopBtn = el('button', 'primary', '保存');
      saveTopBtn.addEventListener('click', () => void saveTemplateCanvas('overwrite'));
      mtb.appendChild(saveTopBtn);
    }
    const moreBtn = el('button', 'mobile-icon-btn', '⋯');
    moreBtn.setAttribute('aria-label', '更多操作');
    moreBtn.addEventListener('click', () => {
      state.mobileActionsSheetOpen = true;
      state.mobileReanalyzeOpen = false;
      render();
    });
    mtb.appendChild(moreBtn);
    root.appendChild(mtb);

    // Compact contextual status strip (only when draft or pending diff exists)
    if (!isVaultNote && art && (!art.ingested || art.isDraft)) {
      const strip = el('div', 'mobile-status-strip');
      strip.appendChild(el('span', '', `📦 草稿 · 入库至：${snap.config.defaultDir}`));
      const ingBtn = el('button', 'primary', '📥 入库');
      ingBtn.addEventListener('click', async () => {
        const targetDir = snap.config.defaultDir;
        let succeeded = false;
        ingBtn.disabled = true;
        ingBtn.textContent = '入库中…';
        try {
          succeeded = await performWorkbenchIngest(art.id, targetDir);
        } finally {
          if (!succeeded) {
            ingBtn.disabled = false;
            ingBtn.textContent = '📥 入库';
          }
        }
      });
      strip.appendChild(ingBtn);
      root.appendChild(strip);
    }
    if (activeProposal && (isTemplate || (!isVaultNote && art))) {
      const p = activeProposal;
      const ds = el('div', 'mobile-status-strip accent');
      ds.appendChild(el('span', '', `待确认 Diff（+${p.stats?.addedLines || 0}/-${p.stats?.removedLines || 0}）`));
      const viewBtn = el('button', 'active', '查看并决策');
      viewBtn.addEventListener('click', () => {
        state.mobileDiffSheetOpen = true;
        render();
      });
      ds.appendChild(viewBtn);
      root.appendChild(ds);
    }

    const mBanner = renderBanner();
    if (mBanner) root.appendChild(mBanner);

    // Left-edge thumb handle (click/tap to open Codex side drawer; hidden in source mode so it never overlaps left text margin)
    if (state.canvasMode !== 'source') {
      const handle = el('button', 'edge-drawer-handle', '›');
      handle.setAttribute('aria-label', '展开侧边操作台');
      handle.addEventListener('click', () => {
        const sc = root.querySelector('.canvas-scroll');
        if (sc) state.savedCanvasScrollTop = sc.scrollTop;
        state.mobileDrawerOpen = true;
        state.tappedBlockId = null;
        clearSelection();
        render();
      });
      root.appendChild(handle);
    }
  } else {
    // ===== DESKTOP COMPACT CANVAS TOOLBAR =====
    const tb = el('div', 'canvas-toolbar');
    const topRow = el('div', 'row nowrap between');
    const backBtn = el('button', 'ghost', isTemplate ? '← 提示词库' : '← 文档库');
    backBtn.addEventListener('click', () => {
      clearSelection();
      state.viewMode = 'home';
      state.expandedReaderOpen = false;
      if (isTemplate) state.homeTab = 'templates';
      state.editingBlockId = null;
      render();
    });
    topRow.appendChild(backBtn);
    const modeRow = el('div', 'row nowrap');
    const copyRichBtn = el('button', 'btn-subtle', '带格式复制');
    copyRichBtn.title = '带格式复制（可直接粘贴至飞书 / 公众号 / Word）';
    copyRichBtn.addEventListener('click', async () => {
      const res = await copyMarkdownAsRichText(state.activeBody, root.querySelector('.canvas-scroll') as HTMLElement | null);
      setBanner(res.ok ? 'ok' : 'err', res.ok ? (res.mode === 'rich' ? '已带格式复制（含排版与样式）' : '已复制 Markdown 纯文本') : '复制失败');
    });
    const expBtn = el('button', 'btn-subtle', state.expandedReaderOpen ? '收起放大' : '放大');
    expBtn.title = '宽幅沉浸弹出阅读（Esc 收起）';
    expBtn.addEventListener('click', () => {
      state.expandedReaderOpen = !state.expandedReaderOpen;
      render();
    });
    const viewSeg = el('div', 'seg-toggle');
    const mRev = el('button', state.canvasMode === 'review' ? 'seg-btn active' : 'seg-btn', 'Canvas');
    mRev.addEventListener('click', () => {
      state.canvasMode = 'review';
      render();
    });
    const mSrc = el('button', state.canvasMode === 'source' ? 'seg-btn active' : 'seg-btn', '源码');
    mSrc.addEventListener('click', () => {
      state.canvasMode = 'source';
      state.sourceDraft = state.activeBody;
      render();
    });
    viewSeg.appendChild(mRev);
    viewSeg.appendChild(mSrc);
    modeRow.appendChild(copyRichBtn);
    modeRow.appendChild(expBtn);
    modeRow.appendChild(el('span', 'toolbar-sep'));
    modeRow.appendChild(viewSeg);
    topRow.appendChild(modeRow);
    tb.appendChild(topRow);
    tb.appendChild(el('div', 'canvas-title', displayTitle));

    const metaRow = el('div', 'row between');
    const pills = el('div', 'pills');
    const actRow = el('div', 'row');

    if (isTemplate && tplDraft) {
      pills.appendChild(el('span', `badge ${precisionBadgeClass(tplDraft.precision)}`, tplDraft.precision));
      pills.appendChild(
        el('span', 'pill', tplDraft.mode === 'create' ? '新建草稿' : `${tplDraft.templateId}@${tplDraft.baseVersion}`)
      );
      pills.appendChild(
        el(
          'span',
          `pill ${state.activeTemplateSource === 'bundled' ? '' : 'accent'}`,
          state.activeTemplateSource === 'bundled' ? '内置（保存复制到用户目录）' : '用户目录'
        )
      );
      if (tplDraft.mode === 'edit') {
        const setDefBtn = el('button', isDefTpl ? 'btn-current' : 'btn-subtle', isDefTpl ? '✓ 已是默认' : '设为默认');
        setDefBtn.disabled = isDefTpl || state.activeTemplateStatus !== 'active';
        setDefBtn.addEventListener('click', async () => {
          const res = await orca.plugin.request('template.setDefault', {
            templateId: tplDraft.templateId,
            version: tplDraft.baseVersion,
          });
          if (res.ok) await loadSnapshot({ silent: true });
          setBanner(res.ok ? 'ok' : 'err', res.message);
        });
        actRow.appendChild(setDefBtn);
      }
      const saveTplBtn = el('button', 'primary', tplDraft.mode === 'create' ? '保存并新建' : '保存当前版');
      saveTplBtn.addEventListener('click', () => void saveTemplateCanvas('overwrite'));
      actRow.appendChild(saveTplBtn);
      if (tplDraft.mode === 'edit') {
        const newVerBtn = el('button', 'active', '存为新版本');
        newVerBtn.addEventListener('click', () => void saveTemplateCanvas('new_version'));
        const dupBtn = el('button', 'btn-subtle', '复制副本');
        dupBtn.title = '自动追加序号后缀创建副本';
        dupBtn.addEventListener('click', () => void duplicateTemplateCanvas());
        const archBtn = el('button', 'btn-subtle', state.activeTemplateStatus === 'active' ? '归档' : '恢复');
        archBtn.addEventListener('click', async () => {
          const next = state.activeTemplateStatus === 'active' ? 'archived' : 'active';
          const res = await orca.plugin.request('template.setStatus', {
            templateId: tplDraft.templateId,
            version: tplDraft.baseVersion,
            status: next,
          });
          if (res.ok) {
            state.activeTemplateStatus = next;
            await loadSnapshot({ silent: true });
          }
          setBanner(res.ok ? 'ok' : 'err', res.message || '操作失败');
        });
        actRow.appendChild(newVerBtn);
        actRow.appendChild(dupBtn);
        actRow.appendChild(archBtn);
      }
    } else if (isVaultNote) {
      const relPath = state.activeVaultRelPath!;
      pills.appendChild(
        el('span', 'pill accent', `Vault 原生笔记${state.activeVaultDir ? ` · ${state.activeVaultDir}` : ''}`)
      );
      const sendBtn = el('button', 'active', '发给研读助手');
      sendBtn.addEventListener('click', async () => {
        const res = await orca.plugin.request('vault.sendToBot', {
          relPath,
          title: displayTitle,
        });
        setBanner(res.ok ? 'ok' : 'warn', res.message);
      });
      const adoptBtn = el('button', '', '纳管进研读库');
      adoptBtn.title = '无损写入三态 Frontmatter（正文零改动），以便跟踪未读/待审状态';
      adoptBtn.addEventListener('click', async () => {
        const res = await orca.plugin.request('vault.adopt', { relPath });
        if (!res.ok) {
          setBanner('err', res.message || '纳管失败');
          return;
        }
        await loadSnapshot({ silent: true });
        if (res.id) {
          await openCanvasArticle(res.id);
        }
        setBanner('ok', res.message || '已纳管进研读库');
      });
      actRow.appendChild(sendBtn);
      actRow.appendChild(adoptBtn);
    } else {
      const mArt = art!;
      pills.appendChild(
        el(
          'span',
          `pill ${mArt.ingested ? 'ok' : 'warn'}`,
          mArt.ingested ? (mArt.storageDir ? `✓ 已入库 · ${mArt.storageDir}` : '✓ 已入库') : '📦 草稿'
        )
      );
      const readBtn = el('button', `pill pill-btn action-pill ${mArt.readStatus === 'read' ? 'is-done' : ''}`, mArt.readStatus === 'read' ? '✓ 已读' : '○ 标为已读');
      readBtn.addEventListener('click', async () => {
        const next: ReadStatus = mArt.readStatus === 'read' ? 'unread' : 'read';
        const res = await orca.plugin.request('article.setStatus', { id: mArt.id, readStatus: next });
        if (res.ok) await loadSnapshot({ silent: true });
        setBanner(res.ok ? 'ok' : 'err', res.ok ? `已标为${next === 'read' ? '已读' : '未读'}` : res.message || '失败');
      });
      const revBtn = el('button', `pill pill-btn action-pill ${mArt.reviewStatus === 'reviewed' ? 'is-done' : ''}`, mArt.reviewStatus === 'reviewed' ? '✓ 已审' : '○ 标为已审');
      revBtn.addEventListener('click', async () => {
        const next: ReviewStatus = mArt.reviewStatus === 'reviewed' ? 'pending' : 'reviewed';
        const res = await orca.plugin.request('article.setStatus', { id: mArt.id, reviewStatus: next });
        if (res.ok) await loadSnapshot({ silent: true });
        setBanner(res.ok ? 'ok' : 'err', res.ok ? `已标为${next === 'reviewed' ? '已审' : '待审'}` : res.message || '失败');
      });
      pills.appendChild(readBtn);
      pills.appendChild(revBtn);

      const botBtn = el('button', 'active', '审核/优化');
      botBtn.addEventListener('click', async () => {
        const res = await orca.plugin.request('article.launchReview', { id: mArt.id });
        setBanner(res.ok ? 'ok' : 'warn', res.message);
      });
      actRow.appendChild(botBtn);
    }
    if (!isVaultNote && art?.templateId) {
      const usedTpl = snap.templates.find(
        (t) => t.templateId === art.templateId && (!art.templateVersion || t.version === art.templateVersion)
      );
      const tplChip = el(
        'button',
        `pill pill-btn ${precisionBadgeClass(usedTpl?.precision)}`,
        `${usedTpl?.name || art.templateId}${art.templateVersion ? ` · ${art.templateVersion}` : ''}`
      );
      tplChip.title = '点击跳转到「提示词」标签查看或编辑此模板';
      tplChip.addEventListener('click', () => {
        state.homeTab = 'templates';
        state.viewMode = 'home';
        if (usedTpl) state.selectedTemplateKey = `${usedTpl.templateId}@${usedTpl.version}`;
        render();
      });
      pills.appendChild(tplChip);
    }
    if (!isTemplate) {
      const reBtn = el('button', state.reanalyzeOpen ? 'active' : '', '换提示词重跑 ▾');
      reBtn.addEventListener('click', () => {
        state.reanalyzeOpen = !state.reanalyzeOpen;
        if (state.reanalyzeOpen && !state.reanalyzeTemplateKey) {
          const defKey = snap.templates.find((t) => t.templateId === snap.config.defaultTemplate && t.status === 'active');
          const fallback = snap.templates.find((t) => t.status === 'active') || snap.templates[0];
          const chosen = defKey || fallback;
          if (chosen) state.reanalyzeTemplateKey = `${chosen.templateId}@${chosen.version}`;
        }
        render();
      });
      actRow.appendChild(reBtn);
    }

    metaRow.appendChild(pills);
    metaRow.appendChild(actRow);
    tb.appendChild(metaRow);
    root.appendChild(tb);
  }

  // Expandable Re-analyze with Different Prompt Bar (Desktop only; Mobile puts inside ⋯ bottom sheet)
  if (!state.isMobile && !isTemplate && state.reanalyzeOpen) {
    const bar = el('div', 'reanalyze-bar');
    const r1 = el('div', 'row');
    const tplSel = el('select', 'grow');
    const activeTpls = snap.templates.filter((t) => t.status === 'active');
    for (const t of activeTpls) {
      const key = `${t.templateId}@${t.version}`;
      const shortName = t.name.split(' · ')[0];
      const o = el('option', '', `${shortName} · ${t.precision || '精读'} ${t.version}`);
      o.value = key;
      if (key === state.reanalyzeTemplateKey) o.selected = true;
      tplSel.appendChild(o);
    }
    tplSel.addEventListener('change', () => {
      state.reanalyzeTemplateKey = tplSel.value;
    });
    const goBtn = el('button', 'primary', '开始重跑');
    goBtn.addEventListener('click', async () => {
      const [tid, tver] = (state.reanalyzeTemplateKey || '').split('@');
      if (!tid) {
        setBanner('warn', '请选择目标提示词');
        return;
      }
      const res = await orca.plugin.request('article.reanalyze', {
        ...(isVaultNote ? { relPath: state.activeVaultRelPath! } : { id: art!.id }),
        templateId: tid,
        templateVersion: tver || undefined,
        extraDirection: state.reanalyzeExtraDir.trim() || undefined,
        keepBoth: state.reanalyzeKeepBoth || undefined,
        versionSuffix: state.reanalyzeKeepBoth ? state.reanalyzeVersionSuffix.trim() || undefined : undefined,
      });
      setBanner(res.ok ? 'ok' : 'warn', res.message);
      if (res.ok) {
        state.reanalyzeOpen = false;
        render();
      }
    });
    r1.appendChild(tplSel);
    r1.appendChild(goBtn);
    bar.appendChild(r1);

    const extraIn = el('input');
    extraIn.placeholder = '额外查询方向（可选，如：国内工业案例）';
    extraIn.value = state.reanalyzeExtraDir;
    extraIn.addEventListener('input', () => { state.reanalyzeExtraDir = extraIn.value; });
    bar.appendChild(extraIn);

    const r2 = el('div', 'row between');
    const keepLbl = el('label', 'compact-check');
    const keepChk = document.createElement('input');
    keepChk.type = 'checkbox';
    keepChk.checked = state.reanalyzeKeepBoth;
    keepChk.addEventListener('change', () => {
      state.reanalyzeKeepBoth = keepChk.checked;
      render();
    });
    keepLbl.appendChild(keepChk);
    keepLbl.appendChild(el('span', '', '保留两份（另存新版本）'));
    r2.appendChild(keepLbl);
    if (state.reanalyzeKeepBoth) {
      const sufIn = el('input');
      sufIn.style.width = '88px';
      sufIn.placeholder = '如 v1.1';
      sufIn.value = state.reanalyzeVersionSuffix;
      sufIn.addEventListener('input', () => { state.reanalyzeVersionSuffix = sufIn.value; });
      r2.appendChild(sufIn);
    }
    bar.appendChild(r2);
    root.appendChild(bar);
  }

  // Draft ingest strip (Desktop only; Mobile uses compact top strip)
  if (!state.isMobile && !isVaultNote && art && (!art.ingested || art.isDraft)) {
    const strip = el('div', 'ingest-strip');
    strip.appendChild(el('span', 'muted', '入库至：'));
    const sel = el('select', 'grow');
    const dirs = Array.from(new Set([snap.config.defaultDir, ...snap.dirs.map((d) => d.relDir)]));
    for (const d of dirs) {
      const o = el('option', '', d === snap.config.defaultDir ? `${d}（默认）` : d);
      o.value = d;
      if (d === snap.config.defaultDir) o.selected = true;
      sel.appendChild(o);
    }
    const ingBtn = el('button', 'primary', '📥 入库');
    ingBtn.addEventListener('click', async () => {
      const targetDir = sel.value || snap.config.defaultDir;
      let succeeded = false;
      sel.disabled = true;
      ingBtn.disabled = true;
      ingBtn.textContent = '入库中…';
      try {
        succeeded = await performWorkbenchIngest(art.id, targetDir);
      } finally {
        if (!succeeded) {
          sel.disabled = false;
          ingBtn.disabled = false;
          ingBtn.textContent = '📥 入库';
        }
      }
    });
    strip.appendChild(sel);
    strip.appendChild(ingBtn);
    root.appendChild(strip);
  }

  const banner = state.isMobile ? null : renderBanner();
  if (banner) root.appendChild(banner);

  // Inline Red/Green Diff Proposal Card (Desktop only; Mobile opens full bottom sheet)
  if (!state.isMobile && activeProposal && (isTemplate || (!isVaultNote && art))) {
    const p = activeProposal;
    const card = el('div', 'diff-card');
    const head = el('div', 'diff-head');
    head.appendChild(
      el(
        'span',
        '',
        `${isTemplate ? '待确认提示词修改提案' : '待确认修改提案'}（+${p.stats?.addedLines || 0} / -${p.stats?.removedLines || 0}${p.conflict ? ' · ⚠有外部冲突' : ''}）`
      )
    );
    const btnGroup = el('div', 'row nowrap');
    const accBtn = el('button', 'ok', p.conflict ? '确认覆盖并接受' : '✓ 接受修改');
    accBtn.addEventListener('click', async () => {
      if (isTemplate && tplDraft) {
        const res = await orca.plugin.request('template.acceptProposal', {
          templateId: tplDraft.templateId,
          version: tplDraft.baseVersion,
        });
        if (!res.ok) { setBanner('err', res.message); return; }
        state.activeProposal = null;
        if (res.template?.body !== undefined) {
          state.activeBody = res.template.body;
          state.sourceDraft = state.activeBody;
        }
        state.activeTemplateSource = 'user';
        await loadSnapshot({ silent: true });
        setBanner('ok', res.message || '已接受模板修改并安全落盘');
        return;
      }
      const res = await orca.plugin.request('article.acceptProposal', {
        id: art!.id,
        confirmConflict: Boolean(p.conflict),
      });
      if (!res.ok) {
        setBanner('err', res.message);
        return;
      }
      state.activeProposal = null;
      await loadSnapshot({ silent: true });
      await refreshActiveArticle();
      setBanner('ok', '已接受修改并安全落盘');
    });
    const rejBtn = el('button', 'danger', '✕ 拒绝');
    rejBtn.addEventListener('click', async () => {
      if (isTemplate && tplDraft) {
        const res = await orca.plugin.request('template.rejectProposal', {
          templateId: tplDraft.templateId,
          version: tplDraft.baseVersion,
        });
        state.activeProposal = null;
        await loadSnapshot({ silent: true });
        setBanner(res.ok ? 'accent' : 'err', res.message);
        return;
      }
      const res = await orca.plugin.request('article.rejectProposal', { id: art!.id });
      state.activeProposal = null;
      setBanner(res.ok ? 'accent' : 'err', res.message);
      await loadSnapshot({ silent: true });
    });
    btnGroup.appendChild(accBtn);
    btnGroup.appendChild(rejBtn);
    head.appendChild(btnGroup);
    card.appendChild(head);

    const diffBody = el('div', 'diff-body');
    for (const dl of parseUnifiedDiffLines(p.diff)) {
      diffBody.appendChild(el('div', `diff-line diff-${dl.kind}`, dl.text));
    }
    card.appendChild(diffBody);
    root.appendChild(card);
  }

  // Canvas Review vs Source Mode
  if (state.canvasMode === 'source') {
    const sw = el('div', 'source-wrap');
    const area = el('textarea');
    area.value = state.sourceDraft;
    area.addEventListener('input', () => {
      state.sourceDraft = area.value;
      state.sourceDirty = state.sourceDraft !== state.activeBody;
    });
    area.addEventListener('mouseup', () => {
      setTimeout(() => {
        if (area.selectionEnd > area.selectionStart) {
          const txt = area.value.slice(area.selectionStart, area.selectionEnd).trim();
          if (txt) {
            const rect = area.getBoundingClientRect();
            state.selText = txt;
            state.selAnchorRect = { top: rect.top + 80, left: rect.left + 20, bottom: rect.top + 100 };
            showFloatingPopover();
          }
        }
      }, 15);
    });
    const sRow = el('div', 'row between');
    sRow.appendChild(el('span', 'muted', '可直接编辑全文源码（Frontmatter 不会丢失）'));
    const saveBtn = el('button', 'primary', '保存全文');
    saveBtn.addEventListener('click', () => void saveBodyDirect(area.value, '全文已保存'));
    sRow.appendChild(saveBtn);
    sw.appendChild(area);
    sw.appendChild(sRow);
    root.appendChild(sw);
    return;
  }

  // WYSIWYG Block Canvas Mode
  const scroll = el('div', 'canvas-scroll');
  scroll.appendChild(
    el(
      'div',
      'canvas-hint',
      state.isMobile
        ? '轻点编辑 · 长按微调 · 左侧 › 开操作台'
        : '双击任意段落即可就地改字 · 划选任意文字即在选区旁弹出 AI 微调浮窗'
    )
  );
  if (state.isMobile) {
    scroll.addEventListener('scroll', () => {
      const h = document.querySelector('.edge-drawer-handle');
      if (h) h.classList.add('scrolling');
      if (edgeScrollTimer) clearTimeout(edgeScrollTimer);
      edgeScrollTimer = setTimeout(() => {
        document.querySelector('.edge-drawer-handle')?.classList.remove('scrolling');
      }, 280);
    }, { passive: true });
  }

  const propsCard = renderCanvasPropertiesCard(snap, isVaultNote, isTemplate, art);
  if (propsCard) scroll.appendChild(propsCard);

  const richOpts = buildRichOptions(snap, isTemplate, isVaultNote, art);
  const blocks = parseMarkdownBlocks(state.activeBody);
  if (!state.activeBody.trim() || blocks.length === 0) {
    const emptyCard = el('div', 'empty-body-card');
    const msg =
      isVaultNote && state.activeVaultHasFrontmatter
        ? '当前笔记仅含 Frontmatter 元信息，正文为空。'
        : isTemplate
          ? '当前提示词正文为空，可点击下方按钮开始编写或切到源码视图。'
          : '当前文档正文为空。';
    emptyCard.appendChild(el('div', 'empty-body-msg', msg));
    const actRow = el('div', 'row');
    const writeBtn = el('button', 'primary', '＋ 编写正文');
    writeBtn.addEventListener('click', () => {
      state.canvasMode = 'source';
      state.sourceDraft = state.activeBody;
      render();
      setTimeout(() => {
        (root.querySelector('.source-wrap textarea') as HTMLTextAreaElement | null)?.focus();
      }, 0);
    });
    actRow.appendChild(writeBtn);
    if (isVaultNote && state.activeVaultRelPath) {
      const relPath = state.activeVaultRelPath;
      const askBtn = el('button', 'btn-subtle', '发给研读助手解读');
      askBtn.addEventListener('click', async () => {
        const res = await orca.plugin.request('vault.sendToBot', { relPath, title: displayTitle });
        setBanner(res.ok ? 'ok' : 'warn', res.message);
      });
      actRow.appendChild(askBtn);
    }
    emptyCard.appendChild(actRow);
    scroll.appendChild(emptyCard);
  }
  for (const blk of blocks) {
    if (state.editingBlockId === blk.id) {
      const ed = el('div', 'blk-editor');
      const ta = el('textarea');
      ta.value = blk.raw;
      ta.rows = Math.min(18, Math.max(3, blk.raw.split('\n').length + 1));
      const fmtBar = createBlockFormatToolbar(ta);
      const row = el('div', 'row between');
      row.appendChild(el('span', 'muted', 'Cmd/Ctrl+Enter 保存 · Esc 取消'));
      const bWrap = el('div', 'row nowrap');
      const cancel = el('button', '', '取消');
      cancel.addEventListener('click', () => {
        state.editingBlockId = null;
        render();
      });
      const save = el('button', 'primary', '保存此段');
      const doSave = () => {
        const nextBody = replaceBlockLines(state.activeBody, blk.startLine, blk.endLine, ta.value);
        void saveBodyDirect(nextBody, '段落已更新');
      };
      save.addEventListener('click', doSave);
      ta.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
          ev.preventDefault();
          doSave();
        } else if (ev.key === 'Escape') {
          state.editingBlockId = null;
          render();
        }
      });
      bWrap.appendChild(cancel);
      bWrap.appendChild(save);
      row.appendChild(bWrap);
      ed.appendChild(fmtBar);
      ed.appendChild(ta);
      ed.appendChild(row);
      scroll.appendChild(ed);
      setTimeout(() => ta.focus(), 0);
      continue;
    }

    const wrap = el('div', `md-block ${state.isMobile && state.tappedBlockId === blk.id ? 'tapped' : ''}`);
    wrap.dataset.blockId = blk.id;
    wrap.appendChild(renderRichBlock(blk, richOpts));
    if (state.isMobile) {
      let sx = 0;
      let sy = 0;
      let pointerActive = false;
      wrap.addEventListener('pointerdown', (ev) => {
        sx = ev.clientX;
        sy = ev.clientY;
        pointerActive = true;
      });
      wrap.addEventListener('pointerup', (ev) => {
        if (!pointerActive) return;
        pointerActive = false;
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
        if (!isTapGesture(sx, sy, ev.clientX, ev.clientY, 8)) return;
        const target = ev.target as HTMLElement;
        if (target.closest('a, button, input, select, textarea')) return;
        const sc = wrap.closest('.canvas-scroll') as HTMLElement | null;
        if (sc) state.savedCanvasScrollTop = sc.scrollTop;
        state.tappedBlockId = state.tappedBlockId === blk.id ? null : blk.id;
        render();
      });
    } else {
      const tool = el('div', 'blk-actions');
      const editBtn = el('button', '', '编辑');
      editBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        clearSelection();
        state.editingBlockId = blk.id;
        render();
      });
      const askBtn = el('button', '', 'AI微调');
      askBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const rect = wrap.getBoundingClientRect();
        state.selText = blk.raw.slice(0, 1200);
        state.selAnchorRect = { top: rect.top, left: rect.left, bottom: rect.bottom };
        showFloatingPopover();
      });
      tool.appendChild(editBtn);
      if (!blk.protected) tool.appendChild(askBtn);
      wrap.appendChild(tool);
      wrap.addEventListener('dblclick', () => {
        clearSelection();
        state.editingBlockId = blk.id;
        render();
      });
    }
    scroll.appendChild(wrap);
  }

  // Capture mouse selection inside canvas scroll area for floating popover
  scroll.addEventListener('mouseup', () => {
    setTimeout(() => {
      if (state.editingBlockId) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return;
      const txt = sel.toString().trim();
      if (!txt) return;
      const anchorNode = sel.anchorNode;
      if (anchorNode && !scroll.contains(anchorNode)) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      state.selText = txt;
      state.selAnchorRect = { top: rect.top, left: rect.left, bottom: rect.bottom };
      showFloatingPopover();
    }, 15);
  });

  // Collapsed maintenance card
  const maint = el('details', 'fold');
  maint.style.marginTop = '18px';
  maint.appendChild(el('summary', '', isVaultNote ? '笔记信息' : '更多信息与维护'));
  const kv = el('div', 'kv');
  const put = (k: string, v: string, mono = false) => {
    kv.appendChild(el('div', 'kv-k', k));
    kv.appendChild(el('div', mono ? 'kv-v code-mono' : 'kv-v', v));
  };
  if (isVaultNote) {
    put('路径', state.activeVaultRelPath || '', true);
    put('类型', 'Obsidian 原生笔记（保存不会注入或修改原有 Frontmatter）');
    put('Frontmatter', state.activeVaultHasFrontmatter ? '已保留原样' : '无');
    maint.appendChild(kv);
  } else if (art) {
    put('ID', art.id, true);
    put('模板', art.templateId ? `${art.templateId}@${art.templateVersion || 'v1.0'}` : '未记录', true);
    put('来源', art.sourceType || 'mixed');
    put('外部修改', art.externalModified ? '是（接受提案前会提示冲突）' : '否');
    maint.appendChild(kv);

    const mRow = el('div', 'row');
    mRow.style.marginTop = '8px';
    const lintBtn = el('button', '', '格式校验');
    lintBtn.addEventListener('click', async () => {
      const res = await orca.plugin.request('article.lint', { id: art.id });
      if (res.ok && res.lint) {
        state.lintResult = res.lint;
        setBanner(res.lint.valid ? 'ok' : 'warn', res.lint.valid ? '格式校验通过' : `发现 ${res.lint.errors.length} 个错误`);
      }
    });
    const archBtn = el('button', 'danger', '软归档');
    archBtn.addEventListener('click', async () => {
      const res = await orca.plugin.request('article.archive', { id: art.id });
      if (res.ok) {
        state.viewMode = 'home';
        state.activeArticleId = null;
        await loadSnapshot({ silent: true });
        setBanner('ok', '已软归档至 _archive 目录（未硬删除）');
      } else setBanner('err', res.message || '归档失败');
    });
    mRow.appendChild(lintBtn);
    mRow.appendChild(archBtn);
    maint.appendChild(mRow);

    if (state.lintResult) {
      const lr = state.lintResult;
      const summary = el(
        'div',
        'muted',
        `公式 ${lr.stats.formulas} · 表格 ${lr.stats.tables} · 图片 ${lr.stats.images} · Mermaid ${lr.stats.mermaidBlocks} · 双链 ${lr.stats.resolvedWikilinks}/${lr.stats.wikilinks}`
      );
      summary.style.marginTop = '6px';
      maint.appendChild(summary);
    }
  }
  scroll.appendChild(maint);
  root.appendChild(scroll);

  if (state.isMobile) {
    // Restore scroll position after closing drawer/overlays
    if (state.savedCanvasScrollTop > 0 && !state.mobileDrawerOpen) {
      scroll.scrollTop = state.savedCanvasScrollTop;
    }

    // Tap-to-Focus Paragraph Bottom Action Bar
    if (state.tappedBlockId && !state.editingBlockId && !state.mobileDrawerOpen && !state.mobileActionsSheetOpen && !state.mobileDiffSheetOpen && !state.selText) {
      const targetBlk = blocks.find((b) => b.id === state.tappedBlockId);
      if (targetBlk) {
        const bar = el('div', 'mobile-tap-bar');
        const info = el('div', 'row between nowrap');
        info.appendChild(el('span', 'muted ellipsis', `已选中段落：${targetBlk.raw.slice(0, 28).replace(/\n/g, ' ')}…`));
        const dismiss = el('button', 'ghost', '取消');
        dismiss.style.minHeight = '32px';
        dismiss.style.padding = '2px 8px';
        dismiss.addEventListener('click', () => {
          state.tappedBlockId = null;
          render();
        });
        info.appendChild(dismiss);
        bar.appendChild(info);

        const acts = el('div', 'row nowrap tap-acts');
        const eBtn = el('button', 'primary', '编辑本段');
        eBtn.addEventListener('click', () => {
          state.editingBlockId = targetBlk.id;
          state.tappedBlockId = null;
          render();
        });
        acts.appendChild(eBtn);
        if (!targetBlk.protected) {
          const aiBtn = el('button', 'active', 'AI微调');
          aiBtn.addEventListener('click', () => {
            state.selText = targetBlk.raw.slice(0, 1200);
            state.selAnchorRect = { top: 0, left: 0, bottom: 0 };
            state.tappedBlockId = null;
            render();
          });
          acts.appendChild(aiBtn);
          const noteBtn = el('button', 'btn-subtle', '记批注');
          noteBtn.addEventListener('click', () => {
            state.selText = targetBlk.raw.slice(0, 400);
            state.tappedBlockId = null;
            void saveSelectedAsNote('');
          });
          acts.appendChild(noteBtn);
        }
        bar.appendChild(acts);
        root.appendChild(bar);
        requestAnimationFrame(() => {
          const activeEl = scroll.querySelector('.md-block.tapped') as HTMLElement | null;
          activeEl?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        });
      }
    }

    // Pending Diff Bottom Sheet
    if (state.mobileDiffSheetOpen && activeProposal && (isTemplate || (!isVaultNote && art))) {
      const p = activeProposal;
      const bd = el('div', 'mobile-bottom-sheet-backdrop');
      bd.addEventListener('click', (ev) => {
        if (ev.target === bd) {
          state.mobileDiffSheetOpen = false;
          render();
        }
      });
      const sheet = el('div', 'mobile-bottom-sheet');
      sheet.appendChild(el('div', 'sheet-handle'));
      sheet.appendChild(
        el(
          'div',
          'card-title',
          `${isTemplate ? '待确认提示词提案' : '待确认修改提案'}（+${p.stats?.addedLines || 0} / -${p.stats?.removedLines || 0}${p.conflict ? ' · 有外部冲突' : ''}）`
        )
      );
      const diffBody = el('div', 'diff-body');
      diffBody.style.maxHeight = '48vh';
      for (const dl of parseUnifiedDiffLines(p.diff || '')) {
        diffBody.appendChild(el('div', `diff-line diff-${dl.kind}`, dl.text));
      }
      sheet.appendChild(diffBody);
      const btnRow = el('div', 'row nowrap');
      const rejBtn = el('button', 'danger grow', '✕ 拒绝');
      rejBtn.addEventListener('click', async () => {
        if (isTemplate && tplDraft) {
          const res = await orca.plugin.request('template.rejectProposal', {
            templateId: tplDraft.templateId,
            version: tplDraft.baseVersion,
          });
          state.activeProposal = null;
          state.mobileDiffSheetOpen = false;
          await loadSnapshot({ silent: true });
          setBanner(res.ok ? 'accent' : 'err', res.message);
          return;
        }
        const res = await orca.plugin.request('article.rejectProposal', { id: art!.id });
        state.activeProposal = null;
        state.mobileDiffSheetOpen = false;
        await loadSnapshot({ silent: true });
        setBanner(res.ok ? 'accent' : 'err', res.message);
      });
      const accBtn = el('button', 'ok grow', p.conflict ? '覆盖并接受' : '✓ 接受修改');
      accBtn.addEventListener('click', async () => {
        if (isTemplate && tplDraft) {
          const res = await orca.plugin.request('template.acceptProposal', {
            templateId: tplDraft.templateId,
            version: tplDraft.baseVersion,
          });
          if (!res.ok) { setBanner('err', res.message); return; }
          state.activeProposal = null;
          state.mobileDiffSheetOpen = false;
          if (res.template?.body !== undefined) {
            state.activeBody = res.template.body;
            state.sourceDraft = state.activeBody;
          }
          state.activeTemplateSource = 'user';
          await loadSnapshot({ silent: true });
          setBanner('ok', res.message || '已接受模板修改并安全落盘');
          return;
        }
        const res = await orca.plugin.request('article.acceptProposal', {
          id: art!.id,
          confirmConflict: Boolean(p.conflict),
        });
        if (!res.ok) {
          setBanner('err', res.message);
          return;
        }
        state.activeProposal = null;
        state.mobileDiffSheetOpen = false;
        await loadSnapshot({ silent: true });
        await refreshActiveArticle();
        setBanner('ok', '已接受修改并安全落盘');
      });
      btnRow.appendChild(rejBtn);
      btnRow.appendChild(accBtn);
      sheet.appendChild(btnRow);
      bd.appendChild(sheet);
      root.appendChild(bd);
    }

    // Mobile Template Version Diff Bottom Sheet
    if (state.mobileTplDiffSheetOpen && isTemplate && tplDraft) {
      const versionsOfId = snap.templates.filter((t) => t.templateId === tplDraft.templateId);
      const bd = el('div', 'mobile-bottom-sheet-backdrop');
      bd.addEventListener('click', (ev) => {
        if (ev.target === bd) {
          state.mobileTplDiffSheetOpen = false;
          render();
        }
      });
      const sheet = el('div', 'mobile-bottom-sheet');
      sheet.appendChild(el('div', 'sheet-handle'));
      sheet.appendChild(el('div', 'card-title ellipsis', `版本差异对比 · ${tplDraft.templateId}`));

      if (versionsOfId.length >= 2) {
        const verRow = el('div', 'sheet-version-row');
        const fromSel = el('select');
        const toSel = el('select');
        for (const v of versionsOfId) {
          const o1 = el('option', '', `${v.version}${v.status === 'active' ? '' : '（已归档）'}`);
          o1.value = v.version;
          if (v.version === state.tplDiffFrom) o1.selected = true;
          fromSel.appendChild(o1);
          const o2 = el('option', '', `${v.version}${v.status === 'active' ? '' : '（已归档）'}`);
          o2.value = v.version;
          if (v.version === state.tplDiffTo) o2.selected = true;
          toSel.appendChild(o2);
        }
        const fetchDiff = async (fv: string, tv: string) => {
          state.tplDiffFrom = fv;
          state.tplDiffTo = tv;
          const res = await orca.plugin.request('template.diff', {
            templateId: tplDraft.templateId,
            fromVersion: fv,
            toVersion: tv,
          });
          if (!res.ok) {
            setBanner('err', res.message || '对比版本失败');
            return;
          }
          state.tplDiffText = res.diff || '';
          state.tplDiffTitle = `版本差异：${tplDraft.templateId} (${fv} → ${tv})`;
          render();
        };
        fromSel.addEventListener('change', () => void fetchDiff(fromSel.value, toSel.value));
        toSel.addEventListener('change', () => void fetchDiff(fromSel.value, toSel.value));
        verRow.appendChild(fromSel);
        verRow.appendChild(el('span', 'muted', '→'));
        verRow.appendChild(toSel);
        sheet.appendChild(verRow);
      }

      const diffBody = el('div', 'diff-body');
      diffBody.style.maxHeight = '48vh';
      renderInlineDiffLines(diffBody, state.tplDiffText);
      sheet.appendChild(diffBody);

      sheet.appendChild(el('div', 'sheet-divider'));
      const closeD = el('button', 'btn-subtle', '关闭');
      closeD.addEventListener('click', () => {
        state.mobileTplDiffSheetOpen = false;
        render();
      });
      sheet.appendChild(closeD);
      bd.appendChild(sheet);
      root.appendChild(bd);
    }

    // ⋯ Canvas Actions Bottom Sheet
    if (state.mobileActionsSheetOpen) {
      const bd = el('div', 'mobile-bottom-sheet-backdrop');
      bd.addEventListener('click', (ev) => {
        if (ev.target === bd) {
          state.mobileActionsSheetOpen = false;
          render();
        }
      });
      const sheet = el('div', 'mobile-bottom-sheet');
      sheet.appendChild(el('div', 'sheet-handle'));
      sheet.appendChild(el('div', 'card-title ellipsis', displayTitle));

      if (!isVaultNote && art) {
        const readBtn = el('button', 'sheet-action-btn');
        readBtn.appendChild(el('span', '', art.readStatus === 'read' ? '✓ 已读（点击标为未读）' : '○ 标为已读'));
        readBtn.addEventListener('click', async () => {
          const next: ReadStatus = art.readStatus === 'read' ? 'unread' : 'read';
          const res = await orca.plugin.request('article.setStatus', { id: art.id, readStatus: next });
          state.mobileActionsSheetOpen = false;
          if (res.ok) await loadSnapshot({ silent: true });
          setBanner(res.ok ? 'ok' : 'err', res.ok ? `已标为${next === 'read' ? '已读' : '未读'}` : res.message || '失败');
        });
        sheet.appendChild(readBtn);

        const revBtn = el('button', 'sheet-action-btn');
        revBtn.appendChild(el('span', '', art.reviewStatus === 'reviewed' ? '✓ 已审（点击标为待审）' : '○ 标为已审'));
        revBtn.addEventListener('click', async () => {
          const next: ReviewStatus = art.reviewStatus === 'reviewed' ? 'pending' : 'reviewed';
          const res = await orca.plugin.request('article.setStatus', { id: art.id, reviewStatus: next });
          state.mobileActionsSheetOpen = false;
          if (res.ok) await loadSnapshot({ silent: true });
          setBanner(res.ok ? 'ok' : 'err', res.ok ? `已标为${next === 'reviewed' ? '已审' : '待审'}` : res.message || '失败');
        });
        sheet.appendChild(revBtn);

        const botBtn = el('button', 'sheet-action-btn');
        botBtn.appendChild(el('span', '', '◇ 发给研读助手审核 / 优化'));
        botBtn.addEventListener('click', async () => {
          const res = await orca.plugin.request('article.launchReview', { id: art.id });
          state.mobileActionsSheetOpen = false;
          setBanner(res.ok ? 'ok' : 'warn', res.message);
        });
        sheet.appendChild(botBtn);
      } else if (isVaultNote && state.activeVaultRelPath) {
        const relPath = state.activeVaultRelPath;
        const sendBtn = el('button', 'sheet-action-btn');
        sendBtn.appendChild(el('span', '', '↗ 发给研读助手引用 / 追问'));
        sendBtn.addEventListener('click', async () => {
          const res = await orca.plugin.request('vault.sendToBot', { relPath, title: displayTitle });
          state.mobileActionsSheetOpen = false;
          setBanner(res.ok ? 'ok' : 'warn', res.message);
        });
        sheet.appendChild(sendBtn);

        const adoptBtn = el('button', 'sheet-action-btn');
        adoptBtn.appendChild(el('span', '', '↓ 纳管进研读库（零改正文）'));
        adoptBtn.addEventListener('click', async () => {
          const res = await orca.plugin.request('vault.adopt', { relPath });
          state.mobileActionsSheetOpen = false;
          if (!res.ok) { setBanner('err', res.message || '纳管失败'); return; }
          await loadSnapshot({ silent: true });
          if (res.id) await openCanvasArticle(res.id);
          setBanner('ok', res.message || '已纳管进研读库');
        });
        sheet.appendChild(adoptBtn);
      }

      if (!isTemplate) {
        const reToggle = el('button', 'sheet-action-btn');
        reToggle.appendChild(el('span', '', state.mobileReanalyzeOpen ? '▾ 收起「换提示词重跑」' : '↻ 换提示词重跑'));
        reToggle.addEventListener('click', () => {
          state.mobileReanalyzeOpen = !state.mobileReanalyzeOpen;
          if (state.mobileReanalyzeOpen && !state.reanalyzeTemplateKey) {
            const defKey = snap.templates.find((t) => t.templateId === snap.config.defaultTemplate && t.status === 'active');
            const chosen = defKey || snap.templates.find((t) => t.status === 'active') || snap.templates[0];
            if (chosen) state.reanalyzeTemplateKey = `${chosen.templateId}@${chosen.version}`;
          }
          render();
        });
        sheet.appendChild(reToggle);

        if (state.mobileReanalyzeOpen) {
          const reBox = el('div', 'inline-drawer');
          const sel = el('select');
          for (const t of snap.templates.filter((x) => x.status === 'active')) {
            const key = `${t.templateId}@${t.version}`;
            const o = el('option', '', `${t.name.split(' · ')[0]} · ${t.precision || '精读'} ${t.version}`);
            o.value = key;
            if (key === state.reanalyzeTemplateKey) o.selected = true;
            sel.appendChild(o);
          }
          sel.addEventListener('change', () => { state.reanalyzeTemplateKey = sel.value; });
          reBox.appendChild(sel);
          const extraIn = el('input');
          extraIn.placeholder = '额外查询方向（可选）';
          extraIn.value = state.reanalyzeExtraDir;
          extraIn.addEventListener('input', () => { state.reanalyzeExtraDir = extraIn.value; });
          reBox.appendChild(extraIn);
          const go = el('button', 'primary', '开始重跑');
          go.addEventListener('click', async () => {
            const [tid, tver] = (state.reanalyzeTemplateKey || '').split('@');
            if (!tid) return;
            const res = await orca.plugin.request('article.reanalyze', {
              ...(isVaultNote ? { relPath: state.activeVaultRelPath! } : { id: art!.id }),
              templateId: tid,
              templateVersion: tver || undefined,
              extraDirection: state.reanalyzeExtraDir.trim() || undefined,
            });
            state.mobileActionsSheetOpen = false;
            state.mobileReanalyzeOpen = false;
            setBanner(res.ok ? 'ok' : 'warn', res.message);
          });
          reBox.appendChild(go);
          sheet.appendChild(reBox);
        }
      }

      const srcBtn = el('button', 'sheet-action-btn');
      srcBtn.appendChild(el('span', '', state.canvasMode === 'source' ? '▤ 切回阅读视图' : '≡ 切换源码视图'));
      srcBtn.addEventListener('click', () => {
        state.canvasMode = state.canvasMode === 'source' ? 'review' : 'source';
        state.sourceDraft = state.activeBody;
        state.mobileActionsSheetOpen = false;
        render();
      });
      sheet.appendChild(srcBtn);

      const copyBtn = el('button', 'sheet-action-btn');
      copyBtn.appendChild(el('span', '', '◈ 带格式复制'));
      copyBtn.addEventListener('click', async () => {
        state.mobileActionsSheetOpen = false;
        const res = await copyMarkdownAsRichText(state.activeBody, root.querySelector('.canvas-scroll') as HTMLElement | null);
        setBanner(res.ok ? 'ok' : 'err', res.ok ? (res.mode === 'rich' ? '已带格式复制（含排版与样式）' : '已复制 Markdown 纯文本') : '复制失败');
      });
      sheet.appendChild(copyBtn);

      if (isTemplate && tplDraft) {
        if (tplDraft.mode === 'create') {
          const saveT = el('button', 'sheet-action-btn');
          saveT.appendChild(el('span', '', '✓ 保存并新建模板'));
          saveT.addEventListener('click', () => {
            state.mobileActionsSheetOpen = false;
            void saveTemplateCanvas('overwrite');
          });
          sheet.appendChild(saveT);
        } else {
          const setDefT = el('button', 'sheet-action-btn');
          setDefT.disabled = isDefTpl || state.activeTemplateStatus !== 'active';
          setDefT.appendChild(el('span', '', isDefTpl ? '✓ 已是默认提示词' : '★ 设为默认提示词'));
          setDefT.addEventListener('click', async () => {
            state.mobileActionsSheetOpen = false;
            const res = await orca.plugin.request('template.setDefault', {
              templateId: tplDraft.templateId,
              version: tplDraft.baseVersion,
            });
            if (res.ok) await loadSnapshot({ silent: true });
            setBanner(res.ok ? 'ok' : 'err', res.message);
          });
          sheet.appendChild(setDefT);

          const saveT = el('button', 'sheet-action-btn');
          saveT.appendChild(el('span', '', '✓ 保存当前版本'));
          saveT.addEventListener('click', () => {
            state.mobileActionsSheetOpen = false;
            void saveTemplateCanvas('overwrite');
          });
          sheet.appendChild(saveT);

          const newVerT = el('button', 'sheet-action-btn');
          newVerT.appendChild(el('span', '', '＋ 存为新版本'));
          newVerT.addEventListener('click', () => {
            state.mobileActionsSheetOpen = false;
            void saveTemplateCanvas('new_version');
          });
          sheet.appendChild(newVerT);

          const versionsOfId = snap.templates.filter((t) => t.templateId === tplDraft.templateId);
          const diffT = el('button', 'sheet-action-btn');
          diffT.disabled = versionsOfId.length < 2;
          diffT.appendChild(el('span', '', '⇄ 对比版本 Diff'));
          if (versionsOfId.length < 2) {
            diffT.appendChild(el('span', 'muted', '仅 1 个版本'));
          }
          diffT.addEventListener('click', async () => {
            const idx = versionsOfId.findIndex((v) => v.version === tplDraft.baseVersion);
            const fromVer = idx > 0 ? versionsOfId[idx - 1].version : versionsOfId[0].version;
            const toVer = idx > 0 ? versionsOfId[idx].version : versionsOfId[1].version;
            const res = await orca.plugin.request('template.diff', {
              templateId: tplDraft.templateId,
              fromVersion: fromVer,
              toVersion: toVer,
            });
            state.mobileActionsSheetOpen = false;
            if (!res.ok) {
              setBanner('err', res.message || '对比版本失败');
              return;
            }
            state.tplDiffFrom = fromVer;
            state.tplDiffTo = toVer;
            state.tplDiffText = res.diff || '';
            state.tplDiffTitle = `版本差异：${tplDraft.templateId} (${fromVer} → ${toVer})`;
            state.mobileTplDiffSheetOpen = true;
            render();
          });
          sheet.appendChild(diffT);

          const dupT = el('button', 'sheet-action-btn');
          dupT.appendChild(el('span', '', '＋ 复制副本（自动编号）'));
          dupT.addEventListener('click', () => {
            state.mobileActionsSheetOpen = false;
            void duplicateTemplateCanvas();
          });
          sheet.appendChild(dupT);

          const archT = el('button', 'sheet-action-btn');
          archT.appendChild(el('span', '', state.activeTemplateStatus === 'active' ? '⊘ 归档模板' : '↺ 恢复启用'));
          archT.addEventListener('click', async () => {
            state.mobileActionsSheetOpen = false;
            const next = state.activeTemplateStatus === 'active' ? 'archived' : 'active';
            const res = await orca.plugin.request('template.setStatus', {
              templateId: tplDraft.templateId,
              version: tplDraft.baseVersion,
              status: next,
            });
            if (res.ok) {
              state.activeTemplateStatus = next;
              await loadSnapshot({ silent: true });
            }
            setBanner(res.ok ? 'ok' : 'err', res.message || '操作失败');
          });
          sheet.appendChild(archT);
        }
      }

      sheet.appendChild(el('div', 'sheet-divider'));
      const closeS = el('button', 'btn-subtle', '关闭');
      closeS.addEventListener('click', () => {
        state.mobileActionsSheetOpen = false;
        render();
      });
      sheet.appendChild(closeS);
      bd.appendChild(sheet);
      root.appendChild(bd);
    }

    // Codex-Style Slide-Over Side Drawer
    if (state.mobileDrawerOpen) {
      renderMobileSideDrawer(root, snap);
    }
  }
}

function render(): void {
  const root = document.getElementById('app');
  if (!root) return;
  root.classList.toggle('is-expanded-reader', Boolean(state.viewMode === 'canvas' && state.expandedReaderOpen));
  root.classList.toggle(
    'lock-scroll',
    Boolean(
      state.isMobile &&
        (state.mobileDrawerOpen ||
          state.mobileActionsSheetOpen ||
          state.mobileDiffSheetOpen ||
          state.mobileTplDiffSheetOpen)
    )
  );
  const savedScroll = root.querySelector('.canvas-scroll, .scroll-body')?.scrollTop || 0;
  root.replaceChildren();
  if (state.viewMode === 'canvas') {
    renderCanvasView(root);
  } else {
    renderHomeView(root);
  }
  const nextScroll = root.querySelector('.canvas-scroll, .scroll-body');
  if (nextScroll && savedScroll > 0 && !(state.isMobile && state.viewMode === 'canvas' && state.mobileDrawerOpen)) {
    nextScroll.scrollTop = savedScroll;
  }
  if (state.selText && (state.isMobile || state.selAnchorRect) && !state.editingBlockId && !state.mobileDrawerOpen) {
    showFloatingPopover();
  }
  if (state.lightboxImg) {
    const lb = el('div', 'ofm-lightbox');
    const img = document.createElement('img');
    img.src = state.lightboxImg.dataUrl;
    img.alt = state.lightboxImg.alt;
    lb.appendChild(img);
    if (state.lightboxImg.alt) lb.appendChild(el('div', 'ofm-lightbox-cap', state.lightboxImg.alt));
    lb.addEventListener('click', () => {
      state.lightboxImg = null;
      render();
    });
    root.appendChild(lb);
  }
}

async function init(): Promise<void> {
  orca.on('theme', () => render());
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (state.lightboxImg) {
      state.lightboxImg = null;
      render();
    } else if (state.expandedReaderOpen) {
      state.expandedReaderOpen = false;
      render();
    } else if (popoverEl) {
      clearSelection();
    }
  });
  document.addEventListener('mousedown', (ev) => {
    if (popoverEl && !popoverEl.contains(ev.target as Node)) {
      const target = ev.target as HTMLElement;
      if (!target.closest('.blk-actions')) {
        removePopover();
      }
    }
  });
  document.addEventListener('selectionchange', () => {
    if (!state.isMobile || state.editingBlockId || state.mobileDrawerOpen || state.viewMode !== 'canvas') return;
    if (touchSelTimer) clearTimeout(touchSelTimer);
    touchSelTimer = setTimeout(() => {
      const scrollEl = document.querySelector('.canvas-scroll');
      const sel = window.getSelection();
      if (!scrollEl || !sel || sel.isCollapsed) return;
      const txt = sel.toString().trim();
      if (!txt) return;
      if (sel.anchorNode && !scrollEl.contains(sel.anchorNode)) return;
      state.selText = txt;
      state.selAnchorRect = { top: 0, left: 0, bottom: 0 };
      state.tappedBlockId = null;
      showFloatingPopover();
    }, 250);
  });
  window.visualViewport?.addEventListener('resize', updateKbInset);
  window.visualViewport?.addEventListener('scroll', updateKbInset);
  window.addEventListener('focus', () => notifyMobileCanvasFocused());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') notifyMobileCanvasFocused();
  });
  updateKbInset();

  try {
    const savedAuto = await orca.storage.get('autoFollowLatest');
    state.autoFollowLatest = savedAuto === true;
    const savedMode = await orca.storage.get('layoutMode');
    state.layoutPref = normalizeLayoutPreference(savedMode);
  } catch {
    // ignore storage read failure
  }
  syncMobileMode(false);
  try {
    window.matchMedia?.('(pointer: coarse)')?.addEventListener?.('change', () => syncMobileMode(true));
    window.matchMedia?.('(hover: none)')?.addEventListener?.('change', () => syncMobileMode(true));
  } catch {
    // ignore older engines
  }
  orca.plugin.on('library.changed', () => {
    void loadSnapshot({ silent: true, detectNew: true });
  });
  await loadSnapshot();
}

void init();
