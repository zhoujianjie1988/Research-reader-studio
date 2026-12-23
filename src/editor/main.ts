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
} from '../workbench/canvas.ts';
import type { EditorResolveContextOutput, PendingPatchProposal } from '../protocol';

type EditorMode = 'review' | 'source';

type RefinePreset = {
  label: string;
  instruction?: string;
  kind: 'refine' | 'note';
};

const ARTICLE_PRESETS: RefinePreset[] = [
  { label: '精炼表达', instruction: '保持核心证据与数值不变，精炼这段表达，去除冗余套话。', kind: 'refine' },
  { label: '核查/补反例', instruction: '核查这段中的数据口径、推导前提，补充可能的反例、局限或边界条件。', kind: 'refine' },
  { label: '展开推导', instruction: '把这段背后的关键逻辑、假设条件或推导步骤展开说明得更清楚。', kind: 'refine' },
  { label: '改写为表格', instruction: '将这段对比或枚举信息改写为清晰易扫视的 Markdown 表格（数值列右对齐）。', kind: 'refine' },
  { label: '记入个人批注', kind: 'note' },
];

const TEMPLATE_PRESETS: RefinePreset[] = [
  { label: '更聚焦初读', instruction: '让初读聚焦与核心问题更锋利、可验证，减少泛泛而谈。', kind: 'refine' },
  { label: '补扩展检索', instruction: '补充 1–2 条更具穿透力的扩展检索方向（如反例、消融、跨界案例）。', kind: 'refine' },
  { label: '精简约束', instruction: '删掉重复约束，保留最关键的硬要求，提高可执行性。', kind: 'refine' },
  { label: '强化反例核查', instruction: '强化证据分级与反例核查要求，避免顺着作者叙事下结论。', kind: 'refine' },
];

let currentMode: EditorMode = 'review';
let selectedText = '';
let selectionRect: DOMRect | null = null;
let statusTimer: ReturnType<typeof setTimeout> | null = null;
let sessionRef: Awaited<ReturnType<typeof startEditorSession>> | null = null;
let liveCtx: EditorResolveContextOutput | null = null;
let editingBlockId: string | null = null;
let stripMode: 'none' | 'reanalyze' | 'vault-ask' = 'none';
let lintSummaryText = '';
let refreshCtxTimer: ReturnType<typeof setTimeout> | null = null;
let focusPingTimer: ReturnType<typeof setTimeout> | null = null;
let moreMenuOpen = false;
let verDiffOpen = false;
let verDiffFrom = '';
let verDiffTo = '';
let verDiffText = '';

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

function setBanner(
  kind: 'info' | 'success' | 'warning' | 'error',
  text: string,
  ttl = 5000,
  opts?: { dismissible?: boolean }
): void {
  const bar = document.getElementById('rr-banner');
  if (!bar) return;
  bar.className = `rr-banner rr-banner-${kind}`;
  bar.replaceChildren();
  bar.appendChild(el('span', 'rr-banner-text', text));
  if (opts?.dismissible !== false) {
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
    bar.appendChild(closeBtn);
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
  sessionRef.change(nextRaw);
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
      btnIngest.addEventListener('click', async () => {
        const targetDir = sel.value || defDir;
        let succeeded = false;
        sel.disabled = true;
        btnIngest.disabled = true;
        btnIngest.textContent = '入库中…';
        try {
          const res = await orca.plugin.request('article.ingest', { draftId: meta.id, targetDir });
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
                    ? { ...liveCtx.article, ingested: true, isDraft: false, storageDir: finalDir }
                    : liveCtx.article,
              };
            }
            updateToolbar({ ...meta, ingested: true }, { ingested: true, storageDir: finalDir });
            setBanner('success', `✓ 已入库至「${finalDir}」（原草稿已清理）`, 12000, { dismissible: true });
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
          } else {
            const tone = res?.code === 'DUPLICATE_SOURCE' ? 'warning' : 'error';
            setBanner(tone, res?.message || '入库失败', 10000, { dismissible: true });
          }
        } catch (err) {
          setBanner(
            'error',
            `入库失败：${err instanceof Error ? err.message : String(err)}`,
            10000,
            { dismissible: true }
          );
        } finally {
          if (!succeeded) {
            sel.disabled = false;
            btnIngest.disabled = false;
            btnIngest.textContent = '📥 入库';
          }
        }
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
    if (editingBlockId === blk.id && !sessionRef?.readOnly) {
      const editorBox = el('div', 'rr-block-editor');
      const ta = document.createElement('textarea');
      ta.value = blk.raw;
      const toolbar = createBlockFormatToolbar(ta);
      editorBox.appendChild(toolbar);
      editorBox.appendChild(ta);

      const foot = el('div', 'rr-block-editor-foot');
      foot.appendChild(el('span', 'rr-badge rr-badge-muted', 'Cmd/Ctrl+Enter 保存 · Esc 取消'));
      const btns = el('div', 'rr-right-actions');
      const cancelBtn = el('button', 'rr-ghost', '取消');
      cancelBtn.addEventListener('click', () => {
        editingBlockId = null;
        renderActiveView(sessionRef?.value || raw);
      });
      const saveBtn = el('button', 'rr-primary', '保存此块');
      const commit = () => {
        if (!sessionRef) return;
        const latest = sessionRef.value;
        const latestBody = splitDocFrontmatter(latest).body;
        const nextBody = replaceBlockLines(latestBody, blk.startLine, blk.endLine, ta.value);
        const nextRaw = rebuildWithBody(latest, nextBody);
        editingBlockId = null;
        sessionRef.change(nextRaw);
        renderActiveView(nextRaw);
        setBanner('success', kind === 'vault-note' ? '已保存修改（原 Frontmatter 未改动）' : '已保存段落修改');
      };
      saveBtn.addEventListener('click', commit);
      ta.addEventListener('keydown', (ev) => {
        if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
          ev.preventDefault();
          commit();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          editingBlockId = null;
          renderActiveView(sessionRef?.value || raw);
        }
      });
      btns.appendChild(cancelBtn);
      btns.appendChild(saveBtn);
      foot.appendChild(btns);
      editorBox.appendChild(foot);
      wrap.appendChild(editorBox);
      container.appendChild(wrap);
      requestAnimationFrame(() => ta.focus());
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
      editBtn.title = '双击或点击就地编辑此段落';
      editBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        editingBlockId = blk.id;
        renderActiveView(sessionRef?.value || raw);
      });
      tools.appendChild(editBtn);

      const aiBtn = el('button', 'rr-block-btn', '✦');
      aiBtn.type = 'button';
      aiBtn.title = '选中此段落发给「研读助手」局部微调';
      aiBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectedText = blk.raw.trim();
        selectionRect = aiBtn.getBoundingClientRect();
        updatePopover(meta);
      });
      tools.appendChild(aiBtn);

      wrap.addEventListener('dblclick', () => {
        const sel = window.getSelection();
        if (sel && sel.toString().trim().length > 2) return;
        editingBlockId = blk.id;
        renderActiveView(sessionRef?.value || raw);
      });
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
  const presets = kind === 'template' ? TEMPLATE_PRESETS : ARTICLE_PRESETS;
  for (const preset of presets) {
    if (preset.kind === 'note' && kind === 'template') continue;
    const btn = el('button', preset.kind === 'note' ? 'rr-chip rr-chip-note' : 'rr-chip', preset.label);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      if (preset.kind === 'note') {
        void saveQuickNote();
      } else if (preset.instruction) {
        void sendRefineInstruction(preset.instruction);
      }
    });
    quickBar.appendChild(btn);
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
  populateQuickActions(meta);
  const preview = selectedText.length > 140 ? `${selectedText.slice(0, 140)}…` : selectedText;
  lenEl.textContent =
    selectedText.length > 1200 ? `已选 ${selectedText.length} 字（建议 ≤1200 字）` : `已选 ${selectedText.length} 字`;
  quoteEl.textContent = preview;
  pop.hidden = false;

  if (selectionRect && !window.matchMedia('(hover: none), (pointer: coarse)').matches) {
    const popW = Math.min(440, window.innerWidth - 24);
    const left = Math.max(12, Math.min(selectionRect.left, window.innerWidth - popW - 12));
    const preferTop = selectionRect.bottom + 10;
    const top =
      preferTop + 210 > window.innerHeight ? Math.max(12, selectionRect.top - 190) : preferTop;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }
}

function captureSelection(): void {
  if (!sessionRef) return;
  const meta = parseDocMeta(sessionRef.value);
  if (currentMode === 'source') {
    const area = document.getElementById('rr-source-editor') as HTMLTextAreaElement | null;
    if (area && area.selectionEnd > area.selectionStart) {
      const picked = area.value.slice(area.selectionStart, area.selectionEnd).trim();
      if (picked) {
        selectedText = picked;
        selectionRect = area.getBoundingClientRect();
        updatePopover(meta);
      }
    }
    return;
  }
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return;
  const reviewRoot = document.getElementById('rr-review-content');
  if (!reviewRoot || (sel.anchorNode && !reviewRoot.contains(sel.anchorNode))) return;
  const picked = sel.toString().trim();
  if (!picked) return;
  selectedText = picked;
  try {
    selectionRect = sel.getRangeAt(0).getBoundingClientRect();
  } catch {
    selectionRect = null;
  }
  updatePopover(meta);
}

async function sendRefineInstruction(instruction: string): Promise<void> {
  if (!sessionRef) return;
  const quote = selectedText.trim();
  const cleanInstr = instruction.trim();
  if (!quote) {
    setBanner('warning', '请先划选需要微调的段落。');
    return;
  }
  if (!cleanInstr) {
    setBanner('warning', '请输入微调指令，或点击快捷动作。');
    return;
  }
  const raw = sessionRef.value;
  const meta = parseDocMeta(raw);
  const kind = getEffectiveKind(meta);
  const sectionHeading = findNearestHeading(raw, quote);
  const surroundingContext = extractSurroundingContext(raw, quote);

  setBanner('info', '正在发送给「研读助手」Bot…');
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
        instruction: cleanInstr,
        surroundingContext,
        sectionHeading,
      });
      ok = res.ok;
      msg = res.message;
    } else if (kind === 'vault-note' && liveCtx?.vaultNote?.relPath) {
      const res = await orca.plugin.request('vault.sendToBot', {
        relPath: liveCtx.vaultNote.relPath,
        selectedText: quote,
        instruction: cleanInstr,
      });
      ok = res.ok;
      msg = res.message;
    } else {
      const res = await orca.plugin.request('article.refineSelection', {
        id: meta.id || undefined,
        title: meta.title,
        selectedText: quote,
        instruction: cleanInstr,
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
      setBanner('success', msg || '已发送至研读助手，提案生成后会在此处原地显示红绿 Diff。');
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
  sessionRef.change(updated);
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
    window.getSelection()?.removeAllRanges();
    const pop = document.getElementById('rr-popover');
    if (pop) pop.hidden = true;
  });

  const refineInput = document.getElementById('rr-refine-input') as HTMLInputElement | null;
  document.getElementById('rr-send-refine')?.addEventListener('click', () => {
    void sendRefineInstruction(refineInput?.value || '');
  });
  refineInput?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void sendRefineInstruction(refineInput.value);
    }
  });

  document.getElementById('rr-review-content')?.addEventListener('mouseup', () => {
    setTimeout(captureSelection, 20);
  });
  const sourceArea = document.getElementById('rr-source-editor') as HTMLTextAreaElement | null;
  sourceArea?.addEventListener('mouseup', () => setTimeout(captureSelection, 20));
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
      editingBlockId = null;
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
