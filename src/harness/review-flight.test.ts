// The window between a task's finish and its review's verdict (play-test, 2026-09-30): task #1 merged, and seconds
// later its review found two must-fix. While the review is out it holds the task — `/merge` refuses — and it lets
// go, and says so, once its verdict is in.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { branchedRepo, BRANCHED, commitFiles, gitSync, until } from '../workers/fixture.js';
import { filedTask, judgeSaying, recordedHarness, reportDone } from './fixture.js';
import { createReview, type ReviewOptions } from './review.js';
import { mergeTask } from './results.js';
import { createFlight } from './review-flight.js';
import { taskIn, taskRows, type TaskPatch, type TaskRow } from '../memory/store.js';
import { pausedOutcome } from './legs.js';
import { afterRestart } from './restart.js';
import { startedJob } from './review-fixture.js';
import { emptyReport } from '../workers/report.js';
import { BY_YOU } from '../tools/types.js';
import * as reviewerAnswer from './reviewer-answer.js';
import * as branchDiff from './branch-diff.js';
import { boardHandlers, boardRowOf } from './board-list.js';
import { createDisposition } from './disposition.js';
import { boardResult } from '../core/rpc.js';
import { reduceTree, restoreTree, type Tree } from '../ui/tree.js';
import { readyKind } from '../ui/screens/board-waits.js';

const WAIT_MS = 10_000;

/** A done task on its branch, and a review of it whose judge and reviewer each case sets; `finish` says it is done. */
const reviewed = async (o: { readonly judge: NonNullable<ReviewOptions['judge']>; readonly reviewerFor?: ReviewOptions['reviewerFor']; readonly start?: ReviewOptions['start'] }) => {
  const h = recordedHarness();
  const { repo, base } = await branchedRepo(BRANCHED);
  const id = filedTask(h, 'add the line to the README', { branch: BRANCHED.branch, base, state: 'done', adapter: 'vendor-cli', model: 'model-a', summary: 'done' });
  const let_go: string[] = [];
  const options: ReviewOptions = { store: h.store, bus: h.bus, repo, saved: 'on', save: () => Promise.resolve(), start: o.start ?? (() => undefined), reviewerFor: o.reviewerFor ?? (() => ''), judge: o.judge, settled: (taskId) => let_go.push(taskId) };
  const review = createReview(options);
  const finish = (): void => {
    h.bus.emit({ type: 'task.done', taskId: id, summary: 'done', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: BRANCHED.branch, firstDone: false, reviewOf: null });
  };
  return { h, repo, id, review, let_go, finish, options };
};

/** A one-call review whose reviewer job, `job`, is held until `answer` says its verdict, as its worker would. */
const heldReview = async (): Promise<Awaited<ReturnType<typeof reviewed>> & { readonly job: () => string; readonly answer: () => void }> => {
  let job = '';
  const stand = await reviewed({ judge: judgeSaying({ depth: 'one-call' }).judge, start: (taskId) => { job = taskId; } });
  return { ...stand, job: () => job, answer: () => {
    stand.h.store.updateTask(job, { adapter: 'review-cli', model: 'model-b', report: JSON.stringify({ kind: 'report', summary: 'reviewed', notes: '{"findings":[]}' }) });
    reportDone(stand.h, job);
  } };
};

describe('a review still out holds the task it reads', () => {
  it('drains every held road and its settlement once, refusing new work and queued completions', async () => {
    const first = Promise.withResolvers<undefined>();
    const last = Promise.withResolvers<undefined>();
    const landed = vi.fn();
    const queued = vi.fn();
    const late = vi.fn(() => Promise.resolve());
    const flight = createFlight(landed);
    flight.fly(['task'], () => first.promise);
    flight.fly(['task', 'fix'], () => last.promise);
    flight.dispatch('task', queued);
    const drain = flight.drain();
    expect(flight.drain()).toBe(drain);
    const over = vi.fn();
    void drain.then(over);
    flight.fly(['late'], late);
    flight.dispatch('late', queued);
    first.resolve(undefined);
    // A barrier on the first settlement, without releasing the last road.
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    expect(landed.mock.calls).toEqual([['task']]);
    expect(flight.reviewing('task')).toBe(true);
    expect(over).not.toHaveBeenCalled();
    last.reject(new Error('the stopped reviewer ended'));
    await drain;
    expect(landed.mock.calls).toEqual([['task'], ['task'], ['fix']]);
    expect(flight.reviewing('task')).toBe(false);
    expect(flight.reviewing('fix')).toBe(false);
    expect(late).not.toHaveBeenCalled();
    expect(queued).not.toHaveBeenCalled();
    await flight.drain();
    expect(landed).toHaveBeenCalledTimes(3);
  });

  // Your own /merge goes ahead while a review runs, and says so on its line (`merge-wait.ts reviewingNote`); an automatic
  // merge waits for the verdict.
  it('is reviewing from the finish to the verdict; an automatic merge waits in between; settled says when it let go', async () => {
    const { h, repo, id, review, let_go, finish, job, answer } = await heldReview();
    finish();
    expect(review.reviewing(id)).toBe(true);
    const refused = await mergeTask({ store: h.store, bus: h.bus, reviewing: review.reviewing }, repo, id, { auto: true });
    expect(refused.ok ? '' : refused.error).toContain('still being reviewed');
    expect(await until(() => job() !== '', WAIT_MS)).toBe(true);
    answer();
    expect(await until(() => let_go.length === 1, WAIT_MS)).toBe(true);
    const drain = review.drain();
    expect(review.drain()).toBe(drain);
    expect(await review.review(id)).toEqual({ ok: false, error: 'the review loop is stopped' });
    review.recover(id);
    expect(review.resumeFiled(id)).toBeNull();
    await drain;
    expect(let_go).toEqual([id]);
    expect(review.reviewing(id)).toBe(false);
    expect(h.seen.some((e) => e.type === 'task.reviewed' && e.taskId === id)).toBe(true);
    h.store.close();
  });

  // Read off the events, and off the board as a client attaching at that moment reads it.
  it.each([
    { profile: 'full-auto', pause: false, lanes: ['working'] },
    { profile: 'full-auto', pause: true, lanes: ['working', 'merge', 'working'] },
    { profile: 'auto-edits', pause: false, lanes: ['working', 'merge'] },
  ] as const)('waits on a person only where one can act, on $profile, its review paused: $pause', async ({ profile, pause, lanes }) => {
    const { h, repo, id, review, let_go, finish, job, answer } = await heldReview();
    h.store.updateTask(id, { repo });
    const list = new Map(boardHandlers(h.store, repo, undefined, { pending: () => [], reviewing: review.reviewing })).get('board.list');
    let tree = restoreTree([]), stood = '';
    const live: string[] = [], attached: string[] = [];
    const laneOf = (t: Tree): string => { const node = t.tasks[id]; return node?.state === 'done' ? readyKind(node) : (node?.state ?? ''); };
    const attach = async (): Promise<string> => { const said = await list?.(undefined); return laneOf(restoreTree(boardResult.parse(said?.ok === true ? said.value : null))); };
    const settled = async (): Promise<void> => {
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      stood = laneOf(tree);
      if (live.at(-1) !== stood) live.push(stood);
      const now = await attach();
      if (attached.at(-1) !== now) attached.push(now);
    };
    const landing = Promise.withResolvers<undefined>(), asked = vi.fn();
    const disposition = createDisposition({ store: h.store, bus: h.bus, cwd: repo, profile: () => profile, merge: async () => { asked(); await landing.promise; return ok('merged'); } });
    h.bus.subscribe((e) => { tree = reduceTree(tree, e); });
    try {
      finish();
      expect([laneOf(tree), await attach()]).toEqual(['working', 'working']);
      await settled();
      expect(await until(() => job() !== '', WAIT_MS)).toBe(true);
      await settled();
      if (pause) {
        expect(h.store.updateTask(job(), { state: 'paused', heldBy: 'user' }).ok).toBe(true);
        h.bus.emit({ type: 'task.paused', taskId: job(), why: BY_YOU, lift: `/resume ${job()}` });
        await settled();
        // Nothing but the user's resume takes the job up again: their hold stands through the review's wait.
        expect(taskIn(h.store, job())).toMatchObject({ state: 'paused', heldBy: 'user' });
        // The user's resume lifts the hold with its requeue (`task-stop.ts resumeAuthority`, `reopen.ts requeue`).
        expect(h.store.updateTask(job(), { state: 'queued', fromStates: ['paused'], heldBy: '' }).ok).toBe(true);
        h.bus.emit({ type: 'task.resumed', taskId: job() });
        await settled();
      }
      answer();
      expect(await until(() => let_go.length === 1 && (profile !== 'full-auto' || asked.mock.calls.length === 1), WAIT_MS)).toBe(true);
      expect(await until(() => laneOf(tree) === lanes.at(-1), WAIT_MS)).toBe(true);
      await settled();
      expect([live, attached]).toEqual([lanes, lanes]);
      // A merge that ends with the row still done, whatever it said, gives it back.
      landing.resolve(undefined);
      expect(await until(() => laneOf(tree) === 'merge', WAIT_MS)).toBe(true);
      expect(await attach()).toBe('merge');
    } finally { disposition.stop(); landing.resolve(undefined); await review.drain(); h.store.close(); }
  });

  // The run that ends first lets go of its own hold alone, however many read the one task.
  it('keeps a task in hand while one of two overlapping reviews still runs', async () => {
    const read = Promise.withResolvers<undefined>();
    const reads = vi.spyOn(branchDiff, 'diffRead').mockImplementationOnce(async () => { await read.promise; return err('its diff could not be read'); });
    const { h, repo, id, review, let_go, finish } = await reviewed({ judge: judgeSaying({ depth: 'none' }).judge });
    h.store.updateTask(id, { repo });
    const inHand = (): boolean => { const row = taskIn(h.store, id); return row !== undefined && boardRowOf(row, undefined).inHand === true; };
    try {
      finish();
      expect(await until(() => reads.mock.calls.length === 1, WAIT_MS)).toBe(true);
      expect((await review.review(id)).ok).toBe(true);
      expect(await until(() => let_go.length === 1, WAIT_MS)).toBe(true);
      expect([h.seen.filter((e) => e.type === 'review.priced').length, review.reviewing(id), inHand()]).toEqual([1, true, true]);
      read.resolve(undefined);
      expect(await until(() => let_go.length === 2, WAIT_MS)).toBe(true);
      expect([review.reviewing(id), inHand()]).toEqual([false, false]);
    } finally { read.resolve(undefined); await review.drain(); h.store.close(); }
  });

  // Main's full CI, 2026-11-17: with own calls on, the road waits on its reviewer job (`review-session.ts inSession`), whose
  // run a stopping daemon leaves as it stands for the next boot — so the drain waited on it for good, and so did the stop.
  // Here the job is filed and never run: stopped, the road lets go with no answer, and files no review in its place.
  it('a road waiting on its reviewer job lets go when the review stops, and files nothing in its place', async () => {
    const { h, id, review, let_go, finish } = await reviewed({ judge: judgeSaying({ depth: 'one-call' }).judge, reviewerFor: () => 'plan-session:model-b' });
    const jobs = (): number => taskRows(h.store).filter((r) => r.mode === 'review').length;
    finish();
    expect(await until(() => jobs() === 1, WAIT_MS)).toBe(true);
    expect(review.reviewing(id)).toBe(true);
    let drained = false;
    void review.drain().then(() => { drained = true; });
    expect(await until(() => drained, WAIT_MS)).toBe(true);
    expect(let_go).toEqual([id]);
    expect(jobs()).toBe(1);
    expect(h.seen.filter((e) => e.type === 'task.alert' && e.detail.includes('could not be made'))).toEqual([]);
    h.store.close();
  });

  it.each(['queued', 'running', 'paused'] as const)('stopping a recovered wait releases its %s reviewer without another task', async (state) => {
    const w = await reviewed({ judge: judgeSaying({ depth: 'one-call' }).judge, reviewerFor: () => 'plan-session:model-b' });
    const filed = Promise.withResolvers<string>();
    const off = w.h.bus.subscribe((event) => { if (event.type === 'task.created' && event.taskId !== w.id) filed.resolve(event.taskId); });
    w.finish();
    const reviewId = await filed.promise;
    off();
    await w.review.drain();
    const recovered = createReview(w.options), drained = vi.fn(), waiting = Promise.withResolvers<undefined>();
    const awaitReviewer = reviewerAnswer.awaitReviewer;
    const joined = vi.spyOn(reviewerAnswer, 'awaitReviewer').mockImplementation((...args) => { waiting.resolve(undefined); return awaitReviewer(...args); });
    let drain = Promise.resolve();
    try {
      recovered.recover(w.id);
      await waiting.promise;
      expect(joined).toHaveBeenCalledTimes(1);
      expect(recovered.reviewing(w.id)).toBe(true);
      expect(w.h.store.updateTask(reviewId, { state }).ok).toBe(true);
      drain = recovered.drain().then(() => { drained(); });
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      expect(drained).toHaveBeenCalledTimes(1);
      expect(w.let_go).toEqual([w.id, w.id]);
      expect(taskRows(w.h.store).filter((row) => row.mode === 'review')).toHaveLength(1);
      expect(w.h.seen.filter((event) => event.type === 'task.reviewed')).toHaveLength(0);
    } finally {
      recovered.stop();
      w.h.store.updateTask(reviewId, { state: 'failed', summary: 'fixture cleanup' });
      w.h.bus.emit({ type: 'task.failed', taskId: reviewId, message: 'fixture cleanup' });
      await drain;
      joined.mockRestore();
      w.h.store.close();
    }
  });

  // e64, red on main's CI every run from 2026-10-31: the judge answered after boot stopped the review and shut the
  // store, and the road went on to read it (`task-routing.ts routingRow` throws on a shut store) — a crash, not a stop.
  it('a road still out when the review stops ends with it, never thrown from the shut store', async () => {
    let answer: () => void = () => undefined;
    const depth = new Promise<'session'>((resolve) => { answer = () => { resolve('session'); }; });
    const thrown: unknown[] = [];
    const caught = (cause: unknown): void => { thrown.push(cause); };
    process.on('unhandledRejection', caught);
    let read: () => void = () => undefined;
    const { id, review, let_go, finish, h } = await reviewed({ judge: { ...judgeSaying({}).judge, depth: () => depth }, reviewerFor: () => { read(); return ''; } });
    read = () => {
      const row = h.store.task(id);
      if (!row.ok) throw row.error;
    };
    finish();
    finish();
    expect(review.reviewing(id)).toBe(true);
    review.stop();
    h.store.close();
    answer();
    expect(await until(() => let_go.includes(id), WAIT_MS)).toBe(true);
    await new Promise((resolve) => { setImmediate(resolve); });
    process.off('unhandledRejection', caught);
    expect(thrown).toEqual([]);
  });
});

afterEach(() => { vi.restoreAllMocks(); });
/** A quick review read by a worker's short job, on a disposable repository: the job is filed and each case says how it ends. */
const quick = async (depth: 'one-call' | 'session' = 'one-call') => {
  const started: string[] = [];
  const joined = vi.spyOn(reviewerAnswer, 'awaitReviewer');
  const w = await reviewed({ judge: judgeSaying({ depth }).judge, reviewerFor: () => 'plan-session:model-b' });
  w.review.stop();
  const options: ReviewOptions = { ...w.options, start: (id) => { started.push(id); } };
  const loops = [createReview(options)];
  const loop = () => loops[loops.length - 1] ?? w.review;
  const reads = (): readonly TaskRow[] => taskRows(w.h.store).filter((r) => r.mode === 'review').sort((a, b) => Number(a.id) - Number(b.id));
  const verdicts = () => w.h.seen.filter((e) => e.type === 'task.reviewed');
  const settle = async (): Promise<void> => { expect(await until(() => !loop().reviewing(w.id), WAIT_MS)).toBe(true); };
  const set = (id: string, patch: TaskPatch): void => { expect(w.h.store.updateTask(id, patch)).toEqual(ok(undefined)); };
  const close = async (): Promise<void> => { await loop().drain(); w.h.store.close(); };
  w.finish();
  expect(await until(() => started.length === 1, WAIT_MS)).toBe(true);
  const job = started[0] ?? '';
  return {
    ...w, set, started, reads, verdicts, settle, loop, job,
    pause: async (id = job): Promise<void> => {
      set(id, { state: 'paused', fromStates: ['queued', 'running'], summary: pausedOutcome(BY_YOU), heldBy: 'user' });
      w.h.bus.emit({ type: 'task.paused', taskId: id, why: BY_YOU, lift: `/resume ${id}` });
      // The wait was chosen: its word on the row is said where the pause is read, in place of the ending.
      expect(await until(() => w.h.seen.some((e) => e.type === 'task.alert' && e.detail.startsWith(`review waits for its reviewer #${id}: ${BY_YOU}`)), WAIT_MS)).toBe(true);
    },
    answer: (id = job, whole = true): void => {
      // From the user's pause, only their resume: it lifts the hold with the requeue (`task-stop.ts resumeAuthority`).
      set(id, { state: 'queued', fromStates: ['queued', 'running', 'paused'], lastAction: '', heldBy: '' });
      set(id, { workerId: 'reviewer', adapter: 'plan-session', model: 'model-b', report: JSON.stringify(whole ? emptyReport({ summary: 'read the change' }) : { kind: 'report', summary: 'read the change', notes: '{}' }) });
      reportDone(w.h, id);
    },
    fail: (id = job): void => {
      set(id, { state: 'failed', fromStates: ['queued', 'running', 'paused'], summary: 'the reviewer stopped' });
      w.h.bus.emit({ type: 'task.failed', taskId: id, message: 'the reviewer stopped' });
    },
    /** The next daemon on the same store: what the last one left is asked again, as `goOn` asks it. */
    restart: async (): Promise<readonly string[]> => {
      await loop().drain();
      const reread = afterRestart(w.h.store, w.h.bus, '', undefined).reread ?? [];
      const waits = joined.mock.calls.length, starts = started.length;
      loops.push(createReview(options));
      for (const id of reread) loop().recover(id);
      // Recovery joined the row, started its replay or published what the row says: past this, what it chose is made. With nothing to ask, only
      // the new loop's own start (a microtask) is left.
      if (reread.length > 0) expect(await until(() => joined.mock.calls.length > waits || started.length > starts || !loop().reviewing(w.id), WAIT_MS)).toBe(true);
      else await new Promise<void>((resolve) => { setImmediate(resolve); });
      return reread;
    },
    close,
    /** The task says it was not reviewed, and the case is over. */
    unreviewed: async (): Promise<void> => {
      expect(w.h.store.task(w.id)).toMatchObject({ value: { review: { state: 'failed' } } });
      await close();
    },
  };
};

/** A restart takes the task's review up, and it comes to its end. */
const takenUp = async (q: { readonly id: string; readonly restart: () => Promise<readonly string[]>; readonly settle: () => Promise<void> }): Promise<void> => {
  expect(await q.restart()).toEqual([q.id]);
  await q.settle();
};
/** A restart asks the review again: one more job started. */
const askedAgain = async (q: { readonly id: string; readonly restart: () => Promise<readonly string[]>; readonly started: readonly string[] }): Promise<void> => {
  expect(await q.restart()).toEqual([q.id]);
  expect(q.started).toHaveLength(2);
};
/** The one verdict is clean. */
const oneClean = (q: { readonly id: string; readonly verdicts: () => readonly unknown[] }): void => { expect(q.verdicts()).toMatchObject([{ taskId: q.id, blockers: 0 }]); };
/** The reviewed branch has a commit the review did not read. */
const movedOn = async (q: { readonly repo: string }): Promise<void> => {
  gitSync(q.repo, ['checkout', '-q', BRANCHED.branch]);
  await commitFiles(q.repo, { 'README.md': 'newer\n' }, 'newer work');
};

describe('a quick review the user pauses keeps its one reader', () => {
  it('waits through the pause with nothing started, and the resumed answer is the one verdict', async () => {
    const q = await quick();
    await q.pause();
    expect(q.reads().map((r) => [r.id, r.state])).toEqual([[q.job, 'paused']]);
    expect(q.loop().reviewing(q.id)).toBe(true);
    expect(q.h.seen.flatMap((e) => e.type === 'task.alert' ? [e.detail] : [])).toEqual([expect.stringContaining('review: quick'), `review waits for its reviewer #${q.job}: by you — /resume ${q.job} carries on`]);
    q.answer();
    await q.settle();
    oneClean(q);
    expect(q.started).toEqual([q.job]);
    await q.close();
  });

  it('a resumed answer that fails goes to one session', async () => {
    const q = await quick();
    await q.pause();
    q.fail();
    await q.settle();
    expect(q.started).toHaveLength(2);
    expect(q.verdicts()).toEqual([]);
    await q.close();
  });

  it.each(['worker', 'none'] as const)('across a restart the paused job (taken by: %s) starts nothing, then its resumed answer is the one verdict', async (by) => {
    const q = await quick();
    if (by === 'worker') startedJob(q.h.store, q.job);
    await q.pause();
    expect(await q.restart()).toEqual([q.id]);
    expect(q.reads().map((r) => [r.id, r.state])).toEqual([[q.job, 'paused']]);
    expect(await q.restart()).toEqual([q.id]);
    expect([q.started, q.loop().reviewing(q.id)]).toEqual([[q.job], true]);
    q.answer();
    await q.settle();
    expect(q.verdicts()).toHaveLength(1);
    expect(await q.restart()).toEqual([]);
    expect([q.started, q.verdicts().length]).toEqual([[q.job], 1]);
    await q.close();
  });

  it('a branch that moved during the pause gets no verdict from the old answer', async () => {
    const q = await quick();
    await q.pause();
    await q.restart();
    await movedOn(q);
    q.answer();
    await q.settle();
    expect(q.verdicts()).toEqual([]);
    expect(q.reads()).toHaveLength(1);
    await q.unreviewed();
  });

});

it('a waiting quick review whose task nobody asks again is ended by a restart, never started', async () => {
  const q = await quick();
  q.set(q.id, { dismissedAt: 1 });
  expect([await q.restart(), q.reads().map((r) => r.state), q.started]).toEqual([[], ['failed'], [q.job]]);
  await q.close();
});

describe('a quick review asked again that cannot answer goes to a session', () => {
  const left = async () => {
    const q = await quick();
    startedJob(q.h.store, q.job);
    await askedAgain(q);
    return { ...q, replay: q.started[1] ?? '' };
  };
  it.each(['failed', 'bad answer'] as const)('%s: one session, as the same failure goes live, and none again at the next restart', async (how) => {
    const q = await left();
    if (how === 'failed') q.fail(q.replay);
    else q.answer(q.replay, false);
    await q.settle();
    expect(q.started).toHaveLength(3);
    expect(q.reads().map((r) => r.state)).toEqual(['failed', how === 'failed' ? 'failed' : 'done', 'queued']);
    expect(q.reads().at(-1)?.shortRequest).toBeUndefined();
    expect([await q.restart(), q.started.length, q.verdicts().length]).toEqual([[], 3, 0]);
    await q.close();
  });

  it('waits through the user’s pause of the replay, and its resumed answer is the one verdict', async () => {
    const q = await left();
    await q.pause(q.replay);
    await q.restart();
    q.answer(q.replay);
    await q.settle();
    expect([q.started.length, q.verdicts().length]).toEqual([2, 1]);
    await q.close();
  });

  it('a spend refusal starts no session', async () => {
    const q = await left();
    const why = 'spend allowance unavailable: unreadable usage';
    q.set(q.replay, { state: 'paused', summary: pausedOutcome(why) });
    q.h.bus.emit({ type: 'task.paused', taskId: q.replay, why, lift: '' });
    await q.settle();
    expect(q.started).toHaveLength(2);
    await q.unreviewed();
  });

  it('a task no longer done starts no session', async () => {
    const q = await left();
    q.set(q.id, { state: 'merged' });
    q.fail(q.replay);
    await q.settle();
    expect(q.started).toHaveLength(2);
    await q.close();
  });
});

/** A review that found one must-fix, read by a short job or a session; each case says where the restart cut it. */
describe('a restart between a review’s answer and its verdict', () => {
  const MUST_FIX = { path: 'README.md', line: 2, severity: 'must-fix', claim: 'the line is misspelled' } as const;
  /** The reviewer's row as it answered, its `task.done` heard by whatever loop is on. */
  const said = (q: Awaited<ReturnType<typeof quick>>, findings: readonly (typeof MUST_FIX)[]): void => {
    q.set(q.job, { workerId: 'reviewer', adapter: 'plan-session', model: 'model-b', base: gitSync(q.repo, ['rev-parse', BRANCHED.branch]), report: JSON.stringify(emptyReport({ summary: 'read the change', confidence: 0.9, findings: [...findings] })) });
    reportDone(q.h, q.job);
  };
  /** A quick review drained, its must-fix in. */
  const answeredMustFix = async (depth: 'one-call' | 'session' = 'one-call'): ReturnType<typeof quick> => {
    const q = await quick(depth);
    await q.loop().drain();
    said(q, [MUST_FIX]);
    return q;
  };
  it.each(['one-call', 'session'] as const)('%s: a clean answer is published once from its row', async (depth) => {
    const q = await quick(depth);
    await q.loop().drain();
    said(q, []);
    await takenUp(q);
    expect(q.verdicts()).toMatchObject([{ blockers: 0, blocking: 0 }]);
    expect([await q.restart(), q.started]).toEqual([[], [q.job]]);
    await q.close();
  });

  it('asks the review again where the branch moved on meanwhile, and says nothing from the old answer', async () => {
    const q = await answeredMustFix();
    await movedOn(q);
    await askedAgain(q);
    expect(q.verdicts()).toEqual([]);
    q.answer(q.started[1]);
    await q.settle();
    oneClean(q);
    await q.close();
  });

  it.each([{ state: 'merged' }, { dismissedAt: 1 }] as const)('publishes nothing on a task since made %o', async (patch) => {
    const q = await answeredMustFix();
    q.set(q.id, patch);
    expect([await q.restart(), q.verdicts(), q.started]).toEqual([[], [], [q.job]]);
    await q.close();
  });

  const twoDaysOn = (): void => { const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 172_800_000); };
  const saidUnread = (q: Awaited<ReturnType<typeof quick>>): number => q.h.seen.filter((e) => e.type === 'task.alert' && e.detail.includes('over a day ago')).length;
  it('asks nothing by itself for work that finished over a day ago, and says once that nobody read it', async () => {
    const q = await quick();
    await q.loop().drain();
    twoDaysOn();
    expect([await q.restart(), await q.restart(), q.verdicts(), q.started]).toEqual([[], [], [], [q.job]]);
    expect([taskIn(q.h.store, q.id)?.review?.state, saidUnread(q)]).toEqual(['failed', 1]);
    await q.close();
  });

  it('reads an answer already saved however late, files its one fix and buys no other review', async () => {
    const q = await answeredMustFix();
    twoDaysOn();
    await takenUp(q);
    const [verdict, ...more] = q.verdicts();
    expect([more, q.started, saidUnread(q)]).toEqual([[], [q.job, verdict?.fixTaskId], 0]);
    expect(taskIn(q.h.store, verdict?.fixTaskId ?? '')).toMatchObject({ mode: 'implement', reviewOf: q.id });
    expect(JSON.stringify(verdict)).toContain(MUST_FIX.claim);
    await q.close();
  });

  it('ends a round the writer’s own session finished, however late, and buys no review', async () => {
    const q = await answeredMustFix();
    await takenUp(q);
    const before = [...q.started];
    const findings = [{ ...MUST_FIX, check: { file: 'spelled.test.sh', content: 'exit 1', run: 'sh spelled.test.sh' } }];
    q.set(q.id, { reviewFindings: JSON.stringify(findings) });
    q.h.bus.emit({ type: 'task.reviewed', taskId: q.id, reviewTaskId: q.job, adapter: 'plan-session', blockers: 1, blocking: 1, fixTaskId: '', inSession: true, findings });
    await q.loop().drain();
    q.finish();
    twoDaysOn();
    await takenUp(q);
    expect([q.started, saidUnread(q)]).toEqual([before, 0]);
    expect(before.filter((id) => taskIn(q.h.store, id)?.mode === 'review')).toEqual([q.job]);
    expect(taskIn(q.h.store, q.id)?.reviewFindings).not.toContain('"must-fix"');
    await q.close();
  });

  it('never calls a review unread that read an earlier finish of the same work', async () => {
    const q = await quick();
    await q.loop().drain();
    said(q, []);
    await takenUp(q);
    twoDaysOn();
    await q.loop().drain();
    reportDone(q.h, q.id);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 172_800_000);
    expect([await q.restart(), saidUnread(q), q.started]).toEqual([[], 0, [q.job]]);
    expect(taskIn(q.h.store, q.id)?.review?.state).not.toBe('failed');
    await q.close();
  });

  it('a diff that cannot be read is said once, and nothing is started', async () => {
    const q = await answeredMustFix();
    vi.spyOn(branchDiff, 'reviewChanges').mockResolvedValue(err('saved commit unavailable'));
    await takenUp(q);
    expect(taskIn(q.h.store, q.id)?.lastAction).toContain('cannot read the diff: saved commit unavailable');
    expect([await q.restart(), q.started, q.verdicts()]).toEqual([[], [q.job], []]);
    await q.unreviewed();
  });

  it('an empty diff ends as a finished task with nothing to read does, once', async () => {
    const q = await answeredMustFix();
    gitSync(q.repo, ['checkout', '-q', BRANCHED.branch]);
    gitSync(q.repo, ['revert', '--no-edit', 'HEAD']);
    await takenUp(q);
    expect(q.h.seen.flatMap((e) => e.type === 'task.unreviewed' ? [e.why] : [])).toEqual(['unchanged']);
    expect([await q.restart(), q.started, q.verdicts()]).toEqual([[], [q.job], []]);
    await q.close();
  });
});
