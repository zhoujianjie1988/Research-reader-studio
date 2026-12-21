import { assert, test } from 'orca/testing';
import {
  appendNoteToBody,
  extractContext,
  findNearestHeadingInBody,
  parseMarkdownBlocks,
  parseUnifiedDiffLines,
  replaceBlockLines,
} from './canvas.ts';

test('parseMarkdownBlocks splits headings, tables, code, callouts, and protected notes with line ranges', () => {
  const body = [
    '# 标题',
    '',
    '> [!summary] 核心判断',
    '> 短窗口有效。',
    '',
    '## 1. 数据表',
    '',
    '| 模型 | 分数 |',
    '| --- | ---: |',
    '| ModelA | 85.1 |',
    '',
    '```mermaid',
    'flowchart TD',
    '  A["输入"] --> B["输出"]',
    '```',
    '',
    '## 个人批注与追问',
    '<!-- USER_NOTES_START -->',
    '- 保留我',
    '<!-- USER_NOTES_END -->',
  ].join('\n');

  const blocks = parseMarkdownBlocks(body);
  assert.equal(blocks[0].kind, 'heading');
  assert.equal(blocks[1].kind, 'callout');
  assert.equal(blocks[2].kind, 'heading');
  assert.equal(blocks[3].kind, 'table');
  assert.equal(blocks[4].kind, 'code');
  assert.equal(blocks[4].lang, 'mermaid');
  assert.equal(blocks[5].kind, 'notes');
  assert.equal(blocks[5].protected, true);
});

test('replaceBlockLines edits only the targeted block range without touching neighbors', () => {
  const body = '# 标题\n\n第一段原文。\n\n第二段原文。\n';
  const blocks = parseMarkdownBlocks(body);
  const firstPara = blocks.find((b) => b.raw.includes('第一段原文'))!;
  const updated = replaceBlockLines(body, firstPara.startLine, firstPara.endLine, '第一段已精炼。');
  assert.ok(updated.includes('第一段已精炼。'));
  assert.ok(updated.includes('第二段原文。'));
  assert.ok(!updated.includes('第一段原文。'));
  assert.ok(updated.endsWith('\n'));
});

test('parseUnifiedDiffLines classifies diff markers and helpers preserve user notes', () => {
  const diff = ['--- a/doc.md', '+++ b/doc.md', '@@ -1,2 +1,2 @@', '-旧行', '+新行', ' 上下文'].join('\n');
  const parsed = parseUnifiedDiffLines(diff);
  assert.deepEqual(
    parsed.map((d) => d.kind),
    ['meta', 'meta', 'hunk', 'del', 'add', 'ctx']
  );

  const plain = '# 标题\n\n## 2. 实验\n\n窗口 128 领先 512 共 14.8 分。\n';
  const noted = appendNoteToBody(plain, '窗口 128 领先 512', '待查训练步数', '2026-12-20 20:45');
  assert.ok(noted.includes('<!-- USER_NOTES_START -->'));
  assert.ok(noted.includes('待查训练步数'));
  assert.equal(findNearestHeadingInBody(plain, '窗口 128 领先'), '2. 实验');
  assert.ok(extractContext(plain, '窗口 128 领先', 16).includes('14.8'));
});
