import { describe, expect, it } from 'vitest';
import { MEMORY } from '../core/budgets.js';
import { bootHarness } from '../harness/fixture.js';
import type { ProposalInput } from './kinds.js';
import { whyOf } from '../harness/why.js';
import { createCurator } from './curator.js';
import { memoryRef } from './rules.js';

describe('curator', () => {
  it('writes new facts, refuses exact repeats, supersedes the row a correction names, keeps other texts apart', () => {
    const h = bootHarness();
    const store = { value: h.store };
    const seen: string[] = [];
    h.bus.subscribe((e) => seen.push(e.type));
    const { curator } = h;
    expect(curator.propose({ text: 'Node version is 24.', kind: 'project', tags: ['env'], source: 'test' })).toMatchObject({ ok: true, value: { id: 1, kept: true, supersedes: null } });
    expect(curator.propose({ text: 'node version is 24', kind: 'project', tags: [], source: 'test' })).toMatchObject({ ok: true, value: { id: 1, kept: false, supersedes: null } });
    expect(curator.propose({ text: 'Prefer tabs over spaces', kind: 'feedback', tags: [], source: 'test' }).ok).toBe(true);
    const corrected = curator.propose({ text: 'Prefer spaces over tabs', kind: 'feedback', tags: [], source: 'test', replaces: 2 });
    expect(corrected.ok && corrected.value).toMatchObject({ kept: true, supersedes: 2 });
    expect(store.value.byKind('feedback').ok && store.value.byKind('feedback')).toEqual({ ok: true, value: [expect.objectContaining({ text: 'Prefer spaces over tabs' })] });
    expect(curator.propose({ text: 'db runs on port 5432', kind: 'project', tags: [], source: 'test' }).ok).toBe(true);
    const other = curator.propose({ text: 'db runs on port 5433', kind: 'project', tags: [], source: 'test' });
    expect(other.ok && other.value.supersedes).toBeNull();
    expect(curator.propose({ text: '   ', kind: 'rule', tags: [], source: 'test' }).ok).toBe(false);
    expect(seen.filter((t) => t === 'memory.written')).toHaveLength(5);
  });

  // One pair, each naming the other as the row it corrects: trust alone decides whether it may (A1).
  const TYPED: ProposalInput = { text: 'the integration tests must run against the docker compose stack', kind: 'project', tags: [], source: 'you', provenance: 'user' };
  const INFERRED: ProposalInput = { text: 'the integration tests run against the docker compose stack', kind: 'project', tags: [], source: 'task:7', provenance: 'worker', confidence: 0.55 };

  it('never lets a lower-trust proposal delete a higher-trust fact (A1)', () => {
    const { curator, store } = bootHarness();
    const typed = curator.propose(TYPED);
    const id = typed.ok ? typed.value.id : 0;
    expect(typed.ok && typed.value.kept).toBe(true);
    expect(curator.propose({ ...INFERRED, replaces: id })).toEqual({ ok: false, error: `nothing was kept: m${String(id)} is the user's own word, so it stands until they take it back with /forget m${String(id)}` });
    expect(store.byKind('project')).toMatchObject({ ok: true, value: [{ id }] });
    const held = store.memoryById(id);
    expect(held.ok && held.value).toMatchObject({ text: TYPED.text, provenance: 'user', expiresAt: null });
  });

  it('still lets an equal or higher-trust correction supersede (A1 does not freeze memory)', () => {
    const { curator, store } = bootHarness();
    const inferred = curator.propose(INFERRED);
    expect(inferred.ok && inferred.value.kept).toBe(true);
    expect(curator.propose({ ...TYPED, replaces: inferred.ok ? inferred.value.id : 0 })).toMatchObject({ ok: true, value: { kept: true, supersedes: inferred.ok ? inferred.value.id : 0 } });
    const rows = store.byKind('project');
    expect(rows.ok && rows.value).toEqual([expect.objectContaining({ text: TYPED.text, provenance: 'user', expiresAt: null })]);
  });

  it('a person correcting themselves is not scored against their own earlier confidence (R20 review)', () => {
    const { curator, store } = bootHarness();
    // `remember` is proposalSchema minus `source`, so the model supplies both provenance and confidence.
    const first = curator.propose({ text: 'the deploy script uploads the release bundle to the staging bucket every night', kind: 'project', tags: [], source: 'you', provenance: 'user' });
    const id = first.ok ? first.value.id : 0;
    const corrected = curator.propose({ text: 'the deploy script no longer uploads the release bundle to the staging bucket every night', kind: 'project', tags: [], source: 'you', provenance: 'user', confidence: 0.8, replaces: id });
    expect(corrected.ok && corrected.value).toMatchObject({ kept: true, supersedes: id });
    const rows = store.byKind('project');
    expect(rows.ok && rows.value).toEqual([expect.objectContaining({ text: 'the deploy script no longer uploads the release bundle to the staging bucket every night' })]);
  });

  it('a contradiction never renews the fact it contradicts (R20 review)', () => {
    const { curator, store } = bootHarness();
    const held = curator.propose({ text: 'the integration tests run against the docker compose stack', kind: 'project', tags: [], source: 'task:1', provenance: 'worker', confidence: 0.9 });
    const id = held.ok ? held.value.id : 0;
    const before = store.memoryById(id);
    const expiry = before.ok ? before.value?.expiresAt : null;
    const weaker = curator.propose({ text: 'the integration tests do not run against the docker compose stack', kind: 'project', tags: [], source: 'task:2', provenance: 'worker', confidence: 0.6 });
    expect(weaker.ok && weaker.value).toMatchObject({ kept: true, supersedes: null });
    const after = store.memoryById(id);
    // Decay is how a wrong worker fact dies. Disagreeing with it must not reset that clock.
    expect(after.ok && after.value?.expiresAt).toBe(expiry);
    expect(after.ok && after.value?.confirmed).toBe(0);
  });

  it('names no row that is not there, or not this repo’s: nothing is kept, and it says so', () => {
    const { store, bus } = bootHarness();
    const other = createCurator(store, bus, '/repos/web').propose({ ...TYPED, here: true });
    const id = other.ok ? other.value.id : 0;
    const api = createCurator(store, bus, '/repos/api');
    for (const replaces of [id, 999]) expect(api.propose({ ...TYPED, text: 'the tests run nowhere', replaces })).toEqual({ ok: false, error: `nothing was kept: there is no m${String(replaces)} here to replace` });
    expect(store.memoryById(id)).toMatchObject({ ok: true, value: { text: TYPED.text } });
    expect(store.byKind('project', '/repos/api')).toEqual({ ok: true, value: [] });
  });

  it('a correction another row says already leaves that row alone, and one line of the two', () => {
    const { curator, store } = bootHarness();
    const old = curator.propose({ text: 'the tests run on node 20', kind: 'project', source: 'turn:t1', provenance: 'chat' }), stands = curator.propose({ ...TYPED });
    const ids = [old, stands].map((r) => (r.ok ? r.value.id : 0));
    expect(curator.propose({ ...TYPED, provenance: 'chat', replaces: ids[0] })).toMatchObject({ ok: true, value: { id: ids[1], supersedes: ids[0] } });
    expect(store.byKind('project')).toMatchObject({ ok: true, value: [{ id: ids[1], provenance: 'user' }] });
  });

  it('a person’s correction never rests on a worker’s row, which would run out', () => {
    const { curator, store } = bootHarness();
    curator.propose(INFERRED);
    const old = curator.propose({ text: 'the tests run on node 20', kind: 'project', source: 'you', provenance: 'user' });
    curator.propose({ ...INFERRED, source: 'you', provenance: 'user', replaces: old.ok ? old.value.id : 0 });
    const rows = store.byKind('project');
    expect(rows.ok && rows.value.filter((m) => m.expiresAt === null).map((m) => m.text)).toEqual([INFERRED.text]);
  });

  it('corrects the capitals of a line it names', () => {
    const { curator, store } = bootHarness();
    const old = curator.propose({ text: 'the cache is redis', kind: 'project', source: 'you' });
    curator.propose({ text: 'the cache is Redis', kind: 'project', source: 'you', replaces: old.ok ? old.value.id : 0 });
    expect(store.byKind('project')).toMatchObject({ ok: true, value: [{ text: 'the cache is Redis' }] });
  });

  const SCHEMA = 'never edit the generated file /srv/app/api/schema.ts by hand, regenerate it instead';
  const CLIENT = 'never edit the generated file /srv/app/api/client.ts by hand, regenerate it instead';

  it('keeps two rules that name different files (bugs.md open 6)', () => {
    const h = bootHarness();
    const written: (number | null)[] = [];
    h.bus.subscribe((e) => { if (e.type === 'memory.written') written.push(e.supersedes); });
    expect(h.curator.propose({ text: SCHEMA, kind: 'rule', tags: [], source: 'you' }).ok).toBe(true);
    const second = h.curator.propose({ text: CLIENT, kind: 'rule', tags: [], source: 'you' });
    expect(second.ok && second.value).toMatchObject({ kept: true, supersedes: null });
    const rules = h.store.byKind('rule');
    const texts = rules.ok ? rules.value.map((m) => m.text) : [];
    expect(texts).toEqual([SCHEMA, CLIENT]);
    // Both lines said "kept" and nothing was thrown away behind either one (R29).
    expect(written).toEqual([null, null]);
  });

  it('lets a rule that names the one it corrects take its place', () => {
    const h = bootHarness();
    const first = h.curator.propose({ text: SCHEMA, kind: 'rule', tags: [], source: 'you' });
    const stricter = SCHEMA.replace('regenerate it', 'always regenerate it');
    const fixed = h.curator.propose({ text: stricter, kind: 'rule', tags: [], source: 'you', replaces: first.ok ? first.value.id : 0 });
    expect(fixed.ok && fixed.value).toMatchObject({ kept: true, supersedes: first.ok ? first.value.id : 0 });
    const rules = h.store.byKind('rule');
    expect(rules.ok && rules.value.map((m) => m.text)).toEqual([stricter]);
  });

  it('refuses a memory with no letters or digits — nothing could ever find it again (bugs.md, 2026-09-05)', () => {
    const h = bootHarness();
    const said: string[] = [];
    h.bus.subscribe((e) => said.push(e.type));
    // Three of these used to become three rows: FTS5 indexes letters and digits, so `recall` could never return
    // one — nothing de-duplicated them and `/why` could not reach them.
    expect(h.curator.propose({ text: '!!!', kind: 'project', tags: [], source: 'you' })).toEqual({ ok: false, error: 'no letters or digits in that — nothing could ever find it again, so say the fact in words' });
    expect(h.curator.propose({ text: '— …', kind: 'project', tags: [], source: 'you' }).ok).toBe(false);
    expect(h.store.byKind('project')).toEqual({ ok: true, value: [] });
    expect(said).toEqual([]);
  });

  it.each([
    { tags: ['goal:'], error: 'invalid goal scope: goal:' },
    { tags: ['goal:g19', 'goal:g77'], error: 'conflicting goal scopes: goal:g19, goal:g77' },
  ])('refuses $tags before writing or correcting a remembered instruction', ({ tags, error }) => {
    const h = bootHarness();
    expect(h.curator.propose({ text: 'never merge to main', kind: 'rule', source: 'turn:t1' }))
      .toMatchObject({ ok: true, value: { kept: true } });
    const before = h.store.byKind('rule');
    const events: string[] = [];
    h.bus.subscribe((e) => events.push(e.type));
    expect(h.curator.propose({ text: 'ask me before merge to main', kind: 'rule', tags, source: 'turn:t2' }))
      .toEqual({ ok: false, error });
    expect(h.curator.propose({ text: 'carry the sidebar instruction into every future task', kind: 'task', tags, source: 'tool:t27' }))
      .toEqual({ ok: false, error });
    expect(h.store.byKind('rule')).toEqual(before);
    expect(h.store.byKind('task')).toEqual({ ok: true, value: [] });
    expect(events).toEqual([]);
  });

  // Row 41: `memory.restore` and `/why` refused past `MEMORY.textMax` since 2026-09-05 and the curator kept whatever
  // came, so a 200 KB line typed as a memory was a row `^Z` after `/forget` could never put back.
  it('refuses a fact past MEMORY.textMax, and says why', () => {
    const h = bootHarness();
    const long = h.curator.propose({ text: 'a '.repeat(MEMORY.textMax), kind: 'project', tags: [], source: 'you' });
    expect(long.ok ? 'kept' : long.error).toContain('one fact, not a file');
    expect(h.store.byKind('project')).toEqual({ ok: true, value: [] });
    expect(h.curator.propose({ text: 'b'.repeat(MEMORY.textMax), kind: 'project', tags: [], source: 'you' }).ok).toBe(true);
  });

  it('refuses a rule longer than a sentence every worker is told, and keeps the same words as feedback', () => {
    const h = bootHarness();
    const pasted = 'never skip a test '.repeat(MEMORY.ruleChars / 10);
    const said = h.curator.propose({ text: pasted, kind: 'rule', tags: [], source: 'you' });
    expect(said.ok ? 'kept' : said.error).toContain('a rule goes to every worker');
    expect(h.curator.propose({ text: pasted, kind: 'feedback', tags: [], source: 'you' }).ok).toBe(true);
    // One forgotten comes back with ^Z, and the team's own file is held to what it says.
    expect(['undo', '.briefy.json'].map((source) => h.curator.propose({ text: `${pasted} ${source}`, kind: 'rule', tags: [], source }).ok)).toEqual([true, true]);
  });

  it('two facts with no word between them are not one fact (bugs.md, 2026-09-05)', () => {
    const h = bootHarness();
    // Every token of either is one letter long, so both word sets are empty and `0/0` used to score a perfect 1.
    expect(h.curator.propose({ text: 'C++', kind: 'project', tags: [], source: 'you' }).ok).toBe(true);
    const other = h.curator.propose({ text: 'C#', kind: 'project', tags: [], source: 'you' });
    expect(other.ok && other.value.supersedes).toBeNull();
    const rows = h.store.byKind('project');
    expect(rows.ok && rows.value.map((m) => m.text)).toEqual(['C++', 'C#']);
    // An exact repeat is still one fact: the text says so where the words cannot.
    expect(h.curator.propose({ text: 'c++', kind: 'project', tags: [], source: 'you' })).toMatchObject({ ok: true, value: { kept: false } });
  });

  it('a workflow is about its goal (T9): another goal\'s is never a near-duplicate, the same goal\'s is replaced, and one nobody learned is refused', () => {
    const h = bootHarness();
    const shape = (goal: string, sites: string): string => `workflow “${goal}” — browser, learned on ${sites}: [{"step":"type","role":"textbox","find":"Email | Username","text":"as the goal says"},{"step":"click","role":"button","find":"Sign in | Log in"},{"step":"wait","signal":"route"}]`;
    // Two goals whose shapes share every word but one: two facts, both kept.
    expect(h.curator.propose({ text: shape('log in', '2 sites (a, b)'), kind: 'workflow', tags: [], source: 'workflows', provenance: 'curator' })).toMatchObject({ ok: true, value: { id: 1, kept: true, supersedes: null } });
    expect(h.curator.propose({ text: shape('sign up', '2 sites (a, b)'), kind: 'workflow', tags: [], source: 'workflows', provenance: 'curator' })).toMatchObject({ ok: true, value: { id: 2, kept: true, supersedes: null } });
    // The same goal, more sites: the row is replaced whatever the steps say; the same text again is a reconfirmation.
    expect(h.curator.propose({ text: shape('Log in.', '3 sites (a, b, c)'), kind: 'workflow', tags: [], source: 'workflows', provenance: 'curator' })).toMatchObject({ ok: true, value: { kept: true, supersedes: 1 } });
    expect(h.curator.propose({ text: shape('Log in.', '3 sites (a, b, c)'), kind: 'workflow', tags: [], source: 'workflows', provenance: 'curator' })).toMatchObject({ ok: true, value: { kept: false } });
    const rows = h.store.byKind('workflow');
    expect(rows.ok && rows.value.map((m) => m.text.slice(0, 20))).toEqual(['workflow “sign up” —', 'workflow “Log in.” —']);
    // A less trusted source's shape of the same goal leaves it exactly where it is.
    expect(h.curator.propose({ text: shape('Log in.', '9 sites'), kind: 'workflow', tags: [], source: 'task:7', provenance: 'worker' })).toMatchObject({ ok: true, value: { id: 3, kept: false, supersedes: null } });
    expect(h.store.memoryById(3)).toMatchObject({ ok: true, value: { text: shape('Log in.', '3 sites (a, b, c)'), confirmed: 1 } });
    // A line filed as a workflow that is not one: refused, so nothing typed is ever offered as a plan.
    expect(h.curator.propose({ text: 'click Sign in then wait', kind: 'workflow', tags: [], source: 'you' })).toEqual({ ok: false, error: 'a workflow is learned, not typed: it is what a goal done on two sites shares' });
  });

  it('will not read or delete another repo\'s private fact by id (R27, 2026-09-04)', () => {
    const h = bootHarness();
    const { store, bus } = h;
    const mine = createCurator(store, bus, '/repos/a');
    const theirs = createCurator(store, bus, '/repos/b');
    const kept = theirs.propose({ text: 'the deploy key lives in ~/.ssh/payments_ed25519', kind: 'project', tags: [], source: 'user' });
    const id = kept.ok ? kept.value.id : 0;
    // An id is small and the store reuses them, so one typed in the wrong repo used to reach straight in. A kept line's
    // id is typed `m1` (`rules.ts memoryIdOf`, walk 7): a bare `1` is a task's, and names no memory row in either repo.
    expect(whyOf(store, memoryRef(id), '/repos/a')).toBeNull();
    expect(whyOf(store, memoryRef(id), '/repos/b')).not.toBeNull();
    const crossed = mine.forget(id, { by: 'user' });
    expect(crossed.ok).toBe(false);
    expect(crossed.ok ? '' : crossed.error).toContain('/repos/b');
    // The repo that owns it still may, and a caller with no attachment keeps the reach it always had.
    expect(theirs.forget(id, { by: 'user' }).ok).toBe(true);
  });

  // A rule that names workers is text for agents: the worker limits are settings (`/settings`), never read from it.
  it('keeps a rule that names a worker limit as said, and tells it like any other', () => {
    const h = bootHarness();
    const kept = h.curator.propose({ text: 'run at most 3 workers, and never merge to main', kind: 'rule', tags: [], source: 'turn:t1', provenance: 'user' });
    expect(kept.ok && kept.value.ack).toMatch(/: run at most 3 workers, and never merge to main — every worker and the chat are told it$/u);
  });
});
