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
import { emptyReport, reportIn, type Report } from '../workers/report.js';
import type { Bill, Rung } from './ladder.js';
import { createReview, fixesOf, type Review } from './review.js';
import { reviewLineOf } from './review-session.js';
import { captureReviewInput, referenceReviewInput } from './clean-review.js';
import { fixLineOf, fixesIn, fixNotice, noFix } from './fix-line.js';
import { omissionsFor, splitSpec, withSpec, type Spec } from './spec.js';
import { frameBriefLine, parseBriefLine } from '../core/intent.js';
import { EVIDENCE_RULE } from '../core/worker-instructions.js';
import { REVIEW, WORKER } from '../core/budgets.js';
import { DOCS_MARKER } from './goal-docs.js';
import { FIX_MARKER } from './integrate.js';
import * as recheck from './recheck.js';
import * as decided from './decided.js';
import { boardHandlers } from './board-list.js';
import { rowNews } from './row-news.js';
import { executedReviewCheck, reviewerHarness, reviewRef } from './review-fixture.js';
import { reportDone } from './fixture.js';
import { taskCost } from './spend.js';
import { assertionsDropped } from './hollow.js';
import type { StartTask } from '../tools/types.js';
import { proofBody } from './pr-body.js';
import { diffRead } from './branch-diff.js';
import { currentReviewPair } from './review-state.js';
import * as branchDiff from './branch-diff.js';
import { reviewInBatches } from './review-batches.js';
import { LAND_MARKER } from './land-fix.js';
import { onHost } from '../workers/jail-fixture.js';
import { REVIEW_MOVES } from './review-rounds.js';
import type { Asker } from './ask.js';
import { createDisposition } from './disposition.js';
import * as checks from './checks.js';
import type { SessionTeller } from './tell-card.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';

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
/** The verdict supplies one check; Briefy executes it without another reviewer session. */
const RUN_REQUEST = 'write ONE focused positive behavioural check';

const workerReview = async (size: 'trivial' | 'small' | 'batched' | 'large', independent = true, early?: { readonly runner: SessionTeller }) => {
  const finding = { path: 'src/a.ts', line: 1, severity: 'nit', claim: 'the change needs a comment' };
  const reviewer = independent ? 'review-cli:model-b' : 'review-cli:model-a';
  const check = executedReviewCheck("assert.equal(require('../src/a.ts').a0, 0);");
  const r = reviewerHarness({ word: 'on', answer: JSON.stringify({ findings: [finding], review_check: check.check }), reviewer, model: independent ? 'model-b' : 'model-a' });
  const repo = await fixtureRepo({ 'src/a.ts': 'export const a = 0;\n' }, 'base');
  const base = headSha(repo);
  // Wide valid source stays below the line-based session threshold but requires two complete byte-sized batches.
  await commitFiles(repo, size === 'batched' ? { 'src/a.ts': `export const a0 = 0; export const padding = '${'a'.repeat(27_000)}';\n`, 'src/b.ts': `export const b0 = 0; export const padding = '${'b'.repeat(27_000)}';\n` } : { 'src/a.ts': Array.from({ length: size === 'large' ? 300 : 1 }, (_, i) => `export const a${String(i)} = ${String(i)};`).join('\n') }, 'change');
  const pending: Parameters<StartTask>[] = [];
  const loop = createReview({ ...r.job.session, start: (...args) => { pending.push(args); }, repo, folder: '/r', config: r.job.config, effort: () => size === 'batched' ? 'low' : 'medium', saved: 'on', save: () => Promise.resolve(), reviewerFor: () => reviewer, rungs: () => [r.rung], ...(early === undefined ? {} : { runner: early.runner }) });
  const id = filedTask(r.h, withSpec('change a', { ...SPEC, size: size === 'batched' ? 'small' : size }), { branch: 'HEAD', base, adapter: 'writer-cli', model: 'model-a', report: JSON.stringify({ kind: 'report', summary: 'changed', findings: [] }), ...(early === undefined ? {} : { state: 'running' as const }) });
  if (early === undefined) reportDone(r.h, id);
  return { r, pending, loop, id, finding, reviewer, check, head: headSha(repo) };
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

/** One verdict session supplies the check that admission runs once. */
const reviewWithCheck = async (w: Awaited<ReturnType<typeof workerReview>>, args: Parameters<StartTask>): Promise<Parameters<StartTask>> => {
  w.r.job.session.start(...args);
  expect(await until(() => !w.loop.reviewing(w.id), 10_000)).toBe(true);
  expect(w.check.ran).toHaveBeenCalledTimes(1);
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

describe('paired immutable review refs', () => {
  it('accepts real Git output and refuses either changed or missing ref', async () => {
    const repo = await fixtureRepo({ 'README.md': 'before\n' }, 'base');
    const before = headSha(repo);
    gitSync(repo, ['branch', 'pair-root', before]);
    gitSync(repo, ['branch', 'pair-fix', before]);
    const pair = { root: { branch: 'pair-root', worktree: null, head: before }, fix: { branch: 'pair-fix', worktree: null, head: before } };
    expect(await currentReviewPair(repo, pair)).toEqual(ok(undefined));
    await commitFiles(repo, { 'README.md': 'after\n' }, 'later work');
    const after = headSha(repo);
    gitSync(repo, ['update-ref', 'refs/heads/pair-fix', after]);
    expect((await currentReviewPair(repo, pair)).ok).toBe(false);
    const reviewed = { ...pair, fix: { ...pair.fix, head: after } };
    expect(await currentReviewPair(repo, reviewed)).toEqual(ok(undefined));
    gitSync(repo, ['update-ref', 'refs/heads/pair-root', after]);
    expect((await currentReviewPair(repo, reviewed)).ok).toBe(false);
    expect((await currentReviewPair(repo, { root: { ...pair.root, head: after }, fix: { ...pair.fix, branch: 'missing-ref' } })).ok).toBe(false);
  });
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
  // — settles none of them: nothing reads it again, and the row and the chat say what still stands. No card: the owner
  // settles it (`/dismiss`, the merge's card), or a review of new work does.
  it.each([false, true])('keeps severities and sends every blocking finding, no nit, into the writer session, which cannot clear them by changing nothing (must-fix: %s)', async (hasMustFix) => {
    const h = recordedHarness();
    const id = filedTask(h, BRIEF, { branch: 'task-branch', base: reviewRef('base-tip'), adapter: 'writer-cli', model: 'x-opus-5', report: reportJson(['src/todo.ts']) });
    const findings = [
      { path: 'src/todo.ts', line: 1, severity: 'nit' as const, claim: 'cosmetic suggestion' },
      { path: 'src/todo.ts', line: 2, severity: 'blocker' as const, claim: 'the empty list renders nothing' },
      ...(hasMustFix ? [{ path: 'src/todo.ts', line: 3, severity: 'must-fix' as const, claim: 'typecheck fails when the new optional path is used' }] : []),
    ];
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
      const stands = `${String(hasMustFix ? 2 : 1)} must-fix standing, no fix task — nothing changed since its review · /review ${id} reads them`;
      await vi.waitFor(() => { expect(taskIn(h.store, id)?.lastAction).toBe(stands); }, { timeout: 10_000 });
      expect(h.seen.filter((e) => e.type === 'task.alert' && e.kind === 'no-take' && e.detail === stands)).toHaveLength(1);
      expect([start.mock.calls.length, taskIn(h.store, id)?.review?.blocking, h.asker.pending().length]).toEqual([1, hasMustFix ? 2 : 1, 0]);
    } finally { loop.stop(); h.store.close(); }
  });

  const threeRounds = async (at: { readonly fakeClock?: boolean; readonly cleanThird?: boolean; readonly stuck?: boolean } = {}) => {
    if (at.fakeClock === true) vi.useFakeTimers();
    const h = recordedHarness();
    const finding = { path: 'src/storage.ts', line: 9, severity: 'must-fix' as const, claim: 'shutdown loses an unsaved update' };
    const id = filedTask(h, BRIEF, { branch: 'work', base: reviewRef('original'), adapter: 'writer-cli', model: 'model-a', report: reportJson(['src/storage.ts']) });
    h.store.addUsage({ taskId: id, workerId: 'writer', path: 'worker', role: 'builder', input: 10, output: 5, cacheRead: 2, cacheWrite: 3, costUsd: 0 });
    let tip = '';
    let findings = [finding];
    vi.mocked(results.git).mockImplementation((_repo, args) => Promise.resolve(args[0] === 'merge-base' && args[2] !== args[3] ? err('new commits since review') : ok(args.includes('--name-only') ? 'README.md\0' : args.includes('--revs-only') ? `${tip}\n${tip}\n` : tip)));
    // The session takes the findings up: its legs write the row, so a restart owes it nothing (`kept-session.ts feedbackOwed`).
    const taken = (taskId: string) => {
      h.bus.emit({ type: 'task.started', taskId, workerId: 'writer', adapter: 'writer-cli', cwd: '/repo', rulesHash: '', cardHash: '', reason: '', light: false });
      h.store.updateTask(taskId, { lastAction: 'correcting the findings' });
      return Promise.resolve(ok(emptyReport()));
    };
    const runner = { whenIdle: vi.fn().mockResolvedValue(undefined), tell: vi.fn().mockReturnValue(ok('queued')), resume: vi.fn(taken), reopens: vi.fn(() => null) };
    const start = vi.fn<StartTask>().mockImplementation((reviewId, _line, mode) => {
      if (mode !== 'review') return;
      h.store.addUsage({ taskId: reviewId, workerId: 'reviewer', path: 'worker', role: 'review', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
      h.store.updateTask(reviewId, { base: tip, adapter: 'review-cli', model: 'model-b', report: JSON.stringify(emptyReport({ findings: [...findings] })) });
      reportDone(h, reviewId);
    });
    const plan = vi.fn().mockReturnValue(ok({ goalId: 'g2', ack: 'planned' }));
    const options = { ...h, repo: '/repo', ...saidOff('/repo'), runner, start, plan, effort: () => 'high' as const, saved: 'on' as const, save: () => Promise.resolve(), reviewerFor: () => 'review-cli:model-b' };
    const loop = createReview(options);
    const step = async (round: number) => {
      tip = reviewRef(`tip-${String(round)}`);
      reportDone(h, id);
      await vi.waitFor(() => { expect(h.seen.filter((e) => e.type === 'task.reviewed' && e.amended !== true)).toHaveLength(round); });
    };
    // Each round finds a fault the one before did not: a repair that moved nothing is asked about a round sooner (`review-progress.ts noProgress`).
    const earlier = at.stuck === true ? [] : ['a failed write is reported as saved', 'the retry count is never reset'];
    const rounds = at.stuck === true ? [1, 2] : [1, 2, 3];
    for (const round of rounds) {
      findings = [{ ...finding, claim: earlier[round - 1] ?? finding.claim }];
      if (round === 3 && at.cleanThird === true) findings = [];
      await step(round);
    }
    await vi.waitFor(() => { expect(runner.resume).toHaveBeenCalledTimes(rounds.length - 1); });
    const card = () => {
      const cards = h.asker.pending();
      expect(cards).toHaveLength(1);
      const pending = cards[0];
      if (pending === undefined) throw new Error('missing review decision');
      return pending;
    };
    const close = (...loops: readonly Review[]) => { loop.stop(); for (const other of loops) other.stop(); h.store.close(); };
    const assertUnaccepted = () => {
      expect(taskIn(h.store, id)?.review?.blocking).toBe(1);
      expect(start.mock.calls.filter((c) => c[2] === 'implement')).toHaveLength(0);
    };
    const waitForCard = async () => { await vi.waitFor(() => { expect(h.asker.pending()).toHaveLength(1); }); };
    const requestMore = async (by: 'owner' | 'legacy-timeout') => {
      if (by === 'owner') h.asker.answer(card().questionId, REVIEW_MOVES[0], 'owner');
      else {
        // A previous version already spent its timeout grant; the new version may finish, never repeat it.
        const decision = h.seen.findLast((e) => e.type === 'task.review-decision');
        if (decision?.type !== 'task.review-decision') throw new Error('missing saved decision');
        h.bus.emit({ ...decision, timedOut: true, allow: 4, result: id });
        await runner.resume(id);
      }
    };
    const more = async (by: 'owner' | 'legacy-timeout') => {
      await requestMore(by);
      await vi.waitFor(() => { expect(runner.resume).toHaveBeenCalledTimes(rounds.length); });
    };
    const accept = async () => {
      h.asker.answer(card().questionId, REVIEW_MOVES[1], 'owner');
      await vi.waitFor(() => { expect(taskIn(h.store, id)?.review?.blocking).toBe(0); });
    };
    const restart = () => { loop.stop(); return createReview(options); };
    return { h, id, finding, runner, start, plan, options, loop, step, card, close, assertUnaccepted, waitForCard, requestMore, more, accept, restart, clear: () => { findings = []; } };
  };

  it('reviews the second-round delta with prior findings, then raises one card after the third review', async () => {
    const r = await threeRounds();
    try {
      expect(r.start.mock.calls.map((c) => c[1])).toEqual([
        expect.stringContaining(`git diff ${reviewRef('original')}..HEAD`),
        expect.stringContaining(`git log --first-parent --remerge-diff --sparse --format= -p ${reviewRef('tip-1')}..HEAD`),
        expect.stringContaining(`git log --first-parent --remerge-diff --sparse --format= -p ${reviewRef('tip-2')}..HEAD`),
      ]);
      const second = r.start.mock.calls[1]?.[1] ?? '';
      expect(second).toContain('a failed write is reported as saved');
      expect(second).toContain('verify each earlier finding');
      expect(second).toContain('never waives data loss, security holes or broken Done-when requirements');
      expect(second).not.toContain('notes with nit severity');
      const card = r.h.asker.pending()[0];
      expect(card?.taskId).toBe(r.id);
      expect(card?.options).toEqual(REVIEW_MOVES);
      expect(card?.text).toContain('1: 1 · 2: 1 · 3: 1');
      expect(card?.text).toContain('src/storage.ts');
      expect(card?.text).toContain('Tokens so far: 26');
      reportDone(r.h, r.start.mock.calls[2]?.[0] ?? '');
      expect((await r.loop.review(r.id)).ok).toBe(false);
      expect(r.start).toHaveBeenCalledTimes(3);
      expect(r.h.asker.pending()).toHaveLength(1);
    } finally { r.close(); }
  });

  it('spends no further round after silence, across repeated timeouts and a restart', async () => {
    const r = await threeRounds({ fakeClock: true });
    let restarted = r.loop;
    try {
      const question = r.card().questionId;
      expect(r.card().text).toContain('No further round runs until you choose one');
      await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs * 2);
      restarted = r.restart();
      await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs * 2);
      expect(r.card().questionId).toBe(question);
      expect(r.start).toHaveBeenCalledTimes(3);
      expect(r.runner.resume).toHaveBeenCalledTimes(2);
      r.assertUnaccepted();
      await r.more('owner');
      expect(r.runner.resume).toHaveBeenCalledTimes(3);
    } finally { r.close(restarted); }
  });

  it.each(['owner', 'legacy-timeout'] as const)('%s permits one more round and recovery cannot spend it twice', async (by) => {
    vi.useFakeTimers();
    const r = await threeRounds();
    let resumed = r.loop;
    try {
      await r.more(by);
      if (by === 'legacy-timeout') expect(r.h.asker.pending()).toHaveLength(1);
      r.loop.stop();
      resumed = createReview(r.options);
      await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs * 2);
      expect(r.runner.resume).toHaveBeenCalledTimes(3);
      await r.step(4);
      expect(r.start).toHaveBeenCalledTimes(4);
      expect(r.runner.resume).toHaveBeenCalledTimes(3);
      expect(r.h.asker.pending()).toHaveLength(1);
      r.h.asker.answer(r.card().questionId, REVIEW_MOVES[0], 'owner');
      await vi.waitFor(() => { expect(r.runner.resume).toHaveBeenCalledTimes(4); });
      await r.step(5);
      expect(r.start).toHaveBeenCalledTimes(5);
      expect(r.runner.resume).toHaveBeenCalledTimes(4);
    } finally { r.close(resumed); }
  });

  // The early card comes after two rounds. A granted round that left the commit as it was has nothing new to show a
  // reader: none is asked, the must-fix stands and the card is back, live and after a restart.
  it.each(['answered', 'restarted'] as const)('one more round that commits nothing is read by nobody and ends with the card again (%s)', async (how) => {
    const r = await threeRounds({ stuck: true });
    let loop = r.loop;
    try {
      expect(r.card().text).toContain('Must-fixes per round: 1: 1 · 2: 1\n');
      if (how === 'restarted') loop = r.restart();
      await r.waitForCard();
      await r.more('owner');
      expect(r.h.asker.pending()).toHaveLength(0);
      reportDone(r.h, r.id);
      await r.waitForCard();
      expect(r.card().text).toContain('its repair changed nothing');
      loop.stop();
      loop = r.restart();
      await r.waitForCard();
      expect(r.card().text).toContain('its repair changed nothing');
      expect([r.start.mock.calls.length, r.runner.resume.mock.calls.length]).toEqual([2, 2]);
      r.assertUnaccepted();
      await r.accept();
    } finally { r.close(loop); }
  });

  it.each(['third', 'owner', 'legacy-timeout'] as const)('a clean %s round permits new work and stays converged across restart', async (by) => {
    const r = await threeRounds({ fakeClock: true, cleanThird: by === 'third' });
    let restarted = r.loop;
    try {
      if (by !== 'third') {
        await r.more(by);
        r.clear();
        await r.step(4);
      }
      const rounds = by === 'third' ? 3 : 4;
      const resumes = by === 'third' ? 2 : 3;
      expect(taskIn(r.h.store, r.id)?.review?.blocking).toBe(0);
      expect(r.h.asker.pending()).toHaveLength(0);
      await r.step(rounds + 1);
      restarted = r.restart();
      await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs * 2);
      expect(r.h.asker.pending()).toHaveLength(0);
      expect([r.start.mock.calls.length, r.runner.resume.mock.calls.length]).toEqual([rounds + 1, resumes]);
      for (const round of [rounds + 2, rounds + 3, rounds + 4]) {
        expect((await restarted.review(r.id)).ok).toBe(true);
        await vi.waitFor(() => { expect(r.h.seen.filter((e) => e.type === 'task.reviewed')).toHaveLength(round); });
      }
    } finally { r.close(restarted); }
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

  it('recovery restores a newly owed card without spending or enrolling historical or retired tasks', async () => {
    vi.useFakeTimers();
    const h = recordedHarness();
    const finding = { path: 'save.ts', line: 1, severity: 'must-fix', claim: 'drops updates' };
    const eligible: string[] = [];
    for (const state of ['done', 'merged', 'failed', 'dropped']) {
      for (const fresh of [false, true]) {
        const id = filedTask(h, `${fresh ? 'new' : 'historical'} ${state} work`, { state, branch: `work-${state}`, base: reviewRef('base'), reviewFindings: JSON.stringify([finding]), review: { state: 'reviewed', blocking: 1, other: 0, confidence: 1, upTo: tip } });
        for (let round = 1; round <= 3; round++) h.bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: '', adapter: 'reviewer', blockers: 1, blocking: 1, fixTaskId: '', findings: [finding], ...(fresh && round === 3 ? { decisionRequired: true as const } : {}) });
        if (state === 'done' && fresh) eligible.push(id);
      }
    }
    const runner = { whenIdle: vi.fn().mockResolvedValue(undefined), tell: vi.fn().mockReturnValue(ok('queued')), resume: vi.fn<SessionTeller['resume']>().mockResolvedValue(ok(emptyReport())), reopens: vi.fn(() => null) };
    const start = vi.fn<StartTask>();
    const loop = createReview({ ...h, repo: '/repo', ...saidOff('/repo'), runner, start, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer' });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(h.asker.pending().map((card) => card.taskId)).toEqual(eligible);
      await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs * 2);
      expect(runner.resume).not.toHaveBeenCalled();
      for (const card of h.asker.pending()) h.asker.answer(card.questionId, REVIEW_MOVES[0], 'owner');
      await vi.waitFor(() => { expect(runner.resume.mock.calls.map((call) => call[0])).toEqual(eligible); });
      expect(start).not.toHaveBeenCalled();
    } finally { loop.stop(); h.store.close(); }
  });

  it('files accepted findings once only after the person answers, including across restart', async () => {
    const r = await threeRounds();
    let restarted = r.loop;
    try {
      const card = r.card();
      r.h.asker.answer(card.questionId, REVIEW_MOVES[1]);
      await r.waitForCard();
      r.assertUnaccepted();
      const update = r.h.store.updateTask.bind(r.h.store);
      let rejected = false;
      vi.spyOn(r.h.store, 'updateTask').mockImplementation((id, patch) => {
        if (!rejected && id === r.id && patch.reviewFindings?.includes('Accepted by the owner') === true) {
          rejected = true;
          return err(new Error('interrupted while saving acceptance'));
        }
        return update(id, patch);
      });
      r.h.asker.answer(card.questionId, REVIEW_MOVES[1], 'owner');
      await r.waitForCard();
      expect(taskIn(r.h.store, r.id)?.review?.blocking).toBe(1);
      const followups = r.start.mock.calls.filter((c) => c[2] === 'implement');
      expect(followups).toHaveLength(1);
      expect(followups[0]?.[1]).toContain(r.finding.claim);
      expect(followups[0]?.[3]?.from).toBe('work');
      r.loop.stop();
      restarted = createReview(r.options);
      await settled();
      await r.accept();
      expect(findingsOf(r.h.store, r.id)[0]?.superseded).toContain('Accepted by the owner; follow-up tasks #');
      expect(r.start.mock.calls.filter((c) => c[2] === 'implement')).toHaveLength(1);
      expect(r.h.asker.pending()).toHaveLength(0);
      const accepted = r.h.seen.filter((e) => e.type === 'task.review-accepted');
      expect(accepted).toMatchObject([{ taskId: r.id, upTo: reviewRef('tip-3'), findings: [r.finding] }]);
      expect(r.h.seen.filter((e) => e.type === 'task.reviewed')).toHaveLength(3);
      expect((await restarted.review(r.id)).ok).toBe(true);
      await vi.waitFor(() => { expect(r.h.seen.filter((e) => e.type === 'task.reviewed' && e.amended !== true)).toHaveLength(4); });
    } finally { r.close(restarted); }
  });

  it('owner acceptance releases disposition live and from its persisted acceptance without inventing a review', async () => {
    const r = await threeRounds();
    const merge = vi.fn().mockResolvedValue(ok('merged'));
    vi.spyOn(checks, 'vouchingFor').mockResolvedValue(1);
    r.h.store.updateTask(r.id, { adapter: 'codex', model: 'writer-model' });
    r.h.bus.emit({ type: 'task.verified', taskId: r.id, passed: true, checks: [{ name: 'test', ok: true, evidence: 'passed', rule: '' }] });
    const options = { store: r.h.store, bus: r.h.bus, cwd: '/repo', repo: r.h.repo, profile: () => 'full-auto' as const, merge };
    let disposition = createDisposition(options);
    try {
      await settled();
      expect(merge).not.toHaveBeenCalled();
      r.h.asker.answer(r.card().questionId, REVIEW_MOVES[1], 'owner');
      await vi.waitFor(() => { expect(merge).toHaveBeenCalledTimes(1); });
      expect(merge.mock.calls[0]?.[0]).toBe(r.id);
      disposition.stop();
      disposition = createDisposition(options);
      await vi.waitFor(() => { expect(merge).toHaveBeenCalledTimes(2); });
      expect(merge.mock.calls[1]?.[0]).toBe(r.id);
    } finally { disposition.stop(); r.close(); }
  });

  it('an owner extra round with failed delivery restores owner choices across restart', async () => {
    const r = await threeRounds({ fakeClock: true });
    let restarted = r.loop;
    try {
      r.runner.tell.mockReturnValueOnce(err('saved session is unavailable'));
      await r.requestMore('owner');
      await r.waitForCard();
      await vi.waitFor(() => { expect(taskIn(r.h.store, r.id)?.lastAction).toContain('saved session is unavailable'); });
      restarted = r.restart();
      await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs * 2);
      expect(r.runner.resume).toHaveBeenCalledTimes(2);
      await r.accept();
      expect(r.start.mock.calls.filter((c) => c[2] === 'implement')).toHaveLength(1);
      expect(r.h.seen.filter((e) => e.type === 'task.review-accepted')).toHaveLength(1);
    } finally { r.close(restarted); }
  });

  it.each([
    { when: 'live', failure: 'unread' }, { when: 'restart', failure: 'unread' },
    { when: 'live', failure: 'failed' }, { when: 'restart', failure: 'failed' },
    { when: 'live', failure: 'fix' }, { when: 'restart', failure: 'fix' },
  ] as const)('an extra round with $failure verdict restores the card on $when', async ({ when, failure }) => {
    const r = await threeRounds({ fakeClock: true });
    let restarted = r.loop;
    try {
      await r.more('owner');
      if (when === 'restart') r.loop.stop();
      if (failure === 'unread') r.h.bus.emit({ type: 'task.alert', taskId: r.id, kind: 'declared', detail: 'review: task #failed did not read the change — no findings verdict' });
      else {
        const taskId = failure === 'fix' ? filedTask(r.h, 'extra-round fix', { state: 'failed', reviewOf: r.id }) : r.id;
        r.h.bus.emit({ type: 'task.failed', taskId, message: 'extra round failed before a verdict' });
      }
      if (when === 'restart') restarted = createReview(r.options);
      await r.waitForCard();
      r.h.asker.answer(r.card().questionId, REVIEW_MOVES[2], 'owner');
      await vi.waitFor(() => { expect(r.plan).toHaveBeenCalledTimes(1); });
      await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs * 2);
      expect(r.runner.resume).toHaveBeenCalledTimes(3);
      expect(r.h.asker.pending()).toHaveLength(0);
    } finally { r.close(restarted); }
  });

  it.each([0, 1, 2] as const)('a direct review past the rounds a task gets unasked uses the fix findings, tip and branch for owner move %s', async (move) => {
    const h = recordedHarness();
    const stale = { path: 'old.ts', line: 1, severity: 'must-fix' as const, claim: 'stale root finding' };
    const finding = { ...stale, path: 'flush.ts', claim: 'directly reviewed fix still loses updates' };
    const root = filedTask(h, BRIEF, { branch: 'root', base: reviewRef('original'), state: 'done' });
    h.store.updateTask(root, { reviewFindings: '[]', review: { state: 'reviewed', blocking: 0, other: 0, confidence: null, upTo: reviewRef('root-tip') } });
    h.bus.emit({ type: 'task.reviewed', taskId: root, reviewTaskId: 'review-1', adapter: 'review-cli', blockers: 1, blocking: 1, fixTaskId: '', findings: [stale] });
    const fix = filedTask(h, fixLineOf({ id: root, brief: BRIEF }, [stale]), { branch: 'newest-fix', base: reviewRef('root-tip'), state: 'done', reviewOf: root });
    const start = vi.fn<StartTask>().mockImplementation((id, _brief, mode) => {
      if (mode !== 'review') return;
      h.store.updateTask(id, { base: reviewRef('reviewed-tip'), adapter: 'review-cli', report: JSON.stringify(emptyReport({ findings: [finding] })) });
      reportDone(h, id);
    });
    const runner = { whenIdle: vi.fn().mockResolvedValue(undefined), tell: vi.fn().mockReturnValue(ok('queued')), resume: vi.fn().mockResolvedValue(ok(emptyReport())), reopens: vi.fn(() => null) };
    const plan = vi.fn().mockReturnValue(ok({ goalId: 'g2', ack: 'planned' }));
    const loop = createReview({ ...h, repo: '/repo', ...saidOff('/repo'), runner, plan, start, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'review-cli:model-b' });
    try {
      expect((await loop.review(root)).ok).toBe(true);
      await vi.waitFor(() => { expect(h.asker.pending()).toHaveLength(1); });
      const card = h.asker.pending()[0];
      if (card === undefined) throw new Error('missing decision for directly reviewed fix');
      expect(card.taskId).toBe(root);
      expect(card.text).toContain(finding.claim);
      expect(card.text).toContain(reviewRef('reviewed-tip'));
      expect(card.text).not.toContain(stale.claim);
      h.asker.answer(card.questionId, REVIEW_MOVES[move], 'owner');
      if (move === 0) {
        const fixes = () => start.mock.calls.filter((c) => c[2] === 'implement');
        await vi.waitFor(() => { expect(fixes()).toHaveLength(1); });
        expect(fixes().map((c) => [c[3]?.from, c[1].includes(finding.claim)])).toEqual([['newest-fix', true]]);
        expect(runner.tell).not.toHaveBeenCalled();
      } else if (move === 1) {
        await vi.waitFor(() => { expect(taskIn(h.store, fix)?.review?.blocking).toBe(0); });
        const followups = start.mock.calls.filter((c) => c[2] === 'implement');
        expect(followups.map((c) => c[3]?.from)).toEqual(['newest-fix']);
        expect(followups[0]?.[1]).toContain(finding.claim);
        expect(h.seen.filter((e) => e.type === 'task.review-accepted')).toMatchObject([{ taskId: fix, upTo: reviewRef('reviewed-tip'), findings: [finding] }]);
      } else {
        await vi.waitFor(() => { expect(plan).toHaveBeenCalledTimes(1); });
        expect(plan.mock.calls[0]?.[0]).toContain('newest-fix');
        expect(plan.mock.calls[0]?.[0]).toContain(finding.claim);
      }
    } finally { loop.stop(); h.store.close(); }
  });

  it.each([1, 2] as const)('owner move %s waits for an old timeout feedback verdict before filing or splitting', async (move) => {
    vi.useFakeTimers();
    const r = await threeRounds();
    try {
      await r.more('legacy-timeout');
      r.h.asker.answer(r.card().questionId, REVIEW_MOVES[move], 'owner');
      await r.waitForCard();
      expect(taskIn(r.h.store, r.id)?.lastAction).toContain('feedback round is still running');
      r.assertUnaccepted();
      expect(r.plan).not.toHaveBeenCalled();
      await r.step(4);
      expect(r.runner.resume).toHaveBeenCalledTimes(3);
      r.h.asker.answer(r.card().questionId, REVIEW_MOVES[move], 'owner');
      await vi.waitFor(() => {
        expect(r.plan).toHaveBeenCalledTimes(move === 2 ? 1 : 0);
        expect(r.start.mock.calls.filter((c) => c[2] === 'implement')).toHaveLength(move === 1 ? 1 : 0);
      });
      expect(r.h.asker.pending()).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs * 2);
      expect(r.start.mock.calls.filter((c) => c[2] === 'review')).toHaveLength(4);
    } finally { r.close(); }
  });

  it('sends a split to the existing planner once and keeps findings standing', async () => {
    const r = await threeRounds();
    let restarted = r.loop;
    try {
      r.h.asker.answer(r.h.asker.pending()[0]?.questionId ?? '', REVIEW_MOVES[2], 'owner');
      await vi.waitFor(() => { expect(r.plan).toHaveBeenCalledTimes(1); });
      expect(r.plan.mock.calls[0]?.[0]).toContain(r.finding.claim);
      expect(r.plan.mock.calls[0]?.[0]).toContain('on branch work');
      expect(taskIn(r.h.store, r.id)?.review?.blocking).toBe(1);
      restarted = r.restart();
      await settled();
      expect(r.plan).toHaveBeenCalledTimes(1);
      expect(r.runner.resume).toHaveBeenCalledTimes(2);
      await r.step(4);
      await r.step(5);
      await r.step(6);
      expect(r.start.mock.calls.filter((c) => c[2] === 'review')).toHaveLength(6);
      expect(r.h.asker.pending().map((c) => c.options)).toEqual([REVIEW_MOVES]);
    } finally { r.close(restarted); }
  });

  // A blocker is as blocking as a must-fix (decision 22): one more round sends it into the writer's session.
  it('one more round sends a blocker finding into the writer session', async () => {
    const r = await threeRounds();
    try {
      r.h.store.updateTask(r.id, { reviewFindings: JSON.stringify([{ ...r.finding, severity: 'blocker' }]) });
      r.h.asker.answer(r.card().questionId, REVIEW_MOVES[0], 'owner');
      await vi.waitFor(() => { expect(r.runner.resume).toHaveBeenCalledTimes(3); });
      expect(r.runner.tell.mock.calls.at(-1)?.[1]).toContain(r.finding.claim);
      expect(r.start.mock.calls.filter((c) => c[2] === 'implement')).toHaveLength(0);
    } finally { r.close(); }
  });

  it.each(['room', 'ledger', 'note'] as const)('one more round reviews %s findings without filing an ineligible fix', async (kind) => {
    const r = await threeRounds();
    try {
      if (kind === 'room') r.h.store.updateTask(r.id, { room: 'saved room' });
      if (kind === 'ledger') r.h.store.updateTask(r.id, { reviewFindings: JSON.stringify([{ ...r.finding, claim: 'undoes decision #12 \"save before exit\" — this was measured; new numbers?' }]) });
      if (kind === 'note') r.h.store.updateTask(r.id, { reviewFindings: JSON.stringify([{ ...r.finding, severity: 'nit' }]) });
      r.h.asker.answer(r.card().questionId, REVIEW_MOVES[0], 'owner');
      await vi.waitFor(() => { expect(r.h.seen.filter((e) => e.type === 'task.reviewed')).toHaveLength(4); });
      expect(r.start.mock.calls.filter((c) => c[2] === 'implement')).toHaveLength(0);
      expect(r.runner.resume).toHaveBeenCalledTimes(2);
      r.card();
    } finally { r.close(); }
  });

  it('an owner round that cannot start keeps its card and permits an explicit retry after restart', async () => {
    vi.useFakeTimers();
    const r = await threeRounds();
    let restarted = r.loop;
    try {
      r.h.store.updateTask(r.id, { state: 'running' });
      await r.requestMore('owner');
      await r.waitForCard();
      expect(r.runner.resume).toHaveBeenCalledTimes(2);
      expect(taskIn(r.h.store, r.id)?.lastAction).toContain('work is still running');
      r.loop.stop();
      restarted = createReview(r.options);
      await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs * 2);
      expect(r.runner.resume).toHaveBeenCalledTimes(2);
      fakeDone(r.h.store, r.id);
      r.h.asker.answer(r.card().questionId, REVIEW_MOVES[0], 'owner');
      await vi.waitFor(() => { expect(r.runner.resume).toHaveBeenCalledTimes(3); });
      await r.step(4);
      expect(r.start.mock.calls.filter((c) => c[2] === 'review')).toHaveLength(4);
    } finally { r.close(restarted); }
  });

  it('keeps the decision and findings open when the branch advances before acceptance', async () => {
    const r = await threeRounds();
    try {
      vi.mocked(results.git).mockResolvedValue(ok(reviewRef('advanced-tip')));
      r.h.asker.answer(r.card().questionId, REVIEW_MOVES[1], 'owner');
      await r.waitForCard();
      r.assertUnaccepted();
      expect(taskIn(r.h.store, r.id)?.lastAction).toContain('branch changed');
    } finally { r.close(); }
  });

  /** One more round, on the card now up. */
  const anotherRound = (h: ReturnType<typeof recordedHarness>): boolean => h.asker.answer(h.asker.pending()[0]?.questionId ?? '', REVIEW_MOVES[0], 'owner');

  it('uses the same decision point for filed fixes and spends an owner allowance once', async () => {
    const h = recordedHarness();
    const finding = { path: 'save.ts', line: 1, severity: 'must-fix' as const, claim: 'the shutdown path loses updates' };
    const { id, start } = reviewedWriter(h, tip, [finding]);
    const rechecked = vi.spyOn(recheck, 'recheckFix').mockResolvedValue({ found: [finding], by: 'reviewer', why: '', head: tip })
      .mockResolvedValueOnce({ found: [{ ...finding, claim: 'a failed write is reported as saved' }], by: 'reviewer', why: '', head: tip });
    const loop = createReview({ ...h, repo: '/repo', ...saidOff('/repo'), start, effort: () => 'high', saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
    const finishFix = async () => {
      const row = fixesOf(h.store, id).at(-1);
      if (row === undefined) throw new Error('missing feedback task');
      h.store.updateTask(row.id, { branch: `fix-${row.id}` });
      reportDone(h, row.id);
      await vi.waitFor(() => { expect(loop.reviewing(id)).toBe(false); });
    };
    try {
      reportDone(h, id);
      await vi.waitFor(() => { expect(fixesOf(h.store, id)).toHaveLength(1); });
      await finishFix();
      await finishFix();
      expect(rechecked).toHaveBeenCalledTimes(2);
      expect(rechecked.mock.calls[1]?.[1].last).toBe(true);
      expect(fixesOf(h.store, id)).toHaveLength(2);
      const decision = h.asker.pending()[0];
      expect(decision?.options).toEqual(REVIEW_MOVES);
      const filing = vi.spyOn(h.store, 'addTask').mockReturnValueOnce(err(new Error('cannot file another fix')));
      h.asker.answer(decision?.questionId ?? '', REVIEW_MOVES[0], 'owner');
      await vi.waitFor(() => { expect(taskIn(h.store, id)?.lastAction).toContain('cannot file another fix'); });
      expect(fixesOf(h.store, id)).toHaveLength(2);
      expect(h.asker.pending()).toHaveLength(1);
      filing.mockRestore();
      h.asker.answer(decision?.questionId ?? '', REVIEW_MOVES[0], 'owner');
      await vi.waitFor(() => { expect(fixesOf(h.store, id)).toHaveLength(3); });
      expect(h.asker.answer(decision?.questionId ?? '', REVIEW_MOVES[0], 'owner')).toBe(true);
      expect(fixesOf(h.store, id)).toHaveLength(3);
      // The root finishing as it was while that fix runs buys no review of it: the fix's own end decides.
      const bought = start.mock.calls.length;
      reportDone(h, id);
      await settled();
      await vi.waitFor(() => { expect(loop.reviewing(id)).toBe(false); });
      expect([start.mock.calls.length, h.asker.pending().length]).toEqual([bought, 0]);
      await finishFix();
      expect(rechecked).toHaveBeenCalledTimes(3);
      expect(fixesOf(h.store, id)).toHaveLength(3);
      expect(h.asker.pending()).toHaveLength(1);
      // A granted fix that changed nothing: no verdict, the card again, and no must-fix reads as one that fix took.
      anotherRound(h);
      await vi.waitFor(() => { expect(findingsOf(h.store, id).map((f) => f.fix)).toEqual(fixesOf(h.store, id).slice(3).map((f) => f.id)); });
      expect(fixesOf(h.store, id)).toHaveLength(4);
      rechecked.mockResolvedValueOnce({ found: [finding], by: '', why: recheck.FIX_UNCHANGED, head: '' });
      const verdicts = h.seen.filter((e) => e.type === 'task.reviewed').length;
      await finishFix();
      expect(h.seen.filter((e) => e.type === 'task.reviewed')).toHaveLength(verdicts);
      expect(h.asker.pending().map((c) => c.text)).toEqual([expect.stringContaining('its repair changed nothing')]);
      expect(findingsOf(h.store, id)).toEqual([finding]);
    } finally { loop.stop(); h.store.close(); }
  });
});

// Decision 22 (2026-11-16): a review's correction goes back into the writer's own session, warm and with its context,
// where that session can be reopened; a new fix task only where it cannot. Same task, same rounds, same request.
describe('a correction on the default loop goes back into the writer’s session', () => {
  const tip = reviewedTipHooks();
  const findings = [
    { path: 'save.ts', line: 1, severity: 'must-fix' as const, claim: 'the shutdown path loses updates' },
    { path: 'save.ts', line: 2, severity: 'blocker' as const, claim: 'a crash mid-write corrupts the file' },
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
    const { id, start } = reviewedWriter(h, tip, findings, withSpec('persist pending updates', { ...SPEC, size: 'trivial' }));
    const loop = createReview({ ...h, repo: '/repo', config: () => ({ ...DEFAULT_CONFIG, ownCalls: { '/repo': word } }), judge, runner, start, effort: () => 'medium', saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'reviewer:model-b' });
    const waived = (): number => h.seen.filter((e) => e.type === 'task.unreviewed').length;
    try {
      reportDone(h, id);
      await vi.waitFor(() => { expect([waived(), loop.reviewing(id)]).toEqual([1, false]); }, { timeout: 10_000 });
      expect((await loop.review(id)).ok).toBe(true);
      await vi.waitFor(() => { expect([runner.resume.mock.calls.length, loop.reviewing(id)]).toEqual([1, false]); }, { timeout: 10_000 });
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
    const { r, pending, loop, id, finding, head, check } = w;
    try {
      expect(await until(() => size === 'trivial' ? !loop.reviewing(id) : pending.length === sessions, 10_000)).toBe(true);
      expect(r.h.seen.filter((e) => e.type === 'review.priced').map((e) => e.reviewTaskId)).toEqual(pending.map(([taskId]) => taskId));
      expect(r.h.seen.filter((e) => e.type === 'task.reviewed')).toEqual([]);
      const independentChecks = finishReviewJobs(w, { size });
      expect(await until(() => !loop.reviewing(id), 10_000)).toBe(true);
      expect(check.ran).toHaveBeenCalledTimes(independentChecks);
      expect(r.asked).toEqual([]);
      expect(r.starts).toHaveLength(sessions);
      expect(taskCost(r.h.store, id)).toMatchObject({ costUsd: 0, reviews: pending.map(([taskId]) => ({ taskId, costUsd: 0.2 })) });
      if (size !== 'trivial') {
        const from = size === 'large' ? 'HEAD' : head;
        expect(r.starts[0]).toMatchObject({ mode: 'review', against: 'writer-cli:model-a', from });
        expect(r.starts[0]?.line.includes('This is a short reviewer job.')).toBe(size !== 'large');
        expect(r.h.seen.find((e) => e.type === 'task.created' && e.taskId === r.starts[0]?.id)).toMatchObject({ start: { from, against: 'writer-cli:model-a' } });
        // Both depths supply check source alongside their findings; only Briefy executes it.
        for (const s of r.starts.slice(0, sessions)) {
          expect(s.line).toContain(RUN_REQUEST);
          expect(s.line.includes('do not edit files, run checks')).toBe(size !== 'large');
        }
      }
      if (size === 'small' || size === 'batched') {
        const verdicts = r.h.seen.filter((e) => e.type === 'task.reviewed');
        expect(verdicts.map((e) => e.findings)).toEqual([Array.from({ length: sessions }, () => finding)]);
        // The one check of this clean verdict is the executed one, and the verdict carries its receipt.
        expect(verdicts.map((e) => e.checkReceipt)).toEqual([expect.any(String)]);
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
      await reviewWithCheck(w, args);
      expect(pending).toHaveLength(1);
      expect(findingsOf(r.h.store, id)).toEqual([finding]);
    } finally { loop.stop(); }
  });

  // 2026-11-16 decision (the plan: "a fresh session can use the same subscription"): with no other model the clean
  // verdict's own session supplies its check too, so the review lands instead of standing failed.
  // 2026-12-03 (the owner's go on the final race: one model, a full session for each of 8 changes, 7 of them small):
  // only a big change takes the full session; a small one is a short job in a fresh session, at `low` one a batch.
  it.each([{ size: 'small', sessions: 1 }, { size: 'batched', sessions: 2 }, { size: 'large', sessions: 1 }] as const)('$size: one vendor reads it in a fresh session of the writer’s model, discloses independence and lands its verdict', async ({ size, sessions }) => {
    const w = await workerReview(size, false);
    const { r, pending, loop, id, reviewer, finding, check } = w;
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
      expect(check.ran).toHaveBeenCalledTimes(1);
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

  it('explains every host-only blocker left outside an automatic fix', () => {
    for (const scenario of [
      { blockers: 0, excluded: 0, fix: null, why: 'no code findings are eligible for an automatic fix', cap: undefined },
      { blockers: 1, excluded: 0, fix: ok('2'), why: '', cap: undefined },
      { blockers: 1, excluded: 1, fix: ok('2'), why: '', cap: undefined },
      { blockers: 1, excluded: 1, ...noFix('stopped after 3 fix rounds'), cap: '1 must-fix standing — stopped after 3 fix rounds; no fourth round' },
    ]) {
      const h = recordedHarness();
      const notice = fixNotice(h, {
        ...scenario, taskId: '1', blocking: scenario.blockers + scenario.excluded + 1,
      }, { row: scenario.cap === undefined ? {} : { lastAction: scenario.cap }, announce: () => undefined });
      const host = '1 host-only finding(s) require a host run; automatic fixes exclude them';
      const decision = "1 decision finding(s) require the owner's new evidence; automatic fixes exclude them";
      const remaining = scenario.fix?.ok === true ? scenario.excluded + 1 : scenario.blockers + scenario.excluded + 1;
      const reasons = [...(scenario.fix === null ? [scenario.why] : []), host, ...(scenario.excluded > 0 ? [decision] : [])];
      const expected = scenario.cap === undefined
        ? `${String(remaining)} must-fix standing, no fix task — ${reasons.join(' · ')} · /review 1 reads them`
        : `${scenario.cap} · ${host} · ${decision}`;
      expect(notice.row.lastAction).toBe(expected);
      notice.announce();
      expect(h.seen.filter((e) => e.type === 'task.alert')).toMatchObject([
        { taskId: '1', kind: 'no-take', detail: expected },
      ]);
    }
  });

  it('explains why a blocking session verdict files no fix, after publishing the verdict', async () => {
    const repo = await fixtureRepo({ 'src/a.ts': 'export const a = 1;\n' }, 'base');
    const base = headSha(repo);
    const found = { path: 'src/a.ts', line: 1, severity: 'must-fix', claim: 'the required value is missing' } as const;
    for (const scenario of [
      { name: 'stale', rounds: 1, state: 'done', reason: 'review does not follow newest fix #2 (done)' },
      { name: 'running', rounds: 1, state: 'running', reason: 'newest fix #2 (running)' },
      { name: 'cap', rounds: 3, state: 'paused', reason: 'stopped after 3 fix rounds' },
      { name: 'room', rounds: 0, state: 'done', reason: 'room owns these findings' },
      { name: 'branch', rounds: 1, state: 'done', reason: 'root task #1 has no branch' },
      { name: 'filing', rounds: 0, state: 'done', reason: 'disk full' },
    ] as const) {
      const h = recordedHarness();
      const id = filedTask(h, 'supply the value', { base, branch: scenario.name === 'branch' ? null : 'HEAD', state: 'done', room: scenario.name === 'room' ? 'cli' : '' });
      let subject = id;
      for (let round = 0; round < scenario.rounds; round += 1) {
        const fix = filedTask(h, 'fix the value', { reviewOf: subject, base, branch: 'HEAD', state: scenario.state });
        subject = fix;
      }
      const reviewed = scenario.name === 'branch' ? subject : id;
      const reviewId = filedTask(h, 'review the value', { mode: 'review', reviewOf: reviewed, branch: 'HEAD', base, state: 'done', report: JSON.stringify(emptyReport({ summary: 'read the change', findings: [found] })) });
      const subjectRow = taskIn(h.store, reviewed);
      if (subjectRow === undefined) throw new Error('missing reviewed subject');
      referenceReviewInput({ store: h.store, bus: h.bus, repo }, reviewed, reviewId, { key: captureReviewInput({ store: h.store, bus: h.bus, repo }, subjectRow), price: { ms: 0, costUsd: 0, tokens: 0 } });
      const started: string[] = [];
      const review = reviewing(h, started, { repo, saved: 'off' });
      const filing = scenario.name === 'filing' ? vi.spyOn(h.store, 'addTask').mockReturnValue(err(new Error('disk full'))) : undefined;
      try {
        reportDone(h, reviewId);
        expect(await until(() => h.seen.some((e) => e.type === 'task.reviewed'), 10_000)).toBe(true);
        const verdict = h.seen.findIndex((e) => e.type === 'task.reviewed');
        expect(h.seen[verdict]).toMatchObject({ taskId: reviewed, blocking: 1, fixTaskId: '' });
        const notice = h.seen.findIndex((e) => e.type === 'task.alert' && e.taskId === reviewed && e.detail.includes(scenario.reason));
        expect(notice, scenario.name).toBeGreaterThan(verdict);
        expect(taskIn(h.store, reviewed)?.lastAction, scenario.name).toContain(scenario.reason);
        expect(started, scenario.name).toEqual([]);
      } finally { filing?.mockRestore(); review.stop(); }
    }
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
    // Both review depths return source for Briefy to execute, alongside the verdict.
    expect(line).toContain(RUN_REQUEST);
    for (const prompt of [line, attached]) {
      expect(prompt).toContain('review_check beside findings');
      expect(prompt).toContain('review_check source or a specific reason no check can run');
      expect(prompt).toContain('{"reason":"the specific reason no check can run"}');
      expect(prompt).not.toMatch(/Use null|"review_check"\s*:\s*null/u);
    }
    expect(attached).toContain(RUN_REQUEST);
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
    const said = `For goal ${goal.value}, you said:\n${inherited}`;
    expect(line).toContain(frameBriefLine(said));
    expect(parseBriefLine(splitSpec(line).line).task).toContain(said);
    expect(line.indexOf(frameBriefLine(said))).toBeLessThan(line.indexOf('Accept: WHEN a todo is added'));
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

  // The auto drive, 2026-12-10: the owner's words quote the goal's line, its own "Done when:" lines with it. Read back
  // unframed, the reviewer's task ended at the first of them: the change of mind after them was dropped, the old
  // done-when became the review's own, and the review asked for the button the owner had dropped.
  it('keeps the owner’s later words whole after the goal line they quote, and none of its clauses as the review’s', () => {
    const owner = 'Original goal line:\nAdd a delete-all button\nDone when: the delete-all button empties the bills\nConstraint: confirm first\n\nFor goal g2, you said:\ndrop the delete-all button, keep only the summary command';
    const read = parseBriefLine(splitSpec(reviewLineOf({ id: '20', brief: BRIEF, base: 'abc123' }, 'git', { owner })).line);
    expect(read.task).toContain(owner);
    expect(read.doneWhen).toEqual([]);
    expect(read.constraints).toContain('do not touch the fixtures');
    expect(read.constraints).not.toContain('confirm first');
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

  it('a fix task is not one of these endings: its re-check is what closes it (`recheck.ts`)', async () => {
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
    const check = executedReviewCheck("assert.equal(require('../choice.js').choice, 'both');");
    const rungs: readonly Rung[] = [{ name: 'plan-session:model-b', ask: (prompt) => { asked.push(prompt); return Promise.resolve(ok(JSON.stringify({ findings: [], review_check: check.check }))); } }];
    const review = reviewing(h, started, { repo, rungs });
    try {
      await doneOn(h, id, started);
      expect(started).toEqual([]);
      expect(h.seen.filter((e) => e.type === 'task.alert').map((e) => e.detail)).toContain('review: quick · 6 lines changed, a small change — one call on another model');
      expect(asked).toHaveLength(1);
      expect(check.ran).toHaveBeenCalledTimes(1);
      expect(asked[0]).toContain('+export const choice = "both";');
      expect(asked[0]).not.toContain('incoming.js');
      const row = taskIn(h.store, id);
      if (row === undefined) throw new Error('missing merge task');
      const batched = await reviewInBatches({ store: h.store, repo, row, line: reviewLineOf(row, 'attached'), decided: '', wrote: 'vendor-cli:model-a', rungs });
      expect(batched).toEqual(ok({ findings: [], by: 'plan-session:model-b', head: headSha(repo), check: check.check }));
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
    // A no-tools call has nothing to run a check with: only a worker session is asked for one (plan review S2).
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
    const blockers = [long, ...Array.from({ length: 13 }, (_, i) => `blocker number ${String(i + 2)} stands`)].map((claim, i) => ({ path: 'README.md', line: i + 1, severity: 'blocker', claim }));
    const { started, review } = await reviewedOn([rung('plan-session:model-b', JSON.stringify({ findings: blockers }), [])]);
    review.stop();
    expect(long.length).toBeGreaterThan(REVIEW.claimChars);
    expect(started).toHaveLength(1);
    for (const b of blockers) expect(started[0]).toContain(`- README.md:${String(b.line)} ${b.claim}\n`);
    expect(started[0]).not.toContain('…');
  });

  it('a blocker reaches one fix task answering to the task itself, and that fix is never reviewed again', async () => {
    const { h, id, started, review } = await reviewedOn([rung('plan-session:model-b', '{"findings":[{"path":"README.md","line":2,"severity":"blocker","claim":"the line is misspelled"}]}', [])]);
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

  // **A landed fix is read once more, then goes out** (`recheck.ts`, the owner 2026-09-25: "dependable above all").
  // The proof run's fixed pages stopped at "fix #101 ran once and nothing re-read it", and each waited on a `/pr`.
  const BLOCKER = '{"findings":[{"path":"README.md","line":2,"severity":"must-fix","claim":"the line is misspelled"}]}';
  /** How the prover's ask begins (`prove.ts ASK`): a must-fix written as a test before anything is filed on it. */
  const PROVER = 'You check the findings of a code review by writing tests';
  const fixState =(h: ReturnType<typeof bootHarness>, id: string, lastFix: string) => {
    const rows = h.store.tasks();
    return { findings: findingsOf(h.store, id), row: taskIn(h.store, id)?.lastAction ?? '', caps: h.seen.filter((e) => e.type === 'task.alert' && e.detail.includes('no fourth round')).length, reviewedHead: taskIn(h.store, lastFix)?.review?.upTo ?? '', links: rows.ok ? fixesIn(rows.value, id).map((r) => r.reviewOf) : [], cards: h.asker.pending() };
  };
  const recheckAnswers = (rechecks: readonly string[], o: { readonly repeatLast?: boolean }): string[] => [...rechecks, ...(o.repeatLast === true ? [rechecks.at(-1) ?? ''] : [])];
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
  /** The review finds a must-fix, and each fix it files commits on a branch cut from the one before — the task's for the
   *  first — and lands; each re-check answers in turn: what they were asked, what they said on the task, where the
   *  task's branch ends, and where each fix was cut from. */
  /** The fix a round of task `id` runs: the one its verdict `filed`, else — where the owner is `asked` — the one their
   *  "one more round" at its card files. */
  const roundFix = async (h: ReturnType<typeof recordedHarness>, id: string, at: { readonly filed: string; readonly asked: boolean }): Promise<string> => {
    if (at.filed !== '' || !at.asked) return at.filed;
    const before = fixesOf(h.store, id).length;
    expect(await until(() => h.asker.pending().length === 1, WAIT_MS)).toBe(true);
    h.asker.answer(h.asker.pending()[0]?.questionId ?? '', REVIEW_MOVES[0], 'owner');
    expect(await until(() => fixesOf(h.store, id).length === before + 1, WAIT_MS)).toBe(true);
    return fixesOf(h.store, id).at(-1)?.id ?? '';
  };
  /** `granted`: past the one fix that runs unasked at the default (`effort.ts reviewRounds`), the owner answers each
   *  card with "one more round". */
  const fixedThen = async (rechecks: readonly string[], o: { readonly dismissed?: string; readonly repeatLast?: boolean; readonly stuck?: boolean; readonly undone?: Finding; readonly granted?: true } = {}): Promise<{ readonly asked: readonly string[]; readonly said: readonly Extract<Stamped, { type: 'task.reviewed' }>[]; readonly tip: string; readonly fixTip: string; readonly started: readonly string[]; readonly froms: readonly string[]; readonly findings: readonly Finding[]; readonly row: string; readonly caps: number; readonly reviewedHead: string; readonly links: readonly (string | null)[]; readonly cards: ReturnType<Asker['pending']> }> => {
    // Answered by what is asked: the review finds the blocker, each re-check says its own, and anything else — the
    // prover's ask for a test (`prove.ts`) — gets nothing it can use, which leaves a finding as it was.
    // A re-check that still blocks names a fault the round before did not: the same one said again is asked about a round sooner (`review-progress.ts noProgress`).
    const anew = ['a heading is duplicated', 'a link points nowhere', 'the list is out of order', 'the date is stale'];
    const [review1, left] = [[BLOCKER], recheckAnswers(rechecks, o).map((answer, i) => answer === BLOCKER && o.dismissed === undefined && o.stuck !== true ? BLOCKER.replace('the line is misspelled', anew[i] ?? 'the line is misspelled') : answer)];
    const answerTo = (prompt: string): string | undefined => (prompt.startsWith('Re-check fix #') || prompt.includes('\nRe-check fix #') ? left.shift() : review1.shift());
    const asked: string[] = [];
    const froms: string[] = [];
    const h = recordedHarness();
    const { repo, id } = await finished(h);
    const started: string[] = [];
    const review = reviewing(h, started, { judge: judgeSaying({ depth: 'one-call' }).judge, repo, froms, rungs: [{ name: 'plan-session:model-b', ask: (prompt) => { asked.push(prompt); return Promise.resolve(ok(answerTo(prompt) ?? '{"findings":[]}')); } }] });
    if (o.undone !== undefined) vi.spyOn(decided, 'taskRevertedDecisions').mockResolvedValue([o.undone]);
    await doneOn(h, id, started);
    const verdicts = (): readonly Stamped[] => h.seen.filter((e) => e.type === 'task.reviewed');
    if (o.dismissed !== undefined) dismissFinding({ store: h.store, curator: h.curator }, id, 1, o.dismissed);
    let [fixTip, cut, lastFix] = ['', 'briefy/task-1', ''];
    for (const [round] of rechecks.entries()) {
      const last = verdicts().at(-1);
      const fixId = await roundFix(h, id, { filed: last?.type === 'task.reviewed' ? last.fixTaskId : '', asked: o.granted === true });
      if (fixId === '') break;
      const { branch, tip } = await commitFix(h, repo, fixId, { from: cut, round: round + 1 });
      [fixTip, cut, lastFix] = [tip, branch, fixId];
      h.bus.emit({ type: 'task.started', taskId: fixId, workerId: 'w', adapter: 'vendor-cli', cwd: repo, rulesHash: '', cardHash: '', reason: '', light: false });
      h.bus.emit({ type: 'task.done', taskId: fixId, summary: 'fixed', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch, firstDone: false, reviewOf: id });
      expect(await until(() => verdicts().length === round + 2, WAIT_MS)).toBe(true);
    }
    if (o.repeatLast === true) {
      const before = verdicts().length;
      h.bus.emit({ type: 'task.done', taskId: lastFix, summary: 'fixed', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: cut, firstDone: false, reviewOf: id });
      await settled();
      expect(verdicts()).toHaveLength(before);
    }
    review.stop();
    const said = h.seen.filter((e): e is Extract<Stamped, { type: 'task.reviewed' }> => e.type === 'task.reviewed' && e.taskId === id);
    return { asked, said, tip: gitSync(repo, ['rev-parse', 'briefy/task-1']), fixTip, started, froms, ...fixState(h, id, lastFix) };
  };

  /** A task its one call found the must-fix on, the writer's session sent it: what each later read is asked and files. */
  const sentBack = async (effort: Effort) => {
    const h = recordedHarness();
    const { repo, id } = await finished(h);
    const asked: string[] = [];
    let left = [BLOCKER, BLOCKER];
    const ask: Rung['ask'] = (prompt) => {
      if (prompt.includes(PROVER)) return Promise.resolve(ok('{}'));
      asked.push(prompt);
      return Promise.resolve(ok(left.shift() ?? '{"findings":[]}'));
    };
    const resume = vi.fn<SessionTeller['resume']>((taskId) => {
      h.bus.emit({ type: 'task.started', taskId, workerId: 'w', adapter: 'vendor-cli', cwd: repo, rulesHash: '', cardHash: '', reason: '', light: false });
      return Promise.resolve(ok(emptyReport()));
    });
    const tip = (): string => gitSync(repo, ['rev-parse', 'briefy/task-1']);
    const start = vi.fn<StartTask>().mockImplementation((job, _line, mode) => {
      if (mode !== 'review') return;
      h.store.updateTask(job, { base: tip(), adapter: 'review-cli', model: 'model-b', report: JSON.stringify(emptyReport({ findings: [{ path: 'README.md', line: 2, severity: 'must-fix', claim: 'the line is misspelled' }] })) });
      reportDone(h, job);
    });
    const runner = { whenIdle: () => Promise.resolve(), tell: vi.fn(() => ok('queued')), reopens: () => null, resume };
    const loop = createReview({ ...h, repo, ...saidOff(repo), runner, start, effort: () => effort, judge: judgeSaying({ depth: 'one-call' }).judge, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => '', rungs: () => [{ name: 'plan-session:model-b', ask }] });
    const onBranch = async (work: () => unknown): Promise<void> => {
      gitSync(repo, ['checkout', '-q', 'briefy/task-1']);
      await work();
      gitSync(repo, ['checkout', '-q', '-']);
    };
    const reviews = () => start.mock.calls.filter((c) => c[2] === 'review').length;
    const quiet = async (done: () => boolean) => { expect(await until(() => done() && !loop.reviewing(id), WAIT_MS)).toBe(true); };
    const resumed = async (times: number) => { await quiet(() => resume.mock.calls.length === times); };
    const carded = async () => { await quiet(() => h.asker.pending().length === 1); };
    const answer = (move: string) => { h.asker.answer(h.asker.pending()[0]?.questionId ?? '', move, 'owner'); };
    await doneOn(h, id, []);
    await resumed(1);
    return { h, repo, id, asked, tip, onBranch, reviews, quiet, resumed, carded, answer, silent: () => { left = []; }, close: () => { loop.stop(); h.store.close(); } };
  };
  const blocking = (r: Awaited<ReturnType<typeof sentBack>>) => taskIn(r.h.store, r.id)?.review?.blocking;

  // Asked over the commit it had already read, the one call was shown "(no changes to review)" and its `[]` cleared the
  // must-fix. With no commit nobody is asked; an empty one a session verifies in the files. The card's accept works on both.
  it.each([['no commit', 0, '1: 1 · 2: 1\n'], ['an empty commit', 1, '1: 1 · 2: 1 · 3: 1\n']] as const)('a granted round of %s is never put to the one call; the owner can accept what the card shows, and no other commit', async (how, sessions, rounds) => {
    const r = await sentBack('medium');
    try {
      await r.onBranch(() => commitFiles(r.repo, { 'README.md': 'hello\nBuilt with Briefy, again.\n' }, 'the repair'));
      reportDone(r.h, r.id);
      await r.carded();
      r.silent();
      r.answer(REVIEW_MOVES[0]);
      await r.resumed(2);
      if (how === 'an empty commit') await r.onBranch(() => gitSync(r.repo, ['commit', '--allow-empty', '-qm', 'nothing']));
      reportDone(r.h, r.id);
      await r.carded();
      expect([r.asked.length, r.reviews(), blocking(r)]).toEqual([2, sessions, 1]);
      const shown = r.tip();
      expect(r.h.asker.pending()[0]?.text).toContain(`Must-fixes per round: ${rounds}`);
      expect(r.h.asker.pending()[0]?.text).toContain(` at ${shown}`);
      await r.onBranch(() => commitFiles(r.repo, { 'README.md': 'work no review has read\n' }, 'later work'));
      r.answer(REVIEW_MOVES[1]);
      await r.quiet(() => taskIn(r.h.store, r.id)?.lastAction.includes('branch changed') === true);
      await r.carded();
      expect(blocking(r)).toBe(1);
      gitSync(r.repo, ['branch', '-f', 'briefy/task-1', shown]);
      r.answer(REVIEW_MOVES[1]);
      await r.quiet(() => blocking(r) === 0);
    } finally { r.close(); }
  });

  // A clean merge of main lists its files and shows no patch: at low effort that was no part, nobody asked, and clean.
  it('a leg that only merges main is no batch read: a session verifies the must-fix', async () => {
    const r = await sentBack('low');
    try {
      r.silent();
      await commitFiles(r.repo, { 'other.md': 'landed on main\n' }, 'main moves');
      const main = headSha(r.repo);
      await r.onBranch(() => gitSync(r.repo, ['merge', '-q', '--no-ff', main, '-m', 'merge main']));
      reportDone(r.h, r.id);
      await r.quiet(() => r.h.seen.filter((e) => e.type === 'task.reviewed').length === 2);
      expect([r.asked.length, r.reviews(), blocking(r)]).toEqual([1, 1, 1]);
    } finally { r.close(); }
  });

  // An undone decision stands beside the must-fix and no repair is sent it: the re-check and its verdict judge alike.
  it.each([
    ['alone', undefined, 1],
    ['beside an undone decision', { path: 'README.md', line: 1, severity: 'must-fix', claim: 'undoes decision #12 "hello first" — this was measured: 3 of 9 missed it · new numbers?' }, 2],
  ] as const)('a repair that moved nothing, its must-fix %s: the owner is asked, and the task has taken the fix the card names', async (_how, undone, blocking) => {
    const r = await fixedThen([BLOCKER], { stuck: true, ...(undone === undefined ? {} : { undone }) });
    expect(r.said.map((e) => ({ blocking: e.blocking, fix: e.fixTaskId, asks: e.decisionRequired === true }))).toEqual([{ blocking, fix: '2', asks: false }, { blocking, fix: '', asks: true }]);
    // Accept is checked against the branch's head (`review-rounds.ts ready`): it is the fix's commit, as the verdict says.
    expect(r.tip).toBe(r.fixTip);
  });

  // S146 (task #429): a re-check raised again a blocker the owner had decided against, and the work went back over it.
  it('a blocker the owner overruled stays superseded: the re-check is told so, and restating it blocks nothing', async () => {
    const r = await fixedThen([BLOCKER], { dismissed: 'the spelling is the brand’s' });
    expect(r.asked.find((p) => p.includes('Re-check fix #'))).toContain('The owner overruled these; they are settled, so never list them again:\n- must-fix README.md:2 — the line is misspelled (superseded — the owner: the spelling is the brand’s)');
    expect(r.said.map((e) => ({ blocking: e.blocking, fix: e.fixTaskId }))).toEqual([{ blocking: 1, fix: '2' }, { blocking: 0, fix: '' }]);
    expect(r.findings).toEqual([{ path: 'README.md', line: 2, severity: 'must-fix', claim: 'the line is misspelled', superseded: 'the spelling is the brand’s' }]);
    expect(r.started).toHaveLength(1);
    expect(r.tip).toBe(r.fixTip);
  });

  it('a superseded blocker the re-check does not restate is still on the record, still settled', async () => {
    const r = await fixedThen(['{"findings":[]}'], { dismissed: 'out of scope' });
    // Carried as it was, the fix that took it named (S215).
    expect(r.findings).toEqual([{ path: 'README.md', line: 2, severity: 'must-fix', claim: 'the line is misspelled', superseded: 'out of scope', fix: '2' }]);
    expect(r.said.at(-1)?.blocking).toBe(0);
  });

  it('a landed fix is re-checked against what was found; clean, the task takes it and its verdict is clean', async () => {
    const r = await fixedThen(['{"findings":[]}']);
    // Before the fix was filed its must-fix went to the prover once (decision 21, `recheck.ts shownFirst`); no test it
    // could use left it standing, so the round was filed as before.
    expect(r.asked[1]).toContain(PROVER);
    expect(r.asked[2]).toContain('Re-check fix #2 of task #1');
    expect(r.asked[2]).toContain('must-fix when ordinary use takes it');
    expect(r.asked[2]).toContain('source comment inside review_check.content');
    expect(r.asked[2]).toContain('review_check source or a specific reason no check can run');
    expect(r.asked[2]).not.toMatch(/Use null|"review_check"\s*:\s*null/u);
    expect(r.asked[2]).toContain('must-fix README.md:2 — the line is misspelled');
    expect(r.asked[2]).toContain('+Built with Briefy, round 1.');
    // What the branch holds, so a finding that something is missing can be seen never to have been so (proof run 7).
    expect(r.asked[2]).toMatch(/The branch now holds: .*README\.md/u);
    expect(r.said.map((e) => ({ blocking: e.blocking, fix: e.fixTaskId }))).toEqual([{ blocking: 1, fix: '2' }, { blocking: 0, fix: '' }]);
    expect(r.tip).toBe(r.fixTip);
    expect(r.started).toHaveLength(1);
  });

  it('keeps feedback changes through the round the owner grants and waits for the owner again before another', async () => {
    // Proof run 12: the first fix moved the symptom — the Overview's "always ≥ 0" became "always 0" — and one round
    // handed the page back. The second round keeps what the first got right: it is cut from the first fix's branch.
    // One fix runs unasked at the default (the owner's go, 2026-12-03): the second is the owner's "one more round".
    const r = await fixedThen([BLOCKER, BLOCKER], { repeatLast: true, granted: true });
    expect(r.said.map((e) => ({ blocking: e.blocking, fix: e.fixTaskId }))).toEqual([{ blocking: 1, fix: '2' }, { blocking: 1, fix: '' }, { blocking: 1, fix: '' }]);
    expect(r.started).toHaveLength(2);
    expect(r.started[1]).toContain('Fix what still stands after fix #2 of task #1');
    expect(r.froms).toEqual(['briefy/task-1', 'briefy/task-2']);
    expect(r.links).toEqual(['1', '2']);
    // The second re-check reads both fixes on top of the task, against what the first re-check left standing.
    expect(r.asked.find((p) => p.includes('Re-check fix #3 of task #1'))).toContain('+Built with Briefy, round 2.');
    // The rounds spent, the task takes the last fix with what stands (the owner, 2026-10-29): #2859's branch never held
    // its fixes' work, so the goal was checked on old code. The owner now decides what happens to the open findings.
    expect(r.tip).toBe(r.fixTip);
    expect(r.reviewedHead).toBe(r.fixTip);
    expect(r.row).toContain('the owner decides whether another review round runs');
    expect(r.cards.map((c) => ({ taskId: c.taskId, options: c.options }))).toEqual([{ taskId: '1', options: REVIEW_MOVES }]);
    expect(r.caps).toBe(0);
    // Proved anew with no round left, no fix took it: `/merge` asks about it (S215, `merge-wait.ts standingAt`).
    expect(r.findings.map((f) => f.fix)).toEqual([undefined]);
  });

  it('does not publish blocking fix findings onto a root that advanced after the fix was read', async () => {
    const h = recordedHarness();
    const { repo, id } = await finished(h);
    const started: string[] = [], asked: string[] = [];
    const loop = reviewing(h, started, { repo, rungs: [rung('plan-session:model-b', BLOCKER, asked)] });
    const actual = recheck.recheckFix;
    const checked = vi.spyOn(recheck, 'recheckFix').mockImplementation(async (...args) => {
      const result = await actual(...args);
      gitSync(repo, ['checkout', '-q', 'briefy/task-1']);
      await commitFiles(repo, { 'README.md': 'new owner work after the fix was reviewed\n' }, 'advance root');
      gitSync(repo, ['checkout', '-q', 'main']);
      return result;
    });
    try {
      await doneOn(h, id, started);
      const first = h.seen.find((e) => e.type === 'task.reviewed');
      const fix = first?.type === 'task.reviewed' ? first.fixTaskId : '';
      expect(fix).not.toBe('');
      const after = await commitFix(h, repo, fix, { from: 'briefy/task-1', round: 1 });
      reportDone(h, fix);
      expect(await until(() => !loop.reviewing(id), WAIT_MS)).toBe(true);
      expect(checked).toHaveBeenCalledTimes(1);
      expect(h.seen.filter((e) => e.type === 'task.reviewed')).toHaveLength(1);
      expect(taskIn(h.store, id)?.review?.state).toBe('failed');
      expect(taskIn(h.store, id)?.lastAction).toContain('branch changed');
      expect(gitSync(repo, ['rev-parse', 'briefy/task-1'])).not.toBe(after.tip);
      expect(started).toHaveLength(1);
    } finally { checked.mockRestore(); await loop.drain(); h.store.close(); }
  });

  it('re-checks a round filed by /review again against the newest fix’s findings, not the root’s older findings', async () => {
    const h = recordedHarness();
    const { repo, id } = await finished(h);
    h.store.updateTask(id, { reviewFindings: BLOCKER });
    const first = filedTask(h, 'fix the spelling', { reviewOf: id });
    const before = await commitFix(h, repo, first, { from: 'briefy/task-1', round: 1 });
    const [started, froms, asked]: [string[], string[], string[]] = [[], [], []];
    const loop = reviewing(h, started, { repo, froms, saved: 'off', rungs: [rung('plan-session:model-b', '{"findings":[]}', asked)] });
    const found = { path: 'README.md', line: 2, severity: 'must-fix', claim: 'the link points at a missing guide' } as const;
    try {
      expect(await loop.review(id, true)).toEqual(ok(expect.stringMatching(new RegExp(`^task #\\d+ reviews #${first}$`, 'u'))));
      const reviewId = pricedIds(h).at(-1) ?? '';
      h.store.updateTask(reviewId, { base: before.tip, adapter: 'review-cli', model: 'model-b', report: JSON.stringify(emptyReport({ summary: 'read the fix', findings: [found] })) });
      reportDone(h, reviewId);
      expect(await until(() => started.length === 2, WAIT_MS)).toBe(true);
      expect(started[1]).toContain(found.claim);
      expect(froms).toEqual([before.branch, before.branch]);
      const next = fixesOf(h.store, id).at(-1);
      expect(next?.reviewOf).toBe(reviewId);
      const after = await commitFix(h, repo, next?.id ?? '', { from: before.branch, round: 2 });
      reportDone(h, next?.id ?? '');
      expect(await until(() => h.seen.some((e) => e.type === 'task.reviewed' && e.taskId === id), WAIT_MS)).toBe(true);
      const prompt = asked.find((p) => p.includes(`Re-check fix #${next?.id ?? ''} of task #${id}`));
      expect(prompt).toContain(`must-fix README.md:2 — ${found.claim}`);
      expect(prompt).not.toContain('the line is misspelled');
      expect(taskIn(h.store, id)?.review).toMatchObject({ state: 'reviewed', blocking: 0, upTo: after.tip });
      expect(gitSync(repo, ['rev-parse', 'briefy/task-1'])).toBe(after.tip);
    } finally { loop.stop(); }
  });

  it('a re-check that could not be made files no second round — the review’s old words prove nothing', async () => {
    // E27 on the way to main (2026-09-26): with no answer from the re-check, the first review's blocker stood and a
    // second fix was filed on it.
    const r = await fixedThen(['this is not a review']);
    expect(r.said.map((e) => ({ blocking: e.blocking, fix: e.fixTaskId }))).toEqual([{ blocking: 1, fix: '2' }, { blocking: 1, fix: '' }]);
    expect(r.started).toHaveLength(1);
    // The S215 shape: the blocker stands on the row, still naming the fix that took it, so `/merge` of a branch that
    // holds fix #2 reads it settled.
    expect(r.findings).toEqual([{ path: 'README.md', line: 2, severity: 'must-fix', claim: 'the line is misspelled', fix: '2' }]);
  });

  // S137: the third re-check of a chain put a must-fix on #391 and filed no fix task, and nothing on its row said so
  // until `/merge 395` asked "merge anyway?". The row says it with the verdict, whatever the dial.
  it('a must-fix a re-check leaves with no fix task is said on the task’s row at once', async () => {
    const spent = await fixedThen([BLOCKER]);
    expect(spent.said.map((e) => e.fixTaskId)).toEqual(['2', '']);
    expect(spent.row).toContain('the owner decides whether another review round runs');
    expect(spent.cards.map((c) => c.text)).toEqual([expect.stringContaining('Must-fixes per round: 1: 1 · 2: 1\n')]);
    expect((await fixedThen(['this is not a review'])).row).toBe('1 must-fix standing, no fix task — the re-check could not settle the findings; no new fix round can use an unread verdict · /review 1 reads them');
    // A must-fix a fix task took is not standing yet, and a clean re-check leaves nothing standing.
    expect((await fixedThen([])).row).not.toContain('standing');
    expect((await fixedThen(['{"findings":[]}'])).row).not.toContain('standing');
  });

  it('a second round the owner grants that lands clean is what the task takes: both fixes on its branch', async () => {
    const r = await fixedThen([BLOCKER, '{"findings":[]}'], { granted: true });
    expect(r.said.map((e) => ({ blocking: e.blocking, fix: e.fixTaskId }))).toEqual([{ blocking: 1, fix: '2' }, { blocking: 1, fix: '' }, { blocking: 0, fix: '' }]);
    expect(r.tip).toBe(r.fixTip);
  });

  // **T57 rows 1 and 2.** The one-call path stored its findings on no row — only the event carried them — and
  // the verdict counted `severity === 'blocker'` alone. So a review that found four `must-fix` reached the room
  // as "0 blockers", `/review 1` and `/dismiss` read an empty list, and `/report 1` printed the builder's own
  // findings and none of the reviewer's. A developer merged it on the strength of that.
  it('a must-fix from one call is counted, filed on the task, and read by /review, /report and /dismiss', async () => {
    const found = [
      { path: 'src/slugify.js', line: 12, severity: 'must-fix', claim: 'changed slugify, which the spec put out of scope' },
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

  // Decision 21 (2026-11-16): a first verdict's must-fix files a fix only where a test shows it, or the request asked for
  // it (`recheck.ts shownFirst`). The rung answers the review, and the prover's ask by `proof`.
  const proving = (review: string, proof: (prompt: string) => string, asked: string[]): Rung => ({ name: 'plan-session:model-b', ask: (prompt) => { asked.push(prompt); return Promise.resolve(ok(prompt.startsWith(PROVER) ? proof(prompt) : review)); } });
  const mustFix = (claim: string): string => JSON.stringify({ findings: [{ path: 'README.md', line: 2, severity: 'must-fix', claim }] });
  const OPINION = '{"tests":[{"n":1,"not":"a missing test, not a defect"}]}';
  /** One must-fix on a task of this spec shape, the prover answering its one ask by `proof`: what the verdict filed and
   *  stored, and the ask the prover was given. */
  const provedOn = async (shape: 'implement' | 'fix', claim: string, proof: (prompt: string) => string, told = '') => {
    const asked: string[] = [];
    const brief = withSpec(`${shape === 'fix' ? 'fix' : 'add'} the README line${told}`, { ...SPEC, size: 'small', omissions: omissionsFor({ shape, feedback: [] }) });
    const { h, id, started, review } = await reviewedWith({ brief, rungs: [proving(mustFix(claim), proof, asked)] });
    review.stop();
    const proofs = asked.filter((p) => p.startsWith(PROVER));
    expect(proofs).toHaveLength(1);
    return { h, started, fixes: fixesOf(h.store, id), findings: findingsOf(h.store, id), proof: proofs[0] ?? '' };
  };
  /** The must-fix stood: exactly one fix filed and started, the finding kept as the reviewer said it. */
  const filedOne = (r: Awaited<ReturnType<typeof provedOn>>, claim: string): void => {
    expect([r.started.length, r.fixes.length]).toEqual([1, 1]);
    expect(r.findings).toMatchObject([{ severity: 'must-fix', claim }]);
  };
  it('a first verdict’s must-fix the prover calls a missing test files no fix and is kept set down', async () => {
    const r = await provedOn('implement', 'no test covers the added line', () => OPINION);
    // The prover reads the request, Briefy's usual test line marked as not the owner's.
    expect(r.proof).toContain('Omission: WHEN this task is done, THE SYSTEM SHALL have a test covering the path it added [usual line]');
    expect([r.started.length, r.fixes.length]).toEqual([0, 0]);
    expect(r.findings).toMatchObject([{ path: 'README.md', line: 2, severity: 'nit', claim: 'not a blocker, as it names no defect of behaviour (a missing test, not a defect) — no test covers the added line' }]);
    expect(r.h.seen.filter((e) => e.type === 'task.reviewed')).toMatchObject([{ blocking: 0, fixTaskId: '' }]);
  });

  it('a first verdict’s must-fix the prover shows failing on the reviewed head files exactly one fix', async () => {
    const check = executedReviewCheck('assert.equal(1, 2);');
    const r = await provedOn('implement', 'the line is misspelled', () => check.answer);
    expect(check.ran).toHaveBeenCalledTimes(1);
    filedOne(r, 'the line is misspelled');
  });

  // The prover says which line of the request a shown defect breaks (`prove.ts BREAKS`), so it reads every limit the
  // reviewer judged by: one it was never shown is one it would say nobody asked for.
  it('a first verdict’s must-fix on the owner’s limit is proven by a prover shown that limit', async () => {
    const check = executedReviewCheck('assert.equal(1, 2);');
    const r = await provedOn('implement', 'the title changed', () => check.answer, '\nConstraint: keep the title as it is');
    expect(r.proof.split('\n')).toContain('Constraint: keep the title as it is');
    filedOne(r, 'the title changed');
  });

  // The owner, 2026-12-05: a fix's "test that failed before" is Briefy's usual line, not the owner's words — unmet, a nit.
  it('a missing fix test, one of Briefy’s usual lines, files no fix', async () => {
    const usual = 'Omission: WHEN this task is done, THE SYSTEM SHALL have a test that failed before the fix and passes after it [usual line]';
    const r = await provedOn('fix', 'no test fails before the fix and passes after it', () => OPINION);
    expect(r.proof.split('\n')).toContain(usual);
    expect([r.started.length, r.fixes.length]).toEqual([0, 0]);
    expect(r.findings).toMatchObject([{ severity: 'nit' }]);
  });

  it('notes a host-only run without a fix, names its files, and still files real code findings', async () => {
    const host = {
      path: 'src/harness/check-lane.test.ts', line: 184, severity: 'must-fix',
      claim: 'Both are onHost and skipped in the jail. Without a host run of `bun --bun node_modules/vitest/vitest.mjs run --configLoader runner -t "leaks or drops" src/harness/check-lane.test.ts src/evals/e171/measure.test.ts`, nothing proves ran.peakBytes now exceeds 200e6.',
    };
    const { h, id, started, review } = await reviewedOn([rung('plan-session:model-b', JSON.stringify({ findings: [host] }), [])]);
    review.stop();
    const note = { ...host, severity: 'nit', claim: `needs a host run: src/harness/check-lane.test.ts, src/evals/e171/measure.test.ts — post-push full run (scripts/gate.sh --full) — ${host.claim}` };
    const said = h.seen.find((e) => e.type === 'task.reviewed');
    const shownClaim: unknown = expect.stringContaining('needs a host run: src/harness/check-lane.test.ts, src/evals/e171/measure.test.ts — post-push full run (scripts/gate.sh --full)');
    expect(said).toMatchObject({ blocking: 0, blockers: 0, fixTaskId: '', findings: [{ ...note, claim: shownClaim }] });
    expect(started).toEqual([]);
    expect(findingsOf(h.store, id)).toEqual([note]);
    expect(reviewOnRecord(h.store, id)).toContain('0 must-fix · 1 note');
    expect(reviewOnRecord(h.store, id)).toContain('needs a host run: src/harness/check-lane.test.ts, src/evals/e171/measure.test.ts');
    // Older stored findings go through the same reader, even before another review has run.
    h.store.updateTask(id, { reviewFindings: JSON.stringify([host]) });
    expect(findingsOf(h.store, id)).toEqual([note]);
    // Only a complete harness note can be re-read as host-only, even if its severity was stored as blocking.
    h.store.updateTask(id, { reviewFindings: JSON.stringify(findingsOf(h.store, id).map((f) => ({ ...f, severity: 'must-fix' }))) });
    expect(findingsOf(h.store, id)).toEqual([note]);

    const defects = [
      'The queue drops running tasks when pending.delete(id) runs. Both onHost cases are skipped in the jail; run them on the host after fixing the code.',
      'parse() returns undefined on empty input at line 12, so the caller throws. Needs a host run to confirm.',
      'The onHost guard is skipped here and the real cache never expires: stale rows are served.',
      'needs a host run: src/x.test.ts — the retry loop never stops after a crash',
      'needs a host run: src/x.ts — the parser skips rows',
      'needs a host run: src/harness/check-lane.ts — the parser skips rows — post-push full run (scripts/gate.sh --full) — Both onHost cases are skipped in the jail.',
      'needs a host run: src/harness/check-lane.ts — post-push full run (scripts/gate.sh --full) — the parser skips rows',
      ...['Rows were dropped', 'Updates were lost', 'Memory leaked', 'The worker crashed', 'Results are wrong', 'The cache is stale'].map((claim) => `${claim}. Both onHost cases are skipped in the jail.`),
      'Both onHost cases are skipped in the jail and the parser returns undefined.',
    ].map((claim) => ({ path: 'src/harness/check-lane.ts', line: 20, severity: 'must-fix', claim }));
    const mixed = await reviewedOn([rung('plan-session:model-b', JSON.stringify({ findings: [host, ...defects] }), [])]);
    mixed.review.stop();
    expect(mixed.h.seen.find((e) => e.type === 'task.reviewed')).toMatchObject({ blocking: defects.length, blockers: defects.length, fixTaskId: '2' });
    expect(findingsOf(mixed.h.store, mixed.id)).toEqual([note, ...defects.map((f) => ({ ...f, fix: '2' }))]);
    expect(mixed.started).toHaveLength(1);
    for (const defect of defects) expect(mixed.started[0]).toContain(defect.claim);
    expect(mixed.started[0]).not.toContain(host.claim);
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
        expect(verdict).toEqual({ reviewTaskId: reviewId, findings: expected });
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
        expect(said).toMatchObject({ findings: expected });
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
    expect(said && { blockers: said.blockers, findings: said.findings }).toEqual({ blockers: 0, findings: [{ path: 'src/config.ts', line: 1, severity: 'nit', claim: 'a comment would help' }, finding(memoryId)] });
  });

  it('a session: the finding joins the reviewer’s on the review row’s report, and the verdict says it', async () => {
    const h = bootHarness();
    const { repo, id, memoryId } = await flipped(h);
    const { reviewId, verdict } = await sessionOf(h, id, repo, gitSync(repo, ['rev-parse', BRANCH]));
    expect(verdict).toEqual({ reviewTaskId: reviewId, findings: [finding(memoryId)] });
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
describe('review facts after a fix re-check', () => {
  it('keeps confidence and the reviewed head unless the re-check supplies a new head', async () => {
    const h = bootHarness();
    const { repo, base } = await branchedRepo(BRANCHED);
    const before = gitSync(repo, ['rev-parse', 'briefy/task-1']);
    gitSync(repo, ['checkout', '-q', '-b', 'briefy/task-2', 'briefy/task-1']);
    await commitFiles(repo, { 'README.md': 'fixed cart total\n' }, 'fix the total');
    const after = headSha(repo);
    gitSync(repo, ['checkout', '-q', 'main']);
    const had = { state: 'reviewed', blocking: 1, other: 0, confidence: 0.85, upTo: before } as const;
    const found = [{ path: 'src/cart.ts', line: 40, severity: 'must-fix', claim: 'total() counts a removed item twice' }];
    const id = filedTask(h, 'fix the cart total', { repo, base, branch: 'briefy/task-1', state: 'done', reviewFindings: JSON.stringify(found), review: had });
    const fix = filedTask(h, 'fix what the review found', { repo, base: before, branch: 'briefy/task-2', state: 'done', reviewOf: id });
    const checked = vi.spyOn(recheck, 'recheckFix');
    const review = reviewing(h, [], { repo });
    const facts: (RowReview | undefined)[] = [];
    try {
      for (const outcome of [{ head: '', why: 'review call unavailable', findings: found, rootHead: before }, { head: after, why: '', findings: [], rootHead: after }]) {
        checked.mockImplementation(() => {
          if (outcome.head !== '') gitSync(repo, ['update-ref', 'refs/heads/briefy/task-1', after]);
          return Promise.resolve({ found: outcome.findings, by: 'review-cli:model-b', why: outcome.why, head: outcome.head, rootHead: outcome.rootHead });
        });
        h.bus.emit({ type: 'task.done', taskId: fix, summary: 'fixed', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-2', firstDone: false, reviewOf: id });
        expect(await until(() => !review.reviewing(id), 10_000)).toBe(true);
        facts.push(taskIn(h.store, id)?.review);
      }
      expect(checked).toHaveBeenCalledTimes(2);
      expect(facts).toEqual([had, { ...had, blocking: 0, upTo: after }]);
    } finally { checked.mockRestore(); await review.drain(); h.store.close(); }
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
    const check = executedReviewCheck("assert.equal(require('../src/cart.cjs').total([2, 3]), 5);");
    // The clean verdict's check passes; a must-fix's proof (`recheck.ts shownFirst`) gets no test, so what was found stands.
    const started: string[] = [];
    const review = reviewing(h, started, { repo, judge: judgeSaying({ depth: 'session' }).judge, rungs: [{ name: 'other-cli:model-b', ask: () => Promise.resolve(ok('{"tests":[]}')) }], ...(unattended === undefined ? {} : { unattended }) });
    const id = filedTask(h, 'preserve the cart total', { repo, branch: BRANCH, base, state: 'done', adapter: 'vendor-cli', model: 'model-a', report: JSON.stringify(emptyReport({ summary: 'the change' })), ...hadOn(had) });
    const row = taskIn(h.store, id);
    if (row === undefined) throw new Error('missing reviewed task');
    const input = captureReviewInput({ store: h.store, bus: h.bus, repo }, row);
    const readReport = reportIn(report), checkedReport = readReport === null ? report ?? '' : JSON.stringify({ ...readReport, review_check: check.check });
    const reviewId = filedTask(h, 'review it', { mode: 'review', reviewOf: id, branch: BRANCH, base: readHead, state: 'done', adapter: 'other-cli', model: 'model-b', report: checkedReport });
    referenceReviewInput({ store: h.store, bus: h.bus, repo }, id, reviewId, { key: input, price: { ms: 0, costUsd: 0, tokens: 0 } });
    if (head !== READ_HEAD) await commitFiles(repo, { 'src/later.cjs': 'exports.later = true;\n' }, 'later work');
    const off = rowNews(h.store, h.bus, () => true);
    h.bus.emit(ending({ id, reviewId }));
    expect(await until(() => !review.reviewing(id), 10_000)).toBe(true);
    await review.drain();
    off();
    check.ran.mockRestore();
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
    { path: 'src/cart.ts', line: 3, severity: 'blocker', claim: 'total loses a saved item' },
    { path: 'src/cart.ts', line: 7, severity: 'must-fix', claim: 'total counts a removed item twice' },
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
