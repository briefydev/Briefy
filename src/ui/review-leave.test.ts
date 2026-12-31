// T64: the review pane has a way out, says so, names the reviewer that ran, and leaving it puts the cockpit back —
// and a report over the cockpit stands in its own box. The drive (2026-09-21) pressed Esc in the
// pane and nothing moved (`input→paint 9123ms · last input key "escape"`); `q` left, to the tasks board, and the
// header named the builder's model over another model's review.
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { fakeClient } from '../evals/frame-fixture.js';
import { gridOfScreen } from '../evals/shared/screens/capture.js';
import { ok } from '../core/result.js';
import { runsOfRow } from '../core/cell.js';
import type { RowReview } from '../core/board-row.js';
import * as database from '../memory/db.js';
import { composeRow } from '../engine/grid.js';
import { routeKey } from './keymap.js';
import { createReviewer } from './review-actions.js';
import { startReview, type Review } from './review.js';
import { liveReview, NOT_REVIEWED, workerModel } from './screens/live-review.js';
import { REVIEW_KEYS, reviewScreen } from './screens/review.js';
import { canvasOf } from './screens/canvas.js';
import { cellsWide } from './paint/lay.js';
import { textOf } from './paint/model.js';
import { paintRow, surfaceBackground, surfaceSheen } from './paint/paint.js';
import { PALETTES } from './paint/palettes.js';
import type { Look } from './caps.js';
import { cockpitScreen } from './screens/cockpit.js';
import { COCKPIT_REPORT_DEMO } from './screens/cockpit-demo.js';

const HUNKS = [{ index: 0, file: 'src/a.ts', added: 1, removed: 0, at: 1, lines: ['+const a = 1;'] }];
const text = (cells: readonly { readonly text: string }[]): string => cells.map((c) => c.text).join('');
const expectReviewControls = (screen: ReturnType<typeof reviewScreen>, width: number): void => {
  const shown = screen.rows.map(textOf).join('\n');
  for (const hint of REVIEW_KEYS) expect(shown).toContain(`${hint.key} ${hint.label}`);
  for (const row of screen.rows) expect(cellsWide(row.cells)).toBeLessThanOrEqual(width);
};

describe('the review pane', () => {
  it.each(['escape', 'pageUp', 'pageDown', 'home', 'end'] as const)('hands %s to the review instead of the cockpit behind it', (flag) => {
    const key = { ...NO_KEYS, [flag]: true };
    expect(routeKey(keyContext({ input: '', key, focus: 'review' }))).toEqual([{ type: 'review-key', input: '', key }]);
  });

  it('leaves to the cockpit on Esc, the review let go', async () => {
    let held: Review | null = null;
    const focused: string[] = [];
    const { client } = fakeClient((method) => (method === 'task.hunks' ? { checkout: '/w', hunks: HUNKS, findings: [], reviewer: 'the-reviewer' } : null));
    const reviewer = createReviewer({ client, say: () => undefined, io: { handOver: () => Promise.resolve(ok(0)) }, env: {}, get: () => held, set: (r) => { held = r; }, focus: (w) => { focused.push(w); } });
    await reviewer.open('7');
    expect(held).toMatchObject({ taskId: '7', reviewer: 'the-reviewer' });
    await reviewer.onKey('', { upArrow: false, downArrow: false, escape: true });
    expect(held).toBeNull();
    expect(focused).toEqual(['review', 'input']);
  });

  it('names the uncommitted files of a change with nothing to step through', async () => {
    const said: string[] = [];
    const { client } = fakeClient((method) => (method === 'task.hunks' ? { checkout: '/w', hunks: [], findings: [], uncommitted: ['notes.md'] } : null));
    await createReviewer({ client, say: (t) => { said.push(t); }, io: { handOver: () => Promise.resolve(ok(0)) }, env: {}, get: () => null, set: () => undefined, focus: () => undefined }).open('7');
    expect(said).toEqual(['nothing changed on that branch\n1 file uncommitted in its worktree, so a merge leaves it out: notes.md']);
  });

  it('merges and takes a hunk back only on a second press of the same key', async () => {
    let held: Review | null = null;
    const said: string[] = [];
    const none = { upArrow: false, downArrow: false, escape: false };
    const two = [...HUNKS, { index: 1, file: 'src/b.ts', added: 1, removed: 0, at: 1, lines: ['+const b = 2;'] }];
    const fake = fakeClient((method) => (method === 'task.hunks' ? { checkout: '/w', hunks: two, findings: [] } : 'done'));
    const reviewer = createReviewer({ client: fake.client, say: (t) => { said.push(t); }, io: { handOver: () => Promise.resolve(ok(0)) }, env: {}, get: () => held, set: (r) => { held = r; }, focus: () => undefined });
    await reviewer.open('7');
    const calls = (method: string): number => fake.asked.filter((a) => a.method === method).length;
    await reviewer.onKey('m', none);
    expect(calls('task.merge')).toBe(0);
    expect(said.at(-1)).toBe('press m again to merge task #7 · any other key cancels');
    // On the review screen itself, which covers the room the line is said in (e163, 2026-12-11).
    const shown = (): string => (held === null ? '' : reviewScreen(liveReview({ review: held, brief: 'add a' })).rows.map((row) => text(row.cells)).join('\n'));
    expect(shown()).toContain('press m again to merge task #7');
    await reviewer.onKey('j', none);
    expect(shown()).not.toContain('press m again');
    expect(held).toMatchObject({ at: 1, armed: null });
    await reviewer.onKey('m', none);
    expect(calls('task.merge')).toBe(0);
    await reviewer.onKey('m', none);
    expect(calls('task.merge')).toBe(1);
    await reviewer.open('7');
    await reviewer.onKey('r', none);
    expect(calls('task.reject')).toBe(0);
    expect(said.at(-1)).toBe('press r again to take this hunk back · any other key cancels');
    await reviewer.onKey('k', none);
    await reviewer.onKey('r', none);
    await reviewer.onKey('r', none);
    expect(calls('task.reject')).toBe(1);
  });

  it('keeps the lines of a finding, as what its check printed', () => {
    const finding = { path: 'src/a.ts', line: 1, severity: 'must-fix' as const, claim: 'one line is missing\nIts check printed:\nexpected 2' };
    const rows = reviewScreen(liveReview({ review: startReview('7', { checkout: '', hunks: HUNKS, findings: [finding] }), brief: 'add a' })).rows.map((row) => text(row.cells).trim());
    expect(rows).toEqual(expect.arrayContaining(['one line is missing', 'Its check printed:', 'expected 2']));
  });

  it('says Esc on its footer, and names the reviewer that ran — or that none has', () => {
    const r = { ...startReview('7', { checkout: '', hunks: HUNKS, findings: [] }), reviewer: 'the-reviewer' };
    const rows = reviewScreen(liveReview({ review: r, brief: 'add a' })).rows.map((row) => text(row.cells));
    expect(rows.at(-1)).toContain('esc back');
    expect(rows[0]).toContain('the-reviewer');
    expect(liveReview({ review: { ...r, reviewer: '' }, brief: 'add a' }).model).toBe(NOT_REVIEWED);
    // The worker's model stands beside the reviewer's where it is known, and nothing where it is not.
    expect([liveReview({ review: r, brief: 'add a', worker: 'm1' }).model, liveReview({ review: r, brief: 'add a', worker: '' }).model]).toEqual(['the-reviewer · worker m1', 'the-reviewer']);
    // A task handed on has several workers, the older ones rotated: the model named is its newest worker's.
    const tree = { tasks: { '7': { workers: ['w1', 'w2'] } }, workers: { w1: { model: 'old-model' }, w2: { model: 'm2' } } };
    expect([workerModel(tree, '7'), workerModel(tree, '8')]).toEqual(['m2', '']);
    // The change's lock file, out of its hunks, is said under the head (walk 2, 2026-11-28: the review listed 11 files of 12).
    const locked = reviewScreen(liveReview({ review: { ...r, quiet: [{ file: 'package-lock.json' }] }, brief: 'add a' }), 98).rows.map((row) => text(row.cells).trimEnd());
    expect(locked).toContain(' and package-lock.json — a lock file, not shown');
    expect(rows.join('\n')).not.toContain('lock file');
  });

  it.each([46, 58, 70, 98])('keeps review facts, file counts, findings and whole controls within %i columns', (width) => {
    const r = startReview('7', { checkout: '', hunks: HUNKS.map((hunk) => ({ ...hunk, file: 'src/deeply/nested/folder/with/a/long/name/review-result.ts' })), findings: [], reviewer: 'the-reviewer' });
    const view = liveReview({ review: r, brief: 'A long task title that must not hide the saved reviewer or its findings and file counts' });
    const finding = { level: 'must-fix', by: 'the-reviewer', text: 'Keep every word of this finding visible after the terminal becomes narrow. Final finding word.' };
    const screen = reviewScreen({ ...view, files: view.files.map((file) => ({ ...file, finding })) }, width);
    const shown = screen.rows.map((row) => textOf(row)).join('\n');
    expect(shown).toContain('1 hunk · 0 must-fix · the-reviewer');
    expect(shown).toMatch(/review-result\.ts\s+\+1  −0/u);
    expect(shown.replaceAll(/\s+/gu, ' ')).toContain(finding.text);
    expectReviewControls(screen, width);
  });

  it.each([46, 58, 78, 98])('keeps a long review footer inside a small screen at %i columns', (width) => {
    const r = startReview('7', { checkout: '', hunks: HUNKS.map((hunk) => ({ ...hunk, lines: Array.from({ length: 60 }, (_, at) => `+line ${String(at)}`) })), findings: [] });
    const view = liveReview({ review: r, brief: 'A long review' });
    const screen = reviewScreen(view, width, { rows: 18, top: 1000 });
    expect(screen.rows).toHaveLength(18);
    const shown = screen.rows.map(textOf).join('\n');
    expect(shown).toContain('line 59');
    expect(shown).toContain('PgUp/PgDn scroll');
    expect(shown).toContain('Home/End ends');
    expectReviewControls(screen, width);
  });
});

const REVIEW: Review = startReview('31', {
  checkout: '/held',
  reviewer: 'the-reviewer',
  hunks: [{ index: 0, file: 'redirect.ts', at: 57, added: 1, removed: 1, lines: [' const url = input.url;', '-return redirect(url);', '+return redirect(target);'] }],
  findings: [
    { path: 'redirect.ts', line: 58, severity: 'must-fix', claim: 'Validate the redirect.\nA request can send the user to an untrusted host.' },
    { path: 'redirect.ts', line: 57, severity: 'nit', claim: 'Name the URL.\nA clearer name would explain which address is trusted.' },
    { path: 'old.ts', line: 1, severity: 'blocker', claim: 'Overruled', superseded: 'already checked' },
  ],
});
const FACT: RowReview = { state: 'reviewed', blocking: 1, other: 1, confidence: 0.8, upTo: 'a81b2c3' };
const pane = (width = 65, over: { readonly fact?: RowReview; readonly review?: Review; readonly selected?: number; readonly height?: number; readonly look?: Look } = {}) =>
  liveReview({ review: over.review ?? REVIEW, row: { review: over.fact ?? FACT }, reviewedAt: 1_000, now: 361_000, selected: over.selected ?? 0 }, { x: 9, y: 4, w: width, h: over.height ?? 24 }, over.look ?? { theme: 'clay', depth: 'truecolor' });
const lines = (screen: ReturnType<typeof pane>): readonly string[] => screen.rows.map((r) => textOf(r).trimEnd());

/** The real painter and compositor, placed beside the chat's region in a terminal-sized canvas. */
const drawnFrame = (screen: ReturnType<typeof pane>, look: Look, size: { readonly cols: number; readonly rows: number; readonly dimmed?: boolean }) => {
  const { cols, rows, dimmed = false } = size;
  const width = cellsWide(screen.rows[0]?.cells ?? []);
  const x = cols - width - 1;
  const canvas = canvasOf(cols, rows, 'none');
  screen.rows.forEach((r, at) => {
    canvas.ground({ x, y: at + 1, w: width, h: 1 }, r.surface);
    canvas.put(x, at + 1, r.cells, width);
  });
  const frame = gridOfScreen({ ...screen, rows: canvas.rowsOut().map((r) => dimmed ? { ...r, surface: 'dim' } : r) }, { cols, rows, look });
  return {
    terminal: frame.map((r) => r.map((cell) => cell.ch).join('').trimEnd()),
    paint: frame.slice(1, screen.rows.length + 1).map((r) => runsOfRow(r.slice(x, x + width)).map((s) => `[${s.fg},${s.bg},${s.bold ? 'bold' : 'regular'}]${s.text}`).join('')),
  };
};

describe('the Review tab inside its supplied interior', () => {
  it.each([
    ['clay', 65], ['clay', 34], ['paper', 65], ['paper', 34],
  ] as const)('%s at %i columns has a golden resolved frame', (theme, width) => {
    const look = { theme, depth: 'truecolor' } as const;
    const [cols, rows] = width === 65 ? [120, 40] : [80, 24];
    const terminal = { cols, rows };
    const height = rows - 2;
    const screen = pane(width, { look, height });
    const empty = { ...REVIEW, findings: [] };
    expect({
      size: `${String(cols)}x${String(rows)}, ${String(width)} columns inside`,
      blocking: drawnFrame(screen, look, terminal),
      advisory: drawnFrame(pane(width, { look, height, selected: 1 }), look, terminal),
      dimmed: drawnFrame(screen, look, { ...terminal, dimmed: true }),
      ready: drawnFrame(pane(width, { look, height, review: empty, fact: { ...FACT, blocking: 0, other: 0 } }), look, terminal),
      failed: drawnFrame(pane(width, { look, height, review: empty, fact: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' } }), look, terminal),
      absent: drawnFrame(pane(width, { look, height, review: empty, fact: { state: 'none', blocking: 0, other: 0, confidence: null, upTo: '' } }), look, terminal),
      unloaded: drawnFrame(pane(width, { look, height, review: empty, fact: { ...FACT, blocking: 2 } }), look, terminal),
    }).toMatchSnapshot();
    expect(screen.rows.every((r) => cellsWide(r.cells) === width)).toBe(true);
    expect(lines(screen)[0]).toBe(' #31 · reviewed 6 min ago');
    expect(lines(screen)).toContain(' Blocking 1');
    expect(lines(screen)).toContain(' Advisory 1');
    expect(lines(screen).join('\n')).not.toContain('Overruled');
    const selected = screen.rows.find((r) => r.surface === 'pick');
    expect(selected === undefined ? '' : textOf(selected).trimEnd()).toMatch(/^ ○ .*redirect\.ts:58$/u);
    const code = screen.rows.filter((r) => r.surface === 'inspect').map((r) => r.cells.filter((c) => c.ink === 't3').map((c) => c.text).join('')).join(' ').replaceAll(/\s+/gu, ' ');
    expect(code).toContain('redirect.ts:58');
    expect(code).toContain('return redirect(target);');
    // One row at either width (2026-11-26): the narrow pane sets its keys closer, as the board's own foot does.
    expect(lines(screen).at(-1)).toBe(width === 65 ? ' ↑↓ finding    [ ] tabs    esc back' : ' ↑↓ finding  [ ] tabs  esc back');
    expect(lines(screen).join('\n')).not.toMatch(/fix all|fix with the worker|dismiss|⏎/u);
  });

  it.each([
    [{ ...FACT, blocking: 0 }, 'Ready', 'ok'],
    [FACT, 'Blocked', 'fail'],
    [{ ...FACT, state: 'failed' }, 'Not reviewed', 'fail'],
    [{ ...FACT, state: 'none', confidence: null, upTo: '' }, 'Not reviewed', 't3'],
  ] as const)('takes the verdict from the row: %s', (fact, word, ink) => {
    const screen = pane(65, { fact });
    expect(screen.rows.flatMap((r) => r.cells).filter((c) => c.text === word).map((c) => c.ink)).toEqual([ink]);
  });

  it.each([
    [1, 'high'], [0.8, 'high'], [0.799, 'medium'], [0.5, 'medium'], [0.499, 'low'], [0, 'low'], [null, ''],
  ] as const)('renders confidence %s at its boundary', (confidence, word) => {
    const shown = lines(pane(65, { fact: { ...FACT, confidence } })).join('\n');
    if (word === '') expect(shown).not.toContain('confidence');
    else expect(shown).toContain(`${word} confidence`);
    expect(shown).toContain('up to a81b2c3');
  });

  it('renders an explicit empty state and no invented review, confidence or revision', () => {
    const screen = liveReview({ review: { ...REVIEW, findings: [] }, now: 361_000 }, { x: 0, y: 0, w: 34, h: 24 }, { theme: 'clay', depth: 'truecolor' });
    expect(lines(screen)).toContain(' Not reviewed');
    expect(lines(screen)).toContain(' Blocking 0');
    expect(lines(screen)).toContain(' Advisory 0');
    expect(lines(screen)).toContain(' No findings to show');
    expect(lines(screen).join('\n')).not.toMatch(/confidence|up to|reviewed .*ago/u);
    expect(screen.rows.filter((r) => r.surface === 'inspect' || r.surface === 'pick')).toEqual([]);
  });

  it.each([
    ['empty', []],
    ['stale', REVIEW.findings.filter((f) => f.severity === 'must-fix')],
  ] as const)('takes both lane counts from the row with a %s body', (_, findings) => {
    const screen = pane(65, { fact: { ...FACT, blocking: 2 }, review: { ...REVIEW, findings } });
    expect(lines(screen)[1]).toContain('Blocked');
    expect(lines(screen)).toContain(' Blocking 2');
    expect(lines(screen)).toContain(' Advisory 1');
    if (findings.length === 0) {
      expect(lines(screen)).toContain(' Finding details not held');
      expect(lines(screen)).not.toContain(' No findings to show');
    }
  });

  it('uses the held review timestamp, omitting age when it is unknown or the review failed', () => {
    const rect = { x: 0, y: 0, w: 65, h: 24 };
    const look = { theme: 'clay', depth: 'truecolor' } as const;
    const row = { review: FACT, updatedAt: 360_000 };
    expect(lines(liveReview({ review: REVIEW, row, reviewedAt: 1_000, now: 361_000 }, rect, look))[0]).toBe(' #31 · reviewed 6 min ago');
    expect(lines(liveReview({ review: REVIEW, row, now: 361_000 }, rect, look))[0]).toBe(' #31');
    expect(lines(pane(65, { fact: { ...FACT, state: 'failed' } }))[0]).toBe(' #31');
  });

  it('orders blocker and must-fix together, leaves superseded out, and inspects the selected advisory', () => {
    const review = { ...REVIEW, findings: [...REVIEW.findings, { path: 'guard.ts', line: 1, severity: 'blocker', claim: 'Keep the guard.' }] };
    const screen = pane(65, { review, selected: 2, fact: { ...FACT, blocking: 2 } });
    expect(lines(screen)).toContain(' Blocking 2');
    expect(lines(screen)).toContain(' Advisory 1');
    expect(screen.rows.filter((r) => r.surface === 'pick').map(textOf).map((t) => t.trimEnd())).toEqual([expect.stringMatching(/^ ○ Name the URL.*redirect\.ts:57$/u)]);
    const detail = screen.rows.filter((r) => r.surface === 'inspect');
    expect(detail.map(textOf).map((t) => t.trimEnd())[1]).toMatch(/^ {3}Name the URL\.\s+advisory$/u);
    expect(detail.map(textOf).join('\n')).not.toContain('○');
    expect(detail.flatMap((r) => r.cells).filter((c) => c.ink === 't1').map((c) => ({ text: c.text, bold: c.paint?.bold }))).toEqual([{ text: 'Name the URL.', bold: true }]);
    expect(detail.flatMap((r) => r.cells).filter((c) => c.ink === 'prose').map((c) => c.text).join('')).toBe('A clearer name would explain which address is trusted.');
    expect(textOf(detail[0] ?? { surface: 'none', cells: [] }).trim()).toBe('');
    expect(textOf(detail.at(-1) ?? { surface: 'none', cells: [] }).trim()).toBe('');
  });

  it('says what settled a must-fix where its severity or its lane stood', () => {
    const must = { path: 'redirect.ts', line: 58, severity: 'must-fix', claim: 'Validate the redirect.' };
    const level = (finding: Review['findings'][number]): string | undefined => liveReview({ review: { ...REVIEW, findings: [finding] }, brief: '' }).files.find((f) => f.open)?.finding?.level;
    const fixed = { ...must, severity: 'nit', fixed: must.claim };
    expect([level(must), level({ ...must, superseded: 'meant' }), level(fixed)]).toEqual(['must-fix', 'set aside', 'fixed']);
    const head = (finding: Review['findings'][number]): readonly (string | undefined)[] => {
      const drawn = reviewScreen(liveReview({ review: { ...REVIEW, findings: [finding] }, brief: '' })).rows.find((r) => textOf(r).trimEnd().endsWith('  reviewer'));
      return [drawn === undefined ? undefined : textOf(drawn).trim(), drawn?.surface];
    };
    expect([head(must), head({ ...must, superseded: 'meant' }), head(fixed)]).toEqual([['⚠ must-fix  reviewer', 'bad'], ['set aside  reviewer', 'base'], ['✓ fixed  reviewer', 'base']]);
    const detail = (finding: Review['findings'][number]): string => lines(pane(65, { review: { ...REVIEW, findings: [finding] } })).filter((l) => l.includes('Validate the redirect.')).join('\n');
    expect([detail(must), detail(fixed)]).toEqual([expect.stringMatching(/ blocking$/mu), expect.stringMatching(/ fixed$/mu)]);
  });

  it.each([
    ['clay', 65], ['clay', 34], ['paper', 65], ['paper', 34],
  ] as const)('uses shared full-width bands that dim behind overlays in %s at %i columns', (theme, width) => {
    for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
      const look = { theme, depth };
      const ramp = surfaceSheen('pick', width, look);
      const screen = pane(width, { look });
      const bands = screen.rows.filter((r) => r.surface === 'pick' || r.surface === 'inspect');
      expect(bands.map((r) => r.surface)).toContain('pick');
      expect(bands.map((r) => r.surface)).toContain('inspect');
      for (const r of bands) {
        const cells = composeRow(paintRow(r, look), width, '', 0);
        if (depth === 'truecolor') {
          expect(surfaceSheen('pick', width, look)).toBe(ramp);
          const left = { clay: { pick: '#262631', inspect: '#20202c' }, paper: { pick: '#e9e4db', inspect: '#fbf8f2' } };
          expect(cells[0]?.bg).toBe(left[theme][r.surface === 'pick' ? 'pick' : 'inspect']);
          expect(cells.at(-1)?.bg).toBe(surfaceBackground(r.surface, look));
          cells.slice(1).forEach((cell, at) => {
            [1, 3, 5].forEach((channel) => {
              expect(parseInt(cell.bg.slice(channel, channel + 2), 16)).toBeLessThanOrEqual(parseInt((cells[at]?.bg ?? '').slice(channel, channel + 2), 16));
            });
          });
        } else expect(cells.map((c) => c.bg)).toEqual(Array<string>(width).fill(surfaceBackground(r.surface, look) ?? ''));
        const dimmed = composeRow(paintRow({ ...r, surface: 'dim' }, look), width, '', 0);
        expect(dimmed.map((c) => c.bg)).toEqual(Array<string>(width).fill(''));
        if (depth === 'truecolor' || depth === '256') expect(dimmed.map((c) => c.fg)).toEqual(Array<string>(width).fill(PALETTES[theme].dimmed));
      }
      expect(lines(screen).join('')).not.toMatch(/[│┃▌▐]/u);
    }
  });

  it('keeps both lane counts and the selected finding visible in a crowded narrow pane', () => {
    const review = { ...REVIEW, findings: [
      ...Array.from({ length: 30 }, (_, n) => ({ path: `guard-${String(n)}.ts`, line: n + 1, severity: 'blocker', claim: `Keep guard ${String(n)}.` })),
      ...REVIEW.findings,
    ] };
    const screen = pane(34, { review, selected: 31, height: 22, fact: { ...FACT, blocking: 31 } });
    expect(lines(screen)).toContain(' Blocking 31');
    expect(lines(screen)).toContain(' Advisory 1');
    expect(screen.rows.filter((r) => r.surface === 'pick').map(textOf).map((s) => s.trimEnd())).toEqual([' ○ Name the URL.   redirect.ts:57']);
    expect(lines(screen).join('\n')).toContain('advisory');
    // Its keys on one row (2026-11-26): `esc back` had a row of its own under the other two.
    expect(lines(screen).at(-1)).toBe(' ↑↓ finding  [ ] tabs  esc back');
  });

  it('says a finding with no file or line is about the whole change', () => {
    const review = { ...REVIEW, hunks: [], findings: [{ path: '', line: 0, severity: 'must-fix', claim: 'It misses the ask.' }] };
    const screen = pane(60, { review, height: 22 });
    expect(screen.rows.filter((r) => r.surface === 'pick').map(textOf).join('')).toMatch(/It misses the ask\. +the whole change/u);
    const detail = screen.rows.filter((r) => r.surface === 'inspect').map(textOf).join(' ');
    expect(detail).toContain('the whole change');
    expect(detail).not.toContain('Code not in this diff');
  });

  it('bounds long prose, marks truncation and says when the selected code is not held', () => {
    const review = { ...REVIEW, hunks: [], findings: [{ path: 'redirect.ts', line: 58, severity: 'must-fix', claim: `Validate the redirect.\n${'Only trusted hosts should receive the request. '.repeat(40)}` }] };
    const screen = pane(34, { review, height: 22 });
    const detail = screen.rows.filter((r) => r.surface === 'inspect');
    expect(detail.flatMap((r) => r.cells).filter((c) => c.ink === 'prose').map((c) => c.text).join('')).toMatch(/^Only trusted hosts.*…$/u);
    expect(detail.map(textOf).join(' ').replaceAll(/\s+/gu, ' ')).toContain('Code not in this diff');
    expect(detail.map(textOf).at(-1)?.trim()).toBe('');
    expect(screen.rows).toHaveLength(22);
  });

  it('fits translated, small and zero rectangles without painting their neighbours', () => {
    const review = { ...REVIEW, findings: [{ path: '路径/redirect.ts', line: 58, severity: 'must-fix', claim: '检查重定向。\nOnly trusted hosts should receive this request.' }] };
    for (const width of [0, 1, 8, 34, 65]) {
      for (const height of [0, 1, 3, 8, 22]) {
        const screen = pane(width, { height, review });
        expect(screen.rows).toHaveLength(height);
        expect(screen.rows.map((r) => cellsWide(r.cells))).toEqual(Array<number>(height).fill(width));
      }
      const rect = { x: 9, y: 4, w: width, h: 8 };
      const screen = pane(width, { height: rect.h });
      const canvas = canvasOf(80, 16, 'none');
      canvas.put(0, 3, [{ ink: 't2', text: 'untouched' }]);
      screen.rows.forEach((r, at) => { canvas.put(rect.x, rect.y + at, r.cells, rect.w); });
      expect(textOf(canvas.rowsOut()[3] ?? { surface: 'none', cells: [] }).trimEnd()).toBe('untouched');
      expect(canvas.rowsOut().slice(4, 12).map((r) => textOf(r).slice(0, 9))).toEqual(Array<string>(8).fill(' '.repeat(9)));
    }
    expect(pane(34, { height: 0 }).rows).toEqual([]);
  });

  it('draws successive selections with no fetch, git process, file read or store read', () => {
    const probes = [
      vi.spyOn(globalThis, 'fetch'), vi.spyOn(childProcess, 'spawn'),
      vi.spyOn(childProcess, 'spawnSync'), vi.spyOn(childProcess, 'exec'), vi.spyOn(childProcess, 'execSync'),
      vi.spyOn(childProcess, 'execFile'), vi.spyOn(childProcess, 'execFileSync'),
      vi.spyOn(fs, 'readFileSync'), vi.spyOn(fs, 'readFile'), vi.spyOn(fs.promises, 'readFile'),
      vi.spyOn(database, 'openDb'), vi.spyOn(database, 'openDbReading'),
    ];
    try {
      const before = lines(pane());
      const after = lines(pane(34, { selected: 1 }));
      expect(before.join('\n')).toContain('Validate the redirect.');
      expect(after.join('\n')).toContain('Name the URL.');
      expect(probes.map((probe) => probe.mock.calls.length)).toEqual(Array<number>(probes.length).fill(0));
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('a report over the cockpit', () => {
  // T64 row 1 found the panes' own text on the report's rows either side of it (`▸ ✕ 6`, the diff's `+101`),
  // read as the report's. A border on all four sides is what says where the report ends (2026-09-25).
  it('stands in its own box, so no pane text reads as its own', () => {
    const rows = cockpitScreen(COCKPIT_REPORT_DEMO).rows.map((row) => text(row.cells));
    const top = rows.findIndex((r) => r.includes('╭─ report'));
    const from = rows[top]?.indexOf('╭') ?? -1;
    const to = rows[top]?.indexOf('╮') ?? -1;
    const bottom = rows.findIndex((r, i) => i > top && r[from] === '╰');
    expect(top).toBeGreaterThan(0);
    expect(bottom).toBeGreaterThan(top);
    for (const r of rows.slice(top + 1, bottom)) {
      expect(r[from], r).toBe('│');
      expect('│▐', r).toContain(r[to]);
    }
  });
});
