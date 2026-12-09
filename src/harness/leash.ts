// The leash (part E item 4): how far one task may go around the loop before it is **parked** rather than
// handed to a person.
//
// Nothing waits on a human, so the two shapes that used to end in a card end in a park instead. Both counts
// are `core/budgets.ts`'s (R8); what each one counts is here, because a number without its reading is a number
// the next session will argue with:
//
//   - **three judge blocks in a row.** A block is a decision that ended `parked`: the judge routed this task's
//     act to a floor and it was not done (`permissions.ts`, `floors.ts`). Three running means the task is
//     fighting a rule it will not win, and every further leg is spend against a wall. Any decision of the
//     task's that went **through** clears the run — a worker that got past the rule is not fighting it — so
//     "in a row" is a property of this task's own stream and not of the clock.
//   - **eight pushed-back decisions** in one run of the task: from a worker starting on it to the task ending, or to a
//     pause landing on it — the runner says a landed pause as the run failing, and a `/resume` is a new start. A
//     decision of the task's that did not stand: the verifier refused its report, a review sent it back with
//     blockers, or you told it otherwise. Eight is thrashing, whatever each one was about, and the shape is the
//     same whether the pushes came from a machine or from you.
//
// **One run, not the task's whole life** (R20 pass 6, filed; ruled 2026-09-14). This said "whole life" while a start
// and an end both cleared the count, so eight was never reachable from the verifier or a review. The run is the
// right span, and the words were what was wrong. The park is a pause, and only a running task takes one: a count
// kept past a task's end could only fire on the run somebody started after it — a `/resume`, which is you saying
// otherwise, the one thing that clears a park. Every push a machine makes already has a tighter cap that ends the
// run first: the verifier fails the task once its retries are spent (`KILL.verifyRetries`), and the review a task's
// end starts sends back a task that is already done, its blockers going to a fix task of their own. What none of
// those caps bounds is the mix inside one run, which reaches eight only with pushes you typed — a `/tell`, or a
// `/review` of the running task — on top of what the verifier can refuse. `leash.test.ts` pins the reach and both
// resets.
//
// Both end the same way and **never** as a question: the task is parked with its diff (its worktree and branch
// stay exactly where `/diff` reads them), its slot goes back, and the fleet moves on. The park itself is the
// caller's to perform, because who can stop a task is a fact about the attachment it runs in and not about the
// counting — which is all this file does.
import { LEASH } from '../core/budgets.js';
import type { EventBus, Stamped } from '../core/events.js';
import type { TaskControls } from '../tools/types.js';
import { taskIn, type Store } from '../memory/store.js';
import type { Repos } from './repos.js';
import { byTheLeash, leashPausing, NO_DEADLINE } from './park.js';
import { blockingOf } from './severity.js';

/** The park a leashed task gets: which repo it runs in, which task, and the sentence that says why. */
export type Leashed = { readonly repo: string; readonly taskId: string; readonly why: string };

export type LeashOptions = {
  readonly bus: EventBus;
  /** Stop this task and say so; false when the task could not be stopped, which is no park. Called at most once per
   *  run of a task: a task already parked is left alone until something starts it again. */
  readonly park: (l: Leashed) => boolean;
};

export type Leash = { readonly stop: () => void };

/** **The park, said** — the decision a leashed task's repo records once its runner has been told to pause it. One
 *  spelling for the daemon that performs it and for every test that stands in for the daemon, because what a goal
 *  counts as a parked task is this sentence and nothing looser (R7, R20 pass 6 B5). */
export const leashPark = (bus: EventBus, l: Leashed): void => {
  bus.emit({ type: 'supervisor.decided', taskId: l.taskId, what: byTheLeash(l.why), outcome: 'parked', rule: '', lift: `/resume ${l.taskId} once the rule it is fighting is settled`, until: NO_DEADLINE, routine: false });
};

/** **The park, performed** through the attachment the task runs in: its runner is told to pause it, with the leash's
 *  reason for the row, and only a pause the runner took is said. One it refused — a tester still writing the
 *  acceptance tests refuses a pause — never happened: said anyway, it counted toward the goal's pause while the task
 *  ran on, and read back as parked after a restart for as long as it stayed inside the replay window (R20 pass 7).
 *  A pause it took is on the row before the news, so a daemon that stops before it lands does not lose it
 *  (`park.ts` `leashPausing`, p15-park residual d). */
export const parkThrough = (at: { readonly tasks: Pick<TaskControls, 'pause'>; readonly bus: EventBus; readonly store: Pick<Store, 'updateTask' | 'task'> }, l: Leashed): boolean => {
  const paused = at.tasks.pause(l.taskId, byTheLeash(l.why));
  if (!paused.ok) return false;
  const was = taskIn(at.store, l.taskId)?.summary ?? '';
  at.store.updateTask(l.taskId, { summary: leashPausing(l.why) });
  untilLandedOrLifted(at, { taskId: l.taskId, was });
  leashPark(at.bus, l);
  return true;
};

/** A task that finished or failed is a task whose counts mean nothing any more. */
const overFor = (e: Stamped): string | null =>
  e.type === 'task.done' || e.type === 'task.failed' || e.type === 'task.paused' ? e.taskId : null;

/** **The row's note lasts as long as the pause it says is coming** (R20 review of 678e273). The runner's own ending
 *  writes over it, and the watch ends there. A worker starting on the task first means the pause was spent with an
 *  attempt that never got going — the runner hands such a task to the next adapter without a word — and a start
 *  lifts a park here and in `goal-pause.ts` alike, so the note goes with it: left, a restart during that run landed a
 *  pause nobody held. What goes back is what the row said before the note, `was`, not nothing: a review task's row
 *  says what it reviews and its price, and a lift that wrote '' left "nothing reported yet" for the rest of the run
 *  (R20 re-review of 5a57071, nit). */
const untilLandedOrLifted = (at: { readonly bus: EventBus; readonly store: Pick<Store, 'updateTask'> }, row: { readonly taskId: string; readonly was: string }): void => {
  const off = at.bus.subscribe((e) => {
    const lifted = e.type === 'task.started' && e.taskId === row.taskId;
    if (lifted) at.store.updateTask(row.taskId, { summary: row.was });
    if (lifted || overFor(e) === row.taskId) off();
  });
};

type Kind = 'block' | 'through' | 'back' | 'over' | 'restart';

/** What one decision of the supervisor's is: a wall, or getting past one. A **goal's** own id is never a
 *  task's (`/kill g1` tells them apart the same way), and a goal parking is not a task hitting a wall —
 *  counting it would leash the goal that the parks were counted for. */
const decided = (taskId: string, outcome: 'allowed' | 'parked'): { readonly taskId: string; readonly kind: Kind } | null =>
  taskId === '' || taskId.startsWith('g') ? null : { taskId, kind: outcome === 'parked' ? 'block' : 'through' };

/** What one event is to the leash. */
const readsAs = (e: Stamped): { readonly taskId: string; readonly kind: Kind } | null => {
  if (e.type === 'supervisor.decided') return decided(e.taskId, e.outcome);
  if (e.type === 'task.verified') return e.passed ? null : { taskId: e.taskId, kind: 'back' };
  if (e.type === 'task.reviewed') return blockingOf(e) === 0 ? null : { taskId: e.taskId, kind: 'back' };
  // A `/resume`'s words are a go-ahead to a stopped task (`boot.ts resume`), not its work pushed back.
  if (e.type === 'task.told') return e.atResume === true ? null : { taskId: e.taskId, kind: 'back' };
  // Started again is what a `/resume` of a parked task looks like: the counts go, and so does the park.
  if (e.type === 'task.started') return { taskId: e.taskId, kind: 'restart' };
  const over = overFor(e);
  return over === null ? null : { taskId: over, kind: 'over' };
};

type Run = { blocks: number; back: number };

/** A task's counts once one more event of `kind` is read: a wall, a way through it, or a decision pushed back. */
const counted = (run: Run | undefined, kind: Kind): Run => {
  const next = run ?? { blocks: 0, back: 0 };
  if (kind === 'block') next.blocks += 1;
  else if (kind === 'through') next.blocks = 0;
  else next.back += 1;
  return next;
};

/** Why this task is being parked, in the words the row and the digest both carry. */
const reason = (run: Run): string | null => {
  if (run.blocks >= LEASH.blocksInARow) return `${String(run.blocks)} judge blocks in a row: it is fighting a rule, not writing code`;
  return run.back >= LEASH.pushedBack ? `${String(run.back)} of its decisions were pushed back: it is going round, not forward` : null;
};

export const createLeash = (o: LeashOptions): Leash => {
  const runs = new Map<string, Run>();
  /** Tasks this leash has already parked. **Once per run**: a worker asked to stop does not stop the instant
   *  it is asked — it finishes the leg and checkpoints — so without this the walls it hits on the way out
   *  would park it a second and a third time, each with a row and a digest line of its own. It is a `/resume`
   *  that clears it, and only that: the developer saying otherwise is the one thing that should. */
  const parked = new Set<string>();
  const off = o.bus.subscribe((e) => {
    const read = readsAs(e);
    if (read === null) return;
    if (read.kind === 'restart') {
      runs.delete(read.taskId);
      parked.delete(read.taskId);
      return;
    }
    // A task that ended, or whose pause landed, gets a clean slate: its run is over. The daemon could not park it
    // now whatever the count said — no worker is left to pause, so `parkThrough` says no — so what this keeps true
    // is the count itself: it is one run's, and it does not outlive the run it counted (R20 pass 6, ruled above).
    if (read.kind === 'over') {
      runs.delete(read.taskId);
      return;
    }
    const run = counted(runs.get(read.taskId), read.kind);
    runs.set(read.taskId, run);
    const why = reason(run);
    if (why === null) return;
    // Off the counts before the park, not after: parking emits a decision of its own, and a leash that was
    // still counting would read its own park as the fourth block.
    runs.delete(read.taskId);
    if (parked.has(read.taskId)) return;
    parked.add(read.taskId);
    // A park that did not happen is not held against the task: the next run of walls may park it.
    if (!o.park({ repo: e.repo ?? '', taskId: read.taskId, why })) parked.delete(read.taskId);
  });
  return { stop: off };
};

/** **Nothing waits on a human** (part E item 4): "a task that cannot get past the rules is parked, never escalated" is
 *  a promise made across every repo the daemon runs.
 *
 *  The leash counts on the bus that hears every attachment, and parks through the attachment the event came from —
 *  the row and the digest belong to that repo; one another process runs is that process's to park. The park is the
 *  runner's own pause: the worker stops at its next checkpoint, so the work is checkpointed rather than thrown away,
 *  and the worktree and branch stay exactly where `/diff` reads them. That is what "park it with the diff" means
 *  here; nothing copies a patch anywhere. */
export const leashRepos = (bus: EventBus, repos: Pick<Repos, 'of'>): Leash =>
  createLeash({
    bus,
    park: (l) => {
      const at = repos.of(l.repo);
      // The row first, then the news: the pause carries the reason into the row the runner writes when the
      // worker lands, and the decision is what the digest reads. Nobody is asked, at either step.
      return at !== null && parkThrough(at, l);
    },
  });
