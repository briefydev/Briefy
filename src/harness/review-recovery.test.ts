import { afterEach, describe, expect, it, vi } from 'vitest';
import { filedTask, freshStore, recording } from './fixture.js';
import { endLeftShortJobs, fileReviewTask, reviewerAsk, reviewerOutput, type ReviewerJob } from './review-session.js';
import { z } from 'zod';
import { legacyAsk, recoverReviews, replayDetached, replayFindings, recheckInput, savedReview } from './review-recovery.js';
import { reviewWork, startWithChanges } from './review-size.js';
import { ownerPaused } from './park.js';
import { afterRestart, goOn } from './restart.js';
import { requestIn, untaken } from './job-request.js';
import { err, ok } from '../core/result.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { reviewerHarness, startedJob as started } from './review-fixture.js';
import { createFlight } from './review-flight.js';
import { ASKED_AGAIN, pendingJob, type JobInput } from '../memory/short-jobs.js';
import { recheckFix, shownFirst } from './recheck.js';
import * as results from './results.js';
import { pausedOutcome } from './legs.js';

afterEach(() => { vi.restoreAllMocks(); });
const FOUND = { path: 'src/a.ts', line: 2, severity: 'nit', claim: 'saved finding' };
const BRIEF = 'Re-check the saved fix.\n\nThe diff:\n+original evidence\n\nThis is a short reviewer job. Read only the supplied evidence.';
const row = (store: Store, id: string): TaskRow => {
  const saved = taskIn(store, id);
  if (saved === undefined) throw new Error(`missing task ${id}`);
  return saved;
};
const save = (job: ReviewerJob & Required<Pick<ReviewerJob, 'session'>>, of?: TaskRow, inputState: JobInput = {}, brief = BRIEF): string => {
  const filed = fileReviewTask({ ...job.session, start: () => undefined }, brief, 'review', {
    ...(of === undefined ? {} : { of }), inputState, persist: true, against: 'writer-cli:model-a',
  });
  if (!filed.ok) throw new Error(filed.error);
  return filed.value;
};
const recovery = (job: ReviewerJob & Required<Pick<ReviewerJob, 'session'>>) => {
  const flight = createFlight();
  const roads: Promise<void>[] = [];
  const d = {
    ...job.session, repo: '', active: new Set<string>(),
    fly: (ids: readonly string[], road: () => Promise<void>) => { flight.fly(ids, () => { const work = road(); roads.push(work); return work; }); },
    review: vi.fn((_of: TaskRow, jobs: readonly TaskRow[]) => replayFindings(job, jobs).then(() => undefined)),
    recheck: vi.fn((_fix: TaskRow, _of: TaskRow, jobs: readonly TaskRow[]) => replayFindings(job, jobs).then(() => undefined)),
    detached: (jobs: readonly TaskRow[]) => replayDetached(job, jobs), legacy: vi.fn(() => Promise.resolve('')), session: vi.fn(() => Promise.resolve()), reviewing: flight.reviewing,
  };
  return {
    d, flight, drain: () => Promise.all(roads),
    run: async (request: Parameters<typeof recoverReviews>[1]) => {
      expect(recoverReviews(d, request).ok).toBe(true);
      await Promise.all(roads);
    },
  };
};
/** The answers each recovered review replays, in the order they arrive. */
const replayed = (rec: ReturnType<typeof recovery>, job: ReviewerJob & Required<Pick<ReviewerJob, 'session'>>): unknown[] => {
  const answers: unknown[] = [];
  rec.d.review.mockImplementation(async (_of, jobs) => { answers.push(await replayFindings(job, jobs)); });
  return answers;
};

describe('review recovery dispatch', () => {
  it('returns a saved spend refusal without starting a replacement or waiting again', async () => {
    const r = reviewerHarness({ word: 'on', answer: JSON.stringify({ findings: [FOUND] }) });
    const id = save(r.job), why = 'spend allowance unavailable: native usage is incomplete';
    r.h.store.updateTask(id, { state: 'paused', summary: pausedOutcome(why) });
    const answer = await reviewerAsk({ ...r.job, replay: row(r.h.store, id) }, null, BRIEF, 100);
    expect(answer).toEqual(err(`review refused: reviewer #${id} could not run — ${why}`));
    expect(r.starts).toHaveLength(0);
    expect(r.h.store.tasks()).toMatchObject({ value: [{ id, state: 'paused' }] });
    expect(row(r.h.store, id).replacementId).toBeUndefined();
    const refused = vi.fn(), publish = vi.fn(() => Promise.resolve());
    const recover = savedReview({ store: r.h.store, bus: r.h.bus, jobFor: () => r.job, publish, check: () => Promise.resolve(ok(true)), missed: refused });
    await recover(row(r.h.store, id), [row(r.h.store, id)]);
    expect(refused).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id }), `review refused: reviewer #${id} could not run — ${why}`);
    expect(publish).not.toHaveBeenCalled(); expect(r.starts).toHaveLength(0);
  });
  // 2026-12-04: a quick review asked while the checks ran (`review-early.ts`), cut by a restart, is never a verdict.
  it('never publishes a saved answer for a task the restart left unfinished, and marks its job asked again', async () => {
    const r = reviewerHarness({ word: 'on', answer: JSON.stringify({ findings: [FOUND] }) });
    const target = filedTask(r.h, 'early handoff', { state: 'running', branch: 'b', base: 'task-base' });
    const id = save(r.job, row(r.h.store, target), { base: 'saved-base', head: 'saved-head', answer: 'findings' });
    started(r.h.store, id);
    afterRestart(r.h.store, r.h.bus, '', undefined);
    expect(row(r.h.store, target).state).toBe('paused');
    const publish = vi.fn(() => Promise.resolve()), check = vi.fn(() => Promise.resolve(ok(true)));
    await savedReview({ store: r.h.store, bus: r.h.bus, jobFor: () => r.job, publish, check, missed: vi.fn() })(row(r.h.store, target), [row(r.h.store, id)]);
    expect(publish).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
    expect(row(r.h.store, id).summary).toBe(ASKED_AGAIN);
  });
  it.each([['running', 'failed'], ['done', 'queued']] as const)('at boot, an untaken quick review for a task left %s ends as %s', (state, ends) => {
    const r = reviewerHarness({ word: 'on', answer: JSON.stringify({ findings: [FOUND] }) });
    const target = filedTask(r.h, 'early handoff', { state, branch: 'b', base: 'task-base' });
    const id = save(r.job, row(r.h.store, target), { base: 'saved-base', head: 'saved-head', answer: 'findings' });
    expect(untaken(row(r.h.store, id))).toBe(true);
    endLeftShortJobs(r.h.store, r.h.bus);
    expect(row(r.h.store, id).state).toBe(ends);
  });
  it.each([true, false])('checks the saved immutable diff before replaying a review (changed: %s)', async (changed) => {
    const r = reviewerHarness({ word: 'on', answer: JSON.stringify({ findings: [FOUND] }) });
    const target = filedTask(r.h, 'blocked handoff', { state: 'done', branch: 'advanced-branch', base: 'task-base' });
    const id = save(r.job, row(r.h.store, target), { base: 'saved-base', head: 'saved-head', answer: 'findings' });
    started(r.h.store, id);
    afterRestart(r.h.store, r.h.bus, '', undefined);
    const git = vi.spyOn(results, 'git').mockImplementation((_repo, args) => Promise.resolve(ok(args[0] === 'rev-parse' ? 'saved-base\nsaved-head' : changed ? '0\t0\tsrc/a.ts\0' : '')));
    const publish = vi.fn(() => Promise.resolve());
    const replay = savedReview({ store: r.h.store, bus: r.h.bus, jobFor: () => r.job, publish, check: (task, input) => reviewWork({ ...r.h, repo: '' }, task, input), missed: vi.fn() });
    await replay(row(r.h.store, target), [row(r.h.store, id)]);
    expect(git.mock.calls.map(([, args]) => args)).toContainEqual(['rev-parse', 'saved-base', 'saved-head']);
    expect(r.starts.map((s) => s.from)).toEqual(changed ? ['saved-head'] : []);
    expect(publish.mock.calls).toHaveLength(changed ? 1 : 0);
    if (!changed) expect(row(r.h.store, target).lastAction).toBe('review: none · no changes to review');
  });

  it('holds legacy recovery to the actual diff and reports unreadable saved ranges', async () => {
    const r = reviewerHarness({ word: 'on', answer: '{}' });
    const id = filedTask(r.h, 'blocked handoff', { state: 'done', branch: 'handoff', base: 'base' });
    const start = vi.fn(() => ok('started'));
    const git = vi.spyOn(results, 'git').mockImplementation((_repo, args) => Promise.resolve(ok(args[0] === 'rev-parse' ? 'base\nhandoff' : '')));
    const ask = legacyAsk({ store: r.h.store, repo: '', recheck: vi.fn(() => Promise.resolve('')), start: (task) => startWithChanges({ ...r.h, repo: '' }, task, start) });
    expect(await ask(id, [])).toBe('');
    expect(start.mock.calls).toEqual([]);
    expect(row(r.h.store, id).lastAction).toBe('review: none · no changes to review');
    git.mockResolvedValue(err('saved commit unavailable'));
    const replay = savedReview({ store: r.h.store, bus: r.h.bus, jobFor: () => r.job, publish: () => Promise.resolve(), check: (task, input) => reviewWork({ ...r.h, repo: '' }, task, input), missed: vi.fn() });
    const job = save(r.job, row(r.h.store, id), { base: 'base', head: 'handoff' });
    await replay(row(r.h.store, id), [row(r.h.store, job)]);
    expect(row(r.h.store, id)).toMatchObject({ review: { state: 'failed' } });
    expect(row(r.h.store, id).lastAction).toContain('cannot read the diff: saved commit unavailable');
    expect(r.starts).toEqual([]);
    const reads = git.mock.calls.length;
    expect(await reviewWork({ ...r.h, repo: '' }, row(r.h.store, id), { base: 'base', head: '--help' })).toEqual(err('the saved review has no immutable diff range'));
    expect(git).toHaveBeenCalledTimes(reads);
  });

  it('replays the exact fix request at its immutable head and holds both tasks until it answers', async () => {
    const r = reviewerHarness({ word: 'off', answer: JSON.stringify({ findings: [FOUND] }) });
    const { store, bus } = r.h;
    const target = filedTask(r.h, 'original task', { state: 'done', reviewFindings: '[]' });
    const fix = filedTask(r.h, 'its fix', { state: 'done', reviewOf: target, branch: 'original-fix', base: 'fork' });
    const id = save(r.job, row(store, fix), { head: 'immutable-fix', answer: 'findings' });
    started(store, id);
    store.updateTask(fix, { branch: 'different-fix', base: 'later-fork' });
    const cut = afterRestart(store, bus, '', undefined);
    const rec = recovery(r.job);
    goOn(cut, { ...rec.d, updated: [], dial: () => 'manual', resume: () => Promise.resolve(), review: (request) => recoverReviews(rec.d, request) });
    expect(rec.flight.reviewing(target)).toBe(true);
    expect(rec.flight.reviewing(fix)).toBe(true);
    await rec.drain();
    expect(rec.d.recheck).toHaveBeenCalledWith(expect.objectContaining({ id: fix }), expect.objectContaining({ id: target }), [expect.objectContaining({ id })]);
    expect(rec.d.legacy).not.toHaveBeenCalled();
    expect(r.asked).toEqual([]);
    expect(r.starts.map((s) => [s.line, s.from])).toEqual([[BRIEF, 'immutable-fix']]);
    const replacement = row(store, id).replacementId;
    if (replacement === undefined) throw new Error('replacement was not linked');
    expect(requestIn(row(store, replacement))).toEqual(requestIn(row(store, id)));
    expect(rec.flight.reviewing(target)).toBe(false);
  });

  it('combines completed batch siblings with replayed parts before returning a verdict', async () => {
    const check = { file: 'proof/caller.test.js', content: 'assert.equal(caller("a=b"), "b");', run: 'node --test proof/caller.test.js' };
    const r = reviewerHarness({ word: 'on', answer: JSON.stringify({ findings: [FOUND], review_check: check }) });
    const target = filedTask(r.h, 'review the whole change', { state: 'done' });
    const input = { batchId: 'one-change', batchSize: 2, answer: 'findings', head: 'original-head' } as const;
    const first = save(r.job, row(r.h.store, target), input, BRIEF.replace('saved fix', 'part one'));
    const second = save(r.job, row(r.h.store, target), input, BRIEF.replace('saved fix', 'part two'));
    started(r.h.store, second);
    r.job.session.start(first, row(r.h.store, first).brief, 'review', { against: 'writer-cli:model-a' });
    afterRestart(r.h.store, r.h.bus, '', undefined);
    const rec = recovery(r.job);
    const answers = replayed(rec, r.job);
    await rec.run(target);
    expect(rec.d.review).toHaveBeenCalledTimes(1);
    expect(answers).toEqual([ok({ findings: [FOUND, FOUND], by: 'review-cli:model-b', check })]);
    expect(r.starts.map((s) => s.id)).toEqual([first, row(r.h.store, second).replacementId]);
  });

  it.each(['notes', 'summary', 'earlier'] as const)('replays a targetless request with its answer in %s, keeping its name and original head', async (answerIn) => {
    const r = reviewerHarness({ word: 'on', answerIn, answer: '{"tests":[]}' });
    const job = { ...r.job, inputState: { head: 'first-head' } };
    const name = 'Prove PR #7 · Fix the login';
    const original = reviewerAsk({ ...job, name, onFiled: (id) => { started(r.h.store, id); }, session: { ...r.job.session, start: () => undefined } }, null, 'Write proof tests', 100);
    void original;
    const rec = recovery(r.job);
    const cut = afterRestart(r.h.store, r.h.bus, '', undefined);
    for (const request of cut.reread ?? []) expect(recoverReviews(rec.d, request).ok).toBe(true);
    await rec.drain();
    // Goal g214's judge: the row replayDetached files went by its prompt, its saved name lost.
    const replacement = r.starts[0]?.id ?? '';
    expect([row(r.h.store, replacement).name, r.h.seen.flatMap((e) => e.type === 'task.renamed' && e.taskId === replacement ? [e.name] : [])]).toEqual([name, [name]]);
    const read = async (job: ReviewerJob) => {
      const answer = await reviewerAsk(job, null, 'Write proof tests', 100);
      expect(answer.ok && answer.value.by).toBe('review-cli:model-b');
      expect(reviewerOutput(answer, z.object({ tests: z.array(z.unknown()) }), { strict: true, invalid: 'lost the saved JSON' })).toEqual({ tests: [] });
    };
    await read(job);
    expect(r.starts).toHaveLength(1);
    await read({ ...job, inputState: { head: 'second-head' } });
    expect(r.starts.map((s) => row(r.h.store, s.id).inputState?.head)).toEqual(['first-head', 'second-head']);
  });

  // Ten stored verdicts (27 Oct to 8 Nov) filed what the re-check had called fixed as still standing, and dropped its new
  // must-fix, where only its proof failed: #4323 kept the fixed one and #4331's two new ones were nowhere.
  const UNMADE = 'proof writer answered something other than tests';
  it.each([
    { proof: '{"tests":[]}', then: 'nothing', stands: 'said', why: '', head: 'fix-head', rootHead: 'target-head' },
    { proof: '{}', then: 'nothing', stands: 'said', why: UNMADE, head: 'fix-head', rootHead: 'fix-head' },
    // Held by its spend, not failed: its row is asked again at the next boot, on the head it was asked of.
    { proof: 'held', then: 'nothing', stands: 'had', why: 'proof writer: review refused: reviewer #ID could not run — — held: the request’s allowance is spent', head: '', rootHead: undefined, held: true },
    { proof: 'limit', then: 'nothing', stands: 'said', why: 'proof writer: the prover hit its limit', head: 'fix-head', rootHead: 'fix-head' },
    { proof: '{}', then: 'stopped', stands: 'had', why: 'the review loop or owner changed', head: '', rootHead: undefined },
    { proof: '{}', then: 'moved', stands: 'had', why: 'the branch changed after this review was requested; its answer cannot clear the newer work', head: '', rootHead: undefined },
  ])('rejoins a completed re-check and replays its interrupted proof: $proof, then $then', async ({ proof: proofAnswer, then, stands, why, head, rootHead, held }) => {
    const blocker = { ...FOUND, severity: 'must-fix' }, added = { ...blocker, path: 'src/b.ts', claim: 'the fix drops an input' };
    let asked = false;
    const r = reviewerHarness({ word: 'off', answer: (prompt) => {
      if (!prompt.startsWith('Original proof')) return JSON.stringify({ findings: [added] });
      asked = true;
      if (proofAnswer === 'held') r.h.bus.emit({ type: 'task.paused', taskId: r.starts.at(-1)?.id ?? '', why: '— held: the request’s allowance is spent', lift: '/resume' });
      if (proofAnswer === 'limit') throw new Error('the prover hit its limit');
      return proofAnswer;
    } });
    const target = filedTask(r.h, 'the target', { branch: 'target-ref', state: 'done', reviewFindings: JSON.stringify([blocker]) });
    const fixed = filedTask(r.h, 'the fix', { branch: 'fix-ref', state: 'done', reviewOf: target });
    const input = { head: 'fix-head', targetHead: 'target-head', runId: 'original-recheck' };
    const main = save(r.job, row(r.h.store, fixed), { ...input, answer: 'findings' });
    r.job.session.start(main, BRIEF, 'review', { against: 'writer-cli:model-a' });
    const proof = save(r.job, row(r.h.store, fixed), { ...input, answer: 'notes' }, BRIEF.replace('Re-check the saved fix.', 'Original proof request.'));
    started(r.h.store, proof);
    const rec = recovery(r.job);
    afterRestart(r.h.store, r.h.bus, '', undefined);
    const took: unknown[] = [];
    vi.spyOn(results, 'git').mockImplementation((_repo, args) => {
      const ref = args[1] === 'target-ref' ? 'target-head' : args[1] === 'fix-ref' ? (asked && then === 'moved' ? 'newer-head' : 'fix-head') : args[1] ?? '';
      if (args[0] === 'update-ref') took.push(args[2]);
      return Promise.resolve(ok(args[0] === 'rev-parse' ? ref : '+saved fix'));
    });
    const answers: unknown[] = [];
    rec.d.recheck.mockImplementation(async (fix, of, jobs) => {
      const call = recheckInput({ store: r.h.store, of, fix, job: { ...r.job, of, fix, current: () => !asked || then !== 'stopped' }, rungs: [], jobs });
      answers.push(await recheckFix('/r', { ...call.work, unread: () => { took.push('unread'); } }, call.ask, call.prover));
    });
    await rec.run(target);
    expect(answers).toEqual([{ found: [stands === 'said' ? added : blocker], by: 'review-cli:model-b', why: why.replace('#ID', `#${r.starts.at(-1)?.id ?? ''}`), head, ...(rootHead === undefined ? {} : { rootHead }), ...(held === undefined ? {} : { held }) }]);
    // No round follows a proof that failed, so the task holds the commit its findings are of; nothing else moves it here. Its row
    // reads unread first: a stop before the verdict leaves no old finding its landed fix would settle.
    expect(took).toEqual(rootHead === 'fix-head' ? ['unread', 'fix-head'] : []);
    const replacement = row(r.h.store, proof).replacementId;
    if (replacement === undefined) throw new Error('the proof was not replaced');
    expect(r.starts.map((s) => s.id)).toEqual([main, replacement]);
    expect(row(r.h.store, replacement)).toMatchObject({ operation: 'recheck', targetId: target, fixId: fixed, inputState: { head: 'fix-head', targetHead: 'target-head', answer: 'notes' } });
    expect(r.starts[1]?.line).toContain('Original proof request.');
    expect(r.asked).toEqual([]);
  });

  // The owner, 2026-10-28 22:24: a review no worker took when the daemon stopped keeps its row. The review it was for is
  // asked again and waits on that same row — never a second one, and never the older review on record.
  it('waits on a kept job no worker took instead of filing another, whatever review is on record', async () => {
    const r = reviewerHarness({ word: 'on', answer: JSON.stringify({ findings: [FOUND] }) });
    const record = { state: 'reviewed', blocking: 0, other: 0, confidence: null, upTo: 'older-head' } as const;
    const target = filedTask(r.h, 'the reviewed task', { state: 'done', reviewFindings: '[]', review: record });
    const id = save(r.job, row(r.h.store, target), { head: 'saved-head', answer: 'findings' });
    const cut = afterRestart(r.h.store, r.h.bus, '', undefined);
    expect([row(r.h.store, id).state, cut.reread]).toEqual(['queued', [target]]);
    const rec = recovery(r.job);
    const answers = replayed(rec, r.job);
    expect(recoverReviews(rec.d, target).ok).toBe(true);
    // …as the restart's slot carry starts the kept row (`restart.ts startKept`).
    r.job.session.start(id, row(r.h.store, id).brief, 'review', { against: 'writer-cli:model-a' });
    await rec.drain();
    expect(answers).toEqual([ok({ findings: [FOUND], by: 'review-cli:model-b' })]);
    expect([r.starts.map((s) => s.id), row(r.h.store, id).replacementId, rec.d.legacy.mock.calls]).toEqual([[id], undefined, []]);
  });

  // 2026-10-29 11:31: the first restart onto saved jobs asked #2569's and #2639's old jobs again and filed re-checks
  // #2997 and #2995 beside the queued reviews #2742 and #2743 of the same fixes, under g176, which the owner had paused.
  it.each([
    { title: 'Restore saved reviews', brief: 'Recover the pending review', shown: 'Restore saved reviews' },
    { title: '', brief: 'Recover the pending review', shown: 'Recover the pending review' },
    { title: '', brief: '', shown: 'planned work' },
  ])('asks nothing again where a review already waits or its work is paused, titled as "$shown", and asks the rest', async ({ title, brief, shown }) => {
    const r = reviewerHarness({ word: 'on', answer: '{}' });
    const start = vi.fn((row: TaskRow) => ok(`#${row.id} started`));
    const ask = legacyAsk({ store: r.h.store, repo: '', recheck: vi.fn(() => Promise.resolve('')), start });
    const waiting = filedTask(r.h, 'the task a review waits for', { state: 'done' });
    const review = r.h.store.addTask(`Review the change task #${waiting} made on this branch`, 'review');
    if (!review.ok) throw review.error;
    r.h.store.updateTask(review.value, { reviewOf: waiting, state: 'queued' });
    const goal = r.h.store.addGoal(title, 'Done when: it is reviewed');
    if (!goal.ok) throw goal.error;
    r.h.store.updateGoal(goal.value, { state: 'awaiting', summary: ownerPaused(goal.value) });
    const paused = filedTask(r.h, brief, { state: 'done', goalId: goal.value });
    const owed = filedTask(r.h, 'the task owed a review', { state: 'done' });
    expect([await ask(waiting, []), await ask(paused, []), await ask(owed, [])]).toEqual(['', `${shown} is paused by you: asked again once it runs`, '']);
    expect(start.mock.calls.map(([row]) => row.id)).toEqual([owed]);
    r.h.store.updateGoal(goal.value, { state: 'running', summary: '' });
    expect(await ask(paused, [])).toBe('');
    expect(start.mock.calls.map(([row]) => row.id)).toEqual([owed, paused]);
  });

  it('keeps incomplete batch recovery pending and reports database and boot dispatch failures', () => {
    const r = reviewerHarness({ word: 'on', answer: '{"findings":[]}' });
    const target = filedTask(r.h, 'the task', { state: 'done' });
    const id = save(r.job, row(r.h.store, target), { batchId: 'partial', batchSize: 2 });
    started(r.h.store, id);
    const cut = afterRestart(r.h.store, r.h.bus, '', undefined);
    const rec = recovery(r.job);
    const result = recoverReviews(rec.d, target);
    expect(result).toEqual(err(`short job #${id} has an incomplete saved batch`));
    expect(pendingJob(row(r.h.store, id))).toBe(true);
    goOn(cut, { ...rec.d, updated: [], dial: () => 'manual', resume: () => Promise.resolve(), review: () => result });
    expect(r.h.seen.filter((e) => e.type === 'task.alert').map((e) => e.detail)).toContain(`short job recovery: short job #${id} has an incomplete saved batch`);
    vi.spyOn(r.h.store, 'tasks').mockReturnValue(err(new Error('cannot read pending reviews')));
    expect(recoverReviews(rec.d, target)).toEqual(err('cannot read pending reviews'));
  });

  it('reports a thrown recovery dispatcher error without consuming the pending job', () => {
    const store = freshStore();
    const { bus, seen } = recording(store);
    goOn({ cut: [], queued: [], reread: ['7'] }, { store, bus, updated: [], dial: () => 'manual', resume: () => Promise.resolve(), review: () => { throw new Error('start refused'); } });
    expect(seen.filter((e) => e.type === 'task.alert').map((e) => e.detail)).toEqual(['short job recovery: start refused']);
    store.close();
  });
});

// The second read, 2026-12-03: the owner's words were read outside the proof's own guard, where a goal whose words
// cannot be repeated threw past every caller.
it('a proof that cannot read the owner’s words is not asked: the must-fix stands and nothing is thrown', async () => {
  const r = reviewerHarness({ word: 'on', answer: '{"tests":[]}' });
  const v = { upTo: 'head', found: [{ ...FOUND, severity: 'must-fix' as const }] };
  const owner = vi.fn((): string => { throw new Error('protected goal requirements cannot be repeated safely'); });
  expect(await shownFirst('/r', v, { brief: 'Fix it', owner, found: v.found, prover: () => null, job: () => r.job })).toBe(v);
  expect([owner.mock.calls.length, r.starts.length]).toEqual([1, 0]);
});

// The walk of 2026-11-29: the re-check of a fix filed as its own task is one call, and it must be shown what the fix made.
it('a fix filed as its own task is re-checked with the film it made', () => {
  const r = reviewerHarness({ word: 'off', answer: '{}' });
  const target = filedTask(r.h, 'cut a 30-second Short', { branch: 'target-ref', state: 'done' });
  const fixed = filedTask(r.h, 'make the Short 30 seconds', { branch: 'fix-ref', state: 'done', reviewOf: target });
  r.h.store.appendEvent({ type: 'task.verified', taskId: fixed, passed: true, checks: [{ name: 'render', ok: true, evidence: 'rendered', rule: '', kept: [{ path: 'out/short.mp4', sha256: '5e'.repeat(32), bytes: 4096 }] }], seq: 1, at: 1 });
  const made = (fix: string): string | undefined => recheckInput({ store: r.h.store, of: row(r.h.store, target), fix: row(r.h.store, fix), job: r.job, rungs: [] }).work.made;
  expect([made(fixed)?.startsWith('Briefy built the result of this change itself, measured it and kept it: out/short.mp4 (4 KB'), made(target)]).toEqual([true, '']);
});
