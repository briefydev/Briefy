// A decision carries its numbers (T27 row 1): the choice and its reason, or it is a project fact.
import { describe, expect, it } from 'vitest';
import { bootHarness } from '../harness/fixture.js';
import { landedTask } from './fixture.js';
import { toolCtx } from '../tools/fixture.js';
import { remember } from '../tools/remember.js';
import { emptyReport } from '../workers/report.js';
import { DECISION_SHAPE, splitWhy } from './kinds.js';
import { ledgerLines, ledgerText, listMemories } from './view.js';
import { compileMemory } from './compile.js';

const REASONED = 'ROW_GAP = 1 over ROW_GAP = 0 because pitch 2 fails 22 of 27 herdr captures on E44, 27 captures (E44, 2026-09-17)';
const BARE = 'ROW_GAP = 1 over ROW_GAP = 0', WHY = 'pitch 2 fails 22 of 27 herdr captures on E44, 27 captures (E44, 2026-09-17)';

describe('a worker’s report', () => {
  it('says a choice and its because in one line, which are split', () => {
    expect(splitWhy(REASONED)).toEqual({ text: BARE, why: WHY });
  });
});

describe('a decision without its because', () => {
  it('is kept as a project fact, and the ack says the shape a decision takes', () => {
    const h = bootHarness();
    const r = h.curator.propose({ text: BARE, kind: 'decision', source: 'test' });
    expect(r.ok && r.value.kept).toBe(true);
    expect(r.ok && r.value.ack).toBe(`kept m1 as a project fact, not a decision — a decision says why: ${DECISION_SHAPE}`);
    expect(listMemories(h.store, { kind: 'decision' })).toEqual([]);
    expect(listMemories(h.store, { kind: 'project' }).map((m) => m.text)).toEqual([BARE]);
    // Said again, it is the same project fact — already known, not a second row and not a second lecture.
    const again = h.curator.propose({ text: BARE, kind: 'decision', source: 'test' });
    expect(again.ok && { kept: again.value.kept, id: again.value.id }).toEqual({ kept: false, id: 1 });
  });

  // The reason was looked for after the word "because": a decision reasoned in other words, or in another language, was
  // filed as a plain fact though the tool has a field for the reason.
  it('through the remember tool is asked for its reason, in the field for it, and nothing is kept without', async () => {
    const ctx = toolCtx();
    for (const text of [BARE, REASONED]) {
      const refused = await remember.invoke({ text, kind: 'decision' }, ctx);
      expect(refused.ok ? '' : refused.error).toContain('put the decision’s reason in `why`');
    }
    expect(listMemories(ctx.store, {})).toEqual([]);
    const text = 'zod statt ajv, da die Anbieter nackte Unions ablehnen';
    expect((await remember.invoke({ text, kind: 'decision', why: 'E2, 3 Läufe' }, ctx)).ok).toBe(true);
    expect(listMemories(ctx.store, { kind: 'decision' }).map((m) => [m.text, m.why])).toEqual([[text, 'E2, 3 Läufe']]);
  });

  it('stays on a worker’s own report', async () => {
    const ctx = toolCtx();
    expect((await remember.invoke({ text: BARE, kind: 'decision', why: WHY }, ctx)).ok).toBe(true);
    const kept = ctx.curator.ingest('7', emptyReport({ decisions: ['use sqlite for the store', 'zod over ajv because the vendors reject bare unions on E2, 3 runs (E2, 2026-09-01)'], confidence: 0.8 }));
    // A worker's choice with no numbers stays on its own report (T68 row 1): neither a decision nor a project fact.
    expect(kept).toEqual({ facts: 0, decisions: 1 });
    expect(listMemories(ctx.store, { kind: 'decision' }).map((m) => [m.text, m.why])).toEqual([[BARE, WHY], ['zod over ajv', 'the vendors reject bare unions on E2, 3 runs (E2, 2026-09-01)']]);
    expect(listMemories(ctx.store, { kind: 'project' })).toEqual([]);
  });
});

describe('the ledger', () => {
  it('keeps a worker decision within its stored task goal while typed decisions remain broad', () => {
    const h = bootHarness('/r');
    h.store.ensureTask('7', 'Fix worker command lookup', 'implement');
    h.store.updateTask('7', { repo: '/r', goalId: 'g255' });
    landedTask(h.store, '7');
    const [choice, why] = ['Use the working git', 'the system git exits 69 on 3 runs'], decision = `${choice} because ${why}`;
    expect(h.curator.ingest('7', emptyReport({ decisions: [decision] }))).toEqual({ facts: 0, decisions: 1 });
    const rows = h.store.byKind('decision', '/r');
    expect(rows).toMatchObject({ ok: true, value: [{ tags: ['goal:g255'], source: 'task:7', provenance: 'worker' }] });
    expect(compileMemory(h.store, '/r', { goalId: 'g255' }).card).not.toContain('Use the working git');
    expect(compileMemory(h.store, '/r', { goalId: 'g269' }).card).not.toContain('Use the working git');
    expect(compileMemory(h.store, '/r').card).not.toContain('Use the working git');
    // A person can still teach the same decision to the whole repo without reconfirming the goal's copy.
    expect(h.curator.propose({ text: choice, why, kind: 'decision', source: 'turn:1' }))
      .toMatchObject({ ok: true, value: { kept: true } });
    expect(compileMemory(h.store, '/r').card).toContain('Use the working git');
    expect(h.store.byKind('decision', '/r')).toMatchObject({
      ok: true, value: [{ confirmed: 0, tags: ['goal:g255'] }, { confirmed: 0, tags: [] }],
    });
  });

  it('lists the repo’s decisions newest first with their numbers and day, and says the shape when empty', () => {
    const h = bootHarness();
    expect(ledgerText(h.store, '')).toBe(`nothing decided with numbers yet · remember one as "${DECISION_SHAPE}"`);
    h.curator.propose({ text: 'zod over ajv', why: 'the vendors reject bare unions on E2, 3 runs (E2, 2026-09-01)', kind: 'decision', source: 'test' });
    h.curator.propose({ text: BARE, why: WHY, kind: 'decision', source: 'test' });
    const rows = listMemories(h.store, { kind: 'decision' });
    const today = new Date().toISOString().slice(0, 'YYYY-MM-DD'.length);
    expect(ledgerLines(rows)).toEqual([`m2 ${BARE} — because pitch 2 fails 22 of 27 herdr captures on E44, 27 captures (E44, 2026-09-17) · ${today}`, `m1 zod over ajv — because the vendors reject bare unions on E2, 3 runs (E2, 2026-09-01) · ${today}`]);
    expect(ledgerText(h.store, '')).toBe(['decided in this repo, newest first:', ...ledgerLines(rows)].join('\n'));
  });
});
