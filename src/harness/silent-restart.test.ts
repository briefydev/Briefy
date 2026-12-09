// **A session that never speaks is bounded** (the review of task #2690).
//
// The turn clock measures silence, so a stalled vendor's session is replaced from its checkout instead of being asked
// for a checkpoint it cannot write: #2585, #2624 and #2572 all failed "no checkpoint came" on 2026-10-28, with their
// work still in the worktree, while gpt-6-astra could not connect ("can't connect to the API", 14 times in the hour to
// 18:40). Nothing bounded the replacing. A worker that says nothing spends nothing, so `charged` books the leg as a
// checkpoint ask and no leg counts toward `maxLegs`; its error signature is null, so the stuck-repeat kill never fires;
// and `rotation.ts` skips the too-fast check for a fresh session. A worker that never speaks — or a vendor that stays
// down while the owner's fallback answer is "wait" or unasked — therefore took a new session every turn limit and held
// its WIP slot for ever, spending nothing that any bound could read.
//
// What is held here: the restarts are bounded, and the bound is a **pause**, never a kill — the row waits with its
// checkpoint, the caller is told, and `/resume` goes on from the checkout. A task is never failed for this.
//
// **And the bound may not read `touched`** (the re-check of fix #2794). A session is `touched` by any tool call, billed
// usage, context reading or output (`silence.ts hasWorked`), so a vendor that answers one call — or bills one request —
// and then stops answering is not a session that "never worked": the count was reset by every one of them, and the task
// took a fresh session every turn limit for ever again, holding its WIP slot and spending nothing. #2585's sessions were
// exactly that shape: a call made, then "can’t connect to the API" until the clock ran out. So the cases below run each
// arm twice — once on a session that says nothing at all, once on one that works first — and the bound has to be the
// same for both.
//
// The turn limit is the test's (`turnMs`); the mechanism is the product's. A limit this short is also when the quiet turn
// is first looked at (`silence.ts turnWatch` arms at the smaller of it and `WORKER.firstEventMs`), so the vendor wait is
// said on the row before the session is replaced, with no clock of the product's mocked.
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { vi, describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { KILL } from '../core/budgets.js';
import { ok } from '../core/result.js';
import type { Result } from '../core/result.js';
import { resumeLift } from '../core/words.js';
import { mustBoot, NO_AUTH, observed, reportEvent, rowOf, toolEvent } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import type { TaskRow } from '../memory/store.js';
import type { WorkerAdapter, WorkerEvent } from '../workers/adapter.js';
import { fixtureRepo, until } from '../workers/fixture.js';
import { CHECKPOINT_PROMPT, type Checkpoint, type Report } from '../workers/report.js';
import type { Booted } from './boot.js';
import { parseCheckpoint, pausedBy } from './legs.js';
import { vendorWaiting } from './silence.js';
import { indexOf } from './work-now.js';
import * as workerEnv from '../workers/env.js';
import * as owned from '../workers/owned.js';

/** How long a turn may go silent here, and more silence than four of those — what a bound has to survive. */
const TURN_MS = 600;
const SETTLE_MS = TURN_MS * 4;
const WAIT_MS = 30_000;
const CASE_MS = 90_000;
const TASK = '7';
const BRIEF = 'prove the lemma';
const STALLED = 'gpt-6-astra';
const CANNOT_CONNECT = 'can’t connect to the API';
const WENT_ON = 'went on from the checkout';
/** How the checkpoint a replaced session leaves behind opens (`legs.ts CHECKOUT_RECOVERY`). */
const RECOVERY = 'Read git status, git diff and the commits';
/** The failure #2585, #2624 and #2572 died of: no session may be asked for a checkpoint it cannot write again. */
const NO_CHECKPOINT = 'no checkpoint came';
/** The context one stalled request reported, small enough that no ceiling, budget or leg cap can be mistaken for the
 *  bound these cases are about. */
const CONTEXT_TOKENS = 10;

/** What a session does before the vendor stops answering it. Each of the two is work by `silence.ts hasWorked`, and
 *  neither answers the task: a call whose adapter names no id (so it cannot hold the turn clock open), or one billed
 *  request. `nothing` is #2585's quietest session, and the only shape the first fix bounded. */
type Worked = 'nothing' | 'tool' | 'usage';
const WORK_FIRST: Readonly<Record<Worked, readonly WorkerEvent[]>> = {
  nothing: [],
  tool: [toolEvent('Read', { file_path: 'lemma.md' })],
  usage: [{ type: 'usage', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: CONTEXT_TOKENS, costUsd: 0, window: null, model: null }],
};

/** What a session leaves in its checkout before it stalls, different in every session: nothing, a new file the repo does
 *  not track rewritten under the same name, or the tracked lemma rewritten past the 1 MiB a buffered `git diff` held
 *  (review #2879) — work the checkout-progress read has to see. */
type Writes = 'nothing' | 'untracked' | 'large' | 'unreadable';
const LARGE_LINES = 12_000;
/** The checkout's index made unreadable: every progress read fails, each in a throwaway index of its own. */
const unreadable = async (cwd: string): Promise<void> => {
  const index = await indexOf(cwd);
  if (index !== null) await chmod(index, 0);
};
const WRITE: Readonly<Record<Writes, (cwd: string, n: number) => Promise<void>>> = {
  nothing: () => Promise.resolve(),
  untracked: (cwd, n) => writeFile(join(cwd, 'draft.md'), `step ${String(n)} of the proof\n`),
  large: (cwd, n) => writeFile(join(cwd, 'lemma.md'), `step ${String(n)}\n${`${'x'.repeat(99)}\n`.repeat(LARGE_LINES)}`),
  unreadable,
};

/** Every session this task was given, the one input each was handed, and the answer a session gives once the test
 *  lets it speak — null while the vendor is stalled, which is every session before the pause. */
type Sessions = { ids: string[]; inputs: string[]; answer: string | null; stalls: boolean; works: Worked; writes: Writes; close?: () => Promise<void> };

/** Resolved when the runner's clock ends the turn, which is the only thing a stalled session waits for. */
const ends = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    signal.addEventListener('abort', () => { resolve(); }, { once: true });
  });

/** A worker whose turn produces what its case asks for and then nothing at all, ending only when it is stopped — with,
 *  where the case asks for it, the vendor's own retry line and wait after the work, as #2585's sessions had: a call
 *  made, then "can’t connect" until the clock ran out. Once `answer` is set it reports instead. */
const neverSpeaks = (s: Sessions): WorkerAdapter => ({
  capability: SCRIPTED,
  spawn: (o) => {
    const own = new AbortController();
    return {
      id: o.workerId,
      capability: SCRIPTED,
      interrupt: () => { own.abort(); return Promise.resolve(); },
      close: () => s.close?.() ?? Promise.resolve(),
      vendorWait: () => (s.stalls ? { model: STALLED, since: 0 } : null),
      async *send(input: string, signal?: AbortSignal) {
        s.ids.push(o.workerId);
        s.inputs.push(input);
        const said = s.answer;
        if (said !== null) { yield reportEvent(said); return; }
        for (const ev of WORK_FIRST[s.works]) yield ev;
        await WRITE[s.writes](o.cwd, s.ids.length);
        if (s.stalls) yield { type: 'retry', reason: CANNOT_CONNECT, attempt: 1, of: null, inMs: null };
        await ends(signal ?? own.signal);
        yield { type: 'error', message: 'interrupted' };
      },
    };
  },
});

type Run = { readonly b: Booted; readonly seen: readonly Stamped[]; readonly s: Sessions; readonly outcome: Promise<Result<Report, string>> };

/** Task 7 under way on a daemon of its own, on a worker that says nothing, with every event it emits recorded. */
const stalling = async (over: Partial<Sessions>): Promise<Run> => {
  const s: Sessions = { ids: [], inputs: [], answer: null, stalls: false, works: 'nothing', writes: 'nothing', ...over };
  const cwd = await fixtureRepo({ 'lemma.md': 'nothing proved yet\n' }, 'the lemma');
  const b = await mustBoot({ cwd, db: ':memory:', workers: 'cold', preferred: null, auth: NO_AUTH, turnMs: TURN_MS, adapters: [neverSpeaks(s)] });
  await b.tasks.setReviewMode('off');
  const { seen } = observed(b);
  if (b.runner === null) throw new Error('this boot has no runner');
  return { b, seen, s, outcome: b.runner.run(TASK, BRIEF, 'investigate') };
};

const failures = (seen: readonly Stamped[]): readonly string[] => seen.flatMap((e) => (e.type === 'task.failed' ? [e.message] : []));

/** The row once the restarts have stopped: waiting, with nothing failed. */
const bounded = async (r: Run): Promise<TaskRow | null> => {
  expect(await until(() => rowOf(r.b, TASK)?.state === 'paused', WAIT_MS)).toBe(true);
  expect(failures(r.seen)).toEqual([]);
  return rowOf(r.b, TASK);
};

const closed = async (r: Run): Promise<void> => {
  r.b.tasks.kill(TASK);
  await r.outcome;
  await r.b.stop();
};

/** One stalled task of its own, read once the restarts are bounded, and the daemon stopped after it — a read whose
 *  bound never arrives fails on that and still gives its daemon back. What `body` returns comes back. */
const heldAt = async <T>(over: Partial<Sessions>, body: (r: Run, row: TaskRow | null) => Promise<T> | T): Promise<T> => {
  const r = await stalling(over);
  try {
    return await body(r, await bounded(r));
  } finally {
    await closed(r);
  }
};

const onStall = (name: string, over: Partial<Sessions>, body: (r: Run, row: TaskRow | null) => Promise<void> | void): void => {
  it(name, () => heldAt(over, body), CASE_MS);
};

/** The paused row as its reader reads it: the sentence saying why it waits, and the checkpoint behind it. */
const waitingRow = (row: TaskRow | null): { readonly why: string; readonly cp: Checkpoint | null } => ({ why: pausedBy(row?.summary ?? '') ?? '', cp: parseCheckpoint(row?.checkpoint ?? null) });

/** A row with nothing of the worker's own on it still reads as a waiting task: a sentence saying why, the goal, and
 *  what is left — never a blank row, a bare `{}` and never an empty list shown as the task's state. */
const readsAsWaiting = (row: TaskRow | null): void => {
  const { why, cp } = waitingRow(row);
  expect(['', '[]', '{}', 'null', 'undefined']).not.toContain(why);
  expect(why.trim().split(/\s+/u).length).toBeGreaterThan(3);
  expect([cp?.goal, cp?.remaining.includes(BRIEF)]).toEqual([BRIEF, true]);
};

/** The pause lifted: the owner's `/resume`, on a vendor that answers again, finishes the task off its checkout —
 *  with nothing failed on the way, which is the whole of what a pause promises over a kill. The paused row is
 *  published before its worker closes; wait for that run unless the case exercises resume during cleanup. */
const resumedAndFinished = async (r: Run, afterResume?: () => void): Promise<void> => {
  if (afterResume === undefined) await r.outcome;
  r.s.answer = WENT_ON;
  const resumed = r.b.tasks.resume(TASK);
  // Resume may wait for the ending run, so release its cleanup before awaiting the result.
  afterResume?.();
  expect((await resumed).ok).toBe(true);
  expect(await until(() => rowOf(r.b, TASK)?.state === 'done', WAIT_MS)).toBe(true);
  expect([rowOf(r.b, TASK)?.summary, failures(r.seen)]).toEqual([WENT_ON, []]);
};

/** What the caller that ran the task was handed: its error, or '' where it was given an `ok` nobody can act on. */
const callerSaw = async (r: Run): Promise<string> => {
  const outcome = await r.outcome;
  return outcome.ok ? '' : outcome.error;
};

describe('a worker that never speaks', () => {
  // The regression: a vendor stall past the turn limit leaves the task waiting and then resumable, never failed.
  onStall('leaves a task whose vendor stalls past the turn limit waiting, and resumable, instead of restarting for ever', { stalls: true }, async (r, row) => {
    expect(row?.state).toBe('paused');
    // The row said the vendor wait while it waited, in the words the row's own reader reads back — naming the model the
    // task was leased on, which the row names (`legs.ts vendorLine`), or the vendor's own where the lease named none.
    const leased = r.seen.flatMap((e) => (e.type === 'task.started' ? [e.model ?? STALLED] : [])).at(0) ?? STALLED;
    expect(r.seen.flatMap((e) => (e.type === 'task.alert' ? [vendorWaiting(e.detail)] : []))).toContain(leased);
    // A silent session is still replaced — the work in its checkout is the point — and then the restarts stop.
    expect(r.s.ids.length).toBeGreaterThan(1);
    // The pause is the owner's to lift, and the session that takes it up finishes the task.
    await resumedAndFinished(r);
  });

  // The path the fix adds: the restarts are counted and the count ends in a pause — not in the leg cap, the budget
  // or the stuck-repeat kill, none of which a session that spends nothing ever reaches.
  onStall('bounds the restarts with a pause rather than a kill, one session per hand-over', {}, (r, row) => {
    expect(row?.state).toBe('paused');
    expect(r.s.ids.length).toBeGreaterThan(1);
    expect(r.seen.filter((e) => e.type === 'worker.rotated')).toHaveLength(r.s.ids.length - 1);
    expect(r.seen.filter((e) => e.type === 'task.alert' && e.kind === 'kill')).toEqual([]);
  });

  // Nothing to show: the worker said no word, so the row has only what the task itself knows. It must still read as
  // a waiting task — the goal, what is left, and a sentence saying why — never a blank row or a bare `{}`.
  onStall('shows the goal and what is left on the paused row where the worker said no word at all', {}, (_r, row) => {
    readsAsWaiting(row);
    expect(waitingRow(row).cp?.remaining.at(0) ?? '').toContain(RECOVERY);
  });

  // The caller that ran the task is told: the same words the row carries, as an error it can read — never an `ok`
  // nobody can act on, and never the "no checkpoint came" failure these three tasks died of.
  onStall('gives the pause to the caller that ran the task, and fails it for no missing checkpoint', {}, async (r, row) => {
    const error = await callerSaw(r);
    expect(error).toBe(row?.summary);
    expect(pausedBy(error)).not.toBeNull();
    expect(error).not.toContain(NO_CHECKPOINT);
  });

  // What the bound refuses is one more silent session. Past the pause the task takes no session, is asked for no
  // checkpoint the stalled vendor could not write, and stays waiting however long the silence goes on.
  onStall('refuses one more silent session after the bound, and asks no stalled session for a checkpoint', {}, async (r) => {
    const atPause = r.s.ids.length;
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    expect([r.s.ids.length, rowOf(r.b, TASK)?.state]).toEqual([atPause, 'paused']);
    // One brief per session, and no checkpoint ask: a session that cannot answer is never asked twice.
    expect(new Set(r.s.ids).size).toBe(atPause);
    expect(r.s.inputs).not.toContain(CHECKPOINT_PROMPT);
  });

  // The pause crosses to the bus as the event that carries it — `why` and `lift` typed strings off `task.paused`,
  // read here through a signature that would not compile against an untyped payload.
  onStall('says the pause on the bus as a typed task.paused, with the /resume that lifts it', {}, (r, row) => {
    const said = r.seen.flatMap((e) => (e.type === 'task.paused' ? [e] : []));
    expect(said).toHaveLength(1);
    const why = (e: Extract<Stamped, { readonly type: 'task.paused' }> | undefined): string => e?.why ?? '';
    const lift = (e: Extract<Stamped, { readonly type: 'task.paused' }> | undefined): string => e?.lift ?? '';
    expect(why(said.at(0))).toBe(pausedBy(row?.summary ?? ''));
    expect(lift(said.at(0))).toBe(resumeLift(TASK));
  });
});

describe('a worker that works once and then stalls', () => {
  // The regression: a session that made one tool call and then went quiet past the turn limit is still a stalled
  // session. The task waits with its work and resumes; before the fix `touched` made each of these sessions count as
  // a worker that had got going, the count went back to 0 at every hand-over, and the restarts never stopped.
  it('leaves a task whose vendor stalls after a tool call waiting, and resumable, not restarting for ever', async () => {
    // A pause is visible before the pool finishes ending its leg. Hold that cleanup open as a busy host can.
    const cleanup = Promise.withResolvers<undefined>();
    const ending = vi.spyOn(owned, 'endLeg').mockImplementation(async () => {
      await cleanup.promise;
      return ok({ count: 0, kb: 0, forced: 0 });
    });
    const closing = Promise.withResolvers<undefined>();
    let closedSessions = 0;
    const close = (): Promise<void> => {
      closedSessions += 1;
      return closedSessions === KILL.silentSessions ? closing.promise : Promise.resolve();
    };
    // The gate captures its lookup at boot. Let the first admission through, then refuse a host scan on resume.
    let resuming = false;
    const scan = vi.spyOn(workerEnv, 'lookDoors').mockImplementation(() => {
      if (resuming) throw new Error('the host’s door block is unavailable');
      return null;
    });
    try {
      const r = await stalling({ stalls: true, works: 'tool', close });
      try {
        const row = await bounded(r);
        // The pause is visible while its worker still closes. Release it here: the run settles asynchronously.
        closing.resolve(undefined);
        expect([row?.state, failures(r.seen)]).toEqual(['paused', []]);
        // Every session really did work before it stalled: this bound is not the "never spoke" one.
        expect(r.seen.filter((e) => e.type === 'worker.tool')).toHaveLength(r.s.ids.length);
        expect(r.s.ids.length).toBeGreaterThan(1);
        const atPause = r.s.ids.length;
        resuming = true;
        await resumedAndFinished(r, () => { cleanup.resolve(undefined); });
        expect(r.s.ids).toHaveLength(atPause + 1);
      } finally { closing.resolve(undefined); cleanup.resolve(undefined); await closed(r); }
      expect(scan).not.toHaveBeenCalled();
    } finally { closing.resolve(undefined); cleanup.resolve(undefined); ending.mockRestore(); scan.mockRestore(); }
  }, CASE_MS);

  // The path the fix adds, stated as what it may not read: the bound counts stalled sessions, and a session that
  // worked before the vendor stopped answering is one of them. Both arms are the same stall, so they stop together.
  it('bounds a stall that followed work in as many sessions as one that followed none', async () => {
    const quiet = await heldAt({ stalls: true }, (r) => r.s.ids.length);
    const worked = await heldAt({ stalls: true, works: 'usage' }, (r) => r.s.ids.length);
    expect(worked).toBe(quiet);
    expect(quiet).toBeGreaterThan(1);
  }, CASE_MS * 2);

  // Nothing to show: a tool call is no report, so the row holds only what the task itself knows. It must still read as
  // a waiting task, and say where the work it did is — the checkout is the whole point of waiting rather than failing.
  onStall('shows the goal, what is left and the checkout the work sits in after a session worked and stalled', { stalls: true, works: 'tool' }, (_r, row) => {
    readsAsWaiting(row);
    expect(row?.worktree ?? '').not.toBe('');
    expect(row?.branch ?? '').not.toBe('');
  });

  // The caller that ran the task is told, in the row's own words — never an `ok` nobody can act on, and never the
  // "no checkpoint came" failure, which is what these three tasks died of while their work sat in their worktrees.
  onStall('gives the stall-after-work pause to its caller, never a missing-checkpoint failure', { stalls: true, works: 'usage' }, async (r, row) => {
    const error = await callerSaw(r);
    expect([pausedBy(error), error.includes(NO_CHECKPOINT)]).toEqual([waitingRow(row).why, false]);
    expect(failures(r.seen)).toEqual([]);
  });

  // What every restart is handed is the last checkpoint, and the recovery line already on it is an input the next
  // hand-over cannot use again: it is refused rather than stacked, so what is left stays readable after any number of
  // stalled sessions — the goal and the brief, under one recovery line.
  onStall('refuses the recovery line already on the checkpoint instead of stacking one per stalled session', { stalls: true, works: 'tool' }, (r, row) => {
    const { cp } = waitingRow(row);
    const recovery = (cp?.remaining ?? []).filter((line) => line.includes(RECOVERY));
    expect(recovery).toHaveLength(1);
    expect(cp?.remaining.at(0)).toBe(recovery.at(0));
    expect(cp?.remaining).toContain(BRIEF);
    expect(cp?.open_questions).toEqual([]);
    expect(r.s.ids.length).toBeGreaterThan(1);
  });

  // The bound counts sessions that left the checkout where it was. Review #2879: the read hashed the new files' names
  // and a diff git refused past 1 MiB, so a session that rewrote a new file, or left a large diff, stood still and a
  // working task was paused after three sessions. Each case here takes one session more than the bound allows.
  it.each(['untracked', 'large'] as const)('never pauses a task whose stalled sessions each left new work in the checkout (%s)', async (writes) => {
    const r = await stalling({ stalls: true, works: 'tool', writes });
    try {
      expect(await until(() => r.s.ids.length > KILL.silentSessions, WAIT_MS)).toBe(true);
      expect(rowOf(r.b, TASK)?.state).not.toBe('paused');
      expect([r.seen.filter((e) => e.type === 'task.paused'), failures(r.seen)]).toEqual([[], []]);
    } finally {
      await closed(r);
    }
  }, CASE_MS);

  // A checkout git cannot read is no progress: each failed read named its own throwaway index, so before the fix every
  // session read as new work and a stalled task on a broken checkout was replaced for ever.
  onStall('pauses a stalled task whose checkout git cannot read, as one that stood still', { stalls: true, works: 'tool', writes: 'unreadable' }, (r, row) => {
    expect(r.seen.filter((e) => e.type === 'task.paused')).toHaveLength(1);
    expect([failures(r.seen), row?.state]).toEqual([[], 'paused']);
  });

  // Each stalled session is handed on to the next as `worker.rotated`, whose `from`, `to` and `contextTokens` are read
  // here through signatures that would not compile against an untyped payload: the reading the stalled request billed
  // crosses with it, so the next session's row starts from a number and not from a guess.
  onStall('hands each stalled session on to the next as a typed worker.rotated, in order', { stalls: true, works: 'usage' }, (r) => {
    type Rotated = Extract<Stamped, { readonly type: 'worker.rotated' }>;
    const said = r.seen.flatMap((e) => (e.type === 'worker.rotated' ? [e] : []));
    expect(said.map((e: Rotated): string => e.from)).toEqual(r.s.ids.slice(0, -1));
    expect(said.map((e: Rotated): string => e.to)).toEqual(r.s.ids.slice(1));
    expect(said.map((e: Rotated): number => e.contextTokens)).toEqual(r.s.ids.slice(1).map(() => CONTEXT_TOKENS));
  });
});
