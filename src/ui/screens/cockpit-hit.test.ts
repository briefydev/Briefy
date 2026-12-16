import { describe, expect, it } from 'vitest';
import { collapseColumn, targetAt } from './cockpit-hit.js';
import { NEW_TAB_HIT } from './cockpit-tabs.js';
import { cockpitScreen } from './cockpit.js';
import { COCKPIT_DEMO, COCKPIT_PANES_DEMO } from './cockpit-demo.js';
import { headerRowsAt } from './cockpit-sidebar.js';
import { DEFAULT_WIDTH, layout } from './layout.js';
import { c } from '../paint/model.js';
import { paneInner, paneRects, windowInto, type Pane } from './cockpit-panes.js';
import { diffPane, foldGlyphAt } from './cockpit.js';
import { rowTexts } from '../../evals/frame-fixture.js';
import { boardMenuFrame, inspectorFrame } from '../../evals/board-frame-fixture.js';
import { cockpitFrom } from './cockpit-live.js';
import { rowMenuLayout } from './row-menu.js';

const SIZE = { cols: 120, rows: 40 };
const at = (x: number, y: number) => targetAt(COCKPIT_DEMO, x, y, SIZE);

describe('what the pointer is over in the cockpit', () => {
  it('a repo row, by its place in its own half', () => {
    const [repos] = headerRowsAt(SIZE.rows);
    // Two rows a repo and none between (the owner, 2026-12-13): the branch is its own entry's, the next row the next's.
    expect(at(3, (repos ?? 0) + 2)).toEqual({ kind: 'repo', index: 0 });
    expect(at(3, (repos ?? 0) + 3)).toEqual({ kind: 'repo', index: 0 });
    expect(at(3, (repos ?? 0) + 4)).toEqual({ kind: 'repo', index: 1 });
    expect(at(3, (repos ?? 0) + 5)).toEqual({ kind: 'repo', index: 1 });
  });

  it('a worker row, counted from its own header the same way a repo row is', () => {
    const [, workers] = headerRowsAt(SIZE.rows);
    expect(at(3, (workers ?? 0) + 2)).toEqual({ kind: 'worker', index: 0 });
    expect(at(3, (workers ?? 0) + 5)).toEqual({ kind: 'worker', index: 1 });
  });

  // A half that has been wheeled down draws entry *n* at its top row, so a click there is entry *n* — not the
  // first. Without this a scrolled repos half moved the session to the wrong project (R20 review, blocker).
  it('a scrolled half answers with the entry that was drawn, and nothing past its last visible one', () => {
    const top = headerRowsAt(SIZE.rows)[0] ?? 0;
    // The repos half scrolls in whole entries: two entries down is four rows down, and a row more than that is
    // drawn — and so answers — as four.
    const repoList = Array.from({ length: 12 }, (_, i) => ({ name: `r${String(i)}`, branch: 'main', state: 'idle' as const }));
    for (const reposFrom of [4, 5]) {
      const many = { ...COCKPIT_DEMO, sidebar: { ...COCKPIT_DEMO.sidebar, repos: repoList, reposFrom } };
      expect(targetAt(many, 3, top + 2, SIZE)).toEqual({ kind: 'repo', index: 2 });
      expect(targetAt(many, 3, top + 4, SIZE)).toEqual({ kind: 'repo', index: 3 });
    }
    // Wheeled past the end, the half clamps exactly the way it draws — twelve entries (24 rows) in 18 stop six
    // rows down — and nothing under the half answers, nor the header's blank row, which never scrolls.
    const end = { ...COCKPIT_DEMO, sidebar: { ...COCKPIT_DEMO.sidebar, repos: repoList, reposFrom: 99 } };
    expect(targetAt(end, 3, top + 1, SIZE)).toBeNull();
    expect(targetAt(end, 3, top + 2, SIZE)).toEqual({ kind: 'repo', index: 3 });
    expect(targetAt(end, 3, top + 18, SIZE)).toEqual({ kind: 'repo', index: 11 });
    expect(targetAt(end, 3, top + 19, SIZE)).toEqual({ kind: 'repo', index: 11 });
    expect(targetAt(end, 3, top + 20, SIZE)).toEqual({ kind: 'divider' });
    // A half of 17 rows holds eight whole entries: the row under the eighth is blank, and answers nothing.
    const odd = { cols: 120, rows: 39 };
    const oddTop = headerRowsAt(odd.rows)[0] ?? 0;
    const short = { ...end, sidebar: { ...end.sidebar, reposFrom: 0 } };
    expect(targetAt(short, 3, oddTop + 17, odd)).toEqual({ kind: 'repo', index: 7 });
    expect(targetAt(short, 3, oddTop + 18, odd)).toBeNull();
    expect(targetAt(short, 3, oddTop + 19, odd)).toEqual({ kind: 'divider' });
  });

  // The text control and the fold are hit exactly where they are drawn.
  it('the workers dropdown owns its text and arrow, and the fold is its own row', () => {
    const [, workers] = headerRowsAt(SIZE.rows);
    const y = workers ?? 0;
    const header = rowTexts(cockpitScreen(COCKPIT_DEMO))[y] ?? '';
    const tick = header.indexOf('All ▾');
    expect(tick).toBeGreaterThan(header.indexOf('workers'));
    for (let x = tick; x < tick + 'All ▾'.length; x++) {
      expect(at(x, y)).toEqual({ kind: 'crewCount', count: null });
    }
    expect(at(tick - 1, y)).toBeNull();
    expect(at(tick + 'All ▾'.length, y)).toBeNull();
    expect(at(1, y)).toBeNull();
    expect(at(0, y)).toBeNull();
    // The fold, after the four active rows of the demo.
    const settled = { ...COCKPIT_DEMO, sidebar: { ...COCKPIT_DEMO.sidebar, fold: { open: false, states: ['merged', 'closed'] as const } } };
    const fold = rowTexts(cockpitScreen(settled)).findIndex((r) => r.includes('2 settled'));
    expect(fold).toBe(y + 2 + 4 * 3);
    expect(targetAt(settled, 3, fold, SIZE)).toEqual({ kind: 'settledFold' });
    expect(targetAt(settled, 3, fold + 1, SIZE)).toEqual({ kind: 'settledFold' });
    // Folded, the sidebar has no header and no count.
    const folded = { ...COCKPIT_DEMO, geometry: { collapsed: true } };
    expect(targetAt(folded, tick, y, SIZE)?.kind).not.toBe('crewCount');
  });

  it('every hit the frame has is reachable, and each one is the cell the glyph is in (§A6)', () => {
    // One column and row per kind, so a kind that stops being reachable fails here rather than going quiet.
    const [, workers] = headerRowsAt(SIZE.rows);
    const divider = (workers ?? 0) - 1;
    const found: Readonly<Record<string, { readonly x: number; readonly y: number }>> = {
      repo: { x: 3, y: 2 },
      worker: { x: 3, y: (workers ?? 0) + 2 },
      // `+ new` sits at the right end of the repos header, the last word before the sidebar's edge.
      newRepo: { x: DEFAULT_WIDTH - 6, y: 0 },
      divider: { x: 3, y: divider },
      sidebarEdge: { x: DEFAULT_WIDTH - 1, y: 5 },
      collapse: { x: collapseColumn({ width: DEFAULT_WIDTH, collapsed: false }), y: SIZE.rows - 1 },
      tab: { x: 27, y: 0 },
      pane: { x: 40, y: 10 },
      // The border **between** the two panes: the second pane's first column, read off the same rectangles
      // that placed it. It used to be asserted at the first pane's outer left edge, which is no split at all.
      splitBorder: { x: paneRects(COCKPIT_DEMO.tree, layout(SIZE.cols, SIZE.rows, { ...COCKPIT_DEMO.geometry, diff: true }).work)[1]?.rect.x ?? -1, y: 10 },
      // The diff pane's own left border (T20): its rule, off the same layout; the grip on it is `grips.test.ts`'s.
      diffEdge: { x: layout(SIZE.cols, SIZE.rows, { ...COCKPIT_DEMO.geometry, diff: true }).diff.x, y: 10 },
    };
    for (const [kind, spot] of Object.entries(found)) expect(at(spot.x, spot.y)?.kind, `${kind} at ${String(spot.x)},${String(spot.y)}`).toBe(kind);
    // `menu` is only reachable while one is open, and it takes the pointer whole (asserted below).
    expect(at(DEFAULT_WIDTH - 2, 0)).toEqual({ kind: 'newRepo' });
    // The word and nothing else: the space before it and the section word answer nothing.
    expect(at(DEFAULT_WIDTH - 7, 0)).toBeNull();
    expect(at(1, 0)).toBeNull();
  });

  it('`»` in the folded sidebar is the cell its glyph is in, and it folds back (§A6)', () => {
    const folded = { ...COCKPIT_DEMO, geometry: { collapsed: true } };
    const column = collapseColumn({ width: 4, collapsed: true });
    expect(targetAt(folded, column, SIZE.rows - 1, SIZE)).toEqual({ kind: 'collapse' });
    // One cell: the column beside it is the sidebar's own edge, and the one before it is nothing.
    expect(targetAt(folded, column - 1, SIZE.rows - 1, SIZE)).not.toEqual({ kind: 'collapse' });
    // Folded, there is no ` new` footer to press: four columns hold no word.
    expect(targetAt(folded, 1, ((headerRowsAt(SIZE.rows)[1] ?? 0) - 2), SIZE)).not.toEqual({ kind: 'newRepo' });
  });

  // T15: the diff pane wears the sidebar's own pair, turned round. `»` is one cell on the pane's last row, one column
  // in from its right edge; folded, `«` is the last row of the one-column rail the pane leaves at the surface's edge.
  it('`»` on the diff pane and `«` on its rail are the cells their glyphs are drawn in, and nothing beside them', () => {
    const open = layout(SIZE.cols, SIZE.rows, { ...COCKPIT_DEMO.geometry, diff: true }).diff;
    const fold = foldGlyphAt(open, { folded: false });
    expect(fold).toEqual({ x: open.x + open.w - 2, y: SIZE.rows - 1 });
    expect(at(fold.x, fold.y)).toEqual({ kind: 'diffFold' });
    // The corner beside it and the border cell before it are the pane's, not the control's.
    expect(at(fold.x + 1, fold.y)).toEqual({ kind: 'pane', id: 'diff' });
    expect(at(fold.x - 1, fold.y)).toEqual({ kind: 'pane', id: 'diff' });
    // K2 is the demo with no diff; the rail flag is what a folded pane with a selection leaves on the geometry.
    const folded = { ...COCKPIT_PANES_DEMO, geometry: { ...COCKPIT_DEMO.geometry, rail: true } };
    const rail = layout(SIZE.cols, SIZE.rows, { ...folded.geometry, diff: false }).diff;
    const unfold = foldGlyphAt(rail, { folded: true });
    expect(unfold).toEqual({ x: SIZE.cols - 1, y: SIZE.rows - 1 });
    expect(targetAt(folded, unfold.x, unfold.y, SIZE)).toEqual({ kind: 'diffUnfold' });
    // The rest of the rail is nobody's, and the column before it is the work pane's own edge.
    expect(targetAt(folded, unfold.x, unfold.y - 1, SIZE)).toBeNull();
    expect(targetAt(folded, unfold.x - 1, 10, SIZE)?.kind).toBe('pane');
    // No selection, no rail: a frame with no diff and no rail flag has nothing at the surface's edge but the pane.
    expect(targetAt(COCKPIT_PANES_DEMO, SIZE.cols - 1, SIZE.rows - 1, SIZE)?.kind).toBe('pane');
  });

  it('the blank row between two crew entries answers nothing: it belongs to neither', () => {
    const [, workers] = headerRowsAt(SIZE.rows);
    expect(at(3, (workers ?? 0) + 4)).toBeNull();
  });

  it('the divider between the halves, which is what a drag moves', () => {
    const [, workers] = headerRowsAt(SIZE.rows);
    expect(at(10, (workers ?? 0) - 1)).toEqual({ kind: 'divider' });
  });

  it('the sidebar’s last column, which is what a drag resizes', () => {
    expect(at(DEFAULT_WIDTH - 1, 5)).toEqual({ kind: 'sidebarEdge', handle: false });
  });

  // §4.13: the control is the *cell* the glyph is in — column 24 of a 26-column sidebar — not the whole row.
  it('the collapse control is the one cell its glyph is drawn in', () => {
    expect(at(collapseColumn({ width: DEFAULT_WIDTH, collapsed: false }), SIZE.rows - 1)).toEqual({ kind: 'collapse' });
    expect(at(3, SIZE.rows - 1)).not.toEqual({ kind: 'collapse' });
  });

  it('a tab, by the columns it was drawn at', () => {
    const hit = at(DEFAULT_WIDTH + 3, 0);
    expect(hit?.kind).toBe('tab');
  });

  // The strip lays its chips out in **its own rectangle**: asking at an unbounded width is a strip that never
  // overflows, never grows its `<` and `>` and never scrolls, so every click answered a chip to the left of the
  // one under it and a click on `+` answered a chip at all (R20 review, blocker).
  it('a chip of an overflowing strip, by the columns it was actually drawn at', () => {
    const small = { cols: 80, rows: 24 };
    const overflowing = { ...COCKPIT_DEMO, tabs: { tabs: Array.from({ length: 7 }, (_, i) => ({ label: String(i + 1), id: `t${String(i + 1)}`, active: i === 0 })) } };
    const strip = cockpitScreen({ ...overflowing, cols: small.cols, rows: small.rows }).rows[0]?.cells.map((c) => c.text).join('') ?? '';
    const chip = (x: number): string => strip.charAt(x).trim();
    for (const x of [32, 41, 68]) {
      const hit = targetAt(overflowing, x, 0, small);
      expect(hit?.kind, `column ${String(x)}`).toBe('tab');
      expect(hit?.kind === 'tab' && hit.id, `column ${String(x)} draws ${chip(x)}`).toBe(`t${chip(x)}`);
    }
    // ` + ` is not a chip — answering one for it opened whichever tab happened to be under the arithmetic — but
    // it is a target of its own now (§B10): it opens the new-task dialog.
    expect(targetAt(overflowing, 78, 0, small)).toEqual({ kind: 'tab', id: NEW_TAB_HIT });
  });

  // A menu is an overlay: it takes the pointer before anything beneath it, or a click meant to dismiss it also
  // moves the session, focuses a pane, or runs whatever it landed on (R20 review, blocker).
  it('the row menu takes the pointer whole: a row of it runs, and everything else only closes it', () => {
    const items = ['what it is doing', 'diff', 'tell', 'pause', 'stop'];
    const open = { ...COCKPIT_DEMO, menu: { at: { x: 5, y: 20 }, items } };
    expect(targetAt(open, 10, 22, SIZE)).toEqual({ kind: 'menuItem', item: 1 });
    // Fifty columns to the right, inside a pane: this used to resolve to `stop` and kill a worker.
    expect(targetAt(open, 80, 25, SIZE)).toEqual({ kind: 'menuAway' });
    expect(targetAt(open, 10, 20, SIZE)).toEqual({ kind: 'menuAway' });
    for (const rows of [40, 12]) {
      const input = boardMenuFrame(inspectorFrame('ready', { theme: 'clay', depth: 'truecolor' }, { columns: 120, rows }), 6);
      const view = cockpitFrom(input);
      if (view.boardMenu === undefined) throw new Error('missing board menu');
      const size = { cols: 120, rows };
      const pane = paneInner(layout(size.cols, size.rows, view.geometry).diff, { bleed: true });
      const drawing = rowMenuLayout(pane, view.boardMenu.sheet);
      const frame = cockpitScreen(view).rows.map((r) => r.cells.map((cell) => cell.text).join(''));
      expect(frame.join('\n')).toContain('remove from the crew');
      const rect = layout(size.cols, size.rows, view.geometry).diff;
      const closed = cockpitFrom({ ...input, ui: { ...input.ui, rowMenu: null } });
      for (const [label, tab] of [['Board', 'board'], ['Changes', 'changes'], ['Review', 'review'], ['Checks', 'checks']] as const) {
        const x = frame[rect.y]?.indexOf(label, rect.x) ?? -1;
        expect(x).toBeGreaterThan(rect.x);
        expect(targetAt(closed, x, rect.y, size)).toEqual({ kind: 'boardTab', tab });
        expect(targetAt(view, x, rect.y, size)).toEqual({ kind: 'menuAway' });
      }
      for (const [offset, item] of drawing.picks.entries()) {
        expect(targetAt(view, drawing.rect.x + 2, drawing.rect.y + offset, size))
          .toEqual(item === null ? { kind: 'menuBlank' } : { kind: 'menuItem', item });
      }
      expect(targetAt(view, drawing.rect.x - 1, drawing.rect.y, size)).toEqual({ kind: 'menuAway' });
      const folded = { ...input, ui: { ...input.ui, diffPin: 'off' as const } };
      expect(targetAt(cockpitFrom(folded), drawing.rect.x + 2, drawing.rect.y, size))
        .toEqual(targetAt(cockpitFrom({ ...folded, ui: { ...folded.ui, rowMenu: null } }), drawing.rect.x + 2, drawing.rect.y, size));
    }
  });

  // A box drawn past the bottom loses its last rows silently, and ↑↓ still walked onto them (R20 review).
  it('a menu opened on a low row is held inside the screen, borders and all', () => {
    const items = ['what it is doing', 'diff', 'tell', 'pause', 'stop'];
    const low = { ...COCKPIT_DEMO, menu: { at: { x: 5, y: 37 }, items } };
    const rows = cockpitScreen({ ...low, cols: SIZE.cols, rows: SIZE.rows }).rows.map((r) => r.cells.map((c) => c.text).join(''));
    expect(rows.at(-1) ?? '').toContain('└');
    for (const label of items) expect(rows.some((r) => r.includes(label)), label).toBe(true);
    expect(targetAt(low, 10, 37, SIZE)).toEqual({ kind: 'menuItem', item: 3 });
  });

  it('a pane by its interior, and its border as a border', () => {
    expect(at(40, 20)?.kind).toBe('pane');
    expect(at(115, 20)).toEqual({ kind: 'pane', id: 'diff' });
  });

  it('a pane’s `✕` is its close mark, and the same cell of a pane without one is the pane', () => {
    const [first] = paneRects(COCKPIT_DEMO.tree, layout(SIZE.cols, SIZE.rows, { ...COCKPIT_DEMO.geometry, diff: true }).work);
    if (first === undefined) throw new Error('the demo has no pane');
    const closable = { ...COCKPIT_DEMO, panes: COCKPIT_DEMO.panes.map((p) => ({ ...p, closable: true })) };
    const x = first.rect.x + first.rect.w - 3;
    expect(targetAt(closable, x, first.rect.y, SIZE)).toEqual({ kind: 'paneClose', pane: first.id });
    expect(at(x, first.rect.y)?.kind).not.toBe('paneClose');
  });

  it('a split border is a border, not the pane behind it — that is what a drag grabs', () => {
    const border = at(60, 20);
    expect(border).toMatchObject({ kind: 'splitBorder', dir: 'beside' });
  });

  it('nothing at all over a blank row, rather than the nearest thing', () => {
    const [, workers] = headerRowsAt(SIZE.rows);
    expect(at(3, (workers ?? 0) - 3)).toBeNull();
  });

  // The dock's title folds it and the rest of its top rule drags it. The title's columns were measured here in
  // code units and against the whole of `d.title`, where the pane cuts it in cells and cuts it short: a repo
  // name longer than the dock is wide claimed the entire rule, so the edge could not be dragged at all, and a
  // name that draws wide put the fold a column or more off the word (R20 review of pass 3).
  describe('the dock’s top rule: the title folds, the rest drags', () => {
    const docked = (title: string) => ({ ...COCKPIT_DEMO, geometry: { ...COCKPIT_DEMO.geometry, dock: 14 }, dock: { title, lines: [], strip: { composer: { text: '' } } } });
    const top = (v: ReturnType<typeof docked>): number => layout(SIZE.cols, SIZE.rows, { ...v.geometry, diff: v.diff !== undefined }).dock.y;
    const kindAt = (v: ReturnType<typeof docked>, x: number): string => targetAt(v, x, top(v), SIZE)?.kind ?? 'none';

    it('answers the title on the word the frame drew, and the edge either side of it', () => {
      const v = docked('alpha');
      const x = layout(SIZE.cols, SIZE.rows, { ...v.geometry, diff: v.diff !== undefined }).dock.x;
      // ` alpha ` from the column after the corner: seven cells, and the rule on both sides of them.
      expect(kindAt(v, x)).toBe('dockEdge');
      for (const on of [1, 3, 7]) expect(kindAt(v, x + on), `column ${String(on)}`).toBe('dockTitle');
      expect(kindAt(v, x + 8)).toBe('dockEdge');
    });

    it('claims only the columns the title was cut down to, never the whole of the name', () => {
      // Folded, the rule also carries `collapsed`, so the title is cut ten columns shorter than the box. The
      // name was measured whole here, so those ten answered `dockTitle` and unfolded the dock where a drag was
      // meant — and on a name this long, so did every other column of the rule.
      const long = 'a-project-name-far-longer-than-any-dock-is-wide-and-then-some-more-of-it';
      const v = { ...docked(long), dock: { ...docked(long).dock, collapsed: true } };
      const r = layout(SIZE.cols, SIZE.rows, { ...v.geometry, diff: v.diff !== undefined }).dock;
      expect(kindAt(v, r.x + 1)).toBe('dockTitle');
      for (const back of [1, 5, 11]) expect(kindAt(v, r.x + r.w - back), `${String(back)} from the right`).toBe('dockEdge');
    });

    it('measures a name that draws wide in cells, not in code units', () => {
      const v = docked('プロジェクト');
      const r = layout(SIZE.cols, SIZE.rows, { ...v.geometry, diff: v.diff !== undefined }).dock;
      // Six characters, twelve cells: ` ` + 12 + ` ` is fourteen columns from the corner.
      expect(kindAt(v, r.x + 13)).toBe('dockTitle');
      expect(kindAt(v, r.x + 15)).toBe('dockEdge');
    });
  });
});

// The rows inside a pane are targets (slice #2): a press resolves to the line the pane drew there, through the
// same window arithmetic that drew it, and never to the border, the air, the living row or the bar's column.
describe('a row of a pane', () => {
  const TOTAL = 40;
  const lines = Array.from({ length: TOTAL }, (_, i) => [c('t2', `call ${String(i)}`)]);
  const hits = lines.map((_, i) => ({ kind: 'call' as const, id: `c${String(i)}`, open: i === TOTAL - 1 }));
  const live: Pane = { id: 'live', title: 'x', focused: true, lines, hits, back: 3, living: [c('t3', 'running')] };
  const view = { ...COCKPIT_DEMO, panes: [live, ...COCKPIT_DEMO.panes.filter((p) => p.id !== 'live')] };
  const work = layout(SIZE.cols, SIZE.rows, { ...COCKPIT_DEMO.geometry, diff: true }).work;
  const rect = paneRects(view.tree, work).find((r) => r.id === 'live')?.rect ?? work;
  const { field, top, width } = windowInto(live, rect);

  it('answers with the hit the drawn row carries, scrolled back and all', () => {
    const y = field.y + field.h - 1;
    expect(targetAt(view, field.x + 2, y, SIZE)).toEqual({ kind: 'paneRow', pane: 'live', hit: hits[top + field.h - 1] });
    expect(targetAt(view, field.x, field.y, SIZE)).toEqual({ kind: 'paneRow', pane: 'live', hit: hits[top] });
  });

  it('never for the living row, the bar’s column, the air or a border', () => {
    for (const [x, y] of [[field.x, rect.y + rect.h - 2], [field.x + width, field.y], [field.x, rect.y + 1], [rect.x, field.y]]) {
      expect(targetAt(view, x ?? 0, y ?? 0, SIZE)?.kind, `${String(x)},${String(y)}`).not.toBe('paneRow');
    }
  });

  it('a vendor pane’s picture belongs to the worker, and answers as the pane', () => {
    const vendor = { ...view, panes: [{ ...live, vendor: true }, ...view.panes.slice(1)] };
    expect(targetAt(vendor, field.x + 2, field.y + 2, SIZE)).toEqual({ kind: 'pane', id: 'live' });
  });
});

describe('the border between two panes', () => {
  const work = layout(SIZE.cols, SIZE.rows, { ...COCKPIT_DEMO.geometry, diff: true }).work;

  it('carries which way the split runs and the path to it, and a cell beside it still counts (±1)', () => {
    const second = paneRects(COCKPIT_DEMO.tree, work)[1]?.rect;
    if (second === undefined) throw new Error('one pane');
    const hit = at(second.x, 10);
    expect(hit).toMatchObject({ kind: 'splitBorder', dir: 'beside', path: [] });
    expect(at(second.x - 1, 10)?.kind).toBe('splitBorder');
    expect(at(second.x + 1, 10)?.kind).toBe('splitBorder');
    expect(at(second.x + 2, 10)?.kind).toBe('pane');
  });

  it('a horizontal border answers too, which the old test never reached', () => {
    const under = { ...COCKPIT_DEMO, tree: { dir: 'under' as const, at: 0.5, a: { pane: 'live' }, b: { pane: 'shell' } } };
    const second = paneRects(under.tree, work)[1]?.rect;
    if (second === undefined) throw new Error('one pane');
    expect(targetAt(under, second.x + 10, second.y, SIZE)).toMatchObject({ kind: 'splitBorder', dir: 'under', path: [] });
    expect(targetAt(under, second.x + 10, second.y + 3, SIZE)?.kind).toBe('pane');
  });

  it('a pane’s outer edge is no split: it answers as the pane', () => {
    expect(at(work.x, 10)).toEqual({ kind: 'pane', id: 'live' });
  });
});

// The diff pane's rows answer too (slice #2, the critic's two-way link): a file's row folds its change, and an
// open hunk's head names its file, so a press on it reaches back to the worker's own edit of that file. Read
// off the pane as `diffPane` drew it.
describe('the rows of the diff pane', () => {
  const diff = COCKPIT_DEMO.diff;
  if (diff === undefined) throw new Error('no diff');
  const rect = layout(SIZE.cols, SIZE.rows, { ...COCKPIT_DEMO.geometry, diff: true }).diff;
  const pane = diffPane(diff, rect);
  const { field } = windowInto(pane, rect);
  const rowOf = (text: RegExp): number => pane.lines.slice(0, pane.lines.length).findIndex((line) => text.test(line.map((cell) => cell.text).join('').trimEnd()));

  it('a hunk head names its file, and the lines under it name nothing', () => {
    const head = rowOf(/^ {2}limiter\.ts:118$/u);
    expect(head).toBeGreaterThan(0);
    expect(at(field.x + 2, field.y + head)).toEqual({ kind: 'paneRow', pane: 'diff', hit: { kind: 'file', file: 'src/http/limiter.ts' } });
    expect(at(field.x + 2, field.y + head + 1)).toEqual({ kind: 'pane', id: 'diff' });
  });

  it('a file row folds its change, and says which way it is drawn', () => {
    const open = rowOf(/^▾ limiter\.ts +\+94$/u);
    const shut = rowOf(/^▸ upload\.ts +\+6 −41$/u);
    expect(open).toBeGreaterThan(0);
    expect(at(field.x + 2, field.y + open)).toEqual({ kind: 'paneRow', pane: 'diff', hit: { kind: 'fold', file: 'src/http/limiter.ts', open: true } });
    expect(at(field.x + 2, field.y + shut)).toEqual({ kind: 'paneRow', pane: 'diff', hit: { kind: 'fold', file: 'src/http/upload.ts', open: false } });
  });
});
