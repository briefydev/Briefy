// The assertion lines a change rewrote, as the verifier's warning and the reviewer are shown them.
import { describe, expect, it } from 'vitest';
import { SPEC } from '../core/budgets.js';
import { approxTokens } from '../core/tokens.js';
import { assertionLines, changedPins, changedPinsText } from './assertion-pins.js';

const LINE = 'branches named by the head clause of the line';

describe('changed assertions handed to review', () => {
  const old = ['  expect(first()).toBe(1);', '  expect(second()).toBe(2);'];
  const now = ['  expect(first()).toBeDefined();', '  expect(second()).toBeTruthy();'];
  const patch = ['@@ -4,2 +6,2 @@', ...old.map((s) => `-${s}`), ...now.map((s) => `+${s}`)].join('\n');
  const changes = (): ReturnType<typeof changedPins> => changedPins('a.test.ts', patch, assertionLines(old.join('\n')));

  it('keeps exact text and both line numbers, citing only an unambiguous original request line', () => {
    const brief = 'Relax a.test.ts:4 to accept any defined value.\nKeep a.test.ts:50 as it is.';
    const text = changedPinsText(changes(), brief, 2);
    expect(changes()).toEqual(old.map((line, n) => ({ before: [{ at: `a.test.ts:${String(n + 4)}`, text: line }], after: [{ at: `a.test.ts:${String(n + 6)}`, text: now[n] }] })));
    expect(text).toContain('Request: Relax a.test.ts:4 to accept any defined value.');
    expect(text).not.toContain('Request: Keep');
    expect(text.split('Request: no exact clause identified; compare with the original request.')).toHaveLength(2);
    expect(changedPinsText(changes(), 'a.test.ts:4 says one thing.\na.test.ts:4 says another.', 2)).not.toContain('Request: a.test.ts:4');
    const otherPath = changedPinsText(changes(), 'Keep other-a.test.ts:4 and nested/a.test.ts:5 as they are.', 2);
    expect(otherPath.split('Request: no exact clause identified; compare with the original request.')).toHaveLength(3);
  });

  it('shows no changed assertion for additions, and accounts for each removed copy once', () => {
    expect(changedPins('a.test.ts', `@@ -0,0 +1,2 @@\n${now.map((s) => `+${s}`).join('\n')}`, [])).toEqual([]);
    const repeated = `@@ -4,2 +4,0 @@\n-${old[0] ?? ''}\n-${old[0] ?? ''}`;
    expect(changedPins('a.test.ts', repeated, assertionLines(old[0] ?? ''))).toHaveLength(1);
    expect(changedPinsText([], LINE, 0)).toBe('');
  });

  it('caps whole pairs and tells the exact number omitted', () => {
    const many = Array.from({ length: SPEC.pinLines + 10 }, (_v, n) => ({ before: [{ at: `a.test.ts:${String(n + 1)}`, text: `expect(read(${String(n)})).toBe(1);` }], after: [{ at: `a.test.ts:${String(n + 1)}`, text: `expect(read(${String(n)})).toBe(2);` }] }));
    const shown = changedPinsText(many, LINE, many.length);
    const kept = shown.split('Before (base):').length - 1;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThanOrEqual(SPEC.pinLines);
    expect(shown.split('After (reviewed change):')).toHaveLength(kept + 1);
    expect(shown.endsWith(`and ${String(many.length - kept)} more (inspect the full diff)`)).toBe(true);
    expect(approxTokens(shown.split('\n\nand ')[0] ?? '')).toBeLessThanOrEqual(SPEC.pinTokens);
    expect(many.slice(0, kept).every((pair) => shown.includes(pair.before[0]?.text ?? '') && shown.includes(pair.after[0]?.text ?? ''))).toBe(true);
  });
});
