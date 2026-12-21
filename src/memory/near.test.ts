// Which kept fact a new one is (row 52). Two facts that differ by a word few of the store's facts hold, swapped for
// another, are two facts: both are kept, never one deleted for the other. And every door says "replaced" over a row
// that went, with what it was — "kept" only where nothing did.
import { describe, expect, it } from 'vitest';
import { outbound } from '../clients/outbound.js';
import type { Stamped } from '../core/events.js';
import { localDate } from '../core/time.js';
import { lastUndo } from '../core/undo.js';
import { bootHarness, offlineFront, type TestHarness } from '../harness/fixture.js';
import { handlersFor } from '../harness/handlers.js';
import { formOf } from '../ui/forms.js';
import type { MemoryKind } from './kinds.js';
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

/** The developer's rule against merging to main, kept; and the line that says the opposite of it. */
const neverMerge = (): TestHarness => {
  const h = bootHarness();
  keep(h.curator, { text: 'never merge to main', kind: 'rule', source: 'you' });
  return h;
};
const ASK_TO_MERGE = "don't merge to main without my permission";

describe('two facts that differ by a word that names something', () => {
  // The three proven on 2026-10-03, and a value swapped for another — kept apart the way a port number already is
  // (curator.test.ts). Each second line deleted the first, and its ack said "kept #N" with the first row's own id:
  // the store gives the new row the id of the one just gone.
  const PAIRS: readonly (readonly [MemoryKind, string, string])[] = [
    ['project', 'the api service runs on node and talks to postgres over a unix socket', 'the web service runs on node and talks to postgres over a unix socket'],
    ['project', 'the backend tests run with vitest in watch mode on every save of a file', 'the frontend tests run with vitest in watch mode on every save of a file'],
    ['rule', 'never edit the generated api client by hand, always regenerate it from the spec', 'never edit the generated web client by hand, always regenerate it from the spec'],
    ['project', 'the deploy script uploads the release bundle to the staging bucket every night', 'the deploy script uploads the release bundle to the production bucket every night'],
  ];

  it.each(PAIRS)('keeps both %s facts, and says kept for each', (kind, first, second) => {
    const h = bootHarness();
    expect(keep(h.curator, { text: first, kind, source: 'you' })).toMatch(/^kept m1\b/u);
    expect(keep(h.curator, { text: second, kind, source: 'you' })).toMatch(/^kept m2\b/u);
    expect(texts(h, kind)).toEqual([first, second]);
  });

  // A word most of the facts say is not a name, so a swap of two such words is the same fact said another way —
  // but only once the store holds enough facts for "most" to mean something: in one fact every word is in all of them.
  it('treats a swap of words most facts hold as the same fact, once there are enough facts to say so', () => {
    const IN = 'the integration tests run in ci against the docker compose stack every night';
    const ON = 'the integration tests run on ci against the docker compose stack every night';
    const fresh = bootHarness();
    keep(fresh.curator, { text: IN, kind: 'project', source: 'you' });
    keep(fresh.curator, { text: ON, kind: 'project', source: 'you' });
    expect(texts(fresh, 'project')).toEqual([IN, ON]);

    const h = bootHarness();
    const seeds = ['logs go in the vault on fridays', 'the cache sits in redis on the edge', 'secrets live in doppler on staging', 'builds run in docker on arm runners', 'docs are written in markdown on the wiki', 'payments settle in stripe on the hour', 'flags are kept in launchdarkly on prod', 'fonts are served in woff2 on the cdn', 'errors land in sentry on every throw', 'images are stored in s3 on upload'];
    for (const text of seeds) keep(h.curator, { text, kind: 'project', source: 'you' });
    keep(h.curator, { text: IN, kind: 'project', source: 'you' });
    expect(keep(h.curator, { text: ON, kind: 'project', source: 'you' })).toMatch(/^replaced m11 “the integration tests run in ci/u);
    expect(texts(h, 'project')).toEqual([...seeds, ON]);
    // …and in that same store a word only one fact holds is still a name.
    const api = 'the api service runs on node and talks to postgres over a unix socket in prod';
    keep(h.curator, { text: api, kind: 'project', source: 'you' });
    keep(h.curator, { text: api.replace('api', 'web'), kind: 'project', source: 'you' });
    expect(texts(h, 'project').slice(-2)).toEqual([api, api.replace('api', 'web')]);
  });
});

describe('a correction replaces, and every door says what it replaced (row 52)', () => {
  // Words added on one side only are the same fact said again: "no longer", "must", "always", "--force".
  const OLD = 'the deploy script uploads the release bundle to the staging bucket every night';
  const NEW = 'the deploy script no longer uploads the release bundle to the staging bucket every night';

  it('says replaced, with what it was, at the remember door, in the room and on the phone', () => {
    const h = bootHarness();
    expect(keep(h.curator, { text: OLD, kind: 'project', source: 'you' })).toBe('kept m1');
    const born = h.store.memoryById(1);
    const day = localDate(born.ok && born.value !== null ? born.value.at : 0);
    // The correction is a new memory with a new id: #1 is forgotten, and never handed to what replaced it (S48).
    const replaced = `replaced m1 “${OLD}” from ${day} with m2`;
    expect(keep(h.curator, { text: NEW, kind: 'project', source: 'you' })).toBe(replaced);
    expect(texts(h, 'project')).toEqual([NEW]);
    // Each id the line names is the memory it says: #1 the one gone, #2 the one kept.
    expect(h.store.memoryById(1)).toEqual({ ok: true, value: null });
    const kept = h.store.memoryById(2);
    expect(kept.ok && kept.value?.text).toBe(NEW);
    expect(room(h)).toEqual([`kept m1: ${OLD}`, `${replaced}: ${NEW}`]);
    expect(phone(h)).toEqual([`kept m1: ${OLD}`, `${replaced}: ${NEW}`]);
  });

  it('says replaced for a rule corrected the same way, and names the enforcer after it', () => {
    const h = bootHarness();
    keep(h.curator, { text: 'never run git push', kind: 'rule', source: 'you' });
    const ack = keep(h.curator, { text: 'never run git push --force', kind: 'rule', source: 'you' });
    expect(ack).toMatch(/^replaced m1 “never run git push” from \d{4}-\d{2}-\d{2} with m2 everywhere: never run git push --force — the judge refuses it/u);
    expect(phone(h).at(-1)).toMatch(/^replaced m1 “never run git push” from \d{4}-\d{2}-\d{2} with m2: never run git push --force — the judge refuses it/u);
  });

  it('says replaced for a rule its contradiction took the place of, at every door', () => {
    const h = neverMerge();
    const ack = keep(h.curator, { text: ASK_TO_MERGE, kind: 'rule', source: 'you' });
    expect(ack).toMatch(/^replaced m1 “never merge to main” from \d{4}-\d{2}-\d{2} with m2 everywhere: don't merge to main without my permission — the judge raises a card every time/u);
    expect(room(h).at(-1)).toMatch(/^replaced m1 “never merge to main” from \d{4}-\d{2}-\d{2} with m2: don't merge to main without my permission$/u);
    expect(texts(h, 'rule')).toEqual([ASK_TO_MERGE]);
  });

  // A contradiction took the place of a rule whatever its source, while a near-duplicate never replaces a row its source
  // does not outrank (A1): a worker's "ask me before merge to main" deleted the developer's "never merge to main" (R20
  // review of row 52, proven). The developer's rule stands, and the worker's is turned away, said as what is held.
  it('never lets a less trusted rule take the place of the one it contradicts', () => {
    const h = neverMerge();
    const said = h.curator.propose({ text: ASK_TO_MERGE, kind: 'rule', source: 'task:9', provenance: 'worker', confidence: 0.9 });
    expect(said.ok && said.value).toMatchObject({ kept: false, replaced: [] });
    expect(texts(h, 'rule')).toEqual(['never merge to main']);
  });

  // `/why` answers a rule's history from its lineage, and the lineage was read after the replaced row — and with it
  // its ratchet (A5) — was gone: a rule corrected twice remembered only the last correction (2026-10-03).
  it('keeps every correction a rule went through, not only the last', () => {
    const h = bootHarness();
    const lines = ['never run git push from the laptop to the shared origin remote', 'never run git push --force from the laptop to the shared origin remote', 'never run git push --force from the laptop to the shared origin remote branch'];
    for (const text of lines) keep(h.curator, { text, kind: 'rule', source: 'you' });
    const rows = h.store.byKind('rule');
    const last = rows.ok ? rows.value.at(-1) : undefined;
    const ratchet = h.store.ratchetOf(last?.id ?? 0);
    expect(rows.ok && rows.value.length).toBe(1);
    expect(ratchet.ok ? ratchet.value?.corrections.map((c) => c.from) : []).toEqual(lines.slice(0, 2));
  });

  // `^Z` after `/forget` proposes the text again, and a fact written since that it corrects went with nothing said:
  // the reply was "remembered again: …" (proven on the old code, 2026-10-03).
  it('says replaced when putting a forgotten fact back takes another fact’s place', async () => {
    const b = { value: await offlineFront() };
    const { curator } = b.value;
    const first = curator.propose({ text: 'the integration tests run against the docker compose stack', kind: 'project', source: 'you' });
    curator.forget(first.ok ? first.value.id : 0);
    curator.propose({ text: 'the integration tests must run against the docker compose stack', kind: 'project', source: 'you' });
    const restored = await handlersFor(b.value).handlers.get('memory.restore')?.({ text: 'the integration tests run against the docker compose stack', kind: 'project' });
    expect(restored?.ok ? String(restored.value) : '').toMatch(/^replaced m\d+ “the integration tests must run against the docker compose stack” from \d{4}-\d{2}-\d{2} with m\d+$/u);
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
});
