// M16 16.2a. The guard's promise is asymmetric: it may restore a clause that was already present in other
// words, and it may never accept that one went missing. An R20 review found the first cut could do exactly the
// forbidden thing, because it compared *sorted* words — so a constraint and its own inversion were one key.
import { describe, expect, it } from 'vitest';
import { guarded } from './guard.js';
import { structuredIntent, type Intent } from './intent.js';

const intent = (over: Partial<Intent> = {}): Intent => ({ task: 'add a health endpoint', constraints: [], doneWhen: ['tests pass'], mode: 'implement', ...over });

describe('a rewrite may add and may never subtract', () => {
  it('restores a constraint the rewrite dropped', () => {
    const g = guarded(intent({ constraints: ['do not touch the fixtures'] }), intent({ constraints: [] }));
    expect(g.intent.constraints).toContain('do not touch the fixtures');
    expect(g.restored).toHaveLength(1);
    // F-e68 ledger: run.ts + sets/e68.jsonl e68-restored (M16 16.2a).
    // Same compiled owner line, stripped constraints and replaced doneWhen; this case keeps
    // constraint inclusion, nonempty restoration and changed=true, making that eval probe duplicate.
    const original = structuredIntent({ task: 'add a health endpoint', constraints: ['do not touch the fixtures'], doneWhen: ['ci is green'] });
    const held = guarded(original, { ...original, constraints: [], doneWhen: ['something else entirely'] });
    expect(held.intent.constraints).toContain('do not touch the fixtures');
    expect(held.restored.length).toBeGreaterThan(0);
    expect(held.changed).toBe(true);
  });

  it('does not treat an inverted constraint as the same constraint', () => {
    // Sorted-word comparison made these one key, so inverting a constraint read as keeping it.
    const original = intent({ constraints: ['only touch src, never tests'] });
    const inverted = intent({ constraints: ['only touch tests, never src'] });
    const g = guarded(original, inverted);
    expect(g.restored).toContain('only touch src, never tests');
    expect(g.intent.constraints).toHaveLength(2);
  });

  it('accepts a rephrasing that keeps the words and their order', () => {
    const g = guarded(intent({ constraints: ['do not touch the fixtures'] }), intent({ constraints: ['Do not touch the fixtures.'] }));
    expect(g.restored).toHaveLength(0);
  });

  it('lets the rewrite add, and says what it added', () => {
    const g = guarded(intent(), intent({ constraints: ['keep the public API stable'] }));
    expect(g.added).toContain('keep the public API stable');
    expect(g.changed).toBe(true);
  });

  it('never lets the task line become empty', () => {
    expect(guarded(intent(), intent({ task: '   ' })).intent.task).toBe('add a health endpoint');
  });
});
