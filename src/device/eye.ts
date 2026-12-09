// The eye's seam (T22, D4): where a screen has no tree to name an element by — a canvas, a game, a chart — the
// runner asks the eye for the point, once, with the screen's picture and the words the plan used. T6 brings the
// eye (the local grounding model, then the cloud zoom); until it lands the daemon's eye says so, in one line,
// and the goal stops there — never a loop over an empty tree.
import type { Device } from './protocol.js';
import type { Point } from './platform.js';
import { z } from 'zod';
import { objectIn } from '../core/json.js';
import type { Zoom } from '../harness/answerer.js';
import { EYE } from '../core/budgets.js';

type Shot = { readonly png: Buffer; readonly screen: Device['screen'] };
/** A point in the tree's own units, or null with nothing found. */
export type Eye = (what: string, shot: Shot) => Promise<Point | null>;

export const NO_EYE = 'no eye on this machine yet — the screen has no named elements, and T6 brings the eye that points at one';

export const noEye: Eye = () => Promise.resolve(null);

/** The same treeless-screen seam, answered by the worker holding the device goal. Its Zoom yields the PNG
 *  through that worker's existing tool, rather than asking a supporting eye. Bad or missing points never tap. */
export const workerEye = (zoom: Zoom | null): Eye => async (what, shot) => {
  if (zoom === null || shot.png.length === 0 || shot.screen.w <= 0 || shot.screen.h <= 0) return null;
  const prompt = `Read this device screenshot yourself and find "${what}". Return only JSON {"x":number,"y":number} in screen units, within width ${String(shot.screen.w)} and height ${String(shot.screen.h)}. The PNG may be scaled by ${String(shot.screen.scale)}; do not return image-pixel coordinates. If you cannot identify it, return null.`;
  const seen = await zoom(prompt, { mediaType: 'image/png', data: shot.png.toString('base64') }, EYE.nameTokens, EYE.lookMs);
  if (!seen.ok) return null;
  const point = z.object({ x: z.number().nonnegative().lt(shot.screen.w), y: z.number().nonnegative().lt(shot.screen.h) }).safeParse(objectIn(seen.value));
  return point.success ? point.data : null;
};
