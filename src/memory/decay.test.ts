import { describe, expect, it } from 'vitest';
import { MEMORY } from '../core/budgets.js';
import { bootHarness as boot } from '../harness/fixture.js';
import { compileMemory } from './compile.js';

describe('curator v2: provenance, decay, decisions', () => {
  it('a report\'s decisions become worker facts that expire unless reconfirmed, and its lessons are kept no more', () => {
    const { store, curator } = boot();
    const kept = curator.ingest('7', { kind: 'report', summary: 's', changes: [], decisions: ['use zod for the wire schema because vendors reject bare unions on 3 of 3 runs'], open_questions: [], lessons: ['when: the tests run; cause: the runner needs the nvm node; fix: put it on PATH; check: node --version prints it'], confidence: 0.8, done_when: [], findings: [] });
    // The count is what the result card shows: facts and decisions separately (A7).
    expect(kept).toEqual({ facts: 0, decisions: 1 });
    const decisions = store.byKind('decision');
    expect(decisions.ok && decisions.value[0]?.text).toBe('use zod for the wire schema');
    expect(decisions.ok && decisions.value[0]?.why).toBe('vendors reject bare unions on 3 of 3 runs');
    expect(decisions.ok && decisions.value[0]?.provenance).toBe('worker');
    expect(decisions.ok && decisions.value[0]?.expiresAt).not.toBeNull();
    expect(store.byKind('project')).toMatchObject({ value: [] });
    expect(curator.sweep(Date.now() + MEMORY.workerTtlMs + 1)).toBe(1);
    const after = store.byKind('project');
    expect(after.ok && after.value.length).toBe(0);
  });
  it('what a person said never expires; reconfirming a worker fact extends it', () => {
    const { store, curator } = boot();
    curator.propose({ text: 'Every file stays under 300 lines', kind: 'rule' });
    const first = curator.propose({ text: 'CI runs on node 24', kind: 'project', provenance: 'worker' });
    const again = curator.propose({ text: 'CI runs on node 24', kind: 'project', provenance: 'worker' });
    expect(first.ok && first.value.kept).toBe(true);
    expect(again.ok && again.value.kept).toBe(false);
    const rows = store.byKind('project');
    expect(rows.ok && rows.value[0]?.confirmed).toBe(1);
    expect(curator.sweep(Date.now() + MEMORY.workerTtlMs + 1)).toBe(1);
    const rules = store.byKind('rule');
    expect(rules.ok && rules.value.length).toBe(1);
  });
  it('decisions travel on the project card with their why', () => {
    const { store, curator } = boot();
    curator.propose({ text: 'keep sqlite as the store', why: 'a vector db is unmeasured', kind: 'decision' });
    expect(compileMemory(store, '').card).toContain('decided: keep sqlite as the store — why: a vector db is unmeasured');
  });
});
