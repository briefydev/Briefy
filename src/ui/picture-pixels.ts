// The pixels a boxed picture shows, for the protocols that are not handed the PNG itself.
import type { Boxed } from './paint/model.js';
import { decodePng, type Pixels } from './paint/png.js';
import { scaled } from './paint/sixel.js';

/** The last few pictures decoded and made to their box's width, whole: a scroll cuts another part of the same one each
 *  row, and decoding it again each time held the frame. */
const KEPT_PIXELS = 4;
const kept = new Map<string, Pixels>();
const pixelsWide = (png: string, width: number): Pixels | null => {
  const key = `${String(width)}:${png}`;
  const had = kept.get(key);
  if (had !== undefined) return had;
  const decoded = decodePng(Buffer.from(png, 'base64'));
  if (!decoded.ok) return null;
  const oldest = kept.keys().next().value;
  if (kept.size >= KEPT_PIXELS && oldest !== undefined) kept.delete(oldest);
  const made = scaled(decoded.value, width);
  kept.set(key, made);
  return made;
};
/** Whether these pictures can be decoded, the last few asked about: asked each time a pane is laid out. */
const KEPT_ANSWERS = 16;
const answers = new Map<string, boolean>();
export const decodes = (png: string): boolean => {
  const had = answers.get(png);
  if (had !== undefined) return had;
  const oldest = answers.keys().next().value;
  if (answers.size >= KEPT_ANSWERS && oldest !== undefined) answers.delete(oldest);
  const { ok } = decodePng(Buffer.from(png, 'base64'));
  answers.set(png, ok);
  return ok;
};
const CHANNELS = 4;
/** The pixels a box shows: the picture at the box's width, and of that the rows its cut names. */
export const pixelsOf = (p: Boxed, cell: { readonly width: number }): Pixels | null => {
  const all = pixelsWide(p.png, p.cols * cell.width);
  if (all === null || p.cut === undefined || p.height === undefined) return all;
  const per = all.height / p.height;
  const from = Math.min(all.height - 1, Math.round(p.cut.y * per));
  const height = Math.max(1, Math.min(all.height - from, Math.round(p.cut.h * per)));
  return { width: all.width, height, rgba: all.rgba.subarray(from * all.width * CHANNELS, (from + height) * all.width * CHANNELS) };
};
