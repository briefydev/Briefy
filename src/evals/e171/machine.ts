// E171's two readings of the machine, every ten seconds of the run and once after it: the process table with each
// row's command (what weighs the daemon, the clients and the workers, and what finds a leftover), and the swap in
// use. A reading that could not be taken comes back as its error, which the run keeps and reports — never as an
// empty table, which would read as nothing left behind (`workers/weigh.ts processes` returns [] on a failure, which
// is right for a pool's estimate and wrong for a gate).
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { err, ok, tryCatch, type Result } from '../../core/result.js';
import { treeUnder } from '../../workers/weigh.js';
import { mbOf, parsePs, parseSwap, type PsRow } from './measure.js';

const run = promisify(execFile);
/** A whole machine's table with its commands runs past `execFile`'s default megabyte. */
const PS_BUFFER = 16_777_216;

export const psTable = async (): Promise<Result<readonly PsRow[], string>> => {
  const listed = await tryCatch(() => run('ps', ['-A', '-o', 'pid=,ppid=,rss=,command='], { maxBuffer: PS_BUFFER }));
  if (!listed.ok) return err(`ps: ${listed.error.message}`);
  const rows = parsePs(listed.value.stdout);
  return rows.length === 0 ? err('ps listed no process') : ok(rows);
};

export const swapMb = async (): Promise<Result<number, string>> => {
  const said = process.platform === 'linux' ? await tryCatch(() => readFile('/proc/meminfo', 'utf8')) : await tryCatch(async () => (await run('sysctl', ['-n', 'vm.swapusage'])).stdout);
  if (!said.ok) return err(`swap: ${said.error.message}`);
  const mb = parseSwap(said.value);
  return mb === null ? err(`swap: nothing to read in "${said.value.trim()}"`) : ok(mb);
};

/** One weighing: the daemon alone, the clients with whatever they started, the workers (everything under the
 *  daemon: legs' tests, rooms, git), and the three together. */
export type Weight = { readonly at: number; readonly daemonMb: number; readonly clientsMb: number; readonly workersMb: number; readonly totalMb: number };

/** The rows the run started or that its daemon started, weighed by role; `rows` is every one of them, for the map
 *  of what was seen in the workload's tree. */
export const weigh = (table: readonly PsRow[], daemon: number, clients: readonly number[], at: number): { readonly weight: Weight; readonly rows: readonly PsRow[] } => {
  const own = (pid: number): readonly PsRow[] => table.filter((p) => p.pid === pid);
  const daemonRows = own(daemon);
  const clientRows = clients.flatMap((pid) => [...own(pid), ...treeUnder(table, pid)]);
  const workerRows = treeUnder(table, daemon);
  const weight = { at, daemonMb: mbOf(daemonRows), clientsMb: mbOf(clientRows), workersMb: mbOf(workerRows) };
  return { weight: { ...weight, totalMb: weight.daemonMb + weight.clientsMb + weight.workersMb }, rows: [...daemonRows, ...clientRows, ...workerRows] };
};
