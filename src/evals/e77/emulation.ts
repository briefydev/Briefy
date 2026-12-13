// E77 — §8: what actually reaches a pane's scrollback, measured against **a real coding CLI's own bytes**.
//
// `core/vt.ts scrolledOff()` keeps the alternate screen's history now, because that is where a coding CLI prints
// and refusing those rows left `total === shown` on every real worker. The worry that came with it, and the
// third suspect behind "scrolling gets stuck": a CLI whose UI redraws its live region every frame could fill
// the scrollback with hundreds of near-identical pictures, and scrolling back would show the same thing for
// hundreds of rows — which reads as stuck exactly the way an unclamped `back` does.
//
// So it is measured rather than argued. `turn.ans` is a real interactive session's own bytes, recorded off a
// pseudo-terminal and scrubbed of the vendor's name with same-length placeholders (R18), so every column and
// every cursor move still lands where it landed. **What it holds is the CLI's startup and its live-region
// redraws** — the banner, the prompt, the status line, and the synchronised-update frames it paints over them.
// That is the exact shape the worry is about, and the answer is below: those redraws rewrite in place and
// retire nothing at all.
import { readFileSync } from 'node:fs';
import { createTerminal } from '../../core/vt.js';
import { WORKER } from '../../core/budgets.js';
import type { Check } from './stand.js';

const FIXTURE = 'src/evals/e77/turn.ans';
/** The rectangle the stream was recorded at: a redraw is laid out against it, so the replay must match it. */
const SIZE = { cols: 100, rows: 30 };
/** Bytes are fed in chunks, because a real pty splits sequences anywhere and the emulator holds the tail. */
const CHUNK = 997;

const ESC = '';

/** A screen that only ever rewrites in place — home, clear, print, move, print — and never scrolls. Nothing may
 *  reach its scrollback: this is the shape of a live region redrawing, and what `scrolledOff()` must not capture. */
const REDRAWS = 60;
const inPlaceCheck = (): Check => {
  const term = createTerminal({ cols: 40, rows: 10 });
  for (let i = 0; i < REDRAWS; i += 1) term.write(`${ESC}[H${ESC}[2Jframe ${String(i)}${ESC}[3;1Hstill drawing`);
  const retired = term.retired();
  return { id: 'e77-vt-in-place', what: 'a program that rewrites its screen in place retires nothing to scrollback', ok: retired === 0 && term.scrollback().length === 0, detail: retired === 0 ? 'nothing retired' : `${String(retired)} rows retired by a redraw` };
};

/** …and a stream that genuinely scrolls retires exactly the rows that left, counts on past the cap, and keeps
 *  the newest `WORKER.scrollbackRows` of them. This is the half `back` is anchored against (§8). */
const PRINTED = 500;
const scrollsCheck = (): Check => {
  const term = createTerminal({ cols: 40, rows: 10 });
  for (let i = 0; i < PRINTED; i += 1) term.write(`line ${String(i)}\r\n`);
  const left = PRINTED - term.grid().rows + 1;
  const kept = term.scrollback();
  const oldest = kept[0]?.map((cell) => cell.ch).join('').trimEnd() ?? '';
  const ok = term.retired() === left && kept.length === Math.min(left, WORKER.scrollbackRows) && oldest === `line ${String(left - WORKER.scrollbackRows)}`;
  return { id: 'e77-vt-scrolls', what: 'rows that scroll off the top are retired, counted past the cap, and the newest kept', ok, detail: `${String(term.retired())} retired, ${String(kept.length)} kept, oldest "${oldest}"` };
};

/** The recorded session, replayed. Its redraws must reach the grid and **nothing else**: a redraw that scrolled
 *  rather than rewrote would put the same picture into history over and over, and that is what this reads. */
export const emulationChecks = (): readonly Check[] => {
  const bytes = readFileSync(FIXTURE, 'utf8');
  const term = createTerminal(SIZE);
  for (let at = 0; at < bytes.length; at += CHUNK) term.write(bytes.slice(at, at + CHUNK));
  const drawn = term.grid().rows;
  const retired = term.retired();
  return [
    inPlaceCheck(),
    scrollsCheck(),
    { id: 'e77-vt-redraws', what: 'a real CLI’s own live-region redraws reach the grid and never the scrollback', ok: drawn > 0 && retired === 0, detail: retired === 0 ? `${String(bytes.length)} recorded bytes, ${String(term.scrollback().length)} rows of history` : `${String(retired)} rows of redraw in history` },
  ];
};
