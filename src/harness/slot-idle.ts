// **Slot time left idle** (front-door E6, docs/research/front-door-2026-10-27.md, C6, "idle worker-slot share"): of the
// worker slots the daemon's cap allowed while it was up, how much stood free, and how much of that while work waited.
// Read off the one fact the store keeps of the slots over time: `wip.changed`, written by the daemon's one semaphore at
// every move of its queue (`gate.ts restamp`, `subagents.ts`) and as each life begins (`up-marks.ts`) — slots taken,
// tasks waiting, the cap — the same numbers for every repo. Between two of them the first one holds, and only while the
// daemon's own marks hold it up (`up-marks.ts upSpans`). What the store does not keep is said, never guessed: time the
// daemon was down or not known up, time before the first slot record, and a cap of 0 have no share to give. The
// semaphore gives a free slot to every waiter with room at once, so work that waited beside one was held by something
// else — a repo's own cap, the machine's memory, a hold: the typed waits on its alerts say which (`slot-waits.ts`).
import type { Stamped } from '../core/events.js';
import type { Lane, Places } from '../core/semaphore.js';
import { percentOf } from '../core/stats.js';
import { upSpans, type Span } from './up-marks.js';
import { added, inHours, moveOf, splitLine, splitOf, type Split, type Why } from './slot-waits.js';

type Slots = Extract<Stamped, { type: 'wip.changed' }>;

/** Slot-milliseconds, each over the window while the daemon was up: what the cap allowed, what stood free, free while
 *  work waited, and taken past a cap lowered under running work; and wall-milliseconds with the daemon down or not known
 *  up, up with no slot record yet, and up at a cap of 0. */
export type Idle = { readonly slotMs: number; readonly freeMs: number; readonly waitedMs: number; readonly overMs: number; readonly downMs: number; readonly unknownMs: number; readonly noCapMs: number; /** `waitedMs` by what held the work that waited. */ readonly why: Split };

const NONE: Idle = { slotMs: 0, freeMs: 0, waitedMs: 0, overMs: 0, downMs: 0, unknownMs: 0, noCapMs: 0, why: {} };

/** One stretch of `ms` at the places `s`, with the waits `open`, added on. */
const held = (sum: Idle, s: Places, open: readonly Why[], ms: number): Idle => {
  if (s.limit <= 0) return { ...sum, noCapMs: sum.noCapMs + ms };
  const free = Math.max(0, s.limit - s.taken);
  const waited = s.waiting > 0 && free > 0 && ms > 0;
  return {
    ...sum,
    slotMs: sum.slotMs + s.limit * ms,
    freeMs: sum.freeMs + free * ms,
    waitedMs: sum.waitedMs + (waited ? free * ms : 0),
    overMs: sum.overMs + Math.max(0, s.taken - s.limit) * ms,
    why: waited ? added(sum.why, splitOf(free, s.waiting, open, ms)) : sum.why,
  };
};

/** How it stood over a stretch: the daemon up or not, the last slot record, if any, and every task's wait open. */
type Now = { readonly up: boolean; readonly slots: Slots | undefined; readonly open: ReadonlyMap<string, Why> };
/** Whose places are counted, the workers' or the reviews' (`core/semaphore.ts Lane`), and each task's lane: a lane's free
 *  places are set against its own tasks' waits. */
type Of = { readonly lane: Lane; readonly laneOf: (taskId: string) => Lane };

/** One stretch of `ms` as it stood for `of.lane`. A record that says no review places counted every task in the one set
 *  of places there was: its reviews' waits are then the workers' places' too, and the review places are unknown. */
const stretch = (sum: Idle, { up, slots, open }: Now, ms: number, of: Of): Idle => {
  if (!up) return { ...sum, downMs: sum.downMs + ms };
  const places = of.lane === 'work' ? slots : slots?.reviews;
  const whys = [...open].flatMap(([id, why]) => (slots?.reviews === undefined || of.laneOf(id) === of.lane ? [why] : []));
  return places === undefined ? { ...sum, unknownMs: sum.unknownMs + ms } : held(sum, places, whys, ms);
};

/** A moment the count moves: a slot record, a stretch the daemon was up beginning (+1) or ending (-1), or a task's
 *  wait opening or closing. */
type Cut = { readonly at: number; readonly slots?: Slots; readonly up?: number; readonly move?: { readonly id: string; readonly why: Why | null } | undefined };

const cutOf = (e: Stamped): Cut => ({ at: e.at, ...(e.type === 'wip.changed' ? { slots: e } : {}), move: moveOf(e) });

const moved = (open: Map<string, Why>, c: Cut): void => {
  if (c.move === undefined) return;
  if (c.move.why === null) open.delete(c.move.id);
  else open.set(c.move.id, c.move.why);
};

/** `of.lane`'s places over `window`: `events` are the records, up marks and waits (`slot-waits.ts WAIT_EVENTS`) at or
 *  after its start, in the order written; `before` the newest records and marks before it, and the waits still open. */
export const idleOf = (events: readonly Stamped[], window: Span, before: readonly Stamped[] = [], of: Of = { lane: 'work', laneOf: () => 'work' }): Idle => {
  const read = [...before, ...events];
  const ups = upSpans(read, window).flatMap((s): Cut[] => [{ at: s.from, up: 1 }, { at: s.to, up: -1 }]);
  const cuts = [...read.map(cutOf), ...ups].sort((a, b) => a.at - b.at);
  let sum: Idle = NONE;
  let at = window.from;
  let now: { up: number; slots: Slots | undefined } = { up: 0, slots: undefined };
  const open = new Map<string, Why>();
  for (const c of cuts) {
    const until = Math.max(at, Math.min(c.at, window.to));
    sum = stretch(sum, { up: now.up > 0, slots: now.slots, open }, until - at, of);
    at = until;
    now = { up: now.up + (c.up ?? 0), slots: c.slots ?? now.slots };
    moved(open, c);
  }
  return stretch(sum, { up: now.up > 0, slots: now.slots, open }, window.to - at, of);
};

export const hours = (ms: number): string => `${inHours(ms)} h`;
const slotHours = (ms: number): string => `${inHours(ms)} slot-hours`;

/** The line `/study` says it in, `name` being whose places. */
export const idleLine = (idle: Idle, days: number, name = 'slot time'): string => {
  const head = `${name}, last ${String(days)} days`;
  const gaps = [
    ...(idle.overMs > 0 ? [`${slotHours(idle.overMs)} taken past a lowered cap`] : []),
    ...(idle.noCapMs > 0 ? [`${hours(idle.noCapMs)} at a cap of 0, unavailable`] : []),
    ...(idle.downMs > 0 ? [`${hours(idle.downMs)} the daemon was down or not known up, unavailable`] : []),
    ...(idle.unknownMs > 0 ? [`${hours(idle.unknownMs)} before any slot record, unavailable`] : []),
  ];
  const counted = idle.slotMs === 0
    ? `${head}: unavailable — no time up with a slot record and a cap above 0`
    : `${head}: ${percentOf(idle.freeMs, idle.slotMs)} free of ${slotHours(idle.slotMs)} — ${percentOf(idle.waitedMs, idle.slotMs)} while work waited, ${percentOf(idle.freeMs - idle.waitedMs, idle.slotMs)} with nothing waiting`;
  const why = splitLine(idle.why);
  return [counted, ...(why === '' ? [] : [why]), ...gaps].join(' · ');
};
