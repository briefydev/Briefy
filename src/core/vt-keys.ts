// The kitty keyboard protocol, the terminal's half (rooms P1a, task row 2: honest keys). A program asks its
// terminal which keyboard flags are in force (`CSI ? u`) and pushes, pops and sets its own (`CSI > f u`,
// `CSI < n u`, `CSI = f ; m u`). A terminal that answers is one it can tell Esc, Shift+Enter and Ctrl+C from as
// keys — never as a byte that also starts an escape, or a return that also submits. Both agent CLIs speak it: one
// pushes its flags whatever the terminal says, the other only once the terminal answers the query. Briefy's never
// did, so Shift+Enter submitted and Esc waited out the CLI's own 50 ms escape timer (rooms reference, terminal
// A4–A6: a raw ESC closed a menu in 56 ms, `CSI 27 u` in 3).
//
// This terminal keeps the first flag, "disambiguate escape codes", and says so when asked: a flag it does not keep
// is dropped from a push, which is how the protocol's progressive enhancement lets a terminal say "not this one".
// Each screen keeps its own stack, as the protocol asks; the keys it then sends are encoded in `ui/key-bytes.ts`.
import type { State } from './vt-state.js';

/** Esc, Alt+key, Ctrl+key and a modified Enter, Tab or Backspace, sent as `CSI … u` (the protocol's 0b1). */
export const DISAMBIGUATE = 1;
const KEPT = DISAMBIGUATE;
/** How deep a screen's stack goes; a push past it lets the oldest entry go, as the protocol asks. */
const DEPTH = 16;
/** `CSI = flags ; mode u`: the flags replace what is in force, are added to it, or are taken from it. */
const REPLACE = 1;
const ADD = 2;
const TAKE = 3;

const stackOf = (st: State): number[] => (st.onAlt ? st.keys.alt : st.keys.main);

/** The flags in force on the screen the program is drawing: none until it pushes some. */
export const keyFlags = (st: State): number => stackOf(st).at(-1) ?? 0;

/** `CSI = flags ; mode u`, on the top of the stack — or as its first entry, when nothing was pushed yet. */
const set = (stack: number[], flags: number, mode: number): void => {
  const top = stack.at(-1) ?? 0;
  const next = (mode === ADD ? top | flags : mode === TAKE ? top & ~flags : flags) & KEPT;
  if (stack.length === 0) stack.push(next);
  else stack[stack.length - 1] = next;
};

/** A program's push, pop or set of its keyboard flags; false for any other `CSI … u`. `body` is everything
 *  between `ESC [` and the `u`. */
export const keyboard = (st: State, body: string): boolean => {
  const [first = '', second = ''] = body.slice(1).split(';');
  const n = Number(first) || 0;
  const stack = stackOf(st);
  if (body.startsWith('>')) {
    stack.push(n & KEPT);
    if (stack.length > DEPTH) stack.shift();
  } else if (body.startsWith('<')) stack.splice(Math.max(0, stack.length - Math.max(1, n)));
  else if (body.startsWith('=')) set(stack, n, Number(second) || REPLACE);
  else return false;
  return true;
};
