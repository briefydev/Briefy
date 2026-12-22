// **What each process has spent of the machine's cores** (the owner, 2026-10-28: "CPU budget + pause"). Read cheaply for
// every process — its CPU time so far, off `ps` or `/proc` — so a watch can take the difference a minute apart; the
// costly facts, a process's mark (`owned.ts`), only for the few that spent much (`harness/cpu-budget.ts`).
import { readFile, readdir } from 'node:fs/promises';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { etimeSeconds, psLines } from './owned.js';
import { OWNER } from './owner-mark.js';
import { darwinVariables } from './process-env.js';

/** One process's CPU so far: its pid, the second it started — a reused pid is another process — its seconds of CPU and a
 *  short name for a person. */
export type Spent = { readonly pid: number; readonly start: number; readonly cpu: number; readonly name: string };

const SECONDS_A_DAY = 86_400;
const SIXTY = 60;
/** `ps`'s `time`: `[[dd-]hh:]mm:ss.ss`, its minutes past 59 on macOS (`360:03.67`). */
export const cpuSeconds = (time: string): number | null => {
  const dash = time.indexOf('-');
  const [days, rest] = dash < 0 ? ['0', time] : [time.slice(0, dash), time.slice(dash + 1)];
  const parts = rest.split(':').map(Number);
  if (parts.length === 0 || [Number(days), ...parts].some((n) => Number.isNaN(n))) return null;
  return Number(days) * SECONDS_A_DAY + parts.reduce((sum, n) => sum * SIXTY + n, 0);
};

/** pid, run time, CPU time, then the command's name. */
const PS_ROW = /^\s*(\d+)\s+(\S+)\s+(\S+)\s+(\S.*)$/u;

const psSpent = async (): Promise<Result<readonly Spent[], string>> => {
  const listed = await psLines(['pid', 'etime', 'time', 'comm']);
  if (!listed.ok) return listed;
  const now = listed.value.now;
  return ok(listed.value.lines.flatMap((line) => {
    const m = PS_ROW.exec(line);
    const [ran, cpu] = m === null ? [null, null] : [etimeSeconds(m[2] ?? ''), cpuSeconds(m[3] ?? '')];
    return m === null || ran === null || cpu === null ? [] : [{ pid: Number(m[1]), start: now - ran, cpu, name: (m[4] ?? '').split('/').at(-1) ?? '' }];
  }));
};

/** Clock ticks a second on every Linux Briefy runs on (`getconf CLK_TCK`). */
const TICKS = 100;
/** Fields of `/proc/<pid>/stat` after `(comm)`: user and system time, then the start, in ticks since boot. */
const UTIME_AT = 11;
const STIME_AT = 12;
const START_AT = 19;

const procSpent = async (): Promise<Result<readonly Spent[], string>> => {
  const names = await tryCatch(() => readdir('/proc'));
  if (!names.ok) return err(names.error.message);
  const rows = await Promise.all(names.value.filter((n) => /^\d+$/u.test(n)).map(async (n) => {
    const stat = await tryCatch(() => readFile(`/proc/${n}/stat`, 'utf8'));
    const close = stat.ok ? stat.value.lastIndexOf(')') : -1;
    if (!stat.ok || close < 0) return [];
    const f = stat.value.slice(close + ') '.length).split(' ').map(Number);
    const [user, system, start] = [f[UTIME_AT] ?? NaN, f[STIME_AT] ?? NaN, f[START_AT] ?? NaN];
    return Number.isNaN(user + system + start) ? [] : [{ pid: Number(n), start: Math.round(start / TICKS), cpu: (user + system) / TICKS, name: stat.value.slice(stat.value.indexOf('(') + 1, close) }];
  }));
  return ok(rows.flat());
};

/** Every process on this machine with the CPU it has spent so far. */
export const spentTable = (): Promise<Result<readonly Spent[], string>> => (process.platform === 'linux' ? procSpent() : psSpent());

/** The mark each of `pids` carries (`owned.ts OWNER`), where this user can read it. */
export const marksOf = async (pids: readonly number[]): Promise<ReadonlyMap<number, string>> => {
  if (process.platform !== 'linux') return darwinVariables(pids, OWNER);
  const read = await Promise.all(pids.map(async (pid) => [pid, await tryCatch(() => readFile(`/proc/${String(pid)}/environ`, 'utf8'))] as const));
  return new Map(read.flatMap(([pid, r]) => {
    const found = r.ok ? r.value.split('\0').findLast((w) => w.startsWith(`${OWNER}=`)) : undefined;
    return found === undefined ? [] : [[pid, found.slice(OWNER.length + 1)] as const];
  }));
};
