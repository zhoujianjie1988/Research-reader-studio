import { assert, mockEditorHost, test } from 'orca/testing';
import {
  appendSelectionNote,
  extractSurroundingContext,
  findNearestHeading,
  parseDocMeta,
  rebuildWithBody,
  startEditorSession,
} from './sync.ts';

test('parseDocMeta extracts frontmatter id, title, states, and template version', () => {
  const raw = [
    '---',
    'id: art_20261220_abc123',
    'title: "短窗口注意力研读"',
    'ingested: false',
    'read_status: reading',
    'review_status: needs_revision',
    'template_id: paper-deep',
    'template_version: "v1.1"',
    '---',
    '# 短窗口注意力研读',
    '',
    '## 1. 核心问题',
    '测试正文。',
  ].join('\n');

  const meta = parseDocMeta(raw);
  assert.equal(meta.docKind, 'managed');
  assert.equal(meta.id, 'art_20261220_abc123');
  assert.equal(meta.title, '短窗口注意力研读');
  assert.equal(meta.ingested, false);
  assert.equal(meta.readStatus, 'reading');
  assert.equal(meta.reviewStatus, 'needs_revision');
  assert.equal(meta.templateId, 'paper-deep');
  assert.equal(meta.templateVersion, 'v1.1');
});

test('three-way merge preserves user notes while accepting outside agent patch', async () => {
  const initial = [
    '---',
    'id: art_merge_1',
    'title: "合并测试"',
    'ingested: true',
    'read_status: unread',
    'review_status: pending',
    '---',
    '# 合并测试',
    '',
    '## 1. 摘要',
    '旧摘要。',
    '',
    '## 个人批注与追问',
    '<!-- USER_NOTES_START -->',
    '- 初始批注',
    '<!-- USER_NOTES_END -->',
  ].join('\n');

  const host = mockEditorHost({ text: initial });
  try {
    const doc = await startEditorSession();
    // User edits USER_NOTES concurrently
    const mine = appendSelectionNote(doc.value, '旧摘要。', '需要补齐反例');
    doc.change(mine);

    // Agent writes a patch to section 1 while user's edit waits
    const outside = initial.replace('旧摘要。', '已补充消融边界的新摘要。');
    host.replace(outside);
    await host.flush();

    const finalText = host.text ?? '';
    assert.ok(finalText.includes('已补充消融边界的新摘要。'));
    assert.ok(finalText.includes('需要补齐反例'));
    assert.ok(finalText.includes('初始批注'));
    doc.dispose();
  } finally {
    host.dispose();
  }
});

test('appendSelectionNote creates USER_NOTES section when absent and context helpers locate headings', () => {
  const plain = '# 示例\n\n## 2. 实验对比\n\n表 3 中 128 窗口领先 512 窗口 14.8 分。\n';
  const withNotes = appendSelectionNote(plain, '128 窗口领先 512 窗口 14.8 分', '核实训练步数');
  assert.ok(withNotes.includes('<!-- USER_NOTES_START -->'));
  assert.ok(withNotes.includes('核实训练步数'));
  assert.equal(findNearestHeading(plain, '128 窗口领先'), '2. 实验对比');
  assert.ok(extractSurroundingContext(plain, '128 窗口领先', 16).includes('表 3'));
});

test('parseDocMeta distinguishes managed, vault-note, and template kinds and rebuildWithBody preserves frontmatter', () => {
  const vaultRaw = '---\norigin: obsidian\ntags: [llm, note]\n---\n# 原生笔记\n\n正文内容。\n';
  const vaultMeta = parseDocMeta(vaultRaw);
  assert.equal(vaultMeta.docKind, 'vault-note');
  assert.equal(vaultMeta.title, '原生笔记');
  assert.deepEqual(vaultMeta.tags, ['llm', 'note']);

  const rebuiltVault = rebuildWithBody(vaultRaw, '# 原生笔记\n\n修改后的正文。\n');
  assert.ok(rebuiltVault.startsWith('---\norigin: obsidian\ntags: [llm, note]\n---\n'));
  assert.ok(rebuiltVault.endsWith('修改后的正文。\n'));

  const plainNote = '# 无 Frontmatter 笔记\n\n直接正文。\n';
  assert.equal(parseDocMeta(plainNote).docKind, 'vault-note');
  assert.equal(rebuildWithBody(plainNote, '# 新标题\n'), '# 新标题\n');

  const tplRaw = [
    '---',
    'template_id: video-script',
    'version: v1.0',
    'name: 视频分享剧本',
    'precision: 创作级',
    'summary_focus: 提炼 hook 与 3 个反常识观点',
    'search_directions:',
    '  - 找真实翻车案例',
    '  - 查官方基准数据',
    'preferred_sources: [openalex, jina_reader]',
    '---',
    '# 视频分享剧本',
    '',
    '## 分镜表',
  ].join('\n');
  const tplMeta = parseDocMeta(tplRaw);
  assert.equal(tplMeta.docKind, 'template');
  assert.equal(tplMeta.templateId, 'video-script');
  assert.equal(tplMeta.templateVersion, 'v1.0');
  assert.equal(tplMeta.precision, '创作级');
  assert.deepEqual(tplMeta.searchDirections, ['找真实翻车案例', '查官方基准数据']);
  assert.deepEqual(tplMeta.preferredSources, ['openalex', 'jina_reader']);
});
