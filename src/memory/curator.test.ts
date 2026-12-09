import { describe, expect, it } from 'vitest';
import { MEMORY } from '../core/budgets.js';
import { bootHarness } from '../harness/fixture.js';
import type { ProposalInput } from './kinds.js';
import { neverPaths, neverRules } from '../harness/never.js';
import { whyOf } from '../harness/why.js';
import { createCurator } from './curator.js';
import { memoryRef } from './rules.js';

describe('curator', () => {
  it('writes new facts, refuses exact repeats, supersedes corrections, keeps digit changes distinct', () => {
    const h = bootHarness();
    const store = { value: h.store };
    const seen: string[] = [];
    h.bus.subscribe((e) => seen.push(e.type));
    const { curator } = h;
    expect(curator.propose({ text: 'Node version is 24.', kind: 'project', tags: ['env'], source: 'test' })).toMatchObject({ ok: true, value: { id: 1, kept: true, supersedes: null } });
    expect(curator.propose({ text: 'node version is 24', kind: 'project', tags: [], source: 'test' })).toMatchObject({ ok: true, value: { id: 1, kept: false, supersedes: null } });
    expect(curator.propose({ text: 'Prefer tabs over spaces', kind: 'feedback', tags: [], source: 'test' }).ok).toBe(true);
    const corrected = curator.propose({ text: 'Prefer spaces over tabs', kind: 'feedback', tags: [], source: 'test' });
    expect(corrected.ok && corrected.value).toMatchObject({ kept: true, supersedes: 2 });
    expect(store.value.byKind('feedback').ok && store.value.byKind('feedback')).toEqual({ ok: true, value: [expect.objectContaining({ text: 'Prefer spaces over tabs' })] });
    expect(curator.propose({ text: 'db runs on port 5432', kind: 'project', tags: [], source: 'test' }).ok).toBe(true);
    const other = curator.propose({ text: 'db runs on port 5433', kind: 'project', tags: [], source: 'test' });
    expect(other.ok && other.value.supersedes).toBeNull();
    expect(curator.propose({ text: '   ', kind: 'rule', tags: [], source: 'test' }).ok).toBe(false);
    expect(seen.filter((t) => t === 'memory.written')).toHaveLength(5);
  });

  // One near-duplicate pair, proposed in both directions: 0.89 Jaccard, and the only differing word (`must`)
  // holds no digit, so the dedupe treats them as one fact. Trust alone decides which text survives (A1).
  const TYPED: ProposalInput = { text: 'the integration tests must run against the docker compose stack', kind: 'project', tags: [], source: 'you', provenance: 'user' };
  const INFERRED: ProposalInput = { text: 'the integration tests run against the docker compose stack', kind: 'project', tags: [], source: 'task:7', provenance: 'worker', confidence: 0.55 };

  it('never lets a lower-trust proposal delete a higher-trust fact (A1)', () => {
    const { curator, store } = bootHarness();
    const typed = curator.propose(TYPED);
    const id = typed.ok ? typed.value.id : 0;
    expect(typed.ok && typed.value.kept).toBe(true);
    expect(curator.propose(INFERRED)).toMatchObject({ ok: true, value: { id, kept: false, supersedes: null } });
    const held = store.memoryById(id);
    expect(held.ok && held.value).toMatchObject({ text: TYPED.text, provenance: 'user', expiresAt: null });
  });

  it('still lets an equal or higher-trust correction supersede (A1 does not freeze memory)', () => {
    const { curator, store } = bootHarness();
    const inferred = curator.propose(INFERRED);
    expect(inferred.ok && inferred.value.kept).toBe(true);
    expect(curator.propose(TYPED)).toMatchObject({ ok: true, value: { kept: true, supersedes: inferred.ok ? inferred.value.id : 0 } });
    const rows = store.byKind('project');
    expect(rows.ok && rows.value).toEqual([expect.objectContaining({ text: TYPED.text, provenance: 'user', expiresAt: null })]);
  });

  it('a person correcting themselves is not scored against their own earlier confidence (R20 review)', () => {
    const { curator, store } = bootHarness();
    // `remember` is proposalSchema minus `source`, so the model supplies both provenance and confidence.
    const first = curator.propose({ text: 'the deploy script uploads the release bundle to the staging bucket every night', kind: 'project', tags: [], source: 'you', provenance: 'user' });
    const id = first.ok ? first.value.id : 0;
    // A correction says the fact again with words added or dropped. `staging` swapped for `production` was the
    // correction here once; a word few facts hold names something, so that pair is two buckets now, kept side by
    // side, as `api` and `web` are two services (row 52, near.test.ts).
    const corrected = curator.propose({ text: 'the deploy script no longer uploads the release bundle to the staging bucket every night', kind: 'project', tags: [], source: 'you', provenance: 'user', confidence: 0.8 });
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
    expect(weaker.ok && weaker.value).toMatchObject({ id, kept: false, supersedes: null });
    const after = store.memoryById(id);
    // Decay is how a wrong worker fact dies. Disagreeing with it must not reset that clock.
    expect(after.ok && after.value?.expiresAt).toBe(expiry);
    expect(after.ok && after.value?.confirmed).toBe(0);
  });

  it('says back the text that is actually held, not the one it declined (R29)', () => {
    const h = bootHarness();
    const said: { id: number; text: string }[] = [];
    h.bus.subscribe((e) => { if (e.type === 'memory.duplicate') said.push({ id: e.id, text: e.text }); });
    const kept = h.curator.propose(TYPED);
    h.curator.propose(INFERRED);
    expect(said).toEqual([{ id: kept.ok ? kept.value.id : 0, text: TYPED.text }]);
  });

  // Two rules naming different files: 0.87 Jaccard, and the differing words (`schema`, `client`) carry no digit,
  // so filing the second used to delete the first — "kept" was said for both, and the jail, which reads the live
  // rows, stopped denying the path the first rule was written to protect (bugs.md open 6, 2026-09-05).
  const SCHEMA = 'never edit the generated file /srv/app/api/schema.ts by hand, regenerate it instead';
  const CLIENT = 'never edit the generated file /srv/app/api/client.ts by hand, regenerate it instead';

  it('keeps two rules that name different files, and the jail goes on denying both (bugs.md open 6)', () => {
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
    // Both gates read the live rows, so the first rule only binds while its row is there.
    expect(neverPaths(texts, '/srv/app')).toEqual(['/srv/app/api/schema.ts', '/srv/app/api/client.ts']);
    expect(neverRules(h.store)('Edit', { file_path: '/srv/app/api/schema.ts' })).toBe(SCHEMA);
  });

  it('still lets a correction about the same file supersede (the dedupe is not switched off)', () => {
    const h = bootHarness();
    const first = h.curator.propose({ text: SCHEMA, kind: 'rule', tags: [], source: 'you' });
    const stricter = SCHEMA.replace('regenerate it', 'always regenerate it');
    const fixed = h.curator.propose({ text: stricter, kind: 'rule', tags: [], source: 'you' });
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
    const crossed = mine.forget(id);
    expect(crossed.ok).toBe(false);
    expect(crossed.ok ? '' : crossed.error).toContain('/repos/b');
    // The repo that owns it still may, and a caller with no attachment keeps the reach it always had.
    expect(theirs.forget(id).ok).toBe(true);
  });

  // S198: rule #1212 read as no limit, was kept as advice, and its ack read like agreement while no cap held.
  it('refuses out loud a rule that means a worker limit and reads as none, and keeps nothing', () => {
    const h = bootHarness();
    const refused = h.curator.propose({ text: 'run at most 3 workers, and never merge to main', kind: 'rule', tags: [], source: 'turn:t1', provenance: 'user' });
    expect(refused.ok ? '' : refused.error).toContain('reads as no worker limit');
    const rows = h.store.byKind('rule');
    expect(rows.ok && rows.value).toEqual([]);
  });

  it('keeps a rule that only counts workers, since it means no limit', () => {
    const h = bootHarness();
    const kept = ['use 2 agents for every review', 'run vitest with 4 workers'].map((text) => h.curator.propose({ text, kind: 'rule', tags: [], source: 'turn:t1', provenance: 'user' }));
    expect(kept.map((r) => r.ok && r.value.kept)).toEqual([true, true]);
  });

  it('keeps rule #1212 and says back the two limits it was read as', () => {
    const h = bootHarness();
    const kept = h.curator.propose({ text: 'Until the owner says otherwise, run at most 2 workers globally and at most 2 workers in this repo: workers 2, here 2', kind: 'rule', tags: [], source: 'turn:t1', provenance: 'user' });
    expect(kept.ok && kept.value.ack).toContain('the fleet holds it: at most 2 workers at once · at most 2 workers here');
  });
});
