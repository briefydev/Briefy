// The kitty keyboard protocol, the terminal's half (rooms P1a, task row 2: honest keys). A program asks its
// terminal which keyboard flags are in force (`CSI ? u`) and pushes, pops and sets its own (`CSI > f u`,
// `CSI < n u`, `CSI = f ; m u`). A terminal that answers is one it can tell Esc, Shift+Enter and Ctrl+C from as
// keys — never as a byte that also starts an escape, or a return that also submits. Both agent CLIs speak it: one
// pushes its flags whatever the terminal says, the other only once the terminal answers the query. Briefy's never
// did, so Shift+Enter submitted and Esc waited out the CLI's own 50 ms escape timer (rooms reference, terminal
// A4–A6: a raw ESC closed a menu in 56 ms, `CSI 27 u` in 3). xterm's terminal does not speak it, so this is kept
// beside it, on its parser.
//
// This terminal keeps the first flag, "disambiguate escape codes", and says so when asked: a flag it does not keep
// is dropped from a push, which is how the protocol's progressive enhancement lets a terminal say "not this one".
// Each screen keeps its own stack, as the protocol asks; the keys it then sends are encoded in `ui/key-bytes.ts`.
import type { Terminal as XTerm } from '@xterm/headless';

/** Esc, Alt+key, Ctrl+key and a modified Enter, Tab or Backspace, sent as `CSI … u` (the protocol's 0b1). */
export const DISAMBIGUATE = 1;
const KEPT = DISAMBIGUATE;
/** How deep a screen's stack goes; a push past it lets the oldest entry go, as the protocol asks. */
const DEPTH = 16;
/** `CSI = flags ; mode u`: the flags replace what is in force, are added to it, or are taken from it. */
const REPLACE = 1;
const ADD = 2;
const TAKE = 3;

type Params = readonly (number | readonly number[])[];
const nth = (p: Params, at: number): number => {
  const n = p[at];
  return typeof n === 'number' ? n : 0;
};

/** `CSI = flags ; mode u`, on the top of the stack — or as its first entry, when nothing was pushed yet. */
const set = (stack: number[], flags: number, mode: number): void => {
  const top = stack.at(-1) ?? 0;
  const next = (mode === ADD ? top | flags : mode === TAKE ? top & ~flags : flags) & KEPT;
  if (stack.length === 0) stack.push(next);
  else stack[stack.length - 1] = next;
};

/** The flags in force on the screen the program is drawing, and a full reset's clean slate. */
type Keys = { readonly flags: () => number; readonly reset: () => void };

/** A program's push, pop, set and query of its keyboard flags, on `term`; the answer to a query goes to `reply`. */
export const keyStacks = (term: XTerm, reply: (bytes: string) => void): Keys => {
  let main: number[] = [];
  let alt: number[] = [];
  const stack = (): number[] => (term.buffer.active.type === 'alternate' ? alt : main);
  const flags = (): number => stack().at(-1) ?? 0;
  // A fresh screen keeps no flags a program pushed on the last one.
  term.buffer.onBufferChange((b) => {
    if (b.type === 'alternate') alt = [];
  });
  const { parser } = term;
  parser.registerCsiHandler({ prefix: '>', final: 'u' }, (p) => {
    const s = stack();
    s.push(nth(p, 0) & KEPT);
    if (s.length > DEPTH) s.shift();
    return true;
  });
  parser.registerCsiHandler({ prefix: '<', final: 'u' }, (p) => {
    const s = stack();
    s.splice(Math.max(0, s.length - Math.max(1, nth(p, 0))));
    return true;
  });
  parser.registerCsiHandler({ prefix: '=', final: 'u' }, (p) => {
    set(stack(), nth(p, 0), nth(p, 1) || REPLACE);
    return true;
  });
  parser.registerCsiHandler({ prefix: '?', final: 'u' }, () => {
    reply(`\u001b[?${String(flags())}u`);
    return true;
  });
  return {
    flags,
    reset: () => {
      main = [];
      alt = [];
    },
  };
};
