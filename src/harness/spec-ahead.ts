// **Specs written ahead** (row 59, the owner: "noone likes to wait"). A task's spec took 15 s before its worker could
// start — three calls in a row on the front's model — and every wave of a goal paid it again when the tasks it built
// on finished (g10: 15.4 s for the first, 14–17 s for each of the next three). The plan names every task the moment
// its card goes up, so each one's spec is drafted then: while the owner reads the card — 30 s to 3 min in their own
// store — and all of a goal's at once, so a task that waits on another starts with its spec already written.
// Full-auto approves before anyone could read, so there the first wave still waits for its own.
//
// What a draft cannot read is what its predecessors will report: the compile it replaces saw their summaries on the
// line. It never saw their files — paths are checked against the repo's HEAD, not the goal's branch (g10: #132's spec
// dropped `src/App.tsx`, which #131 had just made) — and the worker is still handed the summaries in its brief.
//
// A draft is the goal's until approval binds it to a task; a plan refused, replanned past or stopped throws its drafts
// away.
import { goalWasDropped, type EventBus, type Stamped } from '../core/events.js';
import { briefOf } from '../core/goal.js';
import { asMode, type Mode } from '../core/intent.js';
import type { Store, TaskRow } from '../memory/store.js';

/** A draft in hand: the spec on its way, and whether it has arrived — a compile that finds it written has no wait
 *  to say on the row. */
type Early<D> = { readonly draft: Promise<D>; readonly done: () => boolean };

export type Ahead<D> = {
  /** The draft made for this task, handed over once; null where none was — a task typed alone, or one a restart
   *  found already filed. */
  readonly take: (taskId: string) => Early<D> | null;
};

/** Drafts written at once: three is what g10's second wave already ran side by side. They start in the plan's order,
 *  which puts first the tasks that start first. */
const AT_ONCE = 3;

type Entry<D> = Early<D> & { readonly start: () => void };

export type AheadDeps<D> = {
  readonly bus: EventBus;
  readonly store: Pick<Store, 'tasks'>;
  readonly draft: (line: string, mode: Mode, goalId: string) => Promise<D>;
};

export const createAhead = <D>(o: AheadDeps<D>): Ahead<D> => {
  /** Drafts no task holds yet, by goal and then by the brief its task will be filed under. */
  const planned = new Map<string, Map<string, Entry<D>>>();
  const held = new Map<string, Entry<D>>();
  let queue: Entry<D>[] = [];
  let running = 0;
  const next = (): void => {
    while (running < AT_ONCE && queue.length > 0) queue.shift()?.start();
  };

  const entry = (line: string, mode: Mode, goalId: string): Entry<D> => {
    let begin: () => void = () => undefined;
    const begun = new Promise<void>((resolve) => (begin = resolve));
    // One thrown away is never read.
    const draft = begun.then(() => o.draft(line, mode, goalId));
    let done = false;
    let started = false;
    const made: Entry<D> = {
      draft,
      done: () => done,
      start: () => {
        if (started) return;
        started = true;
        running += 1;
        begin();
      },
    };
    // Settled either way, it frees its place; a draft nobody takes must never be an unhandled rejection.
    void draft.then(
      () => undefined,
      () => undefined,
    ).finally(() => {
      done = true;
      running -= 1;
      next();
    });
    queue.push(made);
    return made;
  };

  const forget = (e: Entry<D>): void => {
    queue = queue.filter((q) => q !== e);
  };

  /** The card is up (or full-auto took it): every task that writes code gets its draft, a replan's new ones too. */
  const plan = (goalId: string, tasks: readonly { readonly line: string; readonly mode: string; readonly carries?: readonly string[] | undefined; readonly rules?: readonly string[] | undefined }[]): void => {
    const mine = planned.get(goalId) ?? new Map<string, Entry<D>>();
    for (const t of tasks) {
      const mode = asMode(t.mode);
      // Keyed by the brief the task is filed under (`goals.ts`), its carried words and rules in it (S200).
      const brief = briefOf({ line: t.line, mode, carries: t.carries, rules: t.rules });
      if (mode === 'implement' && !mine.has(brief)) mine.set(brief, entry(brief, mode, goalId));
    }
    planned.set(goalId, mine);
    next();
  };

  /** A goal's drafts no task holds yet, off the list: approval and a drop both end the plan's turn. */
  const unclaimed = (goalId: string): Map<string, Entry<D>> => {
    const mine = planned.get(goalId) ?? new Map<string, Entry<D>>();
    planned.delete(goalId);
    return mine;
  };
  const rowsWhere = (keep: (r: TaskRow) => boolean): readonly TaskRow[] => {
    const rows = o.store.tasks();
    return rows.ok ? rows.value.filter(keep) : [];
  };

  /** Approved: each filed task takes the draft of its brief — or one starts now, for a plan the file edited under
   *  the card — and the drafts no task took are thrown away. */
  const approved = (goalId: string, taskIds: readonly string[]): void => {
    const mine = unclaimed(goalId);
    for (const row of rowsWhere((r) => taskIds.includes(r.id) && r.mode === 'implement')) {
      const e = mine.get(row.brief) ?? entry(row.brief, 'implement', goalId);
      mine.delete(row.brief);
      held.set(row.id, e);
    }
    for (const e of mine.values()) forget(e);
    next();
  };

  /** Refused, or stopped: nothing of it starts, so nothing drafted for it is kept. */
  const dropped = (goalId: string): void => {
    for (const e of unclaimed(goalId).values()) forget(e);
    for (const row of rowsWhere((r) => r.goalId === goalId)) {
      const e = held.get(row.id);
      if (e !== undefined) forget(e);
      held.delete(row.id);
    }
  };

  // Delivered as they are emitted, on this repo's bus: approval binds a goal's drafts before its first task can start.
  o.bus.subscribe((e: Stamped) => {
    if (e.type === 'goal.planned') plan(e.goalId, e.tasks);
    else if (e.type === 'goal.approved') approved(e.goalId, e.taskIds);
    else if (goalWasDropped(e)) dropped(e.goalId);
  });

  return {
    take: (taskId) => {
      const e = held.get(taskId);
      if (e === undefined) return null;
      held.delete(taskId);
      // A task that starts before its turn in the queue is not made to wait for it.
      e.start();
      return e;
    },
  };
};
