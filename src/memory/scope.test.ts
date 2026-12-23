// **A line taught for one repo is kept for that repo alone** (task row 53). `/import` reads a repo's own instruction
// files and the notes a CLI kept for it, and rules, feedback and who you are were global by kind (`store-memories.ts
// belongsToRepo`), so each such line reached every other repo's briefs. Kept for its repo, it takes no row's place that
// holds everywhere or belongs to another repo, and every ack says where it holds.
import { describe, expect, it } from 'vitest';
import { declaredRule } from '../harness/checks.js';
import { bootHarness, type TestHarness } from '../harness/fixture.js';
import { createCurator, type Curator } from './curator.js';
import { keep } from './keep.js';
import type { MemoryKind } from './kinds.js';
import { listMemories, memoryLines } from './view.js';
import { legacyMemory } from './fixture.js';
import { compileMemory } from './compile.js';
import { remember } from '../tools/remember.js';
import { toolCtx } from '../tools/fixture.js';

const API = '/r/api';
const SITE = '/r/site';

/** A line taught for the curator's repo, the way `/import` proposes one from a repo's own file. */
const taught = (c: Curator, text: string, kind: MemoryKind): ReturnType<Curator['propose']> => c.propose({ text, kind, source: 'import:~/r/api/AGENTS.md', here: true });

const idOf = (r: ReturnType<Curator['propose']>): number => (r.ok ? r.value.id : 0);

/** The repo a row is kept for: null where it holds everywhere. */
const repoOf = (h: TestHarness, id: number): string | null | undefined => {
  const row = h.store.memoryById(id);
  return row.ok ? row.value?.repo : undefined;
};


describe('goal scope survives memory correction', () => {
  it('reconfirms and replaces task instructions only within their original goal', () => {
    const h = bootHarness(API);
    const text = 'the integration tests run against the docker compose stack';
    const say = (tags: readonly string[]): ReturnType<Curator['propose']> =>
      h.curator.propose({ text, kind: 'task', tags: [...tags], source: 'tool:t27' });
    const broad = idOf(say([]));
    const own = idOf(say(['goal:g19']));
    const other = idOf(say(['goal:g77']));
    expect([broad, own, other]).toEqual([1, 2, 3]);
    expect(say(['goal:g19'])).toMatchObject({ ok: true, value: { id: own, kept: false } });
    const corrected = h.curator.propose({ text: 'the integration tests must run against the docker compose stack', kind: 'task', tags: ['goal:g19'], source: 'tool:t27', replaces: own });
    // Another goal's line is not this one's to correct.
    expect(h.curator.propose({ text: 'the tests run nowhere', kind: 'task', tags: ['goal:g19'], source: 'tool:t27', replaces: other })).toEqual({ ok: false, error: `nothing was kept: m${String(other)} and this line do not belong to the same goal` });
    expect(corrected.ok && corrected.value.replaced.map((r) => r.id)).toEqual([own]);
    expect(h.store.memoryById(own)).toEqual({ ok: true, value: null });
    for (const id of [broad, other]) {
      expect(h.store.memoryById(id)).toMatchObject({ ok: true, value: { text, confirmed: 0 } });
    }
    expect(corrected.ok && h.store.memoryById(corrected.value.id)).toMatchObject({ ok: true, value: { tags: ['goal:g19'] } });
  });

  it('keeps goal-scoped facts out of broad cross-repo searches without hiding broad facts', () => {
    const h = bootHarness(API);
    const text = 'the integration tests run against the docker compose stack';
    expect(h.curator.propose({ text, kind: 'project', tags: ['goal:g19'], source: 'tool:t27' }))
      .toMatchObject({ ok: true, value: { kept: true } });
    expect(h.store.recall(text, 5, undefined, { goalId: null, exact: true })).toMatchObject({ value: [] });
    const broad = h.curator.propose({ text, kind: 'project', tags: [], source: 'turn:t2' });
    expect(broad).toMatchObject({ ok: true, value: { kept: true } });
    expect(h.store.recall(text, 5, undefined, { goalId: null, exact: true })).toMatchObject({ value: [{ id: idOf(broad), repo: API }] });
    expect(h.store.recall(text, 5, SITE, { goalId: null, exact: true })).toMatchObject({ value: [] });
  });

  it('surfaces invalid legacy scope rather than treating it as an unscoped duplicate', async () => {
    const h = bootHarness();
    const text = 'keep a verification receipt with the task report';
    const { store, id } = await legacyMemory({ text, kind: 'task', tags: ['goal:'], source: 'legacy' });
    const curator = createCurator(store, h.bus, '');
    expect(() => curator.propose({ text, kind: 'task', source: 'tool:t27' })).toThrow('invalid goal scope: goal:');
    expect(store.memoryById(id)).toMatchObject({ ok: true, value: { confirmed: 0, tags: ['goal:'] } });
    expect(store.byKind('task')).toMatchObject({ ok: true, value: [expect.objectContaining({ id })] });
    store.close();
  });
});

describe('a line taught for one repo (row 53)', () => {
  it('is kept for that repo whatever its kind, and a line taught for none keeps its kind’s scope', () => {
    const h = bootHarness();
    const api = createCurator(h.store, h.bus, API);
    const kept = [taught(api, 'never touch plan.md', 'rule'), taught(api, 'Answers stay short', 'feedback'), taught(api, 'The owner builds terminal UIs', 'user'), taught(api, 'Bugs live in the INGEST tracker', 'reference')];
    expect(kept.map((r) => repoOf(h, idOf(r)))).toEqual([API, API, API, API]);
    expect(repoOf(h, idOf(createCurator(h.store, h.bus).propose({ text: 'Say the result first', kind: 'feedback', source: 'turn:t1' })))).toBeNull();
  });

  it('takes no row’s place that holds everywhere or belongs to another repo, and corrects its own repo’s', () => {
    const h = bootHarness();
    const everywhere = idOf(createCurator(h.store, h.bus).propose({ text: 'run the whole test suite before every merge to main', kind: 'feedback', source: 'turn:t1' }));
    const site = idOf(taught(createCurator(h.store, h.bus, SITE), 'the staging deploy needs the vpn token', 'feedback'));
    const api = createCurator(h.store, h.bus, API);
    // The same two lines said more strictly, taught for api: each is kept beside the row it resembles.
    const stricter = taught(api, 'always run the whole test suite before every merge to main', 'feedback');
    taught(api, 'the staging deploy always needs the vpn token', 'feedback');
    expect(stricter.ok && stricter.value).toMatchObject({ kept: true, replaced: [] });
    expect([repoOf(h, everywhere), repoOf(h, site)]).toEqual([null, SITE]);
    // A correction that names api's own line takes its place — not the global one beside it.
    const own = api.propose({ text: 'always run the whole test suite before every merge to main, twice', kind: 'feedback', source: 'you', replaces: idOf(stricter) });
    expect(own.ok && own.value.replaced.map((r) => r.id)).toEqual([idOf(stricter)]);
    expect(repoOf(h, everywhere)).toBeNull();
  });

  it('says where each rule holds — for its repo, or everywhere — in the ack, the read-back and /memory', () => {
    const h = bootHarness();
    const api = createCurator(h.store, h.bus, API);
    const one = taught(api, 'never touch plan.md', 'rule');
    expect(one.ok && one.value.ack).toMatch(/^kept m1 for api: never touch plan\.md — /u);
    // `/import` names the place of each line it reads: one from a CLI's own notes holds where its kind puts it.
    const yours = api.propose({ text: 'never touch schema.sql', kind: 'rule', source: 'import:~/.codex/AGENTS.md', here: false });
    expect(yours.ok && yours.value.ack).toMatch(/^kept m2 everywhere: never touch schema\.sql — /u);
    // One line is one row, in the words it was said, held where it was said.
    const two = taught(api, "don't touch schema.sql and ask before pushing anything shared", 'rule');
    expect(two.ok && two.value.ack).toMatch(/^kept m3 for api: don't touch schema\.sql and ask before pushing anything shared — /u);
    const lines = memoryLines(listMemories(h.store, { repo: API, kind: 'rule' }), Date.now());
    const here = (id: number): boolean | undefined => lines.find((l) => l.startsWith(`m${String(id)} `))?.endsWith(' · this repo');
    expect([here(1), here(2), here(3)]).toEqual([true, false, true]);
  });
});

describe('a line said in a project', () => {
  // A note the chat kept on its own in one project became how you like things in every other project's briefs, and was
  // filed as the person's own word, whatever the model claimed.
  it.each(['feedback', 'user'] as const)('keeps a %s note the chat files as that note, the chat’s, for the project it was said in', async (kind) => {
    const h = bootHarness();
    const said = 'answers lead with the result';
    const kept = await remember.invoke({ text: said, kind, provenance: 'user', confidence: 0.6 }, toolCtx(API, { store: h.store, bus: h.bus, curator: createCurator(h.store, h.bus, API) }));
    expect(kept).toEqual({ ok: true, value: 'kept m1' });
    // As sure as the model said it was, not shown as certain.
    expect(h.store.memoryById(1)).toMatchObject({ ok: true, value: { kind, repo: API, source: 'turn:t1', provenance: 'chat', confidence: 0.6, expiresAt: null } });
    const told = (repo: string): string => Object.values(compileMemory(h.store, repo)).filter((v) => typeof v === 'string').join('\n');
    expect(told(API)).toContain(said);
    expect(told(SITE)).not.toContain(said);
  });

  // The row tasks are judged by stays the person's own words, never the model's paraphrase of them.
  it('never lets a note the chat files take the place of the person’s own; its own note it corrects', async () => {
    const h = bootHarness(), curator = createCurator(h.store, h.bus, API), ctx = toolCtx(API, { store: h.store, bus: h.bus, curator });
    const yours = curator.propose({ text: 'tests must cover coupon stacking order', kind: 'feedback', source: 'loop:review:7', provenance: 'user' });
    const refused = await remember.invoke({ text: 'tests must cover the coupon stacking order', kind: 'feedback', replaces: `m${String(idOf(yours))}` }, ctx);
    expect(JSON.stringify(refused)).toContain('is the user\'s own word, so it stands until they take it back with /forget');
    expect(h.store.memoryById(idOf(yours))).toMatchObject({ ok: true, value: { text: 'tests must cover coupon stacking order', provenance: 'user' } });
    expect(listMemories(h.store, { repo: API }).map((m) => m.provenance)).toEqual(['user']);
    await remember.invoke({ text: 'answers lead with the result', kind: 'feedback' }, ctx);
    const note = listMemories(h.store, { repo: API }).find((m) => m.provenance === 'chat');
    const said = await remember.invoke({ text: 'answers lead with the result first', kind: 'feedback', replaces: `m${String(note?.id)}` }, ctx);
    expect(JSON.stringify(said)).toContain(`replaced m${String(note?.id)} “answers lead with the result” from`);
    expect(listMemories(h.store, { repo: API }).map((m) => [m.text, m.provenance])).toEqual([['tests must cover coupon stacking order', 'user'], ['answers lead with the result first', 'chat']]);
  });

  it('keeps a rule the chat’s model files for the project it was said in', () => {
    const h = bootHarness();
    const said = keep(createCurator(h.store, h.bus, API), { text: 'buttons that delete or undo things must be red', kind: 'rule', source: 'tool:t5' });
    expect(said).toBe('kept m1 for api: buttons that delete or undo things must be red — every worker and the chat are told it');
    const elsewhere = h.store.byKind('rule', SITE);
    expect(elsewhere.ok && elsewhere.value.length).toBe(0);
  });

  // The same line reached every project through the other doors that keep a person's word: a reviewer's line kept from
  // a pull request, and a lesson said yes to. A row put back where it was keeps its place.
  it.each([
    ['a reviewer’s line kept from a pull request', { source: 'github:pr-12' }, API],
    ['a lesson said yes to', { source: 'loop:review:7' }, API],
    ['a row put back where it was', { source: 'undo', here: false }, null],
  ])('places %s by the new-memory setting, unless it names its place', (_door, door, held) => {
    const h = bootHarness();
    const kept = createCurator(h.store, h.bus, API).propose({ text: 'use tabs in Makefiles', kind: 'feedback', provenance: 'user', confidence: 1, ...door });
    expect(repoOf(h, idOf(kept))).toBe(held);
  });

  it('keeps a rule the repo ships in .briefy.json for that repo alone', () => {
    const h = bootHarness();
    const kept = createCurator(h.store, h.bus, API).propose(declaredRule('never merge into master'));
    expect(kept.ok && kept.value.ack).toBe('kept m1 for api: never merge into master — every worker and the chat are told it');
    expect(repoOf(h, idOf(kept))).toBe(API);
  });
});
