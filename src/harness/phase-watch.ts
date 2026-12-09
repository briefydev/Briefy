// **Briefy watches its own clock** (the speed plan's principle 5, 2026-10-27; the owner: "faster than anything currently
// available … we cant leave any dumb flow"). That day a 20-line fix took 121 min, 16 of them coding: its checks waited
// for room and ran past their cap, its reviews and merges checked again, and a person found each cause reading the store
// hours later. Here every landing — a task's merge, a goal's — reads its own piece of work's phases off its tasks' events
// against the plan's budgets, and once one phase is over on three landed pieces, one task is filed for its cause through
// root-cause's mark (`root-cause.ts`): at most once a week for a phase, never twice for one mark, a restart included.
import type { EventBus, Stamped } from '../core/events.js';
import { SPEED } from '../core/limits.js';
import type { Store, TaskRow } from '../memory/store.js';
import { pieceIdOf, type DeliveryRow } from './delivery.js';
import { MARK, markOf } from './root-cause.js';
import { cutAtCap } from './verify-scope.js';

const MINUTE_MS = 60_000;
const { checksMinutes: CHECKS_MINUTES, reviewMinutes: REVIEW_MINUTES } = SPEED;
/** A phase is filed once this many landed pieces were over its budget, among this many landings back. */
const PIECES = 3;
const LANDINGS = 40;
/** How much of a task's own trail is read for its phases. */
const TRACE = 400;
/** **Runs from the day the fixes that meet these budgets went live** (check room by lanes, near-only task checks): the
 *  runs before it are why the budgets exist, their causes already fixed, and counted they would file those causes again. */
const WATCHED_FROM = Date.parse('2026-10-28T00:00:00+05:30');
/** A phase is filed once a week at most: a week in milliseconds. */
const WEEK_MS = 604_800_000;

const CHECKS = `task checks ran over ${String(CHECKS_MINUTES)} min`;
const TIMED_OUT = 'a test check timed out';
const REVIEW = `a review ran over ${String(REVIEW_MINUTES)} min`;

/** One phase over its budget on one task, with what it took. */
type Over = { readonly phase: string; readonly taskId: string; readonly took: string };

const minutes = (ms: number): string => `${(ms / MINUTE_MS).toFixed(1)} min`;
const timedOut = (e: Extract<Stamped, { type: 'task.verified' }>): boolean => e.checks.some((c) => c.name === 'test' && cutAtCap(c));

/** Each check run — `task.verifying` to its `task.verified` — over budget, and each whose test timed out. */
const checksOver = (taskId: string, events: readonly Stamped[]): readonly Over[] => {
  const over: Over[] = [];
  let began: number | null = null;
  for (const e of events) {
    if (e.type === 'task.verifying') began = e.at >= WATCHED_FROM ? e.at : null;
    if (e.type !== 'task.verified') continue;
    if (began !== null && e.at - began > CHECKS_MINUTES * MINUTE_MS) over.push({ phase: CHECKS, taskId, took: minutes(e.at - began) });
    if (timedOut(e) && e.at >= WATCHED_FROM) over.push({ phase: TIMED_OUT, taskId, took: 'timed out' });
    began = null;
  }
  return over;
};

/** A review task's run from its start to its done, over budget. */
const reviewOver = (row: Pick<TaskRow, 'id' | 'mode'>, events: readonly Stamped[]): readonly Over[] => {
  const start = events.find((e) => e.type === 'task.started')?.at;
  const done = events.find((e) => e.type === 'task.done')?.at;
  return row.mode === 'review' && start !== undefined && start >= WATCHED_FROM && done !== undefined && done - start > REVIEW_MINUTES * MINUTE_MS ? [{ phase: REVIEW, taskId: row.id, took: minutes(done - start) }] : [];
};

export type PhaseWatchOptions = {
  readonly store: Pick<Store, 'recent' | 'tasks' | 'events'>;
  readonly bus: EventBus;
  readonly repo: string;
  /** The front's own filing door (`front.file`), as `root-cause.ts` files through it. */
  readonly file: (line: string) => Promise<string>;
};

/** The piece a landing lands: a goal's merge is the goal, a task's is the piece its task grew in. */
const landedPiece = (byId: ReadonlyMap<string, DeliveryRow>, e: Stamped): string | null => {
  if (e.type === 'goal.merged') return e.goalId;
  return e.type === 'task.merged' ? pieceIdOf(byId, e.taskId) : null;
};

/** The line filed for one phase's cause, with the pieces it was over on. */
const causeLine = (mark: string, phase: string, over: readonly (readonly [string, Over])[]): string =>
  `One task. Find and fix the root cause (${mark}) of a phase over its budget on ${String(over.length)} landed pieces of work: ${phase}.\nEvidence:\n${over.map(([piece, o]) => `#${o.taskId} (of ${piece}): ${o.took}`).join('\n')}\nThe budgets are the speed plan's: task checks 3 min a run, no test check timing out, a review 2 min. Fix the cause, never the budget: one regression test that fails before and passes after, in the nearest existing test file. Run only the touched files' tests, typecheck, lint on the changed files and dup.`;

/** Listens for landings and files one task for a phase over its budget on `PIECES` landed pieces. */
export const watchPhases = (o: PhaseWatchOptions): { readonly stop: () => void } => {
  const filed = new Set<string>();
  const overOf = (rows: readonly TaskRow[]): readonly Over[] =>
    rows.flatMap((r) => {
      const read = o.store.events(r.id, TRACE, ['task.started', 'task.done', 'task.verifying', 'task.verified']);
      const events = read.ok ? [...read.value].sort((a, b) => a.seq - b.seq) : [];
      return [...checksOver(r.id, events), ...reviewOver(r, events)];
    });
  const heard = (e: Stamped): void => {
    const read = o.store.tasks();
    const rows = (read.ok ? read.value : []).filter((r) => r.repo === o.repo || o.repo === '');
    const byId = new Map(rows.map((r) => [r.id, r]));
    const landings = o.store.recent(['task.merged', 'goal.merged'], LANDINGS, o.repo);
    const pieces = [...new Set([...(landings.ok ? landings.value : []), e].map((l) => landedPiece(byId, l)).filter((p) => p !== null))];
    // A root-cause task's own piece is never counted: a cause that cannot be fixed is the person's, not a loop's.
    const counted = pieces.filter((p) => !(byId.get(p)?.brief.includes(MARK) ?? false));
    const over = counted.flatMap((p) => overOf(rows.filter((r) => pieceIdOf(byId, r.id) === p)).map((x) => [p, x] as const));
    for (const phase of new Set(over.map(([, x]) => x.phase))) fileFor(phase, over.filter(([, x]) => x.phase === phase), rows);
  };
  const fileFor = (phase: string, over: readonly (readonly [string, Over])[], rows: readonly TaskRow[]): void => {
    const first = [...new Map(over.map((entry) => [entry[0], entry])).values()];
    const mark = markOf(`phase over budget: ${phase} · week ${String(Math.floor(Date.now() / WEEK_MS))}`);
    if (first.length < PIECES || filed.has(mark) || rows.some((r) => r.brief.includes(mark))) return;
    filed.add(mark);
    void o.file(causeLine(mark, phase, first.slice(-PIECES)));
  };
  const off = o.bus.subscribe((e) => {
    if (e.type === 'task.merged' || e.type === 'goal.merged') heard(e);
  });
  return { stop: off };
};
