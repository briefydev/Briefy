// The rows of a dialog, assembled and windowed (§0's modal, §1, §6): the title where the box's edge has no room
// for it, the risk row, what it says about itself, the line you type into; the content cut to the room it has
// with the row you are on kept in view; the pinned rows and the legend. The border around them is
// `dialog-box.ts`'s. What one drawn row **is**, so the pointer resolves against the row the frame put there (R7,
// M1). Split from `cockpit-dialog.ts` at the 300-line cap (R6): that file says where a dialog lands, and this one
// what its rows are.
import { clipMiddle } from '../paint/lay.js';
import { wrapPlain } from '../markdown.js';
import { fieldText, type FieldText } from './field-text.js';
import { inkOf } from '../theme.js';
import { BLANK, chipAt, chipsRow, INDENT, legend, legendAt, quiet, riskRow, titleRows } from './dialog.js';
import { cardLegend, GUTTER, inGutter } from './card-gutter.js';
import { boxWidth, EDGE_ROWS, titleInEdge } from './dialog-box.js';
import { topOf, windowOf, type View as Region } from './scroll.js';
import type { Rect } from './layout.js';
import { bold, c, widthOf, type Cell } from '../paint/model.js';
import type { Modal } from './cockpit.js';

const SIDES = 2;

/** The line you type into, and the block that says where the next key goes. A cursor here is a cell rather than
 *  the terminal's own: the terminal's belongs to whatever is under the dialog. A line longer than the dialog goes
 *  on under itself, wrapped the way the composer wraps its draft (`draft.ts wrapDraft`) — never cut at the edge
 *  with the end you are typing out of sight (2026-09-25). */
const inputRows = (m: Modal, room: number): readonly (readonly Cell[])[] => fieldRows({ text: m.input ?? '', mark: m.inputMark, placeholder: m.placeholder, room, cursor: m.inputCursor, rows: m.inputRows, selection: m.inputSelection });

/** **A field inside a dialog** (task row 125): the line you type into with its caret, for any dialog that asks for
 *  words in its own box — a key card's too, so a key is never typed into the composer under it. */
export const fieldRows = (o: Omit<FieldText, 'cols'> & { readonly mark?: string | undefined; readonly room: number }): readonly (readonly Cell[])[] => {
  const mark = o.mark ?? INPUT_MARK;
  const lead = c(inkOf('accent'), `${' '.repeat(INPUT_INDENT)}${mark}`);
  // The indent under the mark and the ink are the same on every row, so they are made once (row 41): a pasted line
  // of short lines measured the mark again for each of thirty thousand rows, five times a frame.
  const under = c('plain', ' '.repeat(INPUT_INDENT + widthOf(mark)));
  return fieldText({ ...o, cols: fieldWidth(o.room) }).map((row, i) => [i === 0 ? lead : under, ...row]);
};
/** The input row at the dialog's indent; `❯ `, the caret cell and a cell of air are what it spends. */
const INPUT_INDENT = INDENT;
const INPUT_MARK = '❯ ';
const INPUT_CHROME = 4;
export const fieldWidth = (room: number): number => Math.max(1, room - INPUT_INDENT - INPUT_CHROME);

/** What one drawn row of a dialog **is** — so the pointer resolves against the row the frame put there rather
 *  than against a second count of the chrome (R7, M1). `content` carries the index into the dialog's own rows
 *  *before* windowing, which is what a press has to act on after the dialog has been scrolled; `keys` carries
 *  which line of the legend it is, since the legend wraps. */
export type RowKind = { readonly kind: 'chrome' | 'sections' | 'input' } | { readonly kind: 'keys'; readonly line: number } | { readonly kind: 'content'; readonly index: number };
export type ModalRow = { readonly cells: readonly Cell[]; readonly at: RowKind };
const plain = (kind: 'chrome' | 'sections' | 'input', cells: readonly Cell[]): ModalRow => ({ cells, at: { kind } });
const chrome = (rows: readonly (readonly Cell[])[]): readonly ModalRow[] => rows.map((cells) => plain('chrome', cells));

/** The rows above the content: the title where the box's top edge has no room for it (`dialog-box.ts`) — and always
 *  in the card tray, whose glass edge holds no words (`glass-box.ts`) — the risk
 *  row, what the dialog says about itself, its chips, the blank, the line you type into. Counted once here and
 *  once for the window, off the same rows (R7). */
export const headRowsOf = (m: Modal, room: number): readonly ModalRow[] => [
  ...chrome(m.tray !== undefined ? trayTitle(m, room) : titleInEdge(m.title, boxWidth(room)) ? [] : titleRows(m.title, { kind: m.kind, room })),
  ...chrome(m.risk === undefined || m.tray !== undefined ? [] : riskRow(m.risk, room)),
  ...chrome(m.description === undefined ? [] : quiet(m.description, { room, kind: m.kind })),
  ...(m.sections === undefined ? [] : [plain('sections', chipsRow(m.sections, m.section ?? 0))]),
  plain('chrome', BLANK),
  ...(m.input === undefined ? [] : inputRows(m, room).map((cells) => plain('input', cells))),
];

/** **The tray's title** (`glass-box.ts drawTray`): its mark in the gutter, its name in the main ink, and at the right what
 *  it can reach, in the warn ink only where that cannot be undone — or the plan's file, cut in the middle first so a path
 *  keeps its name. What it can reach is never cut: it goes under the title where it does not fit beside it. */
const trayTitle = (m: Modal, room: number): readonly (readonly Cell[])[] => {
  const cols = Math.max(1, room - TITLE_AT);
  const lines = wrapPlain(m.title, cols);
  const rows = lines.map((line, i): readonly Cell[] => [i === 0 ? bold(c(m.mark ?? 'warn', `${' '.repeat(INDENT)}${TITLE_MARK} `)) : c('plain', ' '.repeat(TITLE_AT)), bold(c(inkOf('text'), line))]);
  const spare = cols - widthOf(m.title) - NOTE_GAP - 1;
  const ink = m.risky === true ? 'warn' : inkOf('overlay1');
  const beside = (text: string): readonly (readonly Cell[])[] => [[...(rows[0] ?? []), c('plain', ' '.repeat(spare + NOTE_GAP - widthOf(text))), c(ink, text)]];
  if (m.risk !== undefined) return lines.length === 1 && widthOf(m.risk) <= spare ? beside(m.risk) : [...rows, ...wrapPlain(m.risk, cols).map((line): readonly Cell[] => [c('plain', ' '.repeat(TITLE_AT)), c(ink, line)])];
  return m.note === undefined || m.note === '' || lines.length > 1 || spare < NOTE_LEAST ? rows : beside(clipMiddle(m.note, spare));
};
const TITLE_MARK = '◆';
/** The column a card's words start at. */
const TITLE_AT = INDENT + GUTTER;
/** The air between the title and its note, and the fewest cells a note is worth drawing in. */
const NOTE_GAP = 2;
const NOTE_LEAST = 10;

/** The rows below it: the pinned rows, then the blank and the legend. A pinned row is numbered on from the
 *  content's **whole** length (`total`), never from the window's: cut to six rows of a nine-row plan, the
 *  answers were numbered from six, and a press on `2.` read another row's pick — or none (found under load, with
 *  the dock the shared test home had been left at, 2026-09-16). */
export const footRowsOf = (m: Modal, room: number, total: number): readonly ModalRow[] => [
  ...(m.pinned ?? []).map((cells, i): ModalRow => ({ cells, at: { kind: 'content', index: total + i } })),
  ...(m.keys === undefined ? [] : [plain('chrome', BLANK), ...(m.tray === undefined ? legend(m.keys, room) : inGutter(legend(m.keys, cardLegend(room)))).map((cells, line): ModalRow => ({ cells, at: { kind: 'keys', line } }))]),
];

/** The rows of a dialog as windowed to `fit.m`, the content numbered from `fit.from` and the pinned rows from
 *  the whole content's length. */
export const modalRows = (m: Modal, room: number, fit: { readonly m: Modal; readonly from: number }): readonly ModalRow[] => [
  ...headRowsOf(fit.m, room),
  ...fit.m.cells.map((cells, i): ModalRow => ({ cells, at: { kind: 'content', index: fit.from + i } })),
  ...footRowsOf(fit.m, room, m.cells.length),
];

/** What a dialog spends on itself before and after its content, at this width — its border's two rows too. */
const modalChrome = (m: Modal, room: number): number => EDGE_ROWS + headRowsOf(m, room).length + footRowsOf(m, room, m.cells.length).length;

/** On short screens, Settings' full explanation remains under `?`; keep its choices and keys visible. */
export const fitDialog = (modal: Modal, held: Rect, room: number): Modal => {
  const m = modal.id === 'settings' && roomFor(modal, held, room) < SETTINGS_LIST_ROWS ? { ...modal, pinned: [] } : modal;
  if (m.input === undefined) return m;
  // Counting an empty input reserves one row for the body below the actual input window.
  const rows = Math.max(1, Math.min(Math.floor(held.h / SIDES), held.h - modalChrome({ ...m, input: '' }, room)));
  return { ...m, inputRows: rows };
};
const SETTINGS_LIST_ROWS = 3;

/** The columns a row's words take, trailing air left out: what a box sized to its content is measured by. */
const usedBy = (cells: readonly Cell[]): number => widthOf(cells.map((cell) => cell.text).join('').trimEnd());

/** The columns a dialog's rows actually need, at most `room`: its widest row, and the title with the edge's own
 *  chrome where the title stands in the edge. A picker of short names was a hundred columns of air. An input that
 *  wrapped was cut at the whole room, so it takes the room unmeasured: a long draft is a thousand rows, and each key
 *  measured every one of them (row 41). */
export const usedRoom = (rows: readonly ModalRow[], m: Pick<Modal, 'title' | 'note'>, room: number): number => {
  if (rows.filter((row) => row.at.kind === 'input').length > 1) return room;
  const title = titleInEdge(m.title, boxWidth(room)) ? widthOf(m.title) + TITLE_AIR : 0;
  return Math.min(room, rows.reduce((most, row) => Math.max(most, usedBy(row.cells)), title));
};
/** The title's own chrome in the edge, less the border's two columns and the air inside them (`dialog-box.ts`). */
const TITLE_AIR = 2;

/** Where a scrolling dialog's window is, as the one view `scroll.ts` answers every region with (R7). */
export const regionOf = (m: Modal, room: number): Region => ({ total: m.cells.length, shown: room, back: m.scroll ?? Math.max(0, (m.at ?? 0) - Math.floor(room / SIDES)), anchor: 'top' });

/** The window, **and the row it starts at**. A dialog never grows past the room it opens in: a list of forty
 *  commands on a forty-row terminal drew its legend off the bottom, so the one row saying how to leave was the
 *  row nobody could see (§4.10). The window keeps the row it is on in the middle, the way every list here does —
 *  unless the dialog scrolls, and then it keeps where you scrolled to. The row number is what a press needs: a
 *  dialog scrolled four rows down draws its fifth row at the top, and a click there means the fifth (M1). */
export const windowed = (m: Modal, room: number): { readonly m: Modal; readonly from: number } => {
  if (room <= 0) return { m: { ...m, cells: [] }, from: 0 };
  if (m.cells.length <= room) return { m, from: 0 };
  return m.scroll === undefined && m.at === undefined ? { m, from: 0 } : cut(m, regionOf(m, room));
};

/** The dialog with its rows cut to one window, and the bar moved with them. */
const cut = (m: Modal, at: Region): { readonly m: Modal; readonly from: number } => {
  const from = topOf(at);
  return { m: { ...m, cells: windowOf(m.cells, at), ...(m.at === undefined ? {} : { at: m.at - from }) }, from };
};

/** How many content rows a dialog can show where it opens: what is held, less its border and its chrome. */
export const roomFor = (m: Modal, held: Rect, wide: number): number => held.h - modalChrome(m, wide);

export type ModalHit =
  | { readonly kind: 'row'; readonly index: number; readonly column: number }
  | { readonly kind: 'section'; readonly index: number }
  | { readonly kind: 'key'; readonly key: string }
  | { readonly kind: 'input'; readonly column: number }
  | { readonly kind: 'chrome' }
  | { readonly kind: 'away' };

const keyAt = (m: Modal, line: number, column: number, room: number): string | undefined =>
  (m.tray === undefined ? legendAt(m.keys ?? [], room, { line, column }) : legendAt(m.keys ?? [], cardLegend(room), { line, column: column - GUTTER }))?.key;

export const onRow = (m: Modal, at: RowKind, column: number, room: number): ModalHit => {
  if (at.kind === 'content') return { kind: 'row', index: at.index, column };
  if (at.kind === 'sections') {
    const i = chipAt(m.sections ?? [], column);
    return i === null ? { kind: 'chrome' } : { kind: 'section', index: i };
  }
  if (at.kind === 'keys') {
    const key = keyAt(m, at.line, column, room);
    return key === undefined ? { kind: 'chrome' } : { kind: 'key', key };
  }
  return at.kind === 'input' ? { kind: 'input', column } : { kind: 'chrome' };
};
