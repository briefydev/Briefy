// The vendor's own terminal, opened on a headless worker's session (P1): `^A a` opens it, Esc closes it, and in
// between the pane draws it. Kept apart from the adapter so what a terminal holds can be proved without the CLI
// under it: the opener is handed in.
//
// **What the terminal starts ends with it** (P15). Its sub-agents run inside its process and nothing relays their
// results, so every call it makes is ended when that process is — when it is closed, and when the program inside it
// exits by itself, which used to keep their units until a detach nobody had reason to press.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { cleanupHold } from './cleanup.js';
import { log } from '../core/log.js';
import type { SpawnOptions, Worker, WorkerScreen } from './adapter.js';
import { endingWith } from './subagents.js';

/** What the pane draws, and the two calls that change it: `attach` opens the vendor's terminal on this session,
 *  `detach` closes it, and in between `screen` is that terminal's. With none open there is **no picture at
 *  all**, which is what makes the pane Briefy's own rendering by construction (P1 accept 1). */
export type Attachable = { readonly screen: () => WorkerScreen | undefined; readonly attach: () => Result<WorkerScreen, string>; readonly detach: () => Promise<Result<void, string>> };

/** The terminal on `session`, spawned with these options; `onExit` is told when the program inside it has gone. */
type Opener = (o: SpawnOptions & { readonly onExit: () => void }, session: string) => Worker;

const NOT_YET = 'the vendor has not named this session yet — its terminal opens once the worker’s first turn has started';

/** `session`: the id the vendor gave this worker's session, '' until its first turn has named one. */
export const attachable = (o: SpawnOptions, at: { readonly session: () => string; readonly open: Opener }): Attachable => {
  let open: Worker | null = null;
  let calls: ReturnType<typeof endingWith> | null = null;
  let closing: Promise<Result<void, string>> | null = null;
  let failed: string | null = null;
  return {
    screen: () => open?.screen,
    attach: (): Result<WorkerScreen, string> => {
      if (failed !== null) return err(failed);
      if (closing !== null) return err('the session terminal is still closing');
      const already = open?.screen;
      if (already !== undefined) return ok(already);
      const session = at.session();
      if (session === '') return err(NOT_YET);
      // This terminal's own calls: a later terminal's are not ended by this one going.
      const mine = endingWith(o);
      calls = mine;
      const term = at.open({ ...o, forbid: mine.forbid, onExit: mine.end }, session);
      open = term;
      return term.screen === undefined ? err('the terminal did not start') : ok(term.screen);
    },
    detach: (): Promise<Result<void, string>> => {
      if (closing !== null) return closing;
      const was = open;
      if (was === null) return Promise.resolve(ok(undefined));
      closing = tryCatch(() => was.close()).then((ended) => {
        closing = null;
        if (!ended.ok) { failed = cleanupHold(ended.error); log(failed); return err(failed); }
        open = null; failed = null; calls?.end();
        return ok(undefined);
      });
      return closing;
    },
  };
};
