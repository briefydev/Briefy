// What a reviewer is actually handed (M17 E1): the diff and the spec, and the one ask the field measured —
// gaps against a written contract, never an opinion about how the code reads. A reviewer given only the task's
// headline has to guess what the task was for, and then argues about naming.
import { checksReachBy, reachNow } from '../workers/check-door.js';
import { TEST_FILES } from './test-files.js';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { branchedRepo, BRANCHED, commitFiles, fixtureRepo, gitSync, headSha, until } from '../workers/fixture.js';
import type { Arbiter } from './arbiter.js';
import { bootHarness, filedTask, judgeSaying, markCutOff, markRemoved, recordedHarness, reportJson, settled, type TestHarness } from './fixture.js';
import { fakeDone, fakeWorkerDone } from './completion-fixture.js';
import type { Origin } from '../memory/work-origin.js';
import { dismissFinding } from './dismiss.js';
import { findingsOf, foundLines, reviewOnRecord, reviewRead } from './findings.js';
import { FOR_AN_UPDATE } from '../core/words.js';
import type { Finding } from '../core/hunks.js';
import type { RowReview } from '../core/board-row.js';
import { boardResult } from '../core/rpc.js';
import { taskIn, taskRows, type TaskPatch } from '../memory/store.js';
import { reportOf } from './results.js';
import * as results from './results.js';
import { createBus, type KeptFile, type Stamped } from '../core/events.js';
import { localMinute } from '../core/time.js';
import { emptyReport, type Report } from '../workers/report.js';
import { unjailed } from '../workers/jail.js';
import { announce } from './legs.js';
import { beforeCompletion, recordCompletion } from './task-completion.js';
import { verifyWorktree } from './verify.js';
import { createReview, fixesOf, type Review } from './review.js';
import { reviewLineOf } from './review-session.js';
import { fixLineOf, fixesIn } from './fix-line.js';
import { withSpec, type Spec } from './spec.js';
import { EVIDENCE_RULE } from '../core/worker-instructions.js';
import { REVIEW } from '../core/budgets.js';
import * as prove from './prove.js';
import { NO_CHECK, roundLine, roundNotes } from './round-check.js';

import { leftUnfixed } from './severity.js';
import { boardHandlers } from './board-list.js';
import { rowNews } from './row-news.js';
import { answeringReviews, executedReviewCheck, reviewerHarness, reviewRef } from './review-fixture.js';
import { reportDone } from './fixture.js';
import { taskCost } from './spend.js';
import type { StartTask } from '../tools/types.js';
import { proofBody } from './pr-body.js';
import { wakeLine } from './front-wake.js';
import { verdictSaid } from '../ui/forms.js';
import { diffRead } from './branch-diff.js';
import * as branchDiff from './branch-diff.js';
import { onHost } from '../workers/jail-fixture.js';
import { createDisposition, type Disposition } from './disposition.js';
import type { AutoMerge } from './merge-wait.js';
import * as checks from './checks.js';
import type { SessionTeller } from './tell-card.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';

/** What a must-fix says once its one fix round is spent (`round-check.ts`). */
const ROUND_SPENT = 'its one fix round is spent';

/** A folder that said `off`: the old way, where the reviewer's model is asked directly (one call, batches, a session it
 *  files). These cases were written for it; own calls are on by default. */

const SPEC: Spec = {
  size: 'large',
  files: ['src/todo.ts'],
  follow: 'src/widgets/HotDog.ts',
  outOfScope: ['the router'],
  acceptance: [{ when: 'a todo is added', shall: 'show it in the list' }],
  omissions: [{ when: 'the list is empty', shall: 'render an empty state' }],
  interfaces: ['addTodo(text: string): Todo'],
  notes: [],
  assumptions: ['which store? — assumed: localStorage'],
  answers: [],
  dropped: [],
};

const BRIEF = withSpec('add a todo app\nConstraint: do not touch the fixtures\nDone when: the change is committed on the task branch', SPEC);
const REVIEW_REQUEST = 'Check each thing the request above asks for, in its own words, and every Accept and Omission line, one by one, and name each one the change leaves undone';
/** Every review asks each must-fix for its check, which Briefy runs after the one fix round (`round-check.ts`). */
const RUN_REQUEST = 'Give every blocker and must-fix a "check"';
/** A must-fix's check as a reviewer writes it. */
const CHECK = { file: 'proof/check.test.cjs', content: "require('node:assert').equal(1, 1);", run: 'node proof/check.test.cjs' };
/** Briefy running each check at a round's end (`prove.ts runChecks`), every one answering `verdict`. */
const PRINTED = { passed: 'Tests 1 passed', shown: 'AssertionError: still broken', unloaded: "Error: Cannot find module 'hono'" } as const;
/** The work whose reach each round's checks ran with. */
const ranAs: string[] = [];
const ranChecks = (verdict: keyof typeof PRINTED) => vi.spyOn(prove, 'runChecks').mockImplementation((_cwd, _head, claims) => { ranAs.push(reachNow()); return Promise.resolve(claims.map(({ path, line, claim }) => ({ claim: { path, line, claim, suggestion: '' }, verdict, test: null, evidence: PRINTED[verdict] }))); });

const workerReview = async (size: 'trivial' | 'small' | 'large', independent = true) => {
  const finding = { path: 'src/a.ts', line: 1, severity: 'nit', claim: 'the change needs a comment' };
  const reviewer = independent ? 'review-cli:model-b' : 'review-cli:model-a';
  const r = reviewerHarness({ answer: JSON.stringify({ findings: [finding] }), reviewer, model: independent ? 'model-b' : 'model-a' });
  const repo = await fixtureRepo({ 'src/a.ts': 'export const a = 0;\n' }, 'base');
  const base = headSha(repo);
  await commitFiles(repo, { 'src/a.ts': Array.from({ length: size === 'large' ? 300 : 1 }, (_, i) => `export const a${String(i)} = ${String(i)};`).join('\n') }, 'change');
  const pending: Parameters<StartTask>[] = [];
  const loop = createReview({ ...r.job.session, start: (...args) => { pending.push(args); }, repo, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => reviewer });
  const id = filedTask(r.h, withSpec('change a', { ...SPEC, size }), { branch: 'HEAD', base, adapter: 'writer-cli', model: 'model-a', report: JSON.stringify({ kind: 'report', summary: 'changed', findings: [] }) });
  reportDone(r.h, id);
  return { r, pending, loop, id, finding, reviewer, head: headSha(repo) };
};

const finishReviewJobs = (w: Awaited<ReturnType<typeof workerReview>>, o: { readonly size: 'trivial' | 'small' | 'large' }): number => {
  const { r, pending, id, head } = w;
  for (const args of pending.slice()) {
    expect(taskIn(r.h.store, args[0])?.reviewOf).toBe(id);
    r.h.store.addUsage({ taskId: args[0], workerId: 'reviewer', path: 'worker', role: 'review', input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.2 });
    if (o.size === 'large') r.h.store.updateTask(args[0], { base: head });
    r.job.session.start(...args);
  }
  return o.size === 'trivial' ? 0 : 1;
};

/** The verdict sessions finished at `size`, and the review over. */
const finishedAt = async (w: Awaited<ReturnType<typeof workerReview>>, size: Parameters<typeof finishReviewJobs>[1]['size']): Promise<void> => {
  finishReviewJobs(w, { size });
  expect(await until(() => !w.loop.reviewing(w.id), 10_000)).toBe(true);
};

type Loop = Parameters<typeof createReview>[0];
/** The review loop on `h` in `/repo`, its verdicts saved: the rest is the case's own. */
const highLoop = (h: Pick<Loop, 'store' | 'bus'> & Partial<Loop>, more: Pick<Loop, 'start' | 'reviewerFor'> & Partial<Loop>): Review =>
  createReview({ ...h, repo: '/repo', saved: 'on', save: () => Promise.resolve(), ...more });
/** The verdicts filed on `h`'s bus. */
const verdictsOf = (h: { readonly seen: readonly Stamped[] }): readonly Stamped[] => h.seen.filter((e) => e.type === 'task.reviewed');

/** The one verdict session, started and waited for: nothing else is filed beside it. */
const reviewOnce = async (w: Awaited<ReturnType<typeof workerReview>>, args: Parameters<StartTask>): Promise<Parameters<StartTask>> => {
  w.r.job.session.start(...args);
  expect(await until(() => !w.loop.reviewing(w.id), 10_000)).toBe(true);
  expect(w.pending).toHaveLength(1);
  return args;
};

/** The one reviewer start the loop made, once it has made it. */
const firstStart = async (pending: readonly Parameters<StartTask>[]): Promise<Parameters<StartTask>> => {
  expect(await until(() => pending.length === 1, 10_000)).toBe(true);
  const args = pending[0];
  if (args === undefined) throw new Error('no reviewer start');
  return args;
};

const stubReviewChanges = (): void => {
  vi.spyOn(branchDiff, 'reviewChanges').mockResolvedValue(ok([{ file: 'src/todo.ts', added: 1, removed: 0 }]));
};

/** A change to review, and Git answering every ask with the one tip the reviewer read. */
const stubReviewedTip = (tip: string): void => {
  stubReviewChanges();
  vi.spyOn(results, 'git').mockImplementation((_repo, args) => Promise.resolve(ok(args.includes('--revs-only') ? `${tip}\n${tip}\n` : tip)));
};

/** The suite's hooks for a review read at one tip: Git stubbed with it before each case, everything restored after. */
const reviewedTipHooks = (): string => {
  const tip = reviewRef('reviewed-tip');
  beforeEach(() => { stubReviewedTip(tip); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  return tip;
};

/** A writer's task on its branch, and a reviewer start that answers each review of it with `findings` read at `tip`. */
/** The writer's task reported done under a high review loop whose reviewer is model-b. */
/** What a must-fix with no check is set down as once its round is over. */
const UNSHOWN = `${ROUND_SPENT}, and ${NO_CHECK} to show it fixed`;
const doneUnder = (h: ReturnType<typeof recordedHarness>, id: string, more: Omit<Parameters<typeof highLoop>[1], 'reviewerFor'>): Review => {
  const loop = highLoop(h, { ...more, reviewerFor: () => 'reviewer:model-b' });
  reportDone(h, id);
  return loop;
};

const reviewedWriter = (h: ReturnType<typeof recordedHarness>, tip: string, findings: Report['findings'], brief = 'persist pending updates'): { readonly id: string; readonly start: Mock<StartTask> } => ({
  id: filedTask(h, brief, { branch: 'work', base: reviewRef('original'), adapter: 'writer', model: 'model-a' }),
  start: vi.fn<StartTask>().mockImplementation((job, _line, mode) => {
    if (mode !== 'review') return;
    h.store.updateTask(job, { base: tip, adapter: 'reviewer', model: 'model-b', report: JSON.stringify(emptyReport({ findings })) });
    reportDone(h, job);
  }),
});

/** Review failure tests use committed refs and a small delta without starting a real Git process. */
const stubFeedbackGit = () => vi.spyOn(results, 'git').mockImplementation((_repo, args) => {
  if (args.includes('--revs-only')) return Promise.resolve(ok(`${reviewRef('current-tip')}\n${reviewRef('current-tip')}\n`));
  if (args[0] === 'rev-parse') return Promise.resolve(ok(args.length > 2 ? `${args[1] ?? ''}\n${reviewRef('current-tip')}` : reviewRef('current-tip')));
  if (args[0] === 'merge-base') return Promise.resolve(err('new commits since review'));
  if (args.includes('--numstat')) return Promise.resolve(ok('1\t0\tREADME.md\0'));
  return Promise.resolve(ok(args.includes('-p') ? 'diff --git a/README.md b/README.md\n@@ -1 +1 @@\n+changed\n' : ''));
});

describe('review decisions', () => {
  const tip = reviewedTipHooks();

  it.each([false, true])('a direct fix review uses the preceding findings and tip (already reviewed: %s)', async (reviewed) => {
    const h = recordedHarness();
    const prior = { path: 'src/storage.ts', line: 9, severity: 'must-fix' as const, claim: 'shutdown loses an update' };
    const root = filedTask(h, BRIEF, { branch: 'work', base: reviewRef('original'), state: 'done' });
    const fix = filedTask(h, fixLineOf({ id: root, brief: BRIEF }, [prior]), { branch: 'fix', base: reviewRef('root-tip'), state: 'done', reviewOf: root });
    h.store.updateTask(root, { reviewFindings: JSON.stringify([prior]), review: { state: 'reviewed', blocking: 1, other: 0, confidence: null, upTo: reviewRef('root-tip') } });
    if (reviewed) h.store.updateTask(fix, { reviewFindings: JSON.stringify([{ ...prior, claim: 'the flush still drops updates' }]), review: { state: 'reviewed', blocking: 1, other: 0, confidence: null, upTo: reviewRef('fix-tip') } });
    const start = vi.fn<StartTask>();
    const loop = createReview({ ...h, repo: '/repo', start, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
    try {
      await loop.review(fix);
      expect(start).toHaveBeenCalledTimes(1);
      const prompt = start.mock.calls[0]?.[1] ?? '';
      expect(prompt).toContain(`git log --first-parent --remerge-diff --sparse --format= -p ${reviewed ? reviewRef('fix-tip') : reviewRef('root-tip')}..HEAD`);
      expect(prompt).toContain(reviewed ? 'the flush still drops updates' : prior.claim);
      expect(prompt).toContain('verify each earlier finding');
      expect(prompt).not.toContain('This is the first review:');
    } finally { loop.stop(); h.store.close(); }
  });

  // …and a session that commits nothing — the fifth walk's "No code change: the review's proof fails on its own usage step"
  // — settles none of them: nothing reads it again, its round's end runs their checks, and the row says what stands as a
  // note. No card: nothing holds the work.
  it.each([false, true])('keeps severities and sends every blocking finding with its check, no nit, into the writer session; its round ends on those checks (must-fix: %s)', async (hasMustFix) => {
    const h = recordedHarness();
    const id = filedTask(h, BRIEF, { branch: 'task-branch', base: reviewRef('base-tip'), adapter: 'writer-cli', model: 'x-opus-5', report: reportJson(['src/todo.ts']) });
    const findings = [
      { path: 'src/todo.ts', line: 1, severity: 'nit' as const, claim: 'cosmetic suggestion' },
      { path: 'src/todo.ts', line: 2, severity: 'blocker' as const, claim: 'the empty list renders nothing', check: CHECK },
      ...(hasMustFix ? [{ path: 'src/todo.ts', line: 3, severity: 'must-fix' as const, claim: 'typecheck fails when the new optional path is used', check: CHECK }] : []),
    ];
    const ran = ranChecks('shown');
    const runner = { whenIdle: vi.fn().mockResolvedValue(undefined), tell: vi.fn().mockReturnValue(ok('queued')), resume: vi.fn().mockResolvedValue(ok(emptyReport())), reopens: vi.fn(() => null) };
    const start = vi.fn<StartTask>().mockImplementation((reviewId) => {
      h.store.updateTask(reviewId, { base: tip, adapter: 'review-cli', model: 'y-sol-6', report: JSON.stringify(emptyReport({ findings })) });
      reportDone(h, reviewId);
    });
    const loop = highLoop(h, { runner, start, reviewerFor: () => 'review-cli:y-sol-6' });
    try {
      reportDone(h, id);
      await vi.waitFor(() => { expect(verdictsOf(h)).toHaveLength(1); }, { timeout: 10_000 });
      expect(findingsOf(h.store, id)).toEqual(findings);
      expect(start).toHaveBeenCalledTimes(1);
      expect(taskRows(h.store)).toHaveLength(2);
      await vi.waitFor(() => { expect(runner.resume).toHaveBeenCalledWith(id, undefined, 'review'); }, { timeout: 10_000 });
      expect(runner.tell).toHaveBeenCalledWith(id, expect.stringContaining('the empty list renders nothing'), 'briefy');
      const sent = String(runner.tell.mock.calls[0]?.[1]);
      expect(sent).not.toContain('cosmetic suggestion');
      expect(sent.includes(findings[2]?.claim ?? 'no must-fix')).toBe(hasMustFix);
      reportDone(h, id);
      const n = String(hasMustFix ? 2 : 1);
      const stands = `one fix round done: 0 of ${n} must-fix now pass their check · check failed for ${n} · not shown fixed: src/todo.ts:2 the empty list renders nothing${hasMustFix ? ', and 1 more' : ''} · what stands is a note, and the work goes on — /review ${id} reads them`;
      await vi.waitFor(() => { expect(taskIn(h.store, id)?.lastAction).toBe(stands); }, { timeout: 10_000 });
      expect(h.seen.filter((e) => e.type === 'task.review-accepted' && e.noted === stands)).toHaveLength(1);
      expect([ran.mock.calls.length, start.mock.calls.length, taskIn(h.store, id)?.review?.blocking, h.asker.pending().length]).toEqual([1, 1, 0, 0]);
    } finally { loop.stop(); h.store.close(); }
  });

  /** A reviewed task taken through its one fix round in the writer's own session: the verdict sends its must-fix with its
   *  check there, the session finishes, and Briefy runs the check (`round-check.ts`), answering `verdict`. */
  const oneRound = async (verdict: keyof typeof PRINTED = 'shown', o: { readonly unchecked?: true; readonly midway?: (h: TestHarness, id: string) => void } = {}) => {
    const h = recordedHarness();
    const finding = { path: 'src/storage.ts', line: 9, severity: 'must-fix' as const, claim: 'shutdown loses an unsaved update', ...(o.unchecked === true ? {} : { check: CHECK }) };
    const id = filedTask(h, BRIEF, { branch: 'work', base: reviewRef('original'), adapter: 'writer-cli', model: 'model-a', report: reportJson(['src/storage.ts']) });
    const ran = ranChecks(verdict);
    // The session takes the findings up: its legs write the row, so a restart owes it nothing (`kept-session.ts feedbackOwed`).
    const taken = (taskId: string) => {
      h.bus.emit({ type: 'task.started', taskId, workerId: 'writer', adapter: 'writer-cli', cwd: '/repo', rulesHash: '', cardHash: '', reason: '', light: false });
      h.store.updateTask(taskId, { lastAction: 'correcting the findings' });
      return Promise.resolve(ok(emptyReport()));
    };
    const runner = { whenIdle: vi.fn().mockResolvedValue(undefined), tell: vi.fn().mockReturnValue(ok('queued')), resume: vi.fn(taken), reopens: vi.fn(() => null) };
    const start = vi.fn<StartTask>().mockImplementation((reviewId, _line, mode) => {
      if (mode !== 'review') return;
      h.store.updateTask(reviewId, { base: tip, adapter: 'review-cli', model: 'model-b', report: JSON.stringify(emptyReport({ findings: [finding] })) });
      reportDone(h, reviewId);
    });
    const options = { ...h, repo: '/repo', runner, start, saved: 'on' as const, save: () => Promise.resolve(), reviewerFor: () => 'review-cli:model-b' };
    const loop = createReview(options);
    /** What the round's end said (`review.ts noted`). */
    const notes = () => h.seen.flatMap((e) => (e.type === 'task.review-accepted' && e.noted !== undefined ? [e.noted] : []));
    reportDone(h, id);
    await vi.waitFor(() => { expect(runner.resume).toHaveBeenCalledTimes(1); });
    // What is there while the session works on the findings: the round has not ended.
    o.midway?.(h, id);
    reportDone(h, id);
    await vi.waitFor(() => { expect(notes()).toHaveLength(1); });
    const close = (...loops: readonly Review[]) => { loop.stop(); for (const other of loops) other.stop(); h.store.close(); };
    const restart = () => { loop.stop(); return createReview(options); };
    return { h, id, finding, runner, start, ran, options, loop, close, notes, restart };
  };
  /** The round's own sentence for one must-fix on task `id`, its check passing (`fixed` 1) or failing. */
  const NOTED = (id: string, fixed = 0): string => `one fix round done: ${String(fixed)} of 1 must-fix now pass their check · ${fixed === 0 ? 'check failed for 1 · not shown fixed: src/storage.ts:9 shutdown loses an unsaved update · ' : ''}what stands is a note, and the work goes on — /review ${id} reads them`;

  // Only money, publishing, deleting, secrets and the project's own red check hold work. A review raises no card that
  // waits for "one more round", "accept" or "split" and holds the work until someone answers: one round, then a note.
  it('one review per task: the round in the writer’s session ends on the check, with no second review', async () => {
    const r = await oneRound();
    try {
      expect(r.start.mock.calls.map((c) => c[2])).toEqual(['review']);
      expect(r.ran.mock.calls.map((c) => c[2].map((claim) => claim.check))).toEqual([[CHECK]]);
      expect(r.notes()).toEqual([NOTED(r.id)]);
      expect([r.h.asker.pending(), taskIn(r.h.store, r.id)?.review?.blocking, taskIn(r.h.store, r.id)?.lastAction, r.runner.resume.mock.calls.length]).toEqual([[], 0, NOTED(r.id), 1]);
      expect(findingsOf(r.h.store, r.id).map((f) => [f.severity, f.claim])).toEqual([['nit', `not a blocker, as ${ROUND_SPENT} and its check is still red — ${r.finding.claim}\nIts check printed:\nAssertionError: still broken`]]);
      expect(r.h.seen.filter((e) => e.type === 'task.reviewed')).toHaveLength(1);
    } finally { r.close(); }
  });

  // A design or a security defect often has no test that shows it: it was a note nobody was sent to fix.
  it('a must-fix with no check goes to the writer’s session for the one round, and is a note that nothing shows fixed', async () => {
    const r = await oneRound('shown', { unchecked: true });
    try {
      expect(verdictsOf(r.h)).toMatchObject([{ blockers: 1, blocking: 1, inSession: true }]);
      expect(r.runner.tell).toHaveBeenCalledWith(r.id, expect.stringContaining(r.finding.claim), 'briefy');
      expect(r.notes()).toEqual([`one fix round done: 1 came with no check Briefy can run · not shown fixed: src/storage.ts:9 shutdown loses an unsaved update · what stands is a note, and the work goes on — /review ${r.id} reads them`]);
      expect(findingsOf(r.h.store, r.id)).toEqual([leftUnfixed(r.finding, UNSHOWN)]);
      expect([r.ran.mock.calls.length, r.runner.resume.mock.calls.length, r.start.mock.calls.length, taskIn(r.h.store, r.id)?.review?.blocking, r.h.asker.pending()]).toEqual([0, 1, 1, 0, []]);
    } finally { r.close(); }
  });

  it('a must-fix whose check passes after the one round becomes a note', async () => {
    const r = await oneRound('passed');
    try {
      expect(r.notes()).toEqual([NOTED(r.id, 1)]);
      expect(findingsOf(r.h.store, r.id).map((f) => [f.severity, f.claim])).toEqual([['nit', `not a blocker, as its check passes after the one fix round — ${r.finding.claim}`]]);
      expect([taskIn(r.h.store, r.id)?.review?.blocking, r.start.mock.calls.length, r.h.asker.pending()]).toEqual([0, 1, []]);
    } finally { r.close(); }
  });

  // A check that builds needs the registry its task was allowed: without it, a fixed bug is never shown fixed.
  it('a must-fix’s check after the round reaches what its task may', async () => {
    const off = checksReachBy('/repo', (work) => ({ allows: () => Promise.resolve(true), answers: () => `the reach of ${work}` }));
    ranAs.splice(0);
    try {
      const r = await oneRound('passed');
      r.close();
      expect(ranAs).toEqual([`the reach of ${r.id}`]);
    } finally { off(); }
  });

  // Hono's task 49 (2026-12-16) merged with "0 of 1 must-fix now pass their check": a check that gave no result read as
  // one that failed. It is said apart, and like any round's end it holds nothing.
  it('a check that gave no result after the round is said so with why, and is in no count of what passes', async () => {
    const r = await oneRound('unloaded');
    try {
      expect(r.notes()).toEqual([`one fix round done: check gave no result for 1 (${PRINTED.unloaded}) · not shown fixed: src/storage.ts:9 shutdown loses an unsaved update · what stands is a note, and the work goes on — /review ${r.id} reads them`]);
      expect(findingsOf(r.h.store, r.id).map((f) => [f.severity, f.claim])).toEqual([['nit', `not a blocker, as ${ROUND_SPENT} and its check gave no result — ${r.finding.claim}\nIts check printed:\n${PRINTED.unloaded}`]]);
      expect([taskIn(r.h.store, r.id)?.review?.blocking, r.h.asker.pending()]).toEqual([0, []]);
    } finally { r.close(); }
  });

  it('counts only the checks that gave a result, and names what stopped the others', async () => {
    const at = (line: number, checked = true) => ({ path: 'src/a.ts', line, severity: 'must-fix' as const, claim: `defect ${String(line)}`, ...(checked ? { check: CHECK } : {}) });
    const why = 'curl: (6) Could not resolve host: example.com';
    const verdicts = ['passed', 'unloaded', 'unloaded'] as const;
    vi.spyOn(prove, 'runChecks').mockImplementation((_cwd, _head, claims) => Promise.resolve(claims.map(({ path, line, claim }, i) => ({ claim: { path, line, claim, suggestion: '' }, verdict: verdicts[i] ?? 'none', test: null, evidence: `independent check execution unknown: a.sh failed and no test case was counted\n${why}`, printed: why }))));
    const notes = await roundNotes('/repo', ok('head'), [at(1), at(2), at(3), at(4, false)], undefined);
    expect(roundLine('9', notes, [ok(''), ok('head')])).toBe(`one fix round done: 1 of 1 must-fix now pass their check · check gave no result for 2 (the first: ${why}) · 1 came with no check Briefy can run · not shown fixed: src/a.ts:2 defect 2, and 2 more · what stands is a note, and the work goes on — /review 9 reads them`);
  });

  it('keeps its note once across a restart, and runs no further round by itself', async () => {
    const r = await oneRound();
    let restarted = r.loop;
    try {
      restarted = r.restart();
      await settled();
      expect([r.notes().length, r.h.asker.pending(), r.start.mock.calls.length, r.runner.resume.mock.calls.length, r.ran.mock.calls.length]).toEqual([1, [], 1, 1, 1]);
    } finally { r.close(restarted); }
  });

  /** **What is there while the session works on the findings**: its fix moves the branch, as a real one does, so the
   *  task done again is not on the commit the review read; the gate passed; a full-auto disposition over the store with
   *  `merge`; and, per note, how many takes had started when it came. */
  const disposing = (h: TestHarness, id: string, merge: AutoMerge): { readonly disposition: Disposition; readonly atNote: readonly number[] } => {
    stubReviewedTip(reviewRef('fixed-tip'));
    vi.spyOn(checks, 'vouchingFor').mockResolvedValue({ declared: 1, added: [] });
    h.store.updateTask(id, { adapter: 'codex', model: 'writer-model' });
    h.bus.emit({ type: 'task.verified', taskId: id, passed: true, checks: [{ name: 'test', ok: true, evidence: 'passed', rule: '' }] });
    const atNote: number[] = [];
    h.bus.subscribe((e) => { if (e.type === 'task.review-accepted' && e.noted !== undefined) atNote.push(vi.mocked(merge).mock.calls.length); });
    return { disposition: createDisposition({ store: h.store, bus: h.bus, cwd: '/repo', repo: h.repo, profile: () => 'full-auto' as const, merge }), atNote };
  };
  /** A merge as the real one ends: the row merged. */
  const merging = (h: TestHarness): AutoMerge => (id) => { h.store.updateTask(id, { state: 'merged' }); return Promise.resolve(ok('merged')); };
  const reviews = (h: TestHarness): number => h.seen.filter((e) => e.type === 'task.reviewed').length;

  it('a note releases the disposition live, once, without inventing a review', async () => {
    const merge = vi.fn<AutoMerge>();
    let live: ReturnType<typeof disposing> | undefined;
    const r = await oneRound('shown', { midway: (h, id) => { merge.mockImplementation(merging(h)); live = disposing(h, id, merge); } });
    try {
      await vi.waitFor(() => { expect(merge).toHaveBeenCalledTimes(1); });
      await settled();
      expect([live?.atNote, merge.mock.calls.length, merge.mock.calls[0]?.[0], reviews(r.h)]).toEqual([[0], 1, r.id, 1]);
    } finally { live?.disposition.stop(); r.close(); }
  });

  it('takes the work once more from the persisted note after a restart, where the stop cut the live take, without inventing a review', async () => {
    const cut: { answer?: (r: Result<string, string>) => void } = {};
    const hung = vi.fn<AutoMerge>(() => new Promise((resolve) => { cut.answer = resolve; })), later = vi.fn<AutoMerge>();
    let live: ReturnType<typeof disposing> | undefined, restarted: Disposition | undefined;
    const r = await oneRound('shown', { midway: (h, id) => { later.mockImplementation(merging(h)); live = disposing(h, id, hung); } });
    try {
      await vi.waitFor(() => { expect(hung).toHaveBeenCalledTimes(1); });
      live?.disposition.stop();
      restarted = createDisposition({ store: r.h.store, bus: r.h.bus, cwd: '/repo', repo: r.h.repo, profile: () => 'full-auto' as const, merge: later });
      await vi.waitFor(() => { expect(later).toHaveBeenCalledTimes(1); });
      await settled();
      expect([live?.atNote, hung.mock.calls.length, later.mock.calls.length, later.mock.calls[0]?.[0], reviews(r.h)]).toEqual([[0], 1, 1, r.id, 1]);
    } finally { cut.answer?.(ok('merged')); restarted?.stop(); r.close(); }
  });

  it.each(['automatic', 'explicit'] as const)('historical clean reviews permit the first %s review of new work without an old decision', async (by) => {
    const h = recordedHarness();
    const id = filedTask(h, 'continue the clean work', { branch: 'work', base: reviewRef('original'), state: 'done', reviewFindings: '[]', review: { state: 'reviewed', blocking: 0, other: 0, confidence: 1, upTo: reviewRef('old-tip') } });
    for (let round = 0; round < 5; round++) h.bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: '', adapter: 'reviewer', blockers: 0, blocking: 0, fixTaskId: '', findings: [] });
    vi.mocked(results.git).mockImplementation((_repo, args) => Promise.resolve(args[0] === 'merge-base' ? err('new work since the clean review') : ok(args.includes('--name-only') ? 'README.md\0' : reviewRef('new-tip'))));
    const start = vi.fn<StartTask>().mockImplementation((job) => {
      h.store.updateTask(job, { base: reviewRef('new-tip'), adapter: 'reviewer', report: JSON.stringify(emptyReport()) });
      reportDone(h, job);
    });
    const loop = highLoop(h, { start, reviewerFor: () => 'reviewer' });
    try {
      if (by === 'automatic') reportDone(h, id);
      else expect((await loop.review(id)).ok).toBe(true);
      await vi.waitFor(() => { expect(taskIn(h.store, id)?.review?.upTo).toBe(reviewRef('new-tip')); });
      expect(start).toHaveBeenCalledTimes(1);
      expect(h.asker.pending()).toHaveLength(0);
      expect(h.seen.filter((e) => e.type === 'task.reviewed')).toHaveLength(6);
    } finally { loop.stop(); h.store.close(); }
  });

  it('no second round: one fix task, its check still red at its end, and what it left is a note', async () => {
    const h = recordedHarness();
    const finding = { path: 'save.ts', line: 1, severity: 'must-fix' as const, claim: 'the shutdown path loses updates', check: CHECK };
    const { id, start } = reviewedWriter(h, tip, [finding]);
    const ran = ranChecks('shown');
    const loop = doneUnder(h, id, { start });
    try {
      await vi.waitFor(() => { expect(fixesOf(h.store, id)).toHaveLength(1); });
      const row = fixesOf(h.store, id).at(-1);
      if (row === undefined) throw new Error('missing feedback task');
      h.store.updateTask(row.id, { branch: `fix-${row.id}` });
      reportDone(h, row.id);
      await vi.waitFor(() => { expect(h.seen.some((e) => e.type === 'task.review-accepted' && e.noted !== undefined)).toBe(true); });
      expect([ran.mock.calls.length, fixesOf(h.store, id).length, h.asker.pending(), taskIn(h.store, id)?.review?.blocking]).toEqual([1, 1, [], 0]);
      expect(findingsOf(h.store, id).map((f) => f.severity)).toEqual(['nit']);
      // The fix finishing again ends no second round and files no second fix.
      reportDone(h, row.id);
      await settled();
      expect([fixesOf(h.store, id).length, start.mock.calls.filter((c) => c[2] === 'implement').length, ran.mock.calls.length, h.seen.filter((e) => e.type === 'task.review-accepted').length]).toEqual([1, 1, 1, 1]);
      // The root finishing as it was buys no review of it: nothing new to read.
      const bought = start.mock.calls.length;
      reportDone(h, id);
      await settled();
      await vi.waitFor(() => { expect(loop.reviewing(id)).toBe(false); });
      expect(start.mock.calls.length).toBe(bought);
    } finally { loop.stop(); h.store.close(); }
  });
});

// Decision 22 (2026-11-16): a review's correction goes back into the writer's own session, warm and with its context,
// where that session can be reopened; a new fix task only where it cannot. Same task, same rounds, same request.
describe('a correction on the default loop goes back into the writer’s session', () => {
  const tip = reviewedTipHooks();
  const findings = [
    { path: 'save.ts', line: 1, severity: 'must-fix' as const, claim: 'the shutdown path loses updates', check: CHECK },
    { path: 'save.ts', line: 2, severity: 'blocker' as const, claim: 'a crash mid-write corrupts the file', check: CHECK },
    { path: 'save.ts', line: 3, severity: 'nit' as const, claim: 'name the constant' },
  ];
  /** The runner's session doors: `refusal` is why its saved session cannot reopen, null where it can. A `whenIdle` that
   *  never settles stands for a daemon that dies between the verdict and the resume. */
  const sessionRunner = (refusal: string | null, idle: Promise<undefined> = Promise.resolve(undefined)) => ({
    whenIdle: vi.fn(() => idle), tell: vi.fn<SessionTeller['tell']>(() => ok('queued')),
    resume: vi.fn<SessionTeller['resume']>(() => Promise.resolve(ok(emptyReport()))), reopens: vi.fn(() => refusal), giveBack: vi.fn(),
  });
  const reviewed = (runner: ReturnType<typeof sessionRunner>) => {
    const h = recordedHarness();
    const { id, start } = reviewedWriter(h, tip, findings);
    const options = { ...h, repo: '/repo', start, saved: 'on' as const, save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' };
    const loop = createReview({ ...options, runner });
    reportDone(h, id);
    return { h, id, start, options, loop };
  };
  const filedFixes = (r: ReturnType<typeof reviewed>): number => fixesOf(r.h.store, r.id).length;

  // A trivial change gets no review of its own; one the user asked for is owed until the commit on the branch was read.
  it('a trivial task the user had reviewed has its repair read too, and is never said unread over that verdict', async () => {
    const h = recordedHarness();
    const runner = sessionRunner(null);
    const { judge, asked } = judgeSaying({ depth: 'none' });
    // Nits alone: nothing goes to a round, and new work is what the next review reads.
    const { id, start } = reviewedWriter(h, tip, findings.map((f) => ({ path: f.path, line: f.line, severity: 'nit', claim: f.claim })), withSpec('persist pending updates', { ...SPEC, size: 'trivial' }));
    const loop = createReview({ ...h, repo: '/repo', judge, runner, start, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
    const waived = (): number => h.seen.filter((e) => e.type === 'task.unreviewed').length;
    try {
      reportDone(h, id);
      await vi.waitFor(() => { expect([waived(), loop.reviewing(id)]).toEqual([1, false]); }, { timeout: 10_000 });
      expect((await loop.review(id)).ok).toBe(true);
      await vi.waitFor(() => { expect([h.seen.some((e) => e.type === 'task.reviewed'), loop.reviewing(id)]).toEqual([true, false]); }, { timeout: 10_000 });
      expect(runner.resume).not.toHaveBeenCalled();
      const bought = start.mock.calls.length;
      // The session's repair: a commit the verdict on record never read.
      vi.mocked(results.git).mockImplementation((_repo, args) => Promise.resolve(args[0] === 'merge-base' ? err('new commits since review') : ok(reviewRef('repaired-tip'))));
      reportDone(h, id);
      await vi.waitFor(() => { expect([start.mock.calls.length > bought, loop.reviewing(id)]).toEqual([true, false]); }, { timeout: 10_000 });
      expect(start.mock.calls[bought]?.[2]).toBe('review');
      expect(taskIn(h.store, start.mock.calls[bought]?.[0] ?? '')?.reviewOf).toBe(id);
      expect([waived(), taskIn(h.store, id)?.lastAction.includes('not reviewed: the task was sized as trivial')]).toEqual([1, false]);
      expect(asked.depth).toHaveLength(0);
    } finally { loop.stop(); h.store.close(); }
  });

  // A trial's chat asked for a review two seconds after the merge: it was filed on the branch the merge had removed.
  it('files no review of work that has landed, and says it is merged', async () => {
    const h = recordedHarness(), { id, start } = reviewedWriter(h, tip, []);
    const loop = createReview({ ...h, repo: '/repo', judge: judgeSaying({ depth: 'none' }).judge, runner: sessionRunner(null), start, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
    try {
      expect(h.store.updateTask(id, { state: 'merged' }).ok).toBe(true);
      const before = h.seen.length;
      expect(await loop.review(id)).toEqual(err(`task #${id} is merged already, so no review of it was started — /report ${id} has the details`));
      expect([start.mock.calls.length, h.seen.length - before]).toEqual([0, 0]);
    } finally { loop.stop(); h.store.close(); }
  });

  it.each([null, 'its checkout is not the one it ran in'])('a must-fix verdict goes to the saved session once, or files exactly one fix (refusal: %s)', async (refusal) => {
    const runner = sessionRunner(refusal);
    const r = reviewed(runner);
    try {
      await vi.waitFor(() => { expect(r.h.seen.filter((e) => e.type === 'task.reviewed')).toMatchObject([{ taskId: r.id, blocking: 2 }]); }, { timeout: 10_000 });
      // The sixth walk, 2026-11-29: where they go is decided once, on the verdict; no standing line says it a second time.
      const verdict = r.h.seen.find((e) => e.type === 'task.reviewed');
      expect([verdict?.type === 'task.reviewed' && verdict.inSession === true, r.h.seen.some((e) => e.type === 'task.alert' && e.detail.includes('must-fix standing'))]).toEqual([refusal === null, false]);
      if (refusal === null) {
        await vi.waitFor(() => { expect(runner.resume).toHaveBeenCalledExactlyOnceWith(r.id, undefined, 'review'); });
        expect(runner.tell).toHaveBeenCalledExactlyOnceWith(r.id, expect.stringContaining('the shutdown path loses updates'), 'briefy');
        const sent = String(runner.tell.mock.calls[0]?.[1]);
        expect(sent).toContain('a crash mid-write corrupts the file');
        expect(sent).not.toContain('name the constant');
        expect(runner.giveBack).not.toHaveBeenCalled();
      } else {
        expect(runner.tell).not.toHaveBeenCalled();
        expect(runner.resume).not.toHaveBeenCalled();
        expect(runner.giveBack).toHaveBeenCalledWith(r.id);
        expect(r.start.mock.calls.find((c) => c[2] === 'implement')?.[1]).toContain('a crash mid-write corrupts the file');
      }
      expect(filedFixes(r)).toBe(refusal === null ? 0 : 1);
      expect(r.start.mock.calls.filter((c) => c[2] === 'implement')).toHaveLength(refusal === null ? 0 : 1);
    } finally { r.loop.stop(); r.h.store.close(); }
  });

  // Work the user took off the board while its review was out is held the same way: no fix round is theirs unasked.
  it.each([
    ['cut', null, [0, 0, 0]], ['cut', 'its checkout is gone', [0, 0, 0]], ['removed', null, [0, 0, 0]], [null, null, [1, 1, 0]], [null, 'its checkout is gone', [0, 0, 1]],
  ] as const)('a review out when the phone that started the work is cut off keeps its must-fix as notes, and nothing takes them up (held: %s, refusal: %s)', async (held, refusal, taken) => {
    const h = recordedHarness(), { id, start } = reviewedWriter(h, tip, findings), runner = sessionRunner(refusal), cut = held !== null;
    const words = held === 'removed' ? `you removed it from the board — /merge ${id} lands it` : 'a phone that was cut off started it';
    const cutting = vi.fn<StartTask>().mockImplementation((...args) => {
      if (held === 'cut') markCutOff(h.store, id);
      if (held === 'removed') markRemoved(h.store, id);
      start(...args);
    });
    const loop = highLoop(h, { runner, start: cutting, reviewerFor: () => 'reviewer:model-b' });
    reportDone(h, id);
    try {
      await vi.waitFor(() => { expect([verdictsOf(h).length, runner.tell.mock.calls.length, runner.resume.mock.calls.length, fixesOf(h.store, id).length]).toEqual([1, ...taken]); }, { timeout: 10_000 });
      await settled();
      expect([runner.resume.mock.calls.length + fixesOf(h.store, id).length, cutting.mock.calls.filter((c) => c[2] === 'review').length]).toEqual([cut ? 0 : 1, 1]);
      const notes = findingsOf(h.store, id).filter((f) => f.claim.includes(`its fix round could not start: ${words}`));
      expect([notes.length, taskIn(h.store, id)?.review?.blocking]).toEqual(cut ? [2, 0] : [0, 2]);
    } finally { loop.stop(); h.store.close(); }
  });

  it.each([true, false])('a review a restart left unsaid is not bought again for work of a cut-off phone, and its row says so (cut off: %s)', async (cut) => {
    const h = recordedHarness(), { id, start } = reviewedWriter(h, tip, []);
    reportDone(h, id);
    if (cut) markCutOff(h.store, id);
    const next = highLoop(h, { start, unattended: () => true, reviewerFor: () => 'reviewer:model-b' }), said = (): readonly unknown[] => [start.mock.calls.length, taskIn(h.store, id)?.lastAction.includes('no verdict — a phone that was cut off started it')];
    next.recover(id);
    await vi.waitFor(() => { expect(said()).toEqual(cut ? [0, true] : [1, false]); }, { timeout: 10_000 });
    await settled();
    expect(said()).toEqual(cut ? [0, true] : [1, false]);
    next.stop();
    h.store.close();
  });

  it.each([null, 'its checkout is gone'])('a restart between the verdict and its resume takes the findings up once: reopened or one fix, never both (refusal: %s)', async (refusal) => {
    const dead = sessionRunner(null, new Promise<undefined>(() => undefined));
    const r = reviewed(dead);
    const runner = sessionRunner(refusal);
    // The resumed session runs: the row leaves `done`, as the runner's requeue leaves it.
    runner.resume.mockImplementation((id) => { r.h.store.updateTask(id, { state: 'running', lastAction: 'correcting the findings' }); return Promise.resolve(ok(emptyReport())); });
    const boots: Review[] = [];
    try {
      await vi.waitFor(() => { expect(taskIn(r.h.store, r.id)?.lastAction).toBe(`review feedback pending for task #${r.id} — continuing in its saved session`); }, { timeout: 10_000 });
      r.loop.stop();
      boots.push(createReview({ ...r.options, runner }));
      await vi.waitFor(() => { expect(runner.resume.mock.calls.length + filedFixes(r)).toBe(1); });
      boots.push(createReview({ ...r.options, runner }));
      await settled();
      expect([runner.tell.mock.calls.length, runner.resume.mock.calls.length, filedFixes(r)]).toEqual(refusal === null ? [1, 1, 0] : [0, 0, 1]);
      expect([dead.tell.mock.calls.length, dead.resume.mock.calls.length]).toEqual([0, 0]);
    } finally { for (const boot of boots) boot.stop(); r.h.store.close(); }
  });
});

describe('worker reviews keep depth by size', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it.each([
    { size: 'trivial', sessions: 0 },
    { size: 'small', sessions: 1 },
    { size: 'large', sessions: 1 },
  ] as const)('$size: preserves depth, links live sessions and accounts for each review once', async ({ size, sessions }) => {
    const w = await workerReview(size);
    const { r, pending, loop, id, finding, head } = w;
    try {
      expect(await until(() => size === 'trivial' ? !loop.reviewing(id) : pending.length === sessions, 10_000)).toBe(true);
      expect(r.h.seen.filter((e) => e.type === 'review.priced').map((e) => e.reviewTaskId)).toEqual(pending.map(([taskId]) => taskId));
      expect(r.h.seen.filter((e) => e.type === 'task.reviewed')).toEqual([]);
      await finishedAt(w, size);
      expect(r.starts).toHaveLength(sessions);
      expect(taskCost(r.h.store, id)).toMatchObject({ costUsd: 0, reviews: pending.map(([taskId]) => ({ taskId, costUsd: 0.2 })) });
      if (size !== 'trivial') {
        const from = size === 'large' ? 'HEAD' : head;
        expect(r.starts[0]).toMatchObject({ mode: 'review', against: 'writer-cli:model-a', from });
        expect(r.starts[0]?.line.includes('This is a short reviewer job.')).toBe(size !== 'large');
        expect(r.h.seen.find((e) => e.type === 'task.created' && e.taskId === r.starts[0]?.id)).toMatchObject({ start: { from, against: 'writer-cli:model-a' } });
        // Both depths ask each must-fix for its check; only Briefy executes it, after the fix round.
        for (const s of r.starts.slice(0, sessions)) {
          expect(s.line).toContain(RUN_REQUEST);
          expect(s.line.includes('do not edit files, run checks')).toBe(size !== 'large');
        }
      }
      if (size === 'small') {
        const verdicts = r.h.seen.filter((e) => e.type === 'task.reviewed');
        expect(verdicts.map((e) => e.findings)).toEqual([Array.from({ length: sessions }, () => finding)]);
        expect(findingsOf(r.h.store, id)).toEqual(Array.from({ length: sessions }, () => finding));
      }
    } finally { loop.stop(); }
  });

  // #2344 (2026-10-28): paused for an update, the short job's caller read it as failed and filed a session review as the
  // daemon left; nothing started that one. An update's pause is no answer: the job's own end is.
  it('waits through an update’s pause for the short job’s own answer, filing no session review in its place', async () => {
    const w = await workerReview('small');
    const { r, pending, loop, id, finding } = w;
    try {
      const args = await firstStart(pending);
      r.h.bus.emit({ type: 'task.paused', taskId: args[0], why: FOR_AN_UPDATE, lift: `/resume ${args[0]}` });
      await reviewOnce(w, args);
      expect(pending).toHaveLength(1);
      expect(findingsOf(r.h.store, id)).toEqual([finding]);
    } finally { loop.stop(); }
  });

  // A fresh session can use the same subscription: with no other model a fresh session of the writer's own model reads
  // it, so the review lands instead of standing failed.
  // Only a big change takes the full session; a small one is a short job in a fresh session.
  it.each([{ size: 'small', sessions: 1 }, { size: 'large', sessions: 1 }] as const)('$size: one vendor reads it in a fresh session of the writer’s model, discloses independence and lands its verdict', async ({ size, sessions }) => {
    const w = await workerReview(size, false);
    const { r, pending, loop, id, reviewer, finding } = w;
    const each = <T,>(value: T): readonly T[] => Array.from({ length: sessions }, () => value);
    try {
      expect(await until(() => pending.length === sessions, 10_000)).toBe(true);
      expect(pending.map((args) => args[1].includes('This is a short reviewer job.'))).toEqual(each(size !== 'large'));
      // No writer exclusion: the fresh session is on the writer's own model.
      expect(pending.map((args) => args[3]?.against ?? '')).toEqual(each(''));
      if (size === 'large') expect(pending.map((args) => [args[3], args[1].includes('git diff')])).toEqual([[{ from: 'HEAD' }, true]]);
      const alerts = r.h.seen.flatMap((e) => e.type === 'task.alert' && e.kind === 'model-mismatch' ? [e.detail] : []);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toContain('not independent');
      expect(alerts[0]).toContain(reviewer);
      // The row never promises a call on another model where there is none to make it: it says whose model reads it.
      expect(r.h.seen.some((e) => e.type === 'task.alert' && e.detail.includes('one call on another model'))).toBe(false);
      expect(r.h.seen.some((e) => e.type === 'task.alert' && e.detail.includes('a small change — one call in a fresh session of the writer’s model'))).toBe(size !== 'large');
      await finishedAt(w, size);
      expect(r.h.seen.filter((e) => e.type === 'task.reviewed' && e.taskId === id).map((e) => e.type === 'task.reviewed' && e.findings)).toEqual([each(finding)]);
      expect(taskIn(r.h.store, id)?.review?.state).toBe('reviewed');
      expect(findingsOf(r.h.store, id)).toEqual(each(finding));
      expect(pending).toHaveLength(sessions);
    } finally { loop.stop(); }
  });
});

/** The reviewer's answer to every short job, each brief it was asked kept in `asked`. */
const replying = (answer: string, asked: string[] = []) => (line: string): string => { asked.push(line); return answer; };
/** The review of `id` that waits for a slot: the one the loop asked for. */
const askedAgain = (h: ReturnType<typeof bootHarness>, id: string): string => taskRows(h.store).find((r) => r.reviewOf === id && r.state === 'queued')?.id ?? '';
const timesOut = (h: ReturnType<typeof bootHarness>, reviewId: string): void => {
  h.store.updateTask(reviewId, { state: 'failed' });
  h.bus.emit({ type: 'task.failed', taskId: reviewId, message: 'it timed out' });
};
/** The loop over this harness, recording the briefs it starts; `judge`, `saved`, the repo and the reviewer's `answer` to
 *  each short reviewer job (`review-fixture.ts answeringReviews`) as the case needs them. */
const reviewing = (h: ReturnType<typeof bootHarness>, started: string[], o: { readonly judge?: Arbiter; readonly saved?: 'on' | 'off'; readonly repo?: string; readonly answer?: (line: string) => string; readonly froms?: string[]; readonly unattended?: true } = {}): Review => {
  const rest: StartTask = (_id, brief, _mode, opts) => { started.push(brief); o.froms?.push(opts?.from ?? ''); };
  return createReview({ store: h.store, bus: h.bus, asker: h.asker, repo: o.repo ?? '', ...(o.unattended === undefined ? {} : { unattended: () => true }), start: o.answer === undefined ? rest : answeringReviews(h, o.answer, rest), reviewerFor: () => '', saved: o.saved ?? 'on', save: () => Promise.resolve(), ...(o.judge === undefined ? {} : { judge: o.judge }) });
};

const closeGitReview = (review: Review, git: { readonly mockRestore: () => void }, h: ReturnType<typeof bootHarness>): void => {
  review.stop();
  git.mockRestore();
  h.store.close();
};

const requestedReview = async (h: ReturnType<typeof bootHarness>, id: string): Promise<readonly string[]> => {
  const started: string[] = [], review = reviewing(h, started);
  try { expect((await review.review(id)).ok).toBe(true); return started; }
  finally { review.stop(); }
};

describe('the reviewer’s request', () => {
  it('keeps an unmeasured conditional remedy and extra evidence out of ordinary review prompts', async () => {
    const h = bootHarness();
    const id = filedTask(h, BRIEF, { base: reviewRef('original'), branch: 'work', state: 'done', report: 'worker evidence sentinel' });
    try {
      const prompts = await requestedReview(h, id);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain(`git diff ${reviewRef('original')}..HEAD`);
      expect(prompts[0]).not.toContain('list every must-fix in this pass');
      expect(prompts[0]).not.toContain('worker evidence sentinel');
      expect(prompts[0]).not.toContain('Recorded check output:');
    } finally { h.store.close(); }
  });

  it.each([
    { name: 'unchecked, spent', check: undefined, rounds: 1, room: '', reason: ROUND_SPENT, shows: ROUND_SPENT },
    { name: 'spent', check: CHECK, rounds: 1, room: '', reason: ROUND_SPENT, shows: ROUND_SPENT },
    { name: 'room', check: CHECK, rounds: 0, room: 'cli', reason: 'its fix round could not start: the room owns these findings', shows: 'its driver must address them' },
    { name: 'filing', check: CHECK, rounds: 0, room: '', reason: 'its fix round could not start: the blockers could not be filed as a fix task', shows: 'disk full' },
  ])('says on the row why a blocking session verdict files no fix ($name), setting its must-fix down as a note', async ({ name, check, rounds, room, reason, shows }) => {
    const repo = await fixtureRepo({ 'src/a.ts': 'export const a = 1;\n' }, 'base');
    const base = headSha(repo);
    const found = { path: 'src/a.ts', line: 1, severity: 'must-fix' as const, claim: 'the required value is missing', ...(check === undefined ? {} : { check }) };
    const h = recordedHarness();
    const id = filedTask(h, 'supply the value', { base, branch: 'HEAD', state: 'done', room });
    for (let round = 0; round < rounds; round += 1) filedTask(h, 'fix the value', { reviewOf: id, base, branch: 'HEAD', state: 'done' });
    const reviewId = filedTask(h, 'review the value', { mode: 'review', reviewOf: id, branch: 'HEAD', base, state: 'done', report: JSON.stringify(emptyReport({ summary: 'read the change', findings: [found] })) });
    const started: string[] = [];
    const review = reviewing(h, started, { repo, saved: 'off' });
    if (name === 'filing') vi.spyOn(h.store, 'addTaskFrom').mockReturnValue(err(new Error('disk full')));
    try {
      reportDone(h, reviewId);
      expect(await until(() => h.seen.some((e) => e.type === 'task.reviewed'), 10_000)).toBe(true);
      expect(h.seen.find((e) => e.type === 'task.reviewed')).toMatchObject({ taskId: id, blockers: 0, blocking: 0, fixTaskId: '' });
      const said = taskIn(h.store, id)?.lastAction ?? '';
      expect([said.startsWith(`1 must-fix kept as a note: ${reason}`), said.includes(shows), said.endsWith(`— the work goes on · /review ${id} reads them`)]).toEqual([true, true, true]);
      const [noted] = findingsOf(h.store, id);
      expect([noted?.severity, noted?.claim.startsWith(`not a blocker, as ${reason}`), noted?.claim.endsWith(found.claim)]).toEqual(['nit', true, true]);
      expect(started).toEqual([]);
    } finally { review.stop(); }
  });

  // These prompt-only fixtures have no Git repository; the changed-path reader is their boundary.
  beforeEach(stubReviewChanges);
  afterEach(() => { vi.restoreAllMocks(); });

  it('shares one pending review of the newest fix when the root or an earlier fix is requested again', async () => {
    const h = bootHarness();
    const root = filedTask(h, BRIEF, { branch: 'feat/original', state: 'done' });
    const oldReview = filedTask(h, 'review the original', { mode: 'review', reviewOf: root, state: 'failed' });
    const first = filedTask(h, 'first fix', { reviewOf: oldReview, branch: 'fix/first', state: 'done' });
    const nextReview = filedTask(h, 'review the first fix', { mode: 'review', reviewOf: first, state: 'done' });
    const newest = filedTask(h, 'next fix', { reviewOf: nextReview, branch: 'fix/newest', state: 'done' });
    const froms: string[] = [];
    const loop = reviewing(h, [], { froms });
    try {
      const answers = [];
      for (const id of [root, first]) {
        expect(await reviewRead(h.store, '', id, true)).toBeNull();
        answers.push(await loop.review(id, true));
      }
      expect(answers[0]).toEqual(ok(expect.stringMatching(new RegExp(`^task #\\d+ reviews #${newest}$`, 'u'))));
      expect(answers[1]).toEqual(answers[0]);
      expect(froms).toEqual(['fix/newest']);
      const rows = h.store.tasks();
      expect(rows.ok && rows.value.filter((r) => r.mode === 'review' && r.reviewOf === newest).map((r) => r.state)).toEqual(['queued']);
      expect(rows.ok && fixesIn(rows.value, root).map((r) => r.id)).toEqual([first, newest]);
      h.store.updateTask(newest, { branch: '' });
      expect(await loop.review(root, true)).toEqual(err(`task #${newest} has no branch to review`));
      expect(froms).toHaveLength(1);
    } finally { loop.stop(); }
  });

  it('carries the diff and the spec, and asks for gaps rather than style', () => {
    const line = reviewLineOf({ id: '7', brief: BRIEF, base: 'abc123' });
    expect(line).toContain('git diff abc123..HEAD');
    // A one-call review is handed the diff under the ask (fix 4), so its line says so rather than naming git.
    const attached = reviewLineOf({ id: '7', brief: BRIEF, base: 'abc123' }, 'attached');
    expect(attached).toContain('Its diff follows.');
    expect(attached).not.toContain('git diff');
    // Both review depths ask each must-fix for a check Briefy runs after its one fix round; one without goes back too, and is a note.
    for (const prompt of [line, attached]) {
      expect(prompt).toContain(RUN_REQUEST);
      expect(prompt).toContain('A must-fix with no check goes back too, but nothing then shows it fixed');
      expect(prompt).not.toContain('review_check');
    }
    expect(line).toContain('Accept: WHEN a todo is added, THE SYSTEM SHALL show it in the list');
    expect(line).toContain('Omission: WHEN the list is empty, THE SYSTEM SHALL render an empty state');
    // S171: a task given two fixes did one, and its review passed it without naming the missing half.
    expect(line).toContain(REVIEW_REQUEST);
    expect(line).toContain('a finding the task was given that the diff does not settle is unmet');
    // Criteria stay in the spec; user constraints remain canonical clauses even if no Accept restates them.
    expect(line).toContain('Constraint: do not touch the fixtures');
    expect(line).toContain('File:line citations in prose or findings are evidence, not an allowed-file list.');
    expect(line).not.toContain('It was told:');
    expect(line).not.toContain('It had to satisfy:');
    // root-cause:3bb5be7a: the writer's evidence order told the reviewer to run a command per Accept line — the
    // verifier's checks again, inside the review's 2 min — and a pending spec's ask told it to build.
    expect(line).not.toContain(EVIDENCE_RULE);
    // A brief kept before 2026-12-08 may still end with the ask for the worker's own spec: no reviewer reads it.
    const asked = 'Spec: before you change anything, write your own short spec in your first reply as these labelled lines. Then build it.';
    const pending = reviewLineOf({ id: '7', brief: `${BRIEF}\n${asked}`, base: 'abc123' });
    expect(pending).not.toContain(asked);
    expect(pending).toContain('Accept: WHEN a todo is added, THE SYSTEM SHALL show it in the list');
  });

  // Decision 21 (2026-11-16): a weak or missing test blocks only where the request asks for it, at every effort and
  // tests word — the bench ran with tests on, where no review was told so, and its must-fix on test strength each filed
  // a fix round (420-550k).
  // The ask reads neither the effort nor the tests word now (`review-session.ts asksOf`), so it is one ask at every one.
  it('a weak or missing test is a nit unless the request asks for it, at every effort and tests word', () => {
    expect(reviewLineOf({ id: '7', brief: BRIEF, base: 'abc123' }, 'attached')).toContain('Unless the request itself asks for that test, a weak test is a nit at every effort, and a missing test is a nit; must-fix is for what breaks the task');
  });

  it('still carries the clauses for a task filed before specs existed', () => {
    const line = reviewLineOf({ id: '7', brief: 'add a todo app\nConstraint: do not touch the fixtures\nDone when: it is committed', base: '' });
    expect(line).toContain('It was told: do not touch the fixtures');
    expect(line).toContain(REVIEW_REQUEST);
  });

  // A one-line partial fix was titled complete with two of its three asks untouched: the asks were in plain words, with
  // no "Done when", so no line listed them. The reviewer reads the request itself and names each ask left undone.
  it('has the reviewer check each ask of the request in its own words, with no Done when line', () => {
    const line = reviewLineOf({ id: '7', brief: 'fix the parser, keep the old flag, and add tests for those three cases', base: '' });
    expect(line).toContain('Review the change task #7 made on this branch: fix the parser, keep the old flag, and add tests for those three cases');
    expect(line).toContain(`${REVIEW_REQUEST} or only partly done as a must-fix that quotes it`);
  });

  it('is what the review task is actually started with', async () => {
    const h = bootHarness();
    const filed = filedTask(h, BRIEF, { branch: 'briefy/task-1', base: 'abc123' });
    const started = await requestedReview(h, filed);
    expect(started).toHaveLength(1);
    expect(started[0]).toContain(REVIEW_REQUEST);
    expect(started[0]).toContain('Interface: addTodo(text: string): Todo');
    // A review row keeps where it starts across a restart (`review-session.ts keepStart`).
    expect(h.seen.filter((e) => e.type === 'task.created').map((e) => 'start' in e)).toEqual([true]);
  });

  it('tells the reviewer what the verifier saw the change do to the tests, and nothing when it did nothing', async () => {
    const h = recordedHarness();
    const briefsAfter = async (branch: string, checks: Extract<Stamped, { type: 'task.verified' }>['checks']): Promise<readonly string[]> => {
      const id = filedTask(h, BRIEF, { branch, base: 'abc123' });
      h.bus.emit({ type: 'task.verified', taskId: id, passed: true, checks });
      return requestedReview(h, id);
    };
    const cut = { name: TEST_FILES, ok: true, warning: true as const, evidence: 'warning: src/a.test.ts deleted — read why before you merge', rule: '' };
    const told = await briefsAfter('briefy/task-1', [cut]);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(`The verifier saw test files of the base changed — ${cut.evidence}.`);
    const quiet = await briefsAfter('briefy/task-2', [{ name: TEST_FILES, ok: true, evidence: 'no test file of the base changed', rule: '' }]);
    expect(quiet).toHaveLength(1);
    expect(quiet[0]).not.toContain('The verifier saw test files of the base changed');
    expect(quiet[0]).not.toContain('The verifier saw that');
    // A declared check's own files the task changed: the reviewer reads that part of the diff too.
    const pinned = await briefsAfter('briefy/task-3', [{ name: 'typecheck', ok: true, warning: true, pinned: ['scripts/tsc.sh'], evidence: 'warning: ran with the base’s script', rule: '' }]);
    expect(pinned[0]).toContain('The verifier saw that this task changed files its declared checks run, and they ran as it left them and as the base has them — typecheck: scripts/tsc.sh. Read that part of the diff');
    expect(quiet[0]).not.toContain('still red');
    // Work taken with a declared check red the same way before the task began: the reviewer weighs it against the task.
    const red = filedTask(h, BRIEF, { branch: 'briefy/task-4', base: 'abc123' });
    h.bus.emit({ type: 'task.verified', taskId: red, passed: false, checks: [{ name: 'test', ok: false, evidence: '1 failed', rule: '' }] });
    h.bus.emit({ type: 'task.alert', taskId: red, kind: 'declared', detail: 'still red, as before', onBase: { tests: 1, branch: 'main' } });
    expect((await requestedReview(h, red))[0]).toContain('The work was taken with declared checks still red: test, red the same way before the task began. Say whether the task asked for them to pass.');
  });

  // A review must not ask again what the user has settled on the task's cards. The reviewer reads those as settled
  // scope, above the spec — and only the user's own.
  it('carries the user’s settled card answers above the spec, as decisions not to ask again', async () => {
    const h = bootHarness();
    const id = filedTask(h, BRIEF, { branch: 'briefy/task-215', base: 'abc123' });
    const inherited = 'Keep the cited IDs.\n\nThe owner settled it: preserve the existing test and fix the implementation.';
    const goal = h.store.addGoal('Keep settlements across tasks', inherited);
    if (!goal.ok) throw goal.error;
    h.store.updateTask(id, { goalId: goal.value });
    const at = (hour: number, minute: number): number => new Date(2026, 9, 15, hour, minute).getTime();
    const settledOn: readonly (readonly [number, string, string])[] = [
      [at(4, 51), 'Keep the cited IDs in the short merge message?', 'Yes, keep them'],
      [at(5, 12), 'Touch the fixtures?', 'Yes, the snapshot fixture only'],
      [at(5, 16), 'Rename the router?', 'No, leave the router as it is'],
      [at(5, 19), 'Add the empty state now?', 'Yes, in this task'],
    ];
    settledOn.forEach(([when, question, answer], i) => h.store.appendEvent({ type: 'task.answered', taskId: id, question, answer, from: 'user', seq: i + 1, at: when, repo: '' }));
    h.store.appendEvent({ type: 'task.answered', taskId: id, question: 'Squash the commits?', answer: 'yes', from: 'supervisor', seq: 9, at: at(5, 30), repo: '' });
    const started = await requestedReview(h, id);
    const line = started[0] ?? '';
    const settled = line.indexOf('are settled');
    expect(settled).toBeGreaterThan(0);
    expect(line).toContain(`The owner's decisions on scope for task #${id}`);
    expect(line).toContain('none of them is to be asked again');
    expect(line).toContain(`For goal ${goal.value}, you said:\n${inherited}`);
    expect(line.indexOf(inherited)).toBeLessThan(line.indexOf('Accept: WHEN a todo is added'));
    expect(line).toContain("They never lift repository rules, the sandbox, a card or a secret's protection");
    for (const [when, question, answer] of settledOn) {
      const said = line.indexOf(`- ${localMinute(when)} you answered "${question}": ${answer}`);
      expect(said).toBeGreaterThan(settled);
      expect(said).toBeLessThan(line.indexOf('Accept: WHEN a todo is added'));
    }
    expect(line).toContain('2026-10-15 04:51');
    expect(line).toContain('2026-10-15 05:19');
    expect(line).not.toContain('Squash the commits?');
    // With nothing said by the user, the line is what it was.
    expect(reviewLineOf({ id, brief: BRIEF, base: 'abc123' }, 'git', { owner: '' })).toBe(reviewLineOf({ id, brief: BRIEF, base: 'abc123' }));
    expect(reviewLineOf({ id, brief: BRIEF, base: 'abc123' })).not.toContain('are settled');
  });
});

describe('a fix task filed from a blocker', () => {
  it('carries the same spec, so it is judged by the same acceptance list', () => {
    const line = fixLineOf({ id: '7', brief: BRIEF }, [{ path: 'src/todo.ts', line: 12, severity: 'blocker', claim: 'the empty state is missing' }]);
    expect(line).toContain('Fix what the review of task #7 found');
    expect(line).toContain('Constraint: do not touch the fixtures');
    expect(line).toContain('Accept: WHEN a todo is added, THE SYSTEM SHALL show it in the list');
    expect(line).toContain('Assumed: which store? — assumed: localStorage');
  });
});

describe('how much review a finished task is worth: the judge’s call for a trivial change (fix 3, gate c; task row 60)', () => {
  onHost('suppresses automatic and explicit reviews for a real empty handoff commit', async () => {
    const repo = await fixtureRepo({ 'README.md': 'The prerequisite store has not landed.\n' }, 'base');
    const base = headSha(repo);
    gitSync(repo, ['commit', '--allow-empty', '-qm', 'Record a committed handoff for the blocked implementation']);
    const h = bootHarness(), started: string[] = [];
    const review = reviewing(h, started, { repo });
    const id = filedTask(h, 'Blocked by the missing store; record the handoff', { branch: 'HEAD', base, state: 'done', report: reportJson(['src/store-prs.ts']) });
    try {
      reportDone(h, id);
      await vi.waitFor(() => { expect(review.reviewing(id)).toBe(false); });
      expect(taskIn(h.store, id)?.lastAction).toBe('review: none · no changes to review');
      expect(await review.review(id, true)).toEqual(ok('review: none · no changes to review'));
      expect(started).toEqual([]);
      expect(taskRows(h.store).map((row) => row.id)).toEqual([id]);
      expect(h.seen.filter((e) => e.type === 'task.reviewed')).toEqual([]);
      expect(unreviewed(h)).toMatchObject([{ taskId: id, why: 'unchanged' }]);
    } finally { review.stop(); h.store.close(); }
  });

  /** These cases have no repo to measure, so the judge's word is the depth: a session, the review they are about. The
   *  loop reads the diff before it asks, so the case waits for it to finish (`idle`). */
  const toSession = (h: ReturnType<typeof bootHarness>, started: string[]): { readonly review: Review; readonly idle: (id: string) => boolean } => {
    const review = reviewing(h, started, { judge: judgeSaying({ depth: 'session' }).judge });
    return { review, idle: (id) => !review.reviewing(id) };
  };

  /** `before`: what a case writes on the task between its filing and its end — what its checks kept, the user's words.
   *  `origin`: who filed it, as the product files it. */
  const done = async (h: ReturnType<typeof bootHarness>, brief: string, paths: readonly string[] = ['README.md'], { before, idle, origin, ...patch }: TaskPatch & { readonly before?: (id: string) => void; readonly idle?: (id: string) => boolean; readonly origin?: Origin } = {}): Promise<string> => {
    const id = filedTask(h, brief, { branch: 'briefy/task-1', base: 'abc123', state: 'done', summary: 'done: added it', report: reportJson(paths), ...patch }, origin);
    before?.(id);
    // These depth-policy cases have no repository; supply the changed paths at the Git boundary.
    const changed = vi.spyOn(branchDiff, 'reviewChanges').mockResolvedValue(ok(paths.map((file) => ({ file, added: 1, removed: 0 }))));
    try {
      h.bus.emit({ type: 'task.done', taskId: id, summary: 'done: added it', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-1', firstDone: false, reviewOf: null });
      await settled();
      if (idle !== undefined) expect(await until(() => idle(id), 10_000)).toBe(true);
    } finally { changed.mockRestore(); }
    return id;
  };

  /** A finished task on an empty handoff commit, with git answering as `answer` says. */
  const handoff = (answer: (args: readonly string[]) => Result<string, string>) => {
    const h = bootHarness(), started: string[] = [], review = reviewing(h, started);
    const git = vi.spyOn(results, 'git').mockImplementation((_repo, args) => Promise.resolve(answer(args)));
    const id = filedTask(h, 'Blocked by the missing store; record a committed handoff', { branch: 'handoff', base: 'base', state: 'done', report: reportJson(['src/store-prs.ts']) });
    return { h, started, review, git, id };
  };
  const emptyHandoff = (args: readonly string[]): Result<string, string> => ok(args[0] === 'rev-parse' ? 'base\nempty-handoff' : '');
  it.each([
    { readable: true, explicit: false }, { readable: false, explicit: false }, { readable: true, explicit: true }, { readable: false, explicit: true },
  ] as const)('suppresses empty handoff review using actual changes (readable: $readable, explicit: $explicit)', async ({ readable, explicit }) => {
    // Distinct commit IDs represent an empty handoff commit. The misleading report lists a file:
    // the branch's actual numstat, not ancestry or the report, must decide whether to buy a review.
    const { h, started, review, git, id } = handoff((args) => (readable ? emptyHandoff(args) : err('diff unavailable')));
    try {
      if (explicit) {
        expect(await review.review(id, true)).toEqual(readable ? ok('review: none · no changes to review') : err('cannot read the diff: diff unavailable'));
      } else reportDone(h, id);
      await vi.waitFor(() => { expect(review.reviewing(id)).toBe(false); });
      expect(started).toEqual([]);
      expect(h.store.tasks()).toMatchObject({ ok: true, value: [{ id, mode: 'implement' }] });
      if (readable) {
        expect(git.mock.calls.some(([, args]) => args.includes('--numstat'))).toBe(true);
        expect(taskIn(h.store, id)?.lastAction).toBe('review: none · no changes to review');
      } else if (!explicit) {
        expect(taskIn(h.store, id)?.review?.state).toBe('failed');
        expect(taskIn(h.store, id)?.lastAction).toContain('cannot read the diff: diff unavailable');
        expect(h.seen.some((e) => e.type === 'task.alert' && e.taskId === id && e.detail.includes('diff unavailable'))).toBe(true);
      }
      expect(h.seen.filter((e) => e.type === 'task.reviewed')).toEqual([]);
      // The stand-in's two trees differ by no file a review reads.
      expect(unreviewed(h).map((e) => e.why)).toEqual(['quiet'].slice(0, Number([readable, !explicit].every(Boolean))));
    } finally { closeGitReview(review, git, h); }
  });

  // Git answered the numstat but cannot say what the branch holds: no review, said as one, never silence.
  it('says no review where its own range is empty and git cannot say what its branch holds', async () => {
    const { h, started, review, git, id } = handoff((args) => (args.some((a) => a.endsWith('^{tree}')) ? err('tree unreadable') : emptyHandoff(args)));
    try {
      reportDone(h, id);
      await vi.waitFor(() => { expect(taskIn(h.store, id)?.review?.state).toBe('failed'); });
      expect(taskIn(h.store, id)?.lastAction).toContain('cannot read the diff: git could not say what its branch holds');
      expect([started, unreviewed(h), h.seen.filter((e) => e.type === 'task.reviewed')]).toEqual([[], [], []]);
    } finally { closeGitReview(review, git, h); }
  });

  // Sizing, the pinned read and the reviewer's brief name one start: where the branch last took in the branch it lands on.
  onHost('tells a session reviewer the range its size was read on, not its row’s base, once its branch took in newer work', async () => {
    const { repo, base } = await branchedRepo({ files: { 'a.txt': 'a\n' }, branch: 'feat/x', then: { 'b.txt': 'b\n' } });
    await commitFiles(repo, { 'main.txt': 'newer\n' }, 'newer work where it lands');
    const fork = headSha(repo);
    gitSync(repo, ['checkout', '-q', 'feat/x']);
    gitSync(repo, ['merge', '-q', '--no-edit', fork]);
    gitSync(repo, ['checkout', '-q', '-']);
    const h = bootHarness(), started: string[] = [], review = reviewing(h, started, { repo });
    const id = filedTask(h, BRIEF, { repo, branch: 'feat/x', base, state: 'done', report: reportJson(['b.txt']) });
    try {
      expect((await review.review(id)).ok).toBe(true);
      expect(started.map((brief) => [brief.includes(`git diff ${fork}..HEAD`), brief.includes(`git diff ${base}..HEAD`)])).toEqual([[true, false]]);
    } finally { review.stop(); h.store.close(); }
  });

  const FIX_WORDS = 'Resolve the merge into the goal branch', REPAIR_WORDS = `${FIX_WORDS}: \`git merge feat/soak\` in this checkout conflicts.`;
  // #3545 quoted the phrase in a constraint and #4102 in a list of its goal's work: neither was read, and nothing said so.
  it.each([
    { how: 'quotes the phrase', brief: `Root fix: a merge task inherits rules\nConstraint: keep the words "${FIX_WORDS}"`, patch: {} },
    { how: 'opens with it', brief: REPAIR_WORDS, patch: {} },
    { how: 'opens with it inside a goal', brief: REPAIR_WORDS, patch: { goalId: 'g1', dependsOn: '["9"]' } },
  ])('reviews ordinary work whose request $how', async ({ brief, patch }) => {
    const h = bootHarness(), started: string[] = [], { review, idle } = toSession(h, started);
    expect(h.store.addGoal('soak it').ok).toBe(true);
    const id = await done(h, brief, ['README.md'], { ...patch, idle });
    review.stop();
    expect([started.length, taskRows(h.store).filter((r) => r.reviewOf === id).length]).toEqual([1, 1]);
    // No repo to work a start out in: the row's own base is the range it is told.
    expect(started[0]).toContain('git diff abc123..HEAD');
  });

  /** A goal with one part, and the origin its landing files a repair of that part with (`goals.ts`). */
  const soakGoal = () => {
    const h = recordedHarness(), started: string[] = [], { review, idle } = toSession(h, started);
    expect(h.store.addGoal('soak it').ok).toBe(true);
    const work = filedTask(h, 'make soak', { goalId: 'g1' });
    return { h, started, review, idle, work, repairOf: { kind: 'merge-fix', ref: work, facts: { files: ['soak.ts'] } } satisfies Origin };
  };
  // A repair is filed by its goal's landing as `merge-fix` (`goals.ts`), and that origin alone makes it one: its review
  // reads what its merges resolved. Other work of the goal in the same words is read whole, as any.
  it('reviews a merge repair its goal filed by its resolutions, and another task of that goal in its words by its whole range', async () => {
    const { h, started, review, idle, work, repairOf } = soakGoal();
    h.bus.emit({ type: 'goal.landed', goalId: 'g1', taskId: work, outcome: 'conflict', detail: 'soak.ts', fixTaskId: String(Number(work) + 1) });
    const patch = { goalId: 'g1', dependsOn: JSON.stringify([work]) };
    const repair = await done(h, REPAIR_WORDS, ['soak.ts'], { ...patch, idle, origin: repairOf });
    const other = await done(h, REPAIR_WORDS, ['soak.ts'], { ...patch, idle });
    review.stop();
    expect([repair, other].map((id) => taskRows(h.store).filter((r) => r.reviewOf === id).length)).toEqual([1, 1]);
    expect(started.map((brief) => [brief.includes('git log --first-parent --remerge-diff --sparse --format= -p abc123..HEAD'), brief.includes('git diff abc123..HEAD')])).toEqual([[true, false], [false, true]]);
    expect(unreviewed(h)).toEqual([]);
  });

  // A repair's news waited ten minutes on silence when it ended unread by its kind. Now one whose read shows nothing, and
  // whose branch git cannot read here, ends named on its row, as any work does: no review, and why.
  it('ends a merge repair whose read shows nothing with its reason said, never in silence', async () => {
    const { h, started, review, idle, work, repairOf } = soakGoal();
    const repair = await done(h, REPAIR_WORDS, [], { goalId: 'g1', dependsOn: JSON.stringify([work]), idle, origin: repairOf });
    review.stop();
    expect([started.length, unreviewed(h).length, taskIn(h.store, repair)?.lastAction]).toEqual([0, 0, expect.stringContaining('git could not say what its branch holds')]);
    expect(h.seen.some((e) => e.type === 'task.alert' && e.taskId === repair && e.detail.includes('git could not say what its branch holds'))).toBe(true);
  });

  /** What a trivial task's row says of its review: none was made, and why. */
  const trivialSaid = (id: string): string => `review: none · not reviewed: the task was sized as trivial, and a trivial change gets no review — /review ${id} reads it anyway`;
  // With own calls on — the default — a trivial task took this ending with no word on its row at all.
  it('a trivial task with own calls on says on its row that it was not reviewed, and why', async () => {
    const h = bootHarness();
    const review = createReview({ store: h.store, bus: h.bus, asker: h.asker, repo: '', start: () => undefined, reviewerFor: () => '', saved: 'on', save: () => Promise.resolve() });
    try {
      const id = await done(h, withSpec('add a line to the README', { ...SPEC, size: 'trivial' }));
      expect(unreviewed(h)).toMatchObject([{ taskId: id, why: 'waived' }]);
      expect(h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual([trivialSaid(id)]);
    } finally { review.stop(); }
  });

  // A review must not pass a 15-second film where a 30-second Short was asked for. What a task made is opened by a
  // session whatever its size, and its reviewer reads it beside the user's words first.
  it('a trivial task that kept a film, with own calls on, is read by a session whose brief leads with the film and the user’s words', async () => {
    const h = bootHarness(), started: string[] = [];
    const review = createReview({ ...h, repo: '', start: (_id, brief) => { started.push(brief); }, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
    const film: KeptFile = { path: 'out/final.mp4', sha256: '1a'.repeat(32), bytes: 4096, facts: { seconds: 15, width: 1080, height: 1920, sound: true } };
    const keptAndTold = (id: string): void => {
      h.store.appendEvent({ type: 'task.verified', taskId: id, passed: true, checks: [{ name: 'render', ok: true, evidence: 'rendered', rule: '', kept: [film] }], seq: 1, at: 1 });
      h.store.appendEvent({ type: 'task.told', taskId: id, text: 'make it 30 seconds, not 15', seq: 2, at: 2 });
    };
    try {
      const id = await done(h, withSpec('make a 30-second Short of the trip', { ...SPEC, size: 'trivial' }), ['src/cut.ts'], { before: keptAndTold });
      const brief = started[0] ?? '';
      const order = ['you said: make it 30 seconds, not 15', `out/final.mp4 (4 KB, 15.0 s 1080×1920 sound, sha256 ${film.sha256})`, 'First, before the diff, compare this file', 'Accept: WHEN', 'Its diff is'].map((part) => brief.indexOf(part));
      expect({ started: started.length, waived: unreviewed(h).length, said: h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === id && e.detail.startsWith('review:') ? [e.detail] : [])), leads: order.every((at, i) => at >= 0 && at > (order[i - 1] ?? -1)) })
        .toEqual({ started: 1, waived: 0, said: ['review: full · it made a film — a reviewer checks what Briefy measured of it against what was asked'], leads: true });
    } finally { review.stop(); }
  });

  it('is not asked at all with the review dial off', async () => {
    const h = bootHarness();
    const { judge, asked } = judgeSaying({ depth: 'session' });
    const started: string[] = [];
    const review = reviewing(h, started, { judge, saved: 'off' });
    const id = await done(h, BRIEF);
    review.stop();
    expect(started).toEqual([]);
    expect(asked.depth).toEqual([]);
    // The other ending that produces no review at all, and said nothing either.
    expect(unreviewed(h)).toMatchObject([{ taskId: id, why: 'off' }]);
  });

  /** A finished row announced the way the runner announces one (`legs.ts`), the loop let settle, and the endings
   *  it filed for it. */
  const ended = async (h: ReturnType<typeof bootHarness>, row: { readonly id: string; readonly branch: string; readonly reviewOf: string | null }): Promise<readonly Extract<Stamped, { type: 'task.unreviewed' }>[]> => {
    const review = reviewing(h, [], { saved: 'off' });
    h.bus.emit({ type: 'task.done', taskId: row.id, summary: 'it finished', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: row.branch, firstDone: false, reviewOf: row.reviewOf });
    await settled();
    review.stop();
    return unreviewed(h);
  };

  it('work that is on no branch stands nowhere, so it closes nothing', async () => {
    const h = bootHarness();
    const id = filedTask(h, BRIEF, { state: 'done' });
    expect(await ended(h, { id, branch: '', reviewOf: null })).toEqual([]);
  });

  // The first-time walk, 2026-11-28: a plan's done news waited ten minutes for a verdict that never comes.
  it('ends work no review reads unread, by its kind, with the dial on', async () => {
    const h = bootHarness();
    const filed = h.store.addTask('Read the code and plan goal g1', 'investigate');
    if (!filed.ok) throw filed.error;
    const saved = fakeDone(h.store, filed.value, { branch: 'chore/plan' });
    if (!saved.ok) throw saved.error;
    const review = reviewing(h, []);
    h.bus.emit({ type: 'task.done', taskId: filed.value, summary: 'planned', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'chore/plan', firstDone: false, reviewOf: null });
    await settled();
    review.stop();
    expect(unreviewed(h)).toMatchObject([{ taskId: filed.value, why: 'kind' }]);
  });

  it('a fix task is not one of these endings: its round’s end is what closes it (`round-check.ts`)', async () => {
    const h = bootHarness();
    const reviewed = filedTask(h, BRIEF, { branch: 'test/util', state: 'done' });
    const fix = filedTask(h, 'fix what the review found', { branch: 'fix/util', state: 'done', reviewOf: reviewed });
    expect(await ended(h, { id: fix, branch: 'fix/util', reviewOf: reviewed })).toEqual([]);
  });
});

/** **The two endings that produce no review at all** (2026-09-22 drive, row 5, second half): a change the judge
 *  read as its own review, and the dial being off. The loop closes at the two moments a review produces, and
 *  nothing was listening for either of these. */
const unreviewed = (h: ReturnType<typeof bootHarness>): readonly Extract<Stamped, { type: 'task.unreviewed' }>[] => h.seen.filter((e): e is Extract<Stamped, { type: 'task.unreviewed' }> => e.type === 'task.unreviewed');

// Review is scaled, not skipped. A small change's review is one call with the diff, a short reviewer job rather than a
// branch session, and its verdict reaches the room, the fix and the disposition exactly as a session's does.
describe('one call with the diff on the other model (fix 4)', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  /** A repo with a branch one commit past its base, filed as a finished task on that branch. */
  const finished = async (h: ReturnType<typeof bootHarness>, then: Readonly<Record<string, string>> = BRANCHED.then, brief = withSpec('add the line to the README', { ...SPEC, size: 'small' })): Promise<{ readonly repo: string; readonly id: string }> => {
    const { repo, base } = await branchedRepo({ ...BRANCHED, then });
    const id = filedTask(h, brief, { branch: 'briefy/task-1', base, state: 'done', adapter: 'vendor-cli', model: 'model-a', summary: 'done: added it' });
    return { repo, id };
  };
  /** The finish, then the verdict — or the session filed in its place: git is read on the way, so this waits on
   *  the event rather than on a turn of the loop. */
  const doneOn = async (h: ReturnType<typeof bootHarness>, id: string, started: readonly string[]): Promise<void> => {
    h.bus.emit({ type: 'task.done', taskId: id, summary: 'done: added it', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-1', firstDone: false, reviewOf: null });
    expect(await until(() => h.seen.some((e) => e.type === 'task.reviewed') || started.length > 0, WAIT_MS)).toBe(true);
  };
  const WAIT_MS = 10_000;
  /** A finished task, reviewed by a judge that says `one-call` with this reviewer answering, waited for. */
  type Reviewed = { readonly h: ReturnType<typeof bootHarness>; readonly repo: string; readonly id: string; readonly started: string[]; readonly review: Review };
  const reviewedWith = async (o: { readonly answer?: (line: string) => string; readonly then?: Readonly<Record<string, string>>; readonly judge?: Arbiter; readonly brief?: string; readonly unattended?: true }): Promise<Reviewed> => {
    const h = bootHarness();
    const { repo, id } = await finished(h, o.then, o.brief);
    const started: string[] = [];
    const review = reviewing(h, started, { judge: o.judge ?? judgeSaying({ depth: 'one-call' }).judge, repo, ...(o.unattended === undefined ? {} : { unattended: o.unattended }), ...(o.answer === undefined ? {} : { answer: o.answer }) });
    await doneOn(h, id, started);
    return { h, repo, id, started, review };
  };
  const reviewedOn = (answer: (line: string) => string): Promise<Reviewed> => reviewedWith({ answer });
  /** The fix task a verdict filed, '' for none. */
  const fixOf = (h: ReturnType<typeof bootHarness>): string => { const said = h.seen.find((e) => e.type === 'task.reviewed'); return said?.type === 'task.reviewed' ? said.fixTaskId : ''; };
  /** A review answering `found`, stopped once it filed: its harness, its task and the verdict it said. */
  const verdictOn = async (found: readonly object[]): Promise<{ readonly h: ReturnType<typeof bootHarness>; readonly id: string; readonly said: Stamped | undefined }> => {
    const { h, id, review } = await reviewedOn(replying(JSON.stringify({ findings: found })));
    review.stop();
    return { h, id, said: h.seen.find((e) => e.type === 'task.reviewed') };
  };
  const pricedIds = (h: ReturnType<typeof bootHarness>): readonly string[] => h.seen.flatMap((e) => (e.type === 'review.priced' ? [e.reviewTaskId] : []));

  it('reviews a merge-main task on its resolution lines, however large the incoming main change', async () => {
    const h = bootHarness();
    const repo = await fixtureRepo({ 'choice.js': 'export const choice = "base";\n' }, 'base');
    const fork = headSha(repo);
    await commitFiles(repo, { 'choice.js': 'export const choice = "main";\n', 'incoming.js': 'export const incoming = true;\n'.repeat(500) }, 'large main change');
    const main = headSha(repo);
    gitSync(repo, ['checkout', '-q', '--detach', fork]);
    await commitFiles(repo, { 'choice.js': 'export const choice = "branch";\n' }, 'branch work already reviewed');
    const base = headSha(repo);
    gitSync(repo, ['config', 'merge.conflictStyle', 'merge']);
    expect(() => gitSync(repo, ['merge', '--no-ff', main, '-m', 'merge main'])).toThrow();
    await commitFiles(repo, { 'choice.js': 'export const choice = "both";\n' }, 'resolve merge');
    const id = filedTask(h, withSpec('Bring main in: `git merge main`', { ...SPEC, size: 'small' }), { branch: 'HEAD', base, state: 'done', adapter: 'vendor-cli', model: 'model-a' }, { kind: 'land', ref: '' });
    const asked: string[] = [];
    const started: string[] = [];
    const answer = replying(JSON.stringify({ findings: [] }), asked);
    const review = reviewing(h, started, { repo, answer });
    try {
      await doneOn(h, id, started);
      expect(started).toEqual([]);
      expect(h.seen.filter((e) => e.type === 'task.alert').map((e) => e.detail)).toContain('review: quick · 6 lines changed, a small change — one call on another model');
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('+export const choice = "both";');
      expect(asked[0]).not.toContain('incoming.js');
      await review.review(id);
      expect(started[0]).toContain('git log --first-parent --remerge-diff --sparse');
      expect(started[0]).toContain('Review only the conflict resolutions');

      // A clean merge has no resolution to review, even though its parents contain work.
      const resolved = headSha(repo);
      const clean = gitSync(repo, ['commit-tree', 'HEAD^{tree}', '-p', resolved, '-p', main, '-m', 'clean merge']);
      gitSync(repo, ['update-ref', 'HEAD', clean]);
      h.store.updateTask(id, { base: resolved });
      const empty = await diffRead(h.store, repo, id, 'review');
      expect(empty.ok && empty.value.files).toEqual([]);
      expect(empty.ok && empty.value.text).toContain('no conflict resolution changes');
      h.store.updateTask(id, { base: '--invalid-base' });
      const invalid = await diffRead(h.store, repo, id, 'review');
      expect(invalid.ok ? '' : invalid.error).toContain('base');

      // Keeping our side is still a resolution, even when the merge changes nothing against its first parent.
      const other = gitSync(repo, ['commit-tree', `${main}^{tree}`, '-p', clean, '-m', 'main changes its choice']);
      await commitFiles(repo, { 'choice.js': 'export const choice = "ours";\n' }, 'branch changes its choice');
      const oursBase = headSha(repo);
      const ours = gitSync(repo, ['commit-tree', 'HEAD^{tree}', '-p', oursBase, '-p', other, '-m', 'keep our choice']);
      gitSync(repo, ['update-ref', 'HEAD', ours]);
      h.store.updateTask(id, { base: oursBase });
      const kept = await diffRead(h.store, repo, id, 'review');
      expect(kept.ok && kept.value.files).toEqual([{ file: 'choice.js', added: 0, removed: 4 }]);
      expect(kept.ok && kept.value.text).toContain('-export const choice = "main";');
      expect(kept.ok && kept.value.text).not.toContain('incoming.js');
    } finally { review.stop(); }
  });


  it('reads the diff through the repo, puts it to a reviewer job that is not the writer, and says the verdict as a session would', async () => {
    const asked: string[] = [];
    const { h, id, started, review } = await reviewedOn(replying('{"findings":[{"path":"README.md","line":2,"severity":"nit","claim":"a full stop"}]}', asked));
    review.stop();
    expect(started).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('+Built with briefy.');
    expect(asked[0]).toContain('Its diff follows.');
    // A no-tools call writes each must-fix's check too: Briefy runs it, after the one fix round.
    expect(asked[0]).toContain(RUN_REQUEST);
    const said = h.seen.find((e) => e.type === 'task.reviewed');
    expect(said?.type === 'task.reviewed' && { by: said.adapter, reviewTaskId: said.reviewTaskId, blockers: said.blockers, findings: said.findings }).toEqual({ by: 'review-cli:model-b', reviewTaskId: '', blockers: 0, findings: [{ path: 'README.md', line: 2, severity: 'nit', claim: 'a full stop' }] });
    // The one call is a short reviewer job of its own: one review row against the writer, priced on that row.
    const rows = h.store.tasks();
    const jobs = (rows.ok ? rows.value : []).filter((r) => r.id !== id);
    expect(jobs.map((r) => r.mode)).toEqual(['review']);
    expect(pricedIds(h)).toEqual(jobs.map((r) => r.id));
  });

  // S41: #199's first blocker reached its fix worker as "`{tests}`, `wider`, `of`, `testsOf`, `widerRun` and `ver…`",
  // and the rest of it was nowhere the worker could read. Every blocker the review found is in the brief, every word.
  it('starts the fix with every blocker whole: no claim cut, none past the twelfth dropped', async () => {
    const long = `verify.ts passes ${'`{tests}`, `wider`, `of`, `testsOf`, `widerRun` and '.repeat(8)}\`verifyScope\` through one object, so the split into verify-scope.ts for the line cap must keep all of them`;
    const blockers = [long, ...Array.from({ length: 13 }, (_, i) => `blocker number ${String(i + 2)} stands`)].map((claim, i) => ({ path: 'README.md', line: i + 1, severity: 'blocker', claim, check: CHECK }));
    const { started, review } = await reviewedOn(replying(JSON.stringify({ findings: blockers })));
    review.stop();
    expect(long.length).toBeGreaterThan(REVIEW.claimChars);
    expect(started).toHaveLength(1);
    for (const b of blockers) expect(started[0]).toContain(`- README.md:${String(b.line)} ${b.claim}\n`);
    expect(started[0]).not.toContain('…');
  });

  // A change nobody asked for reached the user as `· 4 notes` while its reviewer had named the file, the line and the
  // effect: it is filed first, whole, with its effect, and the reviewer's words carry no secret.
  it('files a change of behaviour nobody asked for first and whole, with its effect, and no secret in a reviewer’s words', async () => {
    const token = `ghp_${'c'.repeat(36)}`, long = `switches round_money to Decimal ROUND_HALF_UP, ${'which changes invoice totals, '.repeat(12)}token ${token}`;
    const found = [
      { path: 'ledger/plugins/csv/p_010.py', line: 1, severity: 'nit', claim: 'strips trailing whitespace', unasked: 'harmless' },
      { path: 'ledger/billing/money.py', line: 8, severity: 'nit', claim: long, unasked: 'changes-behaviour', effect: `round_money(2.675): 2.67 before, 2.68 after\u0007 ${token}` },
      { path: 'README.md', line: 2, severity: 'nit', claim: 'a full stop', unasked: 'everything' },
    ];
    const { said } = await verdictOn(found);
    const filed = said?.type === 'task.reviewed' ? said.findings : [];
    expect(filed.map((f) => [f.path, f.unasked])).toEqual([['ledger/billing/money.py', 'changes-behaviour'], ['ledger/plugins/csv/p_010.py', 'harmless'], ['README.md', undefined]]);
    expect(long.length).toBeGreaterThan(REVIEW.claimChars);
    expect(filed[0]?.claim).toBe(long.replace(token, '[secret hidden]'));
    expect(filed[0]?.effect).toBe('round_money(2.675): 2.67 before, 2.68 after\\u{7} [secret hidden]');
  });

  // The event shows at most `findingsShown`: what blocks first, a change nobody asked for kept in view, and the whole count beside.
  it.each([
    ['a must-fix after twelve notes', 12, 1],
    ['thirteen must-fix and a change nobody asked for', 0, 13],
  ] as const)('carries %s with its whole count, what blocks first', async (_, notes, blocking) => {
    const found = [
      ...Array.from({ length: notes }, (_n, i) => ({ path: 'README.md', line: i + 1, severity: 'nit', claim: `note ${String(i + 1)}` })),
      ...Array.from({ length: blocking }, (_n, i) => ({ path: 'src/a.ts', line: i + 1, severity: 'blocker', claim: `must-fix ${String(i + 1)}`, check: CHECK })),
      { path: 'src/b.ts', line: 3, severity: 'nit', claim: 'rounds differently', unasked: 'changes-behaviour', effect: 'round(2.5): 2 before, 3 after' },
    ];
    const { said } = await verdictOn(found);
    const e = said?.type === 'task.reviewed' ? said : null;
    expect([e?.found, e?.blocking, e?.findings.length, e?.findings[0]?.severity]).toEqual([notes + blocking + 1, blocking, REVIEW.findingsShown, 'blocker']);
    expect(e?.findings.some((f) => f.unasked === 'changes-behaviour')).toBe(true);
  });

  // Every surface counts notes from the verdict's whole count: the row, and the verdict a card folds beside a change nobody asked for.
  it('counts notes from the whole count, with the change nobody asked for or without it, and as a floor on an older event', () => {
    const notes = Array.from({ length: 11 }, (_, i) => ({ path: 'a.ts', line: i + 1, severity: 'nit', claim: `note ${String(i + 1)}` }));
    const unasked = { path: 'b.ts', line: 1, severity: 'nit', claim: 'rounds differently', unasked: 'changes-behaviour' as const, effect: 'round(2.5): 2 before, 3 after' };
    const e = { taskId: '7', blocking: 0, blockers: 0, fixTaskId: '', findings: [unasked, ...notes], found: 20 };
    expect([verdictSaid(e).endsWith(' · 19 notes'), verdictSaid(e, { unasked: false })]).toEqual([true, 'no blockers · 19 notes']);
    expect(verdictSaid({ ...e, found: undefined }, { unasked: false })).toBe('no blockers · at least 11 notes');
  });

  it('a blocker reaches one fix task answering to the task itself, and that fix is never reviewed again', async () => {
    ranChecks('passed');
    const { h, id, started, review } = await reviewedOn(replying(JSON.stringify({ findings: [{ path: 'README.md', line: 2, severity: 'blocker', claim: 'the line is misspelled', check: CHECK }] })));
    const fixId = fixOf(h);
    expect(fixId).not.toBe('');
    expect(started).toHaveLength(1);
    expect(started[0]).toContain(`Fix what the review of task #${id} found`);
    const rows = h.store.tasks();
    expect(rows.ok && rows.value.find((r) => r.id === fixId)?.reviewOf).toBe(id);
    // The fix finishes: its row carries `reviewOf`, so the loop leaves it alone (never its own tail).
    h.store.updateTask(fixId, { branch: 'briefy/task-1', state: 'done' });
    h.bus.emit({ type: 'task.done', taskId: fixId, summary: 'fixed', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-1', firstDone: false, reviewOf: id });
    await settled();
    review.stop();
    expect(pricedIds(h)).toHaveLength(1);
  });

  // **One review, one fix round, then a note** (wave 7). Each must-fix comes with its check; the fix it goes to commits
  // on a branch cut from the task's, and its end has Briefy run that check on what the task then holds.
  const ROUND_1 = "assert.match(require('node:fs').readFileSync(require.resolve('../README.md'), 'utf8'), /round 1/u);";
  const misspelled = (check?: { readonly file: string; readonly content: string; readonly run: string }): string => JSON.stringify({ findings: [{ path: 'README.md', line: 2, severity: 'must-fix', claim: 'the line is misspelled', ...(check === undefined ? {} : { check }) }] });
  const commitFix = async (h: ReturnType<typeof bootHarness>, repo: string, id: string, w: { readonly from: string; readonly round: number }): Promise<{ readonly branch: string; readonly tip: string }> => {
    const branch = `briefy/task-${id}`;
    gitSync(repo, ['checkout', '-q', '-b', branch, w.from]);
    const base = headSha(repo);
    await commitFiles(repo, { 'README.md': `hello\nBuilt with Briefy, round ${String(w.round)}.\n` }, 'the fix');
    const tip = headSha(repo);
    gitSync(repo, ['checkout', '-q', '-']);
    const completed = fakeDone(h.store, id, { branch, base, adapter: 'vendor-cli', model: 'model-a' });
    if (!completed.ok) throw completed.error;
    return { branch, tip };
  };
  /** A task its one call found `answer` on, and — where that filed a fix — the fix committed, landed and its round ended. */
  const roundOf = async (answer: string) => {
    const asked: string[] = [];
    const h = recordedHarness();
    const { repo, id } = await finished(h);
    const started: string[] = [];
    const review = reviewing(h, started, { judge: judgeSaying({ depth: 'one-call' }).judge, repo, answer: replying(answer, asked) });
    await doneOn(h, id, started);
    const verdict = h.seen.find((e) => e.type === 'task.reviewed');
    const fixId = verdict?.type === 'task.reviewed' ? verdict.fixTaskId : '';
    const noted = (): readonly string[] => h.seen.flatMap((e) => (e.type === 'task.review-accepted' && e.noted !== undefined ? [e.noted] : []));
    const fixDone = (branch: string): void => { h.bus.emit({ type: 'task.done', taskId: fixId, summary: 'fixed', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch, firstDone: false, reviewOf: id }); };
    let fixTip = '';
    if (fixId !== '') {
      const fixed = await commitFix(h, repo, fixId, { from: 'briefy/task-1', round: 1 });
      fixTip = fixed.tip;
      fixDone(fixed.branch);
      expect(await until(() => noted().length === 1 && !review.reviewing(id), WAIT_MS)).toBe(true);
      // The fix finishing again buys no second round and no second review.
      fixDone(fixed.branch);
      await settled();
      await review.drain();
    }
    review.stop();
    return { h, repo, id, asked, started, fixId, fixTip, noted: noted(), verdicts: h.seen.filter((e) => e.type === 'task.reviewed'), findings: findingsOf(h.store, id), row: taskIn(h.store, id), tip: gitSync(repo, ['rev-parse', 'briefy/task-1']) };
  };
  /** A round on the misspelt line, its check one the fix makes pass (`ROUND_1`). */
  const roundOne = async () => {
    const check = executedReviewCheck(ROUND_1);
    return { check, r: await roundOf(misspelled(check.check)) };
  };

  it('one review per task: a must-fix with its check gets one fix round, and no model reads the fix again', async () => {
    const { check, r } = await roundOne();
    expect([r.asked.length, r.verdicts.length, r.started.length]).toEqual([1, 1, 1]);
    expect(r.verdicts[0]).toMatchObject({ blockers: 1, blocking: 1, fixTaskId: r.fixId });
    expect(r.started[0]).toContain('This is its one fix round');
    expect(r.started[0]).toContain(`Briefy runs this check once this round ends, and it must pass: \`${check.check.run}\``);
    expect([check.ran.mock.calls.length, r.noted.length]).toEqual([1, 1]);
  });

  it('a must-fix whose check passes after the one round is a note, and the task has taken the fix', async () => {
    const { r } = await roundOne();
    expect(r.noted).toEqual([`one fix round done: 1 of 1 must-fix now pass their check · what stands is a note, and the work goes on — /review ${r.id} reads them`]);
    expect(r.findings).toMatchObject([{ severity: 'nit', claim: 'not a blocker, as its check passes after the one fix round — the line is misspelled', fix: r.fixId }]);
    expect([r.tip, r.row?.review?.upTo, r.row?.review?.blocking]).toEqual([r.fixTip, r.fixTip, 0]);
  });

  it('a must-fix about the whole change gets its round, and its check decides like any other', async () => {
    const check = executedReviewCheck(ROUND_1);
    const r = await roundOf(JSON.stringify({ findings: [{ severity: 'must-fix', claim: 'it does not do what was asked', check: check.check }] }));
    expect(r.started[0]).toMatch(/- the whole change: it does not do what was asked\n.*Briefy runs this check once this round ends/u);
    expect(r.noted).toEqual([`one fix round done: 1 of 1 must-fix now pass their check · what stands is a note, and the work goes on — /review ${r.id} reads them`]);
    expect(foundLines(r.findings)).toEqual(['fixed the whole change — not a blocker, as its check passes after the one fix round — it does not do what was asked']);
  });

  it('a must-fix with no check gets the one fix task, whose work is taken, and no second', async () => {
    const r = await roundOf(misspelled());
    expect([r.asked.length, r.verdicts.length, r.started.length, r.tip]).toEqual([1, 1, 1, r.fixTip]);
    expect(r.verdicts[0]).toMatchObject({ blockers: 1, blocking: 1, fixTaskId: r.fixId });
    expect(r.started[0]).toContain('the line is misspelled');
    expect(r.findings).toEqual([{ ...leftUnfixed({ path: 'README.md', line: 2, severity: 'must-fix', claim: 'the line is misspelled' }, UNSHOWN), fix: r.fixId }]);
    expect(r.noted).toEqual([`one fix round done: 1 came with no check Briefy can run · not shown fixed: README.md:2 the line is misspelled · what stands is a note, and the work goes on — /review ${r.id} reads them`]);
  });

  it('no second round: a check still red after the one round reaches the user as a note with what it printed', async () => {
    const check = executedReviewCheck("assert.match(require('node:fs').readFileSync(require.resolve('../README.md'), 'utf8'), /round 2/u);");
    const r = await roundOf(misspelled(check.check));
    expect([r.asked.length, r.verdicts.length, r.started.length, check.ran.mock.calls.length]).toEqual([1, 1, 1, 1]);
    expect(r.noted).toEqual([`one fix round done: 0 of 1 must-fix now pass their check · check failed for 1 · not shown fixed: README.md:2 the line is misspelled · what stands is a note, and the work goes on — /review ${r.id} reads them`]);
    const [left] = r.findings;
    expect([left?.severity, left?.claim.startsWith(`not a blocker, as ${ROUND_SPENT} and its check is still red — the line is misspelled\nIts check printed:`)]).toEqual(['nit', true]);
    expect([r.row?.review?.blocking, fixesOf(r.h.store, r.id).length]).toEqual([0, 1]);
  });

  // **T57 rows 1 and 2.** The one-call path stored its findings on no row — only the event carried them — and
  // the verdict counted `severity === 'blocker'` alone. So a review that found four `must-fix` reached the room
  // as "0 blockers", `/review 1` and `/dismiss` read an empty list, and `/report 1` printed the builder's own
  // findings and none of the reviewer's. A developer merged it on the strength of that.
  it('a must-fix from one call is counted, filed on the task, and read by /review, /report and /dismiss', async () => {
    const found = [
      { path: 'src/slugify.js', line: 12, severity: 'must-fix', claim: 'changed slugify, which the spec put out of scope', check: CHECK },
      { path: 'README.md', line: 1, severity: 'nit', claim: 'a full stop' },
    ];
    const { h, id, said } = await verdictOn(found);
    // One must-fix, one nit: `blocking` counts what stands in the way, `blockers` what the fix task took.
    expect(said?.type === 'task.reviewed' && { blocking: said.blocking, blockers: said.blockers }).toEqual({ blocking: 1, blockers: 1 });
    // `/review N` and the pane (`task.hunks`) read this list; so does `x` in the pane and `/dismiss`. The must-fix names
    // the fix task that took it, the nit none (S215).
    expect(findingsOf(h.store, id)).toEqual([{ ...found[0], fix: fixOf(h) }, found[1]]);
    expect(dismissFinding({ store: h.store, curator: h.curator }, id, 1, 'the spec is wrong')).toContain('dismissed: changed slugify');
    // `/report N` names it, under a heading of its own — the worker's own `found` list is a different thing.
    h.store.updateTask(id, { report: reportJson(['src/slugify.js']) });
    const printed = reportOf(h.store, id);
    expect(printed.ok && printed.value).toContain('the review found');
    expect(printed.ok && printed.value).toContain('set aside src/slugify.js:12 — changed slugify, which the spec put out of scope (by the user: the spec is wrong)');
  });

  // A finding is never reworded or set down for its words. One that says its run is host-only is a finding like any
  // other: it stands as written, and the fix takes it.
  it('keeps a finding that speaks of a host-only run as written, and files it for the fix like any other', async () => {
    const host = {
      path: 'src/harness/check-lane.test.ts', line: 184, severity: 'must-fix',
      claim: 'Both are onHost and skipped in the jail. Without a host run of `bun --bun node_modules/vitest/vitest.mjs run --configLoader runner -t "leaks or drops" src/harness/check-lane.test.ts src/evals/e171/measure.test.ts`, nothing proves ran.peakBytes now exceeds 200e6.',
      check: CHECK,
    };
    const { h, id, started, review } = await reviewedOn(replying(JSON.stringify({ findings: [host] })));
    review.stop();
    const fix = fixOf(h);
    expect(fix).not.toBe('');
    expect(h.seen.find((e) => e.type === 'task.reviewed')).toMatchObject({ blocking: 1, blockers: 1, fixTaskId: fix });
    expect(findingsOf(h.store, id)).toEqual([{ ...host, fix }]);
    expect([started.length, started[0]?.includes(host.claim)]).toEqual([1, true]);
  });

  // Task #83 (2026-09-24): the call was shown a diff cut inside a lock file and said clean about a `src/` it never
  // saw. A change one call cannot hold whole goes to a reviewer session, and the task is told why.
  it('hands a change too big for one call to a reviewer session, and never calls it clean', async () => {
    const asked: string[] = [];
    // Few lines, each long: the measure buys the quick read, and the call cannot hold it.
    const big = Array.from({ length: 200 }, (_, i) => `row,${String(i)},${'x'.repeat(2000)}`).join('\n');
    const { h, id, started } = await reviewedWith({ answer: replying('{"findings":[]}', asked), then: { ...BRANCHED.then, 'data.test.js': `${big}\n` } });
    expect(asked).toEqual([]);
    expect(started).toHaveLength(1);
    expect(h.seen.filter((e) => e.type === 'task.reviewed')).toHaveLength(0);
    const said = h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === id ? [e.detail] : []));
    expect(said.some((d) => d.includes('2 files are more than one call reads whole'))).toBe(true);
  });

  it('past a trivial change the measure decides, not the judge: a small change gets one call though the judge says session (task row 60)', async () => {
    const asked: string[] = [];
    const { judge, asked: judged } = judgeSaying({ depth: 'session' });
    const { h, id, started, review } = await reviewedWith({ answer: replying('{"findings":[]}', asked), judge });
    review.stop();
    expect({ judged: judged.depth.length, calls: asked.length, sessions: started.length }).toEqual({ judged: 0, calls: 1, sessions: 0 });
    expect(h.seen.some((e) => e.type === 'task.alert' && e.taskId === id && e.detail.startsWith('review: quick · 1 lines changed'))).toBe(true);
  });

  // A request for a proper review got a quick one: the quick reviewer, reading the request, asks for a session itself.
  it('starts a reviewer session where the quick reviewer asks for one', async () => {
    const { h, id, started, review } = await reviewedWith({ answer: replying('{"findings":[],"session":true}') });
    review.stop();
    expect(started).toHaveLength(1);
    expect(started[0]).not.toContain('The reviewer before you');
    expect(h.seen.some((e) => e.type === 'task.alert' && e.taskId === id && e.detail === 'review: full · the quick reviewer asked for a session — a reviewer reads the branch')).toBe(true);
  });

  // The report's own field: a request put there was read nowhere, and the change was called reviewed.
  it('starts a reviewer session where the report itself asks for one', async () => {
    const { h, started, review } = await reviewedWith({ answer: replying(JSON.stringify(emptyReport({ session: true }))) });
    review.stop();
    expect([started.length, h.seen.some((e) => e.type === 'task.reviewed')]).toEqual([1, false]);
  });

  it('gives a change the quick reviewer could not read a full review, told what that was and what it had found', async () => {
    const nit = { path: 'book.xlsx', line: 0, severity: 'nit' as const, claim: 'no line of it is shown' };
    const { h, id, started, review } = await reviewedWith({ answer: replying(JSON.stringify(emptyReport({ confidence: 0.4, findings: [nit], unread: ['book.xlsx, a binary file'] }))) });
    expect(started[0]).toContain('The reviewer before you could not read book.xlsx, a binary file.');
    // A path it named in its own temporary folder is gone with its leg: this leg's own cut is said at its brief's end.
    expect(started[0]).toContain('A file in its own temporary folder went with it: what was left out of this brief, if anything, is named below.');
    expect(started[0]).toContain('- nit book.xlsx — no line of it is shown');
    expect(h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === id ? [e.detail] : []))).toContain('review: full · the reviewer could not read book.xlsx, a binary file — a reviewer reads the branch');
    expect([started.length, h.seen.some((e) => e.type === 'task.reviewed')]).toEqual([1, false]);
    review.stop();
  });

  it('gives a must-fix the quick reviewer found its fix round, though the full reviews after it give no verdict', async () => {
    const must = { path: 'README.md', line: 3, severity: 'must-fix' as const, claim: 'the total loses a saved item' };
    const { h, id, started, review } = await reviewedWith({ unattended: true, answer: replying(JSON.stringify(emptyReport({ findings: [must], unread: ['book.xlsx, a binary file'] }))) });
    const stands = (): readonly unknown[] => [findingsOf(h.store, id).map((f) => [f.severity, f.claim]), taskIn(h.store, id)?.review?.blocking];
    try {
      expect(stands()).toEqual([[['must-fix', must.claim]], 0]);
      timesOut(h, askedAgain(h, id));
      // The read again is filed once where its diff begins is worked out (`review.ts started`).
      await vi.waitFor(() => { expect(started.length).toBe(2); });
      expect([started.length, ...stands()]).toEqual([2, [['must-fix', must.claim]], 1]);
      timesOut(h, askedAgain(h, id));
      const verdict = h.seen.find((e): e is Extract<Stamped, { type: 'task.reviewed' }> => e.type === 'task.reviewed');
      expect([verdict?.blockers, verdict?.unread, verdict?.fixTaskId !== '', h.seen.some((e) => e.type === 'task.unreviewed')]).toEqual([1, 'all of it', true, false]);
      expect(started[2]).toContain(must.claim);
      expect([started.length, ...stands()]).toEqual([3, [['must-fix', must.claim]], 1]);
      await review.drain();
      expect(started.length).toBe(3);
    } finally { await review.drain(); h.store.close(); }
  });

  it.each([['what it could not read', { unread: ['book.xlsx, a binary file'] }], ['a session', { session: true }]])('takes the full review a quick one asked for as the last, though Briefy restarted between them: %s', async (_asked, quick) => {
    const { h, repo, id, started, review } = await reviewedWith({ answer: replying(JSON.stringify(emptyReport({ confidence: 0.4, ...quick }))) });
    review.stop();
    const next = reviewing(h, started, { repo }), reviews = taskRows(h.store).filter((r) => r.reviewOf === id), full = reviews.find((r) => r.state === 'queued')?.id ?? '';
    h.store.updateTask(full, { adapter: 'other-cli', model: 'model-b', base: reviews.find((r) => r.state === 'done')?.inputState?.head ?? '', report: JSON.stringify(emptyReport({ summary: 'read the rest', confidence: 0.9, unread: ['book.xlsx, a binary file'] })) });
    reportDone(h, full);
    expect(await until(() => h.seen.some((e) => e.type === 'task.reviewed') || started.length > 1, WAIT_MS)).toBe(true);
    next.stop();
    expect([started.length, h.seen.flatMap((e) => (e.type === 'task.reviewed' ? [e.unread] : []))]).toEqual([1, ['book.xlsx, a binary file']]);
  });

  it('hands that session what the quick reviewer had already found, to check against the branch', async () => {
    const { started, review } = await reviewedWith({ answer: replying('{"findings":[{"path":"README.md","line":3,"severity":"must-fix","claim":"the total loses a saved item"},{"severity":"must-fix","claim":"it does not do what was asked"}],"session":true}') });
    review.stop();
    expect(started).toHaveLength(1);
    expect(started[0]).toContain('Check each one against the code, and report it if it holds:\n- must-fix README.md:3 — the total loses a saved item\n- must-fix the whole change — it does not do what was asked');
  });

  /** A small change its writer finished on a branch, with its review on: one call by `r`'s reviewer. */
  const smallReview = (r: ReturnType<typeof reviewerHarness>) => {
    const git = stubFeedbackGit(), repo = '/repo';
    const id = filedTask(r.h, withSpec('add a line to the README', { ...SPEC, size: 'small' }), { branch: 'work', base: reviewRef('first-base'), state: 'done', adapter: 'vendor-cli', model: 'model-a' });
    return { h: r.h, git, repo, id, review: createReview({ ...r.job.session, repo, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'review-cli:model-b' }) };
  };

  it('says what a reviewer that fell back to the writer’s model found, as a note, and has another read the branch', async () => {
    const r = reviewerHarness({ answer: JSON.stringify({ findings: [{ path: 'README.md', line: 3, severity: 'must-fix', claim: 'the total loses a saved item' }] }), model: 'model-a' });
    const { h, id, git, review } = smallReview(r);
    try {
      reportDone(h, id);
      expect(await until(() => r.starts.length === 2, WAIT_MS)).toBe(true);
      const said = h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === id && e.detail.startsWith('review: one call') ? [e.detail] : []));
      expect(said).toEqual([`review: one call could not be made — the reviewer did not run on an independent model, so what it said is a note and no verdict: must-fix README.md:3 — the total loses a saved item (/report ${r.starts[0]?.id ?? ''}) · a reviewer session reads it instead`]);
      expect(h.seen.some((e) => e.type === 'task.reviewed' && e.reviewTaskId === '')).toBe(false);
    } finally { closeGitReview(review, git, h); }
  });

  it('falls back when the call cannot be made, but refuses a session without a findings verdict', async () => {
    const r = reviewerHarness({ answer: '{}' });
    const { h, id, git, repo, review } = smallReview(r);
    // On the file the change since its review shows: a blocker on one it left alone is a session's from the start (`shownSince`).
    const found = [{ path: 'README.md', line: 3, severity: 'blocker', claim: 'the total loses a saved item' }];
    h.store.updateTask(id, { reviewFindings: JSON.stringify(found), review: { state: 'reviewed', blocking: 1, other: 0, confidence: 0.9, upTo: reviewRef('reviewed-tip') } });
    try {
      reportDone(h, id);
      expect(await until(() => r.starts.length === 2 && !review.reviewing(id), WAIT_MS)).toBe(true);
      const alert = h.seen.find((e) => e.type === 'task.alert' && e.kind === 'declared' && e.detail.startsWith('review: one call'));
      expect(alert?.type === 'task.alert' && alert.detail).toContain('review: one call could not be made — the reviewer left no valid findings answer · a reviewer session reads it instead');
      expect(pricedIds(h).map((id) => id !== '')).toEqual([true, true]);
      expect(r.starts.map((s) => s.line.includes(REVIEW_REQUEST))).toEqual([true, true]);
      expect(r.starts.map((s) => s.line.includes('This is a short reviewer job.'))).toEqual([true, false]);
      expect(h.seen.filter((e) => e.type === 'task.reviewed')).toEqual([]);
      expect(git).toHaveBeenCalledWith(repo, ['rev-parse', reviewRef('reviewed-tip'), 'work']);
      expect(findingsOf(h.store, id)).toEqual(found);
      expect(taskIn(h.store, id)?.review).toEqual({ state: 'failed', blocking: 1, other: 0, confidence: null, upTo: '' });
      expect(h.seen.some((e) => e.type === 'task.alert' && e.taskId === id && e.detail.includes('gave no verdict — the reviewer left no valid findings answer'))).toBe(true);
    } finally { closeGitReview(review, git, h); }
  });
});

/** Row 4 of the 2026-09-22 drive: task #10 reviewed #7, the sandbox refused it every read, and the verdict it
 *  filed said `blockers: 0 · findings: []` — "reviewed, nothing found" — while its own row read `done`. */
describe('review facts after a fix round', () => {
  // An earlier version's fix task carried no tag on the must-fix it took, nor a check: its end still takes the fix, keeps
  // the review's confidence, records the head the task now holds, and sets what it took down as a note.
  it('keeps confidence and records the head the task took, setting an old row’s untagged must-fix down', async () => {
    const h = bootHarness();
    const { repo, base } = await branchedRepo(BRANCHED);
    const before = gitSync(repo, ['rev-parse', 'briefy/task-1']);
    gitSync(repo, ['checkout', '-q', '-b', 'briefy/task-2', 'briefy/task-1']);
    await commitFiles(repo, { 'README.md': 'fixed cart total\n' }, 'fix the total');
    const after = headSha(repo);
    gitSync(repo, ['checkout', '-q', 'main']);
    const had = { state: 'reviewed', blocking: 1, other: 0, confidence: 0.85, upTo: before } as const;
    const found = { path: 'src/cart.ts', line: 40, severity: 'must-fix', claim: 'total() counts a removed item twice' } as const;
    const id = filedTask(h, 'fix the cart total', { repo, base, branch: 'briefy/task-1', state: 'done', reviewFindings: JSON.stringify([found]), review: had });
    const fix = filedTask(h, 'fix what the review found', { repo, base: before, branch: 'briefy/task-2', state: 'done', reviewOf: id });
    const ran = vi.spyOn(prove, 'runChecks');
    const review = reviewing(h, [], { repo });
    try {
      h.bus.emit({ type: 'task.done', taskId: fix, summary: 'fixed', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-2', firstDone: false, reviewOf: id });
      expect(await until(() => h.seen.some((e) => e.type === 'task.review-accepted'), 10_000)).toBe(true);
      await review.drain();
      expect(taskIn(h.store, id)?.review).toEqual({ ...had, blocking: 0, other: 1, upTo: after });
      expect([gitSync(repo, ['rev-parse', 'briefy/task-1']), ran.mock.calls.length]).toEqual([after, 0]);
      expect(findingsOf(h.store, id)).toEqual([leftUnfixed(found, UNSHOWN)]);
    } finally { review.stop(); h.store.close(); }
  });
});

describe('a review that could not read the change (row 4)', () => {
  const BRANCH = 'briefy/task-1';
  const READ_HEAD = 'abc123';
  const BLOCKED = JSON.stringify({
    kind: 'report',
    summary: 'Review could not be completed because the managed sandbox rejected all repository reads.',
    changes: [],
    decisions: [],
    open_questions: [],
    lessons: [],
    confidence: 0,
    done_when: [{ criterion: 'Read the diff and all touched files', met: false, evidence: 'sandbox_apply: Operation not permitted' }],
    findings: [],
  });
  /** A review that read the change, whose list lost a finding with no severity: never filed as the rest. */
  const LOST = JSON.stringify({ kind: 'report', changes: [], decisions: [], open_questions: [], lessons: [], summary: 'read it', confidence: 1, done_when: [], findings: [{ path: 'src/a.cjs', line: 1, severity: 'must-fix', claim: 'wrong' }, { claim: 'unranked' }] });
  type Ended = { readonly started: readonly string[]; readonly unread: number; readonly id: string; readonly reviewId: string; readonly verdict: Extract<Stamped, { type: 'task.reviewed' }> | undefined; readonly said: string; readonly action: string; readonly filed: string; readonly reviews: readonly (RowReview | undefined)[]; readonly onRecord: string | null; readonly report: string; readonly pr: string; readonly head: string };
  /** What a verdict's write changes on a row: a row said only as Briefy takes the task or lets go of it repeats both. */
  const written = (row: { readonly lastAction: string; readonly review?: RowReview | undefined } | null | undefined): string => JSON.stringify([row?.lastAction, row?.review]);
  /** The summary from storage, a fresh listing and the one event that first carries the verdict's write, over `before`. */
  const summaries = async (h: ReturnType<typeof bootHarness>, id: string, before: string): Promise<readonly (RowReview | undefined)[]> => {
    const listed = await new Map(boardHandlers(h.store, taskIn(h.store, id)?.repo ?? '', undefined)).get('board.list')?.(undefined);
    const listedRow = boardResult.parse(listed?.ok === true ? listed.value : null).find((r) => r.id === id);
    const rows = h.seen.filter((e): e is Extract<Stamped, { type: 'task.row' }> => e.type === 'task.row' && e.taskId === id);
    const carried = rows.filter((e, i) => written(e.row) !== (i === 0 ? before : written(rows[i - 1]?.row)));
    expect(carried).toHaveLength(1);
    return [taskIn(h.store, id)?.review, listedRow?.review, carried[0]?.row?.review];
  };
  /** A finished task, a review row of it, and the ending that review had — as the loop hears it. What comes
   *  back is everything the three cases read: the verdict (or none), what the reviewed task was told, and what
   *  was written where a verdict is read back from. The reviewed branch is at `head` when the review ends; the
   *  review read READ_HEAD. */
  type Had = { readonly findings: readonly Finding[]; readonly review: RowReview; readonly lastAction: string };
  const hadOn = (had: Had | undefined): TaskPatch => (had === undefined ? {} : { reviewFindings: JSON.stringify(had.findings), review: had.review, lastAction: had.lastAction });
  const endedDetails = (h: ReturnType<typeof bootHarness>, id: string): Omit<Ended, 'id' | 'reviewId' | 'head' | 'reviews' | 'started' | 'unread'> => {
    const verdict = h.seen.find((e): e is Extract<Stamped, { type: 'task.reviewed' }> => e.type === 'task.reviewed');
    const alert = h.seen.find((e): e is Extract<Stamped, { type: 'task.alert' }> => e.type === 'task.alert' && e.taskId === id);
    const reviewed = taskIn(h.store, id), printed = reportOf(h.store, id);
    return { verdict, said: alert?.detail ?? '', action: reviewed?.lastAction ?? '', filed: reviewed?.reviewFindings ?? '', onRecord: reviewOnRecord(h.store, id), report: printed.ok ? printed.value : '', pr: proofBody(h.store, { id, brief: 'the task', summary: 'done' }) };
  };
  const ended = async (report: string | null, ending: (ids: { readonly id: string; readonly reviewId: string }) => Stamped, had?: Had, at: string | { readonly unattended: true } = READ_HEAD): Promise<Ended> => {
    const [head, unattended] = typeof at === 'string' ? [at, undefined] : [READ_HEAD, at.unattended];
    const h = bootHarness();
    const { repo, base } = await branchedRepo({ files: { 'src/cart.cjs': 'exports.total = () => 0;\n' }, branch: BRANCH, then: { 'src/cart.cjs': 'exports.total = items => items.reduce((sum, item) => sum + item, 0);\n' } });
    gitSync(repo, ['checkout', '-q', BRANCH]);
    const readHead = headSha(repo);
    const started: string[] = [];
    const review = reviewing(h, started, { repo, judge: judgeSaying({ depth: 'session' }).judge, answer: () => '{"tests":[]}', ...(unattended === undefined ? {} : { unattended }) });
    const id = filedTask(h, 'preserve the cart total', { repo, branch: BRANCH, base, state: 'done', adapter: 'vendor-cli', model: 'model-a', report: JSON.stringify(emptyReport({ summary: 'the change' })), ...hadOn(had) });
    const reviewId = filedTask(h, 'review it', { mode: 'review', reviewOf: id, branch: BRANCH, base: readHead, state: 'done', adapter: 'other-cli', model: 'model-b', report: report ?? '' });
    if (head !== READ_HEAD) await commitFiles(repo, { 'src/later.cjs': 'exports.later = true;\n' }, 'later work');
    const off = rowNews(h.store, h.bus, () => true);
    const before = written(taskIn(h.store, id));
    h.bus.emit(ending({ id, reviewId }));
    expect(await until(() => !review.reviewing(id), 10_000)).toBe(true);
    await review.drain();
    off();
    return { started, unread: h.seen.filter((e) => e.type === 'task.unreviewed' && e.why === 'unread').length, id, reviewId, head: readHead, ...endedDetails(h, id), reviews: await summaries(h, id, before) };
  };
  const REFUSED: RowReview = { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' };
  const done = (ids: { readonly id: string; readonly reviewId: string }): Stamped => ({ type: 'task.done', taskId: ids.reviewId, summary: 'read it', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: BRANCH, firstDone: false, reviewOf: ids.id, seq: 1, at: 1, repo: '' });

  it.each([
    { reason: 'a refused report', report: BLOCKED, why: 'sandbox_apply: Operation not permitted' },
    { reason: 'a missing report', report: null, why: 'the review left no readable report' },
    { reason: 'an unreadable report', report: 'unreadable report', why: 'the review left no readable report' },
    { reason: 'a list that lost an item', report: LOST, why: "the reviewer's list is no verdict: a finding in it had no claim or no known severity — it held: must-fix src/a.cjs:1 — wrong" },
  ])('files no verdict for $reason, and says on the reviewed task that its review gave none', async ({ report, why }) => {
    const e = await ended(report, done);
    // The verdict is what every screen and `disposition.ts` read: none is filed, and none is invented.
    expect(e.verdict).toBeUndefined();
    expect(e.filed).toBe('');
    expect(e.said).toContain(`review: task #${e.reviewId} gave no verdict`);
    expect(e.said).toContain(why);
    expect(e.said).toContain(`/review ${e.id} again`);
    expect(e.reviews).toEqual([REFUSED, REFUSED, REFUSED]);
  });

  // go-http (2026-12-05): with nobody to ask, a review that read nothing is filed again once — not ended unread at once.
  it('files the review again once when nobody is asked, and on a watched dial does not', async () => {
    const [auto, watched] = [await ended(null, done, undefined, { unattended: true }), await ended(null, done)];
    expect([auto.started.length, auto.unread, watched.started.length, watched.unread]).toEqual([1, 0, 0, 0]);
  });

  /** A review loop over a task whose branch, checked out in its repository, changes one file. */
  const cartReview = async (h: ReturnType<typeof bootHarness>, o: Parameters<typeof reviewing>[2], task: Parameters<typeof filedTask>[2] = {}) => {
    const { repo, base } = await branchedRepo({ files: { 'src/cart.cjs': 'exports.total = 0;\n' }, branch: BRANCH, then: { 'src/cart.cjs': 'exports.total = 1;\n' } });
    gitSync(repo, ['checkout', '-q', BRANCH]);
    const started: string[] = [], review = reviewing(h, started, { repo, ...o });
    return { h, repo, started, review, id: filedTask(h, 'keep the total', { repo, branch: BRANCH, base, adapter: 'vendor-cli', model: 'model-a', ...task }) };
  };
  const FINISHED = { state: 'done' as const, report: JSON.stringify(emptyReport({ summary: 'the change' })) };

  it('asks once more for each commit the task finishes on, and ends unread only after that second ask', async () => {
    const { h, repo, started, review, id } = await cartReview(bootHarness(), { unattended: true });
    // Its done is kept and not announced: the reviews below are the only ones asked for.
    const finishes = (): void => { h.store.updateTask(id, { state: 'queued' }); expect(fakeWorkerDone(h.store, id, createBus()).ok).toBe(true); };
    const first = (): string => filedTask(h, 'review it', { mode: 'review', reviewOf: id, branch: BRANCH });
    const now = (): readonly number[] => [started.length, h.seen.filter((e) => e.type === 'task.unreviewed' && e.why === 'unread').length];
    /** A finish whose first review gave no verdict, and the read again filed for it once where its diff begins is worked
     *  out (`review.ts started`). */
    const askedOnce = async (filed: number): Promise<void> => {
      finishes();
      timesOut(h, first());
      await vi.waitFor(() => { expect(now()).toEqual([filed, 0]); });
    };
    try {
      await askedOnce(1);
      h.store.updateTask(askedAgain(h, id), { state: 'dropped' });
      await commitFiles(repo, { 'src/cart.cjs': 'exports.total = 2;\n' }, 'more work');
      await askedOnce(2);
      timesOut(h, askedAgain(h, id));
      expect(now()).toEqual([2, 1]);
      await review.drain();
      expect(now()).toEqual([2, 1]);
    } finally { await review.drain(); h.store.close(); }
  });

  /** A review's report taken as the runner takes it: verified, its completion saved, then read back as its done commits. */
  const completes = async (h: ReturnType<typeof bootHarness>, reviewId: string, o: { readonly repo: string; readonly report: Report }): Promise<void> => {
    const base = headSha(o.repo);
    expect([h.store.updateTask(reviewId, { repo: o.repo, state: 'running', workerId: 'reader', adapter: 'other-cli', model: 'model-b', base }).ok, h.store.updateTask(reviewId, { state: 'verifying' }).ok]).toEqual([true, true]);
    const at = await beforeCompletion(h.store, reviewId, o.repo);
    if (!at.ok) throw new Error(at.error);
    const v = await verifyWorktree({ cwd: o.repo, repo: o.repo, base, mode: 'review', report: o.report, jail: unjailed() });
    const completion = await recordCompletion({ store: h.store, cwd: o.repo, at: at.value }, o.report, v);
    if (!completion.ok) throw new Error(completion.error);
    expect([completion.value.disposition, announce({ ...h, repo: o.repo, completion: completion.value }, reviewId, ok(o.report), 'reader')]).toEqual(['passing', ok(undefined)]);
    expect(taskIn(h.store, reviewId)).toMatchObject({ state: 'done', report: JSON.stringify(o.report) });
  };

  it.each([
    { found: [], chat: '', row: ' · /review', restarts: false },
    { found: [], chat: '', row: ' · /review', restarts: true },
    { found: [{ path: 'src/cart.cjs', line: 1, severity: 'nit' as const, claim: 'name it' }], chat: ' · 1 note', row: ' · /review', restarts: false },
  ])('reads a change once more in full where a review could not, then goes on saying it is not reviewed: $found.length found, restarted between $restarts', async ({ found, chat, row, restarts }) => {
    const judge = judgeSaying({ depth: 'session' }).judge, first = await cartReview(recordedHarness(), { judge }, FINISHED), { h, repo, started, id } = first;
    let review = first.review;
    const report = emptyReport({ summary: 'nothing wrong seen', confidence: 0.9, findings: found, unread: ['book.xlsx, a binary file'] });
    const answers = async (reviewId: string): Promise<void> => {
      await completes(h, reviewId, { repo, report });
      expect(await until(() => !review.reviewing(id), 10_000)).toBe(true);
    };
    try {
      await answers(filedTask(h, 'review it', { mode: 'review', reviewOf: id, branch: BRANCH }));
      expect([started.length, h.seen.some((e) => e.type === 'task.reviewed')]).toEqual([1, false]);
      expect(started[0]).toContain('could not read book.xlsx, a binary file');
      if (restarts) { review.stop(); review = reviewing(h, started, { repo, judge }); }
      await answers(askedAgain(h, id));
      const said = 'not reviewed: the reviewer could not read book.xlsx, a binary file';
      const verdict = h.seen.find((e): e is Extract<Stamped, { type: 'task.reviewed' }> => e.type === 'task.reviewed');
      if (verdict === undefined) throw new Error('the work never went on');
      expect(started).toHaveLength(1);
      // The chat's news, the review's line, the row, what `/review` and `/report` answer, and the pull request.
      expect(wakeLine(verdict)).toBe(`#${id} is ${said}${chat} — /report ${id} has the details`);
      expect(verdictSaid(verdict)).toBe(`${said}${chat}`);
      expect(taskIn(h.store, id)?.lastAction).toBe(`${said}${row} ${id} again buys another`);
      expect(taskIn(h.store, id)?.review?.state).toBe('failed');
      expect(reviewOnRecord(h.store, id)).toContain(`#${id} is ${said}`);
      expect(findingsOf(h.store, id)).toMatchObject(found);
      const printed = reportOf(h.store, id);
      expect(printed.ok ? printed.value : '').toContain(said);
      expect(proofBody(h.store, { id, brief: 'the task', summary: 'done' })).toContain(`review: ${said}`);
    } finally { await review.drain(); h.store.close(); }
  });

  // The second reviewer names an unread part too and does not say the first one's must-fix again: its silence clears nothing.
  it.each([{ restated: true }, { restated: false }])('sends a must-fix found beside an unread part to the one fix round: %j', async ({ restated }) => {
    const { h, repo, started, review, id } = await cartReview(recordedHarness(), { judge: judgeSaying({ depth: 'session' }).judge }, FINISHED);
    const report = (found: Report['findings']): Report => emptyReport({ summary: 'read most of it', confidence: 0.9, findings: found, unread: ['book.xlsx, a binary file'] });
    const must: Report['findings'][number] = { path: 'src/cart.cjs', line: 1, severity: 'must-fix', claim: 'the total is a constant' };
    try {
      await completes(h, filedTask(h, 'review it', { mode: 'review', reviewOf: id, branch: BRANCH }), { repo, report: report([must]) });
      expect(await until(() => !review.reviewing(id), 10_000)).toBe(true);
      expect(findingsOf(h.store, id)).toMatchObject([must]);
      await completes(h, askedAgain(h, id), { repo, report: report(restated ? [must] : []) });
      expect(await until(() => !review.reviewing(id), 10_000)).toBe(true);
      const verdict = h.seen.find((e): e is Extract<Stamped, { type: 'task.reviewed' }> => e.type === 'task.reviewed');
      expect([verdict?.blocking, verdict?.unread, verdict?.fixTaskId !== '', started.length]).toEqual([1, 'book.xlsx, a binary file', true, 2]);
      expect(findingsOf(h.store, id)).toMatchObject([{ ...must, fix: verdict?.fixTaskId }]);
      expect(started[1]).toContain(must.claim);
    } finally { await review.drain(); h.store.close(); }
  });

  it('keeps a must-fix found beside an unread part as a note where the one fix round has ended', async () => {
    const { h, repo, review, id } = await cartReview(recordedHarness(), { judge: judgeSaying({ depth: 'session' }).judge }, FINISHED);
    h.store.updateTask(id, { reviewFindings: '[]' });
    filedTask(h, 'fix what the first review found', { reviewOf: id, branch: BRANCH, state: 'done' });
    const report = emptyReport({ summary: 'read some of it', confidence: 0.9, findings: [{ path: 'src/cart.cjs', line: 1, severity: 'must-fix', claim: 'the total is a constant' }], unread: ['book.xlsx, a binary file'] });
    try {
      await completes(h, filedTask(h, 'review it', { mode: 'review', reviewOf: id, branch: BRANCH }), { repo, report });
      expect(await until(() => findingsOf(h.store, id).some((f) => f.unfixed === 'the total is a constant'), 10_000)).toBe(true);
      expect(findingsOf(h.store, id)).toMatchObject([{ severity: 'nit' }]);
    } finally { await review.drain(); h.store.close(); }
  });

  const LIVE = { what: 'the comparison with the live feed', site: 'feeds.example' }, MISSED = `${LIVE.what} (${LIVE.site} was refused)`;
  it.each([
    { why: 'only for a site you said no to', missed: { unreached: [LIVE] }, saidNo: true, again: 0, named: MISSED },
    { why: 'for a site nobody said no to', missed: { unreached: [LIVE] }, saidNo: false, again: 1, named: MISSED },
    { why: 'for a site you said no to, and a file', missed: { unread: ['book.xlsx'], unreached: [LIVE] }, saidNo: true, again: 1, named: `book.xlsx, ${MISSED}` },
    { why: 'for a site you said no to, and one it did not name', missed: { unreached: [LIVE, { what: 'the rest', site: '' }] }, saidNo: true, again: 1, named: `${MISSED}, the rest` },
  ])('asks for $again more full reviews of a change its review could not finish $why, and says it is not reviewed', async ({ missed, saidNo, again, named }) => {
    const { h, repo, started, review, id } = await cartReview(recordedHarness(), { judge: judgeSaying({ depth: 'session' }).judge }, FINISHED);
    const reviewId = filedTask(h, 'review it', { mode: 'review', reviewOf: id, branch: BRANCH });
    const off = checksReachBy(repo, (work) => ({ allows: () => Promise.resolve(false), answers: () => '', refused: (host) => saidNo && work === reviewId && host === LIVE.site }));
    try {
      await completes(h, reviewId, { repo, report: emptyReport({ summary: 'nothing wrong seen', confidence: 0.9, ...missed }) });
      expect(await until(() => !review.reviewing(id), 10_000)).toBe(true);
      const unread = h.seen.flatMap((e) => (e.type === 'task.reviewed' ? [e.unread] : []));
      expect([started.length, unread]).toEqual([again, again === 0 ? [named] : []]);
      if (again > 0) expect(started[0]).toContain(`could not read ${named}`);
      else expect(taskIn(h.store, id)).toMatchObject({ review: { state: 'failed' }, lastAction: `not reviewed: the reviewer could not read ${named} · /review ${id} again buys another` });
    } finally { off(); await review.drain(); h.store.close(); }
  });

  it.each(['verifier: read the change failed', 'review ran past its 15-minute limit'])('keeps one action on the reviewed card when its review fails: %s', async (message) => {
    const e = await ended(null, (ids) => ({ type: 'task.failed', taskId: ids.reviewId, message, seq: 1, at: 1, repo: '' }));
    expect(e.verdict).toBeUndefined();
    expect(e.said).toContain(`review: task #${e.reviewId} gave no verdict — ${message}`);
    expect(e.action).toBe(e.said);
    expect(e.action.match(/\/review \d+ again/gu)).toEqual([`/review ${e.id} again`]);
    expect(e.reviews).toEqual([REFUSED, REFUSED, REFUSED]);
  });

  it.each([0.8, null, undefined])('publishes an empty verdict with confidence %s and the head the session read', async (confidence) => {
    const e = await ended(JSON.stringify({ kind: 'report', summary: 'read it, nothing to report', findings: [], notes: '', confidence }), done, { findings, review: { state: 'failed', blocking: 2, other: 1, confidence: null, upTo: '' }, lastAction: 'retry the unread review' });
    expect(e.verdict && { taskId: e.verdict.taskId, blocking: e.verdict.blocking, findings: e.verdict.findings }).toEqual({ taskId: e.id, blocking: 0, findings: [] });
    expect(JSON.parse(e.filed)).toEqual([]);
    expect(e.said).toBe('');
    expect(e.action).toBe('');
    const expected = { state: 'reviewed', blocking: 0, other: 0, confidence: confidence ?? null, upTo: e.head };
    expect(e.reviews).toEqual([expected, expected, expected]);
  });

  const findings = [
    { path: 'src/cart.ts', line: 3, severity: 'blocker', claim: 'total loses a saved item', check: CHECK },
    { path: 'src/cart.ts', line: 7, severity: 'must-fix', claim: 'total counts a removed item twice', check: CHECK },
    { path: 'src/cart.ts', line: 9, severity: 'nit', claim: 'name the constant' },
  ] as const;

  it('publishes both blocking severities and notes, excluding every superseded finding', async () => {
    const had = { findings: [{ path: 'src/cart.ts', line: 1, severity: 'blocker', claim: 'an old objection', superseded: 'settled by the owner' }, { path: 'src/cart.ts', line: 2, severity: 'nit', claim: 'an old note', superseded: 'the house style' }], review: { state: 'reviewed' as const, blocking: 0, other: 0, confidence: 0.6, upTo: 'old-head' }, lastAction: '' };
    const e = await ended(JSON.stringify(emptyReport({ confidence: 0.9, findings: [...findings] })), done, had);
    expect(e.verdict).toMatchObject({ blocking: 2, blockers: 2 });
    expect(JSON.parse(e.filed)).toHaveLength(5);
    const expected = { state: 'reviewed', blocking: 2, other: 1, confidence: 0.9, upTo: e.head };
    expect(e.reviews).toEqual([expected, expected, expected]);
  });

  it.each([
    { reason: 'a blocked review', report: BLOCKED, why: 'sandbox_apply: Operation not permitted' },
    { reason: 'JSON notes without findings', report: JSON.stringify({ kind: 'report', summary: 'reviewed', notes: '{}' }), why: 'the reviewer left no valid findings answer' },
    { reason: 'JSON reasoning without findings', report: JSON.stringify({ kind: 'report', summary: 'reviewed', notes: '{"reason":"looks fine"}' }), why: 'the reviewer left no valid findings answer' },
    { reason: 'null findings', report: JSON.stringify({ kind: 'report', summary: 'reviewed', findings: null, notes: '{}' }), why: 'the reviewer left no valid findings answer' },
    { reason: 'filtered malformed findings', report: JSON.stringify({ kind: 'report', summary: 'reviewed', findings: [{ severity: 'must-fix' }], notes: '' }), why: 'the reviewer left no valid findings answer' },
    // 2026-10-28 17:41: a session that read one head never clears a branch that has moved on since.
    { reason: 'a branch moved past the head the session read', report: JSON.stringify(emptyReport({ confidence: 0.9, findings: [] })), why: 'cannot clear the newer work', head: 'newer-head' },
  ])('keeps standing counts for $reason instead of publishing a clear verdict', async ({ report, why, head }) => {
    const e = await ended(report, done, { findings, review: { state: 'reviewed', blocking: 2, other: 1, confidence: 0.9, upTo: 'old-head' }, lastAction: '' }, head);
    expect(e.verdict).toBeUndefined();
    expect(JSON.parse(e.filed)).toEqual(findings);
    expect(e.said).toContain(why);
    const expected = { state: 'failed', blocking: 2, other: 1, confidence: null, upTo: '' };
    expect(e.reviews).toEqual([expected, expected, expected]);
  });

  it('supersedes a previous clean verdict with not reviewed on every printed surface', async () => {
    const e = await ended(BLOCKED, done, { findings: [], review: { state: 'reviewed', blocking: 0, other: 0, confidence: 0.9, upTo: 'old-head' }, lastAction: '' });
    expect(e.reviews).toEqual([REFUSED, REFUSED, REFUSED]);
    expect(e.onRecord).toContain('not reviewed');
    expect(e.report).toContain('not reviewed');
    expect(e.pr).toContain('review: not reviewed');
    expect(e.pr).not.toContain('nothing found');
  });
});

// 2026-12-12: `/review off` said in one project reached another project already open only after a restart.
it('reads review on or off live from the shared config, as another project changes it', async () => {
  const h = recordedHarness();
  let held: Config = DEFAULT_CONFIG;
  const { judge } = judgeSaying({ depth: 'none' });
  const loop = createReview({ ...h, repo: '/repo', config: () => held, judge, start: () => undefined, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
  try {
    expect(loop.reviewMode()).toBe('on');
    held = { ...held, review: 'off' };
    expect(loop.reviewMode()).toBe('off');
    await loop.setReviewMode('on');
    expect(loop.reviewMode()).toBe('on');
  } finally { loop.stop(); }
});
