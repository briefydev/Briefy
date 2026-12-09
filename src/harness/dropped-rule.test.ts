// A3: a rule that did not fit the brief's cap never reached the worker, and nothing said so — the count existed
// on `Assembled` and no caller read it, so a dropped rule was indistinguishable from an obeyed one. The gate is
// that the names travel: the event says which, and `/memory` says which.
import { describe, expect, it } from 'vitest';
import { assembleBrief } from '../core/brief.js';
import { compileMemory } from '../memory/compile.js';
import { openStore } from '../memory/store.js';
import { BRIEF } from '../core/budgets.js';

/** `approxTokens`' own ratio (src/core/tokens.ts): enough characters to fill a token budget. */
const CHARS_PER_TOKEN = 4;

const store = () => {
  const opened = openStore(':memory:');
  if (!opened.ok) throw new Error('no store');
  return opened.value;
};

describe('a dropped rule says which', () => {
  it('names the items that did not fit, not just how many', () => {
    const items = [
      { text: '- keep this one', priority: 10 },
      { text: '- this one is lost', priority: 1 },
    ];
    const tight = assembleBrief([{ name: 'rules', cap: 5, items }], 5);
    expect(tight.droppedItems['rules']).toHaveLength(1);
    expect(tight.droppedItems['rules']).toEqual(['- this one is lost']);
  });

  it('drops the lowest priority first and keeps the rest', () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ text: `- rule number ${String(i)}`, priority: i }));
    const tight = assembleBrief([{ name: 'rules', cap: 12, items }], 12);
    const lost = tight.droppedItems['rules'] ?? [];
    expect(lost.length).toBeGreaterThan(0);
    // Everything kept outranks everything lost.
    expect(lost).toContain('- rule number 0');
    expect(tight.text).toContain('rule number 4');
  });

  it('compileMemory reports the rules a worker will never be told', () => {
    const s = store();
    // One rule the size of the whole rules cap, so the second cannot travel. `approxTokens` is roughly a token
    // per four characters, so the cap in characters is four times the cap in tokens.
    const long = 'x'.repeat(BRIEF.rules * CHARS_PER_TOKEN);
    s.insertMemory({ kind: 'rule', text: `always ${long}`, source: 'test', repo: 'r' });
    s.insertMemory({ kind: 'rule', text: `never ${long}`, source: 'test', repo: 'r' });
    const lost = compileMemory(s, 'r').dropped['rules'] ?? [];
    expect(lost.length).toBeGreaterThan(0);
    // The text is the rule as filed, not a count.
    expect(lost.some((r) => r.includes('always') || r.includes('never'))).toBe(true);
  });

  // Row 53: the feedback cap is 800 tokens, and what did not fit it was said nowhere.
  it('compileMemory reports the feedback a worker will never be given, the same way', () => {
    const s = store();
    // Each line three quarters of the cap: the newer fits, the older cannot beside it.
    const long = 'y'.repeat((BRIEF.feedback * CHARS_PER_TOKEN * 3) / 4);
    s.insertMemory({ kind: 'feedback', text: `first ${long}`, source: 'test' });
    s.insertMemory({ kind: 'feedback', text: `second ${long}`, source: 'test' });
    expect((compileMemory(s, 'r').dropped['feedback'] ?? []).map((t) => t.slice(0, 'second'.length))).toEqual(['first ']);
  });
});
