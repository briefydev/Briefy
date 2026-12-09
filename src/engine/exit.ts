// `✕ exit` on the tab strip (2026-10-05): Briefy stopped whole, in one press. The owner: "clicking on which user force
// quits entire briefy at once". `^C ^C` leaves Briefy with its agents running on in the daemon (`parting.ts`); this asks
// the daemon to go as well — every agent's CLI ends with its session kept, to open again on it with the next `briefy`,
// and Briefy's own workers pause where they stand, resumable — then the screen is yours. A daemon that does not answer
// is never waited on.
import { sleep } from '../core/time.js';
import type { Client } from '../ui/client.js';
import type { Say } from './say.js';

/** How long the press waits on the daemon's answer before it quits regardless. */
const EXIT_WAIT_MS = 1500;

export const createExit = (o: { readonly client: Pick<Client, 'call'>; readonly say: Say; readonly quit: () => void }): { readonly exit: () => void; /** The daemon answered the stop: the parting says nothing runs on. */ readonly stopped: () => boolean } => {
  let stopped = false;
  const exit = (): void => {
    o.say('stopping briefy and every agent in it…');
    void Promise.race([o.client.call('daemon.stop'), sleep(EXIT_WAIT_MS)]).then((r) => {
      stopped = r?.ok === true;
      o.quit();
    });
  };
  return { exit, stopped: () => stopped };
};
