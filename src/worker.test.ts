import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing';
import {
  archiveArticle,
  buildMarkdownFileLink,
  createDraft,
  findDuplicateBySource,
  getArticleById,
  ingestArticle,
  loadConfig,
  renderChatVisualHtml,
  renderWorkbenchVisualHtml,
  splitFrontmatter,
  syncBridgeToSource,
  syncSourceToBridge,
  toFileUrl,
} from './core/index.mjs';
import * as workerModule from './worker';

let tmpRoot = '';
let activeWorker: TestWorker | undefined;
let prevConfigEnv: string | undefined;
let prevSourcesEnv: string | undefined;
let prevSecretsEnv: string | undefined;
let prevActiveCtxEnv: string | undefined;
let hasSavedEnv = false;

afterEach(async () => {
  if (activeWorker) {
    await activeWorker.deactivate();
    activeWorker = undefined;
  }
  if (hasSavedEnv) {
    if (prevConfigEnv === undefined) delete process.env.RESEARCH_READER_CONFIG;
    else process.env.RESEARCH_READER_CONFIG = prevConfigEnv;
    if (prevSourcesEnv === undefined) delete process.env.RESEARCH_READER_SOURCES;
    else process.env.RESEARCH_READER_SOURCES = prevSourcesEnv;
    if (prevSecretsEnv === undefined) delete process.env.RESEARCH_READER_SECRETS;
    else process.env.RESEARCH_READER_SECRETS = prevSecretsEnv;
    if (prevActiveCtxEnv === undefined) delete process.env.RESEARCH_READER_ACTIVE_CONTEXT;
    else process.env.RESEARCH_READER_ACTIVE_CONTEXT = prevActiveCtxEnv;
    hasSavedEnv = false;
  }
  if (tmpRoot && fs.existsSync(tmpRoot)) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    tmpRoot = '';
  }
});

function setupSandbox() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'research-reader-worker-'));
  prevConfigEnv = process.env.RESEARCH_READER_CONFIG;
  prevSourcesEnv = process.env.RESEARCH_READER_SOURCES;
  prevSecretsEnv = process.env.RESEARCH_READER_SECRETS;
  prevActiveCtxEnv = process.env.RESEARCH_READER_ACTIVE_CONTEXT;
  hasSavedEnv = true;
  process.env.RESEARCH_READER_CONFIG = path.join(tmpRoot, 'config.json');
  process.env.RESEARCH_READER_SOURCES = path.join(tmpRoot, 'sources.json');
  process.env.RESEARCH_READER_SECRETS = path.join(tmpRoot, 'secrets.json');
  process.env.RESEARCH_READER_ACTIVE_CONTEXT = path.join(tmpRoot, 'active-context.json');
  const vaultRoot = path.join(tmpRoot, 'vault');
  const draftsDir = path.join(tmpRoot, 'drafts');
  const templatesDir = path.join(tmpRoot, 'templates');
  const inboxPath = path.join(draftsDir, 'inbox.json');
  const defaultDir = 'orca_文章解读';

  fs.mkdirSync(path.join(vaultRoot, defaultDir), { recursive: true });
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.mkdirSync(templatesDir, { recursive: true });

  fs.writeFileSync(
    path.join(templatesDir, 'paper-deep.v1.0.md'),
    [
      '---',
      'template_id: paper-deep',
      'version: v1.0',
      'name: 论文深度精读',
      'domain: paper',
      'description: 测试模板',
      'status: active',
      'match_keywords: [arxiv, paper]',
      'source_types: [paper]',
      'changelog: init',
      '---',
      '',
      '## 核心结论',
      '总结核心贡献。',
      '',
    ].join('\n'),
    'utf8'
  );

  const config = loadConfig(undefined, {
    vaultRoot,
    defaultDir,
    scanDirs: [defaultDir],
    draftsDir,
    templatesDir,
    inboxPath,
    attachmentMode: 'relative',
    defaultTemplateId: 'paper-deep',
  });

  const draft = createDraft(config, {
    title: '测试论文精读',
    sourceTitle: 'Test Paper',
    sourceType: 'paper',
    sources: ['https://arxiv.org/abs/2501.12345'],
    templateId: 'paper-deep',
    templateVersion: 'v1.0',
    body: [
      '# 测试论文精读',
      '',
      '## 摘要',
      '这是一个隔离目录测试正文，含行内公式 $E = mc^2$。',
      '',
      '## 我的批注',
      '<!-- USER_NOTES_START -->',
      '- 人工批注不可修改',
      '<!-- USER_NOTES_END -->',
      '',
    ].join('\n'),
  });

  const host = mockHost({
    settings: {
      vaultRoot,
      defaultDir,
      scanDirs: defaultDir,
      draftsDir,
      templatesDir,
      inboxPath,
      attachmentMode: 'relative',
      defaultTemplate: 'paper-deep',
      defaultAgent: 'codex',
    },
    storage: {
      skipExternalOpen: true,
    },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws_local_1',
            kind: 'folder',
            name: 'Research',
            project: 'Research',
            projectId: 'proj_1',
            path: tmpRoot,
            branch: null,
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'agent.launch': { terminalId: 'term_review_1' },
      'automation.list': { automations: [], truncated: false },
      'automation.create': { automationId: 'auto_batch_1' },
      'editor.open': { opened: true },
      'statusBar.update': { ok: true },
      'notifications.show': { delivered: true },
    },
  });

  return { vaultRoot, draftsDir, templatesDir, inboxPath, defaultDir, config, draft, host };
}

test('worker covers snapshot, lossless status update, ingest, lint, obsidian open, launch review and archive', async () => {
  const { config, draft, host, vaultRoot } = setupSandbox();
  activeWorker = await mountWorker(workerModule, { host });

  // 1. snapshot
  const snap = await activeWorker.request('library.snapshot', undefined);
  assert.equal(snap.articles.length, 1);
  assert.equal(snap.stats.drafts, 1);
  assert.ok(snap.templates.length >= 3);
  assert.ok(snap.templates.some((t) => t.templateId === 'paper-deep' && t.source === 'user'));
  assert.equal(snap.config.vaultRoot, path.resolve(vaultRoot));

  // 2. setStatus must preserve body bytes exactly
  const beforeRaw = fs.readFileSync(draft.filePath, 'utf8');
  const beforeBody = splitFrontmatter(beforeRaw).body;

  const statusRes = await activeWorker.request('article.setStatus', {
    id: draft.id,
    readStatus: 'reading',
    reviewStatus: 'reviewed',
  });
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.article?.readStatus, 'reading');
  assert.equal(statusRes.article?.reviewStatus, 'reviewed');

  const afterRaw = fs.readFileSync(draft.filePath, 'utf8');
  const afterBody = splitFrontmatter(afterRaw).body;
  assert.equal(Buffer.from(afterBody, 'utf8').equals(Buffer.from(beforeBody, 'utf8')), true);

  // 3. lint draft
  const lintRes = await activeWorker.request('article.lint', { id: draft.id });
  assert.equal(lintRes.ok, true);
  assert.equal(lintRes.lint?.valid, true);

  // 4. ingest draft into isolated vault
  const ingestRes = await activeWorker.request('article.ingest', {
    draftId: draft.id,
    targetDir: 'orca_文章解读',
  });
  assert.equal(ingestRes.ok, true);
  assert.ok(ingestRes.filePath && ingestRes.filePath.startsWith(vaultRoot));

  // 5. openInObsidian skips real spawn and returns obsidian:// URI
  const openRes = await activeWorker.request('article.openInObsidian', { id: draft.id });
  assert.equal(openRes.ok, true);
  assert.equal(openRes.launched, false);
  assert.ok(openRes.uri.startsWith('obsidian://open?path='));

  // 6. launchReview calls workspace.list + agent.launch
  const reviewRes = await activeWorker.request('article.launchReview', {
    id: draft.id,
    focus: '检查公式推导',
  });
  assert.equal(reviewRes.ok, true);
  assert.equal(reviewRes.terminalId, 'term_review_1');
  assert.ok(host.callsOf('workspace.list').length >= 1);
  assert.equal(host.callsOf('agent.launch').length, 1);

  // 7. archive moves file into _archive without hard delete
  const archiveRes = await activeWorker.request('article.archive', { id: draft.id });
  assert.equal(archiveRes.ok, true);
  assert.ok(archiveRes.archivedPath && fs.existsSync(archiveRes.archivedPath));
  assert.ok(archiveRes.archivedPath?.includes('_archive'));
  assert.equal(getArticleById(config, draft.id, { includeArchived: true })?.archived, true);

  assert.deepEqual(activeWorker.refusals, []);
});

test('worker covers inbox, automation, template version derivation, and vault dir management', async () => {
  const { host, vaultRoot, templatesDir } = setupSandbox();
  activeWorker = await mountWorker(workerModule, { host });

  // inbox enqueue + remove
  const enq = await activeWorker.request('inbox.enqueue', {
    input: 'https://arxiv.org/abs/2502.99999',
    titleHint: '新队列论文',
    templateId: 'paper-deep',
    targetDir: 'orca_文章解读',
  });
  assert.equal(enq.ok, true);
  assert.ok(enq.item?.id);

  const rem = await activeWorker.request('inbox.remove', { itemId: enq.item!.id });
  assert.equal(rem.ok, true);

  // inbox launchSingle
  const launchSingle = await activeWorker.request('inbox.launchSingle', {
    input: 'https://example.org/post',
    templateId: 'auto',
    targetDir: 'orca_文章解读',
  });
  assert.equal(launchSingle.ok, true);
  assert.equal(launchSingle.terminalId, 'term_review_1');

  // automation.createBatch
  const autoRes = await activeWorker.request('automation.createBatch', {
    name: '每日批量研读',
    schedule: '0 8 * * *',
  });
  assert.equal(autoRes.ok, true, autoRes.message);
  assert.equal(autoRes.automationId, 'auto_batch_1');
  assert.equal(host.callsOf('automation.create').length, 1);

  // template.createVersion + template.openFile
  const tplRes = await activeWorker.request('template.createVersion', {
    templateId: 'paper-deep',
    baseVersion: 'v1.0',
    newVersion: 'v1.1',
    changelog: '新增复现难度评估',
  });
  assert.equal(tplRes.ok, true);
  assert.equal(fs.existsSync(path.join(templatesDir, 'paper-deep.v1.1.md')), true);

  const tplOpenRes = await activeWorker.request('template.openFile', {
    templateId: 'paper-deep',
    version: 'v1.1',
  });
  assert.equal(tplOpenRes.ok, true);
  assert.equal(tplOpenRes.mode, 'skipped', `${tplOpenRes.message} | logs=${activeWorker.logs.join('; ')}`);
  assert.equal(tplOpenRes.path?.endsWith('paper-deep.v1.1.md'), true);

  // dirs.create + dirs.setDefault + reject traversal
  const badDir = await activeWorker.request('dirs.create', {
    relDir: '../escape',
    addToScanDirs: true,
  });
  assert.equal(badDir.ok, false);

  const createDirRes = await activeWorker.request('dirs.create', {
    relDir: '论文/Agent',
    addToScanDirs: true,
  });
  assert.equal(createDirRes.ok, true);
  assert.equal(fs.existsSync(path.join(vaultRoot, '论文', 'Agent')), true);

  const setDefRes = await activeWorker.request('dirs.setDefault', {
    relDir: '论文/Agent',
    addToScanDirs: true,
  });
  assert.equal(setDefRes.ok, true);
  assert.equal(setDefRes.defaultDir, '论文/Agent');
  assert.equal(host.data().settings.defaultDir, '论文/Agent');

  // commands
  const refreshMsg = await activeWorker.command('research.refresh');
  assert.equal(typeof refreshMsg, 'string');
  const lintAllMsg = await activeWorker.command('research.lintAll');
  assert.equal(typeof lintAllMsg, 'string');
  const openCmdMsg = await activeWorker.command('research.openObsidianFolder');
  assert.equal(typeof openCmdMsg, 'string');
  assert.ok(String(openCmdMsg).includes('skipped open'));

  // V2 handlers: article.getPreview, article.openInOrca, template.setDefault, dirs.toggleScan
  const previewDraft = createDraft(
    {
      ...buildDefaultTestConfig(host),
    },
    {
      title: 'V2 预览测试',
      body: '# V2 预览测试\n\n这里是用于 preview 的正文。\n',
      sources: ['https://example.org/v2-preview'],
    }
  );
  const snapWithV2 = await activeWorker.request('library.snapshot', {});
  assert.equal(typeof snapWithV2.config.defaultTemplateVersion, 'string');
  assert.ok(host.callsOf('statusBar.update').length >= 1);

  const prevRes = await activeWorker.request('article.getPreview', { id: previewDraft.id });
  assert.equal(prevRes.ok, true);
  assert.ok(prevRes.markdown?.includes('这里是用于 preview 的正文'));

  const openOrcaRes = await activeWorker.request('article.openInOrca', { id: previewDraft.id });
  assert.equal(openOrcaRes.ok, true);
  assert.ok(openOrcaRes.mode === 'editor' || openOrcaRes.mode === 'skipped');

  const setTplRes = await activeWorker.request('template.setDefault', {
    templateId: 'paper-deep',
    version: 'v1.1',
  });
  assert.equal(setTplRes.ok, true);
  assert.equal(setTplRes.defaultTemplate, 'paper-deep');
  assert.equal(setTplRes.defaultTemplateVersion, 'v1.1');

  // Cannot remove current default dir from scanDirs
  const denyRemoveDef = await activeWorker.request('dirs.toggleScan', {
    relDir: '论文/Agent',
    enabled: false,
  });
  assert.equal(denyRemoveDef.ok, false);
  assert.equal(denyRemoveDef.code, 'CANNOT_REMOVE_DEFAULT_DIR');

  // Can toggle non-default dir off and back on
  const toggleOff = await activeWorker.request('dirs.toggleScan', {
    relDir: 'orca_文章解读',
    enabled: false,
  });
  assert.equal(toggleOff.ok, true);
  assert.equal(toggleOff.scanDirs?.includes('orca_文章解读'), false);
  const toggleOn = await activeWorker.request('dirs.toggleScan', {
    relDir: 'orca_文章解读',
    enabled: true,
  });
  assert.equal(toggleOn.ok, true);
  assert.equal(toggleOn.scanDirs?.includes('orca_文章解读'), true);

  // V3 handlers: article.openReviewEditor, article.listSections, article.refineSelection
  const reviewEditorRes = await activeWorker.request('article.openReviewEditor', {
    id: previewDraft.id,
  });
  assert.equal(reviewEditorRes.ok, true);
  assert.equal(reviewEditorRes.mode, 'skipped');

  const secDraft = createDraft(
    {
      ...buildDefaultTestConfig(host),
    },
    {
      title: 'V3 章节解析测试',
      body: '# V3 章节解析测试\n\n## 1. 核心判断\n\n内容 A\n\n```bash\n# 注释不算标题\n```\n\n### 1.1 反例边界\n\n内容 B\n',
      sources: ['https://example.org/v3-sections'],
    }
  );
  const secRes = await activeWorker.request('article.listSections', { id: secDraft.id });
  assert.equal(secRes.ok, true);
  assert.equal(secRes.sections.length, 2);
  assert.equal(secRes.sections[0].heading, '1. 核心判断');
  assert.equal(secRes.sections[1].heading, '1.1 反例边界');

  const refineRes = await activeWorker.request('article.refineSelection', {
    id: secDraft.id,
    selectedText: '内容 A',
    instruction: '精炼这段表达',
    sectionHeading: '1. 核心判断',
  });
  assert.equal(refineRes.ok, true);
  assert.equal(refineRes.route, 'agent-launch');

  // V4 handlers: article.getFull, article.saveBody, pendingProposals, accept/reject proposal
  const fullRes = await activeWorker.request('article.getFull', { id: secDraft.id });
  assert.equal(fullRes.ok, true);
  assert.ok(fullRes.body?.includes('内容 A'));
  assert.equal((fullRes.sections?.length || 0) >= 2, true);

  const saveRes = await activeWorker.request('article.saveBody', {
    id: secDraft.id,
    body: fullRes.body!.replace('内容 A', '内容 A（Canvas 就地修订）'),
  });
  assert.equal(saveRes.ok, true);
  const afterSave = await activeWorker.request('article.getFull', { id: secDraft.id });
  assert.ok(afterSave.body?.includes('内容 A（Canvas 就地修订）'));

  const core = await import('./core/index.mjs');
  const prop = core.proposeLocalPatch(buildDefaultTestConfig(host), {
    id: secDraft.id,
    sectionHeading: '## 1. 核心判断',
    replacementSection: '内容 A（Bot 提案优化版）',
  });
  assert.equal(prop.ok, true);
  const snapWithProp = await activeWorker.request('library.snapshot', {});
  assert.ok(snapWithProp.pendingProposals[secDraft.id]);

  const rejRes = await activeWorker.request('article.rejectProposal', { id: secDraft.id });
  assert.equal(rejRes.ok, true);
  const snapAfterRej = await activeWorker.request('library.snapshot', {});
  assert.equal(snapAfterRej.pendingProposals[secDraft.id], undefined);

  core.proposeLocalPatch(buildDefaultTestConfig(host), {
    id: secDraft.id,
    sectionHeading: '## 1. 核心判断',
    replacementSection: '内容 A（待接受提案）',
  });
  const accRes = await activeWorker.request('article.acceptProposal', { id: secDraft.id });
  assert.equal(accRes.ok, true);
  const afterAcc = await activeWorker.request('article.getFull', { id: secDraft.id });
  assert.ok(afterAcc.body?.includes('内容 A（待接受提案）'));

  // V5 handlers: full Vault browsing, native note edit (zero FM mutation), sendToBot, adopt, config update
  const s = host.data().settings as Record<string, string>;
  const existingDir = path.join(s.vaultRoot, '行业调研');
  fs.mkdirSync(existingDir, { recursive: true });
  const existingNotePath = path.join(existingDir, 'market.md');
  fs.writeFileSync(existingNotePath, '---\norigin: manual\n---\n\n# 推理市场笔记\n\n算力成本趋势。\n', 'utf8');

  const v5Snap = await activeWorker.request('library.snapshot', {});
  assert.equal(v5Snap.vaultExists, true);
  assert.ok(Array.isArray(v5Snap.discoveredVaults));
  assert.ok(v5Snap.vaultFiles.some((f) => f.relPath === '行业调研/market.md' && !f.isManaged));

  const readNative = await activeWorker.request('vault.readFile', { relPath: '行业调研/market.md' });
  assert.equal(readNative.ok, true);
  assert.equal(readNative.kind, 'vault-note');
  assert.ok(readNative.body?.includes('算力成本趋势。'));

  const saveNative = await activeWorker.request('vault.saveFile', {
    relPath: '行业调研/market.md',
    body: '\n# 推理市场笔记\n\n算力成本持续下降。\n',
  });
  assert.equal(saveNative.ok, true);
  assert.equal(saveNative.isManaged, false);
  const rawAfterNativeSave = fs.readFileSync(existingNotePath, 'utf8');
  assert.ok(rawAfterNativeSave.startsWith('---\norigin: manual\n---\n'));
  assert.equal(rawAfterNativeSave.includes('last_agent_hash:'), false);

  const sendNative = await activeWorker.request('vault.sendToBot', {
    relPath: '行业调研/market.md',
    selectedText: '算力成本持续下降',
    instruction: '补充反例来源',
  });
  assert.equal(sendNative.ok, true);
  assert.equal(sendNative.route, 'agent-launch');

  const adoptRes = await activeWorker.request('vault.adopt', { relPath: '行业调研/market.md' });
  assert.equal(adoptRes.ok, true);
  assert.equal(adoptRes.alreadyManaged, false);
  assert.ok(adoptRes.id);

  const discoverRes = await activeWorker.request('config.discoverVaults', {});
  assert.equal(discoverRes.ok, true);
  assert.ok(Array.isArray(discoverRes.vaults));

  const altVault = path.join(tmpRoot, 'alt-vault');
  const updRes = await activeWorker.request('config.updateStorage', {
    vaultRoot: altVault,
    defaultDir: 'reading',
    defaultAgent: 'dsh',
    createVaultIfMissing: true,
  });
  assert.equal(updRes.ok, true);
  assert.equal(updRes.vaultExists, true);
  assert.equal(updRes.config?.defaultAgent, 'dsh');
  assert.equal(fs.existsSync(altVault), true);

  assert.deepEqual(activeWorker.refusals, []);
});

test('worker V6 covers sources registry CRUD, research settings, dual-entry template CRUD, diff, and reanalyze', async () => {
  const { draft, host, vaultRoot } = setupSandbox();
  const prevSourcesEnv = process.env.RESEARCH_READER_SOURCES;
  process.env.RESEARCH_READER_SOURCES = path.join(path.dirname(vaultRoot), 'sources.json');
  try {
    activeWorker = await mountWorker(workerModule, { host });

    // 1. snapshot carries sourcesSnapshot and 6+ templates
    const snap = await activeWorker.request('library.snapshot', undefined);
    assert.ok(snap.sourcesSnapshot);
    assert.equal(snap.sourcesSnapshot.stages.length, 4);
    assert.equal(snap.sourcesSnapshot.researchDepth, 'standard');
    assert.ok(snap.templates.length >= 3);

    // 2. sources.updateSettings + upsert + test + delete
    const setRes = await activeWorker.request('sources.updateSettings', {
      researchDepth: 'deep',
      confirmBeforeSearch: true,
    });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.researchDepth, 'deep');
    assert.equal(setRes.confirmBeforeSearch, true);

    const addRes = await activeWorker.request('sources.upsert', {
      source: {
        name: 'OpenReview',
        kind: 'site_whitelist',
        stage: 'academic',
        domains: ['openreview.net'],
        roleSummary: '同行评审意见检索',
      },
    });
    assert.equal(addRes.ok, true);
    assert.ok(addRes.source?.id);

    const testRes = await activeWorker.request('sources.test', { id: addRes.source!.id });
    assert.equal(testRes.ok, true);

    const delRes = await activeWorker.request('sources.delete', { id: addRes.source!.id });
    assert.equal(delRes.ok, true);

    // 3. template.create, get, update (new_version), diff, setStatus, sendToBot
    const cRes = await activeWorker.request('template.create', {
      templateId: 'v6-demo',
      name: 'V6 演示模板',
      precision: '调研级',
      summaryFocus: '初读演示焦点',
      searchDirections: ['方向 1', '方向 2'],
      preferredSources: ['openalex', 'local_vault'],
      content: '# 演示骨架\n\n## 核心结论\n',
    });
    assert.equal(cRes.ok, true);

    const gRes = await activeWorker.request('template.get', { templateId: 'v6-demo', version: 'v1.0' });
    assert.equal(gRes.ok, true);
    assert.equal(gRes.template?.precision, '调研级');

    const uRes = await activeWorker.request('template.update', {
      templateId: 'v6-demo',
      version: 'v1.0',
      mode: 'new_version',
      summaryFocus: '升级后的初读焦点',
      changelog: '升级测试',
    });
    assert.equal(uRes.ok, true);
    assert.equal(uRes.version, 'v1.1');

    const dRes = await activeWorker.request('template.diff', {
      templateId: 'v6-demo',
      fromVersion: 'v1.0',
      toVersion: 'v1.1',
    });
    assert.equal(dRes.ok, true);
    assert.ok((dRes.diff || '').includes('升级后的初读焦点'));

    const archRes = await activeWorker.request('template.setStatus', {
      templateId: 'v6-demo',
      version: 'v1.0',
      status: 'archived',
    });
    assert.equal(archRes.ok, true);
    assert.equal(archRes.status, 'archived');

    const botRes = await activeWorker.request('template.sendToBot', {
      templateId: 'v6-demo',
      version: 'v1.1',
    });
    assert.equal(botRes.ok, true);

    // 4. article.reanalyze routes cleanly with blueprint info
    const reRes = await activeWorker.request('article.reanalyze', {
      id: draft.id,
      templateId: 'cross-insight',
      extraDirection: '国内海洋与工业案例',
    });
    assert.equal(reRes.ok, true);

    assert.deepEqual(activeWorker.refusals, []);
  } finally {
    if (prevSourcesEnv === undefined) delete process.env.RESEARCH_READER_SOURCES;
    else process.env.RESEARCH_READER_SOURCES = prevSourcesEnv;
  }
});

test('worker V8 covers mermaid.render, vault.readAsset, config.setConfirmTemplate, auto-suffix create and template proposals', async () => {
  const { host, vaultRoot } = setupSandbox();
  activeWorker = await mountWorker(workerModule, { host });

  const assetsDir = path.join(vaultRoot, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(assetsDir, 'v8-dot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  // 1. mermaid.render offline SVG
  const mmd = await activeWorker.request('mermaid.render', {
    code: 'flowchart TD\n  A["Start"] --> B["Done"]',
    theme: 'dark',
  });
  assert.equal(mmd.ok, true);
  assert.ok((mmd.svg || '').startsWith('<svg'));

  // 2. vault.readAsset sandboxed image read
  const img = await activeWorker.request('vault.readAsset', { target: 'v8-dot.png' });
  assert.equal(img.ok, true);
  assert.equal(img.mimeType, 'image/png');
  assert.ok((img.dataUrl || '').startsWith('data:image/png;base64,'));

  // 3. config.setConfirmTemplate toggle
  const cfgOff = await activeWorker.request('config.setConfirmTemplate', { enabled: false });
  assert.equal(cfgOff.ok, true);
  assert.equal(cfgOff.confirmTemplateBeforeRun, false);

  // 4. template.create auto-suffix on collision
  const dup = await activeWorker.request('template.create', {
    templateId: 'video-script',
    name: '视频脚本 · 3-5分钟知识拆解与视频分镜',
    content: '# Custom Copy',
    autoSuffix: true,
  });
  assert.equal(dup.ok, true);
  assert.equal(dup.autoSuffixed, true);
  assert.equal(dup.templateId, 'video-script-2');

  // 5. template.proposePatch -> reject -> proposePatch -> acceptProposal
  const p1 = await activeWorker.request('template.proposePatch', {
    templateId: 'video-script-2',
    version: 'v1.0',
    content: '# Custom Copy\n\n## Added\n- check',
  });
  assert.equal(p1.ok, true);
  const r1 = await activeWorker.request('template.rejectProposal', {
    templateId: 'video-script-2',
    version: 'v1.0',
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.cleared, true);

  const p2 = await activeWorker.request('template.proposePatch', {
    templateId: 'video-script-2',
    version: 'v1.0',
    content: '# Custom Copy\n\n## Added\n- accepted line',
  });
  assert.equal(p2.ok, true);
  const a2 = await activeWorker.request('template.acceptProposal', {
    templateId: 'video-script-2',
    version: 'v1.0',
  });
  assert.equal(a2.ok, true);
  assert.ok((a2.template?.body || '').includes('accepted line'));
  assert.deepEqual(activeWorker.refusals, []);
});

test('worker V9 covers sources.configure (masked 0600 key), editor.openTarget, editor.resolveContext, and template.saveRawFromEditor', async () => {
  const { draft, host, vaultRoot } = setupSandbox();
  const studyDir = path.join(vaultRoot, 'study-notes');
  fs.mkdirSync(studyDir, { recursive: true });
  const nativeNoteRaw = '---\norigin: obsidian\n---\n# 原生注意力笔记\n\n仅正文可改。\n';
  fs.writeFileSync(path.join(studyDir, 'attn.md'), nativeNoteRaw, 'utf8');

  activeWorker = await mountWorker(workerModule, { host });

  // 1. Add custom keyed sources to verify sources.configure saves secrets securely without returning plaintext
  await activeWorker.request('sources.upsert', {
    source: {
      id: 'custom_reader_w',
      name: 'Custom Reader',
      kind: 'http',
      stage: 'extract',
      endpoint: 'https://api.example.org/reader',
      envVar: 'CUSTOM_SHARED_W_KEY',
    },
  });
  await activeWorker.request('sources.upsert', {
    source: {
      id: 'custom_search_w',
      name: 'Custom Search',
      kind: 'http',
      stage: 'web_deep',
      endpoint: 'https://api.example.org/search',
      envVar: 'CUSTOM_SHARED_W_KEY',
    },
  });
  const fakeKey = 'zp-worker-test-secret-5566';
  const cfgRes = await activeWorker.request('sources.configure', {
    id: 'custom_search_w',
    apiKey: fakeKey,
    testAfterSave: false,
  });
  assert.equal(cfgRes.ok, true);
  assert.equal(cfgRes.source?.status, 'ready');
  assert.equal(cfgRes.source?.keySource, 'secrets_file');
  assert.equal(cfgRes.source?.keyMasked, '••••5566');
  assert.equal(JSON.stringify(cfgRes).includes(fakeKey), false);
  const cReader = cfgRes.snapshot?.sources.find((s) => s.id === 'custom_reader_w');
  assert.equal(cReader?.keyConfigured, true);

  const clrRes = await activeWorker.request('sources.configure', {
    id: 'custom_search_w',
    clearApiKey: true,
  });
  assert.equal(clrRes.ok, true);
  assert.equal(clrRes.source?.status, 'needs_key');

  // Verify V10 editor.notifyFocused updates active-context.json
  const focusRes = await activeWorker.request('editor.notifyFocused', {
    kind: 'article',
    id: draft.id,
    title: draft.title,
  });
  assert.equal(focusRes.ok, true);
  const activeCtx = JSON.parse(fs.readFileSync(process.env.RESEARCH_READER_ACTIVE_CONTEXT!, 'utf8'));
  assert.equal(activeCtx.id, draft.id);

  // 2. editor.openTarget for draft, native Vault note, and bundled template
  const openArt = await activeWorker.request('editor.openTarget', { kind: 'article', id: draft.id });
  assert.equal(openArt.ok, true);
  assert.equal(openArt.mode, 'skipped');

  const openVault = await activeWorker.request('editor.openTarget', {
    kind: 'vault-note',
    relPath: 'study-notes/attn.md',
  });
  assert.equal(openVault.ok, true);

  const openTpl = await activeWorker.request('editor.openTarget', {
    kind: 'template',
    templateId: 'video-script',
    version: 'v1.0',
  });
  assert.equal(openTpl.ok, true);

  // 3. editor.resolveContext identifies all 3 kinds cleanly
  const draftRaw = fs.readFileSync(draft.filePath, 'utf8');
  const ctxArt = await activeWorker.request('editor.resolveContext', { rawText: draftRaw });
  assert.equal(ctxArt.ok, true);
  assert.equal(ctxArt.kind, 'article');
  assert.equal(ctxArt.article?.id, draft.id);
  assert.ok(ctxArt.vaultFiles.length >= 1);

  const ctxVault = await activeWorker.request('editor.resolveContext', { rawText: nativeNoteRaw });
  assert.equal(ctxVault.ok, true);
  assert.equal(ctxVault.kind, 'vault-note');
  assert.equal(ctxVault.vaultNote?.relPath, 'study-notes/attn.md');

  const tplGet = await activeWorker.request('template.get', {
    templateId: 'video-script',
    version: 'v1.0',
  });
  assert.equal(tplGet.ok, true);
  const ctxTpl = await activeWorker.request('editor.resolveContext', {
    rawText: tplGet.template?.raw || '',
  });
  assert.equal(ctxTpl.ok, true);
  assert.equal(ctxTpl.kind, 'template');
  assert.equal(ctxTpl.template?.templateId, 'video-script');

  // 4. template.saveRawFromEditor Copy-on-Write from bundled template
  const rawEdited = `${tplGet.template?.raw || ''}\n\n## 编辑区新增检查\n- [ ] 检查口播节奏\n`;
  const saveTpl = await activeWorker.request('template.saveRawFromEditor', {
    templateId: 'video-script',
    version: 'v1.0',
    rawText: rawEdited,
    mode: 'overwrite',
  });
  assert.equal(saveTpl.ok, true);
  assert.equal(saveTpl.copiedFromBundled, true);
  assert.ok((saveTpl.template?.body || '').includes('检查口播节奏'));

  assert.deepEqual(activeWorker.refusals, []);
});

test('worker editor.notifyFocused persists active-context.json for article, vault-note, and template', async () => {
  const { draft, host } = setupSandbox();
  const prevActiveCtx = process.env.RESEARCH_READER_ACTIVE_CONTEXT;
  const ctxPath = path.join(path.dirname(draft.filePath), 'mobile-active-context.json');
  process.env.RESEARCH_READER_ACTIVE_CONTEXT = ctxPath;
  try {
    activeWorker = await mountWorker(workerModule, { host });

    const rArt = await activeWorker.request('editor.notifyFocused', {
      kind: 'article',
      id: draft.id,
      relPath: '',
      title: '测试论文精读',
      filePath: draft.filePath,
    });
    assert.equal(rArt.ok, true);
    const savedArt = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
    assert.equal(savedArt.kind, 'article');
    assert.equal(savedArt.id, draft.id);
    assert.equal(savedArt.title, '测试论文精读');
    assert.equal(savedArt.filePath, draft.filePath);

    const rVault = await activeWorker.request('editor.notifyFocused', {
      kind: 'vault-note',
      relPath: 'temp/temp.md',
      title: 'temp',
    });
    assert.equal(rVault.ok, true);
    const savedVault = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
    assert.equal(savedVault.kind, 'vault-note');
    assert.equal(savedVault.relPath, 'temp/temp.md');
    assert.equal(savedVault.title, 'temp');

    const rTpl = await activeWorker.request('editor.notifyFocused', {
      kind: 'template',
      templateId: 'paper-deep',
      templateVersion: 'v1.0',
      title: '论文精读',
    });
    assert.equal(rTpl.ok, true);
    const savedTpl = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
    assert.equal(savedTpl.kind, 'template');
    assert.equal(savedTpl.templateId, 'paper-deep');
    assert.equal(savedTpl.templateVersion, 'v1.0');
    assert.equal(savedTpl.title, '论文精读');

    assert.deepEqual(activeWorker.refusals, []);
  } finally {
    if (prevActiveCtx === undefined) delete process.env.RESEARCH_READER_ACTIVE_CONTEXT;
    else process.env.RESEARCH_READER_ACTIVE_CONTEXT = prevActiveCtx;
  }
});

test('worker falls back stale defaultTemplate paper-deep to bundled cross-insight when user templatesDir is empty', async () => {
  const { vaultRoot } = setupSandbox();
  const emptyTemplatesDir = path.join(path.dirname(vaultRoot), 'empty-templates');
  const draftsDir = path.join(path.dirname(vaultRoot), 'drafts-empty');
  fs.mkdirSync(emptyTemplatesDir, { recursive: true });
  fs.mkdirSync(draftsDir, { recursive: true });
  const freshHost = mockHost({
    settings: {
      vaultRoot,
      defaultDir: 'orca_文章解读',
      scanDirs: 'orca_文章解读',
      draftsDir,
      templatesDir: emptyTemplatesDir,
      inboxPath: path.join(draftsDir, 'inbox.json'),
      attachmentMode: 'relative',
      defaultTemplate: 'paper-deep',
      defaultAgent: 'codex',
    },
    storage: {
      skipExternalOpen: true,
    },
  });

  activeWorker = await mountWorker(workerModule, { host: freshHost });
  const snap = await activeWorker.request('library.snapshot', undefined);
  assert.deepEqual(
    snap.templates.map((t) => t.templateId).sort(),
    ['cross-insight', 'video-script']
  );
  assert.equal(snap.config.defaultTemplate, 'cross-insight');
  assert.deepEqual(activeWorker.refusals, []);
});

function assertStrictJson(value: unknown, trail = '$'): void {
  assert.notEqual(value, undefined, `strict JSON violation: undefined at ${trail}`);
  if (value === null) return;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return;
  if (kind === 'number') {
    assert.equal(Number.isFinite(value), true, `strict JSON violation: non-finite number at ${trail}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertStrictJson(item, `${trail}[${idx}]`));
    return;
  }
  assert.equal(kind, 'object', `strict JSON violation: unsupported type ${kind} at ${trail}`);
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    assert.notEqual(v, undefined, `strict JSON violation: undefined property at ${trail}.${k}`);
    assertStrictJson(v, `${trail}.${k}`);
  }
}

test('worker article.ingest (success and failure paths) and sibling handlers return strict JSON with zero undefined values', async () => {
  const { draft, host } = setupSandbox();
  activeWorker = await mountWorker(workerModule, { host });

  // 1. Success path for article.ingest
  const okIngest = await activeWorker.request('article.ingest', {
    draftId: draft.id,
    targetDir: 'orca_文章解读',
  });
  assert.equal(okIngest.ok, true);
  assert.equal(okIngest.article?.ingested, true);
  assert.equal(okIngest.article?.storageDir, 'orca_文章解读');
  assertStrictJson(okIngest, 'article.ingest(success)');

  // 2. Failure path: missing draft
  const missingIngest = await activeWorker.request('article.ingest', {
    draftId: 'art_nonexistent_000000',
    targetDir: 'orca_文章解读',
  });
  assert.equal(missingIngest.ok, false);
  assertStrictJson(missingIngest, 'article.ingest(missing)');

  // 3. Failure path: duplicate source
  const cfg = buildDefaultTestConfig(host);
  const dupDraft = createDraft(cfg, {
    title: '重复来源测试草稿',
    sourceTitle: 'Test Paper',
    sourceType: 'paper',
    sources: ['https://arxiv.org/abs/2501.12345'],
    templateId: 'paper-deep',
    body: '# 重复测试\n\n## 核心结论\n重复来源。\n\n## 个人批注与追问\n<!-- USER_NOTES_START -->\n<!-- USER_NOTES_END -->\n',
    keepBoth: true,
  });
  const dupIngest = await activeWorker.request('article.ingest', {
    draftId: dupDraft.id,
    targetDir: 'orca_文章解读',
  });
  assert.equal(dupIngest.ok, false);
  assert.equal(dupIngest.code, 'DUPLICATE_SOURCE');
  assertStrictJson(dupIngest, 'article.ingest(duplicate)');

  // 4. Sibling handlers strict JSON audit
  const statusRes = await activeWorker.request('article.setStatus', {
    id: draft.id,
    readStatus: 'read',
  });
  assert.equal(statusRes.ok, true);
  assertStrictJson(statusRes, 'article.setStatus');

  const openObsRes = await activeWorker.request('article.openInObsidian', { id: draft.id });
  assert.equal(openObsRes.ok, true);
  assertStrictJson(openObsRes, 'article.openInObsidian');

  const openEditorRes = await activeWorker.request('editor.openTarget', {
    kind: 'article',
    id: draft.id,
  });
  assert.equal(openEditorRes.ok, true);
  assertStrictJson(openEditorRes, 'editor.openTarget');

  const archiveRes = await activeWorker.request('article.archive', { id: draft.id });
  assert.equal(archiveRes.ok, true);
  assertStrictJson(archiveRes, 'article.archive');

  assert.deepEqual(activeWorker.refusals, []);
});

test('worker editor.openTarget prefers focused folder workspace (e.g. Bot chat) over unrelated worktree and supports bidirectional sync', async () => {
  const { draft, vaultRoot } = setupSandbox();
  const botFolderDir = path.join(tmpRoot, 'bot-home');
  const unrelatedWorktreeDir = path.join(tmpRoot, 'unrelated-wt');
  fs.mkdirSync(botFolderDir, { recursive: true });
  fs.mkdirSync(unrelatedWorktreeDir, { recursive: true });

  const draftsDir = path.join(tmpRoot, 'drafts');
  const templatesDir = path.join(tmpRoot, 'templates');
  const focusedHost = mockHost({
    settings: {
      vaultRoot,
      defaultDir: 'orca_文章解读',
      scanDirs: 'orca_文章解读',
      draftsDir,
      templatesDir,
      inboxPath: path.join(draftsDir, 'inbox.json'),
      attachmentMode: 'relative',
      defaultTemplate: 'paper-deep',
      defaultAgent: 'codex',
    },
    storage: {
      skipExternalOpen: true,
    },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-unrelated-wt',
            kind: 'worktree',
            name: 'project-temp02',
            path: unrelatedWorktreeDir,
            branch: 'main',
            hostId: 'local',
          },
          {
            id: 'ws-bot-folder',
            kind: 'folder',
            name: 'bot',
            path: botFolderDir,
            branch: null,
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'workspace.readContext': {
        workspaceId: 'ws-bot-folder',
        branch: '',
        displayName: 'bot',
        terminals: [],
      },
    },
  });

  activeWorker = await mountWorker(workerModule, { host: focusedHost });

  // 1. Ingest draft, then open official Vault article via editor.openTarget
  const ingestRes = await activeWorker.request('article.ingest', {
    draftId: draft.id,
    targetDir: 'orca_文章解读',
  });
  assert.equal(ingestRes.ok, true);
  assert.ok(ingestRes.filePath && fs.existsSync(ingestRes.filePath));

  const openRes = await activeWorker.request('editor.openTarget', {
    kind: 'article',
    id: draft.id,
  });
  assert.equal(openRes.ok, true);
  assert.equal(openRes.bridged, true);
  assert.ok(openRes.path && fs.existsSync(openRes.path));

  // Bridge file must live inside the focused non-git Bot folder workspace, NOT the unrelated worktree
  const expectedBridgeDir = fs.realpathSync(path.join(botFolderDir, '.research-bridge'));
  assert.ok(
    fs.realpathSync(openRes.path).startsWith(expectedBridgeDir + path.sep),
    `expected bridge inside ${expectedBridgeDir}, got ${openRes.path}`
  );
  assert.equal(fs.existsSync(path.join(unrelatedWorktreeDir, '.research-bridge')), false);

  // 2. Bidirectional sync: bridge -> Vault source
  const cfg = buildDefaultTestConfig(focusedHost);
  const editedBridgeRaw = `${fs.readFileSync(openRes.path, 'utf8')}\n- BOT_WORKSPACE_BRIDGE_EDIT\n`;
  fs.writeFileSync(openRes.path, editedBridgeRaw, 'utf8');
  const b2s = syncBridgeToSource({
    bridgeRoot: botFolderDir,
    bridgePath: openRes.path,
    config: cfg,
  });
  assert.equal(b2s.ok, true);
  assert.equal(b2s.changed, true);
  assert.ok(fs.readFileSync(ingestRes.filePath, 'utf8').includes('BOT_WORKSPACE_BRIDGE_EDIT'));

  // 3. Bidirectional sync: Vault source -> bridge
  const editedVaultRaw = `${fs.readFileSync(ingestRes.filePath, 'utf8')}\n- VAULT_TO_BOT_BRIDGE_EDIT\n`;
  fs.writeFileSync(ingestRes.filePath, editedVaultRaw, 'utf8');
  const s2b = syncSourceToBridge({
    bridgeRoot: botFolderDir,
    sourcePath: ingestRes.filePath,
  });
  assert.equal(s2b.ok, true);
  assert.equal(s2b.updatedCount, 1);
  assert.ok(fs.readFileSync(openRes.path, 'utf8').includes('VAULT_TO_BOT_BRIDGE_EDIT'));

  assert.deepEqual(activeWorker.refusals, []);
});

test('worker handles special filenames with spaces, embedded .md, parens, quotes, and # with strict JSON and valid fileUrls', async () => {
  const { config, host, vaultRoot } = setupSandbox();
  const botFolderDir = path.join(tmpRoot, 'special-bot');
  fs.mkdirSync(botFolderDir, { recursive: true });

  const specialFile = path.join(botFolderDir, '写进 AGENTS.md 为何仍会违规：测试 (v1) #1.md');
  const encodedUrl = toFileUrl(specialFile);
  assert.ok(encodedUrl.startsWith('file://'));
  assert.equal(/\s|[()]|#/.test(encodedUrl), false);
  assert.equal(fileURLToPath(encodedUrl), path.resolve(specialFile));

  const mdLink = buildMarkdownFileLink('[v1] 写进 AGENTS.md (测试) #1', specialFile);
  assert.equal(mdLink, `[\\[v1\\] 写进 AGENTS.md (测试) #1](${encodedUrl})`);

  const specialTitle = '写进 AGENTS.md 为何仍会违规："规则" (v1) #1';
  const specialDraft = createDraft(config, {
    title: specialTitle,
    body: `# ${specialTitle}\n\n## 1. 结论\n\n含 \`AGENTS.md\` 与 [\\[来源\\]](https://example.com/a_(b))。\n`,
    sources: ['https://example.com/agents-md-worker-test'],
    sourceType: 'blog',
    templateId: 'paper-deep',
  });
  assert.equal(specialDraft.ok, true);
  assert.ok(specialDraft.fileUrl && specialDraft.fileUrl.startsWith('file://'));
  assert.equal(/\s|[()]|#/.test(specialDraft.fileUrl), false);
  assert.ok(specialDraft.markdownLink && specialDraft.markdownLink.endsWith(`(${specialDraft.fileUrl})`));

  const draftsDir = path.join(tmpRoot, 'drafts');
  const templatesDir = path.join(tmpRoot, 'templates');
  const focusedHost = mockHost({
    settings: {
      vaultRoot,
      defaultDir: 'orca_文章解读',
      scanDirs: 'orca_文章解读',
      draftsDir,
      templatesDir,
      inboxPath: path.join(draftsDir, 'inbox.json'),
      attachmentMode: 'relative',
      defaultTemplate: 'paper-deep',
      defaultAgent: 'codex',
    },
    storage: {
      skipExternalOpen: true,
    },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws_special_bot',
            kind: 'folder',
            name: 'bot',
            path: botFolderDir,
            branch: null,
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'workspace.readContext': {
        workspaceId: 'ws_special_bot',
        branch: '',
        displayName: 'bot',
        terminals: [],
      },
    },
  });

  activeWorker = await mountWorker(workerModule, { host: focusedHost });

  const assertNoUndefined = (val: unknown, label: string): void => {
    if (val === undefined) throw new Error(`Found undefined in ${label}`);
    if (Array.isArray(val)) {
      val.forEach((v, idx) => assertNoUndefined(v, `${label}[${idx}]`));
    } else if (val && typeof val === 'object') {
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (v === undefined) throw new Error(`Found undefined key ${label}.${k}`);
        assertNoUndefined(v, `${label}.${k}`);
      }
    }
  };

  const ingestRes = await activeWorker.request('article.ingest', {
    draftId: specialDraft.id,
    targetDir: 'orca_文章解读',
  });
  assertNoUndefined(ingestRes, 'article.ingest');
  assert.equal(ingestRes.ok, true);
  assert.ok(ingestRes.filePath && fs.existsSync(ingestRes.filePath));
  assert.ok(ingestRes.fileUrl && ingestRes.fileUrl.startsWith('file://'));
  assert.equal(/\s|[()]|#/.test(ingestRes.fileUrl), false);
  assert.equal(fileURLToPath(ingestRes.fileUrl), path.resolve(ingestRes.filePath));
  assert.ok(ingestRes.markdownLink && ingestRes.markdownLink.endsWith(`(${ingestRes.fileUrl})`));

  const openRes = await activeWorker.request('editor.openTarget', {
    kind: 'article',
    id: specialDraft.id,
  });
  assertNoUndefined(openRes, 'editor.openTarget');
  assert.equal(openRes.ok, true);
  assert.equal(openRes.bridged, true);
  assert.ok(openRes.path && path.basename(openRes.path).includes('AGENTS.md'));
  assert.equal(openRes.fileUrl, ingestRes.fileUrl);

  const rawText = fs.readFileSync(openRes.path, 'utf8');
  const ctxRes = await activeWorker.request('editor.resolveContext', { rawText });
  assertNoUndefined(ctxRes, 'editor.resolveContext');
  assert.equal(ctxRes.ok, true);
  assert.equal(ctxRes.kind, 'article');
  assert.equal(ctxRes.article?.fileUrl, ingestRes.fileUrl);

  const obsRes = await activeWorker.request('article.openInObsidian', { id: specialDraft.id });
  assertNoUndefined(obsRes, 'article.openInObsidian');
  assert.equal(obsRes.ok, true);
  assert.ok(obsRes.uri.startsWith('obsidian://open?path='));
  assert.ok(obsRes.uri.includes('AGENTS.md'));

  // Mobile visual HTML safely renders special characters
  const artHtml = renderChatVisualHtml({
    title: specialTitle,
    kind: 'article',
    ingested: true,
    body: splitFrontmatter(rawText).body,
    defaultDir: 'orca_文章解读',
    storageDir: 'orca_文章解读',
  });
  assert.ok(artHtml.includes('&quot;规则&quot;'));
  assert.ok(artHtml.includes('AGENTS.md'));

  const wbHtml = renderWorkbenchVisualHtml({
    recentIngested: ingestRes.article ? [ingestRes.article] : [],
    defaultDir: 'orca_文章解读',
    vaultRoot,
  });
  assert.ok(wbHtml.includes('&quot;规则&quot;'));
  assert.ok(wbHtml.includes('AGENTS.md'));

  assert.deepEqual(activeWorker.refusals, []);
});

test('deduplication separates exact/primary match from secondary URL overlap, excludes archived, prioritizes active ID over _archive, rewrites keepBoth assets, and forwards worker params as strict JSON', async () => {
  const { host, vaultRoot } = setupSandbox();
  const cfg = buildDefaultTestConfig(host);
  activeWorker = await mountWorker(workerModule, { host });

  // 1. Seed base ingested article with a primary URL and a shared secondary reference URL
  const sharedRefUrl = 'https://arxiv.org/abs/2501.90001v1';
  const baseDraft = createDraft(cfg, {
    title: '基础研究基准论文',
    sourceTitle: 'Base Benchmark Paper',
    sourceType: 'paper',
    sources: ['https://example.com/papers/base-primary', sharedRefUrl],
    templateId: 'cross-insight',
    body: '# 基础研究基准论文\n\n## 核心结论\n基准内容。\n\n## 个人批注与追问\n<!-- USER_NOTES_START -->\n<!-- USER_NOTES_END -->\n',
  });
  assert.equal(baseDraft.ok, true);
  const baseIngest = await activeWorker.request('article.ingest', {
    draftId: baseDraft.id,
    targetDir: 'orca_文章解读',
  });
  assert.equal(baseIngest.ok, true);
  assertStrictJson(baseIngest, 'article.ingest(base)');

  // 2. Secondary URL overlap only (different sourceFingerprint and different primary sources[0]) -> succeeds with partialSourceOverlap & warnings
  const secondaryOverlapDraft = createDraft(cfg, {
    title: '跨领域应用新论文',
    sourceTitle: 'Distinct Primary Paper',
    sourceType: 'paper',
    sources: ['https://example.com/papers/distinct-primary', sharedRefUrl],
    templateId: 'cross-insight',
    body: '# 跨领域应用新论文\n\n## 核心结论\n仅次要参考来源重叠。\n\n## 个人批注与追问\n<!-- USER_NOTES_START -->\n<!-- USER_NOTES_END -->\n',
  });
  assert.equal(secondaryOverlapDraft.ok, true);
  const partialRes = await activeWorker.request('article.ingest', {
    draftId: secondaryOverlapDraft.id,
    targetDir: 'orca_文章解读',
  });
  assert.equal(partialRes.ok, true);
  assert.equal(partialRes.code, undefined);
  assert.ok(Array.isArray(partialRes.partialSourceOverlap) && partialRes.partialSourceOverlap.length === 1);
  assert.equal(partialRes.partialSourceOverlap[0].articleId, baseDraft.id);
  assert.equal(partialRes.partialSourceOverlap[0].title, '基础研究基准论文');
  assert.deepEqual(partialRes.partialSourceOverlap[0].overlappedUrls, [sharedRefUrl]);
  assert.ok(Array.isArray(partialRes.warnings) && partialRes.warnings.length === 1);
  assertStrictJson(partialRes, 'article.ingest(partialSourceOverlap)');

  // 3. Same primary source[0] (even with different secondary URL) -> blocked with DUPLICATE_SOURCE & structured fields
  const imgSrc = path.join(tmpRoot, 'keep-both-fig.png');
  fs.writeFileSync(imgSrc, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const samePrimaryDraft = createDraft(cfg, {
    title: '主来源重复测试稿',
    sourceTitle: 'Same Primary Draft',
    sourceType: 'paper',
    sources: ['https://example.com/papers/base-primary', 'https://example.com/refs/extra'],
    templateId: 'cross-insight',
    body: '# 主来源重复测试稿\n\n![图表]({{FIG}})\n\n## 个人批注与追问\n<!-- USER_NOTES_START -->\n<!-- USER_NOTES_END -->\n',
    attachments: [{ srcPath: imgSrc, name: 'diagram.png', placeholder: '{{FIG}}' }],
    keepBoth: true,
  });
  assert.equal(samePrimaryDraft.ok, true);
  const oldDraftId = samePrimaryDraft.id!;

  const blockedPrimary = await activeWorker.request('article.ingest', {
    draftId: oldDraftId,
    targetDir: 'orca_文章解读',
  });
  assert.equal(blockedPrimary.ok, false);
  assert.equal(blockedPrimary.code, 'DUPLICATE_SOURCE');
  assert.equal(blockedPrimary.duplicateArticleId, baseDraft.id);
  assert.equal(blockedPrimary.duplicateTitle, '基础研究基准论文');
  assert.ok(typeof blockedPrimary.duplicateRelPath === 'string' && blockedPrimary.duplicateRelPath.length > 0);
  assert.deepEqual(blockedPrimary.overlappedUrls, ['https://example.com/papers/base-primary']);
  assert.ok(typeof blockedPrimary.error === 'string' && blockedPrimary.error.includes('基础研究基准论文'));
  assertStrictJson(blockedPrimary, 'article.ingest(duplicatePrimary)');

  // 3b. Same exact sourceFingerprint (swapped URL order, different sources[0]) -> still blocked with DUPLICATE_SOURCE
  const swappedFpDraft = createDraft(cfg, {
    title: '同指纹乱序测试稿',
    sourceTitle: 'Swapped Fingerprint Draft',
    sourceType: 'paper',
    sources: [sharedRefUrl, 'https://example.com/papers/base-primary'],
    templateId: 'cross-insight',
    body: '# 同指纹乱序测试稿\n\n正文。\n',
    keepBoth: true,
  });
  assert.equal(swappedFpDraft.ok, true);
  const blockedFp = await activeWorker.request('article.ingest', {
    draftId: swappedFpDraft.id,
    targetDir: 'orca_文章解读',
  });
  assert.equal(blockedFp.ok, false);
  assert.equal(blockedFp.code, 'DUPLICATE_SOURCE');
  assert.equal(blockedFp.duplicateArticleId, baseDraft.id);
  assert.equal(blockedFp.duplicateTitle, '基础研究基准论文');
  assertStrictJson(blockedFp, 'article.ingest(duplicateFingerprint)');

  // 4. Retry with allowDuplicate + keepBoth + versionSuffix via worker -> allocates new ID & rewrites assets/<oldDraftId>/... to assets/<newId>/...
  const keepBothRes = await activeWorker.request('article.ingest', {
    draftId: oldDraftId,
    targetDir: 'orca_文章解读',
    allowDuplicate: true,
    keepBoth: true,
    versionSuffix: 'v2',
  });
  assert.equal(keepBothRes.ok, true);
  assert.ok(keepBothRes.article?.id && keepBothRes.article.id !== oldDraftId);
  assert.ok(keepBothRes.article.title.includes('v2'));
  assertStrictJson(keepBothRes, 'article.ingest(keepBoth)');

  const newArticle = getArticleById(cfg, keepBothRes.article.id);
  assert.ok(newArticle);
  assert.ok(newArticle.body.includes(`assets/${keepBothRes.article.id}/diagram.png`));
  assert.equal(newArticle.body.includes(`assets/${oldDraftId}/diagram.png`), false);
  assert.equal(
    fs.existsSync(path.join(vaultRoot, 'orca_文章解读', 'assets', keepBothRes.article.id, 'diagram.png')),
    true
  );

  // 5. Archived article must NOT trigger DUPLICATE_SOURCE and findDuplicateBySource excludes archived by default
  const archTarget = createDraft(cfg, {
    title: '即将归档的旧文',
    sources: ['https://example.com/papers/will-archive'],
    body: '# 即将归档的旧文\n正文\n',
  });
  assert.equal(archTarget.ok, true);
  const archIngested = ingestArticle(cfg, { draftId: archTarget.id });
  assert.equal(archIngested.ok, true);
  const archRes = archiveArticle(cfg, { id: archTarget.id! });
  assert.equal(archRes.ok, true);
  assert.equal(findDuplicateBySource(cfg, 'https://example.com/papers/will-archive'), null);

  const reIngestAfterArchive = ingestArticle(cfg, {
    title: '归档后重新入库',
    sources: ['https://example.com/papers/will-archive'],
    body: '# 归档后重新入库\n正文\n',
  });
  assert.equal(reIngestAfterArchive.ok, true);

  // 6. Shadowing check: drafts/_archive/Untitled Draft.md sharing the same ID must NOT mask active ingested Vault article
  const draftArchiveDir = path.join(cfg.draftsDir, '_archive');
  fs.mkdirSync(draftArchiveDir, { recursive: true });
  fs.writeFileSync(
    path.join(draftArchiveDir, 'Untitled Draft.md'),
    `---\nid: ${baseDraft.id}\ntitle: Untitled Draft\ningested: false\narchived: true\n---\n\n空归档草稿\n`,
    'utf8'
  );
  const lookedUp = getArticleById(cfg, baseDraft.id!, { includeBody: true, includeArchived: true });
  assert.ok(lookedUp);
  assert.equal(lookedUp.archived, false);
  assert.equal(lookedUp.ingested, true);
  assert.equal(lookedUp.title, '基础研究基准论文');

  assert.deepEqual(activeWorker.refusals, []);
});

function buildDefaultTestConfig(host: ReturnType<typeof mockHost>) {
  const s = host.data().settings as Record<string, string>;
  return {
    vaultRoot: s.vaultRoot,
    defaultDir: s.defaultDir,
    scanDirs: String(s.scanDirs || s.defaultDir)
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
    draftsDir: s.draftsDir,
    templatesDir: s.templatesDir,
    coreDir: path.join(path.dirname(s.templatesDir), 'core'),
    inboxPath: s.inboxPath,
    attachmentMode: 'relative' as const,
    archiveDirName: '_archive',
    defaultTemplateId: s.defaultTemplate || 'paper-deep',
    defaultTemplateVersion: '',
  };
}
