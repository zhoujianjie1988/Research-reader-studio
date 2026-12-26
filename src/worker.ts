import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Disposable, OrcaWorkerApi } from 'orca/worker';
import {
  adoptVaultFile,
  applyLocalPatch,
  applyTemplateProposal,
  archiveArticle,
  assertWithinRoot,
  buildDefaultConfig,
  clearPendingProposal,
  createTemplate,
  createTemplateVersion,
  createVaultDir,
  deleteSource,
  deleteUserSecret,
  diffTemplateVersions,
  discoverObsidianVaults,
  enqueueInboxItem,
  ensureBridgeFile,
  getArticleById,
  getBridgeDir,
  getLibraryStats,
  getObsidianGuardPolicyPath,
  getPendingProposal,
  getSyncPasswordStatus,
  getTemplate,
  getUserConfigPath,
  getUserSourcesPath,
  ingestArticle,
  isBridgeFile,
  lintMarkdown,
  listInbox,
  listPendingProposals,
  listSourcesWithStatus,
  listTemplates,
  listVaultDirs,
  listVaultFiles,
  loadConfig,
  lookupBridgeEntry,
  normalizeRelDir,
  normalizeSyncConfigShape,
  normalizeWorkspaceHost,
  parseYamlFlat,
  proposeTemplatePatch,
  readVaultBinaryAsset,
  readVaultFile,
  rejectTemplateProposal,
  removeInboxItem,
  renderMermaidDiagram,
  resolveDefaultConfigPath,
  runFileSync,
  saveActiveEditorContext,
  saveSyncPassword,
  saveUserDirectEdit,
  saveVaultFileDirect,
  scanLibrary,
  setArticleStatus,
  setConfirmTemplateBeforeRun,
  setDefaultDir,
  setDefaultTemplate,
  setRequireConfirmOnWrite,
  setTemplateStatus,
  setUserSecret,
  splitFrontmatter,
  syncBridgeToSource,
  syncObsidianGuardPolicy,
  syncSourceToBridge,
  testSourceConnectivity,
  testSyncConnection,
  toFileUrl,
  toggleScanDir,
  toggleWritableDir,
  updateBridgeMappingSource,
  updateResearchSettings,
  updateStorageConfig,
  updateTemplate,
  upsertSource,
  type ResearchConfig,
} from './core/index.mjs';
import type {
  ArticleRecord,
  ArticleSectionItem,
  AutomationSummary,
  EditorOpenTargetInput,
  EditorOpenTargetOutput,
  EditorResolveContextOutput,
  IngestOutput,
  LibraryChangedEvent,
  LibrarySnapshot,
  SnapshotConfig,
  TemplateListItem,
} from './protocol';

const PLUGIN_KEY = 'local.research-reader-studio';

const STATUS_BAR_ID = 'reading-summary';
const MAX_PREVIEW_CHARS = 12000;
const WATCH_DEBOUNCE_MS = 500;

interface RecentOpenedTarget {
  kind: 'article' | 'vault-note' | 'template';
  id?: string;
  relPath?: string;
  templateId?: string;
  templateVersion?: string;
  sourcePath: string;
  openPath: string;
  contentHash: string;
  initialMode: 'render' | 'review' | 'source';
  openedAt: number;
}

let activeOrca: OrcaWorkerApi | null = null;
let disposables: Disposable[] = [];
let dirWatchers: fs.FSWatcher[] = [];
let watchedDirsKey = '';
let watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let cachedBridgeRoot = '';
const trackedBridgeRoots = new Set<string>();
let recentOpenedTargets: RecentOpenedTarget[] = [];

function recordBridgeRoot(root: string): string {
  if (!root) return '';
  const absRoot = path.resolve(root);
  cachedBridgeRoot = absRoot;
  trackedBridgeRoots.add(absRoot);
  return absRoot;
}

function getTrackedBridgeRoots(config: ResearchConfig): string[] {
  const roots = new Set<string>();
  for (const r of trackedBridgeRoots) {
    if (r && fs.existsSync(r)) roots.add(r);
  }
  const fb = resolveBridgeRootFallback(config);
  if (fb && fs.existsSync(fb)) roots.add(path.resolve(fb));
  return Array.from(roots);
}

function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function recordOpenedTarget(target: RecentOpenedTarget): void {
  recentOpenedTargets = [
    target,
    ...recentOpenedTargets.filter((t) => t.sourcePath !== target.sourcePath),
  ].slice(0, 40);
}

function saveActiveContextSafe(
  orca: OrcaWorkerApi,
  payload: {
    kind: 'article' | 'vault-note' | 'template';
    id?: string;
    relPath?: string;
    templateId?: string;
    templateVersion?: string;
    title?: string;
    filePath?: string;
  }
): void {
  if (process.env.NODE_TEST_CONTEXT && !process.env.RESEARCH_READER_ACTIVE_CONTEXT) return;
  try {
    saveActiveEditorContext(payload);
  } catch (err) {
    orca.log(`saveActiveEditorContext skipped: ${errorMessage(err)}`);
  }
}

function resolveBridgeRootFallback(config: ResearchConfig): string {
  if (cachedBridgeRoot && fs.existsSync(cachedBridgeRoot)) return cachedBridgeRoot;
  if (config.draftsDir) {
    const parent = path.dirname(path.resolve(config.draftsDir));
    if (
      path.basename(config.draftsDir) === '.research-drafts' &&
      fs.existsSync(parent) &&
      fs.statSync(parent).isDirectory()
    ) {
      return parent;
    }
  }
  return '';
}

async function pickBridgeWorkspaceRoot(
  orca: OrcaWorkerApi,
  config: ResearchConfig
): Promise<string> {
  try {
    const res = await orca.host.call('workspace.list');
    const workspaces = Array.isArray(res?.workspaces) ? res.workspaces : [];
    const localOnly = workspaces.filter((ws) => ws.hostId === 'local' || ws.hostId === null);
    const pool = localOnly.length > 0 ? localOnly : workspaces;

    // 1. Highest priority: stay in the currently focused workspace (e.g. Bot folder workspace or active worktree)
    let focusedId = '';
    try {
      const ctx = await orca.host.call('workspace.readContext');
      if (ctx?.workspaceId) focusedId = ctx.workspaceId;
    } catch (err) {
      orca.log(`workspace.readContext skipped: ${errorMessage(err)}`);
    }
    if (focusedId) {
      const focused =
        pool.find((ws) => ws.id === focusedId && ws.path) ||
        workspaces.find((ws) => ws.id === focusedId && ws.path);
      if (focused?.path) {
        return recordBridgeRoot(focused.path);
      }
    }

    // 2. Prefer local workspace containing draftsDir (typically the Research project)
    if (config.draftsDir) {
      const draftsHolder = pool.find((ws) => ws.path && isPathInsideDir(config.draftsDir, ws.path));
      if (draftsHolder?.path) {
        return recordBridgeRoot(draftsHolder.path);
      }
    }
    // 3. Else prefer a git worktree workspace (avoid spawning inside an obsidian subdir)
    const vaultRoot = config.vaultRoot || '';
    const nonVaultWorktree = pool.find(
      (ws) => ws.kind === 'worktree' && ws.path && (!vaultRoot || !isPathInsideDir(ws.path, vaultRoot))
    );
    if (nonVaultWorktree?.path) {
      return recordBridgeRoot(nonVaultWorktree.path);
    }
    const anyWorktree = pool.find((ws) => ws.kind === 'worktree' && ws.path);
    if (anyWorktree?.path) {
      return recordBridgeRoot(anyWorktree.path);
    }
    // 4. Else fall back to the first local folder workspace with a valid path
    const firstFolder = pool.find((ws) => ws.path);
    if (firstFolder?.path) {
      return recordBridgeRoot(firstFolder.path);
    }
  } catch (err) {
    orca.log(`pickBridgeWorkspaceRoot fallback: ${errorMessage(err)}`);
  }
  const fb = resolveBridgeRootFallback(config);
  if (fb) return recordBridgeRoot(fb);
  return fb;
}

function syncBridgeSourceSafe(config: ResearchConfig, sourcePath: string): void {
  if (!sourcePath) return;
  for (const bridgeRoot of getTrackedBridgeRoots(config)) {
    try {
      syncSourceToBridge({ bridgeRoot, sourcePath });
    } catch {
      // ignore bridge sync errors
    }
  }
}

async function openTargetInCenterEditor(
  orca: OrcaWorkerApi,
  config: ResearchConfig,
  input: EditorOpenTargetInput
): Promise<EditorOpenTargetOutput> {
  const initialMode =
    input.initialMode === 'render' || input.initialMode === 'source' ? input.initialMode : 'review';

  let sourcePath = '';
  let title = '';
  let templateSource = '';
  let articleId = '';
  let relPath = '';
  let templateId = '';
  let templateVersion = '';

  if (input.kind === 'article') {
    const id = String(input.id || '').trim();
    const article = getArticleById(config, id, { includeBody: false, includeArchived: true });
    if (!article || !fs.existsSync(article.filePath)) {
      return { ok: false, mode: 'none', message: `未找到文章：${id}` };
    }
    sourcePath = article.filePath;
    title = article.title;
    articleId = article.id;
    relPath = article.relPath || '';
  } else if (input.kind === 'vault-note') {
    const rawRel = String(input.relPath || '').trim();
    try {
      const vf = readVaultFile(config, rawRel, { maxChars: 1000 });
      sourcePath = vf.filePath;
      title = vf.title || path.basename(vf.filePath).replace(/\.md$/i, '');
      relPath = vf.relPath;
    } catch (err) {
      return { ok: false, mode: 'none', message: errorMessage(err) };
    }
  } else if (input.kind === 'template') {
    const tid = String(input.templateId || '').trim();
    const tpl = getTemplate(config, tid, input.version);
    if (!tpl || !fs.existsSync(tpl.filePath)) {
      return {
        ok: false,
        mode: 'none',
        message: `未找到提示词模板：${tid}${input.version ? `@${input.version}` : ''}`,
      };
    }
    sourcePath = tpl.filePath;
    title = tpl.name || tpl.templateId;
    templateId = tpl.templateId;
    templateVersion = tpl.version;
    templateSource = tpl.source || 'user';
  } else {
    return { ok: false, mode: 'none', message: `不支持的打开类型：${String(input.kind)}` };
  }

  let rawText = '';
  try {
    rawText = fs.readFileSync(sourcePath, 'utf8');
  } catch {
    rawText = '';
  }
  const contentHash = sha256Text(rawText);

  const bridgeRoot = await pickBridgeWorkspaceRoot(orca, config);
  const insideBridgeRoot = bridgeRoot ? isPathInsideDir(sourcePath, bridgeRoot) : false;
  const forceBridge = input.kind === 'template' && templateSource === 'bundled';
  const shouldBridge = Boolean(bridgeRoot) && (forceBridge || !insideBridgeRoot);

  let openPath = sourcePath;
  let bridged = false;

  if (shouldBridge) {
    try {
      const created = ensureBridgeFile({
        bridgeRoot,
        sourcePath,
        kind: input.kind,
        meta: {
          articleId,
          relPath,
          templateId,
          templateVersion,
          templateSource,
          title,
        },
      });
      openPath = created.bridgePath;
      bridged = true;
      recordBridgeRoot(bridgeRoot);
      refreshDirWatchers(orca, config);
    } catch (err) {
      orca.log(`ensureBridgeFile failed, falling back to sourcePath: ${errorMessage(err)}`);
    }
  }

  recordOpenedTarget({
    kind: input.kind,
    id: articleId || undefined,
    relPath: relPath || undefined,
    templateId: templateId || undefined,
    templateVersion: templateVersion || undefined,
    sourcePath,
    openPath,
    contentHash,
    initialMode,
    openedAt: Date.now(),
  });
  saveActiveContextSafe(orca, {
    kind: input.kind,
    id: articleId || undefined,
    relPath: relPath || undefined,
    templateId: templateId || undefined,
    templateVersion: templateVersion || undefined,
    title,
    filePath: sourcePath,
  });

  const fileUrl = toFileUrl(sourcePath);

  if (await shouldSkipSystemOpen(orca)) {
    return {
      ok: true,
      mode: 'skipped',
      path: openPath,
      sourcePath,
      fileUrl,
      bridged,
      message: `test-mode: skipped open (${path.basename(openPath)})`,
    };
  }

  const cliRes = await execOrcaCli([
    'plugin',
    'open',
    PLUGIN_KEY,
    '--editor',
    openPath,
    '--json',
  ]);
  if (cliRes.ok) {
    return {
      ok: true,
      mode: 'custom-editor',
      path: openPath,
      sourcePath,
      fileUrl,
      bridged,
      message: bridged
        ? `已在中间「研读审阅」打开《${title}》（双向同步原文件，不切走当前对话）`
        : `已在中间「研读审阅」打开《${title}》`,
    };
  }

  orca.log(`plugin open --editor failed, falling back: ${cliRes.error || cliRes.stderr}`);

  try {
    const workspace = await pickLocalWorkspace(orca, path.dirname(openPath));
    if (workspace && isPathInsideDir(openPath, workspace.path)) {
      const rel = path
        .relative(resolveComparablePath(workspace.path), resolveComparablePath(openPath))
        .split(path.sep)
        .join('/');
      await orca.host.call('editor.open', {
        workspaceId: workspace.id,
        path: rel,
      });
      return {
        ok: true,
        mode: 'editor',
        path: openPath,
        sourcePath,
        fileUrl,
        bridged,
        message: `已在 Orca 编辑器打开《${title}》`,
      };
    }
  } catch (err) {
    orca.log(`editor.open fallback skipped: ${errorMessage(err)}`);
  }

  const targetUri =
    input.kind === 'template' ? sourcePath : `obsidian://open?path=${encodeURIComponent(sourcePath)}`;
  const openRes = await execOpenTarget(targetUri);
  return {
    ok: openRes.launched,
    mode: openRes.launched ? 'system' : 'none',
    path: sourcePath,
    sourcePath,
    fileUrl,
    bridged: false,
    message: openRes.launched
      ? input.kind === 'template'
        ? `已转由系统编辑器打开《${title}》`
        : `已转由 Obsidian 打开《${title}》`
      : openRes.message,
  };
}

function parseScanDirsSetting(raw: unknown): string[] | undefined {
  if (Array.isArray(raw)) {
    const cleaned = raw
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const cleaned = parsed
          .map((item) => (typeof item === 'string' ? item.trim() : ''))
          .filter(Boolean);
        return cleaned.length > 0 ? cleaned : undefined;
      }
    } catch {
      // Fallback to comma split
    }
  }
  const parts = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

const ALLOWED_AGENTS = new Set(['auto', 'codex', 'claude', 'dsh', 'antigravity']);

async function resolveRuntimeConfig(orca: OrcaWorkerApi): Promise<{
  config: ResearchConfig;
  defaultAgent: string;
  configPath: string;
}> {
  let settings: Record<string, unknown> = {};
  try {
    settings = (await orca.settings.get()) || {};
  } catch (err) {
    orca.log(`settings.get failed: ${errorMessage(err)}`);
  }

  const overrides: Partial<ResearchConfig> = {};
  const vaultRoot = asNonEmptyString(settings.vaultRoot);
  if (vaultRoot) overrides.vaultRoot = vaultRoot;

  const configPath = resolveDefaultConfigPath();
  let diskDefaultDir = '';
  let diskScanDirs: string[] | null = null;
  try {
    if (configPath && fs.existsSync(configPath)) {
      const rawDisk = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (typeof rawDisk?.defaultDir === 'string' && rawDisk.defaultDir.trim()) {
        diskDefaultDir = rawDisk.defaultDir.trim();
      }
      if (Array.isArray(rawDisk?.scanDirs) && rawDisk.scanDirs.length > 0) {
        diskScanDirs = rawDisk.scanDirs;
      }
    }
  } catch {
    // ignore
  }

  const defaultDir = asNonEmptyString(settings.defaultDir);
  if (defaultDir && !(defaultDir === 'orca_文章解读' && diskDefaultDir && diskDefaultDir !== 'orca_文章解读')) {
    overrides.defaultDir = defaultDir;
  }

  const scanDirs = parseScanDirsSetting(settings.scanDirs);
  if (
    scanDirs &&
    !(
      scanDirs.length === 1 &&
      scanDirs[0] === 'orca_文章解读' &&
      diskScanDirs &&
      !diskScanDirs.includes('orca_文章解读')
    )
  ) {
    overrides.scanDirs = scanDirs;
  }

  const draftsDir = asNonEmptyString(settings.draftsDir);
  if (draftsDir) overrides.draftsDir = draftsDir;

  const templatesDir = asNonEmptyString(settings.templatesDir);
  if (templatesDir) overrides.templatesDir = templatesDir;

  const inboxPath = asNonEmptyString(settings.inboxPath);
  if (inboxPath) overrides.inboxPath = inboxPath;

  const attachmentMode = asNonEmptyString(settings.attachmentMode);
  if (attachmentMode === 'relative' || attachmentMode === 'vault-wiki') {
    overrides.attachmentMode = attachmentMode;
  }

  const defaultTemplate = asNonEmptyString(settings.defaultTemplate);
  if (defaultTemplate) {
    const atIdx = defaultTemplate.indexOf('@');
    if (atIdx > 0) {
      overrides.defaultTemplateId = defaultTemplate.slice(0, atIdx).trim();
      overrides.defaultTemplateVersion = defaultTemplate.slice(atIdx + 1).trim();
    } else {
      overrides.defaultTemplateId = defaultTemplate;
    }
  }
  const defaultTemplateVersion = asNonEmptyString(settings.defaultTemplateVersion);
  if (defaultTemplateVersion) {
    overrides.defaultTemplateVersion = defaultTemplateVersion;
  }

  const rawAgentSetting = asNonEmptyString(settings.defaultAgent);
  if (rawAgentSetting && ALLOWED_AGENTS.has(rawAgentSetting)) {
    overrides.defaultAgent = rawAgentSetting;
  }

  let config: ResearchConfig;
  try {
    config = loadConfig(configPath, overrides);
  } catch (err) {
    orca.log(`loadConfig fallback to defaults: ${errorMessage(err)}`);
    const fallback = buildDefaultConfig();
    const resolvedDefaultDir = defaultDir || fallback.defaultDir;
    const resolvedScanDirs = scanDirs
      ? Array.from(new Set([resolvedDefaultDir, ...scanDirs]))
      : [resolvedDefaultDir];
    config = {
      ...fallback,
      ...overrides,
      defaultDir: resolvedDefaultDir,
      scanDirs: resolvedScanDirs,
    };
  }

  // Guard against stale manifest/settings defaultTemplate (e.g. removed built-in 'paper-deep')
  const availableTemplates = listTemplates(config);
  if (
    availableTemplates.length > 0 &&
    !availableTemplates.some((t) => t.templateId === config.defaultTemplateId)
  ) {
    let fallbackTemplateId = '';
    let fallbackTemplateVersion = '';
    try {
      const diskConfig = loadConfig(configPath);
      if (
        diskConfig.defaultTemplateId &&
        availableTemplates.some((t) => t.templateId === diskConfig.defaultTemplateId)
      ) {
        fallbackTemplateId = diskConfig.defaultTemplateId;
        fallbackTemplateVersion = diskConfig.defaultTemplateVersion || '';
      }
    } catch {
      // ignore disk config read errors
    }
    if (!fallbackTemplateId) {
      const chosen =
        availableTemplates.find((t) => t.templateId === 'cross-insight' && t.status === 'active') ||
        availableTemplates.find((t) => t.status === 'active') ||
        availableTemplates[0];
      fallbackTemplateId = chosen.templateId;
      fallbackTemplateVersion = '';
    }
    config = {
      ...config,
      defaultTemplateId: fallbackTemplateId,
      defaultTemplate: fallbackTemplateId,
      defaultTemplateVersion: fallbackTemplateVersion,
    };
  }

  const chosenAgent =
    rawAgentSetting && ALLOWED_AGENTS.has(rawAgentSetting)
      ? rawAgentSetting
      : typeof config.defaultAgent === 'string' && ALLOWED_AGENTS.has(config.defaultAgent)
        ? config.defaultAgent
        : 'auto';
  return { config, defaultAgent: chosenAgent, configPath };
}

async function resolveEffectiveAgent(orca: OrcaWorkerApi, preferred: string): Promise<string> {
  if (preferred && preferred !== 'auto' && ALLOWED_AGENTS.has(preferred)) {
    return preferred;
  }
  try {
    const res = await orca.host.call('agents.list', {});
    const live = Array.isArray(res?.agents) ? res.agents : [];
    for (const candidate of ['codex', 'claude', 'dsh', 'antigravity']) {
      if (live.some((a) => a && a.agent === candidate)) {
        return candidate;
      }
    }
  } catch {
    // ignore agents.list unavailable in mock/headless
  }
  return 'codex';
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

function errorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return 'action_failed';
}

function toSnapshotConfig(config: ResearchConfig, defaultAgent: string): SnapshotConfig {
  const writableDirs = Array.isArray(config.writableDirs)
    ? [...config.writableDirs]
    : [config.defaultDir];
  const workspaceHost = normalizeWorkspaceHost(config.workspaceHost);
  const syncConfig = normalizeSyncConfigShape(config.syncConfig);
  const syncSecret = getSyncPasswordStatus(syncConfig);
  return {
    vaultRoot: config.vaultRoot,
    workspaceHost,
    syncConfig,
    syncPasswordConfigured: syncSecret.configured,
    syncPasswordMasked: syncSecret.masked,
    defaultDir: config.defaultDir,
    scanDirs: [...config.scanDirs],
    writableDirs,
    requireConfirmOnWrite: config.requireConfirmOnWrite !== false,
    guardPolicyPath: getObsidianGuardPolicyPath(),
    draftsDir: config.draftsDir,
    templatesDir: config.templatesDir,
    inboxPath: config.inboxPath,
    attachmentMode: config.attachmentMode,
    defaultTemplate: config.defaultTemplateId || 'cross-insight',
    defaultTemplateVersion: config.defaultTemplateVersion || '',
    confirmTemplateBeforeRun: config.confirmTemplateBeforeRun !== false,
    defaultAgent,
  };
}

function maybeSyncSharedConfig(
  orca: OrcaWorkerApi,
  runtimeConfig: ResearchConfig,
  nextConfig: ResearchConfig
): void {
  if (process.env.NODE_TEST_CONTEXT || process.env.RESEARCH_READER_CONFIG) return;
  try {
    const targetPath = getUserConfigPath();
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    let diskConfig: ResearchConfig = runtimeConfig;
    if (fs.existsSync(targetPath)) {
      diskConfig = loadConfig(targetPath);
      if (resolveComparablePath(diskConfig.vaultRoot) !== resolveComparablePath(runtimeConfig.vaultRoot)) {
        return;
      }
    }
    const merged: ResearchConfig = {
      ...diskConfig,
      vaultRoot: nextConfig.vaultRoot,
      workspaceHost: normalizeWorkspaceHost(nextConfig.workspaceHost, diskConfig.workspaceHost),
      syncConfig: normalizeSyncConfigShape(nextConfig.syncConfig, diskConfig.syncConfig),
      defaultDir: nextConfig.defaultDir,
      scanDirs: [...nextConfig.scanDirs],
      writableDirs: Array.isArray(nextConfig.writableDirs)
        ? [...nextConfig.writableDirs]
        : Array.isArray(diskConfig.writableDirs)
          ? [...diskConfig.writableDirs]
          : [nextConfig.defaultDir],
      requireConfirmOnWrite:
        typeof nextConfig.requireConfirmOnWrite === 'boolean'
          ? nextConfig.requireConfirmOnWrite
          : diskConfig.requireConfirmOnWrite !== false,
      draftsDir: nextConfig.draftsDir,
      templatesDir: nextConfig.templatesDir,
      inboxPath: nextConfig.inboxPath,
      attachmentMode: nextConfig.attachmentMode,
      defaultTemplateId: nextConfig.defaultTemplateId,
      defaultTemplate: nextConfig.defaultTemplateId,
      defaultTemplateVersion: nextConfig.defaultTemplateVersion || '',
      confirmTemplateBeforeRun: nextConfig.confirmTemplateBeforeRun !== false,
      defaultAgent: nextConfig.defaultAgent || diskConfig.defaultAgent || 'auto',
    };
    const tmpPath = path.join(
      path.dirname(targetPath),
      `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`
    );
    fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, targetPath);
    syncObsidianGuardPolicy(merged);
  } catch (err) {
    orca.log(`shared config sync skipped: ${errorMessage(err)}`);
  }
}

let syncIntervalHandle: ReturnType<typeof setInterval> | null = null;
let syncRunning = false;

function stopSyncTimer(): void {
  if (syncIntervalHandle) {
    clearInterval(syncIntervalHandle);
    syncIntervalHandle = null;
  }
}

function refreshSyncTimer(orca: OrcaWorkerApi, config: ResearchConfig): void {
  stopSyncTimer();
  if (process.env.NODE_TEST_CONTEXT) return;
  const sc = normalizeSyncConfigShape(config.syncConfig);
  if (!sc.enabled || !sc.remoteHost || !sc.remotePath || sc.intervalMinutes <= 0) return;
  const intervalMs = Math.max(60_000, sc.intervalMinutes * 60_000);
  syncIntervalHandle = setInterval(async () => {
    if (syncRunning) return;
    syncRunning = true;
    try {
      const { config: latestCfg, configPath } = await resolveRuntimeConfig(orca);
      const latestSc = normalizeSyncConfigShape(latestCfg.syncConfig);
      if (!latestSc.enabled || !latestSc.remoteHost || !latestSc.remotePath) return;
      const res = await runFileSync(latestCfg, latestSc, {
        configPath: configPath || getUserConfigPath(),
      });
      orca.log(`scheduled file sync: ${res.message}`);
      if (res.changedCount > 0) {
        const refreshed = (await resolveRuntimeConfig(orca)).config;
        await broadcastLibraryChange(orca, getLibraryStats(refreshed), refreshed);
      }
    } catch (err) {
      orca.log(`scheduled file sync failed: ${errorMessage(err)}`);
    } finally {
      syncRunning = false;
    }
  }, intervalMs);
}

function closeDirWatchers(): void {
  if (watchDebounceTimer) {
    clearTimeout(watchDebounceTimer);
    watchDebounceTimer = null;
  }
  for (const watcher of dirWatchers) {
    try {
      watcher.close();
    } catch {
      // ignore close errors
    }
  }
  dirWatchers = [];
  watchedDirsKey = '';
}

function refreshDirWatchers(orca: OrcaWorkerApi, config: ResearchConfig): void {
  if (process.env.NODE_TEST_CONTEXT) return;
  const recursiveTargets = Array.from(
    new Set([
      config.draftsDir,
      config.templatesDir,
      ...config.scanDirs.map((rel) => path.join(config.vaultRoot, rel)),
    ])
  ).filter((dirPath) => {
    try {
      return Boolean(dirPath) && fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory();
    } catch {
      return false;
    }
  });
  const bridgeTargets = getTrackedBridgeRoots(config)
    .map((root) => ({ root, bridgeDir: getBridgeDir(root) }))
    .filter(({ bridgeDir }) => {
      try {
        return Boolean(bridgeDir) && fs.existsSync(bridgeDir) && fs.statSync(bridgeDir).isDirectory();
      } catch {
        return false;
      }
    });
  const sourcesDir = path.dirname(getUserSourcesPath(config));
  const watchSourcesDir =
    Boolean(sourcesDir) && fs.existsSync(sourcesDir) && fs.statSync(sourcesDir).isDirectory();
  const nextKey = [
    ...recursiveTargets.sort(),
    ...bridgeTargets.map((t) => `bridge:${t.bridgeDir}`).sort(),
    watchSourcesDir ? `cfg:${sourcesDir}` : '',
  ].join('|');
  if (nextKey === watchedDirsKey) return;

  closeDirWatchers();
  watchedDirsKey = nextKey;

  const scheduleRefresh = (changedSourcePath?: string) => {
    if (changedSourcePath) {
      syncBridgeSourceSafe(config, changedSourcePath);
    }
    if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
    watchDebounceTimer = setTimeout(() => {
      watchDebounceTimer = null;
      if (!activeOrca) return;
      void resolveRuntimeConfig(activeOrca)
        .then(({ config: latest }) => broadcastLibraryChange(activeOrca!, getLibraryStats(latest), latest))
        .catch((err) => orca.log(`watch refresh failed: ${errorMessage(err)}`));
    }, WATCH_DEBOUNCE_MS);
  };

  for (const dirPath of recursiveTargets) {
    try {
      const watcher = fs.watch(dirPath, { recursive: true }, (_event, filename) => {
        if (
          typeof filename === 'string' &&
          !filename.endsWith('.md') &&
          filename !== '.pending-patches.json' &&
          !filename.includes('/')
        ) {
          return;
        }
        const changedPath =
          typeof filename === 'string' && filename.endsWith('.md')
            ? path.join(dirPath, filename)
            : undefined;
        scheduleRefresh(changedPath);
      });
      watcher.on('error', (err) => {
        orca.log(`fs.watch error on ${dirPath}: ${errorMessage(err)}`);
      });
      dirWatchers.push(watcher);
    } catch (err) {
      orca.log(`fs.watch skipped for ${dirPath}: ${errorMessage(err)}`);
    }
  }

  for (const { root: bridgeRoot, bridgeDir } of bridgeTargets) {
    try {
      const watcher = fs.watch(bridgeDir, { recursive: false }, (_event, filename) => {
        if (typeof filename !== 'string' || !filename.endsWith('.md')) return;
        const fullBridgePath = path.join(bridgeDir, filename);
        if (!isBridgeFile(bridgeRoot, fullBridgePath)) return;
        void resolveRuntimeConfig(orca)
          .then(({ config: latest }) => {
            const syncRes = syncBridgeToSource({
              bridgeRoot,
              bridgePath: fullBridgePath,
              config: latest,
            });
            if (syncRes.ok && syncRes.changed) {
              if (syncRes.copiedFromBundled) {
                orca.log(`bridge CoW copied template to user dir: ${syncRes.sourcePath}`);
              }
              scheduleRefresh();
            }
          })
          .catch((err) => orca.log(`bridge sync failed on ${filename}: ${errorMessage(err)}`));
      });
      watcher.on('error', (err) => {
        orca.log(`fs.watch error on ${bridgeDir}: ${errorMessage(err)}`);
      });
      dirWatchers.push(watcher);
    } catch (err) {
      orca.log(`fs.watch skipped for ${bridgeDir}: ${errorMessage(err)}`);
    }
  }

  if (watchSourcesDir) {
    try {
      const watcher = fs.watch(sourcesDir, { recursive: false }, (_event, filename) => {
        if (
          typeof filename === 'string' &&
          filename !== 'sources.json' &&
          filename !== 'config.json' &&
          filename !== 'secrets.json'
        ) {
          return;
        }
        scheduleRefresh();
      });
      watcher.on('error', (err) => {
        orca.log(`fs.watch error on ${sourcesDir}: ${errorMessage(err)}`);
      });
      dirWatchers.push(watcher);
    } catch (err) {
      orca.log(`fs.watch skipped for ${sourcesDir}: ${errorMessage(err)}`);
    }
  }
}

function makeChangedEvent(
  stats: ReturnType<typeof getLibraryStats>,
  extra?: { latestArticleId?: string; pendingProposalCount?: number }
): LibraryChangedEvent {
  return {
    total: stats.total,
    unread: stats.unread,
    pendingReview: stats.pendingReview,
    externalModified: stats.externalModified,
    latestArticleId: extra?.latestArticleId,
    pendingProposalCount: extra?.pendingProposalCount,
    updatedAt: Date.now(),
  };
}

async function updateStatusBarSafe(
  orca: OrcaWorkerApi,
  stats: ReturnType<typeof getLibraryStats>
): Promise<void> {
  const parts = [`研读: ${stats.unread}未读`, `${stats.pendingReview}待审`];
  if (stats.externalModified > 0) {
    parts.push(`${stats.externalModified}已改`);
  }
  const tone =
    stats.externalModified > 0 ? 'warning' : stats.pendingReview > 0 ? 'accent' : 'neutral';
  const tooltip = `总计 ${stats.total} 篇（草稿 ${stats.drafts} / 已入库 ${stats.ingested} / 未读 ${stats.unread} / 待审 ${stats.pendingReview} / 外部已改 ${stats.externalModified}）。点击刷新。`;
  try {
    await orca.host.call('statusBar.update', {
      id: STATUS_BAR_ID,
      text: parts.join(' · '),
      icon: 'book',
      tone,
      tooltip,
    });
  } catch (err) {
    orca.log(`statusBar.update skipped: ${errorMessage(err)}`);
  }
}

async function broadcastLibraryChange(
  orca: OrcaWorkerApi,
  stats: ReturnType<typeof getLibraryStats>,
  config?: ResearchConfig
): Promise<void> {
  await updateStatusBarSafe(orca, stats);
  let extra: { latestArticleId?: string; pendingProposalCount?: number } | undefined;
  if (config) {
    try {
      const arts = scanLibrary(config, { includeArchived: false });
      const latest = arts.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0))[0];
      const proposals = listPendingProposals(config);
      extra = {
        latestArticleId: latest?.id,
        pendingProposalCount: Object.keys(proposals).length,
      };
    } catch {
      // ignore metadata enrichment errors
    }
  }
  try {
    orca.panels.post('library.changed', makeChangedEvent(stats, extra));
  } catch (err) {
    orca.log(`panels.post library.changed skipped: ${errorMessage(err)}`);
  }
}

async function listAutomationsSafe(orca: OrcaWorkerApi): Promise<AutomationSummary[]> {
  try {
    const res = await orca.host.call('automation.list');
    const items = Array.isArray(res?.automations) ? res.automations : [];
    return items.map((item) => ({
      id: item.id,
      name: item.name,
      agent: item.agent,
      schedule: item.schedule ?? null,
      enabled: Boolean(item.enabled),
      nextRunAt: item.nextRunAt ?? null,
      lastRunAt: item.lastRunAt ?? null,
      createdByThisPlugin: Boolean(item.createdByThisPlugin),
    }));
  } catch (err) {
    orca.log(`automation.list skipped: ${errorMessage(err)}`);
    return [];
  }
}

async function pickLocalWorkspace(
  orca: OrcaWorkerApi,
  preferredPath?: string
): Promise<{
  id: string;
  path: string;
  projectId: string | null;
  hostId: string | null;
} | null> {
  const res = await orca.host.call('workspace.list');
  const workspaces = Array.isArray(res?.workspaces) ? res.workspaces : [];
  if (workspaces.length === 0) return null;

  const localOnly = workspaces.filter((ws) => ws.hostId === 'local' || ws.hostId === null);
  const pool = localOnly.length > 0 ? localOnly : workspaces;

  if (preferredPath) {
    const exactOrParent = pool.find((ws) => isPathInsideDir(preferredPath, ws.path));
    if (exactOrParent) {
      return {
        id: exactOrParent.id,
        path: exactOrParent.path,
        projectId: exactOrParent.projectId ?? null,
        hostId: exactOrParent.hostId ?? null,
      };
    }
  }

  const chosen = pool[0];
  return {
    id: chosen.id,
    path: chosen.path,
    projectId: chosen.projectId ?? null,
    hostId: chosen.hostId ?? null,
  };
}

function shouldSkipSystemOpenSync(): boolean {
  return (
    process.env.ORCA_PLUGIN_SKIP_OPEN === '1' ||
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.platform !== 'darwin'
  );
}

async function shouldSkipSystemOpen(orca: OrcaWorkerApi): Promise<boolean> {
  if (shouldSkipSystemOpenSync()) return true;
  try {
    const storedFlag = await orca.storage.get('skipExternalOpen');
    return storedFlag === true || storedFlag === '1';
  } catch {
    return false;
  }
}

function execOpenTarget(target: string): Promise<{ launched: boolean; message: string }> {
  return new Promise((resolve) => {
    try {
      execFile('open', [target], (err) => {
        if (err) {
          resolve({ launched: false, message: `open failed: ${err.message}` });
          return;
        }
        resolve({ launched: true, message: '已在系统应用打开' });
      });
    } catch (err) {
      resolve({ launched: false, message: `open unavailable: ${errorMessage(err)}` });
    }
  });
}

function execOrcaCli(
  args: string[],
  timeoutMs = 15000
): Promise<{ ok: boolean; stdout: string; stderr: string; error?: string }> {
  return new Promise((resolve) => {
    try {
      execFile('orca', args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            stdout: String(stdout || ''),
            stderr: String(stderr || ''),
            error: err.message,
          });
          return;
        }
        resolve({ ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') });
      });
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: '', error: errorMessage(err) });
    }
  });
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function resolveResearchBotName(): Promise<string | null> {
  const res = await execOrcaCli(['bot', 'list', '--json']);
  if (!res.ok) return null;
  const parsed = parseJsonSafe(res.stdout);
  const result = parsed?.result as { bots?: Array<{ name?: string; id?: string }> } | undefined;
  const bots = Array.isArray(result?.bots) ? result.bots : [];
  if (bots.length === 0) return null;
  const exact =
    bots.find((b) => b?.name === '研读助手') ||
    bots.find((b) => b?.name === 'research-reader') ||
    (bots.length === 1 ? bots[0] : null);
  return exact?.name ? String(exact.name) : null;
}

function parseMarkdownSections(body: string): ArticleSectionItem[] {
  const lines = String(body || '').split(/\r?\n/);
  const sections: ArticleSectionItem[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = line.match(/^(#{2,3})\s+(.+?)\s*$/);
    if (!match) continue;
    const heading = match[2].replace(/\s+#+\s*$/, '').trim();
    if (heading) {
      sections.push({
        level: match[1].length,
        heading,
        line: i + 1,
      });
    }
  }
  return sections;
}

async function routePromptToBotOrAgent(params: {
  orca: OrcaWorkerApi;
  config: ResearchConfig;
  defaultAgent: string;
  article?: ArticleRecord | null;
  subject: string;
  prompt: string;
  preferNewChat?: boolean;
}): Promise<{
  ok: boolean;
  route: 'bot-chat' | 'agent-launch' | 'skipped' | 'none';
  botName?: string;
  chatId?: string;
  terminalId?: string;
  message: string;
}> {
  const { orca, config, defaultAgent, article, subject, prompt, preferNewChat } = params;

  // Test mode: avoid external Orca CLI / bot side effects, still test agent.launch contract.
  if (!shouldSkipSystemOpenSync()) {
    const botName = await resolveResearchBotName();
    if (botName) {
      const tmpBodyPath = path.join(
        os.tmpdir(),
        `orca-rr-prompt-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.md`
      );
      try {
        fs.writeFileSync(tmpBodyPath, prompt, 'utf8');
        const targetChatId =
          !preferNewChat && article?.botChatId ? article.botChatId.trim() : '';

        const sendWithChat = async (chatArg: string | null) => {
          const args = [
            'orchestration',
            'send',
            '--to',
            `bot:${botName}`,
            '--type',
            'handoff',
            '--subject',
            subject,
            '--body-file',
            tmpBodyPath,
            '--json',
          ];
          if (chatArg) {
            args.push('--chat', chatArg);
          }
          return execOrcaCli(args, 20000);
        };

        let usedChatId = targetChatId;
        let sendRes = await sendWithChat(targetChatId || 'new');
        let createdNew = !targetChatId;

        if (!sendRes.ok && targetChatId) {
          sendRes = await sendWithChat('new');
          createdNew = true;
          usedChatId = '';
        }
        if (!sendRes.ok) {
          sendRes = await sendWithChat(null);
          createdNew = false;
          usedChatId = '';
        }

        if (sendRes.ok) {
          if (createdNew) {
            const chatsRes = await execOrcaCli(['bot', 'chats', '--bot', botName, '--json']);
            if (chatsRes.ok) {
              const parsedChats = parseJsonSafe(chatsRes.stdout);
              const chatResult = parsedChats?.result as
                | { chats?: Array<{ id?: string; title?: string; lastActivityAt?: number; home?: boolean }> }
                | undefined;
              const candidates = (Array.isArray(chatResult?.chats) ? chatResult.chats : []).filter(
                (c) => c && c.id && !c.home
              );
              const matched =
                candidates.find((c) => c.title && c.title.includes(subject.slice(0, 12))) ||
                candidates.sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0))[0];
              if (matched?.id) {
                usedChatId = String(matched.id);
                if (article?.id && article.hasFrontmatter) {
                  try {
                    setArticleStatus(config, { id: article.id, botChatId: usedChatId });
                  } catch (err) {
                    orca.log(`persist botChatId skipped: ${errorMessage(err)}`);
                  }
                }
              }
            }
          }

          if (usedChatId) {
            await execOrcaCli(['bot', 'chats', 'open', usedChatId, '--bot', botName, '--focus', '--json']);
          }
          return {
            ok: true,
            route: 'bot-chat',
            botName,
            chatId: usedChatId || undefined,
            message: usedChatId
              ? `已发送至「${botName}」专属审核会话`
              : `已发送至「${botName}」会话`,
          };
        }
        orca.log(`bot handoff failed, falling back to agent.launch: ${sendRes.error || sendRes.stderr}`);
      } finally {
        try {
          if (fs.existsSync(tmpBodyPath)) fs.unlinkSync(tmpBodyPath);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  // Fallback: agent.launch in a local workspace
  const workspace = await pickLocalWorkspace(orca, config.templatesDir);
  if (!workspace) {
    return {
      ok: false,
      route: 'none',
      message: '未找到可用的「研读助手」Bot 或本地 Workspace，请先打开工作区。',
    };
  }
  try {
    const launchAgent = await resolveEffectiveAgent(orca, defaultAgent);
    const res = await orca.host.call('agent.launch', {
      workspaceId: workspace.id,
      agent: launchAgent,
      prompt,
    });
    return {
      ok: true,
      route: 'agent-launch',
      terminalId: res.terminalId,
      message: `已通过 ${launchAgent} 启动审核/微调会话（降级模式）`,
    };
  } catch (err) {
    return {
      ok: false,
      route: 'none',
      message: `启动审核/微调失败：${errorMessage(err)}`,
    };
  }
}

function resolveComparablePath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const resolvedTarget = resolveComparablePath(targetPath);
  const resolvedRoot = resolveComparablePath(rootDir);
  if (resolvedTarget === resolvedRoot) return true;
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  return resolvedTarget.startsWith(prefix);
}

async function buildSnapshot(
  orca: OrcaWorkerApi,
  options?: { includeArchived?: boolean }
): Promise<LibrarySnapshot> {
  const { config, defaultAgent, configPath } = await resolveRuntimeConfig(orca);
  const includeArchived = Boolean(options?.includeArchived);
  const articles = scanLibrary(config, { includeArchived });
  const stats = getLibraryStats(config);
  const dirListing = listVaultDirs(config);
  const vaultFileListing = listVaultFiles(config, { limit: 1000 });
  const discoveredVaults = discoverObsidianVaults();
  const vaultExists = Boolean(
    config.vaultRoot && fs.existsSync(config.vaultRoot) && fs.statSync(config.vaultRoot).isDirectory()
  );
  const rawTemplates = listTemplates(config);

  const countByTplVer = new Map<string, number>();
  const countByTplId = new Map<string, number>();
  for (const article of articles) {
    if (article.templateId) {
      countByTplId.set(article.templateId, (countByTplId.get(article.templateId) || 0) + 1);
      if (article.templateVersion) {
        const key = `${article.templateId}@${article.templateVersion}`;
        countByTplVer.set(key, (countByTplVer.get(key) || 0) + 1);
      }
    }
  }

  const templates: TemplateListItem[] = rawTemplates.map((tpl) => {
    const exact = countByTplVer.get(`${tpl.templateId}@${tpl.version}`);
    return {
      ...tpl,
      articleCount: exact ?? countByTplId.get(tpl.templateId) ?? 0,
    };
  });

  const inbox = listInbox(config);
  const automations = await listAutomationsSafe(orca);
  const pendingProposals = listPendingProposals(config);
  const sourcesSnapshot = listSourcesWithStatus(config);

  await updateStatusBarSafe(orca, stats);
  refreshDirWatchers(orca, config);

  return {
    articles,
    stats,
    dirs: dirListing.dirs,
    vaultFiles: vaultFileListing.files,
    discoveredVaults,
    vaultExists,
    configPath,
    templates,
    inbox,
    automations,
    pendingProposals,
    sourcesSnapshot,
    config: toSnapshotConfig(config, defaultAgent),
  };
}

async function notifySafe(orca: OrcaWorkerApi, title: string, body: string): Promise<void> {
  try {
    await orca.host.call('notifications.show', { title, body });
  } catch (err) {
    orca.log(`notifications.show skipped: ${errorMessage(err)}`);
  }
}

export function toPlainJson<T>(value: T): T {
  const sanitize = (input: unknown, seen: WeakSet<object>): unknown => {
    if (input === null || input === undefined) return null;
    const kind = typeof input;
    if (kind === 'string' || kind === 'boolean') return input;
    if (kind === 'number') return Number.isFinite(input) ? input : null;
    if (kind === 'bigint') return input.toString();
    if (kind === 'function' || kind === 'symbol') return undefined;
    if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input.toISOString();
    if (input instanceof Error) return { name: input.name, message: input.message };
    if (Array.isArray(input)) {
      if (seen.has(input)) return null;
      seen.add(input);
      const out = input.map((item) => {
        const cleaned = sanitize(item, seen);
        return cleaned === undefined ? null : cleaned;
      });
      seen.delete(input);
      return out;
    }
    if (kind === 'object') {
      const obj = input as Record<string, unknown>;
      if (seen.has(obj)) return null;
      seen.add(obj);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (v === undefined) continue;
        const cleaned = sanitize(v, seen);
        if (cleaned !== undefined) out[k] = cleaned;
      }
      seen.delete(obj);
      return out;
    }
    return null;
  };
  return sanitize(value, new WeakSet()) as T;
}

export default function activate(orca: OrcaWorkerApi): void {
  activeOrca = orca;
  disposables = [];

  // Ensure every panel handler answer is strict plain JSON (no undefined / NaN / Infinity).
  const handlePanel: OrcaWorkerApi['panels']['handle'] = ((
    name: string,
    fn: (input: unknown) => unknown
  ) =>
    orca.panels.handle(
      name as never,
      (async (input: unknown) => toPlainJson(await fn(input))) as never
    )) as OrcaWorkerApi['panels']['handle'];

  // Initial status bar sync + watcher setup (fire-and-forget without crashing activation)
  void resolveRuntimeConfig(orca)
    .then(({ config }) => {
      refreshDirWatchers(orca, config);
      return updateStatusBarSafe(orca, getLibraryStats(config));
    })
    .catch((err) => orca.log(`initial status refresh failed: ${errorMessage(err)}`));

  // React to Settings changes
  disposables.push(
    orca.settings.onDidChange(() => {
      void resolveRuntimeConfig(orca)
        .then(({ config }) => {
          refreshDirWatchers(orca, config);
          return broadcastLibraryChange(orca, getLibraryStats(config));
        })
        .catch((err) => orca.log(`settings change refresh failed: ${errorMessage(err)}`));
    })
  );

  // Command 1: research.refresh
  disposables.push(
    orca.commands.register('research.refresh', async () => {
      const { config } = await resolveRuntimeConfig(orca);
      const stats = getLibraryStats(config);
      await broadcastLibraryChange(orca, stats);
      return `研读文库已刷新：共 ${stats.total} 篇，未读 ${stats.unread}，待审 ${stats.pendingReview}，外部已改 ${stats.externalModified}`;
    })
  );

  // Command 2: research.lintAll
  disposables.push(
    orca.commands.register('research.lintAll', async () => {
      const { config } = await resolveRuntimeConfig(orca);
      const articles = scanLibrary(config, { includeArchived: false });
      let errorCount = 0;
      let warningCount = 0;
      let failedArticles = 0;

      for (const rec of articles) {
        const detail = getArticleById(config, rec.id, { includeBody: true, includeArchived: false });
        if (!detail) continue;
        const lint = lintMarkdown(detail.raw, {
          baseDir: path.dirname(detail.filePath),
          vaultRoot: config.vaultRoot,
        });
        errorCount += lint.errors.length;
        warningCount += lint.warnings.length;
        if (!lint.valid) failedArticles += 1;
      }

      const summary = `格式校验完成：检查 ${articles.length} 篇，异常 ${failedArticles} 篇，错误 ${errorCount}，警告 ${warningCount}`;
      await notifySafe(orca, '研读工作台 · 格式校验', summary);
      return summary;
    })
  );

  // Command 3: research.openObsidianFolder
  disposables.push(
    orca.commands.register('research.openObsidianFolder', async () => {
      const { config } = await resolveRuntimeConfig(orca);
      const absPath = path.join(config.vaultRoot, normalizeRelDir(config.defaultDir));
      assertWithinRoot(absPath, config.vaultRoot);
      const uri = `obsidian://open?path=${encodeURIComponent(absPath)}`;
      if (await shouldSkipSystemOpen(orca)) {
        return `test-mode: skipped open (${uri})`;
      }
      const res = await execOpenTarget(uri);
      return res.launched ? `已在 Obsidian 打开目录：${config.defaultDir}` : res.message;
    })
  );

  // Panel Request 1: library.snapshot
  disposables.push(
    handlePanel('library.snapshot', async (input) => {
      return buildSnapshot(orca, input);
    })
  );

  // Panel Request 2: article.setStatus
  disposables.push(
    handlePanel('article.setStatus', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const res = setArticleStatus(config, {
        id: input.id,
        readStatus: input.readStatus,
        reviewStatus: input.reviewStatus,
        botChatId: input.botChatId,
      });
      const stats = getLibraryStats(config);
      if (res.ok) {
        await broadcastLibraryChange(orca, stats);
      }
      return {
        ok: res.ok,
        code: res.code,
        message: res.message,
        article: res.article,
        stats,
      };
    })
  );

  // Panel Request 3: article.ingest
  disposables.push(
    handlePanel('article.ingest', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      try {
        const res = ingestArticle(config, {
          draftId: input.draftId,
          title: input.title,
          sourceTitle: input.sourceTitle,
          sourceType: input.sourceType,
          sources: input.sources,
          templateId: input.templateId,
          body: input.body,
          targetDir: input.targetDir || config.defaultDir,
          createSubdir: input.createSubdir,
          allowDuplicate: input.allowDuplicate,
          keepBoth: input.keepBoth,
          versionSuffix: input.versionSuffix,
        });
        if (res.ok) {
          await broadcastLibraryChange(orca, getLibraryStats(config));
        }
        const output: IngestOutput = { ok: Boolean(res.ok) };
        if (typeof res.code === 'string' && res.code) output.code = res.code;
        if (typeof res.message === 'string' && res.message) output.message = res.message;
        if (typeof res.error === 'string' && res.error) output.error = res.error;
        if (res.article !== undefined) output.article = res.article;
        if (typeof res.filePath === 'string' && res.filePath) output.filePath = res.filePath;
        if (typeof res.fileUrl === 'string' && res.fileUrl) output.fileUrl = res.fileUrl;
        if (typeof res.markdownLink === 'string' && res.markdownLink) output.markdownLink = res.markdownLink;
        if (res.existing !== undefined && res.existing !== null) output.existing = res.existing;
        if (typeof res.duplicateArticleId === 'string' && res.duplicateArticleId) {
          output.duplicateArticleId = res.duplicateArticleId;
        }
        if (typeof res.duplicateTitle === 'string' && res.duplicateTitle) {
          output.duplicateTitle = res.duplicateTitle;
        }
        if (typeof res.duplicateRelPath === 'string' && res.duplicateRelPath) {
          output.duplicateRelPath = res.duplicateRelPath;
        }
        if (Array.isArray(res.overlappedUrls)) {
          output.overlappedUrls = res.overlappedUrls;
        }
        if (Array.isArray(res.warnings) && res.warnings.length > 0) {
          output.warnings = res.warnings;
        }
        if (Array.isArray(res.partialSourceOverlap) && res.partialSourceOverlap.length > 0) {
          output.partialSourceOverlap = res.partialSourceOverlap;
        }
        return output;
      } catch (err) {
        const msg = errorMessage(err);
        return {
          ok: false,
          code: errorCode(err),
          message: msg,
          error: msg,
        };
      }
    })
  );

  // Panel Request 4: article.archive
  disposables.push(
    handlePanel('article.archive', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      try {
        const res = archiveArticle(config, { id: input.id });
        if (res.ok) {
          await broadcastLibraryChange(orca, getLibraryStats(config));
        }
        return {
          ok: res.ok,
          id: input.id,
          code: res.code,
          message: res.message,
          archivedPath: res.filePath,
        };
      } catch (err) {
        return {
          ok: false,
          id: input.id,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 5: article.lint
  disposables.push(
    handlePanel('article.lint', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const detail = getArticleById(config, input.id, { includeBody: true, includeArchived: true });
      if (!detail) {
        return {
          ok: false,
          id: input.id,
          code: 'ARTICLE_NOT_FOUND',
          message: `未找到文章：${input.id}`,
        };
      }
      const lint = lintMarkdown(detail.raw, {
        baseDir: path.dirname(detail.filePath),
        vaultRoot: config.vaultRoot,
      });
      return {
        ok: true,
        id: input.id,
        lint,
      };
    })
  );

  // Panel Request 6: article.launchReview (prefers Bot chat, falls back to agent.launch)
  disposables.push(
    handlePanel('article.launchReview', async (input) => {
      const { config, defaultAgent } = await resolveRuntimeConfig(orca);
      const article = getArticleById(config, input.id, { includeBody: false, includeArchived: true });
      if (!article) {
        return {
          ok: false,
          route: 'none',
          message: `未找到文章：${input.id}`,
        };
      }

      const sectionLine = input.sectionHeading?.trim()
        ? `目标章节：${input.sectionHeading.trim()}`
        : '';
      const instructionLine = input.instruction?.trim()
        ? `微调/审核指令：${input.instruction.trim()}`
        : input.focus?.trim()
          ? `重点关注：${input.focus.trim()}`
          : '重点复审核心论证、实验假设、潜在漏洞与可操作结论。';
      const prompt = [
        `请按 research-refine Skill 对研读文章《${article.title}》（ID: ${article.id}）执行${input.sectionHeading ? '按章节微调' : '审核与优化'}。`,
        `文件路径：${article.filePath}`,
        `模板版本：${article.templateId || 'cross-insight'}@${article.templateVersion || 'v1.0'}`,
        `当前状态：${article.ingested ? '已入库' : '草稿'} · ${article.readStatus} · ${article.reviewStatus}`,
        `外部手动修改：${article.externalModified ? '是（必须先展示 diff 并保留用户批注）' : '否'}`,
        sectionLine,
        instructionLine,
        '硬约束：严禁改动「个人批注与追问」保护区；必须先调用 research_propose_patch 展示 unified diff，经确认后再 research_apply_patch；禁止硬删除与公开发布。',
      ]
        .filter(Boolean)
        .join('\n');

      const subject = `审阅：${article.title.slice(0, 32)}`;
      return routePromptToBotOrAgent({
        orca,
        config,
        defaultAgent,
        article,
        subject,
        prompt,
        preferNewChat: input.preferNewChat,
      });
    })
  );

  // Panel Request 7: article.openInObsidian
  disposables.push(
    handlePanel('article.openInObsidian', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      let absPath: string;
      try {
        if (input?.id) {
          const article = getArticleById(config, input.id, {
            includeBody: false,
            includeArchived: true,
          });
          if (!article) {
            return {
              ok: false,
              uri: '',
              launched: false,
              message: `未找到文章：${input.id}`,
            };
          }
          const root = article.isDraft ? config.draftsDir : config.vaultRoot;
          absPath = assertWithinRoot(article.filePath, root);
        } else if (input?.relPath) {
          const cleanRel = String(input.relPath).trim().replace(/^[/\\]+/, '');
          absPath = assertWithinRoot(path.join(config.vaultRoot, cleanRel), config.vaultRoot);
        } else {
          const targetRel = normalizeRelDir(input?.relDir || config.defaultDir);
          absPath = assertWithinRoot(path.join(config.vaultRoot, targetRel), config.vaultRoot);
        }
      } catch (err) {
        return {
          ok: false,
          uri: '',
          launched: false,
          message: errorMessage(err),
        };
      }

      const uri = `obsidian://open?path=${encodeURIComponent(absPath)}`;
      if (await shouldSkipSystemOpen(orca)) {
        return {
          ok: true,
          uri,
          launched: false,
          message: 'test-mode: skipped open',
        };
      }

      const openRes = await execOpenTarget(uri);
      return {
        ok: true,
        uri,
        launched: openRes.launched,
        message: openRes.message,
      };
    })
  );

  // Panel Request 8: inbox.enqueue
  disposables.push(
    handlePanel('inbox.enqueue', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const res = enqueueInboxItem(config, {
        input: input.input,
        inputType: input.inputType,
        titleHint: input.titleHint,
        templateId: input.templateId,
        targetDir: input.targetDir,
      });
      if (res.ok) {
        await broadcastLibraryChange(orca, getLibraryStats(config));
      }
      return {
        ok: res.ok,
        code: res.code,
        message: res.message,
        item: res.item,
        existing: res.existing,
      };
    })
  );

  // Panel Request 9: inbox.remove
  disposables.push(
    handlePanel('inbox.remove', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const res = removeInboxItem(config, input.itemId);
      if (res.ok) {
        await broadcastLibraryChange(orca, getLibraryStats(config));
      }
      return {
        ok: res.ok,
        code: res.code,
        message: res.message,
      };
    })
  );

  // Panel Request 10: inbox.launchSingle
  disposables.push(
    handlePanel('inbox.launchSingle', async (input) => {
      const { config, defaultAgent } = await resolveRuntimeConfig(orca);
      const trimmed = (input.input || '').trim();
      if (!trimmed) {
        return {
          ok: false,
          message: '请先输入论文链接、博客 URL、观点或资料内容。',
        };
      }
      const workspace = await pickLocalWorkspace(orca, config.templatesDir);
      if (!workspace) {
        return {
          ok: false,
          message: '未找到可用的本地 Workspace，请先在 Orca 中打开工作区。',
        };
      }

      const tplHint = input.templateId && input.templateId !== 'auto' ? input.templateId : 'auto';
      const dirHint = input.targetDir?.trim() || config.defaultDir;
      const titleLine = input.titleHint?.trim() ? `标题提示：${input.titleHint.trim()}` : '';

      const prompt = [
        '请按 6 步深度研读流水线处理以下资料，并写入本地草稿或直接入库 Obsidian：',
        `输入资料：\n${trimmed}`,
        titleLine,
        `模板选择：${tplHint}（若为 auto 请先调用模板推荐逻辑）`,
        `目标目录：${dirHint}（Vault 根：${config.vaultRoot}）`,
        `附件模式：${config.attachmentMode}`,
        '6 步流程：1) 解析来源与去重检查 -> 2) 选择领域模板版本 -> 3) 生成结构化研读与批注区 -> 4) 附件本地化 -> 5) 执行格式 Lint 校验 -> 6) 原子写入并汇报文章 ID 与三态。',
        '红线：全链路本地私有，禁止任何公开发布与硬删除。',
      ]
        .filter(Boolean)
        .join('\n');

      try {
        const launchAgent = await resolveEffectiveAgent(orca, defaultAgent);
        const res = await orca.host.call('agent.launch', {
          workspaceId: workspace.id,
          agent: launchAgent,
          prompt,
        });
        return {
          ok: true,
          terminalId: res.terminalId,
          message: `已启动 ${launchAgent} 执行 6 步深度研读`,
        };
      } catch (err) {
        return {
          ok: false,
          message: `启动深度研读失败：${errorMessage(err)}`,
        };
      }
    })
  );

  // Panel Request 11: automation.createBatch
  disposables.push(
    handlePanel('automation.createBatch', async (input) => {
      const { config, defaultAgent } = await resolveRuntimeConfig(orca);
      const workspace = await pickLocalWorkspace(orca, config.templatesDir);
      const agent = await resolveEffectiveAgent(orca, input.agent?.trim() || defaultAgent);
      const schedule = input.schedule?.trim() || '0 9 * * *';
      const name = input.name?.trim() || '研读队列定时批量入库';

      const prompt = [
        '请执行本地研读批量队列处理任务（research-batch）：',
        `1. 读取队列文件：${config.inboxPath}`,
        `2. 对 status=queued 的条目逐条执行查重、推荐模板、6 步深度研读与格式校验。`,
        `3. 入库目标默认目录：${config.defaultDir}（Vault 根：${config.vaultRoot}，附件模式：${config.attachmentMode}）。`,
        '4. 完成后更新队列条目的 status/articleId，遇异常标记 error 并保留其他条目；禁止硬删除与公开发布。',
      ].join('\n');

      const params: {
        name: string;
        prompt: string;
        agent: string;
        schedule: string;
        enabled: boolean;
        workspaceId?: string;
        projectId?: string;
        hostId?: string;
      } = {
        name,
        prompt,
        agent,
        schedule,
        enabled: true,
      };
      if (workspace) {
        params.workspaceId = workspace.id;
      }

      try {
        const res = await orca.host.call('automation.create', params);
        return {
          ok: true,
          automationId: res.automationId,
          message: `已创建定时批量入库任务（${schedule}）`,
        };
      } catch (err) {
        return {
          ok: false,
          message: `创建自动化任务失败：${errorMessage(err)}`,
        };
      }
    })
  );

  // Panel Request 12: template.createVersion
  disposables.push(
    handlePanel('template.createVersion', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      try {
        const res = createTemplateVersion(config, {
          templateId: input.templateId,
          baseVersion: input.baseVersion,
          newVersion: input.newVersion,
          changelog: input.changelog,
          description: input.description,
        });
        await broadcastLibraryChange(orca, getLibraryStats(config));
        return {
          ok: true,
          templateId: res.templateId,
          version: res.version,
          filePath: res.filePath,
          message: `已派生模板 ${res.templateId}@${res.version}`,
        };
      } catch (err) {
        return {
          ok: false,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 13: template.openFile (unified via editor.openTarget)
  disposables.push(
    handlePanel('template.openFile', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const res = await openTargetInCenterEditor(orca, config, {
        kind: 'template',
        templateId: input.templateId,
        version: input.version,
      });
      return {
        ok: res.ok,
        path: res.path,
        mode: res.mode,
        message: res.message,
      };
    })
  );

  // Panel Request 14: dirs.create
  disposables.push(
    handlePanel('dirs.create', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const addToScanDirs = input.addToScanDirs !== false;
      try {
        const res = createVaultDir(config, input.relDir, { addToScanDirs });
        if (addToScanDirs) {
          try {
            await orca.settings.set('scanDirs', res.scanDirs.join(','));
          } catch (err) {
            orca.log(`settings.set scanDirs skipped: ${errorMessage(err)}`);
          }
          maybeSyncSharedConfig(orca, config, res.config);
          refreshDirWatchers(orca, res.config);
        }
        await broadcastLibraryChange(orca, getLibraryStats(res.config));
        return {
          ok: true,
          relDir: res.relDir,
          absPath: res.absPath,
          scanDirs: res.scanDirs,
          message: `已安全创建目录：${res.relDir}`,
        };
      } catch (err) {
        return {
          ok: false,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 15: dirs.setDefault
  disposables.push(
    handlePanel('dirs.setDefault', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const addToScanDirs = input.addToScanDirs !== false;
      try {
        const res = setDefaultDir(config, input.relDir, { addToScanDirs });
        try {
          await orca.settings.set('defaultDir', res.defaultDir);
          await orca.settings.set('scanDirs', res.scanDirs.join(','));
        } catch (err) {
          orca.log(`settings.set defaultDir/scanDirs skipped: ${errorMessage(err)}`);
        }
        maybeSyncSharedConfig(orca, config, res.config);
        refreshDirWatchers(orca, res.config);
        await broadcastLibraryChange(orca, getLibraryStats(res.config));
        return {
          ok: true,
          previousDefaultDir: res.previousDefaultDir,
          defaultDir: res.defaultDir,
          scanDirs: res.scanDirs,
          message: `默认存储目录已切换为：${res.defaultDir}`,
        };
      } catch (err) {
        return {
          ok: false,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 16: article.getPreview
  disposables.push(
    handlePanel('article.getPreview', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const detail = getArticleById(config, input.id, { includeBody: true, includeArchived: true });
      if (!detail) {
        return {
          ok: false,
          id: input.id,
          message: `未找到文章：${input.id}`,
        };
      }
      const rawBody = detail.body || '';
      const truncated = rawBody.length > MAX_PREVIEW_CHARS;
      const markdown = truncated
        ? `${rawBody.slice(0, MAX_PREVIEW_CHARS)}\n\n> 正文较长，已截断预览前 ${MAX_PREVIEW_CHARS} 字符；点击「在 Orca 打开」或「在 Obsidian 打开」阅读全文。`
        : rawBody;
      return {
        ok: true,
        id: detail.id,
        title: detail.title,
        filePath: detail.filePath,
        markdown,
        truncated,
      };
    })
  );

  // Panel Request 17: article.openInOrca
  disposables.push(
    handlePanel('article.openInOrca', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const article = getArticleById(config, input.id, { includeBody: false, includeArchived: true });
      if (!article) {
        return {
          ok: false,
          mode: 'none',
          message: `未找到文章：${input.id}`,
        };
      }

      try {
        const workspace = await pickLocalWorkspace(orca, path.dirname(article.filePath));
        if (workspace && isPathInsideDir(article.filePath, workspace.path)) {
          const relPath = path
            .relative(resolveComparablePath(workspace.path), resolveComparablePath(article.filePath))
            .split(path.sep)
            .join('/');
          await orca.host.call('editor.open', {
            workspaceId: workspace.id,
            path: relPath,
          });
          return {
            ok: true,
            path: article.filePath,
            mode: 'editor',
            message: `已在 Orca 编辑器打开《${article.title}》`,
          };
        }
      } catch (err) {
        orca.log(`editor.open article skipped: ${errorMessage(err)}`);
      }

      const uri = `obsidian://open?path=${encodeURIComponent(article.filePath)}`;
      if (await shouldSkipSystemOpen(orca)) {
        return {
          ok: true,
          path: article.filePath,
          mode: 'skipped',
          message: `test-mode: skipped open (${path.basename(article.filePath)})`,
        };
      }

      const openRes = await execOpenTarget(uri);
      return {
        ok: openRes.launched,
        path: article.filePath,
        mode: openRes.launched ? 'system' : 'none',
        message: openRes.launched
          ? `不在当前工作区内，已转由 Obsidian 打开《${article.title}》`
          : openRes.message,
      };
    })
  );

  // Panel Request 18: template.setDefault
  disposables.push(
    handlePanel('template.setDefault', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      try {
        const res = setDefaultTemplate(config, {
          templateId: input.templateId,
          version: input.version || '',
        });
        try {
          await orca.settings.set('defaultTemplate', res.defaultTemplate);
        } catch (err) {
          orca.log(`settings.set defaultTemplate skipped: ${errorMessage(err)}`);
        }
        maybeSyncSharedConfig(orca, config, res.config);
        await broadcastLibraryChange(orca, getLibraryStats(res.config));
        const label = res.defaultTemplateVersion
          ? `${res.defaultTemplate}@${res.defaultTemplateVersion}`
          : res.defaultTemplate;
        return {
          ok: true,
          defaultTemplate: res.defaultTemplate,
          defaultTemplateVersion: res.defaultTemplateVersion,
          message: `默认解析参考模板已切换为：${label}`,
        };
      } catch (err) {
        return {
          ok: false,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 19: dirs.toggleScan
  disposables.push(
    handlePanel('dirs.toggleScan', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      try {
        const res = toggleScanDir(config, input.relDir, input.enabled);
        try {
          await orca.settings.set('scanDirs', res.scanDirs.join(','));
        } catch (err) {
          orca.log(`settings.set scanDirs skipped: ${errorMessage(err)}`);
        }
        maybeSyncSharedConfig(orca, config, res.config);
        refreshDirWatchers(orca, res.config);
        await broadcastLibraryChange(orca, getLibraryStats(res.config));
        return {
          ok: true,
          relDir: res.relDir,
          enabled: res.enabled,
          scanDirs: res.scanDirs,
          message: res.enabled
            ? `已将「${res.relDir}」加入文档库扫描`
            : `已将「${res.relDir}」移出文档库扫描`,
        };
      } catch (err) {
        return {
          ok: false,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );
  // Panel Request 19b: dirs.toggleWritable (Obsidian directory write/read-only permission)
  disposables.push(
    handlePanel('dirs.toggleWritable', async (input) => {
      const { config, configPath } = await resolveRuntimeConfig(orca);
      try {
        const persistPath = process.env.NODE_TEST_CONTEXT ? undefined : configPath || getUserConfigPath();
        const res = toggleWritableDir(config, input.relDir, Boolean(input.writable), {
          configPath: persistPath,
        });
        maybeSyncSharedConfig(orca, config, res.config);
        await broadcastLibraryChange(orca, getLibraryStats(res.config), res.config);
        return {
          ok: true,
          relDir: res.relDir,
          writable: res.writable,
          writableDirs: res.writableDirs,
          requireConfirmOnWrite: res.requireConfirmOnWrite,
          policySynced: res.policySynced,
          message: res.writable
            ? `已开放「${res.relDir}」操作权限（可写 · 仍需人工确认）`
            : `已将「${res.relDir}」锁定为只读`,
        };
      } catch (err) {
        return {
          ok: false,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 19c: config.setRequireConfirm (toggle human confirmation gate on Obsidian writes)
  disposables.push(
    handlePanel('config.setRequireConfirm', async (input) => {
      const { config, configPath } = await resolveRuntimeConfig(orca);
      try {
        const persistPath = process.env.NODE_TEST_CONTEXT ? undefined : configPath || getUserConfigPath();
        const res = setRequireConfirmOnWrite(config, Boolean(input?.enabled), {
          configPath: persistPath,
        });
        maybeSyncSharedConfig(orca, config, res.config);
        await broadcastLibraryChange(orca, getLibraryStats(res.config), res.config);
        return {
          ok: true,
          requireConfirmOnWrite: res.requireConfirmOnWrite,
          writableDirs: res.writableDirs,
          policySynced: res.policySynced,
          message: res.requireConfirmOnWrite
            ? '已开启「智能体写入 Obsidian 前强制人工确认」（已同步 Hook）'
            : '已关闭强制人工确认（仅允许可写白名单目录写入）',
        };
      } catch (err) {
        return {
          ok: false,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 20: article.openReviewEditor (unified via editor.openTarget)
  disposables.push(
    handlePanel('article.openReviewEditor', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const res = await openTargetInCenterEditor(orca, config, {
        kind: 'article',
        id: input.id,
      });
      return {
        ok: res.ok,
        path: res.path,
        mode: res.mode,
        message: res.message,
      };
    })
  );

  // Panel Request 21: article.listSections
  disposables.push(
    handlePanel('article.listSections', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const detail = getArticleById(config, input.id, { includeBody: true, includeArchived: true });
      if (!detail) {
        return {
          ok: false,
          id: input.id,
          sections: [],
          message: `未找到文章：${input.id}`,
        };
      }
      return {
        ok: true,
        id: detail.id,
        sections: parseMarkdownSections(detail.body || ''),
      };
    })
  );

  // Panel Request 22: article.refineSelection
  disposables.push(
    handlePanel('article.refineSelection', async (input) => {
      const selectedText = String(input.selectedText || '').trim();
      const instruction = String(input.instruction || '').trim();
      if (!selectedText || !instruction) {
        return {
          ok: false,
          route: 'none',
          message: '请先选中要微调的文字并填写微调指令。',
        };
      }

      const { config, defaultAgent } = await resolveRuntimeConfig(orca);
      const article = input.id
        ? getArticleById(config, input.id, { includeBody: false, includeArchived: true })
        : null;
      const title = article?.title || input.title || '研读文档';

      const prompt = [
        `请按 research-refine Skill 对《${title}》执行**划词局部微调**。`,
        article ? `文章 ID：${article.id}` : '',
        article ? `文件路径：${article.filePath}` : '',
        input.sectionHeading ? `所属章节：${input.sectionHeading}` : '',
        '',
        '### 选中原文',
        '```markdown',
        selectedText.slice(0, 2000),
        '```',
        input.surroundingContext
          ? `\n### 前后上下文\n\`\`\`markdown\n${input.surroundingContext.slice(0, 1200)}\n\`\`\``
          : '',
        '',
        `### 微调指令\n${instruction}`,
        '',
        '硬约束：只改动上述选中片段或所在小节，保留其余章节及「个人批注与追问」保护区不动；必须先调用 research_propose_patch 展示 unified diff，提案会自动同步到右侧 Canvas 供用户原地一键接受/拒绝；禁止未确认直接 apply。',
      ]
        .filter((line) => line !== undefined)
        .join('\n');

      const subject = `微调：${title.slice(0, 28)}`;
      return routePromptToBotOrAgent({
        orca,
        config,
        defaultAgent,
        article,
        subject,
        prompt,
      });
    })
  );
  // Panel Request 23: article.getFull
  disposables.push(
    handlePanel('article.getFull', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const detail = getArticleById(config, input.id, { includeBody: true, includeArchived: true });
      if (!detail) {
        return {
          ok: false,
          id: input.id,
          message: `未找到文章：${input.id}`,
        };
      }
      const { raw: _raw, frontmatter: _fm, body, ...articleMeta } = detail;
      const pendingProposal = getPendingProposal(config, detail.id);
      return {
        ok: true,
        id: detail.id,
        article: articleMeta,
        body: body || '',
        sections: parseMarkdownSections(body || ''),
        pendingProposal,
      };
    })
  );

  // Panel Request 24: article.saveBody (direct inline/source edits from Canvas)
  disposables.push(
    handlePanel('article.saveBody', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      try {
        const res = saveUserDirectEdit(config, { id: input.id, body: input.body });
        if (!res.ok) {
          return {
            ok: false,
            id: input.id,
            code: res.code,
            message: res.message || '保存失败',
          };
        }
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        return {
          ok: true,
          id: input.id,
          article: res.article,
          lastAgentHash: res.lastAgentHash,
          message: '已保存修改',
        };
      } catch (err) {
        return {
          ok: false,
          id: input.id,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 25: article.acceptProposal
  disposables.push(
    handlePanel('article.acceptProposal', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const pending = getPendingProposal(config, input.id);
      if (!pending) {
        return {
          ok: false,
          id: input.id,
          code: 'PROPOSAL_NOT_FOUND',
          message: '未找到待确认的修改提案（可能已应用或已过期）。',
        };
      }
      const applied = applyLocalPatch(config, {
        id: input.id,
        newBody: pending.proposedBody,
        confirmConflict: Boolean(input.confirmConflict),
      });
      if (!applied.ok) {
        return {
          ok: false,
          id: input.id,
          code: applied.code,
          message: applied.message || '应用修改提案失败',
        };
      }
      const updated = getArticleById(config, input.id, { includeBody: false, includeArchived: true });
      if (updated?.filePath) syncBridgeSourceSafe(config, updated.filePath);
      await broadcastLibraryChange(orca, getLibraryStats(config), config);
      return {
        ok: true,
        id: input.id,
        article: updated,
        message: '已接受修改并安全落盘',
      };
    })
  );

  // Panel Request 26: article.rejectProposal
  disposables.push(
    handlePanel('article.rejectProposal', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      clearPendingProposal(config, input.id);
      await broadcastLibraryChange(orca, getLibraryStats(config), config);
      return {
        ok: true,
        id: input.id,
        message: '已拒绝并清除本次修改提案',
      };
    })
  );

  // Panel Request 27: vault.readFile
  disposables.push(
    handlePanel('vault.readFile', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      try {
        const detail = readVaultFile(config, input.relPath);
        if (detail.isManaged && detail.articleId) {
          const managed = getArticleById(config, detail.articleId, {
            includeBody: true,
            includeArchived: true,
          });
          if (managed) {
            const { raw: _raw, frontmatter: _fm, body, ...articleMeta } = managed;
            return {
              ok: true,
              kind: 'managed',
              relPath: detail.relPath,
              filePath: detail.filePath,
              dir: detail.dir,
              title: managed.title,
              hasFrontmatter: managed.hasFrontmatter,
              body: body || '',
              sections: parseMarkdownSections(body || ''),
              mtimeMs: managed.mtimeMs,
              article: articleMeta,
              pendingProposal: getPendingProposal(config, managed.id),
            };
          }
        }
        return {
          ok: true,
          kind: 'vault-note',
          relPath: detail.relPath,
          filePath: detail.filePath,
          dir: detail.dir,
          title: detail.title,
          hasFrontmatter: detail.hasFrontmatter,
          body: detail.body,
          sections: parseMarkdownSections(detail.body || ''),
          mtimeMs: detail.mtimeMs,
        };
      } catch (err) {
        return {
          ok: false,
          relPath: input.relPath,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 28: vault.saveFile (preserves native frontmatter byte-for-byte)
  disposables.push(
    handlePanel('vault.saveFile', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      try {
        const res = saveVaultFileDirect(config, {
          relPath: input.relPath,
          body: input.body,
        });
        if (!res.ok) {
          return {
            ok: false,
            relPath: input.relPath,
            code: res.code,
            message: res.message || '保存失败',
          };
        }
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        return {
          ok: true,
          relPath: res.relPath || input.relPath,
          isManaged: res.isManaged,
          mtimeMs: res.mtimeMs,
          message: '已保存到 Obsidian Vault',
        };
      } catch (err) {
        return {
          ok: false,
          relPath: input.relPath,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 29: vault.sendToBot (read-only citation / critique of native Obsidian notes)
  disposables.push(
    handlePanel('vault.sendToBot', async (input) => {
      const { config, defaultAgent } = await resolveRuntimeConfig(orca);
      let fileInfo;
      try {
        fileInfo = readVaultFile(config, input.relPath, { maxChars: 2000 });
      } catch (err) {
        return {
          ok: false,
          route: 'none',
          message: errorMessage(err),
        };
      }

      const title = input.title?.trim() || fileInfo.title || path.basename(fileInfo.relPath, '.md');
      const hasSelection = Boolean(input.selectedText && input.selectedText.trim());
      const prompt = [
        hasSelection
          ? `请围绕我 Obsidian 笔记《${title}》中的选中片段执行追问/分析/优化建议：`
          : `请结合我已有的 Obsidian 笔记《${title}》协助分析、核实或关联到后续研读：`,
        `Vault 相对路径：${fileInfo.relPath}`,
        `本机绝对路径：${fileInfo.filePath}`,
        '（可通过 research_read_vault_file 按上述 relPath 读取全文，也可配合 research_search_vault 检索相关旧笔记。）',
        input.sectionHeading ? `所属章节：${input.sectionHeading}` : '',
        hasSelection ? `\n### 选中片段\n\`\`\`markdown\n${String(input.selectedText).trim().slice(0, 2000)}\n\`\`\`` : '',
        input.surroundingContext
          ? `\n### 上下文\n\`\`\`markdown\n${String(input.surroundingContext).slice(0, 1200)}\n\`\`\``
          : '',
        input.instruction?.trim()
          ? `\n### 用户指令\n${input.instruction.trim()}`
          : '\n### 默认任务\n提炼核心论点、核验隐含假设，并列出可关联的 Vault 旧笔记或下一步研读问题。',
        '\n硬约束：这是 Obsidian 原生笔记，未经用户明确要求不要修改其 Frontmatter 或直接覆盖原文件。',
      ]
        .filter(Boolean)
        .join('\n');

      return routePromptToBotOrAgent({
        orca,
        config,
        defaultAgent,
        subject: `引用笔记：${title.slice(0, 24)}`,
        prompt,
      });
    })
  );

  // Panel Request 30: vault.adopt (explicit opt-in to manage a native Obsidian note)
  disposables.push(
    handlePanel('vault.adopt', async (input) => {
      const { config, configPath } = await resolveRuntimeConfig(orca);
      try {
        const persistPath = process.env.NODE_TEST_CONTEXT ? undefined : configPath || getUserConfigPath();
        const res = adoptVaultFile(config, {
          relPath: input.relPath,
          addToScanDirs: true,
          configPath: persistPath,
        });
        if (!res.ok) {
          return {
            ok: false,
            relPath: input.relPath,
            code: res.code,
            message: res.message || '纳管失败',
          };
        }
        if (Array.isArray(res.scanDirs) && res.scanDirs.length > 0) {
          try {
            await orca.settings.set('scanDirs', res.scanDirs.join(','));
          } catch (err) {
            orca.log(`settings.set scanDirs skipped: ${errorMessage(err)}`);
          }
        }
        const nextConfig: ResearchConfig = {
          ...config,
          scanDirs: Array.isArray(res.scanDirs) && res.scanDirs.length ? res.scanDirs : config.scanDirs,
        };
        refreshDirWatchers(orca, nextConfig);
        await broadcastLibraryChange(orca, getLibraryStats(nextConfig), nextConfig);
        return {
          ok: true,
          alreadyManaged: Boolean(res.alreadyManaged),
          id: res.id,
          relPath: res.relPath || input.relPath,
          article: res.article,
          scanDirs: res.scanDirs,
          message: res.alreadyManaged
            ? '该笔记已在研读库托管中'
            : '已无损纳管进研读库（正文未改动）',
        };
      } catch (err) {
        return {
          ok: false,
          relPath: input.relPath,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 31: config.updateStorage
  disposables.push(
    handlePanel('config.updateStorage', async (input) => {
      const { config, configPath } = await resolveRuntimeConfig(orca);
      try {
        const patch: Partial<ResearchConfig> = {};
        if (typeof input.vaultRoot === 'string' && input.vaultRoot.trim()) {
          patch.vaultRoot = input.vaultRoot.trim();
        }
        if (input.workspaceHost && typeof input.workspaceHost === 'object') {
          patch.workspaceHost = normalizeWorkspaceHost(input.workspaceHost, config.workspaceHost);
        }
        if (input.syncConfig && typeof input.syncConfig === 'object') {
          patch.syncConfig = normalizeSyncConfigShape(input.syncConfig, config.syncConfig);
        }
        if (typeof input.defaultDir === 'string' && input.defaultDir.trim()) {
          patch.defaultDir = input.defaultDir.trim();
        }
        if (typeof input.draftsDir === 'string' && input.draftsDir.trim()) {
          patch.draftsDir = input.draftsDir.trim();
        }
        if (typeof input.templatesDir === 'string' && input.templatesDir.trim()) {
          patch.templatesDir = input.templatesDir.trim();
        }
        if (typeof input.inboxPath === 'string' && input.inboxPath.trim()) {
          patch.inboxPath = input.inboxPath.trim();
        }
        if (input.attachmentMode === 'relative' || input.attachmentMode === 'vault-wiki') {
          patch.attachmentMode = input.attachmentMode;
        }
        if (typeof input.defaultAgent === 'string' && ALLOWED_AGENTS.has(input.defaultAgent.trim())) {
          patch.defaultAgent = input.defaultAgent.trim();
        }

        const targetConfigPath = process.env.NODE_TEST_CONTEXT
          ? path.join(os.tmpdir(), `rr-worker-test-cfg-${process.pid}.json`)
          : configPath || getUserConfigPath();
        const saved = updateStorageConfig(config, patch, {
          configPath: targetConfigPath,
          createVaultIfMissing: Boolean(input.createVaultIfMissing),
        });

        const settingsSync: Array<[string, string]> = [
          ['vaultRoot', saved.config.vaultRoot],
          ['defaultDir', saved.config.defaultDir],
          ['scanDirs', saved.config.scanDirs.join(',')],
          ['draftsDir', saved.config.draftsDir],
          ['templatesDir', saved.config.templatesDir],
          ['inboxPath', saved.config.inboxPath],
          ['attachmentMode', saved.config.attachmentMode],
          ['defaultAgent', saved.config.defaultAgent || 'auto'],
        ];
        for (const [k, v] of settingsSync) {
          try {
            await orca.settings.set(k, v);
          } catch (err) {
            orca.log(`settings.set ${k} skipped: ${errorMessage(err)}`);
          }
        }

        if (input.clearSyncPassword) {
          saveSyncPassword('', { secretKey: saved.config.syncConfig?.secretKey });
        } else if (typeof input.syncPassword === 'string' && input.syncPassword.trim()) {
          saveSyncPassword(input.syncPassword.trim(), { secretKey: saved.config.syncConfig?.secretKey });
        }

        refreshDirWatchers(orca, saved.config);
        refreshSyncTimer(orca, saved.config);
        await broadcastLibraryChange(orca, getLibraryStats(saved.config), saved.config);
        return {
          ok: true,
          config: toSnapshotConfig(saved.config, saved.config.defaultAgent || 'auto'),
          vaultExists: saved.vaultExists,
          configPath: saved.configPath,
          message: saved.vaultExists
            ? '工作目录与环境配置已保存并生效'
            : '配置已保存（注意：工作目录当前尚不存在）',
        };
      } catch (err) {
        return {
          ok: false,
          code: errorCode(err),
          message: errorMessage(err),
        };
      }
    })
  );

  // Panel Request 32: config.discoverVaults
  disposables.push(
    handlePanel('config.discoverVaults', async () => {
      return {
        ok: true,
        vaults: discoverObsidianVaults(),
      };
    })
  );

  // Panel Request 33: template.get
  disposables.push(
    handlePanel('template.get', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const tpl = getTemplate(config, input.templateId, input.version);
      if (!tpl) {
        return {
          ok: false,
          code: 'TEMPLATE_NOT_FOUND',
          message: `未找到模板：${input.templateId}${input.version ? `@${input.version}` : ''}`,
        };
      }
      return { ok: true, template: tpl };
    })
  );

  // Panel Request 34: template.create
  disposables.push(
    handlePanel('template.create', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const res = createTemplate(config, input);
        refreshDirWatchers(orca, config);
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        return {
          ok: true,
          templateId: res.templateId,
          version: res.version,
          name: res.name,
          autoSuffixed: res.autoSuffixed,
          originalTemplateId: res.originalTemplateId,
          originalName: res.originalName,
          filePath: res.filePath,
          template: res.template || undefined,
          message: res.autoSuffixed
            ? `检测到重名，已自动编号新建：${res.name}（${res.templateId}@${res.version}）`
            : `已新建提示词：${res.templateId}@${res.version}`,
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 35: template.update
  disposables.push(
    handlePanel('template.update', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const res = updateTemplate(config, input);
        refreshDirWatchers(orca, config);
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        const note =
          res.mode === 'new_version'
            ? `已另存为新版本：${res.templateId}@${res.version}`
            : res.copiedFromBundled
              ? `已复制到用户目录并保存：${res.templateId}@${res.version}`
              : `已保存修改：${res.templateId}@${res.version}`;
        return {
          ok: true,
          mode: res.mode,
          copiedFromBundled: res.copiedFromBundled,
          templateId: res.templateId,
          version: res.version,
          filePath: res.filePath,
          diff: res.diff,
          template: res.template || undefined,
          message: note,
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 36: template.setStatus
  disposables.push(
    handlePanel('template.setStatus', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const res = setTemplateStatus(config, input.templateId, input.version, input.status);
        refreshDirWatchers(orca, config);
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        return {
          ok: true,
          templateId: res.templateId,
          version: res.version,
          status: res.status,
          message:
            res.status === 'archived'
              ? `已归档模板：${res.templateId}@${res.version}`
              : `已恢复启用：${res.templateId}@${res.version}`,
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 37: template.diff
  disposables.push(
    handlePanel('template.diff', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      return diffTemplateVersions(config, input.templateId, input.fromVersion, input.toVersion);
    })
  );

  // Panel Request 38: template.sendToBot
  disposables.push(
    handlePanel('template.sendToBot', async (input) => {
      try {
        const { config, defaultAgent } = await resolveRuntimeConfig(orca);
        const tpl = getTemplate(config, input.templateId, input.version);
        if (!tpl) {
          return {
            ok: false,
            code: 'TEMPLATE_NOT_FOUND',
            message: `未找到模板：${input.templateId}${input.version ? `@${input.version}` : ''}`,
          };
        }
        const promptLines = [
          `请帮我查看并优化这个提示词模板（先给出具体建议，确认修改方案后请调用 \`research_propose_template_patch\` 将红绿 Diff 提案同步到右侧 Canvas 供用户审批；不要跳过确认直接覆写）：`,
          `- 模板：${tpl.name}（\`${tpl.templateId}@${tpl.version}\`，精度：${tpl.precision}）`,
          tpl.summaryFocus ? `- 当前初读方向：${tpl.summaryFocus}` : '',
          tpl.searchDirections.length > 0
            ? `- 当前扩展检索方向：${tpl.searchDirections.join('；')}`
            : '',
          tpl.preferredSources.length > 0
            ? `- 当前推荐检索源：${tpl.preferredSources.join(', ')}`
            : '',
          input.instruction ? `\n用户补充要求：${input.instruction}` : '\n请先给我 2–3 条具体可落地的优化建议。',
        ].filter(Boolean);

        const routed = await routePromptToBotOrAgent({
          orca,
          config,
          defaultAgent,
          subject: `优化模板：${tpl.name}`,
          prompt: promptLines.join('\n'),
        });
        return {
          ok: routed.ok,
          route: routed.route === 'bot-chat' ? 'bot-chat' : 'agent-launch',
          message: routed.message,
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 39: article.reanalyze
  disposables.push(
    handlePanel('article.reanalyze', async (input) => {
      try {
        const { config, defaultAgent } = await resolveRuntimeConfig(orca);
        const tpl = getTemplate(config, input.templateId, input.templateVersion);
        if (!tpl) {
          return {
            ok: false,
            code: 'TEMPLATE_NOT_FOUND',
            message: `未找到目标提示词：${input.templateId}${input.templateVersion ? `@${input.templateVersion}` : ''}`,
          };
        }

        let targetTitle = '';
        let sourceHint = '';
        let existingId = '';
        let targetArticle: ArticleRecord | null = null;
        if (input.id) {
          const art = getArticleById(config, input.id, { includeBody: false, includeArchived: true });
          if (!art) {
            return { ok: false, code: 'ARTICLE_NOT_FOUND', message: `未找到文章：${input.id}` };
          }
          targetArticle = art;
          targetTitle = art.title;
          existingId = art.id;
          sourceHint = art.sources.length > 0 ? art.sources.join(' , ') : art.filePath;
        } else if (input.relPath) {
          const vf = readVaultFile(config, input.relPath, { maxChars: 2000 });
          targetTitle = vf.title;
          sourceHint = vf.filePath;
        } else {
          return { ok: false, code: 'MISSING_TARGET', message: '请指定要重跑的文章 ID 或 Vault 相对路径' };
        }

        const sourcesInfo = listSourcesWithStatus(config);
        const lines = [
          `请使用指定提示词重新深度分析以下资料，并在回复顶部输出 4 行「分析蓝图回执」：`,
          `- 资料标题：${targetTitle}${existingId ? `（现有 ID：${existingId}）` : ''}`,
          `- 原始出处/文件：${sourceHint}`,
          `- 指定提示词：${tpl.name}（\`${tpl.templateId}@${tpl.version}\`，精度：${tpl.precision}）`,
          tpl.summaryFocus ? `- 初读聚焦：${tpl.summaryFocus}` : '',
          tpl.searchDirections.length > 0 ? `- 扩展检索方向：${tpl.searchDirections.join('；')}` : '',
          tpl.preferredSources.length > 0 ? `- 优先检索源：${tpl.preferredSources.join(', ')}` : '',
          `- 研究档位：${sourcesInfo.researchDepth === 'deep' ? 'Deep Research 深度研究' : '标准研读'}（先确认检索计划：${sourcesInfo.confirmBeforeSearch ? '是' : '否'}）`,
          input.extraDirection ? `- 本次额外关注/检索方向：${input.extraDirection}` : '',
          input.keepBoth || input.versionSuffix
            ? `- 版本策略：保留多份（keepBoth: true${input.versionSuffix ? `, versionSuffix: "${input.versionSuffix}"` : ''}）`
            : `- 版本策略：默认单信源只保留 1 份（原地更新草稿）`,
        ].filter(Boolean);

        const routed = await routePromptToBotOrAgent({
          orca,
          config,
          defaultAgent,
          article: targetArticle,
          subject: `重跑研读：${targetTitle}`,
          prompt: lines.join('\n'),
        });
        return {
          ok: routed.ok,
          route: routed.route === 'bot-chat' ? 'bot-chat' : 'agent-launch',
          message: routed.message,
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 40: sources.list
  disposables.push(
    handlePanel('sources.list', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      return {
        ok: true,
        ...listSourcesWithStatus(config, { stage: input?.stage }),
      };
    })
  );

  // Panel Request 41: sources.upsert
  disposables.push(
    handlePanel('sources.upsert', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const res = upsertSource(config, input?.source || {});
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        return {
          ok: true,
          source: res.source,
          snapshot: res.snapshot,
          message: `已保存检索源：${res.source.name}`,
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 42: sources.delete
  disposables.push(
    handlePanel('sources.delete', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const res = deleteSource(config, input.id);
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        return {
          ok: true,
          deletedId: res.deletedId,
          snapshot: res.snapshot,
          message: `已删除自定义来源：${res.deletedId}`,
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 43: sources.test
  disposables.push(
    handlePanel('sources.test', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      return testSourceConnectivity(config, input.id);
    })
  );

  // Panel Request 44: sources.updateSettings
  disposables.push(
    handlePanel('sources.updateSettings', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const res = updateResearchSettings(config, {
          researchDepth: input.researchDepth,
          confirmBeforeSearch: input.confirmBeforeSearch,
        });
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        return {
          ok: true,
          researchDepth: res.researchDepth,
          confirmBeforeSearch: res.confirmBeforeSearch,
          snapshot: res.snapshot,
          message:
            input.researchDepth !== undefined
              ? `已切换为「${res.researchDepth === 'deep' ? 'Deep Research 深度研究' : '标准研读'}」`
              : `已更新检索前确认设置：${res.confirmBeforeSearch ? '开启' : '关闭'}`,
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 45: template.proposePatch
  disposables.push(
    handlePanel('template.proposePatch', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const res = proposeTemplatePatch(config, input);
        if (!res.ok) return res;
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        return {
          ok: true,
          id: res.id,
          diff: res.diff,
          summary: res.summary,
          message: `已生成模板修改提案：${input.templateId}`,
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 46: template.acceptProposal
  disposables.push(
    handlePanel('template.acceptProposal', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const res = applyTemplateProposal(config, input);
        if (!res.ok) {
          return { ok: false, code: res.code, message: res.message || '接受模板提案失败' };
        }
        refreshDirWatchers(orca, config);
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        return {
          ok: true,
          templateId: res.templateId,
          version: res.version,
          mode: res.mode,
          diff: res.diff,
          template: res.template || undefined,
          message:
            res.mode === 'new_version'
              ? `已接受提案并存为新版本：${res.templateId}@${res.version}`
              : `已接受提案并更新模板：${res.templateId}@${res.version}`,
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 47: template.rejectProposal
  disposables.push(
    handlePanel('template.rejectProposal', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const res = rejectTemplateProposal(config, input);
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        return { ok: true, cleared: res.cleared, message: res.message };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 48: template.refineSelection
  disposables.push(
    handlePanel('template.refineSelection', async (input) => {
      const selectedText = String(input.selectedText || '').trim();
      const instruction = String(input.instruction || '').trim();
      if (!selectedText || !instruction) {
        return { ok: false, route: 'none', message: '请先选中提示词内容并输入微调指令。' };
      }
      const { config, defaultAgent } = await resolveRuntimeConfig(orca);
      const tpl = getTemplate(config, input.templateId, input.version);
      if (!tpl) {
        return {
          ok: false,
          route: 'none',
          message: `未找到提示词模板：${input.templateId}${input.version ? `@${input.version}` : ''}`,
        };
      }
      const prompt = [
        `请按 research-template-ops Skill 对提示词蓝图《${tpl.name}》（\`${tpl.templateId}@${tpl.version}\`）执行**划词局部微调**。`,
        input.sectionHeading ? `所属章节：${input.sectionHeading}` : '',
        '',
        '### 选中原文',
        '```markdown',
        selectedText.slice(0, 2000),
        '```',
        input.surroundingContext
          ? `\n### 前后上下文\n\`\`\`markdown\n${input.surroundingContext.slice(0, 1200)}\n\`\`\``
          : '',
        '',
        `### 微调指令\n${instruction}`,
        '',
        '硬约束：保留底座继承声明与 `USER_NOTES` 保护区不动；请先调用 `research_propose_template_patch` 将改动作为红绿 Diff 提案同步到右侧 Canvas 供用户审批（不要跳过确认直接 apply 或修改插件只读内置文件）。',
      ]
        .filter((line) => line !== undefined)
        .join('\n');

      return routePromptToBotOrAgent({
        orca,
        config,
        defaultAgent,
        subject: `微调提示词：${tpl.name.slice(0, 24)}`,
        prompt,
      });
    })
  );

  // Panel Request 49: vault.readAsset
  disposables.push(
    handlePanel('vault.readAsset', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      return readVaultBinaryAsset(config, input);
    })
  );

  // Panel Request 50: config.setConfirmTemplate
  disposables.push(
    handlePanel('config.setConfirmTemplate', async (input) => {
      try {
        const { config, configPath } = await resolveRuntimeConfig(orca);
        const res = setConfirmTemplateBeforeRun(config, Boolean(input?.enabled), { configPath });
        maybeSyncSharedConfig(orca, config, res.config);
        await broadcastLibraryChange(orca, getLibraryStats(res.config), res.config);
        return {
          ok: true,
          confirmTemplateBeforeRun: res.confirmTemplateBeforeRun,
          message: res.confirmTemplateBeforeRun
            ? '已开启「解读前交互确认提示词」'
            : '已关闭「解读前交互确认提示词」（将直接按工作台选中项运行）',
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 51: mermaid.render (offline worker-side beautiful-mermaid SVG renderer)
  disposables.push(
    handlePanel('mermaid.render', async (input) => {
      return renderMermaidDiagram(String(input?.code || ''), {
        theme: input?.theme === 'light' ? 'light' : 'dark',
      });
    })
  );

  // Panel Request 52: editor.openTarget (unified desktop Center Editor launcher with optional bridge)
  disposables.push(
    handlePanel('editor.openTarget', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      return openTargetInCenterEditor(orca, config, input);
    })
  );

  // Panel Request 53: editor.resolveContext (resolve live article / vault-note / template context from editor rawText)
  disposables.push(
    handlePanel('editor.resolveContext', async (input) => {
      const { config } = await resolveRuntimeConfig(orca);
      const rawText = String(input?.rawText || '');
      const { yamlText, hasFrontmatter } = splitFrontmatter(rawText);
      const fm = hasFrontmatter ? (parseYamlFlat(yamlText) as Record<string, unknown>) : {};
      const contentHash = sha256Text(rawText);

      const dirListing = listVaultDirs(config);
      const allDirs = Array.from(
        new Set([config.defaultDir, ...config.scanDirs, ...dirListing.dirs.map((d) => d.relDir)].filter(Boolean))
      );
      const vaultFileListing = listVaultFiles(config);
      const rawTemplates = listTemplates(config);
      const pendingProposals = listPendingProposals(config);
      const templates: TemplateListItem[] = rawTemplates.map((t) => ({ ...t, articleCount: 0 }));
      const baseFields = {
        ok: true as const,
        defaultDir: config.defaultDir,
        scanDirs: [...config.scanDirs],
        allDirs,
        vaultFiles: vaultFileListing.files.map((f) => ({
          relPath: f.relPath,
          fileName: f.fileName,
          title: f.title,
        })),
        templates,
      };

      const matchedRecent = recentOpenedTargets.find(
        (t) => t.contentHash === contentHash && Date.now() - t.openedAt < 10 * 60 * 1000
      );

      // 1. Managed research article detection FIRST (articles also carry template_id provenance!)
      const fmId = typeof fm.id === 'string' ? fm.id.trim() : '';
      if (fmId) {
        const article = getArticleById(config, fmId, { includeBody: false, includeArchived: true });
        if (article) {
          saveActiveContextSafe(orca, {
            kind: 'article',
            id: article.id,
            relPath: article.relPath || '',
            templateId: article.templateId || '',
            templateVersion: article.templateVersion || '',
            title: article.title,
            filePath: article.filePath,
          });
          return {
            ...baseFields,
            kind: 'article' as const,
            initialMode: matchedRecent?.initialMode || 'review',
            article,
            pendingProposal: pendingProposals[article.id] || null,
          };
        }
      }

      // 2. Prompt blueprint detection (template_id in frontmatter, without article id)
      const fmTplId = typeof fm.template_id === 'string' ? fm.template_id.trim() : '';
      const fmTplVer = typeof fm.version === 'string' ? fm.version.trim() : '';
      if (fmTplId && !fmId) {
        const tpl = getTemplate(config, fmTplId, fmTplVer || undefined) || getTemplate(config, fmTplId);
        if (tpl) {
          const isDefault =
            tpl.templateId === (config.defaultTemplateId || config.defaultTemplate) &&
            (!config.defaultTemplateVersion
              ? tpl.status === 'active'
              : tpl.version === config.defaultTemplateVersion);
          const allVersions = rawTemplates
            .filter((t) => t.templateId === tpl.templateId)
            .map((t) => t.version)
            .sort((a, b) => {
              const pa = String(a).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
              const pb = String(b).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
              for (let k = 0; k < Math.max(pa.length, pb.length); k += 1) {
                const d = (pa[k] || 0) - (pb[k] || 0);
                if (d !== 0) return d;
              }
              return String(a).localeCompare(String(b));
            });
          const propKey = `tpl:${tpl.templateId}@${tpl.version}`;
          saveActiveContextSafe(orca, {
            kind: 'template',
            templateId: tpl.templateId,
            templateVersion: tpl.version,
            title: tpl.name,
            filePath: tpl.filePath,
          });
          return {
            ...baseFields,
            kind: 'template' as const,
            initialMode: matchedRecent?.initialMode || 'review',
            template: {
              templateId: tpl.templateId,
              version: tpl.version,
              name: tpl.name,
              precision: tpl.precision,
              domain: tpl.domain,
              description: tpl.description,
              summaryFocus: tpl.summaryFocus,
              searchDirections: tpl.searchDirections,
              preferredSources: tpl.preferredSources,
              status: tpl.status,
              matchKeywords: tpl.matchKeywords,
              sourceTypes: tpl.sourceTypes,
              changelog: tpl.changelog,
              filePath: tpl.filePath,
              fileName: tpl.fileName,
              source: tpl.source,
              isDefault,
              allVersions,
              body: tpl.body,
            },
            pendingProposal: pendingProposals[propKey] || null,
          };
        }
      }

      // 3. Bridge map or recent opened targets match for native Vault notes (no id / template_id)
      let bridgeEntry: ReturnType<typeof lookupBridgeEntry> = null;
      for (const bridgeRoot of getTrackedBridgeRoots(config)) {
        const hit = lookupBridgeEntry({ bridgeRoot, rawText });
        if (hit) {
          bridgeEntry = hit;
          break;
        }
      }
      if (bridgeEntry?.kind === 'vault-note' && bridgeEntry.relPath) {
        try {
          const vf = readVaultFile(config, bridgeEntry.relPath, { maxChars: 1000 });
          saveActiveContextSafe(orca, {
            kind: 'vault-note',
            relPath: vf.relPath,
            title: vf.title,
            filePath: vf.filePath,
          });
          return {
            ...baseFields,
            kind: 'vault-note' as const,
            initialMode: matchedRecent?.initialMode || 'review',
            vaultNote: {
              relPath: vf.relPath,
              dir: vf.dir,
              title: vf.title,
              hasFrontmatter: vf.hasFrontmatter,
            },
          };
        } catch {
          // continue
        }
      }

      if (matchedRecent?.kind === 'vault-note' && matchedRecent.relPath) {
        try {
          const vf = readVaultFile(config, matchedRecent.relPath, { maxChars: 1000 });
          saveActiveContextSafe(orca, {
            kind: 'vault-note',
            relPath: vf.relPath,
            title: vf.title,
            filePath: vf.filePath,
          });
          return {
            ...baseFields,
            kind: 'vault-note' as const,
            initialMode: matchedRecent.initialMode,
            vaultNote: {
              relPath: vf.relPath,
              dir: vf.dir,
              title: vf.title,
              hasFrontmatter: vf.hasFrontmatter,
            },
          };
        } catch {
          // continue
        }
      }

      // 4. Fallback: match Vault file by H1 title or exact body hash
      const h1Match = rawText.match(/^#\s+(.+?)\s*$/m);
      const h1Title = h1Match ? h1Match[1].trim() : '';
      if (h1Title) {
        const candidates = vaultFileListing.files.filter(
          (f) => !f.isManaged && (f.title === h1Title || f.fileName.replace(/\.md$/i, '') === h1Title)
        );
        for (const cand of candidates.slice(0, 5)) {
          try {
            const vf = readVaultFile(config, cand.relPath, { maxChars: 200000 });
            if (vf.raw && sha256Text(vf.raw) === contentHash) {
              return {
                ...baseFields,
                kind: 'vault-note' as const,
                vaultNote: {
                  relPath: vf.relPath,
                  dir: vf.dir,
                  title: vf.title,
                  hasFrontmatter: vf.hasFrontmatter,
                },
              };
            }
          } catch {
            // continue
          }
        }
      }

      return {
        ...baseFields,
        kind: 'unknown' as const,
      };
    })
  );

  // Panel Request 54: sources.configure (save/clear API key in chmod-0600 secrets.json + update source + optional connectivity test)
  disposables.push(
    handlePanel('sources.configure', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const beforeSnap = listSourcesWithStatus(config);
        const target = beforeSnap.sources.find((s) => s.id === String(input?.id || '').trim());
        if (!target) {
          return {
            ok: false,
            code: 'SOURCE_NOT_FOUND',
            message: `未找到检索源：${String(input?.id || '')}`,
          };
        }

        // Update non-secret registry fields first (including optional envVar override)
        const upsertPayload: Record<string, unknown> = { id: target.id };
        let shouldUpsert = false;
        if (input.endpoint !== undefined) {
          upsertPayload.endpoint = String(input.endpoint).trim();
          shouldUpsert = true;
        }
        if (input.triggerMode !== undefined) {
          upsertPayload.triggerMode = input.triggerMode;
          shouldUpsert = true;
        }
        if (input.envVar !== undefined) {
          upsertPayload.envVar = String(input.envVar).trim();
          shouldUpsert = true;
        }
        if (input.localPath !== undefined) {
          upsertPayload.localPath = String(input.localPath).trim();
          shouldUpsert = true;
        }
        if (Array.isArray(input.readOnlyDirs)) {
          upsertPayload.readOnlyDirs = input.readOnlyDirs;
          shouldUpsert = true;
        }
        if (input.notes !== undefined) {
          upsertPayload.notes = String(input.notes).trim();
          shouldUpsert = true;
        }
        if (shouldUpsert) {
          upsertSource(config, upsertPayload);
        }

        const effectiveEnvVar = String(
          input.envVar !== undefined ? input.envVar : target.envVar || ''
        ).trim();
        let secretNote = '';
        if (effectiveEnvVar && input.clearApiKey) {
          deleteUserSecret(effectiveEnvVar);
          secretNote = `已清除本地密钥 ${effectiveEnvVar}`;
        } else if (effectiveEnvVar && typeof input.apiKey === 'string' && input.apiKey.trim()) {
          const savedSecret = setUserSecret(effectiveEnvVar, input.apiKey.trim());
          secretNote = `已安全保存 ${savedSecret.envVar} (${savedSecret.masked})`;
        }

        const testResult = input.testAfterSave
          ? await testSourceConnectivity(config, target.id)
          : null;
        const snapshot = listSourcesWithStatus(config);
        const updatedSource = snapshot.sources.find((s) => s.id === target.id);
        await broadcastLibraryChange(orca, getLibraryStats(config), config);

        const parts = [secretNote || `已保存「${target.name}」配置`];
        if (testResult) {
          parts.push(testResult.ok ? `测通成功：${testResult.message}` : `测通提示：${testResult.message}`);
        }
        return {
          ok: true,
          source: updatedSource,
          snapshot,
          testResult,
          message: parts.join(' · '),
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 55: template.saveRawFromEditor (save prompt edited in Center Editor; CoW for bundled)
  disposables.push(
    handlePanel('template.saveRawFromEditor', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const existing = getTemplate(config, input.templateId, input.version);
        if (!existing) {
          return {
            ok: false,
            code: 'TEMPLATE_NOT_FOUND',
            message: `未找到模板：${input.templateId}@${input.version}`,
          };
        }
        const { yamlText, body, hasFrontmatter } = splitFrontmatter(String(input.rawText || ''));
        const fm = hasFrontmatter ? (parseYamlFlat(yamlText) as Record<string, unknown>) : {};
        const nextMode = input.mode || 'overwrite';
        const toList = (v: unknown): string[] | undefined => {
          if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
          return undefined;
        };

        if (nextMode === 'duplicate') {
          const baseName = String(input.newName || fm.name || existing.name || existing.templateId).trim();
          const created = createTemplate(config, {
            templateId: `${existing.templateId}-copy`,
            name: `${baseName} (副本)`,
            version: 'v1.0',
            precision: typeof fm.precision === 'string' ? fm.precision : existing.precision,
            domain: typeof fm.domain === 'string' ? fm.domain : existing.domain,
            description: typeof fm.description === 'string' ? fm.description : existing.description,
            summaryFocus: typeof fm.summary_focus === 'string' ? fm.summary_focus : existing.summaryFocus,
            searchDirections: toList(fm.search_directions) ?? existing.searchDirections,
            preferredSources: toList(fm.preferred_sources) ?? existing.preferredSources,
            matchKeywords: toList(fm.match_keywords) ?? existing.matchKeywords,
            sourceTypes: toList(fm.source_types) ?? existing.sourceTypes,
            content: body,
            autoSuffix: true,
          });
          await broadcastLibraryChange(orca, getLibraryStats(config), config);
          return {
            ok: true,
            templateId: created.templateId,
            version: created.version,
            copiedFromBundled: true,
            filePath: created.filePath,
            template: created.template,
            message: `已复制为新提示词：${created.templateId}@${created.version}`,
          };
        }

        const updated = updateTemplate(config, {
          templateId: existing.templateId,
          version: existing.version,
          mode: nextMode === 'new_version' ? 'new_version' : 'overwrite',
          newVersion: input.newVersion,
          name: typeof fm.name === 'string' ? fm.name : existing.name,
          precision: typeof fm.precision === 'string' ? fm.precision : existing.precision,
          domain: typeof fm.domain === 'string' ? fm.domain : existing.domain,
          description: typeof fm.description === 'string' ? fm.description : existing.description,
          summaryFocus: typeof fm.summary_focus === 'string' ? fm.summary_focus : existing.summaryFocus,
          searchDirections: toList(fm.search_directions) ?? existing.searchDirections,
          preferredSources: toList(fm.preferred_sources) ?? existing.preferredSources,
          matchKeywords: toList(fm.match_keywords) ?? existing.matchKeywords,
          sourceTypes: toList(fm.source_types) ?? existing.sourceTypes,
          content: body,
          changelog: input.changelog || (nextMode === 'new_version' ? '在中间编辑区存为新版本' : '在中间编辑区保存'),
        });

        if (updated.template?.raw) {
          for (const bridgeRoot of getTrackedBridgeRoots(config)) {
            try {
              updateBridgeMappingSource({
                bridgeRoot,
                oldSourcePath: existing.filePath,
                newSourcePath: updated.filePath,
                templateSource: 'user',
                rawText: updated.template.raw,
              });
            } catch {
              // ignore
            }
          }
        }
        refreshDirWatchers(orca, config);
        await broadcastLibraryChange(orca, getLibraryStats(config), config);
        return {
          ok: true,
          templateId: updated.templateId,
          version: updated.version,
          copiedFromBundled: updated.copiedFromBundled,
          filePath: updated.filePath,
          template: updated.template,
          message: updated.copiedFromBundled
            ? `内置模板已复制到用户目录并保存：${updated.templateId}@${updated.version}`
            : nextMode === 'new_version'
              ? `已存为新版本：${updated.templateId}@${updated.version}`
              : `已保存提示词：${updated.templateId}@${updated.version}`,
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 56: editor.notifyFocused (keeps active-context.json synced when switching open tabs)
  disposables.push(
    handlePanel('editor.notifyFocused', async (input) => {
      if (!input || !input.kind) return { ok: false };
      saveActiveContextSafe(orca, {
        kind: input.kind,
        id: input.id,
        relPath: input.relPath,
        templateId: input.templateId,
        templateVersion: input.templateVersion,
        title: input.title,
        filePath: input.filePath,
      });
      return { ok: true };
    })
  );

  // Panel Request 57: sync.save
  disposables.push(
    handlePanel('sync.save', async (input) => {
      try {
        const { config, configPath } = await resolveRuntimeConfig(orca);
        const nextSync = normalizeSyncConfigShape(input?.syncConfig, config.syncConfig);
        const targetConfigPath = process.env.NODE_TEST_CONTEXT
          ? path.join(os.tmpdir(), `rr-worker-sync-cfg-${process.pid}.json`)
          : configPath || getUserConfigPath();
        const saved = updateStorageConfig(config, { syncConfig: nextSync }, { configPath: targetConfigPath });
        if (input?.clearSyncPassword) {
          saveSyncPassword('', { secretKey: nextSync.secretKey });
        } else if (typeof input?.syncPassword === 'string' && input.syncPassword.trim()) {
          saveSyncPassword(input.syncPassword.trim(), { secretKey: nextSync.secretKey });
        }
        refreshSyncTimer(orca, saved.config);
        await broadcastLibraryChange(orca, getLibraryStats(saved.config), saved.config);
        const pwStatus = getSyncPasswordStatus(saved.config.syncConfig);
        return {
          ok: true,
          syncConfig: saved.config.syncConfig,
          syncPasswordConfigured: pwStatus.configured,
          syncPasswordMasked: pwStatus.masked,
          message: nextSync.enabled
            ? `文件同步配置已保存（${nextSync.intervalMinutes > 0 ? `每 ${nextSync.intervalMinutes} 分钟自动同步` : '手动触发'}）`
            : '文件同步配置已保存（当前未开启定时同步）',
        };
      } catch (err) {
        return { ok: false, code: errorCode(err), message: errorMessage(err) };
      }
    })
  );

  // Panel Request 58: sync.test
  disposables.push(
    handlePanel('sync.test', async (input) => {
      try {
        const { config } = await resolveRuntimeConfig(orca);
        const res = await testSyncConnection(config, input?.syncConfig || {}, {
          passwordOverride: input?.syncPassword || '',
        });
        return res;
      } catch (err) {
        return { ok: false, connected: false, hasRsync: false, message: errorMessage(err) };
      }
    })
  );

  // Panel Request 59: sync.run
  disposables.push(
    handlePanel('sync.run', async (input) => {
      try {
        const { config, configPath } = await resolveRuntimeConfig(orca);
        const targetConfigPath = process.env.NODE_TEST_CONTEXT
          ? undefined
          : configPath || getUserConfigPath();
        const res = await runFileSync(config, input?.syncConfig || {}, {
          configPath: targetConfigPath,
          dryRun: Boolean(input?.dryRun),
          passwordOverride: input?.syncPassword || '',
        });
        if (res.ok && !input?.dryRun) {
          const refreshed = (await resolveRuntimeConfig(orca)).config;
          await broadcastLibraryChange(orca, getLibraryStats(refreshed), refreshed);
        }
        return res;
      } catch (err) {
        return { ok: false, message: errorMessage(err) };
      }
    })
  );

  // Start periodic sync scheduler if configured
  void resolveRuntimeConfig(orca)
    .then(({ config }) => refreshSyncTimer(orca, config))
    .catch(() => {});
}

export function deactivate(): void {
  stopSyncTimer();
  closeDirWatchers();
  trackedBridgeRoots.clear();
  cachedBridgeRoot = '';
  for (const item of disposables) {
    try {
      item.dispose();
    } catch {
      // Ignore cleanup errors during shutdown
    }
  }
  disposables = [];
  activeOrca = null;
}

export function __getActiveWorkerState(): { hasOrca: boolean } {
  return { hasOrca: activeOrca !== null };
}
