// E154 — Briefy's weight, held by the gate (plan 2026-09-26 step 0; the owner: "the target was to keep it extremely
// light weight because all other platforms i have used so far are much heavier"). What a person pays every day,
// through the launcher a person types, on the runtime it picks: `briefy --version` warm, and the daemon's memory
// once it sits idle in a repo. A number past its line in `WEIGHT` fails here; a raise is an edit to
// `core/budgets.ts`, made on purpose. The dependency count is `src/weight.test.ts`, in `npm run check`.
//
// Memory is the process's **private footprint**, Chromium's measure ("private, anonymous, non-discardable, resident
// or swapped memory"): `phys_footprint` on macOS — the number Activity Monitor shows — and RssAnon + VmSwap on Linux.
// Not RSS: RSS also counts clean pages — the runtime's own program and the system's libraries, shared with other
// processes and given back on demand (56 of a fresh daemon's 148 MB on 2026-09-26) — and it read 141 to 182 MB
// across starts of the same code, where the footprint read 121 to 124. Only the daemon is weighed: the chat's CLI
// and a warm worker beside it are the vendor's programs, and are said, not counted.
//
// **What a room adds** (rooms P1a, task row 15). Each terminal's interpreter read on a thread of its own, and a thread
// cost 19 MB a room on bun where the terminal itself is about one: so every terminal shares one thread, and what a
// room adds is held here — the first room with the thread it starts, and each one after it.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { WEIGHT } from '../../core/budgets.js';
import { onRuntime } from '../../core/runtime.js';
import { sleep } from '../../core/time.js';
import { tempDir, tempRepo, until } from '../../workers/fixture.js';
import { attempt } from '../../core/result.js';
import { caseGroup, held, OK_COLUMN, runEval, summarize, write, type Checks } from '../kit.js';

const LAUNCHER = join(import.meta.dirname, '..', '..', '..', 'bin', 'briefy.js');
const ROOMS_TS = join(import.meta.dirname, 'rooms.ts');
/** Rooms opened in all: the first starts the terminals' thread, the rest share it and are weighed together, so what
 *  one adds stands clear of what a read of the footprint wanders by. */
const ROOMS = 8;
const ROOM_MS = 20_000;
/** How long a process is left once a room is open, before it is weighed: what the room allocated has settled. */
const ROOM_SETTLE_MS = 1500;
const STOP_MS = 2000;
const WARM_RUNS = 3;
/** How long the daemon is left alone after it answers: its chat and its first worker are warm by then. */
const SETTLE_MS = 5000;
const READS = 3;
const READ_GAP_MS = 1000;
const KB_PER_MB = 1024;
const UNITS: Readonly<Record<string, number>> = { K: 1 / KB_PER_MB, M: 1, G: KB_PER_MB };

/** How long `briefy <args>` takes, the way a person's shell runs it. */
const took = (args: readonly string[]): number => {
  const t0 = performance.now();
  spawnSync(LAUNCHER, [...args], { stdio: 'ignore' });
  return performance.now() - t0;
};

/** A process's private footprint in MB, or 0 for one that is gone. */
const footprintMb = (pid: number): number => {
  if (process.platform === 'darwin') {
    const said = /Footprint: ([\d.]+) ([KMG])B/u.exec(spawnSync('footprint', ['-p', String(pid)], { encoding: 'utf8' }).stdout);
    return said === null ? 0 : Number(said[1]) * (UNITS[said[2] ?? 'M'] ?? 1);
  }
  const read = attempt(() => readFileSync(`/proc/${String(pid)}/status`, 'utf8'));
  const status = read.ok ? read.value : '';
  const kb = (field: string): number => Number(new RegExp(`^${field}:\\s+(\\d+) kB`, 'mu').exec(status)?.[1] ?? 0);
  return (kb('RssAnon') + kb('VmSwap')) / KB_PER_MB;
};

/** Every process started under `pid`, at any depth. */
const under = (pid: number): readonly number[] => {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/u).map(Number));
  const found: number[] = [];
  for (let at = [pid]; at.length > 0; ) {
    at = rows.filter(([, parent]) => parent !== undefined && at.includes(parent)).map(([child]) => child ?? 0);
    found.push(...at);
  }
  return found;
};

/** A process's footprint, read a few times once it has been left alone for `ms`. */
const readsOf = async (pid: number, ms: number): Promise<readonly number[]> => {
  await sleep(ms);
  const reads: number[] = [];
  for (let i = 0; i < READS; i += 1) {
    reads.push(footprintMb(pid));
    await sleep(READ_GAP_MS);
  }
  return reads;
};

const versionCase = (): Checks & { readonly ok: boolean } => {
  took(['--version']);
  const warm = Math.min(...Array.from({ length: WARM_RUNS }, () => took(['--version'])));
  // The number is what this eval is for, so it is said whether or not it holds.
  write(`  briefy --version: ${String(Math.round(warm))} ms warm (line ${String(WEIGHT.versionMs)})`);
  return held([[`briefy --version answers in ${String(Math.round(warm))} ms warm, within ${String(WEIGHT.versionMs)}`, warm <= WEIGHT.versionMs]]);
};

const idleCase = async (): Promise<Checks & { readonly ok: boolean }> => {
  const home = join(await tempDir(), 'home');
  const repo = await tempRepo();
  const env = { ...process.env, BRIEFY_HOME: home };
  const started = spawnSync(LAUNCHER, ['restart'], { cwd: repo, env, encoding: 'utf8' });
  try {
    const pid = Number(readFileSync(join(home, 'daemon.pid'), 'utf8').trim());
    const reads = await readsOf(pid, SETTLE_MS);
    const idle = Math.round(summarize(reads).p50);
    const runtime = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(' ')[0] ?? '';
    const beside = under(pid);
    const besideMb = Math.round(beside.reduce((sum, p) => sum + footprintMb(p), 0));
    write(`  idle daemon: ${String(idle)} MB of its own (line ${String(WEIGHT.idleDaemonMb)}) · reads ${reads.map((r) => String(Math.round(r))).join(' ')} · beside it ${String(beside.length)} programs, ${String(besideMb)} MB`);
    return held([
      [`the daemon starts in a repo of its own: ${started.stdout.trim().split('\n').at(-1) ?? started.stderr.trim()}`, started.status === 0],
      [`idle, it holds ${String(idle)} MB of its own, within ${String(WEIGHT.idleDaemonMb)} (on ${runtime}; beside it, not counted: ${String(beside.length)} programs, ${String(besideMb)} MB)`, idle > 0 && idle <= WEIGHT.idleDaemonMb],
    ]);
  } finally {
    spawnSync(LAUNCHER, ['stop', '--force'], { cwd: repo, env, stdio: 'ignore' });
  }
};

const roomsCase = async (): Promise<Checks & { readonly ok: boolean }> => {
  const cmd = onRuntime(ROOMS_TS, [await tempDir()]);
  const child = spawn(cmd.file, [...cmd.args], { env: cmd.env, stdio: ['pipe', 'pipe', 'inherit'] });
  const heard: string[] = [];
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => heard.push(line.trim()));
  /** A line heard: the whole of it, or its first word (`ready <runtime>`). */
  const said = (line: string): Promise<boolean> => until(() => heard.some((h) => h === line || h.startsWith(`${line} `)), ROOM_MS);
  /** Rooms opened until there are `n`. */
  const opened = async (n: number): Promise<void> => {
    for (let at = heard.filter((h) => h.startsWith('open ')).length + 1; at <= n; at += 1) {
      child.stdin.write('open\n');
      if (!(await said(`open ${String(at)}`))) throw new Error(`room ${String(at)} never held its screen`);
    }
  };
  try {
    const { pid } = child;
    if (pid === undefined) throw new Error('the rooms process has no pid');
    if (!(await said('ready'))) throw new Error('the rooms process never said it was ready');
    const runtime = heard.find((h) => h.startsWith('ready'))?.slice('ready '.length) ?? '';
    const weighed = async (): Promise<number> => summarize(await readsOf(pid, ROOM_SETTLE_MS)).p50;
    const none = await weighed();
    await opened(1);
    const one = await weighed();
    await opened(ROOMS);
    const all = await weighed();
    const first = Math.round(one - none);
    const each = (all - one) / (ROOMS - 1);
    write(`  rooms on ${runtime}: ${[none, one, all].map((w) => String(Math.round(w))).join(' → ')} MB with 0, 1 and ${String(ROOMS)} rooms open · the first adds ${String(first)} MB (line ${String(WEIGHT.firstRoomMb)}) · each after it ${each.toFixed(1)} MB (line ${String(WEIGHT.roomMb)})`);
    return held([
      [`the first room adds ${String(first)} MB, the terminals' thread it starts with it, within ${String(WEIGHT.firstRoomMb)} (on ${runtime})`, first <= WEIGHT.firstRoomMb],
      [`each room after it adds ${each.toFixed(1)} MB, within ${String(WEIGHT.roomMb)} — one thread reads them all`, each <= WEIGHT.roomMb],
    ]);
  } finally {
    lines.close();
    child.kill('SIGTERM');
    if (!(await until(() => child.exitCode !== null || child.signalCode !== null, STOP_MS))) child.kill('SIGKILL');
  }
};

const CASES = [
  ['e154-version', versionCase],
  ['e154-idle-daemon', idleCase],
  ['e154-rooms', roomsCase],
] as const;

await runEval<Checks>({
  id: 'e154',
  casesPath: 'src/evals/sets/e154.jsonl',
  defaultLimit: CASES.length,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: `gate: briefy --version within ${String(WEIGHT.versionMs)} ms warm · the idle daemon's private footprint in a repo within ${String(WEIGHT.idleDaemonMb)} MB · both through the launcher, on the runtime it picks · a room adds within ${String(WEIGHT.roomMb)} MB, the first within ${String(WEIGHT.firstRoomMb)} with the terminals' thread`,
  run: async () => [await caseGroup('e154', 'weight', CASES)],
});
