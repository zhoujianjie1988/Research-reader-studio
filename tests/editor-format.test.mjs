import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

const modRel = fs.existsSync('plugin/src/editor/md-format.ts')
  ? '../plugin/src/editor/md-format.ts'
  : '../src/editor/md-format.ts';

const {
  applyTextareaFormat,
  applyFormatToBlockSelection,
  createUndoHistory,
  handleMarkdownTabIndent,
  matchMarkdownShortcut,
  matchUndoRedoShortcut,
} = await import(modRel);

describe('editor md-format helpers (Phase 1 shortcuts & safe reading-mode formatting)', () => {
  it('toggles bold, italic, highlight, code, strike, wikilink, link, and clear cleanly', () => {
    const r1 = applyTextareaFormat('hello world', 6, 11, 'bold');
    assert.equal(r1.value, 'hello **world**');
    assert.equal(r1.toggledOff, false);

    // Toggle off when selecting inside **...**
    const r2 = applyTextareaFormat(r1.value, r1.selectionStart, r1.selectionEnd, 'bold');
    assert.equal(r2.value, 'hello world');
    assert.equal(r2.toggledOff, true);

    // Italic does not misdetect **bold** as *italic*
    const r3 = applyTextareaFormat('hello **world**', 8, 13, 'italic');
    assert.equal(r3.value, 'hello ***world***');
    assert.equal(r3.toggledOff, false);

    // Highlight toggle
    const r4 = applyTextareaFormat('关键结论在这里', 0, 4, 'highlight');
    assert.equal(r4.value, '==关键结论==在这里');
    const r5 = applyTextareaFormat(r4.value, 0, 8, 'highlight');
    assert.equal(r5.value, '关键结论在这里');
    assert.equal(r5.toggledOff, true);

    // Link focuses url placeholder
    const r6 = applyTextareaFormat('参考 论文', 3, 5, 'link');
    assert.equal(r6.value, '参考 [论文](https://)');
    assert.equal(r6.value.slice(r6.selectionStart, r6.selectionEnd), 'https://');

    // Wikilink
    const r7 = applyTextareaFormat('参考 算力网络', 3, 7, 'wikilink');
    assert.equal(r7.value, '参考 [[算力网络]]');

    // Clear removes nested inline markers
    const r8 = applyTextareaFormat('注意 **==核心词==** 结尾', 3, 14, 'clear');
    assert.equal(r8.value, '注意 核心词 结尾');
    assert.equal(r8.toggledOff, true);
  });

  it('indents and outdents single and multi-line selections with Tab / Shift+Tab', () => {
    const indented = handleMarkdownTabIndent('- a\n- b', 0, 7, false);
    assert.equal(indented.value, '  - a\n  - b');
    const outdented = handleMarkdownTabIndent(indented.value, 2, 11, true);
    assert.equal(outdented.value, '- a\n- b');
  });

  it('safely formats reading-mode selections with disambiguation and refuses ambiguous matches', () => {
    // Unique match in block
    const ok1 = applyFormatToBlockSelection('系统通过结构化编排提升稳定性。', '结构化编排', 'highlight');
    assert.equal(ok1.ok, true);
    if (ok1.ok) assert.equal(ok1.nextRaw, '系统通过==结构化编排==提升稳定性。');

    // Toggle off already-highlighted phrase
    const ok2 = applyFormatToBlockSelection('系统通过==结构化编排==提升稳定性。', '结构化编排', 'highlight');
    assert.equal(ok2.ok, true);
    if (ok2.ok) {
      assert.equal(ok2.nextRaw, '系统通过结构化编排提升稳定性。');
      assert.equal(ok2.toggledOff, true);
    }

    // Disambiguate duplicate phrase using surrounding context
    const dupBlock = '第一步验证模型，第二步再验证模型效果。';
    const ok3 = applyFormatToBlockSelection(dupBlock, '验证模型', 'bold', '第二步再', '效果');
    assert.equal(ok3.ok, true);
    if (ok3.ok) assert.equal(ok3.nextRaw, '第一步验证模型，第二步再**验证模型**效果。');

    // Ambiguous duplicate without hints must refuse write rather than corrupt
    const amb = applyFormatToBlockSelection('重复 重复', '重复', 'bold');
    assert.equal(amb.ok, false);
    if (!amb.ok) assert.equal(amb.reason, 'ambiguous');

    // Multi-line selection must refuse inline wrap
    const ml = applyFormatToBlockSelection('第一行\n第二行', '第一行\n第二行', 'bold');
    assert.equal(ml.ok, false);
    if (!ml.ok) assert.equal(ml.reason, 'multiline');
  });

  it('matches standard Markdown keyboard shortcuts cleanly', () => {
    assert.equal(matchMarkdownShortcut({ key: 'b', metaKey: true }), 'bold');
    assert.equal(matchMarkdownShortcut({ key: 'I', ctrlKey: true }), 'italic');
    assert.equal(matchMarkdownShortcut({ key: 'h', metaKey: true, shiftKey: true }), 'highlight');
    assert.equal(matchMarkdownShortcut({ key: 'e', metaKey: true }), 'code');
    assert.equal(matchMarkdownShortcut({ key: 'x', metaKey: true, shiftKey: true }), 'strike');
    assert.equal(matchMarkdownShortcut({ key: 'l', metaKey: true }), 'wikilink');
    assert.equal(matchMarkdownShortcut({ key: 'k', metaKey: true }), 'link');
    assert.equal(matchMarkdownShortcut({ key: 'b', metaKey: true, altKey: true }), null);
    assert.equal(matchMarkdownShortcut({ key: 'h', metaKey: true }), null);
  });

  it('tracks document undo/redo history and matches Cmd+Z / Cmd+Shift+Z shortcuts', () => {
    assert.equal(matchUndoRedoShortcut({ key: 'z', metaKey: true }), 'undo');
    assert.equal(matchUndoRedoShortcut({ key: 'Z', metaKey: true, shiftKey: true }), 'redo');
    assert.equal(matchUndoRedoShortcut({ key: 'z', ctrlKey: true }), 'undo');
    assert.equal(matchUndoRedoShortcut({ key: 'y', ctrlKey: true }), 'redo');
    assert.equal(matchUndoRedoShortcut({ key: 'z', metaKey: true, altKey: true }), null);

    const hist = createUndoHistory(3);
    assert.equal(hist.canUndo(), false);
    hist.record('v0');
    hist.record('v1');
    assert.equal(hist.canUndo(), true);
    assert.equal(hist.undo('v2'), 'v1');
    assert.equal(hist.canRedo(), true);
    assert.equal(hist.undo('v1'), 'v0');
    assert.equal(hist.undo('v0'), null);
    assert.equal(hist.redo('v0'), 'v1');
    // Recording a new edit clears redo branch
    hist.record('v1');
    assert.equal(hist.canRedo(), false);
  });
});
