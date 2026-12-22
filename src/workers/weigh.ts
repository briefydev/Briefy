// What a worker costs this machine, read off the process table and not guessed (P15, R23). The pool knows a
// spare by its checkout and not by a pid — an adapter may start its process through a pty, a jail or an SDK, and
// none of them hands one back — so the checkout is what finds it: **a worker runs with its checkout as its
// working directory**, whatever started it. Not its command line: the jail `exec`s into the client, so the
// profile that names the checkout is gone from `ps` by the time anything could read it (measured 2026-09-13).
// Only this process's own descendants are asked, so a developer's shell sitting in the same folder never counts.
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { readFile, readdir, readlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import { attempt, tryCatch } from '../core/result.js';
import { footprintReader } from './footprint.js';

const run = promisify(execFile);

const KB = 1024;
const ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/u;

export type Proc = { readonly pid: number; readonly ppid: number; readonly kb: number };

/** A process's parent and its resident size, as the kernel says them in `/proc/<pid>/status`. */
const PPID = /^PPid:\s+(\d+)$/mu;
const RSS = /^VmRSS:\s+(\d+) kB$/mu;

/** One process off its `/proc` status, or none once it has gone. A kernel thread holds no memory and says no `VmRSS`. */
const statusOf = async (pid: number): Promise<readonly Proc[]> => {
  const status = await tryCatch(() => readFile(`/proc/${String(pid)}/status`, 'utf8'));
  const ppid = status.ok ? PPID.exec(status.value)?.[1] : undefined;
  if (!status.ok || ppid === undefined) return [];
  return [{ pid, ppid: Number(ppid), kb: Number(RSS.exec(status.value)?.[1] ?? 0) }];
};

/** Every process on the machine: the kernel's own table on Linux, where a container may have no `ps` (the Linux
 *  proof, 2026-09-30), and `ps` elsewhere. */
export const processes = async (): Promise<readonly Proc[]> => {
  if (process.platform === 'linux') {
    const names = await tryCatch(() => readdir('/proc'));
    return names.ok ? (await Promise.all(names.value.filter((name) => /^\d+$/u.test(name)).map((name) => statusOf(Number(name))))).flat() : [];
  }
  const listed = await tryCatch(() => run('ps', ['-A', '-o', 'pid=,ppid=,rss=']));
  if (!listed.ok) return [];
  return listed.value.stdout.split('\n').flatMap((line) => {
    const m = ROW.exec(line);
    return m === null ? [] : [{ pid: Number(m[1]), ppid: Number(m[2]), kb: Number(m[3]) }];
  });
};

/** Each process under `root`, with the processes under it — rows of any table that says a pid and a parent (E171's
 *  carries the command too). */
export const treeUnder = <P extends Proc>(table: readonly P[], root: number): readonly P[] => {
  const under = new Map<number, P[]>();
  for (const p of table) under.set(p.ppid, [...(under.get(p.ppid) ?? []), p]);
  const out: P[] = [];
  const walk = (pid: number): void => {
    for (const child of under.get(pid) ?? []) {
      out.push(child);
      walk(child.pid);
    }
  };
  walk(root);
  return out;
};

/** `lsof` exits 1 when any one of the pids has gone — the `ps` that listed them always has — and still prints
 *  every one it found, so its output is read whatever it exits with. */
const lsofCwds = (pids: readonly number[]): Promise<string> =>
  new Promise((resolve) => {
    execFile('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn'], (_error, stdout) => {
      resolve(stdout);
    });
  });

/** Where each of `pids` is running: `/proc` on Linux, `lsof` elsewhere — one call for all of them. */
export const cwdsOf = async (pids: readonly number[]): Promise<ReadonlyMap<number, string>> => {
  if (process.platform === 'linux') {
    const read = await Promise.all(pids.map(async (pid) => [pid, await tryCatch(() => readlink(`/proc/${String(pid)}/cwd`))] as const));
    return new Map(read.flatMap(([pid, r]) => (r.ok ? [[pid, r.value] as const] : [])));
  }
  const said = await lsofCwds(pids);
  const cwds = new Map<number, string>();
  let pid = 0;
  for (const line of said.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n')) cwds.set(pid, line.slice(1));
  }
  return cwds;
};

const COMMAND_ROW = /^\s*(\d+) +(\S.*)$/u;

/** The command line each of `pids` runs: `/proc/<pid>/cmdline` on Linux, `ps` elsewhere — one call for all of them. */
export const commandsOf = async (pids: readonly number[]): Promise<ReadonlyMap<number, string>> => {
  if (process.platform === 'linux') {
    const read = await Promise.all(pids.map(async (pid) => [pid, await tryCatch(() => readFile(`/proc/${String(pid)}/cmdline`, 'utf8'))] as const));
    return new Map(read.flatMap(([pid, r]) => (r.ok ? [[pid, r.value.split('\0').filter((w) => w !== '').join(' ')] as const] : [])));
  }
  // `ps -p` exits 1 when any one of the pids has gone, and lists the rest: its output is read whatever it exits with.
  const said = await new Promise<string>((resolve) => {
    execFile('ps', ['-o', 'pid=,command=', '-p', pids.join(',')], (_error, stdout) => {
      resolve(stdout);
    });
  });
  return new Map(said.split('\n').flatMap((line) => {
    const m = COMMAND_ROW.exec(line);
    return m === null ? [] : [[Number(m[1]), m[2] ?? ''] as const];
  }));
};

/** How a process is weighed (scale step 5, `scale.weighFootprint`): its physical footprint where the machine says one
 *  (`footprint.ts`), else — and with the switch off — its resident size. Said once, at boot. */
let weighing: 'footprint' | 'resident' = 'footprint';
export const weighBy = (o: { readonly by: 'footprint' | 'resident' }): void => { weighing = o.by; };

/** The bytes `procs` hold between them, each weighed as `weighing` says. */
const bytesOf = async (procs: readonly Proc[]): Promise<number> => {
  const read = weighing === 'footprint' ? await footprintReader() : null;
  const each = await Promise.all(procs.map(async (p) => (await read?.(p.pid)) ?? p.kb * KB));
  return each.reduce((sum, bytes) => sum + bytes, 0);
};

/** The bytes `root` and every process under it hold, read off one table: 0 once it has gone. */
export const treeBytes = async (root: number): Promise<number> => {
  const table = await processes();
  return bytesOf(table.filter((p) => p.pid === root).concat(treeUnder(table, root)));
};

/** The bytes every process this one started that runs in `dir` holds, and everything under those. Null
 *  where none does — a light worker is no process at all, and one adapter's client starts only on its first turn. */
export const residentOf = async (dir: string): Promise<number | null> => {
  const table = await processes();
  const mine = treeUnder(table, process.pid);
  if (mine.length === 0) return null;
  const where = attempt(() => realpathSync(dir));
  const cwds = await cwdsOf(mine.map((p) => p.pid));
  const inside = new Set(mine.filter((p) => cwds.get(p.pid) === (where.ok ? where.value : dir)).map((p) => p.pid));
  // A tree counts once, from its topmost process in the checkout.
  const roots = mine.filter((p) => inside.has(p.pid) && !inside.has(p.ppid));
  if (roots.length === 0) return null;
  const counted = new Map(roots.flatMap((r) => [r, ...treeUnder(table, r.pid)]).map((p) => [p.pid, p]));
  return bytesOf([...counted.values()]);
};

/** `dir`'s weight (`residentOf`) heard once `afterMs` has passed, where something there weighs anything. The timer is
 *  kept in `timers` until it fires, so its owner can clear it on close, and never holds the process open. */
export const weighAfter = (o: { readonly timers: Set<NodeJS.Timeout>; readonly afterMs: number; readonly dir: string }, heard: (bytes: number) => void): void => {
  const timer = setTimeout(() => {
    o.timers.delete(timer);
    void residentOf(o.dir).then((bytes) => { if (bytes !== null && bytes > 0) heard(bytes); });
  }, o.afterMs);
  timer.unref();
  o.timers.add(timer);
};
