// A terminal, enough of one to hold a worker's real screen (M17 17.2, plan.md 7.8 D3): the bytes a vendor CLI
// writes to its pseudo-terminal, interpreted into the same grid the engine draws — cursor moves, erases, SGR at
// every depth, scroll regions, insert and delete, the alternate screen, bracketed paste, xterm's deferred wrap,
// wide and zero-width glyphs — and it answers what a program asks of its terminal (`vt-talk.ts`). Bytes arrive in
// chunks that split sequences anywhere; the tail of an unfinished one waits for the next write. Tested on recorded
// transcripts of the vendor CLI (`workers/pty.test.ts`).
import type { Cell, Grid, Size } from './cell.js';
import { cellsAfter } from './width.js';
import { designate } from './vt-charsets.js';
import { control, csi, esc } from './vt-csi.js';
import { createState, glyphBefore, print, printAscii, screen, type State, resize as resizeState } from './vt-state.js';
import { osc, reground, saidOf, type Ground, type Said, type Talk } from './vt-talk.js';

const ESC = '\u001b';
const BEL = '\u0007';
const ST = `${ESC}\\`;
const CSI = '[';
const OSC = ']';
/** DCS, APC, PM, SOS: strings a terminal reads to their terminator and draws nothing of. */
const STRINGS: readonly string[] = ['P', '_', '^', 'X'];
/** Charset designators and the other intermediates (`ESC % G`, `ESC # 8`, `ESC SP F`) take one more byte; G0's
 *  and G1's are kept (`vt-charsets.ts`). */
const CHARSETS: readonly string[] = ['(', ')', '*', '+', '%', '#', ' '];
const FINAL_MIN = 0x40;
const FINAL_MAX = 0x7e;
const CONTROL_MAX = 0x20;
const DEL = 0x7f;
/** An unterminated sequence this long is not one in flight: a CSI is dropped, and a string — a long copy (OSC 52),
 *  a picture — is skipped to its terminator, never printed (rooms task row 2; the reference's terminal A14). */
const PENDING_MAX = 65_536;
const INCOMPLETE = -1;

type Cursor = { readonly row: number; readonly col: number; readonly visible: boolean };

export type Terminal = {
  readonly size: Size;
  /** An optional observer sees complete parsed sequences and text runs, including ones split across writes.
   *  Verification uses this to check terminal effects that replay does not emulate (OSC 133 fresh-line). */
  write(bytes: string, inspect?: (sequence: string) => void): void;
  /** The screen as it stands: the alternate one while a program holds it. */
  grid(): Grid;
  /** The rows that have scrolled off the top of the main screen, oldest first — the pane's scrollback (31.5). */
  scrollback(): readonly (readonly Cell[])[];
  /** How many rows have ever left the top, cap or no cap: what a scrolled-back pane is anchored against (§8). */
  retired(): number;
  cursor(): Cursor;
  modes(): { readonly alt: boolean; readonly paste: boolean };
  /** What the program told its terminal that a pane needs: its title, its mouse, a frame drawn whole, a copy. */
  said(): Said;
  /** The rectangle changes under the program (17.3): the grid follows, the program repaints on its signal. */
  readonly resize: (size: Size) => void;
  /** The pane's colours change under the program (`/theme`): answered from now on, pushed where it asked (2031). */
  readonly ground: (ground: Ground) => void;
};

/** The index of a CSI sequence's final byte, or INCOMPLETE when the chunk ends first. */
const finalOf = (text: string, from: number): number => {
  for (let i = from; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= FINAL_MIN && code <= FINAL_MAX) return i;
  }
  return INCOMPLETE;
};

/** Where a string terminated by BEL or ST ends (the index after the terminator), or INCOMPLETE. */
const stringEnd = (text: string, from: number): number => {
  const bel = text.indexOf(BEL, from);
  const st = text.indexOf(ST, from);
  if (bel < 0 && st < 0) return INCOMPLETE;
  if (bel >= 0 && (st < 0 || bel < st)) return bel + 1;
  return st + ST.length;
};

/** A CSI sequence whose parameters start at `start`: applied, and the index after its final byte. */
const csiAt = (st: State, text: string, start: number): number => {
  const end = finalOf(text, start);
  if (end === INCOMPLETE) return INCOMPLETE;
  csi(st, text.slice(start, end), text[end] ?? '');
  return end + 1;
};

/** An OSC from `start` — a title, a colour asked for, a copy — handed to `vt-talk.ts`; a control string (DCS, APC
 *  and the rest) skipped to its terminator. Both draw nothing. */
const stringAt = (st: State, text: string, start: number, kind: string): number => {
  const end = stringEnd(text, start);
  if (end === INCOMPLETE || kind !== OSC) return end;
  const terminator = text[end - 1] === BEL ? BEL : ST;
  osc(st, text.slice(start, end - terminator.length), terminator);
  return end;
};

/** An escape at `i`: the sequence is applied and the index after it returned, or INCOMPLETE when it is cut. */
const escapeAt = (st: State, text: string, i: number): number => {
  const next = text[i + 1];
  if (next === undefined) return INCOMPLETE;
  const start = i + 1 + 1;
  // A doubled escape: the first began nothing, the second may.
  if (next === ESC) return i + 1;
  if (next === CSI) return csiAt(st, text, start);
  if (next === OSC || STRINGS.includes(next)) return stringAt(st, text, start, next);
  if (CHARSETS.includes(next)) {
    const final = text[start];
    if (final === undefined) return INCOMPLETE;
    designate(st, next, final);
    return start + 1;
  }
  esc(st, next);
  return start;
};

/** One printable or control character at `i`; returns the index after it. Printable ASCII — most of what any
 *  program writes — is one cell and one UTF-16 unit, so it skips the measurement: reading a flood of it went from
 *  1.45 to 13 MB/s on bun with the scroll moved in place (rooms task row 3). A designated set draws it as its
 *  own glyph (`vt-charsets.ts`), one cell still. Anything else is measured with the glyph before it, so a skin
 *  tone, a flag's second half or the rest of a joined emoji stays in the one cell the program counted it in. */
const plainAt = (st: State, text: string, i: number): number => {
  const code = text.codePointAt(i) ?? 0;
  if (code >= CONTROL_MAX && code < DEL) {
    if (asciiRun(st)) return printAscii(st, text, i);
    const ch = text.charAt(i);
    print(st, st.glyphs === null ? ch : (st.glyphs[ch] ?? ch), 1);
    return i + 1;
  }
  const ch = String.fromCodePoint(code);
  if (code < CONTROL_MAX || code === DEL) control(st, ch);
  else print(st, ch, cellsAfter(glyphBefore(st), ch));
  return i + ch.length;
};

const asciiRun = (st: State): boolean => st.glyphs === null && (st.autowrap || !screen(st).wrap);

/** `talk` is where a program's questions are answered — its own input — and the colours it is told; a terminal
 *  made only to read bytes back (a replay, a test) has none and answers nothing. */
export const createTerminal = (size: Size, start: Grid | null = null, talk: Talk | null = null): Terminal => {
  const st = createState(size, start?.cells ?? null, talk);
  let pending = '';
  /** The rest of a string too long to hold is being skipped: its payload arrives in the chunks that follow. It was
   *  dropped whole instead, and the next chunk's base64 printed across the pane — every row of it (A14). */
  let skipping = false;
  /** Where the text after a string being skipped starts, or INCOMPLETE while the string goes on. An ST cut in two
   *  keeps its Escape, so the next chunk can close it. */
  const skipped = (text: string): number => {
    const end = stringEnd(text, 0);
    skipping = end === INCOMPLETE;
    if (skipping) pending = text.endsWith(ESC) ? ESC : '';
    return end;
  };
  const write = (bytes: string, inspect?: (sequence: string) => void): void => {
    const text = pending + bytes;
    pending = '';
    let i = skipping ? skipped(text) : 0;
    while (i !== INCOMPLETE && i < text.length) {
      if (text[i] !== ESC) {
        const after = plainAt(st, text, i);
        inspect?.(text.slice(i, after));
        i = after;
        continue;
      }
      const after = escapeAt(st, text, i);
      if (after === INCOMPLETE) held(text.slice(i), inspect);
      else inspect?.(text.slice(i, after));
      i = after;
    }
  };
  /** A sequence cut by the chunk's end waits for the next; one past `PENDING_MAX` is noise, or a string to skip. */
  const held = (rest: string, inspect?: (sequence: string) => void): void => {
    // Verification needs the complete protocol header even for a large split picture. Ordinary worker
    // terminals keep their existing bounded buffer and skip oversized payloads.
    if (inspect !== undefined || rest.length <= PENDING_MAX) pending = rest;
    else if (rest[1] === OSC || STRINGS.includes(rest[1] ?? '')) skipped(rest.slice(1 + 1));
  };
  return {
    get size() {
      return st.size;
    },
    write,
    // The state's size, never the birth size: a resized terminal's rows are cut at its width now (R20 review).
    grid: () => ({ ...st.size, cells: screen(st).cells.slice(0, screen(st).cells.length) }),
    scrollback: () => st.scrolled.rows(),
    retired: () => st.retired,
    resize: (size) => {
      resizeState(st, size);
    },
    cursor: () => ({ row: screen(st).row, col: screen(st).col, visible: st.cursorVisible }),
    modes: () => ({ alt: st.onAlt, paste: st.paste }),
    said: () => saidOf(st),
    ground: (ground) => {
      reground(st, ground);
    },
  };
};

/** A terminal for a program not started yet: its answers held until `answerInto` names the program's input — the
 *  terminal must exist to read the program's first bytes, and those can already ask something. */
export const talkingTerminal = (size: Size, ground: Ground): { readonly term: Terminal; readonly answerInto: (write: (bytes: string) => void) => void } => {
  let into: (bytes: string) => void = () => undefined;
  const term = createTerminal(size, null, { reply: (bytes) => { into(bytes); }, ground });
  return { term, answerInto: (write) => { into = write; } };
};

/** `bytes` applied to a screen that showed `start` (or nothing): what the terminal shows after. */
export const interpret = (bytes: string, size: Size, start: Grid | null = null): Grid => {
  const t = createTerminal(size, start);
  t.write(bytes);
  return t.grid();
};
