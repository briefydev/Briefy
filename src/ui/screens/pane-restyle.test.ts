// The worker pane, restyled (the owner, 2026-09-14: the rows read as cramped, and the pane must be "addictive").
// The pane is Briefy's own rendering of the headless stream (`stream-pane.test.ts` keeps that identity); these
// cases pin what the restyle changes about it, each through the frame that is actually drawn.
import { describe, expect, it } from 'vitest';
import { asStamped, type Stamped } from '../../core/events.js';
import { UI, WORKER } from '../../core/budgets.js';
import { paneOnWorker, rowTexts, workerStarted } from '../../evals/frame-fixture.js';
import { emptyTree, reduceTree } from '../tree.js';
import { c } from '../paint/model.js';
import { spendCells } from '../paint/units.js';
import { star } from '../paint/living.js';
import { lastVerbOf, liveRowsOf, quietWord, sinceOf, stepLine } from './live-fact.js';
import { boardOf } from './board-model.js';
import { cockpitFrom } from './cockpit-live.js';
import { cockpitScreen } from './cockpit.js';
import { emptyWatched, liveStream, reduceWatched, type Watched } from './live-worker.js';
import { RIGHT } from './parts.js';
import { streamScreen } from './worker.js';

const TASK = '58';
const WORKER_ID = 'w-58';
/** Now, on a whole breath of the working star (2 s, `paint/living.ts`): the idle case reads it 5 s on, at its fullest
 *  `✻`. Taken at any instant, a third of runs read the `✳` it passes through — the busy dock's still glyph — and the
 *  animation case failed by the clock alone (found gating task row 104). */
const at = Math.floor(Date.now() / 2000) * 2000;

const started = workerStarted({ taskId: TASK, workerId: WORKER_ID, at });

/** `n` calls, each answered, as the bus carries them. */
const calls = (n: number, from = 3): readonly Stamped[] =>
  Array.from({ length: n }, (_, i) => [
    asStamped({ type: 'worker.tool', id: `t${String(i)}`, taskId: TASK, workerId: WORKER_ID, name: 'Bash', input: { command: `echo ${String(i)}` }, parent: null }, { seq: from + i * 2, at: at + i, repo: '' }),
    asStamped({ type: 'worker.result', taskId: TASK, workerId: WORKER_ID, id: `t${String(i)}`, tail: String(i), ok: true }, { seq: from + i * 2 + 1, at: at + i, repo: '' }),
  ]).flat();

const checkRun = (runs: number, said: { readonly ok: boolean; readonly ungated?: true }): Stamped => asStamped({ type: 'task.progress', taskId: TASK, check: 'test', ...said, ms: 1200, runs }, { seq: 900 + runs, at: at + 900 + runs, repo: '' });
/** The check gone red and back to green: a green run is a row only where it turns (`live-worker.ts checked`). */
const CHECKS: readonly Stamped[] = [checkRun(1, { ok: false }), checkRun(2, { ok: true })];

/** The pane as drawn, at the fixture's 120 columns with the diff pane closed so it has the whole width. */
const drawnPane = (events: readonly Stamped[], o: { readonly back?: number } = {}): readonly string[] => {
  const view = cockpitFrom(paneOnWorker({ events, taskId: TASK, now: at + 5_000, diffOff: true, ...(o.back === undefined ? {} : { back: o.back }) }));
  const rows = rowTexts(cockpitScreen(view));
  // The rows between the pane's top and bottom borders, by the box the frame drew.
  const top = rows.findIndex((r) => r.includes(`┌ #${TASK}`));
  const bottom = rows.findIndex((r, i) => i > top && r.includes('└'));
  return rows.slice(top + 1, bottom);
};

describe('the worker pane', () => {
  it("keeps a screen's worth of scrollback, not sixty calls", () => {
    const many = [...started, ...calls(300)];
    const stream = liveStream({ tree: many.reduce(reduceTree, emptyTree()), taskId: TASK, watched: many.reduce(reduceWatched, emptyWatched), now: at, windowTokens: 1000 });
    // Each answered call is two rows and the blank row the pane lays under every block (the reference CLI's
    // rhythm, 2026-09-16); the budget is the same one a worker's own terminal keeps.
    const rows = stream.calls.reduce((n, call) => n + 2 + (call.result === undefined ? 0 : 1), 0);
    expect(stream.calls.length).toBeGreaterThan(60);
    expect(rows).toBeLessThanOrEqual(WORKER.scrollbackRows);
    expect(rows).toBeGreaterThan(WORKER.scrollbackRows - 3);
  });

  // A worker's words with no call between them are one note (row 8), and the cap dropped that note whole once it
  // passed four hundred lines: the pane went blank, and again every row after (2026-10-20, profiling a client aged
  // by a stream). What it holds is the newest lines, and no more of them however long the words run.
  it('keeps the newest lines of a long run of words, the same number however long it runs', () => {
    const words = (n: number): readonly Stamped[] => [...started, ...Array.from({ length: n }, (_, i) => asStamped({ type: 'worker.text', taskId: TASK, workerId: WORKER_ID, text: `row ${String(i)}: words\n` }, { seq: 3 + i, at: at + i, repo: '' }))];
    const heldAfter = (n: number): Watched => words(n).reduce(reduceWatched, emptyWatched);
    const [long, longer] = [heldAfter(2000), heldAfter(4000)];
    // One note of the newest lines, the blank row under it making up the budget; the rest counted as retired.
    const note = long.calls[TASK] ?? [];
    expect(note.map((s) => s.subject.trimEnd().split('\n').length)).toEqual([WORKER.scrollbackRows - 1]);
    expect(note[0]?.subject.split('\n')[0]).toBe(`row ${String(2000 - WORKER.scrollbackRows + 1)}: words`);
    expect(long.retired[TASK]).toBe(2000 + 1 - WORKER.scrollbackRows);
    expect(longer.calls[TASK]?.[0]?.subject.length).toBe(note[0]?.subject.length);
    expect(drawnPane(words(2000)).join('\n')).toContain('row 1999: words');
  });

  it('lays its rows out to its own width, not to the page margin', () => {
    // A check row carries a fact (`exit 0`) that sits at the row's right end: in a pane wider than the page
    // margin it must land near the pane's edge, not at column 76.
    const rows = drawnPane([...started, ...calls(2), ...CHECKS]);
    const check = rows.find((r) => r.includes('Checked test') && r.includes('exit 0')) ?? '';
    expect(check).not.toBe('');
    expect(check.indexOf('exit 0')).toBeGreaterThan(RIGHT);
  });

  // Row 41 (2026-10-01): a check run with no test in it (pytest's exit 5) was drawn `exit 1`, red — it is neither
  // that nor `exit 0`. A run is a row only where it turns red or green (the owner, 2026-10-21), so it draws none.
  it('draws a check run with no test in it as no row, never as an exit', () => {
    const rows = drawnPane([...started, ...calls(2), checkRun(1, { ok: false }), checkRun(2, { ok: true, ungated: true })]);
    expect(rows.filter((r) => r.includes('Checked test')).map((r) => r.includes('exit 1'))).toEqual([true]);
  });

  it('keeps the living row at its foot however far back it is scrolled', () => {
    const events = [...started, ...calls(40)];
    const scrolled = drawnPane(events, { back: 60 });
    const last = scrolled.filter((r) => r.trim() !== '').at(-1) ?? '';
    // Changed on purpose (the owner, 2026-10-22): the live line reads the step lit and its cost in brackets.
    expect(last).toMatch(/… \(0m05s/u);
    // …and scrolled back, the rows above it are earlier calls: the foot did not scroll away with them.
    expect(scrolled.join('\n')).not.toMatch(/⎿  39\s/u);
    expect(scrolled.some((r) => /⎿  1\d\s/u.test(r))).toBe(true);
  });

  it('styles both forms of a spend: the price, and the context where there is no price', () => {
    expect(spendCells({ costUsd: 1.8, contextTokens: 12_000 })).toEqual([c('t3', '$1.80')]);
    expect(spendCells({ costUsd: 0, contextTokens: 12_000 })).toEqual([c('t3', '12k'), c('t4', ' ctx')]);
  });

  it('S7 lays out to the width it is given, and to the page margin when given none', () => {
    const events = [...started, ...calls(1), ...CHECKS];
    const stream = liveStream({ tree: events.reduce(reduceTree, emptyTree()), taskId: TASK, watched: events.reduce(reduceWatched, emptyWatched), now: at, windowTokens: 1000 });
    const at120 = streamScreen(stream, { to: 120 }).rows.map((r) => r.cells.map((cell) => cell.text).join(''));
    const at76 = streamScreen(stream).rows.map((r) => r.cells.map((cell) => cell.text).join(''));
    const check = (rows: readonly string[]): number => (rows.find((r) => r.includes('exit 0')) ?? '').indexOf('exit 0');
    expect(check(at76)).toBeLessThanOrEqual(RIGHT);
    expect(check(at120)).toBeGreaterThan(RIGHT);
  });
});

describe('the worker pane, per the ratified spec', () => {
  it('draws no clock gutter: a transcript is already ordered (W4)', () => {
    const rows = drawnPane([...started, ...calls(2)]);
    expect(rows.join('\n')).not.toMatch(/\d\d:\d\d:\d\d/u);
    expect(rows.some((r) => r.includes('⏺ Ran echo ▸'))).toBe(true);
  });

  it('keeps a quiet measured footer and the silence on the sidebar', () => {
    const events = [...started, ...calls(1)];
    const quiet = { ...paneOnWorker({ events, taskId: TASK, now: at + 125_000, diffOff: true }) };
    const rows = rowTexts(cockpitScreen(cockpitFrom(quiet)));
    expect(rows.join('\n')).toContain('… (2m05s');
    expect(rows.join('\n')).not.toContain('since last event');
    expect(cockpitFrom(quiet).sidebar.workers[0]?.label).toContain('quiet 2m');
    const fresh = rowTexts(cockpitScreen(cockpitFrom(paneOnWorker({ events, taskId: TASK, now: at + 5_000, diffOff: true }))));
    expect(fresh.join('\n')).not.toContain('since last event');
  });

  it('animates only while the dock is idle: one animation in the whole room (P1)', () => {
    const events = [...started, ...calls(1)];
    const idle = paneOnWorker({ events, taskId: TASK, now: at + 5_000, diffOff: true });
    const busy = { ...idle, conversation: { ...idle.conversation, screen: { ...idle.conversation.screen, busy: true } } };
    const glyph = (f: typeof idle): string => (rowTexts(cockpitScreen(cockpitFrom({ ...f, live: { ...f.live, alive: true } }))).find((r) => /… \(\d+m\d\ds/u.test(r)) ?? '').replace(/^.*?(\S) [A-Z][^…]*… \(.*$/u, '$1');
    // Idle dock: the pane's glyph turns with the clock. Busy dock: it is the still glyph, whatever the clock.
    expect(glyph(busy)).toBe(star(-1));
    expect(glyph(idle)).not.toBe(star(-1));
  });

  // Changed on purpose (the owner, 2026-10-22 15:4x: "Live step"): the sidebar's second line is the pane's own live
  // line — one reading of what a worker is doing now (R7) — and the board and the dock's row keep its latest speech.
  it('says the live step on the sidebar, and the latest speech on the board and live facts, including replay', () => {
    const events = [...started, ...calls(1)];
    const live = paneOnWorker({ events, taskId: TASK, now: at + 5_000 });
    expect(cockpitFrom(live).sidebar.workers[0]?.label).toBe(stepLine(live.watched, TASK, live.live.now));
    expect(cockpitFrom(live).sidebar.workers[0]?.label).toMatch(/…$/u);
    const quiet = paneOnWorker({ events, taskId: TASK, now: at + 125_000 });
    expect(cockpitFrom(quiet).sidebar.workers[0]?.label).toBe(`${stepLine(quiet.watched, TASK, quiet.live.now)} · quiet 2m`);
    const idle = cockpitFrom(paneOnWorker({ events: started, taskId: TASK, now: at + 5_000 }));
    expect(idle.sidebar.workers[0]?.label).toBe('raw-openai');
    expect(lastVerbOf(emptyWatched, TASK)).toBeNull();
    const speech = [
      asStamped({ type: 'worker.text', taskId: TASK, workerId: WORKER_ID, text: 'I found the retry path.' }, { seq: 10, at: at + 10, repo: '' }),
      asStamped({ type: 'worker.tool', taskId: TASK, workerId: WORKER_ID, id: 'retry', name: 'Read', input: { file_path: 'retry.ts' }, parent: null }, { seq: 11, at: at + 11, repo: '' }),
      asStamped({ type: 'worker.text', taskId: TASK, workerId: WORKER_ID, text: 'Now I will fix\n  the limiter.' }, { seq: 12, at: at + 12, repo: '' }),
    ];
    const f = paneOnWorker({ events: [...events, ...speech, ...calls(1, 13)], taskId: TASK, now: at + 5_000 });
    const spoken = 'Now I will fix the limiter.';
    expect(cockpitFrom(f).sidebar.workers[0]?.label).toBe(stepLine(f.watched, TASK, f.live.now));
    expect(boardOf(f, { focused: false }).rows.find((r) => r.key === TASK)?.body).toBe(spoken);
    expect(liveRowsOf({ tree: f.live.tree, watched: f.watched, now: f.live.now })(TASK)?.verb).toBe(`worker · ${spoken}`);
    expect(lastVerbOf(f.watched, TASK, '  ')).toBe(spoken);
    const replay = { ...f, live: { ...f.live, tree: { ...f.live.tree, workers: {} } } };
    expect(boardOf(replay, { focused: false }).rows.find((r) => r.key === TASK)?.body).toBe(spoken);
  });

  // The gates on screen (fix 5): the crew row names the gate while it runs, over the worker's last call.
  it('names the gate on the crew row while it runs — `verify · test`, then `review` — over the last call', () => {
    const verifying = asStamped({ type: 'task.verifying', taskId: TASK, checks: ['test'] }, { seq: 50, at: at + 50, repo: '' });
    const gate = cockpitFrom(paneOnWorker({ events: [...started, ...calls(1), verifying], taskId: TASK, now: at + 5_000 }));
    expect(gate.sidebar.workers[0]?.label).toBe('verify · test');
    const done = asStamped({ type: 'task.done', taskId: TASK, summary: 'done', confidence: 1, workerId: WORKER_ID, kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null }, { seq: 51, at: at + 51, repo: '' });
    const priced = asStamped({ type: 'review.priced', taskId: TASK, reviewTaskId: '59', ms: 0, costUsd: 0, tokens: 0 }, { seq: 52, at: at + 52, repo: '' });
    const review = cockpitFrom(paneOnWorker({ events: [...started, ...calls(1), verifying, done, priced], taskId: TASK, now: at + 5_000 }));
    expect(review.sidebar.workers[0]?.label).toBe('review');
    expect(review.sidebar.workers[0]?.state).toBe('done');
  });
});

describe('status smoothing (A3)', () => {
  it('the two clock-derived words have floors, so a chatty stream never flickers them', () => {
    expect(sinceOf(UI.quietAfterMs)).toBeNull();
    expect(sinceOf(UI.quietAfterMs + 1)).toMatch(/since last event$/u);
    expect(quietWord(UI.quietRowAfterMs)).toBeNull();
    expect(quietWord(UI.quietRowAfterMs + 1)).toMatch(/^quiet /u);
  });
});

describe('the pane shows the work (Phase 2, #1)', () => {
  // Changed on purpose (the design, 2026-10-22): changes come forward — every edit shows its change, and a write, which
  // is the whole file, numbers its lines from the first.
  it('draws every edit as its counts and its change', () => {
    const edits: readonly Stamped[] = [
      asStamped({ type: 'worker.tool', id: 'e1', taskId: TASK, workerId: WORKER_ID, name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'const a = 1;', new_string: 'const a = 2;' }, parent: null }, { seq: 3, at: at + 3, repo: '' }),
      asStamped({ type: 'worker.tool', id: 'e2', taskId: TASK, workerId: WORKER_ID, name: 'Write', input: { file_path: 'src/b.ts', content: 'export const b = "new";' }, parent: null }, { seq: 4, at: at + 4, repo: '' }),
    ];
    const rows = drawnPane([...started, ...edits]).map((r) => r.replace(/\s+$/u, ''));
    const joined = rows.join('\n');
    expect(joined).toMatch(/Editing a\.ts.*\+1 −1/u);
    expect(joined).toContain('+ const a = 2;');
    expect(joined).toMatch(/Changing b\.ts.*\+1/u);
    expect(joined).toContain('  1 + export const b = "new";');
  });
});
