// **No server outlives its task** (proof run 7, 2026-09-26). A worker that checks its UI starts the app — `npm run dev`
// in the background — and a background process is not the worker's to end: 38 minutes after its task, a Vite server
// still held its port, its parent gone to launchd. Nothing counted it; a day of tasks is a day of servers. So when a
// task ends its checkout is swept, and at every start the worktrees are: a process that **listens on a port** and
// **runs inside the checkout** is stopped. Both, never one: a person's shell sitting in a checkout listens on nothing,
// and a server of theirs elsewhere is not inside one of Briefy's.
//
// **No worker outlives its daemon** (2026-10-01). A daemon killed hard ends nothing it started: its worker, the
// vendor's CLI at 190 MB, sat idle in its checkout for minutes, handed to launchd, and the next daemon never looked.
// Nothing can take it back — a worker speaks to its daemon over stdio, and those pipes died with it. So at start,
// besides the servers, every process in a checkout **whose parent is gone** is stopped, and what it started there
// with it. A person's shell in a checkout has their terminal for a parent; this daemon's own have it. On Linux a
// jailed worker dies with its daemon anyway (bubblewrap's `--die-with-parent`, `jail.ts`); macOS has no such signal.
//
// **A busy daemon is not a dead one** (S127, 2026-10-15). A second daemon booted while the first still ran — it held
// its loop 1090 ms, so nothing about it looked gone — and this sweep stopped 3 processes in the first one's checkouts:
// its worker's, a task failed with "worker session ended". A checkout's folder names the daemon that cut it
// (`<repo>/briefy/slot-<daemon pid>-…`, `pool.ts nextSlot`), so a checkout whose daemon is alive is left whole, and
// a starting daemon waits on that daemon as it waits on the pid file's (`daemon.ts claimed`).
//
// **No detached process outlives its task** (S132, 2026-10-16). Task #360's worker ran 20 `nohup` loops to fake a busy
// machine; they went to launchd and held the load at 54–65 for 40 minutes, while the end of the task stopped only
// what listened. So a task done or failed has its own checkout swept as an earlier life's are: every process there
// whose parent is gone, and what it started there. A pause is not an end — `/resume` comes back to the same
// checkout, and what the worker left running may be what it comes back to — so a paused task loses its servers only,
// as before. Never outside that one checkout, never in a folder that is not under the worktrees, and never in a
// checkout whose folder names another daemon still alive.
import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { readdir, readlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { paths } from '../core/paths.js';
import { attempt, tryCatch } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { sleep } from '../core/time.js';
import { ended, isOurDaemon, living } from '../pid.js';
import { commandsOf, cwdsOf, processes, treeUnder, type Proc } from './weigh.js';
import { BRANCH_NS } from './worktree.js';

const GRACE_MS = 2000;

/** Every process listening on a TCP port: `lsof` lists them, and exits 1 on one it could not read — what it read stands. */
const listeners = (): Promise<readonly number[]> =>
  new Promise((resolve) => {
    execFile('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fp'], (_error, stdout) => {
      resolve([...new Set(stdout.split('\n').filter((l) => l.startsWith('p')).map((l) => Number(l.slice(1))))].filter((pid) => pid !== process.pid));
    });
  });

/** A socket's state in `/proc/<pid>/net/tcp`, and the columns its state and inode sit in. */
const LISTEN = '0A';
const STATE_AT = 3;
const INODE_AT = 9;
const SOCKET = /^socket:\[(\d+)\]$/u;

/** The listening sockets of `pid`'s own network namespace — a jailed `run` worker has one of its own — by inode. */
const listeningIn = (pid: number): ReadonlySet<string> =>
  new Set(
    ['tcp', 'tcp6'].flatMap((table) => {
      const text = attempt(() => readFileSync(`/proc/${String(pid)}/net/${table}`, 'utf8'));
      return (text.ok ? text.value.split('\n').slice(1) : []).map((l) => l.trim().split(/\s+/u)).flatMap((c) => (c[STATE_AT] === LISTEN && c[INODE_AT] !== undefined ? [c[INODE_AT]] : []));
    }),
  );

/** `pid` holds one of the sockets its namespace listens on. */
const listens = async (pid: number): Promise<boolean> => {
  const listening = listeningIn(pid);
  const fds = listening.size === 0 ? null : await tryCatch(() => readdir(`/proc/${String(pid)}/fd`));
  if (fds?.ok !== true) return false;
  const links = await Promise.all(fds.value.map((fd) => tryCatch(() => readlink(`/proc/${String(pid)}/fd/${fd}`))));
  return links.some((l) => l.ok && listening.has(SOCKET.exec(l.value)?.[1] ?? ''));
};

const within = (root: string, cwd: string): boolean => cwd === root || cwd.startsWith(`${root}/`);

/** The servers inside `root`. On Linux the kernel says it itself — every process's folder, then the sockets of those
 *  inside — so a machine with no `lsof` (a container, a server install) is swept too (the Linux proof, 2026-09-30);
 *  elsewhere `lsof` names the listeners, and their folders are read after. */
const serversInside = async (root: string): Promise<readonly number[]> => {
  if (process.platform === 'linux') {
    const pids = (await processes()).map((p) => p.pid).filter((pid) => pid !== process.pid);
    const cwds = await cwdsOf(pids);
    const inside = pids.filter((pid) => within(root, cwds.get(pid) ?? ''));
    const serving = await Promise.all(inside.map(listens));
    return inside.filter((_, at) => serving[at]);
  }
  const pids = await listeners();
  if (pids.length === 0) return [];
  const cwds = await cwdsOf(pids);
  return pids.filter((pid) => within(root, cwds.get(pid) ?? ''));
};

/** The machine a sweep reads and signals: this one, or a test's — its process table, where each process runs, what
 *  listens inside a folder, and the signal. The product never passes one. */
type Machine = {
  readonly table: () => Promise<readonly Proc[]>;
  readonly cwdsOf: (pids: readonly number[]) => Promise<ReadonlyMap<number, string>>;
  readonly commands: (pids: readonly number[]) => Promise<ReadonlyMap<number, string>>;
  readonly servers: (root: string) => Promise<readonly number[]>;
  readonly kill: typeof process.kill;
  /** Whether a pid the kernel still answers for has ended unreaped (`pid.ts ended`, scale step 0): a test's machine says. */
  readonly ended: (pid: number) => boolean;
};

const THIS_MACHINE: Machine = { table: processes, cwdsOf, commands: commandsOf, servers: serversInside, kill: (pid, signal) => process.kill(pid, signal), ended };

/** The pid an orphan is handed to when its parent dies: launchd on macOS, init on Linux. */
const INIT = 1;

/** What an earlier life left inside `root`: each process there whose parent is gone, and everything under it that
 *  is there too. Never this daemon's own tree — not even where this daemon is pid 1 itself, in a container, and
 *  every child of init is its own; nor where a worker of an earlier life ran the line that started it. */
const orphansInside = async (root: string, m: Machine): Promise<readonly number[]> => {
  const table = await m.table();
  const mine = new Set([process.pid, ...treeUnder(table, process.pid).map((p) => p.pid)]);
  const inside = async (procs: readonly Proc[]): Promise<readonly number[]> => {
    const theirs = procs.filter((p) => !mine.has(p.pid));
    const cwds = theirs.length === 0 ? new Map<number, string>() : await m.cwdsOf(theirs.map((p) => p.pid));
    return theirs.filter((p) => within(root, cwds.get(p.pid) ?? '')).map((p) => p.pid);
  };
  const orphans = await inside(table.filter((p) => p.ppid === INIT));
  return [...orphans, ...(await inside(orphans.flatMap((pid) => treeUnder(table, pid))))];
};

/** The daemon that cut a slot's folder, by its name `slot-<daemon pid>-<run>-<n>`; 0 for any other name. */
const SLOT = /^slot-(\d+)-/u;
const slotOwner = (name: string): number => Number(SLOT.exec(name)?.[1] ?? 0);

/** The daemon whose slot `cwd` runs in, read below `root` only — `<repo>/briefy/slot-…` — so a home that itself sits
 *  in a slot names no owner. 0 where it is no slot's. */
const ownerOf = (root: string, cwd: string): number => {
  const [repo, ns, slot] = cwd.slice(root.length + 1).split('/');
  return repo !== undefined && ns === BRANCH_NS && slot !== undefined ? slotOwner(slot) : 0;
};

/** Each of `pids` that runs in the checkout of a daemon still alive, however busy: never an earlier life's. */
const ofLivingDaemons = async (root: string, pids: readonly number[], m: Machine): Promise<readonly number[]> => {
  const cwds = pids.length === 0 ? new Map<number, string>() : await m.cwdsOf(pids);
  return pids.filter((pid) => living(ownerOf(root, cwds.get(pid) ?? ''), m.kill, m.ended));
};

/** The daemon that cut the checkout `root` itself, by its own folder `…/briefy/slot-…`; 0 where it is no slot. */
export const cutBy = (root: string): number => (basename(dirname(root)) === BRANCH_NS ? slotOwner(basename(root)) : 0);

type Reaped = { readonly servers: number; readonly orphans: number };
/** `orphans`: whether a process whose parent is gone goes too. `kept`: the roots left running with their trees.
 *  `one`: the folder swept is one task's checkout, not the folder of them all. */
type Sweeping = { readonly orphans: boolean; readonly kept?: readonly number[]; readonly one?: boolean };

/** What a sweep leaves running: each of `o.kept` with what it started, and every process in a checkout whose daemon
 *  is alive — read from the checkout's own name for `o.one`, else from the folder of each process below `root`. */
const keptOf = async (root: string, found: readonly number[], m: Machine, o: Sweeping): Promise<ReadonlySet<number>> => {
  const table = (o.kept?.length ?? 0) > 0 ? await m.table() : [];
  const theirs = o.one === true ? (living(cutBy(root), m.kill, m.ended) ? found : []) : await ofLivingDaemons(root, [...new Set(found)], m);
  return new Set([...theirs, ...(o.kept ?? []).flatMap((pid) => [pid, ...treeUnder(table, pid).map((p) => p.pid)])]);
};

/** Each of `pids` asked to end, and told to once `GRACE_MS` is past — **the same process, never only the same number**
 *  (front-door E4, D18): a pid that went in the grace and was handed to something else answers `kill(pid, 0)` all the
 *  same, so it is told only where it still runs the command it was asked under (`owned.ts sweepStrays` reads its start). */
const stopAll = async (pids: readonly number[], m: Pick<Machine, 'commands' | 'kill'> = THIS_MACHINE): Promise<void> => {
  if (pids.length === 0) return;
  const asked = await m.commands(pids);
  for (const pid of pids) attempt(() => m.kill(pid, 'SIGTERM'));
  await sleep(GRACE_MS);
  const deaf = pids.filter((p) => attempt(() => m.kill(p, 0)).ok);
  const now = deaf.length === 0 ? new Map<number, string>() : await m.commands(deaf);
  for (const pid of deaf.filter((p) => now.get(p) !== undefined && now.get(p) === asked.get(p))) attempt(() => m.kill(pid, 'SIGKILL'));
};

/** One sweep of `dir` — the checkouts under it, or `o.one` checkout: the servers there and, for `o.orphans`, every
 *  process whose parent is gone — asked, then told — except in a checkout whose daemon is alive. How many of each;
 *  a server whose parent is gone too is counted once, as a server. */
const sweep = async (dir: string, m: Machine, o: Sweeping): Promise<Reaped> => {
  const root = attempt(() => realpathSync(dir));
  if (!root.ok) return { servers: 0, orphans: 0 };
  const [servers, orphans] = await Promise.all([m.servers(root.value), o.orphans ? orphansInside(root.value, m) : []]);
  const kept = await keptOf(root.value, [...servers, ...orphans], m, o);
  const stopped = servers.filter((pid) => !kept.has(pid));
  const others = orphans.filter((pid) => !servers.includes(pid) && !kept.has(pid));
  await stopAll([...stopped, ...others], m);
  return { servers: stopped.length, orphans: others.length };
};

/** A checkout strictly under `worktrees`, both as the disk resolves them: never the folder itself, nor one outside. */
const under = (worktrees: string, dir: string): boolean => {
  const [root, at] = [attempt(() => realpathSync(worktrees)), attempt(() => realpathSync(dir))];
  return root.ok && at.ok && at.value !== root.value && within(root.value, at.value);
};

/** As a task ends, what it left in its checkout `dir`: the servers there and, once it is `over` — done or failed, not
 *  paused — every process there whose parent is gone, where `dir` is a checkout under `worktrees` at all. `m` is the
 *  seam a test drives. */
export const reapTask = (dir: string, o: { readonly over: boolean; readonly worktrees?: string | undefined }, m: Machine = THIS_MACHINE): Promise<Reaped> =>
  sweep(dir, m, { orphans: o.over && under(o.worktrees ?? paths.worktrees, dir), one: true });

/** At start, what an earlier life of the daemon left in the checkouts under `dir`. `m` is the seam a test drives. */
export const reapEarlierLife = (dir: string, m: Machine = THIS_MACHINE, kept: readonly number[] = []): Promise<Reaped> => sweep(dir, m, { orphans: true, kept });

/** What a starting daemon reads of the ones it may follow: whether a pid lives, is a daemon of ours, and where it runs. */
type Owners = Pick<Machine, 'kill' | 'cwdsOf' | 'ended'> & { readonly ours: (pid: number) => boolean };

const THESE_OWNERS: Owners = { kill: THIS_MACHINE.kill, cwdsOf, ended, ours: isOurDaemon };

/** The name of every slot's folder under `dir`: `<repo>/briefy/slot-…`. */
const slotsUnder = async (dir: string): Promise<readonly string[]> => {
  const repos = await tryCatch(() => readdir(dir));
  const names = await Promise.all((repos.ok ? repos.value : []).map((repo) => tryCatch(() => readdir(join(dir, repo, BRANCH_NS)))));
  return names.flatMap((n) => (n.ok ? n.value : []));
};

/** A daemon of this home still at work in its checkouts under `dir`: alive, a daemon of ours, and standing in `home`
 *  — a booted daemon moves there (`daemon.ts start`), so a number the OS gave since to another home's daemon is not
 *  it. Null where none is. Read from the slots' folders, not from the pid file: on 2026-10-15 the pid file did not
 *  name the daemon whose workers still ran, and the next one claimed it. `m` is the seam a test drives. */
export const workingDaemon = async (dir: string, home: string, m: Owners = THESE_OWNERS): Promise<number | null> => {
  const owners = [...new Set((await slotsUnder(dir)).map(slotOwner))].filter((pid) => living(pid, m.kill, m.ended) && m.ours(pid));
  const here = attempt(() => realpathSync(home));
  if (owners.length === 0 || !here.ok) return null;
  const cwds = await m.cwdsOf(owners);
  return owners.find((pid) => cwds.get(pid) === here.value) ?? null;
};

/** Each task's checkout swept as the task ends (`reapTask`). `worktrees` and `machine` are the daemon's own, or a
 *  test's. */
type Ending = { readonly bus: EventBus; readonly worktreeOf: (taskId: string) => string | null; readonly log: (line: string) => void; readonly worktrees?: string; readonly machine?: Machine };

export const reapOnEnd = (d: Ending): (() => void) =>
  d.bus.subscribe((e) => {
    const over = e.type === 'task.done' || e.type === 'task.failed';
    const id = over || e.type === 'task.paused' ? e.taskId : '';
    const dir = id === '' ? null : d.worktreeOf(id);
    if (dir === null) return;
    void reapTask(dir, { over, worktrees: d.worktrees }, d.machine).then((n) => {
      if (n.servers > 0) d.log(`stopped ${String(n.servers)} server${n.servers === 1 ? '' : 's'} task #${id} left running in its checkout`);
      if (n.orphans > 0) d.log(`stopped ${String(n.orphans)} process(es) task #${id} left in its checkout`);
    });
  });
