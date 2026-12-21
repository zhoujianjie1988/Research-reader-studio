import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  assertPublicHttpUrl,
  buildFallbackChains,
  createTemplate,
  deleteSource,
  fetchUrlReadable,
  getTemplate,
  htmlToCleanMarkdown,
  listSourcesWithStatus,
  listTemplates,
  loadActiveEditorContext,
  loadConfig,
  parseArxivAtomXml,
  recommendTemplate,
  reconstructOpenAlexAbstract,
  saveActiveEditorContext,
  saveConfig,
  searchArxiv,
  searchGitHub,
  searchHackerNews,
  searchHfPapers,
  searchOpenAlex,
  searchWikipedia,
  setTemplateStatus,
  testSourceConnectivity,
  updateResearchSettings,
  updateTemplate,
  upsertSource,
} from '../src/core/index.mjs';

const tempDirs = [];
let prevSecretsEnv;
let prevActiveCtxEnv;
let hasSavedSecretsEnv = false;

function makeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-v6-test-'));
  tempDirs.push(root);
  if (!hasSavedSecretsEnv) {
    prevSecretsEnv = process.env.RESEARCH_READER_SECRETS;
    prevActiveCtxEnv = process.env.RESEARCH_READER_ACTIVE_CONTEXT;
    hasSavedSecretsEnv = true;
  }
  process.env.RESEARCH_READER_SECRETS = path.join(root, 'secrets.json');
  process.env.RESEARCH_READER_ACTIVE_CONTEXT = path.join(root, 'active-context.json');
  const vaultRoot = path.join(root, 'vault');
  const draftsDir = path.join(root, 'drafts');
  const templatesDir = path.join(root, 'templates');
  const extraNotesDir = path.join(root, 'extra-notes');
  const configPath = path.join(root, 'config.json');
  const sourcesPath = path.join(root, 'sources.json');

  fs.mkdirSync(path.join(vaultRoot, 'orca_文章解读'), { recursive: true });
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.mkdirSync(templatesDir, { recursive: true });
  fs.mkdirSync(extraNotesDir, { recursive: true });
  fs.writeFileSync(path.join(extraNotesDir, 'spec.md'), '# Team Spec\n\nContent.\n', 'utf8');

  saveConfig(configPath, {
    vaultRoot,
    defaultDir: 'orca_文章解读',
    scanDirs: ['orca_文章解读'],
    draftsDir,
    templatesDir,
    inboxPath: path.join(root, 'inbox.json'),
    sourcesPath,
    attachmentMode: 'relative',
    archiveDirName: '_archive',
    defaultTemplateId: 'paper-deep',
  });

  const config = loadConfig(configPath);
  return { root, config, configPath, sourcesPath, vaultRoot, templatesDir, extraNotesDir };
}

afterEach(() => {
  if (hasSavedSecretsEnv) {
    if (prevSecretsEnv === undefined) delete process.env.RESEARCH_READER_SECRETS;
    else process.env.RESEARCH_READER_SECRETS = prevSecretsEnv;
    if (prevActiveCtxEnv === undefined) delete process.env.RESEARCH_READER_ACTIVE_CONTEXT;
    else process.env.RESEARCH_READER_ACTIVE_CONTEXT = prevActiveCtxEnv;
    hasSavedSecretsEnv = false;
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('SSRF protection and URL fetching', () => {
  it('blocks localhost, private IPv4/IPv6, link-local, credentials, and non-HTTP schemes', () => {
    const blocked = [
      'http://localhost:3000/secret',
      'http://sub.localhost/a',
      'http://127.0.0.1/admin',
      'http://10.0.0.5/internal',
      'http://172.16.0.1/api',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://0.0.0.0/',
      'http://[::1]:8080/',
      'http://[fd00::1]/',
      'http://[fe80::1]/',
      'http://foo.local/',
      'http://bar.internal/',
      'http://user:pass@example.com/',
      'file:///etc/passwd',
      'ftp://example.com/a',
    ];
    for (const bad of blocked) {
      assert.throws(() => assertPublicHttpUrl(bad), (err) => err.code === 'URL_BLOCKED_SSRF', `Expected SSRF block for ${bad}`);
    }
    assert.equal(assertPublicHttpUrl('https://arxiv.org/abs/2501.00001'), 'https://arxiv.org/abs/2501.00001');
  });

  it('strips scripts/nav and converts HTML to clean Markdown', () => {
    const html = '<html><head><title>Demo Page</title><script>alert(1)</script><style>body{}</style></head><body><nav>Menu</nav><h1>Hello</h1><p>Read <a href="https://example.org/doc">Doc &amp; Spec</a></p><footer>Bye</footer></body></html>';
    const res = htmlToCleanMarkdown(html);
    assert.equal(res.title, 'Demo Page');
    assert.ok(res.markdown.includes('# Demo Page'));
    assert.ok(res.markdown.includes('[Doc & Spec](https://example.org/doc)'));
    assert.ok(!res.markdown.includes('alert(1)'));
    assert.ok(!res.markdown.includes('Menu'));
  });

  it('fetches via Jina Reader first and falls back to direct HTTP on failure', async () => {
    const jinaOk = await fetchUrlReadable('https://example.com/article', {
      fetchImpl: async (url) => {
        assert.ok(String(url).startsWith('https://r.jina.ai/'));
        return new Response('Title: Jina Article\n\n# Jina Article\n\nBody text.', {
          status: 200,
          headers: { 'content-type': 'text/markdown' },
        });
      },
    });
    assert.equal(jinaOk.ok, true);
    assert.equal(jinaOk.usedSource, 'jina_reader');
    assert.equal(jinaOk.title, 'Jina Article');

    const fallbackOk = await fetchUrlReadable('https://example.com/article', {
      fetchImpl: async (url) => {
        if (String(url).startsWith('https://r.jina.ai/')) {
          return new Response('rate limited', { status: 429 });
        }
        return new Response('<html><head><title>Direct Page</title></head><body><p>Fallback OK</p></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    });
    assert.equal(fallbackOk.ok, true);
    assert.equal(fallbackOk.usedSource, 'direct_http');
    assert.ok(fallbackOk.fallbackFrom.includes('429'));
    assert.ok(fallbackOk.markdown.includes('Fallback OK'));
  });
});

describe('OpenAlex and arXiv zero-dep academic clients', () => {
  it('reconstructs OpenAlex inverted index abstract and fetches citations & references', async () => {
    assert.equal(
      reconstructOpenAlexAbstract({ Hello: [0], world: [1], of: [2], AI: [3] }),
      'Hello world of AI'
    );

    const calls = [];
    const mockFetch = async (url) => {
      calls.push(String(url));
      if (String(url).includes('filter=cites:')) {
        return new Response(
          JSON.stringify({
            results: [{ id: 'https://openalex.org/W2', display_name: 'Follow-up Study', publication_year: 2025, cited_by_count: 12 }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (String(url).includes('filter=openalex:')) {
        return new Response(
          JSON.stringify({
            results: [{ id: 'https://openalex.org/W9', display_name: 'Foundational Work', publication_year: 2019, cited_by_count: 500 }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              id: 'https://openalex.org/W1',
              display_name: 'Seed Paper',
              publication_year: 2024,
              cited_by_count: 42,
              doi: 'https://doi.org/10.1000/xyz',
              abstract_inverted_index: { Fast: [0], attention: [1], works: [2] },
              authorships: [{ author: { display_name: 'Alice' } }],
              referenced_works: ['https://openalex.org/W9'],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const res = await searchOpenAlex({
      query: 'fast attention',
      includeCitations: true,
      includeReferences: true,
      limit: 5,
      fetchImpl: mockFetch,
    });
    assert.equal(res.ok, true);
    assert.equal(res.works[0].abstract, 'Fast attention works');
    assert.equal(res.citations[0].title, 'Follow-up Study');
    assert.equal(res.references[0].title, 'Foundational Work');
    assert.equal(calls.length, 3);
  });

  it('parses arXiv Atom XML entries cleanly', async () => {
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <id>https://arxiv.org/abs/2501.12345v1</id>
    <updated>2025-01-10T00:00:00Z</updated>
    <published>2025-01-09T00:00:00Z</published>
    <title>Test   Paper Title</title>
    <summary>Short abstract &amp; findings.</summary>
    <author><name>Bob Smith</name></author>
    <arxiv:primary_category term="cs.CL" />
    <link title="pdf" href="https://arxiv.org/pdf/2501.12345v1" rel="related" type="application/pdf"/>
  </entry>
</feed>`;
    const parsed = parseArxivAtomXml(sampleXml);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].arxivId, '2501.12345v1');
    assert.equal(parsed[0].title, 'Test Paper Title');
    assert.equal(parsed[0].summary, 'Short abstract & findings.');
    assert.equal(parsed[0].primaryCategory, 'cs.CL');

    const res = await searchArxiv({
      query: 'test',
      fetchImpl: async () => new Response(sampleXml, { status: 200 }),
    });
    assert.equal(res.ok, true);
    assert.equal(res.count, 1);
  });
});

describe('Sources registry & fallback chains (speed-first 3 native + 4 specialized sources)', () => {
  it('orders native agent capabilities first, defaults overseas APIs to deep_only, migrates v1 configs, and preserves v3 user overrides', async () => {
    const { config, sourcesPath, extraNotesDir } = makeSandbox();
    const initial = listSourcesWithStatus(config, { sourcesPath, env: {} });
    assert.equal(initial.categories.length, 2);
    assert.equal(initial.categories[0].id, 'engine');
    assert.equal(initial.categories[1].id, 'source');
    const engItems = initial.sources.filter((s) => s.category === 'engine');
    const srcItems = initial.sources.filter((s) => s.category === 'source');
    assert.equal(engItems.length, 3);
    assert.equal(srcItems.length, 4);
    assert.deepEqual(
      new Set(engItems.map((s) => s.id)),
      new Set(['host_web_search', 'local_pdf', 'direct_http'])
    );
    assert.deepEqual(
      new Set(srcItems.map((s) => s.id)),
      new Set(['local_vault', 'openalex', 'arxiv', 'github_public'])
    );
    assert.equal(initial.sources.filter((s) => s.status === 'needs_key').length, 0);
    assert.ok(initial.sources.every((s) => s.status === 'ready'));
    assert.ok(engItems.every((s) => s.statusLabel === '智能体自带'));
    assert.equal(srcItems.find((s) => s.id === 'local_vault')?.statusLabel, '本地知识库');
    for (const deepId of ['openalex', 'arxiv', 'github_public']) {
      const item = srcItems.find((s) => s.id === deepId);
      assert.equal(item?.triggerMode, 'deep_only');
      assert.equal(item?.statusLabel, '按需 / 深度');
    }
    // Standard mode has zero slow overseas APIs in fallbackChains
    assert.deepEqual(initial.fallbackChains.academic, []);
    assert.deepEqual(initial.fallbackChains.web_deep, ['host_web_search']);
    assert.deepEqual(initial.fallbackChains.private_custom, ['local_vault']);

    // Legacy v1 sources.json: filters removed IDs AND migrates always -> deep_only on overseas APIs
    fs.writeFileSync(
      sourcesPath,
      JSON.stringify({
        version: 1,
        researchDepth: 'standard',
        sources: [
          { id: 'openalex', triggerMode: 'always', priority: 10, notes: '' },
          { id: 'arxiv', triggerMode: 'always', priority: 20, notes: '' },
          { id: 'tavily', triggerMode: 'always', priority: 20, notes: '' },
          { id: 'jina_reader', triggerMode: 'always', priority: 30, notes: '' },
          { id: 'hf_papers', triggerMode: 'always', priority: 30, notes: '' },
          { id: 'hacker_news', triggerMode: 'always', priority: 30, notes: '' },
          { id: 'wikipedia', triggerMode: 'deep_only', priority: 40, notes: '' },
        ],
      }),
      'utf8'
    );
    const migrated = listSourcesWithStatus(config, { sourcesPath, env: {} });
    for (const removedId of ['tavily', 'jina_reader', 'hf_papers', 'hacker_news', 'wikipedia']) {
      assert.equal(migrated.sources.some((s) => s.id === removedId), false, `Should filter ${removedId}`);
    }
    assert.equal(migrated.sources.find((s) => s.id === 'openalex')?.triggerMode, 'deep_only');
    assert.equal(migrated.sources.find((s) => s.id === 'arxiv')?.triggerMode, 'deep_only');
    assert.deepEqual(migrated.fallbackChains.academic, []);

    // Reject plaintext key pasted into envVar
    assert.throws(
      () =>
        upsertSource(
          config,
          { name: 'Bad MCP', kind: 'mcp', stage: 'web_deep', envVar: 'sk-1234567890abcdef' },
          { sourcesPath }
        ),
      (err) => err.code === 'INVALID_ENV_VAR'
    );

    // Add whitelist, local_dir, and custom keyed http source
    const wl = upsertSource(
      config,
      {
        name: 'OpenReview',
        kind: 'site_whitelist',
        stage: 'academic',
        domains: ['https://openreview.net/group?id=ICLR', 'huggingface.co'],
        roleSummary: '核查同行评审意见',
      },
      { sourcesPath }
    );
    assert.equal(wl.ok, true);
    assert.deepEqual(wl.source.domains, ['openreview.net', 'huggingface.co']);

    const ld = upsertSource(
      config,
      { name: 'Team Spec', kind: 'local_dir', localPath: extraNotesDir },
      { sourcesPath }
    );
    assert.equal(ld.source.status, 'ready');
    assert.equal(ld.source.stage, 'private_custom');

    const testDir = await testSourceConnectivity(config, ld.source.id, { sourcesPath });
    assert.equal(testDir.ok, true);
    assert.ok(testDir.message.includes('1 篇 Markdown'));

    // Switching to deep enables openalex, arxiv, and github_public automatically
    const deepUpd = updateResearchSettings(
      config,
      { researchDepth: 'deep', confirmBeforeSearch: true },
      { sourcesPath }
    );
    assert.equal(deepUpd.researchDepth, 'deep');
    assert.equal(deepUpd.confirmBeforeSearch, true);
    assert.ok(deepUpd.snapshot.fallbackChains.academic.includes('openalex'));
    assert.ok(deepUpd.snapshot.fallbackChains.academic.includes('arxiv'));
    assert.ok(deepUpd.snapshot.fallbackChains.web_deep.includes('host_web_search'));
    assert.ok(deepUpd.snapshot.fallbackChains.web_deep.includes('github_public'));

    const chainsStd = buildFallbackChains(
      { ...deepUpd.snapshot, researchDepth: 'standard' },
      config,
      'standard',
      {}
    );
    assert.ok(!chainsStd.web_deep.includes('github_public'));
    assert.ok(!chainsStd.academic.includes('openalex'));

    // Once saved at v3, explicit user override of openalex -> always is strictly preserved
    const overrideRes = upsertSource(config, { id: 'openalex', triggerMode: 'always' }, { sourcesPath });
    assert.equal(overrideRes.ok, true);
    const reloaded = listSourcesWithStatus(config, { sourcesPath, env: {} });
    assert.equal(reloaded.sources.find((s) => s.id === 'openalex')?.triggerMode, 'always');
    assert.equal(reloaded.sources.find((s) => s.id === 'openalex')?.statusLabel, '专用 API · 免 Key');

    // Builtin cannot be deleted
    assert.throws(() => deleteSource(config, 'openalex', { sourcesPath }), (err) => err.code === 'CANNOT_DELETE_BUILTIN_SOURCE');

    // Custom can be deleted
    const del = deleteSource(config, wl.source.id, { sourcesPath });
    assert.equal(del.ok, true);
    assert.ok(!del.snapshot.sources.some((s) => s.id === wl.source.id));
  });

  it('supports mocked free keyless fetchers (HF Papers, GitHub, HN, Wikipedia) and active editor context', async () => {
    const { root } = makeSandbox();
    const ctxPath = path.join(root, 'active-context.json');

    const hf = await searchHfPapers({
      query: 'attention',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => [{ paper: { id: '2501.00001', title: 'Sample-Attention-Report', summary: 'Hybrid attention', upvotes: 42 } }],
      }),
    });
    assert.equal(hf.ok, true);
    assert.equal(hf.papers[0].arxivId, '2501.00001');

    const gh = await searchGitHub({
      query: 'vllm',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          total_count: 1,
          items: [{ full_name: 'vllm-project/vllm', html_url: 'https://github.com/vllm-project/vllm', stargazers_count: 1000, description: 'Fast LLM inference' }],
        }),
      }),
    });
    assert.equal(gh.ok, true);
    assert.equal(gh.items[0].fullName, 'vllm-project/vllm');

    const hn = await searchHackerNews({
      query: 'speculative decoding',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          hits: [{ objectID: '12345', title: 'Show HN: Fast Decoding', url: 'https://example.org', author: 'dev', points: 88, num_comments: 21 }],
        }),
      }),
    });
    assert.equal(hn.ok, true);
    assert.equal(hn.hits[0].objectId, '12345');

    const wp = await searchWikipedia({
      query: 'Transformer',
      lang: 'zh',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          query: { search: [{ pageid: 7, title: 'Transformer模型', snippet: '<b>注意力</b>机制架构' }] },
        }),
      }),
    });
    assert.equal(wp.ok, true);
    assert.equal(wp.pages[0].title, 'Transformer模型');
    assert.equal(wp.pages[0].snippet, '注意力机制架构');

    const savedCtx = saveActiveEditorContext(
      { kind: 'template', templateId: 'video-script', templateVersion: 'v1.0', title: '视频脚本' },
      { contextPath: ctxPath }
    );
    assert.equal(savedCtx.ok, true);
    assert.equal(loadActiveEditorContext({ contextPath: ctxPath })?.templateId, 'video-script');
  });
});

describe('2 Three-Stage Prompt Blueprints & Full CRUD Lifecycle', () => {
  it('loads exactly 2 plain-Chinese built-in blueprints with clean sources and accurate recommendation', () => {
    const { config } = makeSandbox();
    const list = listTemplates(config);
    const ids = list.map((t) => t.templateId).sort();
    assert.deepEqual(ids, ['cross-insight', 'video-script']);

    const cross = getTemplate(config, 'cross-insight', 'v1.0');
    assert.equal(cross.name, '多视角与行业拓展 · 跨领域视角拆解、行业延伸与落地迁移');
    assert.ok(cross.precision);
    assert.ok(cross.summaryFocus);
    assert.ok(cross.searchDirections.length >= 2);
    assert.ok(cross.raw.includes('base-pipeline.md'));

    const video = getTemplate(config, 'video-script', 'v1.0');
    assert.equal(video.name, '视频脚本 · 3-5分钟知识拆解与视频分镜');
    assert.equal(video.precision, '创作级');
    assert.ok(video.summaryFocus);
    assert.ok(video.searchDirections.length >= 2);
    assert.ok(video.raw.includes('base-pipeline.md'));

    for (const tpl of [cross, video]) {
      for (const banned of ['tavily', 'exa', 'zhipu_search', 'jina_reader', '分镜口播']) {
        assert.equal(
          tpl.raw.includes(banned),
          false,
          `Unexpected stale term "${banned}" in ${tpl.templateId}`
        );
      }
    }

    const crossRec = recommendTemplate(config, {
      title: '数据库行业拓展与多视角拆解分析',
      sourceType: 'paper',
    });
    assert.equal(crossRec.templateId, 'cross-insight');

    const videoRec = recommendTemplate(config, {
      title: '把论文拆解成3分钟知识视频分镜脚本',
    });
    assert.equal(videoRec.templateId, 'video-script');
  });

  it('supports create, Copy-on-Write overwrite, new_version, and archive/restore without mutating bundled files', () => {
    const { config } = makeSandbox();
    const created = createTemplate(config, {
      templateId: 'meeting-notes',
      name: '会议纪要 · 决策与行动项',
      precision: '核查级',
      summaryFocus: '提炼决策结论与未决分歧',
      searchDirections: ['对照历史项目记录', '核查行动项负责人与截止日'],
      preferredSources: ['local_vault'],
      content: '# 会议纪要骨架\n\n## 决策\n',
    });
    assert.equal(created.ok, true);
    assert.equal(created.template.precision, '核查级');
    assert.ok(created.template.raw.includes('base-pipeline.md'));

    // Copy-on-Write overwrite on bundled template
    const cow = updateTemplate(config, {
      templateId: 'cross-insight',
      version: 'v1.0',
      mode: 'overwrite',
      summaryFocus: '自定义初读焦点',
    });
    assert.equal(cow.ok, true);
    assert.equal(cow.copiedFromBundled, true);
    assert.ok(cow.diff.includes('自定义初读焦点'));
    assert.equal(getTemplate(config, 'cross-insight', 'v1.0').source, 'user');

    // New version auto-increment
    const vNext = updateTemplate(config, {
      templateId: 'cross-insight',
      version: 'v1.0',
      mode: 'new_version',
      summaryFocus: 'v1.1 强化跨行业对照检查',
      changelog: '升级跨行业对照检查',
    });
    assert.equal(vNext.ok, true);
    assert.equal(vNext.version, 'v1.1');

    // Archive and restore
    const arch = setTemplateStatus(config, 'meeting-notes', 'v1.0', 'archived');
    assert.equal(arch.status, 'archived');
    const rest = setTemplateStatus(config, 'meeting-notes', 'v1.0', 'active');
    assert.equal(rest.status, 'active');
  });
});
