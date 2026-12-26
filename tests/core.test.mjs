import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it } from 'node:test';
import {
  adoptVaultFile,
  appendUserNote,
  applyLocalPatch,
  applyTemplateProposal,
  archiveArticle,
  assertWithinRoot,
  buildMarkdownFileLink,
  clearActiveEditorContext,
  computeBodyHash,
  createDraft,
  createTemplate,
  createTemplateVersion,
  createVaultDir,
  detectProtectedUserNotesViolation,
  diffTemplateVersions,
  discoverObsidianVaults,
  enqueueInboxItem,
  findDuplicateBySource,
  getArticleById,
  getLibraryStats,
  getTemplate,
  ingestArticle,
  isDirWritable,
  lintMarkdown,
  listInbox,
  listNumberedSections,
  listTemplates,
  listVaultDirs,
  listVaultFiles,
  loadConfig,
  normalizeRelDir,
  parseYamlFlat,
  proposeLocalPatch,
  proposeTemplatePatch,
  readVaultBinaryAsset,
  readVaultFile,
  recommendTemplate,
  rejectTemplateProposal,
  removeInboxItem,
  renameDraft,
  renderChatVisualHtml,
  renderMermaidDiagram,
  renderWorkbenchVisualHtml,
  resolveLocalVaultSourceScope,
  resolveSectionHeadingByCode,
  resolveValidActiveContext,
  saveActiveEditorContext,
  setRequireConfirmOnWrite,
  toFileUrl,
  toggleWritableDir,
  validateSyncTarget,
  saveConfig,
  saveUserDirectEdit,
  saveVaultFileDirect,
  scanLibrary,
  searchVaultFiles,
  serializeFrontmatter,
  setArticleStatus,
  setConfirmTemplateBeforeRun,
  setDefaultDir,
  setDefaultTemplate,
  splitFrontmatter,
  toggleScanDir,
  updateFrontmatterLossless,
  updateInboxItem,
  updateStorageConfig,
  writeChatVisualFile,
  listPendingProposals,
  getPendingProposal,
  clearPendingProposal,
  deleteUserSecret,
  ensureBridgeFile,
  listSourcesWithStatus,
  lookupBridgeEntry,
  maskSecret,
  resolveSecret,
  setUserSecret,
  syncBridgeToSource,
  syncSourceToBridge,
  testSourceConnectivity,
  upsertSource,
} from '../src/core/index.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SAMPLE_ARTICLE_PATH = path.join(REPO_ROOT, 'tests', 'fixtures', 'sample-article.md');

const tempDirs = [];
let prevSecretsEnv;
let hasSavedSecretsEnv = false;

function makeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'research-reader-test-'));
  tempDirs.push(root);
  if (!hasSavedSecretsEnv) {
    prevSecretsEnv = process.env.RESEARCH_READER_SECRETS;
    hasSavedSecretsEnv = true;
  }
  process.env.RESEARCH_READER_SECRETS = path.join(root, 'secrets.json');
  const vaultRoot = path.join(root, 'vault');
  const draftsDir = path.join(root, 'drafts');
  const templatesDir = path.join(root, 'templates');
  const coreDir = path.join(root, 'core');
  const inboxPath = path.join(root, 'data', 'inbox.json');
  const configPath = path.join(root, 'config', 'research-reader.config.json');

  fs.mkdirSync(path.join(vaultRoot, 'orca_文章解读'), { recursive: true });
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.mkdirSync(templatesDir, { recursive: true });
  fs.mkdirSync(coreDir, { recursive: true });

  const cfg = saveConfig(configPath, {
    vaultRoot,
    defaultDir: 'orca_文章解读',
    scanDirs: ['orca_文章解读'],
    draftsDir,
    templatesDir,
    coreDir,
    inboxPath,
    attachmentMode: 'relative',
    archiveDirName: '_archive',
    defaultTemplateId: 'paper-deep',
  });

  return { root, configPath, config: loadConfig(configPath), vaultRoot, draftsDir, templatesDir, coreDir, inboxPath, rawCfg: cfg };
}

function sha256Bytes(str) {
  return crypto.createHash('sha256').update(Buffer.from(str, 'utf8')).digest('hex');
}

afterEach(() => {
  if (hasSavedSecretsEnv) {
    if (prevSecretsEnv === undefined) delete process.env.RESEARCH_READER_SECRETS;
    else process.env.RESEARCH_READER_SECRETS = prevSecretsEnv;
    hasSavedSecretsEnv = false;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('frontmatter & lossless status updates', () => {
  it('parses and round-trips flat YAML scalars, escapes, comments, inline and block arrays', () => {
    const yaml = [
      '# header comment',
      'id: art_20261220_abc123',
      'title: "Quoted: value with #hash and \\"quotes\\""',
      "single: 'it''s ok'",
      'flag: true',
      'disabled: false',
      'count: 42',
      'ratio: 3.14',
      'empty: null',
      'tags: ["ai", "llm,moe", "paper"]',
      'related:',
      '  - "[[Note A]]"',
      '  - Note B',
    ].join('\n');

    const parsed = parseYamlFlat(yaml);
    assert.equal(parsed.id, 'art_20261220_abc123');
    assert.equal(parsed.title, 'Quoted: value with #hash and "quotes"');
    assert.equal(parsed.single, "it's ok");
    assert.equal(parsed.flag, true);
    assert.equal(parsed.disabled, false);
    assert.equal(parsed.count, 42);
    assert.equal(parsed.ratio, 3.14);
    assert.equal(parsed.empty, null);
    assert.deepEqual(parsed.tags, ['ai', 'llm,moe', 'paper']);
    assert.deepEqual(parsed.related, ['[[Note A]]', 'Note B']);

    const serialized = serializeFrontmatter(parsed);
    const reparsed = parseYamlFlat(serialized);
    assert.equal(reparsed.title, parsed.title);
    assert.equal(reparsed.single, parsed.single);
    assert.deepEqual(reparsed.tags, parsed.tags);
    assert.deepEqual(reparsed.related, parsed.related);
    assert.equal('empty' in reparsed, false);
  });

  it('preserves body bytes identically across draft -> ingest -> setArticleStatus using sample fixture', () => {
    const { config } = makeSandbox();
    const sampleRaw = fs.readFileSync(SAMPLE_ARTICLE_PATH, 'utf8');
    const originalHash = sha256Bytes(sampleRaw);

    const draft = createDraft(config, {
      title: '稀疏窗口注意力与多阶段压缩的基准评测样本',
      body: sampleRaw,
      sourceTitle: 'Sparse Window Attention Benchmark Sample',
      sourceType: 'paper',
      sources: ['https://arxiv.org/abs/2501.00001v1'],
      templateId: 'cross-insight',
      templateVersion: 'v1.0',
      tags: ['llm', 'attention'],
    });
    assert.equal(draft.ok, true);

    const ingested = ingestArticle(config, {
      draftId: draft.id,
      configPath: undefined,
    });
    assert.equal(ingested.ok, true);
    assert.equal(fs.existsSync(draft.filePath), false);
    assert.equal(fs.existsSync(ingested.draftArchivedPath), true);

    const afterIngestSplit = splitFrontmatter(fs.readFileSync(ingested.filePath, 'utf8'));
    assert.equal(sha256Bytes(afterIngestSplit.body), originalHash);

    const statusRes = setArticleStatus(config, {
      id: draft.id,
      readStatus: 'reading',
      reviewStatus: 'reviewed',
      botChatId: 'bot_chat_9981',
      tags: ['llm', 'moe', 'reviewed'],
    });
    assert.equal(statusRes.ok, true);
    assert.equal(statusRes.article.readStatus, 'reading');
    assert.equal(statusRes.article.reviewStatus, 'reviewed');
    assert.equal(statusRes.article.botChatId, 'bot_chat_9981');

    const finalRaw = fs.readFileSync(ingested.filePath, 'utf8');
    const finalSplit = splitFrontmatter(finalRaw);
    assert.equal(sha256Bytes(finalSplit.body), originalHash);
    assert.equal(finalSplit.body, sampleRaw);
    assert.equal(statusRes.article.externalModified, false);

    // Ensure key deletion (null) and skip (undefined) work losslessly with CRLF
    const crlfRaw = '---\r\nid: x\r\ncustom: keep\r\ntemp: remove\r\n---\r\nLine1\r\nLine2';
    const updatedCrlf = updateFrontmatterLossless(crlfRaw, {
      custom: undefined,
      temp: null,
      read_status: 'read',
    });
    const crlfSplit = splitFrontmatter(updatedCrlf);
    assert.equal(crlfSplit.body, 'Line1\r\nLine2');
    const crlfFm = parseYamlFlat(crlfSplit.yamlText);
    assert.equal(crlfFm.custom, 'keep');
    assert.equal('temp' in crlfFm, false);
    assert.equal(crlfFm.read_status, 'read');

    // Original sample fixture untouched
    assert.equal(sha256Bytes(fs.readFileSync(SAMPLE_ARTICLE_PATH, 'utf8')), originalHash);
  });
});

describe('external edit conflicts & protected user notes', () => {
  it('detects external edits, blocks unconfirmed patch, provides unified diff, and enforces confirmation', () => {
    const { config } = makeSandbox();
    const initialBody = [
      '# 测试论文',
      '',
      '## 1. 背景',
      '',
      '原始背景内容。',
      '',
      '## 2. 方法',
      '',
      '原始方法内容。',
      '',
    ].join('\n');

    const created = ingestArticle(config, {
      title: '冲突测试文章',
      body: initialBody,
      sources: ['https://example.com/conflict-paper'],
      sourceType: 'paper',
    });
    assert.equal(created.ok, true);

    // Simulate user editing in Obsidian (in ## 1. 背景, outside ## 2. 方法)
    const onDisk = fs.readFileSync(created.filePath, 'utf8');
    fs.writeFileSync(
      created.filePath,
      onDisk.replace('原始背景内容。', '原始背景内容。\n\n我在 Obsidian 里手写了一段笔记。'),
      'utf8'
    );

    const list = scanLibrary(config, { externalModifiedOnly: true });
    assert.equal(list.length, 1);
    assert.equal(list[0].id, created.id);
    assert.equal(list[0].externalModified, true);

    const proposal = proposeLocalPatch(config, {
      id: created.id,
      sectionHeading: '## 2. 方法',
      replacementSection: '更新后的方法说明。',
    });
    assert.equal(proposal.ok, true);
    assert.equal(proposal.conflict, true);
    assert.equal(proposal.protectedBlocked, false);
    assert.match(proposal.diff, /^--- a\//m);
    assert.match(proposal.diff, /^\+\+\+ b\//m);
    assert.match(proposal.diff, /@@ /m);
    assert.match(proposal.diff, /-原始方法内容。/);
    assert.match(proposal.diff, /\+更新后的方法说明。/);

    const blocked = applyLocalPatch(config, {
      id: created.id,
      sectionHeading: '## 2. 方法',
      replacementSection: '更新后的方法说明。',
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'CONFLICT_EXTERNAL_EDIT');
    // Ensure disk file was not overwritten
    assert.match(fs.readFileSync(created.filePath, 'utf8'), /原始方法内容。/);

    const applied = applyLocalPatch(config, {
      id: created.id,
      sectionHeading: '## 2. 方法',
      replacementSection: '更新后的方法说明。',
      confirmConflict: true,
    });
    assert.equal(applied.ok, true);
    const updatedArticle = getArticleById(config, created.id);
    assert.equal(updatedArticle.externalModified, false);
    assert.equal(updatedArticle.lastAgentHash, computeBodyHash(updatedArticle.body));
    assert.match(updatedArticle.body, /更新后的方法说明。/);
    assert.match(updatedArticle.body, /我在 Obsidian 里手写了一段笔记。/);
  });

  it('blocks tampering with ## 个人批注与追问 and USER_NOTES markers', () => {
    const { config } = makeSandbox();
    const draft = createDraft(config, {
      title: '批注保护测试',
      body: '# 批注保护测试\n\n## 1. 摘要\n\n初始摘要。\n',
      sources: ['https://example.com/notes-guard'],
      addUserNotesSection: true,
    });
    const articleBefore = getArticleById(config, draft.id);
    const withCustomNote = articleBefore.body.replace('- ', '- 绝不能丢失的个人批注');
    const applyInitial = applyLocalPatch(config, {
      id: draft.id,
      newBody: withCustomNote,
      allowUserNotesEdit: true,
    });
    assert.equal(applyInitial.ok, true);

    assert.equal(
      detectProtectedUserNotesViolation(
        withCustomNote,
        withCustomNote.replace('绝不能丢失的个人批注', '被误删了')
      ),
      true
    );

    const badPatch = applyLocalPatch(config, {
      id: draft.id,
      newBody: '# 批注保护测试\n\n## 1. 摘要\n\n改了摘要但删了批注区。\n',
    });
    assert.equal(badPatch.ok, false);
    assert.equal(badPatch.code, 'PROTECTED_USER_NOTES');

    const safeSectionPatch = applyLocalPatch(config, {
      id: draft.id,
      sectionHeading: '## 1. 摘要',
      replacementSection: '安全更新摘要，保留个人批注。',
    });
    assert.equal(safeSectionPatch.ok, true);
    const after = getArticleById(config, draft.id);
    assert.match(after.body, /绝不能丢失的个人批注/);
    assert.match(after.body, /安全更新摘要/);
  });
});

describe('sandbox security, directory switching, duplicates, rename, archive, attachments', () => {
  it('blocks path traversal, absolute paths, reserved names, and escaping symlinks', () => {
    const { root, vaultRoot } = makeSandbox();
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-sandbox-'));
    tempDirs.push(outsideDir);
    const outsideFile = path.join(outsideDir, 'secret.md');
    fs.writeFileSync(outsideFile, 'secret', 'utf8');

    assert.throws(() => normalizeRelDir('../../etc/passwd'), { code: 'PATH_OUTSIDE_SANDBOX' });
    assert.throws(() => normalizeRelDir('/etc/passwd'), { code: 'PATH_OUTSIDE_SANDBOX' });
    assert.throws(() => normalizeRelDir('CON'), { code: 'PATH_OUTSIDE_SANDBOX' });
    assert.throws(() => assertWithinRoot(path.join(vaultRoot, '../../etc/passwd'), vaultRoot), {
      code: 'PATH_OUTSIDE_SANDBOX',
    });
    assert.throws(() => assertWithinRoot('/etc/passwd', vaultRoot), {
      code: 'PATH_OUTSIDE_SANDBOX',
    });

    const escapingLink = path.join(vaultRoot, 'evil-link');
    fs.symlinkSync(outsideDir, escapingLink);
    assert.throws(() => assertWithinRoot(path.join(escapingLink, 'secret.md'), vaultRoot), {
      code: 'PATH_OUTSIDE_SANDBOX',
    });

    const danglingLink = path.join(vaultRoot, 'dangling-escape');
    fs.symlinkSync(path.join(outsideDir, 'nonexistent.md'), danglingLink);
    assert.throws(() => assertWithinRoot(danglingLink, vaultRoot), {
      code: 'PATH_OUTSIDE_SANDBOX',
    });

    // Safe path inside root succeeds
    const safe = assertWithinRoot(path.join(vaultRoot, 'orca_文章解读', 'ok.md'), vaultRoot);
    assert.ok(safe.includes('orca_文章解读'));
    assert.ok(root.length > 0);
  });

  it('keeps old and new directory articles discoverable by scanLibrary and immutable ID after setDefaultDir', () => {
    const { configPath, config } = makeSandbox();
    const first = ingestArticle(config, {
      title: '旧目录文章',
      body: '# 旧目录文章\n内容 A',
      sources: ['https://example.com/old-dir'],
    });
    assert.equal(first.ok, true);

    const createdDir = createVaultDir(config, 'research/ai-papers', {
      addToScanDirs: true,
      configPath,
    });
    assert.equal(createdDir.ok, true);
    const switched = setDefaultDir(createdDir.config, 'research/ai-papers', {
      addToScanDirs: true,
      configPath,
    });
    assert.equal(switched.ok, true);
    assert.equal(switched.defaultDir, 'research/ai-papers');
    assert.ok(switched.scanDirs.includes('orca_文章解读'));
    assert.ok(switched.scanDirs.includes('research/ai-papers'));

    const reloaded = loadConfig(configPath);
    const second = ingestArticle(reloaded, {
      title: '新目录文章',
      body: '# 新目录文章\n内容 B',
      sources: ['https://example.com/new-dir'],
    });
    assert.equal(second.ok, true);
    assert.equal(second.targetDir, 'research/ai-papers');

    const all = scanLibrary(reloaded);
    assert.equal(all.length, 2);
    assert.equal(getArticleById(reloaded, first.id).storageDir, 'orca_文章解读');
    assert.equal(getArticleById(reloaded, second.id).storageDir, 'research/ai-papers');

    const dirInfo = listVaultDirs(reloaded);
    assert.ok(dirInfo.dirs.some((d) => d.relDir === 'research/ai-papers' && d.isDefault));

    const tplUpdated = setDefaultTemplate(reloaded, {
      templateId: 'tech-arch@v1.2',
      configPath,
    });
    assert.equal(tplUpdated.ok, true);
    assert.equal(tplUpdated.defaultTemplate, 'tech-arch');
    assert.equal(tplUpdated.defaultTemplateVersion, 'v1.2');
    const afterTplReload = loadConfig(configPath);
    assert.equal(afterTplReload.defaultTemplate, 'tech-arch');
    assert.equal(afterTplReload.defaultTemplateVersion, 'v1.2');

    assert.throws(
      () => toggleScanDir(afterTplReload, 'research/ai-papers', false, { configPath }),
      { code: 'CANNOT_REMOVE_DEFAULT_DIR' }
    );
    const removedOld = toggleScanDir(afterTplReload, 'orca_文章解读', false, { configPath });
    assert.equal(removedOld.scanDirs.includes('orca_文章解读'), false);
    const restoredOld = toggleScanDir(removedOld.config, 'orca_文章解读', true, { configPath });
    assert.equal(restoredOld.scanDirs.includes('orca_文章解读'), true);
  });

  it('browses, searches, edits natively without mutating frontmatter, and adopts Obsidian notes', () => {
    const { root, configPath, config, vaultRoot } = makeSandbox();
    const studyDir = path.join(vaultRoot, 'study-notes');
    fs.mkdirSync(studyDir, { recursive: true });
    const nativeWithFm = '---\ncustom_tag: study\naliases: [Attention]\n---\n\n# 注意力机制笔记\n\nKV Cache 压缩要点。\n';
    const nativeNoFm = '# 行业调研纪要\n\n2026 年推理成本下降趋势。\n';
    fs.writeFileSync(path.join(studyDir, 'attention.md'), nativeWithFm, 'utf8');
    fs.writeFileSync(path.join(vaultRoot, 'root-note.md'), nativeNoFm, 'utf8');

    // Managed stats MUST NOT include native unmanaged Obsidian notes
    const statsBefore = getLibraryStats(config);
    assert.equal(statsBefore.total, 0);
    assert.equal(statsBefore.unread, 0);

    // listVaultFiles sees ALL notes inside vaultRoot
    const listed = listVaultFiles(config);
    assert.equal(listed.files.length, 2);
    const attnEntry = listed.files.find((f) => f.relPath === 'study-notes/attention.md');
    assert.ok(attnEntry);
    assert.equal(attnEntry.isManaged, false);
    assert.equal(attnEntry.title, '注意力机制笔记');

    // Path traversal blocked
    assert.throws(() => readVaultFile(config, '../outside.md'), { code: 'PATH_OUTSIDE_SANDBOX' });

    // searchVaultFiles ranks title/body matches
    const searched = searchVaultFiles(config, { query: 'KV Cache' });
    assert.equal(searched.matches.length, 1);
    assert.equal(searched.matches[0].relPath, 'study-notes/attention.md');

    // Direct save on native note with frontmatter preserves header byte-for-byte (no id injected)
    const savedFm = saveVaultFileDirect(config, {
      relPath: 'study-notes/attention.md',
      body: '\n# 注意力机制笔记\n\nKV Cache 与滑动窗口要点。\n',
    });
    assert.equal(savedFm.ok, true);
    assert.equal(savedFm.isManaged, false);
    const afterFm = fs.readFileSync(path.join(studyDir, 'attention.md'), 'utf8');
    assert.ok(afterFm.startsWith('---\ncustom_tag: study\naliases: [Attention]\n---\n'));
    assert.equal(afterFm.includes('last_agent_hash:'), false);
    assert.equal(afterFm.includes('ingested:'), false);

    // Direct save on native note without frontmatter injects NO frontmatter
    const savedPlain = saveVaultFileDirect(config, {
      relPath: 'root-note.md',
      body: '# 行业调研纪要\n\n补充数据。\n',
    });
    assert.equal(savedPlain.ok, true);
    const afterPlain = fs.readFileSync(path.join(vaultRoot, 'root-note.md'), 'utf8');
    assert.equal(afterPlain, '# 行业调研纪要\n\n补充数据。\n');

    // Explicit adoptVaultFile losslessly adds research frontmatter while keeping body intact
    const adopted = adoptVaultFile(config, {
      relPath: 'study-notes/attention.md',
      addToScanDirs: true,
      configPath,
    });
    assert.equal(adopted.ok, true);
    assert.equal(adopted.alreadyManaged, false);
    assert.ok(adopted.id);
    const adoptedRaw = fs.readFileSync(path.join(studyDir, 'attention.md'), 'utf8');
    assert.ok(adoptedRaw.includes('custom_tag: study'));
    assert.ok(adoptedRaw.includes('KV Cache 与滑动窗口要点。'));
    const statsAfter = getLibraryStats(loadConfig(configPath));
    assert.equal(statsAfter.total, 1);

    // Bundled + user template layering & discoverObsidianVaults shape
    fs.writeFileSync(
      path.join(config.templatesDir, 'paper-deep.v1.0.md'),
      [
        '---',
        'template_id: paper-deep',
        'version: v1.0',
        'name: 用户覆盖论文模板',
        'status: active',
        '---',
        '# User Override',
      ].join('\n'),
      'utf8'
    );
    const tpls = listTemplates(config);
    assert.ok(tpls.some((t) => t.source === 'bundled'));
    assert.ok(tpls.some((t) => t.templateId === 'paper-deep' && t.source === 'user'));
    const discovered = discoverObsidianVaults();
    assert.ok(Array.isArray(discovered));

    // updateStorageConfig creates missing vault folder when requested
    const newVault = path.join(root, 'brand-new-vault');
    const updatedCfg = updateStorageConfig(
      config,
      { vaultRoot: newVault, defaultDir: 'notes', defaultAgent: 'dsh' },
      { configPath, createVaultIfMissing: true }
    );
    assert.equal(updatedCfg.ok, true);
    assert.equal(updatedCfg.vaultExists, true);
    assert.equal(updatedCfg.config.defaultDir, 'notes');
    assert.equal(updatedCfg.config.defaultAgent, 'dsh');
    assert.equal(fs.existsSync(newVault), true);
  });

  it('enforces single-source draft updates, stale draft cleanup on ingest, explicit versionSuffix, and pending proposals', () => {
    const { config } = makeSandbox();
    const d1 = createDraft(config, {
      title: '同一论文 初版标题',
      body: '# 同一论文 初版标题\n\n## 1. 结论\n\n旧结论。',
      sources: ['https://arxiv.org/abs/2601.99999'],
    });
    assert.equal(d1.ok, true);

    // Re-interpreting same source updates the existing draft in place (reuses id, no extra draft)
    const d2 = createDraft(config, {
      title: '同一论文 新版标题',
      body: '# 同一论文 新版标题\n\n## 1. 结论\n\n新结论。',
      sources: ['https://arxiv.org/abs/2601.99999/'],
    });
    assert.equal(d2.ok, true);
    assert.equal(d2.id, d1.id);
    assert.equal(d2.updatedExistingDraft, true);
    assert.equal(scanLibrary(config, { ingested: 'false' }).length, 1);

    // Explicit versionSuffix keeps a second draft copy
    const dv2 = createDraft(config, {
      title: '同一论文 新版标题',
      body: '# 同一论文 新版标题\n\n## 1. 结论\n\n保留对比版。',
      sources: ['https://arxiv.org/abs/2601.99999'],
      versionSuffix: 'v1.1',
    });
    assert.equal(dv2.ok, true);
    assert.notEqual(dv2.id, d2.id);
    assert.ok(dv2.filePath.includes('v1.1'));
    assert.equal(scanLibrary(config, { ingested: 'false' }).length, 2);

    // Default ingest cleans up ALL stale drafts with the same source
    const ing = ingestArticle(config, {
      draftId: d2.id,
      targetDir: 'orca_文章解读',
    });
    assert.equal(ing.ok, true);
    assert.equal(scanLibrary(config, { ingested: 'false' }).length, 0);
    assert.equal((ing.cleanedDraftPaths || []).length, 2);

    // Re-creating a draft for an already-ingested source is rejected by default
    const blocked = createDraft(config, {
      title: '不应多出的重复草稿',
      body: '重复内容',
      sources: ['https://arxiv.org/abs/2601.99999'],
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'ALREADY_INGESTED');

    // Direct user edit + pending proposal lifecycle
    const saved = saveUserDirectEdit(config, {
      id: ing.id,
      body: '# 同一论文 新版标题\n\n## 1. 结论\n\n用户就地改字。\n',
    });
    assert.equal(saved.ok, true);
    const prop = proposeLocalPatch(config, {
      id: ing.id,
      sectionHeading: '## 1. 结论',
      replacementSection: 'Bot 建议优化后的结论。',
    });
    assert.equal(prop.ok, true);
    assert.ok(getPendingProposal(config, ing.id));
    assert.ok(listPendingProposals(config)[ing.id]);
    assert.equal(clearPendingProposal(config, ing.id), true);
    assert.equal(getPendingProposal(config, ing.id), null);
  });

  it('enforces deduplication, draft-only renaming, and soft archiving', () => {
    const { config } = makeSandbox();
    const draft = createDraft(config, {
      title: '初始草稿标题',
      body: '# 初始草稿标题\n正文',
      sources: ['https://arxiv.org/abs/2501.00001/'],
    });
    const renamed = renameDraft(config, { id: draft.id, newTitle: '修改后的草稿标题' });
    assert.equal(renamed.ok, true);
    assert.equal(renamed.article.title, '修改后的草稿标题');
    assert.ok(renamed.filePath.includes('修改后的草稿标题'));

    const ingested = ingestArticle(config, { draftId: draft.id });
    assert.equal(ingested.ok, true);

    const dup = ingestArticle(config, {
      title: '重复入库',
      body: '# 重复入库\n正文',
      sources: ['https://arxiv.org/abs/2501.00001#section1'],
    });
    assert.equal(dup.ok, false);
    assert.equal(dup.code, 'DUPLICATE_SOURCE');
    assert.equal(dup.existing.id, draft.id);

    const badRename = renameDraft(config, { id: draft.id, newTitle: '不该成功' });
    assert.equal(badRename.ok, false);
    assert.equal(badRename.code, 'CANNOT_RENAME_INGESTED');

    const archived = archiveArticle(config, { id: draft.id });
    assert.equal(archived.ok, true);
    assert.equal(fs.existsSync(ingested.filePath), false);
    assert.equal(fs.existsSync(archived.filePath), true);
    assert.ok(archived.filePath.includes('_archive'));
    assert.equal(scanLibrary(config).length, 0);
    assert.equal(scanLibrary(config, { includeArchived: true }).length, 1);

    const stats = getLibraryStats(config);
    assert.equal(stats.archived, 1);
    assert.equal(stats.total, 0);
  });

  it('copies attachments and rewrites links for both relative and vault-wiki modes', () => {
    const { root, config, vaultRoot } = makeSandbox();
    const imgSrc = path.join(root, 'figure1.png');
    fs.writeFileSync(imgSrc, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    // Mode 1: draft -> relative ingest
    const draft = createDraft(config, {
      title: 'Relative附件测试',
      body: '# Relative附件测试\n\n![图1]({{FIG1}})\n',
      sources: ['https://example.com/att-rel'],
      attachments: [{ srcPath: imgSrc, name: 'fig1.png', placeholder: '{{FIG1}}' }],
    });
    const relIngest = ingestArticle(config, { draftId: draft.id, attachmentMode: 'relative' });
    assert.equal(relIngest.ok, true);
    const relArticle = getArticleById(config, draft.id);
    assert.match(relArticle.body, new RegExp(`assets/${draft.id}/fig1\\.png`));
    assert.equal(
      fs.existsSync(path.join(vaultRoot, 'orca_文章解读', 'assets', draft.id, 'fig1.png')),
      true
    );

    // Mode 2: vault-wiki ingest
    const wikiIngest = ingestArticle(config, {
      title: 'Wiki附件测试',
      body: '# Wiki附件测试\n\n![图2]({{FIG2}})\n',
      sources: ['https://example.com/att-wiki'],
      attachmentMode: 'vault-wiki',
      attachments: [{ srcPath: imgSrc, name: 'fig2.png', placeholder: '{{FIG2}}' }],
    });
    assert.equal(wikiIngest.ok, true);
    const wikiArticle = getArticleById(config, wikiIngest.id);
    assert.match(wikiArticle.body, /!\[\[fig2\.png\]\]/);
    assert.equal(
      fs.existsSync(path.join(vaultRoot, 'assets', 'orca_articles', wikiIngest.id, 'fig2.png')),
      true
    );
  });
});

describe('lint, templates, and inbox', () => {
  it('lints sample fixture cleanly and catches image, mermaid, table, math, wikilink, and privacy issues', () => {
    const { vaultRoot } = makeSandbox();
    const sampleRaw = fs.readFileSync(SAMPLE_ARTICLE_PATH, 'utf8');
    const sampleLint = lintMarkdown(sampleRaw, { baseDir: path.dirname(SAMPLE_ARTICLE_PATH), vaultRoot });
    assert.equal(sampleLint.valid, true, JSON.stringify(sampleLint.errors));
    assert.equal(sampleLint.errors.length, 0);
    assert.ok(sampleLint.stats.formulas > 5);
    assert.ok(sampleLint.stats.tables >= 5);
    assert.equal(sampleLint.stats.mermaidBlocks, 1);

    // Seed one note for wikilink check
    fs.writeFileSync(path.join(vaultRoot, 'orca_文章解读', 'ExistingNote.md'), '# Existing', 'utf8');

    const badMd = [
      '# Lint Test',
      '',
      '![remote](https://example.com/a.png)',
      '![missing](assets/nope.png)',
      '',
      '| A | B |',
      '| --- |',
      '| 1 | 2 |',
      '',
      '```mermaid',
      'mindmap',
      '  root((A))',
      '```',
      '',
      '```mermaid',
      'flowchart TD',
      '  A[Node (paren)] --> B["OK (quoted)"]',
      '```',
      '',
      'Link [[ExistingNote]] and [[MissingNote]].',
      '',
      '$$',
      'x = 1',
      '',
      'Do not run orca artifacts share here.',
    ].join('\n');

    const res = lintMarkdown(badMd, { baseDir: vaultRoot, vaultRoot });
    assert.equal(res.valid, false);
    const errCodes = res.errors.map((e) => e.code);
    const warnCodes = res.warnings.map((w) => w.code);
    assert.ok(errCodes.includes('IMAGE_MISSING_LOCAL'));
    assert.ok(errCodes.includes('TABLE_COLUMN_MISMATCH'));
    assert.ok(errCodes.includes('MERMAID_UNSUPPORTED_TYPE'));
    assert.ok(errCodes.includes('LATEX_UNCLOSED_BLOCK'));
    assert.ok(errCodes.includes('PRIVACY_PUBLIC_SHARE_FORBIDDEN'));
    assert.ok(warnCodes.includes('IMAGE_EXTERNAL_URL'));
    assert.ok(warnCodes.includes('MERMAID_UNQUOTED_PAREN'));
    assert.equal(res.stats.wikilinks, 2);
    assert.equal(res.stats.resolvedWikilinks, 1);
    assert.equal(res.stats.unresolvedWikilinks, 1);
  });

  it('lists, recommends, versions without overwrite, and diffs templates', () => {
    const { config, templatesDir, coreDir } = makeSandbox();
    fs.writeFileSync(path.join(coreDir, 'base-pipeline.md'), 'BASE PIPELINE RULES', 'utf8');
    fs.writeFileSync(path.join(coreDir, 'personal-style.md'), 'PERSONAL STYLE RULES', 'utf8');

    fs.writeFileSync(
      path.join(templatesDir, 'paper-deep.v1.0.md'),
      [
        '---',
        'template_id: paper-deep',
        'version: v1.0',
        'name: Paper Deep Read',
        'domain: paper',
        'status: active',
        'match_keywords: ["arxiv", "transformer", "ablation"]',
        'source_types: ["paper"]',
        '---',
        '# Paper Template v1.0',
        '',
        'Analyze architecture and ablations.',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(templatesDir, 'comment-brief.v1.0.md'),
      [
        '---',
        'template_id: comment-brief',
        'version: v1.0',
        'name: Comment Brief',
        'domain: comment',
        'status: active',
        'match_keywords: ["thread", "观点"]',
        'source_types: ["comment"]',
        '---',
        '# Comment Template v1.0',
      ].join('\n'),
      'utf8'
    );

    const list = listTemplates(config);
    assert.ok(list.length >= 4);
    assert.ok(list.some((t) => t.templateId === 'paper-deep' && t.source === 'user'));
    assert.ok(list.some((t) => t.templateId === 'comment-brief' && t.source === 'user'));
    assert.ok(list.some((t) => t.source === 'bundled'));

    const rec = recommendTemplate(config, {
      title: 'Attention Sink Study',
      url: 'https://arxiv.org/abs/2501.00001',
    });
    assert.equal(rec.templateId, 'paper-deep');

    const loaded = getTemplate(config, 'paper-deep');
    assert.match(loaded.composedPrompt, /BASE PIPELINE RULES/);
    assert.match(loaded.composedPrompt, /PERSONAL STYLE RULES/);
    assert.match(loaded.composedPrompt, /Analyze architecture and ablations/);

    const v11 = createTemplateVersion(config, {
      templateId: 'paper-deep',
      baseVersion: 'v1.0',
      newVersion: 'v1.1',
      changelog: 'Added reproducibility checklist',
      content: '# Paper Template v1.1\n\nAnalyze architecture, ablations, and reproducibility.',
    });
    assert.equal(v11.ok, true);
    assert.equal(v11.version, 'v1.1');

    assert.throws(
      () =>
        createTemplateVersion(config, {
          templateId: 'paper-deep',
          newVersion: 'v1.1',
          content: 'overwrite attempt',
        }),
      { code: 'TEMPLATE_VERSION_EXISTS' }
    );

    const diff = diffTemplateVersions(config, 'paper-deep', 'v1.0', 'v1.1');
    assert.equal(diff.ok, true);
    assert.match(diff.diff, /reproducibility/);
  });

  it('enqueues, deduplicates, updates, lists, and removes inbox items', () => {
    const { config } = makeSandbox();
    const added = enqueueInboxItem(config, {
      input: 'https://arxiv.org/abs/2501.00001v1/',
      titleHint: 'Sample-Attention-Report',
    });
    assert.equal(added.ok, true);
    assert.equal(added.item.inputType, 'url');
    assert.equal(added.item.status, 'queued');

    const dup = enqueueInboxItem(config, {
      input: 'https://arxiv.org/abs/2501.00001v1#abstract',
    });
    assert.equal(dup.ok, false);
    assert.equal(dup.code, 'DUPLICATE_INBOX_ITEM');

    const comment = enqueueInboxItem(config, {
      input: '这篇博客对 MoE 通信瓶颈分析很透彻',
    });
    assert.equal(comment.ok, true);
    assert.equal(comment.item.inputType, 'comment');

    assert.equal(listInbox(config).length, 2);

    const updated = updateInboxItem(config, added.item.id, {
      status: 'ingested',
      articleId: 'art_20261220_000001',
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.item.status, 'ingested');
    assert.equal(listInbox(config, { status: 'queued' }).length, 1);

    const removed = removeInboxItem(config, comment.item.id);
    assert.equal(removed.ok, true);
    assert.equal(listInbox(config).length, 1);
  });

  it('supports V8 video-script blueprint, auto-suffix template create, template patch proposals, confirmTemplateBeforeRun, vault assets and worker Mermaid', async () => {
    const { config, configPath, vaultRoot } = makeSandbox();

    // 1. video-script@v1.0 bundled & recommended
    const vs = getTemplate(config, 'video-script', 'v1.0');
    assert.ok(vs);
    assert.equal(vs.precision, '创作级');
    assert.equal(vs.source, 'bundled');
    const rec = recommendTemplate(config, { title: '把论文写成3分钟B站知识科普视频脚本分镜' });
    assert.equal(rec.templateId, 'video-script');

    // 2. Auto-suffix duplicate ID and name
    const dup1 = createTemplate(config, {
      templateId: 'video-script',
      name: vs.name,
      content: '# Custom Video Script',
    });
    assert.equal(dup1.ok, true);
    assert.equal(dup1.autoSuffixed, true);
    assert.equal(dup1.templateId, 'video-script-2');
    assert.equal(dup1.name, `${vs.name} (2)`);

    // 3. Template patch propose -> reject -> propose -> apply (Copy-on-Write from bundled!)
    const prop1 = proposeTemplatePatch(config, {
      templateId: 'video-script',
      version: 'v1.0',
      content: `${vs.body}\n\n## 新增检查项\n- [ ] 核对封面大字\n`,
      changelog: 'Add cover text check',
    });
    assert.equal(prop1.ok, true);
    assert.match(prop1.diff, /核对封面大字/);
    const rej = rejectTemplateProposal(config, { templateId: 'video-script', version: 'v1.0' });
    assert.equal(rej.cleared, true);

    const prop2 = proposeTemplatePatch(config, {
      templateId: 'video-script',
      version: 'v1.0',
      content: `${vs.body}\n\n## 新增检查项\n- [ ] 核对封面大字\n`,
      mode: 'new_version',
      newVersion: 'v1.1',
    });
    assert.equal(prop2.ok, true);
    const acc = applyTemplateProposal(config, { templateId: 'video-script', version: 'v1.0' });
    assert.equal(acc.ok, true);
    assert.equal(acc.version, 'v1.1');
    assert.match(getTemplate(config, 'video-script', 'v1.1').body, /核对封面大字/);

    // 4. confirmTemplateBeforeRun default true + toggle persists
    assert.equal(loadConfig(configPath).confirmTemplateBeforeRun, true);
    const toggled = setConfirmTemplateBeforeRun(config, false, { configPath });
    assert.equal(toggled.confirmTemplateBeforeRun, false);
    assert.equal(loadConfig(configPath).confirmTemplateBeforeRun, false);

    // 5. Vault binary asset sandbox read (image allowed, path escape blocked)
    const imgDir = path.join(vaultRoot, 'assets');
    fs.mkdirSync(imgDir, { recursive: true });
    const imgPath = path.join(imgDir, 'sample.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const assetOk = readVaultBinaryAsset(config, { target: 'sample.png', baseFilePath: path.join(vaultRoot, 'note.md') });
    assert.equal(assetOk.ok, true);
    assert.equal(assetOk.mimeType, 'image/png');
    assert.ok(assetOk.dataUrl.startsWith('data:image/png;base64,'));
    const assetBad = readVaultBinaryAsset(config, { target: '../../etc/passwd' });
    assert.equal(assetBad.ok, false);

    // 6. Worker-side offline beautiful-mermaid rendering + cache
    const m1 = await renderMermaidDiagram('flowchart TD\n  A["输入"] --> B["成稿"]', { theme: 'dark' });
    assert.equal(m1.ok, true);
    assert.ok(m1.svg.startsWith('<svg'));
    const m2 = await renderMermaidDiagram('flowchart TD\n  A["输入"] --> B["成稿"]', { theme: 'dark' });
    assert.equal(m2.ok, true);
    assert.equal(m2.cached, true);
  });

  it('V9 covers 0600 secrets store, shared key status, connectivity probe, and editor bridge sync', async () => {
    const { root, config, vaultRoot, templatesDir } = makeSandbox();
    const secretsPath = path.join(root, 'secrets.json');
    const sourcesPath = path.join(root, 'sources.json');
    const bridgeRoot = path.join(root, 'workspace');
    fs.mkdirSync(bridgeRoot, { recursive: true });

    // 1. maskSecret & 0600 file permissions + delete
    assert.equal(maskSecret(''), '');
    assert.equal(maskSecret('123456'), '••••••');
    assert.equal(maskSecret('sk-test-abcdef1234'), '••••1234');

    // Register two custom keyed sources sharing a secret var to test 0600 store + shared key updates
    upsertSource(
      config,
      {
        id: 'custom_reader_api',
        name: 'Custom Reader API',
        kind: 'http',
        stage: 'extract',
        endpoint: 'https://api.example.org/reader',
        envVar: 'CUSTOM_SHARED_API_KEY',
      },
      { sourcesPath }
    );
    upsertSource(
      config,
      {
        id: 'custom_search_api',
        name: 'Custom Search API',
        kind: 'http',
        stage: 'web_deep',
        endpoint: 'https://api.example.org/search',
        envVar: 'CUSTOM_SHARED_API_KEY',
      },
      { sourcesPath }
    );

    const fakeKey = 'sk-v9-test-secret-9876';
    const saved = setUserSecret('CUSTOM_SHARED_API_KEY', fakeKey, { secretsPath });
    assert.equal(saved.ok, true);
    assert.equal(saved.configured, true);
    assert.equal(saved.masked, '••••9876');
    assert.equal(JSON.stringify(saved).includes(fakeKey), false);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(secretsPath).mode & 0o777;
      assert.equal(mode, 0o600);
    }

    // secrets.json takes precedence over process env fallback
    const fromFile = resolveSecret('CUSTOM_SHARED_API_KEY', {
      env: { CUSTOM_SHARED_API_KEY: 'env-fallback-1111' },
      secretsPath,
    });
    assert.equal(fromFile.source, 'secrets_file');
    assert.equal(fromFile.masked, '••••9876');

    const fromEnv = resolveSecret('CUSTOM_ENV_ONLY_KEY', {
      env: { CUSTOM_ENV_ONLY_KEY: 'tvly-env-key-4321' },
      secretsPath,
    });
    assert.equal(fromEnv.source, 'env');
    assert.equal(fromEnv.masked, '••••4321');

    // Shared key updates both custom sources
    const snap = listSourcesWithStatus(config, { sourcesPath, secretsPath, env: {} });
    const cReader = snap.sources.find((s) => s.id === 'custom_reader_api');
    const cSearch = snap.sources.find((s) => s.id === 'custom_search_api');
    assert.equal(cSearch.status, 'ready');
    assert.equal(cSearch.keySource, 'secrets_file');
    assert.equal(cSearch.keyMasked, '••••9876');
    assert.equal(cReader.keyConfigured, true);
    assert.equal(cReader.keySource, 'secrets_file');
    assert.equal(JSON.stringify(snap).includes(fakeKey), false);

    // testSourceConnectivity reports ready without leaking plaintext
    const probe = await testSourceConnectivity(config, 'custom_search_api', {
      sourcesPath,
      secretsPath,
      env: {},
      fetchImpl: async () => ({ ok: false, status: 405 }),
    });
    assert.equal(probe.ok, true);
    assert.equal(probe.message.includes('••••9876'), true);
    assert.equal(probe.message.includes(fakeKey), false);

    // Delete reverts to none / needs_key
    const delRes = deleteUserSecret('CUSTOM_SHARED_API_KEY', { secretsPath });
    assert.equal(delRes.configured, false);
    const afterDel = listSourcesWithStatus(config, { sourcesPath, secretsPath, env: {} });
    assert.equal(afterDel.sources.find((s) => s.id === 'custom_search_api').status, 'needs_key');

    // 2. Editor bridge: verbatim native Vault note bidirectional sync
    const notePath = path.join(vaultRoot, 'manual-note.md');
    const origNote = '---\norigin: obsidian\ntags: [demo]\n---\n# 原生笔记\n\n初始正文。\n';
    fs.writeFileSync(notePath, origNote, 'utf8');

    const bridgedNote = ensureBridgeFile({
      bridgeRoot,
      sourcePath: notePath,
      kind: 'vault-note',
      meta: { relPath: 'manual-note.md', title: '原生笔记' },
    });
    assert.ok(fs.existsSync(bridgedNote.bridgePath));
    assert.equal(lookupBridgeEntry({ bridgeRoot, rawText: origNote })?.relPath, 'manual-note.md');

    fs.writeFileSync(bridgedNote.bridgePath, origNote.replace('初始正文。', '编辑后正文。'), 'utf8');
    const syncBack = syncBridgeToSource({ bridgeRoot, bridgePath: bridgedNote.bridgePath, config });
    assert.equal(syncBack.ok, true);
    assert.equal(syncBack.changed, true);
    const diskNote = fs.readFileSync(notePath, 'utf8');
    assert.ok(diskNote.startsWith('---\norigin: obsidian\ntags: [demo]\n---\n'));
    assert.ok(diskNote.includes('编辑后正文。'));

    // External update syncs source -> bridge
    const extUpdated = diskNote.replace('编辑后正文。', '外部 Obsidian 更新。');
    fs.writeFileSync(notePath, extUpdated, 'utf8');
    const syncFwd = syncSourceToBridge({ bridgeRoot, sourcePath: notePath });
    assert.equal(syncFwd.updatedCount, 1);
    assert.ok(fs.readFileSync(bridgedNote.bridgePath, 'utf8').includes('外部 Obsidian 更新。'));

    // 3. Editor bridge: bundled template edit triggers Copy-on-Write to user templatesDir
    const bundledTpl = getTemplate(config, 'cross-insight');
    assert.equal(bundledTpl.source, 'bundled');
    const origBundledRaw = fs.readFileSync(bundledTpl.filePath, 'utf8');
    const bridgedTpl = ensureBridgeFile({
      bridgeRoot,
      sourcePath: bundledTpl.filePath,
      kind: 'template',
      meta: {
        templateId: bundledTpl.templateId,
        templateVersion: bundledTpl.version,
        templateSource: 'bundled',
        title: bundledTpl.name,
      },
    });
    fs.writeFileSync(bridgedTpl.bridgePath, `${origBundledRaw}\n## CoW Bridge Check\n`, 'utf8');
    const tplSync = syncBridgeToSource({ bridgeRoot, bridgePath: bridgedTpl.bridgePath, config });
    assert.equal(tplSync.ok, true);
    assert.equal(tplSync.copiedFromBundled, true);
    assert.ok(tplSync.sourcePath.startsWith(fs.realpathSync(templatesDir)));
    assert.equal(fs.readFileSync(bundledTpl.filePath, 'utf8'), origBundledRaw);
  });

  it('Scheme A covers §N numbered sections, section-code patch, appendUserNote, offline MathML/Mermaid visual cards, workbench card, and stale active-context cleanup', async () => {
    const { root, config, configPath } = makeSandbox();
    const scratchDir = path.join(root, 'chat-scratch');
    const body = [
      '# 移动端研读测试',
      '',
      '%% 内部注释应隐藏 %%',
      '',
      '> [!summary]+ 核心结论',
      '> 支持手机直读 ==高亮== 与 #AI/移动 标签，含待核实结论，以及行内公式 $b=\\log 2$。',
      '',
      '## 概述',
      '',
      '旧概述内容。',
      '',
      '```mermaid',
      'flowchart LR',
      '  A["开头定义"] --> B["全局层取回"]',
      '```',
      '',
      '## 实验结果',
      '',
      '总览说明。',
      '',
      '### 消融实验',
      '',
      '旧消融内容。',
      '',
      '```markdown',
      '## 代码块内伪标题不应编号',
      '```',
      '',
      '| 指标 | 数值 |',
      '| --- | ---: |',
      '| 延迟 | 12ms |',
      '',
      '$$',
      'E = mc^2',
      '$$',
      '',
      '## 个人批注与追问',
      '',
      '<!-- USER_NOTES_START -->',
      '- ',
      '<!-- USER_NOTES_END -->',
    ].join('\n');

    // 1. Numbered sections exclude code fences and USER_NOTES
    const secs = listNumberedSections(body);
    assert.deepEqual(
      secs.map((s) => `${s.code}:${s.text}`),
      ['§1:概述', '§2:实验结果', '§2.1:消融实验']
    );
    assert.equal(resolveSectionHeadingByCode(body, '§2.1')?.headingLine, '### 消融实验');
    assert.equal(resolveSectionHeadingByCode(body, 'S2')?.headingLine, '## 实验结果');
    assert.equal(resolveSectionHeadingByCode(body, '§9'), null);

    // 2. Patch draft using §2.1 code without touching USER_NOTES
    const draft = createDraft(config, {
      title: '移动端研读测试',
      sources: ['https://arxiv.org/abs/2601.11111'],
      sourceType: 'paper',
      body,
    });
    const prop = proposeLocalPatch(config, {
      id: draft.id,
      sectionHeading: '§2.1',
      replacementSection: '新消融结论：32B Dense 仅作趋势参考。',
    });
    assert.equal(prop.ok, true);
    assert.equal(prop.protectedBlocked, false);
    assert.match(prop.diff, /\+新消融结论：32B Dense 仅作趋势参考。/);
    const applied = applyLocalPatch(config, {
      id: draft.id,
      sectionHeading: '§2.1',
      replacementSection: '新消融结论：32B Dense 仅作趋势参考。',
    });
    assert.equal(applied.ok, true);

    // 3. Append user note losslessly (replaces lone '-' placeholder, preserves body & updates hash)
    const n1 = appendUserNote(config, {
      id: draft.id,
      noteText: '待和上周笔记对比',
      quote: '新消融结论',
    });
    assert.equal(n1.ok, true);
    assert.match(n1.appendedLine, /「新消融结论」— 待和上周笔记对比/);
    const n2 = appendUserNote(config, {
      id: draft.id,
      noteText: '补充第二个追问',
    });
    assert.equal(n2.ok, true);
    const updatedArt = getArticleById(config, draft.id, { includeBody: true });
    assert.ok(updatedArt.body.includes('待和上周笔记对比'));
    assert.ok(updatedArt.body.includes('补充第二个追问'));
    assert.ok(updatedArt.body.includes('新消融结论：32B Dense 仅作趋势参考。'));
    assert.equal(updatedArt.lastAgentHash, n2.lastAgentHash);
    assert.equal(appendUserNote(config, { id: draft.id, noteText: '   ' }).code, 'EMPTY_NOTE');

    // 4. HTML visual rendering strictly follows orca-chat-visuals hygiene + XSS escaping
    const xssHtml = renderChatVisualHtml({
      title: 'XSS <script>alert(1)</script>',
      body: '## 安全\n\n<img src=x onerror=alert(1)> [bad](javascript:alert(1)) [ok](https://example.com)',
    });
    assert.equal(xssHtml.includes('<script>alert(1)'), false);
    assert.ok(xssHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.equal(xssHtml.includes('<img src=x'), false);
    assert.ok(xssHtml.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.equal(xssHtml.includes('javascript:alert'), false);
    assert.equal(xssHtml.includes('100vh'), false);
    assert.ok(xssHtml.includes('https://example.com'));
    assert.ok(xssHtml.includes('var(--background,'));

    // 5. writeChatVisualFile graceful skip when scratchDir unset, full success when set
    const prevScratch = process.env.ORCA_CHAT_SCRATCH_DIR;
    delete process.env.ORCA_CHAT_SCRATCH_DIR;
    try {
      const skipped = await writeChatVisualFile(config, { id: draft.id });
      assert.equal(skipped.ok, false);
      assert.equal(skipped.skipped, true);
      assert.equal(skipped.code, 'NO_CHAT_SCRATCH_DIR');
    } finally {
      if (prevScratch !== undefined) process.env.ORCA_CHAT_SCRATCH_DIR = prevScratch;
    }

    const written = await writeChatVisualFile(config, { id: draft.id, scratchDir });
    assert.equal(written.ok, true);
    assert.match(written.fileName, /^[a-z0-9._-]+\.html$/);
    assert.match(written.directive, new RegExp(`^::orca-visual\\{file="${written.fileName.replace(/\./g, '\\.')}" title=".*"\\}$`));
    assert.ok(written.byteLength < 512_000);
    const savedHtml = fs.readFileSync(written.filePath, 'utf8');
    assert.ok(savedHtml.includes('sec-code">§2.1</span>'));
    assert.ok(savedHtml.includes('pending-tag">待核实</span>'));
    assert.ok(savedHtml.includes('补充第二个追问'));
    assert.ok(savedHtml.includes('<math'));
    assert.ok(savedHtml.includes('<svg'));
    assert.ok(savedHtml.includes('mermaid-light'));
    assert.ok(savedHtml.includes('mermaid-dark'));
    assert.ok(savedHtml.includes('data-cmd="改 §2.1："'));
    assert.ok(savedHtml.includes('data-cmd="已审入库"'));
    assert.ok(savedHtml.includes('data-cmd="工作台"'));
    assert.ok(savedHtml.includes(`入库至：${config.defaultDir}`));
    assert.ok(savedHtml.includes('@media (max-width: 430px)'));
    assert.ok(savedHtml.includes('border-radius: 999px'));
    assert.equal(savedHtml.includes('富文本'), false);
    assert.equal(savedHtml.includes('内部注释应隐藏'), false);
    assert.equal(savedHtml.includes('100vh'), false);

    // 6. Mobile Workbench inline visual card
    const wb = await writeChatVisualFile(config, {
      view: 'workbench',
      scratchDir,
      pendingProposalIds: [draft.id],
    });
    assert.equal(wb.ok, true);
    assert.equal(wb.kind, 'workbench');
    assert.match(wb.fileName, /^rr-workbench-[a-f0-9]+\.html$/);
    assert.ok(wb.byteLength < 512_000);
    const wbHtml = fs.readFileSync(wb.filePath, 'utf8');
    assert.ok(wbHtml.includes('移动端研读测试'));
    assert.ok(wbHtml.includes(`入库至：${config.defaultDir}`));
    assert.ok(wbHtml.includes('data-cmd="看 1"'));
    assert.ok(wbHtml.includes('data-cmd="已审入库 1"'));
    assert.ok(wbHtml.includes('待确认修改 1'));
    assert.equal(wbHtml.includes('富文本'), false);
    assert.equal(wbHtml.includes('100vh'), false);

    // 7. resolveValidActiveContext refreshes live fields, tracks ingest, and auto-clears stale/deleted/archived
    const ctxOpts = { configPath };
    saveActiveEditorContext(
      {
        kind: 'article',
        id: draft.id,
        title: '旧标题',
        filePath: draft.filePath,
        templateId: 'paper-deep',
        templateVersion: 'v1.0',
      },
      ctxOpts
    );
    const validDraftCtx = resolveValidActiveContext(config, ctxOpts);
    assert.equal(validDraftCtx.staleCleared, false);
    assert.equal(validDraftCtx.activeContext?.id, draft.id);
    assert.equal(validDraftCtx.activeContext?.title, '移动端研读测试');
    assert.equal(validDraftCtx.activeContext?.ingested, false);

    const ingRes = ingestArticle(config, { draftId: draft.id, configPath });
    assert.equal(ingRes.ok, true);
    const ingestedVisual = await writeChatVisualFile(config, { id: draft.id, scratchDir });
    assert.equal(ingestedVisual.ok, true);
    const ingestedHtml = fs.readFileSync(ingestedVisual.filePath, 'utf8');
    assert.ok(ingestedHtml.includes(`✓ 已入库 · ${config.defaultDir}`));
    assert.equal(ingestedHtml.includes('富文本'), false);
    const refreshedIngCtx = resolveValidActiveContext(config, ctxOpts);
    assert.equal(refreshedIngCtx.staleCleared, false);
    assert.equal(refreshedIngCtx.activeContext?.ingested, true);
    assert.equal(refreshedIngCtx.activeContext?.filePath, ingRes.filePath);

    const archRes = archiveArticle(config, { id: draft.id });
    assert.equal(archRes.ok, true);
    const clearedCtx = resolveValidActiveContext(config, ctxOpts);
    assert.equal(clearedCtx.activeContext, null);
    assert.equal(clearedCtx.staleCleared, true);

    saveActiveEditorContext(
      {
        kind: 'article',
        id: 'art_missing_999',
        title: '已删除草稿',
        filePath: path.join(config.draftsDir, 'missing.md'),
      },
      ctxOpts
    );
    assert.equal(clearActiveEditorContext(ctxOpts).cleared, true);
    assert.equal(resolveValidActiveContext(config, ctxOpts).activeContext, null);
  });

  it('manages Obsidian directory write/read-only permissions, syncs obsidian-guard policy, and renders mobile permission controls', () => {
    const { root, vaultRoot, config, configPath } = makeSandbox();
    fs.mkdirSync(path.join(vaultRoot, 'work'), { recursive: true });
    fs.mkdirSync(path.join(vaultRoot, '行业调研'), { recursive: true });
    const policyPath = path.join(root, 'guard-policy.json');

    // Default: only defaultDir is writable, all other dirs are read-only
    assert.equal(isDirWritable(config, config.defaultDir), true);
    assert.equal(isDirWritable(config, 'work'), false);
    assert.equal(isDirWritable(config, '行业调研/sub'), false);

    // Toggle work -> writable & verify policy.json sync
    const wOn = toggleWritableDir(config, 'work', true, { configPath, policyPath });
    assert.equal(wOn.ok, true);
    assert.equal(wOn.writable, true);
    assert.equal(wOn.policySynced, true);
    assert.ok(wOn.writableDirs.includes('work'));
    const synced1 = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
    assert.equal(synced1.vaultRoot, path.resolve(vaultRoot));
    assert.ok(synced1.writableDirs.includes('work'));
    assert.equal(synced1.requireHumanConfirm, true);

    // Forbidden system dir rejected
    assert.throws(() => toggleWritableDir(wOn.config, '.obsidian', true, { configPath, policyPath }), /禁止/);

    // Toggle work back to read-only & toggle requireConfirmOnWrite
    const wOff = toggleWritableDir(wOn.config, 'work', false, { configPath, policyPath });
    assert.equal(wOff.writable, false);
    assert.equal(wOff.writableDirs.includes('work'), false);

    const cOff = setRequireConfirmOnWrite(wOff.config, false, { configPath, policyPath });
    assert.equal(cOff.requireConfirmOnWrite, false);
    const synced2 = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
    assert.equal(synced2.requireHumanConfirm, false);
    assert.equal(synced2.writableDirs.includes('work'), false);

    // listVaultDirs reports writable flag per folder
    const dirsInfo = listVaultDirs(cOff.config);
    const defEntry = dirsInfo.dirs.find((d) => d.relDir === config.defaultDir);
    const workEntry = dirsInfo.dirs.find((d) => d.relDir === 'work');
    assert.equal(defEntry?.writable, true);
    assert.equal(workEntry?.writable, false);

    // Mobile chat-visual workbench card includes Work Directory & File Sync controls
    const wbHtml = renderWorkbenchVisualHtml({
      vaultRoot,
      defaultDir: config.defaultDir,
      workspaceHost: { mode: 'local', host: '127.0.0.1', port: 22, user: '', remotePath: '' },
      syncConfig: {
        enabled: true,
        direction: 'push',
        intervalMinutes: 60,
        remoteHost: 'example.cloud',
        remotePort: 2222,
        remoteUser: 'root',
        remotePath: '/root/autodl-tmp/orca',
      },
      requireConfirmOnWrite: true,
    });
    assert.ok(wbHtml.includes('🗂️ 工作目录与文件同步'));
    assert.ok(wbHtml.includes('127.0.0.1'));
    assert.ok(wbHtml.includes('data-cmd="立即同步"'));

    // File sync validation blocks system roots & protected mount delete
    assert.throws(
      () => validateSyncTarget({ remoteHost: 'a.com', remotePort: 22, remoteUser: 'root', remotePath: '/etc' }),
      /禁止/
    );
    assert.throws(
      () =>
        validateSyncTarget({
          remoteHost: 'a.com',
          remotePort: 22,
          remoteUser: 'root',
          remotePath: '/root/autodl-tmp',
          deleteExtra: true,
        }),
      /专属子目录/
    );

    // local_vault read-only source scope & subdir discovery
    const scope = resolveLocalVaultSourceScope(config, { localPath: vaultRoot, readOnlyDirs: ['work'] });
    assert.equal(scope.rootPath, path.resolve(vaultRoot));
    assert.deepEqual(scope.readOnlyDirs, ['work']);
    assert.ok(scope.availableSubdirs.includes('work'));
    assert.ok(scope.availableSubdirs.includes('行业调研'));
  });

  it('encodes file:// URLs safely and handles spaces, embedded .md, parens, quotes, and # across core, bridge, and mobile visuals', async () => {
    const { root, config, vaultRoot } = makeSandbox();
    const specialFileName = '写进 AGENTS.md 为何仍会违规：测试 (v1) #1.md';
    const specialAbsPath = path.join(root, 'dir with spaces (a)', specialFileName);

    // 1. toFileUrl & buildMarkdownFileLink
    const url = toFileUrl(specialAbsPath);
    assert.ok(url.startsWith('file://'));
    assert.equal(/\s/.test(url), false, `URL must have zero raw spaces: ${url}`);
    assert.equal(/[()]/.test(url), false, `URL must have zero raw parens: ${url}`);
    assert.equal(url.includes('#'), false, `URL must have zero raw #: ${url}`);
    assert.ok(url.includes('%20'));
    assert.ok(url.includes('%28v1%29'));
    assert.ok(url.includes('%231.md'));
    assert.equal(fileURLToPath(url), path.resolve(specialAbsPath));

    const mdLink = buildMarkdownFileLink('[v1] 写进 AGENTS.md (测试) #1', specialAbsPath);
    assert.equal(mdLink, `[\\[v1\\] 写进 AGENTS.md (测试) #1](${url})`);

    // 2. Core CRUD & active context all carry valid fileUrl & markdownLink
    const specialTitle = '写进 AGENTS.md 为何仍会违规："规则" (v1) #1';
    const created = createDraft(config, {
      title: specialTitle,
      body: `# ${specialTitle}\n\n## 1. 背景\n\n参见 [\\[参考\\] 词条](https://en.wikipedia.org/wiki/Agent_(AI)) 与图片 ![图 1](assets/fig%20%281%29.png)。\n`,
      sources: ['https://example.com/agents-md-special'],
      sourceType: 'blog',
      templateId: 'paper-deep',
    });
    assert.equal(created.ok, true);
    assert.ok(created.fileUrl.startsWith('file://'));
    assert.equal(/\s|[()]|#/.test(created.fileUrl), false);
    assert.equal(fileURLToPath(created.fileUrl), path.resolve(created.filePath));
    assert.ok(created.markdownLink.endsWith(`(${created.fileUrl})`));
    assert.equal(created.article.fileUrl, created.fileUrl);
    assert.equal(created.article.markdownLink, created.markdownLink);

    const listed = scanLibrary(config, { ingested: 'false' });
    const listedItem = listed.find((a) => a.id === created.id);
    assert.equal(listedItem?.fileUrl, created.fileUrl);
    assert.equal(listedItem?.markdownLink, created.markdownLink);

    const fetched = getArticleById(config, created.id, { includeBody: true });
    assert.equal(fetched?.fileUrl, created.fileUrl);
    assert.equal(fetched?.markdownLink, created.markdownLink);

    const statusRes = setArticleStatus(config, { id: created.id, readStatus: 'reading' });
    assert.equal(statusRes.ok, true);
    assert.equal(statusRes.fileUrl, created.fileUrl);
    assert.equal(statusRes.markdownLink, created.markdownLink);

    const patchRes = applyLocalPatch(config, {
      id: created.id,
      sectionHeading: '## 1. 背景',
      replacementSection:
        '更新后的背景说明（含 `AGENTS.md` 与 "引号"）：参见 [\\[参考\\] 词条](https://en.wikipedia.org/wiki/Agent_(AI)) 与图片 ![图 1](assets/fig%20%281%29.png)。',
    });
    assert.equal(patchRes.ok, true);
    assert.equal(patchRes.fileUrl, created.fileUrl);
    assert.equal(patchRes.markdownLink, created.markdownLink);

    const noteRes = appendUserNote(config, {
      id: created.id,
      noteText: '核查 "引号" 与 #1 边界',
      quote: 'AGENTS.md',
    });
    assert.equal(noteRes.ok, true);
    assert.equal(noteRes.fileUrl, created.fileUrl);
    assert.equal(noteRes.markdownLink, created.markdownLink);

    const ctxPath = path.join(root, 'special-active-ctx.json');
    saveActiveEditorContext(
      { kind: 'article', id: created.id, title: specialTitle, filePath: created.filePath },
      { contextPath: ctxPath }
    );
    const resolvedCtx = resolveValidActiveContext(config, { contextPath: ctxPath });
    assert.equal(resolvedCtx.activeContext?.fileUrl, created.fileUrl);
    assert.equal(resolvedCtx.activeContext?.markdownLink, created.markdownLink);

    // 3. Mobile chat_visual rendering & directive safety with spaces, embedded .md, quotes, parens, #
    const visualHtml = renderChatVisualHtml({
      title: `${specialTitle} \\ test`,
      subtitle: 'AGENTS.md (v1) "quote" #1',
      kind: 'article',
      ingested: false,
      body: getArticleById(config, created.id, { includeBody: true }).body,
      defaultDir: config.defaultDir,
    });
    assert.ok(visualHtml.includes('&quot;规则&quot;'));
    assert.ok(visualHtml.includes('AGENTS.md'));
    assert.ok(visualHtml.includes('href="https://en.wikipedia.org/wiki/Agent_(AI)"'));
    assert.ok(visualHtml.includes('[参考] 词条'));
    assert.ok(visualHtml.includes('fig (1).png'));
    assert.equal(visualHtml.includes('title="写进'), false);

    const scratchDir = path.join(root, 'scratch-special');
    const visFile = await writeChatVisualFile(config, {
      id: created.id,
      title: `${specialTitle} \\ trailing\\`,
      scratchDir,
    });
    assert.equal(visFile.ok, true);
    assert.match(visFile.directive, /^::orca-visual\{file="[^"]+" title="[^"\\]+"\}$/);

    const wbHtml = renderWorkbenchVisualHtml({
      drafts: [listedItem],
      recentIngested: [listedItem],
      defaultDir: config.defaultDir,
      vaultRoot,
    });
    assert.ok(wbHtml.includes('&quot;规则&quot;'));
    assert.ok(wbHtml.includes('AGENTS.md'));

    // 4. editor_bridge preserves embedded AGENTS.md (must not truncate at .md inside title)
    const ingested = ingestArticle(config, { draftId: created.id, targetDir: config.defaultDir });
    assert.equal(ingested.ok, true);
    assert.ok(ingested.fileUrl.startsWith('file://'));
    assert.equal(/\s|[()]|#/.test(ingested.fileUrl), false);
    assert.equal(fileURLToPath(ingested.fileUrl), path.resolve(ingested.filePath));
    assert.ok(ingested.markdownLink.endsWith(`(${ingested.fileUrl})`));

    const bridgeRoot = path.join(root, 'bridge-special');
    fs.mkdirSync(bridgeRoot, { recursive: true });
    const bridged = ensureBridgeFile({
      bridgeRoot,
      sourcePath: ingested.filePath,
      kind: 'article',
      meta: {
        articleId: ingested.id,
        relPath: ingested.relPath,
        title: specialTitle,
      },
    });
    const bridgeBase = path.basename(bridged.bridgePath);
    assert.ok(
      bridgeBase.includes('AGENTS.md'),
      `Bridge filename must preserve embedded AGENTS.md, got: ${bridgeBase}`
    );
    assert.ok(bridgeBase.endsWith('.md'));
    fs.writeFileSync(
      bridged.bridgePath,
      `${fs.readFileSync(bridged.bridgePath, 'utf8')}\n- SPECIAL_BRIDGE_EDIT\n`,
      'utf8'
    );
    const back = syncBridgeToSource({ bridgeRoot, bridgePath: bridged.bridgePath, config });
    assert.equal(back.ok, true);
    assert.equal(back.changed, true);
    assert.ok(fs.readFileSync(ingested.filePath, 'utf8').includes('SPECIAL_BRIDGE_EDIT'));
  });

  it('resolves draft assets across bridge/default baseFilePath and renders safe inline HTML/SVG visuals on mobile', () => {
    const { root, config } = makeSandbox();
    const assetDir = path.join(config.draftsDir, 'assets', 'art_20261224_demo');
    fs.mkdirSync(assetDir, { recursive: true });
    const pngBytes = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex'
    );
    fs.writeFileSync(path.join(assetDir, 'fig1-overview.png'), pngBytes);

    const resNoBase = readVaultBinaryAsset(config, { target: 'assets/art_20261224_demo/fig1-overview.png' });
    assert.equal(resNoBase.ok, true);
    assert.equal(resNoBase.mimeType, 'image/png');
    assert.ok(resNoBase.dataUrl.startsWith('data:image/png;base64,'));

    const fakeBridgeFile = path.join(root, '.research-bridge', 'demo__123456.md');
    const resBridge = readVaultBinaryAsset(config, {
      target: 'assets/art_20261224_demo/fig1-overview.png',
      baseFilePath: fakeBridgeFile,
    });
    assert.equal(resBridge.ok, true);
    assert.equal(resBridge.mimeType, 'image/png');

    const mdWithVisuals = [
      '# 视觉卡片测试',
      '',
      '## 一、核心指标',
      '',
      '<div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;" onclick="alert(1)">',
      '  <div style="padding:10px;border-radius:8px;"><strong>+28.5 pp</strong><span>难题 SGC</span></div>',
      '  <script>alert(2)</script>',
      '</div>',
      '',
      '<svg viewBox="0 0 200 80" xmlns="http://www.w3.org/2000/svg">',
      '  <rect x="4" y="4" width="192" height="72" rx="8" fill="none" stroke="#3b82f6" />',
      '  <text x="100" y="44" text-anchor="middle">因果机理图</text>',
      '  <foreignObject><script>alert(3)</script></foreignObject>',
      '</svg>',
    ].join('\n');

    const html = renderChatVisualHtml({
      kind: 'article',
      title: '视觉卡片测试',
      body: mdWithVisuals,
    });
    assert.ok(html.includes('class="inline-visual-block"'));
    assert.ok(html.includes('<strong>+28.5 pp</strong>'));
    assert.ok(html.includes('<svg viewBox="0 0 200 80"'));
    assert.ok(html.includes('因果机理图'));
    assert.equal(html.includes('alert(1)'), false);
    assert.equal(html.includes('alert(2)'), false);
    assert.equal(html.includes('alert(3)'), false);
    assert.equal(html.includes('<foreignObject'), false);
    assert.equal(html.includes('&lt;div style='), false);
  });

  it('distinguishes primary/fingerprint duplicates from secondary URL overlap, excludes archived items, prioritizes active ID over _archive, and rewrites keepBoth draft assets', () => {
    const { root, config, vaultRoot } = makeSandbox();
    const sharedSecondary = 'https://arxiv.org/abs/2501.88888v1';

    // 1. Seed base ingested article
    const baseDraft = createDraft(config, {
      title: '基准模型评估论文',
      sources: ['https://example.com/articles/base-main', sharedSecondary],
      body: '# 基准模型评估论文\n\n基准正文。\n',
    });
    assert.equal(baseDraft.ok, true);
    const baseIng = ingestArticle(config, { draftId: baseDraft.id });
    assert.equal(baseIng.ok, true);

    // 2. Different primary source & different fingerprint, sharing only secondary URL -> allowed with partialSourceOverlap & warnings
    const secondaryDraft = createDraft(config, {
      title: '新主题交叉应用论文',
      sources: ['https://example.com/articles/other-main', sharedSecondary],
      body: '# 新主题交叉应用论文\n\n仅引用同一篇次要参考论文。\n',
    });
    assert.equal(secondaryDraft.ok, true);
    const secondaryIng = ingestArticle(config, { draftId: secondaryDraft.id });
    assert.equal(secondaryIng.ok, true);
    assert.equal(secondaryIng.code, undefined);
    assert.equal(secondaryIng.partialSourceOverlap?.length, 1);
    assert.equal(secondaryIng.partialSourceOverlap[0].articleId, baseDraft.id);
    assert.equal(secondaryIng.partialSourceOverlap[0].title, '基准模型评估论文');
    assert.deepEqual(secondaryIng.partialSourceOverlap[0].overlappedUrls, [sharedSecondary]);
    assert.equal(secondaryIng.warnings?.length, 1);

    // 3. Same primary source[0] -> blocked with structured DUPLICATE_SOURCE fields
    const imgSrc = path.join(root, 'keep-both-core.png');
    fs.writeFileSync(imgSrc, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const dupPrimaryDraft = createDraft(config, {
      title: '主来源重复版本',
      sources: ['https://example.com/articles/base-main', 'https://example.com/articles/extra-ref'],
      body: '# 主来源重复版本\n\n![架构图]({{FIG}})\n',
      attachments: [{ srcPath: imgSrc, name: 'arch.png', placeholder: '{{FIG}}' }],
      keepBoth: true,
    });
    assert.equal(dupPrimaryDraft.ok, true);
    const oldDraftId = dupPrimaryDraft.id;

    const dupBlocked = ingestArticle(config, { draftId: oldDraftId });
    assert.equal(dupBlocked.ok, false);
    assert.equal(dupBlocked.code, 'DUPLICATE_SOURCE');
    assert.equal(dupBlocked.duplicateArticleId, baseDraft.id);
    assert.equal(dupBlocked.duplicateTitle, '基准模型评估论文');
    assert.equal(dupBlocked.duplicateRelPath, baseIng.relPath);
    assert.deepEqual(dupBlocked.overlappedUrls, ['https://example.com/articles/base-main']);
    assert.ok(dupBlocked.error.includes('基准模型评估论文'));

    // 3b. Same sourceFingerprint (reversed source order) -> blocked with DUPLICATE_SOURCE
    const dupFpBlocked = ingestArticle(config, {
      title: '同指纹不同顺序',
      sources: [sharedSecondary, 'https://example.com/articles/base-main'],
      body: '# 同指纹不同顺序\n正文\n',
    });
    assert.equal(dupFpBlocked.ok, false);
    assert.equal(dupFpBlocked.code, 'DUPLICATE_SOURCE');
    assert.equal(dupFpBlocked.duplicateArticleId, baseDraft.id);

    // 4. Retry with allowDuplicate + keepBoth -> allocates new ID & rewrites assets/<oldDraftId>/... -> assets/<newId>/...
    const keepBothIng = ingestArticle(config, {
      draftId: oldDraftId,
      allowDuplicate: true,
      keepBoth: true,
    });
    assert.equal(keepBothIng.ok, true);
    assert.notEqual(keepBothIng.id, oldDraftId);
    const keepBothArticle = getArticleById(config, keepBothIng.id);
    assert.ok(keepBothArticle);
    assert.ok(keepBothArticle.body.includes(`assets/${keepBothIng.id}/arch.png`));
    assert.equal(keepBothArticle.body.includes(`assets/${oldDraftId}/arch.png`), false);
    assert.equal(
      fs.existsSync(path.join(vaultRoot, 'orca_文章解读', 'assets', keepBothIng.id, 'arch.png')),
      true
    );

    // 5. Archived article is excluded by findDuplicateBySource and does NOT trigger DUPLICATE_SOURCE
    const archDraft = createDraft(config, {
      title: '待归档文章',
      sources: ['https://example.com/articles/archive-me'],
      body: '# 待归档文章\n内容\n',
    });
    assert.equal(archDraft.ok, true);
    const archIng = ingestArticle(config, { draftId: archDraft.id });
    assert.equal(archIng.ok, true);
    const archived = archiveArticle(config, { id: archDraft.id });
    assert.equal(archived.ok, true);
    assert.equal(findDuplicateBySource(config, 'https://example.com/articles/archive-me'), null);

    const reIng = ingestArticle(config, {
      title: '归档后重新入库',
      sources: ['https://example.com/articles/archive-me'],
      body: '# 归档后重新入库\n内容\n',
    });
    assert.equal(reIng.ok, true);

    // 6. Active Vault article takes priority over drafts/_archive/Untitled Draft.md sharing the same ID
    const draftArchiveDir = path.join(config.draftsDir, '_archive');
    fs.mkdirSync(draftArchiveDir, { recursive: true });
    fs.writeFileSync(
      path.join(draftArchiveDir, 'Untitled Draft.md'),
      `---\nid: ${baseDraft.id}\ntitle: Untitled Draft\ningested: false\narchived: true\n---\n\n已归档空草稿\n`,
      'utf8'
    );
    const resolved = getArticleById(config, baseDraft.id, { includeBody: true, includeArchived: true });
    assert.ok(resolved);
    assert.equal(resolved.archived, false);
    assert.equal(resolved.ingested, true);
    assert.equal(resolved.title, '基准模型评估论文');
  });
});
