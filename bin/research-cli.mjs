#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  archiveArticle,
  buildMarkdownFileLink,
  clearActiveEditorContext,
  applyLocalPatch,
  applyTemplateProposal,
  appendUserNote,
  createDraft,
  createTemplate,
  createTemplateVersion,
  createVaultDir,
  deleteSource,
  deleteUserSecret,
  diffTemplateVersions,
  discoverObsidianVaults,
  enqueueInboxItem,
  fetchUrlReadable,
  getArticleById,
  getLibraryStats,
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
  recommendTemplate,
  rejectTemplateProposal,
  removeInboxItem,
  renameDraft,
  resolveDefaultConfigPath,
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
  setUserSecret,
  testSourceConnectivity,
  testSyncConnection,
  toFileUrl,
  toggleWritableDir,
  updateInboxItem,
  updateResearchSettings,
  updateStorageConfig,
  updateTemplate,
  upsertSource,
  writeChatVisualFile,
} from '../src/core/index.mjs';

const BOOLEAN_FLAGS = new Set([
  'json',
  'include-archived',
  'external-modified-only',
  'create-subdir',
  'allow-duplicate',
  'confirm-conflict',
  'allow-user-notes-edit',
  'no-scan',
  'add-user-notes',
  'create-vault',
  'citations',
  'references',
  'confirm-before-search',
  'no-confirm-before-search',
  'workbench',
  'stdin',
  'help',
]);

const REPEATABLE_FLAGS = new Set(['source', 'tag']);

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token === '-h') {
      flags.help = true;
      continue;
    }
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }

    const eqIdx = token.indexOf('=');
    let key;
    let val;
    if (eqIdx !== -1) {
      key = token.slice(2, eqIdx);
      val = token.slice(eqIdx + 1);
    } else {
      key = token.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        val = true;
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        val = argv[i + 1];
        i += 1;
      } else {
        val = true;
      }
    }

    if (REPEATABLE_FLAGS.has(key)) {
      if (!Array.isArray(flags[key])) flags[key] = [];
      if (val !== true) flags[key].push(String(val));
    } else {
      flags[key] = val;
    }
  }

  return { positionals, flags };
}

function readCsvList(value) {
  if (value === undefined || value === null || value === true) return undefined;
  return String(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function readOptionalFile(filePath, flagName) {
  if (!filePath || filePath === true) return undefined;
  const resolved = path.resolve(String(filePath));
  if (!fs.existsSync(resolved)) {
    throw Object.assign(new Error(`File not found for --${flagName}: ${resolved}`), {
      code: 'FILE_NOT_FOUND',
    });
  }
  return fs.readFileSync(resolved, 'utf8');
}

function printOutput(data, { json, text }) {
  if (json) {
    process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  } else if (typeof text === 'function') {
    process.stdout.write(text(data) + '\n');
  } else if (typeof data === 'string') {
    process.stdout.write(data + '\n');
  } else {
    process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  }
}

function printUsage() {
  const usage = `Research Reader CLI (zero-dependency Node.js 24 ESM)

Global flags:
  --config <path>   Path to research-reader config JSON (default: ${resolveDefaultConfigPath()})
  --json            Output raw JSON

Commands:
  library list [--ingested all|true|false] [--read-status ...] [--review-status ...] [--template ...] [--dir ...] [--query ...] [--external-modified-only] [--include-archived]
  library stats
  library get --id <id>
  status set --id <id> [--read-status ...] [--review-status ...] [--bot-chat-id ...] [--tags a,b]
  draft create --title <t> [--source-title ...] [--source-type ...] [--source <url>] [--template ...] [--template-version ...] [--tags a,b] [--body-file <path>] [--add-user-notes]
  draft rename --id <id> --title <newTitle>
  ingest [--draft-id <id> | --file <mdPath> | --title <t> --body-file <p>] [--dir <relDir>] [--create-subdir] [--allow-duplicate] [--read-status unread|reading|read] [--review-status pending|reviewed|needs_revision] [--attachment-mode relative|vault-wiki] [--source <url>] [--source-type ...] [--template ...]
  archive --id <id>
  patch propose --id <id> [--section <heading|§N>] [--content-file <path> | --body-file <path>]
  patch apply --id <id> [--section <heading|§N>] [--content-file <path> | --body-file <path>] [--confirm-conflict] [--allow-user-notes-edit]
  note append --id <id> --text <note> [--quote <excerpt>]
  visual render (--view workbench | --id <id> | --rel-path <rel> | --template <tid> [--version <v>]) [--scratch-dir <dir>] [--title <t>]
  lint (--file <path> | --id <id>) [--vault-root <path>]
  template list
  template show --id <tid> [--version <v>]
  template recommend [--title ...] [--url ...] [--source-type ...] [--text ...]
  template create-version --id <tid> --new-version <v> [--base-version <v>] [--changelog ...] [--name ...] [--content-file <p>]
  template diff --id <tid> --from <v1> --to <v2>
  inbox list [--status ...]
  inbox add --input <text> [--input-type ...] [--title-hint ...] [--template ...] [--dir ...]
  inbox update --id <itemId> [--status <s>] [--article-id ...] [--error ...] [--template ...] [--dir ...] [--title-hint ...]
  inbox remove --id <itemId>
  dirs list
  dirs create --dir <relDir> [--no-scan]
  dirs set-default --dir <relDir> [--no-scan]
  dirs set-writable --dir <relDir> --writable true|false
  dirs set-confirm --enabled true|false
  sync status
  sync test
  sync run [--dry-run]
  vault list [--dir <relDir>] [--query <q>] [--limit <n>]
  vault read <relPath> [--max-chars <n>]
  vault search <query> [--dir <relDir>] [--limit <n>]
  config get
  config discover
  config set [--vault <path>] [--default-dir <dir>] [--drafts-dir <path>] [--templates-dir <path>] [--attachment-mode relative|vault-wiki] [--default-agent auto|codex|claude|dsh|antigravity] [--create-vault]
  fetch --url <url> [--mode auto|direct] [--max-chars <n>]
  active-context get
  search openalex (--query <q> | --doi <d> | --work-id <id>) [--citations] [--references] [--limit <n>]
  search arxiv (--query <q> | --id <arxivId>) [--limit <n>]
  search hf-papers [--query <q>] [--limit <n>]
  search github --query <q> [--type repositories|issues] [--limit <n>]
  search hn --query <q> [--tags story|comment] [--limit <n>]
  search wikipedia --query <q> [--lang zh|en] [--limit <n>]
  source list [--stage extract|academic|web_deep|private_custom]
  source upsert --name <n> --kind site_whitelist|mcp|http|local_dir [--id <id>] [--stage <s>] [--trigger always|deep_only|disabled] [--domains a,b] [--endpoint <url>] [--env-var <VAR>] [--local-path <p>] [--role <desc>]
  source delete --id <id>
  source test --id <id>
  source set-key <ENV_VAR> (--value <val> | --stdin)
  source clear-key <ENV_VAR>
  source settings [--depth standard|deep] [--confirm-before-search | --no-confirm-before-search]
  template create --id <tid> --name <n> [--version v1.0] [--precision <p>] [--summary-focus <s>] [--search-directions a,b] [--preferred-sources a,b] [--content-file <p>] [--no-auto-suffix]
  template update --id <tid> [--version <v>] [--mode overwrite|new_version] [--new-version <v>] [--name <n>] [--precision <p>] [--summary-focus <s>] [--content-file <p>]
  template propose-patch --id <tid> [--version <v>] [--section <h>] [--content-file <p>] [--mode overwrite|new_version] [--new-version <v>] [--changelog <msg>]
  template apply-patch --id <tid> [--version <v>] [--mode overwrite|new_version] [--new-version <v>]
  template reject-patch --id <tid> --version <v>
  template set-default --id <tid> [--version <v>]
  template archive --id <tid> --version <v> [--status archived|active]`;
  process.stdout.write(usage + '\n');
}

function requireFlag(flags, name) {
  const val = flags[name];
  if (val === undefined || val === true || String(val).trim() === '') {
    throw Object.assign(new Error(`Missing required flag: --${name}`), { code: 'MISSING_FLAG' });
  }
  return String(val);
}

function syncArticleActiveContext(res, ctxOpts) {
  if (!res || !res.ok || !res.id) return;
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
        id: res.id,
        relPath: res.relPath || res.article?.relPath || '',
        templateId: res.article?.templateId || '',
        templateVersion: res.article?.templateVersion || '',
        title: res.article?.title || '',
        filePath: res.filePath || res.article?.filePath || '',
      },
      ctxOpts
    );
  } catch {
    // non-fatal active context sync
  }
}

async function main() {
  const { positionals, flags } = parseCliArgs(process.argv.slice(2));
  const json = Boolean(flags.json);
  const configPath =
    flags.config && flags.config !== true
      ? path.resolve(String(flags.config))
      : resolveDefaultConfigPath();
  const ctxOpts = { configPath };

  if (flags.help || positionals.length === 0) {
    printUsage();
    return;
  }

  const config = loadConfig(configPath);
  const [group, action] = positionals;

  let result;
  let formatter;

  if (group === 'library' && action === 'list') {
    result = scanLibrary(config, {
      ingested: flags.ingested ?? 'all',
      readStatus: flags['read-status'] && flags['read-status'] !== true ? String(flags['read-status']) : undefined,
      reviewStatus: flags['review-status'] && flags['review-status'] !== true ? String(flags['review-status']) : undefined,
      templateId: flags.template && flags.template !== true ? String(flags.template) : undefined,
      templateVersion: flags['template-version'] && flags['template-version'] !== true ? String(flags['template-version']) : undefined,
      dir: flags.dir && flags.dir !== true ? String(flags.dir) : undefined,
      query: flags.query && flags.query !== true ? String(flags.query) : undefined,
      externalModifiedOnly: Boolean(flags['external-modified-only']),
      includeArchived: Boolean(flags['include-archived']),
    });
    formatter = (items) =>
      items.length === 0
        ? '(no articles)'
        : items
            .map(
              (a) =>
                `${a.id}\t${a.ingested ? 'ingested' : 'draft'}\t${a.readStatus}/${a.reviewStatus}\t${a.externalModified ? '[MOD]' : ''}\t${a.title}`
            )
            .join('\n');
  } else if (group === 'library' && action === 'stats') {
    result = getLibraryStats(config);
  } else if (group === 'library' && action === 'get') {
    const id = requireFlag(flags, 'id');
    const article = getArticleById(config, id, { includeBody: true, includeArchived: true });
    if (!article) {
      result = { ok: false, code: 'ARTICLE_NOT_FOUND', message: `Article not found: ${id}` };
    } else {
      result = article;
      formatter = (a) => `# ${a.title} (${a.id})\nPath: ${a.filePath}\nStatus: ${a.readStatus} / ${a.reviewStatus}\n\n${a.body}`;
    }
  } else if (group === 'status' && action === 'set') {
    result = setArticleStatus(config, {
      id: requireFlag(flags, 'id'),
      readStatus: flags['read-status'] && flags['read-status'] !== true ? String(flags['read-status']) : undefined,
      reviewStatus: flags['review-status'] && flags['review-status'] !== true ? String(flags['review-status']) : undefined,
      botChatId: flags['bot-chat-id'] && flags['bot-chat-id'] !== true ? String(flags['bot-chat-id']) : undefined,
      tags: readCsvList(flags.tags),
    });
  } else if (group === 'draft' && action === 'create') {
    const body = readOptionalFile(flags['body-file'], 'body-file') ?? '';
    result = createDraft(config, {
      title: requireFlag(flags, 'title'),
      body,
      sourceTitle: flags['source-title'] && flags['source-title'] !== true ? String(flags['source-title']) : undefined,
      sourceType: flags['source-type'] && flags['source-type'] !== true ? String(flags['source-type']) : undefined,
      sources: Array.isArray(flags.source) ? flags.source : [],
      templateId: flags.template && flags.template !== true ? String(flags.template) : undefined,
      templateVersion: flags['template-version'] && flags['template-version'] !== true ? String(flags['template-version']) : undefined,
      tags: readCsvList(flags.tags),
      botChatId: flags['bot-chat-id'] && flags['bot-chat-id'] !== true ? String(flags['bot-chat-id']) : undefined,
      addUserNotesSection: Boolean(flags['add-user-notes']),
    });
    syncArticleActiveContext(result, ctxOpts);
  } else if (group === 'draft' && action === 'rename') {
    result = renameDraft(config, {
      id: requireFlag(flags, 'id'),
      newTitle: requireFlag(flags, 'title'),
    });
  } else if (group === 'ingest') {
    const payload = {
      draftId: flags['draft-id'] && flags['draft-id'] !== true ? String(flags['draft-id']) : undefined,
      articlePath: flags.file && flags.file !== true ? path.resolve(String(flags.file)) : undefined,
      title: flags.title && flags.title !== true ? String(flags.title) : undefined,
      body: readOptionalFile(flags['body-file'], 'body-file'),
      sourceTitle: flags['source-title'] && flags['source-title'] !== true ? String(flags['source-title']) : undefined,
      sourceType: flags['source-type'] && flags['source-type'] !== true ? String(flags['source-type']) : undefined,
      sources: Array.isArray(flags.source) && flags.source.length > 0 ? flags.source : undefined,
      templateId: flags.template && flags.template !== true ? String(flags.template) : undefined,
      templateVersion: flags['template-version'] && flags['template-version'] !== true ? String(flags['template-version']) : undefined,
      tags: readCsvList(flags.tags),
      targetDir: flags.dir && flags.dir !== true ? String(flags.dir) : undefined,
      createSubdir: Boolean(flags['create-subdir']),
      allowDuplicate: Boolean(flags['allow-duplicate']),
      readStatus: flags['read-status'] && flags['read-status'] !== true ? String(flags['read-status']) : undefined,
      reviewStatus: flags['review-status'] && flags['review-status'] !== true ? String(flags['review-status']) : undefined,
      attachmentMode: flags['attachment-mode'] && flags['attachment-mode'] !== true ? String(flags['attachment-mode']) : undefined,
      configPath,
    };
    result = ingestArticle(config, payload);
    syncArticleActiveContext(result, ctxOpts);
  } else if (group === 'archive') {
    const archiveId = requireFlag(flags, 'id');
    result = archiveArticle(config, { id: archiveId });
    if (result && result.ok && loadActiveEditorContext(ctxOpts)?.id === archiveId) {
      clearActiveEditorContext(ctxOpts);
    }
  } else if (group === 'patch' && (action === 'propose' || action === 'apply')) {
    const id = requireFlag(flags, 'id');
    const sectionHeading = flags.section && flags.section !== true ? String(flags.section) : undefined;
    const replacementSection = readOptionalFile(flags['content-file'], 'content-file');
    const newBody = readOptionalFile(flags['body-file'], 'body-file');
    if (action === 'propose') {
      result = proposeLocalPatch(config, { id, sectionHeading, replacementSection, newBody });
      formatter = (r) => (r.ok ? `${r.summary}\n${r.diff || '(no changes)'}` : JSON.stringify(r, null, 2));
    } else {
      result = applyLocalPatch(config, {
        id,
        sectionHeading,
        replacementSection,
        newBody,
        confirmConflict: Boolean(flags['confirm-conflict']),
        allowUserNotesEdit: Boolean(flags['allow-user-notes-edit']),
      });
      formatter = (r) => (r.ok ? `Patched ${r.id} -> ${r.filePath}\n${r.summary}\n${r.diff || ''}` : JSON.stringify(r, null, 2));
    }
  } else if (group === 'lint') {
    const vaultRoot =
      flags['vault-root'] && flags['vault-root'] !== true
        ? path.resolve(String(flags['vault-root']))
        : undefined;
    if (flags.id && flags.id !== true) {
      const article = getArticleById(config, String(flags.id), { includeBody: true, includeArchived: true });
      if (!article) {
        result = { ok: false, code: 'ARTICLE_NOT_FOUND', message: `Article not found: ${flags.id}` };
      } else {
        result = lintMarkdown(article.raw, {
          baseDir: path.dirname(article.filePath),
          vaultRoot: vaultRoot || config.vaultRoot,
        });
      }
    } else {
      const filePath = path.resolve(requireFlag(flags, 'file'));
      const raw = fs.readFileSync(filePath, 'utf8');
      result = lintMarkdown(raw, {
        baseDir: path.dirname(filePath),
        vaultRoot,
      });
    }
  } else if (group === 'template' && action === 'list') {
    result = listTemplates(config);
  } else if (group === 'template' && action === 'show') {
    const tid = requireFlag(flags, 'id');
    const ver = flags.version && flags.version !== true ? String(flags.version) : undefined;
    const tpl = getTemplate(config, tid, ver);
    result = tpl || { ok: false, code: 'TEMPLATE_NOT_FOUND', message: `Template not found: ${tid}${ver ? '@' + ver : ''}` };
  } else if (group === 'template' && action === 'recommend') {
    result = recommendTemplate(config, {
      title: flags.title && flags.title !== true ? String(flags.title) : '',
      url: flags.url && flags.url !== true ? String(flags.url) : '',
      sourceType: flags['source-type'] && flags['source-type'] !== true ? String(flags['source-type']) : '',
      text: flags.text && flags.text !== true ? String(flags.text) : '',
    });
  } else if (group === 'template' && action === 'create-version') {
    result = createTemplateVersion(config, {
      templateId: requireFlag(flags, 'id'),
      baseVersion: flags['base-version'] && flags['base-version'] !== true ? String(flags['base-version']) : undefined,
      newVersion: requireFlag(flags, 'new-version'),
      changelog: flags.changelog && flags.changelog !== true ? String(flags.changelog) : '',
      name: flags.name && flags.name !== true ? String(flags.name) : undefined,
      content: readOptionalFile(flags['content-file'], 'content-file'),
    });
  } else if (group === 'template' && action === 'diff') {
    result = diffTemplateVersions(
      config,
      requireFlag(flags, 'id'),
      requireFlag(flags, 'from'),
      requireFlag(flags, 'to')
    );
    formatter = (r) => (r.ok ? r.diff || '(no differences)' : JSON.stringify(r, null, 2));
  } else if (group === 'template' && action === 'create') {
    result = createTemplate(config, {
      templateId: requireFlag(flags, 'id'),
      version: flags.version && flags.version !== true ? String(flags.version) : 'v1.0',
      name: requireFlag(flags, 'name'),
      precision: flags.precision && flags.precision !== true ? String(flags.precision) : '精读级',
      domain: flags.domain && flags.domain !== true ? String(flags.domain) : 'custom',
      description: flags.description && flags.description !== true ? String(flags.description) : '',
      summaryFocus: flags['summary-focus'] && flags['summary-focus'] !== true ? String(flags['summary-focus']) : '',
      searchDirections: readCsvList(flags['search-directions']) || [],
      preferredSources: readCsvList(flags['preferred-sources']) || [],
      matchKeywords: readCsvList(flags.keywords) || [],
      content: readOptionalFile(flags['content-file'], 'content-file') ?? '',
      changelog: flags.changelog && flags.changelog !== true ? String(flags.changelog) : '初始创建',
      autoSuffix: !flags['no-auto-suffix'],
    });
  } else if (group === 'template' && action === 'propose-patch') {
    result = proposeTemplatePatch(config, {
      templateId: requireFlag(flags, 'id'),
      version: flags.version && flags.version !== true ? String(flags.version) : undefined,
      sectionHeading: flags.section && flags.section !== true ? String(flags.section) : undefined,
      replacementSection: flags.section ? readOptionalFile(flags['content-file'], 'content-file') : undefined,
      content: !flags.section ? readOptionalFile(flags['content-file'], 'content-file') : undefined,
      mode: flags.mode && flags.mode !== true ? String(flags.mode) : 'overwrite',
      newVersion: flags['new-version'] && flags['new-version'] !== true ? String(flags['new-version']) : undefined,
      name: flags.name && flags.name !== true ? String(flags.name) : undefined,
      precision: flags.precision && flags.precision !== true ? String(flags.precision) : undefined,
      summaryFocus: flags['summary-focus'] && flags['summary-focus'] !== true ? String(flags['summary-focus']) : undefined,
      changelog: flags.changelog && flags.changelog !== true ? String(flags.changelog) : '',
    });
  } else if (group === 'template' && action === 'apply-patch') {
    result = applyTemplateProposal(config, {
      templateId: requireFlag(flags, 'id'),
      version: flags.version && flags.version !== true ? String(flags.version) : undefined,
      mode: flags.mode && flags.mode !== true ? String(flags.mode) : undefined,
      newVersion: flags['new-version'] && flags['new-version'] !== true ? String(flags['new-version']) : undefined,
    });
  } else if (group === 'template' && action === 'reject-patch') {
    result = rejectTemplateProposal(config, {
      templateId: requireFlag(flags, 'id'),
      version: requireFlag(flags, 'version'),
    });
  } else if (group === 'template' && action === 'update') {
    result = updateTemplate(config, {
      templateId: requireFlag(flags, 'id'),
      version: flags.version && flags.version !== true ? String(flags.version) : undefined,
      mode: flags.mode && flags.mode !== true ? String(flags.mode) : 'overwrite',
      newVersion: flags['new-version'] && flags['new-version'] !== true ? String(flags['new-version']) : undefined,
      name: flags.name && flags.name !== true ? String(flags.name) : undefined,
      precision: flags.precision && flags.precision !== true ? String(flags.precision) : undefined,
      description: flags.description && flags.description !== true ? String(flags.description) : undefined,
      summaryFocus: flags['summary-focus'] && flags['summary-focus'] !== true ? String(flags['summary-focus']) : undefined,
      searchDirections: readCsvList(flags['search-directions']),
      preferredSources: readCsvList(flags['preferred-sources']),
      content: readOptionalFile(flags['content-file'], 'content-file'),
      changelog: flags.changelog && flags.changelog !== true ? String(flags.changelog) : '',
    });
  } else if (group === 'template' && action === 'set-default') {
    result = setDefaultTemplate(config, {
      templateId: requireFlag(flags, 'id'),
      version: flags.version && flags.version !== true ? String(flags.version) : '',
      configPath,
    });
  } else if (group === 'template' && action === 'archive') {
    result = setTemplateStatus(
      config,
      requireFlag(flags, 'id'),
      requireFlag(flags, 'version'),
      flags.status && flags.status !== true ? String(flags.status) : 'archived'
    );
  } else if (group === 'fetch') {
    const maxChars = flags['max-chars'] && flags['max-chars'] !== true ? Number(flags['max-chars']) : undefined;
    result = await fetchUrlReadable(requireFlag(flags, 'url'), {
      mode: flags.mode && flags.mode !== true ? String(flags.mode) : 'auto',
      maxChars: Number.isFinite(maxChars) ? maxChars : undefined,
    });
  } else if (group === 'search' && action === 'openalex') {
    const limit = flags.limit && flags.limit !== true ? Number(flags.limit) : 8;
    result = await searchOpenAlex({
      query: flags.query && flags.query !== true ? String(flags.query) : undefined,
      doi: flags.doi && flags.doi !== true ? String(flags.doi) : undefined,
      workId: flags['work-id'] && flags['work-id'] !== true ? String(flags['work-id']) : undefined,
      includeCitations: Boolean(flags.citations),
      includeReferences: Boolean(flags.references),
      limit: Number.isFinite(limit) ? limit : 8,
    });
  } else if (group === 'active-context' && action === 'get') {
    const { activeContext, staleCleared, staleReason } = resolveValidActiveContext(config, ctxOpts);
    const drafts = scanLibrary(config, { ingested: 'false', includeArchived: false });
    const firstDraft = drafts[0] || null;
    result = {
      ok: true,
      activeContext,
      ...(activeContext?.fileUrl ? { fileUrl: activeContext.fileUrl, markdownLink: activeContext.markdownLink } : {}),
      staleCleared,
      ...(staleReason ? { staleReason } : {}),
      draftCount: drafts.length,
      latestDraft: firstDraft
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
        : null,
      pendingProposalIds: Object.keys(listPendingProposals(config)),
      defaultDir: config.defaultDir,
    };
  } else if (group === 'visual' && action === 'render') {
    const view = flags.workbench
      ? 'workbench'
      : flags.view && flags.view !== true
        ? String(flags.view)
        : undefined;
    result = await writeChatVisualFile(config, {
      view,
      id: flags.id && flags.id !== true ? String(flags.id) : undefined,
      relPath: flags['rel-path'] && flags['rel-path'] !== true ? String(flags['rel-path']) : undefined,
      templateId: flags.template && flags.template !== true ? String(flags.template) : undefined,
      templateVersion: flags.version && flags.version !== true ? String(flags.version) : undefined,
      scratchDir:
        flags['scratch-dir'] && flags['scratch-dir'] !== true
          ? String(flags['scratch-dir'])
          : process.env.ORCA_CHAT_SCRATCH_DIR,
      title: flags.title && flags.title !== true ? String(flags.title) : undefined,
      pendingProposalIds: view === 'workbench' ? Object.keys(listPendingProposals(config)) : undefined,
    });
    formatter = (r) => (r.ok ? `${r.directive}\n${r.filePath} (${r.byteLength} bytes)` : r.message || JSON.stringify(r));
  } else if (group === 'note' && action === 'append') {
    result = appendUserNote(config, {
      id: requireFlag(flags, 'id'),
      noteText: requireFlag(flags, 'text'),
      quote: flags.quote && flags.quote !== true ? String(flags.quote) : '',
    });
    formatter = (r) => (r.ok ? `${r.message}: ${r.appendedLine}` : r.message || JSON.stringify(r));
  } else if (group === 'search' && action === 'hf-papers') {
    const limit = flags.limit && flags.limit !== true ? Number(flags.limit) : 6;
    result = await searchHfPapers({
      query: flags.query && flags.query !== true ? String(flags.query) : '',
      limit: Number.isFinite(limit) ? limit : 6,
    });
  } else if (group === 'search' && action === 'github') {
    const limit = flags.limit && flags.limit !== true ? Number(flags.limit) : 6;
    result = await searchGitHub({
      query: requireFlag(flags, 'query'),
      type: flags.type && flags.type !== true ? String(flags.type) : 'repositories',
      limit: Number.isFinite(limit) ? limit : 6,
    });
  } else if (group === 'search' && action === 'hn') {
    const limit = flags.limit && flags.limit !== true ? Number(flags.limit) : 6;
    result = await searchHackerNews({
      query: requireFlag(flags, 'query'),
      tags: flags.tags && flags.tags !== true ? String(flags.tags) : 'story',
      limit: Number.isFinite(limit) ? limit : 6,
    });
  } else if (group === 'search' && action === 'wikipedia') {
    const limit = flags.limit && flags.limit !== true ? Number(flags.limit) : 5;
    result = await searchWikipedia({
      query: requireFlag(flags, 'query'),
      lang: flags.lang === 'en' ? 'en' : 'zh',
      limit: Number.isFinite(limit) ? limit : 5,
    });
  } else if (group === 'search' && action === 'arxiv') {
    const limit = flags.limit && flags.limit !== true ? Number(flags.limit) : 8;
    result = await searchArxiv({
      query: flags.query && flags.query !== true ? String(flags.query) : undefined,
      arxivId: flags.id && flags.id !== true ? String(flags.id) : undefined,
      limit: Number.isFinite(limit) ? limit : 8,
    });
  } else if (group === 'source' && action === 'list') {
    result = {
      ok: true,
      ...listSourcesWithStatus(config, {
        stage: flags.stage && flags.stage !== true ? String(flags.stage) : undefined,
      }),
    };
  } else if (group === 'source' && action === 'upsert') {
    result = upsertSource(config, {
      id: flags.id && flags.id !== true ? String(flags.id) : undefined,
      name: flags.name && flags.name !== true ? String(flags.name) : undefined,
      stage: flags.stage && flags.stage !== true ? String(flags.stage) : undefined,
      kind: flags.kind && flags.kind !== true ? String(flags.kind) : undefined,
      triggerMode: flags.trigger && flags.trigger !== true ? String(flags.trigger) : undefined,
      domains: readCsvList(flags.domains),
      endpoint: flags.endpoint && flags.endpoint !== true ? String(flags.endpoint) : undefined,
      envVar: flags['env-var'] && flags['env-var'] !== true ? String(flags['env-var']) : undefined,
      localPath: flags['local-path'] && flags['local-path'] !== true ? String(flags['local-path']) : undefined,
      roleSummary: flags.role && flags.role !== true ? String(flags.role) : undefined,
    });
  } else if (group === 'source' && action === 'delete') {
    result = deleteSource(config, requireFlag(flags, 'id'));
  } else if ((group === 'source' || group === 'sources') && action === 'set-key') {
    const envVar = positionals[2] || requireFlag(flags, 'env-var');
    let rawValue = '';
    if (flags.stdin) {
      rawValue = fs.readFileSync(0, 'utf8').trim();
    } else if (flags.value !== undefined && flags.value !== true) {
      rawValue = String(flags.value);
    } else {
      throw Object.assign(new Error('Provide API key via --value <val> or --stdin'), {
        code: 'MISSING_KEY_VALUE',
      });
    }
    const res = setUserSecret(envVar, rawValue);
    result = {
      ok: true,
      envVar: res.envVar,
      configured: res.configured,
      masked: res.masked,
      secretsPath: res.secretsPath,
    };
  } else if ((group === 'source' || group === 'sources') && action === 'clear-key') {
    const envVar = positionals[2] || requireFlag(flags, 'env-var');
    const res = deleteUserSecret(envVar);
    result = {
      ok: true,
      envVar: res.envVar,
      configured: res.configured,
      masked: res.masked,
      secretsPath: res.secretsPath,
    };
  } else if (group === 'source' && action === 'test') {
    result = await testSourceConnectivity(config, requireFlag(flags, 'id'));
  } else if (group === 'source' && action === 'settings') {
    const confirmBeforeSearch = flags['confirm-before-search']
      ? true
      : flags['no-confirm-before-search']
        ? false
        : undefined;
    result = updateResearchSettings(config, {
      researchDepth: flags.depth && flags.depth !== true ? String(flags.depth) : undefined,
      confirmBeforeSearch,
    });
  } else if (group === 'inbox' && action === 'list') {
    result = listInbox(config, {
      status: flags.status && flags.status !== true ? String(flags.status) : 'all',
    });
  } else if (group === 'inbox' && action === 'add') {
    result = enqueueInboxItem(config, {
      input: requireFlag(flags, 'input'),
      inputType: flags['input-type'] && flags['input-type'] !== true ? String(flags['input-type']) : 'auto',
      titleHint: flags['title-hint'] && flags['title-hint'] !== true ? String(flags['title-hint']) : '',
      templateId: flags.template && flags.template !== true ? String(flags.template) : 'auto',
      targetDir: flags.dir && flags.dir !== true ? String(flags.dir) : '',
    });
  } else if (group === 'inbox' && action === 'update') {
    result = updateInboxItem(config, requireFlag(flags, 'id'), {
      status: flags.status && flags.status !== true ? String(flags.status) : undefined,
      articleId: flags['article-id'] && flags['article-id'] !== true ? String(flags['article-id']) : undefined,
      error: flags.error && flags.error !== true ? String(flags.error) : undefined,
      templateId: flags.template && flags.template !== true ? String(flags.template) : undefined,
      targetDir: flags.dir && flags.dir !== true ? String(flags.dir) : undefined,
      titleHint: flags['title-hint'] && flags['title-hint'] !== true ? String(flags['title-hint']) : undefined,
    });
  } else if (group === 'inbox' && action === 'remove') {
    result = removeInboxItem(config, requireFlag(flags, 'id'));
  } else if (group === 'dirs' && action === 'list') {
    result = listVaultDirs(config);
  } else if (group === 'dirs' && action === 'create') {
    result = createVaultDir(config, requireFlag(flags, 'dir'), {
      addToScanDirs: !flags['no-scan'],
      configPath,
    });
  } else if (group === 'dirs' && action === 'set-default') {
    result = setDefaultDir(config, requireFlag(flags, 'dir'), {
      addToScanDirs: !flags['no-scan'],
      configPath,
    });
  } else if (group === 'dirs' && action === 'set-writable') {
    const rawW = flags.writable;
    const writable = rawW === true || String(rawW).toLowerCase() === 'true' || String(rawW) === '1';
    result = toggleWritableDir(config, requireFlag(flags, 'dir'), writable, {
      configPath,
    });
  } else if (group === 'dirs' && action === 'set-confirm') {
    const rawE = flags.enabled;
    const enabled = rawE === true || String(rawE).toLowerCase() === 'true' || String(rawE) === '1';
    result = setRequireConfirmOnWrite(config, enabled, {
      configPath,
    });
  } else if (group === 'sync' && action === 'status') {
    const pw = getSyncPasswordStatus(config.syncConfig);
    result = {
      ok: true,
      workspaceRoot: config.vaultRoot,
      workspaceHost: config.workspaceHost,
      syncConfig: config.syncConfig,
      syncPasswordConfigured: pw.configured,
      syncPasswordMasked: pw.masked,
    };
  } else if (group === 'sync' && action === 'test') {
    result = await testSyncConnection(config);
  } else if (group === 'sync' && action === 'run') {
    result = await runFileSync(config, {}, { configPath, dryRun: Boolean(flags['dry-run']) });
  } else if (group === 'vault' && action === 'list') {
    const limitNum = flags.limit && flags.limit !== true ? Number(flags.limit) : undefined;
    result = {
      ok: true,
      ...listVaultFiles(config, {
        dir: flags.dir && flags.dir !== true ? String(flags.dir) : '',
        query: flags.query && flags.query !== true ? String(flags.query) : '',
        limit: Number.isFinite(limitNum) ? limitNum : undefined,
      }),
    };
  } else if (group === 'vault' && action === 'read') {
    const relPath = positionals[2] || requireFlag(flags, 'path');
    const maxChars = flags['max-chars'] && flags['max-chars'] !== true ? Number(flags['max-chars']) : undefined;
    result = readVaultFile(config, relPath, {
      maxChars: Number.isFinite(maxChars) ? maxChars : undefined,
    });
  } else if (group === 'vault' && action === 'search') {
    const queryText = positionals[2] || requireFlag(flags, 'query');
    const limitNum = flags.limit && flags.limit !== true ? Number(flags.limit) : undefined;
    result = searchVaultFiles(config, {
      query: queryText,
      dir: flags.dir && flags.dir !== true ? String(flags.dir) : '',
      limit: Number.isFinite(limitNum) ? limitNum : undefined,
    });
  } else if (group === 'config' && action === 'get') {
    const vaultExists = Boolean(
      config.vaultRoot && fs.existsSync(config.vaultRoot) && fs.statSync(config.vaultRoot).isDirectory()
    );
    result = {
      ok: true,
      configPath,
      vaultExists,
      config,
    };
  } else if (group === 'config' && action === 'discover') {
    result = {
      ok: true,
      vaults: discoverObsidianVaults(),
    };
  } else if (group === 'config' && action === 'set') {
    const patch = {};
    if (flags.vault && flags.vault !== true) patch.vaultRoot = String(flags.vault);
    if (flags['default-dir'] && flags['default-dir'] !== true) patch.defaultDir = String(flags['default-dir']);
    if (flags['drafts-dir'] && flags['drafts-dir'] !== true) patch.draftsDir = String(flags['drafts-dir']);
    if (flags['templates-dir'] && flags['templates-dir'] !== true) patch.templatesDir = String(flags['templates-dir']);
    if (flags['attachment-mode'] && flags['attachment-mode'] !== true) patch.attachmentMode = String(flags['attachment-mode']);
    if (flags['default-agent'] && flags['default-agent'] !== true) patch.defaultAgent = String(flags['default-agent']);
    result = updateStorageConfig(config, patch, {
      configPath,
      createVaultIfMissing: Boolean(flags['create-vault']),
    });
  } else {
    throw Object.assign(new Error(`Unknown command: ${positionals.join(' ')}`), {
      code: 'UNKNOWN_COMMAND',
    });
  }

  printOutput(result, { json, text: formatter });

  if (result && typeof result === 'object' && result.ok === false) {
    process.exitCode = 1;
  } else if (result && typeof result === 'object' && result.valid === false && group === 'lint') {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  const payload = {
    ok: false,
    code: err?.code || 'CLI_ERROR',
    message: err?.message || String(err),
  };
  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
  } else {
    process.stderr.write(`[${payload.code}] ${payload.message}\n`);
  }
  process.exitCode = 1;
});
