import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { differences, gridOfCapture, gridOfScreen, reportOf, type Grid } from './capture.js';
import { THUMB, TRACK } from '../../../ui/screens/scroll.js';
import { STATES, UNBUILT } from './states.js';
import { cockpitScreen, type View } from '../../../ui/screens/cockpit.js';
import { aboveRect } from '../../../ui/screens/cockpit-dock.js';
import { aboveOf } from '../../../ui/screens/dock-above.js';
import { excusedRows, halfMaxes, halfRowsAt, headerRowsAt, NEW_WORD } from '../../../ui/screens/cockpit-sidebar.js';
import { gripsOf } from '../../../ui/screens/grips.js';
import { collapseColumn } from '../../../ui/screens/cockpit-hit.js';
import { paneRects } from '../../../ui/screens/cockpit-panes.js';
import { GRIP_CELLS, layout, type Rect } from '../../../ui/screens/layout.js';
import type { Look } from '../../../ui/caps.js';
import { groundOf, inkOf } from '../../../ui/theme.js';
import { paintOf, surfaceBackground } from '../../../ui/paint/paint.js';

const SIZES = [[120, 40], [80, 24], [50, 20]] as const;

/** The look the captures are compared in: every colour named, in the theme the cockpit ships with. */
const LOOK: Look = { depth: 'truecolor', theme: 'clay' };

/** The section words, and nothing else on those rows: ` workers` is the longest of the four (` spaces`,
 *  ` agents`, ` repos`, ` workers`), so eight columns covers the difference and leaves the rest under the gate. */
const WORD = 8;

const BORDER = 1;
const SIDES = 2;

/** The interior of a pane: whatever process ran in it, which was a coding CLI on herdr's side and a Briefy
 *  worker on ours. Never the border — that is drawn by the same code on both sides and is under the gate. */
const interior = (rect: Rect): Rect => ({ x: rect.x + BORDER, y: rect.y + BORDER, w: Math.max(0, rect.w - SIDES), h: Math.max(0, rect.h - SIDES) });

/** The border ring of a pane, as four rectangles. herdr spends no border on a *lone* pane and the cockpit
 *  always draws one (the design system P1), so on a single-pane state those cells are content on herdr's side
 *  and rule on ours — the one deliberate deviation, masked as **itself**.
 *
 *  It used to be masked by an inset of zero, which quietly swallowed the whole pane: on twelve of the
 *  twenty-seven comparisons the title row, the corners and every border cell went unchecked, and the one thing
 *  this project changed on purpose was the one thing the gate could not see. */
const ring = (rect: Rect): readonly Rect[] => [
  { x: rect.x, y: rect.y, w: rect.w, h: BORDER },
  { x: rect.x, y: rect.y + rect.h - BORDER, w: rect.w, h: BORDER },
  { x: rect.x, y: rect.y, w: BORDER, h: rect.h },
  { x: rect.x + rect.w - BORDER, y: rect.y, w: BORDER, h: rect.h },
];

/** The row between the two sidebar halves. herdr draws it in `surface_dim` — its own terminal background, so
 *  the rule is there and invisible; the owner's §A5 says ours is `surface1` and meant to be seen. Two tokens for
 *  one glyph, by instruction, so the row is masked as **itself** rather than the rule being quietly softened
 *  back to herdr's. It is one row of twenty-five columns and nothing else. */
const divider = (rows: number, sidebar: Rect): Rect => ({ x: sidebar.x, y: Math.max(0, (headerRowsAt(rows)[1] ?? 0) - 1), w: sidebar.w, h: 1 });

/** The repos half's own footer. The capture reads ` new`; the owner asked for `+ new` (2026-09-08) so that the
 *  one thing on the sidebar that *makes* something wears the accent. It is masked as **itself**: one row, the
 *  width of the word and nothing beyond it — `menu` at the other end of the same row stays under the gate, and
 *  so does every other row of the half. The row is where `cockpit-hit.ts` finds it, two above the divider. */
const FOOTER_BACK = 2;
const footerWord = (rows: number, sidebar: Rect): readonly Rect[] => {
  const divider = (headerRowsAt(rows)[1] ?? 0) - 1;
  const y = divider - FOOTER_BACK + 1;
  return y <= 0 || sidebar.w <= 0 ? [] : [{ x: sidebar.x, y, w: Math.min(NEW_WORD.length, sidebar.w), h: 1 }];
};

/** The fold control's glyph on the sidebar's last row. herdr's `«` is `overlay0`; the owner asked for it in the accent,
 *  as `+ new`'s `+` wears it (task row 100). Masked as **itself**: the one cell `collapseColumn` says it is drawn in
 *  (R7), folded or not — the rest of the row stays under the gate. */
const foldCell = (v: Parameters<typeof cockpitScreen>[0], rows: number, sidebar: Rect): Rect => ({
  x: sidebar.x + collapseColumn({ width: sidebar.w, collapsed: v.geometry?.collapsed === true }),
  y: rows - 1,
  w: 1,
  h: 1,
});

/** Everything excused, and nothing else (acceptance §5: "mask limited to pane interiors, the diff pane, the
 *  composer rows and the eight header columns where the words differ"). The dialogs and the card used to be
 *  masked whole — they had a row and a column of air herdr's have not — and both are back under the gate since
 *  §0 was measured against the capture. Since 2026-09-16 the settings dialog and the toast are **ours**, typed
 *  by hand from the reference CLI's grammar (`states.ts`), and are under the gate whole.
 *
 *  Two things are the owner's own follow-up. The section rule is above. The other is the **state word**: herdr
 *  offers `state_text` as a token and its own default agent rows carry none, so the captures have nothing
 *  there, and §B9 puts the word on every worker entry. It is masked as *itself* — and as itself means row by
 *  row, each in its own word's columns, which is where the sidebar's own `excusedRows` says it drew them (R7:
 *  nothing here re-derives which rows the half is showing). Everything else on those rows — the mark, the name, the
 *  fields, the bar — stays under the gate, and so do the gaps between entries, every entry's second row, and
 *  the half's own header.
 *
 *  It used to be one rectangle as wide as the **widest** word over every row of the half, from the header down.
 *  On a lone-pane 120x40 frame that excused 190 cells to cover a single `idle` worker's six, and it covered
 *  `grouped` on the agents header. It is also why `stopping` joining the word table read as a cost to this gate
 *  at all: one column wider × nineteen rows took 19 cells off what the capture checks. Per row it takes none —
 *  a longer word costs only its own row (the R20 review of pass 3).
 *
 *  One more since 2026-09-17, the owner's own ask and masked as itself, read off the sidebar's own windowing
 *  (R7). **A focused repo's branch**: herdr's is mauve, ours is the step under the name — the branch's own
 *  columns on its own row. Both come from the sidebar's `excusedRows`. A lifted entry's air was excused for a
 *  morning that day and is gone with the box it excused: the lift is the entry's two rows, as herdr's is, and
 *  the gaps between entries are under the gate whole. */
const sidebarMask = (v: Parameters<typeof cockpitScreen>[0], rows: number, sidebar: Rect): readonly Rect[] =>
  sidebar.w <= 0 ? [] : [...headerRowsAt(rows).map((y) => ({ x: sidebar.x, y, w: Math.min(WORD, sidebar.w), h: 1 })), divider(rows, sidebar), ...footerWord(rows, sidebar), foldCell(v, rows, sidebar), ...excusedRows(v.sidebar, sidebar), ...scrollMarks(v, rows, sidebar)];

/** A half's header and the blank row under it: its scroll mark starts beneath them (`cockpit-sidebar.ts section`). */
const HEAD_ROWS = 2;
/** The mark's column: the last before the sidebar's own edge. */
const MARK_BACK = 2;

/** **A half's scroll mark** — ours since 2026-11-11, the owner's own design: a thin mark with no track drawn, where
 *  herdr draws its thumb over a track in one glyph. Masked as **itself** (R7): the one column the mark rides in,
 *  beside the rows of a half that overflows (`halfMaxes`, the sidebar's own reading) and of no other — a half that
 *  fits has no mark on either side, and stays under the gate whole. A folded sidebar draws none. */
const scrollMarks = (v: Parameters<typeof cockpitScreen>[0], rows: number, sidebar: Rect): readonly Rect[] => {
  if (v.geometry?.collapsed === true || sidebar.w < MARK_BACK) return [];
  const max = halfMaxes(v.sidebar, rows);
  const heads = headerRowsAt(rows);
  const shown = halfRowsAt(rows, v.sidebar.foot);
  return (['repos', 'workers'] as const).flatMap((half, i) => (max[half] === 0 ? [] : [{ x: sidebar.x + sidebar.w - MARK_BACK, y: (heads[i] ?? 0) + HEAD_ROWS, w: 1, h: shown[i] ?? 0 }]));
};

/** The dock's interior, **less the rows the toasts take** (`12-toast`, ours since 2026-09-16). The toast rows
 *  are what that state is about and are gated cell for cell; the conversation and the composer around them are
 *  another lane's rows tonight (the dock's typography), and a golden that froze them would fail on the very
 *  change that lane is making. Read off `aboveRect` — the arithmetic that placed the rows — never counted here. */
const dockMask = (v: Parameters<typeof cockpitScreen>[0], r: { readonly dock: Rect; readonly work: Rect }): readonly Rect[] => {
  const d = v.dock;
  const dock = r.dock;
  if (d === undefined || dock.h <= 0) return [];
  const inner = interior(dock);
  const above = aboveRect(d, dock, aboveOf(v));
  const under = above.y + above.h;
  return [
    { ...inner, h: Math.max(0, Math.min(inner.y + inner.h, above.y) - inner.y) },
    { ...inner, y: under, h: Math.max(0, inner.y + inner.h - under) },
  ].filter((m) => m.h > 0);
};

/** The drag handles (T20, the owner's own design): three cells at the centre of the rail and of every split
 *  border, where herdr draws its plain rule. Masked as **themselves** — the cells `gripsOf` put them in and no
 *  more (R7) — so the rest of each edge stays under the gate. */
const maskFor = (v: Parameters<typeof cockpitScreen>[0], cols: number, rows: number): readonly Rect[] => {
  const r = layout(cols, rows, { ...v.geometry, diff: v.diff !== undefined });
  const rects = paneRects(v.tree, r.work).map((p) => p.rect);
  const lone = rects.length === 1;
  return [...sidebarMask(v, rows, r.sidebar), ...rects.map(interior), ...(lone ? rects.flatMap(ring) : []), ...dockMask(v, r), ...gripsOf(v, r).flatMap((g) => g.cells.map((c) => ({ x: c.x, y: c.y, w: 1, h: 1 })))];
};

/** The cells of `grid` inside `rect`, each as `map` says it; every other cell as it is. */
const within = (grid: Grid, rect: Rect, map: (cell: Grid[number][number], x: number) => Grid[number][number]): Grid =>
  grid.map((row, y) => (y < rect.y || y >= rect.y + rect.h ? row : row.map((cell, x) => (x < rect.x || x >= rect.x + rect.w ? cell : map(cell, x)))));

/** Translate only the retired sidebar decoration in the frozen reference captures.
 *  Keep the old files intact, every coordinate and colour, and all other cells under comparison.
 *  Blank padding replaces the thin block edges; scrollbar colours still distinguish thumb and track. */
const currentSidebar = (grid: Grid, sidebar: Rect): Grid => within(grid, { ...sidebar, w: sidebar.w - 1 }, (cell, x) => {
  if ((cell.ch === '▂' || cell.ch === '▔') && cell.fg === paintOf(LOOK, inkOf('activeRowBg')).color) {
    return { ...cell, ch: ' ', fg: paintOf(LOOK, 'plain').color };
  }
  if (x === sidebar.x + sidebar.w - 2 && cell.ch === '▕') {
    return { ...cell, ch: cell.fg === paintOf(LOOK, inkOf('surfaceDim')).color ? TRACK : THUMB };
  }
  return cell;
});

/** Translate the tab strip of the frozen reference captures into what the strip wears now (`cockpit-tabs.ts`, the
 *  owner, 2026-11-28: its fills were carried into the window's padding by a terminal that extends its edge cells): no
 *  ground on any of its cells, and the chip that was contrast on the accent is the accent in bold. The old files stay
 *  intact, and every glyph, column and other ink of the strip stays under comparison. */
const currentStrip = (grid: Grid, strip: Rect): Grid => {
  const fill = surfaceBackground(groundOf('selectionBg'), LOOK);
  return within(grid, strip, (cell) => (cell.bg === fill ? { ...cell, bg: '', fg: paintOf(LOOK, inkOf('accent')).color, bold: true } : { ...cell, bg: '' }));
};

/** Translate the folded sidebar of the frozen reference captures into what it wears now (`cockpit-sidebar.ts
 *  compactRow`, 2026-11-28: its first entry is the screen's top row, so the same terminal carried that fill too): no
 *  ground under the entry you are on, and its number in bold. Every glyph, column and ink stays under comparison. */
const currentFolded = (grid: Grid, sidebar: Rect): Grid => {
  const fill = surfaceBackground(groundOf('activeRowBg'), LOOK);
  return within(grid, { ...sidebar, w: sidebar.w - 1 }, (cell) => (cell.bg !== fill ? cell : { ...cell, bg: '', ...(/\d/u.test(cell.ch) ? { bold: true } : {}) }));
};

/** Translate the expanded repos half of the frozen reference captures into what it wears now (`cockpit-sidebar.ts
 *  REPOS_HALF`, the owner, 2026-12-13): each entry's two rows pulled up to two apart, no gap between entries, the rows
 *  they left the sidebar's blank, and no fill under the entry you are on. Every glyph and ink of the entries, and the
 *  half's last row with herdr's footer on it, stay under comparison. Every state's repos fit unscrolled. A dialog or
 *  menu over the half (`over`) stands where it stands on both sides: its cells are left where they are, and a row
 *  pulled up from under one reads the sidebar's blank there. */
const currentRepos = (grid: Grid, o: { readonly sidebar: Rect; readonly rows: number; readonly count: number; readonly foot: Parameters<typeof halfRowsAt>[1]; readonly over: (x: number, y: number) => boolean }): Grid => {
  const top = o.sidebar.y + (headerRowsAt(o.rows)[0] ?? 0) + HEAD_ROWS;
  const shown = halfRowsAt(o.rows, o.foot)[0];
  const herdr = { pitch: 3, rows: 2 };
  const drawn = Math.min(o.count, Math.floor(shown / herdr.rows));
  const blank = grid[top - 1];
  const fills = new Set([surfaceBackground(groundOf('activeRowBg'), LOOK), surfaceBackground(groundOf('selectionBg'), LOOK)]);
  return grid.map((row, y) => {
    const at = y - top;
    if (at < 0 || at >= Math.min(shown - 1, drawn * herdr.pitch - 1) || blank === undefined) return row;
    const from = at < drawn * herdr.rows ? top + Math.floor(at / herdr.rows) * herdr.pitch + (at % herdr.rows) : top - 1;
    return row.map((cell, x) => {
      if (x < o.sidebar.x || x >= o.sidebar.x + o.sidebar.w - 1 || o.over(x, y)) return cell;
      const pulled = (o.over(x, from) ? blank[x] : grid[from]?.[x]) ?? cell;
      return fills.has(pulled.bg) ? { ...pulled, bg: '' } : pulled;
    });
  });
};

/** …and the narrow shape's header (`cockpit.ts headerRows`), for the same reason: neither of its two bands, and the
 *  rule between them in the hairline that is meant to be seen, where it was the terminal's own colour. */
const currentHeader = (grid: Grid, header: Rect): Grid => {
  const hidden = paintOf(LOOK, inkOf('surfaceDim')).color;
  return within(grid, header, (cell) => ({ ...cell, bg: '', ...(cell.ch === '│' && cell.fg === hidden ? { fg: paintOf(LOOK, inkOf('surface1')).color } : {}) }));
};

/** The cells a menu or a dialog draws: what the frame shows differently without them. */
const drawnOver = (view: View, got: Grid, size: { readonly cols: number; readonly rows: number }): ((x: number, y: number) => boolean) => {
  const { menu, modals, ...under } = view;
  const bare = menu === undefined && modals === undefined ? got : gridOfScreen(cockpitScreen(under), { ...size, look: LOOK });
  return (x, y) => JSON.stringify(got[y]?.[x]) !== JSON.stringify(bare[y]?.[x]);
};

describe('every herdr reference state against our own frame', () => {
  for (const [name, bySize] of Object.entries(STATES)) {
    for (const [cols, rows] of SIZES) {
      const key = `${String(cols)}x${String(rows)}`;
      const v = bySize[key];
      const file = `src/evals/shared/screens/reference/${name}-${key}.ans`;
      if (v === undefined || !existsSync(file)) continue;
      it(`${name} at ${key}`, () => {
        const view = { ...v, id: 'X', name: 'x', cols, rows };
        const { sidebar, tabbar, header } = layout(cols, rows, { ...view.geometry, diff: view.diff !== undefined });
        const captured = currentSidebar(gridOfCapture(readFileSync(file, 'utf8'), { cols, rows, look: LOOK }), sidebar);
        const folded = view.geometry?.collapsed === true;
        const got = gridOfScreen(cockpitScreen(view), { cols, rows, look: LOOK });
        const over = drawnOver(view, got, { cols, rows });
        const want = currentHeader(currentStrip(folded ? currentFolded(captured, sidebar) : currentRepos(captured, { sidebar, rows, count: view.sidebar.repos.length, foot: view.sidebar.foot, over }), tabbar), header);
        if (name === '11-modal') {
          const text = got.map((row) => row.map((cell) => cell.ch).join(''));
          // At 80x24 the list is windowed round the bar, and the Work tab's last rows stand below it.
          expect(text.some((line) => /Suggest next message +on {3}off/u.test(line))).toBe(true);
          if (cols === 120) expect(text.some((line) => /Fast mode +ask {3}on {3}off/u.test(line)) && text.some((line) => /Planned work budget +\$20/u.test(line)) && text.some((line) => /Daily budget +\$50/u.test(line))).toBe(true);
          const focusedAt = text.findIndex((line) => line.includes('❯ Mode'));
          expect(focusedAt).toBeGreaterThanOrEqual(0);
          const focused = text[focusedAt] ?? '';
          expect(got[focusedAt]?.[focused.indexOf('Mode')]).toMatchObject({ fg: paintOf(LOOK, inkOf('accent')).color, bold: true });
          expect(got[focusedAt]?.[focused.indexOf('auto-edits')]).toMatchObject({ fg: paintOf(LOOK, inkOf('panelBg')).color, bg: surfaceBackground(groundOf('selectionBg'), LOOK), bold: true });
        }
        const diffs = differences(want, got, { cols, rows, mask: maskFor(view, cols, rows) });
        expect(reportOf(diffs)).toEqual([]);
      });
    }
  }

  /** How many cells a set of rectangles actually covers — the overlapping ones counted once, which is what
   *  "how much of the frame is excused" means. */
  const area = (rects: readonly Rect[]): number => {
    const seen = new Set<string>();
    for (const m of rects) for (let y = m.y; y < m.y + m.h; y += 1) for (let x = m.x; x < m.x + m.w; x += 1) seen.add(`${String(x)},${String(y)}`);
    return seen.size;
  };

  it('the mask leaves most of the frame under the gate, not most of it excused', () => {
    const v = STATES['01-single-pane']?.['120x40'];
    expect(v).toBeDefined();
    if (v === undefined) return;
    // A lone pane is the state that excuses the most: its whole interior *and* its own ring, because herdr
    // spends no border on one. Even there the chrome — which is what this gate is for — is nearly all compared.
    //
    // **The numbers, counted rather than recalled** (the R20 review of pass 3). P5 stepped this budget 900 →
    // 890 and its note said the cost was "four cells, 896 against 900". It was **19**: the mask was one
    // rectangle as wide as the widest word over all nineteen rows of the half, `stopping` made it a column
    // wider, and the frame left under the gate went 915 → 896. 900 was the budget, never the measurement, and
    // a note that understates what was given up is the one thing the owner cannot check for themselves.
    //
    // Masked row by row in each word's own columns, this state left **1080** cells under the gate — the
    // rectangle covered 190 to excuse one `idle` worker's six — and a longer state word costs nothing at all
    // beyond its own row, so the word table growing never moves this budget.
    //
    // It stepped 1000 → 950 for a morning (2026-09-17) while a lifted entry's air was excused — four rows of
    // 25 on this state — and back to 1000 the same day when the box went. What stays excused of the owner's
    // is the focused branch, the four cells of `main`: **1076** under the gate, counted.
    //
    // 1000 → 950 on 2026-09-23 (the owner): the lips over and under a focused entry, two rows of 25, and
    // `+ new` moved onto the repos header, with herdr's `menu` gone — **966** under the gate, counted.
    //
    // 966 → 965 on 2026-10-08 (the owner, task row 100): the `«` in the accent, its one cell.
    const mask = maskFor({ ...v, id: 'X', name: 'x' }, 120, 40);
    expect(120 * 40 - area(mask)).toBeGreaterThan(950);
    // The sidebar carries the two rows the owner's own follow-up excuses — the section rule and the state
    // word — and nothing else: better than three quarters of it is still cell-for-cell against the capture.
    const sidebar = layout(120, 40, {}).sidebar;
    const covered = area(mask.map((m) => ({ x: Math.max(m.x, sidebar.x), y: m.y, w: Math.max(0, Math.min(m.x + m.w, sidebar.x + sidebar.w) - Math.max(m.x, sidebar.x)), h: m.h })));
    expect(sidebar.w * sidebar.h - covered).toBeGreaterThan((sidebar.w * sidebar.h * 3) / 4);
  });

  it('masks a lone pane’s border as the deviation it is, and every other pane’s border not at all', () => {
    const one = STATES['01-single-pane']?.['120x40'];
    const four = STATES['04-four-panes']?.['120x40'];
    expect(one).toBeDefined();
    expect(four).toBeDefined();
    if (one === undefined || four === undefined) return;
    const rect = paneRects(one.tree, layout(120, 40, { ...one.geometry, diff: false }).work)[0]?.rect;
    expect(rect).toBeDefined();
    if (rect === undefined) return;
    // How many rectangles of a mask are the sidebar's, so the panes' can be read off the rest. Counted per
    // state, not once: the state word is masked row by row now, so a state with three workers in the crew
    // carries more sidebar rectangles than one with a single worker.
    const chromeOf = (v: typeof one, geometry: Parameters<typeof layout>[2]): number => sidebarMask({ ...v, id: 'X', name: 'x' }, 40, layout(120, 40, geometry).sidebar).length;
    // The grips (T20): the rail's three cells on every state, and three per split border. Counted off the same
    // `gripsOf` the mask reads, so a grip that moved or grew would fail here rather than widen the mask.
    const gripsOn = (v: typeof one): number => GRIP_CELLS * gripsOf({ ...v, id: 'X', name: 'x' }, layout(120, 40, { ...v.geometry, diff: false })).length;
    expect(gripsOn(one)).toBe(GRIP_CELLS);
    expect(gripsOn(four)).toBe(GRIP_CELLS * 4);
    // A lone pane: the interior plus its own ring and the rail's grip, and not one cell more.
    const lone = maskFor({ ...one, id: 'X', name: 'x' }, 120, 40);
    expect(area(lone.slice(chromeOf(one, { ...one.geometry, diff: false })))).toBe(rect.w * rect.h + gripsOn(one));
    // Four panes: every border stays under the gate, so the masked area is the four interiors and the grips alone.
    const many = maskFor({ ...four, id: 'X', name: 'x' }, 120, 40);
    const rects = paneRects(four.tree, layout(120, 40, { ...four.geometry, diff: false }).work).map((p) => p.rect);
    expect(area(many.slice(chromeOf(four, { ...four.geometry, diff: false })))).toBe(area(rects.map(interior)) + gripsOn(four));
  });

  it('every state has a frame — nothing is skipped', () => {
    expect(Object.keys(UNBUILT)).toEqual([]);
    expect(Object.keys(STATES)).toHaveLength(14);
  });
});
