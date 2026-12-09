// Two small answers the router needs and neither of them is a table (R7): what a chord is *called* when it
// reaches nothing, and what the whole cockpit is drawn from besides. Split out of `keymap.ts`, which is the
// router and is held to three hundred lines.
import type { KeyContext } from './keymap.js';

/** A chord that reaches nothing must say so: a key that silently does nothing is indistinguishable from a key
 *  that is broken, which is exactly what "none of the keyboard controls are working" felt like (R27 session). */
export const chordName = (c: KeyContext): string | null => {
  if (c.key.ctrl && c.input !== '') return `^${c.input.toUpperCase()}`;
  if (c.key.meta && c.input !== '') return `⌥${c.input.toUpperCase()}`;
  return null;
};

