// The three surfaces a command opens (pass 4 §2), as models: what each draws, that it holds inside the box and
// scrolls when it does not, and that every key it names comes from the one table that owns key spelling.
import { describe, expect, it } from 'vitest';
import { memoryScreen } from './memory-screen.js';
import { reportScreen } from './report.js';
import { barred, reading, screenOfView, aboutOf } from './opened.js';
import { eventModal } from './cockpit-event.js';
import { modalRows } from './dialog-rows.js';
import { KEY } from '../keys.js';
import { GLYPHS, RIGHT } from './parts.js';
import type { Row } from '../paint/model.js';
import { MEMORY_DEMO as MEMORY, REPORT_DEMO as REPORT } from './opened-demo.js';
import { asStamped, type Stamped } from '../../core/events.js';
import { THEMES, type Theme } from '../../core/theme.js';
import { checksPane, selectedCheck, type ChecksPane } from './checks.js';
import { canvasOf } from './canvas.js';
import { cellAt, compose, renderGrid, type Grid } from '../../engine/grid.js';
import { paintOf, paintRow } from '../paint/paint.js';
import type { Look } from '../caps.js';
import { emptyWatched, reduceWatched } from './live-worker.js';
import { verificationRead, type Verification } from '../verification.js';
import { RAN_NOTHING } from '../../core/words.js';
import { emit } from '../../engine/emit.js';
import { interpret } from '../../core/vt-fixture.js';
import type { Rect } from './layout.js';

const text = (rows: readonly Row[]): string => rows.map((r) => r.cells.map((c) => c.text).join('')).join('\n');
const widest = (rows: readonly Row[]): number => Math.max(0, ...rows.map((r) => r.cells.reduce((n, c) => n + c.text.length, 0)));

const CHECK_EVENTS: readonly Stamped[] = [1, 2].map((seq) => asStamped({
  type: 'task.verified', taskId: '44', passed: false, checks: [
    { name: 'typecheck', ok: true, evidence: 'no errors', rule: '' },
    { name: 'e2e', ok: false, evidence: '1 failed, 23 passed\nbrowser: chromium\n\n✗ opens the board\nexpected 201, got 500\nat board.test.ts:44', rule: '' },
    { name: 'host', ok: true, ungated: true, evidence: `${RAN_NOTHING}: host only`, rule: '' },
  ],
}, { seq, at: 1_234_567 + seq, repo: '/project' }));
const heldChecks = (events: readonly Stamped[]): Verification => {
  const read = verificationRead(undefined, '44', events);
  if (!read.ok) throw new Error(read.error);
  return read.value;
};
const CHECK_PANE: ChecksPane = { taskId: '44', verification: heldChecks(CHECK_EVENTS), sha: 'a1b2c3d' };
const CHECK_RECT: Rect = { x: 2, y: 1, w: 65, h: 20 };

/** The actual canvas → painter → grid path, with a visible sentinel outside the caller's interior. */
const drawnChecks = (v: ChecksPane = CHECK_PANE, o: { readonly width?: number; readonly look?: Look; readonly height?: number } = {}): Grid => {
  const rect = { ...CHECK_RECT, w: o.width ?? CHECK_RECT.w, h: o.height ?? CHECK_RECT.h };
  const canvas = canvasOf(rect.w + 4, rect.h + 2, 'raise');
  for (let y = 0; y < canvas.rows; y += 1) canvas.put(0, y, [{ ink: 't4', text: '.'.repeat(canvas.cols) }]);
  checksPane(canvas, rect, v, o.look ?? { depth: 'truecolor', theme: 'clay' });
  const plan = canvas.rowsOut().map((row) => ({ line: paintRow(row, o.look ?? { depth: 'truecolor', theme: 'clay' }), hit: null, row, bleed: true as const }));
  return compose(plan, { cols: canvas.cols, rows: canvas.rows, ground: '' });
};

const interior = (grid: Grid): readonly string[] => renderGrid(grid).slice(1, -1).map((line) => line.slice(2, -2).trimEnd());

describe('the task Checks pane', () => {
  it.each(THEMES.flatMap((theme) => [65, 34].map((width) => ({ theme, width }))))('golden $theme at $width inside columns', ({ theme, width }) => {
    const look = { depth: 'truecolor', theme } as const;
    const grid = drawnChecks(CHECK_PANE, { width, look });
    // Text and actual per-cell paint are recorded together; the sheen endpoints and status colours cannot drift.
    const selected = grid.cells.filter((cell) => cell.bold);
    const grounds = [...new Set(grid.cells.map((cell) => cell.bg))];
    expect({ rows: interior(grid), selected: selected.map((cell) => [cell.ch, cell.fg, cell.bg]), grounds }).toMatchSnapshot();
    const said = interior(grid).join('\n');
    expect(said).toContain('#44 · run 2 of 2');
    expect(said).toContain('failed at e2e · on a1b2c3d');
    expect(said).not.toMatch(/ago|minutes?|1_?234_?56/u);
    expect(said).toContain('✓ typecheck');
    expect(said).toContain('✗ e2e');
    expect(said).toContain('○ host');
    expect(said).toContain('✗ opens the board');
    expect(selected.map((cell) => cell.ch).join('')).toBe('✗e2e');
    expect(cellAt(grid, 5, 3).fg).toBe(paintOf(look, 'fail').color);
    for (let y = 0; y < grid.rows; y += 1) for (let x = 0; x < grid.cols; x += 1) {
      if (x >= 2 && x < grid.cols - 2 && y >= 1 && y < grid.rows - 1) continue;
      expect(cellAt(grid, y, x).ch, `${String(x)},${String(y)}`).toBe('.');
    }
  });

  it('retains live and replayed evidence, counts each verdict once and keeps a newer verdict over a late read', () => {
    const once = CHECK_EVENTS.reduce(reduceWatched, emptyWatched);
    const twice = CHECK_EVENTS.reduce(reduceWatched, once);
    const verification = twice.verification?.['44'];
    if (verification === undefined) throw new Error('no live verification');
    expect(verification.seqs).toEqual([1, 2]);
    expect(verification.verdict?.checks[1]?.evidence).toContain('expected 201, got 500');
    expect(interior(drawnChecks({ taskId: '44', verification })).join('\n')).toContain('#44 · 2 recorded runs');
    const old = verificationRead(verification, '44', [CHECK_EVENTS[0]]);
    expect(old.ok && old.value.verdict?.seq).toBe(2);
    expect(verificationRead(undefined, '44', [{ type: 'task.verified', checks: 'broken' }])).toEqual({ ok: false, error: 'invalid verification history' });
  });

  it.each([65, 34])('shows alternate selection, pass, no evidence, ungated, empty and read failure states at %s', (width) => {
    const passed = asStamped({ type: 'task.verified', taskId: '44', passed: true, checks: [{ name: 'lint', ok: true, evidence: '', rule: '' }] }, { seq: 3, at: 99 });
    const passRead = verificationRead(undefined, '44', [passed]);
    const held = passRead.ok ? passRead.value : undefined;
    const gateRead = verificationRead(undefined, '44', [asStamped({ type: 'task.verified', taskId: '44', passed: true, ungated: true, checks: [{ name: 'gate', ok: true, ungated: true, evidence: `${RAN_NOTHING}: no tests`, rule: '' }] }, { seq: 4, at: 100 })]);
    const ungated = gateRead.ok ? gateRead.value : undefined;
    const cases: readonly [string, ChecksPane, readonly string[]][] = [
      ['selected pass', { ...CHECK_PANE, selected: 0 }, ['no errors']],
      ['selected not run', { ...CHECK_PANE, selected: 2 }, ['ran nothing: host only']],
      ['passed', { taskId: '44', ...(held === undefined ? {} : { verification: held }) }, ['passed', 'no evidence recorded']],
      ['ungated', { taskId: '44', ...(ungated === undefined ? {} : { verification: ungated }) }, ['no project check ran', '○ gate', 'ran nothing: no tests']],
      ['empty', { taskId: '44', verification: { verdict: null, seqs: [], loaded: true } }, ['no verification recorded', 'no checks recorded']],
      ['unavailable', { taskId: '44', verification: { verdict: null, seqs: [], error: 'history unavailable' } }, ['checks unavailable', 'history unavailable']],
    ];
    for (const [name, view, words] of cases) {
      const grid = drawnChecks(view, { width });
      expect({ state: name, rows: interior(grid) }).toMatchSnapshot();
      const said = interior(grid).join('\n');
      for (const word of words) expect(said.replace(/\s+/gu, ' ')).toContain(word);
      expect(said).not.toMatch(/try again|t tell|d changes|⏎/u);
      expect(said.replace(/\s+/gu, ' ')).toContain('↑↓ check [ ] tabs esc back');
      expect(said).not.toMatch(/[│┃║▏▎▍▌]/u);
    }
    expect(selectedCheck({ ...CHECK_PANE, selected: 999 })).toBe(2);
  });

  it.each(THEMES.flatMap((theme) => [65, 34].map((width) => ({ theme, width }))))('draws inapplicable serialized checks as not run in $theme at $width', ({ theme, width }) => {
    const verification = heldChecks([asStamped({
      type: 'task.verified', taskId: '44', passed: true, ungated: true, checks: [
        { name: 'lint', ok: true, ungated: true, evidence: 'not applicable — no changed .ts file to check; the merge gate runs `echo full`', rule: '' },
        { name: 'test', ok: true, ungated: true, evidence: 'not applicable — no test of a changed .ts file to run; the merge gate runs `echo full`', rule: '' },
      ],
    }, { seq: 3, at: 100 })]);
    const look = { depth: 'truecolor', theme } as const;
    for (const selected of [0, 1]) {
      const grid = drawnChecks({ taskId: '44', verification, selected }, { width, look });
      const rows = interior(grid);
      expect(rows[1]).toBe(' no project check ran');
      expect(rows[3]).toMatch(/^ ○ lint\s+not(?: applicable —)?…$/u);
      expect(rows[4]).toMatch(/^ ○ test\s+not(?: applicable —)?…$/u);
      for (const y of [4, 5]) {
        expect(cellAt(grid, y, 3).fg).toBe(paintOf(look, 't4').color);
        expect(cellAt(grid, y, 5).fg).toBe(paintOf(look, 't1').color);
        expect(cellAt(grid, y, width).fg).toBe(paintOf(look, 't4').color);
        expect(cellAt(grid, y, width + 1).ch).toBe(' ');
      }
      expect(rows.join('\n').replace(/\s+/gu, ' ')).toContain(selected === 0 ? '○ not applicable — no changed' : '○ not applicable — no test');
    }
  });

  it.each([65, 34])('draws a check that only noted something with the note’s mark, never a pass, at %s', (width) => {
    const checks = [{ name: 'committed', ok: true, evidence: 'clean', rule: '' }, { name: 'project check', ok: true, warning: true, evidence: 'warning: no declared check ran', rule: '' }];
    const verification = heldChecks([asStamped({ type: 'task.verified', taskId: '44', passed: true, ungated: true, checks }, { seq: 3, at: 100 })]);
    const rows = interior(drawnChecks({ taskId: '44', verification, selected: 1 }, { width }));
    expect(rows.find((line) => line.includes('committed'))).toMatch(/^ ✓ committed/u);
    expect(rows.find((line) => line.includes('△ project'))).toMatch(/^ △ project check/u);
    // Briefy's own rows ran and keep their marks under a head that speaks of the project's.
    expect(rows).toContain(' no project check ran');
    const none = heldChecks([asStamped({ type: 'task.verified', taskId: '44', passed: true, checks: [] }, { seq: 4, at: 101 })]);
    expect(interior(drawnChecks({ taskId: '44', verification: none }, { width }))).toContain(' no project check ran');
    expect(rows.join('\n').replace(/\s+/gu, ' ')).toContain('△ warning: no declared check ran');
  });

  it.each([65, 34])('keeps a failed non-gate check ahead of an ungated verdict at %s', (width) => {
    const verification = heldChecks([asStamped({
      type: 'task.verified', taskId: '44', passed: false, ungated: true, checks: [
        { name: 'gate', ok: true, ungated: true, evidence: `${RAN_NOTHING}: no tests`, rule: '' },
        { name: 'committed', ok: false, evidence: '✗ uncommitted files', rule: '' },
      ],
    }, { seq: 3, at: 100 })]);
    const view = { taskId: '44', verification };
    const grid = drawnChecks(view, { width });
    expect(interior(grid)[1]).toBe(' failed at committed');
    expect(selectedCheck(view)).toBe(1);
    expect(grid.cells.filter((cell) => cell.bold).map((cell) => cell.ch).join('')).toBe('✗committed');
    expect(interior(grid).join('\n')).toContain('✗ uncommitted files');
  });

  it.each(THEMES)('paints full-width bands with 3 percent white only at truecolor, regular titles and quiet names (%s)', (theme: Theme) => {
    const at = { x: 2, y: 1, w: 65, h: 20 };
    const grid = drawnChecks(CHECK_PANE, { look: { depth: 'truecolor', theme } });
    const pickY = 5;
    const inspectY = 8;
    const grounds = theme === 'clay' ? [['#262631', '#1f1f2b'], ['#20202c', '#191925']] : [['#e9e4db', '#e8e3da'], ['#fbf8f2', '#fbf8f2']];
    for (const [i, y] of [pickY, inspectY].entries()) {
      expect([cellAt(grid, y, at.x).bg, cellAt(grid, y, at.x + at.w - 1).bg]).toEqual(grounds[i]);
      expect(cellAt(grid, y, at.x + at.w - 1).ch).toBe(' ');
    }
    expect(cellAt(grid, 1, 2).bold).toBe(false);
    expect(cellAt(grid, 4, 5).bold).toBe(false);
    // Exactly one blank row above and below this six-line evidence tail.
    expect(cellAt(grid, inspectY, at.x + 3).ch).toBe(' ');
    expect(cellAt(grid, inspectY + 7, at.x + 3).ch).toBe(' ');
    expect(cellAt(grid, inspectY + 7, at.x).bg).toBe(grounds[1]?.[0]);
    expect(cellAt(grid, inspectY + 8, at.x).bg).toBe('');
    for (const depth of ['256', '16', 'mono'] as const) {
      const flat = drawnChecks(CHECK_PANE, { look: { depth, theme } });
      expect(cellAt(flat, pickY, at.x).bg).toBe(cellAt(flat, pickY, at.x + at.w - 1).bg);
      if (depth !== '256') expect(cellAt(flat, pickY, at.x).bg).toBe('');
    }
  });

  it('emits an intact terminal frame when evidence selection changes', () => {
    const before = drawnChecks();
    const after = drawnChecks({ ...CHECK_PANE, selected: 0 });
    const size = { cols: after.cols, rows: after.rows };
    const bytes = emit({ prev: before, next: after, cursor: null, was: null, sync: false, depth: 'truecolor' });
    expect(interpret(bytes, size, before).cells).toEqual(after.cells);
  });

  it('refuses unusable input and confines long, wide and terminal-control evidence to its rect', () => {
    const canvas = canvasOf(80, 24, 'none');
    const look = { depth: 'truecolor', theme: 'clay' } as const;
    expect(() => { checksPane(canvas, CHECK_RECT, { taskId: '' }, look); }).toThrow('taskId');
    expect(() => { checksPane(canvas, { ...CHECK_RECT, w: 90 }, CHECK_PANE, look); }).toThrow('rect');
    expect(() => { checksPane(canvas, CHECK_RECT, { ...CHECK_PANE, selected: NaN }, look); }).toThrow('integer');
    expect(() => { checksPane(canvas, CHECK_RECT, { ...CHECK_PANE, sha: 'main' }, look); }).toThrow('SHA');
    expect(() => { checksPane(canvas, CHECK_RECT, { ...CHECK_PANE, taskId: 'other' }, look); }).toThrow('another task');
    const event = asStamped({ type: 'task.verified', taskId: '44', passed: false, checks: Array.from({ length: 30 }, (_, i) => ({ name: `check${String(i)}`, ok: false, evidence: `\u001b[31m${'日本語'.repeat(30)}\u001b[0m\n✗ tail ${String(i)}`, rule: '' })) }, { seq: 4, at: 0 });
    const loaded = verificationRead(undefined, '44', [event]);
    if (!loaded.ok) throw new Error(loaded.error);
    const verification: Verification = loaded.value;
    for (const width of [65, 34]) {
      const grid = drawnChecks({ taskId: '44', verification, selected: 29 }, { width, height: 16 });
      const said = interior(grid).join('\n');
      expect(said).toContain('check29');
      expect(said).toContain('✗ tail 29');
      expect(said).not.toContain('\u001b');
      expect(renderGrid(grid).every((line) => line.startsWith('..') && line.endsWith('..'))).toBe(true);
    }
  });
});


describe('the report surface', () => {
  const said = text(reportScreen(REPORT).rows);
  const flat = (rows: readonly Row[]): string => text(rows).replace(/\s+/gu, ' ');

  // The owner, 2026-10-15: a report is a developer's view read at a glance, in exactly this order.
  it('says the headline, then Changed, Proved, Needs you and Risks or follow-ups, in that order', () => {
    const at = ['#7  Retry an upload three times, then give up', 'Changed', 'Proved', 'Needs you', 'Risks or follow-ups'].map((s) => said.indexOf(s));
    expect(at.every((n) => n >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // `/open`'s whole answer, on the rows that name the task (the audit).
    expect(said).toContain('/tmp/wt/task-7');
    expect(said).toContain('briefy/task-7');
  });

  it('leaves Needs you and Risks or follow-ups out when they have nothing', () => {
    const quiet = text(reportScreen({ ...REPORT, needsAnswer: [], risks: [], findings: [] }).rows);
    expect(quiet).toContain('Proved');
    expect(quiet).not.toContain('Needs you');
    expect(quiet).not.toContain('Left open');
    expect(quiet).not.toContain('Risks or follow-ups');
    expect(text(reportScreen({ ...REPORT, needsAnswer: [] }).rows)).toContain('Risks or follow-ups');
  });

  it('draws what was left open apart from what needs you', () => {
    const rows = text(reportScreen({ ...REPORT, needsAnswer: [], openQuestions: ['Assumed port 3000.'] }).rows);
    expect([rows.includes('Needs you'), rows.includes('Left open'), rows.includes('Assumed port 3000.')]).toEqual([false, true, true]);
  });

  it('draws a changed file as one row: its path, its +a −d and a few words', () => {
    const line = said.split('\n').find((l) => l.includes('src/upload.ts') && !l.includes(':44')) ?? '';
    expect(line).toMatch(/~ src\/upload\.ts\s+\+24 −3\s+three tries, then it gives up/u);
    expect(said).toMatch(/\+ src\/upload\.test\.ts\s+\+41 −0/u);
  });

  it('proves each line with its tick and its command, the output folded behind +N ▸', () => {
    const line = said.split('\n').find((l) => l.includes('tests pass')) ?? '';
    expect(line).toContain(GLYPHS.check);
    expect(line).toContain('npm test');
    expect(line).toContain(`+3 ${GLYPHS.fold}`);
    expect(said).not.toContain('ℹ pass 318');
  });

  it('keeps the trace\'s things off the face: evidence, decisions and lessons', () => {
    for (const trace of ['ℹ tests 318', 'Backoff is fixed', 'had no test at all']) expect(said).not.toContain(trace);
  });

  it.each([120, 80, 50])('lists what every round did under the first one’s title, whole at %i columns', (width) => {
    const rounds = ['Added a compiler for the query language', 'Declared the test command in the project’s own checks file', 'Kept the parser’s error positions'];
    const rows = reportScreen({ ...REPORT, summary: rounds.join('\n') }, width).rows, said = text(rows).split('\n').map((line) => line.trim());
    const from = said.findIndex((line) => line.startsWith('What it did')), listed = said.slice(from + 1, said.indexOf('', from + 1)).join(' ');
    expect(listed).toBe(rounds.map((line) => `• ${line}`).join(' '));
    expect(widest(rows)).toBeLessThanOrEqual(width);
    expect(text(reportScreen({ ...REPORT, summary: 'Added a compiler' }, width).rows)).not.toContain('What it did');
  });

  it('draws a story summary as its one headline row, with no second sentence and no hash', () => {
    const story = 'Added a retry to the upload in 3f9a2c1d. I started by reading the route, then wrote a test, then the fix.';
    const v = text(reportScreen({ ...REPORT, summary: story }).rows);
    expect(v.split('\n')[0]?.trim()).toBe('#7  Added a retry to the upload.');
    expect(v).not.toContain('3f9a2c1d');
    expect(v).not.toContain('I started');
  });

  it('marks a criterion with no evidence as unmet, whatever it claims', () => {
    const lying = reportScreen({ ...REPORT, doneWhen: [{ criterion: 'tests pass', met: true, evidence: '' }] });
    const row = lying.rows.find((r) => text([r]).includes('tests pass'));
    expect(text([row ?? { surface: 'base', cells: [] }])).toContain(GLYPHS.cross);
  });

  // Row 13: drive2's #1 ticked the types line in a plain-JS repo, its evidence saying there are no types. The first-time
  // walk (2026-11-28): "Proved" then held only such lines — the spec's template Omission lines the request never said.
  it('leaves a line that does not apply off the face: never a tick, never under Proved', () => {
    const omission = 'Omission: WHEN the new path fails, THE SYSTEM SHALL report the error where the caller can see it';
    const moot = text(reportScreen({ ...REPORT, doneWhen: [{ criterion: 'carry a type, never `any`', met: true, evidence: 'plain JS, no static types', applies: false }, { criterion: omission, met: false, evidence: 'no new failure path', applies: false }] }).rows);
    expect(moot).not.toContain('carry a type');
    expect(moot).not.toContain('Omission:');
    expect(moot).not.toContain('Proved');
    expect(moot).not.toContain('plain JS');
    expect(said.split('\n').find((l) => l.includes('no new dependency'))).toContain(GLYPHS.cross);
  });

  // The 2026-10-16 usage accounting: the tokens by kind and model, tool calls and cache hits. Walk 3, 2026-11-28 (the
  // owner: "same for reports we dont need to show history"): the result first, the usage one row at the end; the
  // reading tab (`full`) says every line.
  it('draws the task’s usage after the result in one row, every line in the reading tab, and none when it has none', () => {
    const usage = ['3k in · 330 out · 2k cache read · 50 cache write over 3 turns', '7 tool calls over 3 turns', 'opus · 3k in · 300 out · 2k cache read · 50 cache write over 2 turns'];
    const v = { ...REPORT, cost: { ...REPORT.cost, usage, short: 'opus · 3 turns · 5k tokens, 2k of them from the cache' } };
    const face = text(reportScreen(v).rows).split('\n');
    const at = face.findIndex((l) => l.includes('usage') && l.includes('opus · 3 turns'));
    expect(at).toBeGreaterThan(face.findIndex((l) => l.includes('Risks or follow-ups')));
    expect(face.join('\n')).not.toContain('tool calls');
    const rows = text(reportScreen(v, undefined, { full: true }).rows).split('\n');
    // Each line whole, wrapped rather than cut in the middle: no token kind is lost to the modal's width.
    const drawn = rows.slice(rows.findIndex((l) => l.includes('usage') && l.includes('3k in'))).join(' ').replace(/\s+/gu, ' ');
    for (const line of usage) expect(drawn).toContain(line);
    expect(drawn).not.toContain('…');
    expect(text(reportScreen(REPORT).rows)).not.toMatch(/usage/u);
  });

  it('says a finding as a risk: how bad, its place and its whole claim', () => {
    expect(said).toMatch(/blocker src\/upload\.ts:44\s+the retry swallows the abort signal/u);
    expect(said).toContain('The abort signal is not passed through to the retry');
    expect(said).toContain('Should a cancelled upload be retried at all?');
  });

  // The 2026-09-22 drive, row 12, and the owner's 2026-10-15 pane widths: every row is laid out to the pane.
  it('holds inside the pane at every width it is drawn at, and loses no word of what wraps', () => {
    const prose = 'a question with a great many ordinary words in it '.repeat(9).trim();
    const long: typeof REPORT = {
      ...REPORT,
      changes: [{ path: `src/${'deep/'.repeat(30)}file.ts`, kind: 'modified', note: prose, added: 1200, removed: 9 }],
      doneWhen: [{ criterion: prose, met: true, command: `npx vitest run ${'x'.repeat(200)}`, evidence: 'ok' }],
      needsAnswer: [prose, 'y'.repeat(400)],
      findings: [{ path: `a/${'b/'.repeat(80)}c.ts`, line: 1, severity: 'nit', claim: prose }],
    };
    for (const w of [72, 80, 98, 120]) {
      expect(widest(reportScreen(REPORT, w).rows), String(w)).toBeLessThanOrEqual(w);
      const v = reportScreen(long, w);
      expect(widest(v.rows), String(w)).toBeLessThanOrEqual(w);
      expect(flat(v.rows), String(w)).toContain(prose);
    }
    expect(widest(reportScreen(REPORT).rows)).toBeLessThanOrEqual(RIGHT);
  });
});


describe('the memory surface', () => {
  it('lists what briefy knows and the grants under it, in one walk', () => {
    const said = text(memoryScreen(MEMORY).rows);
    expect(said).toContain('never use --no-verify');
    expect(said).toContain('the uploader is in src/upload.ts');
    // The grants section is here because `/grants` and `/revoke` fold into this modal (the audit).
    expect(said).toContain('npm test');
    expect(said).toContain('until 2026-10-11');
  });

  it('says where the row you are on came from, and only that row', () => {
    const first = text(memoryScreen({ ...MEMORY, at: 0 }).rows);
    expect(first).toContain('turn:t1 (user)');
    expect(first).not.toContain('scan (scan)');
    expect(text(memoryScreen({ ...MEMORY, at: 1 }).rows)).toContain('scan (scan)');
  });

  it('says which lines the chat does not read while it runs as you', () => {
    expect(text(memoryScreen({ ...MEMORY, notRead: ['not read while the chat runs as you: m2'] }).rows)).toContain('not read while the chat runs as you: m2');
  });

  it('keeps the bar inside the list however far past the end it is asked to go', () => {
    expect(() => memoryScreen({ ...MEMORY, at: 99 })).not.toThrow();
    expect(text(memoryScreen({ ...MEMORY, at: 99 }).rows)).toContain('npm test');
    expect(text(memoryScreen({ ...MEMORY, kept: [], grants: [], at: 0 }).rows)).toContain('nothing kept yet');
  });

  it('holds inside the box with a long rule and a long grant', () => {
    const long = memoryScreen({ ...MEMORY, kept: [{ id: 9, kind: 'rule', text: 'z'.repeat(300), source: 's', note: 'kept' }], grants: [{ id: 2, tool: 'Bash', target: 'q'.repeat(300), state: 'expired', used: 0 }] });
    expect(widest(long.rows)).toBeLessThanOrEqual(RIGHT);
  });

  // The owner, 2026-10-07: "all sentences are cut off" — a rule was its first 58 columns, "…served from dist/, T".
  it('wraps a long rule and a long grant under themselves and loses no word', () => {
    const rule = 'pass accept: WHEN the app is built and served from dist/, THEN the page loads with no console errors and every route answers';
    const target = 'CHANGES https://www.linkedin.com/in/someone/details/experience and every page under it';
    const v = memoryScreen({ ...MEMORY, kept: [...MEMORY.kept, { id: 8, kind: 'feedback', text: rule, source: 's', note: 'kept' }], grants: [{ ...(MEMORY.grants[0] ?? { id: 9, tool: 'browser', state: '', used: 0 }), target }] });
    expect(widest(v.rows)).toBeLessThanOrEqual(RIGHT);
    const flat = text(v.rows).replace(/\s+/gu, ' ');
    expect(flat).toContain(rule);
    // The grant's first line keeps the right margin for how long it holds; the words go on under it.
    expect(flat.replace(' until 2026-10-11 · used 4', '')).toContain(target);
    // Every line of a wrapped entry is that entry to the pointer, so a press on its second line takes it too.
    const at = v.rows.findIndex((r) => r.cells.map((c) => c.text).join('').includes('pass accept'));
    expect(v.walk[at]).toBe(2);
    expect(v.walk[at + 1]).toBe(2);
  });

  // The owner, 2026-10-07: `↑↓` moved the bar the keys act on, and the dialog went on drawing it on the first row.
  it('is drawn with its bar where the keys left it', () => {
    const view = { kind: 'memory' as const, memory: { ...MEMORY, at: 0 } };
    const drawnAt = (at: number): string => text(screenOfView(barred(view, { kind: 'memory', arg: '', at })).rows);
    expect(drawnAt(1)).toContain('scan (scan)');
    expect(drawnAt(1)).not.toContain('turn:t1 (user)');
    expect(barred(view, null)).toBe(view);
  });
});


describe('what the cockpit does with one', () => {
  it('draws every kind as a dialog that scrolls, titled', () => {
    for (const view of [{ kind: 'report' as const, report: REPORT }, { kind: 'memory' as const, memory: MEMORY }]) {
      const modal = eventModal(view, { wide: 76, scroll: 0 });
      expect(modal, view.kind).not.toBeNull();
      expect(modal?.scroll).toBe(0);
      expect(modal?.title).toContain(view.kind === 'report' ? 'report' : view.kind);
      expect((modal?.cells ?? []).length).toBeGreaterThan(3);
      // Its own footer is the legend; the dialog adds none — one did, and `/checks` said `esc back` twice (drive row 14).
      const said = modal === null ? '' : modalRows(modal, 76, { m: modal, from: 0 }).map((r) => r.cells.map((c) => c.text).join('')).join('\n');
      expect(said.match(/esc\s+back/gu)?.length, view.kind).toBe(1);
    }
  });

  it('opens on an empty view the moment the line is typed, so nothing waits on the socket', () => {
    for (const kind of ['report', 'memory'] as const) {
      const view = reading(kind, '7');
      expect(screenOfView(view).rows.length).toBeGreaterThan(0);
      expect(eventModal(view, { wide: 76, scroll: 0 })).not.toBeNull();
    }
  });

  it('tells one open surface from another, so the scroll is not carried between them', () => {
    expect(aboutOf({ kind: 'report', report: REPORT })).toBe('report:7');
    expect(aboutOf({ kind: 'report', report: { ...REPORT, id: '8' } })).not.toBe('report:7');
    expect(aboutOf(null)).toBe('');
  });
});

describe('the keys they name', () => {
  it('are spelled from the one table that owns key spelling, never with a caret', () => {
    for (const view of [{ kind: 'report' as const, report: REPORT }, { kind: 'memory' as const, memory: MEMORY }]) {
      const said = text(screenOfView(view).rows);
      expect(said).not.toContain('^');
    }
    expect(KEY.forget).toBe('d');
    expect(KEY.why).toBe('w');
  });
});
