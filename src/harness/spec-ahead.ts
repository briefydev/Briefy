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
// A draft is the goal's until approval binds it to a task. Its questions go up on that task's card then, never on a
// plan nobody has said yes to; a plan refused, replanned past or stopped throws its drafts away.
import { goalWasDropped, type EventBus, type Stamped } from '../core/events.js';
import { briefOf } from '../core/goal.js';
import { asMode, type Mode } from '../core/intent.js';
import type { Store, TaskRow } from '../memory/store.js';
import type { Spec } from './spec.js';

type Ask = (questions: readonly string[]) => Promise<readonly string[]>;

/** A draft in hand: the spec on its way, and whether it has arrived — a compile that finds it written has no wait
 *  to say on the row — and its floor, once the line is sized and is work, which a worker may start on (S205). */
type Early<D> = { readonly draft: Promise<D>; readonly done: () => boolean; readonly sized: Promise<Spec> };

/** A draft still on its way starts the worker the moment it is sized, as a fresh one does (S205); one written already
 *  has no wait to start beside. */
export const sizedAhead = (early: Pick<Early<unknown>, 'done' | 'sized'> | null, started: (floor: Spec) => void): void => {
  if (early !== null && !early.done()) void early.sized.then(started);
};

export type Ahead<D> = {
  /** The draft made for this task, handed over once; null where none was — a task typed alone, or one a restart
   *  found already filed. */
  readonly take: (taskId: string) => Early<D> | null;
};

/** Drafts written at once. A plan of eight is sixteen calls on one sign-in at the same moment, and a call it refuses
 *  is a spec written by nobody's model (`expandSpec`'s floor); three is what g10's second wave already ran side by
 *  side. They start in the plan's order, which puts first the tasks that start first. */
const AT_ONCE = 3;

type Entry<D> = Early<D> & { readonly start: () => void; readonly bind: (taskId: string | null) => void; readonly source: unknown };

export type AheadDeps<D> = {
  /** A draft belongs to the compiler policy it started under. A changed policy takes a fresh draft at start. */
  readonly source?: () => unknown;
  readonly bus: EventBus;
  readonly store: Pick<Store, 'tasks'>;
  /** Read when a draft's questions reach its task: a plan approved as `run unattended` asks nobody. */
  readonly nobodyAsked: () => boolean;
  readonly draft: (line: string, mode: Mode, ask: Ask, sized: (floor: Spec) => void) => Promise<D>;
  /** The card a task's questions go up on, once a draft belongs to one. */
  readonly ask: (taskId: string) => Ask;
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

  const entry = (line: string, mode: Mode): Entry<D> => {
    let bind: (taskId: string | null) => void = () => undefined;
    let begin: () => void = () => undefined;
    const owner = new Promise<string | null>((resolve) => (bind = resolve));
    const begun = new Promise<void>((resolve) => (begin = resolve));
    let floor: (spec: Spec) => void = () => undefined;
    const sized = new Promise<Spec>((resolve) => (floor = resolve));
    // Its questions wait for the task it becomes; one thrown away answers none, and what it drafted is never read.
    const draft = begun.then(() => o.draft(line, mode, (questions) => owner.then((taskId) => (taskId === null || o.nobodyAsked() ? [] : o.ask(taskId)(questions))), floor));
    let done = false;
    let started = false;
    const made: Entry<D> = {
      source: o.source?.(),
      draft,
      done: () => done,
      sized,
      bind,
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
    e.bind(null);
    queue = queue.filter((q) => q !== e);
  };

  /** The card is up (or full-auto took it): every task that writes code gets its draft, a replan's new ones too. */
  const plan = (goalId: string, tasks: readonly { readonly line: string; readonly mode: string; readonly carries?: readonly string[] | undefined; readonly rules?: readonly string[] | undefined }[]): void => {
    const mine = planned.get(goalId) ?? new Map<string, Entry<D>>();
    for (const t of tasks) {
      const mode = asMode(t.mode);
      // Keyed by the brief the task is filed under (`goals.ts`), its carried words and rules in it (S200).
      const brief = briefOf({ line: t.line, mode, carries: t.carries, rules: t.rules });
      if (mode === 'implement' && !mine.has(brief)) mine.set(brief, entry(brief, mode));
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
      const e = mine.get(row.brief) ?? entry(row.brief, 'implement');
      mine.delete(row.brief);
      e.bind(row.id);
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
      if (e.source !== o.source?.()) { forget(e); return null; }
      // A task that starts before its turn in the queue is not made to wait for it.
      e.start();
      return e;
    },
  };
};
