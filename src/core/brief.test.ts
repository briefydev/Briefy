import { describe, expect, it } from 'vitest';
import { assembleBrief } from './brief.js';

const line = (n: number, priority: number): { text: string; priority: number } => ({ text: `rule ${String(n)} ${'x'.repeat(36)}`, priority });

describe('assembleBrief', () => {
  it('fills each segment by priority within its cap, never splitting an item', () => {
    const out = assembleBrief([{ name: 'rules', cap: 25, items: [line(1, 1), line(2, 3), line(3, 2)] }], 1000);
    expect(out.included).toEqual({ rules: 2 });
    expect(out.droppedItems['rules']).toHaveLength(1);
    expect(out.text).toBe(`## rules\n${line(2, 3).text}\n${line(3, 2).text}`);
  });
  it('drops the globally lowest priority items until the total cap holds', () => {
    const out = assembleBrief(
      [
        { name: 'rules', cap: 100, items: [line(1, 9), line(2, 8)] },
        { name: 'card', cap: 100, items: [line(3, 1), line(4, 2)] },
      ],
      30,
    );
    expect(out.included).toEqual({ rules: 2, card: 0 });
    expect(out.droppedItems['rules']).toHaveLength(0);
    expect(out.droppedItems['card']).toHaveLength(2);
    expect(out.tokens).toBeLessThanOrEqual(30);
  });
  // The items alone came to 33 of the 34 here, and the brief as written to 37: its headings and line breaks are
  // tokens too, so the cap holds on the text, not on the sum.
  it('holds the total cap on the text it writes, headings and line breaks counted', () => {
    const out = assembleBrief(
      [
        { name: 'rules', cap: 100, items: [line(1, 9)] },
        { name: 'card', cap: 100, items: [line(2, 2), line(3, 1)] },
      ],
      34,
    );
    expect(out.tokens).toBeLessThanOrEqual(34);
    expect(out.droppedItems['card']).toEqual([line(3, 1).text]);
  });
  it('never drops the task, even when it alone exceeds the cap', () => {
    const out = assembleBrief(
      [
        { name: 'task', cap: 1000, items: [{ text: 'x'.repeat(400), priority: 1000 }] },
        { name: 'card', cap: 100, items: [{ text: 'y'.repeat(40), priority: 1000 }] },
      ],
      100,
    );
    expect(out.included).toEqual({ task: 1, card: 0 });
  });
  // M17 E6: `rules` joined the protected pair when it moved in front of the task. It is the sandbox sentence and
  // the pointer to the rules file — droppable only by accident, and it was never droppable inside `task` either.
  it('never drops the rules or the spec either', () => {
    const item = (text: string): { text: string; priority: number } => ({ text, priority: 1 });
    const out = assembleBrief(
      [
        { name: 'rules', cap: 1000, items: [item('r'.repeat(200))], stable: true },
        { name: 'spec', cap: 1000, items: [item('s'.repeat(200))] },
        { name: 'handoff', cap: 1000, items: [item('h'.repeat(200))] },
      ],
      50,
    );
    expect(out.included).toEqual({ rules: 1, spec: 1, handoff: 0 });
  });
  // The cache key (M17 E6): what a provider's prompt cache actually keys on is the bytes in front of the ask.
  // F-e79 ledger: the stable-head predicate of e79-01/02 is held here for assembly, and by
  // harness/brief.test.ts's "E79 %s shares its recorded stable head and starts the next task warm" on the wire.
  it('writes every stable segment first, whatever order they are declared in, and keys on exactly those bytes', () => {
    type Spec = Parameters<typeof assembleBrief>[0][number];
    const of = (name: string, text: string): Spec => ({ name, cap: 1000, items: [{ text, priority: 1 }] });
    const fixed = (name: string, text: string): Spec => ({ ...of(name, text), stable: true });
    const a = assembleBrief([of('task', 'do the first thing'), fixed('rules', 'work here'), fixed('project card', 'a repo')], 1000);
    const b = assembleBrief([fixed('rules', 'work here'), of('task', 'do the second thing'), fixed('project card', 'a repo')], 1000);
    const head = '## rules\nwork here\n\n## project card\na repo\n\n';
    expect(a.text.slice(0, a.text.indexOf('## task'))).toBe(head);
    expect(b.text.slice(0, b.text.indexOf('## task'))).toBe(head);
    // Two different tasks in one repo share a key; that share is the ceiling on any hit rate the brief can give.
    expect(b.cacheKey).toBe(a.cacheKey);
    expect(a.prefixTokens).toBeGreaterThan(0);
    expect(a.prefixTokens).toBeLessThan(a.tokens);
    // A card that changed is a different prefix, and the key says so rather than promising a hit that will miss.
    expect(assembleBrief([fixed('rules', 'work here'), fixed('project card', 'another repo'), of('task', 'do the first thing')], 1000).cacheKey).not.toBe(a.cacheKey);
  });
  it('omits empty segments from the text', () => {
    expect(assembleBrief([{ name: 'empty', cap: 10, items: [] }], 10).text).toBe('');
  });
});
