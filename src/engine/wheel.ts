// The wheel's rows, owed and paid (T21 step 3, 2026-09-17). The owner's own trace named the cause: a trackpad
// in Terminal.app lands its reports in chunks of one and then eight, ten to fifty milliseconds apart, and the
// client painted every chunk the moment it came — so the pane moved one row, then eight, then eleven, then two,
// at gaps of five to sixty milliseconds. Right arithmetic, wrong feel: the eye reads it as fluctuation.
//
// So a report no longer moves the pane; it **owes** it rows, and the rows are paid a frame at a time on the
// motion clock (`loop.ts tick`, `motion.ts`): a notch or less whole, more by halves and never under a notch.
// A lone notch of a mouse is paid the instant it arrives, as before; a burst pays out evenly over the frames it
// takes, with a tail that eases to a stop instead of a leap. Nothing is dropped: what was owed is paid, unless
// the pane reached its end, where the rest is forgiven so the clock can stop. Reduced motion pays everything
// at once — the frame is the settled frame there, as with every other motion.
import { UI } from '../core/budgets.js';
import { FRAME_MS } from '../ui/coalesce.js';
import { panePlace, scrolledIn, type Cockpit } from '../ui/cockpit-tree.js';
import type { Room } from '../ui/screens/scroll.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { halfMaxes } from '../ui/screens/cockpit-sidebar.js';
import type { Session } from './session.js';
import type { Wheel } from './motion.js';

/** Reports that came faster than frames are one stream, and a stream survives a gap this long: the owner's
 *  trackpad lands a chunk every sixteen to sixty milliseconds through one movement of the finger, and reading
 *  the chunk after a fifty-millisecond gap as a fresh notch put two rows more into that frame than the ones
 *  around it. A mouse's notches come one at a time and never inside a frame, so they never start a stream. */
export const STREAM_MS = 100;
const HALF = 2;
/** How often a debt is paid: the frame of a 120 Hz display, and half the frame of a 60 Hz one. Paying a debt by halves
 *  always leaves some owed, and a pane still moving after the hand stopped reads as lag: at this pace what is left is
 *  gone within two frames of a 60 Hz display, and each step stays as small as it was. */
export const WHEEL_MS = 8;

/** What the wheel is set to in this window (`settings-look.ts`; the owner, 2026-11-11): the rows a notch moves,
 *  and whether a long spin gathers pace. Absent, the desktop's own step, and it does. */
export type Pace = { readonly rows: number; readonly boost: boolean };
const PACE: Pace = { rows: UI.wheelLines, boost: true };
export const paceOf = (ui: { readonly wheelRows?: number | undefined; readonly wheelBoost?: boolean | undefined }): Pace => ({ rows: Math.max(1, ui.wheelRows ?? UI.wheelLines), boost: ui.wheelBoost !== false });

/** **A long spin gathers pace.** Notches of a mouse that keep coming, each within `gap` milliseconds of the last,
 *  are one run: from its eighth notch each moves twice as far, from its sixteenth three times. A few notches are
 *  never boosted — a notch is a notch — and a stream (a trackpad) never is: its own pace is the finger's. */
export const BOOST = { gap: 150, twice: 8, thrice: 16 } as const;
const boostOf = (run: number): number => (run >= BOOST.thrice ? HALF + 1 : run >= BOOST.twice ? HALF : 1);

/** The last report as the rule remembers it: which region and way, when, and whether reports were coming
 *  faster than frames — a stream, which is a trackpad or a free-spinning wheel and never a notch. */
export type Gesture = { readonly key: string; readonly at: number; readonly streaming: boolean; /** Notches in a row on this region and way, each within `BOOST.gap` of the last. Absent is one. */ readonly run?: number };
export const NO_GESTURE: Gesture = { key: '', at: -Infinity, streaming: false };
/** The gesture's key: one region, one way. Exported so the replay's mirror keys the rule the same way (R7). */
export const keyOf = (id: string, spin: { readonly up: boolean }): string => `${id}:${String(spin.up)}`;

/** How many rows one report owes. A report inside a frame of the last on the same region and way is a stream
 *  and owes one row; a stream goes on, one row a report, across gaps up to `STREAM_MS`; anything else is a
 *  notch and owes the desktop's own step. A reversal is a new gesture, never a continuation. */
export const rowsOwed = (g: Gesture, key: string, now: number, pace: Pace = PACE): { readonly rows: number; readonly gesture: Gesture } => {
  const gap = now - g.at;
  const streaming = g.key === key && (gap < FRAME_MS || (g.streaming && gap < STREAM_MS));
  const run = runOf(g, key, { gap, streaming });
  return { rows: streaming ? 1 : notchOf(pace, run), gesture: { key, at: now, streaming, ...(run === 1 ? {} : { run }) } };
};
/** How many notches in a row this one makes: one more than the last, where it followed it closely on the same
 *  region and way and neither is a stream; else the first of a new run. */
const runOf = (g: Gesture, key: string, o: { readonly gap: number; readonly streaming: boolean }): number => (!o.streaming && g.key === key && o.gap < BOOST.gap ? (g.run ?? 1) + 1 : 1);
const notchOf = (pace: Pace, run: number): number => pace.rows * (pace.boost ? boostOf(run) : 1);

/** What one frame pays of a debt: a notch or less whole; more by halves, and never less than a notch. Halves
 *  are what keep the lag bounded — a steady stream is paid at the rate it comes, one frame behind — and the
 *  floor is what keeps a tail from dragging: nine owed pays five, three, one, and stops. `notch` is what this
 *  window is set to (`paceOf`). */
export const stepAt = (owed: number, notch: number): number => {
  const n = Math.abs(owed);
  return Math.sign(owed) * (n <= notch ? n : Math.max(notch, Math.ceil(n / HALF)));
};

/** A region owed `rows` more, signed up. A reversal — the last report on this region went the other way, or
 *  the debt does — forgives what was owed: the finger turned, and a tail still paying out the old way would
 *  move the pane against it. `now` says whether the report is paid at once — the way changed, or nothing was
 *  owed and a frame has passed since the last payment — or waits for the clock. The frame is what makes a
 *  chunk one payment: its reports come inside a millisecond of each other, and paying each as it came would
 *  move the pane by the chunk, which is where this started. */
export const owing = (w: Wheel, debt: { readonly id: string; readonly rows: number; readonly turned: boolean }, now: number): { readonly wheel: Wheel; readonly now: boolean } => {
  const before = w.owed[debt.id] ?? 0;
  const reversed = debt.turned || (before !== 0 && Math.sign(before) !== Math.sign(debt.rows));
  return { wheel: { ...w, owed: { ...w.owed, [debt.id]: reversed ? debt.rows : before + debt.rows } }, now: reversed || (before === 0 && now - w.at >= WHEEL_MS) };
};

/** Rows a report owes a region — a pane and a sidebar half alike, by the gesture rule (a half scrolled by whole
 *  entries jumped three rows a report; the owner, 2026-09-23) — and whether it turned the wheel around on the
 *  region the last report was over. */
export const owedBy = (g: Gesture, region: { readonly id: string; readonly room: unknown }, spin: { readonly up: boolean; /** The wheel as this window is set; absent, `PACE`. */ readonly pace?: Pace }, now: number): { readonly id: string; readonly rows: number; readonly turned: boolean; readonly gesture: Gesture } => {
  const { up } = spin;
  const turned = g.key === keyOf(region.id, { up: !up });
  const { rows, gesture } = rowsOwed(g, keyOf(region.id, spin), now, spin.pace);
  return { id: region.id, rows: up ? rows : -rows, turned, gesture };
};

/** A sidebar half — `repos` or `workers`, counting down from its top, so up is fewer — paid its step in rows:
 *  the offset it moves to, held between its top and `max`, and what is left owed (nothing, once it reached an
 *  end — an offset past the end was owed back before the list moved again). */
const halfPaid = (at: number, debt: { readonly rows: number; readonly step: number; readonly max: number }): { readonly to: number; readonly left: number } => {
  const want = Math.min(at, debt.max) - debt.step;
  const to = Math.max(0, Math.min(debt.max, want));
  return { to, left: to === want ? debt.rows - debt.step : 0 };
};

/** A pane paid its step in rows, through the same clamp every writer uses: the cockpit after, and what is
 *  left owed — nothing, where the pane took less than the step because it reached its end. */
const panePaid = (cockpit: Cockpit, debt: { readonly id: string; readonly rows: number; readonly step: number }, room: Room): { readonly cockpit: Cockpit; readonly left: number } => {
  const before = panePlace(cockpit, debt.id, room);
  const after = scrolledIn(cockpit, debt.id, debt.step, room);
  const moved = panePlace(after, debt.id, room) - before;
  return { cockpit: after, left: Math.abs(moved) < Math.abs(debt.step) ? 0 : debt.rows - debt.step };
};

/** One frame's payment on every region owed — the whole debt when `whole` (reduced motion, a test's flush).
 *  A region that took less than its step reached its end and is forgiven the rest, so the clock can stop. */
export const release = (s: Session, now: number, o: { readonly whole?: boolean } = {}): void => {
  const st = s.state();
  const debts = Object.entries(st.motion.wheel.owed).filter(([, rows]) => rows !== 0);
  if (debts.length === 0) return;
  let cockpit = st.ui.cockpit;
  let at = st.ui.cockpitAt;
  const left: Record<string, number> = {};
  const max = halfMaxes(cockpitFrom(s.frame()).sidebar, st.size.rows);
  const notch = paceOf(st.ui).rows;
  for (const [id, rows] of debts) {
    const step = o.whole === true ? rows : stepAt(rows, notch);
    const room = s.rooms()[id];
    if (room !== undefined) {
      const paid = panePaid(cockpit, { id, rows, step }, room);
      cockpit = paid.cockpit;
      left[id] = paid.left;
    } else if (id === 'repos' || id === 'workers') {
      const paid = halfPaid(at[id], { rows, step, max: max[id] });
      at = { ...at, [id]: paid.to };
      left[id] = paid.left;
    } else left[id] = 0; // A pane with no room, or none any more (its tab closed): nothing to pay, nothing kept.
  }
  s.patch({ cockpit, cockpitAt: at });
  s.set({ motion: { ...s.state().motion, wheel: { owed: { ...st.motion.wheel.owed, ...left }, at: now } } });
};
