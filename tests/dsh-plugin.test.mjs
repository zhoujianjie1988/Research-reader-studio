import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

const require = createRequire(import.meta.url);
const dshPlugin = require('../dsh/index.cjs');

const tempDirs = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('DeepSeek Harness (dsh) Cordis plugin', () => {
  it('registers all 39 research_* tools, executes vault tools, adds systemPrompt section, and cleans up cleanly', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-dsh-test-'));
    tempDirs.push(tmp);
    const vaultRoot = path.join(tmp, 'vault');
    const draftsDir = path.join(tmp, 'drafts');
    const templatesDir = path.join(tmp, 'templates');
    const configPath = path.join(tmp, 'config.json');
    fs.mkdirSync(path.join(vaultRoot, 'AI研究'), { recursive: true });
    fs.mkdirSync(draftsDir, { recursive: true });
    fs.mkdirSync(templatesDir, { recursive: true });
    fs.writeFileSync(
      path.join(vaultRoot, 'AI研究', 'rag.md'),
      '# RAG 评估备忘\n\n检索召回率与幻觉率对照。\n',
      'utf8'
    );
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        vaultRoot,
        defaultDir: 'orca_文章解读',
        scanDirs: ['orca_文章解读'],
        draftsDir,
        templatesDir,
        inboxPath: path.join(draftsDir, 'inbox.json'),
        attachmentMode: 'relative',
      }),
      'utf8'
    );

    const registeredTools = new Map();
    const promptSections = [];
    let toolDisposedCount = 0;
    let promptDisposedCount = 0;

    const ctx = {
      logger: { warn: () => {} },
      tools: {
        register(tool) {
          registeredTools.set(tool.name, tool);
          return () => {
            toolDisposedCount += 1;
            registeredTools.delete(tool.name);
          };
        },
      },
      systemPrompt: {
        section(sec) {
          promptSections.push(sec);
          return () => {
            promptDisposedCount += 1;
          };
        },
      },
      effect(fn) {
        return fn();
      },
    };

    assert.equal(dshPlugin.name, 'research-reader-studio');
    assert.deepEqual(dshPlugin.inject, ['tools', 'systemPrompt']);

    const state = { disposed: false, disposers: [] };
    await dshPlugin.__test.registerPluginAsync(ctx, { configPath }, state);

    assert.equal(registeredTools.size, 39);
    assert.equal(promptSections.length, 1);
    assert.equal(promptSections[0].name, 'research-reader-studio');

    const cfgTool = registeredTools.get('research_get_config');
    const cfgOut = await cfgTool.execute({});
    assert.equal(cfgOut.ok, true);
    assert.equal(cfgOut.vaultRoot, vaultRoot);
    assert.equal(cfgOut.vaultExists, true);
    const rendered = cfgTool.output.render({}, cfgOut);
    assert.equal(rendered[0].type, 'text');
    assert.ok(rendered[0].text.includes(vaultRoot));

    const browseOut = await registeredTools.get('research_browse_vault').execute({ dir: 'AI研究' });
    assert.equal(browseOut.ok, true);
    assert.equal(browseOut.files.length, 1);

    const readOut = await registeredTools.get('research_read_vault_file').execute({ relPath: 'AI研究/rag.md' });
    assert.equal(readOut.ok, true);
    assert.ok(readOut.body.includes('检索召回率'));

    const searchOut = await registeredTools.get('research_search_vault').execute({ query: '幻觉率' });
    assert.equal(searchOut.ok, true);
    assert.equal(searchOut.matches.length, 1);

    for (const d of state.disposers) d();
    assert.equal(toolDisposedCount, 39);
    assert.equal(promptDisposedCount, 1);
    assert.equal(registeredTools.size, 0);
  });
});
