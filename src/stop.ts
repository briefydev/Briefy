// `briefy stop` and `briefy restart` (M15, the launch audit 2026-09-14): there was no way to stop the daemon but
// `kill`, and the answer to "no model" was to export a key "before starting the daemon" — which the first `briefy`
// had already started. Stopping asks the daemon on this home's socket to go (`daemon.stop`), the same call the
// client makes when it finds an older build (`freshen.ts`); nothing here ever signals a pid it has not proved is
// a daemon of ours, and a daemon holding work is left alone unless asked twice.
import { readFile } from 'node:fs/promises';
import { homeUnusable, paths, socketAnswers } from './core/paths.js';
import { err, ok, type Result } from './core/result.js';
import { markStopped } from './core/stop-mark.js';
import { heldResult, reposResult, UNKNOWN_METHOD, type HeldTask } from './core/rpc.js';
import { holdsAt, timersResult, type PendingTimer } from './core/chat-timers.js';
import { sleep } from './core/time.js';
import { isOurDaemon } from './pid.js';
import { HELD_FOR_CARD } from './harness/safe-update.js';
import { stopKeeper } from './workers/keeper-identity.js';
import { connect, type Client } from './ui/client.js';
import { busyNote } from './stop-note.js';

const POLL_MS = 150;
const POLLS = 40;
const MS_PER_S = 1000;

/** Asks the daemon to stop, and signals it by its pid file only when it is too old to know how — and only when that
 *  pid is a daemon of ours. `again`: the caller starts the next daemon itself (`briefy restart`, `freshen.ts`), so no
 *  record of a stop on purpose is left and the open windows reconnect by themselves (`harness/daemon-stop.ts`); a daemon
 *  that is signalled left none itself, so it is left here. What the daemon said of the open windows ('' where it was
 *  signalled), or why it could not be asked. */
export const askToStop = async (client: Client, o: { readonly again: boolean }): Promise<Result<string, string>> => {
  const said = await client.call('daemon.stop', o.again ? { again: true } : undefined);
  if (said.ok) return ok(typeof said.value === 'string' ? said.value.replace(/^stopping — /u, '') : '');
  const pid = Number((await readFile(paths.pid, 'utf8').catch(() => '')).trim());
  if (!Number.isInteger(pid) || pid <= 0 || !isOurDaemon(pid)) return err(`the daemon did not stop (${said.error}), and ${paths.pid} names no daemon to signal`);
  try {
    if (!o.again) await markStopped();
    process.kill(pid, 'SIGTERM');
    return ok('');
  } catch (e) {
    return err(`the daemon did not stop (${e instanceof Error ? e.message : said.error})`);
  }
};

/** Whether the socket stopped answering within the daemon's own shutdown time — or within `polls` looks. */
export const socketGone = async (polls = POLLS): Promise<boolean> => {
  for (let i = 0; i < polls; i += 1) {
    if (!(await socketAnswers(paths.socket)).answering) return true;
    await sleep(POLL_MS);
  }
  return false;
};

/** What a stop would cut, across every repo this daemon serves: each task holding a worker or a program, named by the
 *  daemon itself (`daemon.held`, `harness/held-work.ts`) — and for a daemon too old to name them, its board's `running`
 *  and `needs you` lanes counted, as every daemon was asked before. Rows are not workers: the lanes counted an agent tab
 *  closed for days, whose resume had failed, as "1 task is running" and named none (the first-time walk, 2026-11-28). */
export type Held = { readonly count: number; readonly named: readonly HeldTask[] };

/** Lanes counted, from a daemon before `daemon.held`. */
const counted = async (client: Client): Promise<Held | null> => {
  const answer = await client.call('repos.list');
  const repos = reposResult.safeParse(answer.ok ? answer.value : null);
  return repos.success ? { count: repos.data.reduce((n, r) => n + (r.counts['running'] ?? 0) + (r.counts['needs you'] ?? 0), 0), named: [] } : null;
};

/** The client's freshen asks it too (`freshen.ts`). Null when the daemon answered nothing readable: a daemon too slow or
 *  too old to say is not an idle one, and 0 then let freshen stop a daemon still running workers (S127). */
export const heldTasks = async (client: Client): Promise<Held | null> => {
  const answer = await client.call('daemon.held');
  if (!answer.ok && answer.error.startsWith(UNKNOWN_METHOD)) return counted(client);
  const named = heldResult.safeParse(answer.ok ? answer.value : null);
  return named.success ? { count: named.data.length, named: named.data } : null;
};

/** Whether a stop now could cut work: held tasks, or a daemon that did not say. */
export const holdsWork = (held: Held | null): boolean => held === null || held.count > 0;

/** Whether a task may still hold a worker on this home's daemon: what a plain `restart` waits on (task row 128). */
const busyNow = async (): Promise<boolean> => {
  const client = await connect(paths.socket);
  if (!client.ok) return false;
  const held = await heldTasks(client.value);
  client.value.close();
  return holdsWork(held);
};

/** Where the daemon stands after a stop, and what it said of the open windows as it went. */
type Stopped = { readonly how: 'stopped' | 'not running'; readonly windows: string; readonly timers?: string };
const NOT_RUNNING: Stopped = { how: 'not running', windows: '' };

/** The chats' reminders still to come, as the daemon says them; none from a daemon too old to say. */
const timersOf = async (client: Client): Promise<readonly PendingTimer[]> => {
  const answer = await client.call('daemon.timers');
  const read = timersResult.safeParse(answer.ok ? answer.value : null);
  return read.success ? read.data : [];
};

/** **The one-shots an update now would keep from running**: due within the hour, or a few minutes late. */
export const timersDueSoon = async (client: Client): Promise<readonly PendingTimer[]> =>
  (await timersOf(client)).filter((t) => holdsAt(t.due, Date.now()));

/** **The chats' reminders still to come**, named as the daemon stops and never a reason not to: '' where none is, or a
 *  daemon too old to say. */
const timersSaid = async (client: Client): Promise<string> => {
  const timers = await timersOf(client);
  if (timers.length === 0) return '';
  const named = timers.map((t) => `the reminder “${t.prompt}” (${t.when}, ${t.repo})`).join('; ');
  return `set in the chat: ${named} — they go on when the chat runs again, if its CLI keeps them`;
};

/** Idempotent: no daemon on this home's socket is already the state asked for. */
const stopDaemon = async (o: { readonly force: boolean; readonly again: boolean }): Promise<Result<Stopped, string>> => {
  const unusable = homeUnusable(paths.home);
  if (unusable !== '') return err(unusable);
  const client = await connect(paths.socket);
  if (!client.ok) return ok(NOT_RUNNING);
  const held = o.force ? null : await heldTasks(client.value);
  const timers = await timersSaid(client.value);
  const asked = !o.force && holdsWork(held) ? err(busyNote(held, Date.now())) : await askToStop(client.value, o);
  client.value.close();
  if (!asked.ok) return asked;
  return (await socketGone()) ? ok({ how: 'stopped', windows: asked.value, timers }) : err(`asked the daemon to stop, and ${paths.socket} still answers ${String((POLLS * POLL_MS) / MS_PER_S)} s later — its pid is in ${paths.pid}`);
};

/** How long `briefy restart` waits for the agents to reach a safe point: a worker's turn can be long. */
const SAFE_POLLS = 12_000;

/** **`briefy restart` while agents work** (task row 128): the daemon restarts at their next safe point — each task paused
 *  at its checkpoint goes on by itself after, and a room comes back on its session — never cut mid-step. */
const restartWhenSafe = async (o: { readonly told: (line: string) => void; readonly ifNoCard: boolean }): Promise<Result<Stopped, string>> => {
  const client = await connect(paths.socket);
  if (!client.ok) return ok(NOT_RUNNING);
  const later = await client.value.call('daemon.update', { ifNoCard: o.ifNoCard });
  client.value.close();
  if (!later.ok) return err(`the daemon is too old to restart at a safe point (${later.error}) — \`briefy restart --force\` restarts it anyway`);
  if (typeof later.value === 'string' && later.value.startsWith(HELD_FOR_CARD)) return err(later.value);
  o.told(`waiting for every agent to be between turns: ${typeof later.value === 'string' ? later.value : ''}`);
  return (await socketGone(SAFE_POLLS)) ? ok({ how: 'stopped', windows: '' }) : err('the agents were still mid-turn after half an hour — `briefy restart --force` restarts it anyway');
};

/** What closed sessions left running: names that could not be read are said to be missing. */
const leftNote = (names: readonly string[]): string =>
  `closed sessions left ${names.length === 0 ? 'programs, their names not read,' : names.join(', ')} running: a push by one of them is refused while Briefy is stopped and asked about again once Briefy is open (\`briefy stop --force\` ends that)`;

/** Stop the independent holder too, including after a daemon crash left no daemon to ask. */
const stopRooms = async (o: { readonly force: boolean; readonly stopped: Stopped }): Promise<Result<string, string>> => {
  const held = await stopKeeper({ force: o.force });
  if (!held.ok) return held;
  const daemon = o.stopped.how === 'stopped' ? `stopped the daemon on ${paths.socket}` : `no daemon is running on ${paths.socket}`;
  const rooms = `${daemon}${held.value.ended ? ' · closed its resident rooms' : ''}${held.value.left === null ? '' : ` · ${leftNote(held.value.left)}`}`;
  return ok([rooms, o.stopped.windows, o.stopped.timers ?? ''].filter((part) => part !== '').join(' — '));
};

/** `briefy stop` and `briefy restart`, with what each prints; the start is the client's own (`cli.ts`). */
/** `ifNoCard` (`briefy restart --if-no-card`, the merge queue's): always through the daemon's safe point, and refused while
 *  a card waits on you (`safe-update.ts HELD_FOR_CARD`). */
export const stopCommand = async (o: { readonly verb: 'stop' | 'restart'; readonly force: boolean; readonly ifNoCard?: boolean; readonly start: () => Promise<Result<Client, string>>; readonly told?: (line: string) => void }): Promise<Result<string, string>> => {
  const ifNoCard = o.ifNoCard === true;
  const safely = o.verb === 'restart' && !o.force && (ifNoCard || (await busyNow()));
  const stopped = safely ? await restartWhenSafe({ told: o.told ?? (() => undefined), ifNoCard }) : await stopDaemon({ force: o.force, again: o.verb === 'restart' });
  if (!stopped.ok) return stopped;
  if (o.verb === 'stop') return stopRooms({ force: o.force, stopped: stopped.value });
  const started = await o.start();
  if (!started.ok) return started;
  started.value.close();
  return ok(`${stopped.value.how === 'stopped' ? 'restarted' : 'started'} — a fresh daemon answers on ${paths.socket}`);
};
