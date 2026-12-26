import type {
  ArticleRecord,
  AttachmentMode,
  DiscoveredVault,
  FileSyncConfig,
  InboxItem,
  LibraryStats,
  LintResult,
  PendingPatchProposal,
  ReadStatus,
  ResearchDepth,
  ResearchSourceCategory,
  ResearchSourceCategoryMeta,
  ResearchSourceItem,
  ResearchSourcesSnapshot,
  ResearchStage,
  ReviewStatus,
  SourceAvailabilityStatus,
  SourceKind,
  SourceTriggerMode,
  SyncDirection,
  TemplateDetail,
  TemplateMeta,
  VaultDirEntry,
  VaultFileEntry,
  WorkspaceHostConfig,
} from './core/index.mjs';

export type {
  ArticleRecord,
  AttachmentMode,
  DiscoveredVault,
  FileSyncConfig,
  InboxItem,
  LibraryStats,
  LintResult,
  PendingPatchProposal,
  ReadStatus,
  ResearchDepth,
  ResearchSourceCategory,
  ResearchSourceCategoryMeta,
  ResearchSourceItem,
  ResearchSourcesSnapshot,
  ResearchStage,
  ReviewStatus,
  SourceAvailabilityStatus,
  SourceKind,
  SourceTriggerMode,
  SyncDirection,
  TemplateDetail,
  TemplateMeta,
  VaultDirEntry,
  VaultFileEntry,
  WorkspaceHostConfig,
};

export interface TemplateListItem extends TemplateMeta {
  articleCount: number;
}

export interface AutomationSummary {
  id: string;
  name: string;
  agent: string;
  schedule: string | null;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  createdByThisPlugin: boolean;
}

export interface SnapshotConfig {
  vaultRoot: string;
  workspaceHost: WorkspaceHostConfig;
  syncConfig: FileSyncConfig;
  syncPasswordConfigured: boolean;
  syncPasswordMasked: string;
  defaultDir: string;
  scanDirs: string[];
  writableDirs: string[];
  requireConfirmOnWrite: boolean;
  guardPolicyPath: string;
  draftsDir: string;
  templatesDir: string;
  inboxPath: string;
  attachmentMode: AttachmentMode;
  defaultTemplate: string;
  defaultTemplateVersion: string;
  confirmTemplateBeforeRun: boolean;
  defaultAgent: string;
}

export interface LibrarySnapshot {
  articles: ArticleRecord[];
  stats: LibraryStats;
  dirs: VaultDirEntry[];
  vaultFiles: VaultFileEntry[];
  discoveredVaults: DiscoveredVault[];
  vaultExists: boolean;
  configPath: string;
  templates: TemplateListItem[];
  inbox: InboxItem[];
  automations: AutomationSummary[];
  pendingProposals: Record<string, PendingPatchProposal>;
  sourcesSnapshot: ResearchSourcesSnapshot;
  config: SnapshotConfig;
}

export interface SetStatusInput {
  id: string;
  readStatus?: ReadStatus;
  reviewStatus?: ReviewStatus;
  botChatId?: string;
}

export interface SetStatusOutput {
  ok: boolean;
  code?: string;
  message?: string;
  article?: ArticleRecord | null;
  stats: LibraryStats;
}

export interface PartialSourceOverlapItem {
  articleId: string;
  title: string;
  relPath: string;
  overlappedUrls: string[];
}

export interface IngestInput {
  draftId?: string;
  title?: string;
  sourceTitle?: string;
  sourceType?: string;
  sources?: string[];
  templateId?: string;
  body?: string;
  targetDir?: string;
  createSubdir?: boolean;
  allowDuplicate?: boolean;
  keepBoth?: boolean;
  versionSuffix?: string;
}

export interface IngestOutput {
  ok: boolean;
  code?: string;
  message?: string;
  error?: string;
  article?: ArticleRecord | null;
  filePath?: string;
  fileUrl?: string;
  markdownLink?: string;
  existing?: ArticleRecord;
  duplicateArticleId?: string;
  duplicateTitle?: string;
  duplicateRelPath?: string;
  overlappedUrls?: string[];
  warnings?: string[];
  partialSourceOverlap?: PartialSourceOverlapItem[];
}

export type IngestResult = IngestOutput;

export interface ArchiveInput {
  id: string;
}

export interface ArchiveOutput {
  ok: boolean;
  id: string;
  code?: string;
  message?: string;
  archivedPath?: string;
}

export interface LintInput {
  id: string;
}

export interface LintOutput {
  ok: boolean;
  id: string;
  code?: string;
  message?: string;
  lint?: LintResult;
}

export interface LaunchReviewInput {
  id: string;
  focus?: string;
  sectionHeading?: string;
  instruction?: string;
  preferNewChat?: boolean;
}

export interface LaunchReviewOutput {
  ok: boolean;
  route?: 'bot-chat' | 'agent-launch' | 'skipped' | 'none';
  botName?: string;
  chatId?: string;
  terminalId?: string;
  message: string;
}

export interface OpenReviewEditorInput {
  id: string;
}

export interface OpenReviewEditorOutput {
  ok: boolean;
  mode: 'custom-editor' | 'editor' | 'system' | 'skipped' | 'none';
  path?: string;
  message: string;
}

export interface ArticleSectionItem {
  level: number;
  heading: string;
  line: number;
}

export interface ArticleListSectionsInput {
  id: string;
}

export interface ArticleListSectionsOutput {
  ok: boolean;
  id: string;
  sections: ArticleSectionItem[];
  message?: string;
}

export interface ArticleRefineSelectionInput {
  id?: string;
  title?: string;
  selectedText: string;
  instruction: string;
  surroundingContext?: string;
  sectionHeading?: string;
}

export interface ArticleRefineSelectionOutput {
  ok: boolean;
  route: 'bot-chat' | 'agent-launch' | 'skipped' | 'none';
  botName?: string;
  chatId?: string;
  terminalId?: string;
  message: string;
}

export interface OpenInObsidianInput {
  id?: string;
  relDir?: string;
  relPath?: string;
}

export interface OpenInObsidianOutput {
  ok: boolean;
  uri: string;
  launched: boolean;
  message: string;
}

export interface InboxEnqueueInput {
  input: string;
  inputType?: string;
  titleHint?: string;
  templateId?: string;
  targetDir?: string;
}

export interface InboxEnqueueOutput {
  ok: boolean;
  code?: string;
  message?: string;
  item?: InboxItem;
  existing?: InboxItem;
}

export interface InboxRemoveInput {
  itemId: string;
}

export interface InboxRemoveOutput {
  ok: boolean;
  code?: string;
  message?: string;
}

export interface InboxLaunchSingleInput {
  input: string;
  templateId?: string;
  targetDir?: string;
  titleHint?: string;
}

export interface InboxLaunchSingleOutput {
  ok: boolean;
  terminalId?: string;
  message: string;
}

export interface AutomationCreateBatchInput {
  name?: string;
  schedule?: string;
  agent?: string;
}

export interface AutomationCreateBatchOutput {
  ok: boolean;
  automationId?: string;
  message: string;
}

export interface TemplateCreateVersionInput {
  templateId: string;
  baseVersion?: string;
  newVersion: string;
  changelog?: string;
  description?: string;
}

export interface TemplateCreateVersionOutput {
  ok: boolean;
  code?: string;
  message?: string;
  templateId?: string;
  version?: string;
  filePath?: string;
}

export interface TemplateOpenFileInput {
  templateId: string;
  version?: string;
}

export interface TemplateOpenFileOutput {
  ok: boolean;
  path?: string;
  mode?: 'editor' | 'system' | 'skipped' | 'none';
  message: string;
}

export interface DirsCreateInput {
  relDir: string;
  addToScanDirs?: boolean;
}

export interface DirsCreateOutput {
  ok: boolean;
  code?: string;
  message?: string;
  relDir?: string;
  absPath?: string;
  scanDirs?: string[];
}

export interface DirsSetDefaultInput {
  relDir: string;
  addToScanDirs?: boolean;
}

export interface DirsSetDefaultOutput {
  ok: boolean;
  code?: string;
  message?: string;
  previousDefaultDir?: string;
  defaultDir?: string;
  scanDirs?: string[];
}

export interface ArticleGetPreviewInput {
  id: string;
}

export interface ArticleGetPreviewOutput {
  ok: boolean;
  id: string;
  title?: string;
  filePath?: string;
  markdown?: string;
  truncated?: boolean;
  message?: string;
}

export interface ArticleOpenInOrcaInput {
  id: string;
}

export interface ArticleOpenInOrcaOutput {
  ok: boolean;
  mode: 'editor' | 'system' | 'none' | 'skipped';
  path?: string;
  message: string;
}

export interface TemplateSetDefaultInput {
  templateId: string;
  version?: string;
}

export interface TemplateSetDefaultOutput {
  ok: boolean;
  code?: string;
  defaultTemplate?: string;
  defaultTemplateVersion?: string;
  message: string;
}

export interface DirsToggleScanInput {
  relDir: string;
  enabled: boolean;
}

export interface DirsToggleScanOutput {
  ok: boolean;
  code?: string;
  relDir?: string;
  enabled?: boolean;
  scanDirs?: string[];
  message: string;
}

export interface DirsToggleWritableInput {
  relDir: string;
  writable: boolean;
}

export interface DirsToggleWritableOutput {
  ok: boolean;
  code?: string;
  relDir?: string;
  writable?: boolean;
  writableDirs?: string[];
  requireConfirmOnWrite?: boolean;
  policySynced?: boolean;
  message: string;
}

export interface ConfigSetRequireConfirmInput {
  enabled: boolean;
}

export interface ConfigSetRequireConfirmOutput {
  ok: boolean;
  code?: string;
  requireConfirmOnWrite?: boolean;
  writableDirs?: string[];
  policySynced?: boolean;
  message: string;
}

export interface ArticleGetFullInput {
  id: string;
}

export interface ArticleGetFullOutput {
  ok: boolean;
  id: string;
  article?: ArticleRecord | null;
  body?: string;
  sections?: ArticleSectionItem[];
  pendingProposal?: PendingPatchProposal | null;
  message?: string;
}

export interface ArticleSaveBodyInput {
  id: string;
  body: string;
}

export interface ArticleSaveBodyOutput {
  ok: boolean;
  id: string;
  code?: string;
  article?: ArticleRecord | null;
  lastAgentHash?: string;
  message?: string;
}

export interface ArticleAcceptProposalInput {
  id: string;
  confirmConflict?: boolean;
}

export interface ArticleAcceptProposalOutput {
  ok: boolean;
  id: string;
  code?: string;
  message: string;
  article?: ArticleRecord | null;
}

export interface ArticleRejectProposalInput {
  id: string;
}

export interface ArticleRejectProposalOutput {
  ok: boolean;
  id: string;
  message: string;
}

export interface VaultReadFileInput {
  relPath: string;
}

export interface VaultReadFileOutput {
  ok: boolean;
  kind?: 'managed' | 'vault-note';
  relPath: string;
  filePath?: string;
  dir?: string;
  title?: string;
  hasFrontmatter?: boolean;
  body?: string;
  sections?: ArticleSectionItem[];
  mtimeMs?: number;
  article?: ArticleRecord | null;
  pendingProposal?: PendingPatchProposal | null;
  code?: string;
  message?: string;
}

export interface VaultSaveFileInput {
  relPath: string;
  body: string;
}

export interface VaultSaveFileOutput {
  ok: boolean;
  relPath: string;
  isManaged?: boolean;
  mtimeMs?: number;
  code?: string;
  message?: string;
}

export interface VaultSendToBotInput {
  relPath: string;
  title?: string;
  selectedText?: string;
  sectionHeading?: string;
  surroundingContext?: string;
  instruction?: string;
}

export interface VaultSendToBotOutput {
  ok: boolean;
  route: 'bot-chat' | 'agent-launch' | 'skipped' | 'none';
  botName?: string;
  chatId?: string;
  terminalId?: string;
  message: string;
}

export interface VaultAdoptInput {
  relPath: string;
}

export interface VaultAdoptOutput {
  ok: boolean;
  alreadyManaged?: boolean;
  id?: string;
  relPath: string;
  article?: ArticleRecord | null;
  scanDirs?: string[];
  code?: string;
  message?: string;
}

export interface ConfigUpdateStorageInput {
  vaultRoot?: string;
  workspaceHost?: Partial<WorkspaceHostConfig>;
  syncConfig?: Partial<FileSyncConfig>;
  syncPassword?: string;
  clearSyncPassword?: boolean;
  defaultDir?: string;
  draftsDir?: string;
  templatesDir?: string;
  inboxPath?: string;
  attachmentMode?: AttachmentMode;
  defaultAgent?: string;
  createVaultIfMissing?: boolean;
}

export interface ConfigUpdateStorageOutput {
  ok: boolean;
  config?: SnapshotConfig;
  vaultExists?: boolean;
  configPath?: string;
  code?: string;
  message?: string;
}

export interface ConfigDiscoverVaultsOutput {
  ok: boolean;
  vaults: DiscoveredVault[];
}

export interface LibraryChangedEvent {
  total: number;
  unread: number;
  pendingReview: number;
  externalModified: number;
  latestArticleId?: string;
  pendingProposalCount?: number;
  updatedAt: number;
}

export interface TemplateGetInput {
  templateId: string;
  version?: string;
}

export interface TemplateGetOutput {
  ok: boolean;
  code?: string;
  message?: string;
  template?: TemplateDetail;
}

export interface TemplateCreateInput {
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

export interface TemplateCreateOutput {
  ok: boolean;
  code?: string;
  message?: string;
  templateId?: string;
  version?: string;
  name?: string;
  autoSuffixed?: boolean;
  originalTemplateId?: string;
  originalName?: string;
  filePath?: string;
  template?: TemplateDetail;
}

export interface TemplateUpdateInput {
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

export interface TemplateUpdateOutput {
  ok: boolean;
  code?: string;
  message?: string;
  mode?: 'overwrite' | 'new_version';
  copiedFromBundled?: boolean;
  templateId?: string;
  version?: string;
  filePath?: string;
  diff?: string;
  template?: TemplateDetail;
}

export interface TemplateSetStatusInput {
  templateId: string;
  version: string;
  status: 'active' | 'archived';
}

export interface TemplateSetStatusOutput {
  ok: boolean;
  code?: string;
  message?: string;
  templateId?: string;
  version?: string;
  status?: 'active' | 'archived';
}

export interface TemplateDiffInput {
  templateId: string;
  fromVersion: string;
  toVersion: string;
}

export interface TemplateDiffOutput {
  ok: boolean;
  code?: string;
  message?: string;
  templateId?: string;
  fromVersion?: string;
  toVersion?: string;
  diff?: string;
}

export interface TemplateSendToBotInput {
  templateId: string;
  version?: string;
  instruction?: string;
}

export interface TemplateSendToBotOutput {
  ok: boolean;
  code?: string;
  message: string;
  route?: 'bot-chat' | 'agent-launch';
}

export interface ArticleReanalyzeInput {
  id?: string;
  relPath?: string;
  templateId: string;
  templateVersion?: string;
  keepBoth?: boolean;
  versionSuffix?: string;
  extraDirection?: string;
}

export interface ArticleReanalyzeOutput {
  ok: boolean;
  code?: string;
  message: string;
  route?: 'bot-chat' | 'agent-launch';
}

export interface SourcesListInput {
  stage?: ResearchStage;
}

export interface SourcesListOutput extends ResearchSourcesSnapshot {
  ok: boolean;
}

export interface SourcesUpsertInput {
  source: Partial<ResearchSourceItem>;
}

export interface SourcesUpsertOutput {
  ok: boolean;
  code?: string;
  message: string;
  source?: ResearchSourceItem;
  snapshot?: ResearchSourcesSnapshot;
}

export interface SourcesDeleteInput {
  id: string;
}

export interface SourcesDeleteOutput {
  ok: boolean;
  code?: string;
  message: string;
  deletedId?: string;
  snapshot?: ResearchSourcesSnapshot;
}

export interface SourcesTestInput {
  id: string;
}

export interface SourcesTestOutput {
  ok: boolean;
  sourceId: string;
  latencyMs: number;
  message: string;
}

export interface SourcesUpdateSettingsInput {
  researchDepth?: ResearchDepth;
  confirmBeforeSearch?: boolean;
}

export interface SourcesUpdateSettingsOutput {
  ok: boolean;
  code?: string;
  message: string;
  researchDepth?: ResearchDepth;
  confirmBeforeSearch?: boolean;
  snapshot?: ResearchSourcesSnapshot;
}

export interface TemplateProposePatchInput {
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
}

export interface TemplateProposePatchOutput {
  ok: boolean;
  code?: string;
  message?: string;
  id?: string;
  diff?: string;
  summary?: string;
}

export interface TemplateAcceptProposalInput {
  templateId: string;
  version?: string;
  mode?: 'overwrite' | 'new_version';
  newVersion?: string;
}

export interface TemplateAcceptProposalOutput {
  ok: boolean;
  code?: string;
  message: string;
  templateId?: string;
  version?: string;
  mode?: 'overwrite' | 'new_version';
  diff?: string;
  template?: TemplateDetail;
}

export interface TemplateRejectProposalInput {
  templateId: string;
  version: string;
}

export interface TemplateRejectProposalOutput {
  ok: boolean;
  message: string;
  cleared?: boolean;
}

export interface TemplateRefineSelectionInput {
  templateId: string;
  version?: string;
  selectedText: string;
  instruction: string;
  sectionHeading?: string;
  surroundingContext?: string;
}

export interface TemplateRefineSelectionOutput {
  ok: boolean;
  route?: 'bot-chat' | 'agent-launch' | 'none';
  message: string;
}

export interface VaultReadAssetInput {
  target: string;
  baseFilePath?: string;
  maxBytes?: number;
}

export interface VaultReadAssetOutput {
  ok: boolean;
  code?: string;
  message?: string;
  mimeType?: string;
  dataUrl?: string;
  relPath?: string;
  sizeBytes?: number;
}

export interface ConfigSetConfirmTemplateInput {
  enabled: boolean;
}

export interface ConfigSetConfirmTemplateOutput {
  ok: boolean;
  code?: string;
  message: string;
  confirmTemplateBeforeRun?: boolean;
}

export interface MermaidRenderInput {
  code: string;
  theme?: 'dark' | 'light';
}

export interface MermaidRenderOutput {
  ok: boolean;
  svg?: string;
  cached?: boolean;
  message?: string;
}

export interface EditorOpenTargetInput {
  kind: 'article' | 'vault-note' | 'template';
  id?: string;
  relPath?: string;
  templateId?: string;
  version?: string;
  initialMode?: 'render' | 'review' | 'source';
}

export interface EditorOpenTargetOutput {
  ok: boolean;
  mode: 'custom-editor' | 'editor' | 'system' | 'skipped' | 'none';
  path?: string;
  sourcePath?: string;
  fileUrl?: string;
  bridged?: boolean;
  message: string;
}

export interface EditorResolveContextInput {
  rawText: string;
}

export interface EditorResolveContextOutput {
  ok: boolean;
  kind: 'article' | 'vault-note' | 'template' | 'unknown';
  initialMode?: 'render' | 'review' | 'source';
  article?: ArticleRecord | null;
  vaultNote?: {
    relPath: string;
    dir: string;
    title: string;
    hasFrontmatter: boolean;
  } | null;
  template?: (TemplateMeta & {
    isDefault: boolean;
    allVersions: string[];
    body: string;
  }) | null;
  pendingProposal?: PendingPatchProposal | null;
  defaultDir: string;
  scanDirs: string[];
  allDirs: string[];
  vaultFiles: Array<{ relPath: string; fileName: string; title: string }>;
  templates: TemplateListItem[];
}

export interface SourcesConfigureInput {
  id: string;
  apiKey?: string;
  clearApiKey?: boolean;
  endpoint?: string;
  triggerMode?: SourceTriggerMode;
  envVar?: string;
  localPath?: string;
  readOnlyDirs?: string[];
  notes?: string;
  testAfterSave?: boolean;
}

export interface SyncSaveInput {
  syncConfig: Partial<FileSyncConfig>;
  syncPassword?: string;
  clearSyncPassword?: boolean;
}

export interface SyncSaveOutput {
  ok: boolean;
  code?: string;
  syncConfig?: FileSyncConfig;
  syncPasswordConfigured?: boolean;
  syncPasswordMasked?: string;
  message: string;
}

export interface SyncTestInput {
  syncConfig?: Partial<FileSyncConfig>;
  syncPassword?: string;
}

export interface SyncTestOutput {
  ok: boolean;
  connected?: boolean;
  hasRsync?: boolean;
  pathExists?: boolean;
  remoteUser?: string;
  diskFree?: string;
  latencyMs?: number;
  message: string;
}

export interface SyncRunInput {
  syncConfig?: Partial<FileSyncConfig>;
  dryRun?: boolean;
  syncPassword?: string;
}

export interface SyncRunOutput {
  ok: boolean;
  dryRun?: boolean;
  direction?: SyncDirection;
  changedCount?: number;
  changes?: string[];
  elapsedMs?: number;
  lastSyncAt?: string;
  syncConfig?: FileSyncConfig;
  message: string;
}

export interface SourcesConfigureOutput {
  ok: boolean;
  code?: string;
  message: string;
  source?: ResearchSourceItem;
  snapshot?: ResearchSourcesSnapshot;
  testResult?: SourcesTestOutput | null;
}

export interface TemplateSaveRawFromEditorInput {
  templateId: string;
  version: string;
  rawText: string;
  mode?: 'overwrite' | 'new_version' | 'duplicate';
  newVersion?: string;
  newName?: string;
  changelog?: string;
}

export interface TemplateSaveRawFromEditorOutput {
  ok: boolean;
  code?: string;
  message: string;
  templateId?: string;
  version?: string;
  copiedFromBundled?: boolean;
  filePath?: string;
  template?: TemplateDetail | null;
}

export interface EditorNotifyFocusedInput {
  kind: 'article' | 'vault-note' | 'template';
  id?: string;
  relPath?: string;
  templateId?: string;
  templateVersion?: string;
  title?: string;
  filePath?: string;
}

export interface EditorNotifyFocusedOutput {
  ok: boolean;
}

declare module 'orca' {
  interface PluginRequests {
    'library.snapshot': {
      input: { includeArchived?: boolean } | undefined;
      output: LibrarySnapshot;
    };
    'article.setStatus': {
      input: SetStatusInput;
      output: SetStatusOutput;
    };
    'article.ingest': {
      input: IngestInput;
      output: IngestOutput;
    };
    'article.archive': {
      input: ArchiveInput;
      output: ArchiveOutput;
    };
    'article.lint': {
      input: LintInput;
      output: LintOutput;
    };
    'article.launchReview': {
      input: LaunchReviewInput;
      output: LaunchReviewOutput;
    };
    'article.openInObsidian': {
      input: OpenInObsidianInput;
      output: OpenInObsidianOutput;
    };
    'inbox.enqueue': {
      input: InboxEnqueueInput;
      output: InboxEnqueueOutput;
    };
    'inbox.remove': {
      input: InboxRemoveInput;
      output: InboxRemoveOutput;
    };
    'inbox.launchSingle': {
      input: InboxLaunchSingleInput;
      output: InboxLaunchSingleOutput;
    };
    'automation.createBatch': {
      input: AutomationCreateBatchInput;
      output: AutomationCreateBatchOutput;
    };
    'template.createVersion': {
      input: TemplateCreateVersionInput;
      output: TemplateCreateVersionOutput;
    };
    'template.openFile': {
      input: TemplateOpenFileInput;
      output: TemplateOpenFileOutput;
    };
    'dirs.create': {
      input: DirsCreateInput;
      output: DirsCreateOutput;
    };
    'dirs.setDefault': {
      input: DirsSetDefaultInput;
      output: DirsSetDefaultOutput;
    };
    'article.getPreview': {
      input: ArticleGetPreviewInput;
      output: ArticleGetPreviewOutput;
    };
    'article.openInOrca': {
      input: ArticleOpenInOrcaInput;
      output: ArticleOpenInOrcaOutput;
    };
    'template.setDefault': {
      input: TemplateSetDefaultInput;
      output: TemplateSetDefaultOutput;
    };
    'dirs.toggleScan': {
      input: DirsToggleScanInput;
      output: DirsToggleScanOutput;
    };
    'dirs.toggleWritable': {
      input: DirsToggleWritableInput;
      output: DirsToggleWritableOutput;
    };
    'config.setRequireConfirm': {
      input: ConfigSetRequireConfirmInput;
      output: ConfigSetRequireConfirmOutput;
    };
    'article.openReviewEditor': {
      input: OpenReviewEditorInput;
      output: OpenReviewEditorOutput;
    };
    'article.listSections': {
      input: ArticleListSectionsInput;
      output: ArticleListSectionsOutput;
    };
    'article.refineSelection': {
      input: ArticleRefineSelectionInput;
      output: ArticleRefineSelectionOutput;
    };
    'article.getFull': {
      input: ArticleGetFullInput;
      output: ArticleGetFullOutput;
    };
    'article.saveBody': {
      input: ArticleSaveBodyInput;
      output: ArticleSaveBodyOutput;
    };
    'article.acceptProposal': {
      input: ArticleAcceptProposalInput;
      output: ArticleAcceptProposalOutput;
    };
    'article.rejectProposal': {
      input: ArticleRejectProposalInput;
      output: ArticleRejectProposalOutput;
    };
    'vault.readFile': {
      input: VaultReadFileInput;
      output: VaultReadFileOutput;
    };
    'vault.saveFile': {
      input: VaultSaveFileInput;
      output: VaultSaveFileOutput;
    };
    'vault.sendToBot': {
      input: VaultSendToBotInput;
      output: VaultSendToBotOutput;
    };
    'vault.adopt': {
      input: VaultAdoptInput;
      output: VaultAdoptOutput;
    };
    'config.updateStorage': {
      input: ConfigUpdateStorageInput;
      output: ConfigUpdateStorageOutput;
    };
    'config.discoverVaults': {
      input: Record<string, never> | undefined;
      output: ConfigDiscoverVaultsOutput;
    };
    'template.get': {
      input: TemplateGetInput;
      output: TemplateGetOutput;
    };
    'template.create': {
      input: TemplateCreateInput;
      output: TemplateCreateOutput;
    };
    'template.update': {
      input: TemplateUpdateInput;
      output: TemplateUpdateOutput;
    };
    'template.setStatus': {
      input: TemplateSetStatusInput;
      output: TemplateSetStatusOutput;
    };
    'template.diff': {
      input: TemplateDiffInput;
      output: TemplateDiffOutput;
    };
    'template.sendToBot': {
      input: TemplateSendToBotInput;
      output: TemplateSendToBotOutput;
    };
    'article.reanalyze': {
      input: ArticleReanalyzeInput;
      output: ArticleReanalyzeOutput;
    };
    'sources.list': {
      input: SourcesListInput | undefined;
      output: SourcesListOutput;
    };
    'sources.upsert': {
      input: SourcesUpsertInput;
      output: SourcesUpsertOutput;
    };
    'sources.delete': {
      input: SourcesDeleteInput;
      output: SourcesDeleteOutput;
    };
    'sources.test': {
      input: SourcesTestInput;
      output: SourcesTestOutput;
    };
    'sources.updateSettings': {
      input: SourcesUpdateSettingsInput;
      output: SourcesUpdateSettingsOutput;
    };
    'template.proposePatch': {
      input: TemplateProposePatchInput;
      output: TemplateProposePatchOutput;
    };
    'template.acceptProposal': {
      input: TemplateAcceptProposalInput;
      output: TemplateAcceptProposalOutput;
    };
    'template.rejectProposal': {
      input: TemplateRejectProposalInput;
      output: TemplateRejectProposalOutput;
    };
    'template.refineSelection': {
      input: TemplateRefineSelectionInput;
      output: TemplateRefineSelectionOutput;
    };
    'vault.readAsset': {
      input: VaultReadAssetInput;
      output: VaultReadAssetOutput;
    };
    'config.setConfirmTemplate': {
      input: ConfigSetConfirmTemplateInput;
      output: ConfigSetConfirmTemplateOutput;
    };
    'mermaid.render': {
      input: MermaidRenderInput;
      output: MermaidRenderOutput;
    };
    'editor.openTarget': {
      input: EditorOpenTargetInput;
      output: EditorOpenTargetOutput;
    };
    'editor.resolveContext': {
      input: EditorResolveContextInput;
      output: EditorResolveContextOutput;
    };
    'sources.configure': {
      input: SourcesConfigureInput;
      output: SourcesConfigureOutput;
    };
    'template.saveRawFromEditor': {
      input: TemplateSaveRawFromEditorInput;
      output: TemplateSaveRawFromEditorOutput;
    };
    'editor.notifyFocused': {
      input: EditorNotifyFocusedInput;
      output: EditorNotifyFocusedOutput;
    };
    'sync.save': {
      input: SyncSaveInput;
      output: SyncSaveOutput;
    };
    'sync.test': {
      input: SyncTestInput | undefined;
      output: SyncTestOutput;
    };
    'sync.run': {
      input: SyncRunInput | undefined;
      output: SyncRunOutput;
    };
  }

  interface PluginPanelEvents {
    'library.changed': LibraryChangedEvent;
  }
}
