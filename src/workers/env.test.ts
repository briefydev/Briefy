import { existsSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { ChildProcess, execFile, spawnSync, type ExecException } from 'node:child_process';
import { connect, createServer, Server } from 'node:net';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { moveHome, spawnDaemon } from '../core/runtime.js';
import { checkEnv, doorAgain, doorBlock, DOORS, doorsFull, freePort, leaked, listenDoor, listenLocal, lookDoors, ownPort, prepareWorkerShells, spawnEnv, withoutSecrets, workerEnv } from './env.js';
import { workerGit } from './worker-git.js';
import { doorRange } from './door-range.js';
import * as commands from '../providers/cli-bins.js';
import * as processes from './spawn-off.js';
import { tempDir } from './fixture.js';
import { TerminalEnvironment } from './terminal-env.js';
import { terminalWith } from './terminal-env-fixture.js';
import { BORN, OWNER } from './owner-mark.js';
import { closed, heldDoors, holding } from './egress-fixture.js';
import { insideJail, onHost } from './jail-fixture.js';
import { createScratches, installsOf, picturesOf, scratchKey } from './scratch.js';
import { jailFor, jailForCheckout, jailSpecOf, type JailBackend } from './jail.js';
import { paths, toolHome } from '../core/paths.js';
import { JAILED, SOCKET_SCRATCH, socketScratch } from './jail-backend.js';
import { testRoot } from '../../vitest.config.js';
import { sbNet } from './jail-net.js';

const { logged } = vi.hoisted(() => ({ logged: vi.fn() }));
vi.mock('../core/log.js', async (original) => ({ ...(await original<typeof import('../core/log.js')>()), log: logged }));
vi.mock('node:child_process', { spy: true });
/** While `refused`, a probe of a port is told nothing answers there (`env.ts answers`): a block a test fills with its
 *  own listeners, whatever this machine's doors hold. `binds`, what a listener made then is told: the kernel's answer,
 *  every port refused as a full block's are, or the first given. `refuseBinds`: `server`'s binds refused until
 *  `open()`, each counted by `bound`. */
type Probes = { refused: boolean; binds: 'kernel' | 'refused' | 'given'; held: ReadonlySet<number> };
const { probes, refuseBinds, connected } = vi.hoisted(() => {
  const told: Probes = { refused: false, binds: 'kernel', held: new Set() };
  return {
    probes: told,
    connected: vi.fn<(options: { host: string; port: number } | string | number, ...args: unknown[]) => void>(),
    refuseBinds: (server: Server, open: (port: number) => boolean, bound: (port: number) => void = () => undefined): Server =>
      Object.defineProperty(server, 'listen', {
        configurable: true,
        value: (port: number): Server => {
          bound(port);
          queueMicrotask(() => { if (open(port)) server.emit('listening'); else server.emit('error', Object.assign(new Error(`listen EADDRINUSE ${String(port)}`), { code: 'EADDRINUSE' })); });
          return server;
        },
      }),
  };
});
await vi.hoisted(async () => (await import('./door-fixture.js')).testDoorBlock());
vi.mock('node:net', async (original) => {
  const net = await original<typeof import('node:net')>();
  const refused = (): ReturnType<typeof net.connect> => {
    const s = new net.Socket();
    queueMicrotask(() => { s.destroy(new Error('connect ECONNREFUSED')); });
    return s;
  };
  return {
    ...net,
    connect: (...a: Parameters<typeof net.connect>) => {
      connected(...a);
      const options: unknown = a[0];
      if (typeof options === 'object' && options !== null && 'port' in options && probes.held.has(Number(options.port))) {
        const socket = new net.Socket();
        queueMicrotask(() => { socket.emit('connect'); });
        return socket;
      }
      return probes.refused ? refused() : net.connect(...a);
    },
    createServer: (...a: Parameters<typeof net.createServer>) => (probes.binds === 'kernel' && !probes.refused ? net.createServer(...a) : refuseBinds(net.createServer(...a), () => probes.binds !== 'refused')),
  };
});

/** A listener the kernel refuses every port, as a full block does, until `open` lets its next bind through. */
const refusing = (): { readonly server: Server; readonly open: () => void; readonly binds: () => number } => {
  let open = false;
  let binds = 0;
  const server = refuseBinds(createServer(), () => open, () => { binds += 1; });
  return { server, open: () => { open = true; }, binds: () => binds };
};

/** Whether the kernel will give this port to a listener right now. */
const bindable = async (port: number): Promise<boolean> => {
  const s = await holding(port);
  if (s !== null) await closed(s);
  return s !== null;
};

/** What a caller of 127.0.0.1 at `port` is told: the words of whichever server the kernel gave the call to. */
const said = (port: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    let words = '';
    socket.on('data', (d: Buffer) => { words += d.toString(); });
    socket.once('end', () => { resolve(words); });
    socket.once('error', reject);
  });

/** A server that says `words` to whoever calls. */
const sayer = (words: string): Server => createServer((c) => { c.end(words); });

/** Reuse the inventory stand-in from the earlier door-pressure fix, without querying the host. */
const mockInventory = (reply: () => readonly [ExecException | null, string, string]) =>
  vi.mocked(execFile).mockImplementation((...args) => {
    const callback = args.at(-1);
    queueMicrotask(() => { if (typeof callback === 'function') callback(...reply()); });
    return new ChildProcess();
  });

const resetProbes = (): void => {
  probes.refused = false;
  probes.binds = 'kernel';
  probes.held = new Set();
  vi.useRealTimers();
};

/** Maven's as a wrapped line passes them: one place for downloads, and one of its own for what `work` installs. */
const mavenArgs = (work: string): string =>
  `MAVEN_ARGS=-Dmaven.repo.local=${join(toolHome(), 'maven')} -Dmaven.repo.local.tail=${join(homedir(), '.m2', 'repository')} -Daether.enhancedLocalRepository.split=true -Daether.enhancedLocalRepository.remotePrefix= -Daether.enhancedLocalRepository.localPrefix=installed/${work}`;

/** The tool home's settings as a wrapped line passes them (`scratch.ts toolHomeEnv`): Go, Cargo, pip, uv, bun and yarn
 *  write Briefy's one tool home, never the person's, and so do the tools of Java, .NET, iOS, Electron and Android. */
const toolArgs = (scratch: string | undefined, work: string): readonly string[] => {
  const home = toolHome();
  return [`GOPATH=${join(home, 'go')}`, `GOMODCACHE=${join(home, 'go', 'pkg', 'mod')}`, `GOCACHE=${join(home, 'go-build')}`, `CARGO_HOME=${join(home, 'cargo')}`,
    `PIP_CACHE_DIR=${join(home, 'pip')}`, `UV_CACHE_DIR=${join(home, 'uv')}`, `BUN_INSTALL_CACHE_DIR=${join(home, 'bun')}`, `YARN_GLOBAL_FOLDER=${join(home, 'yarn')}`,
    // With no scratch of its own, a build leaves no daemon behind it.
    `GRADLE_USER_HOME=${join(scratch !== undefined && process.platform === 'linux' ? scratch : home, 'gradle')}`,
    `GRADLE_OPTS=${scratch === undefined ? '-Dorg.gradle.daemon=false' : `"-Dorg.gradle.daemon.registry.base=${join(scratch, 'gradle-daemon')}"`}`, `MAVEN_USER_HOME=${join(home, 'maven-wrapper')}`, mavenArgs(work),
    `CP_HOME_DIR=${join(home, 'cocoapods')}`, `CP_CACHE_DIR=${join(home, 'cocoapods-cache')}`, `ANDROID_USER_HOME=${join(home, 'android')}`,
    `electron_config_cache=${join(home, 'electron')}`, `ELECTRON_BUILDER_CACHE=${join(home, 'electron-builder')}`, `DOTNET_CLI_HOME=${join(home, 'dotnet')}`, 'DOTNET_GENERATE_ASPNET_CERTIFICATE=false', `DOTNET_CLI_TELEMETRY_OPTOUT=${process.env['DOTNET_CLI_TELEMETRY_OPTOUT'] ?? '1'}`, `DOTNET_SDK_VULNERABILITY_CHECK_DISABLE=${process.env['DOTNET_SDK_VULNERABILITY_CHECK_DISABLE'] ?? 'true'}`, `NUGET_HTTP_CACHE_PATH=${join(home, 'nuget-http')}`,
    ...(existsSync(join(homedir(), '.nuget', 'packages')) ? [`NUGET_FALLBACK_PACKAGES=${join(homedir(), '.nuget', 'packages')}`] : []),
    ...(process.platform === 'darwin' ? [`ELECTRON_CACHE=${join(home, 'electron')}`, 'ELECTRON_DOWNLOAD_CACHE_MODE=1'] : []),
    ...(process.platform === 'darwin' && !existsSync(join(homedir(), 'Library', 'Caches', 'node-gyp')) ? [`npm_package_config_node_gyp_devdir=${join(home, 'node-gyp')}`] : [])];
};

describe('worker Git probe', () => {
  const platform = process.platform;
  const answersGit = () => vi.spyOn(processes, 'execOff').mockResolvedValue({ stdout: 'git version 2.55.0\n/daemon/git\n', stderr: '' });
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    vi.stubEnv('SHELL', '/bin/zsh');
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('retries an explicitly unavailable shell with sh without changing the configured environment', async () => {
    vi.spyOn(commands, 'onPathAsync').mockResolvedValue('/daemon/git');
    const run = answersGit().mockRejectedValueOnce(Object.assign(new Error('missing /bin/zsh'), { code: 'ENOENT' }));
    expect(await workerGit(await tempDir())).toEqual({ ok: true, value: { file: '/daemon/git', version: 'git version 2.55.0' } });
    expect(run.mock.calls.map(([file, args]) => [file, args])).toEqual([
      ['/bin/zsh', ['-lc', 'git --version && command -v git']],
      ['/bin/sh', ['-lc', 'git --version && command -v git']],
    ]);
    expect(run.mock.calls[1]?.[2]?.env?.['SHELL']).toBe('/bin/zsh');
    expect(process.env['SHELL']).toBe('/bin/zsh');
  });

  it('classifies absent Git while preserving the existing string error and avoiding a shell start', async () => {
    vi.spyOn(commands, 'onPathAsync').mockResolvedValue(null);
    const run = vi.spyOn(processes, 'execOff');
    expect(await workerGit(await tempDir())).toEqual({ ok: false, error: 'git unavailable to workers: git is not on the daemon PATH', missing: 'git' });
    expect(run).not.toHaveBeenCalled();
  });

  it.each(['broken', 'different resolution'] as const)('keeps %s Git as an error without retrying or classifying it as missing', async (failure) => {
    vi.spyOn(commands, 'onPathAsync').mockResolvedValue('/daemon/git');
    const run = vi.spyOn(processes, 'execOff');
    if (failure === 'broken') run.mockRejectedValue(Object.assign(new Error('git failed'), { code: 1, stderr: 'error: license refused' }));
    else run.mockResolvedValue({ stdout: 'git version 2.55.0\n/other/git\n', stderr: '' });
    expect(await workerGit(await tempDir())).toEqual({
      ok: false,
      error: failure === 'broken' ? 'git unavailable to workers: license refused' : 'git unavailable to workers: worker shell /bin/zsh resolves git to /other/git instead of /daemon/git',
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  /** What the process thread gives back for a shell Node killed at its time limit: no exit status, nothing said. */
  const killed = () => Object.assign(new Error('Command failed: /bin/zsh -lc git --version && command -v git'), { killed: true, signal: 'SIGKILL', stderr: '' });

  it('asks a login shell that gave no answer in time once more, and names it with the limit when it gives none again', async () => {
    vi.spyOn(commands, 'onPathAsync').mockResolvedValue('/daemon/git');
    const run = vi.spyOn(processes, 'execOff').mockRejectedValue(killed());
    expect(await workerGit(await tempDir())).toEqual({
      ok: false,
      error: 'git unavailable to workers: /bin/zsh did not answer `git --version` within 5 s at login, asked twice. Its startup files may be slow: `time /bin/zsh -lc true` shows how long they take',
      slow: true,
    });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('takes the second answer of a login shell that was slow once', async () => {
    vi.spyOn(commands, 'onPathAsync').mockResolvedValue('/daemon/git');
    const run = answersGit().mockRejectedValueOnce(killed());
    expect(await workerGit(await tempDir())).toEqual({ ok: true, value: { file: '/daemon/git', version: 'git version 2.55.0' } });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('still verifies both prepared macOS shells against the daemon Git', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    vi.spyOn(commands, 'onPathAsync').mockImplementation((name) => Promise.resolve(`/daemon/${name}`));
    const run = answersGit();
    expect(await workerGit(await tempDir())).toEqual({ ok: true, value: { file: '/daemon/git', version: 'git version 2.55.0' } });
    expect(run.mock.calls.map(([file]) => file.split('/').at(-1))).toEqual(['bash', 'zsh']);
    expect(run.mock.calls[0]?.[2]?.env?.['BRIEFY_WORKER_PATH']).toBe(process.env['BRIEFY_WORKER_PATH'] ?? process.env['PATH']);
  });
});

describe('worker environment', () => {
  it('leaves a program of Briefy’s own everything but the secret-shaped names', () => {
    expect(withoutSecrets({ PATH: '/bin', EDITOR: 'vi', OPENAI_API_KEY: 'k', GH_TOKEN: 't', GIT_CONFIG_KEY_0: 'core.abbrev' })).toEqual({ PATH: '/bin', EDITOR: 'vi' });
  });

  it('keeps the daemon command path and shell through a worker scrub without losing the jail mark', async () => {
    const env = workerEnv({
      PATH: '/worker/shells:/opt/homebrew/bin:/usr/bin:/bin',
      SHELL: '/worker/shells/zsh',
      BRIEFY_WORKER_PATH: '/opt/homebrew/bin:/usr/bin:/bin',
      BRIEFY_WORKER_SHELL: '/bin/zsh',
      BRIEFY_JAILED: 'seatbelt',
      COPILOT_BASH_PATH: '/worker/shells/bash',
    });
    expect(env['BRIEFY_WORKER_PATH']).toBe('/opt/homebrew/bin:/usr/bin:/bin');
    expect(env['BRIEFY_WORKER_SHELL']).toBe('/bin/zsh');
    expect(env['BRIEFY_JAILED']).toBe('seatbelt');
    expect(env['COPILOT_BASH_PATH']).toBe('/worker/shells/bash');
    if (process.platform !== 'darwin') return;
    const scratch = await tempDir(), { shells } = await prepareWorkerShells(scratch);
    if (shells === undefined) throw new Error('macOS worker shell preparation returned no launchers');
    const name = (process.env['BRIEFY_WORKER_SHELL'] ?? process.env['SHELL'] ?? '').endsWith('/bash') ? 'bash' : 'zsh';
    const jail = jailFor({ backend: 'off', worktree: scratch, writable: [scratch], net: 'none', home: scratch, denied: [], guarded: [], vendor: [], scratch, shells });
    for (const boundary of [jail, jail.forChecks(), jail.forCli([])]) {
      const prepared = spawnEnv({ port: 1, jail: boundary });
      expect(jailSpecOf(boundary)?.guarded).toContain(shells);
      expect(prepared['SHELL']).toBe(join(shells, name));
      expect(prepared['COPILOT_BASH_PATH']).toBe(join(shells, 'bash'));
      expect(prepared['BRIEFY_WORKER_PATH']).toBe(process.env['BRIEFY_WORKER_PATH'] ?? process.env['PATH']);
      expect(workerEnv(prepared)['BRIEFY_JAILED']).toBe(process.env['BRIEFY_JAILED']);
    }
  });

  it('keeps test doors separate from production, shared with jail denies, and out of worker environments', () => {
    const selected = { BRIEFY_TEST_DOORS: '40000:40255' };
    expect(doorRange(selected)).toEqual({ first: 21000, last: 21255 });
    expect(doorRange({ ...selected, VITEST: 'true' })).toEqual({ first: 40000, last: 40255 });
    expect(() => doorRange({ ...selected, VITEST: 'true', BRIEFY_TEST_DOORS: '21000:21255' })).toThrow('Invalid isolated test door block');
    expect(workerEnv({ ...selected, VITEST: 'true' })).toEqual({});
    const rules = sbNet('proxied', [DOORS.first]);
    expect(rules).toContain(`(deny network-outbound (remote ip "localhost:${String(DOORS.last)}"))`);
    expect(rules).not.toContain(`(deny network-outbound (remote ip "localhost:${String(DOORS.first)}"))`);
    expect(rules).not.toContain('(deny network-outbound (remote ip "localhost:21000"))');
  });

  it('gives test processes default door blocks outside production and both OS ephemeral ranges', () => {
    const defaults = doorRange({ VITEST: 'true' });
    expect(defaults.first).toBeGreaterThanOrEqual(1024);
    expect(defaults.last).toBeLessThan(21000);
    expect(defaults.last - defaults.first).toBe(255);
    const first = doorRange({ VITEST: 'true', VITEST_POOL_ID: '1' });
    const second = doorRange({ VITEST: 'true', VITEST_POOL_ID: '2' });
    expect(first.last).toBeLessThan(second.first);
    expect(doorRange({})).toEqual({ first: 21000, last: 21255 });
    expect(() => doorRange({ VITEST: 'true', VITEST_POOL_ID: '79' })).toThrow('No default test door block');
  });

  it.each(['seatbelt', 'bwrap'])('keeps socket-only tests under %s scratch without enabling host tests', (backend) => {
    const env = { [JAILED]: backend, [SOCKET_SCRATCH]: '/private/task', TMPDIR: '/private/task' };
    expect(socketScratch(env)).toBe('/private/task');
    expect(testRoot(env, 42)).toBe('/private/task/t.42');
    expect(insideJail(env)).toBe(true);
    expect(socketScratch({ ...env, TMPDIR: '/private/task/t.42/tmp' })).toBe('/private/task');
    for (const tmp of ['/private/task-other', '/private/task/../other', '/tmp', 'relative']) {
      expect(socketScratch({ ...env, TMPDIR: tmp })).toBeUndefined();
    }
    const legacy = { [JAILED]: backend, TMPDIR: '/tmp' };
    expect(socketScratch(legacy)).toBeUndefined();
    expect(testRoot(legacy, 42)).toBe('/tmp/.briefy-test.42');
    expect(socketScratch({ ...env, [SOCKET_SCRATCH]: 'relative' })).toBeUndefined();
    expect(socketScratch({ ...env, [JAILED]: '' })).toBeUndefined();
  });

  it('refuses an overlong scratch path before creating a directory that no lease can clean', () => {
    const root = `${paths.home}/${'long-'.repeat(16)}/tmp`;
    const scratches = createScratches(root);
    try {
      expect(() => scratches.for('overlong-scratch')).toThrow('set BRIEFY_HOME to a shorter directory');
      expect(existsSync(root)).toBe(false);
    } finally { scratches.close(); }
  });

  it('uses the lease scratch over inherited temporary settings, including wrapped checks and CLI boundaries', async () => {
    const scratches = createScratches();
    const checkout = await tempDir();
    const inherited = process.env['TMPDIR'];
    // go-http (2026-12-05): Go's cache under ~/Library/Caches, default or the person's own, is not writable in the jail.
    vi.stubEnv('GOCACHE', '/Users/someone/Library/Caches/go-build');
    try {
      const scratch = scratches.for(checkout);
      const jail = jailFor({ backend: 'seatbelt', worktree: checkout, writable: [scratch], net: 'none', home: checkout, denied: [], guarded: [], vendor: [], scratch });
      for (const boundary of [jail, jail.forChecks(), jail.forCli([])]) {
        const env = spawnEnv({ port: 1, jail: boundary, egress: { TMPDIR: '/wrong' } });
        expect([env['TMPDIR'], env['TMP'], env['TEMP']]).toEqual([scratch, scratch, scratch]);
        expect([env['BRIEFY_SOCKET_SCRATCH'], env['GOCACHE']]).toEqual([scratch, join(toolHome(), 'go-build')]);
        const wrapped = boundary.wrap('/bin/true', []);
        const told = [`TMPDIR=${scratch}`, `TMP=${scratch}`, `TEMP=${scratch}`, `BRIEFY_SOCKET_SCRATCH=${scratch}`, ...toolArgs(scratch, basename(scratch)), `XDG_CACHE_HOME=${join(scratch, 'cache')}`, '/bin/true'];
        expect(wrapped.args.slice(-told.length)).toEqual(told);
        // A CLI's own environment names no cache a worker writes, and a room's CLI on a terminal keeps the one it names.
        expect(env['XDG_CACHE_HOME']).toBeUndefined();
        expect(boundary.wrapOnTty('/bin/true', []).args.filter((a) => a.startsWith('XDG_CACHE_HOME='))).toEqual([]);
      }
      expect(process.env['TMPDIR']).toBe(inherited);
      // A daemon reattaching a resident room must reconstruct the very same directory.
      const successor = createScratches();
      expect(successor.for(checkout)).toBe(scratch);
    } finally { scratches.close(); vi.unstubAllEnvs(); }
  });

  // 2026-12-16: a worker's scratch of installs, deleted where it stood, held the daemon and every window for 2.5 s.
  it('starts a checkout’s next scratch empty at once, and deletes the last one behind it', async () => {
    // A short root: a socket's path in it must fit.
    const root = mkdtempSync('/tmp/s-'), scratches = createScratches(root), checkout = await tempDir();
    try {
      const first = scratches.for(checkout);
      writeFileSync(join(first, 'left'), 'x');
      writeFileSync(join(picturesOf(checkout), 'left.jpg'), 'x');
      scratches.drop(checkout);
      const next = scratches.for(checkout);
      expect([next, readdirSync(next), readdirSync(picturesOf(checkout))]).toEqual([first, [], []]);
      await vi.waitFor(() => { expect(readdirSync(root)).toEqual([basename(first)]); });
    } finally { scratches.close(); rmSync(root, { recursive: true, force: true }); }
  });

  it('shows a Maven build what the same work installed: its goal’s, else its checkout’s, in a merge’s checkout too', () => {
    const scratches = createScratches(), git = { writable: [], guarded: [] };
    const worker = (worktree: string, more: { readonly goalFiles?: string } = {}) => jailFor({ backend: 'seatbelt', worktree, writable: [], net: 'none', home: '/w', denied: [], guarded: [], vendor: [], scratch: scratches.for(worktree), ...more });
    const seen = (args: readonly string[]): string | undefined => args.map((arg) => /^MAVEN_ARGS=.*localPrefix=installed\/(\S+)$/u.exec(arg)?.[1]).find((work) => work !== undefined);
    try {
      const alone = worker('/a/one'), own = installsOf({ id: '1', goalId: null, worktree: '/a/one' }), goal = worker('/a/two', { goalFiles: '/goal-files/g7' });
      expect([alone, alone.forChecks(), goal, goal.forChecks()].map((jail) => seen(jail.wrap('/bin/true', []).args))).toEqual([own, own, 'g7', 'g7']);
      expect([installsOf({ id: '2', goalId: 'g7', worktree: '/a/two' }), installsOf({ id: '3', goalId: null, worktree: null })]).toEqual(['g7', '3']);
      const merge = (dir: string) => jailForCheckout('seatbelt', dir, git).forChecks().wrap('/bin/true', []);
      expect([merge('/m/one').through?.(47124, true, own), merge('/m/two').through?.(47124, true, 'g7')].map((run) => seen(run?.args ?? []))).toEqual([own, 'g7']);
      // A run of nobody's work sees its own checkout's alone.
      expect(new Set([own, seen(worker('/a/three').wrap('/bin/true', []).args), seen(merge('/m/one').args), seen(merge('/m/two').args)]).size).toBe(4);
    } finally { scratches.close(); }
  });

  it('gives a goal branch check the tool home though its jail has no scratch', () => {
    // go-http (2026-12-05): the goal check failed at setup on ~/Library/Caches a moment after its task's check passed.
    // It runs offline, on the caches its tasks' runs left warm in the one tool home.
    const jail = jailForCheckout('seatbelt', '/goal/branch', { writable: [], guarded: [] }), told = toolArgs(undefined, scratchKey('/goal/branch'));
    for (const boundary of [jail, jail.forChecks()]) {
      const args = boundary.wrap('/bin/true', []).args, env = args.lastIndexOf('/usr/bin/env');
      expect([args.slice(env - 4, env + 1), args.slice(-told.length - 1)]).toEqual([['/bin/sh', '-c', expect.stringContaining('mktemp -d'), 'own', '/usr/bin/env'], [...told, '/bin/true']]);
    }
  });

  it('gives each command of the daemon’s own jails a cache of its own, a merge’s gate as a goal’s check', () => {
    // A merge's gate has no scratch (`merge-after.ts runnerIn`), and runs the branch's code: its XDG cache
    // is made for the one command, never shared with the next, never your closed `~/.cache`.
    const gate = jailFor({ backend: 'seatbelt', worktree: '/merge', writable: [], net: 'local', doors: [], home: '/merge', denied: [], guarded: [], vendor: [] });
    const npm = ['/usr/bin/env', `npm_config_cache=${join(toolHome(), 'npm')}`, 'npm_config_prefer_offline=true'];
    expect(gate.wrap('/bin/true', []).args.slice(-8)).toEqual(['/bin/sh', '-c', expect.stringContaining('XDG_CACHE_HOME=$p/cache'), 'own', ...npm, '/bin/true']);
    // On a terminal it is only the default: a room's CLI that names its own keeps it.
    const tty = gate.wrapOnTty('/bin/true', []);
    expect(tty.args.slice(-8)).toEqual(['/bin/sh', '-c', expect.stringContaining('mktemp -d'), 'kept', ...npm, '/bin/true']);
  });

  /** The user's own tool folders and cache, and a jail whose task has a scratch folder and a goal's files. */
  const THEIRS = { GOPATH: '/theirs/go', CARGO_HOME: '/theirs/cargo', XDG_CACHE_HOME: '/theirs/cache' };
  const drawn = (backend: JailBackend) => jailFor({ backend, worktree: '/w', writable: [], net: 'local', doors: [], home: '/w', denied: [], guarded: [], vendor: [], scratch: '/scratch', goalFiles: '/goal' });

  onHost('names no tool home around a command that has no sandbox', () => {
    const open = drawn('off'), print = ['-c', 'printf "%s " "$GOPATH" "$CARGO_HOME" "$XDG_CACHE_HOME" "$TMPDIR" "$BRIEFY_GOAL_FILES"'];
    for (const started of [open.wrap, open.wrapWorker, open.wrapOnTty, open.forChecks().wrap]) {
      const { file, args } = started('/bin/sh', print);
      expect(spawnSync(file, [...args], { encoding: 'utf8', env: { PATH: process.env['PATH'], ...THEIRS } }).stdout).toBe('/theirs/go /theirs/cargo /theirs/cache /scratch /goal ');
      // Nothing else is named: not a tool the user set no folder for.
      expect(args.filter((arg) => /^\w+=/u.test(arg)).map((arg) => arg.split('=')[0])).toEqual(['TMPDIR', 'TMP', 'TEMP', 'BRIEFY_SOCKET_SCRATCH', 'BRIEFY_GOAL_FILES']);
    }
  });

  it('starts a session with no sandbox on the tool folders of its terminal, and one in a sandbox on the tool home', () => {
    const started = (backend: JailBackend): Record<string, string> => spawnEnv({ port: 7, environment: TerminalEnvironment.from({ PATH: '/bin', ...THEIRS }), jail: drawn(backend) });
    const open = started('off');
    expect(open).toMatchObject({ ...THEIRS, TMPDIR: '/scratch', BRIEFY_GOAL_FILES: '/goal' });
    expect(open).not.toHaveProperty('GOCACHE');
    expect(started('seatbelt')).toMatchObject({ GOPATH: join(toolHome(), 'go'), CARGO_HOME: join(toolHome(), 'cargo') });
  });

  it('keeps the variables that name where your SDKs are, and still no secret beside them', () => {
    const named = { ANDROID_HOME: '/sdk', ANDROID_SDK_ROOT: '/sdk', JAVA_HOME: '/jdk', DEVELOPER_DIR: '/Applications/Xcode-beta.app/Contents/Developer', GOROOT: '/go' };
    expect(workerEnv({ PATH: '/bin', ...named, ANDROID_KEYSTORE_PASSWORD: 'x', JAVA_TOOL_OPTIONS: '-Dtoken=x', GRADLE_OPTS: '-Dtoken=x' })).toEqual({ PATH: '/bin', ...named });
  });

  it('gives each task a Gradle daemon registry of its own, and on Linux a Gradle home', () => {
    const of = (scratch: string): Record<string, string> => spawnEnv({ port: 0, jail: { scratch } });
    const [one, two] = [of('/s/one'), of('/s/two')];
    expect([one['GRADLE_OPTS'], two['GRADLE_OPTS']]).toEqual(['one', 'two'].map((s) => `"-Dorg.gradle.daemon.registry.base=/s/${s}/gradle-daemon"`));
    expect(one['GRADLE_USER_HOME']).toBe(join(process.platform === 'linux' ? '/s/one' : toolHome(), 'gradle'));
    expect(one['CP_HOME_DIR']).toBe(two['CP_HOME_DIR']);
  });

  it('keeps the variables that name where you installed a tool’s browsers or models, as you set them', () => {
    const named = { PLAYWRIGHT_BROWSERS_PATH: '0', PUPPETEER_CACHE_DIR: '/opt/pptr', HF_HUB_CACHE: 'models', TORCH_HOME: '/opt/torch', HF_HOME: '/opt/hf' };
    expect(workerEnv({ PATH: '/bin', ...named })).toEqual({ PATH: '/bin', PLAYWRIGHT_BROWSERS_PATH: '0', PUPPETEER_CACHE_DIR: '/opt/pptr', HF_HUB_CACHE: 'models', TORCH_HOME: '/opt/torch' });
  });

  it('keeps what a shell needs and drops every secret-shaped name', () => {
    const base = { PATH: '/bin', HOME: '/h', LANG: 'C', OPENAI_API_KEY: 'sk', ANTHROPIC_API_KEY: 'sk', AWS_SECRET_ACCESS_KEY: 'x', GITHUB_TOKEN: 't', NPM_TOKEN: 't', DATABASE_PASSWORD: 'p', MY_APP_COOKIE: 'c', RANDOM_THING: 'r', LC_TIME: 'C' };
    const env = workerEnv(base);
    expect(Object.keys(env).sort()).toEqual(['HOME', 'LANG', 'LC_TIME', 'PATH']);
    expect(leaked(base)).toEqual([]);
  });

  // What a worker starts is the daemon's, by the daemon's mark, so the sweep finds it once the daemon is gone
  // (`owned.ts`). So the scrub keeps it.
  it('keeps the owner mark through the scrub, so what a worker starts is found by the sweep', () => {
    const marked = { PATH: '/bin', BRIEFY_OWNER: '41.1792339780', BRIEFY_BORN: '1' };
    expect(workerEnv(marked)).toEqual(marked);
  });

  // A worker that served its build on 5000, the port macOS AirPlay holds, would read the 403 that comes back as its
  // own. The port a worker is given is one nothing holds, and it reads it as `PORT`.
  onHost('hands a worker a loopback port nothing holds, as PORT, beside the scrubbed names and its one other word', async () => {
    const port = await freePort();
    expect(ownPort(port)).toBe(true);
    expect(await bindable(port)).toBe(true);
    const env = spawnEnv({ port });
    expect(env['PORT']).toBe(String(port));
    expect(Object.keys(env).filter((k) => !(k in workerEnv()))).toEqual(['PORT', 'PYTHONDONTWRITEBYTECODE']);
  });

  it('starts a process of an open worker with every variable of the terminal, and only its own port, folders and marks over them', () => {
    const typed = { PATH: '/opt/jdk/bin:/usr/bin', SHELL: '/opt/fish', SSH_AUTH_SOCK: '/tmp/agent.sock', JAVA_HOME: '/opt/jdk', GITHUB_TOKEN: 'held-token', GOPATH: '/home/ann/go', HTTPS_PROXY: 'http://proxy.example', EMPTY: '', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '9' };
    const env = spawnEnv({ port: 4100, leg: 'leg-1', jail: { scratch: '/scratch', shells: '/scratch/shells', goalFiles: '/goal' }, egress: { HTTPS_PROXY: 'http://briefy' }, terminal: terminalWith({ ...typed, TMPDIR: '/var/ann' }) });
    expect(Object.fromEntries(Object.entries(env).filter(([name]) => name !== BORN))).toEqual({ HOME: process.env['HOME'] ?? '/', ...typed, PORT: '4100', PYTHONDONTWRITEBYTECODE: '1', TMPDIR: '/scratch', TMP: '/scratch', TEMP: '/scratch', BRIEFY_GOAL_FILES: '/goal', [OWNER]: 'leg-1' });
  });

  it('leaves out of a terminal’s variables the repository it stood in, a Briefy’s own and an agent session’s marks', () => {
    vi.stubEnv(OWNER, 'daemon');
    vi.stubEnv(BORN, '1');
    try {
      const env = spawnEnv({ port: 1, terminal: terminalWith({ PWD: '/elsewhere', GIT_DIR: '/elsewhere/.git', GIT_INDEX_FILE: '/elsewhere/index', GIT_CONFIG_COUNT: '0', GIT_AUTHOR_NAME: 'Ann', BRIEFY_HOME: '/other', [OWNER]: 'another', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CONFIG_DIR: '/claude' }) });
      expect(Object.keys(env).filter((name) => /^(?:PWD|GIT_|BRIEFY_|CLAUDE)/u.test(name)).sort()).toEqual([BORN, OWNER, 'CLAUDE_CONFIG_DIR', 'GIT_AUTHOR_NAME', 'GIT_CONFIG_COUNT']);
      expect(env[OWNER]).toBe('daemon');
    } finally { vi.unstubAllEnvs(); }
  });

  // Row 41 (2026-10-01), measured on a fresh repo with no .gitignore: a worker's own `python -m pytest` (Homebrew's
  // 3.14, pytest 9.1) left `?? __pycache__/` — two .pyc files the gate then read as uncommitted work, on a green task.
  it('starts an open session from its terminal’s environment, whole, with Briefy’s own variables over it', () => {
    const theirs = { PATH: '/theirs/bin', AWS_PROFILE: 'work', HTTPS_PROXY: 'http://proxy.test:1', BRIEFY_OWNER: 'another' }, environment = TerminalEnvironment.from(theirs);
    const env = spawnEnv({ port: 7, environment, session: 'room-1 /home', jail: { shells: '/prepared' }, egress: { HTTPS_PROXY: 'http://holder.test:2' } });
    expect(env).toMatchObject({ ...theirs, PORT: '7', BRIEFY_OPENED: 'room-1 /home', HTTPS_PROXY: 'http://holder.test:2' });
    // The prepared shells are for the daemon's own PATH.
    expect(env).not.toHaveProperty('BRIEFY_WORKER_PATH');
    expect(spawnEnv({ port: 7 })).not.toHaveProperty('AWS_PROFILE');
    const placed = spawnEnv({ port: 7, environment: TerminalEnvironment.from({ PATH: '/bin', GRADLE_OPTS: '-Xmx4g' }), jail: { backend: 'off', scratch: '/scratch' } });
    expect([placed['GRADLE_OPTS'], placed['GRADLE_USER_HOME'], placed['GOPATH'], placed['TMPDIR']]).toEqual(['-Xmx4g', undefined, undefined, '/scratch']);
  });

  it('starts an open session with the user’s own variables for the CLI, and with none that another session of it set in the terminal', () => {
    const own = { CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CONFIG_DIR: '/theirs' }, started = (more: object): Record<string, string> => spawnEnv({ port: 7, environment: TerminalEnvironment.from({ PATH: '/bin', ...own, ...more }) });
    expect(started({})).toMatchObject(own);
    const inside = started({ CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' });
    expect(Object.keys(inside).filter((name) => name.startsWith('CLAUDE'))).toEqual(['CLAUDE_CONFIG_DIR']);
  });

  it('keeps Python’s bytecode out of the checkout a worker writes, as every check does', () => {
    expect(spawnEnv({ port: 1 })['PYTHONDONTWRITEBYTECODE']).toBe('1');
  });

  // Row 41: pytest said `No entry for terminal type "xterm-ghostty"` in a verdict — the daemon's TERM, passed to a check
  // that has no terminal, and without the terminfo the terminal app keeps for it. A worker runs on a terminal: its stays.
  it('runs a check with no terminal, and leaves a worker the terminal it runs on', () => {
    vi.stubEnv('TERM', 'xterm-ghostty');
    try {
      expect([checkEnv()['TERM'], checkEnv()['NO_COLOR']]).toEqual(['dumb', '1']);
      expect([spawnEnv({ port: 1 })['TERM'], spawnEnv({ port: 1 })['NO_COLOR']]).toEqual(['xterm-ghostty', undefined]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('runs a check of an open worker with the variables of its terminal, under what every check is given', () => {
    vi.stubEnv('LC_ALL', 'of-the-daemon');
    try {
      const terminal = terminalWith({ JAVA_HOME: '/opt/jdk', DEPLOY_TOKEN: 'typed', TERM: 'xterm-ghostty', NODE_OPTIONS: '--enable-source-maps' }), env = checkEnv(false, terminal);
      expect([env['JAVA_HOME'], env['DEPLOY_TOKEN'], env['LC_ALL']]).toEqual(['/opt/jdk', 'typed', undefined]);
      expect([env['CI'], env['TERM'], env['NODE_OPTIONS']]).toEqual(['1', 'dumb', '--enable-source-maps --max-old-space-size=2048']);
      expect(checkEnv()).not.toHaveProperty('DEPLOY_TOKEN');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // A check's heap is capped and its pools run few threads; a worker's own environment is left as it was, and a heap
  // cap the user set is theirs.
  it('runs a check with a capped heap and few threads, alone with neither, and keeps a heap cap the user set', () => {
    vi.stubEnv('NODE_OPTIONS', '--enable-source-maps');
    try {
      const env = checkEnv();
      expect(env['NODE_OPTIONS']).toBe('--enable-source-maps --max-old-space-size=2048');
      expect([env['VITEST_MAX_WORKERS'], env['UV_THREADPOOL_SIZE'], env['GOMAXPROCS'], env['CARGO_BUILD_JOBS']]).toEqual(['2', '2', '2', '2']);
      expect([spawnEnv({ port: 1 })['NODE_OPTIONS'], spawnEnv({ port: 1 })['VITEST_MAX_WORKERS']]).toEqual(['--enable-source-maps', undefined]);
      expect([checkEnv(true)['NODE_OPTIONS'], checkEnv(true)['GOMAXPROCS'], checkEnv(true)['CARGO_BUILD_JOBS'], checkEnv(true)['CI']]).toEqual(['--enable-source-maps', undefined, undefined, '1']);
      vi.stubEnv('NODE_OPTIONS', '--max-old-space-size=8192');
      expect(checkEnv()['NODE_OPTIONS']).toBe('--max-old-space-size=8192');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Task row 103 (2026-10-09): with a daemon up, express's own suite went red two runs in five. Its test server, on
  // `[::]`, was given a port Briefy held on 127.0.0.1 — on macOS the two binds stand side by side — and supertest's
  // call to 127.0.0.1 reached Briefy's door. Briefy's ports are now none a `listen(0)` is handed, and a port where
  // anything already answers is passed over, so that server keeps its callers.
  onHost('takes a port of Briefy\'s own, passes over one a [::] server answers on, and leaves that server its callers', async () => {
    const first = await freePort();
    const theirs = sayer('theirs');
    await new Promise<void>((resolve) => { theirs.listen(first + 1, '::', resolve); });
    const ours = sayer('ours');
    try {
      const port = await listenLocal(ours);
      expect(port).not.toBe(first + 1);
      expect(ownPort(port)).toBe(true);
      expect(await said(first + 1)).toBe('theirs');
      expect(await said(port)).toBe('ours');
    } finally {
      await closed(ours);
      await closed(theirs);
    }
  });

  // The goal of 2026-10-29: all 256 doors LISTENed — the owner's daemon's and nine orphans' — and listenDoor took the
  // kernel's own port past the block, which the jail leaves open to every worker. The test takes every door the
  // machine has free, so the block is full whatever else holds it.
  onHost('waits on a full block of doors, names its holders by pid once, refuses a wait its owner stops, and opens no port outside it', async () => {
    const doors = await heldDoors();
    const asked = createServer();
    asked.unref();
    // A port told before, past the block (one an earlier fallback handed out), is not taken again.
    const given = listenDoor(asked, '127.0.0.1', await freePort());
    // An owner that stops waiting (an egress closed) is refused, where the wait once walked the block for ever.
    const stopped = new AbortController();
    const dropped = createServer();
    const refused = listenDoor(dropped, '127.0.0.1', 0, stopped.signal).catch((e: unknown) => String(e));
    try {
      await vi.waitFor(() => { expect(logged).toHaveBeenCalledTimes(1); }, { timeout: 60_000 });
      expect(String(logged.mock.calls[0]?.[0])).toMatch(/are taken, held by pid \d+/u);
      // The daemon's word a start waits on (`gate.ts`) names the same holders while the walk waits.
      expect([await Promise.race([given, Promise.resolve('waiting')]), asked.listening, doorsFull()]).toEqual(['waiting', false, expect.stringMatching(/^pid \d+/u)]);
      stopped.abort();
      expect([await refused, dropped.listening]).toEqual([expect.stringContaining('when its owner stopped waiting: refused'), false]);
    } finally {
      await doors.free();
    }
    // A block held whole by others (this machine's, 2026-10-29) frees no door for the test to see taken.
    if (doors.taken === 0) return;
    const port = await given;
    expect([port >= DOORS.first && port <= DOORS.last, logged.mock.calls.length, doorsFull()]).toEqual([true, 1, null]);
    await closed(asked);
  });

  it('says a block both walkers find full in one line, and frees it only once each has a door again', () => {
    const before = logged.mock.calls.length;
    doorBlock('egress thread', 'pid 412 ×200, pid 77 ×56');
    doorBlock('daemon', 'pid 412 ×200, pid 77 ×56');
    doorBlock('egress thread', null);
    const daemonAlone = doorsFull();
    doorBlock('daemon', null);
    expect([logged.mock.calls.length - before, daemonAlone, doorsFull()]).toEqual([1, 'pid 412 ×200, pid 77 ×56', null]);
  });

  // The review of task #2859: the daemon's wall hook and its engine walk at once, as the thread's proxy and forwarders
  // do. The first to get a door said the block free while the other still waited — a start admitted with no door to
  // give — and the other's next walk said it full in a second line.
  it('keeps a block full while any listener of the process waits on it, and says it once', async () => {
    probes.refused = true;
    const before = logged.mock.calls.length;
    const walk = DOORS.last - DOORS.first + 1;
    const read = mockInventory(() => [null, '', '']);
    const [first, second] = [refusing(), refusing()];
    const given = [listenDoor(first.server), listenDoor(second.server)] as const;
    try {
      await vi.waitFor(() => { expect(doorsFull()).not.toBeNull(); }, { timeout: 10_000 });
      first.open();
      const port = await given[0];
      // Past the end of the other's next whole walk after the first's door: what it found is said by then.
      const past = (Math.ceil(second.binds() / walk) + 1) * walk;
      await vi.waitFor(() => { expect(second.binds()).toBeGreaterThan(past); }, { timeout: 10_000 });
      const waiting = [port >= DOORS.first && port <= DOORS.last, doorsFull(), logged.mock.calls.length - before];
      second.open();
      await given[1];
      expect([...waiting, doorsFull(), logged.mock.calls.length - before]).toEqual([true, expect.stringMatching(/^(pid \d+|unread)/u), 1, null, 1]);
    } finally {
      read.mockRestore();
      probes.refused = false;
    }
  });

  it('never reconnects to held doors across waiters and looks, then connects when a holder frees a door', async () => {
    vi.useFakeTimers({ now: Date.now() - 60_000 });
    probes.refused = true;
    probes.binds = 'given'; // macOS grants an IPv4 bind beside a wildcard holder.
    const size = DOORS.last - DOORS.first + 1;
    const held = new Set(Array.from({ length: size }, (_, i) => DOORS.first + i));
    probes.held = held;
    const read = mockInventory(() => [null, `p777\n${[...held].map((port) => `n*:${String(port)}`).join('\n')}\n`, '']);
    const calls = connected.mock.calls.length;
    const stops = [new AbortController(), new AbortController()];
    const results = stops.map((stop) => listenDoor(createServer(), '127.0.0.1', 0, stop.signal).catch((e: unknown) => String(e)));
    try {
      await vi.advanceTimersByTimeAsync(0);
      await lookDoors();
      const reads = read.mock.calls.length;
      await vi.advanceTimersByTimeAsync(3000);
      await lookDoors();
      expect(connected.mock.calls.length - calls).toBeLessThanOrEqual(size);
      const counts = new Map<number, number>();
      for (const [options] of connected.mock.calls.slice(calls)) {
        if (typeof options !== 'object') throw new Error('Expected a TCP probe target');
        counts.set(options.port, (counts.get(options.port) ?? 0) + 1);
      }
      expect(Math.max(0, ...counts.values())).toBeLessThanOrEqual(1);
      expect(read.mock.calls.length).toBeGreaterThan(reads);
      expect(doorsFull()).toBe('pid 777 ×256');
      held.delete(DOORS.first);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await Promise.race([results[0], results[1]])).toBe(DOORS.first);
      expect(connected.mock.calls.at(-1)).toEqual([{ host: '127.0.0.1', port: DOORS.first }]);
    } finally {
      stops.forEach((stop) => { stop.abort(); });
      await vi.advanceTimersByTimeAsync(1000);
      await Promise.all(results);
      doorBlock('look', null);
      read.mockRestore();
      resetProbes();
    }
  });

  // The review of task #2859: the gate held a start only while a listener waited on the block, so one before any had
  // walked it, or after each gave up its wait at 30 s, was admitted with no door to give. A start's look walks it itself.
  it('looks at a full block no listener waits on, names its holders once, stands a second, and finds a door freed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    probes.refused = true;
    probes.binds = 'refused';
    const read = mockInventory(() => [null, '', '']);
    const before = logged.mock.calls.length;
    try {
      await lookDoors();
      const full = doorsFull();
      // Within the second the look stands: asked again, it gives nothing to wait on and the block reads as it did.
      const stood = lookDoors();
      probes.binds = 'given';
      vi.setSystemTime(Date.now() + 1000);
      await lookDoors();
      expect([full, logged.mock.calls.length - before, stood, doorsFull()]).toEqual([expect.stringMatching(/^(pid \d+|unread)/u), 1, null, null]);
    } finally {
      read.mockRestore();
      probes.refused = false;
      probes.binds = 'kernel';
      vi.useRealTimers();
    }
  });

  it.each(['listener', 'look'] as const)('finds a free door after wildcard holders with unreadable inventory for a %s', async (walker) => {
    vi.useFakeTimers({ now: Date.now() + 60_000 });
    probes.refused = true;
    probes.binds = 'given';
    const read = mockInventory(() => [Object.assign(new Error('lsof missing'), { code: 'ENOENT', cmd: 'lsof' }), '', '']);
    const stop = new AbortController();
    let pending: Promise<unknown> = Promise.resolve();
    try {
      const free = await listenDoor(createServer());
      const size = DOORS.last - DOORS.first + 1;
      probes.held = new Set(Array.from({ length: size }, (_, i) => DOORS.first + i).filter((port) => port !== free));
      const calls = connected.mock.calls.length;
      let allocated = 0;
      if (walker === 'listener') {
        pending = listenDoor(createServer(), '127.0.0.1', 0, stop.signal).then((port) => { allocated = port; }, (e: unknown) => String(e));
        await vi.advanceTimersByTimeAsync(0);
        expect(allocated).toBe(free);
      } else {
        await lookDoors();
        expect(doorsFull()).toBeNull();
      }
      const targets = connected.mock.calls.slice(calls).map(([options]) => {
        if (typeof options !== 'object') throw new Error('Expected a TCP probe target');
        return options.port;
      });
      expect(targets.at(-1)).toBe(free);
      expect(targets.length).toBeLessThanOrEqual(size);
      expect(new Set(targets).size).toBe(targets.length);
    } finally {
      stop.abort();
      await vi.advanceTimersByTimeAsync(1000);
      await pending;
      doorBlock('look', null);
      read.mockRestore();
      resetProbes();
    }
  });

  it('keeps the connect check and recovers on looks with unreadable inventory using bounded connections', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    probes.refused = true;
    probes.binds = 'given';
    let reply: readonly [ExecException | null, string, string] = [null, '', ''];
    const read = mockInventory(() => reply);
    try {
      const cases: (typeof reply)[] = [
        [Object.assign(new Error('lsof denied'), { code: 'EACCES', cmd: 'lsof' }), '', ''],
        [Object.assign(new Error('lsof missing'), { code: 'ENOENT', cmd: 'lsof' }), '', ''],
        [Object.assign(new Error('lsof timed out'), { code: 'ETIMEDOUT', killed: true, cmd: 'lsof' }), '', ''],
        [Object.assign(new Error('lsof warning'), { code: 1, cmd: 'lsof' }), '', 'cannot read a process'],
        ...['p777\nn*:not-a-port\n', 'p777\n', 'p777\nn*:1\n'].map((output): typeof reply => [null, output, '']),
      ];
      for (reply of cases) {
        probes.held = new Set(Array.from({ length: DOORS.last - DOORS.first + 1 }, (_, i) => DOORS.first + i));
        vi.setSystemTime(Date.now() + 1000);
        const calls = connected.mock.calls.length;
        await lookDoors();
        const first = connected.mock.calls.length - calls;
        expect(first).toBeGreaterThan(0);
        expect(first).toBeLessThanOrEqual(DOORS.last - DOORS.first + 1);
        expect(doorsFull()).toContain('unread');
        vi.setSystemTime(Date.now() + 1000);
        await lookDoors();
        const retried = connected.mock.calls.length - calls - first;
        expect(retried).toBeGreaterThan(0);
        expect(retried).toBeLessThanOrEqual(18);
        probes.held = new Set([...probes.held].filter((port) => port !== DOORS.first));
        const reads = read.mock.calls.length;
        let looks = 0;
        do {
          vi.setSystemTime(Date.now() + 1000);
          const before = connected.mock.calls.length;
          await lookDoors();
          expect(connected.mock.calls.length - before).toBeLessThanOrEqual(18);
          looks += 1;
        } while (doorsFull() !== null && looks < 15);
        expect([doorsFull(), read.mock.calls.length - reads]).toEqual([null, looks]);
        expect(connected.mock.calls.at(-1)).toEqual([{ host: '127.0.0.1', port: DOORS.first }]);
      }
    } finally {
      read.mockRestore();
      doorBlock('look', null);
      resetProbes();
    }
  });

  it('allocates doors without inventory and bounds connection probes even after a bind race', async () => {
    probes.refused = true;
    probes.binds = 'given';
    let failure: ExecException | null = null;
    let stderr = '';
    const read = mockInventory(() => [failure, '', stderr]);
    const missing = Object.assign(new Error('lsof missing'), { code: 'ENOENT', cmd: 'lsof' });
    try {
      for (const [error, warning, attempts] of [
        [missing, '', 1],
        [Object.assign(new Error('lsof timed out'), { code: 'ETIMEDOUT', killed: true, cmd: 'lsof' }), '', 1],
        [Object.assign(new Error('lsof warning'), { code: 1, cmd: 'lsof' }), 'cannot read a process', 1],
        [missing, '', 2],
      ] as const) {
        failure = error;
        stderr = warning;
        const reads = read.mock.calls.length;
        const calls = connected.mock.calls.length;
        const bound: number[] = [];
        const server = refuseBinds(createServer(), () => bound.length >= attempts, (port) => { bound.push(port); });
        const port = await listenDoor(server);
        expect(bound).toHaveLength(attempts);
        expect([port >= DOORS.first && port <= DOORS.last, port]).toEqual([true, bound.at(-1)]);
        expect([read.mock.calls.length - reads, connected.mock.calls.length - calls]).toEqual([attempts === 1 ? 1 : 3, attempts]);
      }
    } finally {
      read.mockRestore();
      probes.refused = false;
      probes.binds = 'kernel';
    }
  });

  // The review of task #2859: a listener refused at 30 s was left shut on port 0 for good — the proxy, the forwarder —
  // and the wall hook kept its rejection, so a door that freed later was never taken. A refused door is walked again.
  it('walks a refused door on past its refusal, says the block once, and takes a door of it once one frees', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    probes.refused = true;
    const read = mockInventory(() => [null, '', '']);
    const before = logged.mock.calls.length;
    const listener = refusing();
    try {
      const door = doorAgain(listener.server);
      await vi.waitFor(() => { expect(doorsFull()).not.toBeNull(); }, { timeout: 10_000 });
      vi.setSystemTime(Date.now() + 30_000);
      const refused = await door.first.catch((e: unknown) => String(e));
      const binds = listener.binds();
      await vi.waitFor(() => { expect(listener.binds()).toBeGreaterThan(binds); }, { timeout: 10_000 });
      listener.open();
      const port = await door.bound;
      expect([refused, port >= DOORS.first && port <= DOORS.last, doorsFull(), logged.mock.calls.length - before]).toEqual([expect.stringContaining('within 30000 ms: refused'), true, null, 1]);
    } finally {
      read.mockRestore();
      probes.refused = false;
      vi.useRealTimers();
    }
  });

  // 10-29 00:07-02:18: the jail's "never another worker's door" went red ten rounds running, and the queue sent back ten
  // entries that landed unchanged at 02:56. A daemon's doors stand side by side (its cursor walks), and a door was asked
  // of 64 ports of the 256: one that began among them took a port past the block, which the jail leaves open to every worker.
  // Simulate occupied ports: reserving 64 real production doors here can starve the owner's daemon.
  it('takes a door of the block while any is free, however many in a row ahead of it are held', async () => {
    const kernelListen = vi.spyOn(Server.prototype, 'listen').mockImplementation(() => { throw new Error('a saturation test must not bind the daemon’s ports'); });
    probes.refused = true;
    const read = mockInventory(() => [null, '', '']);
    try {
      const size = DOORS.last - DOORS.first + 1;
      const inBlock = (port: number): boolean => port >= DOORS.first && port <= DOORS.last;
      const first = refusing();
      first.open();
      const at = await listenDoor(first.server);
      expect(inBlock(at)).toBe(true);
      const ahead = Array.from({ length: 64 }, (_, i) => DOORS.first + ((at - DOORS.first + 1 + i) % size));
      const bound: number[] = [];
      const next = refuseBinds(createServer(), (port) => !ahead.includes(port), (port) => { bound.push(port); });
      expect(inBlock(await listenDoor(next))).toBe(true);
      expect(bound.slice(0, 64)).toEqual(ahead);
      expect(bound).toHaveLength(65);
      expect(kernelListen).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      probes.refused = false;
      kernelListen.mockRestore();
    }
  });

  it('counts a door kept from before as not its own: a port a listen(0) can be given, or a service\'s', () => {
    expect(ownPort(58326)).toBe(false);
    expect(ownPort(27017)).toBe(false);
    expect(ownPort(21000)).toBe(true);
  });
});

describe('the folder a daemon’s successor starts in', () => {
  it('is the one the daemon was started in, though it has moved to its home, and its home once that is gone', async () => {
    const was = process.cwd(), project = realpathSync(await tempDir()), home = realpathSync(await tempDir());
    const successorIn = async (): Promise<string> => {
      const at = join(home, 'cwd');
      rmSync(at, { force: true });
      const child = spawnDaemon(openSync(at, 'a'), { file: process.execPath, args: ['-e', 'process.stdout.write(process.cwd())'], env: process.env });
      await new Promise<void>((resolve) => { child.once('exit', () => { resolve(); }); });
      return readFileSync(at, 'utf8');
    };
    try {
      process.chdir(project);
      expect(moveHome(home)).toBe(project);
      expect(process.cwd()).toBe(home);
      expect(await successorIn()).toBe(project);
      process.chdir(home);
      rmSync(project, { recursive: true });
      expect(await successorIn()).toBe(home);
    } finally {
      process.chdir(was);
    }
  });
});

// S144 (2026-10-16): a client run in a terminal a Claude Code session opened handed that session's marks to every
// daemon it started, and the daemon to its update's successor. A real child is started through the one launch.
describe('a daemon starts without a Claude session\'s vars (S144)', () => {
  const SESSION = { CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SSE_PORT: '4242', CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/tmp/session', CLAUDE_PID: '77', CLAUDE_CONFIG_DIR_OLD: '/tmp/old', CLAUDE_AGENT_SDK_VERSION: '0.9.0', AI_AGENT: 'claude-code' };
  // CLAUDE_CONFIG_DIR is the user's own home for their CLI, which the daemon reads (`login-homes.ts claudeHome`).
  const KEPT = { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: '/home/owner', ANTHROPIC_API_KEY: 'sk-ant-owner', OPENAI_API_KEY: 'sk-owner', BRIEFY_HOME: '/tmp/briefy-home', BRIEFY_JAILED: '1', CLAUDE_CONFIG_DIR: '/home/owner/.claude-work', MY_CLAUDE_NOTE: 'not a mark', CLAUDECODEX: 'not a mark' };

  it('drops every session mark from the child and keeps every other entry as it was', async () => {
    const at = `${await tempDir()}/env.json`;
    const parent: NodeJS.ProcessEnv = { ...SESSION, ...KEPT };
    const child = spawnDaemon(openSync(at, 'a'), { file: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify(process.env))'], env: parent });
    await new Promise<void>((resolve) => { child.once('exit', () => { resolve(); }); });
    const seen: unknown = JSON.parse(readFileSync(at, 'utf8'));
    for (const name of Object.keys(SESSION)) expect(seen).not.toHaveProperty(name);
    expect(seen).toMatchObject(KEPT);
    expect(parent).toEqual({ ...SESSION, ...KEPT });
  });
});
