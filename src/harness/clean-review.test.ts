import { afterEach, describe, expect, it, vi } from 'vitest';
import { SHORT_REVIEW } from '../memory/short-jobs.js';
import { fakeDone } from './completion-fixture.js';
import { emptyReport } from '../workers/report.js';
import { fileReviewTask, reviewerAsk } from './review-session.js';
import { replayFindings } from './review-recovery.js';
import { sameInput } from './reviewer-answer.js';
import { createReview } from './review.js';
import { DEFAULT_CONFIG } from '../core/config.js';
import { createBus } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { judgeSaying } from './fixture.js';
import { commitFiles } from '../workers/fixture.js';
import { board, git, readyTask } from './task-fixture.js';
import { captureReviewInput, fileCapturedReview, referenceReviewInput, sessionReviewInput } from './clean-review.js';
import * as decisions from './decided.js';
import * as results from './results.js';
import * as sizing from './review-size.js';
import { pausedOutcome } from './legs.js';

const REVIEWER = 'review-cli:model-b';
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
const eventsDuring = (w: World, types: readonly string[]): string[] => {
  const seen: string[] = [];
  w.d.bus.subscribe((e) => { if (types.includes(e.type)) seen.push(e.type); });
  return seen;
};
/** What the reviewed row is told, as it is told. */
const rowAlerts = (w: World): string[] => {
  const said: string[] = [];
  w.d.bus.subscribe((e) => { if (e.type === 'task.alert' && e.taskId === w.id) said.push(e.detail); });
  return said;
};
const stopWhen = async(loop: ReturnType<typeof createReview>, entered: Promise<undefined>): Promise<void> => { await entered; loop.stop(); };

describe('the input a review is bound to', () => {
  it.each([
    { depth: 'low', why: 'spend allowance unavailable: native usage is incomplete' },
    { depth: 'high', why: '— held by its request’s allowance: 3.5M tokens; its work is kept' },
  ] as const)('$depth review refused by spend ends once without a fallback session', async ({ depth, why }) => {
    const w = await world(), said = rowAlerts(w);
    vi.spyOn(sizing, 'depthOf').mockResolvedValue(depth === 'low' ? 'one-call' : 'session');
    const start = vi.fn((id: string) => {
      w.store.updateTask(id, { state: 'paused', summary: pausedOutcome(why) });
      for (let n = 0; n < 2; n += 1) w.d.bus.emit({ type: 'task.paused', taskId: id, why, lift: `/resume ${id}` });
    });
    const { loop, finish } = pendingReview(w, { start, effort: () => depth, config: () => ({ ...DEFAULT_CONFIG, dials: { [w.repo]: 'full-auto' } }) });
    try {
      await finish();
      expect(start).toHaveBeenCalledTimes(1);
      expect(loop.reviewing(w.id)).toBe(false);
      expect(board(w.store, w.id)?.review?.state).toBe('failed');
      expect(said.filter((line) => line.includes('review refused:'))).toHaveLength(1);
      expect(said.some((line) => line.includes('review waits'))).toBe(false);
      expect(board(w.store, w.id)?.lastAction).toContain(why);
      const reviewer = board(w.store, start.mock.calls[0]?.[0] ?? '');
      expect(reviewer).toMatchObject({ state: 'paused', summary: pausedOutcome(why), workerId: null });
    } finally { loop.stop(); w.store.close(); }
  });
  it('keeps the input as pricing metadata before dispatch, one receipt for the same input', async () => {
    const w = await world();
    try {
      referenceReviewInput(w.d, w.id, 'review-1', { key: w.at.input, price: { ms: 1, costUsd: 0, tokens: 1 } });
      expect(sessionReviewInput(w.store, w.id, 'review-1')).toBe(w.at.input);
      expect(w.store.events(w.id, 100, ['task.alert'])).toMatchObject({ value: [] });
      expect(captureReviewInput(w.d, w.at.row)).toBe(w.at.input);
    } finally { w.store.close(); }
  });

  it('refuses a failed decision ledger read instead of capturing an empty ledger', async () => {
    const w = await world();
    vi.spyOn(w.store, 'byKind').mockReturnValue(err(new Error('decision ledger unavailable')));
    try {
      expect(() => captureReviewInput(w.d, w.at.row)).toThrow('decision ledger unavailable');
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

});


describe('clean verdict admission', () => {
  it.each(['current', 'missing-input', 'steered'] as const)('%s: publishes a verdict only while its captured input is current', async (kind) => {
    const w = await world();
    const read = vi.spyOn(decisions, 'taskRevertedDecisions').mockImplementation(() => {
      if (kind === 'steered') w.store.appendEvent({ type: 'task.told', taskId: w.id, text: 'also preserve empty inputs', seq: w.store.lastSeq() + 1, at: Date.now(), repo: w.repo });
      return Promise.resolve([]);
    });
    const published = Promise.withResolvers<undefined>();
    const reviewed = published.promise;
    const loop = loopOn(w, { settled: () => { published.resolve(undefined); } });
    try {
      finishReview(w, kind !== 'missing-input');
      await reviewed;
      await loop.drain();
      expect(board(w.store, w.id)?.review?.state === 'reviewed').toBe(kind === 'current');
      expect(read).toHaveBeenCalledTimes(kind === 'missing-input' ? 0 : 1);
    } finally { loop.stop(); w.store.close(); }
  });

  it('starts no late verdict when stopped during the decision read', async () => {
    const w = await world(), entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>();
    const cited = vi.spyOn(decisions, 'taskRevertedDecisions').mockImplementation(async () => {
      entered.resolve(undefined);
      await release.promise;
      return [];
    });
    const events = eventsDuring(w, ['task.reviewed']);
    const loop = loopOn(w);
    try {
      finishReview(w);
      await stopWhen(loop, entered.promise);
      release.resolve(undefined);
      await loop.drain();
      expect(cited).toHaveBeenCalledTimes(1);
      expect(events).toEqual([]);
      expect(board(w.store, w.id)?.review?.state).not.toBe('reviewed');
    } finally { release.resolve(undefined); loop.stop(); cited.mockRestore(); w.store.close(); }
  });

  it('publishes no stale-review failure when stopped during the final branch read', async () => {
    const w = await world(), entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>();
    let decided = false;
    vi.spyOn(decisions, 'taskRevertedDecisions').mockImplementation(() => { decided = true; return Promise.resolve([]); });
    const run = results.git;
    let reads = 0;
    const read = vi.spyOn(results, 'git').mockImplementation(async (cwd, args) => {
      if (decided && args[0] === 'rev-parse' && args[1] === w.at.row.branch && ++reads === 1) {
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
      expect(reads).toBe(1);
      expect(board(w.store, w.id)).toEqual(before);
      expect(events).toEqual([]);
    } finally { release.resolve(undefined); loop.stop(); read.mockRestore(); w.store.close(); }
  });

  it('checks cancellation again at the actual reviewer call boundary', async () => {
    const ask = vi.fn(() => Promise.resolve({ ok: true, value: '{"findings":[]}' } as const));
    const result = await reviewerAsk({ folder: '/repo', config: () => ({ ...DEFAULT_CONFIG, ownCalls: { '/repo': 'off' } }), current: () => false }, { name: REVIEWER, ask }, 'prepared review prompt', 1);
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
});
