import { leftOut } from '../core/left-out.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BY_A_RESTART, CORRECTION_HELD, FOR_AN_UPDATE } from '../core/words.js';
import { err } from '../core/result.js';
import { KILL } from '../core/budgets.js';
import type { TaskRow } from '../memory/store.js';
import { BY_YOU } from '../tools/types.js';
import * as legs from './legs.js';
import * as spend from './spend.js';
import { heldByTheDay } from './park.js';
import { standInLeg, withRetryOwner, withRetryTask } from './retry-fixture.js';
import { answering, bootHarness, judgeSaying } from './fixture.js';
import { loadedRefusals, keepRefusals, grantRefusal, clearRefusal, recoverRetryAttempt, settledCarry, startupCorrection, beginRetryDispatch, prepareRetryAdmission, retryDispatchHold } from './retry-limits.js';
import { answerEvents, answerLease, answerRunner, answerStandins, fakeCompletionTree } from './model-fixture.js';
import * as workerAnswer from './worker-answer.js';
import { emptyCheckpoint, emptyReport } from '../workers/report.js';
import { answerInWorker } from './worker-answer.js';
import { afterRefusal, type Refused } from './recourse.js';
import { createTaskRunner } from './tasks.js';

const failed = 'worker produced no events in 300s; cause unknown';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const startupHarness = () => {
  const h = bootHarness(), inputs: string[] = [];
  answerStandins();
  const lease = answerLease(answerEvents(inputs, () => [{ type: 'error', message: failed }]));
  const harness = answerRunner(h, lease);
  const options = { ...harness.options, assign: { ...harness.options.assign, rank: () => [{ adapter: lease.adapter, model: 'first' }, { adapter: lease.adapter, model: 'second' }] } };
  return { h, inputs, options, runner: createTaskRunner(options) };
};


const chargedThenCleared = (h: ReturnType<typeof bootHarness>, state: ReturnType<typeof loadedRefusals>): void => {
  grantRefusal(h, { taskId: '1' }, state, { retries: 1 });
  clearRefusal(h, { taskId: '1' }, state);
};
const withHeldRetryOwner = (h: ReturnType<typeof bootHarness>, work: () => void): ReturnType<typeof withRetryOwner> =>
  withRetryOwner(h.store, '1', () => {
    expect(retryDispatchHold(h.store, '1')).toBe(CORRECTION_HELD);
    work();
  });
/** The task's row as it stands. */
const rowNow = (h: ReturnType<typeof bootHarness>): TaskRow => {
  const read = h.store.task('1');
  if (!read.ok || read.value === null) throw new Error('missing task row');
  return read.value;
};
/** The row a run left paused as `why` says — its summary as `summary` says, if given — as the resume that follows reads it. */
const pausedRow = (h: ReturnType<typeof bootHarness>, why: string, summary?: string): TaskRow => {
  expect(h.store.updateTask('1', { state: 'paused', ...(summary === undefined ? {} : { summary }) }).ok).toBe(true);
  expect(h.store.appendEvent({ type: 'task.paused', taskId: '1', why, lift: '/resume 1', repo: '', at: Date.now(), seq: h.store.lastSeq() + 1 }).ok).toBe(true);
  return rowNow(h);
};
/** A run that charged a correction and sent it to its worker, then ended; `sent`: the words the charge kept, if any. */
const correctionSent = (h: ReturnType<typeof bootHarness>, kept: { readonly sent?: string } = { sent: 'name the file' }): ReturnType<typeof withRetryOwner> =>
  withRetryOwner(h.store, '1', (l) => {
    keepRefusals(h, { taskId: '1' }, l, { refused: 'failure', status: 'failed' });
    grantRefusal(h, { taskId: '1' }, l, { retries: 1, ...kept });
    expect(beginRetryDispatch(h.store, '1')).toBe('');
  });
const admitted = (h: ReturnType<typeof bootHarness>, recovery: TaskRow): string =>
  prepareRetryAdmission(h, { taskId: '1', said: recovery.brief, mode: 'investigate', recovery });
const correctionsCharged = (h: ReturnType<typeof bootHarness>): number => {
  const read = h.store.events('1', 10, ['task.correction']);
  return read.ok ? read.value.length : -1;
};
const SESSION = { session: 'the session that reported', home: '/stand-in-home', cwd: '/stand-in' };
/** A read-only task whose first report is refused, and whose correction is paused as `why` says: in its turn, or held
 *  at its dispatch, before its worker read a word of it. `session`: what its worker keeps for a resume, if anything. */
const pausedInCorrection = ({ why, at, session }: { readonly why: string; readonly at: 'turn' | 'dispatch'; readonly session?: typeof SESSION }) => {
  const h = bootHarness(), inputs: string[] = [];
  answerStandins().mockResolvedValueOnce({ passed: false, checks: [{ name: 'summary', ok: false, evidence: 'it names no file' }] });
  fakeCompletionTree({ cwd: '/stand-in' });
  vi.spyOn(workerAnswer, 'headForAnswer').mockReturnValue({ stop: () => Promise.resolve() });
  standInLeg('read the task');
  let pause = (): void => undefined;
  const { answer, ...lease } = answerLease(answerEvents(inputs, (_input, turn) => {
    const cut = at === 'turn' && turn === 2;
    if (cut) pause();
    return [{ type: 'output', output: cut ? emptyCheckpoint({ goal: 'read the task', remaining: ['name the file'] }) : emptyReport({ summary: 'Read the task' }) }];
  }));
  leftOut(answer);
  const worker = session === undefined ? lease.worker : { ...lease.worker, kept: () => session, resumed: session.session };
  const harness = answerRunner(h, { ...lease, worker });
  harness.compile.mockResolvedValue({ brief: 'read the task', refused: '' });
  const options = { ...harness.options, judge: judgeSaying({ recourse: { kind: 'retry', note: 'name the file' } }).judge };
  const runner = createTaskRunner(options);
  pause = () => { expect(runner.pause('1', why).ok).toBe(true); };
  if (at === 'dispatch') holdSecondDispatch(why);
  return { h, inputs, options, runner };
};
/** The second turn is admitted, then refused by its allowance, as `spend.ts` refuses one: no input is sent. */
const holdSecondDispatch = (why: string): void => {
  const real = spend.workerDispatchHold;
  let asked = 0;
  vi.spyOn(spend, 'workerDispatchHold').mockImplementation((o, p, dispatch) => {
    const held = real(o, p, dispatch);
    asked += 1;
    return held === '' && asked === 2 ? legs.pausedOutcome(why) : held;
  });
};
const startupFailures = (h: ReturnType<typeof bootHarness>): string[] => {
  const failures: string[] = [];
  h.bus.subscribe((event) => { if (event.type === 'task.failed') failures.push(event.message); });
  return failures;
};
const refusedStartup = async (runner: ReturnType<typeof createTaskRunner>, inputs: readonly string[], calls: number): Promise<void> => {
  const first = await runner.run('1', 'read the task', 'investigate', { answer: true });
  expect(first.ok).toBe(false);
  expect(inputs).toHaveLength(calls);
};

/** A run whose report was refused and that ended with nothing settled, `charged` corrections spent before it: its grant
 *  emptied, or left as it was where `grant` names none. */
const endedUnsettled = (h: ReturnType<typeof bootHarness>, charged = 0, grant: { readonly grant?: string } = { grant: '' }): ReturnType<typeof withRetryOwner> =>
  withRetryOwner(h.store, '1', (l) => {
    expect(beginRetryDispatch(h.store, '1')).toBe('');
    if (charged > 0) grantRefusal(h, { taskId: '1' }, l, { retries: charged, sent: 'name the file' });
    keepRefusals(h, { taskId: '1' }, l, { refused: 'failure', status: 'failed', ...grant });
  });
/** The task's record of an ending, or of its worker's start, as the runner writes one beside its row. */
const failedOn = (h: ReturnType<typeof bootHarness>, message: string): void => {
  expect(h.store.appendEvent({ type: 'task.failed', taskId: '1', message, repo: '', at: Date.now(), seq: h.store.lastSeq() + 1 }).ok).toBe(true);
};
/** The row such a run left, failed as `ending` says — its summary since written as `summary` — as a resume reads it. */
const endedRow = (h: ReturnType<typeof bootHarness>, ending: string, summary = ending): TaskRow => {
  failedOn(h, ending);
  expect(h.store.updateTask('1', { state: 'failed', summary }).ok).toBe(true);
  return rowNow(h);
};
/** A task whose report was refused, `charged` corrections spent, ended as `ending` says: `work` on it. */
const onUnsettled = (ending: string, work: (h: ReturnType<typeof bootHarness>, row: TaskRow) => Promise<void>, charged = 0): Promise<void> =>
  withRetryTask('read the task', 'investigate', async (h) => { await endedUnsettled(h, charged); await work(h, endedRow(h, ending)); });

// Owner, 2026-12-15: a resume was refused wherever Briefy had ended the task by its own count — "nothing can carry it
// on, ask for the work again" — so the person who owned the work could not carry it on.
describe('a resume of a task Briefy ended', () => {
  it.each([
    ['held: test unresolved — the planted run did not load', 0], ['verifier: test failed — the same check refused it twice with the same output', KILL.verifyRetries],
    ['conflict: the brief asks for both', 0], ['killed by you: stopped with /kill', 1],
  ] as const)('always starts, its corrections new: “%s”', (ending, charged) =>
    onUnsettled(ending, async (h, row) => {
      await withRetryOwner(h.store, '1', () => {
        expect([admitted(h, row), retryDispatchHold(h.store, '1'), beginRetryDispatch(h.store, '1')]).toEqual(['', '', '']);
        expect(loadedRefusals(h, '1')).toMatchObject({ retries: 0, refused: '', startup: 0, status: 'clear' });
      });
    }, charged));

  it('starts again after a silent start, and keeps the one review follow-up a request has spent', () =>
    withRetryTask('read the task', 'investigate', async (h) => {
      await withRetryOwner(h.store, '1', (l) => {
        keepRefusals(h, { taskId: '1' }, l, { reportRetried: true });
        expect([beginRetryDispatch(h.store, '1'), startupCorrection(h, '1', failed), startupCorrection(h, '1', failed)]).toEqual(['', true, false]);
      });
      const row = pausedRow(h, failed);
      await withRetryOwner(h.store, '1', () => {
        expect(admitted(h, row)).toBe('');
        expect(loadedRefusals(h, '1')).toMatchObject({ startup: 0, reportRetried: true, status: 'clear' });
      });
    }));

  it('tells its worker what held it, with your words where you gave some', () => {
    const ending = 'verifier: lint failed — it said last: unused name';
    expect(settledCarry('', ending).carry).toContain(`held at its checks: ${ending}\nFix that in this turn`);
    expect(settledCarry('drop the name', ending).carry).toContain('the owner said: drop the name');
    expect([settledCarry('', 'the agent stopped'), settledCarry('use a - b', 'conflict: both').carry]).toEqual([{}, expect.stringContaining('it was settled: use a - b')]);
  });
});

describe('correction authority across supervised runs', () => {
  it('keeps the same live grant through rotation, but never lends it to a resumed runner', async () => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      await withRetryOwner(h.store, '1', (l) => {
        keepRefusals(h, { taskId: '1' }, l, { refused: 'failure', status: 'failed' });
        expect(retryDispatchHold(h.store, '1')).toBe(CORRECTION_HELD);
        grantRefusal(h, { taskId: '1' }, l, { retries: 1 });
        expect(retryDispatchHold(h.store, '1')).toBe('');
        expect(h.store.updateTask('1', { model: 'another-model' }).ok).toBe(true);
        expect(loadedRefusals(h, '1').retries).toBe(1);
        expect(retryDispatchHold(h.store, '1')).toBe('');
      });
      await withHeldRetryOwner(h, () => {
        expect(loadedRefusals(h, '1').retries).toBe(1);
      });
    });
  });

  it('starts an attempt with nothing owed over, its charges with it', async () => {
    await withRetryTask('recover the same task', 'investigate', async (h) => {
      await withRetryOwner(h.store, '1', (l) => {
        chargedThenCleared(h, l);
        expect(beginRetryDispatch(h.store, '1')).toBe('');
      });
      const original = pausedRow(h, BY_A_RESTART);
      await withHeldRetryOwner(h, () => {
        recoverRetryAttempt(h, '1', original);
        expect(retryDispatchHold(h.store, '1')).toBe('');
        expect(loadedRefusals(h, '1')).toMatchObject({ retries: 0, startup: 0, status: 'clear' });
      });
    });
  });

  it.each([FOR_AN_UPDATE, BY_A_RESTART, BY_YOU, heldByTheDay('$5 today', 'raise the day'), '— the vendor refused its login'])('moves a charged correction to the run after one that ended “%s”, charging nothing', async (why) => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      await correctionSent(h);
      const row = pausedRow(h, why);
      await withHeldRetryOwner(h, () => {
        expect(admitted(h, row)).toBe('');
        expect(beginRetryDispatch(h.store, '1')).toBe('');
        expect(loadedRefusals(h, '1')).toMatchObject({ retries: 1, refused: 'failure' });
      });
      // That run holds it now: a run that followed no end of it stays held.
      await withHeldRetryOwner(h, () => undefined);
      expect(correctionsCharged(h)).toBe(1);
    });
  });

  it.each([
    { what: 'a correction its report passed', change: (h: ReturnType<typeof bootHarness>, l: ReturnType<typeof loadedRefusals>) => { clearRefusal(h, { taskId: '1' }, l); }, sent: undefined },
    { what: 'another grant of no words', change: (h: ReturnType<typeof bootHarness>, l: ReturnType<typeof loadedRefusals>) => { grantRefusal(h, { taskId: '1' }, l, { disputed: true }); }, sent: undefined },
    { what: 'its worker starting silent', change: (h: ReturnType<typeof bootHarness>) => { expect(startupCorrection(h, '1', failed)).toBe(true); }, sent: 'name the file' },
  ])('keeps the words of the correction owed, and of no other: $what', async ({ change, sent }) => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      await withRetryOwner(h.store, '1', (l) => {
        grantRefusal(h, { taskId: '1' }, l, { retries: 1, sent: 'name the file' });
        change(h, l);
        const read = h.store.taskRetries('1');
        expect(read.ok && read.value.state.sent).toBe(sent);
      });
    });
  });

  const allowance = heldByTheDay('$5 today', 'raise the day');
  it.each([
    { why: BY_YOU, at: 'turn', turns: 3 }, { why: FOR_AN_UPDATE, at: 'turn', turns: 3 }, { why: 'with goal g1', at: 'turn', turns: 3 },
    { why: allowance, at: 'dispatch', turns: 2 }, { why: allowance, at: 'dispatch', turns: 2, session: SESSION },
  ] as const)('goes on with a correction paused “$why” at its $at to its report, told what it said, on the one charge', async ({ turns, ...paused }) => {
    const { h, inputs, options, runner } = pausedInCorrection(paused);
    try {
      expect(await runner.run('1', 'read the task', 'investigate')).toEqual(err(`paused ${paused.why}; /resume to continue`));
      const held = h.store.taskRetries('1');
      expect(held.ok && held.value.state).toMatchObject({ retries: 1, status: 'issued' });
      expect(inputs).toHaveLength(turns - 1);
      expect(await createTaskRunner(options).resume('1')).toMatchObject({ ok: true });
      expect(inputs).toHaveLength(turns);
      expect(inputs.at(-1)).toContain('it names no file');
      expect(inputs.at(-1)).toContain('note: name the file');
      expect(inputs.at(-1)?.includes('this is the same session')).toBe('session' in paused);
      const done = h.store.taskRetries('1');
      expect(done.ok && done.value.state).toMatchObject({ retries: 1, status: 'clear', activeRun: '' });
      expect(correctionsCharged(h)).toBe(1);
    } finally { h.store.close(); }
  });

  it('does not let a predecessor capture replacement work under the same task id', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    await withRetryTask('old work', 'investigate', async (h) => {
      await withRetryOwner(h.store, '1', (old) => {
        expect(h.store.deleteTask('1').ok).toBe(true);
        vi.setSystemTime(2000);
        expect(h.store.ensureTask('1', 'new work', 'investigate').ok).toBe(true);
        expect(() => { grantRefusal(h, { taskId: '1' }, old, { retries: 1 }); }).toThrow('creation authority changed');
        expect(loadedRefusals(h, '1').retries).toBe(0);
      });
    });
  });

  it('denies a late correction callback after its original run has retired', async () => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      const trigger = Promise.withResolvers<undefined>();
      let late: Promise<void> = Promise.resolve();
      await withRetryOwner(h.store, '1', (l) => {
        late = trigger.promise.then(() => { grantRefusal(h, { taskId: '1' }, l, { retries: 1 }); });
      });
      trigger.resolve(undefined);
      await expect(late).rejects.toThrow('creation authority changed');
      expect(loadedRefusals(h, '1').retries).toBe(0);
    });
  });

  it('keeps ordinary checkpoint resumes clear and clears pending only on evidenced success', async () => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      expect(retryDispatchHold(h.store, '1')).toBe('');
      await withRetryOwner(h.store, '1', (l) => {
        chargedThenCleared(h, l);
      });
      expect(retryDispatchHold(h.store, '1')).toBe('');
      expect(loadedRefusals(h, '1').retries).toBe(1);
    });
  });

  // Owner, 2026-12-05: one retry with the reason, never a hold on Briefy's own first error. A save of the counters that
  // fails once (a locked store) is made again; only a second failure pauses the task, with the store's error.
  it('makes a failed save of its counters once more, and pauses only when that fails too', async () => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      await withRetryOwner(h.store, '1', (l) => {
        const keep = h.store.keepTaskRetries.bind(h.store), locked = err(new Error('database is locked'));
        const save = vi.spyOn(h.store, 'keepTaskRetries').mockReturnValueOnce(locked).mockImplementation(keep);
        keepRefusals(h, { taskId: '1' }, l, { refused: 'failure', status: 'failed' });
        expect([save.mock.calls.length, loadedRefusals(h, '1').refused]).toEqual([2, 'failure']);
        save.mockReturnValue(locked);
        expect(() => { keepRefusals(h, { taskId: '1' }, l, { refused: 'again' }); }).toThrow('database is locked');
        save.mockRestore();
      });
    });
  });

  it('never starts a correction when its later charge fails, and starts over on a resume once it can be saved', async () => {
    const { h, inputs, options, runner } = startupHarness();
    const keep = h.store.keepTaskRetries.bind(h.store);
    const save = vi.spyOn(h.store, 'keepTaskRetries').mockImplementationOnce(keep).mockReturnValue(err(new Error('correction save failed')));
    try {
      await refusedStartup(runner, inputs, 1);
      // The failed charge is made once more before the correction is refused (`retry-limits.ts twice`).
      expect(save).toHaveBeenCalledTimes(3);
      save.mockRestore();
      const pending = h.store.taskRetries('1');
      if (!pending.ok) throw pending.error;
      expect(pending.value.state.activeRun).not.toBe('');
      const resumed = await createTaskRunner(options).resume('1');
      expect(resumed.ok).toBe(false);
      expect(inputs).toHaveLength(3);
    } finally { save.mockRestore(); h.store.close(); }
  });

  it.each(['pause', 'update'] as const)('resumes an ordinary %s checkpoint without replenishing counters', async (ending) => {
    const h = bootHarness(), inputs: string[] = [];
    answerStandins();
    fakeCompletionTree({ cwd: '/stand-in' });
    let pause = (): void => undefined;
    const send = answerEvents(inputs, (_input, turn) => {
      if (turn === 1) {
        pause();
        return [{ type: 'output', output: emptyCheckpoint({ goal: 'read the task', remaining: ['finish reading'] }) }];
      }
      return [{ type: 'output', output: emptyReport({ summary: 'Read the task', notes: 'The answer.' }) }];
    });
    const { runner, options } = answerRunner(h, answerLease(send));
    pause = () => { expect(runner.pause('1').ok).toBe(true); };
    try {
      expect((await answerInWorker({ ...h, runner })('read the task', { mode: 'investigate' })).ok).toBe(false);
      expect(retryDispatchHold(h.store, '1')).toBe('');
      if (ending === 'update') await runner.leaveForUpdate('1');
      const resumed = ending === 'update' ? createTaskRunner(options) : runner;
      expect((await resumed.resume('1')).ok).toBe(true);
      expect(inputs).toHaveLength(2);
      expect(loadedRefusals(h, '1').retries).toBe(0);
    } finally { h.store.close(); }
  });

  it('charges timeout rechecks without treating the timeout as a code defect', async () => {
    const h = answering(bootHarness(), 'retry');
    expect(h.store.ensureTask('1', 'read the task', 'investigate').ok).toBe(true);
    let corrections = 0;
    try {
      await withRetryOwner(h.store, '1', async (l) => {
        const p = { taskId: '1', line: 'read the task' };
        const refused: Refused = { report: emptyReport(), v: { passed: false, timedOut: true, checks: [{ name: 'lint', ok: false, timedOut: true, evidence: 'timed out, not failed' }] } };
        for (let at = 0; at < 2; at += 1) {
          const next = await afterRefusal(h, p, refused, l);
          expect('retry' in next && next.retry).toContain('nothing failed');
          if ('retry' in next) corrections += 1;
        }
        // Spent, and the owner says retry again: their word runs, its count started over.
        expect('retry' in (await afterRefusal(h, p, refused, l))).toBe(true);
        expect([corrections, l.retries, retryDispatchHold(h.store, '1')]).toEqual([2, 1, '']);
      });
    } finally { h.store.close(); }
  });

  it('starts zero worker calls when its initial durable marker fails', async () => {
    const { h, inputs, runner } = startupHarness();
    vi.spyOn(h.store, 'keepTaskRetries').mockReturnValue(err(new Error('marker save failed')));
    try {
      expect((await runner.run('1', 'read the task', 'investigate', { answer: true })).ok).toBe(false);
      expect(inputs).toHaveLength(0);
    } finally { h.store.close(); }
  });

  it('tries an exhausted route list again on a resume, filing no failure of its own', async () => {
    const { h, inputs, options } = startupHarness();
    const one = { ...options, assign: { ...options.assign, rank: () => options.assign.rank().slice(0, 1) } };
    const failures = startupFailures(h);
    try {
      await refusedStartup(createTaskRunner(one), inputs, 1);
      expect((await createTaskRunner(one).resume('1')).ok).toBe(false);
      expect(inputs).toHaveLength(2);
      expect(failures).toEqual([]);
    } finally { h.store.close(); }
  });

  it('gives each resume its own two silent starts, and no more', async () => {
    const { h, inputs, options, runner } = startupHarness();
    const failures = startupFailures(h);
    try {
      await refusedStartup(runner, inputs, 2);
      const before = h.store.taskRetries('1');
      expect(before.ok && before.value.state).toMatchObject({ startup: 1, status: 'failed' });
      expect((await runner.resume('1')).ok).toBe(false);
      expect((await createTaskRunner(options).resume('1')).ok).toBe(false);
      expect(inputs).toHaveLength(6);
      expect(h.store.task('1')).toMatchObject({ ok: true, value: { state: 'paused' } });
      expect(failures).toEqual([]);
    } finally { h.store.close(); }
  });
});
