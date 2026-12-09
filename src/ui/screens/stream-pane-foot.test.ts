// The pane's foot as an instrument (the owner: "advanced interaction", still one live edge — P1). The living
// row carries the burn as a braille sparkline and, where the pane is wide and the worker is talking, its
// context as a segmented bar; a finished row lights up in the flash the sidebar already reads. Every one of
// these is drawn from data, so the bytes are the same at a fixed tree whatever the clock says: the pane's one
// moving edge stays the star, and only while the dock is idle.
import { describe, expect, it } from 'vitest';
import { asStamped, type Stamped } from '../../core/events.js';
import { FLASH_FRAMES, type Flash } from '../../engine/motion.js';
import { paneInputOf, paneOnWorker, workerStarted } from '../../evals/frame-fixture.js';
import { cellsWide } from '../paint/lay.js';
import { star } from '../paint/living.js';
import { burn, gauge } from '../paint/meters.js';
import type { Cell } from '../paint/model.js';
import { cockpitFrom } from './cockpit-live.js';
import { levelsOf } from './live.js';
import { RIGHT } from './parts.js';
import { streamPane, type StreamPane } from './stream-pane.js';

const TASK = '58';
const WORKER_ID = 'w-58';
const at = 1_757_000_000_000;
const WINDOW = 200_000;
const CONTEXT = 36_000;
const WIDE = 120;
const GAUGE_CELLS = 8;

const started = workerStarted({ taskId: TASK, workerId: WORKER_ID, at });

const call: readonly Stamped[] = [
  asStamped({ type: 'worker.tool', id: 't0', taskId: TASK, workerId: WORKER_ID, name: 'Bash', input: { command: 'npm run check' }, parent: null }, { seq: 3, at: at + 1, repo: '' }),
  asStamped({ type: 'worker.result', taskId: TASK, workerId: WORKER_ID, id: 't0', tail: 'ok', ok: true }, { seq: 4, at: at + 2, repo: '' }),
];

/** `n` legs of usage, each heavier than the last: the burn the sidebar's mid column already draws. */
const SPENT = [1_200, 2_200, 3_200, 4_200] as const;
const usage: readonly Stamped[] = SPENT.map((spent, i) =>
  asStamped({ type: 'worker.usage', taskId: TASK, workerId: WORKER_ID, usage: { input: spent - 200, output: 200, cacheRead: 0, cacheWrite: 0 }, contextTokens: CONTEXT, costUsd: 0, model: null, window: WINDOW }, { seq: 5 + i, at: at + 3 + i, repo: '' }),
);

const done: Stamped = asStamped({ type: 'task.done', taskId: TASK, summary: 'done', confidence: 1, workerId: WORKER_ID, kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null }, { seq: 20, at: at + 3_000, repo: '' });
const failed: Stamped = asStamped({ type: 'task.failed', taskId: TASK, message: 'stopped by you' }, { seq: 20, at: at + 3_000, repo: '' });

const paneOf = (events: readonly Stamped[], o: Partial<StreamPane> = {}): StreamPane => ({ ...paneInputOf({ events, taskId: TASK, at, windowTokens: WINDOW, to: WIDE }), ...o });

const text = (cells: readonly Cell[]): string => cells.map((cell) => cell.text).join('');
const living = (events: readonly Stamped[], o: Partial<StreamPane> = {}): readonly Cell[] => streamPane(paneOf(events, o)).living;
const inked = (cells: readonly Cell[]): readonly Cell[] => cells.filter((cell) => cell.ink !== 'plain' && cell.text.trim() !== '');

// Changed on purpose (the owner, 2026-10-22, of the pane's foot: "a fixed dynamic footer"): the burn's sparkline sat flat
// on the live line through every quiet stretch. The sidebar's row keeps the burn; the live line says the step and its cost.
describe('the living row carries no burn', () => {
  it('draws no sparkline, the sidebar keeping it', () => {
    expect(text(living([...started, ...call, ...usage]))).not.toContain(burn(levelsOf([...SPENT])));
  });

  it('draws no sparkline before the first leg has been counted', () => {
    expect(text(living([...started, ...call]))).not.toMatch(/[⣀⣄⣤⣦⣶⣷⣿]/u);
  });
});

describe('the living row carries the context, when there is room for it', () => {
  const talking = [...started, ...call, ...usage];

  it('right-aligns `context ▰▱▱▱▱▱▱▱ 18%` on a wide pane while the worker is talking', () => {
    const row = living(talking);
    expect(text(row)).toMatch(new RegExp(`context ${gauge(CONTEXT / WINDOW, GAUGE_CELLS)} 18%$`, 'u'));
    expect(cellsWide(row)).toBe(WIDE);
  });

  it('omits it on a pane no wider than the page, and loses nothing else', () => {
    const tight = living(talking, { to: 30 });
    expect(cellsWide(tight)).toBeLessThanOrEqual(30);
    expect(text(tight)).toContain('36k ctx');
    const row = text(living(talking, { to: RIGHT }));
    expect(row).not.toContain('context');
    expect(row).toContain('Reading the result… (0m05s');
    // A card takes priority over measurements, with its needs-you mark and question kept at width 30.
    const waiting = living(talking, { to: 30, waiting: 'ship?' });
    expect(text(waiting)).toBe('◉ waiting on you · ship? 0m05s');
    expect(cellsWide(waiting)).toBe(30);
  });

  it('keeps measured context visible during silence without narration', () => {
    const row = text(living(talking, { now: at + 45_000 }));
    expect(row).not.toContain('since last event');
    expect(row).toContain('Deep in thought… (0m45s');
    expect(row).toContain('context');
  });
});

describe('a finished row upgrades in place', () => {
  const ended = [...started, ...call, ...usage, done];
  const flash: Flash = { ink: 'accent', left: FLASH_FRAMES };

  it('wears its own quiet ink with no flash, and the flash ink across the whole row with one', () => {
    const quiet = living(ended);
    const lit = living(ended, { flashes: { [TASK]: flash } });
    expect(text(lit)).toBe(text(quiet));
    expect(quiet.find((cell) => cell.text === 'done')?.ink).toBe('t3');
    expect(inked(lit).every((cell) => cell.ink === 'accent')).toBe(true);
    expect(inked(lit).length).toBeGreaterThan(1);
  });

  it('lasts long enough to be seen: the moment a task completes is not two frames', () => {
    expect(FLASH_FRAMES).toBeGreaterThanOrEqual(4);
  });

  it('reaches the pane through the same flashes the sidebar reads (R7)', () => {
    const f = paneOnWorker({ events: ended, taskId: TASK, now: at + 5_000, diffOff: true });
    const view = cockpitFrom({ ...f, live: { ...f.live, flashes: { [TASK]: { ink: 'ok', left: 1 } } } });
    const foot = view.panes.find((pane) => pane.living !== undefined)?.living ?? [];
    expect(text(foot)).toContain('done');
    expect(inked(foot).every((cell) => cell.ink === 'ok')).toBe(true);
  });
});

describe('the rows are targets, and a pressed one answers', () => {
  const events = [...started, ...call, ...usage];

  it('hands one hit per row, in step with the rows: a click can never land on the wrong call', () => {
    const pane = streamPane(paneOf(events));
    expect(pane.hits).toHaveLength(pane.rows.length);
    // The brief's band heads the pane (the design, 2026-10-22), its own target; the call's rows come under it.
    expect(pane.hits[0]).toEqual({ kind: 'call', id: 'brief', open: false, next: true });
    const at = pane.hits.findIndex((hit) => hit?.kind === 'call' && hit.id === 't0');
    // T18 row 2: command disclosure and output folding keep separate targets.
    expect(pane.hits[at]).toEqual({ kind: 'call', id: 't0', disclosure: true, open: false, next: true });
    expect(pane.hits[at + 1]).toEqual({ kind: 'call', id: 't0', open: true, next: false });
    expect(text(pane.rows[at + 1] ?? []).trimEnd()).toBe('  ⎿  ok');
  });

  it('lifts a pressed row into the flash ink, keyed by the task and the call, in the map the sidebar reads', () => {
    // A command, not a read: a read would fold into a run of looking's line (the design, 2026-10-22).
    const next = asStamped({ type: 'worker.tool', id: 't1', taskId: TASK, workerId: WORKER_ID, name: 'Bash', input: { command: 'npm run build' }, parent: null }, { seq: 12, at: at + 12, repo: '' });
    const pane = streamPane(paneOf([...events, next], { folds: { [`${TASK}:t0:command`]: true }, flashes: { [`${TASK}:t0`]: { ink: 'accent', left: 3 } } }));
    const t0 = pane.hits.findIndex((hit) => hit?.kind === 'call' && hit.id === 't0');
    const row = pane.rows[t0] ?? [];
    expect(inked(row).length).toBeGreaterThan(0);
    expect(inked(row).every((cell) => cell.ink === 'accent')).toBe(true);
    // The disclosed command is not the pressed row and keeps its own inks.
    expect(text(pane.rows[t0 + 1] ?? [])).toContain('npm run check');
    expect(inked(pane.rows[t0 + 1] ?? []).every((cell) => cell.ink === 'accent')).toBe(false);
    // Its output answers the same press; the next call keeps its own inks.
    const outputRow = pane.hits.findIndex((hit) => hit?.kind === 'call' && hit.id === 't0' && hit.disclosure !== true);
    expect(outputRow).toBeGreaterThan(t0 + 1);
    expect(inked(pane.rows[outputRow] ?? []).length).toBeGreaterThan(0);
    expect(inked(pane.rows[outputRow] ?? []).every((cell) => cell.ink === 'accent')).toBe(true);
    const nextRow = pane.hits.findIndex((hit) => hit?.kind === 'call' && hit.id === 't1');
    expect(nextRow).toBeGreaterThan(t0 + 1);
    expect(inked(pane.rows[nextRow] ?? []).some((cell) => cell.ink !== 'accent')).toBe(true);
  });
});

describe('one live edge', () => {
  it('draws the same bytes at two clocks when the dock is busy: the instruments are data, not motion', () => {
    const events = [...started, ...call, ...usage];
    const a = living(events, { still: true, now: at + 5_000 });
    const b = living(events, { still: true, now: at + 5_125 });
    expect(a).toEqual(b);
    expect(text(a)).toContain(star(-1));
  });

  it('stops everything in the one frame a task stops: no star, a clock that holds, the rows kept', () => {
    const events = [...started, ...call, ...usage, failed];
    // A finished task's work is folded under its answer (the owner, 2026-10-22): opened, its rows are all there.
    const a = streamPane(paneOf(events, { now: at + 5_000, folds: { [`${TASK}:work`]: true, [`${TASK}:t0`]: true, [`${TASK}:t0:command`]: true } }));
    const b = streamPane(paneOf(events, { now: at + 9_000, folds: { [`${TASK}:work`]: true, [`${TASK}:t0`]: true, [`${TASK}:t0:command`]: true } }));
    expect(a.living).toEqual(b.living);
    expect(text(a.living)).toContain('failed');
    expect(text(a.living)).not.toMatch(/[✢✳✶✻]/u);
    expect(a.rows.map(text).join('\n')).toContain('npm run check');
  });
});
