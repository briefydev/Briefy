// The runner's half of a park (P15): a task whose worker gave its process back while it waited on a person. The
// row says so the moment the process is gone, the answer is waited for with no process at all, and the task comes
// back on the same session with the answer as the first thing it reads — or, told to stop in the meantime, stops.
//
// It sits apart from `tasks.ts` because that file is at its line cap (R6), the same trade `gate.ts` made: the runner
// sequences legs, and this is what one leg ending in a park means for the next.
import { err, ok, type Result } from '../core/result.js';
import { PARKED_ROW, RESUMING_ROW, stopWords } from '../core/words.js';
import type { Parked } from '../workers/holds.js';
import type { Leased } from '../workers/pool.js';
import { CHECKPOINT_PROMPT, type Checkpoint, type Report } from '../workers/report.js';
import { board, fromCheckout, leg, pausedOf, pausedOutcome, type Leg, type Paused, type Progress, type TaskRunnerOptions } from './legs.js';
import { startupFailed } from './silence.js';
import { CAP_HANDOFF, type Alert } from './watch.js';

type Next = { readonly p: Progress; readonly input: string };
/** What the runner does after a leg: the task's outcome, or the next leg to run (`tasks.ts afterLeg`). */
type Step = { readonly outcome: Result<Report, string> } | { readonly next: Next };

export type Parking = {
  /** The worker on this task was parked: wait for its answers, then its next leg on the same session. null when it
   *  was not parked, which is every leg but the one a long wait ended — unless the task was stopped, parked or not. */
  readonly afterLeg: (p: Progress, kills: ReadonlyMap<string, string>) => Promise<Step | null>;
  /** The same, for a leg that is not the runner's own loop — the tester's (`tester.ts write`). */
  readonly resumed: (p: Progress) => Promise<Result<Next, string> | null>;
  /** The answers a checkpoint's open questions wait on between legs (`tasks.ts proceed`) — or the kill that landed
   *  while they were awaited. A kill takes their cards down (`wake`), so they come back at once, and whatever came next,
   *  the session continued or a rotation, ran a leg on a task already stopped (R20 review of loose-ends, B1). */
  readonly answers: (p: Progress, questions: readonly string[], kills: ReadonlyMap<string, string>) => Promise<Result<string, string>>;
  /** A worker that paused continues in place (`tasks.ts proceed`) — on the session it had, reopened first if the
   *  answers its checkpoint was waiting on took long enough to park it. Reached only after `answers` on the same
   *  lease, whose kills it reads again once a park still exiting is waited out. */
  readonly inPlace: (p: Progress, cp: Checkpoint, input: string) => Promise<Result<Next, string>>;
  /** The checkpoint the runner asks for mid-leg (`tasks.ts stopped`), run to its end across a park inside it. */
  readonly checkpoint: (p: Progress, kills: ReadonlyMap<string, string>, hold: (lease: Leased) => void) => Promise<Checkpointed>;
  /** A kill reached a task — yours, or a watch's: it stops waiting for an answer nobody will read, and the cards that
   *  answer would have come from come down. Parked or not: a card left up for a stopped task is a question the owner
   *  answers into nothing, and a run parked between legs waits on that card itself, not on the park. `stopped`: the
   *  task is being stopped, not nudged, and its cards say so to an answer that comes after (`ask.ts withdraw`). */
  readonly wake: (taskId: string, cause?: 'stopped') => void;
  /** Why this task must not go on — you stopped it, or one of its watches did — or null (`tasks.ts proceed`). */
  readonly killed: (taskId: string, kills: ReadonlyMap<string, string>) => string | null;
};

/** What a checkpoint ask left: the task on the session that answered it, what that leg wrote, and the leg itself —
 *  which is the one whose outcome stands, because the leg the runner interrupted ended in an error that was ours. A
 *  task stopped while the ask was parked is a leg whose error is the stop, so it ends the way every stop does.
 *  `over`: the first cap the ask's own turns crossed (`watch.ts ask`), which stops the task as the leg's would. */
export type Checkpointed = { readonly p: Progress; readonly paused: Paused | null; readonly leg: Leg; readonly over?: Alert };

/** What a resumed session reads when its park carried no words of its own — a wait between legs, whose answers
 *  already ride the continuation. */
const CONTINUE = 'Continue.';

/** Who paused a task whose card nobody answered, in `pausedOutcome`'s words (S57). */
const UNANSWERED = '— nobody answered its card, kept to ask again';

/** The outcome of a park put on the shelf (S57): wherever it was waited out, the task pauses on it. */
export const SHELVED = pausedOutcome(UNANSWERED);

/** A checkpoint the runner asked for, marked as one: it cut the worker's turn short to ask (`legs.ts cutShort`). */
const asked = (paused: Paused | null): Paused | null => (paused === null ? null : { ...paused, asked: true });

/** The near-cap turn closes the task instead of rotating into more work. Keep its checkpoint even if that turn
 *  crossed a cap; a missing answer falls back to git and the previous checkpoint, never another work leg. A session
 *  that went silent never closed it: it is replaced from its checkout as any silent leg is, and the fresh one is given
 *  the closing input again (a vendor stall is no step toward the cap, `legs.ts charged`). A turn that
 *  crossed a cap as it closed is still the graceful ending, said with the cap it crossed, so its rest is handed on as
 *  a closing turn's is (`goal-planning.ts handOnAlone`), and a hard stop's summary keeps its own `killed:`. */
export const nearCapEnd = (o: Pick<TaskRunnerOptions, 'store' | 'bus'>, p: Progress, r: Leg, at: { readonly input: string; readonly cap: Alert | null }): string | null => {
  if (at.input === '' || r.output?.kind === 'report' || r.timedOut === true) return null;
  board(o, p.taskId, { checkpoint: JSON.stringify(pausedOf(r)?.cp ?? fromCheckout(p, r).paused.cp) });
  if (at.cap === null) return CAP_HANDOFF;
  o.bus.emit({ type: 'task.alert', taskId: p.taskId, ...at.cap });
  return `${CAP_HANDOFF} — ${at.cap.detail}`;
};

export const createParking = (o: TaskRunnerOptions, stopped: (taskId: string) => string | undefined): Parking => {
  const wakes = new Map<string, () => void>();
  /** Per task, the resume whose leg is running: when that leg ends without another park, the answers it did not use
   *  go (`holds.ts`, R20 pass 8). */
  const resumes = new Map<string, () => void>();
  /** The loop's kills `answers` read, by the lease they waited on (loose-ends filing 7). `inPlace` comes next on that
   *  lease and may wait out a park still exiting, and a watch's kill landing in that wait woke it and was read as none —
   *  the session was reopened on a task the watch had stopped. By the lease and not the progress, which a caller may
   *  rebuild around it (R20 review of the rotate lane); weak, so a rotation, the other road from `answers`, leaves
   *  nothing behind. */
  const answeredOn = new WeakMap<Leased, ReadonlyMap<string, string>>();
  /** Whether the row still says the words a park wrote — only those are this file's to take back. Both of them: a
   *  session reopened checkpoints before any tool, and the rotation after it found "resuming" and left it standing
   *  (R20 review of the rotate lane's second round). */
  const saysAPark = (taskId: string): boolean => {
    const rows = o.store.tasks();
    return rows.ok && rows.value.some((r) => r.id === taskId && (r.lastAction === PARKED_ROW || r.lastAction === RESUMING_ROW));
  };
  // The row changes when the process is gone, which for a wait between legs is while the runner is still waiting on
  // the answers — so it is written off the pool's event rather than off the runner's own next step (R29).
  o.bus.subscribe((e) => {
    if (e.type === 'worker.parked') board(o, e.taskId, { lastAction: PARKED_ROW });
    // A rotation is the other way out of a park between legs, and its next worker never parked: the row stood on
    // "parked" over it until its first tool, through the whole of its boot (R20 review of the rotate lane, R29). A live
    // client never drew it — its tree builds the rotated-in worker unheld — but one attaching in those seconds restores
    // the tree off the rows, and drew that worker as held.
    else if (e.type === 'worker.rotated' && saysAPark(e.taskId)) board(o, e.taskId, { lastAction: '' });
  });
  /** Why this task must not come back: you stopped it, or one of its watches did. */
  const killedBy = (taskId: string, kills: ReadonlyMap<string, string>): string | null => {
    const byYou = stopped(taskId);
    if (byYou !== undefined) return stopWords(byYou, `killed by you: ${byYou}`);
    const watched = kills.get(taskId);
    return watched === undefined ? null : `killed: ${watched}`;
  };
  /** The kill, as the outcome a stopped task ends with — or null, and the task goes on. */
  const endedBy = (taskId: string, kills: ReadonlyMap<string, string>): Result<Next, string> | null => {
    const killed = killedBy(taskId, kills);
    return killed === null ? null : err(killed);
  };
  /** `kills`: what the task's own watches decided while it waited — a leg cap or a stuck loop is a kill too, and the
   *  resumed leg must not run on a task already stopped (R20 review, M4).
   *
   *  **Read before the wait as well as after it.** A kill that lands before the park wakes nothing — there is no wait
   *  yet to wake — so the tester's loop and the checkpoint ask, which reach here with no kill check of their own, sat
   *  on the card until its own clock refused it, up to ten minutes (R20 pass 8, filed).
   *
   *  **And read when nothing parked.** A kill takes its task's cards down (`wake`), so the checkpoint ask it lands in
   *  ends with a checkpoint instead of a park, and the answers a wait between legs was waiting on come back at once —
   *  and both of those went on to the next leg: a task you stopped ran one more (found writing `withdraw`, 2026-09-13). */
  /** **A park whose card nobody answered is never resumed into the refusal** (S57): every caller — the runner's loop,
   *  a wait between legs, the checkpoint ask, the tester — gets it back shelved, as `SHELVED`, and the task pauses on
   *  it, to raise that card again on `/resume`. */
  const resumed = async (p: Progress, kills: ReadonlyMap<string, string> = new Map()): Promise<Result<Next, string> | null> => {
    const parked = o.pool.parked(p.lease);
    // A leg that ended without a park ends the resume it ran on — and so does a task that stops here.
    if (parked === null) resumes.get(p.taskId)?.();
    resumes.delete(p.taskId);
    if (parked === null) return endedBy(p.taskId, kills);
    if (killedBy(p.taskId, kills) === null) await Promise.race([parked.answered, new Promise<void>((resolve) => wakes.set(p.taskId, resolve))]);
    wakes.delete(p.taskId);
    const killed = killedBy(p.taskId, kills);
    if (killed !== null) return err(killed);
    if (await parked.shelve()) return err(SHELVED);
    return reopened(p, parked);
  };
  /** The parked session opened again, its answers in, on the words it reads first. */
  const reopened = async (p: Progress, parked: Parked): Promise<Result<Next, string>> => {
    board(o, p.taskId, { lastAction: RESUMING_ROW });
    o.bus.emit({ type: 'worker.resuming', taskId: p.taskId, workerId: p.lease.worker.id });
    const back = await parked.resume();
    if (back.ok) resumes.set(p.taskId, back.value.over);
    return back.ok ? ok({ p: { ...p, lease: back.value.lease }, input: back.value.said === '' ? CONTINUE : back.value.said }) : back;
  };
  return {
    resumed,
    afterLeg: async (p, kills) => {
      const back = await resumed(p, kills);
      if (back === null) return null;
      return back.ok ? { next: back.value } : { outcome: back };
    },
    answers: async (p, questions, kills) => {
      answeredOn.set(p.lease, kills);
      const said = await o.pool.waitOn(p.lease, o.answerer.answer(p.taskId, questions));
      const killed = killedBy(p.taskId, kills);
      return killed === null ? ok(said) : err(killed);
    },
    inPlace: async (p, cp, input) => {
      board(o, p.taskId, { checkpoint: JSON.stringify(cp) });
      const back = await resumed(p, answeredOn.get(p.lease));
      if (back === null) return ok({ p: { ...p, prev: cp }, input });
      return back.ok ? ok({ p: { ...back.value.p, prev: cp }, input }) : back;
    },
    // **A park inside the checkpoint the runner asked for** (R20 pass 8, B5). A `/tell`, a pause, a switch or a
    // ceiling rotation interrupts a leg and asks for a checkpoint, and that leg can itself wait on a card long enough
    // to park — which ends it in an error. Read as "no checkpoint", the task fell through to the verifier, failed on
    // that error, and the answer went nowhere. It is the tester's loop again (`tester.ts write`): wait for the
    // answer with no process, come back on the same session, and let that leg's outcome stand.
    checkpoint: async (p, kills, hold) => {
      let on = p;
      let input = CHECKPOINT_PROMPT;
      let over: Alert | null = null;
      for (;;) {
        const ran = await leg(o, on, { input, checkpoint: input === CHECKPOINT_PROMPT, onAlert: () => undefined });
        on = ran.on;
        // Every turn of the ask, a park's resumed one too, is the interrupted leg's spend: counted here once each.
        const crossed = on.watch.ask(ran.spent);
        over ??= crossed;
        const back = await resumed(on, kills);
        const ended = over === null ? {} : { over };
        const stalled = ran.timedOut === true || (ran.error !== null && startupFailed(ran.error));
        if (back === null) return { ...(stalled ? fromCheckout(on, ran) : { p: on, paused: asked(pausedOf(ran)), leg: ran }), ...ended };
        if (!back.ok) return { p: on, paused: null, leg: { ...ran, output: null, error: back.error }, ...ended };
        hold(back.value.p.lease);
        ({ p: on, input } = back.value);
      }
    },
    wake: (taskId, cause) => {
      o.asker.withdraw(taskId, cause);
      wakes.get(taskId)?.();
    },
    killed: killedBy,
  };
};
