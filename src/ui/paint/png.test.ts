import { describe, expect, it } from 'vitest';
import { braillePicture } from './picture.js';
import { decodePng } from './png.js';
import { pngOf as png } from '../../evals/png-fixture.js';

const WHITE = 255;
const TWO = 2;
const FOUR = 4;

describe('a PNG becomes pixels, and pixels become cells', () => {
  it('keeps indexed transparency, including partial alpha and opaque entries omitted from the table', () => {
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAMAAAAsPuSGAAAACVBMVEUA/wD/AAAAAP9s7qtnAAAAAnRSTlMAgJsrThgAAAAMSURBVHicY2BgZAIAAAgABDbgsKYAAAAASUVORK5CYII=', 'base64');
    const decoded = decodePng(bytes);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) throw new Error(decoded.error);
    expect([...decoded.value.rgba]).toEqual([0, 255, 0, 0, 255, 0, 0, 128, 0, 0, 255, 255]);
  });

  it('decodes an 8-bit RGB image and renders it as braille', () => {
    // Two cells wide: the left one white, the right one black.
    const bytes = png(FOUR, FOUR, (x) => (x < TWO ? [WHITE, WHITE, WHITE] : [0, 0, 0]));
    const decoded = decodePng(bytes);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect([decoded.value.width, decoded.value.height]).toEqual([FOUR, FOUR]);
    expect(Array.from(decoded.value.rgba.subarray(0, FOUR))).toEqual([WHITE, WHITE, WHITE, WHITE]);
    expect(braillePicture(decoded.value, TWO)).toEqual(['⣿⠀']);
  });
  it('inflates no more than the header declares, and decodes nothing past the pixel budget', () => {
    const SIDE = 64, WIDTH_AT = 16, HEIGHT_AT = 20;
    const whole = png(SIDE, SIDE, () => [WHITE, WHITE, WHITE]);
    expect(decodePng(whole).ok).toBe(true);
    // The same data under a header that declares one pixel.
    const small = Buffer.from(whole);
    small.writeUInt32BE(1, WIDTH_AT);
    small.writeUInt32BE(1, HEIGHT_AT);
    expect(decodePng(small).ok).toBe(false);
    const wide = Buffer.from(whole);
    wide.writeUInt32BE(SIDE * SIDE, WIDTH_AT);
    wide.writeUInt32BE(SIDE * SIDE, HEIGHT_AT);
    expect(decodePng(wide)).toEqual({ ok: false, error: `${String(SIDE * SIDE)}×${String(SIDE * SIDE)} is more than a preview draws` });
  });
  it('says what it will not draw', () => {
    expect(decodePng(Buffer.from('not a png'))).toEqual({ ok: false, error: 'not a PNG' });
  });
});
