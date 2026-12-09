// **A crash is said, and the process ends on purpose to be started again** (scale step 0b). The daemon and the room
// holder live for days. A throw nothing caught, or a rejection nothing handled, ended either one with bun's own words
// and code 1: in the daemon's log without a stamp, so no count of crashes could read them (2026-10-20 and -21: five,
// each the relay's word after the store had closed), and from the holder nowhere at all — it is started with its output
// dropped (`workers/keeper-link.ts`). Now each is one stamped line in the daemon's log, then an exit with `CRASHED`,
// which launchd's KeepAlive, systemd's on-failure and a client's revive (`revive.ts`) all start again. It never carries
// on, as the client does (`engine/survive.ts`): the client's state is immutable, a daemon's is not, and what a throw
// left half done is not known to be whole.
import { log } from './log.js';
import { attempt, toError } from './result.js';

/** sysexits' EX_SOFTWARE: any code but 0 starts it again; this one says it was a crash. */
export const CRASHED = 70;

type Crash = 'uncaughtException' | 'unhandledRejection';
/** The process a guard stands in: this one, or a test's. */
type Seam = { readonly on: (crash: Crash, listener: (e: unknown) => void) => void; readonly exit: (code: number) => void };
const THIS_PROCESS: Seam = { on: (crash, listener) => process.on(crash, listener), exit: (code) => process.exit(code) };

/** The line a crash is said in, its stack under it: what a count of crashes reads (`crashed, exiting with 70`). */
const crashLine = (who: string, e: unknown): string => {
  const error = toError(e);
  return `${who} crashed, exiting with ${String(CRASHED)} to be started again: ${error.stack ?? error.message}`;
};

/** From here on a crash in this process is said once through `say` and ends it with `CRASHED` — said or not: a log
 *  that cannot be written must not keep a broken process alive. */
export const guardCrashes = (who: string, say: (line: string) => void = log, seam: Seam = THIS_PROCESS): void => {
  let said = false;
  const crashed = (e: unknown): void => {
    if (!said) attempt(() => { say(crashLine(who, e)); });
    said = true;
    seam.exit(CRASHED);
  };
  seam.on('uncaughtException', crashed);
  // A rejection nothing handles is the same crash by another road, as the client has it (`engine/terminal.ts`).
  seam.on('unhandledRejection', crashed);
};
