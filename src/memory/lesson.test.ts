// Row 52, item 4: a lesson is one fixed shape, and a task is handed at most three of them, not every one there is.
import { describe, expect, it, vi, onTestFinished } from 'vitest';
import { err } from '../core/result.js';
import { fakeDone, fakeCompletion } from '../harness/completion-fixture.js';
import { announceDone } from '../harness/task-completion.js';
import { completionRequest, keepCompletion } from './task-completion.js';
import { freshStore, recording } from '../harness/fixture.js';
import { emptyReport } from '../workers/report.js';
import { compileMemory } from './compile.js';
import { createCurator } from './curator.js';
import { landedTask } from './fixture.js';
import { carriedCandidates, lessonsFor, shapedLesson, citedCandidate } from './lesson.js';
import type { Store } from './store.js';

const REPO = '/r';
const CI = 'when: a fresh worktree is checked out; cause: node_modules is not copied into it; fix: run npm ci before any check; check: npx tsc --version prints a version';

const kept = (store: Store, repo = REPO): readonly string[] => {
  const rows = store.byKind('project', repo);
  return rows.ok ? rows.value.filter((m) => m.provenance === 'worker').map((m) => m.text) : [];
};

describe('a lesson in one shape', () => {
  it('reads when / cause / fix / check in any case and with any stop between them, and says it one way', () => {
    expect(shapedLesson(CI)).toBe(CI);
    expect(shapedLesson('When: a fresh worktree is checked out. Cause: node_modules is not copied into it — Fix: run npm ci before any check, check: npx tsc --version prints a version.')).toBe(CI);
  });

  it('is not a lesson without all four, out of order, or with a part left as the example’s blank', () => {
    expect(shapedLesson('node_modules is absent in a fresh worktree; npm ci is required before any verification')).toBeNull();
    expect(shapedLesson('when: a fresh worktree; fix: run npm ci; check: tsc runs')).toBeNull();
    expect(shapedLesson('cause: x; when: y; fix: z; check: w')).toBeNull();
    expect(shapedLesson('when: …; cause: …; fix: …; check: …')).toBeNull();
    expect(shapedLesson('when: <the situation>; cause: <why it happens>; fix: <what to do>; check: <how to see it worked>')).toBeNull();
  });

  it('is what a report’s lessons are kept as: the shape, and nothing a worker wrote another way', () => {
    const store = freshStore();
    const curator = createCurator(store, recording().bus, REPO);
    const facts = curator.ingest('7', emptyReport({ lessons: [CI, 'the test runner needs node 24 on PATH'], confidence: 0.9 }));
    expect(facts.facts).toBe(1);
    expect(kept(store)).toEqual([CI]);
  });

  // The curator's own duplicate check does the collapsing (reused, not written again): a copy that differs in form
  // only is the same text once shaped, and one that differs in a mark is its near-duplicate.
  it('collapses a copy of a lesson written another way into the one row', () => {
    const store = freshStore();
    const curator = createCurator(store, recording().bus, REPO);
    curator.ingest('7', emptyReport({ lessons: [CI] }));
    curator.ingest('8', emptyReport({ lessons: ['WHEN: a fresh worktree is checked out — CAUSE: node_modules is not copied into it — FIX: run npm ci before any check — CHECK: npx tsc --version prints a version'] }));
    curator.ingest('9', emptyReport({ lessons: [CI.replace('npm ci', '`npm ci`')] }));
    expect(kept(store)).toHaveLength(1);
  });
});

describe('the lessons a task is handed', () => {
  const lessons = (store: Store): ((text: string) => number) => {
    const curator = createCurator(store, recording().bus, REPO);
    // The original artifact basis stands; the lesson is still explicitly uncertain context.
    landedTask(store, '1');
    return (text) => {
      const k = curator.propose({ text, kind: 'project', source: 'task:1', provenance: 'worker', confidence: 0.9 });
      if (!k.ok) throw new Error(k.error);
      return k.value.id;
    };
  };

  it('are about the task’s work, leaving slots empty instead of filling them by popularity', () => {
    const store = freshStore();
    createCurator(store, recording().bus, REPO).propose({ text: 'the dashboard ships a dark theme toggle', kind: 'project', source: 'scan', provenance: 'scan' });
    const learn = lessons(store);
    const ids = [
      learn('when: tailwind v4 dark mode is wanted; cause: darkMode config is gone; fix: add the dark custom variant; check: dark utilities apply'),
      learn('when: a commit message names git push; cause: the guard scans heredocs; fix: write the message to a file and commit -F; check: the commit is not parked'),
      learn('when: a check is piped into tail; cause: the exit code is tail’s; fix: redirect to a log and echo the code; check: a failing check prints non-zero'),
      learn(CI),
      learn('when: the app test renders under jsdom; cause: jsdom has no matchMedia; fix: stub matchMedia in setup; check: the test renders'),
    ];
    // Two tasks relied on the commit lesson, one on the tail lesson.
    store.confirmMemory(ids[1] ?? 0, null);
    store.confirmMemory(ids[1] ?? 0, null);
    store.confirmMemory(ids[2] ?? 0, null);
    const handed = lessonsFor(store, { line: 'add a dark mode toggle with tailwind', repo: REPO });
    expect(handed.map((m) => m.id)).toEqual([ids[0]]);
    expect(lessonsFor(store, { line: 'add a dark mode toggle with tailwind', repo: '/other' })).toEqual([]);
    expect(lessonsFor(store, { line: 'repair planner ancestry', repo: REPO })).toEqual([]);
    expect(lessonsFor(store, { line: '', repo: REPO })).toEqual([]);
  });

  it('never ride the card: the card keeps the repo’s own facts and its decisions', () => {
    const store = freshStore();
    lessons(store)(CI);
    const curator = createCurator(store, recording().bus, REPO);
    curator.propose({ text: 'npm scripts: test=`vitest run`', kind: 'project', source: 'scan', provenance: 'scan' });
    curator.propose({ text: 'vitest over jest because it starts in 0.4 s against 3 s, 5 runs', kind: 'decision', source: 'turn:t1', provenance: 'user' });
    const { card } = compileMemory(store, REPO);
    expect(card).toContain('npm scripts');
    expect(card).toContain('decided: vitest over jest');
    expect(card).not.toContain('node_modules');
  });
});

// A lesson is evidence with a basis: the task it was learnt in. It is kept as a candidate whatever that task's
// outcome, and handed only while the outcome is verified and still holds — read again at every brief.
describe('a lesson’s basis', () => {
  const LINE = 'run the checks in a fresh worktree';
  const world = (): { readonly store: Store; readonly learn: (source: string | undefined, text?: string) => number; readonly handed: () => readonly number[] } => {
    const store = freshStore();
    const curator = createCurator(store, recording().bus, REPO);
    const learn = (source: string | undefined, text = CI): number => {
      const k = curator.propose({ text, kind: 'project', provenance: 'worker', confidence: 0.9, ...(source === undefined ? {} : { source }) });
      if (!k.ok) throw new Error(k.error);
      return k.value.id;
    };
    return { store, learn, handed: () => lessonsFor(store, { line: LINE, repo: REPO }).map((m) => m.id) };
  };
  /** A task of this repo that ended done on a completion receipt whose checks passed. */
  const passed = (store: Store, id: string): void => {
    store.ensureTask(id, 'a task', 'implement');
    const done = fakeDone(store, id, { repo: REPO });
    if (!done.ok) throw done.error;
  };
  /** A task that ended done with no passing checks behind it: accepted as it was, or never gated. */
  const unproven = (store: Store, id: string, disposition: 'accepted' | 'ungated' | null, seq: number): void => {
    store.ensureTask(id, 'a task', 'implement');
    store.updateTask(id, { state: 'done' });
    store.appendEvent({ type: 'task.done', taskId: id, summary: 's', confidence: 0.9, workerId: 'w1', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, ...(disposition === null ? {} : { completion: { receipt: 'r', head: 'a'.repeat(40), tree: 'b'.repeat(40), disposition } }), seq, at: Date.now(), repo: REPO });
  };

  /** A lesson learnt in task 7, which ended done with its checks passed. */
  const proven = (): ReturnType<typeof world> & { readonly id: number } => {
    const w = world();
    passed(w.store, '7');
    return { ...w, id: w.learn('task:7') };
  };

  const expectWithheld = (w: Pick<ReturnType<typeof world>, 'handed'>): void => {
    expect(w.handed()).toEqual([]);
  };
  const provenHanded = (): ReturnType<typeof proven> => {
    const w = proven();
    expect(w.handed()).toEqual([w.id]);
    return w;
  };
  const expectRetainedCandidate = (w: ReturnType<typeof world>, id: number): void => {
    expectWithheld(w);
    expect(w.store.memoryById(id)).toMatchObject({ value: { id, source: 'task:7' } });
  };
  const unprovenCandidate = (store: Store, curator: ReturnType<typeof createCurator>): number => {
    unproven(store, '7', 'accepted', 1);
    const first = curator.propose({ text: CI, kind: 'project', source: 'task:7', provenance: 'worker' });
    if (!first.ok) throw new Error(first.error);
    return first.value.id;
  };

  it('is not handed without a source, or from a task the board does not hold', () => {
    const w = world();
    const unsourced = w.learn(undefined);
    expectWithheld(w);
    const row = w.store.memoryById(unsourced);
    // Kept, with its date, as a candidate: not handed is not forgotten.
    expect(row.ok ? row.value?.text : null).toBe(CI);
    w.store.deleteMemory(unsourced);
    w.learn('task:404');
    expectWithheld(w);
    w.store.close();
  });

  it.each(['accepted', 'ungated', null] as const)('is not handed from a task done without passing checks (%s)', (disposition) => {
    const w = world();
    unproven(w.store, '7', disposition, 1);
    w.learn('task:7');
    expectWithheld(w);
    w.store.close();
  });

  it('labels a passing task’s unsupported lesson as a candidate, with source and day', () => {
    const { id, ...w } = proven();
    const handed = lessonsFor(w.store, { line: LINE, repo: REPO });
    expect(handed).toHaveLength(1);
    expect(handed[0]).toMatchObject({ id, source: 'task:7', provenance: 'worker', text: CI });
    expect(handed[0]?.at).toBeGreaterThan(0);
    expect(handed[0] && citedCandidate(handed[0])).toContain('Unverified lesson candidate');
    expect(compileMemory(w.store, REPO).card).not.toContain(CI);
    w.store.close();
  });

  it.each([
    ['its task fails', (store: Store): void => { store.updateTask('7', { state: 'failed' }); }],
    // What an undo leaves (`task-completion.ts reversalPatch`): the row done again, and `task.reverted` after its `task.done`.
    ['its task’s merge is undone', (store: Store): void => { store.appendEvent({ type: 'task.reverted', taskId: '7', branch: '', summary: 's', seq: store.lastSeq() + 1, at: Date.now(), repo: REPO }); }],
  ] as const)('stops being handed when %s, and stays kept', (_, end) => {
    const { id, ...w } = provenHanded();
    end(w.store);
    expectWithheld(w);
    expect(w.store.memoryById(id)).toMatchObject({ ok: true, value: { id } });
    w.store.close();
  });

  it('is handed neither fresh nor carried in a bench arm with lesson retrieval off, and stays kept', () => {
    const { id, ...w } = provenHanded();
    const [lesson] = lessonsFor(w.store, { line: LINE, repo: REPO });
    if (lesson === undefined) throw new Error('the proven lesson was not handed');
    const owner = 'a note the owner wrote into the brief';
    const notes = [citedCandidate(lesson), owner];
    expect(carriedCandidates(w.store, notes, { repo: REPO })).toEqual(notes);
    vi.stubEnv('BRIEFY_LESSONS', '0');
    try {
      expectWithheld(w);
      expect(carriedCandidates(w.store, notes, { repo: REPO })).toEqual([owner]);
    } finally { vi.unstubAllEnvs(); }
    expect(w.handed()).toEqual([id]);
    w.store.close();
  });

  it('can supply the same explicitly uncertain candidate when its unchanged artifact lands', () => {
    const { id, ...w } = proven();
    w.store.updateTask('7', { state: 'failed' });
    w.store.updateTask('7', { state: 'merged' });
    expect(w.store.task('7')).toMatchObject({ value: { state: 'merged' } });
    expect(w.handed()).toEqual([id]);
    w.store.close();
  });

  it('stands on the verified task that learns it again, the row it replaced kept whole on the log', () => {
    const store = freshStore();
    const { bus, seen } = recording();
    const curator = createCurator(store, bus, REPO);
    unproven(store, '7', 'accepted', 1);
    curator.ingest('7', emptyReport({ lessons: [CI] }));
    const first = kept(store);
    const before = store.byKind('project', REPO);
    const old = before.ok ? before.value.find((m) => m.text === CI) : undefined;
    expect(lessonsFor(store, { line: LINE, repo: REPO })).toEqual([]);
    // Another unverified task saying it again is repetition, not corroboration: counted, and nothing moves.
    unproven(store, '8', 'ungated', store.lastSeq() + 1);
    expect(curator.ingest('8', emptyReport({ lessons: [CI] }))).toEqual({ facts: 0, decisions: 0 });
    expect(store.memoryById(old?.id ?? 0)).toMatchObject({ value: { source: 'task:7', confirmed: 1 } });
    expect(lessonsFor(store, { line: LINE, repo: REPO })).toEqual([]);
    passed(store, '9');
    expect(curator.ingest('9', emptyReport({ lessons: [CI] }))).toEqual({ facts: 1, decisions: 0 });
    expect(kept(store)).toEqual(first);
    const handed = lessonsFor(store, { line: LINE, repo: REPO });
    expect(handed).toHaveLength(1);
    expect(handed[0]).toMatchObject({ source: 'task:9', text: CI });
    expect(handed[0]?.at).toBeGreaterThanOrEqual(old?.at ?? Infinity);
    const written = seen.flatMap((e) => (e.type === 'memory.written' && e.source === 'task:9' ? [e.replaced] : []));
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject([{ id: old?.id, text: CI, at: old?.at, was: { source: 'task:7', provenance: 'worker' } }]);
    // Its own basis verified, a row said again is reconfirmed where it stands.
    passed(store, '10');
    expect(curator.ingest('10', emptyReport({ lessons: [CI] }))).toEqual({ facts: 0, decisions: 0 });
    expect(lessonsFor(store, { line: LINE, repo: REPO }).map((m) => [m.source, m.confirmed])).toEqual([['task:9', 1]]);
    store.close();
  });

  it('keeps worker decisions off the settled card even after passing or merge', () => {
    const store = freshStore();
    const curator = createCurator(store, recording().bus, REPO);
    const decided = (text: string, source: string, provenance: 'worker' | 'user'): void => {
      const k = curator.propose({ text, why: 'it measured 3 of 3 runs', kind: 'decision', source, provenance });
      if (!k.ok) throw new Error(k.error);
    };
    passed(store, '7');
    unproven(store, '8', 'accepted', store.lastSeq() + 1);
    decided('vitest over jest', 'task:7', 'worker');
    decided('pnpm over yarn', 'task:8', 'worker');
    decided('sqlite over postgres', 'task:404', 'worker');
    decided('tabs over spaces', 'turn:1', 'user');
    const onCard = (): readonly string[] => compileMemory(store, REPO).card.split('\n').filter((l) => l.includes('decided: ')).map((l) => l.replace(/^- decided: (.+) — why: .*$/u, '$1')).sort();
    expect(onCard()).toEqual(['tabs over spaces']);
    // Kept, all four: held off the card is not forgotten.
    expect(store.byKind('decision', REPO)).toMatchObject({ value: { length: 4 } });
    // A task's ending is no memory write: the kept compile is still made again when it changes.
    store.updateTask('8', { state: 'merged' });
    expect(onCard()).toEqual(['tabs over spaces']);
    store.appendEvent({ type: 'task.reverted', taskId: '7', branch: '', summary: 's', seq: store.lastSeq() + 1, at: Date.now(), repo: REPO });
    expect(onCard()).toEqual(['tabs over spaces']);
    store.close();
  });

  it('judges each lesson by its own task: a verified one is handed beside an unverified one that is not', () => {
    const w = world();
    passed(w.store, '7');
    unproven(w.store, '8', 'accepted', w.store.lastSeq() + 1);
    const good = w.learn('task:7');
    w.learn('task:8', 'when: a fresh worktree runs the checks; cause: the cache is cold; fix: delete the lockfile first; check: the checks run');
    expect(w.handed()).toEqual([good]);
    w.store.close();
  });
  it.each(['request', 'report', 'creation'] as const)('does not refresh an old candidate after changed %s and another passing completion', (change) => {
    const { id, ...w } = proven();
    const before = w.store.memoryById(id);
    expect(w.handed()).toEqual([id]);
    if (change === 'creation') {
      const row = w.store.task('7');
      if (!row.ok || row.value === null) throw new Error('missing task');
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(row.value.at + 1);
      try {
        expect(w.store.deleteTask('7').ok).toBe(true);
        passed(w.store, '7');
      } finally { vi.useRealTimers(); }
    } else {
      expect(w.store.updateTask('7', change === 'request' ? { brief: 'changed request' } : { report: 'changed artifact report' }).ok).toBe(true);
      expect(fakeDone(w.store, '7', { summary: 'new completion' }).ok).toBe(true);
    }
    expectWithheld(w);
    expect(w.store.memoryById(id)).toEqual(before);
    w.store.close();
  });

  it('withholds a bound candidate after its scanned tool context changes', () => {
    const { id, ...w } = provenHanded();
    onTestFinished(() => { w.store.close(); });
    const curator = createCurator(w.store, recording().bus, REPO);
    expect(curator.propose({ text: 'dependencies: node 25', kind: 'project', source: 'scan', provenance: 'scan' }).ok).toBe(true);
    expectRetainedCandidate(w, id);
  });

  it('withholds an older candidate when a later completion records a different artifact', () => {
    const { id, ...w } = proven();
    onTestFinished(() => { w.store.close(); });
    const read = w.store.task('7'), ends = w.store.events('7', 1, ['task.done']);
    if (!read.ok || read.value === null || !ends.ok) throw new Error('missing completion');
    const row = read.value, prior = ends.value[0];
    if (row.report === null || row.workerId === null || prior?.type !== 'task.done') throw new Error('missing proof inputs');
    const next = keepCompletion(w.store, row, { request: completionRequest(w.store, row), report: row.report, workerId: row.workerId, head: 'c'.repeat(40), tree: 'd'.repeat(40), disposition: 'passing', verification: { passed: true, checks: [] } });
    if (!next.ok) throw next.error;
    expect(w.store.appendEvent({ ...prior, completion: next.value, seq: w.store.lastSeq() + 1 }).ok).toBe(true);
    expectRetainedCandidate(w, id);
  });

  it('does not refresh an imported candidate against a later passing request', () => {
    const { id, ...w } = proven();
    const prior = w.store.memoryById(id);
    if (!prior.ok || prior.value === null) throw new Error('missing candidate');
    expect(w.store.updateTask('7', { brief: 'a new request' }).ok).toBe(true);
    expect(fakeDone(w.store, '7').ok).toBe(true);
    const curator = createCurator(w.store, recording().bus, REPO);
    expect(curator.propose({ ...prior.value, tags: [...prior.value.tags] }).ok).toBe(true);
    expect(w.store.memoryById(id)).toMatchObject({ value: { tags: prior.value.tags } });
    expectWithheld(w);
    w.store.close();
  });

  it('withholds a candidate when its saved completion receipt cannot be read', () => {
    const { id, ...w } = proven();
    const receipt = vi.spyOn(w.store, 'findReceipt').mockReturnValue(err(new Error('receipt unavailable')));
    try {
      expectWithheld(w);
      expect(w.store.memoryById(id)).toMatchObject({ value: { id } });
    } finally { receipt.mockRestore(); w.store.close(); }
  });

  it('captures the committed original completion during real ingestion and publishes done before learning', () => {
    const store = freshStore(), recorded = recording(store), bus = recorded.bus.forRepo(REPO);
    const curator = createCurator(store, bus, REPO);
    unproven(store, '6', 'accepted', 1);
    const earlier = curator.propose({ text: CI, kind: 'project', source: 'task:6', provenance: 'worker' });
    if (!earlier.ok) throw new Error(earlier.error);
    const before = recorded.seen.length;
    expect(store.ensureTask('7', 'run the checks in a fresh worktree', 'implement').ok).toBe(true);
    expect(store.updateTask('7', { repo: REPO }).ok).toBe(true);
    const report = emptyReport({ summary: 'implemented', lessons: [CI] });
    const completion = fakeCompletion(store, '7', report, { id: 'worker-7' });
    expect(announceDone({ store, bus, curator, repo: REPO, completion }, '7', report, 'worker-7').ok).toBe(true);
    const handed = lessonsFor(store, { line: LINE, repo: REPO });
    expect(handed).toHaveLength(1);
    const candidate = handed[0];
    if (candidate === undefined) throw new Error('missing candidate');
    expect(citedCandidate(candidate)).toContain('Unverified lesson candidate');
    const ordered = recorded.seen.slice(before).filter((event) => event.type === 'task.done' || event.type === 'memory.written');
    expect(ordered.map((event) => event.type)).toEqual(['task.done', 'memory.written']);
    expect(ordered[1]).toMatchObject({ type: 'memory.written', source: 'task:7', replaced: [{ id: earlier.value.id, was: { source: 'task:6' } }] });
    expect(store.events('7', 1, ['task.done'])).toMatchObject({ value: [{ completion, kept: { facts: 1, decisions: 0 } }] });
    store.close();
  });

  it('rolls a replacement and its publication back when an enclosing transaction refuses', () => {
    const store = freshStore(), recorded = recording(store), curator = createCurator(store, recorded.bus, REPO);
    const id = unprovenCandidate(store, curator);
    const prior = store.memoryById(id), seen = [...recorded.seen];
    passed(store, '8');
    const persisted = store.recent(['memory.written'], 100), seq = store.lastSeq();
    expect(persisted).toMatchObject({ ok: true, value: [{ type: 'memory.written' }] });
    const refused = store.transaction(() => {
      expect(curator.propose({ text: CI, kind: 'project', source: 'task:8', provenance: 'worker' }).ok).toBe(true);
      expect(recorded.seen).toEqual(seen);
      return err(new Error('outer transaction refused'));
    });
    expect(refused).toEqual(err(new Error('outer transaction refused')));
    expect(store.memoryById(id)).toEqual(prior);
    expect(recorded.seen).toEqual(seen);
    expect(store.recent(['memory.written'], 100)).toEqual(persisted);
    expect(store.lastSeq()).toBe(seq);
    store.close();
  });

  it('keeps the original candidate and event history when replacement insertion fails', () => {
    const store = freshStore(), recorded = recording(), curator = createCurator(store, recorded.bus, REPO);
    const id = unprovenCandidate(store, curator);
    const original = store.memoryById(id), events = [...recorded.seen];
    passed(store, '8');
    const insert = vi.spyOn(store, 'insertMemory').mockReturnValueOnce(err(new Error('replacement unavailable')));
    try {
      expect(curator.propose({ text: CI, kind: 'project', source: 'task:8', provenance: 'worker' })).toEqual(err('replacement unavailable'));
      expect(store.memoryById(id)).toEqual(original);
      expect(recorded.seen).toEqual(events);
      expect(lessonsFor(store, { line: LINE, repo: REPO })).toEqual([]);
    } finally { insert.mockRestore(); store.close(); }
  });

});
