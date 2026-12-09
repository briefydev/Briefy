// What has to be true before a worker starts, and what a waiting row says while it is not (P14). Three
// questions, all of them the same shape — is there room, is there money, will the vendor answer — and all three
// used to be answered nowhere:
//
//   - **the day.** `BUDGET.perDayUsd` was written down and enforced nowhere at all: the only live ceiling was a
//     goal's, and a typed line is a task (§25.26 row 10). It is asked before every spawn now, off the ledger.
//   - **the vendor's window.** A 429 is a "not yet", not a "no". The task queued behind it keeps its place, its
//     worktree and its id, where failing into the window lost all three for a wait of minutes.
//   - **the queue's own rows.** The position was stamped once, at enqueue, and never rewritten: a row that was
//     next still read `3 of 8` an hour later, and the rail drew that string as its reason (§25.26 row 11).
//
// It sits apart from `tasks.ts` because that file is at its line cap (R6) and this is a responsibility of its
// own: the runner sequences legs, and this decides whether there is to be a first one.
import { blockedOf, doorLine, firstLine, heldLine, queuedLine, type Limits } from '../core/limits.js';
import { loginCap, type Start } from '../core/pressure.js';
import { err, ok, type Result } from '../core/result.js';
import { taskStopReason, taskStopRevision } from './task-stop.js';
import { STARTING_ROW, stopWords } from '../core/words.js';
import type { EventBus } from '../core/events.js';
import { QUEUE_FULL, TOO_BIG, type Rank, type Semaphore } from '../core/semaphore.js';
import { taskIn, type Store } from '../memory/store.js';
import type { AdapterId } from '../workers/adapter.js';
import { doorsFull, lookDoors } from '../workers/env.js';
import type { Quota } from './quota.js';
import type { Assign, AssignTask, Placement } from './assign.js';
import { isFixLine } from './fix-line.js';
import { isHealLine } from './main-watch.js';
import { closedUnknown } from './spend-reservations.js';
import { admittedRequest, atRequestLimit, unreportedHold, type Admitted, type LimitDeps } from './request-room.js';
import { pausedOutcome, queuedPaused } from './legs.js';
import { waitFor } from '../core/wait.js';
import { goalHeld, heldByTheDay, pastTheDay, pausedByOwner } from './park.js';
import { allowanceRows, allowanceUnavailable, dayAllowance, reserveDayTokens, settleReservation, type SpendDispatch } from './spend.js';
import { askOf, callFit } from './spend-reservations.js';
import { rowSaved } from './row-news.js';


/** The longest one step of a wait may be, and how many steps a task will wait through. A plan window that
 *  reopens in four hours is still four hours away, so the wait is bounded — but it is taken in steps, and each
 *  step asks the vendor's own signal again, so a burst 429 that clears in seconds costs seconds. Past the last
 *  step the ranking decides, which puts a refused adapter last and answers honestly if nothing can run. */
const QUOTA_WAIT_MS = 60_000;
const QUOTA_STEPS = 5;

/** How often a start held by a full block of doors looks again, and how many looks it waits through — five minutes —
 *  before it is refused with the holders named: an orphan that holds the block for good never holds a start for ever. */
const DOOR_LOOK_MS = 1000;
const DOOR_LOOKS = 300;
/** What a start refused for want of a door ends with: who holds the block, and what lifts it. */
const noDoor = (holders: string): string => `no door to start on: all of Briefy's doors stayed taken for five minutes, held by ${holders}; stop what holds them and start it again`;
/** What a start killed before it had a slot or a door ends with. */
class SpendHeld extends Error {}
const KILLED_QUEUED = 'killed by you: stopped before it started';
/** A ledger claim closed as unknown (`spend-reservations.ts settleReservation`): said once, on the task. */
const UNREPORTED = 'This turn’s usage is not fully known: the tokens reserved for it stay counted as unknown and are never refunded.';
/** **The block of doors, as a start reads it**: a look at it, null while a look of the last second stands, and who
 *  holds it, or null (`env.ts lookDoors`, `doorsFull`). */
export type DoorLook = { readonly look: () => Promise<void> | null; readonly full: () => string | null };
/** A task looking at or waiting on the block: the words a kill or a `/pause` stopped it in ('' until one does), and
 *  what wakes its wait to say them. */
type Doorway = { stopped: string; wake: () => void };
type Holding = { readonly start: () => Start | undefined; readonly asked: Rank | undefined };

export type GateOptions = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly slots: Semaphore;
  readonly quota: Quota;
  readonly repo: string;
  readonly limits: () => Limits;
  /** How many workers this machine holds at once: what a waiting row names when the machine is what holds it. */
  readonly holds: () => number;
  /** Why a start placed as `start` is slowed by its plan's pace or the machine's load, or '' (`harness/pressure.ts`):
   *  what a waiting row names when pressure is what holds it. Absent where nothing presses — an eval, a test. */
  readonly slowed?: (start?: Start) => string;
  /** Where the task could run, best first: whether any of it bills a key decides which day it is held against (S115). */
  readonly assign: Pick<Assign, 'rank'>;
  /** The block of doors a start reads: the machine's own, unless a test is not about doors (`fixture.ts NO_DOORS`). */
  readonly doors?: DoorLook | undefined;
} & Pick<LimitDeps, 'asker' | 'nobodyAsked' | 'resumeHeld'>;

export type Gate = {
  /** Why this task is held, if the day is over its ceiling — '' every ordinary moment: the spend, in the words the
   *  runner pauses the task with (`park.ts heldByTheDay`), since a hold is not a failure (S115). A task held
   *  here is a decision nobody was asked about, so it is said where P12's decisions are read (`digest.ts`),
   *  with the standing rule that lifts it. **The day of the work this task could run on** (S115): one that can
   *  bill a key meets the whole day as it always has; one on plans alone meets only what its own workers billed,
   *  and never a key's earlier spend nor a token line a dollar rule scales (`spend.ts overDay`). */
  readonly overToday: (task: AssignTask) => string;
  /** `overToday`, then this dispatch's claim on its request (`request-room.ts`), reserved in the store before its worker
   *  is handed input (`spend.ts reserveDayTokens`), with — for work that can bill a key — its share of the day's tokens.
   *  '' reserved, or nothing to reserve on a route that reports no usage and is under its request's line. A dispatch
   *  naming a `call` is one call of its running leg, fitted to that leg's claim (`spend-reservations.ts callFit`). */
  readonly reserveToday: (task: AssignTask, workerId: string, dispatch: SpendDispatch) => string;
  /** The leg a reservation was made for has ended. Unresolved (silent, thrown, usage unaccounted) keeps the claim. */
  readonly settleSpend: (taskId: string, dispatch: SpendDispatch) => void;
  /** Every vendor this task could run on has shut its window: queue behind it rather than failing into it.
   *  Resolves when the shortest wait is up, when `stopped`, or after `QUOTA_STEPS` steps unless the vendor named its
   *  reset; a task holding a slot gives it back for the wait, waits the whole window, and takes a slot again through
   *  the queue before it resolves. */
  readonly waitOutQuota: (taskId: string, adapters: readonly AdapterId[], stopped?: () => boolean) => Promise<void>;
  /** A slot for this task, with its row saying which limit is holding it for as long as it waits. Rejects when
   *  the task is killed in the queue (M11.5); every waiting row is re-read either way. **Pressure is weighed for where the
   *  task is placed** (S213, `assign.rank`'s first choice, asked again at every decision): a plan's pace slows only a
   *  start on that plan, and one billed to a key meets the day's dollars and the machine alone. Before the slot, a full
   *  block of doors holds it with the holders on its row, and rejects with them past five minutes (`noDoor`). `kept`:
   *  a start that already had its place — a resume from a checkpoint, a wait carried over a restart, a goal's own
   *  answer — which the queue's bound never refuses (`Semaphore.rejoin`); a new build start past it rejects in the
   *  bound's words (`QUEUE_FULL`). */
  readonly slotFor: (task: AssignTask, rank?: Rank, expectedStopRevision?: number, place?: { readonly kept: boolean }) => Promise<void>;
  /** The task is over: its slot goes back, and every row behind it is re-read. */
  readonly freeSlot: (taskId: string) => void;
  /** The owner's override (`/first`, `task.first`): this repo's waiting task goes ahead of every rank and starts when
   *  the next slot it can use frees — it frees none and stops nothing — and every waiting row is re-read. The reply says
   *  so (`firstLine`), naming the login whose sessions are all running when that is what holds it. Refused for a task
   *  that is not waiting here. */
  readonly first: (taskId: string) => Result<string, string>;
  /** **A kill of a task not yet started**: one waiting for a door or a slot stops waiting, and its `slotFor` rejects as
   *  killed. False for a task waiting for neither. */
  readonly cancel: (taskId: string) => boolean;
  /** **`/pause` of a task waiting for a door or a slot** (S197): out of the queue, its row paused in `why`'s words, so
   *  only a `/resume` starts it. Null for a task not waiting here — a running one is the worker's to pause. */
  readonly pause: (taskId: string, why: string) => Result<string, string> | null;
  /** Hold this repo's waiting task where it stands, its row saying `held: <why>`; '' lifts it (`core/semaphore.ts
   *  hold`). False for a task not waiting here. */
  readonly hold: (taskId: string, why: string) => boolean;
};

/** Which rank a task waits in (S58): a heal of a red main, then a review or a review's fix — they unblock a merge —
 *  then new build work. `first` is never filed; only the owner's `/first` moves a task there. `asked` is the rank its
 *  start came in, where the row cannot say it: a review's fix sent back into the task's own session (`tell-card.ts`) waits
 *  as a review's fix does, and a heal sent back keeps its own better rank. */
const rankOf = (store: Store, taskId: string, asked?: Rank): Rank => {
  const row = taskIn(store, taskId);
  if (asked === 'first' || row === undefined) return asked ?? 'build';
  if (isHealLine(row.brief)) return 'heal';
  return asked === 'review' || row.reviewOf !== null || isFixLine(row.brief) ? 'review' : 'build';
};

/** What the owner would write to lift the day, in P12's own lift grammar (`memory/rules.ts` `liftOf`) — the
 *  same shape `floors.ts` hands back for a goal's overspend, rounded up to a whole dollar so the rule lasts
 *  past the task that provoked it. */
const dayRule = (dayUsd: number): string => `spend up to $${String(Math.ceil(dayUsd) + 1)} a day`;

/** What holds a task of a goal the owner paused (S197), or '': read at the take, so one launched or resumed while its
 *  goal is paused never slips through on a slot that is free. */
const goalHold = (store: Store, taskId: string): string => {
  const goalId = taskIn(store, taskId)?.goalId ?? null;
  const goals = goalId === null ? null : store.goals();
  const goal = goals?.ok === true ? goals.value.find((g) => g.id === goalId) : undefined;
  return goal !== undefined && pausedByOwner(goal) ? goalHeld(goal.id) : '';
};

export const createGate = (o: GateOptions): Gate => {
  /** This repo's tasks that are waiting for a slot, so their rows can be rewritten every time the queue moves. */
  const waiting = new Set<string>();
  /** What each waiting row last said, so a queue that moved without moving this row says nothing new about it. */
  const said = new Map<string, string>();
  /** The waiting tasks a `/pause` took out of the queue, and the words their rows are paused in. */
  const pausing = new Map<string, string>();
  /** Where each waiting task would be placed, as its slot asks it: what its row's `slowed:` is weighed for (S213). */
  const starts = new Map<string, () => Placement | undefined>();
  /** Tasks that hold a slot now, with the placement their take met and the rank it was asked in; a task in a vendor's shut
   *  window gives it back, and takes one again as it took that one. */
  const holding = new Map<string, Holding>();
  /** Tasks that gave their slot back to wait out a vendor's window and have not taken one again: `freeSlot` skips them. */
  const givenBack = new Set<string>();
  /** Preserve a machine or a full queue's refusal; otherwise say whether the owner paused or killed this queued start. */
  const slotFailed = (e: unknown, taskId: string, revision: number): never => {
    if (e instanceof SpendHeld) throw e;
    if (e instanceof Error && (e.message.includes(TOO_BIG) || e.message.includes(QUEUE_FULL))) throw e;
    const stopped = taskStopReason(o.store, taskId, revision); if (stopped !== '') throw new Error(stopped);
    const why = pausing.get(taskId);
    throw new Error(why === undefined ? KILLED_QUEUED : pausedOutcome(why));
  };
  /** A new start meets the queue's bound; one that had its place rejoins past it. */
  const enterFor = (place: { readonly kept: boolean } | undefined): Semaphore['take'] => (place?.kept === true ? o.slots.rejoin : o.slots.take);
  /** Recheck after every grant: /pause may have landed before its promise continuation. Its slot given back, it takes
   *  its place again as a kept start, which the queue's bound never refuses. */
  const grantedUnderPause = async (taskId: string, rank: Rank, start: () => Placement | undefined): Promise<void> => {
    let paused = goalHold(o.store, taskId);
    while (paused !== '') {
      o.slots.hold(taskId, paused);
      o.slots.release(o.repo, taskId);
      restamp();
      await o.slots.rejoin(taskId, o.repo, rank, start);
      paused = goalHold(o.store, taskId);
    }
  };
  const slowedFor = (id: string): string => o.slowed?.(starts.get(id)?.()) ?? '';
  /** A queued task whose vendor's window is shut says so, not its place: no slot frees it before the reset. */
  const shutOr = (id: string, otherwise: string): string => {
    const on = starts.get(id)?.();
    const shut = on === undefined ? null : o.quota.backoff([on.adapter]);
    return shut !== null && shut.ms > 0 ? shut.line : otherwise;
  };
  const doors = o.doors ?? { look: lookDoors, full: doorsFull };
  /** The tasks looking at or waiting on the block, so a kill or a `/pause` stops them (`cancel`, `pause`). */
  const dooring = new Map<string, Doorway>();
  const stopDoor = (taskId: string, why: string): boolean => {
    const at = dooring.get(taskId);
    if (at === undefined) return false;
    at.stopped = why;
    at.wake();
    return true;
  };
  /** Who holds the block, looked at unless a look of the last second stands: then in the tick it is asked. A kill or a
   *  pause that lands while it is looked at is read once the look is back, so a stopped task never goes on. */
  const blockFor = (at: Doorway): Promise<string | null> | string | null => {
    const read = (): string | null => {
      if (at.stopped !== '') throw new Error(at.stopped);
      return doors.full();
    };
    const looking = doors.look();
    return looking === null ? read() : looking.then(read);
  };
  /** **A full block of doors holds a start** (Dependable part 16): every worker's jail is given doors of its own, and
   *  with none to give it would share one every jail reaches. So while the block is full — a listener's word, or a
   *  look's (`env.ts lookDoors`), taken again each second — the row says who holds it and waits, and past `DOOR_LOOKS`
   *  the start is refused with them. A kill or a pause ends the wait as one in the slot queue does, so a stopped task
   *  is never started when a door frees. */
  const doorFor = async (taskId: string, at: Doorway, first: string): Promise<void> => {
    let look = 0;
    for (let holders: string | null = first; holders !== null; holders = await blockFor(at), look += 1) {
      if (look === DOOR_LOOKS) throw new Error(noDoor(holders));
      // Said once, as a quota's wait is: the holders as the block filled, not a line rewritten every second.
      if (look === 0) {
        const saved = o.store.updateTask(taskId, { state: 'queued', fromStates: ['queued'], lastAction: doorLine(holders) });
        if (!rowSaved(o.bus, taskId, saved)) throw saved.error;
        o.bus.emit({ type: 'task.alert', taskId, kind: 'no-start', detail: doorLine(holders), wait: waitFor.capacity('door') });
      }
      await new Promise<void>((resolve, reject) => {
        const next = setTimeout(resolve, DOOR_LOOK_MS);
        at.wake = () => { clearTimeout(next); reject(new Error(at.stopped)); };
      });
    }
    o.store.updateTask(taskId, { lastAction: STARTING_ROW });
    o.bus.emit({ type: 'task.alert', taskId, kind: 'no-start', detail: STARTING_ROW });
  };
  const restamp = (): void => {
    const all = o.slots.state();
    const here = o.slots.here(o.repo);
    const holds = o.holds();
    for (const id of waiting) {
      const slowed = slowedFor(id);
      const place = o.slots.positionOf(id);
      const rank = o.slots.rankOf(id) ?? undefined;
      const held = o.slots.heldBy(id);
      const blocked = o.slots.blockedBy(id);
      const line = held !== '' ? heldLine(held) : shutOr(id, place > 0 ? queuedLine({ here, all, place, holds, slowed, blocked, ...(rank === undefined ? {} : { rank }) }) : '');
      if (line === '') continue;
      if (!rowSaved(o.bus, id, o.store.updateTask(id, { state: 'queued', fromStates: ['queued'], lastAction: line }))) continue;
      if (said.get(id) === line) continue;
      said.set(id, line);
      // The board alone reached only the next client to attach (R29): an open one drew a queued task with no
      // reason at all. A `no-start` with no `why` is the row's and nothing else's (`ui/forms.ts`).
      o.bus.emit({ type: 'task.alert', taskId: id, kind: 'no-start', detail: line, wait: held !== '' ? waitFor.held('') : waitFor.capacity(blockedOf(line)) });
    }
    o.bus.emit({ type: 'wip.changed', ...all });
  };
  const todayFor = (task: AssignTask, plan: readonly string[] | undefined): string => {
    const read = dayAllowance(o.store, o.limits().dayUsd, Date.now(), plan), lifetime = allowanceRows(o.store, { taskId: task.taskId });
    if (!read.ok) return allowanceUnavailable(read.error);
    if (!lifetime.ok) return allowanceUnavailable(lifetime.error);
    return read.value === '' ? '' : parkedByDay(task, read.value);
  };
  const overToday = (task: AssignTask): string => { const placed = o.assign.rank(task); return todayFor(task, placed.some((p) => p.billed === true) ? undefined : placed.map((p) => p.adapter)); };
  const parkedByDay = (task: AssignTask, over: string): string => {
      const lift = dayRule(o.limits().dayUsd);
      o.bus.emit({ type: 'supervisor.decided', taskId: task.taskId, what: pastTheDay(over), outcome: 'parked', rule: '', lift, until: 0, routine: false });
      return heldByTheDay(over, lift);
  };
  const reserved = new Map<string, { readonly taskId: string; readonly workerId: string; readonly dispatchId: string; readonly requestHash: string }>();
  const limitDeps: LimitDeps = { store: o.store, bus: o.bus, asker: o.asker, nobodyAsked: o.nobodyAsked, resumeHeld: o.resumeHeld };
  const claimHeld = (task: AssignTask, at: Admitted, claim: { readonly held: string; readonly by?: 'day' | 'request' | 'task' }): string => {
    if (claim.by === 'request') return atRequestLimit(limitDeps, { ...at, taskId: task.taskId, over: claim.held });
    return claim.by === 'task' ? `— held: ${claim.held}` : parkedByDay(task, claim.held);
  };
  /** **Every dispatch, on every route, is charged to its request first** (`request-room.ts`): one that cannot be
   *  established starts no leg. Work on a key also meets the day; work on a plan holds one leg's slice. Each call of a
   *  route that bounds its calls asks again, at its most tokens, and is not sent where it cannot fit. */
  const reserveToday = (task: AssignTask, workerId: string, dispatch: SpendDispatch): string => {
    const held = todayFor(task, dispatch.billed ? undefined : [dispatch.adapter]);
    if (held !== '') return held;
    const at = admittedRequest(o.store, task.taskId, o.limits());
    if (!at.ok) return allowanceUnavailable(at.error);
    if (dispatch.unreported === true) return unreportedHold(limitDeps, { ...at.value, taskId: task.taskId });
    const identity = { taskId: task.taskId, workerId, dispatchId: dispatch.dispatchId, requestHash: dispatch.requestHash };
    const claim = dispatch.call === undefined ? reserveDayTokens(o.store, askOf(identity, dispatch), o.limits().dayUsd, Date.now()) : callFit(o.store, askOf(identity, dispatch), dispatch.call, { dayUsd: o.limits().dayUsd, now: Date.now() });
    if (!claim.ok) return allowanceUnavailable(claim.error);
    if (claim.value.id !== null) reserved.set(dispatch.dispatchId, identity);
    return claim.value.held === '' ? '' : claimHeld(task, at.value, claim.value);
  };
  const settleSpend = (taskId: string, dispatch: SpendDispatch): void => {
    const identity = reserved.get(dispatch.dispatchId);
    if (identity === undefined) return;
    // A claim not yet settled stays open in the store (`spend_reservations`), which is its record. It is nothing the
    // person can act on, so it is never said: the 17-job matrix (2026-11-30) drew "Spend remains reserved: exact producer
    // closure…" in the conversation of three jobs on a plan, where every leg settles so.
    if (!settleReservation(o.store, identity)) return;
    reserved.delete(dispatch.dispatchId);
    if (closedUnknown(o.store, identity)) o.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail: UNREPORTED });
  };
  const checkGrantedSpend = (task: AssignTask): void => {
    const spend = overToday(task);
    if (spend === '') return;
    o.slots.release(o.repo, task.taskId);
    throw new SpendHeld(pausedOutcome(spend));
  };
  return {
    overToday, reserveToday, settleSpend,
    waitOutQuota: async (taskId, adapters, stopped = () => false) => {
      // A started task waiting only on its vendor gives its slot back for the wait (so another login's work runs) and
      // waits the whole window, as it holds nothing; it takes a slot again, through the same queue, when it reopens.
      let gaveBack: Holding | undefined;
      type Held = ReturnType<typeof o.quota.backoff>;
      // A named reset, or a slot given back, is waited out whole: five steps let 10-30's queued tasks start into a
      // shut week, 5 min apart.
      const over = (step: number, held: Held): boolean => held.ms === 0 || (step >= QUOTA_STEPS && gaveBack === undefined && (held.reset ?? null) === null);
      // Said **once**, on the first step: a row that rewrites the same sentence every minute looks busy.
      const sayOnce = (held: Held): void => {
        if (!rowSaved(o.bus, taskId, o.store.updateTask(taskId, { state: 'queued', fromStates: ['queued', 'running', 'verifying'], lastAction: held.line }))) return;
        // A reset the vendor named is a start promised for that hour, and is said as one (`wait.ts startsAt`).
        o.bus.emit({ type: 'task.alert', taskId, kind: 'no-start', detail: held.line, wait: typeof held.reset === 'number' ? waitFor.reset(held.reset) : waitFor.quota(Date.now() + held.ms) });
        gaveBack = holding.get(taskId);
        if (gaveBack !== undefined) { holding.delete(taskId); givenBack.add(taskId); o.slots.release(o.repo, taskId); restamp(); }
      };
      for (let step = 0; !stopped(); step += 1) {
        const held = o.quota.backoff(adapters);
        if (over(step, held)) break;
        if (step === 0) sayOnce(held);
        await new Promise<void>((resolve) => {
          setTimeout(resolve, Math.min(held.ms, QUOTA_WAIT_MS));
        });
      }
      if (gaveBack === undefined || stopped()) return;
      // Started work taking its slot back: kept, so a full queue never strands it mid-run.
      await o.slots.rejoin(taskId, o.repo, rankOf(o.store, taskId, gaveBack.asked), gaveBack.start);
      givenBack.delete(taskId);
      holding.set(taskId, gaveBack);
    },
    slotFor: async (task, rank, expectedStopRevision, place) => {
      const taskId = task.taskId, revision = taskStopRevision(taskIn(o.store, task.taskId), expectedStopRevision);
      const checkStop = (granted = false): void => { const reason = taskStopReason(o.store, taskId, revision); if (reason !== '') { if (granted) o.slots.release(o.repo, taskId); throw new Error(reason); } };
      checkStop();
      // A door first, holding no slot while it waits: a refusal leaves none to give back. The block is looked at unless
      // a look of the last second stands, and awaited only while it is full: a start then is admitted in the tick it asks.
      const at: Doorway = { stopped: '', wake: () => undefined };
      dooring.set(taskId, at);
      try {
        const block = blockFor(at);
        const holders = block instanceof Promise ? await block : block;
        if (holders !== null) await doorFor(taskId, at, holders);
      } finally {
        dooring.delete(taskId);
      }
      // The repo is the slot's group (M17 E6): when this one frees, a waiting task of the same repo is worth
      // more than the queue's head, because the bytes in front of its ask are still warm in the provider's
      // cache. It is also which cap applies — the daemon's, or this repo's own (P14).
      // The rank (S58) is read off the row at the take: a heal, a review or a fix goes ahead of new build work.
      const held = goalHold(o.store, taskId);
      if (held !== '') o.slots.hold(taskId, held);
      const start = (): Placement | undefined => o.assign.rank(task)[0];
      starts.set(taskId, start);
      const slot = enterFor(place)(taskId, o.repo, rankOf(o.store, taskId, rank), start);
      // Every take until it settles: `restamp` says nothing of a task with no place.
      waiting.add(taskId);
      restamp();
      try {
        await slot;
        checkStop(true);
        if (goalHold(o.store, taskId) !== '') await grantedUnderPause(taskId, rankOf(o.store, taskId, rank), start);
        checkStop(true);
        checkGrantedSpend(task);
        // A carried `/first` is spent once it has its slot, as one typed here is.
        holding.set(taskId, { start, asked: rank === 'first' ? undefined : rank });
        // Out of the queue, its line is over: an open client drew `next for a slot` with the slot already taken,
        // through the compile and the worker's boot (R20 review). A task killed in the queue never gets here.
        if (said.has(taskId)) {
          o.store.updateTask(taskId, { lastAction: STARTING_ROW });
          o.bus.emit({ type: 'task.alert', taskId, kind: 'no-start', detail: STARTING_ROW });
        }
      } catch (e) {
        // Out of the queue before a slot: the outcome the runner announces — too big for this machine's memory, or the
        // queue full, else paused by a `/pause`, else killed.
        slotFailed(e, taskId, revision);
      } finally {
        waiting.delete(taskId);
        starts.delete(taskId);
        said.delete(taskId);
        pausing.delete(taskId);
        restamp();
      }
    },
    freeSlot: (taskId) => {
      holding.delete(taskId);
      if (!givenBack.delete(taskId)) o.slots.release(o.repo, taskId);
      restamp();
    },
    first: (taskId) => {
      if (!waiting.has(taskId) || !o.slots.first(taskId)) return err(`task #${taskId} is not waiting for a slot here — only a queued task can go first`);
      restamp();
      const start = starts.get(taskId)?.();
      const cap = loginCap(start)?.cap;
      const login = o.slots.blockedBy(taskId) === 'login' && start !== undefined ? { adapter: start.adapter, ...(cap === undefined ? {} : { cap }) } : undefined;
      return ok(firstLine({ taskId, ahead: Math.max(0, o.slots.positionOf(taskId) - 1), held: o.slots.heldBy(taskId), ...(login === undefined ? {} : { login }) }));
    },
    cancel: (taskId) => { const row = o.store.task(taskId); return stopDoor(taskId, stopWords(row.ok ? row.value?.stopReason : undefined, KILLED_QUEUED)) || o.slots.cancel(taskId); },
    pause: (taskId, why) => {
      if (stopDoor(taskId, pausedOutcome(why))) return ok(queuedPaused(taskId));
      if (!waiting.has(taskId) || o.slots.positionOf(taskId) === 0) return null;
      pausing.set(taskId, why);
      o.slots.cancel(taskId);
      return ok(queuedPaused(taskId));
    },
    hold: (taskId, why) => {
      if (!waiting.has(taskId)) return false;
      o.slots.hold(taskId, why);
      restamp();
      return true;
    },
  };
};
