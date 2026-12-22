// What earlier versions kept, set right once: no line kept off one of Briefy's own checks.
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { recordedHarness } from '../harness/fixture.js';
import { tempDir } from '../workers/fixture.js';
import type { MemoryKind } from './kinds.js';
import { setRightOnce } from './old-lines.js';

describe('what earlier versions kept, set right once', () => {
  it('drops lines kept off Briefy’s own checks, once', async () => {
    const h = recordedHarness();
    const home = await tempDir();
    const kept = (text: string, kind: MemoryKind, source: string): void => {
      const r = h.store.insertMemory({ text, kind, tags: [], source });
      if (!r.ok) throw r.error;
    };
    kept('pass summary before reporting done', 'feedback', 'loop:rejection:74');
    kept('pass the tester’s tests before reporting done', 'feedback', 'loop:rejection:84');
    kept('run `npm test` and make it pass before reporting done', 'feedback', 'loop:rejection:9');
    kept('pass the linter before reporting done', 'feedback', 'turn:t2');

    expect(await setRightOnce({ home, store: h.store, bus: h.bus })).toBe(
      'Your memory, set right once: removed “pass summary before reporting done”, “pass the tester’s tests before reporting done”, kept off Briefy\'s own checks, which no agent could act on — every worker is now told what those checks ask.',
    );
    const feedback = h.store.byKind('feedback');
    expect(feedback.ok && feedback.value.map((m) => m.text)).toEqual(['run `npm test` and make it pass before reporting done', 'pass the linter before reporting done']);
    expect(h.seen.filter((e) => e.type === 'memory.forgotten').length).toBe(2);
    // Done once: the mark stands, and a second boot finds nothing to say.
    expect(existsSync(join(home, 'old-lines-set-right'))).toBe(true);
    expect(await setRightOnce({ home, store: h.store, bus: h.bus })).toBe(null);
  });

  it('says nothing where there is nothing to set right, and touches no rule', async () => {
    const h = recordedHarness();
    const home = await tempDir();
    h.store.insertMemory({ text: 'run at most 8 workers', kind: 'rule', tags: [], source: 'turn:t1' });
    h.store.insertMemory({ text: 'spend up to $5 a day', kind: 'rule', tags: [], source: 'turn:t2' });
    expect(await setRightOnce({ home, store: h.store, bus: h.bus })).toBe(null);
    const rules = h.store.byKind('rule');
    expect(rules.ok && rules.value.length).toBe(2);
  });
});
