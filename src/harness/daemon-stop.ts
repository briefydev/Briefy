// **A stop on purpose is recorded before the daemon goes** (the first-time walk, 2026-11-28). `briefy stop --force`
// stopped the daemon, and the Briefy window still open started a new one three seconds later, saying nothing: a window
// starts a daemon that misses three knocks (`revive.ts`), which is right after a crash and wrong after a stop you asked
// for. The stop leaves a record in the home (`core/stop-mark.ts`), which every window reads when its knock finds no
// daemon: it says Briefy was stopped and starts it again only on your key (`engine/stopped.ts`). A restart is no such
// stop: `briefy restart` and the client's freshen ask with `again` and start the next daemon themselves, and an update
// leaves by `safe-update.ts leaveForUpdate` — so every window reconnects by itself, as before. A daemon killed from
// outside leaves no record, and is revived as a crash is.
import { z } from 'zod';
import { ok, type Result } from '../core/result.js';

/** Long enough for the reply to reach the socket; the signal then runs the daemon's own shutdown. */
const STOP_AFTER_MS = 150;

/** `daemon.stop`'s one word: `{ again: true }`, a stop the caller follows with a start of its own. */
const AGAIN = z.object({ again: z.literal(true) });

/** What the stop says of the open windows, for `briefy stop` to print. */
const windowsWord = (n: number): string => {
  if (n === 0) return 'the next `briefy` starts a fresh daemon';
  return `${n === 1 ? 'the open Briefy window says' : `the ${String(n)} open Briefy windows say`} it was stopped, and start${n === 1 ? 's' : ''} it again only when you press S there`;
};

/** The `daemon.stop` call: recorded first (`mark`), unless the caller starts the next daemon itself; then the daemon's
 *  own shutdown. `windows`: how many people's terminals are connected now. */
export const stopHandler = (o: { readonly mark: () => Promise<void>; readonly windows: () => number; readonly kill?: () => void }) => async (params: unknown): Promise<Result<string, string>> => {
  const again = AGAIN.safeParse(params).success;
  // On the disk before the daemon is told to go: a window's first knock after the socket closes reads it.
  if (!again) await o.mark();
  setTimeout(o.kill ?? (() => process.kill(process.pid, 'SIGTERM')), STOP_AFTER_MS);
  return ok(again ? 'stopping — the open Briefy windows reconnect to the next daemon by themselves' : `stopping — ${windowsWord(o.windows())}`);
};
