// No server outlives its task (`reap.ts`): proof run 7 left a Vite server listening 38 minutes after its task. What
// listens inside the checkout goes; what listens elsewhere, and what runs there without listening, stays.
// No worker outlives its daemon: a daemon killed hard left its worker in its checkout, handed to launchd. At the next
// start what an earlier life left there goes; a process with a live parent, and anything outside, stays.
import { afterEach, describe, expect, it } from 'vitest';
import { reapEarlierLife, reapOnEnd, reapTask, workingDaemon } from './reap.js';
import { createBus } from '../core/events.js';
import { attempt } from '../core/result.js';
import { commandsOf, cwdsOf } from './weigh.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { ended, onHost, signalPid } from './jail-fixture.js';

const SERVER = "require('http').createServer(() => undefined).listen(0, '127.0.0.1', () => console.log('up'))";
const started: ChildProcess[] = [];

/** A node process in `cwd`: a server that says "up" once it listens, or one that only waits. */
const run = (cwd: string, o: { readonly listens: boolean }): Promise<ChildProcess> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', o.listens ? SERVER : 'setInterval(() => undefined, 1000); console.log("up")'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    started.push(child);
    child.stdout.once('data', () => {
      resolve(child);
    });
  });

const gone = (child: ChildProcess): Promise<boolean> => (child.exitCode !== null || child.signalCode !== null ? Promise.resolve(true) : new Promise((r) => child.once('exit', () => { r(true); })));

afterEach(() => {
  for (const c of started.splice(0)) c.kill('SIGKILL');
});

describe('a checkout whose task ended', () => {
  // `lsof` names the listeners, and a jail has none to run.
  onHost('has the servers inside it stopped, and nothing else', async () => {
    const checkout = mkdtempSync(join(tmpdir(), 'briefy-reap-'));
    const elsewhere = mkdtempSync(join(tmpdir(), 'briefy-keep-'));
    const server = await run(checkout, { listens: true });
    const theirs = await run(elsewhere, { listens: true });
    const shell = await run(checkout, { listens: false });
    expect(await reapTask(checkout, { over: false })).toEqual({ servers: 1, orphans: 0 });
    expect(await gone(server)).toBe(true);
    expect(theirs.exitCode).toBeNull();
    expect(shell.exitCode).toBeNull();
  }, 20_000);
});

/** A process on a machine of the test's own: who it is, who started it, and where it runs. */
type Row = { readonly pid: number; readonly ppid: number; readonly cwd: string; readonly command?: string };

/** The pid an orphan is handed to: launchd on macOS, init on Linux. */
const LAUNCHD = 1;

/** A sweep that stopped nothing and sent no signal. */
const NOTHING = { stopped: { servers: 0, orphans: 0 }, said: [] };

/** A machine of `rows` and every signal sent to it, in order. Nothing on it listens but `listening`; a `deaf` process
 *  lives through the ask and leaves only when told; a `dead` one is gone before the sweep — every other pid lives. */
const machineOf = (rows: readonly Row[], o: { readonly listening?: readonly number[]; readonly deaf?: readonly number[]; readonly dead?: readonly number[] } = {}) => {
  const said: string[] = [];
  const gone = new Set<number>(o.dead ?? []);
  const machine = {
    table: () => Promise.resolve(rows.map((r) => ({ pid: r.pid, ppid: r.ppid, kb: 0 }))),
    cwdsOf: (pids: readonly number[]) => Promise.resolve(new Map(rows.filter((r) => pids.includes(r.pid)).map((r) => [r.pid, r.cwd] as const))),
    commands: (pids: readonly number[]) => Promise.resolve(new Map(rows.filter((r) => pids.includes(r.pid)).map((r) => [r.pid, r.command ?? 'node -e x'] as const))),
    servers: () => Promise.resolve(o.listening ?? []),
    kill: (pid: number, signal?: string | number): true => {
      if (gone.has(pid)) throw new Error(`kill ESRCH ${String(pid)}`);
      if (signal === 0) return true;
      said.push(`${String(signal)} ${String(pid)}`);
      if (signal === 'SIGKILL' || !(o.deaf ?? []).includes(pid)) gone.add(pid);
      return true;
    },
    ended: (pid: number) => gone.has(pid),
  };
  return { said, machine };
};

describe('a daemon starting after one that was killed', () => {
  const home = mkdtempSync(join(tmpdir(), 'briefy-life-'));
  const worktrees = join(home, 'worktrees');
  mkdirSync(worktrees);
  const root = realpathSync(worktrees);

  /** What the start sweep did on a machine of `rows`: how many it stopped of each, and every signal it sent. */
  const swept = async (rows: readonly Row[], o: Parameters<typeof machineOf>[1] = {}) => {
    const { said, machine } = machineOf(rows, o);
    return { stopped: await reapEarlierLife(worktrees, machine), said };
  };

  it('keeps the holder’s tree, including room servers, and reaps an unrelated orphan', async () => {
    const rows = [
      { pid: 901, ppid: LAUNCHD, cwd: home },
      { pid: 902, ppid: 901, cwd: `${root}/room-1` },
      { pid: 903, ppid: 902, cwd: `${root}/room-1` },
      { pid: 904, ppid: LAUNCHD, cwd: `${root}/task-2` },
    ];
    const { said, machine } = machineOf(rows, { listening: [903, 904] });
    expect(await reapEarlierLife(worktrees, machine, [901])).toEqual({ servers: 1, orphans: 0 });
    expect(said).toEqual(['SIGTERM 904']);
  });

  it('stops the worker an earlier life left in a checkout, and what it started there: asked, then told', async () => {
    const rows = [
      { pid: 101, ppid: LAUNCHD, cwd: `${root}/task-1` },
      { pid: 102, ppid: 101, cwd: `${root}/task-1/packages/app` },
      { pid: 103, ppid: 101, cwd: '/private/tmp' },
    ];
    expect(await swept(rows, { deaf: [101] })).toEqual({ stopped: { servers: 0, orphans: 2 }, said: ['SIGTERM 101', 'SIGTERM 102', 'SIGKILL 101'] });
  });

  // Front-door E4 (D18): a deaf worker that went in the grace, its pid handed to another program, was told by its number.
  it('never tells a pid that runs another command than the one it was asked under: the number came back', async () => {
    const { said, machine } = machineOf([{ pid: 101, ppid: LAUNCHD, cwd: `${root}/task-1`, command: 'node worker.js' }], { deaf: [101] });
    let reads = 0;
    const reused = { ...machine, commands: (pids: readonly number[]) => { reads += 1; return Promise.resolve(new Map(pids.map((p) => [p, reads === 1 ? 'node worker.js' : '/usr/bin/vim notes.md'] as const))); } };
    await reapEarlierLife(worktrees, reused);
    expect(said).toEqual(['SIGTERM 101']);
  });

  it.each([
    ['a process whose parent is alive: a person’s shell in a checkout, and this daemon’s own worker', [
      { pid: 200, ppid: LAUNCHD, cwd: '/' },
      { pid: 201, ppid: 200, cwd: `${root}/task-2` },
      { pid: 202, ppid: process.pid, cwd: `${root}/task-3` },
    ]],
    ['an orphan outside the checkouts', [{ pid: 301, ppid: LAUNCHD, cwd: '/Users/dev/project' }]],
    ['an orphan of another home, even one whose path begins with this one’s', [{ pid: 401, ppid: LAUNCHD, cwd: `${realpathSync(home)}-dev/worktrees/task-1` }]],
  ])('keeps %s', async (_what, rows) => {
    expect(await swept(rows)).toEqual(NOTHING);
  });

  it('never reaches this daemon’s own tree, even when an earlier life’s worker started this daemon', async () => {
    const rows = [
      { pid: 501, ppid: LAUNCHD, cwd: `${root}/task-4` },
      { pid: process.pid, ppid: 501, cwd: realpathSync(home) },
      { pid: 502, ppid: process.pid, cwd: `${root}/task-4` },
    ];
    expect(await swept(rows)).toEqual({ stopped: { servers: 0, orphans: 1 }, said: ['SIGTERM 501'] });
  });

  it('counts a server an earlier life left once, as a server', async () => {
    expect(await swept([{ pid: 601, ppid: LAUNCHD, cwd: `${root}/task-5` }], { listening: [601] })).toEqual({ stopped: { servers: 1, orphans: 0 }, said: ['SIGTERM 601'] });
  });
});

// S127 (2026-10-15): a second daemon's start sweep stopped 3 processes in the checkouts of daemon 51483, which was alive
// and busy — a task failed with "worker session ended". A slot's folder names the daemon that cut it.
describe('a daemon starting while the one that cut a checkout is alive', () => {
  const home = mkdtempSync(join(tmpdir(), 'briefy-owner-'));
  const worktrees = join(home, 'worktrees');
  mkdirSync(worktrees);
  const root = realpathSync(worktrees);
  /** Its worker, gone to launchd; what the worker started, in a folder of the checkout; and a server it left. */
  const leftIn = (slot: string): readonly Row[] => [
    { pid: 701, ppid: LAUNCHD, cwd: slot },
    { pid: 702, ppid: 701, cwd: `${slot}/packages/app` },
    { pid: 703, ppid: LAUNCHD, cwd: slot },
  ];
  const sweptIn = async (owner: number, dead: readonly number[]) => {
    const { said, machine } = machineOf(leftIn(`${root}/repo-1/briefy/slot-${String(owner)}-2c22858e-9`), { listening: [703], dead });
    return { stopped: await reapEarlierLife(worktrees, machine), said };
  };

  it('leaves every process in that checkout running, however busy its daemon is', async () => {
    expect(await sweptIn(51483, [])).toEqual(NOTHING);
  });

  it('still sweeps the checkout of a daemon that is gone', async () => {
    expect(await sweptIn(51483, [51483])).toEqual({ stopped: { servers: 1, orphans: 2 }, said: ['SIGTERM 703', 'SIGTERM 701', 'SIGTERM 702'] });
  });

  it('still sweeps a checkout named for this daemon’s own pid: an earlier life whose number came back', async () => {
    expect((await sweptIn(process.pid, [])).stopped).toEqual({ servers: 1, orphans: 2 });
  });
});

// S132 (2026-10-16): task #360's worker left 20 `nohup` loops behind, handed to launchd; the end of its task stopped
// only what listened. A task done or failed now loses what it left in its own checkout, and nothing elsewhere.
/** The pids of idle `sleep`s left behind: each started by a shell that exits at once, so launchd is its parent. */
const left: number[] = [];

/** An idle process left in `cwd` the way `nohup … &` leaves one: its parent gone, so launchd's child. */
const leave = (cwd: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const sh = spawn('/bin/sh', ['-c', 'sleep 600 >/dev/null 2>&1 & echo $!'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    let said = '';
    sh.stdout.on('data', (chunk: Buffer) => { said += chunk.toString(); });
    // `close`, not `exit`: the shell can be gone before its line is read, and no pid would read as pid 0.
    sh.once('close', () => {
      const pid = Number(said.trim());
      if (pid <= 1) { reject(new Error(`the shell named no process it left: “${said}”`)); return; }
      left.push(pid);
      resolve(pid);
    });
  });

const alive = (pid: number): boolean => !ended(pid);

/** This machine as the sweep reads it — where each process runs, what listens, the signal — but for its process
 *  table, which a worker's jail may not read (`ps`): `pids` are launchd's, as `leave` made them. */
const thisMachineWith = (pids: readonly number[]) => ({
  table: () => Promise.resolve(pids.map((pid) => ({ pid, ppid: 1, kb: 0 }))),
  cwdsOf,
  commands: commandsOf,
  servers: () => Promise.resolve([]),
  kill: signalPid,
  ended,
});

afterEach(() => {
  for (const pid of left.splice(0)) attempt(() => signalPid(pid, 'SIGKILL'));
});

/** A home of the test's own: its worktrees, two checkouts this daemon cut there, and a folder outside every checkout. */
const homeOfTasks = () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'briefy-end-')));
  const worktrees = join(home, 'worktrees');
  const slot = (n: number): string => join(worktrees, 'repo-1', 'briefy', `slot-${String(process.pid)}-3b5c18a8-${String(n)}`);
  const outside = join(home, 'elsewhere');
  for (const dir of [slot(1), slot(2), outside]) mkdirSync(dir, { recursive: true });
  return { home, worktrees, ending: slot(1), other: slot(2), outside };
};

describe('a task that ends', () => {
  onHost('stops what it left in its checkout, and nothing in another task’s or outside every checkout', async () => {
    const at = homeOfTasks();
    const [ending, other, outside] = [await leave(at.ending), await leave(at.other), await leave(at.outside)];
    // A sweep that finds nothing says nothing: where each runs is read first, so a miss is named here and not waited out.
    expect(await cwdsOf([ending, other, outside])).toEqual(new Map([[ending, at.ending], [other, at.other], [outside, at.outside]]));
    const bus = createBus();
    const said = new Promise<string>((resolve) => {
      reapOnEnd({ bus, worktreeOf: (id) => (id === '1' ? at.ending : at.other), log: resolve, worktrees: at.worktrees, machine: thisMachineWith([ending, other, outside]) });
    });
    bus.emit({ type: 'task.done', taskId: '1', summary: 'did it', confidence: 1, workerId: 'w1', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null });
    expect(await said).toBe('stopped 1 process(es) task #1 left in its checkout');
    expect([alive(ending), alive(other), alive(outside)]).toEqual([false, true, true]);
  }, 20_000);

  onHost('leaves what a paused task left running, for its resume, as before', async () => {
    const at = homeOfTasks();
    const pid = await leave(at.ending);
    expect(await reapTask(at.ending, { over: false, worktrees: at.worktrees }, thisMachineWith([pid]))).toEqual({ servers: 0, orphans: 0 });
    expect(alive(pid)).toBe(true);
  }, 20_000);
});

describe('the end of a task, on a machine of the test’s own', () => {
  const at = homeOfTasks();
  /** What the end sweep of `checkout` did on a machine of `rows`: how many it stopped of each, and every signal sent. */
  const ended = async (checkout: string, rows: readonly Row[], o: Parameters<typeof machineOf>[1] = {}) => {
    const { said, machine } = machineOf(rows, o);
    return { stopped: await reapTask(checkout, { over: true, worktrees: at.worktrees }, machine), said };
  };

  it('stops an orphan in its checkout and what it started there, never this daemon’s own children', async () => {
    const rows = [
      { pid: 101, ppid: LAUNCHD, cwd: at.ending },
      { pid: 102, ppid: 101, cwd: join(at.ending, 'src') },
      { pid: 103, ppid: process.pid, cwd: at.ending },
      { pid: 104, ppid: 103, cwd: at.ending },
    ];
    expect(await ended(at.ending, rows)).toEqual({ stopped: { servers: 0, orphans: 2 }, said: ['SIGTERM 101', 'SIGTERM 102'] });
  });

  it('keeps the holder’s tree: the holder stands in the home, and nothing under it is an orphan', async () => {
    const rows = [
      { pid: 901, ppid: LAUNCHD, cwd: at.home },
      { pid: 902, ppid: 901, cwd: at.ending },
      { pid: 903, ppid: 902, cwd: at.ending },
    ];
    expect(await ended(at.ending, rows)).toEqual(NOTHING);
  });

  it.each([
    ['another task’s checkout', () => at.other],
    ['a folder outside every checkout', () => at.outside],
    ['the worktrees folder itself', () => at.worktrees],
    ['a checkout of another home whose path begins with this one’s', () => `${at.worktrees}-dev/repo-1`],
  ])('never reaches an orphan in %s', async (_where, cwd) => {
    expect(await ended(at.ending, [{ pid: 301, ppid: LAUNCHD, cwd: cwd() }])).toEqual(NOTHING);
  });

  it('sweeps no orphan where the task’s folder is not under the worktrees, only its servers as before', async () => {
    const rows = [{ pid: 401, ppid: LAUNCHD, cwd: at.outside }, { pid: 402, ppid: LAUNCHD, cwd: at.outside }];
    expect(await ended(at.outside, rows, { listening: [402] })).toEqual({ stopped: { servers: 1, orphans: 0 }, said: ['SIGTERM 402'] });
  });

  it('leaves a checkout whose folder names another daemon still alive (S127), and sweeps it once that one is gone', async () => {
    const theirs = join(at.worktrees, 'repo-1', 'briefy', 'slot-51483-2c22858e-9');
    mkdirSync(theirs, { recursive: true });
    const rows = [{ pid: 701, ppid: LAUNCHD, cwd: theirs }, { pid: 703, ppid: LAUNCHD, cwd: theirs }];
    expect(await ended(theirs, rows, { listening: [703] })).toEqual(NOTHING);
    expect((await ended(theirs, rows, { listening: [703], dead: [51483] })).stopped).toEqual({ servers: 1, orphans: 1 });
  });
});

describe('the daemon a starting one must wait on', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'briefy-working-')));
  const worktrees = join(home, 'worktrees');
  const OLD = 51483;
  mkdirSync(join(worktrees, 'repo-ab', 'briefy', `slot-${String(OLD)}-2c22858e-1`), { recursive: true });
  mkdirSync(join(worktrees, 'repo-ab', 'task-7'), { recursive: true });

  /** A machine where `OLD` is alive unless `dead`, a daemon of ours unless not `ours`, and standing in `cwd`. */
  const asked = (o: { readonly dead?: boolean; readonly ours?: boolean; readonly cwd?: string }) =>
    workingDaemon(worktrees, home, {
      kill: (pid: number): true => {
        if (pid !== OLD || o.dead === true) throw new Error(`kill ESRCH ${String(pid)}`);
        return true;
      },
      ended: (pid: number) => pid !== OLD || o.dead === true,
      ours: () => o.ours ?? true,
      cwdsOf: (pids) => Promise.resolve(new Map(pids.map((pid) => [pid, o.cwd ?? home] as const))),
    });

  it('is the living daemon of ours, standing in this home, whose slot is there', async () => {
    expect(await asked({})).toBe(OLD);
  });

  it.each([
    ['its daemon is gone', { dead: true }],
    ['the number now names a process that is no daemon of ours', { ours: false }],
    ['the daemon of ours with that number serves another home', { cwd: '/Users/dev/.briefy-other' }],
  ])('is none when %s', async (_why, o) => {
    expect(await asked(o)).toBeNull();
  });
});
