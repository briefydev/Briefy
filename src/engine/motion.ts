// Motion (UITodo WP-C0): what moves on the screen between two states, as a value the planner reads. The
// planner stays pure — a frame is state plus this — and the loop advances it on a 30 fps clock that runs only
// while something is mid-flight. Nothing here draws; it says where a gauge, a flash, an overlay or a streamed
// glyph is on its way to where the state already put it.
//
// One kill switch for all of it: reduced motion (`BRIEFY_REDUCE_MOTION`), screen-reader mode, ASCII glyphs.
// Killed, every value is already at its end, so the frame is the settled frame and the clock never starts.
import { motionHeldBy, type Env } from '../ui/caps.js';
import type { Stamped } from '../core/events.js';
import { stoppedBy } from '../core/words.js';
import { isHere } from '../ui/repo-name.js';
import type { Keyed } from '../ui/state.js';
import type { Tree } from '../ui/tree.js';
import { workerFill } from '../ui/usage.js';
import { flowStep } from '../ui/screens/streamed.js';
import { FRAME_MS } from '../ui/coalesce.js';
import type { Modal } from '../ui/screens/cockpit.js';
import { type Way } from '../ui/screens/glass.js';
import { sameFields } from '../core/json.js';
import { workingWorkers } from '../ui/screens/crew.js';

/** How far a value has travelled: 0 is where it left, 1 is where it is going. */
type Progress = number;

export type Flash = { readonly ink: 'accent' | 'fail' | 'ok'; readonly left: number };

export type Motion = {
  /** Frames since the last streamed delta: the newest grapheme brightens over three (C1). */
  readonly reveal: number;
  /** A row's glyph lit for a few frames after its state changed (C3): →ready, a gate refusal, a merge. */
  readonly flashes: Readonly<Record<string, Flash>>;
  /** An overlay rising: 0 closed, 1 open; the room dims in two steps on the way (C4). */
  readonly overlay: Progress;
  /** Each worker's gauge as drawn, on its way to the fraction the tree holds (C2). */
  readonly gauges: Readonly<Record<string, number>>;
  /** Each worker's spend as drawn, counting up to the real one (C2). */
  readonly spends: Readonly<Record<string, number>>;
  /** What the wheel still owes each region it was spun over (T21, `wheel.ts`): a trackpad's burst lands as
   *  one chunk of reports, and the rows it asks for are paid out a frame at a time — halves, never under a
   *  notch — so the pane moves evenly instead of leaping by the chunk. */
  readonly wheel: Wheel;
  /** The streaming reply's flow (task row 81, `flowStep`): the reply it follows, by its line's `seq`, and how many
   *  characters of it are drawn. */
  readonly flow: { readonly key: number; readonly shown: number };
  /** `+`'s worker panel (`capsule.ts`): which way the glass last went — grown open or back into the bar — how far
   *  along, 0 to 1, and the clock's reading when it was last moved. Settled is 1: a frame with motion off is always the
   *  settled one. */
  readonly capsule: Way;
  /** **The card tray**: a card grows up out of the composer and back into it (`glass-box.ts`). `rows`: how tall the
   *  tray last stood open, which its glass shrinks from once the card is gone. */
  readonly tray: Way & { readonly rows: number; /** How far it had grown when it turned to sink. */ readonly part?: number; /** The card it sinks with, its words still on it. */ readonly card?: Modal | undefined };
};


/** Where every moving value is going: the overlay, each gauge and spend, and the streaming reply's length. */
export type Targets = { readonly overlay: boolean; readonly gauges: Readonly<Record<string, number>>; readonly spends: Readonly<Record<string, number>>; readonly flow: { readonly key: number; readonly length: number } | null; /** `+`'s worker panel is open. */ readonly panel: boolean; /** A card stands in the tray (`modal-stack.ts trayUp`). */ readonly tray: boolean };

/** Rows owed per region, signed up — a pane's by its id, a sidebar half's by its name, in entries — and the
 *  clock's reading at the last payment: a report a frame or more after it is paid at once, one inside the
 *  frame waits its turn, so a chunk of nine reports is one frame's payment and not nine. */
export type Wheel = { readonly owed: Readonly<Record<string, number>>; readonly at: number };
const NOTHING_OWED: Wheel = { owed: {}, at: -Infinity };

/** The reveal is over after this many frames; a settled frame carries the value. */
export const REVEAL_FRAMES = 3;
/** No reply is streaming: whatever follows one has drawn it whole. */
const AT_REST = { key: -1, shown: Infinity } as const;
export const SETTLED: Motion = { reveal: REVEAL_FRAMES, flashes: {}, overlay: 1, gauges: {}, spends: {}, wheel: NOTHING_OWED, flow: AT_REST, capsule: { open: false, grow: 1, at: 0 }, tray: { open: false, grow: 1, at: 0, rows: 0 } };

/** A state flash: five frames of the accent, a sixth of a second at the 30 fps clock. The page drew two, and
 *  two frames is 66 ms — the moment a task completes was subliminal, and gone whenever paint coalescing ate a
 *  frame. The pane's ended row and a pressed row wear the same flash, so one count serves every surface. */
export const FLASH_FRAMES = 5;
/** The overlay rises in two frames. */
const OVERLAY_FRAMES = 2;
/** `+`'s panel grows out of the bar, and back into it, in 150 ms — five frames at 30 fps, eased where it is drawn
 *  (`capsule-modal.ts`). **By the clock, not by frames**: under load a frame can take 50–200 ms, and seven frames would
 *  stretch the way past a second. A late frame skips ahead, and the glass lands on time. */
const GROW_MS = 150;
/** The card tray slides up out of the composer, and back into it: long enough to be seen moving, short enough to be read at once. */
const TRAY_MS = 200;
/** A gauge closes a fifth of the remaining distance a frame: near at once, exact within a dozen. */
const EASE = 0.2;
/** Closer than this is there. */
const SETTLE = 0.005;

type MotionCaps = { readonly reader: boolean; readonly ascii: boolean };

/** Whether anything may move at all: the developer's word, the screen reader, the ASCII locale each say no. */
export const motionAllowed = (env: Env, caps: MotionCaps): boolean => motionHeldBy(env, caps) === '';

/** The reply being written, which the flow follows (task row 81): the newest line, while it is a reply still streaming. */
const flowTarget = (lines: readonly Keyed[]): Targets['flow'] => {
  const last = lines.at(-1);
  return last?.kind === 'reply' && !last.done ? { key: last.seq, length: last.text.length } : null;
};

const workerTargets = new WeakMap<Tree['workers'], Pick<Targets, 'gauges' | 'spends'>>();
const gaugesOf = (tree: Tree): Pick<Targets, 'gauges' | 'spends'> => {
  const kept = workerTargets.get(tree.workers);
  if (kept !== undefined) return kept;
  const working = workingWorkers(tree);
  const value = {
    gauges: Object.fromEntries(working.map((w) => [w.workerId, workerFill(w).share ?? 0])),
    spends: Object.fromEntries(working.filter((w) => w.costUsd > 0).map((w) => [w.workerId, w.costUsd])),
  };
  workerTargets.set(tree.workers, value);
  return value;
};

/** Where every value is heading on this state: the overlay as asked, each working worker's gauge and spend, and the
 *  streaming reply's length. */
export const targetsOf = (tree: Tree, o: { readonly overlay: boolean; readonly lines: readonly Keyed[]; readonly panel: boolean; readonly tray?: boolean }): Targets => {
  return {
    overlay: o.overlay,
    ...gaugesOf(tree),
    flow: flowTarget(o.lines),
    panel: o.panel,
    tray: o.tray === true,
  };
};

/** Whether the streaming reply has words not yet drawn. */
const flowing = (m: Motion, to: Targets['flow']): boolean => to !== null && (m.flow.key !== to.key || m.flow.shown < to.length);
const chasing = (from: Motion['gauges'], to: Motion['gauges']): boolean =>
  from !== to && Object.entries(to).some(([id, target]) => Math.abs((from[id] ?? target) - target) > SETTLE);

/** Rows the wheel asked for that no frame has moved yet. */
export const wheelOwes = (m: Motion): boolean => Object.values(m.wheel.owed).some((rows) => rows !== 0);

/** Is anything still on its way? The clock runs only while this is true. */
export const inFlight = (m: Motion, targets: Targets): boolean =>
  m.reveal < REVEAL_FRAMES ||
  flowing(m, targets.flow) ||
  Object.values(m.flashes).some((f) => f.left > 0) ||
  m.overlay !== (targets.overlay ? 1 : 0) ||
  glassMoving(m, targets) ||
  chasing(m.gauges, targets.gauges) ||
  chasing(m.spends, targets.spends) ||
  wheelOwes(m);

/** `+`'s panel or the card tray on its way open or shut. */
const glassMoving = (m: Motion, targets: Targets): boolean => m.capsule.open !== targets.panel || m.capsule.grow < 1 || m.tray.open !== targets.tray || m.tray.grow < 1;

const eased = (from: number, to: number): number => (Math.abs(to - from) <= SETTLE ? to : from + (to - from) * EASE);

/** Settled values share their immutable targets, so the clock and keys need not walk them again. */
const easedRecord = (from: Motion['gauges'], to: Motion['gauges']): Motion['gauges'] => {
  if (from === to) return from;
  let settled = true;
  const next: Record<string, number> = {};
  for (const [id, target] of Object.entries(to)) {
    const value = eased(from[id] ?? 0, target);
    next[id] = value;
    if (value !== target) settled = false;
  }
  return settled ? to : next;
};

/** A glass's way, as far along as the clock has gone since it last moved — a frame's worth where no clock is read (a
 *  test's settle) — there once within a hair of it. */
const grown = <W extends Way>(c: W, now: number | undefined, ms: number): W => {
  const at = now ?? c.at + FRAME_MS;
  const grow = c.grow + Math.max(0, at - c.at) / ms;
  return { ...c, grow: grow >= 1 - SETTLE ? 1 : grow, at };
};

/** The tray turned: open, it grows from naught; shut, it shrinks from **as tall as it stood** — a card answered while it
 *  was still growing shrinks from there, never from its whole height. */
const trayTurned = (t: Motion['tray'], to: { readonly open: boolean; readonly now: number; readonly card?: Modal | undefined }): Motion['tray'] => ({ card: to.card, open: to.open, grow: 0, at: to.now, rows: t.rows, ...(to.open ? {} : { part: t.grow }) });

/** `+`'s panel or the tray turned the other way: its way starts from naught, at the key that turned it — not at the
 *  clock's next tick, which on a busy machine is a frame or more later. */
export const turned = (m: Motion, to: Targets, now: number, card?: Modal): Motion => {
  if (m.capsule.open === to.panel && m.tray.open === to.tray) return m;
  return { ...m, capsule: m.capsule.open === to.panel ? m.capsule : { open: to.panel, grow: 0, at: now }, tray: m.tray.open === to.tray ? m.tray : trayTurned(m.tray, { open: to.tray, now, card }) };
};

/** The tray's height as it stands open now (`cockpit-live.ts`): what its glass shrinks from once the card goes. */
export const trayRows = (m: Motion, rows: number): Motion => (!m.tray.open || m.tray.rows === rows ? m : { ...m, tray: { ...m.tray, rows } });

const stepped = (from: number, to: number, frames: number): number => (from < to ? Math.min(to, from + 1 / frames) : Math.max(to, from - 1 / frames));

/** One frame later: every value one step closer to its target; a flash one frame shorter. New targets that
 *  have no drawn value yet start from zero (a gauge fills in; a spend counts up). The wheel's debt is not paid
 *  here — its release moves a pane's `back`, which is the session's to write (`wheel.ts release`). */
/** One frame of the flow (`flowStep`): a new reply starts from none, as its first frame was drawn. */
const flowed = (m: Motion['flow'], to: Targets['flow']): Motion['flow'] => {
  if (to === null) return AT_REST;
  const from = m.key === to.key ? Math.min(m.shown, to.length) : 0;
  return { key: to.key, shown: flowStep(from, to.length) };
};

/** **Nothing moved** (S167): a frame later every value is where it was, and a glass at rest only had its clock read.
 *  The same motion comes back, so a state whose clock alone ticked draws the frame the session already planned. */
const still = (m: Motion, next: Motion): boolean =>
  next.reveal === m.reveal && next.overlay === m.overlay && next.flow.key === m.flow.key && next.flow.shown === m.flow.shown &&
  Object.keys(m.flashes).length === 0 && Object.keys(next.flashes).length === 0 &&
  rested(m.capsule, next.capsule) && rested(m.tray, next.tray) && sameRecord(m.gauges, next.gauges) && sameRecord(m.spends, next.spends);
const rested = <W extends Way>(was: W, next: W): boolean => next.grow === 1 && sameFields({ ...was, at: 0 }, { ...next, at: 0 });
const sameRecord = (was: Readonly<Record<string, number>>, next: Readonly<Record<string, number>>): boolean => {
  if (was === next) return true;
  const keys = Object.keys(next);
  return Object.keys(was).length === keys.length && keys.every((key) => was[key] === next[key]);
};

export const advance = (m: Motion, targets: Targets, now?: number): Motion => {
  const next: Motion = {
    wheel: m.wheel,
    flow: flowed(m.flow, targets.flow),
    reveal: Math.min(REVEAL_FRAMES, m.reveal + 1),
    flashes: Object.fromEntries(Object.entries(m.flashes).filter(([, f]) => f.left > 1).map(([id, f]) => [id, { ...f, left: f.left - 1 }])),
    overlay: stepped(m.overlay, targets.overlay ? 1 : 0, OVERLAY_FRAMES),
    // A turn of the panel the other way starts its way from naught.
    capsule: m.capsule.open === targets.panel ? grown(m.capsule, now, GROW_MS) : { open: targets.panel, grow: 0, at: now ?? m.capsule.at },
    tray: m.tray.open === targets.tray ? grown(m.tray, now, TRAY_MS) : trayTurned(m.tray, { open: targets.tray, now: now ?? m.tray.at }),
    gauges: easedRecord(m.gauges, targets.gauges),
    spends: easedRecord(m.spends, targets.spends),
  };
  return still(m, next) ? m : next;
};

/** Two motions that draw the same frame: what the wheel owes a pane is not on screen until it is paid. */
export const drawsAlike = (a: Motion, b: Motion): boolean => sameFields(a, { ...b, wheel: a.wheel });

/** A delta streamed in: the newest grapheme starts dim. */
export const revealed = (m: Motion): Motion => ({ ...m, reveal: 0 });

/** A row's state changed: its glyph flashes. */
export const flashed = (m: Motion, id: string, ink: Flash['ink'], frames: number = FLASH_FRAMES): Motion => ({ ...m, flashes: { ...m.flashes, [id]: { ink, left: frames } } });

/** A pane's border pulses once (T18 row 5): three frames, the flash ink stepping down to the hairline, when a
 *  card lands on its worker or the worker fails. Keyed `pane:<task>` in the same map, beside the row's own. */
export const PULSE_FRAMES = 3;
export const paneKey = (taskId: string): string => `pane:${taskId}`;
const pulsed = (m: Motion, taskId: string, ink: Flash['ink']): Motion => flashed(m, paneKey(taskId), ink, PULSE_FRAMES);

/** What an event sets in motion (C1, C3): a streamed grapheme reveals; a state change flashes its row — the
 *  accent when work is ready to take, red when a gate refused it, green when it merged; a card or a failure
 *  pulses the worker's pane (T18 row 5). `folder`: the repo this window is on, whose rows alone may move: another's #3
 *  is not this one's. */
export const moved = (m: Motion, e: Stamped, folder?: string): Motion => (isHere(folder, e.repo) ? movedBy(m, e) : m);
/** A failure, never a stop (`words.ts stoppedBy`): only a failure pulses red. */
const failedOf = (e: Stamped): e is Extract<Stamped, { type: 'task.failed' }> => e.type === 'task.failed' && stoppedBy(e.message) === null;
const movedBy = (m: Motion, e: Stamped): Motion => {
  if (e.type === 'turn.delta') return revealed(m);
  if (e.type === 'task.done') return flashed(m, e.taskId, 'accent');
  if (e.type === 'task.verified' && !e.passed) return flashed(m, e.taskId, 'fail');
  if (e.type === 'question.asked' && e.taskId !== undefined) return pulsed(m, e.taskId, 'accent');
  if (e.type === 'permission.request') return pulsed(m, e.taskId, 'accent');
  if (failedOf(e)) return pulsed(m, e.taskId, 'fail');
  return e.type === 'task.merged' ? flashed(m, e.taskId, 'ok') : m;
};

/** A card stands in the card tray (`modal-stack.ts`): where the tray's glass is heading, beside `+`'s panel below. */
export { trayUp } from '../ui/modal-stack.js';

/** `+`'s worker panel is open (`capsule.ts`): where the glass is heading. */
export const panelOf = (ui: { readonly newTask: string | null; readonly newPick?: { readonly panel?: unknown } | undefined }): boolean => ui.newTask !== null && ui.newPick?.panel !== undefined;

/** The motion a frame is drawn at: a turn of `+`'s panel or the tray the clock has not run yet starts its way from naught;
 *  with motion off each is where the state put it. */
export const drawnMotion = (m: Motion, o: { readonly alive: boolean; readonly panel: boolean; readonly tray?: boolean }): Motion => {
  const tray = o.tray === true;
  if (!o.alive) return { ...m, capsule: { ...m.capsule, open: o.panel, grow: 1 }, tray: { ...m.tray, open: tray, grow: 1 } };
  if (m.capsule.open === o.panel && m.tray.open === tray) return m;
  return { ...m, capsule: m.capsule.open === o.panel ? m.capsule : { ...m.capsule, open: o.panel, grow: 0 }, tray: m.tray.open === tray ? m.tray : trayTurned(m.tray, { open: tray, now: m.tray.at }) };
};

/** The overlay closed at once (Esc reverses the rise): the next rise starts from closed. */
export const closed = (m: Motion): Motion => ({ ...m, overlay: 0 });
