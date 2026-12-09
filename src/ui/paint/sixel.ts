// Sixel (T18 row 9): the third way a terminal draws a picture, older than the other two and spoken by xterm,
// foot, mlterm, WezTerm and Windows Terminal. Six rows of pixels per band, one colour at a time, a run-length
// per column — encoded here from decoded pixels, at a fixed 6×7×6 palette (252 colours, none dithered), which
// is what a screenshot in a pane needs and no more. The terminal draws it at pixel size, so the caller scales
// the picture to the box first (`scaled`).
import type { Pixels } from './png.js';

const ESC = '\u001b';
export const ROWS_PER_BAND = 6;
const CHAR_BASE = 63;
const CHANNELS = 4;
const BLUE = 2;
const LEVELS = { r: 6, g: 7, b: 6 } as const;
const TOP = 255;
const PERCENT = 100;
const OPAQUE = 128;
/** A run this long or longer is said as `!n` rather than repeated. */
const RUN = 4;

/** The palette index of a pixel: red, green and blue each to their few levels. */
const indexOf = (r: number, g: number, b: number): number => {
  const q = (v: number, levels: number): number => Math.round((v / TOP) * (levels - 1));
  return (q(r, LEVELS.r) * LEVELS.g + q(g, LEVELS.g)) * LEVELS.b + q(b, LEVELS.b);
};

/** The palette entry's colour, on sixel's 0–100 scale. */
const colourOf = (index: number): string => {
  const b = index % LEVELS.b;
  const g = Math.floor(index / LEVELS.b) % LEVELS.g;
  const r = Math.floor(index / (LEVELS.b * LEVELS.g));
  const pct = (v: number, levels: number): number => Math.round((v / (levels - 1)) * PERCENT);
  return `#${String(index)};2;${String(pct(r, LEVELS.r))};${String(pct(g, LEVELS.g))};${String(pct(b, LEVELS.b))}`;
};

/** Each pixel's palette index, or -1 where it is transparent. */
const indexed = (p: Pixels): Int16Array => {
  const out = new Int16Array(p.width * p.height);
  for (let i = 0; i < out.length; i += 1) {
    const at = i * CHANNELS;
    out[i] = (p.rgba[at + CHANNELS - 1] ?? 0) < OPAQUE ? -1 : indexOf(p.rgba[at] ?? 0, p.rgba[at + 1] ?? 0, p.rgba[at + BLUE] ?? 0);
  }
  return out;
};

/** The six bits of one column of a band, for one colour. */
const bitsAt = (px: Int16Array, o: { readonly width: number; readonly height: number; readonly top: number; readonly x: number; readonly colour: number }): number => {
  let bits = 0;
  for (let dy = 0; dy < ROWS_PER_BAND && o.top + dy < o.height; dy += 1) if (px[(o.top + dy) * o.width + o.x] === o.colour) bits |= 1 << dy;
  return bits;
};

/** One colour's line across a band: the six bits per column, run-length encoded. */
const line = (px: Int16Array, o: { readonly width: number; readonly height: number; readonly top: number; readonly colour: number }): string => {
  let out = '';
  let last = -1;
  let run = 0;
  const flush = (): void => {
    if (run === 0) return;
    const ch = String.fromCharCode(CHAR_BASE + last);
    out += run >= RUN ? `!${String(run)}${ch}` : ch.repeat(run);
  };
  for (let x = 0; x < o.width; x += 1) {
    const bits = bitsAt(px, { ...o, x });
    if (bits === last) run += 1;
    else {
      flush();
      last = bits;
      run = 1;
    }
  }
  flush();
  return out;
};

/** The colours a band uses. */
const coloursIn = (px: Int16Array, o: { readonly width: number; readonly height: number; readonly top: number }): ReadonlySet<number> => {
  const here = new Set<number>();
  for (let dy = 0; dy < ROWS_PER_BAND && o.top + dy < o.height; dy += 1) {
    for (let x = 0; x < o.width; x += 1) {
      const i = px[(o.top + dy) * o.width + x] ?? -1;
      if (i >= 0) here.add(i);
    }
  }
  return here;
};

/** The picture as a sixel sequence: raster attributes, the palette entries it uses, then each band colour by
 *  colour. Drawn at the cursor, so the caller places it. */
export const sixel = (p: Pixels): string => {
  const px = indexed(p);
  const used = new Set<number>();
  for (const i of px) if (i >= 0) used.add(i);
  const palette = [...used].map(colourOf).join('');
  let bands = '';
  for (let top = 0; top < p.height; top += ROWS_PER_BAND) {
    const at = { width: p.width, height: p.height, top };
    bands += `${top === 0 ? '' : '-'}${[...coloursIn(px, at)].map((colour) => `#${String(colour)}${line(px, { ...at, colour })}$`).join('')}`;
  }
  return `${ESC}Pq"1;1;${String(p.width)};${String(p.height)}${palette}${bands}${ESC}\\`;
};

/** The picture scaled to a width, nearest neighbour: sixel draws pixels, so the box in cells is made in pixels
 *  here. A picture no wider than asked is returned as it is. */
export const scaled = (p: Pixels, maxWidth: number, maxHeight = Number.POSITIVE_INFINITY): Pixels => {
  const factor = Math.min(1, maxWidth / p.width, maxHeight / p.height);
  if (factor === 1) return p;
  const width = Math.max(1, Math.floor(p.width * factor));
  const height = Math.max(1, Math.floor(p.height * factor));
  const rgba = new Uint8Array(width * height * CHANNELS);
  for (let y = 0; y < height; y += 1) {
    const sy = Math.floor((y * p.height) / height);
    for (let x = 0; x < width; x += 1) {
      const sx = Math.floor((x * p.width) / width);
      rgba.set(p.rgba.subarray((sy * p.width + sx) * CHANNELS, (sy * p.width + sx) * CHANNELS + CHANNELS), (y * width + x) * CHANNELS);
    }
  }
  return { width, height, rgba };
};
