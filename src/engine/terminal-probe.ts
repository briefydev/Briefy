// `briefy doctor`'s terminal row (T21, 2026-09-17): what this terminal **answers**, not what the environment
// says about it. The scroll fluctuated on the owner's terminal and nobody could say whether that terminal kept
// frames back until whole (DEC 2026), spoke the kitty keyboard protocol, or took a pointer shape (OSC 22) —
// three questions the client asks on its way in (`terminal.ts`) and never reports. Asked here in raw mode for
// a fraction of a second, read by the client's own decoder (`input.ts`), and said in one line, so the first
// question about a fluctuation is answered by the tool before anyone guesses (R21).
import { ASK_KITTY, ASK_POINTER, ASK_SYNC, rawRead, type TermIo } from './terminal.js';
import { createDecoder } from './input.js';
import type { Caps } from '../ui/caps.js';

/** How long the terminal is given to answer: local terminals answer inside a few milliseconds; a slow hop over
 *  ssh needs more, and a terminal that never answers is what the wait is for. */
const PROBE_MS = 400;

/** What each query came back with: the terminal's own text, or nothing. */
export type Answers = { readonly sync: string | null; readonly kitty: string | null; readonly pointer: string | null };

const SYNC = /^\u001b\[\?2026;(\d+)\$y$/u;
const KITTY = /^\u001b\[\?(\d+)u$/u;
const POINTER = /^\u001b\]22;([^\u0007\u001b]*)(?:\u0007|\u001b\\)$/u;
const NONE: Answers = { sync: null, kitty: null, pointer: null };

/** The three answers read out of the terminal's replies, whatever else it sent. */
export const answersOf = (replies: readonly string[]): Answers =>
  replies.reduce<Answers>((a, text) => {
    const sync = SYNC.exec(text)?.[1];
    const kitty = KITTY.exec(text)?.[1];
    const pointer = POINTER.exec(text)?.[1];
    return { sync: sync ?? a.sync, kitty: kitty ?? a.kitty, pointer: pointer ?? a.pointer };
  }, NONE);

const answered = (a: Answers): boolean => a.sync !== null && a.kitty !== null && a.pointer !== null;

/** DECRPM's own values for mode 2026: 0 not recognised, 1 set, 2 reset, 3 permanently set, 4 permanently reset.
 *  Anything but 0 means the terminal knows the mode — which is what the painter's `sync` reads (`paint.ts`). */
const MODE_UNKNOWN = '0';
/** What a terminal without synchronized output does with a frame: draws it as the bytes land, so a scroll
 *  that rewrites a pane can show half the old frame under half the new one for a moment (T21: Terminal.app). */
const TEARS = 'frames are drawn as they arrive, so a fast scroll can tear';

/** The three answers as one line a person reads: each query, what came back, and what that means here. */
export const answersLine = (a: Answers, caps: Pick<Caps, 'pointer'>): string => {
  const sync = a.sync === null ? `no answer (${TEARS})` : a.sync === MODE_UNKNOWN ? `answered 0 (not known: ${TEARS})` : `answered ${a.sync} (frames are kept back until whole)`;
  const kitty = a.kitty === null ? 'no answer' : `answered flags ${a.kitty}`;
  const pointer = a.pointer === null ? (caps.pointer ? 'no answer, but named by the environment (shapes are sent)' : 'no answer (no shapes are sent)') : `answered ${JSON.stringify(a.pointer)} (shapes are sent)`;
  return `DEC 2026: ${sync} · kitty keyboard: ${kitty} · OSC 22 pointer: ${pointer}`;
};

/** Ask the terminal on the other end of `io`, in raw mode, and read what it answers — or null where there is
 *  no terminal to ask (a pipe, CI), so the doctor never waits on a stream nobody is behind. Every byte that
 *  arrives while the question is open is consumed: a reply that landed in the shell afterwards would be typed. */
export const probeTerminal = (io: { readonly stdin: TermIo['stdin']; readonly stdout: TermIo['stdout'] & { readonly isTTY?: boolean } }, o: { readonly waitMs?: number } = {}): Promise<Answers | null> => {
  if (io.stdin.isTTY !== true || io.stdout.isTTY !== true) return Promise.resolve(null);
  return new Promise((resolve) => {
    const decoder = createDecoder();
    const replies: string[] = [];
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      release();
      resolve(answersOf(replies));
    };
    const timer = setTimeout(finish, o.waitMs ?? PROBE_MS);
    const release = rawRead(io.stdin, (text) => {
      for (const i of decoder.feed(text)) if (i.kind === 'reply') replies.push(i.text);
      if (answered(answersOf(replies))) finish();
    });
    io.stdout.write(`${ASK_SYNC}${ASK_KITTY}${ASK_POINTER}`);
  });
};
