import assert from 'node:assert/strict';
import { test } from 'orca/testing';
import {
  buildVaultLinkIndex,
  renderRichMarkdownHtml,
  resolveWikilinkTarget,
} from './md-renderer.ts';

test('renders KaTeX math, highlights, tags, comments hiding, wikilinks and XSS cleanup', () => {
  const vaultIndex = buildVaultLinkIndex([
    { relPath: '行业调研/算力网络.md', fileName: '算力网络.md', title: '算力网络调研' },
  ]);
  assert.equal(resolveWikilinkTarget('算力网络|别名', vaultIndex), '行业调研/算力网络.md');
  assert.equal(resolveWikilinkTarget('不存在笔记', vaultIndex), undefined);

  const sample = [
    '这里有行内公式 $E = mc^2$ 和 ==重点结论== 以及 #AI/论文。',
    '',
    '%% 这是仅作者可见的注释，阅读态应隐藏 %%',
    '',
    '参考 [[算力网络|算力笔记]] 与 [[缺失笔记]]，同时防御 <script>alert(1)</script> 和 <img src=x onerror=alert(2)>.',
  ].join('\n');

  const { html } = renderRichMarkdownHtml(sample, { vaultIndex });
  assert.ok(html.includes('class="katex"'), 'Expected KaTeX output');
  assert.ok(html.includes('<mark class="ofm-mark">重点结论</mark>'), 'Expected highlight mark');
  assert.ok(html.includes('<span class="ofm-tag">#AI/论文</span>'), 'Expected nested tag');
  assert.ok(!html.includes('仅作者可见的注释'), 'Expected %%comment%% hidden');
  assert.ok(html.includes('is-resolved') && html.includes('算力笔记'), 'Expected resolved wikilink');
  assert.ok(html.includes('is-unresolved') && html.includes('缺失笔记'), 'Expected unresolved wikilink');
  assert.ok(!html.includes('<script>'), 'Expected script tag stripped');
  assert.ok(!html.includes('onerror='), 'Expected inline event handler stripped');
});

test('renders collapsible Obsidian callouts, task checkboxes, hljs code and mermaid placeholder', () => {
  const callout = renderRichMarkdownHtml('> [!warning]- 外推限制\n> 小规模结论不能直接外推到 **309B**。');
  assert.ok(callout.html.includes('<details class="ofm-callout ofm-callout-warn is-foldable">'));
  assert.ok(!callout.html.includes('open>'), 'Minus fold flag should default closed');
  assert.ok(callout.html.includes('外推限制') && callout.html.includes('<strong>309B</strong>'));

  const tasks = renderRichMarkdownHtml('- [ ] 核查附录\n- [x] 复算表格', { baseStartLine: 10 });
  assert.ok(tasks.html.includes('data-line-index="10"'));
  assert.ok(tasks.html.includes('data-line-index="11"') && tasks.html.includes('checked'));

  const code = renderRichMarkdownHtml('```ts\nconst x: number = 42;\n```');
  assert.ok(code.html.includes('ofm-copy-btn') && code.html.includes('hljs'));

  const mmd = renderRichMarkdownHtml('```mermaid\nflowchart TD\n  A["Start"] --> B["End"]\n```');
  assert.equal(mmd.mermaids.length, 1);
  assert.ok(mmd.html.includes('ofm-mermaid-box'));
  assert.ok(mmd.html.includes('ofm-mermaid-toggle'));

  const imgEmbed = renderRichMarkdownHtml('![[bench-chart.png|320]]');
  assert.ok(imgEmbed.html.includes('data-asset-src="bench-chart.png"'));
  assert.ok(!imgEmbed.html.includes('data-asset-data-asset-src'));
});

test('renders inline HTML KPI cards and safe SVG diagrams while blocking foreignObject and script', () => {
  const visual = [
    '<div style="display:flex;gap:8px;" onclick="alert(1)">',
    '  <svg viewBox="0 0 120 40"><rect x="2" y="2" width="116" height="36" rx="6" /><text x="60" y="24">OK</text><foreignObject><script>alert(2)</script></foreignObject></svg>',
    '</div>',
  ].join('\n');
  const res = renderRichMarkdownHtml(visual);
  assert.ok(res.html.includes('<svg viewBox="0 0 120 40">'));
  assert.ok(res.html.includes('<text x="60" y="24">OK</text>'));
  assert.ok(!res.html.includes('alert(1)'));
  assert.ok(!res.html.includes('alert(2)'));
  assert.ok(!res.html.includes('foreignObject'));
});
