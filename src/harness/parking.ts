// The runner's half of a park (P15): a task whose worker gave its process back while it waited on a person. The
// row says so the moment the process is gone, the answer is waited for with no process at all, and the task comes
// back on the same session with the answer as the first thing it reads — or, told to stop in the meantime, stops.
//
// It sits apart from `tasks.ts` because that file is at its line cap (R6), the same trade `gate.ts` made: the runner
// sequences legs, and this is what one leg ending in a park means for the next.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { PARKED_ROW, RESUMING_ROW, stopWords } from '../core/words.js';
import type { Parked } from '../workers/holds.js';
import type { Leased } from '../workers/pool.js';
import { CHECKPOINT_PROMPT, type Checkpoint, type Report } from '../workers/report.js';
import { board, fromCheckout, leg, pausedOf, type Leg, type Paused, type Progress, type TaskRunnerOptions } from './legs.js';
import { startupFailed } from './silence.js';

type Next = { readonly p: Progress; readonly input: string };
/** What the runner does after a leg: the task's outcome, or the next leg to run (`tasks.ts afterLeg`). */
type Step = { readonly outcome: Result<Report, string> } | { readonly next: Next };

export type Parking = {
  /** The worker on this task was parked: wait for its answers, then its next leg on the same session. null when it
   *  was not parked, which is every leg but the one a long wait ended — unless the task was stopped, parked or not. */
  readonly afterLeg: (p: Progress) => Promise<Step | null>;
  /** The answers a checkpoint's open questions wait on between legs (`tasks.ts proceed`) — or the kill that landed
   *  while they were awaited. A kill takes their cards down (`wake`), so they come back at once, and whatever came next,
   *  the session continued or a rotation, ran a leg on a task already stopped (R20 review of loose-ends, B1). */
  readonly answers: (p: Progress, cp: Checkpoint) => Promise<Result<string, string>>;
  /** A worker that paused continues in place (`tasks.ts proceed`) — on the session it had, reopened first if the
   *  answers its checkpoint was waiting on took long enough to park it. Reached only after `answers` on the same
   *  lease. */
  readonly inPlace: (p: Progress, cp: Checkpoint, input: string) => Promise<Result<Next, string>>;
  /** The checkpoint the runner asks for mid-leg (`tasks.ts stopped`), run to its end across a park inside it. */
  readonly checkpoint: (p: Progress, hold: (lease: Leased) => void) => Promise<Checkpointed>;
  /** A kill reached a task: it stops waiting for an answer nobody will read, and the cards that
   *  answer would have come from come down. Parked or not: a card left up for a stopped task is a question the owner
   *  answers into nothing, and a run parked between legs waits on that card itself, not on the park. `stopped`: the
   *  task is being stopped, not nudged, and its cards say so to an answer that comes after (`ask.ts withdraw`). */
  readonly wake: (taskId: string, cause?: 'stopped') => void;
  /** Why this task must not go on — you stopped it — or null (`tasks.ts proceed`). */
  readonly killed: (taskId: string) => string | null;
};

/** What a checkpoint ask left: the task on the session that answered it, what that leg wrote, and the leg itself —
 *  which is the one whose outcome stands, because the leg the runner interrupted ended in an error that was ours. A
 *  task stopped while the ask was parked is a leg whose error is the stop, so it ends the way every stop does. */
export type Checkpointed = { readonly p: Progress; readonly paused: Paused | null; readonly leg: Leg };

/** What a resumed session reads when its park carried no words of its own — a wait between legs, whose answers
 *  already ride the continuation. */
const CONTINUE = 'Continue.';

/** A checkpoint the runner asked for, marked as one: it cut the worker's turn short to ask (`legs.ts cutShort`). */
const asked = (paused: Paused | null): Paused | null => (paused === null ? null : { ...paused, asked: true });

export const createParking = (o: TaskRunnerOptions, stopped: (taskId: string) => string | undefined, nobody: (taskId: string) => void, slotAgain: (taskId: string) => Promise<void>): Parking => {
  const wakes = new Map<string, () => void>();
  /** Per task, the resume whose leg is running: when that leg ends without another park, the answers it did not use
   *  go (`holds.ts`, R20 pass 8). */
  const resumes = new Map<string, () => void>();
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
  /** Why this task must not come back: you stopped it. Read before a park is waited out as well as after, and when
   *  nothing parked: a stop takes the task's cards down (`wake`), so the wait it lands in ends at once, and what came
   *  next ran one more leg on a task already stopped (2026-09-13). */
  const killedBy = (taskId: string): string | null => {
    const byYou = stopped(taskId);
    return byYou === undefined ? null : stopWords(byYou, `killed by you: ${byYou}`);
  };
  /** The slot its park gave back, taken again before its worker is; why the task must not go on, or null. */
  const placed = async (taskId: string): Promise<string | null> => {
    wakes.set(taskId, () => { o.slots.cancel(taskId); });
    const got = await tryCatch(() => slotAgain(taskId));
    wakes.delete(taskId);
    return killedBy(taskId) ?? (got.ok ? null : got.error.message);
  };
  /** A park waited out and its session opened again, with every answer it got or that nobody gave one: every caller — the
   *  runner's loop, a wait between legs, the checkpoint ask — goes on from here. */
  const resumed = async (p: Progress): Promise<Result<Next, string> | null> => {
    const parked = o.pool.parked(p.lease);
    // A leg that ended without a park ends the resume it ran on — and so does a task that stops here.
    if (parked === null) resumes.get(p.taskId)?.();
    resumes.delete(p.taskId);
    const before = killedBy(p.taskId);
    if (parked === null) return before === null ? null : err(before);
    if (before === null) await Promise.race([parked.answered, new Promise<void>((resolve) => wakes.set(p.taskId, resolve))]);
    wakes.delete(p.taskId);
    const killed = killedBy(p.taskId);
    if (killed !== null) return err(killed);
    board(o, p.taskId, { lastAction: RESUMING_ROW });
    o.bus.emit({ type: 'worker.resuming', taskId: p.taskId, workerId: p.lease.worker.id });
    const held = await placed(p.taskId);
    return held === null ? reopened(p, parked) : err(held);
  };
  /** The parked session opened again, its answers in, on the words it reads first. */
  const reopened = async (p: Progress, parked: Parked): Promise<Result<Next, string>> => {
    const back = await parked.resume();
    if (back.ok) resumes.set(p.taskId, back.value.over);
    if (back.ok && back.value.nobody) nobody(p.taskId);
    return back.ok ? ok({ p: { ...p, lease: back.value.lease }, input: back.value.said === '' ? CONTINUE : back.value.said }) : back;
  };
  return {
    afterLeg: async (p) => {
      const back = await resumed(p);
      if (back === null) return null;
      return back.ok ? { next: back.value } : { outcome: back };
    },
    answers: async (p, cp) => {
      for (const left of cp.open_questions) if (left.trim() !== '' && p.prev?.open_questions.includes(left) !== true) o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: `left open, asked of nobody: ${left}` });
      const said = await o.pool.waitOn(p.lease, o.answerer.answer(p.taskId, cp.needs_answer.filter((q) => q.trim() !== ''), cp.open_questions));
      // A park still ending gives its slot back at its end: past it, so whichever worker goes on has one.
      if (killedBy(p.taskId) === null) await o.pool.parked(p.lease)?.answered;
      const killed = killedBy(p.taskId) ?? await placed(p.taskId);
      return killed === null ? ok(said) : err(killed);
    },
    inPlace: async (p, cp, input) => {
      board(o, p.taskId, { checkpoint: JSON.stringify(cp) });
      const back = await resumed(p);
      if (back === null) return ok({ p: { ...p, prev: cp }, input });
      return back.ok ? ok({ p: { ...back.value.p, prev: cp }, input }) : back;
    },
    // **A park inside the checkpoint the runner asked for** (R20 pass 8, B5). A `/tell`, a pause, a switch or a
    // ceiling rotation interrupts a leg and asks for a checkpoint, and that leg can itself wait on a card long enough
    // to park — which ends it in an error. Read as "no checkpoint", the task fell through to the verifier, failed on
    // that error, and the answer went nowhere. So wait for the
    // answer with no process, come back on the same session, and let that leg's outcome stand.
    checkpoint: async (p, hold) => {
      let on = p;
      let input = CHECKPOINT_PROMPT;
      for (;;) {
        const ran = await leg(o, on, { input, checkpoint: input === CHECKPOINT_PROMPT, onAlert: () => undefined });
        on = ran.on;
        // Every turn of the ask, a park's resumed one too, is the interrupted leg's spend: counted here once each.
        on.watch.ask(ran.spent);
        const back = await resumed(on);
        const stalled = ran.timedOut === true || (ran.error !== null && startupFailed(ran.error));
        if (back === null) return stalled ? fromCheckout(on, ran) : { p: on, paused: asked(pausedOf(ran)), leg: ran };
        if (!back.ok) return { p: on, paused: null, leg: { ...ran, output: null, error: back.error } };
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
