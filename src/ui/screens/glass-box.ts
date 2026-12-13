// Floating panels use the shared thin rounded border. Their dimensions,
// content padding, scrolling and pointer bounds stay the same.
// It stands flush with the right end of the bar it opened from, its foot on the row above the dock — over the word you
// pressed, never over the line you type on. Below 256 colours no ground is painted and the edges degrade to the
// hairline, as the board's lips do.
//
// **The card tray** is the same glass grown up out of the composer (the owner, 2026-10-14, the approved Liquid Glass
// design): every card — a plan, a permission, a question, the git card, a key — stands here, one home always. The
// composer's glass is its foot, so the card and the line you answer it on are one shape, never glass on glass:
//
//     ╭───────────────────────────────╮   its top line, lit in the card's tint: lilac for a plan, amber for one that asks
//     │#58 is asking                  │   the dialog's own rows, unchanged: the title, what is asked (it scrolls), the
//     │ Do you want to proceed?       │   sentence, the numbered options under `❯`, the legend
//     │ ❯ 1. start                    │
//     │                               │   the composer's own top row, turned into the tray's body
//     │❯ Answer the card, or type     │   the line you type on, where it always is
//     ╰───────────────────────────────╯   the composer's foot, then the bar
//
// Its edges are the frosted glass's thin rounded line (`glass.ts RIM`), as the composer's are (the owner,
// 2026-10-14: the half-cell edges read as two thick bands).
//
// As wide as the composer, from its own first row up as far as the card needs and the screen has: what is asked scrolls
// and the answers stay pinned at its foot. In the chat the conversation gives up the rows it stands over; over a
// terminal it stands over the program's last rows, which are never resized (`cockpit-dock.ts`). It grows and shrinks on
// the motion clock (`engine/motion.ts`), and a frame draws it as tall as it has grown.
import { legend, legendAt, type Key } from './dialog.js';
import { wipe, type Canvas } from './canvas.js';
import { modalScrolls, within } from './cockpit-dialog.js';
import { edgeAt, FOOT, GLASS_SIDE, LEFT, LINE_SIDE, RIGHT, RIM } from './glass.js';
import type { Cell, Ink } from '../paint/model.js';
import { cellsWide } from '../paint/lay.js';
import type { Modal, Tint } from './cockpit.js';
import { EDGE_ROWS } from './dialog-box.js';
import { modalRows, onRow, regionOf, roomFor, windowed, type ModalHit, type ModalRow } from './dialog-rows.js';
import type { Rect } from './layout.js';
import { thumbsOf, windowOf, type Room } from './scroll.js';

/** Where a sheet may stand: the room above the dock's foot, and the column the bar it belongs to ends at. */
export type GlassRoom = { readonly held: Rect; readonly right: number; readonly cols: number };

/** The legend sits one column in from the words, as a dialog's does: its own indent takes the other. */
const LEGEND_X = GLASS_SIDE - 1;
/** The rim, the foot, and the blank row between the words and the legend. */
const CHROME_ROWS = 3;
/** The shadow's one column. */
const SHADOW = 1;
/** Both sides of the words, and the rim and the foot. */
const SIDES = 2;
const EDGES = 2;

/** The rows the sheet holds, with what each stands for — the words, a blank, the legend — cut to the room: blank rows
 *  go first, then rows from the end of the words, so the title and the context are the last thing a short screen loses. */
const fitted = (m: Modal, width: number, room: number): { readonly rows: readonly (readonly Cell[])[]; readonly picks: readonly (number | null)[]; readonly legendAt: number; readonly region: Room; readonly keys: readonly Key[] } => {
  const words = [...(m.id === 'usage' ? [{ cells: [], pick: null }] : []), ...m.cells.map((cells, i) => ({ cells, pick: m.picks?.[i] ?? null }))];
  const compactKeys = (m.keys ?? []).filter((key) => key.key !== '↑↓');
  const fits = words.filter((word) => word.cells.length > 0 || word.pick !== null).length <= room - CHROME_ROWS - legend(compactKeys, width).length;
  const shownKeys = m.id === 'usage' && fits ? compactKeys : m.keys ?? [];
  const keys = legend(shownKeys, width);
  const space = Math.max(0, room - CHROME_ROWS - keys.length);
  const content = words.length <= space ? words : words.filter((w) => w.cells.length > 0 || w.pick !== null);
  const kept = windowOf(content, { shown: space, back: m.scroll ?? 0, anchor: 'top' });
  return { rows: [...kept.map((w) => w.cells), [], ...keys], picks: kept.map((w) => w.pick), legendAt: kept.length + 1, region: { total: content.length, shown: space }, keys: shownKeys };
};

/** How wide the sheet's words are: its widest row, never narrower than the legend. */
const wordsWide = (m: Modal): number => Math.max(...m.cells.map(cellsWide), ...legend(m.keys ?? [], Number.MAX_SAFE_INTEGER).map(cellsWide), 0);

/** Where the sheet lands, and its rows. One owner, because the pointer reads the very rows drawn (M1). */
const sheet = (m: Modal, g: GlassRoom): { readonly rect: Rect; readonly width: number } & ReturnType<typeof fitted> => {
  const width = Math.max(0, Math.min(wordsWide(m), g.right - g.held.x - SHADOW - SIDES * GLASS_SIDE));
  // One column short of the bar's end: the shadow down its right side stands in the bar's own columns.
  const w = Math.min(g.right - g.held.x - SHADOW, width + SIDES * GLASS_SIDE);
  const f = fitted(m, width, g.held.h);
  const h = Math.min(g.held.h, f.rows.length + EDGES);
  return { rect: { x: Math.max(g.held.x, g.right - SHADOW - w), y: g.held.y + g.held.h - h, w, h }, width, ...f };
};

/** The engine and the glass share the same scroll window, including fitted blank rows and the legend. */
export const glassRegion = (m: Modal, g: GlassRoom): Room => sheet(m, g).region;

const rightGlyph = (o: { readonly frosted: boolean; readonly thumb: boolean }): string => o.thumb ? '┃' : o.frosted ? LINE_SIDE : RIGHT;

/** The sheet, drawn. Says where, so the frame can tell whether the caret it has is under it. */
export const drawGlass = (canvas: Canvas, m: Modal, g: GlassRoom): Rect => {
  const { rect, rows, legendAt: legendFrom, region } = sheet(m, g);
  const thumbs = thumbsOf({ ...region, back: m.scroll ?? 0, anchor: 'top' });
  const { x, y, w, h } = rect;
  const last = x + w - 1;
  const frosted = m.id === 'usage';
  const rim = RIM;
  const foot = FOOT;
  if (last + SHADOW < g.cols) canvas.ground({ x: last + SHADOW, y: y + 1, w: SHADOW, h: h - 1 }, 'sink');
  for (let i = 0; i < w; i += 1) {
    canvas.glyph(x + i, y, { ink: 'sheen', text: edgeAt(rim, i, w) });
    canvas.glyph(x + i, y + h - 1, { ink: frosted ? 'track' : 'raised', text: edgeAt(foot, i, w) });
  }
  wipe(canvas, { x: x + 1, y: y + 1, w: w - SIDES, h: h - EDGES }, 'raise');
  rows.slice(0, h - EDGES).forEach((cells, i) => {
    canvas.glyph(x, y + 1 + i, { ink: frosted ? 'track' : 'raised', text: frosted ? LINE_SIDE : LEFT });
    canvas.glyph(last, y + 1 + i, { ink: frosted ? 'track' : 'raised', text: rightGlyph({ frosted, thumb: thumbs[i] === true }) });
    const from = i >= legendFrom ? LEGEND_X : GLASS_SIDE;
    canvas.put(x + from, y + 1 + i, cells, w - from - GLASS_SIDE);
  });
  return rect;
};

/** What the pointer is on, on the sheet: the filled button and the legend's keys are the keys they stand for, the
 *  rest of the sheet swallows the press, and outside it is `away` — which every dialog answers as Esc. */
export const glassHit = (m: Modal, g: GlassRoom, at: { readonly x: number; readonly y: number }): ModalHit => {
  const s = sheet(m, g);
  if (!within(s.rect, { col: at.x, row: at.y })) return { kind: 'away' };
  const line = at.y - s.rect.y - 1;
  if (line >= 0 && line < s.picks.length) return s.picks[line] === 0 ? { kind: 'key', key: '↵' } : { kind: 'chrome' };
  const key = line >= s.legendAt ? legendAt(s.keys, s.width, { line: line - s.legendAt, column: at.x - s.rect.x - LEGEND_X }) : null;
  return key === null ? { kind: 'chrome' } : { kind: 'key', key: key.key };
};

/** **Where the tray stands** (`cockpit-dialog.ts`): `line` is the composer's first row — its lit edge, or a fold's air —
 *  which the tray turns into its own body, and its columns are the composer's glass; `top` the highest row it may rise
 *  to; `shown` how many rows of it this frame draws, that row included. `stands`: there is no line under it — the keys
 *  went back to a terminal, and its glass shrinks onto the bar — so its last row is its foot. */
export type TrayRoom = { readonly line: Rect; readonly top: number; readonly shown: number; readonly stands?: boolean };

/** The rows the tray may take: from its top down to the composer's row, which it shares. */
const trayHeld = (t: TrayRoom): Rect => ({ x: t.line.x, y: t.top, w: t.line.w, h: Math.max(0, t.line.y + 1 - t.top) });

/** The columns its rows are laid out to: the composer's glass less its two sides (`cockpit-modals.ts`, the dock's field). */
const trayRoom = (t: TrayRoom): number => Math.max(1, t.line.w - SIDES);

/** The tray grown whole, and its rows. One owner, because the pointer reads the very rows drawn (M1). What is asked is
 *  windowed to the rows left over. **Short, its blank rows go first** — the glass sheet's own rule (`fitted`) — so what
 *  is asked keeps a few rows; and a tray taller than its room still loses its top, never its foot: the answers and the
 *  legend stand on the composer whatever the screen (E90's card at 80x24). */
const tray = (m: Modal, t: TrayRoom): { readonly rect: Rect; readonly rows: readonly ModalRow[]; readonly room: number; readonly shown: number; readonly thumbs: readonly boolean[]; readonly head: number } => {
  const room = trayRoom(t);
  const held = trayHeld(t);
  const spare = modalRows(m, room, { m: { ...m, cells: [] }, from: 0 }).filter(blankRow).length;
  const left = roomFor(m, held, room);
  const tight = left < Math.min(m.cells.length, ASKED_LEAST);
  const shown = Math.max(0, tight ? left + spare : left);
  const laid = modalRows(m, room, shown > 0 ? windowed(m, shown) : { m: { ...m, cells: [] }, from: 0 });
  const kept = tight ? laid.filter((row) => !blankRow(row)) : laid;
  const h = Math.min(held.h, kept.length + EDGE_ROWS);
  const rows = kept.slice(kept.length + EDGE_ROWS - h);
  const head = rows.findIndex((row) => row.at.kind === 'content');
  return { rect: { x: t.line.x, y: t.line.y + 1 - h, w: t.line.w, h }, rows, room, shown, thumbs: modalScrolls(m) ? thumbsOf(regionOf(m, shown)) : [], head: head < 0 ? rows.length : head };
};

/** The rows of what is asked a tight tray keeps before it gives up its blank rows. */
const ASKED_LEAST = 3;
/** A blank row of the dialog's own, between its blocks — never one of what is asked. */
const blankRow = (row: ModalRow): boolean => row.at.kind === 'chrome' && row.cells.length === 0;

/** How many rows the tray takes grown whole, its rim and the composer's row included: what it grows to (`cockpit-live.ts`). */
export const trayRows = (m: Modal, t: TrayRoom): number => tray(m, t).rect.h;

/** What it holds and shows: the window the engine clamps a card's scroll to (§8). */
export const trayRegion = (m: Modal, t: TrayRoom): Room => ({ total: m.cells.length, shown: tray(m, t).shown });

/** The rim's light: the card's tint, or the plain glass for one already gone. */
const RIM_INK: Readonly<Record<Tint, Ink>> = { plan: 'planRim', ask: 'askRim' };

/** The part of the tray drawn this frame: as tall as it has grown, its rim on the top row. */
const shownOf = (t: TrayRoom, full: number): Rect => {
  const h = Math.min(t.shown, full);
  return { x: t.line.x, y: t.line.y + 1 - h, w: t.line.w, h };
};

/** The tray, drawn as tall as it has grown: its rim, its body down to the composer's row, the card's rows where the glass
 *  has reached them. `m` null is a tray whose card has gone, shrinking empty. Says where, for the caret. */
export const drawTray = (canvas: Canvas, m: Modal | null, t: TrayRoom): Rect => {
  const laid = m === null ? null : tray(m, t);
  const at = shownOf(t, laid?.rect.h ?? t.shown);
  if (at.h < EDGE_ROWS) return { ...at, h: 0 };
  drawSheet(canvas, at, { rim: m?.tray === undefined ? 'sheen' : RIM_INK[m.tray], foot: t.stands === true });
  if (laid !== null) drawRows(canvas, laid, { from: at.y + 1, to: t.line.y, x: at.x, last: at.x + at.w - 1 });
  return at;
};

/** The tray's glass: its rim lit in its tint, its body and sides down to its last row — which is its foot where it
 *  stands on the bar alone, and the composer's own row where it grows out of the line. Its body keeps the dock's own
 *  ground, the composer's: a body of its own (`raise`, until 2026-12-11) stopped half a cell inside every edge line and
 *  a row above the line you answer on — a seam on all four sides, and a card that was not one shape with its line. */
const drawSheet = (canvas: Canvas, at: Rect, o: { readonly rim: Ink; readonly foot: boolean }): void => {
  const { x, y, w, h } = at;
  const foot = o.foot ? 1 : 0;
  for (let i = 0; i < w; i += 1) canvas.glyph(x + i, y, { ink: o.rim, text: edgeAt(RIM, i, w) });
  wipe(canvas, { x: x + 1, y: y + 1, w: w - SIDES, h: h - 1 - foot });
  for (let row = y + 1; row < y + h - foot; row += 1) {
    canvas.glyph(x, row, { ink: 'track', text: LINE_SIDE });
    canvas.glyph(x + w - 1, row, { ink: 'track', text: LINE_SIDE });
  }
  if (o.foot) for (let i = 0; i < w; i += 1) canvas.glyph(x + i, y + h - 1, { ink: 'track', text: edgeAt(FOOT, i, w) });
};

/** The card's rows at the rows they stand at grown whole, those the glass has reached: the first cell is the row's own
 *  indent, which the glass's side takes, so the options' `❯` stands over the composer's. A thumb on the right side where
 *  what is asked scrolls. */
const drawRows = (canvas: Canvas, laid: ReturnType<typeof tray>, o: { readonly from: number; readonly to: number; readonly x: number; readonly last: number }): void => {
  laid.rows.forEach((row, i) => {
    const y = laid.rect.y + 1 + i;
    if (y < o.from || y >= o.to) return;
    canvas.put(o.x, y, row.cells, laid.room);
    canvas.glyph(o.x, y, { ink: 'track', text: LINE_SIDE });
    if (laid.thumbs[i - laid.head] === true) canvas.glyph(o.last, y, { ink: 'track', text: rightGlyph({ frosted: true, thumb: true }) });
  });
};

/** What the pointer is on: a row of the card — read off the very rows drawn — its rim, or `away` anywhere else, which the
 *  card answers as Esc. The composer's row and the rows under it, in its columns, are the composer's and the bar's own:
 *  null, so a press there places the caret or runs the bar's word as it always did. */
export const trayHit = (m: Modal, t: TrayRoom, at: { readonly x: number; readonly y: number }): ModalHit | null => {
  if (at.y >= t.line.y && at.x >= t.line.x && at.x < t.line.x + t.line.w) return null;
  const laid = tray(m, t);
  const shown = shownOf(t, laid.rect.h);
  if (!within(shown, { col: at.x, row: at.y })) return { kind: 'away' };
  const row = at.y === shown.y ? undefined : laid.rows[at.y - laid.rect.y - 1];
  const column = at.x - t.line.x;
  return row === undefined || column <= 0 || column >= laid.room ? { kind: 'chrome' } : onRow(m, row.at, column, laid.room);
};
