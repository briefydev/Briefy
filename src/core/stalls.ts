// The shape of a stall, said once (2026-09-16). The owner's words were "sometimes it's stopped, not scrolling,
// it's very difficult to use" — and nothing in the client kept a trace of *what* had stopped, so every such
// moment was a memory rather than a measurement (R21). The detector in `engine/stalls.ts` writes one of these
// lines into `<home>/client.log` the moment the loop's drift, an input's frame or a call to the daemon crosses
// its ceiling (`UI.lagMs` · `UI.inputPaintMs` · `UI.rpcMs`), and `briefy doctor` counts them back. Both ends
// read this file, so the line a person pastes and the line the doctor parses are one shape.
import { appendFileSync } from 'node:fs';
import { heldWords } from './held-by.js';
import { paths } from './paths.js';
import { attempt } from './result.js';

/** One line appended to `client.log`, the way the daemon's own log is a file its lines are appended to: a stall, a
 *  bug, an update the client could not apply. What it says has already happened by the time this runs, so the
 *  write is synchronous and in order; and a home that cannot take the line is not a second problem to raise — the
 *  screen is the thing being looked at. */
export const logClient = (line: string): void => {
  attempt(() => {
    appendFileSync(paths.clientLog, `${line}\n`);
  });
};

/** What an unapplied line names where the event's type could not be read off it at all (S208). */
export const UNKNOWN_TYPE = '(unknown type)';

/** An update from the daemon the client could not apply — not JSON, a type or shape it does not read, or a handler
 *  that threw on it (S208): its type, and why. Never `stall`, so the doctor's count does not read it. */
export const unappliedLine = (at: number, type: string, why: string): string => `${new Date(at).toISOString()} unapplied ${type} · ${why}`;

/** The crew on screen found to differ from the daemon's board, and what differed (S208). */
export const driftLine = (at: number, what: string): string => `${new Date(at).toISOString()} drift board.list · ${what}`;

/** One stall: what was slow (`lag`, `input→paint`, or `rpc <method>`), how long, and the context every line
 *  carries so the reader can tell a slow paint from a slow daemon — the last input with its age, every call
 *  still awaiting an answer with how long it has waited, and how the last frame's time was spent. */
export type Stall = {
  readonly kind: string;
  readonly ms: number;
  /** `key "x" 245ms ago`, or `''` when nothing has been typed since the client opened. */
  readonly input: string;
  /** `task.hunks 180ms`, one per call in flight, oldest first. */
  readonly pending: readonly string[];
  readonly frame: { readonly plan: number; readonly paint: number; readonly write: number };
  /** A lag's own: the code that held the loop (`core/held-by.ts`), commonest stacks first; none where no script ran. */
  readonly by?: readonly string[];
};

const whole = (ms: number): string => `${String(Math.round(ms))}ms`;
const NONE = 'none';

/** The line as it lands in the log: a timestamp, then the stall, then its context, each part set off by ` · `. */
export const stallLine = (at: number, s: Stall): string =>
  `${new Date(at).toISOString()} stall ${s.kind} ${whole(s.ms)} · last input ${s.input === '' ? NONE : s.input} · pending rpc ${s.pending.length === 0 ? NONE : s.pending.join(', ')} · frame plan ${whole(s.frame.plan)} paint ${whole(s.frame.paint)} write ${whole(s.frame.write)}${s.by === undefined ? '' : ` · held by ${heldWords(s.by)}`}`;

/** A stall line opens with its ISO timestamp and the word; anything else in the file is not counted. */
const STAMPED = /^(\S+Z) stall /u;

/** How many stall lines were written at or after `since` — the doctor's "N in the last hour". Malformed lines
 *  and a timestamp that does not parse count for nothing rather than for a stall. */
export const countStalls = (text: string, o: { readonly since: number }): number =>
  text.split('\n').filter((line) => {
    const stamp = STAMPED.exec(line)?.[1];
    return stamp !== undefined && Date.parse(stamp) >= o.since;
  }).length;

/** The window the doctor counts over: an hour, which is what a person means by "it was stalling just now". */
export const STALL_WINDOW_MS = 3_600_000;
