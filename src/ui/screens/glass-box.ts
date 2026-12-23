// Floating panels use the shared thin rounded border. Their dimensions,
// content padding, scrolling and pointer bounds stay the same.
// It stands flush with the right end of the bar it opened from, its foot on the row above the dock — over the word you
// pressed, never over the line you type on. Below 256 colours no ground is painted and the edges degrade to the
// hairline, as the board's lips do.
//
// **The card tray** is the composer's own box, grown: every card (a plan, a permission, a question, the git card, a
// key) stands here, one home always. While it is up the composer is not drawn, so there is one box and never two:
//
//     ╭───────────────────────────────╮   its top line, the same thin rim as its sides and foot
//     │#58 is asking                  │   the dialog's own rows, unchanged: the title, what is asked (it scrolls), the
//     │ Do you want to proceed?       │   sentence, the numbered options under `❯`, the legend
//     │ ❯ 1. start                    │
//     ╰───────────────── draft kept ──╯   on the row the composer's foot was on, then the bar
//
// Its edges are the frosted glass's thin rounded line (`glass.ts RIM`), as the composer's are (the owner,
// 2026-10-14: the half-cell edges read as two thick bands).
//
// As wide as the composer, from its foot up as far as the card needs and the screen has: what is asked scrolls
// and the answers stay pinned at its foot. In the chat the conversation gives up the rows it stands over; over a
// terminal it stands over the program's last rows, which are never resized (`cockpit-dock.ts`). It grows and shrinks on
// the motion clock (`engine/motion.ts`), and a frame draws it as tall as it has grown.
import { legend, legendAt, type Key } from './dialog.js';
import { wipe, type Canvas } from './canvas.js';
import { modalScrolls, within } from './cockpit-dialog.js';
import { edgeAt, FOOT, GLASS_SIDE, LEFT, LINE_SIDE, RIGHT, RIM } from './glass.js';
import { c, widthOf, type Caret, type Cell, type Ink } from '../paint/model.js';
import { inkOf } from '../theme.js';
import { cellsWide } from '../paint/lay.js';
import type { Modal } from './cockpit.js';
import { EDGE_ROWS } from './dialog-box.js';
import { cardFit, type CardFit } from './card-fit.js';
import { onRow, type ModalHit } from './dialog-rows.js';
import type { Rect } from './layout.js';
import { thumbsOf, windowOf, type Room } from './scroll.js';

/** Where a sheet may stand: the room above the dock's foot, and the column the bar it belongs to ends at. */
export type GlassRoom = { readonly held: Rect; readonly right: number; readonly cols: number };

/** The legend sits one column in from the words, as a dialog's does: its own indent takes the other. */
const LEGEND_X = GLASS_SIDE - 1;
/** The shadow's one column. */
const SHADOW = 1;
/** Both sides of the words, and the rim and the foot. */
const SIDES = 2;
const EDGES = 2;

/** The rows the sheet holds, with what each stands for — the words, a blank, the legend — cut to the room: blank rows
 *  go first, then rows from the end of the words, so the title and the context are the last thing a short screen loses. */
const fitted = (m: Modal, width: number, room: number): { readonly rows: readonly (readonly Cell[])[]; readonly picks: readonly (number | null)[]; readonly legendAt: number; readonly region: Room; readonly keys: readonly Key[] } => {
  const words = [...(m.id === 'usage' && m.tight !== true ? [{ cells: [], pick: null }] : []), ...m.cells.map((cells, i) => ({ cells, pick: m.picks?.[i] ?? null }))];
  const gap = m.tight === true ? [] : [[]];
  const chrome = EDGES + gap.length;
  const compactKeys = (m.keys ?? []).filter((key) => key.key !== '↑↓');
  const fits = words.filter((word) => word.cells.length > 0 || word.pick !== null).length <= room - chrome - legend(compactKeys, width).length;
  const shownKeys = m.id === 'usage' && fits ? compactKeys : m.keys ?? [];
  const keys = legend(shownKeys, width);
  const space = Math.max(0, room - chrome - keys.length);
  const content = words.length <= space ? words : words.filter((w) => w.cells.length > 0 || w.pick !== null);
  const kept = windowOf(content, { shown: space, back: m.scroll ?? 0, anchor: 'top' });
  return { rows: [...kept.map((w) => w.cells), ...gap, ...keys], picks: kept.map((w) => w.pick), legendAt: kept.length + gap.length, region: { total: content.length, shown: space }, keys: shownKeys };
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

/** **Where the tray stands** (`cockpit-dialog.ts`): `line` is the row the composer's foot was on, which the tray's
 *  foot is drawn on, and its columns are the composer's; `top` the highest row it may rise to; `shown` how many rows of it this frame
 *  draws. */
export type TrayRoom = { readonly line: Rect; readonly top: number; /** The row of its pane's top border. */ readonly pane: number; readonly shown: number; /** A line you had begun waits for it to go. */ readonly kept: boolean; /** Its card is answered or put away, and it goes with its words. */ readonly leaving?: Modal };

/** The rows the tray may take: from its top down to its foot. */
const trayHeld = (t: TrayRoom): Rect => ({ x: t.line.x, y: t.top, w: t.line.w, h: Math.max(0, t.line.y + 1 - t.top) });

/** The columns its rows are laid out to: the composer's glass less its two sides (`cockpit-modals.ts`, the dock's field). */
const trayRoom = (t: TrayRoom): number => Math.max(1, t.line.w - SIDES);

/** The tray grown whole, and its rows (`card-fit.ts`). One owner, because the pointer reads the very rows drawn (M1). It
 *  stops under the top border of the pane it stands over where the card has the row to spare. */
const tray = (m: Modal, t: TrayRoom): CardFit & { readonly rect: Rect; readonly room: number; readonly thumbs: readonly boolean[] } => {
  const room = trayRoom(t);
  const height = Math.max(1, trayHeld(t).h - EDGE_ROWS);
  const under = cardFit(m, { room, height: Math.max(1, height - (t.pane + 1 - t.top)) });
  const fit = under.whole ? under : cardFit(m, { room, height });
  const h = Math.min(trayHeld(t).h, fit.rows.length + EDGE_ROWS);
  return { ...fit, rect: { x: t.line.x, y: t.line.y + 1 - h, w: t.line.w, h }, room, thumbs: modalScrolls(m) ? thumbsOf(fit.region) : [] };
};

/** How many rows the tray takes grown whole, its rim and the composer's row included: what it grows to (`cockpit-live.ts`). */
export const trayRows = (m: Modal, t: TrayRoom): number => tray(m, t).rect.h;

/** What it holds and shows: the window the engine clamps a card's scroll to (§8). */
export const trayRegion = (m: Modal, t: TrayRoom): Room => tray(m, t).region;

/** The caret of the row being typed in, on the row it is drawn on. */
export const trayCaret = (m: Modal, t: TrayRoom): Caret | null => {
  const laid = tray(m, t);
  const at = laid.rows.findIndex((row) => row.at.kind === 'content' && row.at.index === m.field?.caret.row);
  const y = shownOf(t, laid.rect.h).y + 1 + at;
  return at < 0 || y >= t.line.y ? null : { row: y, col: t.line.x + (m.field?.caret.column ?? 0) };
};

/** The part of the tray drawn this frame: as tall as it has grown, its rim on the top row. */
const shownOf = (t: TrayRoom, full: number): Rect => {
  const h = Math.min(t.shown, full);
  return { x: t.line.x, y: t.line.y + 1 - h, w: t.line.w, h };
};

/** The tray, drawn as tall as it has grown: its rim, its body down to the composer's row, the card's rows where the glass
 *  has reached them. `m` null is a tray whose card has gone, sinking
 *  with the words it had. Says where, for the caret. */
export const drawTray = (canvas: Canvas, m: Modal | null, t: TrayRoom): Rect => {
  const card = m ?? t.leaving;
  const laid = card === undefined ? null : tray(card, t);
  const at = shownOf(t, laid?.rect.h ?? t.shown);
  if (at.h < EDGE_ROWS) return { ...at, h: 0 };
  drawSheet(canvas, at, t.kept);
  if (laid !== null) drawRows(canvas, laid, { from: at.y + 1, to: t.line.y, x: at.x, last: at.x + at.w - 1, ink: m === null ? sinking(at.h / laid.rect.h) : rising(t.line.y, laid.rect.h - at.h) });
  return at;
};

/** Said on the card's foot, where it takes no row of its own: the line you had begun is back with the composer. */
const KEPT = ' draft kept ';
const KEPT_END = 1;

/** The ink of a row on its way, by where it is on the screen; null, its own. */
type RowInk = (y: number) => Ink | null;
/** From quiet to nearly full. */
const STEPS = ['overlay0', 'overlay1', 'subtext0'] as const;
const step = (i: number): Ink | null => { const ink = STEPS[i]; return ink === undefined ? null : inkOf(ink); };
/** What rests quieter than the step keeps its own ink: nothing flares on its way. */
const quieter = (own: Ink, ink: Ink): Ink => (STEPS.some((s) => inkOf(s) === own) && STEPS.findIndex((s) => inkOf(s) === own) < STEPS.findIndex((s) => inkOf(s) === ink) ? own : ink);
/** A row comes up quiet and brightens a step for each row that comes up under it; the last ones settle as it lands. */
const rising = (foot: number, left: number): RowInk => (y) => (left <= 0 ? null : step(foot - 1 - y + Math.max(0, STEPS.length - left)));
/** The words go quiet together as the card sinks. */
const sinking = (share: number): RowInk => () => step(Math.min(STEPS.length - 1, Math.floor(share * STEPS.length)));

/** The tray's glass: one thin rim on all four sides, on the dock's own ground. */
const drawSheet = (canvas: Canvas, at: Rect, kept = false): void => {
  const { x, y, w, h } = at;
  for (let i = 0; i < w; i += 1) {
    canvas.glyph(x + i, y, { ink: 'track', text: edgeAt(RIM, i, w) });
    canvas.glyph(x + i, y + h - 1, { ink: 'track', text: edgeAt(FOOT, i, w) });
  }
  if (kept) canvas.put(x + w - 1 - KEPT_END - widthOf(KEPT), y + h - 1, [c(inkOf('overlay1'), KEPT)], widthOf(KEPT));
  wipe(canvas, { x: x + 1, y: y + 1, w: w - SIDES, h: h - EDGES });
  for (let row = y + 1; row < y + h - 1; row += 1) {
    canvas.glyph(x, row, { ink: 'track', text: LINE_SIDE });
    canvas.glyph(x + w - 1, row, { ink: 'track', text: LINE_SIDE });
  }
};

/** The card's rows from its title down, as many as the glass is tall: it slides up out of the composer whole, never
 *  uncovered from its foot, which read as a card with its top cut off. The first cell is the row's own
 *  indent, which the glass's side takes, so the options' `❯` stands in the composer's column. A thumb on the right side where
 *  what is asked scrolls. */
const drawRows = (canvas: Canvas, laid: ReturnType<typeof tray>, o: { readonly from: number; readonly to: number; readonly x: number; readonly last: number; readonly ink: RowInk }): void => {
  laid.rows.forEach((row, i) => {
    const y = o.from + i;
    if (y >= o.to) return;
    const ink = o.ink(y);
    canvas.put(o.x, y, ink === null ? row.cells : row.cells.map((cell) => c(quieter(cell.ink, ink), cell.text)), laid.room);
    canvas.glyph(o.x, y, { ink: 'track', text: LINE_SIDE });
    if (laid.thumbs[i - laid.head] === true) canvas.glyph(o.last, y, { ink: inkOf('overlay1'), text: rightGlyph({ frosted: true, thumb: true }) });
  });
};

/** What the pointer is on: a row of the card — read off the very rows drawn — its rim, or `away` anywhere else, which the
 *  card answers as Esc. The composer's row and the rows under it, in its columns, are the composer's and the bar's own:
 *  null, so a press there places the caret or runs the bar's word as it always did. */
export const trayHit = (m: Modal, t: TrayRoom, at: { readonly x: number; readonly y: number }): ModalHit | null => {
  if (at.y > t.line.y && at.x >= t.line.x && at.x < t.line.x + t.line.w) return null;
  const laid = tray(m, t);
  const shown = shownOf(t, laid.rect.h);
  if (!within(shown, { col: at.x, row: at.y })) return { kind: 'away' };
  const row = at.y === shown.y ? undefined : laid.rows[at.y - shown.y - 1];
  const column = at.x - t.line.x;
  return row === undefined || column <= 0 || column >= laid.room ? { kind: 'chrome' } : onRow(m, row.at, column, laid.room);
};
