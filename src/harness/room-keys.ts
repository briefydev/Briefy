// Every masked login in use, and a way to cut one (keyless rooms, task row 26, P5). `/room keys` lists each room's and
// headless worker's lease — the API its login reaches, where that login comes from, its calls and the ones refused —
// names, paths and counts, never a value; `/room keys <task>` adds each path it called. `/room revoke <task|all>` cuts
// one: its next call is refused, and its CLI says so in its own words. Opening the room again gives it a new one.
import type { TaskRow } from '../memory/store-tasks.js';
import { shortClock } from '../ui/paint/units.js';
import { everyLease, revokeLeases } from '../workers/egress-link.js';
import { type Lease } from '../workers/login-mask.js';

/** The task a lease is for, by its worker: `#110`, or a worker with no task on this board — a warm one, or another
 *  repo's. */
const taskOf = (rows: readonly TaskRow[], who: string): string => {
  const row = rows.find((r) => r.workerId === who);
  return row === undefined ? 'a worker not on this board' : `#${row.id}`;
};

/** A lease as one line: whose, the API, where its login comes from, its calls and refusals, its last call. */
const lineOf = (lease: Lease, task: string, now: number): string => {
  const refused = lease.blocked === 0 ? '0 refused' : `${String(lease.blocked)} refused: ${lease.refused.join(', ')}`;
  const unsigned = lease.unsigned === 0 ? '' : ` · ${String(lease.unsigned)} with no login to carry them`;
  const last = lease.last === 0 ? 'no call yet' : `last ${shortClock(now - lease.last)} ago`;
  return `  ${task} · ${lease.host} · ${lease.source} · ${String(lease.calls)} calls · ${refused}${unsigned} · ${last}`;
};

/** `/room keys [task]`: every masked login in use, or one task's with each path it called. */
export const keysSaid = (leases: readonly Lease[], rows: readonly TaskRow[], o: { readonly task: string; readonly now: number }): string => {
  const shown = o.task === '' ? leases : leases.filter((l) => taskOf(rows, l.who) === `#${o.task}`);
  if (shown.length === 0) return o.task === '' ? 'no masked login in use — an agent or a worker holds one while it runs' : `#${o.task} holds no masked login`;
  const lines = shown.map((l) => lineOf(l, taskOf(rows, l.who), o.now));
  const paths = o.task === '' ? [] : shown.flatMap((l) => l.paths.map(([path, n]) => `    ${path} × ${String(n)}`));
  return ['agent keys in use — names and counts, never a value:', ...lines, ...paths, '/drive revoke <task|all> cuts one: its next call is refused'].join('\n');
};

/** `/room revoke <task|all>`: the task's login cut — or every one in use — and what that did. */
export const revokeSaid = (rows: readonly TaskRow[], word: string): string => {
  if (word === 'all') {
    const cut = revokeLeases(everyLease().map((l) => l.who));
    return cut === 0 ? 'no masked login in use' : `${String(cut)} cut — every agent’s and worker’s next call is refused; opening an agent again gives it a new one`;
  }
  const row = rows.find((r) => r.id === word);
  if (row === undefined) return word === '' ? '/drive revoke <task|all>' : `no task #${word} here`;
  const cut = row.workerId === null ? 0 : revokeLeases([row.workerId]);
  return cut === 0 ? `#${word} holds no masked login` : `#${word}’s login cut — its next call is refused; opening the agent again gives it a new one`;
};

/** The two commands on the live leases. */
export const roomKeys = (rows: readonly TaskRow[], task: string): string => keysSaid(everyLease(), rows, { task, now: Date.now() });
