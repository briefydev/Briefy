// The boot line (§13 "the first five minutes"): what `briefy`, and every verb that starts the daemon, says while it
// comes up. A daemon that is dead reads the same as one that is only slow unless something on screen keeps moving —
// but only where a screen is (clig.dev: motion and cursor codes go to a stream only when that stream is an
// interactive terminal). The stream the line is written to decides it (row 41, 2026-10-01): `say` writes it to
// stderr and asked stdout whether it was a terminal, and cleared the row on every stream once connected, so
// `briefy say "hi" 2>&1 | od -c` showed `\r 033 [ 2 K` glued in front of the answer. A terminal gets the moving line
// and the row cleared after; a pipe, a file or the stderr a script reads gets one plain line, ended, and never a
// `\r` or an escape. Screen-reader mode gets the line unmoving: motion is a visual affordance only.
import { capsOf, type Env } from './ui/caps.js';
import { fieldLine } from './ui/paint/field.js';

/** Columns of `fieldLine`, not the terminal's own width — the wave is a pulse next to the boot line, not a banner. */
const BOOT_FIELD_WIDTH = 24;
const WORDS = 'starting the daemon for this repo…';
const CLEAR_ROW = '\r\u001b[2K';

export type BootStream = { readonly isTTY?: boolean; readonly write: (text: string) => unknown };
export type BootLine = { readonly start: () => void; readonly tick: (t: number) => void; readonly done: () => void };

export const bootWriter = (to: BootStream, env: Env): BootLine => {
  const tty = to.isTTY === true;
  const caps = capsOf(env, { tty });
  const moving = tty && !caps.reader;
  const line = (t: number): string => `${WORDS} ${moving ? fieldLine(t, BOOT_FIELD_WIDTH, caps) : ''}`;
  return {
    start: () => {
      to.write(tty ? line(0) : `${WORDS}\n`);
    },
    tick: (t) => {
      if (moving) to.write(`${CLEAR_ROW}${line(t)}`);
    },
    // The boot line left the cursor mid-row, and a terminal keeps that column when it switches to the alternate
    // screen — so the first frame's header was drawn thirty-five cells in, above a second, whole one (R27).
    done: () => {
      if (tty) to.write(CLEAR_ROW);
    },
  };
};
