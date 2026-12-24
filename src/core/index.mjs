export {
  PLUGIN_ROOT,
  REPO_ROOT,
  DEFAULT_VAULT_ROOT,
  DEFAULT_DIR,
  DEFAULT_CONFIG_PATH,
  USER_CONFIG_PATH,
  expandHomePath,
  getUserConfigDir,
  getUserConfigPath,
  getUserDataDir,
  getBundledKitDir,
  resolveDefaultConfigPath,
  discoverObsidianVaults,
  buildDefaultConfig,
  loadConfig,
  saveConfig,
  updateStorageConfig,
  assertWithinRoot,
  normalizeRelDir,
  listVaultDirs,
  createVaultDir,
  setDefaultDir,
  setDefaultTemplate,
  setConfirmTemplateBeforeRun,
  toggleScanDir,
  getObsidianGuardPolicyPath,
  normalizeWorkspaceHost,
  normalizeSyncConfigShape,
  detectOuterObsidianRoot,
  isDirWritable,
  syncObsidianGuardPolicy,
  toggleWritableDir,
  setRequireConfirmOnWrite,
} from './config.mjs';

export {
  SYNC_DIRECTIONS,
  SYNC_SECRET_ENV_VAR,
  buildDefaultSyncConfig,
  normalizeSyncConfig,
  validateSyncTarget,
  getSyncPasswordStatus,
  saveSyncPassword,
  testSyncConnection,
  runFileSync,
} from './file_sync.mjs';

export {
  splitFrontmatter,
  parseYamlFlat,
  serializeFrontmatter,
  computeBodyHash,
  updateFrontmatterLossless,
} from './frontmatter.mjs';

export {
  toFileUrl,
  buildMarkdownFileLink,
} from './file_url.mjs';

export {
  READ_STATUSES,
  REVIEW_STATUSES,
  SOURCE_TYPES,
  normalizeSourceUrl,
  extractTitleFromBody,
  scanLibrary,
  getArticleById,
  getLibraryStats,
  findDuplicateBySource,
  listVaultFiles,
  readVaultFile,
  searchVaultFiles,
  readVaultBinaryAsset,
} from './library.mjs';

export {
  generateArticleId,
  computeSourceFingerprint,
  sanitizeFileName,
  atomicWriteFile,
  ensureUserNotesSection,
  createDraft,
  ingestArticle,
  setArticleStatus,
  saveUserDirectEdit,
  archiveArticle,
  renameDraft,
  saveVaultFileDirect,
  adoptVaultFile,
} from './ingest.mjs';

export {
  createUnifiedDiff,
  extractProtectedBlocks,
  detectProtectedUserNotesViolation,
  replaceMarkdownSection,
  proposeLocalPatch,
  applyLocalPatch,
  appendUserNote,
  getTemplateProposalKey,
  proposeTemplatePatch,
  applyTemplateProposal,
  rejectTemplateProposal,
  savePendingProposal,
  listPendingProposals,
  getPendingProposal,
  clearPendingProposal,
} from './patch.mjs';

export { lintMarkdown } from './lint.mjs';

export {
  listTemplates,
  getTemplate,
  recommendTemplate,
  nextMinorVersion,
  createTemplate,
  updateTemplate,
  setTemplateStatus,
  createTemplateVersion,
  diffTemplateVersions,
} from './templates.mjs';

export {
  SOURCE_CATEGORIES,
  CATEGORY_META,
  SOURCE_STAGES,
  STAGE_META,
  getUserSourcesPath,
  getDefaultSourcesRegistry,
  loadSourcesRegistry,
  saveSourcesRegistry,
  listLocalSourceDirs,
  resolveLocalVaultSourceScope,
  computeSourceAvailability,
  buildFallbackChains,
  listSourcesWithStatus,
  upsertSource,
  deleteSource,
  updateResearchSettings,
} from './sources.mjs';

export {
  assertPublicHttpUrl,
  htmlToCleanMarkdown,
  fetchUrlReadable,
  reconstructOpenAlexAbstract,
  searchOpenAlex,
  parseArxivAtomXml,
  searchArxiv,
  searchHfPapers,
  searchGitHub,
  searchHackerNews,
  searchWikipedia,
  testSourceConnectivity,
} from './research_fetch.mjs';

export {
  getActiveContextPath,
  resolveActiveContextPath,
  saveActiveEditorContext,
  loadActiveEditorContext,
  clearActiveEditorContext,
  resolveValidActiveContext,
} from './active_context.mjs';

export {
  listInbox,
  enqueueInboxItem,
  updateInboxItem,
  removeInboxItem,
} from './inbox.mjs';

export {
  getUserSecretsPath,
  maskSecret,
  loadUserSecrets,
  setUserSecret,
  deleteUserSecret,
  resolveSecret,
} from './secrets.mjs';

export {
  BRIDGE_DIR_NAME,
  getBridgeDir,
  getBridgeMapPath,
  loadBridgeMap,
  saveBridgeMap,
  isBridgeFile,
  ensureBridgeFile,
  syncBridgeToSource,
  syncSourceToBridge,
  updateBridgeMappingSource,
  lookupBridgeEntry,
  cleanupBridgeFiles,
} from './editor_bridge.mjs';

export { renderMermaidDiagram } from './mermaid.mjs';

export {
  listNumberedSections,
  resolveSectionHeadingByCode,
  renderChatVisualHtml,
  renderWorkbenchVisualHtml,
  writeChatVisualFile,
} from './chat_visual.mjs';
