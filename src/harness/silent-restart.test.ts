// **A session that never speaks is replaced, never paused for it** (the review of task #2690; owner, 2026-12-13).
//
// The turn clock measures silence, so a stalled vendor's session is replaced from its checkout instead of being asked
// for a checkpoint it cannot write: #2585, #2624 and #2572 all failed "no checkpoint came" on 2026-10-28, with their
// work still in the worktree, while gpt-6-astra could not connect ("can't connect to the API", 14 times in the hour to
// 18:40). Three silent sessions in a row then paused the task. Restarting a silent session is a recovery, and only money
// may hold work: the task keeps its WIP slot and takes a fresh session every turn limit until a session answers, its
// token budget is spent, or you stop it. A task is never paused or failed for this.
//
// The cases run each arm — a session that says nothing at all, one that is the vendor's own retry and wait, and one
// that works first (a tool call, or one billed request) — and the replacing has to be the same for all of them.
//
// The turn limit is the test's (`turnMs`); the mechanism is the product's. A limit this short is also when the quiet turn
// is first looked at (`silence.ts turnWatch` arms at the smaller of it and `WORKER.firstEventMs`), so the vendor wait is
// said on the row before the session is replaced, with no clock of the product's mocked.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import type { Result } from '../core/result.js';
import { ranLong } from '../core/words.js';
import { mustBoot, NO_AUTH, observed, reportEvent, rowOf, toolEvent } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import type { WorkerAdapter, WorkerEvent } from '../workers/adapter.js';
import { fixtureRepo, until } from '../workers/fixture.js';
import { CHECKPOINT_PROMPT, type Report } from '../workers/report.js';
import type { Booted } from './boot.js';
import { parseCheckpoint } from './legs.js';
import { vendorWaiting } from './silence.js';

/** How long a turn may go silent here. */
const TURN_MS = 600;
const WAIT_MS = 30_000;
const CASE_MS = 90_000;
/** One session more than the three in a row that used to pause the task. */
const SESSIONS = 4;
const TASK = '7';
const BRIEF = 'prove the lemma';
const STALLED = 'gpt-6-astra';
const CANNOT_CONNECT = 'can’t connect to the API';
const WENT_ON = 'went on from the checkout';
/** How the checkpoint a replaced session leaves behind opens (`legs.ts CHECKOUT_RECOVERY`). */
const RECOVERY = 'Read git status, git diff and the commits';
/** The context one stalled request reported, small enough that no ceiling or budget can be mistaken for what these
 *  cases are about. */
const CONTEXT_TOKENS = 10;

/** What a session does before the vendor stops answering it. Each of the two is work by `silence.ts hasWorked`, and
 *  neither answers the task: a call whose adapter names no id (so it cannot hold the turn clock open), or one billed
 *  request. `nothing` is #2585's quietest session. */
type Worked = 'nothing' | 'tool' | 'usage';
const WORK_FIRST: Readonly<Record<Worked, readonly WorkerEvent[]>> = {
  nothing: [],
  tool: [toolEvent('Read', { file_path: 'lemma.md' })],
  usage: [{ type: 'usage', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: CONTEXT_TOKENS, costUsd: 0, window: null, model: null }],
};

/** Every session this task was given, the one input each was handed, and the answer a session gives once the test
 *  lets it speak — null while the vendor is stalled. */
type Sessions = { ids: string[]; inputs: string[]; answer: string | null; stalls: boolean; works: Worked };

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
      close: () => Promise.resolve(),
      vendorWait: () => (s.stalls ? { model: STALLED, since: 0 } : null),
      async *send(input: string, signal?: AbortSignal) {
        s.ids.push(o.workerId);
        s.inputs.push(input);
        const said = s.answer;
        if (said !== null) { yield reportEvent(said); return; }
        for (const ev of WORK_FIRST[s.works]) yield ev;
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
  const s: Sessions = { ids: [], inputs: [], answer: null, stalls: false, works: 'nothing', ...over };
  const cwd = await fixtureRepo({ 'lemma.md': 'nothing proved yet\n' }, 'the lemma');
  const b = await mustBoot({ cwd, db: ':memory:', workers: 'cold', preferred: null, auth: NO_AUTH, turnMs: TURN_MS, adapters: [neverSpeaks(s)] });
  await b.tasks.setReviewMode('off');
  const { seen } = observed(b);
  if (b.runner === null) throw new Error('this boot has no runner');
  return { b, seen, s, outcome: b.runner.run(TASK, BRIEF, 'investigate') };
};

/** Whatever stopped the task other than a session answering: a pause, a failure, a kill. */
const stops = (seen: readonly Stamped[]): readonly string[] =>
  seen.flatMap((e) => (e.type === 'task.failed' ? [e.message] : e.type === 'task.paused' ? [e.why] : e.type === 'task.alert' && e.kind === 'kill' ? [e.detail] : []));

/** One stalled task of its own, read once it has taken `SESSIONS` sessions, and the daemon stopped after it. */
const replacing = (name: string, over: Partial<Sessions>, body: (r: Run) => Promise<void> | void): void => {
  it(name, async () => {
    const r = await stalling(over);
    try {
      expect(await until(() => r.s.ids.length >= SESSIONS, WAIT_MS)).toBe(true);
      expect([rowOf(r.b, TASK)?.state, stops(r.seen)]).toEqual(['running', []]);
      await body(r);
    } finally {
      r.b.tasks.kill(TASK);
      await r.outcome;
      await r.b.stop();
    }
  }, CASE_MS);
};

describe('a worker that never speaks', () => {
  for (const works of ['nothing', 'tool', 'usage'] as const) {
    replacing(`keeps replacing a stalled session from its checkout, never pausing or failing the task (${works} first)`, { stalls: true, works }, (r) => {
      // One brief per session, and no checkpoint ask: a session that cannot answer is never asked for one.
      expect(new Set(r.s.ids).size).toBe(r.s.ids.length);
      expect(r.s.inputs).not.toContain(CHECKPOINT_PROMPT);
      expect(r.seen.filter((e) => e.type === 'task.paused')).toEqual([]);
    });
  }

  replacing('keeps replacing a session that says nothing at all, with no vendor wait either', {}, (r) => {
    expect(r.s.inputs).not.toContain(CHECKPOINT_PROMPT);
  });

  // The row said the vendor wait while it waited, in the words the row's own reader reads back — naming the model the
  // task was leased on, which the row names (`legs.ts vendorLine`), or the vendor's own where the lease named none.
  replacing('says the vendor wait on its row while the sessions are replaced', { stalls: true }, (r) => {
    const leased = r.seen.flatMap((e) => (e.type === 'task.started' ? [e.model ?? STALLED] : [])).at(0) ?? STALLED;
    expect(r.seen.flatMap((e) => (e.type === 'task.alert' ? [vendorWaiting(e.detail)] : []))).toContain(leased);
  });

  // What every restart is handed is the last checkpoint, and the recovery line already on it is an input the next
  // hand-over cannot use again: it is refused rather than stacked, so what is left stays readable after any number of
  // stalled sessions — the goal and the brief, under one recovery line.
  replacing('refuses the recovery line already on the checkpoint instead of stacking one per stalled session', { stalls: true, works: 'tool' }, (r) => {
    const cp = parseCheckpoint(rowOf(r.b, TASK)?.checkpoint ?? null);
    const recovery = (cp?.remaining ?? []).filter((line) => line.includes(RECOVERY));
    expect(recovery).toHaveLength(1);
    expect(cp?.remaining.at(0)).toBe(recovery.at(0));
    expect(cp?.remaining).toContain(BRIEF);
    expect(cp?.goal).toBe(BRIEF);
    expect([cp?.needs_answer, cp?.open_questions]).toEqual([[], []]);
  });

  // Each stalled session is handed on to the next as `worker.rotated`, whose `from`, `to` and `contextTokens` are read
  // here through signatures that would not compile against an untyped payload: the reading the stalled request billed
  // crosses with it, so the next session's row starts from a number and not from a guess.
  replacing('hands each stalled session on to the next as a typed worker.rotated, in order', { stalls: true, works: 'usage' }, (r) => {
    type Rotated = Extract<Stamped, { readonly type: 'worker.rotated' }>;
    // A hand-over may be said before its session's brief is sent: only those whose next session has begun are read.
    const handed = Math.min(r.seen.filter((e) => e.type === 'worker.rotated').length, r.s.ids.length - 1);
    const said = r.seen.flatMap((e) => (e.type === 'worker.rotated' ? [e] : [])).slice(0, handed);
    expect(handed).toBeGreaterThanOrEqual(SESSIONS - 1);
    expect(said.map((e: Rotated): string => e.from)).toEqual(r.s.ids.slice(0, handed));
    expect(said.map((e: Rotated): string => e.to)).toEqual(r.s.ids.slice(1, handed + 1));
    expect(said.map((e: Rotated): number => e.contextTokens)).toEqual(said.map(() => CONTEXT_TOKENS));
  });

  replacing('says on the row, each time, why the session was ended and that the next goes on', { works: 'tool' }, (r) => {
    const said = r.seen.flatMap((e) => (e.type === 'task.alert' && e.detail === `${ranLong(TURN_MS)}; the next worker goes on from its checkout` ? [e] : []));
    expect(said).toHaveLength(r.seen.filter((e) => e.type === 'worker.rotated').length);
    expect(said.length).toBeGreaterThanOrEqual(SESSIONS - 1);
  });

  // The session that answers again takes the task up off its checkout and finishes it, with nothing failed on the way.
  replacing('finishes the task in the first session that answers again', { stalls: true, works: 'tool' }, async (r) => {
    r.s.answer = WENT_ON;
    const outcome = await r.outcome;
    expect([outcome.ok, rowOf(r.b, TASK)?.state, rowOf(r.b, TASK)?.summary, stops(r.seen)]).toEqual([true, 'done', WENT_ON, []]);
  });
});
