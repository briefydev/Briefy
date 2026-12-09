// The boot wait's only signal (§13 "the first five minutes" — a failed boot used to be thirty silent
// seconds of nothing). A travelling wave drawn from the same block ramp `burnBlocks` uses, so a still line
// still means what it always has: nothing is running. Pure in `t` — a real terminal advances it, a test
// freezes it.
import type { Caps, Look } from '../caps.js';
import { asciiTwin } from './twins.js';
import { toneOf } from '../theme.js';
import { BLOCKS } from './meters.js';

const HALF = 2;
const AMPLITUDE = (BLOCKS.length - 1) / HALF;
/** Radians per column and per tick — chosen apart so the wave never aliases back to a standing pattern. */
const SPATIAL_FREQ = 0.35;
const SPEED = 0.4;
const DIM_FLOOR = 0.35;
const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu;
const RADIX = 16;
const ESC_CODE = 27;
const ESC = String.fromCharCode(ESC_CODE);
const RESET = `${ESC}[0m`;

const levelAt = (t: number, x: number): number => Math.round(AMPLITUDE + AMPLITUDE * Math.sin(x * SPATIAL_FREQ - t * SPEED));

/** A theme role's hex, parsed once — `null` when the role ever stops being one (defensive, never hit today). */
const rgbOf = (hex: string): readonly [number, number, number] | null => {
  const m = HEX.exec(hex);
  return m === null ? null : [Number.parseInt(m[1] ?? '', RADIX), Number.parseInt(m[2] ?? '', RADIX), Number.parseInt(m[3] ?? '', RADIX)];
};

/** 16 colour and mono paint no per-cell gradient — density alone carries the motion, so the wave reads
 *  without a single escape code, the same promise every other meter in this file keeps. */
const inkOf = (look: Look, level: number): string => {
  if (look.depth !== 'truecolor' && look.depth !== '256') return '';
  const rgb = rgbOf(toneOf(look, 'working'));
  if (rgb === null) return '';
  const [r, g, b] = rgb;
  const dim = DIM_FLOOR + (1 - DIM_FLOOR) * (level / (BLOCKS.length - 1));
  return `${ESC}[38;2;${String(Math.round(r * dim))};${String(Math.round(g * dim))};${String(Math.round(b * dim))}m`;
};

/** One tick of the field, `width` columns wide, coloured (or not) for `caps`. */
export const fieldLine = (t: number, width: number, caps: Caps): string => {
  const row = Array.from({ length: Math.max(0, width) }, (_, x) => {
    const level = levelAt(t, x);
    return inkOf(caps, level) + (BLOCKS[level] ?? '');
  }).join('');
  const line = row + RESET;
  return caps.ascii ? asciiTwin(line) : line;
};
