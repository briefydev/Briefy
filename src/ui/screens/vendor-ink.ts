// A worker's own screen, as its own screen (M17 17.9). The CLI paints its terminal in its own colours and the
// work pane draws **those colours**, every attribute of them — foreground, background, bold, dim, italic,
// underline, inverse — so what you look at is the program's picture and not our impression of it. The pane is
// the worker's; re-saying its palette in ours was a paraphrase, and a paraphrase of a screen is a wrong screen.
//
// The ink each run also carries is not decoration: below 256 colours `paint.ts` drops a cell's own colours and
// the ink is all that is left, so the mapping from the vendor's hue to one of ours survives there — the tier
// rule, "going down the tiers loses density, never information". Nothing is scraped: this reads paint, not words.
// One display-only exception: an isolated, coloured narrow block at the start of a callout uses a box-drawing
// line. Some terminal fonts leave gaps above and below block glyphs, breaking the callout into separate rows.
import type { ScreenRun } from '../../core/rpc.js';
import { c, type Cell, type Ink, type Pen } from '../../ui/paint/model.js';

type Rgb = readonly [number, number, number];

/** The sixteen names the interpreter gives a basic colour, at xterm's values. */
const NAMED: Readonly<Record<string, string>> = {
  black: '#000000', red: '#cd0000', green: '#00cd00', yellow: '#cdcd00', blue: '#0000ee', magenta: '#cd00cd', cyan: '#00cdcd', white: '#e5e5e5',
  gray: '#7f7f7f', redBright: '#ff0000', greenBright: '#00ff00', yellowBright: '#ffff00', blueBright: '#5c5cff', magentaBright: '#ff00ff', cyanBright: '#00ffff', whiteBright: '#ffffff',
};
const BASIC: readonly string[] = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'gray', 'redBright', 'greenBright', 'yellowBright', 'blueBright', 'magentaBright', 'cyanBright', 'whiteBright'];
const HEX = 16;
const HEX_DIGITS = 2;
/** xterm's 6×6×6 cube levels, and where the cube and the grey ramp start. */
const CUBE: readonly number[] = '00 5f 87 af d7 ff'.split(' ').map((level) => parseInt(level, HEX));
const CUBE_FROM = 16;
const CUBE_SIDE = 6;
const GREY_FROM = 232;
const GREY_STEP = 10;
const GREY_BASE = 8;
/** The sextant a hue starts in when green or blue is the largest channel. */
const GREEN_SEXTANT = 2;
const BLUE_SEXTANT = 4;
const HALF = 2;
const BYTE = 255;
const HEX_RGB = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu;
const INDEXED = /^i(\d+)$/u;
const FULL_TURN = 360;
const SIXTH = 60;
/** Below this saturation a colour is a grey; below this lightness a grey is the dim ink. */
const GREY_SATURATION = 0.25;
const DIM_LIGHTNESS = 0.55;
/** Hue bands, in degrees: red · orange · yellow · green · blue-cyan · purple-magenta, then red again. */
const RED_TO = 15;
const ORANGE_TO = 45;
const YELLOW_TO = 70;
const GREEN_TO = 170;
const BLUE_TO = 260;
const MAGENTA_TO = 345;

const cube = (n: number): Rgb => {
  const at = n - CUBE_FROM;
  return [CUBE[Math.floor(at / (CUBE_SIDE * CUBE_SIDE)) % CUBE_SIDE] ?? 0, CUBE[Math.floor(at / CUBE_SIDE) % CUBE_SIDE] ?? 0, CUBE[at % CUBE_SIDE] ?? 0];
};
const grey = (n: number): Rgb => {
  const v = GREY_BASE + (n - GREY_FROM) * GREY_STEP;
  return [v, v, v];
};

const hexRgb = (colour: string): Rgb | null => {
  const hex = HEX_RGB.exec(colour);
  return hex === null ? null : [parseInt(hex[1] ?? '0', HEX), parseInt(hex[2] ?? '0', HEX), parseInt(hex[3] ?? '0', HEX)];
};

/** rgb as the one word every colour downstream is written in. */
const hexOf = ([r, g, b]: Rgb): string => `#${[r, g, b].map((n) => n.toString(HEX).padStart(HEX_DIGITS, '0')).join('')}`;

/** `iN`: one of the sixteen, the cube, or the grey ramp. */
const indexedRgb = (n: number): Rgb | null => (n < CUBE_FROM ? hexRgb(NAMED[BASIC[n] ?? ''] ?? '') : n < GREY_FROM ? cube(n) : grey(n));

/** A colour as the interpreter names it — `#rrggbb`, `iN`, or one of sixteen names — as rgb; null for none. */
const rgbOf = (colour: string): Rgb | null => {
  const indexed = INDEXED.exec(colour);
  if (indexed !== null) return indexedRgb(Number(indexed[1]));
  return hexRgb(colour) ?? hexRgb(NAMED[colour] ?? '');
};

/** Hue in degrees, saturation and lightness in 0..1. */
const hsl = ([r, g, b]: Rgb): { readonly h: number; readonly s: number; readonly l: number } => {
  const [rr, gg, bb] = [r / BYTE, g / BYTE, b / BYTE];
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const l = (max + min) / HALF;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(HALF * l - 1));
  const h = max === rr ? ((gg - bb) / d) % CUBE_SIDE : max === gg ? (bb - rr) / d + GREEN_SEXTANT : (rr - gg) / d + BLUE_SEXTANT;
  return { h: (h * SIXTH + FULL_TURN) % FULL_TURN, s, l };
};

const hueInk = (h: number): Ink => {
  if (h < RED_TO || h >= MAGENTA_TO) return 'fail';
  if (h < ORANGE_TO) return 'vaccent';
  if (h < YELLOW_TO) return 'warn';
  if (h < GREEN_TO) return 'ok';
  return h < BLUE_TO ? 'meter' : 'plan';
};

/** The ink one run of the vendor's screen wears here. */
const vendorInk = (run: ScreenRun): Ink => {
  const rgb = rgbOf(run.fg);
  // A run in the terminal's own foreground is the pane's text and nothing else: dimness is an attribute and
  // travels as one at every depth, so reading it as a second, darker ink dimmed the same run twice.
  if (rgb === null) return 'vtext';
  const { h, s, l } = hsl(rgb);
  if (s < GREY_SATURATION) return l < DIM_LIGHTNESS ? 'vdim' : 'vtext';
  return hueInk(h);
};

/** A colour in the vocabulary the emitter can actually write: `#rrggbb`, or one of the sixteen names.
 *
 *  The interpreter has a third word — `iN`, a 256-indexed colour (`core/vt-looks.ts`) — and nothing downstream
 *  knows it: the emitter's colour parser reads hexes and names, so `ESC[38;5;208m` went out with **no
 *  foreground at all** and an indexed *background* left a hole in the pane through to the terminal's own ground.
 *  It is resolved here because the cube and the grey ramp already live in this file, and because a second place
 *  that knew what `i208` meant would be the duplication R7 forbids. */
export const emittable = (colour: string): string => {
  const indexed = INDEXED.exec(colour);
  if (indexed === null) return colour;
  // **The sixteen are the host's own palette** (rooms task row 2): written as their names, which the emitter sends
  // as SGR 30–37 and 90–97, so a theme's red is the theme's red. xterm's fixed values for them lost it.
  const n = Number(indexed[1]);
  if (n < CUBE_FROM) return BASIC[n] ?? '';
  const rgb = rgbOf(colour);
  return rgb === null ? '' : hexOf(rgb);
};

/** What a run wears where the terminal names colours: the worker's own paint, unchanged. `inverse` is passed on
 *  rather than resolved here — the emitter has the SGR for it and swapping the two colours ourselves would lose
 *  whichever of them the program left at its terminal's default. */
const penOf = (r: ScreenRun): Pen => ({
  ...(emittable(r.fg) === '' ? {} : { fg: emittable(r.fg) }),
  ...(emittable(r.bg) === '' ? {} : { bg: emittable(r.bg) }),
  bold: r.bold,
  dim: r.dim,
  italic: r.italic,
  underline: r.underline,
  inverse: r.inverse,
  blink: r.blink,
});

/** A decorative leading rail is a coloured run of its own, separated from the words by a space. Match that
 *  shape only: blocks in text, meters and logo artwork keep their glyphs. Leading indentation stays intact. */
const railAt = (row: readonly ScreenRun[]): number => {
  const at = row.findIndex((r) => r.t.trim() !== '');
  const rail = row[at];
  return rail !== undefined && rail.fg !== '' && !rail.inverse && /^ *[▏▎▍▌] *$/u.test(rail.t) && (rail.t.endsWith(' ') || row[at + 1]?.t.startsWith(' ') === true) ? at : -1;
};

/** One row of the vendor's screen: its own paint, with one of our inks under it for the depths that have no
 *  colours to give it. Only decorative leading block rails use continuous line drawing; the source stays intact. */
export const vendorCells = (row: readonly ScreenRun[]): readonly Cell[] => {
  const rail = railAt(row);
  return row.map((r, i) => ({ ...c(vendorInk(r), i === rail ? r.t.replace(/[▏▎▍▌]/u, '│') : r.t), paint: penOf(r) }));
};

/** The whole screen as cells, painted **once per screen** (§8). A pane holds up to `WORKER.scrollbackRows` plus
 *  its grid, and every wheel report rebuilt the frame — so a notch that moves three rows repainted four hundred,
 *  four times in a flick. The screen object is the key for the whole: the same screen gives the same cells, and a
 *  scroll re-plans the window rather than the paint.
 *
 *  **And once per row** (rooms P1a): a frame replaces only the rows that changed and the rest keep their identity
 *  (`engine/screen-fetch.ts`), so a keystroke re-inks the one row it changed, not the four hundred around it.
 *
 *  Memos, not state: keyed on identity, they answer exactly what the map above would. Weak, so a pane that
 *  closes takes its screen's cells with it. */
const painted = new WeakMap<object, readonly (readonly Cell[])[]>();
const inked = new WeakMap<readonly ScreenRun[], readonly Cell[]>();

const rowCells = (row: readonly ScreenRun[]): readonly Cell[] => {
  const had = inked.get(row);
  if (had !== undefined) return had;
  const cells = vendorCells(row);
  inked.set(row, cells);
  return cells;
};

export const vendorRows = (screen: { readonly rows: readonly (readonly ScreenRun[])[] }, keep: number): readonly (readonly Cell[])[] => {
  const had = painted.get(screen);
  if (had !== undefined) return had;
  const cells = screen.rows.slice(-keep).map(rowCells);
  painted.set(screen, cells);
  return cells;
};
