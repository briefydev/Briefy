// Who is at the other end of a connection. The judging is a table's, so it runs in the jail; asking the kernel for a
// real peer, and `ps`, is the host's.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection, createServer, type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Peer } from '../core/hello.js';
import { startShell } from '../harness/shell.js';
import { workerEnv } from './env.js';
import { until } from './fixture.js';
import { onHost, signalPid } from './jail-fixture.js';
import { asLaunched, asOpened, BORN, markOf, OPENED, OWNER, ownChildren } from './owner-mark.js';
import { chainOf, keptCheck, peerFrom, peerReader, pidReader } from './peer.js';
import { environmentsOf } from './process-env.js';

afterEach(() => { vi.unstubAllEnvs(); });

const SELF = { pid: 500, start: 1_792_000_000, uid: 501 };
const row = (pid: number, ppid: number, o: { readonly uid?: number; readonly tty?: boolean } = {}) => ({ pid, ppid, uid: 501, tty: true, ...o });
/** A terminal's client: launchd, the terminal's login shell, the client; and a daemon beside it with a child of its own. */
const TABLE = [row(1, 0, { uid: 0, tty: false }), row(90, 1), row(100, 90), row(500, 1, { tty: false }), row(600, 500), row(700, 600)];
type Env = Readonly<Record<string, string>>;
/** Judged with the peer's own environment read and holding `env`, and what `above` says of the processes over it. */
const judge = (rows: typeof TABLE, pid: number, env: Env | null = {}, above: Readonly<Record<number, Env>> = {}): Peer =>
  peerFrom(chainOf(rows, pid), new Map(Object.entries({ ...above, ...(env === null ? {} : { [pid]: env }) }).map(([at, said]) => [Number(at), new Map(Object.entries(said))])), SELF);

describe('what the process table proves of a peer', () => {
  it('is here in a terminal of this user’s that the daemon did not start', () => {
    expect(judge(TABLE, 100)).toBe('here');
  });

  it('is the daemon’s child by its parents, or by a mark in its environment', () => {
    expect([judge(TABLE, 600), judge(TABLE, 700)]).toEqual(['child', 'child']);
    expect([judge(TABLE, 100, { [OWNER]: markOf(SELF) }), judge(TABLE, 100, { [OWNER]: `${markOf(SELF)}.7` })]).toEqual(['child', 'child']);
  });

  it('is unknown with no terminal, as another user, with another owner’s mark, or where the table is not whole', () => {
    const without = (pid: number): typeof TABLE => TABLE.filter((p) => p.pid !== pid);
    expect(judge([...without(100), row(100, 90, { tty: false })], 100)).toBe('unknown');
    expect(judge([...without(100), row(100, 90, { uid: 502 })], 100)).toBe('unknown');
    expect(judge(TABLE, 100, { [OWNER]: markOf({ pid: 7, start: 1_791_000_000 }) })).toBe('unknown');
    expect(judge(TABLE, 100, { [OWNER]: markOf({ ...SELF, start: SELF.start - 9000 }) })).toBe('unknown');
    expect([judge(without(90), 100), judge([], 100), judge([row(100, 90), row(90, 100)], 100)]).toEqual(['unknown', 'unknown', 'unknown']);
  });

  it('is here only with its own environment read, whatever is known of the shell above it', () => {
    expect([judge(TABLE, 100, null), judge(TABLE, 100, null, { 90: {} })]).toEqual(['unknown', 'unknown']);
    expect([judge(TABLE, 100, {}), judge(TABLE, 100, {}, { 90: {} })]).toEqual(['here', 'here']);
  });

  it('is a child of Briefy’s where a daemon started it or one above it, that daemon gone', () => {
    // A program of `startShell`'s, its shell gone; then a room under its holder, which outlived the daemon it was opened by.
    const holder = [row(1, 0, { uid: 0, tty: false }), row(800, 1, { tty: false }), row(810, 800), row(820, 810)];
    expect(judge([...TABLE, row(300, 1)], 300, { [BORN]: '1' })).toBe('child');
    expect([judge(holder, 820, { [BORN]: '1' }), judge(holder, 820, null, { 800: { [BORN]: '1' } })]).toEqual(['child', 'child']);
  });
});

describe('the check of one connection', () => {
  it('is made once and kept, and asked again by the next line where it failed or had not answered', async () => {
    const answers = [(): Promise<Peer> => Promise.reject(new Error('no table')), (): Promise<Peer> => Promise.resolve('here')];
    const check = vi.fn(() => (answers.shift() ?? ((): Promise<Peer> => Promise.reject(new Error('asked too often'))))());
    const failed = keptCheck(check);
    expect([await failed(), await failed(), await failed(), check.mock.calls.length]).toEqual(['unknown', 'here', 'here', 2]);
    const late = Promise.withResolvers<Peer>();
    const slow = keptCheck(() => late.promise, 1);
    expect(await slow()).toBe('unknown');
    late.resolve('here');
    expect(await slow()).toBe('here');
  });
});

describe('what Briefy starts, and what it opens for the person', () => {
  it('says so in the environment of the first, through the scrub and past the mark, and never of the second', () => {
    vi.stubEnv(OWNER, undefined);
    vi.stubEnv(BORN, undefined);
    ownChildren();
    vi.stubEnv(OPENED, 'room-1 /home');
    const [started, opened] = [asLaunched(workerEnv()), asOpened(process.env)];
    expect([started[OWNER], started[BORN]]).toEqual([undefined, '1']);
    expect([OWNER in opened, BORN in opened, OPENED in opened, opened['PATH']]).toEqual([false, false, false, process.env['PATH']]);
  });
});

/** The daemon's side of one connection made by `open`, read as it is accepted. */
const accepted = async <T>(read: (socket: Socket) => Promise<T>, open: (path: string) => () => void): Promise<T> => {
  const path = join(mkdtempSync(join(tmpdir(), 'briefy-peer-')), 's.sock');
  let close = (): void => undefined;
  try {
    return await new Promise<T>((resolve) => {
      const server = createServer((socket) => { void read(socket).then(resolve); });
      server.listen(path, () => { const gone = open(path); close = () => { gone(); server.close(); }; });
    });
  } finally {
    close();
  }
};

describe('a real connection', () => {
  // A runtime that stops saying an accepted socket's descriptor fails here, where the daemon would only stop knowing.
  onHost('is known by the exact process that opened it, and a process this one started is its child', async () => {
    const [asks, peerOf] = await Promise.all([pidReader(), peerReader()]);
    const pidOf = asks.ok ? asks.value : () => null;
    let pid = 0;
    const read = await accepted(async (socket) => [pidOf(socket), await peerOf(socket)()], (path) => {
      const child = spawn(process.execPath, ['-e', `require('node:net').connect(${JSON.stringify(path)}); setTimeout(() => {}, 30000)`], { stdio: 'ignore' });
      pid = child.pid ?? -1;
      return () => { child.kill('SIGKILL'); };
    });
    expect(read).toEqual([pid, 'child']);
  });

  onHost('is this process’s own, or unknown where it is no socket at all', async () => {
    const told: string[] = [];
    const [asks, peerOf] = await Promise.all([pidReader(), peerReader((line) => { told.push(line); })]);
    const pidOf = asks.ok ? asks.value : () => null;
    const own = await accepted(async (socket) => [pidOf(socket), await peerOf(socket)()], (path) => { const c = createConnection(path); return () => { c.destroy(); }; });
    expect([...own, pidOf({}), await peerOf({ _handle: { fd: -1 } })(), await peerOf({})()]).toEqual([process.pid, 'self', null, 'unknown', 'unknown']);
    // Said once, however many follow.
    expect(told).toHaveLength(1);
  });

  onHost('is a child of Briefy’s for a program left running, once the shell that started it is gone', async () => {
    vi.stubEnv(OWNER, undefined);
    vi.stubEnv(BORN, undefined);
    ownChildren();
    const peerOf = await peerReader();
    const dir = mkdtempSync(join(tmpdir(), 'briefy-peer-left-'));
    const [pidFile, go] = [join(dir, 'pid'), join(dir, 'go')];
    let pid = 0;
    try {
      const read = await accepted((socket) => peerOf(socket)(), (path) => {
        const program = `const fs = require('node:fs'); const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(go)})) { clearInterval(t); require('node:net').connect(${JSON.stringify(path)}); } }, 20); setTimeout(() => process.exit(), 30000)`;
        writeFileSync(join(dir, 'left.cjs'), program);
        void startShell(dir, `'${process.execPath}' left.cjs & echo $! > '${pidFile}.part'; mv '${pidFile}.part' '${pidFile}'`, undefined, { ended: () => { writeFileSync(go, ''); } });
        return () => undefined;
      });
      expect(await until(() => existsSync(pidFile), 5000)).toBe(true);
      pid = Number(readFileSync(pidFile, 'utf8'));
      const said = (await environmentsOf([pid], [OWNER, BORN])).get(pid);
      expect([read, said?.has(OWNER), said?.get(BORN)]).toEqual(['child', false, '1']);
    } finally {
      if (pid > 0) signalPid(pid, 'SIGKILL');
    }
  });
});
