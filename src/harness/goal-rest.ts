// **A goal at rest waits; it never reads `running`** (the owner's store, 2026-11-24: one goal had read `running` for nine
// days with a task and its review paused, and nothing in it could move without a person). A task of a goal that was
// paused left the goal where it was: never judged, rightly, and never said to wait either. Each boot picked it up as
// running, held the machine awake for it and asked its ceiling again.
//
// So a goal whose every unfinished task is paused, or queued behind one that is, waits on them as it does on a task that
// stopped (`goal-block.ts`): `awaiting`, its row and its one `goal.waiting` naming each paused task, why, and what lifts
// it. It is asked before the goal's ceiling, so a goal with nothing to do spends nothing on asking; and a task of it that
// is resumed, answered, stopped or removed carries it on (`goals.ts`) — never a clock, and never a boot.
import { resumeLift } from '../core/words.js';
import type { GoalRow, TaskRow } from '../memory/store.js';
import { failedHeld, heldToday, predecessors, stepLift, waitLine, type GoalConflicts, type Held } from './goal-block.js';
import { saveWait } from './goal-gap.js';
import type { GoalsOptions } from './goals.js';
import { FIX_MARKER } from './integrate.js';
import { heldForUpdate } from './job-request.js';
import { DONE_STATES, FAILED_STATES, lineOf, TERMINAL, type Landing } from './landing.js';
import { pausedBy } from './legs.js';
import { requestCard } from './request-room.js';

type Options = Pick<GoalsOptions, 'store' | 'bus' | 'asker' | 'reviewing' | 'running'> & {
  readonly rowOf: (goalId: string) => GoalRow | null;
  readonly rowsOf: (goalId: string) => readonly TaskRow[];
  readonly stateOf: (row: TaskRow) => string;
  /** The rows the goal launched: one still queued is on its way to a worker. */
  readonly started: ReadonlySet<string>;
  readonly conflicts: Pick<GoalConflicts, 'finish' | 'owed'>;
  /** The fixes still open on this task's landing: a conflict one of them owns, or one its turn comes behind. */
  readonly fixes: Landing['openFixes'];
  /** Whether a task of these rows stopped at its cap with its rest still to hand on (`goal-planning.ts handOn`). */
  readonly capped: (rows: readonly TaskRow[]) => boolean;
};

type GoalRest = {
  /** Something of this running goal goes on without you. */
  readonly moving: (goalId: string) => boolean;
  /** What it waits on where a task of it is paused: every one that stopped on its own, and every paused one. */
  readonly held: (goalId: string) => readonly Held[];
  /** Every unfinished task of this running goal is paused, or queued behind one that is: nothing of it moves by itself. */
  readonly resting: (goalId: string) => boolean;
  /** A goal at rest is set to wait, whatever stopped or is paused named — and whether it was at rest. Judged by nobody
   *  meanwhile, also where the wait could not be saved: the goal's next step asks again. */
  readonly rested: (goalId: string) => Promise<boolean>;
  /** The same before the goal's ceiling is asked: not where its planner still has a stopped task to hand on or a conflict
   *  to read, which is work, and spends. */
  readonly restedUnasked: (goalId: string) => Promise<boolean>;
};

/** A reason as the wait says it of one task: a line of it, never a worker's whole account. */
const WHY_CHARS = 160;
const CARD_CHARS = 100;
/** How far back a row's alerts are read for the card its hold named. */
const ALERTS_READ = 50;

/** **A reason too long for the wait is cut where a sentence ends, else where a word does** (the phone, 2026-11-25): a
 *  hold cut at its count read "…so they are unproven on it. Nobody is asked h…" in the goal's news. */
const SENTENCE_END = /[.!?](?= )/gu;
const whyLine = (said: string): string => {
  const line = lineOf(said, Number.MAX_SAFE_INTEGER);
  if (line.length <= WHY_CHARS) return line;
  const ends = [...line.slice(0, WHY_CHARS).matchAll(SENTENCE_END)].map((m) => m.index + 1);
  const sentence = ends.at(-1) ?? 0;
  if (sentence > 0) return line.slice(0, sentence);
  const space = line.lastIndexOf(' ', WHY_CHARS);
  return `${line.slice(0, space > 0 ? space : WHY_CHARS)}…`;
};

/** Why a row is paused, in its own words, without the command they end on: the wait says each task's own after them. */
const whyOf = (row: TaskRow): string => {
  const by = pausedBy(row.summary), lift = ` — ${resumeLift(row.id)}`;
  const said = by === null ? row.summary : `paused ${by}`;
  return whyLine(said.endsWith(lift) ? said.slice(0, -lift.length) : said) || 'paused';
};

/** The id of the card a row's route waits on, as its hold last said it (`login-refused.ts hold`), or null — also where that
 *  hold is over: only a row paused in its very words is lifted by its answer (`login-refused.ts stillHeld`). */
const routeCard = (o: Pick<Options, 'store'>, row: TaskRow): string | null => {
  const alerts = o.store.events(row.id, ALERTS_READ, ['task.alert']);
  const last = (alerts.ok ? alerts.value : []).flatMap((e) => (e.type === 'task.alert' && e.wait !== undefined ? [e] : [])).at(-1);
  return last?.wait?.kind === 'card' && last.routeHold?.outcome === row.summary ? last.wait.on : null;
};

/** What lifts this pause: the open card that holds it, where one does — its answer goes on by itself, and a `/resume`
 *  under it is held again — else what carries the goal on past it (`goal-block.ts stepLift`): its `/resume`, your word,
 *  or — where no resume carries it on — the stop that lets the goal go without it. */
const liftOf = (o: Pick<Options, 'store' | 'asker'>, row: TaskRow): string => {
  const open = o.asker.pending();
  const route = open.length === 0 ? null : routeCard(o, row), request = requestCard(o.store, row);
  const card = open.find((q) => q.questionId === route || (request !== null && q.questionId.startsWith(request)));
  return card === undefined ? stepLift(o.store, row, 'paused', resumeLift(row.id)) : `answer “${lineOf(card.text, CARD_CHARS)}”`;
};

export const createGoalRest = (o: Options): GoalRest => {
  const paused = (row: TaskRow): boolean => o.stateOf(row) === 'paused';
  /** Paused with no run of it left to end, and not for an update: that pause the next daemon lifts by itself. */
  const still = (row: TaskRow): boolean => paused(row) && o.running?.(row.id) !== true && !heldForUpdate(row);
  const waits = (row: TaskRow): boolean => o.stateOf(row) === 'queued' && !o.started.has(row.id) && o.running?.(row.id) !== true;
  /** What a queued row waits on, as its launch does: its unfinished predecessors, or the fixes its finished ones land with,
   *  which a fix never waits for — nothing where one of them stopped, as the goal's next step blocks it. */
  const behind = (rows: readonly TaskRow[], row: TaskRow): readonly TaskRow[] => {
    const deps = predecessors(rows, row, o.stateOf);
    if (deps.some((d) => FAILED_STATES.has(o.stateOf(d)) || heldToday(d, o.stateOf))) return [];
    const unfinished = deps.filter((d) => !DONE_STATES.has(o.stateOf(d)));
    return unfinished.length > 0 || row.brief.includes(FIX_MARKER) ? unfinished : deps.flatMap((d) => o.fixes(rows, d.id));
  };
  /** Whether nothing the goal or a runner does moves this row: it is over, paused, or queued behind one that does not move. */
  const stands = (rows: readonly TaskRow[], row: TaskRow, seen: readonly string[] = []): boolean => {
    if (TERMINAL.has(o.stateOf(row)) || heldToday(row, o.stateOf) || still(row)) return true;
    return waits(row) && !seen.includes(row.id) && behind(rows, row).some((r) => stands(rows, r, [...seen, row.id]));
  };
  /** A review of this row still being made — but one whose reviewer is itself paused moves only with that row: a quick
   *  review the owner paused keeps its reader, and its task reads as under review all the while (`review-session.ts`). */
  const reviewed = (rows: readonly TaskRow[], row: TaskRow): boolean => o.reviewing?.(row.id) === true && !rows.some((r) => still(r) && [r.reviewOf, r.targetId].includes(row.id));
  const running = (goalId: string): boolean => o.rowOf(goalId)?.state === 'running';
  const moves = (rows: readonly TaskRow[]): boolean => rows.some((r) => !stands(rows, r) || reviewed(rows, r));
  const moving = (goalId: string): boolean => running(goalId) && moves(o.rowsOf(goalId));
  const resting = (goalId: string): boolean => { const rows = o.rowsOf(goalId); return running(goalId) && rows.some(paused) && !moves(rows); };
  const held = (goalId: string): readonly Held[] => {
    const goal = o.rowOf(goalId), rows = o.rowsOf(goalId), waited = rows.filter(paused);
    if (goal === null || waited.length === 0) return [];
    return [...failedHeld(o, goal, { rows, stateOf: o.stateOf }), ...waited.map((r) => ({ id: r.id, why: whyOf(r), lift: liftOf(o, r) }))];
  };
  /** Read again beside the write: a task resumed since is no wait. */
  const wait = (goalId: string): void => {
    const goal = o.rowOf(goalId);
    if (goal === null || !resting(goalId)) return;
    const on = held(goalId);
    saveWait(o, goal, { taskId: on[0]?.id ?? '', reason: waitLine(on) });
  };
  const rested = async (goalId: string): Promise<boolean> => {
    if (!resting(goalId)) return false;
    // A task that stopped on its own is said first, with what is paused beside it.
    await o.conflicts.finish(o.rowOf(goalId), o.rowsOf(goalId), o.stateOf);
    wait(goalId);
    // A task resumed meanwhile moves the goal again, and its step goes on.
    return o.rowOf(goalId)?.state !== 'running' || resting(goalId);
  };
  return {
    moving, held, resting, rested,
    restedUnasked: (goalId) => {
      const rows = o.rowsOf(goalId);
      return !resting(goalId) || o.capped(rows) || o.conflicts.owed(rows, o.stateOf) ? Promise.resolve(false) : rested(goalId);
    },
  };
};
