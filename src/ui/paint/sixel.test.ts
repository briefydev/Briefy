// T18 row 9: the sixel encoder says a picture band by band, colour by colour, run by run — and scales one down
// first, since sixel draws in pixels.
import { describe, expect, it } from 'vitest';
import { scaled, sixel } from './sixel.js';
import type { Pixels } from './png.js';

const ESC = String.fromCharCode(27);
const RED = 255;
const CHANNELS = 4;
const OPAQUE = 255;
const CHAR_BASE = 63;

/** A picture from a function of the pixel: red or transparent. */
const pixels = (width: number, height: number, red: (x: number, y: number) => boolean): Pixels => {
  const rgba = new Uint8Array(width * height * CHANNELS);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) rgba.set(red(x, y) ? [RED, 0, 0, OPAQUE] : [0, 0, 0, 0], (y * width + x) * CHANNELS);
  return { width, height, rgba };
};

describe('sixel', () => {
  it('opens with the raster, names the palette it uses, and says one band of one colour as its runs', () => {
    // Two columns, six rows: the left column red top to bottom, the right transparent.
    const out = sixel(pixels(2, 6, (x) => x === 0));
    const redIndex = 5 * 7 * 6;
    expect(out.startsWith(`${ESC}Pq"1;1;2;6#${String(redIndex)};2;100;0;0`)).toBe(true);
    // No trailing sixel newline: it would advance another band beyond the picture's bounds.
    expect(out).toContain(`#${String(redIndex)}~?$`);
    expect(out).not.toContain('-');
    expect(out.endsWith(`${ESC}\\`)).toBe(true);
  });

  it('run-length encodes a wide run and splits a picture into six-row bands', () => {
    const out = sixel(pixels(10, 8, () => true));
    expect(out).toContain('!10~$-');
    // The second band holds two rows: bits 0 and 1 set.
    expect(out).toContain(`-#210!10${String.fromCharCode(CHAR_BASE + 3)}$${ESC}\\`);
  });

  it('scales a picture down to a width by nearest neighbour, and leaves a narrower one alone', () => {
    const p = pixels(8, 4, (x) => x < 4);
    const small = scaled(p, 4);
    expect([small.width, small.height]).toEqual([4, 2]);
    expect(small.rgba[0]).toBe(RED);
    expect(small.rgba[3 * CHANNELS]).toBe(0);
    expect(scaled(p, 16)).toBe(p);
    const short = scaled(p, 16, 2);
    expect([short.width, short.height]).toEqual([4, 2]);
    expect(short.rgba[0]).toBe(RED);
    expect(short.rgba[3 * CHANNELS]).toBe(0);
  });
});
