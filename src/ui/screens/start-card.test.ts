// S205, the owner's screenshot 21:39: a queued or starting task's pane said `nothing yet` for the 24 s a start takes
// on average, while its line, its wait and its spec were all known. The pane draws the start card instead, until
// the worker's first call. Each case fails on the pane as it was: one `nothing yet` row.
import { describe, expect, it } from 'vitest';
import { asStamped, type Stamped } from '../../core/events.js';
import { SPEC_ROW, STARTING_ROW, startingRow } from '../../core/words.js';
import { paneOnWorker, rowTexts } from '../../evals/frame-fixture.js';
import { parseSpec, withSpec } from '../../harness/spec.js';
import { WARMING } from '../../workers/pool.js';
import { cockpitFrom } from './cockpit-live.js';
import { cockpitScreen } from './cockpit.js';
import { startsOf } from './start-watch.js';

const TASK = '205';
const t0 = 1_757_000_000_000;
const ev = (e: Parameters<typeof asStamped>[0], seq: number, at: number): Stamped => asStamped(e, { seq, at: t0 + at, repo: '' });
const alert = (detail: string, seq: number, at: number): Stamped => ev({ type: 'task.alert', taskId: TASK, kind: 'no-start', detail }, seq, at);

const LINE = 'put the limiter on the retry path';
const CREATED = ev({ type: 'task.created', taskId: TASK, brief: LINE, compiled: null }, 1, 0);
const QUEUED = alert('queued · next · this machine holds 2', 2, 120);
const SLOT = alert(STARTING_ROW, 3, 9_000);
const SIZING = alert(`${SPEC_ROW} · sizing`, 4, 9_050);
const WRITING = alert(`${SPEC_ROW} · writing`, 5, 10_400);
const SPEC = parseSpec('Spec:\nSize: small\nAccept: WHEN a retry is made, THE SYSTEM SHALL wait for the limiter first');
if (SPEC === null) throw new Error('no spec');
const COMPILED = ev({ type: 'task.compiled', taskId: TASK, acceptance: 1, assumed: 0, asked: 0, size: 'small', lessons: [], brief: withSpec(LINE, SPEC) }, 6, 21_000);
const WARM = alert(WARMING, 7, 21_050);
const STARTED = ev({ type: 'task.started', taskId: TASK, workerId: 'w-1', adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false }, 8, 24_500);
const TOOL = ev({ type: 'worker.tool', id: 'tu1', taskId: TASK, workerId: 'w-1', name: 'Bash', input: { command: 'npm run check' }, parent: null }, 9, 27_000);

/** The task's pane, row by row, as the cockpit lays it out at `now` ms after filing. */
const paneRows = (events: readonly Stamped[], now: number): readonly string[] =>
  cockpitFrom(paneOnWorker({ events, taskId: TASK, now: t0 + now }))
    .panes.filter((pane) => pane.title === `#${TASK}`)
    .flatMap((pane) => pane.lines.slice(0, pane.lines.length).map((line) => line.map((cell) => cell.text).join('').trimEnd()));

type Size = { readonly columns: number; readonly rows: number };
/** The task's pane as the real frame draws it at `size`, scrolled `back`: the rows inside its box, its bar and its
 *  status row among them, and the screen row its box opens on. */
const drawnPane = (events: readonly Stamped[], o: { readonly now: number; readonly size: Size; readonly back?: number }): { readonly at: number; readonly rows: readonly string[] } => {
  const f = paneOnWorker({ events, taskId: TASK, now: t0 + o.now, ...(o.back === undefined ? {} : { back: o.back }) });
  const screen = rowTexts(cockpitScreen(cockpitFrom({ ...f, size: o.size })));
  const at = screen.findIndex((row) => row.includes(`┌ #${TASK} `));
  const head = screen[at] ?? '';
  const from = head.indexOf(`┌ #${TASK} `);
  const to = head.indexOf('┐', from);
  const below = screen.slice(at + 1);
  const end = below.findIndex((row) => row[from] === '└');
  return { at, rows: below.slice(0, end).map((row) => row.slice(from + 1, to).trimEnd()) };
};
const SMALL: Size = { columns: 80, rows: 24 };
const OWNER: Size = { columns: 120, rows: 40 };

describe('a task’s pane before its worker’s first call (S205)', () => {
  it('draws its line and its steps, the queue’s rank and why under it, and never `nothing yet`', () => {
    const rows = paneRows([CREATED, QUEUED], 4_000);
    expect(rows.join('\n')).not.toContain('nothing yet');
    expect(rows[0]?.trim()).toBe(LINE);
    expect(rows.find((r) => r.includes('filed'))).toMatch(/✓ filed +120 ms$/u);
    expect(rows.find((r) => r.includes('queued'))).toMatch(/● queued +3s$/u);
    expect(rows).toContain('   next · this machine holds 2');
    // The steps still to come are named, with no clock.
    expect(rows.find((r) => r.includes('worker starting'))?.trim()).toBe('worker starting');
  });

  it('says each part of the spec as it happens, under `writing its spec`', () => {
    const rows = paneRows([CREATED, QUEUED, SLOT, SIZING, WRITING], 14_000);
    const at = rows.findIndex((r) => r.includes('writing its spec'));
    // Its clock runs from the first part said, 4.95 s before.
    expect(rows[at]).toMatch(/● writing its spec +4s$/u);
    expect(rows[at + 1]?.trim()).toBe('sizing · writing');
    // The queue's step is over, and took until the spec began: 120 ms to 9.05 s.
    expect(rows.find((r) => r.includes('queued'))).toMatch(/✓ queued +8\.9s$/u);
  });

  it('lists the spec’s acceptance lines the moment it is written, with the worker starting', () => {
    const rows = paneRows([CREATED, QUEUED, SLOT, SIZING, WRITING, COMPILED, WARM], 23_000);
    expect(rows.find((r) => r.includes('worker starting'))).toMatch(/● worker starting +1s$/u);
    const accept = rows.findIndex((r) => r.trim() === 'accept');
    expect(accept).toBeGreaterThan(0);
    expect(rows[accept + 1]?.trim()).toBe('· when a retry is made: wait for the limiter first');
  });

  // Walk 2, 2026-11-28: a CLI version new here is checked before the worker starts. The crew's narrow row says the step,
  // `CLI check`; the card says the whole wait under `worker starting`.
  it('says what the worker’s step waits on, in full, under it', () => {
    const proof = alert(startingRow('CLI check', 'checking Briefy’s controls on codex 0.999.0, once for this version'), 8, 21_100);
    const rows = paneRows([CREATED, QUEUED, SLOT, COMPILED, WARM, proof], 30_000);
    const at = rows.findIndex((r) => r.includes('worker starting'));
    expect(rows[at]).toMatch(/● worker starting +8s$/u);
    expect(rows.slice(at + 1, at + 3).map((r) => r.trim()).join(' ')).toBe('checking Briefy’s controls on codex 0.999.0, once for this version');
  });

  // 2026-11-27, live: a review's pane opened on its reviewer's prompt, three steps it never takes marked `skipped`, and
  // its accept lines by their second half with the reviewer's mark still on them.
  it('a review says what it reviews, the steps it took and whole accept lines: no prompt, no `skipped`, no mark', () => {
    const work = asStamped({ type: 'task.created', taskId: '204', brief: LINE, compiled: null }, { seq: 1, at: t0, repo: '' });
    const prompt = 'You are reviewing a change, not fixing it. Answer with the JSON object asked for and nothing else.\nSpec:\nAccept: WHEN this task is done, THE SYSTEM SHALL keep the limiter on the retry path\nAccept: WHEN a retry is made, THE SYSTEM SHALL wait for the limiter first [worker’s own line]';
    const review = ev({ type: 'task.created', taskId: TASK, brief: prompt, compiled: null, reviewOf: '204', mode: 'review' }, 2, 0);
    const rows = paneRows([work, review, STARTED], 26_000);
    expect(rows.find((r) => r.trim() !== '')?.trim()).toBe(`Review · ${LINE}`);
    expect(rows.filter((r) => /skipped|You are reviewing|worker’s own line/u.test(r))).toEqual([]);
    expect(rows.filter((r) => r.includes('first step'))).toHaveLength(1);
    const accept = rows.findIndex((r) => r.trim() === 'accept');
    expect(rows.slice(accept + 1, accept + 3).map((r) => r.trim())).toEqual(['· keep the limiter on the retry path', '· when a retry is made: wait for the limiter first']);
  });

  it('gives way to the worker’s first call', () => {
    expect(paneRows([CREATED, QUEUED, SLOT, COMPILED, WARM, STARTED], 25_500).find((r) => r.includes('first step'))).toMatch(/● first step +1s$/u);
    const rows = paneRows([CREATED, QUEUED, SLOT, COMPILED, WARM, STARTED, TOOL], 28_000).join('\n');
    expect(rows).toContain('Running checks ▸');
    expect(rows).not.toContain('first step');
  });
});

describe('the start card as the real frame draws it (S205, the review of task #693)', () => {
  // At 80x24 the task pane is 29 columns and 11 field rows — one more since the composer gave up the blank row under its
  // status line (2026-11-26): the card overflows, and opens at its live end.
  // The queue's why is wrapped whole, as every step's detail is (walk 2, 2026-11-28), and the card opens a row further on.
  it('at 80x24, queued: opens at its end, the queue’s why whole under its step', () => {
    expect(drawnPane([CREATED, QUEUED], { now: 4_000, size: SMALL })).toEqual({
      at: 1,
      rows: [
        '',
        '',
        '  ✓ filed              120 ms',
        '  ● queued                 3s',
        '    next · this machine holds',
        '    2',
        '    writing its spec',
        '    worker starting',
        '    first step',
        '',
        '  put the limiter on the',
        '  retry path',
        ' queued · next · this machine',
      ],
    });
  });

  it('at 80x24, writing its spec: the step and its parts fit the narrow pane with the clock', () => {
    const { rows } = drawnPane([CREATED, QUEUED, SLOT, SIZING, WRITING], { now: 14_000, size: SMALL });
    expect(rows.slice(4, 7)).toEqual(['  ✓ queued               8.9s', '  ● writing its spec       4s', '    sizing · writing']);
  });

  it('at 80x24, worker starting: the acceptance lines are at the end it opens on', () => {
    const { rows } = drawnPane([CREATED, QUEUED, SLOT, SIZING, WRITING, COMPILED, WARM], { now: 23_000, size: SMALL });
    expect(rows.slice(1, 3)).toEqual(['  ✓ writing its spec    12.0s', '  ● worker starting        1s']);
    expect(rows.slice(-5)).toEqual(['  accept', '  · when a retry is made:', '    wait for the limiter', '    first', ' starting · warming a worker']);
  });

  it('at 80x24, first step: a skipped spec’s row is clipped short of the bar', () => {
    const { rows } = drawnPane([CREATED, QUEUED, SLOT, COMPILED, WARM, STARTED], { now: 25_500, size: SMALL });
    expect(rows.slice(1, 4)).toEqual(['    writing its spec ·…', '  ✓ worker starting      3.5s', '  ● first step             1s']);
  });

  it('at 80x24, scrolled back on the card, shows its line, and the first output lands on the same rows', () => {
    const card = drawnPane([CREATED, QUEUED, SLOT, COMPILED, WARM, STARTED], { now: 25_500, size: SMALL, back: 99 });
    // Wheeled to its head, as the timeline is wheeled to its oldest call.
    expect(card.rows[1]).toBe('  put the limiter on the…');
    const first = drawnPane([CREATED, QUEUED, SLOT, COMPILED, WARM, STARTED, TOOL], { now: 28_000, size: SMALL, back: 99 });
    // The brief takes the card's line, as the pane's first message (the design, 2026-10-22); the call comes under it,
    // its dot blinking while it runs.
    expect(first.rows[1]).toMatch(/^ {2}❯ put the limiter +▸ brief/u);
    expect(first.rows.some((r) => /^ [⏺ ] Running checks ▸ +1s$/u.test(r))).toBe(true);
    expect([first.at, first.rows.length]).toEqual([card.at, card.rows.length]);
  });

  it('at the owner’s 120x40, fits from its line down, with no bar, accept lines and all', () => {
    const { rows } = drawnPane([CREATED, QUEUED, SLOT, SIZING, WRITING, COMPILED, WARM], { now: 23_000, size: OWNER });
    expect(rows[1]).toBe(`  ${LINE}`);
    expect(rows.join('\n')).not.toContain('│');
    const shown = rows.filter((r) => r !== '');
    expect(shown.slice(-3)).toEqual(['  accept', '  · when a retry is made: wait for the limiter first', ' starting · warming a worker']);
    const first = drawnPane([CREATED, QUEUED, SLOT, COMPILED, WARM, STARTED, TOOL], { now: 28_000, size: OWNER });
    expect(first.rows[1]).toMatch(/^ {2}❯ put the limiter on the retry path +▸ brief/u);
    expect(first.rows.some((r) => /^ [⏺ ] Running checks ▸ +1s$/u.test(r))).toBe(true);
    expect(first.rows.length).toBe(rows.length);
  });
});

describe('what a client keeps of a start', () => {
  it('is the same object for an event that says nothing of one, so a memoised frame holds', () => {
    const starts = startsOf({}, CREATED);
    expect(startsOf(starts, TOOL)).toBe(starts);
    expect(startsOf(starts, ev({ type: 'task.alert', taskId: TASK, kind: 'model-mismatch', detail: 'x' }, 10, 1))).toBe(starts);
    expect(startsOf(starts, QUEUED)).not.toBe(starts);
  });

  it('keeps each step at the first moment it was said', () => {
    const again = alert(`${SPEC_ROW} · sizing`, 12, 15_000);
    const start = [CREATED, QUEUED, SLOT, SIZING, WRITING, again].reduce(startsOf, {})[TASK];
    expect(start?.spec).toBe(t0 + 9_050);
    expect(start?.phases).toEqual({ sizing: t0 + 9_050, writing: t0 + 10_400 });
    expect(start?.queued).toBe(t0 + 120);
    expect(start?.why).toBe('next · this machine holds 2');
  });
});
