// The capture oracle (rooms P2, task row 6; the rooms reference's "Capture oracle"): a vendor CLI's recorded output
// replayed a step at a time into Briefy's terminal and into a reference one — xterm.js's, headless, read here on its
// own — and compared at every step: each cell's glyph, its colours at every depth and its looks; the cursor; and what a
// room reads off its terminal — the screen it is on, the title, the mouse, a paste bracketed, its focus reported, a
// frame drawn whole. Briefy's terminal is xterm's too now (`core/vt.ts`), so what this holds to the reference is
// Briefy's reading of it: the cells in Briefy's shape, the cursor, and the told state kept beside it. The CLIs
// change weekly: a version Briefy reads differently from the reference is a list of differences here before it is a
// pane someone sees.
import { Unicode11Addon } from '@xterm/addon-unicode11';
import xterm from '@xterm/headless';
import { blank, cellAt, CONTINUATION, renderGrid, type Cell } from '../../core/cell.js';
import { NAMED_COLOURS } from '../../core/vt-looks.js';
import type { Tracking } from '../../core/vt-talk.js';
import { createTerminal, type Terminal } from '../../core/vt.js';
import type { Capture } from '../../workers/captures.js';

type Reference = InstanceType<typeof xterm.Terminal>;
type ReferenceCell = NonNullable<ReturnType<NonNullable<ReturnType<Reference['buffer']['active']['getLine']>>['getCell']>>;

/** xterm's colour modes (`IBufferCell.getFgColorMode`): the palette's sixteen, its 256, and a 24-bit colour. */
const PALETTE_16 = 0x1000000;
const PALETTE_256 = 0x2000000;
const HEX = 16;
const RGB_DIGITS = 6;
const UNICODE = '11';
/** The mouse a program asked for, as each terminal names it. */
const MOUSE: Readonly<Record<Tracking, string>> = { 0: 'none', 1000: 'vt200', 1002: 'drag', 1003: 'any' };

/** A colour as a cell of Briefy's holds it: '' is the terminal's own, a name, `i<n>` of the 256, `#rrggbb`. */
const colourOf = (mode: number, value: number): string => {
  if (mode === 0) return '';
  if (mode === PALETTE_16) return NAMED_COLOURS[value] ?? `i${String(value)}`;
  if (mode === PALETTE_256) return `i${String(value)}`;
  return `#${value.toString(HEX).padStart(RGB_DIGITS, '0')}`;
};

/** The reference's cell in the shape of Briefy's: a wide glyph's second cell is a continuation, an empty one a space. */
const cellOf = (c: ReferenceCell | undefined): Cell =>
  c === undefined
    ? blank('')
    : {
        ch: c.getWidth() === 0 ? CONTINUATION : c.getChars() === '' ? ' ' : c.getChars(),
        fg: colourOf(c.getFgColorMode(), c.getFgColor()),
        bg: colourOf(c.getBgColorMode(), c.getBgColor()),
        bold: c.isBold() !== 0,
        italic: c.isItalic() !== 0,
        dim: c.isDim() !== 0,
        underline: c.isUnderline() !== 0,
        inverse: c.isInverse() !== 0,
        blink: c.isBlink() !== 0,
      };

const looks = (c: Cell): string =>
  [JSON.stringify(c.ch), c.fg === '' ? 'fg default' : `fg ${c.fg}`, c.bg === '' ? 'bg default' : `bg ${c.bg}`, ...(['bold', 'italic', 'dim', 'underline', 'inverse', 'blink'] as const).filter((k) => c[k])].join(' ');

/** Where each terminal differs in its cells: the first differing cell of each row, with both rows as text. */
const cellsApart = (ours: Terminal, theirs: Reference): readonly string[] => {
  const grid = ours.grid();
  const buffer = theirs.buffer.active;
  const rows = renderGrid(grid);
  const out: string[] = [];
  for (let row = 0; row < grid.rows; row += 1) {
    const line = buffer.getLine(buffer.viewportY + row);
    for (let col = 0; col < grid.cols; col += 1) {
      const [mine, reference] = [cellAt(grid, row, col), cellOf(line?.getCell(col))];
      if (looks(mine) === looks(reference)) continue;
      out.push(`row ${String(row)} col ${String(col)}: ours ${looks(mine)} · reference ${looks(reference)} — ours "${(rows[row] ?? '').trimEnd()}" · reference "${line?.translateToString(true).trimEnd() ?? ''}"`);
      break;
    }
  }
  return out;
};

/** What a room reads off its terminal, as each says it. */
const readOff = (ours: Terminal, theirs: Reference, title: string): readonly (readonly [string, string, string])[] => {
  const said = ours.said();
  const cursor = ours.cursor();
  const buffer = theirs.buffer.active;
  const modes = theirs.modes;
  return [
    ['cursor', `${String(cursor.row)},${String(cursor.col)}`, `${String(buffer.cursorY)},${String(buffer.cursorX)}`],
    ['screen', ours.modes().alt ? 'alternate' : 'normal', buffer.type],
    ['title', said.title, title],
    ['mouse', MOUSE[said.mouse], modes.mouseTrackingMode],
    ['bracketed paste', String(said.paste), String(modes.bracketedPasteMode)],
    ['focus reports', String(said.focus), String(modes.sendFocusMode)],
    ['frame drawn whole', String(said.sync), String(modes.synchronizedOutputMode)],
  ];
};

/** Every difference between Briefy's terminal and the reference over one capture, each said as a line. */
export const differences = async (c: Capture): Promise<readonly string[]> => {
  const ours = createTerminal(c.size);
  const theirs = new xterm.Terminal({ cols: c.size.cols, rows: c.size.rows, allowProposedApi: true });
  // Widths as today's terminals give them: the reference's own table is Unicode 6's, where an emoji is one cell.
  theirs.loadAddon(new Unicode11Addon());
  theirs.unicode.activeVersion = UNICODE;
  let title = '';
  theirs.onTitleChange((next) => {
    title = next;
  });
  const out: string[] = [];
  for (const step of c.steps) {
    ours.write(step.bytes);
    await new Promise<void>((resolve) => {
      theirs.write(step.bytes, resolve);
    });
    const where = `${c.cli} ${c.version} after ${step.after}`;
    for (const line of cellsApart(ours, theirs)) out.push(`${where}: ${line}`);
    for (const [what, mine, reference] of readOff(ours, theirs, title)) if (mine !== reference) out.push(`${where}: ${what} is ${JSON.stringify(mine)} here, ${JSON.stringify(reference)} in the reference`);
  }
  theirs.dispose();
  return out;
};
