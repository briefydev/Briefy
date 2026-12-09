// The worker pane's one fold (the design, 2026-10-22, mixing the reference CLIs): every block shows — no turn folds
// whole to `✓ 30 calls` any more — and a run of reading, searching and listing is one line: live at the end of a running
// task in -ing words with what it looked at last under it, done anywhere else dim and past with its time and `▸`. A press
// opens one; `ctrl+o` (`details`) opens them all. Each case fails on a one-line revert.
import { describe, expect, it } from 'vitest';
import { streamPane } from './stream-pane.js';
import { turnsOf } from './turn-fold.js';
import type { Cell } from '../paint/model.js';
import { paneInputOf, turnEvents, workerStarted } from '../../evals/frame-fixture.js';
import { asStamped } from '../../core/events.js';

const at = 1_757_000_000_000;
const WORKER_ID = 'w-58';
const TASK = '58';
const started = workerStarted({ at, workerId: WORKER_ID, taskId: TASK });

const { edit: call, said, tool } = turnEvents({ taskId: TASK, workerId: WORKER_ID, at });
const read = (id: string, file: string): ReturnType<typeof tool> => tool(id, 'Read', { file_path: file }, ['1\tline']);
const grep = (id: string, pattern: string): ReturnType<typeof tool> => tool(id, 'Bash', { command: `rg -n "${pattern}" src` }, ['src/a.ts:1:x']);

/** Looking, a sentence, an edit, looking again — and the last run still out. */
const events = [...started, ...read('r1', 'src/a.ts'), ...grep('g1', 'retry'), ...read('r2', 'src/b.ts'), said('The limiter belongs in retry.'), ...call('e1', 'src/a.ts'), ...read('r3', 'src/c.ts'), ...tool('g2', 'Bash', { command: 'grep -n owing src/wheel.ts' })];

const text = (cells: readonly Cell[]): string => cells.map((cell) => cell.text).join('');
const pane = (over: Partial<Parameters<typeof streamPane>[0]> = {}, list = events): ReturnType<typeof streamPane> =>
  streamPane({ ...paneInputOf({ events: list, taskId: TASK, at, windowTokens: 200_000, to: 120 }), ...over });
const rowsOf = (over: Partial<Parameters<typeof streamPane>[0]> = {}, list = events): readonly string[] => pane(over, list).rows.map(text);

describe('turns', () => {
  it('end on the worker’s sentence, and what follows the last one is the turn in flight', () => {
    const seen = paneInputOf({ events, taskId: TASK, at, windowTokens: 1, to: 120 }).watched.calls[TASK] ?? [];
    expect(turnsOf(seen)).toEqual([{ from: 0, to: 4 }, { from: 4, to: 7 }]);
  });
});

describe('a run of looking', () => {
  it('folds to one dim line when done — no dot, past tense, counts, its time and ▸ — and every other block shows', () => {
    const rows = rowsOf();
    // The brief's band heads the pane (`pane-head.ts`); the first block of work comes under it.
    const look = rows.find((r) => r.trimStart().startsWith('Read 2 files')) ?? '';
    expect(look).toMatch(/^ {2}Read 2 files, searched for "retry" +\d+\.\ds ▸$/u);
    expect(look).toHaveLength(120);
    expect(rows).toContain('⏺ The limiter belongs in retry.');
    expect(rows.some((r) => /^⏺ Edited a\.ts +\+1 −1$/u.test(r))).toBe(true);
    // No turn folds whole any more, and no look is a row of its own.
    expect(rows.join('\n')).not.toMatch(/calls ·|Ran rg|Read\(/u);
  });

  it('is live at the end of a running task: -ing words, the blinking dot, and what it looked at last under it', () => {
    const p = pane();
    const rows = p.rows.map(text);
    // The dot blinks (`stream-pane.ts lit`): on this frame's beat it may be shown or gone, its column kept.
    const live = rows.findIndex((r) => /^[⏺ ] Reading c\.ts, searching for "owing"…$/u.test(r));
    expect(live).toBeGreaterThan(0);
    expect(rows[live + 1]).toBe('  ⎿  "owing"');
    expect(p.hits[live]).toMatchObject({ kind: 'call', blink: true, inline: true });
    // Between its calls nothing is out: the run reads on in -ing words, its dot still and no clock counting. It ran
    // on through the wait after its last answer — `· 2s…`, then `776 ms` once it folded (2026-11-27).
    const answered = pane({}, [...started, ...read('r1', 'src/a.ts')]);
    const waits = answered.rows.map(text).findIndex((r) => r === '⏺ Reading a.ts…');
    expect(waits).toBeGreaterThan(0);
    expect(answered.hits[waits]).toMatchObject({ kind: 'call', inline: true });
    expect(answered.hits[waits]).not.toHaveProperty('since');
    expect(answered.hits[waits]).not.toHaveProperty('blink');
    // Once the task has stopped, the same run is done — under its answer's fold, opened (the owner, 2026-10-22).
    const stopped = [...events, asStamped({ type: 'task.failed', taskId: TASK, message: 'x' }, { seq: 99, at: at + 99_000, repo: '' })];
    expect(rowsOf({ folds: { [`${TASK}:work`]: true } }, stopped).some((r) => /^ {2}Read c\.ts, searched for "owing" +.*▸$/u.test(r))).toBe(true);
  });

  it('a press opens one under its own line with ▾, and ctrl+o opens them all', () => {
    const one = rowsOf({ folds: { [`${TASK}:look:r1`]: true } });
    expect(one.find((r) => r.trimStart().startsWith('Read 2 files'))).toMatch(/Read 2 files, searched for "retry" +\d+\.\ds ▾$/u);
    expect(one.some((r) => r.includes('Read a.ts'))).toBe(true);
    const all = rowsOf({ details: true });
    expect(all.some((r) => r.includes('Read a.ts'))).toBe(true);
    expect(all.some((r) => r.includes('Read c.ts'))).toBe(true);
    // …and a press folds one back even with every detail on.
    expect(rowsOf({ details: true, folds: { [`${TASK}:look:r1`]: false } }).some((r) => r.includes('Read a.ts'))).toBe(false);
  });
});

/** The tester's closing report as the runner says it (the drive's row 8): one chunk a line, nothing between
 *  them. Twenty of these drew as twenty folds of `▸ ✓ 0 calls · 0 ms — <fragment>`, cut inside code and inside
 *  markdown, and the one screen that says what a worker decided was unreadable. */
const REPORT = [
  'I removed the pin on `remove`.\n',
  'The helper is one expression (`(id) => store.remove(id)`, matching `finish`).\n',
  '**Note:** I deliberately do **not** pin what remove takes.\n',
  'Tests: 15 passed, 0 failed.\n',
  'Committed on `briefy/task-58`.',
];

describe('a worker’s prose (the drive’s row 8)', () => {
  const reported = [...started, ...call('r1', 'src/store.ts'), ...REPORT.map(said)];
  const rows = (): readonly string[] => streamPane(paneInputOf({ events: reported, taskId: TASK, at, windowTokens: 200_000, to: 120 })).rows.map(text);

  it('is one note, whatever it was said in — not a turn per line', () => {
    const seen = paneInputOf({ events: reported, taskId: TASK, at, windowTokens: 1, to: 120 }).watched.calls[TASK] ?? [];
    expect(seen.filter((s) => s.verb === '')).toHaveLength(1);
    expect(turnsOf(seen)).toEqual([{ from: 0, to: 2 }]);
    expect(rows().filter((r) => r.includes('0 calls'))).toEqual([]);
  });

  // Changed on purpose (the owner, 2026-10-22: "the bare `.cursor/rules` file" showed its backticks): the worker's words
  // are laid out as the chat's reply is — a code span and bold drawn as what they mark, never with their marks — and
  // still keep every line the worker wrote, cutting nothing it did not cut.
  it('keeps every line whole, and cuts nothing the worker did not cut', () => {
    const drawn = rows();
    const shown = REPORT.map((line) => line.trimEnd().replace(/\*\*|`/gu, ''));
    expect(drawn.some((r) => r.includes('((id) => store.remove(id), matching finish).'))).toBe(true);
    expect(drawn.some((r) => r.includes('Note: I deliberately do not pin what remove takes.'))).toBe(true);
    expect(drawn.some((r) => r.endsWith('Committed on briefy/task-58.'))).toBe(true);
    // Every line of it reaches the pane, and the first wears the dot.
    expect(drawn.filter((r) => shown.some((line) => r.endsWith(line)))).toHaveLength(REPORT.length);
    expect(drawn.some((r) => r.startsWith('⏺ I removed the pin on remove.'))).toBe(true);
    expect(drawn.join('\n')).not.toMatch(/\*\*|`/u);
  });

  it.each([120, 80, 50])('keeps all prose in order at width %i, every row inside the pane', (to) => {
    const before = 'Reading the retry tests first.\nKeeping the existing contract.';
    const between = 'Added the limiter to the retry path. Then I ran the whole suite twice to be sure it held.\nThe helper keeps its original name.';
    const list = [...started, said(before), ...read('a1', 'src/a.ts'), ...read('a2', 'src/b.ts'), said(between), ...call('e2', 'src/d.ts')];
    const drawn = streamPane(paneInputOf({ events: list, taskId: TASK, at, windowTokens: 200_000, to }));
    const prose = drawn.rows.map(text).filter((r, n) => drawn.hits[n] === null && /^(?:⏺ | {2}\S)/u.test(r) && !r.trimStart().startsWith('⎿') && !/^ {2}[+−]/u.test(r));
    expect(prose.map((r) => r.replace(/^⏺ /u, '').trim()).join(' ')).toBe([before, between].join('\n').replace(/\n/gu, ' '));
    for (const r of drawn.rows.map(text)) expect(r.length).toBeLessThanOrEqual(to);
  });
});
