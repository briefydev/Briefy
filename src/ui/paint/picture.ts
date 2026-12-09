// A picture in text cells (§0e 13.8, "pictures, in the terminal"): where the terminal admits to no image
// protocol, a bitmap becomes braille — eight dots per cell, so a 60-column preview is a 120×N bitmap — and
// where the font has no braille, half-blocks. The same degradation ladder the meters use.
import type { Pixels } from './png.js';

const DOT_COLS = 2;
const DOT_ROWS = 4;
const BRAILLE_BASE = 0x2800;
/** The Unicode braille layout: rows 0–2 of column c are bits c·3+row, the fourth row is bits 6 and 7. */
const TOP_ROWS = 3;
const FOURTH_ROW_BIT = 6;
const dotBit = (col: number, row: number): number => (row < TOP_ROWS ? 1 << (col * TOP_ROWS + row) : 1 << (FOURTH_ROW_BIT + col));
const LUMA_R = 0.299;
const LUMA_G = 0.587;
const LUMA_B = 0.114;
const CHANNELS = 4;
const MID = 128;
const HALF = 2;

/** Perceived brightness of a pixel, 0–255; transparent counts as dark. */
const lumaAt = (p: Pixels, x: number, y: number): number => {
  if (x < 0 || y < 0 || x >= p.width || y >= p.height) return 0;
  const at = (y * p.width + x) * CHANNELS;
  const alpha = (p.rgba[at + CHANNELS - 1] ?? 0) / MID / HALF;
  return ((p.rgba[at] ?? 0) * LUMA_R + (p.rgba[at + 1] ?? 0) * LUMA_G + (p.rgba[at + HALF] ?? 0) * LUMA_B) * alpha;
};

/** The source pixel a cell dot samples, when the picture is scaled to `cols` cells wide. */
const sampler = (p: Pixels, cols: number, dotsWide: number, dotsHigh: number): { readonly rows: number; readonly at: (dx: number, dy: number) => number } => {
  const scale = p.width / Math.max(1, cols * dotsWide);
  const rows = Math.max(1, Math.ceil(p.height / scale / dotsHigh));
  return { rows, at: (dx, dy) => lumaAt(p, Math.floor(dx * scale), Math.floor(dy * scale)) };
};

type Sampler = ReturnType<typeof sampler>;

/** The eight dots of one cell, lit where the sampled pixel is bright. */
const cellBits = (s: Sampler, col: number, row: number): number => {
  let bits = 0;
  for (let dy = 0; dy < DOT_ROWS; dy += 1) {
    for (let dx = 0; dx < DOT_COLS; dx += 1) bits |= s.at(col * DOT_COLS + dx, row * DOT_ROWS + dy) >= MID ? dotBit(dx, dy) : 0;
  }
  return bits;
};

/** Bright pixels light dots: a screenshot on a dark theme reads as its text; a diagram as its lines. */
export const braillePicture = (p: Pixels, cols: number): readonly string[] => {
  const s = sampler(p, cols, DOT_COLS, DOT_ROWS);
  return Array.from({ length: s.rows }, (_, row) => Array.from({ length: cols }, (__, col) => String.fromCodePoint(BRAILLE_BASE + cellBits(s, col, row))).join(''));
};

