// A daemon left over from before a pull answers with yesterday's code and yesterday's bugs, and nothing on
// screen says so: a fix that was pulled seems not to exist. The client compares the daemon's build stamp with its own;
// an older daemon with nothing running is stopped and a fresh one started — the developer never learns the pid file
// exists. With agents at work it asks the daemon to restart itself at their next safe point (`harness/safe-update.ts`)
// — and an open client starts the newer daemon as it goes.
import type { BoardRow } from './core/rpc.js';
import type { Result } from './core/result.js';
import type { Env } from './ui/caps.js';
import { buildStamp, newerDaemon } from './harness/install.js';
import { askToStop, heldTasks, holdsWork, socketGone, timersDueSoon } from './stop.js';
import type { Client } from './ui/client.js';

/** The development loop restarts the client on every save (plan.md §23.3), and a save under `src/ui` changes
 *  nothing the daemon runs: stopping and starting it costs a second the client's own start does not (measured
 *  1724 ms against 586 ms, 2026-09-06). The loop sets this only when every file changed since the daemon
 *  started is the client's own — a harness, core, memory or worker edit never sets it, so the daemon is
 *  replaced exactly as before and no screen is ever drawn by a daemon running code you have already changed. */
const KEEP_DAEMON = 'BRIEFY_DEV_KEEP_DAEMON';
const keepsDaemon = (env: Env): boolean => (env[KEEP_DAEMON] ?? '') !== '';

const BUSY = new Set(['running', 'verifying']);

export type Freshened = { readonly client: Client; readonly restarted: boolean; readonly note: string | null };

/** The daemon left as it is: this build's own, kept by the development loop, or newer than this copy. */
const kept = (o: { readonly client: Client; readonly build: string | undefined; readonly env: Env }): Freshened | null => {
  if (o.build === buildStamp() || keepsDaemon(o.env)) return { client: o.client, restarted: false, note: null };
  return o.build !== undefined && newerDaemon(o.build, buildStamp()) ? { client: o.client, restarted: false, note: 'briefy was updated since this window opened: run briefy again for the new one' } : null;
};

export const freshen = async (o: { readonly client: Client; readonly build: string | undefined; readonly board: readonly BoardRow[]; readonly env: Env; readonly start: () => Promise<Result<Client, string>> }): Promise<Freshened> => {
  const stays = kept(o);
  if (stays !== null) return stays;
  // A restart now would close the chat a reminder runs in: the old daemon stays until it has run.
  const soon = await timersDueSoon(o.client);
  if (soon.length > 0) return { client: o.client, restarted: false, note: `a newer briefy is installed, but a chat reminder is due at ${soon.map((t) => t.when).join(', ')}: run briefy again after it` };
  // Busy in any repo the daemon serves, not only the one this client attached: on 2026-10-15 a client opened in
  // `dev/ao`, whose board had nothing running, judged daemon 51483 idle and stopped it while it ran 3 workers for
  // another repo, and the daemon it started swept them (S127). Only the daemon's answer of no held task proves it
  // idle (`stop.ts heldTasks`): one that failed or could not be read keeps it running, as a busy one does.
  if (o.board.some((r) => BUSY.has(r.state)) || holdsWork(await heldTasks(o.client))) {
    // A daemon too old to know `daemon.update` leaves its agents to finish, as before.
    const later = await o.client.call('daemon.update');
    const said = later.ok && typeof later.value === 'string' ? later.value : null;
    return { client: o.client, restarted: false, note: said === null ? 'a newer briefy is installed, but tasks are running on the old daemon — run briefy again when they finish and it restarts itself' : `a newer briefy is installed: ${said}` };
  }
  // A daemon too old to know `daemon.stop` is exactly the daemon this exists for: `askToStop` signals it by its pid.
  // It starts the next daemon itself, so every other open window reconnects to it by itself (`again`).
  const asked = await askToStop(o.client, { again: true });
  if (!asked.ok) return { client: o.client, restarted: false, note: `a newer briefy is installed, but ${asked.error}` };
  o.client.close();
  await socketGone();
  const again = await o.start();
  if (!again.ok) throw new Error(again.error);
  return { client: again.value, restarted: true, note: 'the daemon was running an older build — restarted' };
};
