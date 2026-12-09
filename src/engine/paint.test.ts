// UITodo WP-B5/B6 (R20 review): the painter's own promises — a terminal that answers the sync query gets
// bracketed frames, a resize or a hand-over repaints from nothing, and the reader path only ever appends.
import { describe, expect, it, vi } from 'vitest';
import { SYNC_OFF, SYNC_ON } from './emit.js';
import { stand } from './loop-fixture.js';
import { createPainter } from './paint.js';
import { createStallWatch } from './stalls.js';
import { UI } from '../core/budgets.js';
import type { Stall } from '../core/stalls.js';
import { TEST_CAPS } from '../evals/frame-fixture.js';
import type { Caps } from '../ui/caps.js';
import { notify } from '../ui/notify.js';

const CAPS: Caps = TEST_CAPS;
/** How often the painter sends the daemon the frame for the next start (`paint.ts KEEP_FRAME_MS`). */
const KEPT_MS = 5000;

/** Tall enough for the dock to hold a line of conversation as well as the composer (P6): the stand's own twelve
 *  rows leave the dock its composer and nothing above it, which is a true frame and a poor test of a differ. */
const SIZE = { cols: 60, rows: 24 };

const setup = (caps: Caps = CAPS): ReturnType<typeof stand> => stand({ caps, size: SIZE });

describe('the painter', () => {
  it('waits for measured cells before sixel in either reply order, and keeps kitty after a later DA1', () => {
    for (const replies of [
      ['\u001b[?62;4c', '\u001b[6;16;8t'],
      ['\u001b[6;16;8t', '\u001b[?62;4c'],
    ]) {
      const { s, painter } = setup({ ...CAPS, images: 'none' });
      const protocols = [...replies, '\u001b_Gi=31;OK\u001b\\', '\u001b[?62;4c'].map((reply) => {
        painter.reply(reply);
        return s.state().images;
      });
      expect(protocols).toEqual(['none', 'sixel', 'kitty', 'kitty']);
      painter.stop();
    }
  });

  // tmux built with sixel answers DA1 with the sixel attribute for itself. Behind it the owner's terminal drew none,
  // and tmux printed `SIXEL IMAGE (2x1)` over the screen for every icon, where it stayed (2026-11-28).
  it('does not believe a sixel answer inside a multiplexer, and still draws sixel where the environment asked for it', () => {
    const answered = (caps: Caps): string => {
      const { s, painter } = setup(caps);
      for (const reply of ['\u001b[?62;4c', '\u001b[6;16;8t']) painter.reply(reply);
      painter.stop();
      return s.state().images;
    };
    expect(answered({ ...CAPS, images: 'none', multiplexed: true })).toBe('none');
    expect(answered({ ...CAPS, images: 'sixel', multiplexed: true })).toBe('sixel');
    expect(answered({ ...CAPS, images: 'none' })).toBe('sixel');
  });

  it('a theme.changed event repaints the room in the other palette and tells the terminal its new ground (R29, M17 17.0)', () => {
    const { s, term, painter } = setup({ ...CAPS, depth: 'truecolor' });
    painter.paintNow();
    // The terminal was told the ground when it opened; the first frame does not say it twice.
    expect(term.written.join('')).not.toContain(']11;');
    expect(s.frame().look.theme).toBe('clay');
    term.written.length = 0;
    s.event({ type: 'theme.changed', theme: 'paper', seq: 1, at: 1 });
    painter.paintNow();
    const bytes = term.written.join('');
    expect(s.frame().look.theme).toBe('paper');
    // The new ground reaches the terminal (OSC 11) and the whole frame is written again in Paper's inks. The
    // cells themselves carry **no** background: the cockpit's own rows are the terminal's default (§0), which is
    // what the OSC 11 just set — a frame that also wrote that hex into every cell was saying it twice.
    expect(bytes).toContain('\u001b]11;#f4efe6\u0007');
    expect(bytes).toContain('38;2;30;27;24');
    expect(bytes).not.toContain('48;2;244;239;230');
  });

  it('says the pointer’s shape (OSC 22) over a handle only where the terminal takes it, in its own dialect, once per change (T20)', () => {
    const over = { grip: { kind: 'rail' } as const };
    const bytes = (t: ReturnType<typeof setup>): string => t.term.written.join('');
    // Neither seeded nor answering: not a byte, through hover and back.
    const quiet = setup({ ...CAPS, pointer: false });
    quiet.painter.paintNow();
    quiet.s.patch(over);
    quiet.painter.paintNow();
    quiet.s.patch({ grip: null });
    quiet.painter.paintNow();
    expect(bytes(quiet)).not.toContain('\u001b]22;');
    // Seeded (Ghostty): one CSS name at a time — the spec's own `col-resize` — and nothing until a grip is reached.
    const seeded = setup({ ...CAPS, pointer: true });
    seeded.painter.paintNow();
    expect(bytes(seeded)).not.toContain('\u001b]22;');
    seeded.s.patch(over);
    seeded.painter.paintNow();
    expect(bytes(seeded)).toContain('\u001b]22;col-resize\u0007');
    const said = (): number => bytes(seeded).split('\u001b]22;').length - 1;
    const once = said();
    seeded.painter.paintNow();
    expect(said()).toBe(once);
    seeded.s.patch({ grip: { kind: 'dock' } });
    seeded.painter.paintNow();
    expect(bytes(seeded)).toContain('\u001b]22;row-resize\u0007');
    const before = seeded.term.written.length;
    seeded.s.patch({ grip: null });
    seeded.painter.paintNow();
    expect(seeded.term.written.slice(before).join('')).toContain('\u001b]22;default\u0007');
    // Answering the probe (kitty, foot): the shapes are earned without a seed, and said as kitty's fallback list.
    const asked = setup({ ...CAPS, pointer: false });
    asked.painter.paintNow();
    asked.s.patch(over);
    asked.painter.paintNow();
    expect(bytes(asked)).not.toContain('\u001b]22;');
    asked.painter.reply('\u001b]22;default\u001b\\');
    expect(bytes(asked)).toContain('\u001b]22;col-resize,ew-resize\u0007');
    asked.s.patch({ grip: { kind: 'dock' } });
    asked.painter.paintNow();
    expect(bytes(asked)).toContain('\u001b]22;row-resize,ns-resize\u0007');
  });

  it('still says the pointer’s shape when a grip leaves the plan it already painted (T20, S167)', () => {
    const { s, term, painter } = setup({ ...CAPS, pointer: true });
    painter.paintNow();
    const painted = s.plan();
    const before = term.written.length;
    s.patch({ grip: { kind: 'rail' } });
    // The session hands back the plan already painted (`living.ts steady`): no cell moved for the grip.
    expect(s.plan()).toBe(painted);
    painter.paintNow();
    expect(term.written.slice(before)).toEqual(['\u001b]22;col-resize\u0007']);
  });

  it('keeps no frame for the next start when a paint wrote nothing (S167)', () => {
    vi.useFakeTimers();
    try {
      const { s, term, fake } = stand({ size: SIZE, props: { rememberFrame: true } });
      // A plan rebuilt that draws the same — the idle client's wall second — is a new list of the same rows.
      const rebuilt = createPainter({ ...s, plan: () => [...s.plan()] }, term, notify(term.write));
      const kept = (): number => fake.calls.filter((m) => m === 'client.frame').length;
      rebuilt.paintNow();
      expect(kept()).toBe(1);
      vi.advanceTimersByTime(KEPT_MS);
      const before = term.written.length;
      rebuilt.paintNow();
      vi.advanceTimersByTime(KEPT_MS);
      expect(term.written.slice(before).join('')).toBe('');
      expect(kept()).toBe(1);
      s.dispatch({ type: 'local.note', text: 'one line' });
      rebuilt.paintNow();
      expect(kept()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('paints the whole frame first, then only the difference', () => {
    const { s, term, painter } = setup();
    painter.paintNow();
    const first = term.written.join('').length;
    expect(painter.frame()).toHaveLength(SIZE.rows);
    term.written.length = 0;
    s.dispatch({ type: 'local.note', text: 'one line' });
    painter.paintNow();
    const second = term.written.join('');
    // The differ writes only the cells that changed, so the bytes carry the words and skip the blank between.
    expect(painter.frame().join('\n')).toContain('one line');
    expect(second).toContain('line');
    // The welcome moved and a line came in: a handful of rows, never the whole screen again.
    expect(second.length).toBeLessThan(first);
    expect(second).not.toContain('[2J');
  });

  it('brackets frames in synchronized output only once the terminal has said it knows the mode', () => {
    const { term, painter } = setup();
    // A full paint after each reply, so the bytes are the same frame each time; only the bracket may differ.
    const painted = (reply: string): string => {
      painter.reply(reply);
      term.written.length = 0;
      painter.resized();
      painter.paintNow();
      return term.written.join('');
    };
    expect(painted('').includes(SYNC_ON)).toBe(false);
    expect(painted('[?2026;0$y').includes(SYNC_ON)).toBe(false);
    const synced = painted('[?2026;2$y');
    expect([synced.slice(0, SYNC_ON.length), synced.slice(-SYNC_OFF.length)]).toEqual([SYNC_ON, SYNC_OFF]);
  });

  it('repaints from nothing after a resize and after a hand-over, and passes the hand-over\'s result through', () => {
    const { s, term, painter } = setup();
    painter.paintNow();
    painter.paintNow();
    const settled = term.written.join('').length;
    s.set({ size: { cols: 40, rows: 8 } });
    painter.resized();
    painter.paintNow();
    expect(painter.frame()).toHaveLength(8);
    expect(term.written.join('').length).toBeGreaterThan(settled);
    term.written.length = 0;
    expect(painter.repaint({ ok: true, value: 0 })).toEqual({ ok: true, value: 0 });
    painter.paintNow();
    expect(term.written.join('')).toContain('[2J');
    expect(term.written.join('')).not.toContain(']133;');
  });

  it('in screen-reader mode appends the new lines and never redraws the old ones', () => {
    const { s, term, painter } = setup({ ...CAPS, reader: true });
    painter.paintNow();
    const first = term.written.join('');
    expect(first).toContain('screen reader mode');
    expect(first).not.toContain('[');
    term.written.length = 0;
    painter.paintNow();
    expect(term.written).toEqual([]);
    s.dispatch({ type: 'local.note', text: 'a new line' });
    painter.paintNow();
    const next = term.written.join('');
    expect(next).toContain('a new line');
    expect(next).not.toContain('screen reader mode');
    expect(painter.frame().some((l) => l.includes('a new line'))).toBe(true);
    term.written.length = 0;
    painter.repaint({ ok: true, value: 0 });
    expect(term.written.filter((bytes) => bytes.includes(']133;'))).toEqual(['\u001b]133;A\u0007']);
  });

  it('schedules at most one paint per tick and none after stop', async () => {
    const { term, painter } = setup();
    painter.paintNow();
    term.written.length = 0;
    painter.schedule();
    painter.schedule();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(term.written).toEqual([]);
    painter.stop();
    painter.schedule();
    painter.paintNow();
    expect(term.written).toEqual([]);
  });
});

// Task row 62, 2026-10-04: the owner's client.log held 6,960 `stall input→paint` lines, 6,564 of them after a
// mouse report, p50 125 ms — with the frame itself 3 ms plan and 2 ms paint. A mouse move that changes nothing
// paints nothing, and the watch kept that input open until the next unrelated frame: the living tick, 125 ms on.
describe('the stall watch hears every paint, including one with nothing to write (task row 62)', () => {
  /** The client's own wiring (`loop.ts`): the painter tells the watch, on a clock the test turns. */
  const watched = (): { readonly said: Stall[]; readonly frames: number[]; readonly at: (ms: number) => void; readonly watch: ReturnType<typeof createStallWatch> } & ReturnType<typeof stand> => {
    const said: Stall[] = [];
    const frames: number[] = [];
    let clock = 0;
    const watch = createStallWatch({ say: (x) => said.push(x), now: () => clock });
    const stood = stand({ size: SIZE, painter: { painted: (f) => { watch.painted(f); frames.push(clock); }, answered: watch.answered } });
    return { said, frames, at: (ms) => { clock = ms; }, watch, ...stood };
  };
  /** The living tick the next unrelated frame came on (`loop.ts LIVING_MS`). */
  const LIVING = 125;

  it('answers an input whose paint found nothing to change at that paint, not at the next frame', () => {
    const { said, frames, at, watch, s, painter } = watched();
    painter.paintNow();
    watch.input('mouse');
    at(3);
    painter.paintNow();
    at(LIVING);
    s.dispatch({ type: 'local.note', text: 'a tick later' });
    painter.paintNow();
    expect(said).toEqual([]);
    // …and no frame was made up for it: the trace's `f` lines stay frames that went out (E77, E91).
    expect(frames).toEqual([0, LIVING]);
  });

  it('still says an input the loop held past the budget, even when its paint had nothing to write', () => {
    const { said, at, watch, painter } = watched();
    painter.paintNow();
    watch.input('key "x"');
    at(UI.inputPaintMs + LIVING);
    painter.paintNow();
    expect(said.map((x) => [x.kind, x.ms])).toEqual([['input→paint', UI.inputPaintMs + LIVING]]);
  });
});

// 2026-10-23: a scheduled paint waited on a zero timer, 1.26 ms in Bun (p50) for nothing, and that wait was the whole
// gap between a keystroke's echo here and the leading agent CLIs'. It goes on the next immediate turn of the loop: no
// timer is armed for it, and many changes in one turn are still one paint.
describe('a scheduled paint', () => {
  it('runs on the next immediate turn, never a timer, one for every change in the turn', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      const { term, painter } = stand({ size: SIZE });
      timers.mockClear();
      const before = term.written.length;
      painter.schedule();
      painter.schedule();
      painter.schedule();
      expect(timers).not.toHaveBeenCalled();
      await new Promise((resolve) => setImmediate(resolve));
      expect(term.written.length).toBeGreaterThan(before);
      painter.stop();
    } finally {
      timers.mockRestore();
    }
  });
});
