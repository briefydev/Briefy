// The control sequences a worker's terminal uses, each mapped to the state operations in `vt-state.ts` (M17
// 17.2): cursor moves, erases, scrolling, the scroll region, insert and delete, SGR at every colour depth, the
// private modes a full-screen program toggles — the alternate screen, the cursor, bracketed paste, autowrap.
// Sequences a terminal answers rather than draws — a question, the kitty keyboard protocol — go to `vt-talk.ts`.
import { blank, type Cell } from './cell.js';
import { backspace, carriageReturn, deleteChars, deleteLines, erase, eraseChars, index, insertChars, insertLines, moveBy, moveTo, repeatLast, reset, restoreCursor, reverseIndex, saveCursor, screen, scrollDown, scrollUp, setRegion, tab, useAlt, type State } from './vt-state.js';
import { ALT_MODES, answered, AUTOWRAP_MODE, CURSOR_MODE, PASTE_MODE, trackMode } from './vt-talk.js';
import { shift } from './vt-charsets.js';
import { keyboard } from './vt-keys.js';
import { penOf } from './vt-looks.js';

type Params = readonly number[];
/** Each parameter with its colon sub-parameters, itself first: `38:2::1:2:3` is [38, 2, 0, 1, 2, 3]. */
type Groups = readonly Params[];
type Handler = (st: State, p: Params, groups: Groups) => void;

const RESET_ALL = 0;
const UNDERLINE = 4;
const FG_EXTENDED = 38;
const BG_EXTENDED = 48;
const TRUECOLOR = 2;
const INDEXED = 5;
const TRUECOLOR_PARAMS = 5;
const INDEXED_PARAMS = 3;
const HEX = 16;
const TWO = 2;
const BASE_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
const BRIGHT_NAMES = ['gray', 'redBright', 'greenBright', 'yellowBright', 'blueBright', 'magentaBright', 'cyanBright', 'whiteBright'];
/** The sixteen colours a program names (SGR 30–37 and 90–97) as a cell holds them, in the palette's own order. */
export const NAMED_COLOURS: readonly string[] = [...BASE_NAMES, ...BRIGHT_NAMES];
/** Each named-colour range: its first code, the names it indexes, and whether it sets the background. */
const RANGES: readonly { readonly first: number; readonly names: readonly string[]; readonly bg: boolean }[] = [
  { first: 30, names: BASE_NAMES, bg: false },
  { first: 40, names: BASE_NAMES, bg: true },
  { first: 90, names: BRIGHT_NAMES, bg: false },
  { first: 100, names: BRIGHT_NAMES, bg: true },
];
/** The attribute codes, on and off, as what each does to the pen. */
const ATTRS: Readonly<Record<number, (p: Cell) => Cell>> = {
  1: (p) => ({ ...p, bold: true }),
  2: (p) => ({ ...p, dim: true }),
  3: (p) => ({ ...p, italic: true }),
  4: (p) => ({ ...p, underline: true }),
  5: (p) => ({ ...p, blink: true }),
  7: (p) => ({ ...p, inverse: true }),
  22: (p) => ({ ...p, bold: false, dim: false }),
  23: (p) => ({ ...p, italic: false }),
  24: (p) => ({ ...p, underline: false }),
  25: (p) => ({ ...p, blink: false }),
  27: (p) => ({ ...p, inverse: false }),
  39: (p) => ({ ...p, fg: '' }),
  49: (p) => ({ ...p, bg: '' }),
};

const hex = (n: number): string => n.toString(HEX).padStart(TWO, '0');
const rgb = (r = 0, g = 0, b = 0): string => `#${hex(r)}${hex(g)}${hex(b)}`;
const indexed = (n = 0): string => `i${String(n)}`;

const named = (code: number): { readonly colour: string; readonly bg: boolean } | null => {
  const range = RANGES.find((r) => code >= r.first && code < r.first + r.names.length);
  return range === undefined ? null : { colour: range.names[code - range.first] ?? '', bg: range.bg };
};

/** An extended colour (`38;2;r;g;b` or `38;5;n`): the colour and how many parameters it used. */
const extended = (params: Params, at: number): { readonly colour: string; readonly used: number } => {
  const kind = params[at + 1];
  if (kind === TRUECOLOR) return { colour: rgb(params[at + TWO], params[at + TWO + 1], params[at + TWO + TWO]), used: TRUECOLOR_PARAMS };
  if (kind === INDEXED) return { colour: indexed(params[at + TWO]), used: INDEXED_PARAMS };
  return { colour: '', used: 1 };
};

const inked = (st: State, code: number, colour: string): void => {
  st.pen = code === FG_EXTENDED ? { ...st.pen, fg: colour } : { ...st.pen, bg: colour };
};

/** A code with colon sub-parameters, as xterm reads ITU T.416: `38:2:cs:r:g:b` — the colour space may be empty,
 *  and where it is missing the red is read as one — `38:5:n`, their `48` twins, and `4:n`, an underline's style,
 *  where 0 is none. True when the pen took it; any other code's refinement draws nothing, the base code alone. */
const subPainted = (st: State, group: Params): boolean => {
  const [code = 0, kind = 0, third, r, g, b] = group;
  if (code === UNDERLINE) st.pen = { ...st.pen, underline: kind !== 0 };
  else if (code === FG_EXTENDED || code === BG_EXTENDED) inked(st, code, kind === TRUECOLOR ? rgb(r, g, b) : kind === INDEXED ? indexed(third) : '');
  else return false;
  return true;
};

/** One SGR parameter applied to the pen; returns where the next one starts. */
const paintOne = (st: State, params: Params, at: number, group: Params): number => {
  const code = params[at] ?? 0;
  const attr = ATTRS[code];
  const name = named(code);
  if (group.length > 1 && subPainted(st, group)) return at + 1;
  if (code === RESET_ALL) st.pen = blank('');
  else if (attr !== undefined) st.pen = attr(st.pen);
  else if (name !== null) st.pen = name.bg ? { ...st.pen, bg: name.colour } : { ...st.pen, fg: name.colour };
  else if (code === FG_EXTENDED || code === BG_EXTENDED) {
    const { colour, used } = extended(params, at);
    inked(st, code, colour);
    return at + used;
  }
  return at + 1;
};

const sgr: Handler = (st, params, groups) => {
  const codes = params.length === 0 ? [RESET_ALL] : params;
  let at = 0;
  while (at < codes.length) at = paintOne(st, codes, at, groups[at] ?? []);
  // The paint as its one pen: every glyph printed in it is then one shared cell (`vt-looks.ts`).
  st.pen = penOf(st.pen);
};

const ERASE_BELOW = 0;
const ERASE_ABOVE = 1;
const ERASE_ALL = 2;
const ERASE_SCROLLBACK = 3;

/** ED: from the cursor to the end (0), from the start to the cursor (1), everything (2); 3 is scrollback, which a grid has none of. */
const eraseDisplay: Handler = (st, p) => {
  const s = screen(st);
  const at = s.row * st.size.cols + s.col;
  const kind = p[0] ?? ERASE_BELOW;
  if (kind === ERASE_BELOW) erase(st, at, s.cells.length);
  else if (kind === ERASE_ABOVE) erase(st, 0, at + 1);
  else if (kind === ERASE_ALL) erase(st, 0, s.cells.length);
  else if (kind !== ERASE_SCROLLBACK) return;
  s.wrap = false;
};

/** EL: to the end of the row (0), to the cursor (1), the whole row (2). */
const eraseLine: Handler = (st, p) => {
  const s = screen(st);
  const start = s.row * st.size.cols;
  const at = start + s.col;
  const kind = p[0] ?? ERASE_BELOW;
  if (kind === ERASE_BELOW) erase(st, at, start + st.size.cols);
  else if (kind === ERASE_ABOVE) erase(st, start, at + 1);
  else if (kind === ERASE_ALL) erase(st, start, start + st.size.cols);
  s.wrap = false;
};

const one = (p: Params): number => Math.max(1, p[0] ?? 1);

/** Every CSI final byte the interpreter draws, by its final character. */
const HANDLERS: Readonly<Record<string, Handler>> = {
  A: (st, p) => { moveBy(st, -one(p), 0); },
  B: (st, p) => { moveBy(st, one(p), 0); },
  C: (st, p) => { moveBy(st, 0, one(p)); },
  D: (st, p) => { moveBy(st, 0, -one(p)); },
  E: (st, p) => { moveTo(st, screen(st).row + one(p), 0); },
  F: (st, p) => { moveTo(st, screen(st).row - one(p), 0); },
  G: (st, p) => { moveTo(st, screen(st).row, one(p) - 1); },
  H: (st, p) => { moveTo(st, one(p) - 1, Math.max(1, p[1] ?? 1) - 1); },
  f: (st, p) => { moveTo(st, one(p) - 1, Math.max(1, p[1] ?? 1) - 1); },
  d: (st, p) => { moveTo(st, one(p) - 1, screen(st).col); },
  J: eraseDisplay,
  K: eraseLine,
  L: (st, p) => { insertLines(st, one(p)); },
  M: (st, p) => { deleteLines(st, one(p)); },
  P: (st, p) => { deleteChars(st, one(p)); },
  '@': (st, p) => { insertChars(st, one(p)); },
  X: (st, p) => { eraseChars(st, one(p)); },
  S: (st, p) => { scrollUp(st, one(p)); },
  T: (st, p) => { scrollDown(st, one(p)); },
  r: (st, p) => { setRegion(st, p[0] ?? 1, p[1] ?? st.size.rows); },
  m: sgr,
  s: (st) => { saveCursor(st); },
  u: (st) => { restoreCursor(st); },
  // REP: the last printed glyph again, n times (terminfo's `rep` for xterm-256color).
  b: (st, p) => { repeatLast(st, one(p)); },
};

/** DECSET / DECRST: the private modes a full-screen program toggles; the ones a pane reads but never draws — the
 *  mouse, a frame drawn whole — are kept by `vt-talk.ts`, and every other one is a terminal's business. */
const privateMode = (st: State, modes: Params, final: 'h' | 'l'): void => {
  const on = final === 'h';
  for (const mode of modes) {
    if (mode === CURSOR_MODE) st.cursorVisible = on;
    else if (mode === AUTOWRAP_MODE) st.autowrap = on;
    else if (mode === PASTE_MODE) st.paste = on;
    else if (ALT_MODES.includes(mode)) useAlt(st, on ? 'alt' : 'main');
    else trackMode(st, mode, final);
  }
};

const PRIVATE_MARKERS = /^[?<>=!]/u;

/** A CSI sequence: `body` is everything between `ESC [` and the final byte. */
export const csi = (st: State, body: string, final: string): void => {
  // A question the program is waiting on is answered first (`vt-talk.ts`); it draws nothing.
  if (answered(st, body, final)) return;
  const marker = PRIVATE_MARKERS.exec(body)?.[0] ?? '';
  // An empty parameter is the default (xterm reads it as 0), and it keeps its place: `CSI ;5H` is row 1, column 5.
  // A colon's sub-parameters stay with their parameter: SGR reads them (`38:2::r:g:b`, `4:0`); every other
  // sequence reads the base code alone.
  const groups = body.slice(marker.length).split(';').map((group) => group.split(':').map((n) => Number(n) || 0));
  const params = groups.map((group) => group[0] ?? 0);
  if (marker === '') HANDLERS[final]?.(st, params, groups);
  else marked(st, { marker, body, params, final });
};

/** A sequence behind a private marker: DECSET and DECRST under `?`; the kitty keyboard protocol's push, pop and
 *  set under `>`, `<` and `=` before `u`, kept per screen (`vt-keys.ts`). Anything else under a marker —
 *  modifyOtherKeys and the like — is a terminal's business, drawn by nobody; the questions among them were
 *  answered before this. */
const marked = (st: State, s: { readonly marker: string; readonly body: string; readonly params: Params; readonly final: string }): void => {
  if (s.marker === '?' && (s.final === 'h' || s.final === 'l')) privateMode(st, s.params, s.final);
  else if (s.final === 'u') keyboard(st, s.body);
};

/** The two-character escapes: cursor save and restore, index, reverse index, next line, full reset. */
const ESCAPES: Readonly<Record<string, (st: State) => void>> = {
  '7': saveCursor,
  '8': restoreCursor,
  D: index,
  M: reverseIndex,
  E: (st) => {
    carriageReturn(st);
    index(st);
  },
  c: reset,
};

export const esc = (st: State, ch: string): void => {
  ESCAPES[ch]?.(st);
};

const BS = '\b';
const HT = '\t';
const CR = '\r';
const BEL = '\u0007';
const SO = '\u000e';
const SI = '\u000f';
const NEWLINES: readonly string[] = ['\n', '\v', '\f'];

/** A C0 control: backspace, tab, the three line feeds, carriage return, a bell counted, G1 shifted out and in
 *  (`vt-charsets.ts`); the rest draw nothing. */
export const control = (st: State, ch: string): void => {
  if (ch === BS) backspace(st);
  else if (ch === HT) tab(st);
  else if (ch === CR) carriageReturn(st);
  else if (NEWLINES.includes(ch)) index(st);
  else if (ch === BEL) st.bells += 1;
  else if (ch === SO || ch === SI) shift(st, ch === SO ? 1 : 0);
};
