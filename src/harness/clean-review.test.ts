import { afterEach, describe, expect, it, vi } from 'vitest';
import { SHORT_REVIEW } from '../memory/short-jobs.js';
import { fakeDone } from './completion-fixture.js';
import { emptyReport } from '../workers/report.js';
import { fileReviewTask, reviewerAsk } from './review-session.js';
import { replayFindings } from './review-recovery.js';
import { sameInput } from './reviewer-answer.js';
import { createReview, fixesOf } from './review.js';
import { findingsOf } from './findings.js';
import type { SessionTeller } from './tell-card.js';
import { DEFAULT_CONFIG } from '../core/config.js';
import { createBus } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { judgeSaying } from './fixture.js';
import { commitFiles } from '../workers/fixture.js';
import { board, git, readyTask } from './task-fixture.js';
import { captureReviewInput, cleanReviewCheck, fileCapturedReview, referenceReviewInput, reviewCheckCurrent, sessionReviewInput, type CheckFinding } from './clean-review.js';
import * as proof from './prove.js';
import * as decisions from './decided.js';
import * as results from './results.js';
import * as sizing from './review-size.js';
import { executedReviewCheck } from './review-fixture.js';
import { pausedOutcome } from './legs.js';

const REVIEWER = 'review-cli:model-b';
const passed = { by: REVIEWER, proof: { claim: { path: 'src/m.mjs', line: 1, claim: 'behaviour', suggestion: '' }, verdict: 'passed', test: { n: 1, file: 'proof/check.mjs', content: 'assert.equal(half(4), 2)', run: 'node proof/check.mjs' }, evidence: 'one assertion passed' } } as const;
const RAN_NOTHING = ['independent check execution unknown: proof/check.mjs ran zero test cases', 'Error: No test suite found in file proof/check.mjs'];
const REFUSED = {
  missing: 'the independent clean check could not be written — the reviewer left no valid check in its answer',
  unloaded: `the independent clean check gave no proof — ${RAN_NOTHING.join(' · ')}`,
  failed: '',
  'other-reviewer': 'the independent clean check did not run on the captured reviewer route',
} as const;
afterEach(() => { vi.restoreAllMocks(); });
const world = async (files: Readonly<Record<string, string>> = { 'src/m.mjs': 'export const half = n => n / 2;\n' }) => {
  const r = await readyTask();
  await commitFiles(r.path, files, 'add behaviour');
  r.store.updateTask(r.id, { mode: 'implement', adapter: 'writer-cli', model: 'model-a' });
  const row = board(r.store, r.id);
  if (row === undefined) throw new Error('missing task');
  const d = { store: r.store, bus: createBus(), repo: r.repo };
  const input = captureReviewInput(d, row), head = git(r.path, ['rev-parse', 'HEAD']).trim();
  const at = { input, head, by: REVIEWER, row, job: { folder: r.repo, config: () => ({ ...DEFAULT_CONFIG, ownCalls: { [r.repo]: 'off' } }) } };
  return { ...r, d, at };
};

type World = Awaited<ReturnType<typeof world>>;
const loopOn = (w: World, extra: Partial<Parameters<typeof createReview>[0]> = {}) => createReview({ ...w.d, start: () => undefined, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => REVIEWER, ...extra });
const finishWriter = (w: World): void => { w.d.bus.emit({ type: 'task.done', taskId: w.id, summary: 'done', confidence: 1, workerId: 'writer', kept: { facts: 0, decisions: 0 }, branch: w.at.row.branch ?? '', firstDone: false, reviewOf: null }); };
const pendingReview = (w: World, extra: Parameters<typeof loopOn>[1]) => {
  const landed = Promise.withResolvers<undefined>();
  const loop = loopOn(w, { ...extra, settled: () => { landed.resolve(undefined); } });
  return { loop, finish: (): Promise<undefined> => { finishWriter(w); return landed.promise; } };
};
const finishReview = (w: World, reference = true): void => {
  const made = w.store.addTask('read the change', 'review');
  if (!made.ok) throw made.error;
  expect(fakeDone(w.store, made.value, { reviewOf: w.id, base: w.at.head, adapter: 'review-cli', model: 'model-b', report: JSON.stringify(emptyReport({ summary: 'read the change', findings: [] })) }).ok).toBe(true);
  if (reference) referenceReviewInput(w.d, w.id, made.value, { key: w.at.input, price: { ms: 0, costUsd: 0, tokens: 0 } });
  w.d.bus.emit({ type: 'task.done', taskId: made.value, reviewOf: w.id, summary: 'read the change', confidence: 1, workerId: 'reviewer', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false });
};
const mockProof = (answer: () => Awaited<ReturnType<typeof proof.proveClean>>) => vi.spyOn(proof, 'proveClean').mockImplementation(() => Promise.resolve(answer()));
const eventsDuring = (w: World, types: readonly string[]): string[] => {
  const seen: string[] = [];
  w.d.bus.subscribe((e) => { if (types.includes(e.type)) seen.push(e.type); });
  return seen;
};
/** The finding a check that ran and failed came back as, or null for a receipt, prose-only work or a refusal. */
const foundBy = (checked: Awaited<ReturnType<typeof cleanReviewCheck>>): CheckFinding | null => (checked.ok && typeof checked.value === 'object' && checked.value !== null && !('unproven' in checked.value) ? checked.value : null);
/** What the reviewed row is told, as it is told. */
const rowAlerts = (w: World): string[] => {
  const said: string[] = [];
  w.d.bus.subscribe((e) => { if (e.type === 'task.alert' && e.taskId === w.id) said.push(e.detail); });
  return said;
};
const stopWhen = async(loop: ReturnType<typeof createReview>, entered: Promise<undefined>): Promise<void> => { await entered; loop.stop(); };
const heldCheck = async (w: World, ran: { readonly mock: { readonly calls: readonly unknown[] } }, calls: number): Promise<void> => {
  expect((await cleanReviewCheck(w.d, w.at)).ok).toBe(false);
  expect(ran.mock.calls).toHaveLength(calls);
};

describe('executed independent evidence before a clean review', () => {
  it.each([
    { depth: 'low', why: 'spend allowance unavailable: native usage is incomplete' },
    { depth: 'high', why: '— held by its request’s allowance: 3.5M tokens; its work is kept' },
  ] as const)('$depth review refused by spend ends once without a fallback session', async ({ depth, why }) => {
    const w = await world(), said = rowAlerts(w);
    vi.spyOn(sizing, 'depthOf').mockResolvedValue(depth === 'low' ? 'one-call' : 'session');
    const ran = vi.spyOn(proof, 'proveClean'), start = vi.fn((id: string) => {
      w.store.updateTask(id, { state: 'paused', summary: pausedOutcome(why) });
      for (let n = 0; n < 2; n += 1) w.d.bus.emit({ type: 'task.paused', taskId: id, why, lift: `/resume ${id}` });
    });
    const { loop, finish } = pendingReview(w, { start, effort: () => depth, config: () => ({ ...DEFAULT_CONFIG, dials: { [w.repo]: 'full-auto' } }) });
    try {
      await finish();
      expect(start).toHaveBeenCalledTimes(1); expect(ran).not.toHaveBeenCalled();
      expect(loop.reviewing(w.id)).toBe(false);
      expect(board(w.store, w.id)?.review?.state).toBe('failed');
      expect(said.filter((line) => line.includes('review refused:'))).toHaveLength(1);
      expect(said.some((line) => line.includes('review waits'))).toBe(false);
      expect(board(w.store, w.id)?.lastAction).toContain(why);
      const reviewer = board(w.store, start.mock.calls[0]?.[0] ?? '');
      expect(reviewer).toMatchObject({ state: 'paused', summary: pausedOutcome(why), workerId: null });
    } finally { loop.stop(); w.store.close(); }
  });
  it.each([
    { depth: 'low', place: 'typed' }, { depth: 'low', place: 'summary' }, { depth: 'low', place: 'earlier' },
    { depth: 'high', place: 'typed' }, { depth: 'high', place: 'summary' }, { depth: 'high', place: 'earlier' },
  ] as const)('$depth / $place: one verdict session supplies the one executed check and its bound receipt', async ({ depth, place }) => {
    const w = await world({ 'src/m.cjs': 'exports.half = n => n / 2;\n', 'src/m.test.cjs': 'require("./m.cjs");\n' });
    const check = executedReviewCheck("assert.equal(require('../src/m.cjs').half(6), 3);");
    const start = vi.fn((id: string) => {
      if (place === 'earlier') expect(w.store.appendEvent({ type: 'worker.text', taskId: id, workerId: 'reviewer', text: check.answer, seq: w.store.lastSeq() + 1, at: Date.now(), repo: w.repo }).ok).toBe(true);
      const report = emptyReport({ summary: place === 'summary' ? check.answer : 'Read the change', notes: place === 'earlier' ? 'The JSON is in my previous message.' : '', findings: [], ...(place === 'typed' ? { review_check: check.check } : {}) });
      expect(fakeDone(w.store, id, { base: w.at.head, adapter: 'review-cli', model: 'model-b', report: JSON.stringify(report) }, w.d.bus).ok).toBe(true);
    });
    let receipt = '';
    w.d.bus.subscribe((e) => { if (e.type === 'task.reviewed') receipt = e.checkReceipt ?? ''; });
    const { loop, finish } = pendingReview(w, { start, effort: () => depth });
    try {
      await finish();
      expect(board(w.store, w.id)?.review?.state).toBe('reviewed');
      expect(start).toHaveBeenCalledTimes(1);
      expect(check.ran).toHaveBeenCalledTimes(1);
      expect(reviewCheckCurrent(w.store, receipt, w.at.head, REVIEWER)).toBe(true);
      expect(reviewCheckCurrent(w.store, receipt, 'changed-head', REVIEWER)).toBe(false);
      const reviewId = start.mock.calls[0]?.[0] ?? '', prompt = board(w.store, reviewId)?.brief ?? '';
      expect(prompt).toContain('in the form callers really send it');
      expect(prompt).toContain('Do not write into the reviewed checkout');
      if (depth === 'low') {
        expect(prompt).toContain('exports.half = n => n / 2;');
        expect(prompt.split(w.at.row.brief)).toHaveLength(2);
      }
    } finally { loop.stop(); w.store.close(); }
  });

  it('keeps the input as pricing metadata before dispatch and reuses one exact passing receipt', async () => {
    const w = await world(), ran = vi.spyOn(proof, 'proveClean').mockResolvedValue(passed);
    try {
      referenceReviewInput(w.d, w.id, 'review-1', { key: w.at.input, price: { ms: 1, costUsd: 0, tokens: 1 } });
      expect(sessionReviewInput(w.store, w.id, 'review-1')).toBe(w.at.input);
      expect(w.store.events(w.id, 100, ['task.alert'])).toMatchObject({ value: [] });
      const first = await cleanReviewCheck(w.d, w.at);
      expect(first.ok).toBe(true);
      expect(first.ok && first.value).toEqual(expect.any(String));
      expect(await cleanReviewCheck(w.d, w.at)).toEqual(first);
      expect(ran).toHaveBeenCalledTimes(1);
      if (!first.ok || typeof first.value !== 'string') throw new Error('no check receipt');
      expect(reviewCheckCurrent(w.store, first.value, w.at.head, REVIEWER)).toBe(true);
      expect(reviewCheckCurrent(w.store, first.value, 'different-head', REVIEWER)).toBe(false);
      expect(reviewCheckCurrent(w.store, first.value, w.at.head, 'review-cli:model-c')).toBe(false);
    } finally { w.store.close(); }
  });

  // Decision 27 (2026-11-16): a check that ran and failed is the review's must-fix on the checked code. One not written,
  // not run or run elsewhere is Briefy's own proof missing: a note, and the clean answer stands (go-http, 2026-12-05).
  it.each(['missing', 'unloaded', 'failed', 'other-reviewer'] as const)('keeps a clean answer with %s check evidence', async (kind) => {
    const w = await world();
    const result = kind === 'missing' ? { by: REVIEWER, proof: null } : { ...passed, by: kind === 'other-reviewer' ? 'review-cli:model-c' : REVIEWER, proof: { ...passed.proof, ...(kind === 'unloaded' ? { evidence: `${RAN_NOTHING.join('\n')}\n` } : {}), verdict: kind === 'failed' ? 'shown' as const : kind === 'unloaded' ? 'unloaded' as const : 'passed' as const } };
    vi.spyOn(proof, 'proveClean').mockResolvedValue(result);
    try {
      const checked = await cleanReviewCheck(w.d, w.at);
      expect(checked).toEqual(kind === 'failed' ? expect.objectContaining({ ok: true }) : { ok: true, value: { unproven: REFUSED[kind] } });
      if (kind === 'failed') {
        expect(foundBy(checked)).toMatchObject({ path: 'src/m.mjs', line: 1, severity: 'must-fix' });
        expect(foundBy(checked)?.claim).toContain(passed.proof.evidence);
      }
    } finally { w.store.close(); }
  });

  it('refuses a failed decision ledger read instead of capturing an empty ledger', async () => {
    const w = await world();
    vi.spyOn(w.store, 'byKind').mockReturnValue(err(new Error('decision ledger unavailable')));
    const ran = vi.spyOn(proof, 'proveClean').mockResolvedValue(passed);
    try {
      expect(() => captureReviewInput(w.d, w.at.row)).toThrow('decision ledger unavailable');
      await heldCheck(w, ran, 0);
    } finally { w.store.close(); }
  });

  it('visibly holds automatic review on ledger failure before any paid call', async () => {
    const w = await world(), finished = Promise.withResolvers<undefined>();
    const { judge, asked } = judgeSaying({ depth: 'none' });
    const depth = vi.spyOn(sizing, 'depthOf').mockResolvedValue('none');
    const ask = vi.fn(() => Promise.resolve(ok('{"findings":[]}'))), start = vi.fn();
    const alerts: string[] = [];
    w.d.bus.subscribe((event) => { if (event.type === 'task.alert') alerts.push(event.detail); });
    vi.spyOn(w.store, 'byKind').mockReturnValue(err(new Error('ledger read failed')));
    const loop = createReview({ ...w.d, judge, start, rungs: () => [{ name: REVIEWER, ask }], saved: 'on', save: () => Promise.resolve(), reviewerFor: () => REVIEWER, settled: () => { finished.resolve(undefined); } });
    try {
      finishWriter(w);
      await finished.promise;
      await loop.drain();
      expect(asked.depth).toEqual([]);
      expect(depth).not.toHaveBeenCalled();
      expect(ask).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
      expect(board(w.store, w.id)?.review?.state).toBe('failed');
      expect(alerts.some((line) => line.includes('decision ledger unavailable: ledger read failed'))).toBe(true);
      expect(fileCapturedReview({ ...w.d, start }, 'read it', 'review', { of: w.at.row })).toEqual(err('decision ledger unavailable: ledger read failed'));
    } finally { loop.stop(); w.store.close(); }
  });

  it.each(['changed', 'failed-read'] as const)('holds a paid clean check whose decision basis is %s during execution', async (kind) => {
    const w = await world();
    const ran = mockProof(() => {
      if (kind === 'failed-read') vi.spyOn(w.store, 'byKind').mockReturnValue(err(new Error('decision ledger unavailable')));
      else expect(w.store.insertMemory({ kind: 'decision', text: 'preserve half over remove half', why: '2 checks passed instead of 0', repo: w.repo }).ok).toBe(true);
      return passed;
    });
    try {
      await heldCheck(w, ran, 1);
    } finally { w.store.close(); }
  });

  it('refuses missing input, steering changed during execution, and a stale reviewed head', async () => {
    const w = await world();
    const ran = mockProof(() => {
      expect(w.store.appendEvent({ type: 'task.told', taskId: w.id, text: 'preserve the other case', seq: w.store.lastSeq() + 1, at: Date.now(), repo: w.repo }).ok).toBe(true);
      return passed;
    });
    try {
      expect((await cleanReviewCheck(w.d, { ...w.at, input: 'missing' })).ok).toBe(false);
      expect(ran).toHaveBeenCalledTimes(0);
      expect((await cleanReviewCheck(w.d, { ...w.at, head: '0'.repeat(40) })).ok).toBe(false);
      expect(ran).toHaveBeenCalledTimes(0);
      await heldCheck(w, ran, 1);
    } finally { w.store.close(); }
  });
});


describe('clean verdict admission', () => {
  it.each(['passed', 'missing-input', 'missing-check', 'steered'] as const)('%s: publishes only the evidence the clean check allows', async (kind) => {
    const w = await world();
    const ran = mockProof(() => {
      if (kind === 'steered') w.store.appendEvent({ type: 'task.told', taskId: w.id, text: 'also preserve empty inputs', seq: w.store.lastSeq() + 1, at: Date.now(), repo: w.repo });
      return kind === 'missing-check' ? { by: REVIEWER, proof: null } : passed;
    });
    const published = Promise.withResolvers<undefined>();
    const reviewed = published.promise;
    const loop = loopOn(w, { settled: () => { published.resolve(undefined); } });
    try {
      finishReview(w, kind !== 'missing-input');
      await reviewed;
      await loop.drain();
      expect(board(w.store, w.id)?.review?.state === 'reviewed').toBe(kind === 'passed' || kind === 'missing-check');
      expect(ran).toHaveBeenCalledTimes(kind === 'missing-input' ? 0 : 1);
    } finally { loop.stop(); w.store.close(); }
  });

  it.each(['before-check', 'during-check'] as const)('starts no late check or verdict when stopped %s', async (when) => {
    const w = await world(), entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>();
    const cited = vi.spyOn(decisions, 'taskRevertedDecisions').mockImplementation(async () => {
      if (when === 'before-check') { entered.resolve(undefined); await release.promise; }
      return [];
    });
    const ran = vi.spyOn(proof, 'proveClean').mockImplementation(async () => {
      if (when === 'during-check') { entered.resolve(undefined); await release.promise; }
      return passed;
    });
    const events = eventsDuring(w, ['task.reviewed']);
    const loop = loopOn(w);
    try {
      finishReview(w);
      await stopWhen(loop, entered.promise);
      release.resolve(undefined);
      await loop.drain();
      expect(ran).toHaveBeenCalledTimes(when === 'before-check' ? 0 : 1);
      expect(events).toEqual([]);
      expect(board(w.store, w.id)?.review?.state).not.toBe('reviewed');
    } finally { release.resolve(undefined); loop.stop(); cited.mockRestore(); w.store.close(); }
  });

  it('publishes no stale-review failure when stopped during the final branch read', async () => {
    const w = await world(), entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>();
    vi.spyOn(proof, 'proveClean').mockResolvedValue(passed);
    const run = results.git;
    let reads = 0;
    const read = vi.spyOn(results, 'git').mockImplementation(async (cwd, args) => {
      if (args[0] === 'rev-parse' && args[1] === w.at.row.branch && ++reads === 2) {
        entered.resolve(undefined);
        await release.promise;
        return { ok: true, value: '0'.repeat(40) };
      }
      return run(cwd, args);
    });
    const events = eventsDuring(w, ['task.reviewed', 'task.alert']);
    const loop = loopOn(w);
    try {
      finishReview(w);
      await stopWhen(loop, entered.promise);
      const before = board(w.store, w.id);
      release.resolve(undefined);
      await loop.drain();
      expect(reads).toBe(2);
      expect(board(w.store, w.id)).toEqual(before);
      expect(events).toEqual([]);
    } finally { release.resolve(undefined); loop.stop(); read.mockRestore(); w.store.close(); }
  });

  it('checks cancellation again at the actual proof-writer call boundary', async () => {
    const ask = vi.fn(() => Promise.resolve({ ok: true, value: '{"tests":[]}' } as const));
    const result = await reviewerAsk({ folder: '/repo', config: () => ({ ...DEFAULT_CONFIG, ownCalls: { '/repo': 'off' } }), current: () => false }, { name: REVIEWER, ask }, 'prepared proof prompt', 1);
    expect(result).toEqual({ ok: false, error: 'the review loop is stopped' });
    expect(ask).toHaveBeenCalledTimes(0);
  });

  it('recovers the captured input and refuses mixing saved review parts from different inputs', async () => {
    const w = await world();
    try {
      const rows = [w.at.input, 'another-input'].map((reviewInput) => {
        const made = fileReviewTask({ ...w.d, start: () => undefined }, `read these files\n\n${SHORT_REVIEW} Return findings.`, 'review', { of: w.at.row, persist: true, inputState: { reviewInput, head: w.at.head } });
        if (!made.ok) throw new Error(made.error);
        expect(fakeDone(w.store, made.value, { adapter: 'review-cli', model: 'model-b', report: JSON.stringify(emptyReport({ summary: 'read', notes: '{"findings":[]}' })) }).ok).toBe(true);
        const row = board(w.store, made.value);
        if (row?.shortRequest === undefined) throw new Error('missing saved review');
        return row;
      });
      const first = rows[0], second = rows[1];
      if (first?.shortRequest === undefined || second?.shortRequest === undefined) throw new Error('missing review request');
      expect(sameInput(first.shortRequest, second.shortRequest)).toBe(false);
      const job = { ...w.at.job, wrote: 'writer-cli:model-a', session: { ...w.d, start: () => undefined, reviewerFor: () => REVIEWER } };
      const replayed = await replayFindings(job, [first]);
      expect(replayed, JSON.stringify(replayed)).toMatchObject({ ok: true, value: { findings: [], reviewInput: w.at.input, by: REVIEWER } });
      expect((await replayFindings(job, rows)).ok).toBe(false);
    } finally { w.store.close(); }
  });

  it('retains accepted checks and their captured input while bounding unrelated receipts', async () => {
    const w = await world();
    vi.spyOn(proof, 'proveClean').mockResolvedValue(passed);
    try {
      const checked = await cleanReviewCheck(w.d, w.at);
      if (!checked.ok || typeof checked.value !== 'string') throw new Error('missing executed check');
      expect(w.store.appendEvent({ type: 'task.reviewed', taskId: w.id, reviewTaskId: '', adapter: REVIEWER, blockers: 0, blocking: 0, fixTaskId: '', findings: [], checkReceipt: checked.value, seq: w.store.lastSeq() + 1, repo: w.repo, at: Date.now() }).ok).toBe(true);
      for (let n = 0; n < 2001; n += 1) expect(w.store.keepReceipt({ key: `unrelated:${String(n)}`, name: 'test', repo: w.repo, head: '', tree: '', at: Date.now() + n, body: '{}' }).ok).toBe(true);
      expect(reviewCheckCurrent(w.store, checked.value, w.at.head, REVIEWER)).toBe(true);
      expect(w.store.findReceipt(w.at.input)).toMatchObject({ ok: true, value: { name: 'review-input' } });
      expect(w.store.findReceipt('unrelated:0')).toEqual({ ok: true, value: null });
    } finally { w.store.close(); }
  });

  it.each(['missing', 'unreadable'] as const)('says a %s check on the reviewed row, and the loop drains', async (kind) => {
    const w = await world(), landed = Promise.withResolvers<undefined>();
    const said = rowAlerts(w);
    const published = eventsDuring(w, ['task.reviewed']);
    if (kind === 'unreadable') {
      const events = w.store.events.bind(w.store);
      vi.spyOn(w.store, 'events').mockImplementation((...args) => args[2]?.includes('worker.text') === true ? err(new Error('review text unavailable')) : events(...args));
    }
    const start = vi.fn();
    const loop = loopOn(w, { start, config: () => ({ ...DEFAULT_CONFIG, ownCalls: { [w.repo]: 'on' } }), settled: () => { landed.resolve(undefined); } });
    try {
      finishReview(w);
      await landed.promise;
      await expect(loop.drain()).resolves.toBeUndefined();
      if (kind === 'missing') expect(said.filter((line) => line.includes("Briefy's own extra test proved nothing"))).toEqual([expect.stringContaining('the reviewer left no valid check in its answer')]);
      else expect(said.filter((line) => line.includes('did not read the change'))).toEqual([expect.stringContaining('the review check could not be read — review text unavailable')]);
      expect(published).toEqual(kind === 'missing' ? ['task.reviewed'] : []);
      expect(board(w.store, w.id)?.review?.state).toBe(kind === 'missing' ? 'reviewed' : 'failed');
      expect(start).not.toHaveBeenCalled();
    } finally { loop.stop(); w.store.close(); }
  });

  // Decision 27: a check that ran and failed went the refusal's way to "nothing was read", and the worker never heard.
  it('sends a check that ran and failed into the writer’s session as one must-fix, never as nothing read', async () => {
    const w = await world();
    const said = rowAlerts(w), output = 'AssertionError: expected 2 to equal 3';
    mockProof(() => ({ ...passed, proof: { ...passed.proof, verdict: 'shown', evidence: output } }));
    const runner = { whenIdle: vi.fn(() => Promise.resolve(undefined)), tell: vi.fn<SessionTeller['tell']>(() => ok('queued')), resume: vi.fn<SessionTeller['resume']>(() => Promise.resolve(ok(emptyReport()))), reopens: vi.fn(() => null), giveBack: vi.fn() };
    const loop = loopOn(w, { runner });
    try {
      finishReview(w);
      await vi.waitFor(() => { expect(runner.resume).toHaveBeenCalledTimes(1); }, { timeout: 10_000 });
      await loop.drain();
      const found = findingsOf(w.store, w.id);
      expect(found).toMatchObject([{ path: 'src/m.mjs', line: 1, severity: 'must-fix' }]);
      expect(runner.tell).toHaveBeenCalledExactlyOnceWith(w.id, expect.stringContaining(output), 'briefy');
      expect(String(runner.tell.mock.calls[0]?.[1])).toContain(passed.proof.test.content);
      expect(said.filter((line) => line.includes('did not read the change'))).toEqual([]);
      expect([fixesOf(w.store, w.id).length, board(w.store, w.id)?.review?.blocking]).toEqual([0, 1]);
    } finally { loop.stop(); w.store.close(); }
  });
});
