// **Briefy cleans up after itself** (the owner, 2026-10-18: "it should auto clean its mess"): every process it starts
// carries its owner, and a sweep stops each one whose owner is gone — never one without a mark, never one that only
// holds a stray's pid now. The table is a seam here, so all of it runs in the jail; reading the machine's own table
// is the host's (the jail refuses `ps`).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '../core/git-output.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as logs from '../core/log.js';
import { err, ok, type Result } from '../core/result.js';
import { tempDir, tempRepo, until } from './fixture.js';
import { spawnEnv } from './env.js';
import { ended, onHost, signalGroup, signalPid } from './jail-fixture.js';
import { endLeg, endLegConfirmed, etimeSeconds, fenceIn, footprint, heldTable, legMark, ownerOf, procRow, psRow, sessionTable, strays, sweepEvery, sweepStrays, sweptStraysLine, tooSlowToJudge, type Fence, type Held, type Sweeper } from './owned.js';
import { asLaunched, BORN, markOf, OPENED, OWNER, ownChildren, thisOwner } from './owner-mark.js';
import { darwinVariables } from './process-env.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const NOW = 1_792_000_000;
const row = (pid: number, o: Partial<Held> = {}): Held => ({ pid, ppid: 1, kb: 1024, start: NOW - 100, mark: null, name: `p${String(pid)}`, ...o });
const legGroup = (mark: string, child: Partial<Held> = {}) => ({ leader: row(601, { mark, pgid: 601 }), child: row(602, { pgid: 601, ...child }) });
/** A daemon that is still there, and the mark of one long gone. */
const LIVE = row(500, { start: NOW - 1000 });
const LIVE_MARK = markOf({ pid: 500, start: NOW - 1000 });
const GONE_MARK = markOf({ pid: 600, start: NOW - 5000 });

type Sent = [number, NodeJS.Signals];
/** The sweeper addresses either a process or an explicitly selected group. */
const signalOwned: Sweeper['kill'] = (pid, signal) => { if (pid < 0) signalGroup(-pid, signal); else signalPid(pid, signal); };
/** A machine whose table reads `reads` in turn (the last again), and that writes down each signal it is sent. */
const machine = (reads: readonly Result<readonly Held[], string>[], refuse: readonly number[] = []): { readonly m: Sweeper; readonly sent: Sent[] } => {
  const sent: Sent[] = [];
  let n = 0;
  const table = (): Promise<Result<readonly Held[], string>> => Promise.resolve(reads[Math.min(n++, reads.length - 1)] ?? err('no reading'));
  const kill = (pid: number, signal: NodeJS.Signals): void => {
    if (refuse.includes(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    sent.push([pid, signal]);
  };
  return { m: { table, kill, graceMs: 0, self: 9999 }, sent };
};
/** One sweep of such a machine: what it answered and the signals it sent, in order. */
const swept = async (reads: readonly Result<readonly Held[], string>[], refuse: readonly number[] = []): Promise<{ readonly answer: Awaited<ReturnType<typeof sweepStrays>>; readonly sent: Sent[] }> => {
  const { m, sent } = machine(reads, refuse);
  return { answer: await sweepStrays(m), sent };
};
/** `pids` as the table holds them, each mark read off its own environment by the kernel — `/proc`, or KERN_PROCARGS2
 *  on macOS — never by `ps`, which the jail refuses. A process gone, or with no mark, has no row. */
const markedRows = async (pids: readonly number[]): Promise<readonly Held[]> => {
  if (process.platform === 'linux') return (await Promise.all(pids.map((pid) => procRow(pid, 0, (path) => readFile(path, 'utf8'))))).filter((p): p is Held => p !== null && p.mark !== null);
  const marks = await darwinVariables(pids, OWNER);
  if (!marks.ok) throw new Error(marks.error);
  return pids.flatMap((pid) => { const mark = marks.value.get(pid) ?? null; return mark === null ? [] : [row(pid, { mark })]; });
};
/** `end` on the machine, with a real orphan `child` and a process `kept` beside it: the orphan gone after, `kept` left
 *  alive, and both stopped after the case whatever it found. */
const endsAlone = async (child: number, kept: ChildProcess, end: (pid: number) => Promise<void>): Promise<void> => {
  try {
    const { pid } = kept;
    if (pid === undefined) throw new Error('the process kept beside it has no pid');
    await end(pid);
    expect(await until(() => ended(child), 5000)).toBe(true);
    expect(ended(pid)).toBe(false);
  } finally {
    kept.kill('SIGKILL');
    if (!ended(child)) signalPid(child, 'SIGKILL');
  }
};
/** One stray, 601, asked to stop and gone by the second look. */
const ONE_ASKED = { answer: ok({ count: 1, kb: 1024, forced: 0 }), sent: [[601, 'SIGTERM']] };

// First in the file: the module's launch mark is taken once, by the first `ownChildren`.
describe('the mark', () => {
  it('validates a group before signalling it, and keeps pid signals positive', () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    for (const pid of [undefined, 0, 1, -2, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => signalGroup(pid, 'SIGTERM')).toThrow(RangeError);
      expect(() => signalPid(pid, 'SIGTERM')).toThrow(RangeError);
    }
    expect(kill).not.toHaveBeenCalled();
    signalOwned(-601, 'SIGTERM');
    signalOwned(602, 'SIGKILL');
    expect(kill.mock.calls).toEqual([[-601, 'SIGTERM'], [602, 'SIGKILL']]);
  });

  it('leaves an environment as it is until this process takes its children, then hands the launch mark on', () => {
    vi.spyOn(performance, 'timeOrigin', 'get').mockReturnValue(1_792_339_780_500);
    const env: NodeJS.ProcessEnv = { PATH: '/bin', [OWNER]: '7.1700000000' };
    expect(asLaunched(env)).toBe(env);
    ownChildren(env);
    expect(env[OWNER]).toBe(`${String(process.pid)}.1792339781`);
    // The word that a daemon started it stays, and the sweep reads none of it.
    expect(asLaunched(env)).toEqual({ PATH: '/bin', [OWNER]: '7.1700000000', [BORN]: '1' });
    expect(env[OWNER]).toBe(`${String(process.pid)}.1792339781`);
    ownChildren({});
    expect(asLaunched({ A: '1', [OWNER]: 'mine' })).toEqual({ A: '1', [OWNER]: '7.1700000000' });
  });

  // 2026-10-27: the merge queue's runner, started by the hook of a daemon's own `/merge` push, carried the daemon's mark,
  // so the next daemon's sweep stopped its full run — "killed by signal 15" at 14:56 and 21:13, each after a restart.
  it('hands a push’s hook the mark this process was launched with, never its own', async () => {
    const [repo, origin] = await Promise.all([tempRepo(), tempDir()]);
    execFileSync('git', ['init', '-q', '--bare', origin]);
    const seen = join(repo, 'seen');
    mkdirSync(join(repo, 'hooks'));
    writeFileSync(join(repo, 'hooks', 'pre-push'), `#!/bin/sh\nprintf '%s' "$${OWNER}" > '${seen}'\n`, { mode: 0o755 });
    execFileSync('git', ['-C', repo, 'config', 'core.hooksPath', 'hooks']);
    vi.stubEnv(OWNER, `${String(process.pid)}.1`);
    try {
      expect((await git(repo, ['push', '-q', origin, 'HEAD:refs/heads/queue/x'])).ok).toBe(true);
      expect(readFileSync(seen, 'utf8')).toBe('7.1700000000');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('names this process by its pid and the second it started', () => {
    // T6 / R1 (2026-10-22): process origin, rounded on both sides of the half-second.
    const origin = vi.spyOn(performance, 'timeOrigin', 'get');
    for (const { timeOrigin, start } of [{ timeOrigin: 1_792_339_780_499, start: 1_792_339_780 }, { timeOrigin: 1_792_339_780_500, start: 1_792_339_781 }]) {
      origin.mockReturnValue(timeOrigin);
      const me = thisOwner();
      expect(me).toEqual({ pid: process.pid, start });
      expect(markOf(me)).toBe(`${String(process.pid)}.${String(start)}`);
      expect(ownerOf(markOf(me))).toEqual({ pid: process.pid, start });
    }
  });

  it('reads only a mark Briefy writes, never init, a bare pid or a number past safe', () => {
    expect(ownerOf('41.1792339780')).toEqual({ pid: 41, start: 1_792_339_780 });
    // A leg's mark names the process that ran the leg.
    expect(ownerOf('41.1792339780.3')).toEqual({ pid: 41, start: 1_792_339_780 });
    expect(['', 'abc', '41', '41.0', '1.1792339780', '0.5', '-3.5', '41.17x', ' 41.17', '99999999999999999999.1', '41.17.', '41.17.x', '41.17.3.4'].map(ownerOf)).toEqual(Array(13).fill(null));
  });

  it('is carried by every fork of a test run, as the run’s own', () => {
    expect(ownerOf(process.env[OWNER] ?? '')?.pid).toBe(process.ppid);
  });
});

describe('the table', () => {
  it('reads how long a process ran as ps says it', () => {
    expect(['05:03', '02:05:03', '3-02:05:03', 'x', '', '3-05:03'].map(etimeSeconds)).toEqual([303, 7503, 266_703, null, null, null]);
  });

  // The state column came in with S245: a zombie is listed with its pid and start, and read as a living owner.
  it('reads ps metadata with a separately verified environment mark, and no zombie', () => {
    const line = `  4321     1 Ss   3-02:05:03   2048 4321 /usr/local/bin/bun /x/src/daemon.ts daemon PATH=/bin ${OWNER}=41.1792339780`;
    expect(psRow(line, NOW, '41.1792339780')).toEqual({ pid: 4321, ppid: 1, kb: 2048, pgid: 4321, start: NOW - 266_703, mark: '41.1792339780', name: 'bun daemon.ts' });
    expect(psRow('  77 1 S 00:01 10 77 /bin/sh -c sleep 9', NOW)?.mark).toBeNull();
    expect(['PID PPID STAT ELAPSED RSS PGID COMMAND', '', 'garbage', '1 2 S forever 3 1 x', '10468 18389 Z       02:44:56      0 10468 <defunct>'].map((l) => psRow(l, NOW))).toEqual([null, null, null, null, null]);
  });

  // macOS's own library is missing on any other system, so its load fails there as a broken one's would.
  it.runIf(process.platform !== 'darwin')('says that environments could not be read, and never that none carries a mark', async () => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform');
    if (real === undefined) throw new Error('this process names no platform');
    Object.defineProperty(process, 'platform', { ...real, value: 'darwin' });
    try { expect(await darwinVariables([process.pid], OWNER)).toEqual(err(expect.stringContaining('the environments of processes could not be read'))); } finally { Object.defineProperty(process, 'platform', real); }
  });

  /** A Mac whose `ps` runs `script`, and whose library that reads environments does not load. */
  const onMac = async (script: string, run: () => Promise<void>): Promise<void> => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform'), bin = await tempDir();
    if (real === undefined) throw new Error('this process names no platform');
    writeFileSync(join(bin, 'ps'), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
    vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
    Object.defineProperty(process, 'platform', { ...real, value: 'darwin' });
    try { await run(); } finally { Object.defineProperty(process, 'platform', real); vi.unstubAllEnvs(); }
  };
  it.runIf(process.platform !== 'darwin')('stands with no marks where no environment could be read, said once in the log, and is an error for a session’s end alone', async () => {
    const said = vi.spyOn(logs, 'log').mockImplementation(() => undefined);
    await onMac("echo '41 1 S 00:01 10 41 node server.js'", async () => {
      const unmarked = ok([expect.objectContaining({ pid: 41, mark: null })]);
      expect([await heldTable(), await heldTable()]).toEqual([unmarked, unmarked]);
      expect(said.mock.calls).toEqual([[expect.stringContaining('the environments of processes could not be read')]]);
      expect(await sessionTable()).toEqual(err(expect.stringContaining('the environments of processes could not be read')));
    });
  });
  it.runIf(process.platform !== 'darwin')('is an error for a session’s end where the system does not answer', () => onMac('exec sleep 60', async () => {
    expect(await sessionTable(50)).toEqual(err('the process table could not be read in time'));
  }));

  // A process that leaves while the table is read: its row is dropped and the rest stand, so the doctor still says them.
  it('reads a /proc row, and drops a process whose files went as it was read', async () => {
    const stat = `321 (bun x) S 77 321 ${Array(16).fill('0').join(' ')} 12345 0 0`;
    const files = new Map([['/proc/321/stat', stat], ['/proc/321/status', 'Name:\tbun\nVmRSS:\t    2048 kB\n'], ['/proc/321/environ', `PATH=/bin\0${OWNER}=41.1792339780\0`], ['/proc/400/stat', stat.replace('321', '400')], ['/proc/400/status', 'Name:\tbun\n'], ['/proc/500/stat', stat.replace('321 (bun x) S', '500 (bun x) Z')], ['/proc/500/status', 'Name:\tbun\n']]);
    const read = (path: string): Promise<string> => {
      const text = files.get(path);
      return text === undefined ? Promise.reject(new Error(`ENOENT ${path}`)) : Promise.resolve(text);
    };
    expect(await procRow(321, 1000, read)).toEqual({ pid: 321, ppid: 77, pgid: 321, kb: 2048, start: 1123, mark: '41.1792339780', name: 'bun x' });
    expect(await procRow(400, 1000, read)).toEqual({ pid: 400, ppid: 77, pgid: 321, kb: 0, start: 1123, mark: null, name: 'bun x' });
    expect(await procRow(322, 1000, read)).toBeNull();
    // Where a session's processes are looked for, one that cannot be read is told from one that carries no mark.
    expect([await procRow(321, 1000, read, OPENED), await procRow(400, 1000, read, OPENED)]).toMatchObject([{ mark: null }, { mark: null, unread: true }]);
    expect(await procRow(321, 1000, read, OPENED)).not.toHaveProperty('unread');
    // Ended and not yet collected by its parent (`Z`): no row, as `ps`'s zombie has none.
    expect(await procRow(500, 1000, read)).toBeNull();
  });
});

describe('the sweep', () => {
  it('finds a marked process whose owner is gone, and none without a mark, of a live owner or of its own', () => {
    const table = [
      LIVE,
      row(501, { ppid: 500, mark: LIVE_MARK }),
      row(601, { mark: GONE_MARK }),
      row(602),
      row(603, { mark: 'x.y' }),
      row(604, { mark: '1.5' }),
      row(9999, { mark: GONE_MARK }),
      row(9998, { ppid: 9999, mark: GONE_MARK }),
      // A leg of each: the gone daemon's is a stray with it, the live one's is not.
      row(606, { mark: `${GONE_MARK}.3` }),
      row(502, { mark: `${LIVE_MARK}.1` }),
    ];
    expect(strays(table, 9999).map((p) => p.pid)).toEqual([601, 606]);
  });

  it('counts an owner gone once its pid is held by a process that started later', () => {
    const reused = row(600, { start: NOW - 10 });
    expect(strays([reused, row(601, { mark: GONE_MARK })], 9999).map((p) => p.pid)).toEqual([601]);
    expect(strays([row(600, { start: NOW - 5000 + 30 }), row(601, { mark: GONE_MARK })], 9999)).toEqual([]);
  });

  it('asks a stray to stop and leaves an unmarked process alone', async () => {
    const before = [LIVE, row(601, { mark: GONE_MARK }), row(602)];
    expect(await swept([ok(before), ok([LIVE, row(602)])])).toEqual(ONE_ASKED);
  });

  // The ask of a group can end and reap its leader before the ask of that leader's own pid: it was asked all the same.
  it('counts a stray whose group ask ended it before the ask of its own pid', async () => {
    const leader = row(601, { mark: GONE_MARK, pgid: 601 });
    expect(await swept([ok([leader]), ok([])], [601])).toEqual({ answer: ok({ count: 1, kb: 1024, forced: 0 }), sent: [[-601, 'SIGTERM']] });
  });

  it.each([false, true])('kills a stray that ignored the ask, never a reused pid, with a group: %s', async (grouped) => {
    const deaf = row(601, { mark: GONE_MARK, ...(grouped ? { pgid: 601 } : {}) });
    const left = row(605, { mark: GONE_MARK });
    const { m, sent } = machine([ok([deaf, left]), ok([deaf, { ...left, start: left.start + 100 }])]);
    let groupKilled = false;
    const kill: Sweeper['kill'] = (pid, signal) => {
      // Linux's /proc row includes pgid. The group kill can reap the child before the PID kill: ESRCH is then real.
      if (pid === 601 && groupKilled) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      m.kill(pid, signal);
      if (pid === -601 && signal === 'SIGKILL') groupKilled = true;
    };
    expect({ answer: await sweepStrays({ ...m, kill }), sent }).toEqual({
      answer: ok({ count: 2, kb: 2048, forced: 1 }),
      sent: grouped ? [[-601, 'SIGTERM'], [601, 'SIGTERM'], [605, 'SIGTERM'], [-601, 'SIGKILL']] : [[601, 'SIGTERM'], [605, 'SIGTERM'], [601, 'SIGKILL']],
    });
  });

  it('ends only its own leg’s processes, and refuses a mark that names no leg', async () => {
    const [mine, theirs] = [`${LIVE_MARK}.1`, `${LIVE_MARK}.2`];
    const table = [LIVE, row(501, { ppid: 9, mark: mine }), row(502, { mark: theirs }), row(503, { mark: LIVE_MARK }), row(504), row(9999, { mark: mine })];
    const leg = machine([ok(table), ok([LIVE])]);
    expect(await endLeg(mine, leg.m)).toEqual(ok({ count: 1, kb: 1024, forced: 0 }));
    expect(leg.sent).toEqual([[501, 'SIGTERM']]);
    const owner = machine([ok(table)]);
    expect(await endLeg(LIVE_MARK, owner.m)).toEqual(err(`not a leg's mark: ${LIVE_MARK}`));
    expect(owner.sent).toEqual([]);
  });

  it.each(['leg end or kill', 'daemon restart'])('ends the group after its leader exits on %s, including an unmarked child', async (ending) => {
    const mark = `${ending === 'daemon restart' ? GONE_MARK : LIVE_MARK}.1`;
    const { leader, child } = legGroup(mark);
    const other = row(603, { mark: `${LIVE_MARK}.2`, pgid: 603 });
    const daemon = row(9999, { pgid: 9000 });
    const wrapper = row(604, { mark, pgid: 9000 });
    const before = [LIVE, leader, child, other, daemon, wrapper];
    const { m, sent } = machine([ok(before), ok([LIVE, child, other, daemon])]);
    const result = ending === 'daemon restart' ? await sweepStrays(m) : await endLeg(mark, m);
    expect(result).toEqual(ok({ count: 2, kb: 2048, forced: 0 }));
    expect(sent).toEqual([[-601, 'SIGTERM'], [601, 'SIGTERM'], [604, 'SIGTERM'], [-601, 'SIGKILL']]);
  });

  it('does not escalate a reused group or signal a group led by another owner', async () => {
    const mark = `${LIVE_MARK}.1`;
    const mine = row(601, { mark, pgid: 601 });
    const other = row(700, { pgid: 700 });
    const shared = row(701, { mark, pgid: 700 });
    const { m, sent } = machine([ok([mine, other, shared]), ok([{ ...mine, start: mine.start + 100 }, other])]);
    expect(await endLeg(mark, m)).toEqual(ok({ count: 2, kb: 2048, forced: 0 }));
    expect(sent).toEqual([[-601, 'SIGTERM'], [601, 'SIGTERM'], [701, 'SIGTERM']]);
  });

  it('still terminates the marked process when a jail refuses its group', async () => {
    const mark = `${LIVE_MARK}.1`;
    const { m, sent } = machine([ok([row(601, { mark, pgid: 601 })]), ok([])], [-601]);
    expect(await endLeg(mark, m)).toEqual(ok({ count: 1, kb: 1024, forced: 0 }));
    expect(sent).toEqual([[601, 'SIGTERM']]);
  });

  it.each(['SIGTERM', 'SIGKILL'] as const)('reports an unexpected group %s failure and continues cleanup', async (failedSignal) => {
    const mark = `${LIVE_MARK}.1`;
    const { leader, child } = legGroup(mark);
    const other = row(610, { mark, pgid: 610 }), otherChild = row(611, { pgid: 610 });
    const { m, sent } = machine([ok([leader, child, other, otherChild]), ok([child, otherChild])]);
    const kill: Sweeper['kill'] = (pid, signal) => {
      m.kill(pid, signal);
      if (pid === -601 && signal === failedSignal) throw Object.assign(new Error('denied'), { code: 'EPERM' });
    };
    expect(await endLeg(mark, { ...m, kill })).toEqual(err(`could not send ${failedSignal} to process group 601: denied`));
    expect(sent).toEqual([[-601, 'SIGTERM'], [-610, 'SIGTERM'], [601, 'SIGTERM'], [610, 'SIGTERM'], [-601, 'SIGKILL'], [-610, 'SIGKILL']]);
  });

  // Part 16 (2026-10-28): nine E91 daemons a worker's evals started held 28 door ports apiece an hour after their leg,
  // under launchd, each in a group of its own, their stdin ended. A leg's child as deaf, its parent gone, is ended with
  // its leg — and another leg's is not. Its mark is read off the process by the kernel, as the jail refuses `ps`.
  onHost('ends a leg’s child that ignores stdin, its hang-up and the ask, orphaned in a group of its own, and no other leg’s', async () => {
    const deaf = "process.on('SIGTERM', () => undefined); process.on('SIGHUP', () => undefined); process.stdin.resume(); setInterval(() => undefined, 1000); console.log('deaf');";
    const orphaning = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(deaf)}], { detached: true, stdio: ['pipe', 'pipe', 'ignore'] }); c.stdin.end(); c.stdout.once('data', () => { console.log(c.pid); process.exit(0); });`;
    // Both marks name this still-live test process: another file's stray sweep has no claim on either orphan.
    const [leg, other] = [legMark(), legMark()];
    const parent = spawn(process.execPath, ['-e', orphaning], { env: spawnEnv({ port: 0, leg }), stdio: ['ignore', 'pipe', 'ignore'] });
    const child = await new Promise<number>((resolve) => parent.stdout.once('data', (d: Buffer) => { resolve(Number(d.toString().trim())); }));
    const beside = spawn(process.execPath, ['-e', deaf], { env: spawnEnv({ port: 0, leg: other }), stdio: ['pipe', 'pipe', 'ignore'] });
    await endsAlone(child, beside, async (pid) => {
      await Promise.all([new Promise((resolve) => { parent.once('exit', resolve); }), new Promise((resolve) => { beside.stdout.once('data', resolve); })]);
      expect((await markedRows([child, pid])).map((p) => p.mark)).toEqual([leg, other]);
      const ended = await endLeg(leg, { table: async () => ok(await markedRows([child, pid])), kill: signalOwned, graceMs: 0, self: process.pid });
      expect(ended.ok ? [ended.value.count, ended.value.forced] : ended.error).toEqual([1, 1]);
    });
  });

  it('forces nothing when the table cannot be read again, and counts no stray the signal could not reach', async () => {
    const reads = [ok([row(601, { mark: GONE_MARK }), row(605, { mark: GONE_MARK })]), err('ps: operation not permitted')];
    expect(await swept(reads, [605])).toEqual(ONE_ASKED);
  });

  it('says a table it cannot read, and sends nothing', async () => {
    expect(await swept([err('ps: operation not permitted')])).toEqual({ answer: err('ps: operation not permitted'), sent: [] });
  });

  it('says what it stopped in one line, and nothing when it stopped nothing', () => {
    expect(sweptStraysLine({ count: 0, kb: 0, forced: 0 })).toBeNull();
    expect(sweptStraysLine({ count: 2, kb: 2048, forced: 0 })).toBe('stopped 2 processes Briefy started whose owner had gone (2.0 MB)');
    expect(sweptStraysLine({ count: 1, kb: 1024, forced: 1 })).toBe('stopped 1 process Briefy started whose owner had gone (1.0 MB) · 1 ignored the ask and were killed');
  });

  it('sweeps at once and on its clock, and says a table it cannot read once until what it says changes', async () => {
    vi.useFakeTimers();
    let said = 'ps: operation not permitted';
    let reads = 0;
    const lines: string[] = [];
    const m: Sweeper = { table: () => { reads += 1; return Promise.resolve(err(said)); }, kill: () => undefined, graceMs: 0, self: 9999 };
    const stop = sweepEvery((line) => lines.push(line), 5, m);
    try {
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(lines).toEqual(['could not read the process table to sweep: ps: operation not permitted']);
      await vi.advanceTimersToNextTimerAsync();
      await vi.advanceTimersToNextTimerAsync();
      expect(reads).toBe(3);
      expect(lines).toEqual(['could not read the process table to sweep: ps: operation not permitted']);
      said = 'ps: gone';
      await vi.advanceTimersToNextTimerAsync();
      expect(reads).toBe(4);
      expect(lines).toEqual(['could not read the process table to sweep: ps: operation not permitted', 'could not read the process table to sweep: ps: gone']);
    } finally {
      stop();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('logs the line of a sweep that stopped a stray', async () => {
    vi.useFakeTimers();
    const { m, sent } = machine([ok([row(601, { mark: GONE_MARK })]), ok([])]);
    const table = vi.fn(m.table);
    const lines: string[] = [];
    const stop = sweepEvery((line) => lines.push(line), 60_000, { ...m, table });
    try {
      expect(table).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(0);
      expect(table).toHaveBeenCalledTimes(2);
      expect(sent).toEqual([[601, 'SIGTERM']]);
      expect(lines).toEqual(['stopped 1 process Briefy started whose owner had gone (1.0 MB)']);
    } finally {
      stop();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  // The Done-when's own case, on the machine: a marked child, its owner killed, the sweep — and an unmarked process
  // beside it untouched.
  onHost('stops a marked child once its owner is killed, and leaves an unmarked process alive', async () => {
    const owned = new URL('./owner-mark.ts', import.meta.url).pathname;
    const script = `const { ownChildren } = await import(${JSON.stringify(owned)}); ownChildren(); const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], { detached: true, stdio: 'ignore' }); console.log(c.pid); setInterval(() => undefined, 1000);`;
    const owner = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
    const child = await new Promise<number>((resolve) => owner.stdout.once('data', (d: Buffer) => { resolve(Number(d.toString().trim())); }));
    const unmarkedEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== OWNER));
    const unmarked = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)', `${OWNER}=${GONE_MARK}`], { stdio: 'ignore', env: unmarkedEnv });
    await endsAlone(child, unmarked, async () => {
      await new Promise((resolve) => { owner.once('exit', resolve); owner.kill('SIGKILL'); });
      const watched = new Set([owner.pid, child, unmarked.pid]);
      const table = async (): Promise<Result<readonly Held[], string>> => {
        const all = await heldTable();
        return all.ok ? ok(all.value.filter((p) => watched.has(p.pid))) : all;
      };
      const before = await table();
      expect(before.ok ? before.value.find((p) => p.pid === unmarked.pid)?.mark : before.error).toBeNull();
      expect(before.ok ? before.value.find((p) => p.pid === child)?.mark : null).not.toBeNull();
      // Nothing watched is the sweeper's own: the unmarked process is spared for its want of a mark alone.
      const swept = await sweepStrays({ table, kill: signalOwned, graceMs: 500, self: 0 });
      expect(swept.ok ? swept.value.count : swept.error).toBe(1);
    });
  });
});

// Front-door E4 (D18): a checkout an earlier life held is taken only once nothing of that life runs in it, read by mark.
describe('the fence on a checkout', () => {
  const DIR = '/work/briefy/task-7';
  const SELF = { pid: 500, start: NOW - 1000 };
  const fence = (reads: readonly Result<readonly Held[], string>[], cwds: Readonly<Record<number, string>>): { readonly m: Fence; readonly read: () => number } => {
    let at = 0;
    return { m: { table: () => Promise.resolve(reads[Math.min(at++, reads.length - 1)] ?? ok([])), cwdsOf: (pids) => Promise.resolve(new Map(pids.flatMap((pid) => (cwds[pid] === undefined ? [] : [[pid, cwds[pid]] as const])))), self: SELF, reads: 3, everyMs: 0 }, read: () => at };
  };
  const OLD = row(4312, { mark: GONE_MARK, name: 'codex' });

  it('waits for an earlier life’s worker in it, and says it by pid and owner while it stays', async () => {
    const stays = fence([ok([OLD])], { 4312: `${DIR}/src` });
    expect(await fenceIn(DIR, stays.m)).toBe('an earlier worker still runs in its checkout (pid 4312 codex, started by 600)');
    expect(stays.read()).toBe(3);
    const goes = fence([ok([OLD]), ok([])], { 4312: DIR });
    expect(await fenceIn(DIR, goes.m)).toBeNull();
  });

  // The shell has its terminal (4300) still there: an unmarked process is a writer only once what started it has gone.
  it('is no fence for this life’s own, an unmarked shell, another checkout, or a reused pid that carries no mark', async () => {
    const table = ok([row(4300, { name: 'Terminal' }), row(4312, { ppid: 4300, name: 'zsh' }), row(4313, { mark: markOf(SELF) }), row(4314, { mark: GONE_MARK }), row(4315, { mark: `${markOf(SELF)}.2` })]);
    const { m } = fence([table], { 4312: DIR, 4313: DIR, 4314: '/work/briefy/task-70', 4315: DIR });
    expect(await fenceIn(DIR, m)).toBeNull();
  });

  it('waits for what a leg of an earlier life left in it, as for its worker', async () => {
    const leg = fence([ok([row(4316, { mark: `${GONE_MARK}.5`, name: 'bun daemon.ts' })])], { 4316: DIR });
    expect(await fenceIn(DIR, leg.m)).toBe('an earlier worker still runs in its checkout (pid 4316 bun daemon.ts, started by 600)');
  });

  // Front-door E4 (handoff 1.2, fence blind spots): a worker an older Briefy started before marks — or one a CLI's clean
  // environment stripped the mark from — was invisible to the fence, and a resume started a second writer beside it.
  it('waits for an unmarked process its gone parent left in it, orphaned to init or to a pid no longer listed', async () => {
    const left = fence([ok([row(4320, { name: 'node vite' }), row(4321, { ppid: 9999, name: 'claude' })])], { 4320: DIR, 4321: `${DIR}/web` });
    expect(await fenceIn(DIR, left.m)).toBe('an earlier worker still runs in its checkout (pid 4320 node vite, left by a program that has gone; pid 4321 claude, left by a program that has gone)');
  });

  it('takes nothing on a table it cannot read', async () => {
    const { m } = fence([err('ps: operation not permitted')], {});
    expect(await fenceIn(DIR, m)).toBe('nothing could say no earlier worker still runs in its checkout: ps: operation not permitted');
  });
});

describe('the footprint', () => {
  it('says there is nothing when no daemon runs and nothing Briefy started is left', () => {
    expect(footprint([row(700)], 0, 9999)).toEqual({ detail: 'nothing — no daemon is running and no process Briefy started is left', more: [] });
  });

  it('counts the daemon, what runs under it and every marked process, and names the strays among them', () => {
    const table = [row(100, { kb: 2048, start: NOW - 2000 }), row(101, { ppid: 100 }), row(601, { mark: GONE_MARK }), row(700), row(9999, { mark: GONE_MARK })];
    expect(footprint(table, 100, 9999)).toEqual({
      detail: "3 processes · 4.0 MB · daemon 100 2.0 MB · 1 process whose owner is gone (1.0 MB), stopped by the daemon's next sweep",
      more: ['· 100 p100 2.0 MB', '· 101 p101 1.0 MB', '· 601 p601 1.0 MB'],
    });
  });

  it('says no daemon runs where the pid file names none in the table, and shows ten rows of many', () => {
    const marked = Array.from({ length: 12 }, (_, i) => row(800 + i, { kb: 1024 * (i + 1), mark: LIVE_MARK }));
    const said = footprint([LIVE, ...marked], 4242, 9999);
    expect(said.detail).toBe('12 processes · 78.0 MB · no daemon running');
    expect(said.more).toHaveLength(11);
    expect(said.more[0]).toBe('· 811 p811 12.0 MB');
    expect(said.more[10]).toBe('… and 2 more');
  });
});


it.each(['confirmed', 'table failure', 'survivor', 'signal failure'] as const)('requires observed child absence for native owner release: %s', async (outcome) => {
  const mark = LIVE_MARK + '.9';
  const child = row(601, { mark });
  const final = outcome === 'survivor' ? [child] : [];
  const afterSignal = outcome === 'table failure' ? err('table unavailable') : ok(final);
  const fixture = machine([ok([child]), ok([child]), afterSignal, ok(final)], outcome === 'signal failure' ? [child.pid] : []);
  const result = await endLegConfirmed(mark, fixture.m);
  expect(result.ok).toBe(outcome === 'confirmed');
  if (outcome === 'confirmed') expect(result).toEqual(ok({ count: 1, kb: 1024, forced: 0 }));
});

it('keeps an unmarked member of the original owned group unresolved after native cleanup', async () => {
  const mark = LIVE_MARK + '.9';
  const { leader, child } = legGroup(mark);
  const fixture = machine([ok([leader, child]), ok([leader, child]), ok([child]), ok([child])]);
  expect((await endLegConfirmed(mark, fixture.m)).ok).toBe(false);
});

it('retains original group evidence when worker close removes the marked leader', async () => {
  const mark = LIVE_MARK + '.9';
  const { leader, child } = legGroup(mark);
  let closed = false;
  const fixture = machine([ok([leader, child]), ok([child]), ok([child])]);
  const table = fixture.m.table.bind(fixture.m);
  let first = true;
  const m = { ...fixture.m, table: () => { if (first) { first = false; expect(closed).toBe(false); } return table(); } };
  const result = await endLegConfirmed(mark, m, () => { closed = true; return Promise.resolve(); });
  expect(closed).toBe(true);
  expect(result.ok).toBe(false);
});

it('still closes and attempts containment when the original child snapshot cannot be read', async () => {
  const fixture = machine([err('capture failed'), ok([])]);
  const close = vi.fn(() => Promise.resolve());
  expect(await endLegConfirmed(LIVE_MARK + '.9', fixture.m, close)).toEqual(err('capture failed'));
  expect(close).toHaveBeenCalledTimes(1);
});

/** A leg's child that close left behind under another group and without its mark. */
const movedChild = () => {
  const mark = LIVE_MARK + '.9';
  const { leader, child } = legGroup(mark, { mark });
  return { mark, leader, child, moved: { ...child, mark: null, pgid: 602 } };
};

it('keeps an original child unresolved after close changes both its group and mark', async () => {
  const { mark, leader, child, moved } = movedChild();
  const fixture = machine([ok([leader, child]), ok([moved]), ok([moved])]);
  const close = vi.fn(() => Promise.resolve());
  expect((await endLegConfirmed(mark, fixture.m, close)).ok).toBe(false);
  expect(close).toHaveBeenCalledTimes(1);
});

it('does not hold or signal a foreign group after its marked member closes', async () => {
  const mark = LIVE_MARK + '.9';
  const foreign = row(700, { pgid: 700 });
  const child = row(701, { mark, pgid: 700 });
  const fixture = machine([ok([foreign, child]), ok([foreign]), ok([foreign])]);
  expect((await endLegConfirmed(mark, fixture.m, () => Promise.resolve())).ok).toBe(true);
  expect(fixture.sent).toEqual([]);
});

it('keeps original child identity through repeated cleanup attempts, without holding a reused pid', async () => {
  const { mark, leader, child, moved } = movedChild();
  const tracked: Held[] = [];
  const first = machine([ok([leader, child]), ok([moved]), ok([moved])]);
  expect((await endLegConfirmed(mark, first.m, () => Promise.reject(new Error('close failed')), tracked)).ok).toBe(false);
  const retry = machine([ok([moved]), ok([moved]), ok([moved])]);
  expect((await endLegConfirmed(mark, retry.m, undefined, tracked)).ok).toBe(false);
  const reused = { ...moved, start: moved.start + 100 };
  const cleared = machine([ok([reused]), ok([reused]), ok([reused])]);
  expect((await endLegConfirmed(mark, cleared.m, undefined, tracked)).ok).toBe(true);
  expect(cleared.sent).toEqual([]);
});

// The builder race, 2026-12-03: at load ~660 a worker was stopped mid-task. A start is the clock after `ps` less the age
// it printed, so a slow `ps` makes a living owner read as gone; such a round stops nothing.
describe('a process table read too slowly', () => {
  it('is no ground to stop anything; a quick one is', () => {
    expect(tooSlowToJudge(1000, 1004)).toBeNull();
    expect(tooSlowToJudge(1000, 1075)).toContain('took 75 s to read');
  });
});
