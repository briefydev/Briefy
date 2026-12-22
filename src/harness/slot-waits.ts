// **What held the work that waited beside a free slot** (front-door E6, C6's "avoidable idle"): `slot-idle.ts` counts
// the slot time that stood free while the semaphore had work waiting; this says, off the typed waits the log keeps on
// each `task.alert` (E4, `core/wait.ts`), what held that work — and which of it a free slot could have taken. A task's
// wait holds from its alert until it starts, is resumed, is paused or ends. A slot is the work's to take where the wait
// is on a slot or on memory (a smaller footprint could run it); a repo's own cap, a hold by you, a vendor's window or
// the tasks it builds on keep it from running whatever is free. An alert written before waits were typed, or waiting
// work the semaphore counted with no alert in the log, is of unknown kind: said as that, never guessed.
import { isUnknown, type Stamped } from '../core/events.js';
import type { Wait } from '../core/wait.js';

/** What held one waiting task: its wait's kind, capacity told apart by what it waits on, or `unknown`. */
export type Why = 'slot' | 'memory' | 'repo' | 'held' | 'quota' | 'dependency' | 'unknown';

/** Free slot-milliseconds while work waited, by what held the work; `beyond` is free slots past all the work waiting. */
export type Split = Readonly<Partial<Record<Why | 'beyond', number>>>;

/** A task's wait opening (`why`) or closing (null) at this event; undefined for an event that moves no wait. */
type Move = { readonly id: string; readonly why: Why | null };

/** The events that end a task's wait: it took a slot, was carried on, was taken out of the queue, or ended. */
const WAIT_ENDS = ['task.started', 'task.resumed', 'task.paused', 'task.done', 'task.failed', 'task.dismissed', 'task.merged'] as const;
type End = Extract<Stamped, { type: (typeof WAIT_ENDS)[number] }>;
const isEnd = (e: Stamped): e is End => WAIT_ENDS.some((t) => t === e.type);
/** Every event a wait is read from. */
export const WAIT_EVENTS: readonly string[] = ['task.alert', ...WAIT_ENDS];

/** A wait on a slot: its kind, capacity named by what it waits on. A card or a check is a task past its start — it
 *  waits for no slot — and so is none. */
const whyOf = (w: Wait): Why | null => {
  if (w.kind === 'card' || w.kind === 'evidence' || w.kind === 'vendor' || isUnknown(w.kind)) return null;
  if (w.kind !== 'capacity') return w.kind;
  return w.on === 'memory' || w.on === 'repo' ? w.on : 'slot';
};

/** How `e` moves a task's wait, if it does. */
export const moveOf = (e: Stamped): Move | undefined => {
  if (e.type === 'task.alert') {
    if (e.wait !== undefined) return { id: e.taskId, why: whyOf(e.wait) };
    return e.kind === 'no-start' ? { id: e.taskId, why: 'unknown' } : undefined;
  }
  return isEnd(e) ? { id: e.taskId, why: null } : undefined;
};

const TAKES: ReadonlySet<Why> = new Set<Why>(['slot', 'memory']);

/** `slots` free slots shared out over `whys`, one each at most, each kind its count's share, for `ms`. */
const shared = (whys: readonly Why[], slots: number, ms: number): Split => {
  const out: Partial<Record<Why, number>> = {};
  for (const w of whys) out[w] = (out[w] ?? 0) + (slots * ms) / whys.length;
  return out;
};

/** One stretch of `ms` with `free` free slots while the semaphore counted `waiting` waiting, the open waits `open`:
 *  the waits a slot could take are given one first, then the rest, then what is left is free past them all. */
export const splitOf = (free: number, waiting: number, open: Iterable<Why>, ms: number): Split => {
  const logged = [...open];
  const whys = [...logged, ...Array.from({ length: Math.max(0, waiting - logged.length) }, (): Why => 'unknown')];
  const takes = whys.filter((w) => TAKES.has(w));
  const rest = whys.filter((w) => !TAKES.has(w));
  const took = Math.min(free, takes.length);
  const held = Math.min(free - took, rest.length);
  const beyond = (free - took - held) * ms;
  return { ...shared(takes, took, ms), ...shared(rest, held, ms), ...(beyond > 0 ? { beyond } : {}) };
};

/** Two splits added. */
export const added = (a: Split, b: Split): Split => {
  const out: Partial<Record<Why | 'beyond', number>> = { ...a };
  for (const [k, v] of Object.entries(b)) if (isKey(k)) out[k] = (out[k] ?? 0) + v;
  return out;
};

const KEYS: readonly (Why | 'beyond')[] = ['slot', 'memory', 'repo', 'held', 'quota', 'dependency', 'unknown', 'beyond'];
const isKey = (k: string): k is Why | 'beyond' => KEYS.some((key) => key === k);

const HOUR_MS = 3_600_000;
export const inHours = (ms: number): string => (ms / HOUR_MS).toFixed(1);
const SAID: Readonly<Record<Why, string>> = {
  slot: 'a slot not handed yet', memory: 'memory', repo: "its repo's own cap", held: 'held by you', quota: 'a vendor window', dependency: 'tasks it builds on', unknown: '',
};
const part = (split: Split, whys: readonly Why[]): { readonly ms: number; readonly said: string } => {
  const kept = whys.filter((w) => (split[w] ?? 0) > 0);
  return { ms: kept.reduce((s, w) => s + (split[w] ?? 0), 0), said: kept.map((w) => `${SAID[w]} ${inHours(split[w] ?? 0)}`).join(', ') };
};

/** The clause `/study` says it in, or '' with no free slot time while work waited. */
export const splitLine = (split: Split): string => {
  const take = part(split, ['slot', 'memory']);
  const not = part(split, ['repo', 'held', 'quota', 'dependency']);
  const said = [
    ...(take.ms > 0 ? [`${inHours(take.ms)} a free slot could have taken (${take.said})`] : []),
    ...(not.ms > 0 ? [`${inHours(not.ms)} it could not take anyway (${not.said})`] : []),
    ...((split.unknown ?? 0) > 0 ? [`${inHours(split.unknown ?? 0)} held by a wait of unknown kind`] : []),
    ...((split.beyond ?? 0) > 0 ? [`${inHours(split.beyond ?? 0)} more free than what waited`] : []),
  ];
  return said.length === 0 ? '' : `of the free slot-hours while work waited: ${said.join('; ')}`;
};
