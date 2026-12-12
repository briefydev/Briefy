// The window between a task's finish and its review's verdict (play-test, 2026-09-30): task #1 merged, and seconds
// later its review found two must-fix. While the review is out it holds the task — `/merge` refuses — and it lets
// go, and says so, once its verdict is in.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { branchedRepo, BRANCHED, commitFiles, gitSync, until } from '../workers/fixture.js';
import { filedTask, judgeSaying, recordedHarness, reportDone } from './fixture.js';
import { createReview, type ReviewOptions } from './review.js';
import { mergeTask } from './results.js';
import { createFlight } from './review-flight.js';
import type { OwnCallsWord } from '../core/config.js';
import { reviewFixtureOptions } from './own-calls-fixture.js';
import { taskIn, taskRows, type TaskPatch, type TaskRow } from '../memory/store.js';
import { pausedOutcome } from './legs.js';
import { afterRestart } from './restart.js';
import { startedJob } from './review-fixture.js';
import { emptyReport } from '../workers/report.js';
import { BY_YOU } from '../tools/types.js';
import * as reviewerAnswer from './reviewer-answer.js';
import * as branchDiff from './branch-diff.js';
import * as checks from './checks.js';

const WAIT_MS = 10_000;

/** A done task on its branch, and a review of it whose judge and reviewer each case sets; `finish` says it is done. */
const reviewed = async (o: { readonly judge: NonNullable<ReviewOptions['judge']>; readonly reviewerFor?: ReviewOptions['reviewerFor']; readonly rungs?: NonNullable<ReviewOptions['rungs']>; readonly ownCalls?: OwnCallsWord }) => {
  const h = recordedHarness();
  const { repo, base } = await branchedRepo(BRANCHED);
  const id = filedTask(h, 'add the line to the README', { branch: BRANCHED.branch, base, state: 'done', adapter: 'vendor-cli', model: 'model-a', summary: 'done' });
  const let_go: string[] = [];
  const options: ReviewOptions = { ...reviewFixtureOptions({ store: h.store, bus: h.bus, repo }, o.ownCalls), start: () => undefined, reviewerFor: o.reviewerFor ?? (() => ''), judge: o.judge, rungs: o.rungs ?? (() => [{ name: 'plan-session:model-b', ask: () => new Promise(() => undefined) }]), settled: (taskId) => let_go.push(taskId) };
  const review = createReview(options);
  const finish = (): void => {
    h.bus.emit({ type: 'task.done', taskId: id, summary: 'done', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: BRANCHED.branch, firstDone: false, reviewOf: null });
  };
  return { h, repo, id, review, let_go, finish, options };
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
    let answer: (r: Result<string, string>) => void = () => undefined;
    const asked = new Promise<Result<string, string>>((resolve) => { answer = resolve; });
    const { h, repo, id, review, let_go, finish } = await reviewed({ judge: judgeSaying({ depth: 'one-call' }).judge, rungs: () => [{ name: 'plan-session:model-b', ask: () => asked }] });
    finish();
    expect(review.reviewing(id)).toBe(true);
    const refused = await mergeTask({ store: h.store, bus: h.bus, reviewing: review.reviewing }, repo, id, { auto: true });
    expect(refused.ok ? '' : refused.error).toContain('still being reviewed');
    answer(ok('{"findings":[]}'));
    expect(await until(() => let_go.length === 1, WAIT_MS)).toBe(true);
    const drain = review.drain();
    expect(review.drain()).toBe(drain);
    expect(await review.review(id)).toEqual({ ok: false, error: 'the review loop is stopped' });
    expect(review.recover(id)).toEqual({ ok: false, error: 'the review loop is stopped' });
    expect(review.resumeFiled(id)).toBeNull();
    await drain;
    expect(let_go).toEqual([id]);
    expect(review.reviewing(id)).toBe(false);
    expect(h.seen.some((e) => e.type === 'task.reviewed' && e.taskId === id)).toBe(true);
    h.store.close();
  });

  // Main's full CI, 2026-11-17: with own calls on, the road waits on its reviewer job (`review-session.ts inSession`), whose
  // run a stopping daemon leaves as it stands for the next boot — so the drain waited on it for good, and so did the stop.
  // Here the job is filed and never run: stopped, the road lets go with no answer, and files no review in its place.
  it('a road waiting on its reviewer job lets go when the review stops, and files nothing in its place', async () => {
    const { h, id, review, let_go, finish } = await reviewed({ judge: judgeSaying({ depth: 'one-call' }).judge, reviewerFor: () => 'plan-session:model-b', ownCalls: 'on' });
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
    const w = await reviewed({ judge: judgeSaying({ depth: 'one-call' }).judge, reviewerFor: () => 'plan-session:model-b', ownCalls: 'on' });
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
      expect(recovered.recover(w.id).ok).toBe(true);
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
  const w = await reviewed({ judge: judgeSaying({ depth }).judge, reviewerFor: () => 'plan-session:model-b', ownCalls: 'on' });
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
      set(id, { state: 'paused', fromStates: ['queued', 'running'], summary: pausedOutcome(BY_YOU) });
      w.h.bus.emit({ type: 'task.paused', taskId: id, why: BY_YOU, lift: `/resume ${id}` });
      // The wait was chosen: its word on the row is said where the pause is read, in place of the ending.
      expect(await until(() => w.h.seen.some((e) => e.type === 'task.alert' && e.detail.startsWith(`review waits for its reviewer #${id}: ${BY_YOU}`)), WAIT_MS)).toBe(true);
    },
    answer: (id = job, whole = true): void => {
      set(id, { state: 'queued', fromStates: ['queued', 'running', 'paused'], lastAction: '' });
      set(id, { workerId: 'reviewer', adapter: 'plan-session', model: 'model-b', report: JSON.stringify(whole ? emptyReport({ summary: 'read the change' }) : { kind: 'report', summary: 'read the change', notes: '{}' }) });
      reportDone(w.h, id);
    },
    fail: (id = job): void => {
      set(id, { state: 'failed', fromStates: ['queued', 'running', 'paused'], summary: 'the reviewer stopped' });
      w.h.bus.emit({ type: 'task.failed', taskId: id, message: 'the reviewer stopped' });
    },
    /** The next daemon on the same store: what the last one left is asked again, as `goOn` asks it. */
    restart: async (): Promise<readonly unknown[]> => {
      await loop().drain();
      const reread = afterRestart(w.h.store, w.h.bus, '', undefined).reread ?? [];
      const waits = joined.mock.calls.length, starts = started.length;
      loops.push(createReview(options));
      for (const request of reread) expect(loop().recover(request).ok).toBe(true);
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
const takenUp = async (q: { readonly id: string; readonly restart: () => Promise<readonly unknown[]>; readonly settle: () => Promise<void> }): Promise<void> => {
  expect(await q.restart()).toEqual([q.id]);
  await q.settle();
};
/** The reviewed branch has a commit the review did not read. */
const movedOn = async (q: { readonly repo: string }): Promise<void> => {
  gitSync(q.repo, ['checkout', '-q', BRANCHED.branch]);
  await commitFiles(q.repo, { 'README.md': 'newer\n' }, 'newer work');
};

describe('a quick review the owner pauses keeps its one reader', () => {
  it('waits through the pause with nothing started, and the resumed answer is the one verdict', async () => {
    const q = await quick();
    await q.pause();
    expect(q.reads().map((r) => [r.id, r.state])).toEqual([[q.job, 'paused']]);
    expect(q.loop().reviewing(q.id)).toBe(true);
    expect(q.h.seen.flatMap((e) => e.type === 'task.alert' ? [e.detail] : [])).toEqual([expect.stringContaining('review: quick'), `review waits for its reviewer #${q.job}: by you — /resume ${q.job} carries on`]);
    q.answer();
    await q.settle();
    expect(q.verdicts()).toMatchObject([{ taskId: q.id, blockers: 0 }]);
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

  it.each([['cannot be read', err('saved commit unavailable')], ['is empty', ok([])]] as const)('a diff that %s says nothing of a review you paused, at any boot', async (_how, diff) => {
    const q = await quick();
    await q.pause();
    vi.spyOn(branchDiff, 'reviewChanges').mockResolvedValue(diff);
    const before = taskIn(q.h.store, q.id), said = (): number => q.h.seen.filter((e) => e.type === 'task.unreviewed' || (e.type === 'task.alert' && e.taskId === q.id && e.detail.includes('lost'))).length;
    const heard = said();
    for (let boot = 0; boot < 2; boot += 1) { await q.restart(); await q.settle(); }
    expect([said(), taskIn(q.h.store, q.id)?.review, taskIn(q.h.store, q.job)?.state]).toEqual([heard, before?.review, 'paused']);
    await q.close();
  });

  it('publishes nothing a second time where the task was reviewed since the paused job was filed', async () => {
    const q = await quick();
    await q.pause();
    await q.restart();
    expect(q.h.store.appendEvent({ type: 'task.reviewed', taskId: q.id, reviewTaskId: '', adapter: 'plan-session:model-b', blockers: 0, blocking: 0, fixTaskId: '', findings: [], seq: q.h.store.lastSeq() + 1, repo: q.repo, at: Date.now() }).ok).toBe(true);
    q.answer();
    await q.settle();
    expect([q.verdicts().length, q.reads().length]).toEqual([0, 1]);
    await q.close();
  });
});

describe('a replayed quick review that cannot answer goes to a session', () => {
  const left = async () => {
    const q = await quick();
    startedJob(q.h.store, q.job);
    expect(await q.restart()).toEqual([q.id]);
    expect(q.started).toHaveLength(2);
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

  it('waits through the owner’s pause of the replay, and its resumed answer is the one verdict', async () => {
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
  const FIXED = { blockers: 1, blocking: 1 };
  /** The reviewer's row as it answered, its `task.done` heard by whatever loop is on. */
  const said = (q: Awaited<ReturnType<typeof quick>>, findings: readonly (typeof MUST_FIX)[]): void => {
    q.set(q.job, { workerId: 'reviewer', adapter: 'plan-session', model: 'model-b', base: gitSync(q.repo, ['rev-parse', BRANCHED.branch]), report: JSON.stringify(emptyReport({ summary: 'read the change', confidence: 0.9, findings: [...findings] })) });
    reportDone(q.h, q.job);
  };
  /** No test shows the must-fix and none calls it an opinion, so it stands. */
  const proved = (q: Awaited<ReturnType<typeof quick>>, id: string): void => {
    q.set(id, { workerId: 'reviewer', adapter: 'plan-session', model: 'model-b', report: JSON.stringify({ kind: 'report', summary: 'no test', notes: '{"tests":[]}' }) });
    reportDone(q.h, id);
  };
  const provers = (q: Awaited<ReturnType<typeof quick>>): readonly TaskRow[] => q.reads().filter((r) => r.inputState?.answer === 'notes');
  /** A quick review drained, its must-fix in. */
  const answeredMustFix = async (): ReturnType<typeof quick> => {
    const q = await quick();
    await q.loop().drain();
    said(q, [MUST_FIX]);
    return q;
  };
  const proving = async (depth: 'one-call' | 'session') => {
    const q = await quick(depth);
    said(q, [MUST_FIX]);
    expect(await until(() => provers(q).length === 1, WAIT_MS)).toBe(true);
    return { ...q, prover: provers(q)[0]?.id ?? '' };
  };
  /** One verdict with the must-fix, one fix, and nothing left to publish at the next boot. */
  const published = async (q: Awaited<ReturnType<typeof quick>>, asked: number): Promise<void> => {
    await q.settle();
    expect(q.verdicts()).toMatchObject([FIXED]);
    expect([q.reads().length, q.started.length]).toEqual([asked, asked + 1]);
    expect([await q.restart(), q.verdicts().length]).toEqual([[], 1]);
    await q.close();
  };
  const alerts = (q: Awaited<ReturnType<typeof quick>>): readonly string[] => q.h.seen.flatMap((e) => e.type === 'task.alert' && e.detail.startsWith('short job recovery') ? [e.detail] : []);

  it.each(['one-call', 'session'] as const)('%s: a kept prover is awaited, and its answer ends the one verdict', async (depth) => {
    const q = await proving(depth);
    expect(await q.restart()).toEqual([q.id]);
    expect(await q.restart()).toEqual([q.id]);
    expect([q.loop().reviewing(q.id), alerts(q), provers(q).map((r) => [r.id, r.state])]).toEqual([true, [], [[q.prover, 'queued']]]);
    proved(q, q.prover);
    await published(q, 2);
  });

  it('a cut prover is asked again, through a second restart, and the reviewer is not', async () => {
    const q = await proving('one-call');
    startedJob(q.h.store, q.prover);
    expect(await q.restart()).toEqual([q.id]);
    expect(await until(() => provers(q).length === 2, WAIT_MS)).toBe(true);
    const again = provers(q).at(-1)?.id ?? '';
    startedJob(q.h.store, again);
    expect(await q.restart()).toEqual([q.id]);
    expect(await until(() => provers(q).length === 3, WAIT_MS)).toBe(true);
    const last = provers(q).at(-1)?.id ?? '';
    proved(q, last);
    await published(q, 4);
  });

  it.each(['one-call', 'session'] as const)('%s: a prover that had answered is read, and no model is asked', async (depth) => {
    const q = await proving(depth);
    await q.loop().drain();
    proved(q, q.prover);
    expect(await q.restart()).toEqual([q.id]);
    await published(q, 2);
  });

  it.each(['one-call', 'session'] as const)('%s: a clean answer is published once from its row', async (depth) => {
    const q = await quick(depth);
    await q.loop().drain();
    said(q, []);
    await takenUp(q);
    expect(q.verdicts()).toMatchObject([{ blockers: 0, blocking: 0 }]);
    expect([await q.restart(), q.started]).toEqual([[], [q.job]]);
    await q.close();
  });

  it('says the work was not reviewed where its branch moved on meanwhile', async () => {
    const q = await proving('one-call');
    await q.loop().drain();
    await movedOn(q);
    proved(q, q.prover);
    await q.restart();
    await q.settle();
    expect([q.verdicts(), await q.restart()]).toEqual([[], []]);
    await q.unreviewed();
  });

  it.each([{ state: 'merged' }, { dismissedAt: 1 }] as const)('publishes nothing on a task since made %o', async (patch) => {
    const q = await answeredMustFix();
    q.set(q.id, patch);
    expect([await q.restart(), q.verdicts(), q.started]).toEqual([[], [], [q.job]]);
    await q.close();
  });

  it('publishes nothing from an answer a newer finish of the task came after, and asks nothing again', async () => {
    const q = await answeredMustFix();
    q.finish();
    expect([await q.restart(), q.verdicts()]).toEqual([[], []]);
    expect(q.loop().recover(q.id).ok).toBe(true);
    await q.settle();
    expect(q.started).toEqual([q.job]);
    await q.close();
  });

  const details = (q: Awaited<ReturnType<typeof quick>>, start: string): readonly string[] => q.h.seen.flatMap((e) => e.type === 'task.alert' && e.detail.startsWith(start) ? [e.detail] : []);
  /** Said once on the row with the command that asks again, held from the merge, and nothing started or published. */
  const lost = async (q: Awaited<ReturnType<typeof quick>>, why: string): Promise<void> => {
    const started = [...q.started];
    await takenUp(q);
    expect(details(q, 'review: lost')).toEqual([expect.stringContaining(why)]);
    const row = taskRows(q.h.store).find((r) => r.id === q.id);
    expect(row?.state).toBe('done');
    expect(row?.lastAction).toContain(`/review ${q.id} again`);
    expect([await q.restart(), q.started, q.verdicts(), details(q, 'review: lost').length, alerts(q)]).toEqual([[], started, [], 1, []]);
    expect(q.reads().filter((r) => ['queued', 'running'].includes(r.state))).toEqual([]);
    await q.unreviewed();
  };
  const LATER_MS = 172_800_000;
  it.each(['one-call', 'session'] as const)('%s: an answer of two days ago starts nothing and says its review was lost', async (depth) => {
    const q = await proving(depth);
    await q.loop().drain();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + LATER_MS);
    await lost(q, 'over a day ago');
  });

  it.each(['one-call', 'session'] as const)('%s: work whose change its landing branch already holds starts nothing and says so', async (depth) => {
    const q = await proving(depth);
    await q.loop().drain();
    gitSync(q.repo, ['merge', '-q', '--squash', BRANCHED.branch]);
    gitSync(q.repo, ['commit', '-q', '-m', 'the same change by another road']);
    await lost(q, 'already holds this change');
  });

  it('a diff that cannot be read is said once', async () => {
    const q = await answeredMustFix();
    vi.spyOn(branchDiff, 'reviewChanges').mockResolvedValue(err('saved commit unavailable'));
    await lost(q, 'cannot read the diff: saved commit unavailable');
  });

  it('an empty diff ends as a finished task with nothing to read does, once', async () => {
    const q = await answeredMustFix();
    vi.spyOn(branchDiff, 'reviewChanges').mockResolvedValue(ok([]));
    await takenUp(q);
    expect(q.h.seen.flatMap((e) => e.type === 'task.unreviewed' ? [e.why] : [])).toEqual(['unchanged']);
    expect([await q.restart(), q.started, q.verdicts()]).toEqual([[], [q.job], []]);
    await q.close();
  });

  /** An update that words what a prover reads in another way. */
  const reworded = (): void => { vi.spyOn(checks, 'declaredChecks').mockResolvedValue({ checks: [{ name: 'new wording', run: 'true' }], source: 'declared', note: '' }); };
  it('a kept prover is read under the words it was filed with after an update changed them', async () => {
    const q = await proving('one-call');
    reworded();
    await q.restart();
    proved(q, q.prover);
    await published(q, 2);
  });

  it('a cut prover is asked again in the words it was filed with, and leaves nothing behind', async () => {
    const q = await proving('one-call');
    startedJob(q.h.store, q.prover);
    reworded();
    await q.restart();
    expect(await until(() => provers(q).length === 2, WAIT_MS)).toBe(true);
    expect(new Set(provers(q).map((r) => r.originalRequest)).size).toBe(1);
    proved(q, provers(q).at(-1)?.id ?? '');
    await published(q, 3);
  });

  it.each(['cut', 'kept'] as const)('a %s prover of a task settled meanwhile is ended without an alert or a start', async (how) => {
    const q = await proving('one-call');
    if (how === 'cut') startedJob(q.h.store, q.prover);
    await q.loop().drain();
    q.finish();
    const started = [...q.started];
    await takenUp(q);
    expect([await q.restart(), alerts(q), q.started, provers(q).map((r) => r.state)]).toEqual([[], [], started, ['failed']]);
    await q.close();
  });
});
