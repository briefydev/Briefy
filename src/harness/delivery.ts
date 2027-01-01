// **What Briefy's own work took to deliver** (front-door E6, docs/research/front-door-2026-10-27.md, C6): the numbers the
// redesign is judged by, off the store and nothing else. A piece of work is a task you filed with every review and fix
// that grew from it (`reviewOf`, followed to its top), so a fix that lands delivers the task it fixed. Two numbers are
// counted here: the time from its brief to its first landing, and the times a person or an agent had to act on it after
// filing — a slash command that names one of its tasks, a card on one of them answered by you, once however often the
// answer arrives. The engine's own resumes are no turn and so no touch. A goal is one piece of work too: filed once,
// landed when it merges, its planned tasks its own. The third number, slot time left idle, is `slot-idle.ts`'s.
import { goalWasDropped, type Stamped } from '../core/events.js';
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { P50, percentile } from '../core/stats.js';
import { taking, type Handler } from './taking.js';
import { goalRows, taskRows, type Store } from '../memory/store.js';
import { laneFor, type Lane } from '../core/semaphore.js';
import { byMachine } from './front-actions.js';
import { hours, idleLine, idleOf, type Idle } from './slot-idle.js';
import { WAIT_EVENTS } from './slot-waits.js';

/** Who sent a line is kept on its `turn.started` from front-door E2 (2026-10-27) on; before it every line reads as yours. */
const SENDERS_SINCE = 'senders kept from 2026-10-27; before, every line reads as yours';

/** A task as these numbers read it. */
type DeliveryRow = { readonly id: string; readonly at: number; readonly mode: string; readonly reviewOf: string | null; readonly state: string; readonly goalId: string | null };
/** A goal as these numbers read it: its id and when it was filed. */
type Filed = { readonly id: string; readonly at: number };

/** One piece of work: when it was filed, when it first landed, whether it was dropped, and the touches it took. */
export type Unit = { readonly id: string; readonly filedAt: number; readonly mergedAt: number | null; readonly dropped: boolean; readonly touches: number; /** Of `touches`, the lines a script or an agent sent (`front-actions.ts byMachine`). */ readonly machine: number };

/** A slash command that names a task or a goal first: `/merge 7`, `/resume #7 with …`, `/merge g3`. */
const NAMES_A_TASK = /^\/[a-z-]+\s+#?(g?\d+)\b/u;
/** Past this many review/fix hops a chain is taken to end: a loop in the rows is never followed for ever. */
const MAX_HOPS = 64;
const P90 = 0.9;

const rootOf = (rows: ReadonlyMap<string, DeliveryRow>, id: string): string => {
  let at = id;
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const next = rows.get(at)?.reviewOf ?? null;
    if (next === null || next === '' || !rows.has(next)) return at;
    at = next;
  }
  return at;
};

type Open = { filedAt: number; mergedAt: number | null; dropped: boolean; touches: number; machine: number };

/** The touch an event is, as the id of the task or goal it names; null for none. A card counts at its first answer by
 *  you: the same answer arriving again, before the card is asked again, is a redelivery and no second touch. */
const touched = (e: Stamped, asked: Map<string, string>): { readonly id: string; readonly machine: boolean } | null => {
  if (e.type === 'turn.started') {
    const id = e.kind === 'event' ? null : (NAMES_A_TASK.exec(e.input.trim())?.[1] ?? null);
    return id === null ? null : { id, machine: byMachine(e.from) };
  }
  if (e.type !== 'question.answered' || e.by !== 'owner') return null;
  const of = asked.get(e.questionId) ?? null;
  asked.delete(e.questionId);
  return of === null ? null : { id: of, machine: false };
};

/** A touch counted on the piece it names, once it was filed: and on its machine count where a script or agent sent it. */
const count = (named: { readonly id: string; readonly machine: boolean } | null, at: number, unitOf: (id: string) => readonly [string, Open] | undefined): void => {
  const of = named === null ? undefined : unitOf(named.id)?.[1];
  if (of === undefined || at < of.filedAt) return;
  of.touches += 1;
  if (named?.machine === true) of.machine += 1;
};

const open = (at: number): Open => ({ filedAt: at, mergedAt: null, dropped: false, touches: 0, machine: 0 });

/** Each piece of work filed since `from`: a goal, or a task outside any goal that no review or fix grew from. */
const filedSince = (rows: readonly DeliveryRow[], goals: readonly Filed[], from: number): Map<string, Open> =>
  new Map([
    ...goals.filter((g) => g.at >= from).map((g): [string, Open] => [g.id, open(g.at)]),
    ...rows.filter((r) => r.mode !== 'review' && (r.reviewOf ?? '') === '' && (r.goalId ?? '') === '' && r.at >= from).map((r): [string, Open] => [r.id, open(r.at)]),
  ]);

/** The first landing of the piece of work; a drop only where the piece itself — the task you filed, the goal — was taken
 *  off the board, never one of its reviews or fixes. */
const ended = (unit: Open, id: string, e: Stamped): void => {
  if (e.type === 'task.merged' || e.type === 'goal.merged') unit.mergedAt = Math.min(unit.mergedAt ?? e.at, e.at);
  if ((e.type === 'task.dismissed' && e.taskId === id) || (goalWasDropped(e) && e.goalId === id)) unit.dropped = true;
};

/** The task or goal an event lands or drops; null for none. */
const endedOf = (e: Stamped): string | null => {
  if (e.type === 'task.merged' || e.type === 'task.dismissed') return e.taskId;
  return e.type === 'goal.merged' || goalWasDropped(e) ? e.goalId : null;
};

/** A landing or a drop, on the piece it ends. */
const land = (e: Stamped, unitOf: (id: string) => readonly [string, Open] | undefined): void => {
  const end = endedOf(e);
  const landing = end === null ? undefined : unitOf(end);
  if (landing !== undefined) ended(landing[1], landing[0], e);
};

/** The piece a task or goal belongs to, and its id: a goal's task is its goal's. */
/** The id of the piece a task belongs to: its goal's, else the task its reviews and fixes grew from. */
const pieceIdOf = (byId: ReadonlyMap<string, DeliveryRow>, id: string): string => {
  const root = rootOf(byId, id);
  const goal = byId.get(root)?.goalId ?? '';
  return goal === '' ? root : goal;
};
const pieceOf = (byId: ReadonlyMap<string, DeliveryRow>, units: ReadonlyMap<string, Open>, id: string): readonly [string, Open] | undefined => {
  const unit = pieceIdOf(byId, id);
  const found = units.get(unit);
  return found === undefined ? undefined : [unit, found];
};

/** Every piece of work filed since `from`, with its landing and its touches, read off its rows and the events after it. */
export const unitsOf = (rows: readonly DeliveryRow[], events: readonly Stamped[], from: number, goals: readonly Filed[] = []): readonly Unit[] => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const units = filedSince(rows, goals, from);
  const unitOf = (id: string): readonly [string, Open] | undefined => pieceOf(byId, units, id);
  const asked = new Map<string, string>();
  for (const e of events) {
    if (e.type === 'question.asked' && e.taskId !== undefined) asked.set(e.questionId, e.taskId);
    land(e, unitOf);
    count(touched(e, asked), e.at, unitOf);
  }
  return [...units].map(([id, u]) => ({ id, ...u }));
};

/** A number that cannot be counted, and why — never a 0 that reads as one (front-door E6, C6). */
type Unavailable = { readonly unavailable: string };
const NOTHING_LANDED: Unavailable = { unavailable: 'nothing landed yet' };

/** **The pieces' numbers as data** (front-door E6, C6 "a versioned metric query"): how many were filed in the window and
 *  what became of them — the cohort, abandoned work kept in it — then each number with what it was counted over, or why
 *  it cannot be. `/study` says them in words (`deliveryLines`); `study.get` hands them to a script whole. */
export type Delivery = {
  readonly filed: number; readonly landed: number; readonly open: number; readonly dropped: number;
  readonly lead: { readonly medianMs: number; readonly p90Ms: number; readonly over: number } | Unavailable;
  readonly touches: { readonly median: number; readonly p90: number; readonly untouched: number; readonly total: number; readonly byMachine: number; readonly over: number; readonly senders: string } | Unavailable;
};

export const deliveryOf = (units: readonly Unit[]): Delivery => {
  const merged = units.filter((u) => u.mergedAt !== null);
  const dropped = units.filter((u) => u.mergedAt === null && u.dropped).length;
  const cohort = { filed: units.length, landed: merged.length, open: units.length - merged.length - dropped, dropped };
  if (merged.length === 0) return { ...cohort, lead: NOTHING_LANDED, touches: NOTHING_LANDED };
  const lead = merged.map((u) => (u.mergedAt ?? u.filedAt) - u.filedAt).sort((a, b) => a - b);
  const touches = merged.map((u) => u.touches).sort((a, b) => a - b);
  const [total, machine] = merged.reduce(([a, m], u) => [a + u.touches, m + u.machine], [0, 0]);
  return {
    ...cohort,
    lead: { medianMs: percentile(lead, P50), p90Ms: percentile(lead, P90), over: merged.length },
    touches: { median: percentile(touches, P50), p90: percentile(touches, P90), untouched: merged.filter((u) => u.touches === 0).length, total, byMachine: machine, over: merged.length, senders: SENDERS_SINCE },
  };
};

/** The pieces' numbers and what they were counted over, in the words `/study` says them. */
export const deliveryLines = (d: Delivery, days: number): readonly string[] => {
  if (d.filed === 0) return [`Briefy's own work, last ${String(days)} days: nothing filed`];
  return [
    `Briefy's own work, last ${String(days)} days: ${String(d.filed)} filed — ${String(d.landed)} landed, ${String(d.open)} still open, ${String(d.dropped)} dropped`,
    'unavailable' in d.lead ? `brief to landed: ${d.lead.unavailable}` : `brief to landed: median ${hours(d.lead.medianMs)}, p90 ${hours(d.lead.p90Ms)} (over ${String(d.lead.over)} landed)`,
    'unavailable' in d.touches ? `touches after filing: ${d.touches.unavailable}` : `touches after filing, per landed piece: median ${String(d.touches.median)}, p90 ${String(d.touches.p90)} · ${String(d.touches.untouched)} of ${String(d.touches.over)} landed with none · ${String(d.touches.byMachine)} of ${String(d.touches.total)} by a script or an agent (${d.touches.senders})`,
  ];
};

const WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;
/** The newest events of these kinds read back: a busy week's turns, cards and landings, with room to spare. */
const READ = 20_000;
const READS: readonly string[] = ['task.merged', 'task.dismissed', 'goal.merged', 'goal.dropped', 'turn.started', 'question.asked', 'question.answered'];
/** The slot record and the daemon's up marks (`up-marks.ts`): slot time counts only while the daemon was up. */
const SLOTS: readonly string[] = ['wip.changed', 'daemon.up'];

/** **The daemon's places over the window, every repo's**, as one semaphore serves them all, read off its whole log (an
 *  attachment's store sees only its repo's events; up marks carry none). Only the two lines' numbers come out. */
export const placesIn = (store: Pick<Store, 'recent' | 'tasks'>) => (from: number, now: number): Pick<Metrics, 'slots' | 'reviews'> => {
  const before = SLOTS.flatMap((type) => [store.recent([type], 1, undefined, { until: from })].flatMap((r) => (r.ok ? r.value : [])));
  const moves = store.recent(SLOTS, READ, undefined, { at: from });
  // The waits, from a window's length before it: a wait opened earlier and still open holds at its start.
  const waits = store.recent(WAIT_EVENTS, READ, undefined, { at: from - (now - from) });
  const said = [moves, waits].flatMap((r) => (r.ok ? [] : [{ unavailable: r.error.message }]))[0];
  if (said !== undefined) return { slots: said, reviews: said };
  const events = [moves, waits].flatMap((r) => (r.ok ? r.value : []));
  const reviews = new Set(taskRows(store).filter((r) => laneFor(r.mode) === 'review').map((r) => r.id));
  const of = (lane: Lane): Idle => idleOf(events, { from, to: now }, before, { lane, laneOf: (id) => (reviews.has(id) ? 'review' : 'work') });
  return { slots: of('work'), reviews: of('review') };
};

/** **The three numbers, versioned** (front-door E6, C6): the shape `study.get` answers, `{version, repo, window, delivery,
 *  slots, reviews}` — a field is only ever added, and a change of meaning is a new `version`. Every repo's places, the
 *  workers' and the reviews': one semaphore serves them all; their gaps (`downMs`, `unknownMs`, `noCapMs`) are uncounted. */
const METRICS_VERSION = 1;
export type Metrics = { readonly version: typeof METRICS_VERSION; readonly repo: string; readonly window: { readonly from: number; readonly to: number; readonly days: number }; readonly delivery: Delivery; readonly slots: Idle | Unavailable; readonly reviews: Idle | Unavailable };

type Read = { readonly store: Pick<Store, 'recent' | 'tasks' | 'goals'>; readonly repo: string; readonly places: ReturnType<typeof placesIn> };

/** This repo's own work over the last `days`, and the daemon's slots over the same; or why the store could not say. */
const metricsOf = (d: Read, o: { readonly now?: number; readonly days?: number } = {}): Result<Metrics, string> => {
  const now = o.now ?? Date.now();
  const days = o.days ?? WINDOW_DAYS;
  const read = d.store.recent(READS, READ, d.repo);
  if (!read.ok) return err(read.error.message);
  const from = now - days * DAY_MS;
  const all = taskRows(d.store);
  const filed = goalRows(d.store).filter((g) => g.repo === d.repo);
  return ok({ version: METRICS_VERSION, repo: d.repo, window: { from, to: now, days }, delivery: deliveryOf(unitsOf(all.filter((r) => r.repo === d.repo), read.value, from, filed)), ...d.places(from, now) });
};

/** `/study`'s first lines: the numbers `study.get` answers, in words. */
export const deliveryText = (d: Read, now = Date.now()): string => {
  const m = metricsOf(d, { now });
  if (!m.ok) return m.error;
  const { delivery, slots, reviews, window } = m.value;
  const said = (idle: Idle | Unavailable, name: string): string => ('unavailable' in idle ? `${name}: ${idle.unavailable}` : idleLine(idle, window.days, name));
  return [...deliveryLines(delivery, window.days), said(slots, 'slot time'), said(reviews, 'review place time')].join('\n');
};

/** The longest window a `study.get` reads: a month of the store's events, as the sweep keeps them. */
const MOST_DAYS = 30;
const studyParams = z.object({ days: z.number().int().min(1).max(MOST_DAYS).optional() }).optional();

/** `study.get {days?}`: `/study`'s numbers as data for a script — this repo's, over the last `days` (7 unless said). */
export const studyGet = (d: Read): Handler =>
  taking(studyParams, `study.get needs {days?: a whole number from 1 to ${String(MOST_DAYS)}}`, (p) => metricsOf(d, p?.days === undefined ? {} : { days: p.days }));
