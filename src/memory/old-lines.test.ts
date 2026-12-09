// Task row 114: what earlier versions kept, set right once — your last word on a setting, and no line kept off one of
// Briefy's own checks. The owner's store held both (#577/#578, #346, #430; 2026-10-09).
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { recordedHarness } from '../harness/fixture.js';
import { tempDir } from '../workers/fixture.js';
import type { MemoryKind } from './kinds.js';
import { setRightOnce } from './old-lines.js';
import { preferencesFor } from './preferences.js';

describe('what earlier versions kept, set right once', () => {
  it('keeps the setting you said last, drops lines kept off Briefy’s own checks, and does it once', async () => {
    const h = recordedHarness();
    const home = await tempDir();
    const kept = (text: string, kind: MemoryKind, source: string, at?: number): number => {
      const r = h.store.insertMemory({ text, kind, tags: [], source, ...(at === undefined ? {} : { at }) });
      if (!r.ok) throw r.error;
      return r.value;
    };
    // "This project", then "every project" a second later, then "this project" again — a repeat that only counted.
    const here = kept('new rules apply to this project', 'rule', 'turn:t5', 1_000);
    kept('new rules apply to every project', 'rule', 'turn:t6', 2_000);
    for (const at of [3_000, 4_000]) h.store.appendEvent({ type: 'memory.duplicate', id: here, text: 'new rules apply to this project', source: 'turn:t7', seq: at, at });
    expect(preferencesFor(h.store, '').fresh?.value).toBe('everywhere');
    kept('pass summary before reporting done', 'feedback', 'loop:rejection:74');
    kept('pass the tester’s tests before reporting done', 'feedback', 'loop:rejection:84');
    kept('run `npm test` and make it pass before reporting done', 'feedback', 'loop:rejection:9');
    kept('pass the linter before reporting done', 'feedback', 'turn:t2');

    expect(setRightOnce({ home, store: h.store, bus: h.bus })).toBe(
      'Your memory, set right once: kept the setting you said last, and dropped “new rules apply to every project”; removed “pass summary before reporting done”, “pass the tester’s tests before reporting done”, kept off Briefy\'s own checks, which no agent could act on — every worker is now told what those checks ask.',
    );
    expect(preferencesFor(h.store, '').fresh?.value).toBe('here');
    const feedback = h.store.byKind('feedback');
    expect(feedback.ok && feedback.value.map((m) => m.text)).toEqual(['run `npm test` and make it pass before reporting done', 'pass the linter before reporting done']);
    expect(h.seen.filter((e) => e.type === 'memory.forgotten').length).toBe(3);
    // Done once: the mark stands, and a second boot finds nothing to say.
    expect(existsSync(join(home, 'old-lines-set-right'))).toBe(true);
    expect(setRightOnce({ home, store: h.store, bus: h.bus })).toBe(null);
  });

  it('says nothing where there is nothing to set right, and touches no setting said once', async () => {
    const h = recordedHarness();
    const home = await tempDir();
    h.store.insertMemory({ text: 'run at most 8 workers', kind: 'rule', tags: [], source: 'turn:t1' });
    h.store.insertMemory({ text: 'spend up to $5 a day', kind: 'rule', tags: [], source: 'turn:t2' });
    expect(setRightOnce({ home, store: h.store, bus: h.bus })).toBe(null);
    const rules = h.store.byKind('rule');
    expect(rules.ok && rules.value.length).toBe(2);
  });
});
