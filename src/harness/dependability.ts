import { goalDropState, type Stamped } from '../core/events.js';
import type { GoalRow, TaskRow } from '../memory/store.js';

export type Dependability = {
  readonly person: number;
  readonly lost: number;
  readonly stuck: number;
  readonly held: number;
  readonly restarts: number;
  readonly redFull: number;
  readonly observed: boolean;
};

const STUCK_MINUTES = 30;
const MINUTE_MS = 60_000;
const STUCK_MS = STUCK_MINUTES * MINUTE_MS;
const TARGET_DAYS = 3;
const PERSON_STEP = /^\/(?:merge|resume|switch|tell|remove)(?:\s|$)/u;
const LOST = /^(?:ended: the daemon that asked for it is gone|interrupted\b)/u;
const MAIN_RED = /^main (?:went|is) red at ([a-f\d]+)(?: \(([^)]*)\)|: ([^\n]*?) failed)/u;
const ENDED: ReadonlySet<string> = new Set(['merged', 'failed', 'dropped']);
const GOAL_ENDED: ReadonlySet<string> = new Set(['done', 'merged', 'failed', 'dropped']);
const TASK_STATES: Readonly<Record<string, string>> = {
  'task.created': 'queued', 'task.resumed': 'queued', 'task.started': 'running',
  'task.paused': 'paused', 'task.done': 'done', 'task.failed': 'failed', 'task.merged': 'merged',
};
const GOAL_STATES: Readonly<Record<string, string>> = {
  'goal.planning': 'planning', 'goal.planned': 'awaiting', 'goal.approved': 'running',
  'goal.waiting': 'awaiting', 'goal.done': 'done', 'goal.dropped': 'dropped', 'goal.merged': 'merged',
};
export const DEPENDABILITY_EVENTS: readonly string[] = [...Object.keys(TASK_STATES), ...Object.keys(GOAL_STATES), 'task.alert'];
type Point = { readonly state: string; readonly since: number; readonly next: boolean };
const rowId = (e: Stamped): string => {
  if ('goalId' in e && e.goalId !== undefined) return e.goalId;
  return 'taskId' in e ? e.taskId ?? '' : '';
};

/** A known next step is not a stranded row: a worker, a typed wait, or the command on its pause. */
const nextOf = (e: Stamped): boolean => {
  if (e.type === 'task.started') return e.workerId !== '';
  if (e.type === 'task.paused') return e.lift.trim() !== '';
  if (e.type === 'task.alert') return e.wait !== undefined;
  return e.type === 'goal.waiting' || e.type === 'goal.planned' || e.type === 'goal.dropped' && goalDropState(e) === 'awaiting';
};

/** An alert's typed wait lasts until the row's next alert, which says its own wait or none; the transition's own step stays. */
const alerted = (was: Point | undefined, e: Stamped, o: { readonly step: boolean }): Point =>
  ({ state: was?.state ?? '', since: was?.since ?? e.at, next: o.step || nextOf(e) });

/** State transitions, as of this day's end; a later row update must not erase an earlier stranded day. */
const pointsOf = (events: readonly Stamped[], states: Readonly<Record<string, string>>): ReadonlyMap<string, Point> => {
  const points = new Map<string, Point>();
  const steps = new Map<string, boolean>();
  for (const e of events) {
    const id = rowId(e);
    const mapped = states[e.type];
    const state = mapped !== undefined && e.type === 'goal.dropped' ? goalDropState(e) : mapped;
    if (state !== undefined) {
      points.set(id, { state, since: e.at, next: nextOf(e) });
      steps.set(id, nextOf(e));
    }
    const was = points.get(id);
    if (e.type === 'task.alert' && (was !== undefined || e.wait !== undefined)) points.set(id, alerted(was, e, { step: steps.get(id) === true }));
  }
  return points;
};

type Row = Pick<TaskRow, 'id' | 'at' | 'updatedAt' | 'state'>;
/** A write that kept the state (`waiting`'s lastAction, legs.ts) is no transition: the clock runs from the last one. */
const sinceOf = (row: Row, point: Point | undefined): number => (point?.state === row.state ? point.since : row.updatedAt);
const atEnd = (row: Row, points: ReadonlyMap<string, Point>, o: { readonly end: number; readonly next: boolean }): Point | undefined => {
  const point = points.get(row.id);
  if (row.at >= o.end) return undefined;
  if (row.updatedAt >= o.end) return point;
  if (point !== undefined && point.since > row.updatedAt && point.state !== '') return point;
  const matches = point !== undefined && (point.state === '' || point.state === row.state);
  return { state: row.state, since: sinceOf(row, point), next: o.next || matches && point.next };
};

const stranded = (point: Point | undefined, end: number, ended: ReadonlySet<string> = ENDED): boolean =>
  point !== undefined && point.state !== '' && !ended.has(point.state) && !point.next && end - point.since > STUCK_MS;

/** A full-run red the main watcher actually stored, once per tip; unrelated checks and queue reds are not one. */
const redFullOf = (e: Stamped): string | null => {
  if (e.type !== 'task.alert' || e.kind !== 'declared') return null;
  const match = MAIN_RED.exec(e.detail);
  const checks = match?.[2] ?? match?.[3] ?? '';
  return checks.split(',').some((name) => name.trim() === 'full') ? match?.[1] ?? null : null;
};

export const dependabilityOf = (rows: readonly TaskRow[], goals: readonly GoalRow[], events: readonly Stamped[], window: { readonly start: number; readonly end: number; readonly now: number }): Dependability => {
  const end = Math.min(window.end, window.now + 1);
  const asOf = Math.min(window.end, window.now);
  const before = events.filter((e) => e.at < end);
  const today = before.filter((e) => e.at >= window.start);
  const taskPoints = pointsOf(before, TASK_STATES);
  const goalPoints = pointsOf(before, GOAL_STATES);
  const tasks = rows.map((r) => ({
    row: r,
    point: atEnd(r, taskPoints, { end, next: r.state === 'running' && r.workerId !== null || r.landed !== null || r.dependsOn !== null && r.dependsOn !== '[]' }),
  }));
  const goalRows = goals.map((g) => atEnd(g, goalPoints, {
    end, next: g.state === 'awaiting' || tasks.some((t) => t.row.goalId === g.id && t.point?.next === true && !ENDED.has(t.point.state)),
  }));
  // daemon.up is global and repeats every ten minutes. Only a new lifetime after the first known one is a restart.
  const boots = [...new Set(before.flatMap((e) => e.type === 'daemon.up' ? [e.since] : []))].sort((a, b) => a - b).slice(1);
  return {
    person: today.filter((e) => (e.type === 'turn.started' && e.kind !== 'event' || e.type === 'turn.steered') && PERSON_STEP.test(e.input.trim())).length,
    lost: today.filter((e) => e.type === 'task.failed' && LOST.test(e.message)).length,
    stuck: tasks.filter((t) => stranded(t.point, asOf)).length + goalRows.filter((p) => stranded(p, asOf, GOAL_ENDED)).length,
    held: goalRows.filter((p) => p?.state === 'awaiting').length,
    restarts: boots.filter((since) => since >= window.start && since < end).length,
    redFull: new Set(today.flatMap((e) => { const tip = redFullOf(e); return tip === null ? [] : [tip]; })).size,
    observed: today.length > 0 || rows.some((r) => r.at >= window.start && r.at < end) || goals.some((g) => g.at >= window.start && g.at < end),
  };
};

export const dependabilityLine = (d: Dependability): string =>
  `person steps ${String(d.person)} · work lost ${String(d.lost)} · stuck >30m ${String(d.stuck)} · planned work held ${String(d.held)} · restarts ${String(d.restarts)} · main red full ${String(d.redFull)} stored`;

type MeasuredDay = { readonly dependability: Dependability };
const zeroDay = (d: Dependability): boolean => d.observed && d.person === 0 && d.lost === 0;
const completeDays = (days: readonly MeasuredDay[]): number => {
  let complete = 0;
  for (const d of days.slice(0, -1).reverse()) {
    if (!zeroDay(d.dependability)) break;
    complete += 1;
  }
  return Math.min(TARGET_DAYS, complete);
};

/** A partial or unobserved day cannot complete the owner's three-day target. These are recorded counts, no claim. */
export const dependabilityTarget = (days: readonly MeasuredDay[]): string => {
  const today = days.at(-1)?.dependability;
  const person = today?.person ?? 0;
  const lost = today?.lost ?? 0;
  const complete = person === 0 && lost === 0 ? completeDays(days) : 0;
  const left = TARGET_DAYS - complete;
  return `target (owner 2026-10-28): 0 person steps and 0 work lost for 3 consecutive days · today: ${String(person)} person steps, ${String(lost)} work lost · ${String(complete)}/3 complete days · ${String(left)} ${left === 1 ? 'day' : 'days'} left; today is open`;
};
