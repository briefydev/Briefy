// Inline code inside a dialog's row, set in the accent. The reference CLI draws a plan step's paths and commands in its
// accent — `LICENSE`, `README.md`, `ls -la` — and the rest of the sentence in the content ink, so the eye finds what
// the step touches without reading it. The reference has a model to mark them; this reads the two signs a pure function
// can:
// a span in backticks, and a token that looks like a path or a file name. One marker, so a plan step and a card's
// command are set the same way.
import { c, type Cell } from '../paint/model.js';
import { inkOf, type ChromeInk } from '../theme.js';

/** A span in backticks, or a token with a slash in it or a short extension after a dot: `src/limit.ts`,
 *  `notes/plan.md`, `README.md`, `LICENSE.txt`. A decimal or a version (`2.1`, `0.51`) has digits on both sides of
 *  its dot and is not a file; a bare word with no slash and no extension is a word. Its letter is looked for once,
 *  then the name read to its dot (row 41): as two runs around the letter, one long word cost the square of it. */
const CODE = /`([^`]+)`|(?<=^|\s)((?:[\w.-]*\/)+[\w./-]+|(?=[\w-]*[A-Za-z_-])[\w-]+\.[a-z]{1,5}(?=[\s,.;:)]|$))/gu;

/** The row's text as cells: the marks in the accent, the rest in `ink`, and every character as it was given — a span
 *  keeps its backticks, which in a shell line run a command, so what a card asks about is what it shows. A trailing
 *  full stop or comma after a path is the sentence's, not the path's, so it is left in the ink around it. */
export const marked = (text: string, ink: ChromeInk): readonly Cell[] => {
  const out: Cell[] = [];
  let at = 0;
  for (const hit of text.matchAll(CODE)) {
    // A path may end the sentence: `src/limit.ts.` is the path and the full stop, and the stop stays outside.
    const code = hit[1] === undefined ? (hit[2] ?? '').replace(/\.$/u, '') : hit[0];
    const from = hit.index;
    if (from > at) out.push(c(inkOf(ink), text.slice(at, from)));
    out.push(c(inkOf('accent'), code));
    at = from + code.length;
  }
  if (at < text.length) out.push(c(inkOf(ink), text.slice(at)));
  return out.length === 0 ? [c(inkOf(ink), text)] : out;
};
