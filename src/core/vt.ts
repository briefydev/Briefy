// A worker's terminal (M17 17.2, plan.md 7.8 D3): the bytes a vendor CLI writes to its pseudo-terminal, read by
// xterm's own terminal (`@xterm/headless`, with Briefy's own widths, `vt-widths.ts`) into the grid the engine draws. Bytes arrive in
// chunks that split sequences anywhere; xterm holds the tail of an unfinished one for the next write. What xterm does
// not keep is kept beside it: the answers and the told state a pane reads (`vt-talk.ts`, `vt-keys.ts`), the cells in
// Briefy's own shape (`vt-looks.ts`), and the scrollback — Briefy's own, because it keeps what scrolls off the
// alternate screen too, where a coding CLI prints. Tested on recorded transcripts of the vendor CLI
// (`workers/pty.test.ts`).
import xterm from '@xterm/headless';
import type { IBufferCell, Terminal as XTerm } from '@xterm/headless';
import { WORKER } from './budgets.js';
import { CONTINUATION, rowsOf, sameCell, type Cell, type Grid, type Size } from './cell.js';
import { NAMED_COLOURS, rowOf } from './vt-looks.js';
import { BRIEFY_WIDTHS, briefyWidths } from './vt-widths.js';
import { paneImages, type PanePicture } from './vt-pictures.js';
import { listen, type Ground, type Said, type Talk } from './vt-talk.js';

const ESC = '\u001b';
/** ED 2 erases the screen, ED 3 the scrollback too. */
const ERASE_SCREEN = 2;
const ERASE_SAVED = 3;
/** A frame the program was drawing whole (2026), ended. */
const SYNC_END = `${ESC}[?2026l`;

type Cursor = { readonly row: number; readonly col: number; readonly visible: boolean };

export type Terminal = {
  readonly size: Size;
  write(bytes: string): void;
  /** The screen as it stands: the alternate one while a program holds it. */
  grid(): Grid;
  /** The rows that have scrolled off the top of a screen, oldest first — the pane's scrollback (31.5). */
  scrollback(): readonly (readonly Cell[])[];
  /** How many rows have ever left the top, cap or no cap: what a scrolled-back pane is anchored against (§8). */
  retired(): number;
  cursor(): Cursor;
  modes(): { readonly alt: boolean; readonly paste: boolean };
  /** What the program told its terminal that a pane needs: its title, its mouse, a frame drawn whole, a copy. */
  said(): Said;
  /** The pictures it drew that are still shown (`vt-pictures.ts`). */
  pictures(): readonly PanePicture[];
  /** The rectangle changes under the program (17.3): the grid follows, the program repaints on its signal. */
  readonly resize: (size: Size) => void;
  /** The pane's colours change under the program (`/theme`): answered from now on, pushed where it asked (2031). */
  readonly ground: (ground: Ground) => void;
};

/** A row inside xterm's buffer; a copy of it is what the scrollback keeps. */
type Row = { readonly length: number; readonly clone: () => Row; readonly loadCell: (x: number, into: IBufferCell) => IBufferCell };
/** What of xterm's core this file reaches past the public API for, at the version package.json pins: a write read
 *  before it returns — the rest of Briefy asks a terminal what it shows straight after writing to it, where the public
 *  write is read on a later tick — and the one place a row scrolls off the top of a screen, which the public API tells
 *  of only once the row is gone. */
type Core = {
  readonly writeSync: (data: string) => void;
  readonly _bufferService: { scroll: (...args: unknown[]) => void; readonly buffer: Screen; readonly buffers: { readonly normal: Screen } };
};

type Screen = { readonly ybase: number; readonly y: number; readonly scrollTop: number; readonly lines: { readonly get: (at: number) => Row | undefined } };

const field = (x: unknown, key: string): unknown => (typeof x === 'object' && x !== null ? Reflect.get(x, key) : undefined);
const isCore = (x: unknown): x is Core => typeof field(x, 'writeSync') === 'function' && typeof field(field(x, '_bufferService'), 'scroll') === 'function' && typeof field(field(field(x, '_bufferService'), 'buffers'), 'normal') === 'object';
const coreOf = (term: XTerm): Core => {
  const core = field(term, '_core');
  if (!isCore(core)) throw new Error('@xterm/headless no longer has the core core/vt.ts reads (writeSync, the buffer service): keep it at the version package.json pins');
  return core;
};

/** The rows that left the top of either screen, oldest first and capped at `WORKER.scrollbackRows`, and how many ever
 *  did. A row leaves when the screen scrolls with its region at the top; a program scrolling a region of its own is
 *  drawing, not producing history, and xterm keeps nothing for it either.
 *
 *  **The alternate screen too** (§2, found by driving it on a real worker). A terminal emulator keeps no scrollback for
 *  the alt screen, and xterm does the same: there the alt screen belongs to vim, and the history worth keeping is the
 *  shell's underneath it. Here it is where a coding CLI may print its whole transcript, and refusing those rows meant
 *  `total === shown` on every real worker: no bar, and a wheel with nowhere to go. The pane is Briefy's window onto a
 *  worker, not a terminal's viewport, so each row is copied as it leaves, read into cells once when first asked. */
const scrolledOff = (term: XTerm, core: Core, into: IBufferCell, left: (index: number) => void): Pick<Terminal, 'scrollback' | 'retired'> & { readonly resized: (next: Size) => void } => {
  let kept: (() => readonly Cell[])[] = [];
  let head = 0;
  let retired = 0;
  const service = core._bufferService;
  const scroll = service.scroll.bind(service);
  const keep = (row: Row): void => {
    let cells: readonly Cell[] | null = null;
    const read = (): readonly Cell[] => (cells ??= rowOf(row.length, (x, c) => row.loadCell(x, c), into));
    if (kept.length < WORKER.scrollbackRows) kept.push(read);
    else {
      kept[head] = read;
      head = (head + 1) % WORKER.scrollbackRows;
    }
    left(retired);
    retired += 1;
  };
  service.scroll = (...args) => {
    const { buffer } = service;
    const top = buffer.scrollTop === 0 ? buffer.lines.get(buffer.ybase) : undefined;
    if (top !== undefined) keep(top.clone());
    scroll(...args);
  };
  // A full reset clears the screen and its history, as xterm's own does; the count goes on for what is anchored to it.
  term.parser.registerEscHandler({ final: 'c' }, () => {
    kept = [];
    head = 0;
    return false;
  });
  /** The rows of `buffer` from `from` up to `to`, copied as they stand. */
  const rowsIn = (buffer: Screen, from: number, to: number): readonly Row[] => Array.from({ length: Math.max(0, to - from) }, (_, at) => buffer.lines.get(from + at)?.clone()).filter((row) => row !== undefined);
  /** **A resize of either dimension keeps the rows it pushes off the top**, by one path. The normal screen is given
   *  room above itself for the length of the resize, so xterm resizes it as a terminal with history does: a shorter
   *  screen gives up the rows below the cursor first, then scrolls its top rows up; a narrower one rewraps each wrapped
   *  line to the new width, the cursor's too, and scrolls up what no longer fits.
   *  What stands above the screen afterwards is what left it, read here before the room is taken back. The alternate
   *  screen has no room above it and is never rewrapped, as in any terminal: the top rows a shorter one loses are
   *  read before, and the normal one's go first, being older. */
  const resized = (next: Size): void => {
    const { normal } = service.buffers, alternate = service.buffer === normal ? null : service.buffer;
    const off = alternate === null ? [] : rowsIn(alternate, alternate.ybase, alternate.ybase + alternate.y + 1 - next.rows);
    term.options.scrollback = term.rows * term.cols;
    term.resize(next.cols, next.rows);
    for (const row of [...rowsIn(normal, 0, normal.ybase), ...off]) keep(row);
    term.options.scrollback = 0;
  };
  return { scrollback: () => [...kept.slice(head), ...kept.slice(0, head)].map((read) => read()), retired: () => retired, resized };
};

/** SGR's ink and ground ranges, the bright ones past them, and the extended form's place after each. */
const INK = 30;
const GROUND = 40;
const BRIGHT = 60;
const EXTENDED = 8;
const NAMED_BASE = 8;
const HEX = 16;
const HEX_RGB = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu;
const INDEXED = /^i(\d+)$/u;
const LOOKS = ['bold', 'dim', 'italic', 'underline', 'blink', 'inverse'] as const;
const LOOK_CODES: Readonly<Record<(typeof LOOKS)[number], number>> = { bold: 1, dim: 2, italic: 3, underline: 4, blink: 5, inverse: 7 };

/** A colour in a cell's words as the SGR parameters that paint it, from `base`; '' for the terminal's own. */
const inkOf = (colour: string, base: number): string => {
  const named = NAMED_COLOURS.indexOf(colour);
  if (named >= 0) return String(named < NAMED_BASE ? base + named : base + BRIGHT + named - NAMED_BASE);
  const indexed = INDEXED.exec(colour)?.[1];
  if (indexed !== undefined) return `${String(base + EXTENDED)};5;${indexed}`;
  const rgb = HEX_RGB.exec(colour)?.slice(1);
  return rgb === undefined ? '' : `${String(base + EXTENDED)};2;${rgb.map((pair) => String(parseInt(pair, HEX))).join(';')}`;
};

const penOf = (c: Cell): string => `${ESC}[${['0', ...LOOKS.filter((look) => c[look]).map((look) => String(LOOK_CODES[look])), inkOf(c.fg, INK), inkOf(c.bg, GROUND)].filter((p) => p !== '').join(';')}m`;

/** A glyph after a wide one is placed again, so a width xterm reads otherwise moves nothing after it. */
const placed = (row: readonly Cell[], x: number): string => (row[x - 1]?.ch === CONTINUATION ? `${ESC}[${String(x + 1)}G` : '');

/** One row's cells as the bytes that draw them, from its first column. */
const rowBytes = (row: readonly Cell[], r: number): string =>
  `${ESC}[${String(r + 1)};1H${row.map((c, x) => (c.ch === CONTINUATION ? '' : `${placed(row, x)}${penOf(c)}${c.ch}`)).join('')}`;

/** A grid as the bytes that draw it, then the cursor home in the plain pen. */
const drawing = (grid: Grid): string => `${rowsOf(grid).map(rowBytes).join('')}${ESC}[0m${ESC}[H`;

/** `talk` is where a program's questions are answered — its own input — and the colours it is told; a terminal made
 *  only to read bytes back (a replay, a test) has none and answers nothing. `start` is a screen it shows before any
 *  byte: a cell no byte has changed since is that screen's own cell, link and motion and all. */
export const createTerminal = (size: Size, start: Grid | null = null, talk: Talk | null = null): Terminal => {
  // The cursor's own line is rewrapped on a narrower screen like any other: left as it was, its end past the new width is cut.
  const term = new xterm.Terminal({ cols: size.cols, rows: size.rows, allowProposedApi: true, logLevel: 'off', scrollback: 0, reflowCursorLine: true, windowOptions: { getWinSizeChars: true } });
  term.unicode.register(briefyWidths());
  term.unicode.activeVersion = BRIEFY_WIDTHS;
  const core = coreOf(term);
  const told = listen(term, talk);
  const into = term.buffer.active.getNullCell();
  const screen = (): 'normal' | 'alternate' => term.buffer.active.type;
  const images = paneImages({ cursor: () => ({ row: term.buffer.active.cursorY, col: Math.min(term.buffer.active.cursorX, term.cols - 1) }), size: () => ({ cols: term.cols, rows: term.rows }), screen, move: (bytes) => { core.writeSync(bytes); }, reply: (bytes) => { talk?.reply(bytes); } });
  const { resized, ...past } = scrolledOff(term, core, into, (index) => { images.left(screen(), index); });
  term.parser.registerEscHandler({ final: 'c' }, () => { images.cleared('all'); return false; });
  term.parser.registerCsiHandler({ final: 'J' }, (params) => {
    if (params[0] === ERASE_SCREEN || params[0] === ERASE_SAVED) images.cleared(params[0] === ERASE_SAVED ? 'all' : 'screen');
    return false;
  });
  term.buffer.onBufferChange(() => { images.cleared('alternate'); });
  const shown = (): Cell[] => {
    const b = term.buffer.active;
    return Array.from({ length: term.rows }, (_, r) => b.getLine(b.baseY + r)).flatMap((line) => rowOf(term.cols, (x, c) => line?.getCell(x, c), into));
  };
  let seed: { readonly cells: readonly Cell[]; readonly drawn: readonly Cell[] } | null = null;
  if (start !== null) {
    core.writeSync(drawing(start));
    if (start.cols === size.cols && start.rows === size.rows) seed = { cells: start.cells, drawn: shown() };
  }
  return {
    get size() {
      return { cols: term.cols, rows: term.rows };
    },
    write: (bytes) => {
      told.heard(bytes);
      images.write(bytes, (text) => { core.writeSync(text); });
    },
    pictures: () => images.shown(past.retired(), past.scrollback().length),
    grid: () => {
      const cells = shown();
      const s = seed;
      return { cols: term.cols, rows: term.rows, cells: s === null ? cells : cells.map((c, i) => (sameCell(c, s.drawn[i] ?? c) ? (s.cells[i] ?? c) : c)) };
    },
    ...past,
    resize: (next) => {
      // A frame the program was drawing whole (2026) ends here: it was drawn for the old size, and holding the pane for
      // its end would hold the new size back (libghostty does the same; task row 15).
      if (term.modes.synchronizedOutputMode) core.writeSync(SYNC_END);
      resized(next);
      seed = null;
    },
    // xterm's cursor sits one past the last column while a wrap is deferred; the cell it is on is the last.
    cursor: () => ({ row: term.buffer.active.cursorY, col: Math.min(term.buffer.active.cursorX, term.cols - 1), visible: told.visible() }),
    modes: () => ({ alt: term.buffer.active.type === 'alternate', paste: term.modes.bracketedPasteMode }),
    said: told.said,
    ground: told.ground,
  };
};

/** A terminal for a program not started yet: its answers held until `answerInto` names the program's input — the
 *  terminal must exist to read the program's first bytes, and those can already ask something. */
export const talkingTerminal = (size: Size, ground: Ground): { readonly term: Terminal; readonly answerInto: (write: (bytes: string) => void) => void } => {
  let into: (bytes: string) => void = () => undefined;
  const term = createTerminal(size, null, { reply: (bytes) => { into(bytes); }, ground });
  return { term, answerInto: (write) => { into = write; } };
};

/** `bytes` applied to a screen that showed `start` (or nothing): what the terminal shows after. */
export const interpret = (bytes: string, size: Size, start: Grid | null = null): Grid => {
  const t = createTerminal(size, start);
  t.write(bytes);
  return t.grid();
};
