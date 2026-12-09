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
  it('says what it will not draw', () => {
    expect(decodePng(Buffer.from('not a png'))).toEqual({ ok: false, error: 'not a PNG' });
  });
});
