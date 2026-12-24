import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it } from 'node:test';
import { saveConfig } from '../src/core/index.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'research-cli.mjs');
const MCP_PATH = path.join(REPO_ROOT, 'mcp', 'server.mjs');
const SAMPLE_ARTICLE_PATH = path.join(REPO_ROOT, 'tests', 'fixtures', 'sample-article.md');

const tempDirs = [];

function makeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'research-reader-e2e-'));
  tempDirs.push(root);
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

  fs.writeFileSync(path.join(coreDir, 'base-pipeline.md'), 'BASE', 'utf8');
  fs.writeFileSync(
    path.join(templatesDir, 'paper-deep.v1.0.md'),
    [
      '---',
      'template_id: paper-deep',
      'version: v1.0',
      'name: Paper Deep',
      'domain: paper',
      'status: active',
      'match_keywords: ["arxiv", "llm"]',
      'source_types: ["paper"]',
      '---',
      '# Paper Deep Prompt',
    ].join('\n'),
    'utf8'
  );

  saveConfig(configPath, {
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

  return { root, configPath, vaultRoot, draftsDir };
}

function runCli(configPath, args) {
  const stdout = execFileSync(process.execPath, [CLI_PATH, '--config', configPath, '--json', ...args], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      RESEARCH_READER_ACTIVE_CONTEXT: path.join(path.dirname(configPath), 'active-context.json'),
    },
  });
  return JSON.parse(stdout);
}

class McpClient {
  constructor(configPath, mode = 'content-length') {
    this.mode = mode;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);
    this.proc = spawn(process.execPath, [MCP_PATH], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        RESEARCH_READER_CONFIG: configPath,
        RESEARCH_READER_ACTIVE_CONTEXT: path.join(path.dirname(configPath), 'active-context.json'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.#drain();
    });
  }

  #drain() {
    while (this.buffer.length > 0) {
      if (this.mode === 'content-length') {
        const sep = this.buffer.indexOf('\r\n\r\n');
        if (sep === -1) return;
        const header = this.buffer.subarray(0, sep).toString('ascii');
        const m = /Content-Length:\s*(\d+)/i.exec(header);
        if (!m) throw new Error(`Invalid MCP header: ${header}`);
        const len = parseInt(m[1], 10);
        if (this.buffer.length < sep + 4 + len) return;
        const body = this.buffer.subarray(sep + 4, sep + 4 + len).toString('utf8');
        this.buffer = this.buffer.subarray(sep + 4 + len);
        this.#dispatch(JSON.parse(body));
      } else {
        const nl = this.buffer.indexOf(0x0a);
        if (nl === -1) return;
        const line = this.buffer.subarray(0, nl).toString('utf8').trim();
        this.buffer = this.buffer.subarray(nl + 1);
        if (!line) continue;
        this.#dispatch(JSON.parse(line));
      }
    }
  }

  #dispatch(msg) {
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const { resolve } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      resolve(msg);
    }
  }

  sendRaw(obj) {
    const json = JSON.stringify(obj);
    if (this.mode === 'content-length') {
      this.proc.stdin.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
    } else {
      this.proc.stdin.write(`${json}\n`);
    }
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 5000);
      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      this.sendRaw({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method, params) {
    this.sendRaw({ jsonrpc: '2.0', method, params });
  }

  close() {
    this.proc.stdin.end();
    this.proc.kill();
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('CLI end-to-end', () => {
  it('supports draft, ingest, status, patch, lint, templates, inbox, dirs, and archive', () => {
    const { root, configPath } = makeSandbox();
    const bodyFile = path.join(root, 'body.md');
    const patchFile = path.join(root, 'patch.md');
    fs.writeFileSync(bodyFile, '# CLI 测试\n\n## 1. 结论\n\n初始结论。\n', 'utf8');
    fs.writeFileSync(patchFile, '更新后的 CLI 结论。\n', 'utf8');

    const draft = runCli(configPath, [
      'draft', 'create',
      '--title', 'CLI 测试文章',
      '--source', 'https://arxiv.org/abs/2601.11111',
      '--source-type', 'paper',
      '--template', 'paper-deep',
      '--body-file', bodyFile,
    ]);
    assert.equal(draft.ok, true);

    const renamed = runCli(configPath, ['draft', 'rename', '--id', draft.id, '--title', 'CLI 新标题']);
    assert.equal(renamed.ok, true);

    const ingested = runCli(configPath, ['ingest', '--draft-id', draft.id]);
    assert.equal(ingested.ok, true);

    const status = runCli(configPath, [
      'status', 'set',
      '--id', draft.id,
      '--read-status', 'reading',
      '--review-status', 'reviewed',
      '--bot-chat-id', 'chat_cli_1',
    ]);
    assert.equal(status.ok, true);
    assert.equal(status.article.readStatus, 'reading');

    const proposed = runCli(configPath, [
      'patch', 'propose',
      '--id', draft.id,
      '--section', '## 1. 结论',
      '--content-file', patchFile,
    ]);
    assert.equal(proposed.ok, true);
    assert.match(proposed.diff, /\+更新后的 CLI 结论。/);

    const applied = runCli(configPath, [
      'patch', 'apply',
      '--id', draft.id,
      '--section', '## 1. 结论',
      '--content-file', patchFile,
    ]);
    assert.equal(applied.ok, true);

    const lintRes = runCli(configPath, ['lint', '--file', SAMPLE_ARTICLE_PATH]);
    assert.equal(lintRes.valid, true);

    const tplRec = runCli(configPath, ['template', 'recommend', '--url', 'https://arxiv.org/abs/2601.11111']);
    assert.equal(tplRec.templateId, 'paper-deep');

    const inboxAdd = runCli(configPath, ['inbox', 'add', '--input', 'https://arxiv.org/abs/2601.22222']);
    assert.equal(inboxAdd.ok, true);
    const inboxList = runCli(configPath, ['inbox', 'list']);
    assert.equal(inboxList.length, 1);

    const dirCreate = runCli(configPath, ['dirs', 'create', '--dir', 'systems']);
    assert.equal(dirCreate.ok, true);
    const dirDefault = runCli(configPath, ['dirs', 'set-default', '--dir', 'systems']);
    assert.equal(dirDefault.defaultDir, 'systems');

    // Vault & Config CLI commands
    const vaultCfg = runCli(configPath, ['config', 'get']);
    assert.equal(vaultCfg.ok, true);
    const vaultRoot = vaultCfg.config.vaultRoot;
    fs.mkdirSync(path.join(vaultRoot, 'notes-dir'), { recursive: true });
    fs.writeFileSync(path.join(vaultRoot, 'notes-dir', 'cli-note.md'), '# CLI 原生笔记\n\n检索关键词：FlashMLA。\n', 'utf8');

    const vList = runCli(configPath, ['vault', 'list', '--dir', 'notes-dir']);
    assert.equal(vList.ok, true);
    assert.equal(vList.files.length, 1);
    const vRead = runCli(configPath, ['vault', 'read', 'notes-dir/cli-note.md']);
    assert.equal(vRead.ok, true);
    assert.ok(vRead.body.includes('FlashMLA'));
    const vSearch = runCli(configPath, ['vault', 'search', 'FlashMLA']);
    assert.equal(vSearch.ok, true);
    assert.equal(vSearch.matches.length, 1);
    const cfgSet = runCli(configPath, ['config', 'set', '--default-agent', 'dsh']);
    assert.equal(cfgSet.ok, true);
    assert.equal(cfgSet.config.defaultAgent, 'dsh');

    // Scheme A CLI commands: active-context summary, note append, visual render, atomic reviewed ingest
    const draft2Body = path.join(path.dirname(configPath), 'draft2.md');
    fs.writeFileSync(draft2Body, '# 手机端 CLI 测试\n\n## 背景\n\n原始背景。\n', 'utf8');
    const draft2 = runCli(configPath, [
      'draft', 'create',
      '--title', '手机端 CLI 测试',
      '--source', 'https://arxiv.org/abs/2601.77777',
      '--body-file', draft2Body,
    ]);
    assert.equal(draft2.ok, true);

    const activeSummary = runCli(configPath, ['active-context', 'get']);
    assert.equal(activeSummary.ok, true);
    assert.equal(activeSummary.draftCount, 1);
    assert.equal(activeSummary.latestDraft.id, draft2.id);
    assert.equal(activeSummary.defaultDir, 'systems');

    const noteRes = runCli(configPath, [
      'note', 'append',
      '--id', draft2.id,
      '--quote', '原始背景',
      '--text', '手机 CLI 无损批注',
    ]);
    assert.equal(noteRes.ok, true);
    assert.ok(noteRes.appendedLine.includes('手机 CLI 无损批注'));

    const scratchDir = path.join(path.dirname(configPath), 'chat-scratch');
    const visRes = runCli(configPath, [
      'visual', 'render',
      '--id', draft2.id,
      '--scratch-dir', scratchDir,
    ]);
    assert.equal(visRes.ok, true);
    assert.match(visRes.directive, /^::orca-visual\{file="rr-.*\.html" title="手机端 CLI 测试"\}$/);
    assert.ok(fs.existsSync(visRes.filePath));

    const wbRes = runCli(configPath, [
      'visual', 'render',
      '--view', 'workbench',
      '--scratch-dir', scratchDir,
    ]);
    assert.equal(wbRes.ok, true);
    assert.equal(wbRes.kind, 'workbench');
    assert.match(wbRes.directive, /^::orca-visual\{file="rr-workbench-.*\.html" title=".*"\}$/);
    assert.ok(fs.existsSync(wbRes.filePath));

    const reviewedIng = runCli(configPath, [
      'ingest',
      '--draft-id', draft2.id,
      '--review-status', 'reviewed',
    ]);
    assert.equal(reviewedIng.ok, true);
    assert.equal(reviewedIng.article.reviewStatus, 'reviewed');
    assert.equal(reviewedIng.article.readStatus, 'unread');

    const stats = runCli(configPath, ['library', 'stats']);
    assert.equal(stats.ingested, 2);

    const archived = runCli(configPath, ['archive', '--id', draft.id]);
    assert.equal(archived.ok, true);
  });
});

describe('MCP Server stdio end-to-end', () => {
  for (const mode of ['content-length', 'ndjson']) {
    it(`handles initialize, tools/list (39 tools), and tools/call over ${mode}`, async () => {
      const { configPath } = makeSandbox();
      const client = new McpClient(configPath, mode);
      try {
        const init = await client.request('initialize', { protocolVersion: '2024-11-05' });
        assert.equal(init.result.serverInfo.name, 'research-reader-mcp');
        client.notify('notifications/initialized');

        const ping = await client.request('ping');
        assert.deepEqual(ping.result, {});

        const listed = await client.request('tools/list');
        const names = listed.result.tools.map((t) => t.name);
        assert.equal(names.length, 39);
        for (const required of [
          'research_get_active_context',
          'research_render_chat_visual',
          'research_append_user_note',
          'research_search_hf_papers',
          'research_search_github',
          'research_search_hn',
          'research_search_wikipedia',
          'research_list_articles',
          'research_get_article',
          'research_create_draft',
          'research_ingest_article',
          'research_set_status',
          'research_propose_patch',
          'research_apply_patch',
          'research_archive_article',
          'research_lint_markdown',
          'research_list_templates',
          'research_get_template',
          'research_create_template_version',
          'research_enqueue_inbox',
          'research_list_inbox',
          'research_manage_dirs',
          'research_browse_vault',
          'research_read_vault_file',
          'research_search_vault',
          'research_get_config',
        ]) {
          assert.ok(names.includes(required), `Missing tool: ${required}`);
        }

        const callTool = async (name, args) => {
          const resp = await client.request('tools/call', { name, arguments: args });
          return {
            isError: resp.result.isError,
            data: JSON.parse(resp.result.content[0].text),
          };
        };

        const draft = await callTool('research_create_draft', {
          title: `[${mode}] 写进 AGENTS.md 测试 (${mode}) #1`,
          body: '# MCP 测试\n\n## 1. 概述\n\n旧内容。\n',
          sources: [`https://arxiv.org/abs/2601.99999?mode=${mode}`],
          sourceType: 'paper',
          templateId: 'paper-deep',
        });
        assert.equal(draft.isError, false);
        assert.equal(draft.data.ok, true);
        assert.ok(draft.data.fileUrl.startsWith('file://'));
        assert.equal(/\s|[()]|#/.test(draft.data.fileUrl), false);
        assert.equal(fileURLToPath(draft.data.fileUrl), path.resolve(draft.data.filePath));
        assert.ok(draft.data.markdownLink.includes(`(${draft.data.fileUrl})`));
        assert.ok(draft.data.markdownLink.startsWith(`[\\[${mode}\\]`));

        const activeCtx = await callTool('research_get_active_context', {});
        assert.equal(activeCtx.isError, false);
        assert.equal(activeCtx.data.draftCount, 1);
        assert.equal(activeCtx.data.latestDraft.id, draft.data.id);
        assert.equal(activeCtx.data.latestDraft.fileUrl, draft.data.fileUrl);
        assert.equal(activeCtx.data.latestDraft.markdownLink, draft.data.markdownLink);
        assert.equal(activeCtx.data.activeContext.id, draft.data.id);
        assert.equal(activeCtx.data.activeContext.fileUrl, draft.data.fileUrl);
        assert.equal(activeCtx.data.activeContext.markdownLink, draft.data.markdownLink);
        assert.equal(activeCtx.data.fileUrl, draft.data.fileUrl);
        assert.equal(activeCtx.data.markdownLink, draft.data.markdownLink);
        assert.equal(activeCtx.data.staleCleared, false);
        assert.ok(activeCtx.data.defaultDir);

        const listedArticles = await callTool('research_list_articles', { ingested: 'false' });
        assert.equal(listedArticles.isError, false);
        assert.equal(listedArticles.data.articles[0].fileUrl, draft.data.fileUrl);
        assert.equal(listedArticles.data.articles[0].markdownLink, draft.data.markdownLink);

        const fetchedArticle = await callTool('research_get_article', { id: draft.data.id });
        assert.equal(fetchedArticle.isError, false);
        assert.equal(fetchedArticle.data.fileUrl, draft.data.fileUrl);
        assert.equal(fetchedArticle.data.markdownLink, draft.data.markdownLink);
        assert.equal(fetchedArticle.data.article.fileUrl, draft.data.fileUrl);

        const noteAdded = await callTool('research_append_user_note', {
          id: draft.data.id,
          noteText: 'MCP 批注测试',
          quote: '旧内容',
        });
        assert.equal(noteAdded.isError, false);
        assert.equal(noteAdded.data.ok, true);
        assert.equal(noteAdded.data.fileUrl, draft.data.fileUrl);
        assert.equal(noteAdded.data.markdownLink, draft.data.markdownLink);

        const mcpScratch = path.join(path.dirname(configPath), `scratch-${mode}`);
        const vis = await callTool('research_render_chat_visual', {
          id: draft.data.id,
          scratchDir: mcpScratch,
        });
        assert.equal(vis.isError, false);
        assert.equal(vis.data.ok, true);
        assert.match(vis.data.directive, /^::orca-visual\{file="/);

        const wbVis = await callTool('research_render_chat_visual', {
          view: 'workbench',
          scratchDir: mcpScratch,
        });
        assert.equal(wbVis.isError, false);
        assert.equal(wbVis.data.ok, true);
        assert.equal(wbVis.data.kind, 'workbench');
        assert.match(wbVis.data.directive, /^::orca-visual\{file="rr-workbench-/);

        // Deleted draft clears stale activeContext automatically
        const tempDraft = await callTool('research_create_draft', {
          title: `待删草稿 (${mode})`,
          body: '# 待删\n',
          sources: [`https://example.com/stale-${mode}`],
          sourceType: 'blog',
        });
        assert.equal(tempDraft.data.ok, true);
        fs.rmSync(tempDraft.data.filePath, { force: true });
        const staleCtx = await callTool('research_get_active_context', {});
        assert.equal(staleCtx.isError, false);
        assert.equal(staleCtx.data.activeContext, null);
        assert.equal(staleCtx.data.staleCleared, true);

        const ingested = await callTool('research_ingest_article', {
          draftId: draft.data.id,
          reviewStatus: 'reviewed',
        });
        assert.equal(ingested.isError, false);
        assert.equal(ingested.data.ok, true);
        assert.ok(ingested.data.fileUrl.startsWith('file://'));
        assert.equal(/\s|[()]|#/.test(ingested.data.fileUrl), false);
        assert.equal(fileURLToPath(ingested.data.fileUrl), path.resolve(ingested.data.filePath));
        assert.ok(ingested.data.markdownLink.endsWith(`(${ingested.data.fileUrl})`));
        assert.equal(ingested.data.article.reviewStatus, 'reviewed');
        assert.equal(ingested.data.article.readStatus, 'unread');

        const status = await callTool('research_set_status', {
          id: draft.data.id,
          readStatus: 'read',
          reviewStatus: 'reviewed',
          botChatId: 'bot_mcp_1',
        });
        assert.equal(status.isError, false);
        assert.equal(status.data.article.readStatus, 'read');
        assert.equal(status.data.fileUrl, ingested.data.fileUrl);
        assert.equal(status.data.markdownLink, ingested.data.markdownLink);

        const proposed = await callTool('research_propose_patch', {
          id: draft.data.id,
          sectionHeading: '## 1. 概述',
          replacementSection: '新内容。',
        });
        assert.equal(proposed.isError, false);
        assert.match(proposed.data.diff, /\+新内容。/);

        const applied = await callTool('research_apply_patch', {
          id: draft.data.id,
          sectionHeading: '## 1. 概述',
          replacementSection: '新内容。',
        });
        assert.equal(applied.isError, false);
        assert.equal(applied.data.fileUrl, ingested.data.fileUrl);
        assert.equal(applied.data.markdownLink, ingested.data.markdownLink);

        const linted = await callTool('research_lint_markdown', { id: draft.data.id });
        assert.equal(linted.data.valid, true);

        const templates = await callTool('research_list_templates', {});
        assert.ok(templates.data.templates.length >= 3);
        assert.ok(templates.data.templates.some((t) => t.templateId === 'paper-deep' && t.source === 'user'));

        const cfgInfo = await callTool('research_get_config', {});
        assert.equal(cfgInfo.isError, false);
        assert.equal(cfgInfo.data.ok, true);
        assert.equal(cfgInfo.data.vaultExists, true);

        fs.mkdirSync(path.join(cfgInfo.data.vaultRoot, 'existing'), { recursive: true });
        fs.writeFileSync(
          path.join(cfgInfo.data.vaultRoot, 'existing', 'ref.md'),
          '# 参考旧笔记\n\n关于 Speculative Decoding 的实验。\n',
          'utf8'
        );

        const browsed = await callTool('research_browse_vault', { dir: 'existing' });
        assert.equal(browsed.isError, false);
        assert.equal(browsed.data.files.length, 1);

        const readNote = await callTool('research_read_vault_file', { relPath: 'existing/ref.md' });
        assert.equal(readNote.isError, false);
        assert.ok(readNote.data.body.includes('Speculative Decoding'));

        const searched = await callTool('research_search_vault', { query: 'Speculative' });
        assert.equal(searched.isError, false);
        assert.equal(searched.data.matches.length, 1);

        const tpl = await callTool('research_get_template', { templateId: 'paper-deep' });
        assert.match(tpl.data.template.composedPrompt, /BASE/);

        const newTpl = await callTool('research_create_template_version', {
          templateId: 'paper-deep',
          newVersion: 'v1.1',
          changelog: 'mcp test',
          content: '# Paper Deep v1.1',
        });
        assert.equal(newTpl.data.ok, true);

        const inbox = await callTool('research_enqueue_inbox', { input: 'https://arxiv.org/abs/2601.55555' });
        assert.equal(inbox.data.ok, true);
        const inboxList = await callTool('research_list_inbox', {});
        assert.equal(inboxList.data.items.length, 1);

        const dirs = await callTool('research_manage_dirs', { action: 'create', dir: 'notes' });
        assert.equal(dirs.data.ok, true);
        const archived = await callTool('research_archive_article', { id: draft.data.id });
        assert.equal(archived.data.ok, true);
      } finally {
        client.close();
      }
    });
  }
});
