// A PNG for the tests that decode, draw or size one, written by the painter's own encoder. One writer for every test (R7).
import { encodePng } from '../ui/paint/png.js';

const ALPHA = 255;

export const pngOf = (width: number, height: number, rgb: (x: number, y: number) => readonly [number, number, number]): Buffer =>
  Buffer.from(encodePng({ width, height, rgba: Uint8Array.from(Array.from({ length: width * height }, (_, i) => [...rgb(i % width, Math.floor(i / width)), ALPHA]).flat()) }), 'base64');
