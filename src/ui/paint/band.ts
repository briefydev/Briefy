// A flat named surface with the approved three-percent sheen, cached once per width and look.
import type { Look } from '../caps.js';
import { surfaceBackground } from './paint.js';
import { between } from './lay.js';
import { p, widthOf, type Cell } from './model.js';

type Band = 'pick' | 'inspect';
const SHEEN = 0.03;
const WHITE = 255;
const RADIX = 16;
const HEX_PAIR = 2;
const GREEN = 3;
const BLUE = 5;
const CHANNELS = [1, GREEN, BLUE];
const kept = new Map<string, readonly string[]>();
const glyphs = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const colours = (surface: Band, width: number, look: Look): readonly string[] => {
  const key = `${surface}:${String(width)}:${look.theme}`;
  const was = kept.get(key);
  if (was !== undefined) return was;
  const base = surfaceBackground(surface, look) ?? '';
  const rgb = CHANNELS.map((at) => Number.parseInt(base.slice(at, at + HEX_PAIR), RADIX));
  const value = Array.from({ length: width }, (_, x) => {
    const alpha = SHEEN * (1 - x / Math.max(1, width - 1));
    return `#${rgb.map((v) => Math.round(v + (WHITE - v) * alpha).toString(RADIX).padStart(HEX_PAIR, '0')).join('')}`;
  });
  kept.set(key, value);
  return value;
};
export const bandCells = (cells: readonly Cell[], width: number, surface: Band, look: Look | undefined): readonly Cell[] => {
  const full = between([...cells, p(' '.repeat(width))], 0, width);
  if (look?.depth !== 'truecolor') return full.map((cell) => ({ ...cell, surface: cell.surface ?? surface }));
  const shades = colours(surface, width, look);
  let x = 0;
  return full.flatMap((cell) => Array.from(glyphs.segment(cell.text), ({ segment: text, index }) => {
    const bg = shades[x] ?? shades.at(-1) ?? '';
    x += widthOf(text);
    const live = cell.live?.kind === 'clock' ? { ...cell.live, slice: { from: index, length: text.length } } : cell.live;
    const paint = cell.surface === undefined || cell.surface === surface ? { ...cell.paint, bg } : cell.paint;
    return { ...cell, text, surface: cell.surface ?? surface, ...(paint === undefined ? {} : { paint }), ...(live === undefined ? {} : { live }) };
  }));
};
