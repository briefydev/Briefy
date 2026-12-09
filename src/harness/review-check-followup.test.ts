import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../core/config.js';
import { commitFiles, fixtureRepo, headSha } from '../workers/fixture.js';
import { emptyReport, parseWorkerOutput, type Finding, type Report } from '../workers/report.js';
import { bootHarness, filedTask } from './fixture.js';
import { answerEvents, answerLease, answerRunner, answerStandins } from './model-fixture.js';
import { board, legProgress } from './task-fixture.js';
import { executedReviewCheck } from './review-fixture.js';
import { createReview } from './review.js';
import type { TaskRunner } from './tasks.js';
import { fileCapturedReview } from './clean-review.js';
import { loadedRefusals } from './retry-limits.js';
import { endLeftShortJobs, fileReviewTask } from './review-session.js';
import { reviewCheckFollowup } from './review-check-followup.js';
import { reportLeg } from './legs.js';
import { withRetryOwner } from './retry-fixture.js';
import type { TaskRow } from '../memory/store.js';
import type { StartTask } from '../tools/types.js';
import { SHORT_REVIEW } from '../memory/short-jobs.js';

afterEach(() => { vi.restoreAllMocks(); });
const REVIEWER = 'codex:model-b';
const missing = { file: 'proof/independent-review.cjs', content: 'assert.ok(true)' };
const reason = { reason: 'The external hardware required for this check is unavailable.' };
type Scenario = 'repaired' | 'empty' | 'malformed' | 'reason' | 'must-fix' | 'broken-empty' | 'broken-reason';
const NIT = { path: 'src/half.cjs', line: 1, severity: 'nit', claim: 'The name is short.' };
/** A nit beside a must-fix that names no line. */
const BROKEN: readonly unknown[] = [NIT, { path: 'src/half.cjs', severity: 'must-fix', claim: 'It does not do what was asked.' }];
const findingsFor = (scenario: Scenario): Finding[] => scenario === 'must-fix' ? [{ path: 'src/half.cjs', line: 1, severity: 'must-fix', claim: 'The requested rounding is missing.' }] : [];
const world = async (scenario: Scenario) => {
  const repo = await fixtureRepo({ 'README.md': 'Halve a number.\n' }, 'base'), base = headSha(repo);
  await commitFiles(repo, { 'src/half.cjs': 'exports.half = n => n / 2;\n' }, 'implement half');
  const h = bootHarness(repo), head = headSha(repo), inputs: string[] = [];
  const id = filedTask(h, 'Halve a number. Done when: half(6) is 3.', { state: 'done', repo, worktree: repo, branch: 'main', base, adapter: 'raw-openai', model: 'model-a' });
  const check = executedReviewCheck("assert.equal(require('../src/half.cjs').half(6), 3);");
  const replies = { repaired: [null, check.check], empty: [null, null], malformed: [missing], reason: [reason], 'must-fix': [null], 'broken-empty': [null], 'broken-reason': [reason] }[scenario];
  const send = answerEvents(inputs, (_input, turn) => {
    const report = parseWorkerOutput({ ...emptyReport({ summary: 'Reviewed the changed division logic', findings: findingsFor(scenario) }), ...(scenario.startsWith('broken') ? { findings: BROKEN } : {}), review_check: replies[turn - 1] });
    if (report === null) throw new Error('scripted report did not parse');
    return [{ type: 'output', output: report }];
  });
  answerStandins();
  const lease = { ...answerLease(send, 'review'), taskId: '2', model: 'model-b', worktree: { path: repo, repo, branch: 'main', base: head } };
  const r = answerRunner(h, lease), runs: ReturnType<TaskRunner['run']>[] = [];
  const start = vi.fn<Parameters<typeof createReview>[0]['start']>((taskId, line, mode, opts) => { h.store.updateTask(taskId, { repo }); runs.push(r.runner.run(taskId, line, mode, { ...opts, answer: true })); });
  return { ...h, ...r, id, head, inputs, check, start, runs, lease };
};
type World = Awaited<ReturnType<typeof world>>;
const close = async (w: World): Promise<void> => { await Promise.all(w.runs); w.store.close(); };
const doneEvent = (taskId: string): Parameters<World['bus']['emit']>[0] => ({ type: 'task.done', taskId, summary: 'Implemented half', confidence: 1, workerId: 'writer', kept: { facts: 0, decisions: 0 }, branch: 'main', firstDone: false, reviewOf: null });
const filedReview = (w: World, settled: () => void = () => undefined) => createReview({ ...w, saved: 'on', save: () => Promise.resolve(), effort: () => 'low', config: () => DEFAULT_CONFIG, reviewerFor: () => REVIEWER, settled });
/** One bounded findings job whose leg ended on this report, as the follow-up reads it. */
const boundedLeg = async (w: World, report: Report, o: { readonly of: TaskRow; readonly start: StartTask; readonly replay?: TaskRow | undefined }) => {
  const filed = fileReviewTask({ ...w, start: o.start }, `Review the division change\n\n${SHORT_REVIEW} Return findings.`, 'review', { of: o.of, persist: true, inputState: { head: w.head, answer: 'findings' }, ...(o.replay === undefined ? {} : { replay: o.replay }) });
  if (!filed.ok) throw new Error(filed.error);
  expect(w.store.updateTask(filed.value, { state: 'running', workerId: 'reviewer' }).ok).toBe(true);
  const p = legProgress(filed.value, { ...w.lease, taskId: filed.value });
  const said: Awaited<ReturnType<typeof reviewCheckFollowup>>[] = [];
  const ran = await withRetryOwner(w.store, filed.value, async (limits) => { said.push(await reviewCheckFollowup(w, p, reportLeg(report), limits)); });
  expect(ran.ok).toBe(true);
  return { id: filed.value, next: said[0] ?? null };
};
const expectSessions = (w: World, turns: number): void => {
  expect(w.start).toHaveBeenCalledTimes(1);
  expect(w.acquire).toHaveBeenCalledTimes(1);
  expect(w.rotate).not.toHaveBeenCalled();
  expect(w.inputs).toHaveLength(turns);
  expect(w.inputs.filter((input) => input.includes('This is the only follow-up'))).toHaveLength(turns - 1);
  const rows = w.store.tasks();
  expect(rows.ok && rows.value.map((row) => row.id).sort()).toEqual(['1', '2']);
};

describe('one missing-check follow-up inside the verdict session', () => {
  it('allows one follow-up across repeated replacements of the same review request, and refuses none after it', async () => {
    const w = await world('empty'), of = board(w.store, w.id), start = vi.fn();
    if (of === undefined) throw new Error('missing root');
    let replay: TaskRow | undefined;
    const followups: string[] = [], refusals: string[] = [];
    try {
      for (let replacement = 0; replacement < 3; replacement += 1) {
        const { id, next } = await boundedLeg(w, emptyReport({ summary: 'Read the changed code', findings: [], review_check: null }), { of, start, replay });
        if (next !== null && 'next' in next) followups.push(next.next.input);
        else if (next !== null && !next.outcome.ok) refusals.push(next.outcome.error);
        endLeftShortJobs(w.store, w.bus);
        replay = board(w.store, id);
      }
      expect(start).toHaveBeenCalledTimes(3);
      expect(followups).toHaveLength(1);
      expect(refusals).toEqual([]);
      expect(w.check.ran).not.toHaveBeenCalled();
    } finally { await close(w); }
  });

  it.each([
    { scenario: 'repaired', turns: 2, state: 'reviewed', detail: '' },
    // 2026-12-08: a verdict still without a check after its one follow-up, or with the reviewer's reason that none can
    // run, goes on as the reviewer read it. Three reviews had failed here on reasons that were right.
    { scenario: 'empty', turns: 2, state: 'reviewed', detail: '' },
    { scenario: 'malformed', turns: 1, state: 'failed', detail: 'review_check.run' },
    { scenario: 'reason', turns: 1, state: 'reviewed', detail: '' },
  ] as const)('$scenario: keeps one reviewer and makes the result visible on the root row', async ({ scenario, turns, state, detail }) => {
    const w = await world(scenario), finished = Promise.withResolvers<undefined>();
    const loop = filedReview(w, () => { finished.resolve(undefined); });
    try {
      w.bus.emit(doneEvent(w.id));
      await finished.promise;
      expect(board(w.store, w.id)?.review?.state).toBe(state);
      await Promise.all(w.runs);
      expectSessions(w, turns);
      expect(w.check.ran).toHaveBeenCalledTimes(scenario === 'repaired' ? 1 : 0);
      if (detail !== '') expect(board(w.store, w.id)?.lastAction).toContain(detail);
      expect(loadedRefusals(w, '2').reportRetried).toBe(turns === 2);
    } finally { loop.stop(); await close(w); }
  });

  it.each(['broken-empty', 'broken-reason'] as const)('%s: what is left of a broken list is no clearing verdict, and the session that reads such an answer is filed', async (scenario) => {
    const w = await world(scenario), filed = Promise.withResolvers<undefined>();
    const first = w.start.getMockImplementation();
    w.start.mockImplementation((...args) => { if (w.start.mock.calls.length === 1) first?.(...args); else filed.resolve(undefined); });
    const loop = filedReview(w);
    try {
      w.bus.emit(doneEvent(w.id));
      await filed.promise;
      await Promise.all(w.runs);
      expect(w.inputs).toHaveLength(1);
      expect(board(w.store, '2')).toMatchObject({ state: 'failed', summary: "the reviewer's list is no verdict: a finding in it had no path, line or known severity — it held: nit src/half.cjs:1 — The name is short." });
      expect(board(w.store, '3')).toMatchObject({ reviewOf: w.id, mode: 'review' });
      expect(board(w.store, w.id)?.review?.state).not.toBe('reviewed');
      expect(board(w.store, w.id)?.lastAction ?? '').not.toContain('clean check could not be written');
      expect(w.check.ran).not.toHaveBeenCalled();
    } finally { loop.stop(); await close(w); }
  });

  it.each([
    { what: 'an explicit empty list', findings: [], asks: true },
    { what: 'a whole list of nits', findings: [NIT], asks: true },
    { what: 'a kept must-fix beside a broken item', findings: [...BROKEN, { ...NIT, severity: 'must-fix' }], asks: false },
  ])('$what reads as it did', async ({ findings, asks }) => {
    const w = await world('empty'), root = board(w.store, w.id), report = parseWorkerOutput({ ...emptyReport({ summary: 'Read the changed code' }), findings, review_check: null });
    if (root === undefined || report?.kind !== 'report') throw new Error('missing root or report');
    try {
      const { next } = await boundedLeg(w, report, { of: root, start: vi.fn() });
      expect(next === null ? 'kept' : 'next' in next ? 'asks' : 'refused').toBe(asks ? 'asks' : 'kept');
    } finally { await close(w); }
  });

  it.each(['repaired', 'must-fix'] as const)('%s: applies the same session rule to a full branch reviewer', async (scenario) => {
    const w = await world(scenario), of = board(w.store, w.id);
    if (of === undefined) throw new Error('missing root');
    try {
      expect(fileCapturedReview({ ...w, reviewerFor: () => REVIEWER }, 'Review the division change', 'review', { of }).ok).toBe(true);
      const result = (await Promise.all(w.runs))[0];
      expect(result?.ok).toBe(true);
      expectSessions(w, scenario === 'repaired' ? 2 : 1);
      expect(w.check.ran).not.toHaveBeenCalled();
      expect(board(w.store, '2')?.state).toBe('done');
      expect(result?.ok && result.value.findings).toEqual(findingsFor(scenario));
    } finally { await close(w); }
  });
});
