// **Briefy cleans up after itself** (the owner, 2026-10-18: "it should auto clean its mess"). 66 processes of the pool's
// test stand sat parentless for four days, 171 MB of a machine's 734 processes, and two room wrappers of test homes
// long deleted lived on with their children; the user killed them by hand. Nothing could say which were Briefy's.
//
// So every process Briefy starts carries its owner in its environment: `BRIEFY_OWNER=<pid>.<start>`, the process that
// started it — a daemon, a test run, an eval — by its pid and the second it started, which no reused pid shares. A
// child inherits the mark with everything else, so what a worker starts carries it too (`env.ts` keeps it through the
// scrub). The daemon reads the table at boot and on a slow clock, and stops each marked process whose owner is no
// longer there: asked first, told after a grace, and never a process without a mark or with one it cannot read. What
// is meant to outlive its starter — a successor daemon, the room holder, a page opened in your own browser — is started
// with the mark its starter was launched with (`asLaunched`), so it belongs to whoever started the daemon, if anyone did.
//
// The table is `ps` plus KERN_PROCARGS2 on macOS (argv is never ownership), and the kernel's own on Linux. Not
// `kill(pid, 0)`: a jail may refuse the signal across its wall, and a pid answers whoever holds it now.
import { execFile } from 'node:child_process';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { megabytes } from '../core/words.js';
import { cwdsOf, treeUnder, type Proc } from './weigh.js';
import { darwinVariables } from './process-env.js';
import { endedState, stateIn } from '../pid.js';

const run = promisify(execFile);

/** The variable the mark travels in. */
export const OWNER = 'BRIEFY_OWNER';

/** A process that starts others, by its pid and the second it started (Unix time). */
export type Owner = { readonly pid: number; readonly start: number };

/** One row of the table: its pid, parent and resident kB (`weigh.ts`), when it started, the mark it carries (null with
 *  none, or one this user cannot read) and a short name for a person. */
export type Held = Proc & { readonly start: number; readonly mark: string | null; readonly name: string; readonly pgid?: number };

const MS = 1000;
const KB = 1024;
/** How far two readings of one process's start may differ: a runtime's clock against the table's, read to the second. */
export const SAME_OWNER_S = 60;
/** The same process across two readings of the table a few seconds apart, both read to the second. */
const SAME_ROW_S = 1;

export const thisOwner = (): Owner => ({ pid: process.pid, start: Math.round(performance.timeOrigin / MS) });
export const markOf = (o: Owner): string => `${String(o.pid)}.${String(o.start)}`;

/** `<pid>.<start>`, and `.<leg>` after it on what a worker's leg started (`legMark`). */
const MARK = /^(\d+)\.(\d+)(?:\.\d+)?$/u;
const LEG = /^\d+\.\d+\.\d+$/u;
/** The owner a mark names, or null for anything that is not a mark Briefy writes — never touched. Pid 1 is init. A
 *  leg's mark names the process that ran the leg, so a leg left behind by a daemon that is gone is a stray as well. */
export const ownerOf = (mark: string): Owner | null => {
  const m = MARK.exec(mark);
  const o = m === null ? null : { pid: Number(m[1]), start: Number(m[2]) };
  return o !== null && o.pid > 1 && o.start > 0 && Number.isSafeInteger(o.pid) && Number.isSafeInteger(o.start) ? o : null;
};

/** **A leg owns what it starts** (part 16, 2026-10-28): nine E91 daemons a worker's evals started lived on an hour
 *  after their leg, under launchd in /private/tmp and each a group of its own, holding 28 door ports apiece; the
 *  daemon that owned them was alive and they were in no checkout, so neither sweep was theirs. The vendor's shell
 *  starts every command in a group of its own, so the leg's group cannot reach them: its mark does, as the runner's
 *  `RUNNER_TRACKING_ID` lets GitHub Actions end a job's orphans. Each call is a new leg of this process. */
let legs = 0;
export const legMark = (): string => `${markOf(thisOwner())}.${String((legs += 1))}`;

/** The mark this process was started with, once it took ownership of its children; null before it did. */
let launch: { readonly mark: string | undefined } | null = null;

/** From here on, what this process starts is its own: `env` (this process's own, unless a test passes one) carries its
 *  mark, and the one it was started with is kept for `asLaunched`. A second call keeps the first launch mark. */
export const ownChildren = (env: NodeJS.ProcessEnv = process.env): void => {
  launch ??= { mark: env[OWNER] };
  env[OWNER] = markOf(thisOwner());
};

/** `env` for a process meant to outlive this one: with the mark this process was started with, or none if it had none
 *  — a copy, `env` untouched. Unchanged where this process never took ownership. */
export const asLaunched = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  if (launch === null) return env;
  const rest = Object.fromEntries(Object.entries(env).filter(([name]) => name !== OWNER));
  return launch.mark === undefined ? rest : { ...rest, [OWNER]: launch.mark };
};

const NAME_WORDS = 2;
/** A short name for a person: the program, and the script or verb after it. */
const nameOf = (command: string): string =>
  command
    .split(/\s+/u)
    .slice(0, NAME_WORDS)
    .map((w) => basename(w))
    .join(' ');

/** A mark from entries already separated from argv by the kernel. */
const markIn = (words: readonly string[]): string | null => {
  const found = words.findLast((w) => w.startsWith(`${OWNER}=`));
  return found === undefined ? null : found.slice(OWNER.length + 1);
};

const ETIME = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/u;
const DAY_S = 86_400;
const HOUR_S = 3600;
const MIN_S = 60;
/** Seconds a process has run, as `ps` says it: `[[dd-]hh:]mm:ss`; null for anything else. */
export const etimeSeconds = (etime: string): number | null => {
  const m = ETIME.exec(etime);
  if (m === null) return null;
  const [d, h, min, s] = [m[1], m[2], m[3], m[4]].map((x) => Number(x ?? 0));
  return (d ?? 0) * DAY_S + (h ?? 0) * HOUR_S + (min ?? 0) * MIN_S + (s ?? 0);
};

/** Columns padded to their widest, the command left-aligned after one space: pid, parent, state, run time, kB. */
const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s(.*)$/u;
/** One ps row read at `now` (seconds), with a separately verified environment mark; argv authorizes nothing. Null for a
 *  process that has ended unreaped (a zombie, `Z`): it holds nothing and owns nothing, yet `ps` still lists it with its
 *  pid and start, so an owner gone for hours read as living and its strays stayed (S245). */
export const psRow = (line: string, now: number, mark: string | null = null): Held | null => {
  const m = PS_ROW.exec(line);
  const ran = m === null ? null : etimeSeconds(m[4] ?? '');
  if (m === null || ran === null || endedState(m[3] ?? '')) return null;
  const command = m[7] ?? '';
  return { pid: Number(m[1]), ppid: Number(m[2]), kb: Number(m[5]), pgid: Number(m[6]), start: now - ran, mark, name: nameOf(command) };
};

/** The environment of every process can be long: 64 MB holds a machine's. */
const PS_BUFFER_MB = 64;
const PS_BUFFER = PS_BUFFER_MB * KB * KB;

/** Every process's row of `ps -A -o <columns>`, and the second it was read at (`cpu.ts` reads it too). */
export const psLines = async (columns: readonly string[]): Promise<Result<{ readonly lines: readonly string[]; readonly now: number }, string>> => {
  const listed = await tryCatch(() => run('ps', ['-A', '-ww', '-o', columns.map((c) => `${c}=`).join(',')], { maxBuffer: PS_BUFFER }));
  return listed.ok ? ok({ lines: listed.value.stdout.split('\n'), now: Math.round(Date.now() / MS) }) : err(listed.error.message);
};

/** **A table read too slowly to judge** (the builder race, 2026-12-03: a worker killed at load ~660): a start is the clock
 *  after `ps` less the age it printed, so a slow `ps` moves every start by as long as it took, and past `SAME_OWNER_S` a
 *  living owner reads as gone and its processes are stopped. Slower than this, the round stops nothing. */
const SLOW_TABLE_S = 10;
/** Why a table read from `before` to `now` (seconds) is too slow to judge by, or null where it is not. */
export const tooSlowToJudge = (before: number, now: number): string | null =>
  now - before > SLOW_TABLE_S ? `the process table took ${String(now - before)} s to read: too slow to tell a living owner from a gone one, so nothing was stopped this round` : null;
const psTable = async (): Promise<Result<readonly Held[], string>> => {
  const before = Math.round(Date.now() / MS);
  const listed = await psLines(['pid', 'ppid', 'stat', 'etime', 'rss', 'pgid', 'command']);
  if (!listed.ok) return listed;
  const slow = tooSlowToJudge(before, listed.value.now);
  if (slow !== null) return err(slow);
  const rows = listed.value.lines.flatMap((line) => psRow(line, listed.value.now) ?? []);
  const marks = await darwinVariables(rows.map((p) => p.pid), OWNER);
  return ok(rows.map((p) => ({ ...p, mark: marks.get(p.pid) ?? null })));
};

/** Clock ticks a second on every Linux Briefy runs on (`getconf CLK_TCK`). */
const TICKS = 100;
/** Fields of `/proc/<pid>/stat` after `(comm)`: the parent's is 4th of the whole line, the start's 22nd. */
const PPID_AT = 1;
const PGID_AT = 2;
const START_AT = 19;
const VM_RSS = /^VmRSS:\s+(\d+) kB$/mu;

type Read = (path: string) => Promise<string>;

/** The parent, the start in clock ticks and the name in its parentheses, off `/proc/<pid>/stat`; null for anything else. */
const statOf = (stat: string): { readonly ppid: number; readonly pgid: number; readonly ticks: number; readonly comm: string } | null => {
  const close = stat.lastIndexOf(')');
  if (close < 0) return null;
  const fields = stat.slice(close + ') '.length).split(' ');
  const [ppid, ticks] = [Number(fields[PPID_AT] ?? NaN), Number(fields[START_AT] ?? NaN)];
  return Number.isNaN(ppid) || Number.isNaN(ticks) ? null : { ppid, pgid: Number(fields[PGID_AT]), ticks, comm: stat.slice(stat.indexOf('(') + 1, close) };
};

/** One process off `/proc`, its start as Unix seconds from the boot's (`btime`); null once any read it needs fails — it
 *  went while the table was read — so the rest stand, and null for one ended unreaped (`psRow`). Its environment
 *  unreadable (another user's) is no mark. */
export const procRow = async (pid: number, boot: number, read: Read): Promise<Held | null> => {
  const at = `/proc/${String(pid)}`;
  const [stat, status, environ] = await Promise.all([tryCatch(() => read(`${at}/stat`)), tryCatch(() => read(`${at}/status`)), tryCatch(() => read(`${at}/environ`))]);
  const s = stat.ok && !endedState(stateIn(stat.value)) ? statOf(stat.value) : null;
  if (s === null || !status.ok) return null;
  return { pid, ppid: s.ppid, pgid: s.pgid, kb: Number(VM_RSS.exec(status.value)?.[1] ?? 0), start: boot + Math.round(s.ticks / TICKS), mark: environ.ok ? markIn(environ.value.split('\0')) : null, name: s.comm };
};

const BTIME = /^btime\s+(\d+)$/mu;
const procTable = async (read: Read = (path) => readFile(path, 'utf8')): Promise<Result<readonly Held[], string>> => {
  const [names, stat] = await Promise.all([tryCatch(() => readdir('/proc')), tryCatch(() => read('/proc/stat'))]);
  if (!names.ok) return err(names.error.message);
  const boot = stat.ok ? Number(BTIME.exec(stat.value)?.[1] ?? NaN) : NaN;
  if (Number.isNaN(boot)) return err('/proc/stat says no boot time');
  const rows = await Promise.all(names.value.filter((n) => /^\d+$/u.test(n)).map((n) => procRow(Number(n), boot, read)));
  return ok(rows.filter((r): r is Held => r !== null));
};

/** Every process on this machine, with its start and its mark. */
export const heldTable = (): Promise<Result<readonly Held[], string>> => (process.platform === 'linux' ? procTable() : psTable());

/** Whether `owner` is still the process it was: its pid in the table, started when the mark says. */
export const ownerLives = (table: readonly Held[], owner: Owner): boolean => table.some((p) => p.pid === owner.pid && Math.abs(p.start - owner.start) <= SAME_OWNER_S);

/** Every marked process whose owner is gone — never `self`, nor anything under it. */
export const strays = (table: readonly Held[], self: number = process.pid): readonly Held[] => {
  const mine = new Set([self, ...treeUnder(table, self).map((p) => p.pid)]);
  return table.filter((p) => {
    const owner = p.mark === null ? null : ownerOf(p.mark);
    return owner !== null && !mine.has(p.pid) && !ownerLives(table, owner);
  });
};

/** **No second writer in a checkout** (front-door E4, D18). A daemon killed hard leaves its worker running in the task's
 *  checkout, and the next one's resume started another there at once: the boot's reap and sweep only ask it to stop,
 *  later, and a row moved on is no fence for a process still writing. So a checkout an earlier life held is taken only
 *  once no marked process of another owner runs in it — read by its mark and start, never by a bare pid a later process
 *  may hold. An unmarked one is a writer only where what started it has gone (an orphan: its parent init, or no longer
 *  listed) — a worker an older Briefy started before marks, or one a CLI's own clean environment stripped the mark from,
 *  left behind when its daemon died; a person's shell, with its terminal still there, is nobody's writer. What a fence
 *  reads: this machine, or a test's. */
export type Fence = { readonly table: () => Promise<Result<readonly Held[], string>>; readonly cwdsOf: (pids: readonly number[]) => Promise<ReadonlyMap<number, string>>; readonly self: Owner; readonly reads: number; readonly everyMs: number };

/** init's pid: an orphan's parent. */
const INIT = 1;

/** Every process inside `dir` of another owner: marked, by a mark not `self`'s — or unmarked, with its parent gone. */
const writersIn = async (dir: string, m: Pick<Fence, 'table' | 'cwdsOf' | 'self'>): Promise<Result<readonly Held[], string>> => {
  const [table, real] = await Promise.all([m.table(), tryCatch(() => realpath(dir))]);
  if (!table.ok) return table;
  const root = real.ok ? real.value : dir;
  const listed = new Set(table.value.map((p) => p.pid));
  const orphan = (p: Held): boolean => p.ppid === INIT || !listed.has(p.ppid);
  const theirs = (mark: string): boolean => { const owner = ownerOf(mark); return owner !== null && markOf(owner) !== markOf(m.self); };
  const others = table.value.filter((p) => (p.mark === null ? orphan(p) : theirs(p.mark)));
  const cwds = others.length === 0 ? new Map<number, string>() : await m.cwdsOf(others.map((p) => p.pid));
  return ok(others.filter((p) => { const cwd = cwds.get(p.pid) ?? ''; return cwd === root || cwd.startsWith(`${root}/`); }));
};

const writerLine = (p: Held): string => `pid ${String(p.pid)} ${p.name}, ${p.mark === null ? 'left by a program that has gone' : `started by ${String(ownerOf(p.mark)?.pid ?? '?')}`}`;

/** Null once no other owner's process runs in `dir` — read again every `everyMs`, `reads` times in all, while the boot's
 *  reap and sweep stop what an earlier life left — else what still runs there, or why the table could not say. */
export const fenceIn = async (dir: string, m: Fence): Promise<string | null> => {
  for (let read = 1; ; read += 1) {
    const found = await writersIn(dir, m);
    if (found.ok && found.value.length === 0) return null;
    if (read >= m.reads) return found.ok ? `an earlier worker still runs in its checkout (${found.value.map(writerLine).join('; ')})` : `nothing could say no earlier worker still runs in its checkout: ${found.error}`;
    await sleep(m.everyMs);
  }
};

/** Up to ten seconds: the reap's two-second grace and its kill, with the table read again on either side. */
const FENCE_READS = 6;
const FENCE_EVERY_MS = 2000;
export const THIS_FENCE: Fence = { table: () => heldTable(), cwdsOf, self: thisOwner(), reads: FENCE_READS, everyMs: FENCE_EVERY_MS };

/** The machine a sweep reads and signals: this one, or a test's. */
export type Sweeper = { readonly table: () => Promise<Result<readonly Held[], string>>; readonly kill: (pid: number, signal: NodeJS.Signals) => void; readonly graceMs: number; readonly self: number };

const GRACE_MS = 2000;
export const THIS_MACHINE: Sweeper = { table: heldTable, kill: (pid, signal) => process.kill(pid, signal), graceMs: GRACE_MS, self: process.pid };

export type Swept = { readonly count: number; readonly kb: number; readonly forced: number };

/** Only groups owned by the selected legs, never the daemon's or another live leader's. Keep their original members
 *  so escalation still reaches an unmarked child after the leader exits, without signalling a reused group number. */
const groupsOf = (picked: readonly Held[], table: readonly Held[], self: number): readonly (readonly Held[])[] => {
  const ownGroup = table.find((p) => p.pid === self)?.pgid;
  const groups = new Set(picked.flatMap((p) => p.pgid !== undefined && Number.isSafeInteger(p.pgid) && p.pgid > 1 && p.pgid !== ownGroup && p.pgid !== self ? [p.pgid] : []));
  return [...groups].filter((g) => !table.some((p) => p.pid === g && !picked.includes(p))).map((g) => table.filter((p) => p.pgid === g));
};

const sameProcess = (p: Held, q: Held): boolean => q.pid === p.pid && q.mark === p.mark && Math.abs(q.start - p.start) <= SAME_ROW_S;
const signalGroups = (groups: readonly (readonly Held[])[], table: readonly Held[], m: Sweeper, signal: NodeJS.Signals): { readonly failures: string[]; readonly sent: ReadonlySet<number> } => {
  const failures: string[] = [];
  const sent = new Set<number>();
  for (const members of groups) {
    const pgid = members[0]?.pgid;
    if (pgid === undefined || !members.some((p) => table.some((q) => q.pgid === pgid && sameProcess(p, q)))) continue;
    const result = attempt(() => { m.kill(-pgid, signal); });
    if (result.ok) sent.add(pgid);
    else if (!('code' in result.error && result.error.code === 'ESRCH')) failures.push(`could not send ${signal} to process group ${String(pgid)}: ${result.error.message}`);
  }
  return { failures, sent };
};

/** Each process `picked` from the table asked to stop, then — after the grace — told, where the table still holds that
 *  very process: its pid, its start and its mark. A table that cannot be read again forces nothing. */
const stopPicked = async (picked: (table: readonly Held[]) => readonly Held[], m: Sweeper): Promise<Result<Swept, string>> => {
  const table = await m.table();
  if (!table.ok) return table;
  const selected = picked(table.value), groups = groupsOf(selected, table.value, m.self);
  const termed = signalGroups(groups, table.value, m, 'SIGTERM'), { failures } = termed;
  // The ask of its group reached a member too: it can end and be reaped before the ask of its own pid (ESRCH).
  const asked = selected.filter((p) => attempt(() => { m.kill(p.pid, 'SIGTERM'); }).ok || (p.pgid !== undefined && termed.sent.has(p.pgid)));
  if (asked.length === 0 && groups.length === 0) return ok({ count: 0, kb: 0, forced: 0 });
  await sleep(m.graceMs);
  const again = await m.table();
  const deaf = again.ok ? again.value.filter((q) => asked.some((p) => sameProcess(p, q))) : [];
  const killed = again.ok ? signalGroups(groups, again.value, m, 'SIGKILL') : { failures: [], sent: new Set<number>() };
  failures.push(...killed.failures);
  // A successful group kill already forced its surviving marked members. A second, PID kill races their exit (ESRCH).
  const forced = deaf.filter((p) => (p.pgid !== undefined && killed.sent.has(p.pgid)) || attempt(() => { m.kill(p.pid, 'SIGKILL'); }).ok);
  return failures.length === 0 ? ok({ count: asked.length, kb: asked.reduce((sum, p) => sum + p.kb, 0), forced: forced.length }) : err(failures.join('; '));
};

/** Each stray asked to stop, then told (`stopPicked`). */
export const sweepStrays = (m: Sweeper = THIS_MACHINE): Promise<Result<Swept, string>> => stopPicked((table) => strays(table, m.self), m);

/** A leg's end: every process still carrying its mark (`legMark`) asked to stop, then told — wherever it runs, whatever
 *  group it leads, its parent gone or not. Never another leg's, nor its owner's own: a mark that names no leg is
 *  refused, as it would name the owner's every process. */
export const endLeg = (leg: string, m: Sweeper = THIS_MACHINE): Promise<Result<Swept, string>> =>
  LEG.test(leg) && ownerOf(leg) !== null ? stopPicked((table) => table.filter((p) => p.mark === leg && p.pid !== m.self), m) : Promise.resolve(err(`not a leg's mark: ${leg}`));

/** Native ownership needs observation of absence, rather than a successful signal attempt. Other sweep callers
 * retain their existing contract. Keep original owned groups in view even if a child dropped its mark. */
const rememberChildren = (previous: Held[], members: readonly Held[]): void => { for (const member of members) if (!previous.some((p) => p.pid === member.pid && Math.abs(p.start - member.start) <= SAME_ROW_S)) previous.push(member); };
export const endLegConfirmed = async (leg: string, m: Sweeper = THIS_MACHINE, close?: () => Promise<void>, previous: Held[] = []): Promise<Result<Swept, string>> => {
  const before = await m.table();
  const table = before.ok ? before.value : [], picked = table.filter((p) => p.mark === leg && p.pid !== m.self);
  const safeGroups = groupsOf(picked, table, m.self).flat();
  const members = [...picked, ...safeGroups], groups = new Set(safeGroups.map((p) => p.pgid));
  rememberChildren(previous, members);
  const closed = await tryCatch(() => close?.() ?? Promise.resolve());
  if (!before.ok) { await endLeg(leg, m); return before; }
  const failures: string[] = closed.ok ? [] : [closed.error.message];
  const observed: Sweeper = {
    ...m,
    table: async () => { const read = await m.table(); if (!read.ok) failures.push(read.error); return read; },
    kill: (pid, signal) => { const sent = attempt(() => { m.kill(pid, signal); }); if (!sent.ok) { failures.push(sent.error.message); throw sent.error; } },
  };
  const ended = await endLeg(leg, observed);
  if (!ended.ok) return ended;
  const after = await observed.table();
  if (!after.ok) return after;
  if (failures.length > 0) return err(failures.join('; '));
  const remains = after.value.some((p) => p.pid !== m.self && (p.mark === leg || (p.pgid !== undefined && groups.has(p.pgid)) || previous.some((original) => original.pid === p.pid && Math.abs(original.start - p.start) <= SAME_ROW_S)));
  return remains ? err('Native leg cleanup remains unresolved; tracked processes are still present.') : ended;
};

const processes = (n: number): string => `${String(n)} process${n === 1 ? '' : 'es'}`;
const mb = (kb: number): string => megabytes(kb * KB);

/** The sweep in one line, or null when it stopped nothing. */
export const sweptStraysLine = (s: Swept): string | null =>
  s.count === 0 ? null : `stopped ${processes(s.count)} Briefy started whose owner had gone (${mb(s.kb)})${s.forced === 0 ? '' : ` · ${String(s.forced)} ignored the ask and were killed`}`;

const SWEEP_EVERY_MIN = 10;
const SWEEP_EVERY_MS = SWEEP_EVERY_MIN * MIN_S * MS;

/** The sweep now and then every `everyMs`, its line in `log`; a table it cannot read is said once until it changes.
 *  The answer stops the clock. */
export const sweepEvery = (log: (line: string) => void, everyMs: number = SWEEP_EVERY_MS, m: Sweeper = THIS_MACHINE): (() => void) => {
  let said = '';
  let sweeping = false;
  const once = async (): Promise<void> => {
    if (sweeping) return;
    sweeping = true;
    const swept = await sweepStrays(m);
    sweeping = false;
    const line = swept.ok ? sweptStraysLine(swept.value) : said === swept.error ? null : `could not read the process table to sweep: ${swept.error}`;
    said = swept.ok ? '' : swept.error;
    if (line !== null) log(line);
  };
  void once();
  const clock = setInterval(() => { void once(); }, everyMs);
  clock.unref();
  return () => { clearInterval(clock); };
};

const TOP = 10;

/** What Briefy holds now, for the doctor: the daemon and what runs under it, and every marked process — a stray among
 *  them said as one. `daemon` is the pid file's, 0 with none. */
export const footprint = (table: readonly Held[], daemon: number, self: number = process.pid): { readonly detail: string; readonly more: readonly string[] } => {
  const head = daemon > 0 ? table.filter((p) => p.pid === daemon) : [];
  const marked = table.filter((p) => p.mark !== null && ownerOf(p.mark) !== null);
  const held = [...new Map([...head, ...(head.length === 0 ? [] : treeUnder(table, daemon)), ...marked].filter((p) => p.pid !== self).map((p) => [p.pid, p])).values()];
  if (held.length === 0) return { detail: 'nothing — no daemon is running and no process Briefy started is left', more: [] };
  const sum = (rows: readonly Held[]): number => rows.reduce((total, p) => total + p.kb, 0);
  const lost = strays(table, daemon > 0 ? daemon : self).filter((p) => held.includes(p));
  const parts = [`${processes(held.length)} · ${mb(sum(held))}`, head[0] === undefined ? 'no daemon running' : `daemon ${String(daemon)} ${mb(head[0].kb)}`, ...(lost.length === 0 ? [] : [`${processes(lost.length)} whose owner is gone (${mb(sum(lost))}), stopped by the daemon's next sweep`])];
  const top = [...held].sort((a, b) => b.kb - a.kb);
  return { detail: parts.join(' · '), more: [...top.slice(0, TOP).map((p) => `· ${String(p.pid)} ${p.name} ${mb(p.kb)}`), ...(top.length > TOP ? [`… and ${String(top.length - TOP)} more`] : [])] };
};
