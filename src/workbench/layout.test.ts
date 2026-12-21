import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeKeyboardInset,
  isTapGesture,
  normalizeLayoutPreference,
  resolveMobileMode,
} from './layout.ts';

test('normalizeLayoutPreference defaults invalid values to auto', () => {
  assert.equal(normalizeLayoutPreference('desktop'), 'desktop');
  assert.equal(normalizeLayoutPreference('mobile'), 'mobile');
  assert.equal(normalizeLayoutPreference('auto'), 'auto');
  assert.equal(normalizeLayoutPreference('tablet'), 'auto');
  assert.equal(normalizeLayoutPreference(undefined), 'auto');
});

test('resolveMobileMode never misclassifies desktop narrow sidebars as mobile', () => {
  // Desktop 340px sidebar: fine pointer + hover capable -> false
  assert.equal(resolveMobileMode('auto', { coarsePointer: false, noHover: false }), false);
  // Touch phone/tablet: coarse pointer or no hover -> true
  assert.equal(resolveMobileMode('auto', { coarsePointer: true, noHover: false }), true);
  assert.equal(resolveMobileMode('auto', { coarsePointer: false, noHover: true }), true);
  // Explicit user preferences override probe
  assert.equal(resolveMobileMode('mobile', { coarsePointer: false, noHover: false }), true);
  assert.equal(resolveMobileMode('desktop', { coarsePointer: true, noHover: true }), false);
  // URL override takes top precedence for QA previews
  assert.equal(resolveMobileMode('desktop', { coarsePointer: false, noHover: false, urlOverride: 'mobile' }), true);
  assert.equal(resolveMobileMode('mobile', { coarsePointer: true, noHover: true, urlOverride: 'desktop' }), false);
});

test('isTapGesture distinguishes taps from scroll drags', () => {
  assert.equal(isTapGesture(100, 200, 103, 204), true); // 5px <= 8px
  assert.equal(isTapGesture(100, 200, 100, 208), true); // boundary 8px
  assert.equal(isTapGesture(100, 200, 100, 212), false); // 12px vertical scroll
  assert.equal(isTapGesture(100, 200, 110, 200), false); // 10px horizontal drag
  assert.equal(isTapGesture(Number.NaN, 0, 0, 0), false);
});

test('computeKeyboardInset ignores small browser chrome jitter and reports soft keyboard height', () => {
  assert.equal(computeKeyboardInset(812, 796, 0), 0); // 16px chrome jitter -> clamped 0
  assert.equal(computeKeyboardInset(812, 512, 0), 300); // 300px soft keyboard
  assert.equal(computeKeyboardInset(812, 500, 20), 292); // offsetTop accounted for
  assert.equal(computeKeyboardInset(812, 850, 0), 0); // negative clamped 0
});
