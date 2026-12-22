// What a test reads a terminal's bytes with: the product keeps a terminal open and writes to it as bytes arrive, and
// never needs the screen of a finished string.
import type { Grid, Size } from './cell.js';
import { createTerminal } from './vt.js';

/** `bytes` applied to a screen that showed `start` (or nothing): what the terminal shows after. */
export const interpret = (bytes: string, size: Size, start: Grid | null = null): Grid => {
  const t = createTerminal(size, start);
  t.write(bytes);
  return t.grid();
};
