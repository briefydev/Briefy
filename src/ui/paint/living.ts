// Living glyphs (UITodo WP-C5): the marks that move by themselves while something is happening — the working
// star breathing and a queued row breathing between the two quiet inks. Driven by the clock, not by a tween:
// which frame is showing is a function of the time, so two rows never disagree about it, and a screen reader or
// an ASCII locale — where nothing may move — gets the one still glyph the page draws.
//
// The worker's turning `◐` is gone with 31.3: it was a spinner that never spun, and the four half-circles were
// four of the eleven marks that reduction removed. A working row is the solid `●`, still.
import type { Ink } from './model.js';
import { sameData } from '../../core/json.js';

/** **The working star** (task row 98; the braille orbit before it was any CLI's loading spinner): a dot that opens
 *  through the turn's own `✳` to its fullest and closes again, one breath every two seconds, eased so it rests at
 *  each end — the other CLI's star, read in its 2.1.294 build and again in 2.1.309 (its working spinner's frame is
 *  `round((1-cos(2πt/2000))/2 · (frames-1))`; the even 120 ms step there is only its small "Launching" spinner, which a
 *  change copied here and was reverted, 2026-10-23), without the `✽` that Ghostty draws badly. Still, it
 *  is the `✳` the finished turn's line wears (`conversation.ts` endedRow): the row that breathed settles into it. */
const STAR = ['·', '✢', '✳', '✶', '✻'];
const STILL = '✳';
const STAR_BREATH_MS = 2000;
const TWO = 2;
/** The queued mark breathing between the two quiet inks, once a second. */
const BREATH_MS = 500;
const BREATH = ['t4', 't3'] as const;

/** The living clock's step: one tick every 100 ms (`engine/loop.ts`), and the shimmer moves a column a step — the
 *  reference CLI's spinner row changes every 110 ms (p50, measured on a real terminal, 2026-10-23). */
export const STEP_MS = 100;

/** **When the drawn picture next changes by the clock alone** (S167). A glyph drawn in a frame says when its next
 *  frame is due, a toast when it goes, a running clock when the words it reads next change; the session keeps the
 *  frame it planned until the first of them. Every tick rebuilt the whole frame eight times a second for a picture
 *  that moved once, and the garbage it left held an idle client for 100–600 ms in a major collection about once a
 *  minute. */
let due = Infinity;
export const clockDue = (at: number): void => {
  if (at < due) due = at;
};
/** What was asked since the last reading, and forgotten. */
const takeDue = (): number => {
  const at = due;
  due = Infinity;
  return at;
};
const SECOND_MS = 1000;
/** **When a reading of the wall clock next reads otherwise** (task 496): `at`, on the frame's clock. A still frame reads
 *  the clock to its wall second (`session.ts frameOf`), so what changes after `at` is drawn from the second after. */
export const ageDue = (at: number): void => {
  clockDue(Math.ceil(at / SECOND_MS) * SECOND_MS);
};

/** **A part built with the time it asked for, held back** (task 496): only the one who draws it asks it (`asked`). A
 *  board builds every row's detail head and draws the lit one's; a running span in a head never drawn asked for a
 *  plan every wall second. */
export const heldDue = <T>(build: () => T): { readonly value: T; readonly asked: number } => {
  const outer = takeDue();
  const value = build();
  const asked = takeDue();
  clockDue(outer);
  return { value, asked };
};

/** **A part built once and handed back across frames, with the time it asked for** (task 496). Kept, it asks nothing
 *  of its own while it is handed back, so the frame that reuses it asks the kept due again (`asked`) — or a clock
 *  in it would stop at the reading it was built on. */
export const withDue = <T>(build: () => T): { readonly value: T; readonly asked: number } => {
  const part = heldDue(build);
  clockDue(part.asked);
  return part;
};

/** **The state a client's memos are keyed on**: the current one, except that one whose clock alone moved — every
 *  other field the same — keeps the last one until the next due time anything drawn asked for. The living clock
 *  ticks eight times a second and each tick is a new state, so keying on the state itself rebuilt every reading
 *  eight times a second while an idle screen moved once; and a wall second that changed no word drawn rebuilt and
 *  walked the whole plan to hand back the one already painted (task 496). A due already past when it is read is the
 *  next wall second, so a reading that asks for the past rebuilds once a second, never on every tick. A field that
 *  changed only in what is never drawn (`drawsSame`) counts as the same: it is no new picture either. */
export type Keyed<S> = (() => S) & {
  /** **When the kept picture next changes by the clock alone**: the first time after the kept state's clock that
   *  anything drawn for it asked for, or Infinity. A client whose clock has stopped wakes for it (`engine/clock-pace.ts`). */
  readonly next: () => number;
};
export const clockKeyed = <S extends { readonly now: number }>(current: () => S, drawsSame: (was: S, now: S, field: string) => boolean = () => false): Keyed<S> => {
  let kept: S | null = null;
  let until = Infinity;
  // Only what was asked ahead of the kept clock: a due already past is no reason to wake, or a stale one would wake an
  // idle client every wall second for nothing.
  let ahead = Infinity;
  const next = (): number => (kept === null ? Infinity : Math.min(ahead, due > kept.now ? due : Infinity));
  const read = (): S => {
    const st = current();
    if (kept === st) return kept;
    const asked = takeDue();
    if (kept !== null) until = Math.min(until, asked > kept.now ? asked : (Math.floor(kept.now / SECOND_MS) + 1) * SECOND_MS);
    if (kept !== null && asked > kept.now) ahead = Math.min(ahead, asked);
    if (kept !== null && st.now >= kept.now && st.now < until && clockOnly(kept, st, drawsSame)) return kept;
    kept = st;
    until = Infinity;
    ahead = Infinity;
    return kept;
  };
  return Object.assign(read, { next });
};
/** Every field but the clock the same, read in place: asked on every tick, so it copies nothing. */
const clockOnly = <S extends object>(was: S, now: S, drawsSame: (was: S, now: S, field: string) => boolean): boolean => {
  const keys = Object.keys(now);
  return keys.length === Object.keys(was).length && keys.every((k) => k === 'now' || Reflect.get(was, k) === Reflect.get(now, k) || drawsSame(was, now, k));
};

/** **A reading handed back while it reads the same** (S167): a plan rebuilt for a due that changed nothing drawn —
 *  a glyph's step under a cover, a clock off the screen — comes out as it was, and the one already painted is what
 *  the painter knows to skip: nothing composed, diffed or written for it. */
export const steady = <T>(build: () => T): (() => T) => {
  let last: { readonly value: T } | null = null;
  return () => {
    const value = build();
    if (last !== null && sameData(last.value, value)) return last.value;
    last = { value };
    return value;
  };
};

const stepAfter = (now: number, ms: number): number => (Math.floor(now / ms) + 1) * ms;

const at = <T>(frames: readonly T[], now: number, ms: number, still: T): T => {
  if (now < 0) return still;
  clockDue(stepAfter(now, ms));
  return frames[Math.floor(now / ms) % frames.length] ?? still;
};

/** The star at `now`, asking nothing: what a moving cell draws at every tick (`moving.ts`). How open it is follows a
 *  cosine of the clock, so it lingers small and full and passes quickly between. */
export const starAt = (now: number): string => {
  const open = (1 - Math.cos((TWO * Math.PI * (now % STAR_BREATH_MS)) / STAR_BREATH_MS)) / TWO;
  return STAR[Math.round(open * (STAR.length - 1))] ?? STILL;
};

/** `now` in milliseconds; a negative `now` means motion is off and the still glyph is drawn. */
export const star = (now: number): string => {
  if (now < 0) return STILL;
  clockDue(stepAfter(now, STEP_MS));
  return starAt(now);
};
export const breathing = (now: number): Ink => at(BREATH, now, BREATH_MS, 't4');

/** A running call's dot: shown and gone in turn, 600 ms each (the reference CLI's `hP=600`), so a pane says which calls
 *  are still out at a glance — read at every tick by the moving cell that draws it (`moving.ts movingBlink`), asking
 *  nothing; shown, still, where motion is off. */
const BLINK_MS = 600;
export const blinkAt = (now: number): boolean => Math.floor(now / BLINK_MS) % TWO === 0;

/** The band: the one bright column, with a half-step each side. */
const BAND = ['half', 'lit', 'half'] as const;
const HALF_BAND = 1;


/** **A word with a light sweeping along it** (T18 row 1, the other CLI's `shimmer.rs`): a three-column band a step brighter
 *  moving one column a living step from the left edge to the right, and round again at once — it walked two steps past
 *  the last letter first, which with the star at rest left the worker's row still for 200 ms (measured 2026-10-23). Which
 *  of the band's steps lights letter `i` of `of` at `now` — 0 and 2 its half steps, 1 its bright column — or -1 where the
 *  band is not, asking nothing: what a swept cell reads at every tick (`moving.ts sweptCells`). A function of the clock
 *  like the star, so a row's glyph and its words never move out of step. */
export const bandAt = (i: number, of: number, now: number): number => {
  const step = i - (Math.floor(now / STEP_MS) % (of + 1)) + HALF_BAND;
  return step >= 0 && step < BAND.length ? step : -1;
};
