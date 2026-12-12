import { leftOut } from '../core/left-out.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASK_AGAIN, BY_A_RESTART, CANNOT_GO_ON, conflictSettled, CORRECTION_HELD, FOR_AN_UPDATE, STARTUP_UNSETTLED } from '../core/words.js';
import { err } from '../core/result.js';
import { KILL } from '../core/budgets.js';
import type { TaskRow } from '../memory/store.js';
import { BY_YOU } from '../tools/types.js';
import * as legs from './legs.js';
import * as spend from './spend.js';
import { heldByTheDay } from './park.js';
import { REQUEST_HELD } from './request-room.js';
import { standInLeg, withRetryOwner, withRetryTask } from './retry-fixture.js';
import { answering, bootHarness, judgeSaying } from './fixture.js';
import { loadedRefusals, keepRefusals, grantRefusal, clearRefusal, BARE_RESUME, owedCorrection, recoverRetryAttempt, resumeBar, resumeVerdict, settledCarry, startupCorrection, beginRetryDispatch, prepareRetryAdmission, retryDispatchHold } from './retry-limits.js';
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
/** A failed row a resume queued again (`task-stop.ts resumeTaskRow`): what a pause after it stops. */
const requeued = (h: ReturnType<typeof bootHarness>): void => { expect(h.store.updateTask('1', { state: 'queued' }).ok).toBe(true); };
/** The row a run left paused as `why` says — its summary as `summary` says, if given — as the resume that follows reads it. */
const pausedRow = (h: ReturnType<typeof bootHarness>, why: string, summary?: string): TaskRow => {
  expect(h.store.updateTask('1', { state: 'paused', ...(summary === undefined ? {} : { summary }) }).ok).toBe(true);
  expect(h.store.appendEvent({ type: 'task.paused', taskId: '1', why, lift: '/resume 1', repo: '', at: Date.now(), seq: h.store.lastSeq() + 1 }).ok).toBe(true);
  return rowNow(h);
};
/** Queued again and paused by a restart before its worker started: a plain resume is not barred. */
const pausedByRestart = (h: ReturnType<typeof bootHarness>): TaskRow => {
  requeued(h);
  const paused = pausedRow(h, BY_A_RESTART);
  expect(resumeBar(h.store, paused, BARE_RESUME)).toBeNull();
  return paused;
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
const expectHeld = (h: ReturnType<typeof bootHarness>, row: TaskRow): void => {
  expect(() => admitted(h, row)).toThrow(`paused ${CORRECTION_HELD}; ${ASK_AGAIN}`);
};
/** Paused for an update, the task is not admitted again. */
const heldAfterUpdate = async (h: ReturnType<typeof bootHarness>): Promise<void> => {
  const row = pausedRow(h, FOR_AN_UPDATE);
  await withHeldRetryOwner(h, () => { expectHeld(h, row); });
};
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
const startedOn = (h: ReturnType<typeof bootHarness>): void => {
  expect(h.store.appendEvent({ type: 'task.started', taskId: '1', workerId: 'w1', adapter: 'scripted', cwd: '/stand-in', rulesHash: '', cardHash: '', reason: '', light: false, repo: '', at: Date.now(), seq: h.store.lastSeq() + 1 }).ok).toBe(true);
};
/** The row such a run left, failed as `ending` says — its summary since written as `summary` — as a resume reads it. */
const endedRow = (h: ReturnType<typeof bootHarness>, ending: string, summary = ending): TaskRow => {
  failedOn(h, ending);
  expect(h.store.updateTask('1', { state: 'failed', summary }).ok).toBe(true);
  return rowNow(h);
};
/** A resume's words as the door keeps them (`task-stop.ts resumeWithWords`): yours, or Briefy's own. */
const toldAtResume = (h: ReturnType<typeof bootHarness>, text: string, by?: 'briefy'): void => {
  expect(h.store.appendEvent({ type: 'task.told', taskId: '1', text, atResume: true, ...(by === undefined ? {} : { by }), repo: '', at: Date.now(), seq: h.store.lastSeq() + 1 }).ok).toBe(true);
};
const attemptOf = (h: ReturnType<typeof bootHarness>): unknown => {
  const read = h.store.taskRetries('1');
  return read.ok ? { retries: read.value.state.retries, status: read.value.state.status, idle: read.value.state.activeRun === '' } : read.error.message;
};
const YOURS = { text: 'fix the import test', owners: true };
const BRIEFYS = { text: 'carry on', owners: false };
const YOUR_WORD = { why: 'it waits for your word', lift: '/resume 1 <what holds>', kind: 'word' };
const NO_RESUME = { why: CANNOT_GO_ON, lift: ASK_AGAIN, kind: 'none' };
/** One correction charged for the words, held by the run that took them up, which tells its worker them once. */
const SETTLED = { retries: 1, status: 'issued', idle: false };
/** What that worker is told: the words built from the record of how the task ended (`settledCarry`). */
const owedOf = (words: string, ending: string): string => `\nYour last report was sent back, and that correction is still to be made. You may have read this already:\n${settledCarry(words, ending).carry ?? ''}`;
/** A task whose refused report nothing settled, ended as `ending` says (its row since saying `summary`), `charged`
 *  corrections spent before: `work` on it. */
const onUnsettled = (ending: string, work: (h: ReturnType<typeof bootHarness>, row: TaskRow) => Promise<void>, charged = 0, summary = ending): Promise<void> =>
  withRetryTask('read the task', 'investigate', async (h) => { await endedUnsettled(h, charged); await work(h, endedRow(h, ending, summary)); });
/** A resume with these words on record, admitted under a run of its own. */
const admittedAfter = async (h: ReturnType<typeof bootHarness>, row: TaskRow, ...told: [text: string, by?: 'briefy']): Promise<void> => {
  toldAtResume(h, ...told);
  await withRetryOwner(h.store, '1', () => { expect(admitted(h, row)).toBe(''); });
};
/** The hold as rows written before its present words said it (the fourth walk's #32 and #36). */
const HELD_ONCE = 'Correction outcome or remaining allowance is unresolved; ordinary resume cannot replenish it.';

// The fourth walk, 2026-11-29: a goal's merge step ended "held: test unresolved" when its card went unanswered, none of
// its corrections spent. The goal named `/resume 32 <what holds>`, a "Resume?" stood under it, the chat said "resumed"
// twice — and every one of those runs was held at once, because the refused report was never settled on record.
describe('a task that ended waiting on a word', () => {
  it.each(['held: test unresolved — the planted run did not load', 'verifier: test failed', 'conflict: the brief asks for both'])('takes your own words at a resume of “%s” as one correction, never Briefy’s nor none', (ending) =>
    onUnsettled(ending, async (h, row) => {
      expect([resumeBar(h.store, row, BARE_RESUME), resumeBar(h.store, row, BRIEFYS), resumeBar(h.store, row, YOURS)]).toEqual([YOUR_WORD, YOUR_WORD, null]);
      expect(resumeVerdict(h.store, row, YOURS).settles).toBe(true);
      toldAtResume(h, 'carry on', 'briefy');
      await withHeldRetryOwner(h, () => { expectHeld(h, row); });
      await admittedAfter(h, row, 'fix the import test');
      expect([attemptOf(h), correctionsCharged(h), owedCorrection(h.store, '1')]).toEqual([SETTLED, 1, owedOf('fix the import test', ending)]);
    }));

  it('takes up a conflict its goal settled on the row, in the words the goal gave', () =>
    onUnsettled('conflict: the brief asks for both', async (h, row) => {
      expect(resumeVerdict(h.store, row, BRIEFYS)).toEqual({ bar: null, settles: true });
      await admittedAfter(h, row, 'use a - b', 'briefy');
      expect([attemptOf(h), owedCorrection(h.store, '1')]).toEqual([SETTLED, owedOf('use a - b', 'conflict: the brief asks for both')]);
    }, 0, conflictSettled('planner', 'use a - b')));

  it('keeps one with no correction left held whatever is said, and says the work is asked for again', () =>
    onUnsettled('verifier: test failed — the same check refused it twice with the same output', async (h, row) => {
      expect([resumeBar(h.store, row, BARE_RESUME), resumeBar(h.store, row, YOURS)]).toEqual([NO_RESUME, NO_RESUME]);
      toldAtResume(h, 'try once more');
      await withHeldRetryOwner(h, () => { expectHeld(h, row); });
      expect(attemptOf(h)).toEqual({ retries: KILL.verifyRetries, status: 'failed', idle: false });
    }, KILL.verifyRetries));

  // Correctness review, 2026-11-29: settled as `clear`, a restart before the worker started let a plain resume run on
  // without the words. Kept with the charge, they are owed to the run that takes it up.
  it('carries a settled correction over a pause before its worker starts, its words still owed', () =>
    onUnsettled('held: test unresolved — the planted run did not load', async (h, row) => {
      await admittedAfter(h, row, 'fix the import test');
      const paused = pausedByRestart(h);
      await withHeldRetryOwner(h, () => { expect([admitted(h, paused), retryDispatchHold(h.store, '1')]).toEqual(['', '']); });
      expect([attemptOf(h), owedCorrection(h.store, '1')]).toEqual([SETTLED, owedOf('fix the import test', 'held: test unresolved — the planted run did not load')]);
    }));

  it('carries none over a crash its worker ended on, which waits on nobody’s word', () =>
    onUnsettled('verifier: test failed', async (h, row) => {
      await admittedAfter(h, row, 'fix the import test');
      startedOn(h);
      failedOn(h, 'worker threw: the session closed');
      requeued(h);
      const cut = pausedRow(h, BY_A_RESTART);
      expect(resumeBar(h.store, cut, YOURS)).toEqual(NO_RESUME);
      await withHeldRetryOwner(h, () => { expectHeld(h, cut); });
    }));

  // The fourth walk: #36 ended "verifier: constraints failed — …", and two held resumes wrote the old hold over its row.
  it('reads how it ended under the holds held resumes wrote over it, and settles on your words', () =>
    onUnsettled('verifier: constraints failed — the build broke', async (h) => {
      requeued(h);
      pausedRow(h, HELD_ONCE);
      const row = pausedRow(h, HELD_ONCE, `paused ${HELD_ONCE}; only your own new request continues it`);
      expect([resumeBar(h.store, row, BARE_RESUME), resumeBar(h.store, row, YOURS)]).toEqual([YOUR_WORD, null]);
      await admittedAfter(h, row, 'fix the import test');
      expect(owedCorrection(h.store, '1')).toBe(owedOf('fix the import test', 'verifier: constraints failed — the build broke'));
    }));

  // Correctness review, 2026-11-29: no test read the window against a real ending — reading every word ever given, an
  // old resume's would settle a later hold.
  it('takes no old resume’s words for a later hold: only words given since the task last ended or started', () =>
    onUnsettled('verifier: test failed', async (h, row) => {
      toldAtResume(h, 'fix the import test');
      await withRetryOwner(h.store, '1', () => {
        expect(admitted(h, row)).toBe('');
        startedOn(h);
        keepRefusals(h, { taskId: '1' }, loadedRefusals(h, '1'), { refused: 'failure again', status: 'failed', grant: '' });
      });
      const again = endedRow(h, 'verifier: test failed');
      toldAtResume(h, 'carry on', 'briefy');
      await withHeldRetryOwner(h, () => { expectHeld(h, again); });
      expect(attemptOf(h)).toMatchObject({ retries: 1, status: 'failed' });
      await admittedAfter(h, again, 'name the file');
      expect(attemptOf(h)).toEqual({ ...SETTLED, retries: 2 });
    }));

  it('bars only what its admission holds: an idle attempt, and a failure of another kind, go to their run', async () => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      const stopped = endedRow(h, 'the agent stopped');
      expect(resumeBar(h.store, stopped, BARE_RESUME)).toBeNull();
      expect(resumeBar(h.store, { ...stopped, state: 'paused', summary: `paused ${FOR_AN_UPDATE} — /resume 1` }, BARE_RESUME)).toBeNull();
      await endedUnsettled(h);
      expect(resumeBar(h.store, stopped, YOURS)).toEqual(NO_RESUME);
      expect(resumeBar(h.store, { ...stopped, state: 'paused', summary: `paused ${CORRECTION_HELD}; ${ASK_AGAIN}` }, YOURS)).toEqual(NO_RESUME);
    });
  });

  // Truth review, 2026-11-29: the door said "resumes" over attempts its admission always holds.
  it('bars what no run takes up — a stop in a correction leg, an unsettled start — and lets in what one does', async () => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      await correctionSent(h);
      expect(resumeBar(h.store, pausedRow(h, FOR_AN_UPDATE), BARE_RESUME)).toBeNull();
      expect(resumeBar(h.store, endedRow(h, 'killed by you: stopped with /kill'), YOURS)).toEqual(NO_RESUME);
    });
    await withRetryTask('read the task', 'investigate', async (h) => {
      await withRetryOwner(h.store, '1', () => { expect([beginRetryDispatch(h.store, '1'), startupCorrection(h, '1', failed)]).toEqual(['', true]); });
      const why = `${failed}; ${STARTUP_UNSETTLED}`;
      expect([legs.pausedOutcome(why), resumeBar(h.store, pausedRow(h, why), BARE_RESUME)]).toEqual([`paused ${why}; ${ASK_AGAIN}`, NO_RESUME]);
    });
  });
});

// The second read, 2026-11-29: a resume typed in the seconds a paused worker still closes was refused, and its row
// written a false hold; and your words, given at a resume a restart then cut before its start, were lost.
describe('a resume around a run that is not over yet', () => {
  it('lets a clear attempt go to its run while its last worker still closes', async () => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      await withRetryOwner(h.store, '1', () => { expect(beginRetryDispatch(h.store, '1')).toBe(''); });
      expect(resumeBar(h.store, pausedRow(h, 'by the leash — 30m00s of work without a report'), BARE_RESUME)).toBeNull();
    });
  });

  it('keeps your words over a restart between the door and its start', () =>
    onUnsettled('held: test unresolved — the planted run did not load', async (h) => {
      toldAtResume(h, 'fix the import test');
      const paused = pausedByRestart(h);
      await withRetryOwner(h.store, '1', () => { expect(admitted(h, paused)).toBe(''); });
      expect(attemptOf(h)).toMatchObject({ retries: 1, status: 'issued' });
    }));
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

  it('rebinds only an original attempt positively paused by restart without resetting its charges', async () => {
    await withRetryTask('recover the same task', 'investigate', async (h) => {
      await withRetryOwner(h.store, '1', (l) => {
        chargedThenCleared(h, l);
        expect(beginRetryDispatch(h.store, '1')).toBe('');
      });
      const original = pausedRow(h, BY_A_RESTART);
      await withHeldRetryOwner(h, () => {
        recoverRetryAttempt(h, '1', original);
        expect(retryDispatchHold(h.store, '1')).toBe('');
        expect(loadedRefusals(h, '1')).toMatchObject({ retries: 1, startup: 0, status: 'clear' });
      });
    });
  });

  it.each([FOR_AN_UPDATE, BY_A_RESTART, BY_YOU, `— ${REQUEST_HELD}: all of it; its work is kept`, heldByTheDay('$5 today', 'raise the day')])('moves a charged correction to the run after one that ended “%s”, charging nothing', async (why) => {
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
    { ending: 'an update, then resumes no worker started for', whys: [FOR_AN_UPDATE, CORRECTION_HELD, '— the vendor refused its login'], moves: true },
    { ending: 'a refused login', whys: ['— the vendor refused its login', BY_A_RESTART], moves: false },
    { ending: 'a failure, then your pause', whys: ['failed', BY_YOU], moves: false },
    { ending: 'a startup unresolved', whys: [`worker said nothing; ${STARTUP_UNSETTLED}`], moves: false },
  ])('reads what its last worker ended with: $ending', async ({ whys, moves }) => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      await correctionSent(h);
      for (const why of whys) {
        if (why === 'failed') expect(h.store.appendEvent({ type: 'task.failed', taskId: '1', message: 'the worker exited', repo: '', at: Date.now(), seq: h.store.lastSeq() + 1 }).ok).toBe(true);
        else pausedRow(h, why);
      }
      const row = pausedRow(h, whys.at(-1) ?? '');
      await withHeldRetryOwner(h, () => { if (moves) expect(admitted(h, row)).toBe(''); else expectHeld(h, row); });
    });
  });

  it('holds a refused report with no correction charged, whatever ended the run', async () => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      await endedUnsettled(h, 0, {});
      await heldAfterUpdate(h);
    });
  });

  it('holds a charged correction whose words no record keeps, which a new run could not be told', async () => {
    await withRetryTask('read the task', 'investigate', async (h) => {
      await correctionSent(h, {});
      await heldAfterUpdate(h);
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

  const allowance = `— ${REQUEST_HELD}: all of it; its work is kept`;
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

  it('never starts a correction when its later charge fails, including a real new runner', async () => {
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
      expect(inputs).toHaveLength(1);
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
        await expect(afterRefusal(h, p, refused, l)).rejects.toThrow('no fix attempts are left');
        expect(corrections).toBe(2);
        expect(retryDispatchHold(h.store, '1')).toBe(CORRECTION_HELD);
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

  it('keeps an exhausted route list held without filing a fresh failure task', async () => {
    const { h, inputs, options } = startupHarness();
    const one = { ...options, assign: { ...options.assign, rank: () => options.assign.rank().slice(0, 1) } };
    const failures = startupFailures(h);
    try {
      await refusedStartup(createTaskRunner(one), inputs, 1);
      expect((await createTaskRunner(one).resume('1')).ok).toBe(false);
      expect(inputs).toHaveLength(1);
      expect(failures).toEqual([]);
    } finally { h.store.close(); }
  });

  it('does not replenish two silent startup attempts on resume or a new runner', async () => {
    const { h, inputs, options, runner } = startupHarness();
    const failures = startupFailures(h);
    try {
      await refusedStartup(runner, inputs, 2);
      const before = h.store.taskRetries('1');
      expect(before.ok && before.value.state).toMatchObject({ startup: 1, status: 'failed' });
      expect((await runner.resume('1')).ok).toBe(false);
      expect((await createTaskRunner(options).resume('1')).ok).toBe(false);
      expect(inputs).toHaveLength(2);
      expect(h.store.task('1')).toMatchObject({ ok: true, value: { state: 'paused' } });
      expect(failures).toEqual([]);
    } finally { h.store.close(); }
  });
});
