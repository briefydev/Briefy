// The three ways a program draws a picture in its terminal, each read into a PNG (`vt-pictures.ts` anchors them): the
// kitty graphics protocol's pixels, iTerm2's inline file, and sixel's bands.
import { inflateSync } from 'node:zlib';
import { attempt } from './result.js';
import { encodePng, isPng, pngSizeOf } from '../ui/paint/png.js';

/** The pixels a cell is taken to be where a program sizes a picture in pixels: the painter's own guess. */
export const CELL_PX = { w: 10, h: 20 } as const;

/** A picture read: its PNG and pixel size, or why it is held without one. */
export type Decoded = { readonly png: string | null; readonly width: number; readonly height: number; readonly held?: string };
/** The cells a program asked a picture to take, where it said. */
export type Box = { readonly cols?: number; readonly rows?: number };

const MOST_PIXELS = 4_000_000;
const CHANNELS = 4;
const RGB_CHANNELS = 3;
const TOP = 255;
const PERCENT = 100;
const BYTE_BITS = 8;

export const unread = (what: string): Decoded => ({ png: null, width: 0, height: 0, held: what });

const pngOf = (bytes: Buffer, kind: string): Decoded => {
  if (!isPng(bytes)) return unread(`a ${kind} Briefy cannot draw yet`);
  const size = pngSizeOf(bytes);
  return size === null ? unread('a PNG Briefy cannot read') : { png: bytes.toString('base64'), ...size };
};

/** `key=value` pairs, split on `sep`. */
export const pairs = (text: string, sep: string): ReadonlyMap<string, string> => new Map(text.split(sep).flatMap((p) => {
  const at = p.indexOf('=');
  return at <= 0 ? [] : [[p.slice(0, at), p.slice(at + 1)] as const];
}));

/** iTerm2's size words: cells, `Npx`, `N%` of the screen, or `auto`. */
const sizeIn = (word: string | undefined, px: number, of: number): readonly number[] => {
  const n = Number.parseFloat(word ?? '');
  if (word === undefined || !Number.isFinite(n) || n <= 0) return [];
  if (word.endsWith('px')) return [Math.ceil(n / px)];
  return [word.endsWith('%') ? Math.max(1, Math.round((n / PERCENT) * of)) : Math.ceil(n)];
};

/** `File=<args>:<base64>`, shown only where it says `inline=1`: any other is a file sent to be saved, not a picture. */
export const iterm2 = (body: string, screen: { readonly cols: number; readonly rows: number }): { readonly picture: Decoded; readonly box: Box } | null => {
  const colon = body.indexOf(':');
  const args = pairs(colon < 0 ? body : body.slice(0, colon), ';');
  if (args.get('inline') !== '1') return null;
  const picture = pngOf(Buffer.from(colon < 0 ? '' : body.slice(colon + 1), 'base64'), 'picture');
  const [cols] = sizeIn(args.get('width'), CELL_PX.w, screen.cols);
  const [rows] = sizeIn(args.get('height'), CELL_PX.h, screen.rows);
  return { picture, box: { ...(cols === undefined ? {} : { cols }), ...(rows === undefined ? {} : { rows }) } };
};

/** Sixel's colours: RGB on 0–100, or DEC's HLS, whose hue starts at blue. */
const TURN = 360;
const BLUE_AT = 240;
const SIXTH = 60;
const SECTORS = 6;
const PAIR = 2;
const hls = (h: number, l: number, s: number): readonly number[] => {
  const c = (1 - Math.abs((PAIR * l) / PERCENT - 1)) * (s / PERCENT);
  const hue = ((h + BLUE_AT) % TURN) / SIXTH;
  const x = c * (1 - Math.abs((hue % PAIR) - 1));
  const m = l / PERCENT - c / PAIR;
  const sector = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(hue) % SECTORS] ?? [0, 0, 0];
  return sector.map((v) => Math.round((v + m) * TOP));
};

const SIXEL_FIRST = 63;
const SIXEL_LAST = 126;
const BAND = 6;
const DIGIT_0 = 48;
const DIGIT_9 = 57;
const TEN = 10;
const RGB_MODE = 2;
type Put = (x: number, y: number, rgb: readonly number[]) => void;
type Walk = { readonly body: string; readonly put: Put | null; readonly palette: Map<number, readonly number[]>; rgb: readonly number[]; i: number; x: number; band: number; width: number; height: number };

const numberAt = (w: Walk): number => {
  let n = 0;
  const from = w.i;
  for (let code = w.body.charCodeAt(w.i); code >= DIGIT_0 && code <= DIGIT_9; code = w.body.charCodeAt(w.i)) {
    n = n * TEN + code - DIGIT_0;
    w.i += 1;
  }
  return w.i === from ? -1 : n;
};
const numbersAt = (w: Walk): number[] => {
  const out = [numberAt(w)];
  while (w.body[w.i] === ';') {
    w.i += 1;
    out.push(numberAt(w));
  }
  return out;
};

const raster = (w: Walk): void => {
  const [, , width = -1, height = -1] = numbersAt(w);
  w.width = Math.max(w.width, width);
  w.height = Math.max(w.height, height);
};
const colour = (w: Walk): void => {
  const [n = 0, mode = -1, a = 0, b = 0, c = 0] = numbersAt(w);
  if (mode === 1) w.palette.set(n, hls(a, b, c));
  if (mode === RGB_MODE) w.palette.set(n, [a, b, c].map((v) => Math.round((v * TOP) / PERCENT)));
  w.rgb = w.palette.get(n) ?? w.rgb;
};
const paint = (w: Walk, bits: number, times: number): void => {
  const put = w.put;
  if (put === null) return;
  for (let dx = 0; dx < times; dx += 1) {
    for (let dy = 0; dy < BAND; dy += 1) if ((bits >> dy) & 1) put(w.x + dx, w.band * BAND + dy, w.rgb);
  }
};
const pixels = (w: Walk, ch: string): void => {
  const times = ch === '!' ? Math.max(1, numberAt(w)) : 1;
  const code = ch === '!' ? w.body.charCodeAt(w.i++) : ch.charCodeAt(0);
  if (code < SIXEL_FIRST || code > SIXEL_LAST) return;
  const bits = code - SIXEL_FIRST;
  paint(w, bits, times);
  w.x += times;
  w.width = Math.max(w.width, w.x);
  if (bits > 0) w.height = Math.max(w.height, (w.band + 1) * BAND);
};
const STEPS: Readonly<Record<string, (w: Walk) => void>> = {
  '"': raster,
  '#': colour,
  $: (w) => { w.x = 0; },
  '-': (w) => { w.x = 0; w.band += 1; },
};

/** One walk over a sixel body: `put` is told each pixel set; the extent is returned. */
const walkSixel = (body: string, put: Put | null): { readonly width: number; readonly height: number } => {
  const w: Walk = { body, put, palette: new Map(), rgb: [TOP, TOP, TOP], i: 0, x: 0, band: 0, width: 0, height: 0 };
  while (w.i < body.length) {
    const ch = body[w.i] ?? '';
    w.i += 1;
    const step = STEPS[ch];
    if (step === undefined) pixels(w, ch);
    else step(w);
  }
  return { width: w.width, height: w.height };
};

export const sixel = (body: string): Decoded => {
  const { width, height } = walkSixel(body, null);
  if (width <= 0 || height <= 0) return unread('an empty sixel picture');
  if (width * height > MOST_PIXELS) return unread('a sixel picture too large to keep');
  const rgba = new Uint8Array(width * height * CHANNELS);
  walkSixel(body, (x, y, rgb) => {
    if (x < width && y < height) rgba.set([...rgb, TOP], (y * width + x) * CHANNELS);
  });
  return { png: encodePng({ width, height, rgba }), width, height };
};

/** Kitty's pixel formats: 24-bit RGB and 32-bit RGBA; any other number is a PNG. */
const RGB_FORMAT = 24;
const RGBA_FORMAT = 32;

const rawPixels = (bytes: Buffer, keys: ReadonlyMap<string, string>, channels: number): Decoded => {
  const width = Number(keys.get('s') ?? 0);
  const height = Number(keys.get('v') ?? 0);
  if (!(width > 0 && height > 0 && width * height <= MOST_PIXELS && bytes.length >= width * height * channels)) return unread('a kitty picture whose size does not match its pixels');
  const rgba = new Uint8Array(width * height * CHANNELS);
  for (let p = 0; p < width * height; p += 1) rgba.set([...bytes.subarray(p * channels, p * channels + RGB_CHANNELS), channels === CHANNELS ? (bytes[p * channels + RGB_CHANNELS] ?? TOP) : TOP], p * CHANNELS);
  return { png: encodePng({ width, height, rgba }), width, height };
};

/** A kitty transmission, sent inline (`t=d`): a file the program names is not read. */
export const kittyPicture = (keys: ReadonlyMap<string, string>, data: string): Decoded => {
  if ((keys.get('t') ?? 'd') !== 'd') return unread('a kitty picture sent as a file, which Briefy does not read');
  const raw = Buffer.from(data, 'base64');
  const bytes = keys.get('o') === 'z' ? attempt(() => inflateSync(raw)) : { ok: true as const, value: raw };
  if (!bytes.ok) return unread('a kitty picture that does not inflate');
  const format = Number(keys.get('f') ?? RGBA_FORMAT);
  return format === RGB_FORMAT || format === RGBA_FORMAT ? rawPixels(bytes.value, keys, format / BYTE_BITS) : pngOf(bytes.value, 'kitty picture');
};
