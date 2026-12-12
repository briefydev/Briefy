// What a reviewer is actually handed (M17 E1): the diff and the spec, and the one ask the field measured —
// gaps against a written contract, never an opinion about how the code reads. A reviewer given only the task's
// headline has to guess what the task was for, and then argues about naming.
import type { Effort } from './effort.js';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { branchedRepo, BRANCHED, commitFiles, fixtureRepo, gitSync, headSha, until } from '../workers/fixture.js';
import type { Arbiter } from './arbiter.js';
import { bootHarness, filedTask, judgeSaying, recordedHarness, reportJson, settled } from './fixture.js';
import { fakeDone } from './completion-fixture.js';
import { dismissFinding } from './dismiss.js';
import { findingsOf, reviewOnRecord, reviewRead } from './findings.js';
import { FOR_AN_UPDATE } from '../core/words.js';
import type { Finding } from '../core/hunks.js';
import type { RowReview } from '../core/board-row.js';
import { boardResult } from '../core/rpc.js';
import { taskIn, taskRows, type TaskPatch } from '../memory/store.js';
import { reportOf } from './results.js';
import * as results from './results.js';
import { createBus, type KeptFile, type Stamped } from '../core/events.js';
import { localMinute } from '../core/time.js';
import { createCurator } from '../memory/curator.js';
import { emptyReport, type Report } from '../workers/report.js';
import type { Bill, Rung } from './ladder.js';
import { createReview, fixesOf, type Review } from './review.js';
import { reviewLineOf } from './review-session.js';
import { captureReviewInput, referenceReviewInput } from './clean-review.js';
import { clip, fixLineOf, fixesIn } from './fix-line.js';
import { withSpec, type Spec } from './spec.js';
import { EVIDENCE_RULE } from '../core/worker-instructions.js';
import { REVIEW } from '../core/budgets.js';
import { DOCS_MARKER } from './goal-docs.js';
import { FIX_MARKER } from './integrate.js';
import * as prove from './prove.js';
import { NO_CHECK } from './round-check.js';

import { setDown } from './severity.js';
import { boardHandlers } from './board-list.js';
import { rowNews } from './row-news.js';
import { executedReviewCheck, reviewerHarness, reviewRef } from './review-fixture.js';
import { reportDone } from './fixture.js';
import { taskCost } from './spend.js';
import { assertionsDropped } from './hollow.js';
import type { StartTask } from '../tools/types.js';
import { proofBody } from './pr-body.js';
import { diffRead } from './branch-diff.js';
import * as branchDiff from './branch-diff.js';
import { reviewInBatches } from './review-batches.js';
import { LAND_MARKER } from './land-fix.js';
import { onHost } from '../workers/jail-fixture.js';
import { createDisposition } from './disposition.js';
import * as checks from './checks.js';
import type { SessionTeller } from './tell-card.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';

/** What a must-fix says once its one fix round is spent (`round-check.ts`). */
const ROUND_SPENT = 'its one fix round is spent';

/** A folder that said `off`: the old way, where the reviewer's model is asked directly (one call, batches, a session it
 *  files). These cases were written for it; own calls are on by default since the owner's decision 1 (2026-11-16). */
const saidOff = (repo: string): { readonly config: () => Config } => ({ config: () => ({ ...DEFAULT_CONFIG, ownCalls: { [repo]: 'off' } }) });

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
  testsFirst: true,
};

const BRIEF = withSpec('add a todo app\nConstraint: do not touch the fixtures\nDone when: the change is committed on the task branch', SPEC);
const REVIEW_REQUEST = 'Check every Accept and Omission line one by one, and name each one the change leaves unmet';
/** Every review asks each must-fix for its check, which Briefy runs after the one fix round (`round-check.ts`). */
const RUN_REQUEST = 'Give every blocker and must-fix a "check"';
/** A must-fix's check as a reviewer writes it. */
const CHECK = { file: 'proof/check.test.cjs', content: "require('node:assert').equal(1, 1);", run: 'node proof/check.test.cjs' };
/** Briefy running each check at a round's end (`prove.ts runChecks`), every one answering `verdict`. */
const ranChecks = (verdict: 'passed' | 'shown') => vi.spyOn(prove, 'runChecks').mockImplementation((_cwd, _head, claims) => Promise.resolve(claims.map(({ path, line, claim }) => ({ claim: { path, line, claim, suggestion: '' }, verdict, test: null, evidence: verdict === 'passed' ? 'Tests 1 passed' : 'AssertionError: still broken' }))));

const workerReview = async (size: 'trivial' | 'small' | 'batched' | 'large', independent = true, early?: { readonly runner: SessionTeller }) => {
  const finding = { path: 'src/a.ts', line: 1, severity: 'nit', claim: 'the change needs a comment' };
  const reviewer = independent ? 'review-cli:model-b' : 'review-cli:model-a';
  const r = reviewerHarness({ word: 'on', answer: JSON.stringify({ findings: [finding] }), reviewer, model: independent ? 'model-b' : 'model-a' });
  const repo = await fixtureRepo({ 'src/a.ts': 'export const a = 0;\n' }, 'base');
  const base = headSha(repo);
  // Wide valid source stays below the line-based session threshold but requires two complete byte-sized batches.
  await commitFiles(repo, size === 'batched' ? { 'src/a.ts': `export const a0 = 0; export const padding = '${'a'.repeat(27_000)}';\n`, 'src/b.ts': `export const b0 = 0; export const padding = '${'b'.repeat(27_000)}';\n` } : { 'src/a.ts': Array.from({ length: size === 'large' ? 300 : 1 }, (_, i) => `export const a${String(i)} = ${String(i)};`).join('\n') }, 'change');
  const pending: Parameters<StartTask>[] = [];
  const loop = createReview({ ...r.job.session, start: (...args) => { pending.push(args); }, repo, folder: '/r', config: r.job.config, effort: () => size === 'batched' ? 'low' : 'medium', saved: 'on', save: () => Promise.resolve(), reviewerFor: () => reviewer, rungs: () => [r.rung], ...(early === undefined ? {} : { runner: early.runner }) });
  const id = filedTask(r.h, withSpec('change a', { ...SPEC, size: size === 'batched' ? 'small' : size }), { branch: 'HEAD', base, adapter: 'writer-cli', model: 'model-a', report: JSON.stringify({ kind: 'report', summary: 'changed', findings: [] }), ...(early === undefined ? {} : { state: 'running' as const }) });
  if (early === undefined) reportDone(r.h, id);
  return { r, pending, loop, id, finding, reviewer, head: headSha(repo) };
};

const finishReviewJobs = (w: Awaited<ReturnType<typeof workerReview>>, o: { readonly size: 'trivial' | 'small' | 'batched' | 'large' }): number => {
  const { r, pending, id, head } = w;
  for (const args of pending.slice()) {
    expect(taskIn(r.h.store, args[0])?.reviewOf).toBe(id);
    r.h.store.addUsage({ taskId: args[0], workerId: 'reviewer', path: 'worker', role: 'review', input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.2 });
    if (o.size === 'large') r.h.store.updateTask(args[0], { base: head });
    r.job.session.start(...args);
  }
  return o.size === 'trivial' ? 0 : 1;
};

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
    const loop = createReview({ ...h, repo: '/repo', ...saidOff('/repo'), start, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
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
    const loop = createReview({ ...h, repo: '/repo', ...saidOff('/repo'), runner, start, effort: () => 'high', saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'review-cli:y-sol-6' });
    try {
      reportDone(h, id);
      await vi.waitFor(() => { expect(h.seen.filter((e) => e.type === 'task.reviewed')).toHaveLength(1); }, { timeout: 10_000 });
      expect(findingsOf(h.store, id)).toEqual(findings);
      expect(start).toHaveBeenCalledTimes(1);
      expect(taskRows(h.store)).toHaveLength(2);
      await vi.waitFor(() => { expect(runner.resume).toHaveBeenCalledWith(id, undefined, 'review'); }, { timeout: 10_000 });
      expect(runner.tell).toHaveBeenCalledWith(id, expect.stringContaining('the empty list renders nothing'), 'briefy');
      const sent = String(runner.tell.mock.calls[0]?.[1]);
      expect(sent).not.toContain('cosmetic suggestion');
      expect(sent.includes(findings[2]?.claim ?? 'no must-fix')).toBe(hasMustFix);
      reportDone(h, id);
      const stands = `one fix round done: 0 of ${String(hasMustFix ? 2 : 1)} must-fix now pass their check · what stands is a note, and the work goes on — /review ${id} reads them`;
      await vi.waitFor(() => { expect(taskIn(h.store, id)?.lastAction).toBe(stands); }, { timeout: 10_000 });
      expect(h.seen.filter((e) => e.type === 'task.review-accepted' && e.noted === stands)).toHaveLength(1);
      expect([ran.mock.calls.length, start.mock.calls.length, taskIn(h.store, id)?.review?.blocking, h.asker.pending().length]).toEqual([1, 1, 0, 0]);
    } finally { loop.stop(); h.store.close(); }
  });

  /** A reviewed task taken through its one fix round in the writer's own session: the verdict sends its must-fix with its
   *  check there, the session finishes, and Briefy runs the check (`round-check.ts`), answering `verdict`. */
  const oneRound = async (verdict: 'passed' | 'shown' = 'shown') => {
    const h = recordedHarness();
    const finding = { path: 'src/storage.ts', line: 9, severity: 'must-fix' as const, claim: 'shutdown loses an unsaved update', check: CHECK };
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
    const options = { ...h, repo: '/repo', ...saidOff('/repo'), runner, start, effort: () => 'high' as const, saved: 'on' as const, save: () => Promise.resolve(), reviewerFor: () => 'review-cli:model-b' };
    const loop = createReview(options);
    /** What the round's end said (`review.ts noted`). */
    const notes = () => h.seen.flatMap((e) => (e.type === 'task.review-accepted' && e.noted !== undefined ? [e.noted] : []));
    reportDone(h, id);
    await vi.waitFor(() => { expect(runner.resume).toHaveBeenCalledTimes(1); });
    reportDone(h, id);
    await vi.waitFor(() => { expect(notes()).toHaveLength(1); });
    const close = (...loops: readonly Review[]) => { loop.stop(); for (const other of loops) other.stop(); h.store.close(); };
    const restart = () => { loop.stop(); return createReview(options); };
    return { h, id, finding, runner, start, ran, options, loop, close, notes, restart };
  };
  /** The round's own sentence for one must-fix on task `id`, `fixed` of it passing its check. */
  const NOTED = (id: string, fixed = 0): string => `one fix round done: ${String(fixed)} of 1 must-fix now pass their check · what stands is a note, and the work goes on — /review ${id} reads them`;

  // Owner, 2026-12-05: only money, publishing, deleting, secrets and the project's own red check hold work. The review
  // card that waited for "one more round", "accept" or "split" held the work until someone answered: one round, then a note.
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

  it('a must-fix whose check passes after the one round becomes a note', async () => {
    const r = await oneRound('passed');
    try {
      expect(r.notes()).toEqual([NOTED(r.id, 1)]);
      expect(findingsOf(r.h.store, r.id).map((f) => [f.severity, f.claim])).toEqual([['nit', `not a blocker, as its check passes after the one fix round — ${r.finding.claim}`]]);
      expect([taskIn(r.h.store, r.id)?.review?.blocking, r.start.mock.calls.length, r.h.asker.pending()]).toEqual([0, 1, []]);
    } finally { r.close(); }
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

  it('a note releases the disposition, and again from the persisted note after a restart, without inventing a review', async () => {
    const r = await oneRound();
    const merge = vi.fn().mockResolvedValue(ok('merged'));
    vi.spyOn(checks, 'vouchingFor').mockResolvedValue(1);
    r.h.store.updateTask(r.id, { adapter: 'codex', model: 'writer-model' });
    r.h.bus.emit({ type: 'task.verified', taskId: r.id, passed: true, checks: [{ name: 'test', ok: true, evidence: 'passed', rule: '' }] });
    const options = { store: r.h.store, bus: r.h.bus, cwd: '/repo', repo: r.h.repo, profile: () => 'full-auto' as const, merge };
    let disposition = createDisposition(options);
    try {
      await vi.waitFor(() => { expect(merge).toHaveBeenCalledTimes(1); });
      expect(merge.mock.calls[0]?.[0]).toBe(r.id);
      disposition.stop();
      disposition = createDisposition(options);
      await vi.waitFor(() => { expect(merge).toHaveBeenCalledTimes(2); });
      expect(merge.mock.calls[1]?.[0]).toBe(r.id);
      expect(r.h.seen.filter((e) => e.type === 'task.reviewed')).toHaveLength(1);
    } finally { disposition.stop(); r.close(); }
  });

  it('a must-fix with no check is a note at once: no round, and nothing holds the work', async () => {
    const h = recordedHarness();
    const finding = { path: 'save.ts', line: 1, severity: 'must-fix' as const, claim: 'the shutdown path loses updates' };
    const { id, start } = reviewedWriter(h, tip, [finding]);
    const runner = { whenIdle: vi.fn().mockResolvedValue(undefined), tell: vi.fn().mockReturnValue(ok('queued')), resume: vi.fn().mockResolvedValue(ok(emptyReport())), reopens: vi.fn(() => null) };
    const loop = createReview({ ...h, repo: '/repo', ...saidOff('/repo'), runner, start, effort: () => 'high', saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
    try {
      reportDone(h, id);
      await vi.waitFor(() => { expect(h.seen.filter((e) => e.type === 'task.reviewed')).toMatchObject([{ taskId: id, blockers: 0, blocking: 0, fixTaskId: '' }]); }, { timeout: 10_000 });
      expect(findingsOf(h.store, id)).toEqual([setDown(finding, NO_CHECK)]);
      expect(taskIn(h.store, id)?.lastAction).toBe(`1 must-fix kept as a note: ${NO_CHECK} — the work goes on · /review ${id} reads them`);
      expect([runner.tell.mock.calls.length, runner.resume.mock.calls.length, fixesOf(h.store, id).length, h.asker.pending()]).toEqual([0, 0, 0, []]);
    } finally { loop.stop(); h.store.close(); }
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
    const loop = createReview({ ...h, repo: '/repo', ...saidOff('/repo'), start, effort: () => 'high', saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer' });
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
    const loop = createReview({ ...h, repo: '/repo', ...saidOff('/repo'), start, effort: () => 'high', saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
    try {
      reportDone(h, id);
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
    const options = { ...h, repo: '/repo', ...saidOff('/repo'), start, effort: () => 'high' as const, saved: 'on' as const, save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' };
    const loop = createReview({ ...options, runner });
    reportDone(h, id);
    return { h, id, start, options, loop };
  };
  const filedFixes = (r: ReturnType<typeof reviewed>): number => fixesOf(r.h.store, r.id).length;

  // A trivial change gets no review of its own; one the owner asked for is owed until the commit on the branch was read.
  it.each(['on', 'off'] as const)('a trivial task the owner had reviewed has its repair read too, and is never said unread over that verdict (own calls %s)', async (word) => {
    const h = recordedHarness();
    const runner = sessionRunner(null);
    const { judge, asked } = judgeSaying({ depth: 'none' });
    // With no check, each must-fix is a note at once: nothing goes to a round, and new work is what the next review reads.
    const { id, start } = reviewedWriter(h, tip, findings.map((f) => ({ path: f.path, line: f.line, severity: f.severity, claim: f.claim })), withSpec('persist pending updates', { ...SPEC, size: 'trivial' }));
    const loop = createReview({ ...h, repo: '/repo', config: () => ({ ...DEFAULT_CONFIG, ownCalls: { '/repo': word } }), judge, runner, start, effort: () => 'medium', saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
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
      expect(asked.depth).toHaveLength(word === 'on' ? 0 : 1);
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
    { size: 'batched', sessions: 2 },
    { size: 'large', sessions: 1 },
  ] as const)('$size: preserves depth, links live sessions and accounts for each review once', async ({ size, sessions }) => {
    const w = await workerReview(size);
    const { r, pending, loop, id, finding, head } = w;
    try {
      expect(await until(() => size === 'trivial' ? !loop.reviewing(id) : pending.length === sessions, 10_000)).toBe(true);
      expect(r.h.seen.filter((e) => e.type === 'review.priced').map((e) => e.reviewTaskId)).toEqual(pending.map(([taskId]) => taskId));
      expect(r.h.seen.filter((e) => e.type === 'task.reviewed')).toEqual([]);
      finishReviewJobs(w, { size });
      expect(await until(() => !loop.reviewing(id), 10_000)).toBe(true);
      expect(r.asked).toEqual([]);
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
      if (size === 'small' || size === 'batched') {
        const verdicts = r.h.seen.filter((e) => e.type === 'task.reviewed');
        expect(verdicts.map((e) => e.findings)).toEqual([Array.from({ length: sessions }, () => finding)]);
        expect(findingsOf(r.h.store, id)).toEqual(Array.from({ length: sessions }, () => finding));
      }
    } finally { loop.stop(); }
  });

  // The owner, 2026-12-04, "Dont leave any loophole": on the worker road the early review is a reviewer job of its own.
  describe('the early review as a reviewer job', () => {
    const begun = async () => {
      const kill = vi.fn<NonNullable<SessionTeller['kill']>>((): Result<string, string> => ok('stopped'));
      const runner: SessionTeller = { tell: () => err('none'), whenIdle: () => Promise.resolve(), resume: () => Promise.resolve(err('none')), kill };
      const w = await workerReview('small', false, { runner });
      w.r.h.store.updateTask(w.id, { state: 'verifying' });
      w.r.h.bus.emit({ type: 'task.verifying', taskId: w.id, checks: ['test'] });
      expect(await until(() => w.pending.length === 1, 10_000)).toBe(true);
      const early = w.pending[0]?.[0] ?? '';
      // Filed while the checks run, priced on its task as any reviewer job is.
      expect(w.r.h.seen.some((e) => e.type === 'review.priced' && e.taskId === w.id && e.reviewTaskId === early)).toBe(true);
      return { w, kill, early };
    };
    /** The job filed early is the only one, and nothing was stopped. */
    const oneJobKept = ({ w, kill }: Pick<Awaited<ReturnType<typeof begun>>, 'w' | 'kill'>): void => {
      expect(w.pending).toHaveLength(1);
      expect(kill).not.toHaveBeenCalled();
    };
    it('is stopped through the runner when the end reviews nothing', async () => {
      const { w, kill, early } = await begun();
      try {
        await w.loop.setReviewMode('off');
        reportDone(w.r.h, w.id);
        expect(await until(() => kill.mock.calls.length > 0, 10_000)).toBe(true);
        expect(kill.mock.calls.map((c) => c[0])).toEqual([early]);
        // Briefy stopped it, so it says so: never "by you" (g305).
        expect(kill.mock.calls.map((c) => c[1])).toEqual(['stopped by Briefy: its early review no longer wanted']);
      } finally { w.loop.stop(); }
    });
    // g305 (2026-12-04): the task ended while its early job still ran; that job read as a review already on record, so
    // the end took nothing, stopped the job, and the goal's merge found "no finished review of it is on record".
    it('answers the end when the task ends while its job still runs: the job is waited on, not stopped', async () => {
      const { w, kill } = await begun();
      try {
        reportDone(w.r.h, w.id);
        const done = w.r.h.seen.findIndex((e) => e.type === 'task.done' && e.taskId === w.id);
        expect(await until(() => w.r.h.seen.some((e, i) => i > done && e.type === 'review.priced' && e.taskId === w.id), 10_000)).toBe(true);
        finishReviewJobs(w, { size: 'small' });
        expect(await until(() => w.r.h.seen.some((e) => e.type === 'task.reviewed' && e.taskId === w.id), 10_000)).toBe(true);
        oneJobKept({ w, kill });
      } finally { w.loop.stop(); }
    });
    it('answers the end when nothing moved: no second job, nothing stopped, and the end says it is reviewing', async () => {
      const { w, kill } = await begun();
      try {
        finishReviewJobs(w, { size: 'small' });
        reportDone(w.r.h, w.id);
        expect(await until(() => w.r.h.seen.some((e) => e.type === 'task.reviewed'), 10_000)).toBe(true);
        oneJobKept({ w, kill });
        const done = w.r.h.seen.findIndex((e) => e.type === 'task.done' && e.taskId === w.id);
        expect(w.r.h.seen.findIndex((e, i) => i > done && e.type === 'review.priced' && e.taskId === w.id && e.reviewTaskId === '')).toBeGreaterThan(done);
      } finally { w.loop.stop(); }
    });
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

  // 2026-11-16 decision (the plan: "a fresh session can use the same subscription"): with no other model a fresh session
  // of the writer's own model reads it, so the review lands instead of standing failed.
  // 2026-12-03 (the owner's go on the final race: one model, a full session for each of 8 changes, 7 of them small):
  // only a big change takes the full session; a small one is a short job in a fresh session, at `low` one a batch.
  it.each([{ size: 'small', sessions: 1 }, { size: 'batched', sessions: 2 }, { size: 'large', sessions: 1 }] as const)('$size: one vendor reads it in a fresh session of the writer’s model, discloses independence and lands its verdict', async ({ size, sessions }) => {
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
      finishReviewJobs(w, { size });
      expect(await until(() => !loop.reviewing(id), 10_000)).toBe(true);
      expect(r.h.seen.filter((e) => e.type === 'task.reviewed' && e.taskId === id).map((e) => e.type === 'task.reviewed' && e.findings)).toEqual([each(finding)]);
      expect(taskIn(r.h.store, id)?.review?.state).toBe('reviewed');
      expect(r.asked).toEqual([]);
      expect(findingsOf(r.h.store, id)).toEqual(each(finding));
      expect(pending).toHaveLength(sessions);
    } finally { loop.stop(); }
  });
});

/** The loop over this harness, recording the briefs it starts; `judge`, `saved`, the repo and the ladder as the
 *  case needs them. */
/** `ladder` sees the bill each ask is made under (row 6), which `rungs` alone cannot: one owner for both. */
const reviewing = (h: ReturnType<typeof bootHarness>, started: string[], o: { readonly judge?: Arbiter; readonly saved?: 'on' | 'off'; readonly repo?: string; readonly rungs?: readonly Rung[]; readonly ladder?: (bill?: Bill) => readonly Rung[]; readonly effort?: Effort; readonly froms?: string[]; readonly unattended?: true } = {}): Review =>
  createReview({ store: h.store, bus: h.bus, asker: h.asker, repo: o.repo ?? '', ...saidOff(o.repo ?? ''), ...(o.unattended === undefined ? {} : { unattended: () => true }), start: (_id, brief, _mode, opts) => { started.push(brief); o.froms?.push(opts?.from ?? ''); }, reviewerFor: () => '', saved: o.saved ?? 'on', save: () => Promise.resolve(), ...(o.judge === undefined ? {} : { judge: o.judge }), ...(o.ladder === undefined ? (o.rungs === undefined ? {} : { rungs: () => o.rungs ?? [] }) : { rungs: o.ladder }), ...(o.effort === undefined ? {} : { effort: () => o.effort ?? 'medium' }) });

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
    { name: 'unchecked', check: undefined, rounds: 0, room: '', reason: NO_CHECK, shows: NO_CHECK },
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
    const row = taskIn(h.store, id);
    if (row === undefined) throw new Error('missing reviewed task');
    referenceReviewInput({ store: h.store, bus: h.bus, repo }, id, reviewId, { key: captureReviewInput({ store: h.store, bus: h.bus, repo }, row), price: { ms: 0, costUsd: 0, tokens: 0 } });
    const started: string[] = [];
    const review = reviewing(h, started, { repo, saved: 'off' });
    if (name === 'filing') vi.spyOn(h.store, 'addTask').mockReturnValue(err(new Error('disk full')));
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
    // Both review depths ask each must-fix for a check Briefy runs after its one fix round; one without is a note.
    for (const prompt of [line, attached]) {
      expect(prompt).toContain(RUN_REQUEST);
      expect(prompt).toContain('A must-fix with no check is kept as a note and never fixed');
      expect(prompt).not.toContain('review_check');
    }
    expect(line).toContain('Accept: WHEN a todo is added, THE SYSTEM SHALL show it in the list');
    expect(line).toContain('Omission: WHEN the list is empty, THE SYSTEM SHALL render an empty state');
    // S171: a task given two fixes did one, and its review passed it without naming the missing half.
    expect(line).toContain(REVIEW_REQUEST);
    expect(line).toContain('a finding the task was given that the diff does not settle is unmet');
    // Criteria stay in the spec; owner constraints remain canonical clauses even if no Accept restates them.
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

  it('is what the review task is actually started with', async () => {
    const h = bootHarness();
    const filed = filedTask(h, BRIEF, { branch: 'briefy/task-1', base: 'abc123' });
    const started = await requestedReview(h, filed);
    expect(started).toHaveLength(1);
    expect(started[0]).toContain(REVIEW_REQUEST);
    expect(started[0]).toContain('Interface: addTodo(text: string): Todo');
    expect(h.seen.filter((e) => e.type === 'task.created').map((e) => 'start' in e)).toEqual([false]);
  });

  // Plan review S2: a shrink the report accounted for, or assertions rewritten, passes the verifier; the reviewer is told.
  it('tells the reviewer what the verifier saw the change do to the tests, and nothing when it did nothing', async () => {
    const h = recordedHarness();
    const briefsAfter = async (branch: string, checks: Extract<Stamped, { type: 'task.verified' }>['checks']): Promise<readonly string[]> => {
      const id = filedTask(h, BRIEF, { branch, base: 'abc123' });
      h.bus.emit({ type: 'task.verified', taskId: id, passed: true, checks });
      return requestedReview(h, id);
    };
    const shrank = { name: 'suite held', ok: true, evidence: 'the suite shrank and the report says so, file by file: src/a.test.ts: 1 cases removed', rule: '' };
    const pairs = [1, 2].map((n) => [`expect(read(${String(n)})).toBe(${String(n)});`, `expect(read(${String(n)})).toBeDefined();`] as const);
    const suiteAt = (side: 0 | 1): string => ["it('reads', () => {", ...pairs.map((pair) => pair[side]), '});'].join('\n');
    const repo = await fixtureRepo({ 'b.test.ts': suiteAt(0) }, 'initial expectations');
    const base = headSha(repo);
    await commitFiles(repo, { 'b.test.ts': suiteAt(1) }, 'change expectations');
    const evidence = await assertionsDropped(repo, base, ['b.test.ts'], { deltas: [] });
    expect(evidence).toContain('b.test.ts: 2 assertion lines rewritten or removed');
    const rewrote = { name: 'assertions', ok: true, warning: true as const, evidence: `warning: ${evidence ?? ''}`, rule: '' };
    const told = await briefsAfter('briefy/task-1', [shrank, rewrote]);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(`The verifier saw the tests change — suite held: ${shrank.evidence} · assertions: ${rewrote.evidence}.`);
    for (const assertion of pairs.flat()) expect(told[0]?.split(assertion)).toHaveLength(2);
    const quiet = await briefsAfter('briefy/task-2', [{ ...shrank, evidence: '1 file with tests touched, no cases lost' }]);
    expect(quiet).toHaveLength(1);
    expect(quiet[0]).not.toContain('The verifier saw the tests change');
  });

  // S98: review #220 of task #215 asked again what the owner had settled on #215's cards at 04:51, 05:12, 05:16 and
  // 05:19 on 2026-10-15. The reviewer now reads those as settled scope, above the spec — and only the owner's own.
  it('carries the owner’s settled card answers above the spec, as decisions not to ask again', async () => {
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
    // With nothing said by the owner, the line is what it was.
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
    const review = reviewing(h, started, { repo, effort: 'high' });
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

  const preflight = (effort: Effort) => {
    const h = bootHarness();
    const started: string[] = [];
    return { h, started, review: reviewing(h, started, { effort }) };
  };

  /** `before`: what a case writes on the task between its filing and its end — what its checks kept, the owner's words. */
  const done = async (h: ReturnType<typeof bootHarness>, brief: string, paths: readonly string[] = ['README.md'], { before, ...patch }: TaskPatch & { readonly before?: (id: string) => void } = {}): Promise<string> => {
    const id = filedTask(h, brief, { branch: 'briefy/task-1', base: 'abc123', state: 'done', summary: 'done: added it', report: reportJson(paths), ...patch });
    before?.(id);
    // These depth-policy cases have no repository; supply the changed paths at the Git boundary.
    const changed = vi.spyOn(branchDiff, 'reviewChanges').mockResolvedValue(ok(paths.map((file) => ({ file, added: 1, removed: 0 }))));
    try {
      h.bus.emit({ type: 'task.done', taskId: id, summary: 'done: added it', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-1', firstDone: false, reviewOf: null });
      await settled();
    } finally { changed.mockRestore(); }
    return id;
  };

  it.each([
    { effort: 'low', readable: true, explicit: false }, { effort: 'medium', readable: true, explicit: false },
    { effort: 'high', readable: true, explicit: false }, { effort: 'high', readable: false, explicit: false },
    { effort: 'high', readable: true, explicit: true }, { effort: 'high', readable: false, explicit: true },
  ] as const)('suppresses empty handoff review using actual changes ($effort, readable: $readable, explicit: $explicit)', async ({ effort, readable, explicit }) => {
    const { h, started, review } = preflight(effort);
    // Distinct commit IDs represent an empty handoff commit. The misleading report lists a file:
    // the branch's actual numstat, not ancestry or the report, must decide whether to buy a review.
    const git = vi.spyOn(results, 'git').mockImplementation((_repo, args) => Promise.resolve(readable ? ok(args[0] === 'rev-parse' ? 'base\nempty-handoff' : '') : err('diff unavailable')));
    const id = filedTask(h, 'Blocked by the missing store; record a committed handoff', { branch: 'handoff', base: 'base', state: 'done', report: reportJson(['src/store-prs.ts']) });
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

  it('files no review for actual empty changes, including a docs pass, and releases it immediately', async () => {
    const { h, started, review } = preflight('high');
    const unchanged = await done(h, DOCS_MARKER, []);
    expect(started).toEqual([]);
    expect(review.reviewing(unchanged)).toBe(false);
    const before = h.store.tasks();
    expect(before.ok && before.value.filter((r) => r.mode === 'review').map((r) => r.reviewOf)).toEqual([]);

    const changedDocs = await done(h, DOCS_MARKER);
    await done(h, BRIEF, []);
    review.stop();
    const after = h.store.tasks();
    expect(after.ok && after.value.filter((r) => r.mode === 'review').map((r) => r.reviewOf)).toEqual([changedDocs]);
  });

  const REPAIR_WORDS = `${FIX_MARKER}: \`git merge feat/soak\` in this checkout conflicts.`;
  // #3545 quoted the phrase in a constraint and #4102 in a list of its goal's work: neither was read, and nothing said so.
  it.each([
    { how: 'quotes the phrase', brief: `Root fix: a merge task inherits rules\nConstraint: keep the words "${FIX_MARKER}"`, patch: {} },
    { how: 'opens with it', brief: REPAIR_WORDS, patch: {} },
    { how: 'opens with it inside a goal', brief: REPAIR_WORDS, patch: { goalId: 'g1', dependsOn: '["9"]' } },
  ])('reviews ordinary work whose request $how', async ({ brief, patch }) => {
    const { h, started, review } = preflight('high');
    expect(h.store.addGoal('soak it').ok).toBe(true);
    const id = await done(h, brief, ['README.md'], patch);
    review.stop();
    expect([started.length, taskRows(h.store).filter((r) => r.reviewOf === id).length]).toEqual([1, 1]);
  });

  it('a merge repair its goal recorded is not reviewed, and another task of that goal is not taken for it', async () => {
    const h = recordedHarness(), started: string[] = [], review = reviewing(h, started, { effort: 'high' });
    expect(h.store.addGoal('soak it').ok).toBe(true);
    const work = filedTask(h, 'make soak', { goalId: 'g1' });
    h.bus.emit({ type: 'goal.landed', goalId: 'g1', taskId: work, outcome: 'conflict', detail: 'soak.ts', fixTaskId: String(Number(work) + 1) });
    const patch = { goalId: 'g1', dependsOn: JSON.stringify([work]) };
    const repair = await done(h, REPAIR_WORDS, ['soak.ts'], patch);
    // It ends unread by its kind, said so (the first-time walk, 2026-11-28: its news waited ten minutes on silence).
    expect([started.length, unreviewed(h).map((e) => [e.taskId, e.why])]).toEqual([0, [[repair, 'kind']]]);
    const other = await done(h, REPAIR_WORDS, ['soak.ts'], patch);
    review.stop();
    expect([started.length, taskRows(h.store).filter((r) => r.reviewOf === other).length]).toEqual([1, 1]);
  });

  /** What a trivial task's row says of its review: none was made, and why. */
  const trivialSaid = (id: string): string => `review: none · not reviewed: the task was sized as trivial, and a trivial change gets no review — /review ${id} reads it anyway`;
  it('none: nothing is filed, and the row says so — the same ending `/review off` gives a task', async () => {
    const h = bootHarness();
    const { judge, asked } = judgeSaying({ depth: 'none' });
    const started: string[] = [];
    const review = reviewing(h, started, { judge });
    const id = await done(h, withSpec('add a line to the README', { ...SPEC, size: 'trivial' }));
    review.stop();
    expect(started).toEqual([]);
    const row = h.store.task(id);
    if (!row.ok || row.value === null) throw new Error('missing reviewed task');
    expect(asked.depth).toEqual([{ line: 'add a line to the README', size: 'trivial', summary: 'done: added it', changed: ['README.md'], bill: { taskId: id, taskAt: row.value.at, role: 'review-depth' } }]);
    const said = h.seen.find((e) => e.type === 'task.alert');
    expect(said?.type === 'task.alert' && said.kind).toBe('declared');
    expect(said?.type === 'task.alert' && said.detail).toBe(trivialSaid(id));
    // **And it is an ending, not a silence** (row 5, second half). Nothing was listening for it, so under
    // full-auto a waived review was neither taken nor mentioned — the drive's own task #3.
    expect(unreviewed(h)).toMatchObject([{ taskId: id, why: 'waived' }]);
  });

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

  // The walk of 2026-11-29: a new user asked for a 30-second Short and its review passed the 15-second film it kept.
  // What a task made is opened by a session whatever its size, and its reviewer reads it beside the owner's words first.
  it('a trivial task that kept a film, with own calls on, is read by a session whose brief leads with the film and the owner’s words', async () => {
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

  it('session: where the judge still decides — a trivial change — today’s reviewer session, filed as before', async () => {
    const h = bootHarness();
    const { judge } = judgeSaying({ depth: 'session' });
    const started: string[] = [];
    const review = reviewing(h, started, { judge });
    await done(h, withSpec('add a line to the README', { ...SPEC, size: 'trivial' }));
    review.stop();
    expect(started.map((brief) => brief.includes(REVIEW_REQUEST))).toEqual([true]);
  });

  // The effort dial (2026-09-25): the word speaks before the judge — `high` is the full session whatever the judge
  // would say, `low` never waits on the judge's call.
  it('the effort dial: high files a session over a judge that would say none, low never asks the judge', async () => {
    const high = bootHarness();
    const saysNone = judgeSaying({ depth: 'none' });
    const onHigh: string[] = [];
    const reviewHigh = reviewing(high, onHigh, { judge: saysNone.judge, effort: 'high' });
    await done(high, BRIEF);
    reviewHigh.stop();
    expect(onHigh.map((brief) => brief.includes(REVIEW_REQUEST))).toEqual([true]);
    expect(saysNone.asked.depth).toEqual([]);
    const low = bootHarness();
    const saysSession = judgeSaying({ depth: 'session' });
    const reviewLow = reviewing(low, [], { judge: saysSession.judge, effort: 'low' });
    await done(low, BRIEF);
    reviewLow.stop();
    expect(saysSession.asked.depth).toEqual([]);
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

// Fix 4 (the owner, 2026-09-16): review scaled, not skipped. A small change's review is one call with the diff on
// the other model — no worker row, no session — and its verdict reaches the room, the fix and the disposition
// exactly as a session's does.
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
  const rung = (name: string, answer: string, asked: string[]): Rung => ({ name, ask: (prompt) => { asked.push(prompt); return Promise.resolve(ok(answer)); } });
  /** A finished task, reviewed by a judge that says `one-call` on this ladder, waited for: the three cases below
   *  differ in the ladder alone. */
  type Reviewed = { readonly h: ReturnType<typeof bootHarness>; readonly id: string; readonly started: string[]; readonly review: Review };
  const reviewedWith = async (o: { readonly rungs?: readonly Rung[]; readonly ladder?: (h: ReturnType<typeof bootHarness>) => (bill?: Bill) => readonly Rung[]; readonly then?: Readonly<Record<string, string>>; readonly judge?: Arbiter; readonly brief?: string }): Promise<Reviewed> => {
    const h = bootHarness();
    const { repo, id } = await finished(h, o.then, o.brief);
    const started: string[] = [];
    const review = reviewing(h, started, { judge: o.judge ?? judgeSaying({ depth: 'one-call' }).judge, repo, ...(o.rungs === undefined ? {} : { rungs: o.rungs }), ...(o.ladder === undefined ? {} : { ladder: o.ladder(h) }) });
    await doneOn(h, id, started);
    return { h, id, started, review };
  };
  const reviewedOn = (rungs: readonly Rung[]): Promise<Reviewed> => reviewedWith({ rungs });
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
    const id = filedTask(h, withSpec(`${LAND_MARKER}: \`git merge main\``, { ...SPEC, size: 'small' }), { branch: 'HEAD', base, state: 'done', adapter: 'vendor-cli', model: 'model-a' });
    const asked: string[] = [];
    const started: string[] = [];
    const rungs: readonly Rung[] = [{ name: 'plan-session:model-b', ask: (prompt) => { asked.push(prompt); return Promise.resolve(ok(JSON.stringify({ findings: [] }))); } }];
    const review = reviewing(h, started, { repo, rungs });
    try {
      await doneOn(h, id, started);
      expect(started).toEqual([]);
      expect(h.seen.filter((e) => e.type === 'task.alert').map((e) => e.detail)).toContain('review: quick · 6 lines changed, a small change — one call on another model');
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('+export const choice = "both";');
      expect(asked[0]).not.toContain('incoming.js');
      const row = taskIn(h.store, id);
      if (row === undefined) throw new Error('missing merge task');
      const batched = await reviewInBatches({ store: h.store, repo, row, line: reviewLineOf(row, 'attached'), decided: '', wrote: 'vendor-cli:model-a', rungs });
      expect(batched).toEqual(ok({ findings: [], by: 'plan-session:model-b', head: headSha(repo) }));
      expect(asked[1]).toContain('+export const choice = "both";');
      expect(asked[1]).not.toContain('incoming.js');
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


  // **A one-call review is billed to the task it read** (the 2026-09-22 drive, row 6). It has no worker row of its
  // own, so its cost went through the front's aside path with `taskId: null` — money no task could see, no
  // `/report` could name and no sum of what the task cost included, on the one review a `small` change gets.
  it('asks for its ladder billed to the task it is reviewing, and puts what the call spent on its row', async () => {
    const bills: (Bill | undefined)[] = [];
    const CALL_USD = 0.06;
    // The rung bills the way the front's aside really does (`front.ts putTo`): one ledger row, against whatever
    // task the bill names — `null` for a call nobody asked on a task's behalf.
    const one =
      (h: ReturnType<typeof bootHarness>) =>
      (bill?: Bill): readonly Rung[] => {
        bills.push(bill);
        return [
          {
            name: 'plan-session:model-b',
            ask: () => {
              h.store.addUsage({ taskId: bill?.taskId ?? null, workerId: 'aside', path: 'plan-session:model-b', role: bill?.role ?? '', input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: CALL_USD });
              return Promise.resolve(ok('{"findings":[]}'));
            },
          },
        ];
      };
    const { h, id, review } = await reviewedWith({ ladder: one });
    review.stop();
    expect(bills).toEqual([{ taskId: id, role: 'review' }]);
    // The row says what the review of it cost, and the spend is announced like every other (R29) — the runner
    // writes that number off worker events, and a one-call review is not a worker.
    const rows = h.store.tasks();
    expect((rows.ok ? rows.value : []).find((r) => r.id === id)?.costUsd).toBeCloseTo(CALL_USD);
    const spent = h.seen.filter((e) => e.type === 'worker.usage' && e.taskId === id);
    expect(spent).toHaveLength(1);
    expect(spent[0]?.type === 'worker.usage' && spent[0].costUsd).toBeCloseTo(CALL_USD);
  });

  it('reads the diff through the repo, puts it to a model that did not write it, and says the verdict as a session would — with no row filed', async () => {
    const asked: string[] = [];
    const { h, id, started, review } = await reviewedOn([rung('plan-session:model-a', '{"findings":[]}', asked), rung('plan-session:model-b', '{"findings":[{"path":"README.md","line":2,"severity":"nit","claim":"a full stop"}]}', asked)]);
    review.stop();
    expect(started).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('+Built with briefy.');
    expect(asked[0]).toContain('Its diff follows.');
    // A no-tools call writes each must-fix's check too: Briefy runs it, after the one fix round.
    expect(asked[0]).toContain(RUN_REQUEST);
    expect(pricedIds(h)).toEqual(['']);
    const said = h.seen.find((e) => e.type === 'task.reviewed');
    expect(said?.type === 'task.reviewed' && { by: said.adapter, reviewTaskId: said.reviewTaskId, blockers: said.blockers, findings: said.findings }).toEqual({ by: 'plan-session:model-b', reviewTaskId: '', blockers: 0, findings: [{ path: 'README.md', line: 2, severity: 'nit', claim: 'a full stop' }] });
    const rows = h.store.tasks();
    expect(rows.ok && rows.value.map((r) => r.id)).toEqual([id]);
  });

  // The owner's go, 2026-12-04: the quick review is asked while the checks run, and the task's end takes that answer
  // only where its question is word for word the one it would ask now.
  describe('asked while the checks run', () => {
    const early = async ({ moved }: { readonly moved: boolean }): Promise<{ readonly asked: readonly string[]; readonly started: readonly string[]; readonly reviewed: boolean }> => {
      const asked: string[] = [];
      const h = bootHarness();
      const { repo, id } = await finished(h);
      h.store.updateTask(id, { state: 'verifying' });
      const started: string[] = [];
      const review = reviewing(h, started, { judge: judgeSaying({ depth: 'one-call' }).judge, repo, rungs: [rung('plan-session:model-b', '{"findings":[]}', asked)] });
      try {
        h.bus.emit({ type: 'task.verifying', taskId: id, checks: ['test'] });
        expect(await until(() => asked.length === 1, WAIT_MS)).toBe(true);
        if (moved) {
          gitSync(repo, ['checkout', '-q', 'briefy/task-1']);
          await commitFiles(repo, { 'README.md': 'hello\nBuilt with briefy, again.\n' }, 'a red check sent back');
          gitSync(repo, ['checkout', '-q', '-']);
        }
        h.store.updateTask(id, { state: 'done' });
        await doneOn(h, id, started);
        expect(await until(() => h.seen.some((e) => e.type === 'task.reviewed'), WAIT_MS)).toBe(true);
        return { asked, started, reviewed: h.seen.some((e) => e.type === 'task.reviewed') };
      } finally { review.stop(); }
    };
    it('one ask, made as the checks began, answers the finished task', async () => {
      const r = await early({ moved: false });
      expect(r).toMatchObject({ started: [], reviewed: true });
      expect(r.asked).toHaveLength(1);
      expect(r.asked[0]).toContain('+Built with briefy.');
    });
    it('a change that moved after the early ask is asked again on its new diff, and the early answer is dropped', async () => {
      const r = await early({ moved: true });
      expect(r).toMatchObject({ started: [], reviewed: true });
      expect(r.asked).toHaveLength(2);
      expect(r.asked[1]).toContain('+Built with briefy, again.');
    });
  });

  // S41: #199's first blocker reached its fix worker as "`{tests}`, `wider`, `of`, `testsOf`, `widerRun` and `ver…`",
  // and the rest of it was nowhere the worker could read. Every blocker the review found is in the brief, every word.
  it('starts the fix with every blocker whole: no claim cut, none past the twelfth dropped', async () => {
    const long = `verify.ts passes ${'`{tests}`, `wider`, `of`, `testsOf`, `widerRun` and '.repeat(8)}\`verifyScope\` through one object, so the split into verify-scope.ts for the line cap must keep all of them`;
    const blockers = [long, ...Array.from({ length: 13 }, (_, i) => `blocker number ${String(i + 2)} stands`)].map((claim, i) => ({ path: 'README.md', line: i + 1, severity: 'blocker', claim, check: CHECK }));
    const { started, review } = await reviewedOn([rung('plan-session:model-b', JSON.stringify({ findings: blockers }), [])]);
    review.stop();
    expect(long.length).toBeGreaterThan(REVIEW.claimChars);
    expect(started).toHaveLength(1);
    for (const b of blockers) expect(started[0]).toContain(`- README.md:${String(b.line)} ${b.claim}\n`);
    expect(started[0]).not.toContain('…');
  });

  it('a blocker reaches one fix task answering to the task itself, and that fix is never reviewed again', async () => {
    ranChecks('passed');
    const { h, id, started, review } = await reviewedOn([rung('plan-session:model-b', JSON.stringify({ findings: [{ path: 'README.md', line: 2, severity: 'blocker', claim: 'the line is misspelled', check: CHECK }] }), [])]);
    const said = h.seen.find((e) => e.type === 'task.reviewed');
    const fixId = said?.type === 'task.reviewed' ? said.fixTaskId : '';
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
    expect(pricedIds(h)).toEqual(['']);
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
    const review = reviewing(h, started, { judge: judgeSaying({ depth: 'one-call' }).judge, repo, rungs: [rung('plan-session:model-b', answer, asked)] });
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

  it('one review per task: a must-fix with its check gets one fix round, and no model reads the fix again', async () => {
    const check = executedReviewCheck(ROUND_1);
    const r = await roundOf(misspelled(check.check));
    expect([r.asked.length, r.verdicts.length, r.started.length]).toEqual([1, 1, 1]);
    expect(r.verdicts[0]).toMatchObject({ blockers: 1, blocking: 1, fixTaskId: r.fixId });
    expect(r.started[0]).toContain('This is its one fix round');
    expect(r.started[0]).toContain(`Briefy runs this check once this round ends, and it must pass: \`${check.check.run}\``);
    expect([check.ran.mock.calls.length, r.noted.length]).toEqual([1, 1]);
  });

  it('a must-fix whose check passes after the one round is a note, and the task has taken the fix', async () => {
    const check = executedReviewCheck(ROUND_1);
    const r = await roundOf(misspelled(check.check));
    expect(r.noted).toEqual([`one fix round done: 1 of 1 must-fix now pass their check · what stands is a note, and the work goes on — /review ${r.id} reads them`]);
    expect(r.findings).toMatchObject([{ severity: 'nit', claim: 'not a blocker, as its check passes after the one fix round — the line is misspelled', fix: r.fixId }]);
    expect([r.tip, r.row?.review?.upTo, r.row?.review?.blocking]).toEqual([r.fixTip, r.fixTip, 0]);
  });

  it('a must-fix with no check is a note at once: no fix round is filed', async () => {
    const r = await roundOf(misspelled());
    expect([r.asked.length, r.started, r.fixId, r.noted]).toEqual([1, [], '', []]);
    expect(r.verdicts).toMatchObject([{ blockers: 0, blocking: 0, fixTaskId: '' }]);
    expect(r.findings).toEqual([setDown({ path: 'README.md', line: 2, severity: 'must-fix', claim: 'the line is misspelled' }, NO_CHECK)]);
    expect(r.row?.lastAction).toBe(`1 must-fix kept as a note: ${NO_CHECK} — the work goes on · /review ${r.id} reads them`);
  });

  it('no second round: a check still red after the one round reaches the owner as a note with what it printed', async () => {
    const check = executedReviewCheck("assert.match(require('node:fs').readFileSync(require.resolve('../README.md'), 'utf8'), /round 2/u);");
    const r = await roundOf(misspelled(check.check));
    expect([r.asked.length, r.verdicts.length, r.started.length, check.ran.mock.calls.length]).toEqual([1, 1, 1, 1]);
    expect(r.noted).toEqual([`one fix round done: 0 of 1 must-fix now pass their check · what stands is a note, and the work goes on — /review ${r.id} reads them`]);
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
    const { h, id, review } = await reviewedOn([rung('plan-session:model-b', JSON.stringify({ findings: found }), [])]);
    review.stop();
    const said = h.seen.find((e) => e.type === 'task.reviewed');
    // One must-fix, one nit: `blocking` counts what stands in the way, `blockers` what the fix task took.
    expect(said?.type === 'task.reviewed' && { blocking: said.blocking, blockers: said.blockers }).toEqual({ blocking: 1, blockers: 1 });
    // `/review N` and the pane (`task.hunks`) read this list; so does `x` in the pane and `/dismiss`. The must-fix names
    // the fix task that took it, the nit none (S215).
    expect(findingsOf(h.store, id)).toEqual([{ ...found[0], fix: '2' }, found[1]]);
    expect(dismissFinding({ store: h.store, curator: h.curator }, id, 1, 'the spec is wrong')).toContain('dismissed: changed slugify');
    // `/report N` names it, under a heading of its own — the worker's own `found` list is a different thing.
    h.store.updateTask(id, { report: reportJson(['src/slugify.js']) });
    const printed = reportOf(h.store, id);
    expect(printed.ok && printed.value).toContain('the review found');
    expect(printed.ok && printed.value).toContain('must-fix src/slugify.js:12');
  });

  // The owner's pick, 2026-12-12: a finding is never reworded or set down for its words. One that says its run is host-only
  // is a finding like any other: it stands as written, and the fix takes it.
  it('keeps a finding that speaks of a host-only run as written, and files it for the fix like any other', async () => {
    const host = {
      path: 'src/harness/check-lane.test.ts', line: 184, severity: 'must-fix',
      claim: 'Both are onHost and skipped in the jail. Without a host run of `bun --bun node_modules/vitest/vitest.mjs run --configLoader runner -t "leaks or drops" src/harness/check-lane.test.ts src/evals/e171/measure.test.ts`, nothing proves ran.peakBytes now exceeds 200e6.',
      check: CHECK,
    };
    const { h, id, started, review } = await reviewedOn([rung('plan-session:model-b', JSON.stringify({ findings: [host] }), [])]);
    review.stop();
    expect(h.seen.find((e) => e.type === 'task.reviewed')).toMatchObject({ blocking: 1, blockers: 1, fixTaskId: '2' });
    expect(findingsOf(h.store, id)).toEqual([{ ...host, fix: '2' }]);
    expect([started.length, started[0]?.includes(host.claim)]).toEqual([1, true]);
  });

  // Task #83 (2026-09-24): the call was shown a diff cut inside a lock file and said clean about a `src/` it never
  // saw. A change one call cannot hold whole goes to a reviewer session, and the task is told why.
  // Proof run 5, 2026-09-26: at `low` a 14-file change went to a reviewer session — minutes of a worker where the owner
  // asked for speed. It is read whole in parallel calls now, and a single file too big for one is still the session's.
  it('at low, reads a change too big for one call whole, in batches — no session', async () => {
    const asked: string[] = [];
    const chunk = 'x'.repeat(30_000);
    const h = bootHarness();
    const { repo, id } = await finished(h, { ...BRANCHED.then, 'a.txt': `${chunk}\n`, 'b.txt': `${chunk}\n` });
    const started: string[] = [];
    const review = reviewing(h, started, { repo, effort: 'low', rungs: [rung('plan-session:model-b', '{"findings":[]}', asked)] });
    await doneOn(h, id, started);
    review.stop();
    expect(started).toEqual([]);
    expect(asked.length).toBeGreaterThanOrEqual(2);
    expect(h.seen.some((e) => e.type === 'task.reviewed' && e.taskId === id)).toBe(true);
  });

  it('hands a change too big for one call to a reviewer session, and never calls it clean', async () => {
    const asked: string[] = [];
    // Big in its tests, small in its code (task row 60): the measure buys the quick read, and the call cannot hold it.
    const big = Array.from({ length: 9000 }, (_, i) => `row,${String(i)}`).join('\n');
    const { h, id, started } = await reviewedWith({ rungs: [rung('plan-session:model-b', '{"findings":[]}', asked)], then: { ...BRANCHED.then, 'data.test.js': `${big}\n` } });
    expect(asked).toEqual([]);
    expect(started).toHaveLength(1);
    expect(h.seen.filter((e) => e.type === 'task.reviewed')).toHaveLength(0);
    const said = h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === id ? [e.detail] : []));
    expect(said.some((d) => d.includes('2 files are more than one call reads whole'))).toBe(true);
  });

  it('past a trivial change the measure decides, not the judge: a small change gets one call though the judge says session (task row 60)', async () => {
    const asked: string[] = [];
    const { judge, asked: judged } = judgeSaying({ depth: 'session' });
    const { h, id, started, review } = await reviewedWith({ rungs: [rung('plan-session:model-b', '{"findings":[]}', asked)], judge });
    review.stop();
    expect({ judged: judged.depth.length, calls: asked.length, sessions: started.length }).toEqual({ judged: 0, calls: 1, sessions: 0 });
    expect(h.seen.some((e) => e.type === 'task.alert' && e.taskId === id && e.detail.startsWith('review: quick · 1 lines changed'))).toBe(true);
  });

  it('uses the full session when the only model on the ladder wrote the change (A11)', async () => {
    const asked: string[] = [];
    const { h, started, review } = await reviewedOn([rung('plan-session:model-a', '{"findings":[]}', asked)]);
    review.stop();
    expect(asked).toEqual([]);
    expect(started).toHaveLength(1);
    expect(started[0]).toContain('git diff');
    expect(h.seen.filter((e) => e.type === 'task.reviewed')).toEqual([]);
  });

  it.each(['off', 'on'] as const)('%s: falls back when the call cannot be made, but refuses a session without a findings verdict', async (word) => {
    const r = reviewerHarness({ word, answer: '{}' });
    const { h } = r;
    const repo = '/repo', git = stubFeedbackGit();
    const id = filedTask(h, withSpec('add a line to the README', { ...SPEC, size: 'small' }), { branch: 'work', base: reviewRef('first-base'), state: 'done', adapter: 'vendor-cli', model: 'model-a' });
    // On the file the change since its review shows: a blocker on one it left alone is a session's from the start (`shownSince`).
    const found = [{ path: 'README.md', line: 3, severity: 'blocker', claim: 'the total loses a saved item' }];
    h.store.updateTask(id, { reviewFindings: JSON.stringify(found), review: { state: 'reviewed', blocking: 1, other: 0, confidence: 0.9, upTo: reviewRef('reviewed-tip') } });
    const review = createReview({ ...r.job.session, repo, folder: r.job.folder, config: r.job.config, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'review-cli:model-b', rungs: () => [{ ...r.rung, ask: () => Promise.resolve(err('the model timed out')) }] });
    try {
      reportDone(h, id);
      expect(await until(() => r.starts.length === (word === 'on' ? 2 : 1) && !review.reviewing(id), WAIT_MS)).toBe(true);
      const alert = h.seen.find((e) => e.type === 'task.alert' && e.kind === 'declared' && e.detail.startsWith('review: one call'));
      expect(alert?.type === 'task.alert' && alert.detail).toContain(`review: one call could not be made — ${word === 'on' ? 'the reviewer left no valid findings answer' : 'the model timed out'} · a reviewer session reads it instead`);
      expect(pricedIds(h).map((id) => id !== '')).toEqual([word === 'on', true]);
      expect(r.starts.map((s) => s.line.includes(REVIEW_REQUEST))).toEqual(word === 'on' ? [true, true] : [true]);
      expect(r.starts.map((s) => s.line.includes('This is a short reviewer job.'))).toEqual(word === 'on' ? [true, false] : [false]);
      expect(h.seen.filter((e) => e.type === 'task.reviewed')).toEqual([]);
      expect(git).toHaveBeenCalledWith(repo, ['rev-parse', reviewRef('reviewed-tip'), 'work']);
      expect(findingsOf(h.store, id)).toEqual(found);
      expect(taskIn(h.store, id)?.review).toEqual({ state: 'failed', blocking: 1, other: 0, confidence: null, upTo: '' });
      expect(h.seen.some((e) => e.type === 'task.alert' && e.taskId === id && e.detail.includes('did not read the change — the reviewer left no valid findings answer'))).toBe(true);
    } finally { closeGitReview(review, git, h); }
  });

  // Task row 107: the dry run has no model by design, and "no model is signed in" read as a login broken.
  it('goes straight to the session where there is no model to call — and says nothing of a call it never made', async () => {
    const { h, started, review } = await reviewedOn([]);
    review.stop();
    const said = h.seen.filter((e) => e.type === 'task.alert' && e.detail.startsWith('review: one call'));
    expect({ said: said.length, sessions: started.filter((brief) => brief.includes(REVIEW_REQUEST)).length }).toEqual({ said: 0, sessions: 1 });
  });
});

const bindSessionInput = (h: ReturnType<typeof bootHarness>, repo: string, id: string, reviewId: string): void => {
  const row = taskIn(h.store, id);
  if (row === undefined) throw new Error('missing reviewed task');
  const d = { store: h.store, bus: h.bus, repo };
  referenceReviewInput(d, id, reviewId, { key: captureReviewInput(d, row), price: { ms: 0, costUsd: 0, tokens: 0 } });
};

// T27 row 3: a diff that undoes a decided default gets a finding naming the decision — on both review paths, before
// any model reads it — and a one-call ask carries the ledger so the model can cite it too.
describe('a decision the diff undoes (T27)', () => {
  const WHY = 'pitch 2 fails 22 of 27 captures on E44, 27 captures (E44, 2026-09-17)';
  const DECIDED = `PITCH = 3 over PITCH = 2 because ${WHY}`;
  const WAIT_MS = 10_000;
  const BRANCH = 'briefy/task-1';
  /** A repo whose branch flips the decided default, the decision kept for that repo, the task filed as finished. */
  const flipped = async (h: ReturnType<typeof bootHarness>, extra: Readonly<Record<string, string>> = {}): Promise<{ readonly repo: string; readonly id: string; readonly memoryId: number }> => {
    const { repo, base } = await branchedRepo({ files: { 'src/config.ts': 'export const PITCH = 3;\n' }, branch: BRANCH, then: { 'src/config.ts': 'export const PITCH = 2;\n', ...extra } });
    const kept = createCurator(h.store, createBus(), repo).propose({ text: DECIDED, kind: 'decision', source: 'test' });
    const id = filedTask(h, withSpec('tighten the sidebar pitch', { ...SPEC, size: 'small' }), { branch: BRANCH, base, state: 'done', adapter: 'vendor-cli', model: 'model-a', summary: 'done: tightened' });
    return { repo, id, memoryId: kept.ok ? kept.value.id : 0 };
  };
  type Verdict = Extract<Stamped, { type: 'task.reviewed' }>;
  /** The finish, then the verdict, waited for. */
  const finish = async (h: ReturnType<typeof bootHarness>, taskId: string, reviewOf: string | null): Promise<Verdict | undefined> => {
    h.bus.emit({ type: 'task.done', taskId, summary: 'done', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: BRANCH, firstDone: false, reviewOf });
    expect(await until(() => h.seen.some((e) => e.type === 'task.reviewed'), WAIT_MS)).toBe(true);
    const said = h.seen.find((e) => e.type === 'task.reviewed');
    return said?.type === 'task.reviewed' ? said : undefined;
  };
  /** A review session of `id` with nothing found, cut at `base` and finished under a loop on `repo`: the row it ran
   *  as, and the verdict it reached. A session verdict publishes only for the branch head it read (`review.ts conclude`). */
  const sessionOf = async (h: ReturnType<typeof bootHarness>, id: string, repo: string, base: string): Promise<{ readonly reviewId: string; readonly verdict: { readonly reviewTaskId: string; readonly findings: Verdict['findings'] } | undefined }> => {
    const review = reviewing(h, [], { judge: judgeSaying({ depth: 'session' }).judge, repo });
    const reviewId = filedTask(h, 'review it', { mode: 'review', reviewOf: id, branch: BRANCH, base, state: 'done', adapter: 'vendor-cli', model: 'model-b', report: JSON.stringify(emptyReport({ summary: 'read it' })) });
    bindSessionInput(h, repo, id, reviewId);
    const said = await finish(h, reviewId, id);
    review.stop();
    return { reviewId, verdict: said && { reviewTaskId: said.reviewTaskId, findings: said.findings } };
  };
  const finding = (memoryId: number, why = WHY) => ({ path: 'src/config.ts', line: 1, severity: 'must-fix', claim: `undoes decision m${String(memoryId)} "PITCH = 3 over PITCH = 2" — this was measured: ${why} · new numbers?` });
  /** A cited decision as its verdict says it: it asks for new numbers, never a diff, so it has no check and is a note. */
  const asNote = (f: ReturnType<typeof finding>): ReturnType<typeof finding> => { const down = setDown(f, NO_CHECK); return { ...down, claim: clip(down.claim) }; };

  const decisionScopeChanges = (way: string): Readonly<Record<string, string>> => way === 'batch' ? { 'a.txt': `${'a'.repeat(30_000)}\n`, 'b.txt': `${'b'.repeat(30_000)}\n` } : {};

  describe.each(['g269', null])('reviewed task goal %s', (goalId) => {
    it.each(['one-call', 'batch', 'session'] as const)('%s: applies the reviewed task’s goal scope to decisions', async (way) => {
      const h = bootHarness();
      const { repo, id, memoryId } = await flipped(h, decisionScopeChanges(way));
      const goals = ['g269', 'g255'].map((label) => {
        const made = h.store.addGoal(`Review scope ${label}`);
        if (!made.ok) throw made.error;
        expect(h.store.updateGoal(made.value, { repo }).ok).toBe(true);
        return made.value;
      });
      h.store.updateTask(id, { repo, goalId: goalId === null ? null : goals[0] ?? null });
      const scoped = ['g269', 'g255'].map((goal, index) => {
        const kept = createCurator(h.store, createBus(), repo).propose({ text: `${DECIDED} (${goal})`, kind: 'decision', source: 'test', tags: [`goal:${goals[index] ?? ''}`] });
        if (!kept.ok) throw new Error(kept.error);
        return { id: kept.value.id, why: `${WHY} (${goal})` };
      });
      const expected = [finding(memoryId), ...(goalId === null ? [] : scoped.slice(0, 1).map((m) => finding(m.id, m.why)))];
      if (way === 'session') {
        const { reviewId, verdict } = await sessionOf(h, id, repo, gitSync(repo, ['rev-parse', BRANCH]));
        expect(verdict).toEqual({ reviewTaskId: reviewId, findings: expected.map(asNote) });
        expect(JSON.parse(taskIn(h.store, reviewId)?.report ?? '{}')).toMatchObject({ findings: expected });
        return;
      }
      const asked: string[] = [];
      const started: string[] = [];
      const review = reviewing(h, started, { repo, effort: way === 'batch' ? 'low' : 'medium', rungs: [{ name: 'plan-session:model-b', ask: (prompt) => { asked.push(prompt); return Promise.resolve(ok('{"findings":[]}')); } }] });
      try {
        const said = await finish(h, id, null);
        expect(started).toEqual([]);
        expect(asked).toHaveLength(way === 'batch' ? 2 : 1);
        for (const prompt of asked) {
          expect(prompt.split('\n')).toContain(`- decided: PITCH = 3 over PITCH = 2 — why: ${WHY}`);
          expect(prompt.includes(`${WHY} (g269)`)).toBe(goalId !== null);
          expect(prompt.includes(`${WHY} (g255)`)).toBe(false);
        }
        expect(said).toMatchObject({ findings: expected.map(asNote) });
      } finally { review.stop(); }
    });
  });

  it('one call: the ask carries the ledger, and the verdict carries the finding beside the model’s', async () => {
    const h = bootHarness();
    const { repo, id, memoryId } = await flipped(h);
    const asked: string[] = [];
    const review = reviewing(h, [], { judge: judgeSaying({ depth: 'one-call' }).judge, repo, rungs: [{ name: 'plan-session:model-b', ask: (prompt) => { asked.push(prompt); return Promise.resolve(ok('{"findings":[{"path":"src/config.ts","line":1,"severity":"nit","claim":"a comment would help"}]}')); } }] });
    const said = await finish(h, id, null);
    review.stop();
    expect(asked[0]).toContain('- decided: PITCH = 3 over PITCH = 2 — why: pitch 2 fails 22 of 27 captures');
    expect(said && { blockers: said.blockers, findings: said.findings }).toEqual({ blockers: 0, findings: [{ path: 'src/config.ts', line: 1, severity: 'nit', claim: 'a comment would help' }, asNote(finding(memoryId))] });
  });

  it('a session: the finding joins the reviewer’s on the review row’s report, and the verdict says it', async () => {
    const h = bootHarness();
    const { repo, id, memoryId } = await flipped(h);
    const { reviewId, verdict } = await sessionOf(h, id, repo, gitSync(repo, ['rev-parse', BRANCH]));
    expect(verdict).toEqual({ reviewTaskId: reviewId, findings: [asNote(finding(memoryId))] });
    const rows = h.store.tasks();
    const stored = rows.ok ? rows.value.find((r) => r.id === reviewId)?.report ?? '' : '';
    expect(JSON.parse(stored)).toMatchObject({ findings: [finding(memoryId)] });
  });

  it('a failed diff read holds a verdict even when the decision ledger is empty', async () => {
    const h = bootHarness(), repo = '/nowhere', head = '1'.repeat(40);
    const id = filedTask(h, 'the task', { repo, branch: BRANCH, base: '0'.repeat(40), state: 'done' });
    const read = vi.spyOn(results, 'git').mockResolvedValue(err('no repo'));
    const finished = Promise.withResolvers<undefined>();
    const review = createReview({ store: h.store, bus: h.bus, repo, ...saidOff(repo), start: () => undefined, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => '', settled: () => { finished.resolve(undefined); } });
    try {
      const reviewId = filedTask(h, 'review it', { mode: 'review', reviewOf: id, base: head, state: 'done', adapter: 'vendor-cli', model: 'model-b', report: JSON.stringify(emptyReport({ summary: 'read it' })) });
      bindSessionInput(h, repo, id, reviewId);
      h.bus.emit({ type: 'task.done', taskId: reviewId, reviewOf: id, summary: 'read it', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: BRANCH, firstDone: false });
      await finished.promise;
      await review.drain();
      expect(h.seen.filter((e) => e.type === 'task.reviewed')).toEqual([]);
      expect(taskIn(h.store, id)?.review?.state).toBe('failed');
      expect(read).toHaveBeenCalledWith(repo, ['diff', '--no-ext-diff', '--no-textconv', `${'0'.repeat(40)}..${head}`, '--']);
    } finally { review.stop(); read.mockRestore(); }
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
      expect(findingsOf(h.store, id)).toEqual([setDown(found, NO_CHECK)]);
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
  type Ended = { readonly started: readonly string[]; readonly unread: number; readonly id: string; readonly reviewId: string; readonly verdict: Extract<Stamped, { type: 'task.reviewed' }> | undefined; readonly said: string; readonly action: string; readonly filed: string; readonly reviews: readonly (RowReview | undefined)[]; readonly onRecord: string | null; readonly report: string; readonly pr: string; readonly head: string };
  /** The summary from storage, a fresh listing and the one event emitted for the verdict's write. */
  const summaries = async (h: ReturnType<typeof bootHarness>, id: string): Promise<readonly (RowReview | undefined)[]> => {
    const listed = await new Map(boardHandlers(h.store, taskIn(h.store, id)?.repo ?? '', undefined)).get('board.list')?.(undefined);
    const listedRow = boardResult.parse(listed?.ok === true ? listed.value : null).find((r) => r.id === id);
    const rows = h.seen.filter((e): e is Extract<Stamped, { type: 'task.row' }> => e.type === 'task.row' && e.taskId === id);
    expect(rows).toHaveLength(1);
    return [taskIn(h.store, id)?.review, listedRow?.review, rows[0]?.row?.review];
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
    const review = reviewing(h, started, { repo, judge: judgeSaying({ depth: 'session' }).judge, rungs: [{ name: 'other-cli:model-b', ask: () => Promise.resolve(ok('{"tests":[]}')) }], ...(unattended === undefined ? {} : { unattended }) });
    const id = filedTask(h, 'preserve the cart total', { repo, branch: BRANCH, base, state: 'done', adapter: 'vendor-cli', model: 'model-a', report: JSON.stringify(emptyReport({ summary: 'the change' })), ...hadOn(had) });
    const row = taskIn(h.store, id);
    if (row === undefined) throw new Error('missing reviewed task');
    const input = captureReviewInput({ store: h.store, bus: h.bus, repo }, row);
    const reviewId = filedTask(h, 'review it', { mode: 'review', reviewOf: id, branch: BRANCH, base: readHead, state: 'done', adapter: 'other-cli', model: 'model-b', report: report ?? '' });
    referenceReviewInput({ store: h.store, bus: h.bus, repo }, id, reviewId, { key: input, price: { ms: 0, costUsd: 0, tokens: 0 } });
    if (head !== READ_HEAD) await commitFiles(repo, { 'src/later.cjs': 'exports.later = true;\n' }, 'later work');
    const off = rowNews(h.store, h.bus, () => true);
    h.bus.emit(ending({ id, reviewId }));
    expect(await until(() => !review.reviewing(id), 10_000)).toBe(true);
    await review.drain();
    off();
    return { started, unread: h.seen.filter((e) => e.type === 'task.unreviewed' && e.why === 'unread').length, id, reviewId, head: readHead, ...endedDetails(h, id), reviews: await summaries(h, id) };
  };
  const REFUSED: RowReview = { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' };
  const done = (ids: { readonly id: string; readonly reviewId: string }): Stamped => ({ type: 'task.done', taskId: ids.reviewId, summary: 'read it', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: BRANCH, firstDone: false, reviewOf: ids.id, seq: 1, at: 1, repo: '' });

  it.each([
    { reason: 'a refused report', report: BLOCKED, why: 'sandbox_apply: Operation not permitted' },
    { reason: 'a missing report', report: null, why: 'the review left no readable report' },
    { reason: 'an unreadable report', report: 'unreadable report', why: 'the review left no readable report' },
  ])('files no verdict for $reason, and says on the reviewed task that nobody read it', async ({ report, why }) => {
    const e = await ended(report, done);
    // The verdict is what every screen and `disposition.ts` read: none is filed, and none is invented.
    expect(e.verdict).toBeUndefined();
    expect(e.filed).toBe('');
    expect(e.said).toContain(`review: task #${e.reviewId} did not read the change`);
    expect(e.said).toContain(why);
    expect(e.said).toContain(`/review ${e.id} again`);
    expect(e.reviews).toEqual([REFUSED, REFUSED, REFUSED]);
  });

  // go-http (2026-12-05): with nobody to ask, a review that read nothing is filed again once — not ended unread at once.
  it('files the review again once when nobody is asked, and on a watched dial does not', async () => {
    const [auto, watched] = [await ended(null, done, undefined, { unattended: true }), await ended(null, done)];
    expect([auto.started.length, auto.unread, watched.started.length, watched.unread]).toEqual([1, 0, 0, 0]);
  });

  it.each(['verifier: read the change failed', 'review ran past its 15-minute limit'])('keeps one action on the reviewed card when its review fails: %s', async (message) => {
    const e = await ended(null, (ids) => ({ type: 'task.failed', taskId: ids.reviewId, message, seq: 1, at: 1, repo: '' }));
    expect(e.verdict).toBeUndefined();
    expect(e.said).toContain(`review: task #${e.reviewId} did not read the change — ${message}`);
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
  const loop = createReview({ ...h, repo: '/repo', config: () => held, judge, start: () => undefined, effort: () => 'medium', saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
  try {
    expect(loop.reviewMode()).toBe('on');
    held = { ...held, review: 'off' };
    expect(loop.reviewMode()).toBe('off');
    await loop.setReviewMode('on');
    expect(loop.reviewMode()).toBe('on');
  } finally { loop.stop(); }
});
