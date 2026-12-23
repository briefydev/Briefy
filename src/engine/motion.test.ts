// UITodo WP-C0: the tween core — every value one step closer a frame, at rest when it arrives, and one kill
// switch that leaves every frame settled.
import { describe, expect, it } from 'vitest';
import { advance, closed, FLASH_FRAMES, flashed, inFlight, motionAllowed, moved, paneKey, PULSE_FRAMES, REVEAL_FRAMES, revealed, SETTLED, targetsOf, trayRows, turned } from './motion.js';
import { between } from '../ui/screens/glass.js';
import { asStamped } from '../core/events.js';
import { restoreTree } from '../ui/tree.js';
import { boardRow, observedWorkers } from '../evals/board-fixture.js';

const WINDOW_10K = { limits: [], context: { used: 2_000, window: 10_000 } };
const still = { overlay: true, gauges: {}, spends: {}, flow: null, panel: false, tray: false };

describe('motion', () => {
  it('is settled by default: nothing in flight, the clock has no reason to run', () => {
    expect(inFlight(SETTLED, still)).toBe(false);
  });

  it('reveals a streamed grapheme over three frames and then rests', () => {
    let m = revealed(SETTLED);
    expect(m.reveal).toBe(0);
    expect(inFlight(m, still)).toBe(true);
    for (let i = 0; i < REVEAL_FRAMES; i += 1) m = advance(m, still);
    expect(m.reveal).toBe(REVEAL_FRAMES);
    expect(inFlight(m, still)).toBe(false);
  });

  // Task row 81: a reply lands in bursts; the flow lays each out over a few frames, so words arrive at a steady pace.
  it('flows a streaming reply in from its first frame to its whole length, then rests', () => {
    const to = { ...still, flow: { key: 7, length: 400 } };
    expect(inFlight(SETTLED, to)).toBe(true);
    let m = advance(SETTLED, to);
    expect(m.flow).toEqual({ key: 7, shown: 100 });
    const reached: number[] = [];
    while (inFlight(m, to)) {
      m = advance(m, to);
      reached.push(m.flow.shown);
    }
    expect(reached.at(-1)).toBe(400);
    expect(reached.every((n, i) => i === 0 || n > (reached[i - 1] ?? 0))).toBe(true);
    // A new reply starts from nothing, whatever the last one reached; with nothing streaming the flow is at rest.
    expect(advance(m, { ...still, flow: { key: 8, length: 20 } }).flow).toEqual({ key: 8, shown: 6 });
    expect(advance(m, still).flow.shown).toBe(Infinity);
  });

  it('keeps the clock running while the wheel owes rows, and leaves the debt to the session to pay', () => {
    const m = { ...SETTLED, wheel: { owed: { dock: 4 }, at: 0 } };
    expect(inFlight(m, still)).toBe(true);
    expect(advance(m, still).wheel).toBe(m.wheel);
    expect(inFlight({ ...SETTLED, wheel: { owed: { dock: 0 }, at: 0 } }, still)).toBe(false);
  });

  it('flashes a row for its frames and forgets it', () => {
    let m = flashed(SETTLED, '12', 'accent');
    expect(m.flashes['12']).toEqual({ ink: 'accent', left: FLASH_FRAMES });
    for (let frame = 1; frame < FLASH_FRAMES; frame += 1) m = advance(m, still);
    expect(m.flashes['12']?.left).toBe(1);
    m = advance(m, still);
    expect(m.flashes['12']).toBeUndefined();
    expect(inFlight(m, still)).toBe(false);
  });

  it('raises an overlay in two frames and drops it at once when it closes', () => {
    let m = closed(SETTLED);
    expect(m.overlay).toBe(0);
    m = advance(m, still);
    expect(m.overlay).toBeCloseTo(0.5);
    m = advance(m, still);
    expect(m.overlay).toBe(1);
    expect(inFlight(m, still)).toBe(false);
    expect(inFlight(m, { ...still, overlay: false })).toBe(true);
    expect(advance(advance(m, { ...still, overlay: false }), { ...still, overlay: false }).overlay).toBe(0);
  });

  it('fills a gauge and counts a spend toward their targets, and settles', () => {
    let reads = 0;
    const targets = { overlay: true, gauges: { get w1() { reads += 1; return 0.5; } }, spends: { get w1() { reads += 1; return 0.08; } }, flow: null, panel: false, tray: false };
    let m = advance(SETTLED, targets);
    expect(m.gauges['w1']).toBeCloseTo(0.1);
    expect(inFlight(m, targets)).toBe(true);
    for (let i = 0; i < 60; i += 1) m = advance(m, targets);
    expect(m.gauges['w1']).toBe(0.5);
    expect(m.spends['w1']).toBe(0.08);
    expect(inFlight(m, targets)).toBe(false);
    reads = 0;
    expect(advance(m, targets)).toBe(m);
    expect(inFlight(m, targets)).toBe(false);
    expect(reads).toBe(0);
    const removed = advance(m, still);
    expect(removed.gauges).toEqual({});
    expect(removed.spends).toEqual({});
  });

  it.each([2_000, 20_000])('keeps motion targets across task-only changes with %i workers', (count) => {
    const tree = restoreTree(Array.from({ length: count }, (_, i) => ({ ...boardRow(i, 'running'), meter: WINDOW_10K })));
    const { workers, scans } = observedWorkers(tree);
    const o = { overlay: true, lines: [], panel: false };
    const first = targetsOf({ ...tree, workers }, o);
    expect(first.gauges['w1']).toBe(0.2);
    expect(scans()).toBe(1);
    const taskOnly = targetsOf({ ...tree, workers, tasks: { ...tree.tasks } }, { ...o, panel: true });
    expect(taskOnly.gauges).toBe(first.gauges);
    expect(taskOnly.spends).toBe(first.spends);
    expect(taskOnly.panel).toBe(true);
    expect(scans()).toBe(1);
    const worker = tree.workers['w1'];
    if (worker === undefined) throw new Error('missing worker');
    const changed = targetsOf({ ...tree, workers: { ...workers, w1: { ...worker, meter: { limits: [], context: { used: 5_000, window: 10_000 } }, costUsd: 0.12 } } }, o);
    expect(changed.gauges['w1']).toBe(0.5);
    expect(changed.spends['w1']).toBe(0.12);
  });

  it('compares a large moving gauge table without copying its previous values', () => {
    const targets = targetsOf(restoreTree(Array.from({ length: 20_000 }, (_, i) => boardRow(i, 'running'))), {
      overlay: true, lines: [], panel: false, tray: false,
    });
    let scans = 0;
    const previous = new Proxy(targets.gauges, {
      ownKeys: (record) => { scans += 1; return Reflect.ownKeys(record); },
    });
    advance({ ...SETTLED, gauges: previous }, targets);
    expect(scans).toBe(1);
  });

  // T18 row 5: a card landing on a worker, or the worker failing, pulses its pane once — three frames, keyed
  // apart from the row's own flash so the two never take each other's ink.
  it('pulses a pane for three frames when a card lands on its worker or the worker fails', () => {
    const stamp = { seq: 1, at: 1, repo: '' };
    const asked = moved(SETTLED, asStamped({ type: 'question.asked', questionId: 'q1', text: 'go?', options: [], taskId: '12' }, stamp));
    expect(asked.flashes[paneKey('12')]).toEqual({ ink: 'accent', left: PULSE_FRAMES });
    expect(PULSE_FRAMES).toBe(3);
    const failed = moved(SETTLED, asStamped({ type: 'task.failed', taskId: '12', message: 'boom' }, stamp));
    expect(failed.flashes[paneKey('12')]).toEqual({ ink: 'fail', left: PULSE_FRAMES });
    // A question with no task pulses nothing; a done task flashes its row, not its pane.
    expect(moved(SETTLED, asStamped({ type: 'question.asked', questionId: 'q2', text: 'go?', options: [] }, stamp)).flashes).toEqual({});
    expect(Object.keys(moved(SETTLED, asStamped({ type: 'task.done', taskId: '12', summary: '', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null }, stamp)).flashes)).toEqual(['12']);
  });

  // The owner, 2026-10-14: a card grows up out of the composer and back into it in about 200 ms, on the 30 fps clock,
  // and nothing moves at rest.
  it('grows the card tray in 200 ms by the clock, shrinks it from as tall as it stood, and then rests', () => {
    const up = { ...still, tray: true };
    let m = trayRows(turned(SETTLED, up, 1000), 12);
    expect(m.tray).toEqual({ open: true, grow: 0, at: 1000, rows: 12 });
    m = advance(m, up, 1100);
    expect(m.tray.grow).toBeCloseTo(0.5);
    m = advance(m, up, 1200);
    expect(m.tray.grow).toBe(1);
    expect(inFlight(m, up)).toBe(false);
    // Answered: it sinks from the twelve rows it stood at, and rests.
    const down = { ...still, tray: false };
    m = turned(m, down, 2000);
    expect(m.tray).toEqual({ open: false, grow: 0, at: 2000, rows: 12, part: 1 });
    m = advance(m, down, 2200);
    expect(m.tray.grow).toBe(1);
    expect(inFlight(m, down)).toBe(false);
    // Answered half-way up, it sinks from where it had reached, never from its whole height.
    const half = advance(trayRows(turned(SETTLED, up, 0), 12), up, 100);
    expect(turned(half, down, 100).tray.part).toBeCloseTo(0.5);
  });

  it('moves a card in even steps between the composer’s box and its own height, both ways', () => {
    const steps = (from: number, to: number): readonly number[] => Array.from({ length: 7 }, (_, i) => between(from, to, { open: true, grow: i / 6, at: 0 }));
    expect(steps(3, 13)).toEqual([3, 5, 7, 9, 11, 12, 13]);
    expect(steps(13, 3)).toEqual([13, 11, 9, 7, 5, 4, 3]);
    expect(steps(8, 5)).toEqual([8, 7, 6, 5, 5, 5, 5]);
  });

  it('is killed by reduced motion, the screen reader and an ASCII locale — and by `BRIEFY_MOTION=off` (T18)', () => {
    expect(motionAllowed({}, { reader: false, ascii: false })).toBe(true);
    expect(motionAllowed({ BRIEFY_REDUCE_MOTION: '1' }, { reader: false, ascii: false })).toBe(false);
    expect(motionAllowed({ BRIEFY_MOTION: 'off' }, { reader: false, ascii: false })).toBe(false);
    expect(motionAllowed({ BRIEFY_MOTION: 'on' }, { reader: false, ascii: false })).toBe(true);
    expect(motionAllowed({}, { reader: true, ascii: false })).toBe(false);
    expect(motionAllowed({}, { reader: false, ascii: true })).toBe(false);
  });
});
