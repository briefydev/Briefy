import { crc32, deflateSync } from 'node:zlib';
import { decodePng, type Pixels } from './png.js';

// A logo shares a text row: leave air on all four sides, including before its name.
const SIZE = 64;
const INSET = 12;
const SIDES = 2;
const DRAW = SIZE - INSET * SIDES;
const RGBA = 4;
const ALPHA = 3;
const OPAQUE = 255;
const IHDR_BYTES = 13;
const EIGHT_BIT = 8;
const RGBA_TYPE = 6;
const HEX_BASE = 16;
const cache = new Map<string, string>();

const chunk = (type: string, data: Buffer): Buffer => {
  const head = Buffer.alloc(RGBA);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(RGBA);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, crc]);
};

const encode = (rgba: Uint8Array): string => {
  const head = Buffer.alloc(IHDR_BYTES);
  head.writeUInt32BE(SIZE, 0);
  head.writeUInt32BE(SIZE, RGBA);
  head.set([EIGHT_BIT, RGBA_TYPE], EIGHT_BIT);
  const rows = Array.from({ length: SIZE }, (_, y) => Buffer.concat([Buffer.from([0]), rgba.subarray(y * SIZE * RGBA, (y + 1) * SIZE * RGBA)]));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]).toString('base64');
};

const monochrome = (pixels: Pixels): boolean => {
  for (let i = 0; i < pixels.rgba.length; i += RGBA) {
    if ((pixels.rgba[i + ALPHA] ?? 0) === 0) continue;
    if (pixels.rgba[i] !== pixels.rgba[i + 1] || pixels.rgba[i] !== pixels.rgba[i + SIDES]) return false;
  }
  return true;
};

/** Average source pixels with their alpha, so fine strokes stay smooth at text size. */
const sample = (p: Pixels, x: number, y: number): readonly number[] => {
  const sums = [0, 0, 0, 0];
  let count = 0;
  for (let sy = Math.floor(y * p.height / DRAW); sy < Math.ceil((y + 1) * p.height / DRAW); sy += 1) {
    for (let sx = Math.floor(x * p.width / DRAW); sx < Math.ceil((x + 1) * p.width / DRAW); sx += 1) {
      const at = (sy * p.width + sx) * RGBA;
      const alpha = p.rgba[at + ALPHA] ?? 0;
      for (let c = 0; c < ALPHA; c += 1) sums[c] = (sums[c] ?? 0) + (p.rgba[at + c] ?? 0) * alpha;
      sums[ALPHA] = (sums[ALPHA] ?? 0) + alpha;
      count += 1;
    }
  }
  const alpha = sums[ALPHA] ?? 0;
  return [...sums.slice(0, ALPHA).map((n) => alpha === 0 ? 0 : Math.round(n / alpha)), Math.round(alpha / count)];
};

/** Coloured brand assets keep their colours; monochrome marks follow their text's ink. */
export const compactIcon = (png: string, ink: string): string => {
  const key = `${ink}:${png}`;
  const kept = cache.get(key);
  if (kept !== undefined) return kept;
  const decoded = decodePng(Buffer.from(png, 'base64'));
  if (!decoded.ok) return png;
  const tint = monochrome(decoded.value) && /^#[\da-f]{6}$/iu.test(ink) ? Array.from({ length: ALPHA }, (_, i) => Number.parseInt(ink.slice(1 + i * SIDES, 1 + (i + 1) * SIDES), HEX_BASE)) : null;
  const rgba = new Uint8Array(SIZE * SIZE * RGBA);
  for (let y = 0; y < DRAW; y += 1) {
    for (let x = 0; x < DRAW; x += 1) {
      const pixel = sample(decoded.value, x, y);
      rgba.set(tint === null ? pixel : [...tint, pixel[ALPHA] ?? OPAQUE], ((y + INSET) * SIZE + x + INSET) * RGBA);
    }
  }
  const compact = encode(rgba);
  cache.set(key, compact);
  return compact;
};
