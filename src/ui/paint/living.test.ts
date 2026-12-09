// UITodo WP-C5: the living glyphs move with the clock and hold still when motion is off.
import { describe, expect, it } from 'vitest';
import { ageDue, breathing, clockDue, clockKeyed, star, steady, withDue } from './living.js';
import { movedCell, movingClock, movingGlyph, movingStar, sweptCells } from './moving.js';
import { compose } from '../../engine/grid.js';
import { paintRow } from './paint.js';
import { row } from './model.js';
import type { Look } from '../caps.js';
import { bandCells } from './band.js';

describe('the living glyphs', () => {
  // The worker's turn is retired with the half-circles (plan.md 31.3): a working row is the still `●`.
  it('breathe the star open and shut every two seconds, and the queued ink twice a second — each a function of the clock', () => {
    // Task row 98: sampled on the living clock's 100 ms tick, it rests small and full and passes quickly between — the
    // reference CLI's own breath, measured on a real terminal (2026-10-23: `✶✻✶✳✢·✢✳✶✻`).
    const breath = Array.from({ length: 20 }, (_, n) => star(n * 100)).join('');
    expect(breath).toBe('···✢✢✳✶✶✻✻✻✻✻✶✶✳✢✢··');
    expect(star(2000)).toBe(star(0));
    expect(breathing(0)).toBe('t4');
    expect(breathing(500)).toBe('t3');
    expect(breathing(1000)).toBe('t4');
  });

  it('hold the page\'s still glyph when motion is off — the star the finished turn wears', () => {
    expect(star(-1)).toBe('✳');
    expect(breathing(-1)).toBe('t4');
  });

  // T18 row 1: the light sweeps one column a living step; off, the word is one dim run.
  it('sweep a light along a word, a column a step, and hold still when motion is off', () => {
    const inks = { base: 't3', half: 't2', lit: 't1' } as const;
    const swept = (now: number) => sweptCells({ ink: 't3', text: 'run' }, inks, { now, alive: true }).map((cell) => `${cell.ink}:${cell.text}`);
    expect(sweptCells({ ink: 't3', text: 'run' }, inks, { now: 0, alive: false })).toEqual([{ ink: 't3', text: 'run' }]);
    expect(swept(0)).toEqual(['t1:r', 't2:u', 't3:n']);
    expect(swept(100)).toEqual(['t2:r', 't1:u', 't2:n']);
    expect(swept(200)).toEqual(['t3:r', 't2:u', 't1:n']);
    // Round again as soon as it has reached the last letter: a step on every tick, never two off the word.
    expect(swept(300)).toEqual(['t3:r', 't3:u', 't2:n']);
    expect(swept(4 * 100)).toEqual(swept(0));
  });

  // The alive design (2026-10-23): a moving part is drawn again between frames from the time alone, and what the painter
  // draws at any moment is what a row built at that moment says — so a frame planned once moves as if planned each tick.
  it('draw a moving part again at any moment as a row built then would, with no frame asked for its steps', () => {
    const look: Look = { depth: 'truecolor', theme: 'clay' };
    const T = 1_000_000;
    const built = (now: number) => row('base', bandCells([movingStar('accent', { now, alive: true }), movingGlyph('teal', '◑', { now, alive: true }), ...sweptCells({ ink: 't2', text: 'Running tests…' }, { base: 't2', half: 't2', lit: 't1' }, { now, alive: true }), movingClock('t4', { from: T - 9_000, short: true }, { now, alive: true })], 40, 'pick', look));
    const grid = (now: number) => compose([{ line: paintRow(built(now), look), hit: null }], { cols: 40, rows: 1, ground: '' });
    const planned = grid(T);
    // Up to the clock's next width (`9s` to `10s`), which only a planned frame can hold — and that one is asked for, below.
    for (const now of [T + 100, T + 700, T + 900, T + 999]) {
      const moved = planned.cells.map((cell) => movedCell(cell, now));
      expect(moved.map((cell) => `${cell.ch}${cell.fg}${String(cell.dim)}`)).toEqual(grid(now).cells.map((cell) => `${cell.ch}${cell.fg}${String(cell.dim)}`));
    }
    // Its steps ask for no frame: only the clock's next width does.
    expect(withDue(() => built(T)).asked).toBe(T + 1_000);
  });

  // S167: a plan rebuilt the same is handed back as the one already painted, so the painter skips it.
  it('hand back the last reading while a rebuild reads the same, and the new one once it differs', () => {
    let rows = [{ text: 'a', ink: ['t1'] }];
    const read = steady(() => rows.map((r) => ({ ...r, ink: [...r.ink] })));
    const first = read();
    expect(read()).toBe(first);
    rows = [{ text: 'a', ink: ['t2'] }];
    const moved = read();
    expect(moved).not.toBe(first);
    expect(moved).toEqual(rows);
    rows = [{ text: 'a', ink: ['t2'] }, { text: 'b', ink: [] }];
    expect(read()).toHaveLength(2);
  });
});

// #496: a state whose clock alone moved is kept until a due something drawn asked for — never each wall second.
describe('the state a clock alone moved', () => {
  const T = 1_000_000;
  /** A keyed reader over a state the case moves, with the module's dues drained by its first read. */
  const keyedOn = (word = 'a') => {
    let st = { now: T, word };
    const keyed = clockKeyed(() => st);
    const first = keyed();
    return { first, at: (now: number, w = st.word) => ((st = { now, word: w }), keyed()), next: keyed.next };
  };

  // The first-time walk, 2026-11-28: an idle client's clock had stopped, so "back to your size in 20s" stood for 36 s.
  it('says when a stopped clock must wake: the first due ahead of the kept clock, never one already past', () => {
    const k = keyedOn();
    expect(k.next()).toBe(Infinity);
    ageDue(T + 1_200);
    expect(k.next()).toBe(T + 2_000);
    expect(k.at(T + 1_000)).toBe(k.first);
    expect(k.next()).toBe(T + 2_000);
    expect(k.at(T + 2_000)).not.toBe(k.first);
    expect(k.next()).toBe(Infinity);
    clockDue(T + 1_000);
    expect(k.next()).toBe(Infinity);
    k.at(T + 2_500);
    expect(k.next()).toBe(Infinity);
  });

  it('is kept across wall seconds while nothing asked for a due', () => {
    const k = keyedOn();
    expect(k.at(T + 1_000)).toBe(k.first);
    expect(k.at(T + 59_000)).toBe(k.first);
  });

  // An age is asked for at the wall second it is drawn from: 1.2 s on reads from 2 s.
  it.each<[string, () => void]>([
    ['the due asked for', () => { clockDue(T + 2_000); }],
    ['the wall second an age is drawn from', () => { ageDue(T + 1_200); }],
  ])('is released at %s, not a tick before', (_, ask) => {
    const k = keyedOn();
    ask();
    expect(k.at(T + 1_999)).toBe(k.first);
    expect(k.at(T + 2_000)).not.toBe(k.first);
  });

  it('is released at once when anything but the clock moves', () => {
    const k = keyedOn();
    expect(k.at(T + 125, 'b')).not.toBe(k.first);
  });

  it('reads a due already past as the next wall second, never every tick', () => {
    const k = keyedOn();
    clockDue(T - 1);
    expect(k.at(T + 875)).toBe(k.first);
    expect(k.at(T + 1_000)).not.toBe(k.first);
  });

  it('hands a part built once back with the due it asked, and keeps the due asked outside it', () => {
    const k = keyedOn();
    clockDue(T + 2_000);
    const part = withDue(() => {
      clockDue(T + 5_000);
      return 'rows';
    });
    expect(part).toEqual({ value: 'rows', asked: T + 5_000 });
    expect(k.at(T + 1_999)).toBe(k.first);
    const second = k.at(T + 2_000);
    expect(second).not.toBe(k.first);
    // Handed back, the part asks its kept due again: the state is released when its clock moves.
    clockDue(part.asked);
    expect(k.at(T + 4_999)).toBe(second);
    expect(k.at(T + 5_000)).not.toBe(second);
  });
});
