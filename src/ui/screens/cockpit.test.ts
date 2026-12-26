import { describe, expect, it, vi } from 'vitest';
import { canvasOf, type Mark } from './canvas.js';
import { halfRowsAt, markOf, pitchOf, REPOS_HALF, WORKERS_HALF, sidebarRows, type Repo, type Sidebar, type Worker } from './cockpit-sidebar.js';
import { LIP } from './sidebar-lift.js';
import { NEW_TAB_HIT, tabColumnsOf, tabRows, type Tab, type TabBar } from './cockpit-tabs.js';
import { drawPane, inDirection, paneRects, type Node } from './cockpit-panes.js';
import { cockpitScreen, isCockpit, workPaneSize, COCKPIT_COLUMNS, COCKPIT_ROWS, type Diff, type Header, type Menu, type Modal } from './cockpit.js';
import type { Note, Toast } from './dialog.js';
import { c, type Cell } from '../paint/model.js';
import { inkOf, toneOf } from '../theme.js';
import { paintOf } from '../paint/paint.js';
import { movedCell } from '../paint/moving.js';
import { COCKPIT_DEMO, COCKPIT_MOBILE_DEMO, COCKPIT_MODAL_DEMO, COCKPIT_PANES_DEMO } from './cockpit-demo.js';
import { DOCK_DEFAULT } from './cockpit-dock.js';
import { foldKey } from './diff.js';
import { layout, DEFAULT_WIDTH, MIN_WIDTH } from './layout.js';
import { screenIds, screenOf } from './index.js';
import { frameInput, rowTexts } from '../../evals/frame-fixture.js';
import { boardRow } from '../../evals/board-fixture.js';
import { gridOfScreen } from '../../evals/shared/screens/capture.js';
import { THEMES } from '../../core/theme.js';
import { emit } from '../../engine/emit.js';
import { interpret } from '../../core/vt-fixture.js';
import type { Grid } from '../../core/cell.js';
import { emptyCockpit, openingCockpit } from '../cockpit-tree.js';
import { restoreTree } from '../tree.js';
import { cockpitFrom } from './cockpit-live.js';
import { boardOf } from './board-model.js';
import { emittable } from './vendor-ink.js';
import type { FrameInput } from './frame.js';
import type { Look } from '../caps.js';
import type { ReviewHunk } from '../review.js';

const text = (rows: readonly { readonly cells: readonly { readonly text: string }[] }[], y: number): string => (rows[y]?.cells ?? []).map((c) => c.text).join('');
const resolvedCells = (grid: Grid): Grid['cells'] => grid.cells.map((cell) => ({ ...cell, fg: emittable(cell.fg), bg: emittable(cell.bg) }));

const REPOS: readonly Repo[] = [
  { name: 'alpha', branch: 'main', ahead: 2, state: 'working', selected: true, group: 'expanded' },
  { name: 'beta', branch: 'main', state: 'done' },
];
const WORKERS: readonly Worker[] = [{ host: '', repo: 'alpha', tab: '1', label: 'codex', state: 'blocked' }];
const SIDEBAR: Sidebar = { repos: REPOS, workers: WORKERS };
const RECT = { x: 0, y: 0, w: DEFAULT_WIDTH, h: 20 };

const foldedFrame = (count: number, size: { readonly cols: number; readonly rows: number }, look: Look): FrameInput => {
  const f = frameInput({ size: { columns: size.cols, rows: size.rows }, look });
  // Include a goal's plan card as well as finished tasks: the rail counts the board, not only workers.
  const questions = count === 0 ? [] : [{ questionId: 'plan', kind: 'plan' as const, text: 'plan for "ship the board"', options: ['Yes', 'No'] }];
  const tree = restoreTree([...Array.from({ length: Math.max(0, count - 1) }, (_, i) => boardRow(i, 'done')), boardRow(99, 'running')]);
  return {
    ...f,
    ui: { ...f.ui, cockpit: openingCockpit, selected: null, diffPin: 'off', motion: true },
    live: { ...f.live, tree, alive: true },
    conversation: { ...f.conversation, screen: { ...f.conversation.screen, questions } },
  };
};

/** A focused entry's lip as the sidebar draws it: its corner at column 0, half blocks to the edge, then the edge. */
const lipText = (side: 'above' | 'below', width: number): string => `${LIP[`${side}Edge`]}${LIP[side].repeat(width - 2)}│`;

describe('the sidebar', () => {
  it.each([2_000, 20_000])('lays out only entries touching its window at %i rows', (count) => {
    const repoReads: number[] = [], workerReads: number[] = [];
    const repos: Repo[] = Array.from({ length: count }, (_, i) => ({
      get name() { repoReads.push(i); return `project-${String(i)}`; },
      branch: `branch-${String(i)}`, state: 'idle', focused: i === 33,
    }));
    const workers: Worker[] = Array.from({ length: count }, (_, i) => ({
      taskId: String(i), host: '', repo: 'project', tab: String(i), state: 'working', focused: i === 33,
      get label() { workerReads.push(i); return `reading-module-${String(i)}`; },
    }));
    const rect = { ...RECT, h: 50 };
    const reposFrom = 33 * pitchOf(REPOS_HALF), workersFrom = 33 * pitchOf(WORKERS_HALF) + 1;
    const rows = sidebarRows({ repos, workers, reposFrom, workersFrom }, rect);
    const [top, bottom] = halfRowsAt(rect.h);
    expect(repoReads.length).toBeGreaterThan(0);
    expect(workerReads.length).toBeGreaterThan(0);
    expect(repoReads.length).toBeLessThanOrEqual(Math.ceil(top / pitchOf(REPOS_HALF)) + 2);
    expect(workerReads.length).toBeLessThanOrEqual(Math.ceil(bottom / pitchOf(WORKERS_HALF)) + 2);
    const drawn = rows.map((r) => r.cells.map((c) => c.text).join('')).join('\n');
    expect(drawn).toContain('branch-33');
    expect(drawn).toContain('reading-module-33');
    expect(drawn).not.toContain('project-0');
  });

  it('spends two rows on an entry and puts the tracked count on the second', () => {
    const rows = sidebarRows(SIDEBAR, RECT);
    expect(text(rows, 0)).toContain('repos');
    // a blank row follows the header, which is what the capture shows
    expect(text(rows, 2)).toContain('alpha');
    expect(text(rows, 3)).toContain('main');
    expect(text(rows, 3)).toContain('↑2');
  });

  it('stacks repos two rows apart with no row between, on the sidebar’s own ground (the owner, 2026-12-13)', () => {
    const alpha: Repo = { name: 'alpha', branch: 'main', path: '/alpha', state: 'idle' };
    const beta: Repo = { name: 'beta', branch: 'main', path: '/beta', state: 'idle' };
    const gamma: Repo = { name: 'gamma', branch: 'main', path: '/gamma', state: 'idle' };
    for (const repos of [[{ ...alpha, focused: true }, beta, gamma], [alpha, { ...beta, focused: true }, gamma], [alpha, { ...beta, selected: true }, gamma]]) {
      const rows = sidebarRows({ repos, workers: [] }, { ...RECT, h: 24 });
      // Entries on rows 2–3, 4–5, 6–7: the name, then its branch, then the next name.
      for (const [row, name] of [[2, 'alpha'], [4, 'beta'], [6, 'gamma']] as const) {
        expect(text(rows, row)).toContain(name);
        expect(text(rows, row + 1)).toContain('main');
      }
      // No fill and no lip anywhere in the half: the one you are on is told by its name alone.
      const ground = rows[1]?.surface;
      expect(rows.slice(1, 9).map((r) => r.surface)).toEqual(Array.from({ length: 8 }, () => ground));
      expect(rows.slice(1, 9).flatMap((r) => r.cells).some((cell) => cell.ink === 'lift')).toBe(false);
      expect(text(rows, 1).trim()).toBe('│');
      // Two neighbours own their rows outright: the branch is one entry's, the next row the other's.
      expect(rows[3]?.hit).toEqual(rows[2]?.hit);
      expect(rows[4]?.hit).not.toEqual(rows[3]?.hit);
    }
  });

  it('leaves one row between crew entries: blank, or half a cell of the focused worker’s ground on the two beside it (§A4, herdr `sidebar.rs:299-305`)', () => {
    const one: Worker = { taskId: '1', host: '', repo: 'alpha', tab: '', label: 'codex', state: 'idle' };
    const two: Worker = { taskId: '2', host: '', repo: 'beta', tab: '', label: 'codex-2', state: 'idle' };
    const three: Worker = { taskId: '3', host: '', repo: 'gamma', tab: '', label: 'codex-3', state: 'idle' };
    const rows = sidebarRows({ repos: [], workers: [one, { ...two, focused: true }, three] }, { ...RECT, h: 30 });
    const crew = rows.findIndex((r) => r.cells.map((c) => c.text).join('').includes('workers'));
    // Entries at +2, +5, +8: two rows each and one row between. Beside the focused one that row is its lip (the owner,
    // 2026-11-28: "some padding from top and bottom"), in the ink that is its ground; everywhere else, the edge alone.
    for (const [row, name] of [[2, 'alpha'], [5, 'beta'], [8, 'gamma']] as const) expect(text(rows, crew + row)).toContain(name);
    expect([text(rows, crew + 1).trim(), text(rows, crew + 4), text(rows, crew + 7)]).toEqual(['│', lipText('above', DEFAULT_WIDTH), lipText('below', DEFAULT_WIDTH)]);
    expect([rows[crew + 4]?.cells[0]?.ink, rows[crew + 7]?.cells[0]?.ink]).toEqual(['lift', 'lift']);
    // The ground is the entry's two rows and never the row above or under it; the gap carries no hit.
    const ground = rows.map((r) => r.surface);
    expect(ground[crew + 5]).toBe(ground[crew + 6]);
    expect(ground[crew + 5]).not.toBe(ground[crew + 4]);
    expect([ground[crew + 2], ground[crew + 4], ground[crew + 7], ground[crew + 8]]).toEqual(Array.from({ length: 4 }, () => ground[crew + 1]));
    expect([rows[crew + 4]?.hit, rows[crew + 7]?.hit]).toEqual([undefined, undefined]);
  });

  it.each([20, 21, 24, 25, 30])('never draws a repo’s name without its branch, scrolled or not, at %i rows', (h) => {
    const repos: Repo[] = Array.from({ length: 12 }, (_, i) => ({ name: `r${String(i)}`, branch: `b${String(i)}`, state: 'idle' }));
    for (const reposFrom of [0, 1, 3, 99]) {
      const rows = sidebarRows({ repos, workers: [] }, { ...RECT, h });
      const scrolled = sidebarRows({ repos, workers: [], reposFrom }, { ...RECT, h });
      for (const drawn of [rows, scrolled]) {
        const divider = drawn.findIndex((r) => text([r], 0).includes('─'));
        const half = drawn.slice(2, divider).map((_, i) => text(drawn, i + 2));
        half.forEach((line, i) => {
          const name = /\br(\d+)\b/u.exec(line)?.[1];
          if (name !== undefined) expect(half[i + 1]).toContain(`b${name}`);
          const branch = /\bb(\d+)\b/u.exec(line)?.[1];
          if (branch !== undefined) expect(half[i - 1]).toContain(`r${branch}`);
        });
        expect(half.filter((line) => /\br\d+\b/u.test(line)).length).toBe(Math.floor(halfRowsAt(h)[0] / pitchOf(REPOS_HALF)));
      }
    }
  });

  // The lips of 2026-09-23 were a quarter above and an eighth below (`▂`, `▇` inverted) and left seams between cells;
  // an upper eighth (`▔`) drew as a font's overline. A half block is the partial cell a terminal draws exactly.
  it.each([20, 26, 40])('joins the focused worker bottom edge at width %i with half a cell of its ground, and no quarter, eighth or overline', (width) => {
    for (const [focused, edgeRow, ink] of [[true, lipText('below', width), 'lift'], [false, `${' '.repeat(width - 1)}│`, 'plain']] as const) {
      const rows = sidebarRows({ repos: [], workers: [{ host: '', repo: 'briefy-landtest5', tab: '', label: 'Codex · ChatGPT', state: 'done', focused }] }, { ...RECT, w: width, h: 24 });
      const at = rows.findIndex((row) => row.cells.some((cell) => cell.text === 'done'));
      expect(at).toBeGreaterThan(0);
      const edge = rows[at + 2];
      expect(text(rows, at + 2)).toBe(edgeRow);
      expect(edge?.hit).toBeUndefined();
      expect(edge?.cells[0]).toMatchObject({ ink });
      expect(rows.flatMap((row) => row.cells).some((cell) => /[▂▇▔]/u.test(cell.text))).toBe(false);
    }
  });

  it('marks a half only while it is scrolled: lit as it moves, quiet where it is left away, nothing at its top (the owner, 2026-11-11)', () => {
    const repos: Repo[] = Array.from({ length: 12 }, (_, i) => ({ name: `r${String(i)}`, branch: 'main', state: 'idle' }));
    const bar = DEFAULT_WIDTH - 2;
    const marked = (over: Partial<Sidebar>): boolean => {
      const rows = sidebarRows({ repos, workers: [], ...over }, { ...RECT, h: 24 });
      return rows.some((_, i) => text(rows, i)[bar] === '│');
    };
    expect(marked({})).toBe(false);
    expect(marked({ glow: { repos: 20 } })).toBe(true);
    expect(marked({ glow: { workers: 20, dock: 20 } })).toBe(false);
    expect(marked({ reposFrom: 3 })).toBe(true);
  });

  it('keeps the header gap blank when the half scrolls and reserves the scrollbar column', () => {
    const repos: Repo[] = Array.from({ length: 12 }, (_, i) => ({ name: `r${String(i)}`, branch: 'main', state: 'idle', ...(i === 0 ? { focused: true } : {}) }));
    // The repos half moves in whole entries: a row's scroll still opens on r0's name, two open on r1's.
    const rows = sidebarRows({ repos, workers: [], reposFrom: 2 }, { ...RECT, h: 24 });
    expect(text(sidebarRows({ repos, workers: [], reposFrom: 1 }, { ...RECT, h: 24 }), 2)).toContain('r0');
    // The header keeps its blank row, with no decorative edge, and the next name sits under it — not under the
    // header with no air, as it did.
    expect(text(rows, 1)).toBe(`${' '.repeat(DEFAULT_WIDTH - 2)} │`);
    expect(text(rows, 2)).toContain('r1');
    expect(text(rows, 2)).not.toContain('r0');
    // The bar runs beside every row of the half — the first included.
    const bar = DEFAULT_WIDTH - 1;
    expect(text(rows, 2)[bar]).toBe(text(rows, 5)[bar]);
    expect(text(rows, 2)[bar]).not.toBe(' ');
  });

  // The ground ran from column 0 (herdr `sidebar.rs:653-672`) until the lips came: a terminal that carries an edge
  // cell's ground into the window's padding drew the entry's two rows wider than its lips, which are ink (the owner,
  // 2026-11-28: "the first row looks cut off left"). Column 0 is ink now too, on the sidebar's own ground.
  it('starts a lifted worker’s ground half a cell in, as its lips do; a focused repo has no lift, its mark at column 1 and its branch at column 3', () => {
    const lone = sidebarRows({ repos: [], workers: [{ host: '', repo: 'alpha', tab: '', label: 'codex', state: 'idle', focused: true }] }, { ...RECT, h: 24 });
    const at = lone.findIndex((r) => text([r], 0).includes('alpha'));
    expect([lone[at]?.surface, lone[at + 1]?.surface]).toEqual(['focus', 'focus']);
    for (const y of [at, at + 1]) expect(lone[y]?.cells[0]).toEqual({ ink: 'lift', text: LIP.edge, surface: lone[at - 1]?.surface });
    expect([text(lone, at - 1)[0], text(lone, at + 2)[0]]).toEqual([LIP.aboveEdge, LIP.belowEdge]);
    const rows = sidebarRows({ repos: [{ name: 'alpha', branch: 'main', ahead: 2, state: 'idle', focused: true }], workers: [] }, RECT);
    expect([rows[2]?.surface, rows[3]?.surface]).toEqual([rows[1]?.surface, rows[1]?.surface]);
    expect([text(rows, 1)[0], text(rows, 2)[0], text(rows, 3)[0], text(rows, 4)[0]]).toEqual([' ', ' ', ' ', ' ']);
    expect(text(rows, 2).indexOf('○')).toBe(1);
    expect(text(rows, 2).indexOf('alpha')).toBe(3);
    expect(text(rows, 3).indexOf('main')).toBe(3);
  });

  it('marks the repo you are on, or one selected, by its bold bright name and brighter branch alone', () => {
    for (const here of [{ focused: true }, { selected: true }]) {
      const rows = sidebarRows({ repos: [{ name: 'alpha', branch: 'main', state: 'idle', ...here }, { name: 'beta', branch: 'main', state: 'idle' }], workers: [] }, RECT);
      const cell = (y: number, said: string): Cell | undefined => rows[y]?.cells.find((c) => c.text === said);
      expect(cell(2, 'alpha')).toMatchObject({ ink: 't1', paint: { bold: true } });
      expect(cell(4, 'beta')).toMatchObject({ ink: 't2' });
      expect(cell(4, 'beta')?.paint?.bold).toBeUndefined();
      expect([cell(3, 'main')?.ink, cell(5, 'main')?.ink]).toEqual(['t2', 't4']);
      const ground = rows[1]?.surface;
      const grounds = rows.slice(1, 6).flatMap((r) => [r.surface, ...r.cells.flatMap((c) => (c.surface === undefined ? [] : [c.surface]))]);
      expect(grounds).toEqual(grounds.map(() => ground));
      expect(rows.flatMap((r) => r.cells).some((c) => c.ink === 'plan')).toBe(false);
    }
  });

  it('right-aligns a worker’s state word on its first row, and cuts the name before the word (§B9)', () => {
    const crew: Sidebar = { repos: [], workers: [{ host: '', repo: 'alpha', tab: '1', label: 'codex', state: 'working' }, { host: '', repo: 'a-very-long-project-name-indeed', tab: '2', label: 'codex-2', state: 'blocked' }] };
    const rows = sidebarRows(crew, { ...RECT, h: 24 });
    const first = rows.findIndex((r) => r.cells.map((c) => c.text).join('').includes('alpha'));
    // …ending one column short of the half's own scrollbar column, then the sidebar's edge.
    expect(text(rows, first)).toMatch(/working {1}│$/u);
    // Two columns at least between the name and the word, and the working yellow for what is running (T17).
    expect(text(rows, first)).toMatch(/1 {2,}working/u);
    expect(rows[first]?.cells.find((c) => c.text === 'working')?.ink).toBe('busy');
    // The name gives way first: the long one is cut, and the word is still whole and still on the right.
    expect(text(rows, first + 3)).toContain('asks you');
    expect(text(rows, first + 3)).not.toContain('indeed');
    expect(rows[first + 3]?.cells.find((c) => c.text === 'asks you')?.ink).toBe('fail');
  });

  it('draws the section rule in surface1, not in the ground it used to vanish into (§A5)', () => {
    const rows = sidebarRows(SIDEBAR, RECT);
    const at = rows.findIndex((r) => r.cells.some((c) => c.text.startsWith('──')));
    expect(at).toBeGreaterThan(0);
    expect(rows[at]?.cells[0]?.ink).toBe('edge');
  });

  it('windows a half by rows, counting only the entries it drew when a group has hidden children', () => {
    // `bodyOf` drops the children of a collapsed group, so counting entries from the caller's own list counted
    // repos nobody drew: the window truncated to a row rather than an entry and the half opened on a repo's
    // second line with its name row gone.
    const collapsed: Sidebar = {
      repos: [
        { name: 'a', branch: 'main', state: 'idle', group: 'collapsed' },
        { name: 'a-wt', branch: 'wt', state: 'idle', child: true },
        { name: 'b', branch: 'main', state: 'idle' },
        { name: 'c', branch: 'main', state: 'idle' },
        { name: 'd', branch: 'main', state: 'idle' },
        { name: 'e', branch: 'main', state: 'idle' },
        { name: 'f', branch: 'main', state: 'idle' },
      ],
      workers: WORKERS,
      // One entry down: three rows.
      reposFrom: 3,
    };
    const rows = sidebarRows(collapsed, { ...RECT, h: 24 });
    // The half opens on an entry's *name* row, never on its branch.
    expect(text(rows, 2).trim()).not.toMatch(/^main$/u);
    expect(text(rows, 2)).toContain('b');
    expect(text(rows, 3)).toContain('main');
  });

  it('draws every row exactly the rectangle wide, so nothing beside it shifts', () => {
    for (const r of sidebarRows(SIDEBAR, RECT)) expect(r.cells.map((c) => c.text).join('').length).toBeLessThanOrEqual(RECT.w);
    expect(sidebarRows(SIDEBAR, RECT)).toHaveLength(RECT.h);
  });

  it('names both sections in our words, not herdr’s', () => {
    const all = sidebarRows(SIDEBAR, RECT).map((r) => r.cells.map((c) => c.text).join('')).join('\n');
    expect(all).toContain('repos');
    expect(all).toContain('workers');
    expect(all).not.toContain('spaces');
    expect(all).not.toContain('agents');
  });

  it('carries the collapse control on its last row', () => {
    expect(text(sidebarRows(SIDEBAR, RECT), RECT.h - 1)).toContain('«');
  });

  it('collapses to four columns and keeps a mark on every repo', () => {
    const rows = sidebarRows({ ...SIDEBAR, collapsed: true }, { ...RECT, w: 4 });
    expect(text(rows, 0)).toContain('●');
    expect(rows).toHaveLength(RECT.h);
  });

  // Folded, the first entry is the screen's top row and every entry is in the window's first column: a terminal that
  // paints its padding with the edge cells' ground carried an entry's fill up and out into it (the tab strip's fault).
  it('folded, says where you are in ink: no row wears a ground, whichever entry is focused or selected', () => {
    const repos: readonly Repo[] = [
      { name: 'alpha', branch: 'main', state: 'working', focused: true },
      { name: 'beta', branch: 'main', state: 'done', selected: true },
      { name: 'gamma', branch: 'main', state: 'idle' },
    ];
    const workers: readonly Worker[] = [{ host: '', repo: 'alpha', tab: '1', label: 'codex', state: 'working', focused: true }];
    const rows = sidebarRows({ repos, workers, collapsed: true }, { ...RECT, w: 4 });
    expect(rows.flatMap((r) => r.cells.map((cell) => cell.surface ?? r.surface)).filter((ground) => ground !== 'none')).toEqual([]);
    const number = (y: number): unknown => { const cell = rows[y]?.cells[0]; return [cell?.text, cell?.ink, cell?.paint?.bold === true]; };
    expect([number(0), number(1), number(2)]).toEqual([['1', inkOf('text'), true], ['2', inkOf('accent'), true], ['3', inkOf('overlay0'), false]]);
    // The crew's half says it the same way: its focused worker is the bright number in bold.
    const crewAt = rows.findIndex((r, y) => y > 2 && r.cells[0]?.text === '1');
    expect(number(crewAt)).toEqual(['1', inkOf('text'), true]);
  });

  it('dots are herdr’s: one glyph for working, blocked and done, and the colour carries which', () => {
    for (const s of ['working', 'starting', 'blocked', 'done', 'stopped'] as const) expect(markOf(s).text).toBe('●');
    expect(markOf('idle').text).toBe('○');
    expect(markOf('unknown').text).toBe('·');
    expect(new Set((['working', 'blocked', 'done', 'stopped', 'idle'] as const).map((s) => markOf(s).ink)).size).toBe(5);
  });

  it('a stopped worker wears its own state hue, not a role it borrowed (row 67: it went mint with `you`)', () => {
    for (const s of ['stopped', 'stopping', 'paused', 'closed'] as const) expect(markOf(s).ink).toBe('stop');
  });

  it('symbols spend a glyph on each state instead', () => {
    expect(markOf('blocked', 'symbols').text).toBe('×');
    expect(markOf('working', 'symbols').text).toBe('◐');
    expect(markOf('done', 'symbols').text).toBe('✓');
  });
});

describe('the tab bar', () => {
  const TABS: TabBar = { tabs: [{ label: 'front', id: 'f' }, { label: '#16', id: '16', active: true }], right: ['14:02'] };

  // The strip is the screen's top row, and a terminal that paints its window's padding with the edge cells' ground
  // carried every chip's fill up into it (the owner, 2026-11-28: "the tabs are growing vertically"). No cell wears one.
  it('is one row that wears no ground, and the tab with the keys is the accent in bold', () => {
    const rows = tabRows(TABS, { x: 0, y: 0, w: 60, h: 1 });
    expect(rows).toHaveLength(1);
    const cells = rows[0]?.cells ?? [];
    expect([rows[0]?.surface, cells.filter((c) => c.surface !== undefined)]).toEqual(['none', []]);
    expect(cells.filter((c) => c.paint?.bold === true).map((c) => c.text).join('').trim()).toBe('#16');
    expect(cells.find((c) => c.text === '#')).toEqual({ ink: 'accent', text: '#', paint: { bold: true } });
    expect(cells.find((c) => c.text === 'f')).toEqual({ ink: 't4', text: 'f' });
  });

  it('puts the clock at the right end', () => {
    expect(text(tabRows(TABS, { x: 0, y: 0, w: 60, h: 1 }), 0).trimEnd().endsWith('14:02')).toBe(true);
  });

  it('a zoomed tab says so with one letter', () => {
    const zoomed: readonly Tab[] = [{ label: '#16', id: '16', active: true, zoomed: true }];
    expect(text(tabRows({ tabs: zoomed }, { x: 0, y: 0, w: 40, h: 1 }), 0)).toContain('#16 Z');
  });

  it('draws no row at all when the layout gave it none', () => {
    expect(tabRows(TABS, { x: 0, y: 0, w: 60, h: 0 })).toEqual([]);
  });

  it('scrolls when the labels overflow, and reveals the active tab', () => {
    const many: readonly Tab[] = Array.from({ length: 12 }, (_, i) => ({ label: `tab-${String(i)}`, id: String(i), active: i === 11 }));
    const line = text(tabRows({ tabs: many }, { x: 0, y: 0, w: 40, h: 1 }), 0);
    expect(line).toContain('<');
    expect(line).toContain('tab-11');
    expect(line.length).toBeLessThanOrEqual(40);
  });

  it('reports where each tab sits and where `+` is, for a click — one cell of gap, never a rule', () => {
    const cols = tabColumnsOf(TABS);
    // Two chips, then the `+`: it is a target too (§B10), and until it had an id a click on it hit nothing.
    expect(cols).toHaveLength(3);
    expect(cols[0]?.from).toBe(0);
    // herdr's own gap: one cell before each chip after the first (`tabs.rs`), and no `│` anywhere.
    expect(cols[1]?.from).toBe((cols[0]?.to ?? 0) + 1);
    expect(cols[2]?.id).toBe(NEW_TAB_HIT);
    // `+` sits where the last chip ends, with no cell between them.
    expect(cols[2]?.from).toBe(cols[1]?.to);
  });
});

describe('the panes', () => {
  const TREE: Node = { dir: 'beside', at: 0.5, a: { pane: 'a' }, b: { dir: 'under', at: 0.5, a: { pane: 'b' }, b: { pane: 'c' } } };
  const AREA = { x: 0, y: 0, w: 40, h: 20 };

  it('the halves are adjacent — each draws its own box, so they read as ┐┌ with no column between', () => {
    const rects = paneRects(TREE, AREA);
    expect(rects.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    const [a, b] = [rects[0]?.rect, rects[1]?.rect];
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    if (a === undefined || b === undefined) return;
    expect(a.x + a.w).toBe(b.x);
    expect(a.w + b.w).toBe(AREA.w);
  });

  it('finds the pane in a direction by rectangle, not by list order', () => {
    const rects = paneRects(TREE, AREA);
    expect(inDirection(rects, 'a', 'l')).toBe('b');
    expect(inDirection(rects, 'b', 'h')).toBe('a');
    expect(inDirection(rects, 'b', 'j')).toBe('c');
    expect(inDirection(rects, 'a', 'h')).toBeNull();
  });

  it('draws the whole box on every pane, alone or beside another, with its title cut into the top rule', () => {
    // The design system P1: herdr spends no border on a lone pane and the cockpit always does, because the
    // composer and the diff pane make every pane one of several in spirit. There is no borderless pane left to
    // draw, so there is no option to ask for one either.
    const lone = canvasOf(20, 5, 'base');
    drawPane(lone, { id: 'x', lines: [], title: 'title' }, { x: 0, y: 0, w: 20, h: 5 });
    expect(text(lone.rowsOut(), 0)).toContain('┌');
    expect(text(lone.rowsOut(), 0)).toContain('title');
    expect(text(lone.rowsOut(), 4)).toContain('└');
  });

  // herdr's `ui/scrollbar.rs:169-172`: the track is always `▕`, and the thumb is the full half-block only in the
  // pane that has the keys. An unfocused pane says the same measurement one step quieter, in one glyph.
  it('a scrolled pane draws a thin marker without a visible track', () => {
    const barOf = ({ focused }: { readonly focused: boolean }): string => {
      const canvas = canvasOf(20, 6, 'base');
      const lines = Array.from({ length: 40 }, (_, i) => [{ ink: 'plain' as const, text: `line ${String(i)}` }]);
      drawPane(canvas, { id: 'x', lines, back: 5, ...(focused ? { focused } : {}) }, { x: 0, y: 0, w: 20, h: 8 });
      return canvas.rowsOut().map((r) => r.cells.map((c) => c.text).join('')).join('');
    };
    expect(barOf({ focused: true })).toContain('│');
    expect(barOf({ focused: true })).toContain(' ');
    expect(barOf({ focused: false })).toContain(' ');
    expect(barOf({ focused: false })).toContain('│');
    expect(barOf({ focused: true })).not.toContain('█');
  });
});

describe('the canvas', () => {
  it('writes one glyph per column, so a run never shifts the row after it', () => {
    const canvas = canvasOf(10, 1, 'base');
    canvas.put(0, 0, [{ ink: 'plain', text: 'abc' }, { ink: 'accent', text: 'de' }]);
    expect(text(canvas.rowsOut(), 0)).toBe('abcde     ');
  });

  it('clips at the width it was given rather than running past it', () => {
    const canvas = canvasOf(10, 1, 'base');
    canvas.put(0, 0, [{ ink: 'plain', text: 'abcdefghijklmno' }], 4);
    expect(text(canvas.rowsOut(), 0)).toBe('abcd      ');
  });

  it('a mark may carry a ground of its own', () => {
    const canvas = canvasOf(3, 1, 'base');
    const mark: Mark = { ink: 'accent', text: '●', surface: 'spot' };
    canvas.glyph(1, 0, mark);
    expect(canvas.rowsOut()[0]?.cells.some((c) => c.surface === 'spot')).toBe(true);
  });
});

describe('the cockpit', () => {
  it('draws exactly the terminal it was given', () => {
    const s = cockpitScreen(COCKPIT_DEMO);
    expect(s.rows).toHaveLength(COCKPIT_ROWS);
    for (const r of s.rows) expect(r.cells.map((c) => c.text).join('').length).toBeLessThanOrEqual(COCKPIT_COLUMNS);
  });

  it('the diff pane names the task and how much of the change is on screen (§B8)', () => {
    const line = text(cockpitScreen(COCKPIT_DEMO).rows, 1);
    expect(line).toContain('diff · #4');
    // One of the demo's two files is open: one hunk head in the window, of two.
    expect(line).toContain('1/2');
  });

  // §3: the pane was handed a body already cut to the rows that fit, so there was never anything to window —
  // no bar, and a wheel with nowhere to go. It holds the whole change now, opens at its summary, and its
  // counter is read off the window it drew.
  it('the diff pane holds the whole change, opens at its top, and its counter follows the window', () => {
    const many: readonly ReviewHunk[] = Array.from({ length: 12 }, (_, i) => ({ index: i, file: `src/f${String(i)}.ts`, added: 2, removed: 0, at: i, lines: ['+ a', '+ b', '+ c'] }));
    // Every file pressed open: folded, twelve files are twelve rows and nothing to scroll.
    const folds = Object.fromEntries(many.map((h) => [foldKey('4', h.file), true]));
    const rows = (back: number): readonly string[] => cockpitScreen({ ...COCKPIT_DEMO, diff: { task: '4', hunks: many, folds, back } }).rows.map((r) => r.cells.map((cell) => cell.text).join(''));
    const top = rows(0);
    // Opened at the summary, and the bar is drawn because there is now more than the pane shows.
    expect(top.join('\n')).toContain('12 files');
    expect(top.some((r) => r.includes('│'))).toBe(true);
    const counter = (drawn: readonly string[]): string => drawn[1]?.match(/(\d+)\/(\d+)/u)?.[0] ?? '';
    // The hunk heads actually drawn in the window are what the counter says, at the top and scrolled down.
    const heads = (drawn: readonly string[]): number => drawn.filter((r) => /f\d+\.ts:\d+/u.test(r)).length;
    expect(counter(top)).toBe(`${String(heads(top))}/12`);
    expect(heads(top)).toBeGreaterThan(0);
    // Scrolled down, the summary is gone and a different set of hunk heads is in view.
    const down = rows(30);
    expect(down.join('\n')).not.toContain('12 files');
    expect(down.join('\n')).toContain('f10.ts:10');
    expect(top.join('\n')).not.toContain('f10.ts:10');
    expect(counter(down)).toBe(`${String(heads(down))}/12`);
  });

  // 2026-09-25: a merged task's pane is watching nothing — while its branch is read, or where it is gone.
  it("an empty diff pane of a merged task says merged, and nothing blinks", () => {
    const rows = cockpitScreen({ ...COCKPIT_DEMO, diff: { task: '83', hunks: [], merged: true } }).rows;
    const drawnText = rows.map((r) => r.cells.map((cell) => cell.text).join('')).join('\n');
    expect(drawnText).toContain('merged');
    expect(drawnText).not.toContain('watching');
    expect(rows.flatMap((r) => r.cells).filter((cell) => cell.paint?.blink === true)).toEqual([]);
  });

  it('a pinned diff pane says so in its own title, and an empty one says what it is doing', () => {
    const empty: Diff = { task: '4', hunks: [], pinned: true };
    const rows = cockpitScreen({ ...COCKPIT_DEMO, diff: empty }).rows;
    expect(text(rows, 1)).toContain('diff · #4 pinned');
    // No counter with nothing to count, and the empty state at the pane's own inset.
    expect(text(rows, 1)).not.toMatch(/\d\/\d/u);
    expect(rows.map((r) => r.cells.map((cell) => cell.text).join('')).join('\n')).toContain('no changes yet · watching');
    // The `·` is the only thing on the screen that moves, and the terminal does the moving.
    const blinking = rows.flatMap((r) => r.cells).filter((cell) => cell.paint?.blink === true);
    expect(blinking.map((cell) => cell.text)).toEqual(['·']);
  });

  it('a toast overlays its content corner without a separator or changes to the dock', () => {
    const view = { ...COCKPIT_MODAL_DEMO, modals: [] };
    const rows = rowTexts(cockpitScreen(view));
    const before = rowTexts(cockpitScreen({ ...view, toasts: [] }));
    const at = rows.findIndex((line) => line.includes('● review ready'));
    expect(at).toBeGreaterThan(0);
    expect(rows[at]).toContain('● review ready  beta · 3 files changed');
    expect(rows[at - 1]).toBe(before[at - 1]);
    // The composer and every row under the hint stay exactly where they were.
    expect(rows.slice(at + 1)).toEqual(before.slice(at + 1));
    expect(rows.slice(at + 1).some((line) => line.includes('❯ '))).toBe(true);
    expect(rows.some((line) => /┌─+┐\s*$/u.test(line))).toBe(false);
  });

  it('only the top modal is drawn', () => {
    const under: Modal = { kind: 'opened', title: 'buried', cells: [[c('t2', 'never seen')]] };
    const over: Modal = { kind: 'opened', title: 'settings', cells: [[c('t2', 'theme    clay')]] };
    const drawn = cockpitScreen({ ...COCKPIT_DEMO, modals: [under, over] }).rows.map((r) => r.cells.map((c) => c.text).join('')).join('\n');
    expect(drawn).toContain('settings');
    expect(drawn).not.toContain('buried');
  });

  it('under the threshold it is two header rows and the work area', () => {
    const s = cockpitScreen(COCKPIT_MOBILE_DEMO);
    expect(s.rows).toHaveLength(20);
    expect(text(s.rows, 0)).toContain('alpha');
    expect(text(s.rows, 1)).toContain('working');
    expect(text(s.rows, 2)).not.toContain('repos');
  });

  it('every cockpit id is registered and drawn', () => {
    for (const id of ['K1', 'K2', 'K3', 'K4', 'K5']) {
      expect(isCockpit(id)).toBe(true);
      expect(screenOf(id)).not.toBeNull();
    }
    expect(isCockpit('L1')).toBe(false);
  });

  // The screen's top row is the one a terminal can carry into its window's padding (Ghostty's `window-padding-color =
  // extend`): the strip's band and every chip's fill grew upward with it (the owner, 2026-11-28). No shape of the
  // cockpit stands a ground there: the folded sidebar's first entry (K3) and the narrow shape's header (K4) were the
  // last two.
  it('draws the cockpit’s top row on no ground in every shape: the sidebar open or folded, the tab strip, the narrow header', () => {
    const ids = screenIds().filter((id) => isCockpit(id));
    expect(ids).toEqual(expect.arrayContaining(['K3', 'K4']));
    expect(ids.length).toBeGreaterThanOrEqual(10);
    for (const id of ids) {
      const top = screenOf(id)?.rows[0];
      const grounded = (top?.cells ?? []).filter((cell) => (cell.surface ?? top?.surface) !== 'none').map((cell) => cell.text);
      expect([id, top === undefined, grounded]).toEqual([id, false, []]);
    }
  });

  it('a context menu clears what it covers — the sidebar’s rule does not come up through it', () => {
    const menu: Menu = { at: { x: 9, y: 4 }, items: ['Rename', 'Close'], width: 20 };
    const drawn = cockpitScreen({ ...COCKPIT_DEMO, menu }).rows.map((r) => r.cells.map((c) => c.text).join(''));
    expect(drawn[4]?.slice(9, 29)).toBe('┌──────────────────┐');
    expect(drawn[5]?.slice(9, 29)).toBe('│ Rename           │');
  });

  it('the mobile header carries its left, its right and the rule between them', () => {
    const header: readonly Header[] = [{ left: 'alpha', mid: 'tab 1' }, { left: 'all idle', right: 'switch' }];
    const rows = cockpitScreen({ ...COCKPIT_MOBILE_DEMO, header }).rows.map((r) => r.cells.map((c) => c.text).join(''));
    expect(rows[0]).toContain('alpha');
    expect(rows[0]).toContain('tab 1');
    expect(rows[1]).toContain('switch');
    expect(rows[1]).toContain('│');
  });

  // The header is the screen's top rows from edge to edge, so its two bands were carried into the window's padding.
  // With no ground to tell the hint from the header, the rule between them is one that is meant to be seen.
  it('the mobile header wears no ground on either row, and its rule is the visible hairline', () => {
    const s = cockpitScreen(COCKPIT_MOBILE_DEMO);
    const header = s.rows.slice(0, 2);
    expect(header.flatMap((r) => r.cells.map((cell) => cell.surface ?? r.surface)).filter((ground) => ground !== 'none')).toEqual([]);
    expect(header.map((r) => r.cells.find((cell) => cell.text === '│')?.ink)).toEqual([inkOf('surface1'), inkOf('surface1')]);
  });

  // The one geometry number on the cockpit with a consequence outside Briefy: the daemon runs `stty` on the
  // worker's own tty from it. It was solved without the diff pane and against the room's gutters, so on a
  // 203-column window with the diff open the worker was told 173 columns for a pane showing 107 and its own
  // lines ran under the diff pane's border (found by driving it, R27).
  it('sizes the worker’s terminal to the pane it is drawn in, diff pane and dock and all', () => {
    const cols = 203;
    const rows = 60;
    for (const diff of [false, true]) {
      for (const dock of [0, DOCK_DEFAULT]) {
        const work = layout(cols, rows, { sidebarWidth: DEFAULT_WIDTH, diff, dock }).work;
        const tty = workPaneSize({ rows, columns: cols, sidebarWidth: DEFAULT_WIDTH, diff, dock });
        // The field is the rectangle less the two borders: a vendor pane keeps no column of air.
        expect(tty.cols).toBe(work.w - 2);
        // And the rows the dock leaves: it is under the whole tree (P6), so what it takes comes off the work
        // area before this ever reads it, and a taller dock is a shorter worker.
        expect(tty.rows).toBe(work.h - 2);
      }
      // The dock is rows the worker does not get: telling it otherwise is the `stty` defect this test exists for.
      expect(workPaneSize({ rows, columns: cols, sidebarWidth: DEFAULT_WIDTH, diff, dock: DOCK_DEFAULT }).rows).toBe(workPaneSize({ rows, columns: cols, sidebarWidth: DEFAULT_WIDTH, diff }).rows - DOCK_DEFAULT);
    }
    // Folded to its rail (T15), the diff is one column the pane does not have — and the worker is told so, from
    // the same reading: the diff's columns come back to the pane, less the rail's one.
    const open = workPaneSize({ rows, columns: cols, sidebarWidth: DEFAULT_WIDTH, diff: true });
    const railed = workPaneSize({ rows, columns: cols, sidebarWidth: DEFAULT_WIDTH, diff: false, rail: true });
    expect(railed.cols).toBe(workPaneSize({ rows, columns: cols, sidebarWidth: DEFAULT_WIDTH, diff: false }).cols - 1);
    expect(railed.cols - open.cols).toBe(layout(cols, rows, { sidebarWidth: DEFAULT_WIDTH, diff: true }).diff.w - 1);
  });

  // A split tab (`^A v`, `^A -`) draws the terminal in a part of the work area: told the whole of it, a full-screen
  // CLI holding the wheel was cut off at its top where nothing could scroll to it (the owner, 2026-10-14).
  it('sizes the worker’s terminal to its own pane in a split tab, not the whole work area', () => {
    const cols = 160;
    const rows = 44;
    const work = layout(cols, rows, { sidebarWidth: DEFAULT_WIDTH, diff: true, dock: DOCK_DEFAULT }).work;
    const at = (tree: Node, id: string): { readonly cols: number; readonly rows: number } => workPaneSize({ rows, columns: cols, sidebarWidth: DEFAULT_WIDTH, diff: true, dock: DOCK_DEFAULT, pane: { tree, id } });
    for (const dir of ['beside', 'under'] as const) {
      const tree: Node = { dir, at: 0.5, a: { pane: 'p1' }, b: { pane: 'p2' } };
      for (const { id, rect } of paneRects(tree, work)) expect(at(tree, id)).toEqual({ cols: rect.w - 2, rows: rect.h - 2 });
    }
    // One pane, or a pane the tree does not hold: the whole work area, as before.
    const whole = { cols: work.w - 2, rows: work.h - 2 };
    expect(at({ pane: 'p1' }, 'p1')).toEqual(whole);
    expect(at({ pane: 'p1' }, 'gone')).toEqual(whole);
  });

  // T15: the fold control is the sidebar's own pair turned round, on the diff, which folds to the right. `»` on the
  // pane's last row one column in from its right edge, in the accent like the sidebar's; folded, the rail's `«` on
  // the surface's last row and
  // column, the work panes widened by the diff's columns less that one.
  it('the diff pane carries `»` on its last row, and folded leaves a one-column rail with `«` (T15)', () => {
    const size = { cols: COCKPIT_COLUMNS, rows: COCKPIT_ROWS };
    // Every cell on these rows is one column wide, so a column is an offset into the row's joined text.
    const cellAt = (rows: readonly { readonly cells: readonly { readonly text: string; readonly ink: string }[] }[], x: number, y: number): { readonly text: string; readonly ink: string } | undefined => {
      let from = 0;
      for (const cell of rows[y]?.cells ?? []) {
        if (x < from + cell.text.length) return { text: cell.text.charAt(x - from), ink: cell.ink };
        from += cell.text.length;
      }
      return undefined;
    };
    const withDiff = layout(size.cols, size.rows, { ...COCKPIT_DEMO.geometry, diff: true });
    const open = cockpitScreen(COCKPIT_DEMO).rows;
    expect(cellAt(open, withDiff.diff.x + withDiff.diff.w - 2, size.rows - 1)).toEqual({ text: '»', ink: inkOf('accent') });
    // The sidebar's own `«`, for the record: the glyph turned round, the same ink — the accent (task row 100) — one
    // column in from its edge.
    expect(cellAt(open, DEFAULT_WIDTH - 2, size.rows - 1)).toEqual({ text: '«', ink: inkOf('accent') });
    // K2 is the demo with no diff: the same sidebar, the same size, the panes across the whole surface.
    const folded = cockpitScreen({ ...COCKPIT_PANES_DEMO, geometry: { ...COCKPIT_DEMO.geometry, rail: true } }).rows;
    expect(cellAt(folded, size.cols - 1, size.rows - 1)).toEqual({ text: '«', ink: inkOf('accent') });
    // The rest of the rail is the surface's ground: no border, no text.
    expect(cellAt(folded, size.cols - 1, 10)?.text).toBe(' ');
    // The work panes run to the rail: the last pane's right border is the column before it, widened from
    // where the diff pane's border left it.
    expect(cellAt(folded, size.cols - 2, 10)?.text).toBe('│');
    expect(cellAt(open, size.cols - 2, 10)?.text).not.toBe('│');
    // No selection, no rail: a frame with no diff and no rail flag runs the panes to the last column.
    const bare = cockpitScreen(COCKPIT_PANES_DEMO).rows;
    expect(cellAt(bare, size.cols - 1, size.rows - 1)?.text).toBe('┘');
  });

  // Where the rail stands does not depend on the look, nor its paint on the size: every shape in one look, and every
  // other look in one shape.
  const MIDDLE = { cols: 120, rows: 40 }, OPEN = { state: 'default', width: DEFAULT_WIDTH, collapsed: false };
  it.each([
    ...[{ cols: 200, rows: 50 }, MIDDLE, { cols: 80, rows: 24 }].flatMap((size) =>
      [OPEN, { state: 'narrow', width: MIN_WIDTH, collapsed: false }, { state: 'collapsed', width: DEFAULT_WIDTH, collapsed: true }]
        .map((sidebar) => ({ look: { theme: 'clay', depth: 'truecolor' } as const, size, sidebar }))),
    ...THEMES.flatMap((theme) => (['truecolor', '256', '16'] as const).map((depth) => ({ look: { theme, depth }, size: MIDDLE, sidebar: OPEN })))
      .filter(({ look }) => look.theme !== 'clay' || look.depth !== 'truecolor'),
  ])
  ('holds the folded board rail golden and every surrounding cell ($look.theme $look.depth $size.cols $sidebar.state)', ({ look, size, sidebar }) => {
    for (const [count, head] of [[0, ''], [2, ' ◉2'], [12, ' ◉12']] as const) {
      const base = foldedFrame(count, size, look);
      const f = { ...base, ui: { ...base.ui, cockpit: { ...base.ui.cockpit, collapsed: sidebar.collapsed }, cockpitAt: { ...base.ui.cockpitAt, width: sidebar.width } } };
      const view = cockpitFrom(f);
      const rects = layout(size.cols, size.rows, { ...view.geometry, diff: false });
      expect(rects.sidebar.w).toBe(sidebar.collapsed ? 4 : sidebar.width);
      const rect = rects.diff;
      const drawn = gridOfScreen(cockpitScreen(view), { ...size, look });
      // Suppressing only the badge is main's rendering of this exact state, including its dock and cards.
      const main = gridOfScreen(cockpitScreen({ ...view, boardNeedsYou: 0 }), { ...size, look });
      const rail = drawn.slice(rect.y).map((row) => row[rect.x]);
      expect(rail.map((cell) => cell?.ch).join('')).toBe(`${head}${' '.repeat(rect.h - head.length - 1)}«`);
      expect(drawn.map((row, y) => row.slice(0, y < rect.y ? size.cols : rect.x)))
        .toEqual(main.map((row, y) => row.slice(0, y < rect.y ? size.cols : rect.x)));
      if (count > 0) {
        // The pane's top border is rail[0]; attention starts on the first row below it.
        expect(rail[1]).toMatchObject({ ch: '◉', fg: toneOf(look, 'needsYou'), bg: '' });
        expect(rail[2]).toMatchObject({ ch: count === 2 ? '2' : '1', fg: paintOf(look, 't2').color, bg: '' });
        if (count === 12) expect(rail[3]).toMatchObject({ ch: '2', fg: paintOf(look, 't2').color, bg: '' });
      }
      expect(rail.at(-1)).toMatchObject({ ch: '«', fg: paintOf(look, 'accent').color, bg: '' });
      // The live painter can add and clear attention without leaving a stale cell or disturbing motion.
      const before = { ...size, cells: main.flat() }, after = { ...size, cells: drawn.flat() };
      const shown = emit({ prev: before, next: after, cursor: null, was: null, sync: false, depth: look.depth });
      expect(resolvedCells(interpret(shown, size, before))).toEqual(after.cells);
      const cleared = emit({ prev: after, next: before, cursor: null, was: null, sync: false, depth: look.depth });
      expect(resolvedCells(interpret(cleared, size, after))).toEqual(before.cells);
    }
  });

  it('leaves an open board and worker diff rail unchanged while the board needs you', () => {
    const size = { cols: 200, rows: 50 }, look = { theme: 'clay', depth: 'truecolor' } as const;
    const f = foldedFrame(2, size, look);
    const open = cockpitFrom({ ...f, ui: { ...f.ui, diffPin: 'on' } });
    expect(cockpitScreen({ ...open, boardNeedsYou: 2 })).toEqual(cockpitScreen(open));
    const worker = cockpitFrom({ ...f, ui: { ...f.ui, selected: '1', cockpit: emptyCockpit } });
    const rail = gridOfScreen(cockpitScreen(worker), { ...size, look }).slice(1).map((row) => row.at(-1)?.ch).join('');
    expect(rail).toBe(`${' '.repeat(48)}«`);
    expect(cockpitScreen({ ...COCKPIT_PANES_DEMO, boardNeedsYou: 2 })).toEqual(cockpitScreen(COCKPIT_PANES_DEMO));
  });

  it.each([[2, '«'], [3, ' «'], [4, ' ◉«'], [5, ' ◉+«'], [6, ' ◉12«'], [7, ' ◉12 «']] as const)
  ('keeps a short rail inside its rectangle and preserves its foot at %i rows', (rows, golden) => {
    const view = { ...COCKPIT_PANES_DEMO, cols: 120, rows, geometry: { rail: true }, boardNeedsYou: 12 };
    const drawn = gridOfScreen(cockpitScreen(view), { cols: 120, rows, look: { theme: 'clay', depth: '16' } });
    expect(drawn.slice(1).map((row) => row.at(-1)?.ch).join('')).toBe(golden);
  });

  it.each([2_000, 20_000])('reuses the folded attention count without reading or building board rows at %i rows', (count) => {
    const base = foldedFrame(2, { cols: 200, rows: 50 }, { theme: 'clay', depth: 'truecolor' });
    const tree = restoreTree(Array.from({ length: count }, (_, i) => boardRow(i, i === 0 ? 'done' : 'running')));
    const f = { ...base, live: { ...base.live, tree } };
    const first = cockpitFrom(f);
    cockpitScreen(first);
    const rows = boardOf(f, { focused: false }).rows;
    const reads = vi.fn();
    for (const row of rows) {
      for (const field of ['read', 'loud', 'measure'] as const) {
        const value = row[field];
        Object.defineProperty(row, field, { get: () => { reads(field); return value; } });
      }
    }
    for (const next of [{ ...f, ui: { ...f.ui, boardAt: '2' } }, { ...f, live: { ...f.live, now: f.live.now + 50 } }]) {
      const grid = gridOfScreen(cockpitScreen(cockpitFrom(next)), { cols: 200, rows: 50, look: f.look });
      expect(grid[3]?.[199]?.ch).toBe('2');
      grid.flat().map((cell) => movedCell(cell, 100));
    }
    expect(reads.mock.calls).toEqual([]);
  });

  it('a note and a diff are the shapes the view model says they are', () => {
    const note: Note = 'ok';
    const toast: Toast = { text: 'done', note };
    const diff: Diff = { task: '7', hunks: [] };
    const s = cockpitScreen({ ...COCKPIT_DEMO, toasts: [toast], diff });
    expect(s.rows).toHaveLength(COCKPIT_ROWS);
  });
});
