import fs from 'node:fs';
import path from 'node:path';
import {
  READ_STATUSES,
  REVIEW_STATUSES,
  SOURCE_TYPES,
  applyLocalPatch,
  applyTemplateProposal,
  appendUserNote,
  archiveArticle,
  buildMarkdownFileLink,
  clearActiveEditorContext,
  createDraft,
  createTemplate,
  createTemplateVersion,
  createVaultDir,
  deleteSource,
  diffTemplateVersions,
  discoverObsidianVaults,
  enqueueInboxItem,
  fetchUrlReadable,
  getArticleById,
  getSyncPasswordStatus,
  getTemplate,
  ingestArticle,
  lintMarkdown,
  listInbox,
  listPendingProposals,
  listSourcesWithStatus,
  listTemplates,
  listVaultDirs,
  listVaultFiles,
  loadActiveEditorContext,
  loadConfig,
  proposeLocalPatch,
  proposeTemplatePatch,
  readVaultFile,
  rejectTemplateProposal,
  resolveDefaultConfigPath,
  resolveLocalVaultSourceScope,
  resolveValidActiveContext,
  runFileSync,
  saveActiveEditorContext,
  scanLibrary,
  searchArxiv,
  searchGitHub,
  searchHackerNews,
  searchHfPapers,
  searchOpenAlex,
  searchVaultFiles,
  searchWikipedia,
  setArticleStatus,
  setDefaultDir,
  setDefaultTemplate,
  setRequireConfirmOnWrite,
  setTemplateStatus,
  testSourceConnectivity,
  testSyncConnection,
  toFileUrl,
  toggleWritableDir,
  updateResearchSettings,
  updateTemplate,
  upsertSource,
  writeChatVisualFile,
} from '../src/core/index.mjs';

export const TOOLS = [
  {
    name: 'research_list_articles',
    description: 'List drafts and ingested research articles with optional filters.',
    inputSchema: {
      type: 'object',
      properties: {
        ingested: { type: ['string', 'boolean'], enum: ['all', 'true', 'false', true, false] },
        readStatus: { type: 'string', enum: [...READ_STATUSES] },
        reviewStatus: { type: 'string', enum: [...REVIEW_STATUSES] },
        templateId: { type: 'string' },
        templateVersion: { type: 'string' },
        dir: { type: 'string' },
        query: { type: 'string' },
        externalModifiedOnly: { type: 'boolean' },
        includeArchived: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'research_get_article',
    description: 'Retrieve full metadata and Markdown body for an article by immutable ID.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        includeBody: { type: 'boolean' },
        includeArchived: { type: 'boolean' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_create_draft',
    description: 'Create an uningested research article draft in draftsDir.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        body: { type: 'string' },
        sourceTitle: { type: 'string' },
        sourceType: { type: 'string', enum: [...SOURCE_TYPES] },
        sources: { type: 'array', items: { type: 'string' } },
        templateId: { type: 'string' },
        templateVersion: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        related: { type: 'array', items: { type: 'string' } },
        botChatId: { type: 'string' },
        attachments: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              srcPath: { type: 'string' },
              name: { type: 'string' },
              placeholder: { type: 'string' },
            },
            required: ['srcPath'],
          },
        },
        addUserNotesSection: { type: 'boolean' },
        keepBoth: { type: 'boolean' },
        versionSuffix: { type: 'string' },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_ingest_article',
    description: 'Ingest a draft, local Markdown file, or raw content into the Obsidian vault.',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string' },
        articlePath: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        sourceTitle: { type: 'string' },
        sourceType: { type: 'string', enum: [...SOURCE_TYPES] },
        sources: { type: 'array', items: { type: 'string' } },
        templateId: { type: 'string' },
        templateVersion: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        targetDir: { type: 'string' },
        createSubdir: { type: 'boolean' },
        allowDuplicate: { type: 'boolean' },
        keepBoth: { type: 'boolean' },
        versionSuffix: { type: 'string' },
        readStatus: { type: 'string', enum: [...READ_STATUSES] },
        reviewStatus: { type: 'string', enum: [...REVIEW_STATUSES] },
        attachmentMode: { type: 'string', enum: ['relative', 'vault-wiki'] },
        attachments: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              srcPath: { type: 'string' },
              name: { type: 'string' },
              placeholder: { type: 'string' },
            },
            required: ['srcPath'],
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'research_set_status',
    description: 'Losslessly update read_status, review_status, bot_chat_id, or tags without altering body bytes.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        readStatus: { type: 'string', enum: [...READ_STATUSES] },
        reviewStatus: { type: 'string', enum: [...REVIEW_STATUSES] },
        botChatId: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_propose_patch',
    description: 'Preview a local patch unified diff and check external-edit conflicts and protected user notes. sectionHeading accepts exact headings or §1 / §2.1 codes from research_render_chat_visual.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        sectionHeading: { type: 'string', description: 'Exact heading (e.g. "## 1. 核心判断") or section code (e.g. "§1", "§2.1").' },
        replacementSection: { type: 'string' },
        newBody: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_apply_patch',
    description: 'Apply a local Markdown patch while enforcing conflict and protected user-notes guardrails. sectionHeading accepts exact headings or §1 / §2.1 codes.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        sectionHeading: { type: 'string', description: 'Exact heading or section code (e.g. "§1", "§2.1").' },
        replacementSection: { type: 'string' },
        newBody: { type: 'string' },
        confirmConflict: { type: 'boolean' },
        allowUserNotesEdit: { type: 'boolean' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_archive_article',
    description: 'Soft-archive an article or draft to _archive without hard deletion.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_lint_markdown',
    description: 'Validate Obsidian Markdown compatibility (LaTeX, tables, images, Mermaid, wikilinks, privacy redline).',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string' },
        filePath: { type: 'string' },
        id: { type: 'string' },
        baseDir: { type: 'string' },
        vaultRoot: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'research_list_templates',
    description: 'List all available reading prompt templates and versions (bundled + user overrides).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'research_get_template',
    description: 'Get a template by ID (and optional version) composed with base pipeline and personal style.',
    inputSchema: {
      type: 'object',
      properties: {
        templateId: { type: 'string' },
        version: { type: 'string' },
      },
      required: ['templateId'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_create_template_version',
    description: 'Create a new immutable version of a reading template without overwriting older versions.',
    inputSchema: {
      type: 'object',
      properties: {
        templateId: { type: 'string' },
        baseVersion: { type: 'string' },
        newVersion: { type: 'string' },
        changelog: { type: 'string' },
        content: { type: 'string' },
        name: { type: 'string' },
        domain: { type: 'string' },
        description: { type: 'string' },
        matchKeywords: { type: 'array', items: { type: 'string' } },
      },
      required: ['templateId', 'newVersion'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_enqueue_inbox',
    description: 'Add a URL, comment, PDF path, or mixed item to the inbox queue.',
    inputSchema: {
      type: 'object',
      properties: {
        input: { type: 'string' },
        inputType: { type: 'string' },
        titleHint: { type: 'string' },
        templateId: { type: 'string' },
        targetDir: { type: 'string' },
      },
      required: ['input'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_list_inbox',
    description: 'List items in the research inbox queue.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'research_manage_dirs',
    description: 'List, create, change default directory, manage write confirmation gate, or inspect/test/run cloud file sync for the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'create', 'set_default', 'set_writable', 'set_confirm', 'sync_status', 'sync_test', 'sync_run'],
        },
        dir: { type: 'string' },
        addToScanDirs: { type: 'boolean' },
        writable: { type: 'boolean' },
        enabled: { type: 'boolean' },
        dryRun: { type: 'boolean' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_browse_vault',
    description: 'Browse all folders and Markdown files inside the configured Obsidian vault (including unmanaged native notes). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string' },
        recursive: { type: 'boolean' },
        query: { type: 'string' },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'research_read_vault_file',
    description: 'Read any Markdown file inside the configured Obsidian vault by vault-relative path (read-only, sandboxed).',
    inputSchema: {
      type: 'object',
      properties: {
        relPath: { type: 'string' },
        maxChars: { type: 'number' },
      },
      required: ['relPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_search_vault',
    description: 'Search titles, headings, and content across all Obsidian vault Markdown notes to ground readings and wikilinks.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        dir: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_get_config',
    description: 'Read active Research Reader configuration (vaultRoot, defaultDir, defaultTemplate, researchDepth, confirmBeforeSearch, activeSourcesSummary, discoveredVaults). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'research_fetch_url',
    description: 'Fetch a public web URL or online PDF link and convert it to clean Markdown via Jina Reader with direct HTTP fallback (SSRF-protected).',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        mode: { type: 'string', enum: ['auto', 'direct'] },
        maxChars: { type: 'number' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_search_openalex',
    description: 'Search OpenAlex scholarly works by query, DOI, or OpenAlex ID, with optional forward citations and backward references traversal (free, no key required).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        doi: { type: 'string' },
        workId: { type: 'string' },
        includeCitations: { type: 'boolean' },
        includeReferences: { type: 'boolean' },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'research_search_arxiv',
    description: 'Search arXiv preprints by keyword query or arXiv ID and return metadata, abstracts, versions, and PDF links (free, no key required).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        arxivId: { type: 'string' },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'research_list_sources',
    description: 'List all configured retrieval sources and tools grouped by pipeline stage (extract, academic, web_deep, private_custom) with availability status and fallback chains.',
    inputSchema: {
      type: 'object',
      properties: {
        stage: { type: 'string', enum: ['extract', 'academic', 'web_deep', 'private_custom'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'research_manage_sources',
    description: 'Add/update/delete custom retrieval sources, update built-in trigger modes, test connectivity, or change researchDepth / confirmBeforeSearch settings.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['upsert', 'delete', 'test', 'update_settings'] },
        id: { type: 'string' },
        source: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            stage: { type: 'string', enum: ['extract', 'academic', 'web_deep', 'private_custom'] },
            kind: { type: 'string', enum: ['builtin', 'mcp', 'http', 'site_whitelist', 'local_dir'] },
            triggerMode: { type: 'string', enum: ['always', 'deep_only', 'disabled'] },
            priority: { type: 'number' },
            roleSummary: { type: 'string' },
            setupHint: { type: 'string' },
            envVar: { type: 'string' },
            endpoint: { type: 'string' },
            domains: { type: 'array', items: { type: 'string' } },
            localPath: { type: 'string' },
            notes: { type: 'string' },
          },
        },
        researchDepth: { type: 'string', enum: ['standard', 'deep'] },
        confirmBeforeSearch: { type: 'boolean' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_create_template',
    description: 'Create a brand-new three-stage prompt blueprint template in the user templates directory (never inside Obsidian). Duplicate IDs/names auto-append numeric suffixes by default.',
    inputSchema: {
      type: 'object',
      properties: {
        templateId: { type: 'string' },
        version: { type: 'string' },
        name: { type: 'string' },
        precision: { type: 'string' },
        domain: { type: 'string' },
        description: { type: 'string' },
        summaryFocus: { type: 'string' },
        searchDirections: { type: 'array', items: { type: 'string' } },
        preferredSources: { type: 'array', items: { type: 'string' } },
        matchKeywords: { type: 'array', items: { type: 'string' } },
        sourceTypes: { type: 'array', items: { type: 'string' } },
        content: { type: 'string' },
        changelog: { type: 'string' },
        autoSuffix: { type: 'boolean' },
      },
      required: ['templateId', 'name', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_update_template',
    description: 'Update an existing prompt template (Copy-on-Write for bundled templates). Supports mode=overwrite or mode=new_version and returns a unified diff.',
    inputSchema: {
      type: 'object',
      properties: {
        templateId: { type: 'string' },
        version: { type: 'string' },
        mode: { type: 'string', enum: ['overwrite', 'new_version'] },
        newVersion: { type: 'string' },
        name: { type: 'string' },
        precision: { type: 'string' },
        domain: { type: 'string' },
        description: { type: 'string' },
        summaryFocus: { type: 'string' },
        searchDirections: { type: 'array', items: { type: 'string' } },
        preferredSources: { type: 'array', items: { type: 'string' } },
        matchKeywords: { type: 'array', items: { type: 'string' } },
        sourceTypes: { type: 'array', items: { type: 'string' } },
        content: { type: 'string' },
        changelog: { type: 'string' },
      },
      required: ['templateId'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_set_default_template',
    description: 'Set the default prompt template (and optional pinned version) used for analysis and Workbench sync.',
    inputSchema: {
      type: 'object',
      properties: {
        templateId: { type: 'string' },
        version: { type: 'string' },
      },
      required: ['templateId'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_archive_template',
    description: 'Soft-archive or restore a prompt template version (status=archived|active) without deleting files.',
    inputSchema: {
      type: 'object',
      properties: {
        templateId: { type: 'string' },
        version: { type: 'string' },
        status: { type: 'string', enum: ['archived', 'active'] },
      },
      required: ['templateId', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_diff_templates',
    description: 'Compute unified diff between two versions of a prompt template.',
    inputSchema: {
      type: 'object',
      properties: {
        templateId: { type: 'string' },
        fromVersion: { type: 'string' },
        toVersion: { type: 'string' },
      },
      required: ['templateId', 'fromVersion', 'toVersion'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_propose_template_patch',
    description: 'Stage a proposed modification (section replacement, full body content, or Frontmatter fields) for a prompt template so the right-side Canvas displays an in-place red/green Diff for user confirmation.',
    inputSchema: {
      type: 'object',
      properties: {
        templateId: { type: 'string' },
        version: { type: 'string' },
        sectionHeading: { type: 'string' },
        replacementSection: { type: 'string' },
        content: { type: 'string' },
        mode: { type: 'string', enum: ['overwrite', 'new_version'] },
        newVersion: { type: 'string' },
        name: { type: 'string' },
        precision: { type: 'string' },
        domain: { type: 'string' },
        description: { type: 'string' },
        summaryFocus: { type: 'string' },
        searchDirections: { type: 'array', items: { type: 'string' } },
        preferredSources: { type: 'array', items: { type: 'string' } },
        matchKeywords: { type: 'array', items: { type: 'string' } },
        sourceTypes: { type: 'array', items: { type: 'string' } },
        changelog: { type: 'string' },
      },
      required: ['templateId'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_apply_template_patch',
    description: 'Apply a previously proposed prompt template patch (Copy-on-Write for bundled templates) after user confirmation.',
    inputSchema: {
      type: 'object',
      properties: {
        templateId: { type: 'string' },
        version: { type: 'string' },
        mode: { type: 'string', enum: ['overwrite', 'new_version'] },
        newVersion: { type: 'string' },
      },
      required: ['templateId'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_reject_template_patch',
    description: 'Reject and clear a staged prompt template patch proposal.',
    inputSchema: {
      type: 'object',
      properties: {
        templateId: { type: 'string' },
        version: { type: 'string' },
      },
      required: ['templateId', 'version'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_get_active_context',
    description: 'Get the currently focused document/note/template plus mobile-friendly draftCount, latestDraft, pendingProposalIds, and defaultDir so chat commands ("入库", "已审入库", "改 §1：…") resolve cleanly without asking for an ID.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'research_render_chat_visual',
    description: 'Render an article, Vault note, prompt blueprint, or the mobile Workbench (view: "workbench") into a self-contained Orca inline HTML card with §1/§2.1 section codes, offline MathML/Mermaid SVG, and tappable mobile commands inside ORCA_CHAT_SCRATCH_DIR. Note: MCP subprocesses do not inherit ORCA_CHAT_SCRATCH_DIR — run `printenv ORCA_CHAT_SCRATCH_DIR` in shell first and pass scratchDir explicitly (or run `node bin/research-cli.mjs visual render`).',
    inputSchema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['document', 'workbench'], description: 'Use "workbench" to render the interactive mobile Workbench summary card.' },
        id: { type: 'string' },
        relPath: { type: 'string' },
        templateId: { type: 'string' },
        templateVersion: { type: 'string' },
        scratchDir: { type: 'string', description: 'Required when MCP does not inherit ORCA_CHAT_SCRATCH_DIR; obtain via shell `printenv ORCA_CHAT_SCRATCH_DIR`.' },
        title: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'research_append_user_note',
    description: 'Append a timestamped user note inside the protected USER_NOTES section of an article without modifying any main body text or existing notes.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        noteText: { type: 'string' },
        quote: { type: 'string' },
      },
      required: ['id', 'noteText'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_search_hf_papers',
    description: 'Search Hugging Face Daily/Papers (free, no API key) for trending AI papers, summaries, upvotes, and linked GitHub repositories.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number', minimum: 1, maximum: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'research_search_github',
    description: 'Search public GitHub repositories or issues (free, no API key required for basic rate limit) for official code, reproductions, releases, and benchmark disputes.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        type: { type: 'string', enum: ['repositories', 'issues'] },
        limit: { type: 'number', minimum: 1, maximum: 20 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_search_hn',
    description: 'Search Hacker News stories or comments via Algolia public API (free, no API key) for practitioner reports, counter-examples, and engineering debates.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        tags: { type: 'string' },
        limit: { type: 'number', minimum: 1, maximum: 20 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'research_search_wikipedia',
    description: 'Search Wikipedia (zh or en, free, no API key) for foundational concept definitions, timelines, and cross-disciplinary background.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        lang: { type: 'string', enum: ['zh', 'en'] },
        limit: { type: 'number', minimum: 1, maximum: 15 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
];

export function resolveToolConfigPath(options = {}) {
  if (options && typeof options.configPath === 'string' && options.configPath.trim()) {
    return path.resolve(options.configPath);
  }
  return resolveDefaultConfigPath();
}

function syncArticleActiveContext(result, ctxOpts) {
  if (!result || !result.ok || !result.id) return;
  if (
    process.env.NODE_TEST_CONTEXT &&
    !process.env.RESEARCH_READER_ACTIVE_CONTEXT &&
    !ctxOpts.contextPath &&
    !ctxOpts.configPath
  ) {
    return;
  }
  try {
    saveActiveEditorContext(
      {
        kind: 'article',
        id: result.id,
        relPath: result.relPath || result.article?.relPath || '',
        templateId: result.article?.templateId || '',
        templateVersion: result.article?.templateVersion || '',
        title: result.article?.title || '',
        filePath: result.filePath || result.article?.filePath || '',
      },
      ctxOpts
    );
  } catch {
    // non-fatal active context sync
  }
}

export function handleToolCall(name, args = {}, options = {}) {
  const configPath = resolveToolConfigPath(options);
  const config = loadConfig(configPath, options?.configOverrides || {});
  const ctxOpts = { contextPath: options?.contextPath, configPath };

  switch (name) {
    case 'research_list_articles':
      return { ok: true, articles: scanLibrary(config, args) };
    case 'research_get_article': {
      const article = getArticleById(config, args.id, {
        includeBody: args.includeBody !== false,
        includeArchived: args.includeArchived !== false,
      });
      if (!article) {
        return { ok: false, code: 'ARTICLE_NOT_FOUND', message: `Article not found: ${args.id}` };
      }
      return {
        ok: true,
        fileUrl: article.fileUrl,
        markdownLink: article.markdownLink,
        article,
      };
    }
    case 'research_create_draft': {
      const res = createDraft(config, args);
      syncArticleActiveContext(res, ctxOpts);
      return res;
    }
    case 'research_ingest_article': {
      const res = ingestArticle(config, { ...args, configPath });
      syncArticleActiveContext(res, ctxOpts);
      return res;
    }
    case 'research_set_status':
      return setArticleStatus(config, args);
    case 'research_propose_patch': {
      const proposal = proposeLocalPatch(config, args);
      if (!proposal.ok) return proposal;
      const { proposedBody: _omit, ...summaryPayload } = proposal;
      return summaryPayload;
    }
    case 'research_apply_patch':
      return applyLocalPatch(config, args);
    case 'research_archive_article': {
      const res = archiveArticle(config, args);
      if (res && res.ok) {
        const cur = loadActiveEditorContext(ctxOpts);
        if (cur && cur.id === args.id) clearActiveEditorContext(ctxOpts);
      }
      return res;
    }
    case 'research_lint_markdown': {
      if (args.id) {
        const article = getArticleById(config, args.id, { includeBody: true, includeArchived: true });
        if (!article) {
          return { ok: false, code: 'ARTICLE_NOT_FOUND', message: `Article not found: ${args.id}` };
        }
        return lintMarkdown(article.raw, {
          baseDir: args.baseDir || path.dirname(article.filePath),
          vaultRoot: args.vaultRoot || config.vaultRoot,
        });
      }
      if (args.filePath) {
        const resolved = path.resolve(args.filePath);
        const raw = fs.readFileSync(resolved, 'utf8');
        return lintMarkdown(raw, {
          baseDir: args.baseDir || path.dirname(resolved),
          vaultRoot: args.vaultRoot,
        });
      }
      return lintMarkdown(args.content || '', {
        baseDir: args.baseDir,
        vaultRoot: args.vaultRoot,
      });
    }
    case 'research_list_templates':
      return { ok: true, templates: listTemplates(config) };
    case 'research_get_template': {
      const tpl = getTemplate(config, args.templateId, args.version);
      if (!tpl) {
        return {
          ok: false,
          code: 'TEMPLATE_NOT_FOUND',
          message: `Template not found: ${args.templateId}${args.version ? '@' + args.version : ''}`,
        };
      }
      return { ok: true, template: tpl };
    }
    case 'research_create_template_version':
      return createTemplateVersion(config, args);
    case 'research_enqueue_inbox':
      return enqueueInboxItem(config, args);
    case 'research_list_inbox':
      return { ok: true, items: listInbox(config, { status: args.status || 'all' }) };
    case 'research_manage_dirs': {
      if (args.action === 'list') {
        return { ok: true, ...listVaultDirs(config) };
      }
      if (args.action === 'create') {
        return createVaultDir(config, args.dir, {
          addToScanDirs: args.addToScanDirs !== false,
          configPath,
        });
      }
      if (args.action === 'set_default') {
        return setDefaultDir(config, args.dir, {
          addToScanDirs: args.addToScanDirs !== false,
          configPath,
        });
      }
      if (args.action === 'set_writable') {
        return toggleWritableDir(config, args.dir, Boolean(args.writable), {
          configPath,
        });
      }
      if (args.action === 'set_confirm') {
        return setRequireConfirmOnWrite(config, Boolean(args.enabled), {
          configPath,
        });
      }
      if (args.action === 'sync_status') {
        const pw = getSyncPasswordStatus(config.syncConfig);
        return {
          ok: true,
          workspaceRoot: config.vaultRoot,
          workspaceHost: config.workspaceHost,
          syncConfig: config.syncConfig,
          syncPasswordConfigured: pw.configured,
          syncPasswordMasked: pw.masked,
        };
      }
      if (args.action === 'sync_test') {
        return testSyncConnection(config);
      }
      if (args.action === 'sync_run') {
        return runFileSync(config, {}, { configPath, dryRun: Boolean(args.dryRun) });
      }
      return { ok: false, code: 'INVALID_ACTION', message: `Unsupported action: ${args.action}` };
    }
    case 'research_browse_vault': {
      const dirsInfo = listVaultDirs(config);
      const filesInfo = listVaultFiles(config, {
        dir: args.dir || '',
        recursive: args.recursive !== false,
        query: args.query || '',
        limit: args.limit,
      });
      return {
        ok: true,
        vaultRoot: filesInfo.vaultRoot,
        dirs: dirsInfo.dirs,
        files: filesInfo.files,
        total: filesInfo.total,
        truncated: filesInfo.truncated,
      };
    }
    case 'research_read_vault_file':
      return readVaultFile(config, args.relPath, {
        maxChars: args.maxChars,
      });
    case 'research_search_vault': {
      const srcSnap = listSourcesWithStatus(config, { sourcesPath: options?.sourcesPath });
      const localVaultSrc = srcSnap.sources.find((s) => s.id === 'local_vault');
      const scope = localVaultSrc ? resolveLocalVaultSourceScope(config, localVaultSrc) : null;
      return searchVaultFiles(config, {
        query: args.query,
        dir: args.dir || '',
        limit: args.limit,
        searchRoot: scope?.rootPath || '',
        allowedDirs: scope?.readOnlyDirs?.length ? scope.readOnlyDirs : null,
      });
    }
    case 'research_get_config': {
      const vaultExists = Boolean(
        config.vaultRoot && fs.existsSync(config.vaultRoot) && fs.statSync(config.vaultRoot).isDirectory()
      );
      const sourcesInfo = listSourcesWithStatus(config, { sourcesPath: options?.sourcesPath });
      return {
        ok: true,
        configPath,
        vaultRoot: config.vaultRoot,
        workspaceHost: config.workspaceHost,
        syncConfig: config.syncConfig,
        vaultExists,
        defaultDir: config.defaultDir,
        scanDirs: [...config.scanDirs],
        writableDirs: Array.isArray(config.writableDirs) ? [...config.writableDirs] : [config.defaultDir],
        requireConfirmOnWrite: config.requireConfirmOnWrite !== false,
        draftsDir: config.draftsDir,
        templatesDir: config.templatesDir,
        inboxPath: config.inboxPath,
        attachmentMode: config.attachmentMode,
        defaultTemplate: config.defaultTemplateId || config.defaultTemplate || 'cross-insight',
        defaultTemplateVersion: config.defaultTemplateVersion || '',
        confirmTemplateBeforeRun: config.confirmTemplateBeforeRun !== false,
        defaultAgent: config.defaultAgent || 'auto',
        researchDepth: sourcesInfo.researchDepth,
        confirmBeforeSearch: sourcesInfo.confirmBeforeSearch,
        sourcesPath: sourcesInfo.sourcesPath,
        activeSourcesSummary: sourcesInfo.activeSourcesSummary,
        discoveredVaults: discoverObsidianVaults(),
      };
    }
    case 'research_fetch_url':
      return fetchUrlReadable(args.url, {
        mode: args.mode || 'auto',
        maxChars: args.maxChars,
      });
    case 'research_search_openalex':
      return searchOpenAlex({
        query: args.query,
        doi: args.doi,
        workId: args.workId,
        includeCitations: Boolean(args.includeCitations),
        includeReferences: Boolean(args.includeReferences),
        limit: args.limit,
      });
    case 'research_search_arxiv':
      return searchArxiv({
        query: args.query,
        arxivId: args.arxivId,
        limit: args.limit,
      });
    case 'research_list_sources':
      return {
        ok: true,
        ...listSourcesWithStatus(config, {
          sourcesPath: options?.sourcesPath,
          stage: args.stage,
        }),
      };
    case 'research_manage_sources': {
      const sourcesPath = options?.sourcesPath;
      if (args.action === 'upsert') {
        return upsertSource(config, args.source || {}, { sourcesPath });
      }
      if (args.action === 'delete') {
        return deleteSource(config, args.id, { sourcesPath });
      }
      if (args.action === 'test') {
        return testSourceConnectivity(config, args.id, { sourcesPath });
      }
      if (args.action === 'update_settings') {
        return updateResearchSettings(
          config,
          {
            researchDepth: args.researchDepth,
            confirmBeforeSearch: args.confirmBeforeSearch,
          },
          { sourcesPath }
        );
      }
      return { ok: false, code: 'INVALID_ACTION', message: `Unsupported action: ${args.action}` };
    }
    case 'research_create_template':
      return createTemplate(config, args);
    case 'research_update_template':
      return updateTemplate(config, args);
    case 'research_set_default_template':
      return setDefaultTemplate(config, {
        templateId: args.templateId,
        version: args.version || '',
        configPath,
      });
    case 'research_archive_template':
      return setTemplateStatus(config, args.templateId, args.version, args.status || 'archived');
    case 'research_diff_templates':
      return diffTemplateVersions(config, args.templateId, args.fromVersion, args.toVersion);
    case 'research_propose_template_patch': {
      const proposal = proposeTemplatePatch(config, args);
      if (!proposal.ok) return proposal;
      const { proposedBody: _omit, ...summaryPayload } = proposal;
      return summaryPayload;
    }
    case 'research_apply_template_patch':
      return applyTemplateProposal(config, args);
    case 'research_reject_template_patch':
      return rejectTemplateProposal(config, args);
    case 'research_get_active_context': {
      const { activeContext: ctx, staleCleared, staleReason } = resolveValidActiveContext(config, ctxOpts);
      const drafts = scanLibrary(config, { ingested: 'false', includeArchived: false });
      const firstDraft = drafts[0] || null;
      const latestDraft = firstDraft
        ? {
            id: firstDraft.id,
            title: firstDraft.title,
            filePath: firstDraft.filePath || '',
            fileUrl: firstDraft.fileUrl || toFileUrl(firstDraft.filePath),
            markdownLink: firstDraft.markdownLink || buildMarkdownFileLink(firstDraft.title, firstDraft.filePath),
            relPath: firstDraft.relPath || '',
            templateId: firstDraft.templateId || '',
            templateVersion: firstDraft.templateVersion || '',
            readStatus: firstDraft.readStatus,
            reviewStatus: firstDraft.reviewStatus,
            updatedAt: firstDraft.updatedAt || '',
          }
        : null;
      const pendingProposalIds = Object.keys(listPendingProposals(config));
      return {
        ok: true,
        activeContext: ctx,
        ...(ctx?.fileUrl ? { fileUrl: ctx.fileUrl, markdownLink: ctx.markdownLink } : {}),
        staleCleared,
        ...(staleReason ? { staleReason } : {}),
        draftCount: drafts.length,
        latestDraft,
        pendingProposalIds,
        defaultDir: config.defaultDir,
      };
    }
    case 'research_render_chat_visual': {
      const visualArgs =
        args.view === 'workbench'
          ? { ...args, pendingProposalIds: Object.keys(listPendingProposals(config)) }
          : args;
      return writeChatVisualFile(config, visualArgs);
    }
    case 'research_append_user_note':
      return appendUserNote(config, args);
    case 'research_search_hf_papers':
      return searchHfPapers({ query: args.query, limit: args.limit });
    case 'research_search_github':
      return searchGitHub({ query: args.query, type: args.type, limit: args.limit });
    case 'research_search_hn':
      return searchHackerNews({ query: args.query, tags: args.tags, limit: args.limit });
    case 'research_search_wikipedia':
      return searchWikipedia({ query: args.query, lang: args.lang, limit: args.limit });
    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: 'UNKNOWN_TOOL' });
  }
}
