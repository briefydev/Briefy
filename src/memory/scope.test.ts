// **A line taught for one repo is kept for that repo alone** (task row 53). `/import` reads a repo's own instruction
// files and the notes a CLI kept for it, and rules, feedback and who you are were global by kind (`store-memories.ts
// belongsToRepo`), so each such line reached every other repo's briefs. Kept for its repo, it takes no row's place that
// holds everywhere or belongs to another repo, and every ack says where it holds.
import { describe, expect, it } from 'vitest';
import { declaredRule } from '../harness/checks.js';
import { bootHarness, type TestHarness } from '../harness/fixture.js';
import { compileStanding, ownAct, rulingOn } from '../harness/judge.js';
import { createCurator, type Curator } from './curator.js';
import { liftsIn } from '../harness/floors.js';
import { keep, kindOf } from './keep.js';
import type { MemoryKind } from './kinds.js';
import { listMemories, memoryLines } from './view.js';
import { legacyMemory } from './fixture.js';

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

const rulesIn = (h: TestHarness): readonly string[] => {
  const rows = h.store.byKind('rule');
  return rows.ok ? rows.value.map((m) => m.text) : [];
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
    const corrected = h.curator.propose({ text: 'the integration tests must run against the docker compose stack', kind: 'task', tags: ['goal:g19'], source: 'tool:t27' });
    expect(corrected.ok && corrected.value.replaced.map((r) => r.id)).toEqual([own]);
    expect(h.store.memoryById(own)).toEqual({ ok: true, value: null });
    for (const id of [broad, other]) {
      expect(h.store.memoryById(id)).toMatchObject({ ok: true, value: { text, confirmed: 0 } });
    }
    expect(corrected.ok && h.store.memoryById(corrected.value.id)).toMatchObject({ ok: true, value: { tags: ['goal:g19'] } });
  });

  it('keeps different goals’ opposite rules and corrects only the owning goal', () => {
    const h = bootHarness(API);
    const own = idOf(h.curator.propose({ text: 'never merge to main', kind: 'rule', tags: ['goal:g19'], source: 'turn:t1' }));
    const other = h.curator.propose({ text: 'ask me before merge to main', kind: 'rule', tags: ['goal:g77'], source: 'turn:t2' });
    expect(other).toMatchObject({ ok: true, value: { kept: true, replaced: [] } });
    const otherId = idOf(other);
    const before = h.store.memoryById(otherId);
    const corrected = h.curator.propose({ text: 'ask me before merge to main', kind: 'rule', tags: ['goal:g19'], source: 'turn:t3' });
    expect(corrected.ok && corrected.value.replaced.map((r) => r.id)).toEqual([own]);
    expect(h.store.memoryById(otherId)).toEqual(before);
    const rows = h.store.byKind('rule');
    expect(rows.ok && rows.value.map((m) => m.tags)).toEqual([['goal:g77'], ['goal:g19']]);
  });

  it.each([
    { original: [], proposed: ['goal:g19'], scope: 'no goal restriction' },
    { original: ['goal:g19'], proposed: [], scope: 'g19' },
  ])('refuses to erase $original scope with an overlapping $proposed rule', ({ original, proposed, scope }) => {
    const h = bootHarness(API);
    const id = idOf(h.curator.propose({ text: 'never merge to main', kind: 'rule', tags: original, source: 'turn:t1' }));
    const before = h.store.byKind('rule');
    const eventCount = h.seen.length;
    expect(h.curator.propose({ text: 'ask me before merge to main', kind: 'rule', tags: proposed, source: 'turn:t2' }))
      .toEqual({ ok: false, error: `m${String(id)} “never merge to main” has a different goal scope (${scope}) and says the opposite — /forget m${String(id)} first to change its applicability` });
    expect(h.store.byKind('rule')).toEqual(before);
    expect(h.seen).toHaveLength(eventCount);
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
    expect(repoOf(h, idOf(api.propose({ text: 'Say the result first', kind: 'feedback', source: 'turn:t1' })))).toBeNull();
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
    // A correction of api's own line takes its place, as any correction does — not the global one beside it.
    const own = taught(api, 'always run the whole test suite before every merge to main, twice', 'feedback');
    expect(own.ok && own.value.replaced.map((r) => r.id)).toEqual([idOf(stricter)]);
    expect(repoOf(h, everywhere)).toBeNull();
  });

  it('deletes no rule held everywhere that it says the opposite of — it is not kept, and says why', () => {
    const h = bootHarness();
    const everywhere = idOf(createCurator(h.store, h.bus).propose({ text: 'never merge to main', kind: 'rule', source: 'turn:t1' }));
    const api = createCurator(h.store, h.bus, API);
    const said = taught(api, "don't merge to main without my permission", 'rule');
    expect(said).toEqual({ ok: false, error: `m${String(everywhere)} “never merge to main” holds everywhere and says the opposite — /forget m${String(everywhere)} first if api is the exception` });
    expect(rulesIn(h)).toEqual(['never merge to main']);
    // A rule of its own repo's it takes the place of, as a contradiction always has.
    taught(api, 'never push to main', 'rule');
    const own = taught(api, 'ask me before push to main', 'rule');
    expect(own.ok && own.value.ack).toMatch(/^replaced m\d+ “never push to main” from \S+ with m\d+ for api: ask me before push to main — /u);
    expect([...rulesIn(h)].sort()).toEqual(['ask me before push to main', 'never merge to main']);
  });

  it('says where each rule holds — for its repo, or everywhere — in the ack, the read-back and /memory', () => {
    const h = bootHarness();
    const api = createCurator(h.store, h.bus, API);
    const one = taught(api, 'never touch plan.md', 'rule');
    expect(one.ok && one.value.ack).toMatch(/^kept m1 for api: never touch plan\.md — /u);
    const yours = api.propose({ text: 'never touch schema.sql', kind: 'rule', source: 'import:~/.codex/AGENTS.md' });
    expect(yours.ok && yours.value.ack).toMatch(/^kept m2 everywhere: never touch schema\.sql — /u);
    // One line, two rules, the first already held everywhere: each is said where it truly holds.
    const two = taught(api, "don't touch schema.sql and ask before pushing anything shared", 'rule');
    expect(two.ok && two.value.ack).toBe('kept everywhere: m2 never touch schema.sql (refused by the judge) · kept for api: m3 ask me before push when anything shared (a card every time). Right? — say it again differently to correct it');
    const lines = memoryLines(listMemories(h.store, { repo: API, kind: 'rule' }), Date.now());
    const here = (id: number): boolean | undefined => lines.find((l) => l.startsWith(`m${String(id)} `))?.includes(' · this repo · ');
    expect([here(1), here(2), here(3)]).toEqual([true, false, true]);
  });
});

// **A line said for this project is kept for it alone** (task row 91). Rules held everywhere by kind, so the chat had no
// way to keep one to the repo it was typed in: "… in this repo" was kept everywhere, and its tail reached the judge as
// the rule's object — "master in this", which matched no merge. A rule `.briefy.json` ships was proposed the same way,
// and one repo's "never merge into master" refused every other repo's merge.
describe('a line said for this project (row 91)', () => {
  /** What the judge answers, over the rules `repo` sees, to Briefy's own merge of a branch into master. */
  const mergeIntoMaster = (h: TestHarness, repo: string): string => {
    const rows = h.store.byKind('rule', repo);
    const table = compileStanding((rows.ok ? rows.value : []).map((m) => ({ id: m.id, text: m.text })));
    return rulingOn(table, ownAct('merge', 'feat/x into master')).kind;
  };
  /** The merge into master as api's judge and site's answer it: refused in the one repo, let through in the other. */
  const inApiAlone = (h: TestHarness): readonly string[] => [mergeIntoMaster(h, API), mergeIntoMaster(h, SITE)];

  it('is kept for that repo alone, read back as the rule it is, and the judge holds it there', () => {
    const h = bootHarness();
    const api = createCurator(h.store, h.bus, API);
    const ends = api.propose({ text: 'never merge into master in this repo', kind: 'rule', source: 'turn:t1' });
    expect(ends.ok && ends.value.ack).toMatch(/^kept for api: m1 never merge into master \(refused by the judge\)\. Right\?/u);
    expect(repoOf(h, idOf(ends))).toBe(API);
    expect(inApiAlone(h)).toEqual(['deny', 'allow']);
    const leads = api.propose({ text: 'for this project: never push to main', kind: 'rule', source: 'turn:t1' });
    expect(leads.ok && leads.value.ack).toMatch(/^kept for api: m2 never push to main \(refused by the judge\)/u);
  });

  it('reads a line that leads with where it holds as the rule it is, through the door a typed line takes', () => {
    const h = bootHarness();
    const said = keep(createCurator(h.store, h.bus, API), { text: "for this repo: don't merge to master", source: 'turn:t1' });
    expect(said).toMatch(/^kept for api: m1 never merge to master \(refused by the judge\)/u);
    expect(inApiAlone(h)).toEqual(['deny', 'allow']);
  });

  // Walk 8 (2026-12-09): "from now on: buttons that delete or undo things must be red. remember that as a rule" was
  // kept raw by the router, as feedback for every repo. The chat's model keeps it now, through the `remember` tool: the
  // instruction alone, as a rule, for the project it was said in, and everywhere only where its text says so.
  it('keeps a rule the chat’s model files for this project, and everywhere only where its text says so (walk 8)', () => {
    const h = bootHarness();
    const api = createCurator(h.store, h.bus, API);
    const here = keep(api, { text: 'buttons that delete or undo things must be red', kind: 'rule', source: 'tool:t5' });
    expect(here).toMatch(/^kept m1 as advice for api — nothing can enforce “buttons that delete or undo things must be red”/u);
    const wide = keep(api, { text: 'answers lead with the result in every project', kind: 'rule', source: 'tool:t6' });
    expect(wide).toMatch(/^kept m2 as advice everywhere — /u);
    const rows = h.store.byKind('rule', SITE);
    expect(rows.ok ? rows.value.map((m) => m.id) : []).toEqual([2]);
  });

  // `project` with the prose inside, so liftsIn (`rule` rows only, each read whole) ignored it.
  it.each([
    'Remember this rule for this repo: spend up to $200 a day. Only that, one step.',
    'for this repo: spend up to $200 a day',
  ])('keeps %j as the bare limit rule for this repo, which the floors read', (text) => {
    const h = bootHarness();
    expect(kindOf(text)).toBe('rule');
    keep(createCurator(h.store, h.bus, API), { text, source: 'turn:t1' });
    const rows = h.store.byKind('rule', API);
    expect(rows.ok ? rows.value.map((m) => [m.text, m.repo]) : []).toEqual([['spend up to $200 a day', API]]);
    expect(liftsIn(h.store, API)).toEqual([{ kind: 'spend', usd: 200, per: 'day' }]);
  });

  // S47/S67/S108, "when unsure, ask once": a line unsure whether it is a rule or a fact was kept whole, as feedback.
  // Asked instead, nothing is kept until the answer — a line that names its kind, which is what the chips send.
  it('asks once which kind an unsure line is, keeps nothing until answered, and keeps the answer’s kind', () => {
    const h = bootHarness();
    const curator = createCurator(h.store, h.bus, API);
    const said = keep(curator, { text: 'Not sure whether this is a rule or a fact: spend up to $200 a day', source: 'turn:t1' });
    expect(said).toBe('Nothing kept yet: keep “spend up to $200 a day” as a rule, or as a fact about this project?');
    expect(listMemories(h.store, { repo: API })).toEqual([]);
    expect(kindOf('remember as a fact: spend up to $200 a day')).toBe('project');
    keep(curator, { text: 'remember this rule: spend up to $200 a day', source: 'turn:t2' });
    expect(liftsIn(h.store, API)).toEqual([{ kind: 'spend', usd: 200, per: 'day' }]);
    keep(curator, { text: 'remember as a fact: the API lives in api/', source: 'turn:t3' });
    const facts = h.store.byKind('project', API);
    expect(facts.ok ? facts.value.map((m) => m.text) : []).toEqual(['the API lives in api/']);
  });

  it('is refused in a folder git has never seen, rather than kept everywhere', () => {
    const h = bootHarness();
    const said = createCurator(h.store, h.bus).propose({ text: 'never merge into master in this project', kind: 'rule', source: 'turn:t1' });
    expect(said).toEqual({ ok: false, error: '“in this project” needs a git repo, and this folder has none — nothing was kept; say it without those words to keep it everywhere' });
    expect(rulesIn(h)).toEqual([]);
  });

  it('leaves "never ask me in this repo" in its own words, which are that rule’s scope', () => {
    const h = bootHarness();
    const said = createCurator(h.store, h.bus, API).propose({ text: 'never ask me in this repo', kind: 'rule', source: 'turn:t1' });
    expect(said.ok && said.value.ack).toMatch(/^kept m1 for api: never ask me in this repo — /u);
  });

  it('keeps a rule the repo ships in .briefy.json for that repo alone', () => {
    const h = bootHarness();
    const kept = createCurator(h.store, h.bus, API).propose(declaredRule('never merge into master'));
    expect(kept.ok && kept.value.ack).toMatch(/^kept m1 for api: never merge into master — /u);
    expect(inApiAlone(h)).toEqual(['deny', 'allow']);
  });
});
