import { describe, expect, it, vi } from 'vitest';
import { freshStore, recordedHarness, recording } from './fixture.js';
import { startedJob as started } from './review-fixture.js';
import { answerInWorker } from './worker-answer.js';
import { SHORT_REVIEW } from '../memory/short-jobs.js';
import { originalAnswer } from './answer-request.js';
import { afterRestart, goOn, queueAfterRestart } from './restart.js';
import { emptyCheckpoint, emptyReport, type Report } from '../workers/report.js';
import { err, ok, type Result } from '../core/result.js';
import type { TaskRunner } from './tasks.js';
import type { Store } from '../memory/store.js';
import type { Assign } from './assign.js';
import { answerEvents, answerLease, answerRunner, answerStandins, fakeCompletionTree } from './model-fixture.js';
import { toolEvent } from '../evals/kit.js';
import { fakeDone } from './completion-fixture.js';

/** A fresh store with one goal in it, closed after the check. */
const onGoal = async (title: string, check: (store: Store, bus: ReturnType<typeof recording>['bus'], goal: string) => Promise<void>): Promise<void> => {
  const store = freshStore();
  const { bus } = recording(store);
  try {
    const goal = store.addGoal(title);
    if (!goal.ok) throw goal.error;
    await check(store, bus, goal.value);
  } finally { store.close(); }
};

/** An answer no worker took before a restart: the next daemon finds it queued on its own row, and a runner to start it. */
const carried = (store: Store, bus: ReturnType<typeof recording>['bus'], prompt: string, at: Parameters<ReturnType<typeof answerInWorker>>[1]): { readonly found: ReturnType<typeof afterRestart>; readonly run: ReturnType<typeof vi.fn<TaskRunner['run']>> } => {
  void answerInWorker({ store, bus, runner: { run: () => new Promise<never>(() => undefined) } })(prompt, at);
  const found = afterRestart(store, bus, '', undefined);
  expect(found.queued.map((r) => r.id)).toEqual(['1']);
  return { found, run: vi.fn<TaskRunner['run']>(() => new Promise(() => undefined)) };
};

it.each([[`Review the change.\n\n${SHORT_REVIEW} Read only the supplied evidence.`, 'review', true], [`Review the change.\n\n${SHORT_REVIEW} Read only the supplied evidence.`, 'implement', undefined], ['Review the change.', 'review', undefined]] as const)('gives a review of supplied evidence alone no tools: %s as %s', async (line, mode, textOnly) => {
  const h = recordedHarness(), { runner, acquire, compile } = answerRunner(h, answerLease(answerEvents([], () => [])));
  try {
    const id = h.store.addTask(line, mode);
    if (!id.ok) throw id.error;
    acquire.mockResolvedValue(err('no worker here')); compile.mockResolvedValue({ brief: line, refused: '' });
    await runner.run(id.value, line, mode);
    expect(acquire.mock.calls[0]?.[0].textOnly).toBe(textOnly);
  } finally { h.store.close(); }
});

describe('rejoining an original goal answer', () => {
  it.each([false, true])('resumes a failed planner with its complete original request and current steering, continued session: %s', async (continued) => {
    const h = recordedHarness();
    const goal = h.store.addGoal('Ship the uploader', 'Keep the original owner constraint.');
    const other = h.store.addGoal('Unrelated goal', 'Use a purple sidebar for the unrelated goal.');
    if (!goal.ok || !other.ok) throw new Error('goals were not filed');
    const original = 'Goal: Ship the uploader.\nDone when: uploads retry once and retain the original filename.\nConstraint: do not change the public API.\nOwner: Keep the original owner constraint.';
    const inputs: string[] = [];
    const report = emptyReport({ summary: 'Read the uploader', notes: '{"plan":["retry uploads"]}' });
    const send = answerEvents(inputs, (_input, turn) => [toolEvent('Read', { file_path: 'uploader.ts' }), turn === 1 ? { type: 'error', message: 'read refused' } : { type: 'output', output: report }]);
    const base = answerLease(send);
    const lease = { ...base, worker: { ...base.worker, ...(continued ? { resumed: 'saved-session', kept: () => ({ home: '/stand-in-home', cwd: '/stand-in', session: 'saved-session' }) } : {}) } };
    const gate = answerStandins();
    fakeCompletionTree({ cwd: '/stand-in' });
    const { runner, acquire, compile } = answerRunner(h, lease);
    try {
      expect(await answerInWorker({ ...h, runner })(original, { mode: 'investigate', goalId: goal.value, from: 'goal-tip' })).toEqual(err('read refused'));
      h.store.updateTask('1', { checkpoint: JSON.stringify(emptyCheckpoint({ goal: 'Ship the uploader', done: ['Read uploader.ts'], remaining: ['Check the retry handler'] })) });
      h.store.updateGoal(goal.value, { owner: 'Keep the original owner constraint.\nKeep exponential backoff too.' });
      h.bus.emit({ type: 'task.told', taskId: '1', text: 'Preserve filenames with spaces.' });
      expect(await runner.resume('1', 'Inspect the existing upload test first.')).toEqual(ok(report));
      expect(inputs).toHaveLength(2);
      for (const input of inputs) expect(input).toContain(original);
      expect(inputs[1]).toContain('Check the retry handler');
      expect(inputs[1]).toContain('Inspect the existing upload test first.');
      expect(inputs[1]).toContain('Keep exponential backoff too.');
      expect(inputs[1]).toContain('Preserve filenames with spaces.');
      expect(inputs[1]).not.toContain('purple sidebar');
      expect(acquire.mock.calls[1]?.[0]).toMatchObject({ answer: true, from: 'feat/reader', ...(continued ? { kept: { session: 'saved-session', cwd: '/stand-in', home: '/stand-in-home' } } : {}) });
      expect(compile).not.toHaveBeenCalled();
      expect(gate.mock.calls[0]?.[0].mode).toBe('review');
    } finally { vi.restoreAllMocks(); h.store.close(); }
  });

  // The owner, 2026-10-28 22:24: planners #2723 (g213) and #2728 had never started when the take-main restart ended them.
  it('keeps a planner no worker took and its model route after restart', () => onGoal('Plan once', async (store, bus, goalId) => {
    const at = { mode: 'investigate' as const, goalId, from: 'goal-tip' };
    const { found, run } = carried(store, bus, 'original plan evidence', at);
    const asked = answerInWorker({ store, bus, runner: { run } })('newly assembled plan evidence', at);
    const pin = vi.fn<Assign['pin']>().mockReturnValue(ok('pinned'));
    goOn(found, { store, bus, updated: [], resume: () => Promise.resolve(), ...queueAfterRestart({ runner: { run, resume: vi.fn() }, assign: { rank: () => [{ adapter: 'codex-native', model: 'gpt-6-mini' }], pin }, offers: () => [{ id: 'codex-native', models: [{ model: 'gpt-6', efforts: [] }, { model: 'gpt-6-mini', efforts: [] }] }] }, { store, bus }) });
    expect(pin.mock.calls).toEqual([]);
    expect(run.mock.calls).toEqual([['1', expect.stringContaining('original plan evidence\n\nRead only the code'), 'investigate', { answer: true, taskAt: found.queued[0]?.at, from: 'goal-tip' }]]);
    const report = emptyReport({ notes: '{"plan":[]}' });
    expect(fakeDone(store, '1', { workerId: '', report: JSON.stringify(report) }, bus)).toEqual(ok(undefined));
    expect(await asked).toEqual(ok('{"plan":[]}'));
    const rows = store.tasks();
    expect(rows.ok ? rows.value.map((r) => r.id) : rows.error).toEqual(['1']);
  }));

  // A goal check a restart carried was pinned to the cheapest model of the reviewer's route (gpt-6-luna) rather than the
  // reviewer role's own Sol model; the carried row runs the same picker on its saved writers.
  it('pins a carried goal check to the reviewer role’s model, never the cheaper tier of its route', () => onGoal('Judge after a restart', async (store, bus, goalId) => {
    const at = { mode: 'review' as const, goalId, from: 'goal-tip', writers: ['codex-native:gpt-6.1-sol'] };
    const { found, run } = carried(store, bus, 'original judgment evidence', at);
    const pin = vi.fn<Assign['pin']>().mockReturnValue(ok('pinned'));
    const roles: Assign['roles'] = () => [
      { role: 'worker', model: 'codex-native:gpt-6.1-sol', by: 'chosen for this role', why: '' },
      { role: 'reviewer', model: 'codex-native:gpt-6-sol', by: 'chosen for this role', why: '' },
    ];
    const offers = () => [{ id: 'codex-native' as const, models: ['gpt-6-luna', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-sol'].map((model) => ({ model, efforts: [] })) }];
    goOn(found, { store, bus, updated: [], resume: () => Promise.resolve(), ...queueAfterRestart({ runner: { run, resume: vi.fn() }, assign: { rank: () => [{ adapter: 'codex-native', model: 'gpt-6-sol' }], pin, roles }, offers }, { store, bus }) });
    const lastAction = 'codex-native:gpt-6-sol — configured reviewer; no writer used this model';
    await vi.waitFor(() => { expect(run).toHaveBeenCalledTimes(1); });
    expect(pin.mock.calls).toEqual([['1', 'codex-native:gpt-6-sol']]);
    expect(run.mock.calls[0]?.slice(2)).toEqual(['review', { answer: true, taskAt: found.queued[0]?.at, from: 'goal-tip', against: 'codex-native:gpt-6.1-sol', assignmentReason: lastAction }]);
    const row = store.task('1');
    expect(row.ok ? row.value?.lastAction : row.error).toBe(lastAction);
  }));

  // goal-check g143 (2026-10-28): a judge's run came back with its row still unclaimed, and the goal's next judgment waited
  // on that row forever.
  it('never awaits a request whose run already returned in this daemon, even one left unclaimed', () => onGoal('Judge twice', async (store, bus, goalId) => {
    const run = vi.fn<TaskRunner['run']>()
      .mockResolvedValueOnce(ok(emptyReport({ notes: '{"verdict":"not met"}' })))
      .mockResolvedValueOnce(ok(emptyReport({ notes: '{"verdict":"met"}' })));
    const at = { mode: 'review' as const, goalId };
    expect(await answerInWorker({ store, bus, runner: { run } })('first judgment', at)).toEqual(ok('{"verdict":"not met"}'));
    expect(await answerInWorker({ store, bus, runner: { run } })('second judgment', at)).toEqual(ok('{"verdict":"met"}'));
    expect(run.mock.calls.map(([id]) => id)).toEqual(['1', '2']);
  }));

  it('replays the original prompt and writer exclusions and lets another caller await that same replacement', () => onGoal('Keep the original judgment', async (store, bus, goalId) => {
    const at = { mode: 'review' as const, goalId, from: 'immutable-goal-tip', writers: ['writer:model'] };
    void answerInWorker({ store, bus, runner: { run: () => new Promise<never>(() => undefined) } })('original evidence', at);
    const before = originalAnswer(store, { ...at, requestId: '1' });
    if (!before.ok || before.value === undefined) throw new Error('answer was not saved');
    started(store, before.value.id);
    afterRestart(store, bus, '', undefined);
    let release: (answer: Result<Report, string>) => void = () => { throw new Error('the replacement never started'); };
    const run = vi.fn<TaskRunner['run']>(() => new Promise((resolve) => { release = resolve; }));
    const answer = answerInWorker({ store, bus, runner: { run } })('newly assembled evidence', at);
    const resumed = originalAnswer(store, { ...at, requestId: before.value.id });
    if (!resumed.ok || resumed.value === undefined) throw new Error('replacement was not linked');
    const joined = answerInWorker({ store, bus, runner: { run } })('ignored on rejoin', { ...at, requestId: before.value.id });
    const automatic = answerInWorker({ store, bus, runner: { run } })('ignored by the restarted caller', at);
    const report = emptyReport({ notes: '{"verdict":"met"}' });
    expect(fakeDone(store, resumed.value.id, { workerId: '', report: JSON.stringify(report) }, bus)).toEqual(ok(undefined));
    release(ok(report));
    expect(await answer).toEqual(ok('{"verdict":"met"}'));
    expect(await joined).toEqual(ok('{"verdict":"met"}'));
    expect(await automatic).toEqual(ok('{"verdict":"met"}'));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]).toEqual([
      resumed.value.id,
      expect.stringContaining('original evidence\n\nRead only the code'),
      'review',
      { answer: true, taskAt: resumed.value.at, from: 'immutable-goal-tip', against: 'writer:model' },
    ]);
  }));

  it('returns failed reads and refuses another goal’s request without starting a worker', async () => {
    const store = freshStore();
    const { bus } = recording(store);
    try {
      const run = vi.fn();
      const worker = answerInWorker({ store, bus, runner: { run } });
      expect(store.addGoal('First judgment goal')).toEqual(ok('g1'));
      expect(store.addGoal('Different judgment goal')).toEqual(ok('g2'));
      expect(await worker('judge', { mode: 'review', goalId: 'absent-goal' })).toEqual(err('the answer goal is unavailable'));
      vi.spyOn(store, 'tasks').mockReturnValueOnce(err(new Error('answer requests unreadable')));
      expect(await worker('judge', { mode: 'review', goalId: 'g1' })).toEqual(err('answer requests unreadable'));
      expect(await worker('judge', { mode: 'review', goalId: 'g2', requestId: 'absent' })).toEqual(err('no such answer request'));
      const filed = store.addTask('another goal', 'review', { originalRequest: 'judge g1', operation: 'answer', targetId: null, fixId: null, goalId: 'g1', repo: null, evidence: '', inputState: {} });
      if (!filed.ok) throw filed.error;
      expect(await worker('judge', { mode: 'review', goalId: 'g2', requestId: filed.value })).toEqual(err('the answer request belongs to a different caller'));
      expect(run).not.toHaveBeenCalled();
    } finally { store.close(); }
  });

  it('replays the interrupted input but refuses its answer as a verdict on a newer goal commit', async () => {
    const store = freshStore();
    const { bus } = recording(store);
    try {
      const goal = store.addGoal('Keep the original goal commit');
      if (!goal.ok) throw goal.error;
      const worker = answerInWorker({ store, bus, runner: { run: () => new Promise<never>(() => undefined) } });
      void worker('original goal evidence', { mode: 'review', goalId: goal.value, from: 'original-tip' });
      started(store, '1');
      afterRestart(store, bus, '', undefined);
      const run = vi.fn(() => Promise.resolve(ok(emptyReport({ notes: '{"verdict":"met"}' }))));
      const result = await answerInWorker({ store, bus, runner: { run } })('new goal evidence', { mode: 'review', goalId: goal.value, from: 'new-tip' });
      expect(result).toEqual(err('the answer read an earlier state of this work; ask again for the current commit'));
      const replay = store.task('2');
      if (!replay.ok || replay.value === null) throw new Error('the replay child was not filed');
      expect(run.mock.calls[0]).toEqual(['2', expect.stringContaining('original goal evidence'), 'review', { answer: true, taskAt: replay.value.at, from: 'original-tip' }]);
    } finally { store.close(); }
  });
});
