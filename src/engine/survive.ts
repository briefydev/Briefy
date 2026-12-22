// **A bug in the client is said and survived** (task row 117, the owner 2026-10-10: "Are we handling every error out
// of the box"). Any throw nothing caught — in a frame, a key, an event — used to hand the terminal back with a raw stack
// and end the client: one bad frame and the whole screen was gone. The state is immutable (`session.ts` reduces into a
// new state), so a throw leaves the last good state as it was and the client can go on from it.
//
// So a bug is written to `client.log` with its stack, said once as a failure on its glass card, and the client goes
// on. One that keeps coming — a frame that throws every time it is drawn would say nothing but bugs — closes the
// screen in words after `BUGS.closing` inside `BUGS.windowMs`: your agents run on in the daemon, and
// `briefy` opens the screen again.
import { homedir } from 'node:os';
import { paths } from '../core/paths.js';
import { attempt } from '../core/result.js';
import { logClient, unappliedLine } from '../core/stalls.js';
import { BUG } from '../harness/fault.js';
import { FAILED, type Tell } from '../ui/live.js';
import { stackOf } from './terminal.js';
import { onUnread } from '../core/schema.js';

/** How many bugs, how fast, close the screen: a frame that throws every time it is drawn would say nothing but bugs. */
export const BUGS = { closing: 3, windowMs: 10_000 } as const;
const SECOND_MS = 1000;

const where = (): string => paths.clientLog.replace(homedir(), '~');
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The words the screen closes with, said in the shell it hands back. */
const parting = (): string =>
  [`✕ Briefy closed its screen: it hit ${String(BUGS.closing)} bugs in ${String(BUGS.windowMs / SECOND_MS)} seconds.`, '  Your agents keep running — type `briefy` to open it again.', `  The details are in ${where()}`].join('\n');

/** A throw in the handler of one event from the daemon: that event's, by its type (S208) — a bare `bug` line never
 *  said which update the screen had missed. */
export class Unapplied extends Error {
  declare readonly type: string;
  constructor(type: string, cause: unknown) {
    super(`${type}: ${messageOf(cause)}`, { cause });
    this.type = type;
  }
}

const indented = (e: unknown): string => stackOf(e).replace(/\n/gu, '\n  ');

/** One line in the client's log, its stack under it: what a person pastes when something broke — an update not
 *  applied under its type (`core/stalls.ts unappliedLine`), anything else a `bug`. Never `stall`, so the doctor's
 *  count of stalls (`core/stalls.ts`) does not read it. */
const logged = (at: number, e: unknown): void => {
  logClient(e instanceof Unapplied ? unappliedLine(at, e.type, indented(e.cause)) : `${new Date(at).toISOString()} bug ${indented(e)}`);
};

/** One event, one key: run alone, so a bug in it is that one's and never the batch's. The bug is thrown again on its
 *  own turn of the loop, where the terminal hands it to `survive` like any other — one road for every bug. */
export const alone = (run: () => void, later: (bug: () => void) => void = nextTurn): void => {
  const ran = attempt(run);
  if (!ran.ok) {
    later(() => {
      throw ran.error;
    });
  }
};
const nextTurn = (bug: () => void): void => {
  setImmediate(bug);
};

/** One event from the daemon, run `alone`: a throw in it is handed on as that event's (`Unapplied`), so the log line
 *  and the card both say which update was not applied (S208). */
export const applied = (e: { readonly type: string }, run: () => void, later: (bug: () => void) => void = nextTurn): void => {
  alone(() => {
    const ran = attempt(run);
    if (!ran.ok) throw new Unapplied(e.type, ran.error);
  }, later);
};

/** What the corner says of what this window was sent and has no reader for (`core/schema.ts unreadTotal`). */
export const cannotShow = (n: number): string => `${String(n)} item${n === 1 ? '' : 's'} this version cannot show — this window is older than its daemon; run briefy again for the new one`;

/** The listener the terminal hands an uncaught bug to (`terminal.ts onCrash`): null while the client goes on. What the
 *  window could not read at all is said here too, as its count moves: left out silently, it was never missed. */
export const survive = (say: Tell, now: () => number = Date.now): ((e: unknown) => string | null) => {
  let seen: readonly number[] = [];
  onUnread((n) => { if (n > 0) say(cannotShow(n)); });
  return (e) => {
    const at = now();
    logged(at, e);
    seen = [...seen.filter((t) => at - t < BUGS.windowMs), at];
    if (seen.length >= BUGS.closing) return parting();
    say(`${BUG.client}: ${messageOf(e)}`, '', FAILED);
    return null;
  };
};
