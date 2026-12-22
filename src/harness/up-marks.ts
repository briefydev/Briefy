// **When the daemon was up** (front-door E6, docs/research/front-door-2026-10-27.md, C6: "a heartbeat/boot identity to
// delimit unknown downtime"). The daemon says `daemon.up` as it boots and again every `UP.beatMs`, each naming the moment
// its process started (`since`), and the store keeps them. Read back, a life holds from its start to its first mark, and
// two marks of one life no more than `UP.gapMs` apart hold the daemon up between them. Everything else is time the
// daemon was not known up: between a life's last mark and the next life's start (down — a stop is not marked, so it is
// read at the last beat, at most one beat early), a life whose beat went quiet (the machine asleep, the loop stalled),
// and before the first mark. A reader says that time as unavailable, never as idle or busy (`slot-idle.ts`).
import type { EventBus, Stamped } from '../core/events.js';
import { placesNow, type Semaphore } from '../core/semaphore.js';

/** When this process started: what `status.bootAt` and the settings' about say, and each mark's `since`. */
export const BOOT_AT = Math.round(performance.timeOrigin);

const MINUTE_MS = 60_000;
const BEAT_MIN = 10;
const BEATS_MISSED = 2;
/** A beat every ten minutes, about a thousand rows a week; two missed is the daemon not up. */
export const UP: { readonly beatMs: number; readonly gapMs: number } = { beatMs: BEAT_MIN * MINUTE_MS, gapMs: BEATS_MISSED * BEAT_MIN * MINUTE_MS };

/** The boot's mark and the slots this life starts with — a new semaphore, so the last life's record does not hold
 *  over it — then a mark every `everyMs`. The answer stops the beat. */
export const keepUpMarks = (o: { readonly bus: Pick<EventBus, 'emit'>; readonly slots: Pick<Semaphore, 'state' | 'reviews'>; readonly everyMs?: number }): (() => void) => {
  const mark = (): void => {
    o.bus.emit({ type: 'daemon.up', since: BOOT_AT });
  };
  mark();
  o.bus.emit({ type: 'wip.changed', ...placesNow(o.slots) });
  const beat = setInterval(mark, o.everyMs ?? UP.beatMs);
  beat.unref();
  return () => {
    clearInterval(beat);
  };
};

/** A stretch of time, `[from, to)`. */
export type Span = { readonly from: number; readonly to: number };

type Mark = Extract<Stamped, { type: 'daemon.up' }>;
const isMark = (e: Stamped): e is Mark => e.type === 'daemon.up';

/** What one mark holds up, back to the mark before it in its life, or to its life's start when it is that life's
 *  first: nothing where that is more than a gap back. */
const heldBack = (m: Mark, prev: Mark | undefined): readonly Span[] => {
  const back = prev?.since === m.since ? prev.at : m.since;
  return m.at - back <= UP.gapMs ? [{ from: back, to: m.at }] : [];
};

/** The stretches of `window` the daemon is known up in, off `events` in the order written — the newest mark before the
 *  window first, where the store has one. The window's end holds the last mark's life up when it is within a gap. */
export const upSpans = (events: readonly Stamped[], window: Span): readonly Span[] => {
  const marks = events.filter(isMark);
  const last = marks.at(-1);
  const tail = last !== undefined && window.to - last.at <= UP.gapMs ? [{ from: last.at, to: window.to }] : [];
  return [...marks.flatMap((m, i) => heldBack(m, marks[i - 1])), ...tail]
    .map((s) => ({ from: Math.max(s.from, window.from), to: Math.min(s.to, window.to) }))
    .filter((s) => s.to > s.from);
};
