export const PLUGIN_ROOT: string;
export const REPO_ROOT: string;
export const DEFAULT_VAULT_ROOT: string;
export const DEFAULT_DIR: string;
export const DEFAULT_CONFIG_PATH: string;
export const USER_CONFIG_PATH: string;

export type ReadStatus = 'unread' | 'reading' | 'read';
export type ReviewStatus = 'pending' | 'reviewed' | 'needs_revision';
export type SourceType = 'paper' | 'blog' | 'comment' | 'screenshot' | 'mixed';
export type AttachmentMode = 'relative' | 'vault-wiki';

export const READ_STATUSES: readonly ReadStatus[];
export const REVIEW_STATUSES: readonly ReviewStatus[];
export const SOURCE_TYPES: readonly SourceType[];

export type SyncDirection = 'push' | 'pull' | 'bidirectional';

export interface WorkspaceHostConfig {
  mode: 'local' | 'remote';
  host: string;
  port: number;
  user: string;
  remotePath: string;
}

export interface FileSyncConfig {
  enabled: boolean;
  direction: SyncDirection;
  intervalMinutes: number;
  remoteHost: string;
  remotePort: number;
  remoteUser: string;
  remotePath: string;
  authType: 'password' | 'key';
  secretKey: string;
  deleteExtra: boolean;
  lastSyncAt: string;
  lastSyncStatus: string;
  lastSyncMessage: string;
}

export interface ResearchConfig {
  vaultRoot: string;
  workspaceHost?: WorkspaceHostConfig;
  syncConfig?: FileSyncConfig;
  outerVaultRoot?: string;
  defaultDir: string;
  scanDirs: string[];
  writableDirs?: string[];
  requireConfirmOnWrite?: boolean;
  draftsDir: string;
  templatesDir: string;
  coreDir: string;
  inboxPath: string;
  sourcesPath?: string;
  attachmentMode: AttachmentMode;
  archiveDirName: string;
  defaultTemplateId: string;
  defaultTemplate?: string;
  defaultTemplateVersion?: string;
  confirmTemplateBeforeRun?: boolean;
  defaultAgent?: 'auto' | 'codex' | 'claude' | 'dsh' | 'antigravity' | string;
}

export type ResearchSourceCategory = 'source' | 'engine';
export interface ResearchSourceCategoryMeta {
  id: ResearchSourceCategory;
  order: number;
  title: string;
  shortTitle: string;
  description: string;
}
export type ResearchStage = 'extract' | 'academic' | 'web_deep' | 'private_custom';
export type SourceKind = 'builtin' | 'mcp' | 'http' | 'site_whitelist' | 'local_dir';
export type SourceTriggerMode = 'always' | 'deep_only' | 'disabled';
export type ResearchDepth = 'standard' | 'deep';
export type SourceAvailabilityStatus = 'ready' | 'needs_key' | 'needs_config' | 'missing_path' | 'disabled';

export interface ResearchStageMeta {
  id: ResearchStage;
  order: number;
  title: string;
  shortTitle: string;
  description: string;
}

export interface ResearchSourceItem {
  id: string;
  name: string;
  category?: ResearchSourceCategory;
  stage: ResearchStage;
  kind: SourceKind;
  builtin: boolean;
  triggerMode: SourceTriggerMode;
  priority: number;
  roleSummary: string;
  setupHint: string;
  envVar: string;
  endpoint: string;
  domains: string[];
  localPath: string;
  readOnlyDirs?: string[];
  resolvedLocalPath?: string;
  availableSubdirs?: string[];
  notes: string;
  status?: SourceAvailabilityStatus;
  statusLabel?: string;
  statusDetail?: string;
  keyConfigured?: boolean;
  keySource?: 'secrets_file' | 'env' | 'none';
  keyMasked?: string;
}

export interface ResearchSourcesSnapshot {
  sourcesPath: string;
  researchDepth: ResearchDepth;
  confirmBeforeSearch: boolean;
  categories?: ResearchSourceCategoryMeta[];
  stages: ResearchStageMeta[];
  sources: ResearchSourceItem[];
  fallbackChains: Record<ResearchStage, string[]>;
  activeSourcesSummary: Record<ResearchStage, Array<{ id: string; name: string; kind: SourceKind }>>;
}

export interface DiscoveredVault {
  id: string;
  name: string;
  path: string;
  open: boolean;
  ts: number;
}

export interface VaultFileEntry {
  relPath: string;
  dir: string;
  fileName: string;
  title: string;
  sizeBytes: number;
  mtimeMs: number;
  hasFrontmatter: boolean;
  isManaged: boolean;
  articleId: string;
}

export interface VaultFileDetail extends VaultFileEntry {
  ok: true;
  filePath: string;
  frontmatter: Record<string, unknown>;
  body: string;
  raw?: string;
  truncated: boolean;
}

export interface VaultSearchMatch {
  relPath: string;
  dir: string;
  fileName: string;
  title: string;
  isManaged: boolean;
  articleId: string;
  score: number;
  mtimeMs: number;
  snippets: Array<{ line: number; text: string }>;
}

export interface VaultDirEntry {
  relDir: string;
  absPath: string;
  exists: boolean;
  isDefault: boolean;
  inScanDirs: boolean;
  writable: boolean;
}

export interface ListVaultDirsResult {
  vaultRoot: string;
  defaultDir: string;
  scanDirs: string[];
  writableDirs: string[];
  requireConfirmOnWrite: boolean;
  dirs: VaultDirEntry[];
}

export interface FrontmatterSplit {
  hasFrontmatter: boolean;
  yamlText: string;
  eol: '\n' | '\r\n';
  closingDelim: string;
  body: string;
}

export interface ArticleRecord {
  id: string;
  filePath: string;
  fileUrl: string;
  markdownLink: string;
  relPath: string;
  storageDir: string;
  isDraft: boolean;
  hasFrontmatter: boolean;
  title: string;
  sourceTitle: string;
  sourceType: SourceType | string;
  sources: string[];
  sourceFingerprint: string;
  ingested: boolean;
  readStatus: ReadStatus;
  reviewStatus: ReviewStatus;
  templateId: string;
  templateVersion: string;
  tags: string[];
  related: string[];
  botChatId: string;
  lastAgentHash: string;
  currentBodyHash: string;
  externalModified: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  mtimeMs: number;
  sizeBytes: number;
}

export interface ArticleDetail extends ArticleRecord {
  raw: string;
  body: string;
  frontmatter: Record<string, unknown>;
}

export interface LibraryFilters {
  ingested?: 'all' | 'true' | 'false' | boolean;
  readStatus?: ReadStatus;
  reviewStatus?: ReviewStatus;
  templateId?: string;
  templateVersion?: string;
  dir?: string;
  query?: string;
  externalModifiedOnly?: boolean;
  includeArchived?: boolean;
}

export interface LibraryStats {
  total: number;
  drafts: number;
  ingested: number;
  unread: number;
  reading: number;
  read: number;
  pendingReview: number;
  reviewed: number;
  needsRevision: number;
  externalModified: number;
  archived: number;
  byTemplate: Record<string, number>;
  byDir: Record<string, number>;
}

export interface AttachmentInput {
  srcPath: string;
  name?: string;
  placeholder?: string;
  alt?: string;
}

export interface CreateDraftPayload {
  id?: string;
  title: string;
  body?: string;
  sourceTitle?: string;
  sourceType?: SourceType | string;
  sources?: string[] | string;
  templateId?: string;
  templateVersion?: string;
  readStatus?: ReadStatus;
  reviewStatus?: ReviewStatus;
  tags?: string[];
  related?: string[];
  botChatId?: string;
  attachments?: AttachmentInput[];
  addUserNotesSection?: boolean;
  keepBoth?: boolean;
  versionSuffix?: string;
}

export interface IngestArticlePayload {
  draftId?: string;
  articlePath?: string;
  id?: string;
  title?: string;
  body?: string;
  sourceTitle?: string;
  sourceType?: SourceType | string;
  sources?: string[] | string;
  templateId?: string;
  templateVersion?: string;
  readStatus?: ReadStatus;
  reviewStatus?: ReviewStatus;
  tags?: string[];
  related?: string[];
  botChatId?: string;
  targetDir?: string;
  dir?: string;
  createSubdir?: boolean;
  allowDuplicate?: boolean;
  keepBoth?: boolean;
  versionSuffix?: string;
  attachmentMode?: AttachmentMode;
  attachments?: AttachmentInput[];
  configPath?: string;
}

export interface OperationResult {
  ok: boolean;
  code?: string;
  message?: string;
  [key: string]: unknown;
}

export interface ProtectedBlock {
  type: 'marker' | 'heading';
  content: string;
}

export interface PendingPatchProposal {
  id: string;
  kind?: 'article' | 'template';
  templateId?: string;
  templateVersion?: string;
  mode?: 'overwrite' | 'new_version';
  newVersion?: string;
  proposedFields?: Record<string, unknown> | null;
  filePath: string;
  baselineHash: string;
  currentHash: string;
  proposedHash: string;
  conflict: boolean;
  protectedBlocked: boolean;
  diff: string;
  summary: string;
  sectionHeading?: string;
  stats: {
    addedLines: number;
    removedLines: number;
    hasChanges: boolean;
  };
  proposedBody: string;
  createdAt: string;
}

export interface PatchProposal extends OperationResult {
  id?: string;
  filePath?: string;
  fileUrl?: string;
  markdownLink?: string;
  baselineHash?: string;
  currentHash?: string;
  proposedHash?: string;
  conflict?: boolean;
  protectedBlocked?: boolean;
  diff?: string;
  summary?: string;
  stats?: {
    addedLines: number;
    removedLines: number;
    hasChanges: boolean;
  };
  proposedBody?: string;
}

export interface LintIssue {
  code: string;
  line: number;
  message: string;
  target?: string;
}

export interface LintResult {
  valid: boolean;
  errors: LintIssue[];
  warnings: LintIssue[];
  stats: {
    formulas: number;
    tables: number;
    images: number;
    mermaidBlocks: number;
    wikilinks: number;
    resolvedWikilinks: number;
    unresolvedWikilinks: number;
  };
}

export interface TemplateMeta {
  templateId: string;
  version: string;
  name: string;
  precision: string;
  domain: string;
  description: string;
  summaryFocus: string;
  searchDirections: string[];
  preferredSources: string[];
  status: string;
  matchKeywords: string[];
  sourceTypes: string[];
  changelog: string;
  filePath: string;
  fileName: string;
  source?: 'user' | 'bundled';
}

export interface TemplateDetail extends TemplateMeta {
  raw: string;
  body: string;
  basePipeline: string;
  personalStyle: string;
  composedPrompt: string;
}

export interface TemplateRecommendation {
  templateId: string;
  version: string;
  name: string;
  score: number;
  reason: string;
  candidates: Array<{
    templateId: string;
    version: string;
    name: string;
    score: number;
    reason: string;
  }>;
}

export interface InboxItem {
  id: string;
  input: string;
  inputType: 'url' | 'comment' | 'pdf' | 'mixed' | string;
  titleHint: string;
  templateId: string;
  targetDir: string;
  status: string;
  articleId: string;
  error: string;
  createdAt: string;
  updatedAt: string;
}

export function expandHomePath(inputPath: string): string;
export function getUserConfigDir(): string;
export function getUserConfigPath(): string;
export function getUserDataDir(): string;
export function getBundledKitDir(): string;
export function resolveDefaultConfigPath(): string;
export function discoverObsidianVaults(): DiscoveredVault[];
export function buildDefaultConfig(): ResearchConfig;
export function loadConfig(configPath?: string, overrides?: Partial<ResearchConfig>): ResearchConfig;
export function saveConfig(configPath: string, nextConfig: Partial<ResearchConfig>): ResearchConfig;
export function updateStorageConfig(
  config: ResearchConfig,
  patch?: Partial<ResearchConfig>,
  options?: { configPath?: string; createVaultIfMissing?: boolean }
): { ok: true; config: ResearchConfig; vaultExists: boolean; configPath: string };
export function assertWithinRoot(targetPath: string, allowedRoots: string | string[]): string;
export function normalizeRelDir(relDir: string): string;
export function listVaultDirs(config: ResearchConfig): ListVaultDirsResult;
export function createVaultDir(
  config: ResearchConfig,
  relDir: string,
  options?: { addToScanDirs?: boolean; configPath?: string }
): { ok: true; relDir: string; absPath: string; scanDirs: string[]; config: ResearchConfig };
export function setDefaultDir(
  config: ResearchConfig,
  relDir: string,
  options?: { addToScanDirs?: boolean; configPath?: string }
): {
  ok: true;
  previousDefaultDir: string;
  defaultDir: string;
  absPath: string;
  scanDirs: string[];
  config: ResearchConfig;
};
export function setDefaultTemplate(
  config: ResearchConfig,
  options: { templateId: string; version?: string; configPath?: string }
): {
  ok: true;
  defaultTemplate: string;
  defaultTemplateId: string;
  defaultTemplateVersion: string;
  config: ResearchConfig;
};
export function toggleScanDir(
  config: ResearchConfig,
  relDir: string,
  enabled: boolean,
  options?: { configPath?: string }
): {
  ok: true;
  relDir: string;
  enabled: boolean;
  scanDirs: string[];
  config: ResearchConfig;
};
export function getObsidianGuardPolicyPath(): string;
export function normalizeWorkspaceHost(
  raw?: Partial<WorkspaceHostConfig>,
  fallback?: Partial<WorkspaceHostConfig>
): WorkspaceHostConfig;
export function normalizeSyncConfigShape(
  raw?: Partial<FileSyncConfig>,
  fallback?: Partial<FileSyncConfig>
): FileSyncConfig;
export function detectOuterObsidianRoot(workspaceRoot: string, explicitOuter?: string): string;
export function listLocalSourceDirs(rootPath: string): string[];
export function resolveLocalVaultSourceScope(
  config: ResearchConfig,
  sourceItem?: Partial<ResearchSourceItem> | null
): { rootPath: string; readOnlyDirs: string[]; availableSubdirs: string[] };
export function getSyncPasswordStatus(
  syncCfg?: Partial<FileSyncConfig>,
  options?: { secretsPath?: string }
): { secretKey: string; configured: boolean; masked: string; source: string };
export function saveSyncPassword(
  password: string,
  options?: { secretKey?: string; secretsPath?: string }
): { ok: boolean; envVar: string; configured: boolean; masked: string; secretsPath: string };
export function testSyncConnection(
  config: ResearchConfig,
  overrideSync?: Partial<FileSyncConfig>,
  options?: { passwordOverride?: string; secretsPath?: string }
): Promise<{
  ok: boolean;
  connected: boolean;
  hasRsync: boolean;
  pathExists?: boolean;
  remoteUser?: string;
  remoteHostName?: string;
  diskFree?: string;
  hasRootAutodl?: boolean;
  hasSlashAutodl?: boolean;
  latencyMs: number;
  message: string;
}>;
export function runFileSync(
  config: ResearchConfig,
  overrideSync?: Partial<FileSyncConfig>,
  options?: { configPath?: string; dryRun?: boolean; passwordOverride?: string; secretsPath?: string }
): Promise<{
  ok: boolean;
  dryRun: boolean;
  direction: SyncDirection;
  changedCount: number;
  changes: string[];
  elapsedMs: number;
  lastSyncAt: string;
  syncConfig: FileSyncConfig;
  message: string;
}>;
export function isDirWritable(config: ResearchConfig, relDir: string): boolean;
export function syncObsidianGuardPolicy(
  config: ResearchConfig,
  options?: { policyPath?: string }
): { synced: boolean; skipped?: boolean; policyPath: string; error?: string };
export function toggleWritableDir(
  config: ResearchConfig,
  relDir: string,
  enabled: boolean,
  options?: { configPath?: string; policyPath?: string }
): {
  ok: true;
  relDir: string;
  writable: boolean;
  writableDirs: string[];
  requireConfirmOnWrite: boolean;
  policySynced: boolean;
  policyPath: string;
  config: ResearchConfig;
};
export function setRequireConfirmOnWrite(
  config: ResearchConfig,
  enabled: boolean,
  options?: { configPath?: string; policyPath?: string }
): {
  ok: true;
  requireConfirmOnWrite: boolean;
  writableDirs: string[];
  policySynced: boolean;
  policyPath: string;
  config: ResearchConfig;
};

export function splitFrontmatter(raw: string): FrontmatterSplit;
export function parseYamlFlat(yamlText: string): Record<string, unknown>;
export function serializeFrontmatter(obj: Record<string, unknown>): string;
export function computeBodyHash(body: string): string;
export function updateFrontmatterLossless(raw: string, updates: Record<string, unknown>): string;

export function normalizeSourceUrl(input: string): string;
export function extractTitleFromBody(body: string, filePath?: string): string;
export function scanLibrary(config: ResearchConfig, filters?: LibraryFilters): ArticleRecord[];
export function getArticleById(
  config: ResearchConfig,
  id: string,
  options?: { includeBody?: boolean; includeArchived?: boolean }
): ArticleDetail | null;
export function getLibraryStats(config: ResearchConfig): LibraryStats;
export function findDuplicateBySource(
  config: ResearchConfig,
  sourceUrlOrFingerprint: string,
  options?: { excludeId?: string; includeArchived?: boolean }
): ArticleRecord | null;
export function listVaultFiles(
  config: ResearchConfig,
  options?: { dir?: string; recursive?: boolean; query?: string; limit?: number }
): { vaultRoot: string; files: VaultFileEntry[]; total: number; truncated: boolean };
export function readVaultFile(
  config: ResearchConfig,
  relPath: string,
  options?: { maxChars?: number }
): VaultFileDetail;
export function searchVaultFiles(
  config: ResearchConfig,
  options: { query: string; dir?: string; limit?: number; maxSnippetChars?: number }
): { ok: true; query: string; matches: VaultSearchMatch[] };

export function generateArticleId(date?: Date): string;
export function toFileUrl(absPath: string): string;
export function buildMarkdownFileLink(title: string, absPath: string): string;
export function computeSourceFingerprint(sources: string[] | string, title?: string): string;
export function sanitizeFileName(title: string): string;
export function atomicWriteFile(filePath: string, content: string): string;
export function ensureUserNotesSection(body: string): string;
export function createDraft(
  config: ResearchConfig,
  payload: CreateDraftPayload
): OperationResult & {
  id?: string;
  filePath?: string;
  fileUrl?: string;
  markdownLink?: string;
  attachmentCount?: number;
  updatedExistingDraft?: boolean;
  replacedOldPath?: string | null;
  article?: ArticleRecord | null;
  existing?: ArticleRecord;
};
export interface PartialSourceOverlapItem {
  articleId: string;
  title: string;
  relPath: string;
  overlappedUrls: string[];
}

export function ingestArticle(
  config: ResearchConfig,
  payload: IngestArticlePayload
): OperationResult & {
  id?: string;
  error?: string;
  filePath?: string;
  fileUrl?: string;
  markdownLink?: string;
  relPath?: string;
  targetDir?: string;
  attachmentMode?: AttachmentMode;
  attachmentCount?: number;
  draftArchivedPath?: string | null;
  cleanedDraftPaths?: string[];
  article?: ArticleRecord | null;
  existing?: ArticleRecord;
  duplicateArticleId?: string;
  duplicateTitle?: string;
  duplicateRelPath?: string;
  overlappedUrls?: string[];
  warnings?: string[];
  partialSourceOverlap?: PartialSourceOverlapItem[];
};
export function saveUserDirectEdit(
  config: ResearchConfig,
  payload: { id: string; body: string }
): OperationResult & { id?: string; filePath?: string; fileUrl?: string; markdownLink?: string; lastAgentHash?: string; article?: ArticleRecord | null };
export function setArticleStatus(
  config: ResearchConfig,
  payload: {
    id: string;
    readStatus?: ReadStatus;
    reviewStatus?: ReviewStatus;
    botChatId?: string;
    tags?: string[];
  }
): OperationResult & { id?: string; filePath?: string; fileUrl?: string; markdownLink?: string; article?: ArticleRecord | null };
export function archiveArticle(
  config: ResearchConfig,
  payload: { id: string }
): OperationResult & {
  id?: string;
  oldPath?: string;
  filePath?: string;
  fileUrl?: string;
  markdownLink?: string;
  archived?: boolean;
  article?: ArticleRecord | null;
};
export function renameDraft(
  config: ResearchConfig,
  payload: { id: string; newTitle: string }
): OperationResult & {
  id?: string;
  oldPath?: string;
  filePath?: string;
  fileUrl?: string;
  markdownLink?: string;
  title?: string;
  article?: ArticleRecord | null;
};
export function saveVaultFileDirect(
  config: ResearchConfig,
  payload: { relPath: string; body: string }
): OperationResult & {
  relPath?: string;
  filePath?: string;
  isManaged?: boolean;
  mtimeMs?: number;
};
export function adoptVaultFile(
  config: ResearchConfig,
  payload: {
    relPath: string;
    readStatus?: ReadStatus;
    reviewStatus?: ReviewStatus;
    addToScanDirs?: boolean;
    configPath?: string;
  }
): OperationResult & {
  alreadyManaged?: boolean;
  id?: string;
  relPath?: string;
  filePath?: string;
  dir?: string;
  article?: ArticleRecord | null;
  scanDirs?: string[];
};

export function createUnifiedDiff(oldText: string, newText: string, label?: string, context?: number): string;
export function extractProtectedBlocks(body: string): ProtectedBlock[];
export function detectProtectedUserNotesViolation(oldBody: string, newBody: string): boolean;
export function replaceMarkdownSection(
  body: string,
  sectionHeading: string,
  replacementSection: string
): { found: boolean; heading?: string; startLine?: number; endLine?: number; body: string };
export function proposeLocalPatch(
  config: ResearchConfig,
  payload: {
    id: string;
    sectionHeading?: string;
    replacementSection?: string;
    newBody?: string;
    persistProposal?: boolean;
  }
): PatchProposal;
export function savePendingProposal(
  config: ResearchConfig,
  proposal: Partial<PendingPatchProposal> & { id: string }
): PendingPatchProposal | null;
export function listPendingProposals(config: ResearchConfig): Record<string, PendingPatchProposal>;
export function getPendingProposal(
  config: ResearchConfig,
  articleId: string
): PendingPatchProposal | null;
export function clearPendingProposal(config: ResearchConfig, articleId: string): boolean;
export function applyLocalPatch(
  config: ResearchConfig,
  payload: {
    id: string;
    sectionHeading?: string;
    replacementSection?: string;
    newBody?: string;
    confirmConflict?: boolean;
    allowUserNotesEdit?: boolean;
  }
): PatchProposal;

export function lintMarkdown(
  raw: string,
  options?: { baseDir?: string; vaultRoot?: string }
): LintResult;

export function listTemplates(config: ResearchConfig): TemplateMeta[];
export function getTemplate(
  config: ResearchConfig,
  templateId: string,
  version?: string
): TemplateDetail | null;
export function recommendTemplate(
  config: ResearchConfig,
  payload?: { title?: string; url?: string; sourceType?: string; text?: string }
): TemplateRecommendation;
export function nextMinorVersion(version?: string): string;
export function createTemplate(
  config: ResearchConfig,
  payload: {
    templateId: string;
    version?: string;
    name: string;
    precision?: string;
    domain?: string;
    description?: string;
    summaryFocus?: string;
    searchDirections?: string[];
    preferredSources?: string[];
    matchKeywords?: string[];
    sourceTypes?: string[];
    content?: string;
    changelog?: string;
    autoSuffix?: boolean;
  }
): {
  ok: true;
  templateId: string;
  version: string;
  name?: string;
  autoSuffixed?: boolean;
  originalTemplateId?: string;
  originalName?: string;
  filePath: string;
  template: TemplateDetail | null;
};
export function updateTemplate(
  config: ResearchConfig,
  payload: {
    templateId: string;
    version?: string;
    mode?: 'overwrite' | 'new_version';
    newVersion?: string;
    name?: string;
    precision?: string;
    domain?: string;
    description?: string;
    summaryFocus?: string;
    searchDirections?: string[];
    preferredSources?: string[];
    matchKeywords?: string[];
    sourceTypes?: string[];
    content?: string;
    changelog?: string;
  }
): {
  ok: true;
  mode: 'overwrite' | 'new_version';
  copiedFromBundled: boolean;
  templateId: string;
  version: string;
  filePath: string;
  diff: string;
  template: TemplateDetail | null;
};
export function setTemplateStatus(
  config: ResearchConfig,
  templateId: string,
  version: string | undefined,
  status: 'active' | 'archived'
): {
  ok: true;
  templateId: string;
  version: string;
  status: 'active' | 'archived';
  filePath: string;
  template: TemplateDetail | null;
};
export function createTemplateVersion(
  config: ResearchConfig,
  payload: {
    templateId: string;
    baseVersion?: string;
    newVersion: string;
    changelog?: string;
    content?: string;
    name?: string;
    precision?: string;
    domain?: string;
    description?: string;
    summaryFocus?: string;
    searchDirections?: string[];
    preferredSources?: string[];
    matchKeywords?: string[];
    sourceTypes?: string[];
  }
): { ok: true; templateId: string; version: string; filePath: string; template: TemplateDetail | null };

export const SOURCE_CATEGORIES: readonly ResearchSourceCategory[];
export const CATEGORY_META: readonly ResearchSourceCategoryMeta[];
export const SOURCE_STAGES: readonly ResearchStage[];
export const STAGE_META: readonly ResearchStageMeta[];
export interface ActiveEditorContext {
  version?: number;
  kind: 'article' | 'vault-note' | 'template' | string;
  id?: string;
  relPath?: string;
  templateId?: string;
  templateVersion?: string;
  title?: string;
  filePath?: string;
  fileUrl?: string;
  markdownLink?: string;
  updatedAt?: string;
  ingested?: boolean;
  readStatus?: ReadStatus;
  reviewStatus?: ReviewStatus;
}
export interface ActiveContextOptions {
  contextPath?: string;
  configPath?: string;
  clearStale?: boolean;
}
export function resolveActiveContextPath(options?: ActiveContextOptions): string;
export function getActiveContextPath(options?: ActiveContextOptions): string;
export function saveActiveEditorContext(
  payload: Omit<ActiveEditorContext, 'version'>,
  options?: ActiveContextOptions
): { ok: boolean; context?: ActiveEditorContext; contextPath?: string; message?: string };
export function loadActiveEditorContext(options?: ActiveContextOptions): ActiveEditorContext | null;
export function clearActiveEditorContext(
  options?: ActiveContextOptions
): { ok: true; cleared: boolean; contextPath: string };
export function resolveValidActiveContext(
  config: ResearchConfig,
  options?: ActiveContextOptions
): { activeContext: ActiveEditorContext | null; staleCleared: boolean; staleReason?: string };
export function searchHfPapers(options?: {
  query?: string;
  limit?: number;
  timeoutMs?: number;
}): Promise<{ ok: boolean; query?: string; papers: Array<Record<string, unknown>>; message?: string }>;
export function searchGitHub(options: {
  query: string;
  type?: 'repositories' | 'issues';
  limit?: number;
  timeoutMs?: number;
}): Promise<{ ok: boolean; type?: string; query?: string; totalCount?: number; items: Array<Record<string, unknown>>; message?: string }>;
export function searchHackerNews(options: {
  query: string;
  tags?: string;
  limit?: number;
  timeoutMs?: number;
}): Promise<{ ok: boolean; query?: string; hits: Array<Record<string, unknown>>; message?: string }>;
export function searchWikipedia(options: {
  query: string;
  lang?: 'zh' | 'en';
  limit?: number;
  timeoutMs?: number;
}): Promise<{ ok: boolean; lang?: string; query?: string; pages: Array<Record<string, unknown>>; message?: string }>;
export function getUserSourcesPath(config?: Partial<ResearchConfig>): string;
export function getUserSecretsPath(): string;
export function maskSecret(value: string): string;
export function setUserSecret(
  envVar: string,
  value: string | null | undefined,
  options?: { secretsPath?: string }
): { ok: true; envVar: string; configured: boolean; masked: string; secretsPath: string };
export function deleteUserSecret(
  envVar: string,
  options?: { secretsPath?: string }
): { ok: true; envVar: string; configured: boolean; masked: string; secretsPath: string };
export function resolveSecret(
  envVar: string,
  options?: { env?: Record<string, string | undefined>; secretsPath?: string }
): { value: string; configured: boolean; source: 'secrets_file' | 'env' | 'none'; masked: string };
export function listSourcesWithStatus(
  config: ResearchConfig,
  options?: {
    sourcesPath?: string;
    secretsPath?: string;
    stage?: ResearchStage;
    env?: Record<string, string | undefined>;
  }
): ResearchSourcesSnapshot;
export function upsertSource(
  config: ResearchConfig,
  input: Partial<ResearchSourceItem>,
  options?: { sourcesPath?: string }
): { ok: true; source: ResearchSourceItem; snapshot: ResearchSourcesSnapshot };
export function deleteSource(
  config: ResearchConfig,
  id: string,
  options?: { sourcesPath?: string }
): { ok: true; deletedId: string; snapshot: ResearchSourcesSnapshot };
export function updateResearchSettings(
  config: ResearchConfig,
  input: { researchDepth?: ResearchDepth; confirmBeforeSearch?: boolean },
  options?: { sourcesPath?: string }
): {
  ok: true;
  researchDepth: ResearchDepth;
  confirmBeforeSearch: boolean;
  snapshot: ResearchSourcesSnapshot;
};
export function testSourceConnectivity(
  config: ResearchConfig,
  sourceId: string,
  options?: {
    sourcesPath?: string;
    secretsPath?: string;
    timeoutMs?: number;
    env?: Record<string, string | undefined>;
  }
): Promise<{ ok: boolean; sourceId: string; latencyMs: number; message: string }>;
export function diffTemplateVersions(
  config: ResearchConfig,
  templateId: string,
  fromVersion: string,
  toVersion: string
): OperationResult & {
  templateId?: string;
  fromVersion?: string;
  toVersion?: string;
  diff?: string;
};

export function listInbox(config: ResearchConfig, options?: { status?: string }): InboxItem[];
export function enqueueInboxItem(
  config: ResearchConfig,
  payload: {
    input: string;
    inputType?: string;
    titleHint?: string;
    templateId?: string;
    targetDir?: string;
  }
): OperationResult & { item?: InboxItem; existing?: InboxItem };
export function updateInboxItem(
  config: ResearchConfig,
  itemId: string,
  patch: Partial<Pick<InboxItem, 'status' | 'articleId' | 'error' | 'templateId' | 'targetDir' | 'titleHint'>>
): OperationResult & { item?: InboxItem };
export function removeInboxItem(
  config: ResearchConfig,
  itemId: string
): OperationResult & { removed?: InboxItem };

export function setConfirmTemplateBeforeRun(
  config: ResearchConfig,
  enabled: boolean,
  options?: { configPath?: string }
): { ok: true; confirmTemplateBeforeRun: boolean; config: ResearchConfig };

export function readVaultBinaryAsset(
  config: ResearchConfig,
  payload: { target: string; baseFilePath?: string; maxBytes?: number }
): {
  ok: boolean;
  code?: string;
  message?: string;
  mimeType?: string;
  dataUrl?: string;
  relPath?: string;
  sizeBytes?: number;
};

export function getTemplateProposalKey(templateId: string, version: string): string;
export function proposeTemplatePatch(
  config: ResearchConfig,
  payload: {
    templateId: string;
    version?: string;
    sectionHeading?: string;
    replacementSection?: string;
    content?: string;
    mode?: 'overwrite' | 'new_version';
    newVersion?: string;
    name?: string;
    precision?: string;
    domain?: string;
    description?: string;
    summaryFocus?: string;
    searchDirections?: string[];
    preferredSources?: string[];
    matchKeywords?: string[];
    sourceTypes?: string[];
    changelog?: string;
    persistProposal?: boolean;
  }
): OperationResult & Partial<PendingPatchProposal>;
export function applyTemplateProposal(
  config: ResearchConfig,
  payload: { templateId: string; version?: string; mode?: 'overwrite' | 'new_version'; newVersion?: string }
): OperationResult & {
  templateId?: string;
  version?: string;
  mode?: 'overwrite' | 'new_version';
  diff?: string;
  proposalKey?: string;
  template?: TemplateDetail | null;
};
export function rejectTemplateProposal(
  config: ResearchConfig,
  payload: { templateId: string; version: string }
): { ok: true; proposalKey: string; cleared: boolean; message: string };

export const BRIDGE_DIR_NAME: string;
export interface BridgeEntry {
  bridgePath: string;
  sourcePath: string;
  kind: 'article' | 'vault-note' | 'template';
  articleId: string;
  relPath: string;
  templateId: string;
  templateVersion: string;
  templateSource: string;
  title: string;
  lastSyncedHash: string;
  updatedAt: string;
}
export function getBridgeDir(bridgeRoot: string): string;
export function getBridgeMapPath(bridgeRoot: string): string;
export function loadBridgeMap(bridgeRoot: string): { version: 1; entries: Record<string, BridgeEntry> };
export function saveBridgeMap(
  bridgeRoot: string,
  mapObj: { version?: number; entries: Record<string, BridgeEntry> }
): void;
export function isBridgeFile(bridgeRoot: string, filePath: string): boolean;
export function ensureBridgeFile(options: {
  bridgeRoot: string;
  sourcePath: string;
  kind: 'article' | 'vault-note' | 'template';
  meta?: {
    articleId?: string;
    relPath?: string;
    templateId?: string;
    templateVersion?: string;
    templateSource?: string;
    title?: string;
  };
}): { bridgePath: string; entry: BridgeEntry; sourceHash: string };
export function syncBridgeToSource(options: {
  bridgeRoot: string;
  bridgePath: string;
  config: ResearchConfig;
}): {
  ok: boolean;
  changed?: boolean;
  skipped?: boolean;
  reason?: string;
  code?: string;
  entry?: BridgeEntry;
  sourcePath?: string;
  copiedFromBundled?: boolean;
};
export function syncSourceToBridge(options: {
  bridgeRoot: string;
  sourcePath: string;
}): { ok: boolean; updatedCount: number };
export function updateBridgeMappingSource(options: {
  bridgeRoot: string;
  oldSourcePath: string;
  newSourcePath: string;
  templateSource?: string;
  rawText?: string;
}): { ok: boolean; changed: boolean };
export function lookupBridgeEntry(options: {
  bridgeRoot: string;
  bridgePath?: string;
  rawText?: string;
}): BridgeEntry | null;
export function cleanupBridgeFiles(options: {
  bridgeRoot: string;
  maxAgeMs?: number;
}): { ok: boolean; removed: number };

export function renderMermaidDiagram(
  code: string,
  options?: { theme?: 'dark' | 'light' }
): Promise<{ ok: boolean; svg?: string; cached?: boolean; message?: string }>;

export interface NumberedSectionItem {
  code: string;
  level: 2 | 3;
  text: string;
  headingLine: string;
  startLine: number;
}
export function listNumberedSections(body: string): NumberedSectionItem[];
export function resolveSectionHeadingByCode(
  body: string,
  query: string
): NumberedSectionItem | null;
export function renderChatVisualHtml(options?: {
  title?: string;
  subtitle?: string;
  kind?: 'article' | 'vault-note' | 'template';
  ingested?: boolean;
  badges?: Array<{ label: string; tone?: 'default' | 'primary' | 'ok' | 'warn' }>;
  body?: string;
  defaultDir?: string;
  sections?: NumberedSectionItem[];
  katexRender?: ((expr: string, opts?: Record<string, unknown>) => string) | null;
  mermaidSvgs?: Record<string, { dark?: string; light?: string }> | null;
}): string;
export function renderWorkbenchVisualHtml(options?: {
  title?: string;
  stats?: LibraryStats;
  drafts?: ArticleRecord[];
  recentIngested?: ArticleRecord[];
  templates?: TemplateMeta[];
  defaultTemplateId?: string;
  defaultTemplateVersion?: string;
  sourcesSnapshot?: ResearchSourcesSnapshot | null;
  defaultDir?: string;
  pendingProposalIds?: string[];
}): string;
export function writeChatVisualFile(
  config: ResearchConfig,
  payload?: {
    view?: 'document' | 'workbench';
    id?: string;
    relPath?: string;
    templateId?: string;
    templateVersion?: string;
    scratchDir?: string;
    title?: string;
    pendingProposalIds?: string[];
  }
): Promise<{
  ok: boolean;
  skipped?: boolean;
  code?: string;
  message?: string;
  kind?: 'article' | 'vault-note' | 'template' | 'workbench';
  targetId?: string;
  title?: string;
  fileName?: string;
  filePath?: string;
  directive?: string;
  sections?: Array<{ code: string; level: 2 | 3; text: string }>;
  stats?: LibraryStats;
  draftCount?: number;
  templateCount?: number;
  byteLength?: number;
}>;
export function appendUserNote(
  config: ResearchConfig,
  payload: { id: string; noteText: string; quote?: string }
): {
  ok: boolean;
  code?: string;
  message?: string;
  id?: string;
  filePath?: string;
  fileUrl?: string;
  markdownLink?: string;
  appendedLine?: string;
  lastAgentHash?: string;
};
