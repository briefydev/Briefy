// The client is a script, so the only honest test of it is the command a developer types (R29): the real
// `briefy`, with the real BRIEFY_HOME, in a child process. bugs #9 (2026-09-05): an empty variable, a home that
// is a regular file and a read-only one each answered with a raw V8 stack out of `mkdir`/`open` and node's own
// internals on screen, and the `doctor` run before it said the daemon "starts itself when you run briefy".
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { createServer } from 'node:net';
import { socketAnswers } from './core/paths.js';
import { HOST } from './core/budgets.js';
import { writeConfig } from './core/config.js';
import { repoKey } from './core/same-path.js';
import { SIGN_IN_THEN, SIGN_IN_WAYS } from './providers/logins.js';
import { HELP } from './verbs.js';
import { gitSync } from './workers/fixture.js';
import { onHost } from './workers/jail-fixture.js';
import { homeSocketTooLong } from './workers/scratch.js';

const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
const repo = dirname(dirname(cli));

type Ran = { readonly code: number | null; readonly out: string; readonly said: string };

/** `env` replaces this process's environment for the child, so a test can take variables away, not only add them. */
type Where = { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv };

/** Every path here fails before a daemon is spawned, except the tests that start one on purpose — always away from
 *  this checkout (`away`), never in it. */
const runCli = (home: string, args: readonly string[], where: Where = {}): Promise<Ran> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: where.cwd ?? repo, env: { ...(where.env ?? process.env), BRIEFY_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let said = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c: string) => {
      out += c;
    });
    child.stderr.on('data', (c: string) => {
      said += c;
    });
    child.on('close', (code) => {
      resolve({ code, out, said });
    });
  });

let root = '';
beforeAll(async () => {
  // Leave room for handover-slots and the worker socket reservation, including macOS's /private prefix.
  root = await mkdtemp('/tmp/bc-');
  await writeFile(join(root, 'file'), 'not a home\n');
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** What the run must never end in, whichever home it was given: a stack frame, a path of node's own, an errno. */
const refusedCleanly = (ran: Ran): string => {
  expect(ran.said).not.toMatch(/node:internal|at async|Error:/u);
  expect(ran.code).toBe(1);
  return ran.said;
};

describe('a BRIEFY_HOME briefy cannot live in', () => {
  onHost('refuses a home at daemon startup when only its worker sockets are too long', async () => {
    const home = `/tmp/${'h'.repeat(HOST.socketPathBytes - 66)}`;
    const diagnosis = await runCli(home, ['doctor']);
    expect(diagnosis.out).toMatch(/^✗ daemon .*BRIEFY_HOME=\/tmp\/briefy/mu);
    expect(diagnosis.code).toBe(1);
    const ran = await runCli(home, ['daemon']);
    const said = refusedCleanly(ran);
    expect(`${ran.out}${said}`.trim().split('\n')).toHaveLength(1);
    expect(said).toContain('cannot listen: worker scratch:');
    expect(said).toContain(`a unix socket path must stay under ${String(HOST.socketPathBytes)}`);
    expect(said).toContain('BRIEFY_HOME=/tmp/briefy');
    expect(existsSync(join(home, 'daemon.pid'))).toBe(false);
  });

  it('says what is wrong with the variable when it is set but empty, and shows no stack', async () => {
    const said = refusedCleanly(await runCli('', []));
    expect(said).toContain('BRIEFY_HOME is set to an empty string');
    expect(said).toContain('unset it to use ~/.briefy');
  });

  it('names the file standing where the home should be', async () => {
    const said = refusedCleanly(await runCli(join(root, 'file'), []));
    expect(said).toContain(`${join(root, 'file')} is a file, not a directory`);
    expect(said).toContain('set BRIEFY_HOME to a directory');
  });

  it('stops doctor promising a daemon that starts itself, and stops the store answering in SQLite', async () => {
    const ran = await runCli(join(root, 'file'), ['doctor']);
    const daemon = ran.out.split('\n').find((l) => /^\S+ daemon /u.test(l)) ?? '';
    expect(daemon).toContain('✗');
    expect(daemon).toContain('is a file, not a directory');
    expect(ran.out).not.toContain('it starts itself when you run briefy');
    expect(ran.out).not.toContain('unable to open database file');
    expect(ran.code).toBe(1);
  });
});

/** The version is the manifest's, read here the way the client must read it: from nothing but package.json. */
const manifest = z.object({ version: z.string() });

// `briefy --version` is the one thing an install can be asked without a home, a daemon or a screen — a bare
// `briefy` opens the client, and a script that probed with it hung and left orphans (2026-09-14). The home is
// the file: a client that went looking for a daemon anyway is refused before it could start one, so this test
// fails instead of leaving what it was written to prevent.
describe('briefy --version', () => {
  it.each(['--version', '-v'])('%s prints the package version, exits 0, and touches nothing', async (flag) => {
    const home = join(root, 'file');
    const ran = await runCli(home, [flag]);
    const { version } = manifest.parse(JSON.parse(await readFile(join(repo, 'package.json'), 'utf8')));
    expect(ran.out).toBe(`${version}\n`);
    expect(ran.said).toBe('');
    expect(ran.code).toBe(0);
    expect(await readFile(home, 'utf8')).toBe('not a home\n');
  });

  it('is listed by --help', async () => {
    const ran = await runCli(join(root, 'file'), ['--help']);
    expect(ran.out).toContain('briefy --version');
    expect(ran.code).toBe(0);
  });
});

/** A home nothing has made yet: the proof that a run started nothing is that the directory is still not there. */
const freshHome = (name: string): string => join(root, name);

const startedNothing = (ran: Ran, o: { readonly home: string; readonly code: number }): void => {
  expect(ran.code).toBe(o.code);
  expect(existsSync(o.home)).toBe(false);
};

// The launch audit (2026-09-14): `briefy help`, `briefy status` and `briefy memory` each opened the full-screen
// client and started a daemon, with no terminal on either end, and hung until killed — leaving both behind.
describe('a command line briefy does not know', () => {
  it.each(['status', 'stop-it', '--verison'])('%s prints the help, exits 2, and starts nothing', async (word) => {
    const home = freshHome(`unknown${word}`);
    const ran = await runCli(home, [word]);
    expect(ran.said).toContain(`no such command: ${word}`);
    expect(ran.said).toContain(HELP);
    expect(ran.out).toBe('');
    startedNothing(ran, { home, code: 2 });
  });

  it('answers `briefy help` with the help', async () => {
    const ran = await runCli(freshHome('help-word'), ['help']);
    expect(ran.out).toBe(`${HELP}\n`);
    expect(ran.code).toBe(0);
  });

  it('names both forms of memory when neither is given, and starts nothing', async () => {
    const home = freshHome('memory-bare');
    const ran = await runCli(home, ['memory']);
    expect(ran.said).toContain('briefy memory export');
    startedNothing(ran, { home, code: 2 });
  });

  it('refuses to open the client without a terminal, in one line, and starts nothing', async () => {
    const home = freshHome('no-tty');
    const ran = await runCli(home, []);
    expect(ran.said.trim().split('\n')).toHaveLength(1);
    expect(ran.said).toContain('needs a terminal');
    startedNothing(ran, { home, code: 1 });
  });
});

const called = z.object({ id: z.number(), method: z.string() });

/** A stand-in daemon on a home's socket: it answers `daemon.held` and `repos.list` with the running tasks it is given, records every
 *  method it is asked, and goes away when asked to stop — the way the real one does. */
const fakeDaemon = async (home: string, running: number | null): Promise<{ readonly asked: readonly string[]; readonly close: () => Promise<void> }> => {
  await mkdir(home, { recursive: true });
  const asked: string[] = [];
  const server = createServer((socket) => {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      for (const line of chunk.split('\n').filter((l) => l !== '')) {
        const { id, method } = called.parse(JSON.parse(line));
        asked.push(method);
        const listed = running === null ? 'not a list' : [{ repo: '/r', name: 'r', attached: true, tasks: running, counts: { running, 'needs you': 0 } }];
        const held = running === null ? 'not a list' : Array.from({ length: running }, (_, i) => ({ id: String(i + 1), repo: 'r', doing: 'running' }));
        const result = method === 'repos.list' ? listed : method === 'daemon.held' ? held : 'stopping';
        socket.write(`${JSON.stringify({ id, result })}\n`);
        if (method === 'daemon.stop') {
          socket.end();
          server.close();
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(join(home, 'briefy.sock'), resolve));
  return {
    asked,
    close: () =>
      new Promise((resolve) => {
        if (server.listening) server.close(() => {
          resolve();
        });
        else resolve();
      }),
  };
};

/** A folder that is no repo, a HOME with no login in it, and no `*_API_KEY` in the environment: a daemon here boots
 *  the offline room and spawns no worker, so a test can start a real one without a model. */
const away = async (): Promise<{ readonly cwd: string; readonly env: NodeJS.ProcessEnv }> => {
  const cwd = join(root, 'away');
  await mkdir(cwd, { recursive: true });
  const keyless = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.endsWith('_API_KEY')));
  return { cwd, env: { ...keyless, HOME: cwd } };
};

describe('briefy stop', () => {
  it('says no daemon is running when none is, exits 0, and makes no home', async () => {
    const home = freshHome('stop-none');
    const ran = await runCli(home, ['stop']);
    expect(ran.out).toContain('no daemon is running');
    startedNothing(ran, { home, code: 0 });
  });

  onHost('never signals the live process a stale pid file names', async () => {
    const home = freshHome('stop-stranger');
    await mkdir(home, { recursive: true });
    const stranger = spawn('sleep', ['30']);
    await writeFile(join(home, 'daemon.pid'), String(stranger.pid));
    const ran = await runCli(home, ['stop']);
    expect(ran.code).toBe(0);
    expect(stranger.exitCode).toBeNull();
    expect(stranger.signalCode).toBeNull();
    stranger.kill();
  });

  onHost('refuses while tasks are running, and --force stops it anyway', async () => {
    const home = freshHome('stop-busy');
    const fake = await fakeDaemon(home, 2);
    const refused = await runCli(home, ['stop']);
    expect(refused.said).toContain('2 tasks hold a worker on this daemon — #1 in r: running · #2 in r: running');
    expect(refused.said).toContain('briefy stop --force');
    expect(refused.code).toBe(1);
    expect(fake.asked).not.toContain('daemon.stop');
    const forced = await runCli(home, ['stop', '--force']);
    expect(fake.asked).toContain('daemon.stop');
    expect(forced.out).toContain('stopped');
    expect(forced.code).toBe(0);
    await fake.close();
  });

  onHost('refuses a daemon whose answer says nothing readable: unknown is not idle', async () => {
    const home = freshHome('stop-unknown');
    const fake = await fakeDaemon(home, null);
    const refused = await runCli(home, ['stop']);
    expect(refused.said).toContain('did not say whether tasks are running');
    expect(refused.code).toBe(1);
    expect(fake.asked).not.toContain('daemon.stop');
    await fake.close();
  });
});

describe('briefy restart', () => {
  // `root` is made in `beforeAll`, after this block is collected: the home is named when it is used, not here.
  afterAll(async () => {
    await runCli(freshHome('restart'), ['stop', '--force']);
  });

  onHost('starts a daemon when none runs, replaces a running one, and stop takes it down', async () => {
    const home = freshHome('restart');
    const where = await away();
    const started = await runCli(home, ['restart'], where);
    expect(started.out).toContain('started');
    expect(started.code).toBe(0);
    expect((await socketAnswers(join(home, 'briefy.sock'))).answering).toBe(true);
    const first = await readFile(join(home, 'daemon.pid'), 'utf8');
    const again = await runCli(home, ['restart'], where);
    expect(again.out).toContain('restarted');
    expect(await readFile(join(home, 'daemon.pid'), 'utf8')).not.toBe(first);
    const stopped = await runCli(home, ['stop'], where);
    expect(stopped.code).toBe(0);
    expect((await socketAnswers(join(home, 'briefy.sock'))).answering).toBe(false);
  });
});

// 2026-09-25, on the owner's machine: `briefy restart` waited for the old daemon's socket to go quiet and started the
// new one while the old was still closing its work — its pid file still named it — so the new one left ("another
// daemon is starting") and the old one finished: no daemon at all. A daemon mid-shutdown is waited for, not obeyed.
/** An old daemon's few seconds of shutdown and a real daemon's boot, with room for a loaded machine. */
const HANDOVER_TEST_MS = 45_000;

describe('a daemon that starts while another finishes its shutdown', () => {
  it('keeps the longest daemon fixture home within the worker socket budget', () => {
    expect(homeSocketTooLong(freshHome('handover-slots'))).toBe('');
  });

  afterAll(async () => {
    for (const name of ['handover', 'handover-two', 'handover-slots']) await runCli(freshHome(name), ['stop', '--force']);
  });

  /** An old daemon closing its work: its socket is gone, its pid file names it, and it exits after `ms`. Its command
   *  line is a daemon's (`…/daemon.js`), so a new one cannot mistake it for a stranger holding a stale number; it
   *  stands in its home, as a booted daemon does. `pidAt` elsewhere is a pid file that does not name it. */
  const closing = async (home: string, ms: number, pidAt = join(home, 'daemon.pid')): Promise<ReturnType<typeof spawn>> => {
    await mkdir(home, { recursive: true });
    const bin = await mkdtemp(join(tmpdir(), 'briefy-old-'));
    await writeFile(join(bin, 'daemon.js'), `const { writeFileSync, rmSync } = require('node:fs'); const pid = process.argv[2]; writeFileSync(pid, String(process.pid)); setTimeout(() => { rmSync(pid, { force: true }); process.exit(0); }, ${String(ms)});`);
    const old = spawn(process.execPath, [join(bin, 'daemon.js'), pidAt], { cwd: home, stdio: 'ignore' });
    for (let i = 0; i < 50 && !existsSync(pidAt); i += 1) await new Promise((r) => setTimeout(r, 20));
    return old;
  };

  /** The moment a daemon first answers on `home`'s socket, or 30 s on. */
  const answered = async (home: string): Promise<void> => {
    for (let i = 0; i < 300 && !(await socketAnswers(join(home, 'briefy.sock'))).answering; i += 1) await new Promise((r) => setTimeout(r, 100));
  };

  onHost('waits for the old one to go, then takes over — and the restart says started', async () => {
    const home = freshHome('handover');
    const old = await closing(home, 6000);
    const started = await runCli(home, ['restart'], await away());
    expect(started.out).toContain('started');
    expect(started.code).toBe(0);
    expect(old.exitCode).toBe(0);
    expect((await socketAnswers(join(home, 'briefy.sock'))).answering).toBe(true);
  }, HANDOVER_TEST_MS);

  // Two starters waiting on the same old daemon — a restart and an open client's reconnect — wake together when it
  // goes. The claim after a handover is the atomic one, so one boots and the other leaves it the socket.
  onHost('gives two starters that waited on it one daemon, not two', async () => {
    const home = freshHome('handover-two');
    const old = await closing(home, 3000);
    // Started away from this checkout: one started in it took it for its repo and cut warm slots there — branches and
    // worktrees left in the developer's own repo by a test (row 53; two on 2026-10-03, at the commit under test).
    const where = await away();
    const env = { ...where.env, BRIEFY_HOME: home };
    const slots = (): string => gitSync(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads/briefy/slot-*']);
    const before = slots();
    const starters = [0, 1].map(() => spawn(process.execPath, [cli, 'daemon'], { cwd: where.cwd, env, stdio: 'ignore' }));
    await answered(home);
    await new Promise((r) => setTimeout(r, 1500));
    expect(old.exitCode).toBe(0);
    const running = starters.filter((c) => c.exitCode === null);
    expect(running.map((c) => String(c.pid))).toEqual([(await readFile(join(home, 'daemon.pid'), 'utf8')).trim()]);
    // The other stepped aside (exit 0): not a second boot that only died on the store's lock (exit 1).
    expect(starters.filter((c) => c.exitCode !== null).map((c) => c.exitCode)).toEqual([0]);
    await runCli(home, ['stop', '--force']);
    expect(slots()).toBe(before);
  }, HANDOVER_TEST_MS);

  // S127 (2026-10-15): daemon 37977 claimed with no word while daemon 51483 still ran its workers — so the pid file
  // named no live daemon — and its start sweep stopped them. One still working its checkouts is waited on all the same.
  onHost('waits for a daemon still working its checkouts, even where the pid file does not name it', async () => {
    const home = freshHome('handover-slots');
    const old = await closing(home, 6000, join(await mkdtemp(join(tmpdir(), 'briefy-elsewhere-')), 'daemon.pid'));
    await mkdir(join(home, 'worktrees', 'repo-0', 'briefy', `slot-${String(old.pid)}-abcd-1`), { recursive: true });
    const where = await away();
    const started = spawn(process.execPath, [cli, 'daemon'], { cwd: where.cwd, env: { ...where.env, BRIEFY_HOME: home }, stdio: 'ignore' });
    await answered(home);
    expect(old.exitCode).toBe(0);
    expect(started.exitCode).toBeNull();
    expect((await readFile(join(home, 'daemon.pid'), 'utf8')).trim()).toBe(String(started.pid));
  }, HANDOVER_TEST_MS);
});

// Nothing signed in used to read "log into a coding CLI or set an API key (R22)": which CLI, which variable, and a
// rule id no newcomer can look up. The ways are the providers' own list, printed under the row.
describe('briefy doctor with nothing signed in', () => {
  it('names every way to give briefy a model with own calls off, and no rule id', async () => {
    const where = await away();
    const home = freshHome('doctor-none');
    await mkdir(home, { recursive: true });
    // This generic sign-in list is the separate-call path; the default names selected CLI routes instead.
    expect((await writeConfig(join(home, 'config.json'), { ownCalls: { [repoKey(where.cwd)]: 'off' } })).ok).toBe(true);
    const ran = await runCli(home, ['doctor'], where);
    expect(ran.out).not.toMatch(/\(R\d+\)/u);
    const models = ran.out.split('\n').find((l) => l.includes(' models ')) ?? '';
    // A machine running Ollama has a model with no sign-in at all; the list is for every other machine.
    if (models.startsWith('✓')) return;
    for (const way of SIGN_IN_WAYS) expect(ran.out).toContain(way);
    expect(ran.out).toContain(SIGN_IN_THEN);
  });
});
