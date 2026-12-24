// **A pause holds a task that waits on a person** (S112): a worker on its card, or parked, is never interrupted under
// it — the vendor reads that interrupt as the user's refusal, and the card is answered by nobody. The pause is held
// instead, and reaches the worker once the calls it was waiting on have run and no card is up. What the runner needs to
// know for that is kept here, once, per task:
//
//  - whether it has already interrupted the leg running now (`cut`) — never `told`, which a tell at a card and a live
//    switch set without any interrupt (#291's review, blocker 1);
//  - the calls this leg announced and has had no result for: a held pause reaches the worker only once none is left, so a
//    result of another call, run in parallel, never cuts the answered call short (blocker 2) — nor does one from a
//    reopened session, which asks the answered call again under a new id, after the pause was taken (#297's re-check);
//  - whether a pause held on a person ever reached the worker: one that never did is no reason to read the leg's own
//    failure as ours (blocker 3). A pause held only for the leg — taken between legs — was asked of it all the same.
import type { EventBus } from '../core/events.js';
import { routeCan, type Worker } from '../workers/adapter.js';
import { err, tryCatch, type Result } from '../core/result.js';
import { cleanupHold } from '../workers/cleanup.js';

/** Whether the leg ended with a pause held that never reached the worker: its error is then its own, never ours. */
export type Sent = { readonly unsent: boolean };

/** The vendor's word for a turn it ended because it was interrupted, or ended at once when asked under an interrupt (#262). */
const INTERRUPTED_TURN = 'error_during_execution';

/** Whether a leg's error is ours: none, or the vendor ending the turn we interrupted or asked under an interrupt. Any
 *  other — a login that expired, a crash, a park whose answer never came — is the worker's, and said as its failure. */
export const endedByUs = (error: string | null): boolean => error === null || error.startsWith(INTERRUPTED_TURN);

type Hold = {
  /** The runner interrupted the leg running now, or the leg is over and the checkpoint that follows lands any pause. */
  cut: boolean;
  /** The calls this leg announced and has had no result for. */
  readonly open: Set<string>;
  /** A pause is held: it reaches the worker once no call in `open` is left and no card is up. */
  held: boolean;
  /** It is held because a person is waited on — never asked of the leg, so the leg's own failure stays its own. */
  onPerson: boolean;
  stopping?: Promise<string | null>;
};

export type Holds = {
  /** Interrupt the task's worker, and remember that this leg is asked to stop. */
  readonly cut: (taskId: string, how?: 'soft' | 'hard') => void;
  /** Join an interrupt before any checkpoint or replacement can start. Rejections stay on this task. */
  readonly stopped: (taskId: string, cleanup?: string) => Promise<Result<never, string> | null>;
  /** Whether this leg is already asked to stop: a second interrupt would cut the checkpoint ask short (#262). */
  readonly isCut: (taskId: string) => boolean;
  /** A call this leg announced has had no result yet: the row's progress check waits for it (S39, `progress.ts busy`). */
  readonly busy: (taskId: string) => boolean;
  /** Hold a pause until every call this leg announced — now or later — has run, and no card is up. */
  readonly hold: (taskId: string) => void;
  /** Nobody answered what the worker waited on: no answered call is left to run, so a pause held is asked of the next
   *  leg like any other, and lands even on one that reports at once. */
  readonly nobody: (taskId: string) => void;
  /** A leg starts: nothing cut, no call open — and a pause still pending held for this leg. It is asked of this leg
   *  unless it is held on a person. */
  readonly leg: (taskId: string, pending: boolean) => void;
  /** The leg is over: whether a pause was held on a person and never reached the worker. From here the leg counts as cut. */
  readonly over: (taskId: string) => Sent;
  readonly end: (taskId: string) => void;
};

/** **What a stop says of a worker that cannot be interrupted** (`RouteControls.stop`): its `interrupt` resolves and
 *  does nothing, so the turn it is running runs to its end and the stop is taken there. Said in the reply to whoever
 *  asked, where it used to read as if the worker had been cut; nothing for a route that ends its turn when asked, or
 *  for a leg still waiting its turn on the model, which the stop ends before anything is sent. */
export const NO_MID_TURN_STOP = ' — this worker cannot be interrupted mid-turn, so it stops when the turn it is running ends';
export const stopLimit = (worker: Pick<Worker, 'capability' | 'waitsTurn'>): string => (routeCan(worker.capability, 'stop') || worker.waitsTurn?.() === true ? '' : NO_MID_TURN_STOP);

export const createHolds = (o: { readonly bus: EventBus; readonly waits: (taskId: string) => boolean; readonly interrupt: (taskId: string, how: 'soft' | 'hard') => void | Promise<void> }): Holds => {
  const holds = new Map<string, Hold>();
  const of = (taskId: string): Hold => {
    const was = holds.get(taskId);
    if (was !== undefined) return was;
    const made: Hold = { cut: false, open: new Set(), held: false, onPerson: false };
    holds.set(taskId, made);
    return made;
  };
  const cut = (taskId: string, how: 'soft' | 'hard' = 'soft'): void => {
    const h = of(taskId);
    h.cut = true;
    h.held = false;
    if (h.stopping === undefined || how === 'hard') h.stopping = tryCatch(async () => { await o.interrupt(taskId, how); }).then((stopped) => stopped.ok ? null : stopped.error.message);
  };
  // A call with no id cannot be told apart from another, so it holds nothing: the pause waits on the ones that have one.
  o.bus.subscribe((e) => {
    if (e.type === 'worker.tool' && e.id !== '') of(e.taskId).open.add(e.id);
    if (e.type !== 'worker.result') return;
    const h = holds.get(e.taskId);
    if (h === undefined) return;
    h.open.delete(e.id);
    if (h.held && h.open.size === 0 && !o.waits(e.taskId)) cut(e.taskId);
  });
  return {
    cut,
    stopped: async (taskId, cleanup) => { const why = cleanup ?? await (holds.get(taskId)?.stopping ?? Promise.resolve(null)); return why === null ? null : err(cleanupHold(why)); },
    isCut: (taskId) => holds.get(taskId)?.cut === true,
    busy: (taskId) => (holds.get(taskId)?.open.size ?? 0) > 0,
    hold: (taskId) => {
      // One already held for this leg was asked of it: a second /pause at a card does not take that back.
      const h = of(taskId);
      if (!h.held) h.onPerson = true;
      h.held = true;
    },
    nobody: (taskId) => {
      of(taskId).onPerson = false;
    },
    // A parked leg's calls never return a result: none of them is waited on past it. The reopened session's calls —
    // the answered one asked again under a new id, and any run beside it — are this leg's, and a pause held across
    // the park waits on every one of them. Any other pending pause — taken between legs, where nothing interrupted, or
    // before the first leg was sent, its interrupt reaching no turn — is held for this leg too: its first result cuts
    // it. It is asked of the leg all the same, so a leg that reports with no result still lands it at the checkpoint
    // that follows, never done on that report (E50-06).
    leg: (taskId, pending) => {
      const h = of(taskId);
      h.onPerson = pending && ((h.held && h.onPerson) || o.waits(taskId));
      h.held = pending;
      h.cut = false;
      delete h.stopping;
      h.open.clear();
    },
    over: (taskId) => {
      const h = of(taskId);
      const unsent = h.held && h.onPerson;
      h.cut = true;
      h.held = false;
      return { unsent };
    },
    end: (taskId) => {
      holds.delete(taskId);
    },
  };
};
