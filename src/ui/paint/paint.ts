// Inks and surfaces resolved to what this terminal can actually show (§4a "the same row, four ways"), in the theme
// the developer chose (M17 17.0). The screens name a role; only `palettes.ts` names a colour, and this module
// looks one up through a `Look` — the depth the terminal admits to, and the theme.
//
// Going down the tiers loses density, never information: truecolor paints surfaces, 256 keeps the hues, 16 drops
// backgrounds entirely (the glyph and the word already carry the state), monochrome names nothing at all.
import type { Line, Span } from '../markdown.js';
import type { Look } from '../caps.js';
import type { Cell, CellMoving, Ink, Row, Surface } from './model.js';
import { PALETTES, type Inks, type Paint } from './palettes.js';
import type { Pen } from './model.js';
import { asciiTwin } from './twins.js';
import type { Theme } from '../../core/theme.js';
import { DARK_GROUND, type Ground } from '../../core/vt-talk.js';
import { graphemes } from '../../engine/grid.js';
import { widthOf } from './model.js';
import type { Moving } from '../../core/cell.js';

/** `NO_COLOR` means no colour: weight and dimness are attributes and stay, nothing names a hue. */
const MONO: Inks = {
  plain: { color: '' },
  t1: { color: '', bold: true },
  t2: { color: '' },
  prose: { color: '' },
  t3: { color: '' },
  t4: { color: '', dim: true },
  accent: { color: '' },
  bar: { color: '', bold: true },
  ok: { color: '' },
  fail: { color: '' },
  warn: { color: '' },
  busy: { color: '' },
  teal: { color: '' },
  stop: { color: '' },
  plan: { color: '' },
  meter: { color: '' },
  you: { color: '' },
  kw: { color: '' },
  str: { color: '' },
  num: { color: '' },
  cmt: { color: '', italic: true },
  fn: { color: '' },
  typ: { color: '' },
  edge: { color: '', dim: true },
  ground: { color: '', dim: true },
  lift: { color: '', dim: true },
  raised: { color: '', dim: true },
  sheen: { color: '', dim: true },
  track: { color: '', dim: true },
  blushed: { color: '', dim: true },
  glint: { color: '', dim: true },
  planRim: { color: '', dim: true },
  askRim: { color: '', dim: true },
  onaccent: { color: '', bold: true },
  vaccent: { color: '' },
  vdim: { color: '', dim: true },
  vtext: { color: '' },
  // Monochrome names no hue: which worker a title is, the number after `#` still says.
  hue0: { color: '' },
  hue1: { color: '' },
  hue2: { color: '' },
  hue3: { color: '' },
  hue4: { color: '' },
  hue5: { color: '' },
  // Monochrome names no hue: the `!` and the bar's own words say shell mode.
  shell: { color: '' },
};

const inksOf = (look: Look): Inks => (look.depth === 'mono' ? MONO : PALETTES[look.theme].inks[look.depth]);

/** What an ink resolves to on this look: the one lookup `theme.ts` and the meters share. */
export const paintOf = (look: Look, ink: Ink): Paint => inksOf(look)[ink];

/** Backgrounds are a truecolor and 256 affordance. At sixteen colours a surface would be a block of one of eight
 *  hues over the terminal's own theme, which reads as damage; the glyph and the word carry the state instead. */
const paintsSurfaces = (look: Look): boolean => look.depth === 'truecolor' || look.depth === '256';

/** `base` is painted, so the room has a ground of its own (the surface list, 2.1b iii). It is the default on
 *  most rows, and leaving it unpainted meant Briefy's text sat on whatever colour the developer's terminal
 *  happened to be while `raise` and `sink` — the surfaces that *were* painted — had nothing to be raised above
 *  or sunk below. The spec's premise is surfaces instead of borders, and a surface nobody draws is a border
 *  removed with nothing in its place.
 *
 *  The first attempt at this was reverted because it left a hard seam: the pad that fills a row to the terminal's
 *  width took its colour from the row's first span, and the blank rows that fill the bottom of a screen have no
 *  spans — so painted rows went dark and the filler below them stayed the terminal's colour. That was a bug in
 *  the *pad*, not in the premise. A row carries its own background now (`surfaceBackground`), so a row with no
 *  spans still has a ground.
 *
 *  Two surfaces are excluded, each for its own reason. `dim` is the room *behind* an overlay, drawn by collapsing
 *  every ink to one value rather than by changing the ground. `none` is the cockpit's own answer to §0: the
 *  sidebar and the pane interiors have **no ground** — they are the terminal's background, and nothing is written
 *  for them at any depth, so the app blends into the terminal it was opened in instead of painting a rectangle of
 *  one colour over it. */
const backgroundOf = (surface: Surface, look: Look): string | null => {
  if ((look.depth !== 'truecolor' && look.depth !== '256') || surface === 'dim' || surface === 'none') return null;
  const ground = PALETTES[look.theme].surfaces[surface];
  return typeof ground === 'string' ? ground : ground[look.depth];
};

/** A row's own ground, for whoever has to fill the width the spans do not reach. The pad used to read this off
 *  the first span, which a row with no spans has none of — so a blank filler row kept the terminal's colour
 *  while the rows above it were painted, and the screen wore a seam (R20 review). A background is a property of
 *  the row; this is how a caller asks for it. */
export const surfaceBackground = (surface: Surface, look: Look): string | null => backgroundOf(surface, look);

/** What a program on a worker's terminal is told its ground is when it asks (`vt-talk.ts`): the theme's base and the
 *  ink a vendor's plain text is drawn in, at truecolor. A pane's interior is the developer's own terminal background
 *  (`none`, above), which the daemon cannot see; the theme is the choice that says whether that is a dark room or a
 *  light page, so a CLI that picks its palette off the answer picks the one the developer is looking at. */
export const groundOf = (theme: Theme): Ground => {
  const look = { depth: 'truecolor', theme } as const;
  return { bg: backgroundOf('base', look) ?? DARK_GROUND.bg, fg: paintOf(look, 'vtext').color };
};

/** Under a dim surface every ink collapses to one value: an overlay is open and this is the room behind it. */
const colourOf = (ink: Ink, surface: Surface, look: Look): string => {
  if (surface === 'dim') return look.depth === 'mono' ? '' : PALETTES[look.theme].dimmed;
  return inksOf(look)[ink].color;
};

/** What one cell resolves to before it is written out: its ink's paint, then its own pen over the top
 *  (`model.ts` `Pen`). Weight, slant, underline and inverse are attributes and hold at every depth; the two
 *  colours are honoured only where the terminal names colours, because a truecolor value written to a
 *  sixteen-colour terminal is not a colour, it is damage — there the ink underneath is what is left. */
type Resolved = Omit<Pen, 'fg' | 'bg'> & { readonly color: string; readonly bg: string | null };

/** Weight, slant, underline and inverse: the cell's own where it says, its ink's otherwise. */
const attributes = (ink: Paint, pen: Pen): Omit<Resolved, 'color' | 'bg'> => {
  const bold = pen.bold ?? ink.bold;
  const dim = pen.dim ?? ink.dim;
  const italic = pen.italic ?? ink.italic;
  return {
    ...(bold === undefined ? {} : { bold }),
    ...(dim === undefined ? {} : { dim }),
    ...(italic === undefined ? {} : { italic }),
    ...(pen.underline === undefined ? {} : { underline: pen.underline }),
    ...(pen.inverse === undefined ? {} : { inverse: pen.inverse }),
    ...(pen.blink === undefined ? {} : { blink: pen.blink }),
  };
};

const resolve = (cell: Cell, surface: Surface, look: Look): Resolved => {
  const pen = cell.paint ?? {};
  const colours = paintsSurfaces(look);
  // A cell's own surface is its ground (17.5, the floor's regions); the row's surface decides the dim.
  const ground = backgroundOf(surface === 'dim' ? surface : (cell.surface ?? surface), look);
  return {
    color: colours && pen.fg !== undefined ? pen.fg : colourOf(cell.ink, surface, look),
    bg: colours && pen.bg !== undefined ? pen.bg : ground,
    ...attributes(inksOf(look)[cell.ink], pen),
  };
};

/** The span itself, its keys always in one order: what a golden compares is a string, and the order a key
 *  happened to be written in is not a visible fact. */
const spanOf = (cell: Cell, surface: Surface, look: Look): Span => {
  const r = resolve(cell, surface, look);
  return {
    text: cell.text,
    ...(r.color === '' ? {} : { color: r.color }),
    ...(r.bold === undefined ? {} : { bold: r.bold }),
    ...(r.dim === undefined ? {} : { dim: r.dim }),
    ...(r.italic === undefined ? {} : { italic: r.italic }),
    ...(r.underline === undefined ? {} : { underline: r.underline }),
    ...(r.inverse === undefined ? {} : { inverse: r.inverse }),
    ...(r.blink === undefined ? {} : { blink: r.blink }),
    ...(r.bg === null ? {} : { bg: r.bg }),
    ...carried(cell, surface, look),
  };
};

/** What a span carries beyond its look: the link it opens, and what on it moves by the clock alone. */
const carried = (cell: Cell, surface: Surface, look: Look): Pick<Span, 'link' | 'live' | 'icon'> => ({
  ...(cell.icon === undefined || surface === 'dim' || cell.surface === 'dim' ? {} : { icon: cell.icon }),
  ...(cell.link === undefined ? {} : { link: cell.link }),
  ...(cell.live === undefined ? {} : { live: paintedLive(cell.live, surface, look) }),
});

/** A moving part as the painter draws it again (`moving.ts`): a swept letter's inks as the colours this cell's surface
 *  paints them, every other part as it is. */
const paintedLive = (m: CellMoving, surface: Surface, look: Look): Moving =>
  m.kind === 'sweep' ? { ...m, inks: { base: colourOf(m.inks.base, surface, look), half: colourOf(m.inks.half, surface, look), lit: colourOf(m.inks.lit, surface, look) } } : m;

/** Which glyphs to draw: the spec's, or their ASCII twins where the locale cannot show them (§4a D1). */
export type Glyphs = { readonly ascii?: boolean };

const SHEEN = 0.03;
const HEX = 16;
const WHITE = 255;
const BYTE = 2;
const RGB = [1, 1 + BYTE, 1 + BYTE + BYTE];
const sheenCache = new Map<string, readonly string[]>();

/** Cache the band's ramp, rather than recomputing its colours for every line or frame. */
export const surfaceSheen = (surface: Surface, width: number, look: Look): readonly string[] => {
  if (look.depth !== 'truecolor') return [];
  const key = `${look.theme}:${surface}:${String(width)}`;
  const held = sheenCache.get(key);
  if (held !== undefined) return held;
  const base = backgroundOf(surface, look) ?? '';
  const rgb = RGB.map((at) => Number.parseInt(base.slice(at, at + BYTE), HEX));
  const shades = Array.from({ length: width }, (_, x) => {
    const alpha = SHEEN * (1 - x / Math.max(1, width - 1));
    return `#${rgb.map((channel) => Math.round(channel + (WHITE - channel) * alpha).toString(HEX).padStart(BYTE, '0')).join('')}`;
  });
  sheenCache.set(key, shades);
  return shades;
};

/** Keep semantic text runs intact until paint; the canvas carries their pen through by reference. */
const paintCell = (cell: Cell, surface: Surface, look: Look): Span | Line => {
  const sheen = cell.paint?.sheen;
  if (sheen === undefined || look.depth !== 'truecolor' || surface === 'dim') return spanOf(cell, surface, look);
  const shades = surfaceSheen(cell.surface ?? surface, sheen.width, look);
  let at = sheen.at;
  return graphemes(cell.text).map((text) => {
    const bg = shades[at];
    at += widthOf(text);
    return spanOf({ ...cell, text, paint: { ...cell.paint, ...(bg === undefined ? {} : { bg }) } }, surface, look);
  });
};

/** **A lip is the focused row's ground or it is air** (`screens/cockpit-sidebar.ts LIP`, the `lift` ink): half a cell
 *  of that ground on the blank row beside the entry. Where no ground is painted (below 256 colours) there is no
 *  ground to draw half of, and with ASCII glyphs no half cell to draw it with: a rule of `-` above a row that wears
 *  nothing is not padding. So there the cell is the blank it stands on. */
const lipOrAir = (cell: Cell, look: Look, glyphs: Glyphs): Cell =>
  cell.ink !== 'lift' || (glyphs.ascii !== true && backgroundOf('focus', look) !== null) ? cell : { ...cell, ink: 'plain', text: ' '.repeat(widthOf(cell.text)) };

export const paintRow = (r: Row, look: Look, glyphs: Glyphs = {}): Line =>
  r.cells.flatMap((cell) => {
    const drawn = lipOrAir(cell, look, glyphs);
    return paintCell(glyphs.ascii === true ? { ...drawn, text: asciiTwin(drawn.text) } : drawn, r.surface, look);
  });
