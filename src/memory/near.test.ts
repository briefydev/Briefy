// Which kept fact a new one is: the same text, whatever its case. Any other text is another fact and both are kept,
// unless the new one names the row it corrects — and then every door says "replaced", with what it was.
import { describe, expect, it } from 'vitest';
import { outbound } from '../clients/outbound.js';
import type { Stamped } from '../core/events.js';
import { localDate } from '../core/time.js';
import { lastUndo } from '../core/undo.js';
import { bootHarness, offlineFront, type TestHarness } from '../harness/fixture.js';
import { handlersFor } from '../harness/handlers.js';
import { formOf } from '../ui/forms.js';
import type { MemoryKind } from './kinds.js';
import { forOwner } from './curator.js';
import { keep } from './keep.js';

const texts = (h: TestHarness, kind: MemoryKind): readonly string[] => {
  const rows = h.store.byKind(kind);
  return rows.ok ? rows.value.map((m) => m.text) : [];
};

/** What the room (the TUI's memo line) and the phone said, in order. */
const room = (h: TestHarness): readonly string[] => h.seen.flatMap((e) => {
  const form = formOf(e);
  return form?.kind === 'memo' ? [form.text] : [];
});
const phone = (h: TestHarness): readonly string[] => h.seen.flatMap((e) => outbound(e)?.text ?? []);


describe('two facts that differ by a word', () => {
  const PAIRS: readonly (readonly [MemoryKind, string, string])[] = [
    ['project', 'the api service runs on node and talks to postgres over a unix socket', 'the web service runs on node and talks to postgres over a unix socket'],
    ['project', 'the backend tests run with vitest in watch mode on every save of a file', 'the frontend tests run with vitest in watch mode on every save of a file'],
    ['rule', 'never edit the generated api client by hand, always regenerate it from the spec', 'never edit the generated web client by hand, always regenerate it from the spec'],
    ['project', 'the deploy script uploads the release bundle to the staging bucket every night', 'the deploy script uploads the release bundle to the production bucket every night'],
    ['project', 'the integration tests run in ci against the docker compose stack every night', 'the integration tests run on ci against the docker compose stack every night'],
    ['feedback', 'Prefer tabs over spaces', 'Prefer spaces over tabs'],
  ];

  it.each(PAIRS)('keeps both %s facts, and says kept for each', (kind, first, second) => {
    const h = bootHarness();
    expect(keep(h.curator, { text: first, kind, source: 'you' })).toMatch(/^kept m1\b/u);
    expect(keep(h.curator, { text: second, kind, source: 'you' })).toMatch(/^kept m2\b/u);
    expect(texts(h, kind)).toEqual([first, second]);
  });
});

describe('a correction replaces, and every door says what it replaced (row 52)', () => {
  const OLD = 'the deploy script uploads the release bundle to the staging bucket every night';
  const NEW = 'the deploy script no longer uploads the release bundle to the staging bucket every night';

  it('says replaced, with what it was, at the remember door, in the room and on the phone', () => {
    const h = bootHarness();
    expect(keep(h.curator, { text: OLD, kind: 'project', source: 'you' })).toBe('kept m1');
    const born = h.store.memoryById(1);
    const day = localDate(born.ok && born.value !== null ? born.value.at : 0);
    // The correction is a new memory with a new id: #1 is forgotten, and never handed to what replaced it (S48).
    const replaced = `replaced m1 “${OLD}” from ${day} with m2`;
    expect(keep(h.curator, { text: NEW, kind: 'project', source: 'you', replaces: 1 })).toBe(replaced);
    expect(texts(h, 'project')).toEqual([NEW]);
    // Each id the line names is the memory it says: #1 the one gone, #2 the one kept.
    expect(h.store.memoryById(1)).toEqual({ ok: true, value: null });
    const kept = h.store.memoryById(2);
    expect(kept.ok && kept.value?.text).toBe(NEW);
    expect(room(h)).toEqual([`kept m1: ${OLD}`, `${replaced}: ${NEW}`]);
    expect(phone(h)).toEqual([`kept m1: ${OLD}`, `${replaced}: ${NEW}`]);
  });

  it('says replaced for a rule corrected the same way, and that every worker is told the new one', () => {
    const h = bootHarness();
    keep(h.curator, { text: 'never run git push', kind: 'rule', source: 'you' });
    const ack = keep(h.curator, { text: 'never run git push --force', kind: 'rule', source: 'you', replaces: 1 });
    expect(ack).toMatch(/^replaced m1 “never run git push” from \d{4}-\d{2}-\d{2} with m2 everywhere: never run git push --force — every worker and the chat are told it$/u);
    expect(phone(h).at(-1)).toMatch(/^replaced m1 “never run git push” from \d{4}-\d{2}-\d{2} with m2: never run git push --force/u);
  });

  it('puts a forgotten fact back beside one written since that resembles it, and takes no place', async () => {
    const b = { value: await offlineFront() };
    const { curator, store } = b.value;
    const first = curator.propose({ text: OLD, kind: 'project', source: 'you' });
    curator.forget(first.ok ? first.value.id : 0);
    curator.propose({ text: NEW, kind: 'project', source: 'you' });
    const restored = await handlersFor(b.value).handlers.get('memory.restore')?.({ text: OLD, kind: 'project' });
    expect(restored).toEqual({ ok: true, value: `remembered again: ${OLD}` });
    const rows = store.byKind('project');
    expect(rows.ok ? rows.value.map((m) => m.text).filter((t) => t === OLD || t === NEW).sort() : []).toEqual([OLD, NEW].sort());
    await b.value.stop();
  });

  // R20 review of row 53: the forget said nothing of where the fact was kept, so ^Z put a line /import kept for this repo
  // back as every repo's — into every brief, and for a rule into every repo's judge and jail.
  it('puts a fact kept for this repo alone back for this repo alone', async () => {
    const b = { value: await offlineFront() };
    const { curator, bus, store } = b.value;
    const said: Stamped[] = [];
    bus.subscribe((e) => said.push(e));
    const kept = curator.propose({ text: 'review the schema before every migration', kind: 'feedback', source: 'import:AGENTS.md', here: true });
    curator.forget(kept.ok ? kept.value.id : 0);
    const undo = lastUndo(said);
    if (undo.kind !== 'call') throw new Error('no undo');
    await handlersFor(b.value).handlers.get(undo.method)?.(undo.params);
    const back = store.byKind('feedback');
    expect(back.ok ? back.value.map((m) => [m.text, m.repo === null]) : []).toEqual([['review the schema before every migration', false]]);
    await b.value.stop();
  });

  it.each([
    ['theirs again, where they undo it', true, 'here', true],
    ['nobody’s own, where another program undoes it', true, 'program', undefined],
    ['still not theirs, where it never was', false, 'here', undefined],
  ] as const)('puts a forgotten fact back as %s', async (_what, was, who, owner) => {
    const b = await offlineFront(), { curator, store } = b;
    const kept = (was ? forOwner(curator, store) : curator).propose({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t1', theirs: true });
    curator.forget(kept.ok ? kept.value.id : 0);
    expect(await handlersFor(b).handlers.get('undo')?.({}, undefined, () => Promise.resolve(who))).toEqual({ ok: true, value: 'undone: remember "deploy on fridays" again' });
    const back = store.byKind('rule');
    expect(back.ok ? back.value.map((m) => [m.text, m.owner]) : []).toEqual([['deploy on fridays', owner]]);
    await b.stop();
  });
});
