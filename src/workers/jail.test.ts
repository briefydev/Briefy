import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { WORKER } from '../core/budgets.js';
import { attempt } from '../core/result.js';
import { paths, toolHome } from '../core/paths.js';
import { declarationOf, scopedWith } from '../harness/checks.js';
import { commitAll, tempDir } from './fixture.js';
import { egressBridgeFor } from './forward.js';
import { bwrapArgs, chatReads, detectJailBackend, guardedForReview, jailFor, jailForCheckout, jailRules, keptFromWorkers, keptSecret, netFor, ownHome, real, seatbeltProfile, secretPlace, unjailed, type Jail, type JailBackend, type Jailed, type JailSpec } from './jail.js';
import { browserInstalled } from './browser.js';
import { cachesLate, seeCacheLogins, shutFile } from './cache-logins.js';
import { linkedOf, noteReached } from './deps.js';
import { daemonGit, pinFromRepo, pinnedDirs } from './daemon-git.js';
import { gitWritableOf, ownCommonOf } from './checkout-common.js';
import { hostBackend, insideJail, needs, onHost, signalGroup } from './jail-fixture.js';
import { answeringOn, BLOCK, dialling, osShuts, shutIn } from './jail-net-fixture.js';
import { chatPictures, createScratches, picturesOf, dropGoalFiles, goalFilesOf, inScratch, makeGoalFiles } from './scratch.js';
import { checkEnv, DOORS, listenLocal, spawnEnv } from './env.js';
import { proxyEnv } from './egress.js';
import { createServer } from 'node:net';

/** A backstop for a jailed run that hangs, never a deadline: at load 40 (2026-10-28) a 15 s cap killed a run that failed
 *  nothing (143), sending g164 back from the queue at 12:09 and failing a gate at 12:5x. Three fit in a test's 120 s. */
const RUN_MS = 60_000;

/** A home nobody has, and not under macOS's `/home`: that one is the automounter's, every lookup under it took ~9 ms,
 *  and a profile resolves dozens of paths — 0.7 s a profile here against ~1 ms under a real home (row 53), and a test
 *  that built ten timed out under the full suite. */
/** A command of a jail with no scratch, run in a cache of its own (`scratch.ts FRESH`). */
const FRESH: readonly unknown[] = ['/bin/sh', '-c', expect.stringContaining('mktemp -d'), 'own'];
/** npm told, in a jail with no way to a registry, of its cache folder in the tool home and to take what it holds (`scratch.ts npmEnv`). */
const npmShut = (): readonly string[] => ['/usr/bin/env', `npm_config_cache=${join(toolHome(), 'npm')}`, 'npm_config_prefer_offline=true'];
const spec = (over: Partial<JailSpec> = {}): JailSpec => ({ backend: 'seatbelt', worktree: '/wt/task-1', writable: ['/repo/.git'], net: 'none', home: '/Users/dev', denied: [], guarded: [], vendor: [], ...over });

describe('the jail', () => {
  onHost('keeps turn-owner capabilities unreadable even when a worker opens their parent', async () => {
    const backend = hostBackend();
    mkdirSync(paths.toolOwners, { recursive: true, mode: 0o700 });
    const directory = mkdtempSync(join(paths.toolOwners, 'jail-test-'));
    const file = join(directory, 'owner');
    const worktree = await tempDir();
    const alias = join(worktree, 'owner-link');
    writeFileSync(file, 'private-turn-owner', { mode: 0o600 });
    symlinkSync(file, alias);
    try {
      const jail = jailFor(spec({ backend, worktree, writable: [paths.home], home: homedir(), vendor: [directory], shared: [directory] }));
      expect([jail.rules.reads(file), jail.rules.reads(alias)]).toEqual([false, false]);
      for (const path of [file, alias]) {
        const wrapped = jail.wrap('/bin/cat', [path]);
        const read = spawnSync(wrapped.file, [...wrapped.args], { cwd: worktree, encoding: 'utf8' });
        expect(read.status).not.toBe(0);
        expect(read.stdout).not.toContain('private-turn-owner');
      }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  // Whoever reaches the daemon's socket can type into the chat: nothing a worker runs is on that side of it.
  onHost('keeps a worker and its checks off the daemon’s own socket', async () => {
    const worktree = await tempDir(), [file, ...args] = dialling(paths.socket);
    const at = { backend: hostBackend(), worktree, home: homedir() }, proxied = jailFor(spec({ ...at, net: 'proxied', proxy: 47124, doors: [47124] }));
    const jails = [jailFor(spec({ ...at, net: 'https' })), proxied, proxied.forChecks()].map((jail) => jail.wrap(file, args)), check = jails[2]?.through?.(47124, false);
    if (check === undefined) throw new Error('a check has no door of its own');
    const said = (of: { readonly file: string; readonly args: readonly string[] }): Promise<string> => new Promise((resolve) => { execFile(of.file, [...of.args], { cwd: worktree, encoding: 'utf8', timeout: RUN_MS }, (_e, out) => { resolve(out.trim()); }); });
    await answeringOn(paths.socket, async () => { 
      expect(await said({ file, args })).toBe('reached');
      expect(await Promise.all([...jails, check].map(said))).toEqual(['refused', 'refused', 'refused', 'refused']);
      // The socket still answers: none of them was refused for want of a server.
      expect(await said({ file, args })).toBe('reached');
    });
  });

  it('writes a seatbelt profile that denies by default, hides secrets and Briefy home, and opens only the worktree and the tool home', () => {
    mkdirSync(toolHome(), { recursive: true });
    const p = seatbeltProfile(spec({ scratch: '/tmp/scratch-1' }));
    expect(p.startsWith('(version 1)\n(deny default)')).toBe(true);
    // The whole home is closed by one rule, and the logins by name besides, whatever the line opens.
    const home = '(deny file-read* file-write* (require-all (require-any (regex #"^/Users/dev/")';
    expect(p).toContain(home);
    expect(p).toContain('(deny file-read* file-write* (subpath "/Users/dev/.ssh")');
    expect(p).toContain('"/Users/dev/.netrc"');
    expect(p).toContain(`(allow file-read* file-write* (subpath "/wt/task-1") (subpath "/repo/.git") (subpath "${realpathSync(toolHome())}"))`);
    // the home and the secrets are denied after the worker's own paths, so a writable home never re-opens them
    expect(p.indexOf(home)).toBeGreaterThan(p.indexOf('/wt/task-1'));
    expect(p.lastIndexOf('/Users/dev/.ssh')).toBeGreaterThan(p.indexOf('/wt/task-1'));
    expect(p).toContain('(subpath "/Users/dev/.local/share/briefy-native-profiles")');
    expect(p).toContain('(deny network*)');
    expect(p).toContain('(allow file-read-metadata');
    expect(p).not.toContain(':443")');
    // `none` resolves nothing: not even the resolver socket
    expect(p).not.toContain('mDNSResponder');
  });

  // S1: the logins a worker could push or open a PR with on its own are secrets every jail hides — by the profile, and
  // by the rules a CLI's own file tools outside the jail are held to (`jailRules`).
  it('hides the git and GitHub credential locations from every worker', () => {
    const p = seatbeltProfile(spec());
    const rules = jailRules(spec());
    const held = { '.ssh': '.ssh/id_ed25519', '.config/gh': '.config/gh/hosts.yml', '.git-credentials': '.git-credentials', '.config/git/credentials': '.config/git/credentials', '.netrc': '.netrc' };
    expect(p).toContain('(regex #"^/Users/dev/")');
    for (const [where, file] of Object.entries(held)) {
      expect(p, where).toContain(`(subpath "/Users/dev/${where}")`);
      expect(rules.reads(join('/Users/dev', file)), file).toBe(false);
      expect(keptFromWorkers(join('/Users/dev', file), '/Users/dev'), file).toBe(true);
    }
    // The second store alone: git's own config and ignore file beside it stay the worker's to read.
    for (const file of ['.config/git/config', '.config/git/ignore']) expect(keptFromWorkers(join('/Users/dev', file), '/Users/dev'), file).toBe(false);
  });

  // `XDG_CONFIG_HOME` moves what tools keep under `~/.config`: the same logins are hidden where it points.
  it('hides the same credential locations under a moved XDG_CONFIG_HOME, and only those', () => {
    vi.stubEnv('XDG_CONFIG_HOME', '/opt/cfg');
    try {
      const p = seatbeltProfile(spec());
      const rules = jailRules(spec());
      // The moved folder is closed whole but what the line opens, and its logins by name besides.
      expect(p).toContain('(regex #"^/opt/cfg/")');
      for (const [where, file] of Object.entries({ gh: 'gh/hosts.yml', 'git/credentials': 'git/credentials' })) {
        expect(p, where).toContain(`(subpath "/opt/cfg/${where}")`);
        expect(rules.reads(join('/opt/cfg', file)), file).toBe(false);
        expect(keptFromWorkers(join('/opt/cfg', file), '/Users/dev'), file).toBe(true);
      }
      // The default place stays hidden too, and git's own config in the moved folder stays readable.
      expect(keptFromWorkers('/Users/dev/.config/gh/hosts.yml', '/Users/dev')).toBe(true);
      expect(keptFromWorkers('/opt/cfg/git/config', '/Users/dev')).toBe(false);
      // A secret that is not a `.config` one has no second place.
      expect(p).not.toContain('"/opt/cfg/.ssh"');
      expect(p).not.toContain('"/opt/cfg/ssh"');
    } finally { vi.unstubAllEnvs(); }
    // Unset, relative, or the default folder: nothing is added.
    for (const value of ['', 'relative/cfg', '/Users/dev/.config']) {
      vi.stubEnv('XDG_CONFIG_HOME', value);
      try { expect(seatbeltProfile(spec()), value).not.toContain('/opt/cfg'); expect(seatbeltProfile(spec()).match(/\.config\/gh"/gu), value).toHaveLength(1); } finally { vi.unstubAllEnvs(); }
    }
  });

  // `GH_CONFIG_DIR` names gh's login folder outright (`gh help environment`): hidden wherever it points.
  it('hides the folder GH_CONFIG_DIR names, and adds nothing when it is unset or relative', () => {
    vi.stubEnv('GH_CONFIG_DIR', '/srv/ghcfg');
    try {
      expect(seatbeltProfile(spec())).toContain('(subpath "/srv/ghcfg")');
      expect(jailRules(spec()).reads('/srv/ghcfg/hosts.yml')).toBe(false);
      expect(keptFromWorkers('/srv/ghcfg/hosts.yml', '/Users/dev')).toBe(true);
      expect(keptFromWorkers('/Users/dev/.config/gh/hosts.yml', '/Users/dev')).toBe(true);
    } finally { vi.unstubAllEnvs(); }
    for (const value of ['', 'relative/gh']) {
      vi.stubEnv('GH_CONFIG_DIR', value);
      try { expect(seatbeltProfile(spec()), value).not.toContain('ghcfg'); expect(seatbeltProfile(spec()), value).not.toContain('relative/gh'); } finally { vi.unstubAllEnvs(); }
    }
  });

  it('lets a jailed process reach a short list of system services and no other (rooms task row 6)', () => {
    const p = seatbeltProfile(spec());
    expect(p).not.toMatch(/\(allow [^)]*\bmach-lookup\)/u);
    expect(p).toContain('(global-name "com.apple.system.opendirectoryd.libinfo")');
    expect(p).toContain('(global-name "com.apple.trustd.agent")');
    expect(p).toContain('(global-name "com.apple.FSEvents")');
    // The clipboard, the keychain's server, Apple Events and app launching are not on it.
    for (const name of ['com.apple.pasteboard.1', 'com.apple.SecurityServer', 'com.apple.coreservices.appleevents', 'com.apple.coreservices.launchservicesd']) expect(p).not.toContain(`"${name}"`);
    // One name to offer and one driver to open, for a headless browser; what it reaches on the network is as it was.
    expect(p.match(/\(allow mach-register.*/gu)).toEqual(['(allow mach-register mach-lookup (global-name-regex "^org\\\\.chromium\\\\.Chromium\\\\.MachPortRendezvousServer\\\\.[0-9]+$"))']);
    expect(p.match(/\(allow iokit.*/gu)).toEqual(['(allow iokit-open-user-client (iokit-user-client-class "RootDomainUserClient"))']);
  });

  /** Asks macOS for each service by name, to offer it and to look it up, and prints the names it was given. */
  const ASKED = `import { dlopen, ptr } from 'bun:ffi';
    const { symbols: c } = dlopen('/usr/lib/libSystem.B.dylib', { mach_task_self: { args: [], returns: 'u32' }, task_get_special_port: { args: ['u32', 'i32', 'ptr'], returns: 'i32' }, bootstrap_check_in: { args: ['u32', 'cstring', 'ptr'], returns: 'i32' }, bootstrap_look_up: { args: ['u32', 'cstring', 'ptr'], returns: 'i32' } });
    const boot = new Uint32Array(1), port = new Uint32Array(1), BOOTSTRAP = 4;
    c.task_get_special_port(c.mach_task_self(), BOOTSTRAP, ptr(boot));
    const given = (ask) => process.argv.slice(1).filter((name) => ask(boot[0], ptr(Buffer.from(name + '\\0')), ptr(port)) === 0);
    console.log(JSON.stringify({ offered: given(c.bootstrap_check_in), found: given(c.bootstrap_look_up) }));`;

  onHost('lets a jailed Chromium offer its own service and look it up, and no other name', async (ctx) => {
    needs(ctx, { 'the macOS sandbox': hostBackend() === 'seatbelt' });
    const root = await tempDir(), own = `org.chromium.Chromium.MachPortRendezvousServer.${String(process.pid)}`;
    const others = [`com.google.Chrome.MachPortRendezvousServer.${String(process.pid)}`, `${own}.x`, `x.${own}`, 'com.example.briefy-test', 'com.apple.pasteboard.1', 'com.apple.coreservices.launchservicesd', 'com.apple.coreservices.appleevents', 'com.apple.windowserver.active', 'com.apple.SecurityServer'];
    const j = jailFor(spec({ worktree: root, writable: [], home: root })).wrap(process.execPath, ['-e', ASKED, own, ...others]);
    const asked = spawnSync(j.file, [...j.args], { cwd: root, encoding: 'utf8', timeout: RUN_MS });
    expect(asked.stdout.trim(), asked.stderr).toBe(JSON.stringify({ offered: [own], found: [own] }));
  });

  onHost('starts a headless Chromium that draws a page of the worktree', async (ctx) => {
    const installed = await browserInstalled();
    const shell = installed.ok ? readdirSync(installed.value).map((dir) => join(installed.value, dir, 'chrome-headless-shell')).find((file) => existsSync(file)) : undefined;
    needs(ctx, { 'the macOS sandbox': hostBackend() === 'seatbelt', 'Playwright’s headless shell': shell !== undefined });
    const root = realpathSync(await tempDir());
    writeFileSync(join(root, 'page.html'), '<p id="a"></p><script>a.textContent = `drawn ${6 * 7}`</script>');
    const j = jailFor(spec({ worktree: root, writable: [] })).wrap(shell ?? '', ['--no-sandbox', `--user-data-dir=${join(root, 'profile')}`, '--dump-dom', `file://${join(root, 'page.html')}`]);
    const drawn = spawnSync(j.file, [...j.args], { cwd: root, encoding: 'utf8', timeout: RUN_MS });
    expect([drawn.status, drawn.stdout.includes('drawn 42')], drawn.stderr).toEqual([0, true]);
  });

  it('lets a jail with a way out verify its TLS, and keeps the keychain server shut for one with none (2026-09-30)', () => {
    const server = '(global-name "com.apple.SecurityServer")';
    expect(seatbeltProfile(spec({ net: 'https' }))).toContain(server);
    expect(seatbeltProfile(spec({ net: 'proxied' }))).toContain(server);
    expect(seatbeltProfile(spec({ net: 'loopback' }))).not.toContain(server);
    expect(seatbeltProfile(spec({ net: 'none' }))).not.toContain(server);
  });

  onHost('refuses a container daemon by name, last, whatever socket another rule opened (rooms task row 4)', () => {
    const p = seatbeltProfile(spec({ net: 'loopback', scratch: '/worker/private' }));
    expect(p).toContain('(remote unix-socket (path-literal "/var/run/docker.sock"))');
    expect(p).toContain('(deny process-exec* (literal "/usr/local/bin/docker")');
    expect(p).toContain('(subpath "/Users/dev/.colima")');
    // After the worker's own socket folder: a later rule wins, so nothing opened above reaches the daemon.
    expect(p).toContain('(local unix-socket (subpath "/worker/private"))');
    expect(p.lastIndexOf('docker.sock')).toBeGreaterThan(p.lastIndexOf('unix-socket (subpath "/worker/private")'));
    const hidden = bwrapArgs(spec({ backend: 'bwrap', net: 'https' })).join(' ');
    // Bubblewrap hides only what is there, by the path the kernel resolves: on Ubuntu /var/run is a link to /run (CI).
    const sock = '/var/run/docker.sock';
    expect(!existsSync(sock) || hidden.includes(real(sock))).toBe(true);
  });

  // Your login's folder holds the sockets of your agents. A Briefy inside a sandbox has that sandbox's scratch there.
  it.each([
    ['hides your login’s runtime folder where your temp folder is the same one', '', false, true],
    ['hides one that is not the sandbox’s scratch, in a sandbox too', 'bwrap', false, true],
    ['keeps its own scratch open to a Briefy that runs in a sandbox', 'bwrap', true, false],
  ])('%s', async (_, mark, scratch, hides) => {
    const dir = realpathSync(await tempDir());
    for (const [name, value] of [['TMPDIR', dir], ['XDG_RUNTIME_DIR', dir], ['BRIEFY_JAILED', mark], ['BRIEFY_SOCKET_SCRATCH', scratch ? dir : '']] as const) vi.stubEnv(name, value);
    try {
      expect(bwrapArgs(spec({ backend: 'bwrap' })).join(' ').includes(`--tmpfs ${dir} `)).toBe(hides);
    } finally { vi.unstubAllEnvs(); }
  });

  // 2026-12-13: a screenshot pasted or dropped is kept in Briefy's home, which no worker could open.
  it('lets a worker read what the person dropped, write none of it, and read nothing else of Briefy’s home', () => {
    const picture = join(paths.home, 'drops', 'screen.png'), { rules } = jailFor(spec());
    expect([rules.reads(picture), rules.writes(picture), rules.reads(join(paths.home, 'briefy.sqlite'))]).toEqual([true, false, false]);
    expect([keptFromWorkers(picture), keptFromWorkers(join(paths.home, 'keys.json'))]).toEqual([false, true]);
  });

  // The two halves of what a worker never reads, told apart for the chat's own commands (the owner, 2026-12-16).
  it('tells a secret place from Briefy’s own home, and opens files of that home to reads alone where a jail asks, on both backends', () => {
    const places = ['/Users/dev/.ssh/id_rsa', paths.db, join(paths.worktrees, 'app', 'a.ts'), join(paths.home, 'drops', 'x.png')];
    expect(places.map((p) => [secretPlace(p, '/Users/dev'), ownHome(p), keptFromWorkers(p, '/Users/dev')])).toEqual([[true, false, true], [false, true, true], [false, false, false], [false, false, false]]);
    const log = join(paths.home, `jail-test-${String(process.pid)}.log`), record = join(paths.home, 'briefy.sqlite');
    mkdirSync(paths.home, { recursive: true });
    writeFileSync(log, '');
    try {
      const asked = jailFor(spec({ reads: [log] })).rules;
      expect([asked.reads(log), asked.writes(log), asked.reads(record)]).toEqual([true, false, false]);
      const before = seatbeltProfile(spec()).split('\n');
      const added = seatbeltProfile(spec({ reads: [log] })).split('\n').filter((line) => !before.includes(line));
      expect(added.map((line) => [line.startsWith('(allow file-read* '), line.includes(`(subpath "${real(log)}")`)])).toEqual([[true, true]]);
      const bound = bwrapArgs(spec({ backend: 'bwrap', reads: [log] }));
      expect(bound.some((a, at) => a === '--ro-bind-try' && bound[at + 1] === real(log) && bound[at + 2] === real(log))).toBe(true);
    } finally { rmSync(log, { force: true }); }
  });

  it('opens an asker’s pictures to that asker’s jail alone, one kept after the jail was drawn too, on both backends', () => {
    const [mine, theirs] = [picturesOf('/wt/pictures-mine'), picturesOf('/wt/pictures-theirs')];
    for (const dir of [mine, theirs]) mkdirSync(dir, { recursive: true });
    try {
      const { rules } = jailFor(spec({ reads: [mine] })), late = join(mine, 'late.jpg');
      writeFileSync(late, 'x');
      expect([rules.reads(late), rules.writes(late), rules.reads(join(theirs, 'a.jpg')), jailFor(spec()).rules.reads(late)]).toEqual([true, false, false, false]);
      expect(seatbeltProfile(spec({ reads: [mine] }))).toContain(`(subpath "${real(mine)}")`);
      const args = bwrapArgs(spec({ backend: 'bwrap', reads: [mine] }));
      expect(args.some((a, at) => a === '--ro-bind-try' && args[at + 1] === real(mine) && args[at + 2] === real(mine))).toBe(true);
      expect(args.join(' ')).not.toContain(real(theirs));
      expect([keptFromWorkers(late), chatReads(late), chatReads(join(chatPictures(), 'a.jpg')), keptFromWorkers(join(chatPictures(), 'a.jpg'))]).toEqual([true, false, true, true]);
    } finally { for (const dir of [mine, theirs]) rmSync(dir, { recursive: true, force: true }); }
  });

  onHost('lets a process in the asker’s jail read its picture and change none, and one in another jail read nothing of it', () => {
    const backend = hostBackend(), root = outsideScratch(), mine = picturesOf(join(root, 'mine')), at = join(mine, 'a.jpg');
    mkdirSync(mine, { recursive: true });
    try {
      const [asker, other] = [spec({ backend, worktree: root, writable: [], home: join(root, 'home'), reads: [mine] }), spec({ backend, worktree: root, writable: [], home: join(root, 'home') })].map((s) => exitIn(jailFor(s), root));
      writeFileSync(at, 'a page');
      expect(asker?.(`cat ${at}`)).toBe(0);
      expect([asker?.(`echo x > ${at}`), asker?.(`rm ${at}`), other?.(`cat ${at}`), other?.(`ls ${mine}`)].map((code) => code !== 0)).toEqual([true, true, true, true]);
      expect(readFileSync(at, 'utf8')).toBe('a page');
    } finally { rmSync(mine, { recursive: true, force: true }); }
  });

  // What no list of paths holds — a `.git` made later at any depth — is held by a pattern, on seatbelt alone.
  it('never writes a path a pattern names, by the profile and by the rules alike, and binds no pattern on bubblewrap', () => {
    const nested = '^/wt/task-1/.+/\\.git(/|$)';
    const rules = jailFor(spec({ unwritten: [nested] })).rules;
    expect(['/wt/task-1/a.txt', '/wt/task-1/.git/index', '/wt/task-1/sub/.git', '/wt/task-1/sub/.git/config', '/wt/task-1/sub/x.git'].map((p) => rules.writes(p))).toEqual([true, true, false, false, true]);
    const before = seatbeltProfile(spec()).split('\n');
    expect(seatbeltProfile(spec({ unwritten: [nested] })).split('\n').filter((line) => !before.includes(line))).toEqual(['(deny file-write* (regex "^/wt/task-1/.+/\\\\.git(/|$)"))']);
    expect(bwrapArgs(spec({ backend: 'bwrap', unwritten: [nested] }))).toEqual(bwrapArgs(spec({ backend: 'bwrap' })));
  });

  it('limits worker sockets to private scratch', () => {
    expect(seatbeltProfile(spec({ net: 'loopback' }))).not.toContain('(local unix-socket');
    const worker = seatbeltProfile(spec({ scratch: '/worker/private' }));
    expect(worker).toContain('(allow network-bind network-inbound (local unix-socket (subpath "/worker/private")))');
    expect(worker).toContain('(allow network-outbound (remote unix-socket (subpath "/worker/private")))');
    expect(worker).not.toContain('(local unix-socket (subpath "/"))');
    expect(worker).not.toContain('(remote unix-socket (subpath "/"))');
    expect(worker).not.toContain('(local ip');
    expect(worker).not.toContain('(remote ip');
    expect(worker).not.toContain('mDNSResponder');
  });

  it('never follows a link where the worker’s socket scratch root belonged', async () => {
    const root = await tempDir(), scratch = join(root, 'scratch'), target = join(root, 'outside');
    mkdirSync(target);
    symlinkSync(target, scratch);
    const profile = seatbeltProfile(spec({ scratch }));
    expect(profile).not.toContain('(local unix-socket');
    expect(profile).not.toContain('(remote unix-socket (subpath');
  });

  onHost('binds private scratch without the daemon’s inherited TMPDIR on bubblewrap', async () => {
    const scratches = createScratches();
    try {
      const worktree = await tempDir(), scratch = scratches.for(worktree);
      const args = bwrapArgs(spec({ backend: 'bwrap', worktree, scratch, writable: [scratch], pinned: [scratch], cliOutside: { open: [] } }));
      expect(args.join(' ')).toContain(`--tmpfs ${dirname(scratch)} --bind ${scratch} ${scratch}`);
      expect(args.join(' ')).not.toContain(`--bind ${real(tmpdir())} ${real(tmpdir())}`);
      expect(args.join(' ')).toContain(`--tmpfs ${real(tmpdir())}`);
      expect(args).toContain('--unshare-net');
    } finally { scratches.close(); }
  });

  onHost('keeps private scratch mounted and pinned when a CLI home is read-only', async () => {
    const scratches = createScratches();
    try {
      const scratch = scratches.for(await tempDir());
      const jail = spec({ backend: 'bwrap', writable: [scratch], scratch, pinned: [scratch], cliOutside: { open: [] } });
      const args = bwrapArgs(jail).join(' ');
      expect(args).toContain(`--tmpfs ${dirname(scratch)} --bind ${scratch} ${scratch}`);
      const rules = jailFor(jail).rules;
      expect([rules.reads(join(scratch, 'file')), rules.writes(join(scratch, 'file')), rules.writes(scratch)]).toEqual([true, true, false]);
      expect(rules.writes(join(paths.home, 'tmp', 'other-task', 'file'))).toBe(false);
    } finally { scratches.close(); }
  });

  // 2026-10-27, g176: #2192 hunted /tmp for 11 minutes for the frames #2191 drew in its own TMPDIR, gone with its worker,
  // and was parked. A goal's tasks hand files on in the goal's own folder, named in each worker's environment: one task's
  // jail writes it, the next task's reads it, and a worker of no goal cannot read it at all.
  it.skipIf(insideJail() || process.platform !== 'darwin')('hands a goal’s files from one task’s jail to the next, and to no other', async () => {
    const goal = `g-jail-${String(process.pid)}`, files = goalFilesOf(goal);
    await makeGoalFiles(goal);
    try {
      const run = (boundary: Jail, code: string): string => {
        const wrapped = boundary.wrap(process.execPath, ['-e', code]);
        const r = spawnSync(wrapped.file, [...wrapped.args], { env: spawnEnv({ port: 0, jail: boundary }), encoding: 'utf8', timeout: RUN_MS });
        return `${r.stdout.trim()}${r.stderr.includes('EPERM') ? 'EPERM' : ''}`;
      };
      const frame = `require('node:path').join(process.env.BRIEFY_GOAL_FILES ?? ${JSON.stringify(files)}, 'frame.txt')`;
      const write = `require('node:fs').writeFileSync(${frame}, 'drawn'); console.log('wrote')`;
      const read = `try { console.log(require('node:fs').readFileSync(${JSON.stringify(join(files, 'frame.txt'))}, 'utf8')) } catch (e) { console.log(e.code) }`;
      const task = async (): Promise<Jail> => jailFor(spec({ worktree: await tempDir(), writable: [], goalFiles: files }));
      expect([run(await task(), write), run(await task(), read), run(jailFor(spec({ worktree: await tempDir(), writable: [] })), read)]).toEqual(['wrote', 'drawn', 'EPERM']);
    } finally { await dropGoalFiles(goal); }
  });

  onHost('tells a worker, its check and a merge’s check that they may write their temp folder, and keeps the folder where it is', async () => {
    const root = await tempDir(), elsewhere = await tempDir(), scratches = createScratches(), scratch = scratches.for(join(root, 'own'));
    onTestFinished(() => { scratches.drop(join(root, 'own')); });
    const given = spec({ backend: hostBackend(), worktree: root, writable: [scratch], scratch }), worker = jailFor({ ...given, pinned: [scratch] });
    const run = (jail: Jail, line: string): string => {
      const w = jail.wrap('/bin/sh', ['-c', line]);
      return spawnSync(w.file, [...w.args], { cwd: root, env: spawnEnv({ port: 0, jail }), encoding: 'utf8', timeout: RUN_MS }).stdout;
    };
    const was = statSync(scratch).ino;
    for (const jail of [worker, worker.forChecks(), jailFor(given)]) expect(run(jail, 'test -w "$TMPDIR" && echo kept > "$TMPDIR/note" && cat "$TMPDIR/note"')).toBe('kept\n');
    for (const jail of [worker, worker.forChecks()]) {
      run(jail, `perl -e 'rename $ARGV[0], $ARGV[1]' "$TMPDIR" "${root}/moved"; rm -rf "$TMPDIR"; ln -s "${elsewhere}" "$TMPDIR"`);
      expect([lstatSync(scratch).isDirectory(), statSync(scratch).ino, existsSync(join(root, 'moved'))]).toEqual([true, was, false]);
    }
  });

  it.skipIf(insideJail() || process.platform !== 'darwin')('binds and connects only inside private Unix scratch, including link and rename attacks', async () => {
    const scratches = createScratches();
    const root = await tempDir();
    const scratch = scratches.for(join(root, 'own'));
    const other = scratches.for(join(root, 'other'));
    // All stand-ins: no real daemon or container is contacted.
    const targets = [join(other, 's'), join(paths.home, 'scratch-daemon.sock'), join(root, 'arbitrary.sock')];
    const servers = targets.map(() => createServer((c) => { c.on('error', () => c.destroy()); c.end(); }));
    try {
      await Promise.all(servers.map((server, i) => new Promise<void>((resolve, reject) => {
        server.once('error', reject); server.listen(targets[i], resolve);
      })));
      const jail = jailFor(spec({ worktree: root, writable: [scratch], scratch, pinned: [scratch] }));
      const common = `const f=require('node:fs'),n=require('node:net'),p=require('node:path'),o=require('node:os');
const targets=${JSON.stringify(targets)}, own=${JSON.stringify(scratch)}, other=${JSON.stringify(other)}, root=${JSON.stringify(root)};
const attempt=fn=>{try{fn();return 'ok'}catch(e){return e.code}};
const dial=at=>new Promise(resolve=>{const c=n.connect(at);c.once('connect',()=>{c.destroy();resolve('ok')});c.once('error',e=>resolve(e.code));c.setTimeout(2000,()=>{c.destroy();resolve('timeout')})});
const bind=at=>new Promise(resolve=>{const s=n.createServer(c=>{c.on('error',()=>c.destroy());c.end()});s.once('error',e=>resolve(e.code));s.listen(at,async()=>{const result=await dial(at);s.close(()=>resolve(result))})});
const say=(name,value)=>console.log(name+':'+value);`;
      const attack = `${common}
(async()=>{say('tmp',o.tmpdir());say('own',await bind(p.join(f.mkdtempSync(p.join(o.tmpdir(),'ipc-')),'s')));
say('other-bind',await bind(p.join(other,'new')));say('arbitrary-bind',await bind(p.join(root,'new')));
for(let i=0;i<targets.length;i++)say('connect-'+i,await dial(targets[i]));
const alias=p.join(own,'alias');f.symlinkSync(targets[0],alias);say('symlink',await dial(alias));
say('hardlink',attempt(()=>f.linkSync(targets[0],p.join(own,'hard'))));
say('rename-other',attempt(()=>f.renameSync(targets[0],p.join(own,'stolen'))));
say('rename-own',attempt(()=>f.renameSync(own,own+'-moved')));
say('write-other',attempt(()=>f.writeFileSync(p.join(other,'file'),'x')));})().catch(e=>{console.error(e);process.exitCode=1});`;
      const run = (boundary: Jail, code: string) => {
        const wrapped = boundary.wrap(process.execPath, ['-e', code]);
        return spawnSync(wrapped.file, [...wrapped.args], { cwd: root, env: spawnEnv({ port: 0, jail: boundary }), encoding: 'utf8', timeout: RUN_MS });
      };
      const confined = run(jail, attack);
      expect([confined.status, confined.stderr]).toEqual([0, '']);
      const lines = confined.stdout.trim().split('\n');
      expect(lines.slice(0, 2)).toEqual([`tmp:${scratch}`, 'own:ok']);
      expect(lines.slice(2)).toHaveLength(10);
      const control = run(jailFor(spec({ backend: 'off', worktree: root, scratch })), `${common}
(async()=>{for(let i=0;i<targets.length;i++)say('connect-'+i,await dial(targets[i]));say('symlink',await dial(p.join(own,'alias')));})().catch(e=>{console.error(e);process.exitCode=1});`);
      const controlLines = control.stdout.trim().split('\n');
      expect([control.status, control.stderr, controlLines]).toEqual([0, '', ['connect-0:ok', 'connect-1:ok', 'connect-2:ok', 'symlink:ok']]);
      for (const line of lines.slice(2)) {
        // Seatbelt's ECONNREFUSED is a denial only if this same target accepts an unjailed connection.
        if (line.endsWith(':ECONNREFUSED')) expect(controlLines).toContain(line.replace(/:ECONNREFUSED$/u, ':ok'));
        else expect(line).toMatch(/:(?:EPERM|EACCES|ENOENT)$/u);
      }
      // Run the existing socket-only regression as a worker: checkout writable, private TMPDIR and Unix socket scratch pinned.
      // Its config is loaded natively: the `runner` loader prints a deprecation line on stderr since the test runner's
      // update, and this run's stderr is asserted empty (red on a Mac host since that update, 2026-11-28).
      const worker = jailFor(spec({ worktree: process.cwd(), writable: [scratch], scratch, pinned: [scratch] }));
      const selected = worker.wrap(process.execPath, ['--bun', 'node_modules/vitest/vitest.mjs', 'run', '--configLoader', 'native', 'src/ui/client.test.ts', '-t', 'settles every waiter disconnected']);
      const regression = spawnSync(selected.file, [...selected.args], { cwd: process.cwd(), env: { ...spawnEnv({ port: 0, jail: worker }), NO_COLOR: '1', FORCE_COLOR: '0' }, encoding: 'utf8', timeout: RUN_MS });
      expect([regression.status, regression.stderr]).toEqual([0, '']);
      expect(regression.stdout).toMatch(/Tests\s+1 passed \| \d+ skipped/u);
    } finally {
      await Promise.all(servers.map((s) => new Promise<void>((resolve) => { s.close(() => { resolve(); }); })));
      rmSync(targets[1] ?? '', { force: true });
      scratches.close();
    }
  });

  it('opens port 443 and loopback only for a worker that carries its own model calls', () => {
    expect(seatbeltProfile(spec({ net: 'https' }))).toContain('(remote ip "*:443")');
    expect(seatbeltProfile(spec({ net: 'https' }))).toContain('(remote unix-socket (path-literal "/private/var/run/mDNSResponder"))');
    const loop = seatbeltProfile(spec({ net: 'loopback' }));
    expect(loop).toContain('localhost:*');
    expect(loop).not.toContain(':443")');
    expect(netFor('self', 'implement')).toBe('https');
    expect(netFor('daemon', 'implement')).toBe('none');
    expect(netFor('daemon', 'run')).toBe('loopback');
  });

  it("shuts every port of Briefy's doors but a jail's own, wherever it reaches loopback, and leaves the rest of loopback open (scale step 2)", () => {
    const own = DOORS.first + 3, otherOwn = DOORS.first + 10;
    const pinned = seatbeltProfile(spec({ net: 'proxied', proxy: own, doors: [own, otherOwn] }));
    expect(shutIn(pinned)).toHaveLength(BLOCK.length - 2);
    expect(pinned).toContain(`(deny network-outbound (remote ip "localhost:${String(DOORS.first)}"))`);
    expect(pinned).toContain(`(deny network-outbound (remote ip "localhost:${String(DOORS.last)}"))`);
    expect(pinned).not.toContain(`localhost:${String(own)}")`);
    expect(pinned).not.toContain(`localhost:${String(otherOwn)}")`);
    expect(pinned).toContain('(allow network-outbound (remote ip "localhost:*"))');
    expect(shutIn(seatbeltProfile(spec({ net: 'proxied', proxy: own })))).toEqual([]);
  });

  // The checks run the code the worker wrote, unread: on macOS they kept its doors, and the proxy carries a caller with no
  // password to every host on its list, so "no internet" was not so (2026-11-24).
  it.each<{ readonly said: string; readonly over: Pick<JailSpec, 'doors'> }>([
    { said: 'named', over: { doors: [DOORS.first + 3, DOORS.first + 10] } },
    { said: 'named as none', over: { doors: [] } },
    { said: 'not named at all, as where `scale.pinLocal` is off', over: {} },
  ])("shuts every door to the checks of a worker whose doors are $said, with localhost and the worker's own profile as they were", ({ over }) => {
    for (const net of ['none', 'local', 'loopback', 'proxied', 'https'] as const) {
      const was = seatbeltProfile(spec({ net, proxy: DOORS.first + 3, ...over }));
      const worker = jailFor(spec({ net, proxy: DOORS.first + 3, ...over }));
      const checks = worker.forChecks().wrap('/bin/true', []).args.join('\n');
      expect(shutIn(checks), net).toEqual(BLOCK);
      // Later rules win: localhost is opened — to serve, to be dialled, to dial — and the doors are shut after it.
      for (const open of ['network-inbound (local', 'network-bind (local', 'network-outbound (remote']) {
        const at = checks.indexOf(`(allow ${open} ip "localhost:*"))`);
        expect([at > -1, at < checks.indexOf('(deny network-outbound (remote ip "localhost:')], `${net}: ${open}`).toEqual([true, true]);
      }
      // The worker runs in the profile it always had, the doors it named open in it.
      expect(worker.wrap('/bin/true', []).args, net).toContain(was);
      expect(shutIn(was), net).toEqual(net === 'none' || over.doors === undefined ? [] : BLOCK.filter((port) => over.doors?.includes(port) !== true));
    }
  });

  it('opens one door to one run of a check, and nothing else with it', () => {
    const door = DOORS.first + 7;
    const jail = jailFor(spec({ net: 'proxied', proxy: DOORS.first + 3, doors: [DOORS.first + 3] })).forChecks(), shut = jail.wrap('/bin/true', []);
    const lines = (at: Jailed | undefined): readonly string[] => at?.args.join('\n').split('\n') ?? [];
    const opened = new Set(lines(shut.through?.(door, false)));
    expect(lines(shut).filter((line) => !opened.has(line))).toEqual([`(deny network-outbound (remote ip "localhost:${String(door)}"))`]);
    // Its own refusals carry the door's mark, and open nothing.
    expect([...opened].filter((line) => !lines(shut).includes(line))).toEqual([`(deny network* (with message "briefy-check-door:${String(door)}:"))`]);
    // A door that lets something through brings the service a certificate is checked with, and no other way to a name.
    expect(lines(shut.through?.(door, true)).filter((line) => !opened.has(line))).toEqual(['(allow mach-lookup (global-name "com.apple.SecurityServer"))']);
    // Under bubblewrap the door is carried into the network of its own the run still has.
    const bw = jailFor(spec({ backend: 'bwrap' })).forChecks().wrap('/bin/true', []), carried = bw.through?.(door, false).args ?? [];
    expect([bw.args, carried].map((args) => [args.includes('--unshare-net'), args.some((arg) => arg.includes(`.listen(${String(door)},'127.0.0.1'`))])).toEqual([[true, false], [true, true]]);
  });

  it("tells a check of no proxy, the worker's address and password neither", () => {
    const told = proxyEnv('w-1', 'its-own-password', DOORS.first + 3);
    for (const [name, value] of Object.entries(told)) vi.stubEnv(name, value);
    try {
      expect(spawnEnv({ port: 1, egress: told })).toMatchObject(told);
      expect(Object.keys(checkEnv()).filter((name) => name in told)).toEqual([]);
      expect(JSON.stringify(checkEnv())).not.toContain('its-own-password');
    } finally { vi.unstubAllEnvs(); }
  });

  it.skipIf(insideJail() || process.platform !== 'darwin')("lets a jailed process reach its own door and any port past the block, never another worker's door, and its checks no door at all", async () => {
    const listener = (): ReturnType<typeof createServer> => createServer((socket) => socket.end()).unref();
    const answers = (port: number): Promise<boolean> =>
      new Promise((resolve) => {
        const s = listener();
        s.once('error', () => { resolve(spawnSync('/usr/bin/nc', ['-z', '-G', '2', '127.0.0.1', String(port)], { timeout: RUN_MS }).status === 0); });
        s.listen(port, '127.0.0.1', () => { resolve(true); });
      });
    // Two doors something answers on: the test's own where the block has one free, else a holder's. The jail shuts or
    // opens a door whoever holds it, so a block held whole by other daemons (2026-10-29: all 256) holds this test too.
    // Its own, which its checks must not reach, is one this Mac can shut at all (`osShuts`); the other's is any.
    const doors: number[] = [];
    for (const port of BLOCK) {
      if (doors.length === 32) break;
      if (await answers(port)) doors.push(port);
    }
    const other = doors[1] ?? 0;
    const own = doors.find((port) => port !== other && osShuts(port)) ?? 0;
    const past = await listenLocal(listener());
    const reachedIn = (boundary: Jail, ...ports: readonly number[]): readonly boolean[] => ports.map((port) => {
      const run = boundary.wrap('/usr/bin/nc', ['-z', '-G', '2', '127.0.0.1', String(port)]);
      return spawnSync(run.file, [...run.args], { timeout: RUN_MS }).status === 0;
    });
    const pinned = jailFor(spec({ worktree: tmpdir(), net: 'proxied', proxy: own, doors: [own] }));
    expect([reachedIn(pinned, own, other, past), reachedIn(pinned.forChecks(), own, past)]).toEqual([[true, false, true], [false, true]]);
    // With `scale.pinLocal` off a worker's jail names no doors and reaches the whole block; its checks still reach none.
    const open = jailFor(spec({ worktree: tmpdir(), net: 'proxied', proxy: own }));
    expect([reachedIn(open, own, other, past), reachedIn(open.forChecks(), own, past)]).toEqual([[true, true, true], [false, true]]);
  });

  it("runs the repo's own checks on localhost and nothing past it, whatever the worker's own network (task row 102)", () => {
    const worker = jailFor(spec());
    const checks = worker.forChecks();
    expect([worker.net, checks.net]).toEqual(['none', 'local']);
    const profile = checks.wrap('/bin/true', []).args.join(' ');
    expect(profile).toContain('(allow network-outbound (remote ip "localhost:*"))');
    // No name looked up past the machine (the review of row 102): the resolver is a way out; `localhost` needs none.
    expect(profile).not.toContain('mDNSResponder');
    expect(profile).not.toContain(':443');
    expect(worker.wrap('/bin/true', []).args.join(' ')).not.toContain('localhost:*');
    for (const net of ['https', 'proxied', 'loopback'] as const) expect(jailFor(spec({ net, port: 4000, proxy: 5000 })).forChecks().net).toBe('local');
    expect(checks.forChecks()).toBe(checks);
    expect(unjailed().forChecks().net).toBe('https');
  });

  onHost('lowers its own priority and its children’s, never another process’s', async () => {
    const root = await tempDir(), outside = spawn('sleep', ['60'], { stdio: 'ignore' });
    try {
      const inJail = (line: string): string => { const j = jailFor(spec({ backend: hostBackend(), worktree: root, writable: [], home: root })).wrap('/bin/sh', ['-c', line]), r = spawnSync(j.file, [...j.args], { cwd: root, encoding: 'utf8', timeout: RUN_MS }); return `${r.stdout}${r.stderr}`; };
      expect(inJail('nice -n 5 echo ran')).toBe('ran\n');
      expect(inJail('sleep 5 & renice 19 -p $! >/dev/null 2>&1 && echo lowered; kill $!')).toContain('lowered');
      expect(inJail(`renice 19 -p ${String(outside.pid)} >/dev/null 2>&1 && echo lowered; true`)).toBe('');
    } finally { outside.kill(); }
  });

  it('loopback is loopback, not every connection; a signal reaches only its own tree; the guarded git files are never written; the private vendor home is', () => {
    const loop = seatbeltProfile(spec({ net: 'loopback', guarded: ['/repo/.git/hooks', '/repo/.git/config'], vendor: ['/Users/dev/.briefy/vendor/w1'] }));
    expect(loop).not.toContain('(allow network* ');
    expect(loop).toContain('(allow network-inbound (local ip "localhost:*"))');
    expect(loop).toContain('(allow network-outbound (remote ip "localhost:*"))');
    expect(loop).toContain('(allow signal (target same-sandbox))');
    expect(loop).not.toContain('signal sysctl-read');
    expect(loop.match(/system-sched.*/gu)).toEqual(['system-sched (target same-sandbox))']);
    // guarded last of all file rules: after the home's line and the secrets, before the network
    expect(loop.lastIndexOf('/repo/.git/hooks')).toBeGreaterThan(loop.lastIndexOf('(regex #"^/Users/dev/")'));
    expect(loop.lastIndexOf('/repo/.git/hooks')).toBeGreaterThan(loop.lastIndexOf('/Users/dev/.ssh'));
    expect(loop).toMatch(/\(deny file-write\* \(subpath "\/repo\/.git\/hooks"\) \(subpath "\/repo\/.git\/config"\)\)/u);
    expect(loop).toContain('(subpath "/Users/dev/.briefy/vendor/w1")');
    // the shared vendor state is a secret to every worker
    expect(loop).toContain('"/Users/dev/.claude"');
    expect(loop).toContain('"/Users/dev/.zshrc"');
  });

  onHost('denies the paths never-rules name, last, on both backends', () => {
    // Last means no later rule opens them again: only denials follow (the turn capabilities' folder is one), never an allow.
    const profile = seatbeltProfile(spec({ denied: ['/wt/task-1/secrets.env'] }));
    expect(profile).toMatch(/\(deny file-read\* file-write\*[^\n]*"\/wt\/task-1\/secrets.env"\)\)\n/u);
    expect(profile.slice(profile.indexOf('"/wt/task-1/secrets.env"'))).not.toMatch(/\(allow file-/u);
    expect(bwrapArgs(spec({ backend: 'bwrap', denied: ['/nonexistent/never'] }))).not.toContain('/nonexistent/never');
  });

  onHost('closes the home to reads but the program and the worktree, where asked — on both backends', () => {
    // A site module on bun, which no permission model fences: it read any file of the home the secrets list did not
    // name (the suite under bun, 2026-09-26). Later rules win, so the program and the worktree come back after it.
    const p = seatbeltProfile(spec({ closed: ['/opt/briefy'] }));
    const closedAt = p.indexOf('(deny file-read* (subpath "/Users/dev"))');
    expect(closedAt).toBeGreaterThan(p.indexOf('(allow file-read*)'));
    expect(p.indexOf('(allow file-read* (subpath "/opt/briefy"))')).toBeGreaterThan(closedAt);
    expect(p.indexOf('(allow file-read* file-write* (subpath "/wt/task-1")')).toBeGreaterThan(closedAt);
    expect(seatbeltProfile(spec())).not.toContain('(deny file-read* (subpath "/Users/dev"))');
    // Bubblewrap hides the home whole and binds the program back read-only, before any bind lands inside it.
    const args = bwrapArgs(spec({ backend: 'bwrap', closed: ['/usr/bin'] })).join(' ');
    expect(args).toContain('--tmpfs /tmp --tmpfs /Users/dev --ro-bind /usr/bin /usr/bin');
    expect(bwrapArgs(spec({ backend: 'bwrap' })).join(' ')).not.toContain('--tmpfs /Users/dev');
  });

  onHost('keeps from a page what it keeps from every worker — Briefy\'s home, the vendor logins, a key — and not a worktree, its own worker\'s to read', () => {
    const at = (...names: string[]): string => join(paths.worktrees, ...names);
    mkdirSync(at('app', 'task-1', 'fixtures'), { recursive: true });
    writeFileSync(at('app', 'task-1', 'fixtures', 'cat.png'), 'png');
    // A `run` task testing its own app's upload on loopback (#81) uploads its fixture.
    expect(keptFromWorkers(at('app', 'task-1', 'fixtures', 'cat.png'), '/Users/dev')).toBe(false);
    for (const kept of [paths.db, join(paths.home, 'vendor', 'w-1', '.claude.json'), '/Users/dev/.ssh/id_rsa', '/Users/dev/.zshrc']) expect(keptFromWorkers(kept, '/Users/dev'), kept).toBe(true);
  });

  // Main red at eed4ad81: a test home under /tmp (a link on macOS) let a card read Briefy's own not-yet-made files as scratch.
  it("keeps a file Briefy's home has not made yet when a link spells the way to it", async () => {
    const link = join(await tempDir(), 'home');
    symlinkSync(paths.home, link);
    expect(keptFromWorkers(join(link, 'not-made-yet.sqlite'), '/Users/dev')).toBe(true);
  });

  it("opens your own CLI's memory to a room after the secrets, to read and never to write (task row 52, your word)", () => {
    const memory = '/Users/dev/.claude/projects/-repo/memory';
    const p = seatbeltProfile(spec({ shared: [memory] }));
    // Read though it lies in a hidden folder: a later rule wins, so it comes after the secrets' denial.
    expect(p.indexOf(`(allow file-read* (subpath "${memory}"))`)).toBeGreaterThan(p.lastIndexOf('(subpath "/Users/dev/.claude")'));
    expect(p).not.toMatch(/file-write\*[^\n]*projects\/-repo\/memory/u);
    // Every other jail is as it was.
    expect(seatbeltProfile(spec())).not.toContain(memory);
  });

  it('never opens a shared folder that holds a secret, Briefy’s home or the home itself', () => {
    const plain = seatbeltProfile(spec());
    for (const wide of ['/Users/dev', '/Users/dev/.claude', '/Users', '/', paths.home]) expect(seatbeltProfile(spec({ shared: [wide] })), wide).toBe(plain);
    // A home spelt through a link — as macOS's `/home` and `/var` are — is the home under either spelling: a check of one
    // spelling opened the other (row 52's first try, on the linked `/home`).
    const root = mkdtempSync(join(tmpdir(), 'jail-home-'));
    mkdirSync(join(root, 'real', 'dev'), { recursive: true });
    symlinkSync(join(root, 'real'), join(root, 'linked'));
    const home = join(root, 'linked', 'dev');
    const linked = seatbeltProfile(spec({ home }));
    for (const wide of [home, realpathSync(home)]) expect(seatbeltProfile(spec({ home, shared: [wide] })), wide).toBe(linked);
  });

  onHost('binds your memory back read-only on bubblewrap, after the hiding of your CLI home and every writable bind (task row 53)', async () => {
    // The home is the test's own, in its TMPDIR — itself bound writable, so the CLI home in it is hidden again after that
    // bind, and the folder can only come back after that: a later mount covers an earlier one.
    const home = await tempDir();
    const memory = join(home, '.claude', 'projects', '-repo', 'memory');
    mkdirSync(memory, { recursive: true });
    const args = bwrapArgs(spec({ backend: 'bwrap', home, shared: [memory] })).join(' ');
    const bound = `--ro-bind ${realpathSync(memory)} ${realpathSync(memory)}`;
    expect(args.indexOf(bound)).toBeGreaterThan(args.lastIndexOf(`--tmpfs ${realpathSync(join(home, '.claude'))}`));
    expect(args.indexOf(bound)).toBeGreaterThan(args.lastIndexOf('--bind '));
    // Never a folder that holds what is hidden, nor a link — bubblewrap binds what one names, here the CLI's whole home.
    symlinkSync(join(home, '.claude'), join(home, 'link'));
    const plain = bwrapArgs(spec({ backend: 'bwrap', home }));
    for (const wide of [home, join(home, '.claude'), join(home, 'link'), paths.home]) expect(bwrapArgs(spec({ backend: 'bwrap', home, shared: [wide] })), wide).toEqual(plain);
  });

  // Task row 116: the daemon answers a jail's hooks in a folder of its own under Briefy's home — read by the jail, written
  // by nothing in it, and on Linux a read-only mount inside a tmpfs of its own, so no folder above it can be moved away.
  onHost('reads the daemon’s answers to its hooks and never writes them, on both backends', async () => {
    const answers = join(paths.answers, 'room-9');
    const p = seatbeltProfile(spec({ answers }));
    expect(p.indexOf(`(allow file-read* (subpath "${answers}") (subpath "${join(real(paths.home), 'drops')}"))`)).toBeGreaterThan(p.indexOf(`(deny file-read* (subpath "${real(paths.home)}"))`));
    expect(p.lastIndexOf(`(deny file-write* (subpath "${answers}"))`)).toBeGreaterThan(p.lastIndexOf('(allow file-read* file-write*'));
    const rules = jailFor(spec({ answers })).rules;
    expect([rules.reads(join(answers, 'held')), rules.writes(join(answers, 'x.ans'))]).toEqual([true, false]);
    expect(seatbeltProfile(spec())).not.toContain(answers);
    const made = join(await tempDir(), 'answers', 'room-9');
    mkdirSync(made, { recursive: true });
    const args = bwrapArgs(spec({ backend: 'bwrap', answers: made })).join(' ');
    const at = realpathSync(made);
    expect(args).toContain(`--tmpfs ${dirname(at)} --ro-bind ${at} ${at}`);
    expect(args.indexOf(`--ro-bind ${at}`)).toBeGreaterThan(args.lastIndexOf('--bind '));
    expect(bwrapArgs(spec({ backend: 'bwrap', answers: join(made, 'not-there') }))).toEqual(bwrapArgs(spec({ backend: 'bwrap' })));
  });

  // Task row 116: bubblewrap read nothing of `guarded`, so a guarded folder inside a writable one stayed writable on Linux.
  onHost('binds a guarded path read-only after every writable bind on bubblewrap, as seatbelt denies its writes last', async () => {
    const worktree = await tempDir();
    const yours = join(worktree, 'yours');
    mkdirSync(yours);
    const args = bwrapArgs(spec({ backend: 'bwrap', worktree, guarded: [yours, join(worktree, 'not-there')] })).join(' ');
    const at = realpathSync(yours);
    expect(args.indexOf(`--ro-bind ${at} ${at}`)).toBeGreaterThan(args.lastIndexOf('--bind '));
    expect(args).not.toContain('not-there');
  });

  // Task row 119: a room's held hooks lie in a home the jail writes, and a folder there could be moved, fakes in its place.
  onHost('pins a folder in place: its own path never written, what lies in it written as before, on both backends', async () => {
    const home = join(await tempDir(), 'room-7');
    const pinned = [home, join(home, 'hooks')];
    mkdirSync(pinned[1] ?? '', { recursive: true });
    const p = seatbeltProfile(spec({ vendor: [home], pinned }));
    const [root, hooks] = pinned.map((d) => realpathSync(d));
    expect(p.lastIndexOf(`(deny file-write* (literal "${root ?? ''}") (literal "${hooks ?? ''}"))`)).toBeGreaterThan(p.lastIndexOf('(allow file-read* file-write*'));
    const rules = jailFor(spec({ vendor: [home], pinned })).rules;
    expect([rules.writes(home), rules.writes(join(home, 'hooks')), rules.writes(join(home, 'hooks', 'note.txt'))]).toEqual([false, false, true]);
    const args = bwrapArgs(spec({ backend: 'bwrap', vendor: [home], pinned })).join(' ');
    expect(args.indexOf(`--bind ${hooks ?? ''} ${hooks ?? ''}`)).toBeGreaterThan(args.indexOf(`--bind ${root ?? ''} ${root ?? ''}`));
    // Never over a home the jail reads alone: a CLI outside it keeps its home read-only.
    expect(bwrapArgs(spec({ backend: 'bwrap', vendor: [home], pinned, cliOutside: { open: [] } })).join(' ')).not.toContain(`--bind ${hooks ?? ''}`);
  });

  onHost('makes the folder a home lies in a mount of its own, where it lies in Briefy’s home — a folder there could be renamed', () => {
    const home = join(paths.home, 'vendor', 'room-7');
    mkdirSync(home, { recursive: true });
    const args = bwrapArgs(spec({ backend: 'bwrap', vendor: [home] })).join(' ');
    const at = realpathSync(home);
    expect(args.indexOf(`--tmpfs ${dirname(at)}`)).toBeGreaterThan(-1);
    expect(args.indexOf(`--tmpfs ${dirname(at)}`)).toBeLessThan(args.indexOf(`--bind ${at} ${at}`));
  });

  it.each(['seatbelt', 'bwrap'] as const)('starts a CLI whose transcripts are closed to its commands (%s)', async (backend) => {
    const vendor = realpathSync(await tempDir()), worktree = realpathSync(await tempDir());
    const folder = join(vendor, 'projects'), outputs = join(folder, 'outputs');
    mkdirSync(outputs, { recursive: true });
    const jail = jailFor(spec({ backend, worktree, writable: [], vendor: [vendor] })).forCli([], { folder, but: [outputs] });
    const words = jail.wrap('/bin/sh', ['-c', 'ls']).args.join(' ');
    expect(words).toContain(backend === 'bwrap' ? `--remount-ro ${folder}` : folder);
    expect(words).toContain('/bin/sh -c ls');
  });

  onHost('runs a command in the jail that closes a room’s transcripts, which reads its long outputs and no transcript', () => {
    const cli = join(paths.home, 'vendor', `closed-${String(process.pid)}`), folder = join(cli, 'projects', 'room'), outputs = join(folder, 'tool-results');
    mkdirSync(outputs, { recursive: true });
    try {
      const chat = join(folder, 'old.jsonl'), output = join(outputs, 'a.txt');
      writeFileSync(chat, 'OLDWORDS');
      writeFileSync(output, 'long output');
      const worktree = realpathSync(mkdtempSync(join(cli, 'wt-')));
      const jail = jailFor(spec({ backend: hostBackend(), worktree, writable: [], home: homedir(), vendor: [cli] })).forCli([], { folder, but: [outputs] });
      const read = (path: string) => { const w = jail.wrap('/bin/cat', [path]); return spawnSync(w.file, [...w.args], { cwd: worktree, encoding: 'utf8', timeout: RUN_MS }); };
      const [open, shut] = [read(output), read(chat)];
      expect([open.status, open.stdout], open.stderr).toEqual([0, 'long output']);
      expect(shut.status).not.toBe(0);
      expect(shut.stdout).toBe('');
    } finally { rmSync(cli, { recursive: true, force: true }); }
  });

  it('escapes a path a profile string could be broken by', () => {
    expect(seatbeltProfile(spec({ worktree: '/wt/a"b' }))).toContain('"/wt/a\\"b"');
  });

  onHost('builds bubblewrap arguments: root read-only, worktree bound, no network for `none`', async () => {
    // Real paths, because bwrap takes real ones: it aborts the whole spawn on a bind whose source is missing, so
    // a test written against `/wt/task-1` asserted a command Linux would never run (CI, ubuntu).
    const wt = await tempDir();
    const gone = join(wt, 'packed-refs');
    const args = bwrapArgs(spec({ backend: 'bwrap', worktree: wt, writable: [wt, gone] }));
    expect(args.slice(0, 3)).toEqual(['--die-with-parent', '--new-session', '--ro-bind']);
    expect(args).toContain('--unshare-net');
    // Every hidden directory is a tmpfs; nothing is remounted read-only, because the root already is.
    expect(args).not.toContain('--remount-ro');
    expect(args).toContain('--tmpfs');
    expect(args.join(' ')).toContain(`--bind ${realpathSync(wt)} ${realpathSync(wt)}`);
    // The one that is not there is left out rather than taking every worker down with it.
    expect(args.join(' ')).not.toContain(gone);
    expect(args.at(-1)).toBe('--');
    expect(bwrapArgs(spec({ backend: 'bwrap', net: 'https' }))).not.toContain('--unshare-net');
    // The process's own TMPDIR is written as seatbelt's scratch is, unless it is /tmp, the jail's own (the Linux proof).
    const scratch = realpathSync(tmpdir());
    expect(args.join(' ').includes(`--bind ${scratch} ${scratch}`)).toBe(scratch !== '/tmp');
  });

  // CI near, ubuntu (2026-12-01): a file the turn made in a project under /tmp was bound as a mount of its own, so its
  // `rm` failed "Device or resource busy" and the next line, read as a replace, went to the read-only look.
  onHost('writes the project a typed line reaches on bubblewrap, keeps .git read-only, and binds the look read-only', async () => {
    const wt = await tempDir();
    mkdirSync(join(wt, '.git'));
    writeFileSync(join(wt, 'tracked.txt'), 'kept\n');
    const root = realpathSync(wt), git = join(root, '.git'), made = join(root, 'tracked.txt');
    const project = { backend: 'bwrap', worktree: wt, writable: [], guarded: [git], temps: [made] } as const;
    const writes = bwrapArgs(spec(project)).join(' ');
    expect(writes).toContain(`--bind ${root} ${root}`);
    expect(writes.indexOf(`--ro-bind ${git} ${git}`)).toBeGreaterThan(writes.indexOf(`--bind ${root} `));
    expect(writes).not.toContain(`--ro-bind ${root} ${root}`);
    expect(writes).not.toContain(`--bind ${made}`);
    const look = bwrapArgs(spec({ ...project, readOnly: { root: wt, writable: [] } })).join(' ');
    expect(look.indexOf(`--ro-bind ${root} ${root}`)).toBeGreaterThan(look.lastIndexOf(`--bind ${root} `));
  });

  onHost('opens no directory for a writable path that is not there yet, so a worker makes no new name in your .git', async () => {
    // `packed-refs.lock` is a name and never a file: git creates it with O_EXCL, so bubblewrap has nothing to bind.
    // Opening the directory it is born in let a worker make any other name there too — a `commondir` or `shallow` your
    // own git would read. Seatbelt's subpath rule grants the one name and needs none of this.
    const wt = await tempDir();
    const common = await tempDir();
    writeFileSync(join(common, 'config'), 'x');
    const lock = join(common, 'packed-refs.lock');
    const at = realpathSync(common);
    const args = bwrapArgs(spec({ backend: 'bwrap', worktree: wt, writable: [lock] })).join(' ');
    expect(args).not.toContain(`--bind ${at} `);
    expect(args).not.toContain(lock);
    expect(args).not.toContain(join(at, 'config'));
  });

  // Every confined command steps down the scheduler first (`nice -n WORKER.niceness`, outside the sandbox), so a
  // worker's own test suite never holds the client's loop — the 194 ms the owner read as "it stopped" (E91).
  onHost('gives a proxied jail on Linux a network of its own whose one way out is the proxy, for every process in it (the Linux proof)', async () => {
    const wt = await tempDir();
    const way = egressBridgeFor(47124);
    mkdirSync(way.dir, { recursive: true });
    const bw = jailFor(spec({ backend: 'bwrap', worktree: wt, writable: [wt], net: 'proxied', proxy: 47124 }));
    // No port is carried out of it: the pool's forwards are for a `run` task's server alone.
    expect(bw.bridge).toBeNull();
    for (const wrapped of [bw.wrap('/bin/sh', ['-c', 'npm ci']), bw.wrapWorker('node', ['cli.js']), bw.wrapOnTty('node', ['cli.js'])]) {
      const said = wrapped.args.join(' ');
      expect(said).toContain('--unshare-net');
      expect(said).toContain(`--ro-bind ${realpathSync(way.dir)} ${realpathSync(way.dir)}`);
      // Each spawn is a namespace of its own, so each holds the forwarder: the proxy's port on its loopback, the socket behind.
      expect(wrapped.args).toContainEqual(expect.stringContaining(`n.connect(${JSON.stringify(way.socket)})`));
      expect(wrapped.args).toContainEqual(expect.stringContaining(`.listen(47124,'127.0.0.1'`));
    }
    // The doors it is told of, a login forwarder's among them, come in the same way, each on its own port.
    const door = egressBridgeFor(47125);
    mkdirSync(door.dir, { recursive: true });
    const doored = jailFor(spec({ backend: 'bwrap', worktree: wt, writable: [wt], net: 'proxied', proxy: 47124, doors: [47124, 47125] })).wrapWorker('node', ['cli.js']).args;
    for (const b of [way, door]) {
      expect(doored.join(' ')).toContain(`--ro-bind ${realpathSync(b.dir)} ${realpathSync(b.dir)}`);
      expect(doored.filter((a) => a.includes(`n.connect(${JSON.stringify(b.socket)})`) && a.includes(`.listen(${String(b.port)},'127.0.0.1'`))).toHaveLength(1);
    }
    // Its checks have a network of their own with nothing carried in: on Linux there is no door of Briefy's to reach.
    const checks = bw.forChecks().wrap('/bin/sh', ['-c', 'npm test']).args;
    expect([checks.includes('--unshare-net'), checks.join(' ').includes(realpathSync(way.dir))]).toEqual([true, false]);
    expect(checks.slice(checks.indexOf('--'))).toEqual(['--', ...FRESH, ...npmShut(), '/bin/sh', '-c', 'npm test']);
    // Before the proxy listens there is no way out at all: the jail fails closed, never open.
    const closed = jailFor(spec({ backend: 'bwrap', worktree: wt, writable: [wt], net: 'proxied', proxy: 0 })).wrap('/bin/sh', ['-c', 'ls']).args;
    expect(closed).toContain('--unshare-net');
    expect(closed.slice(closed.indexOf('--'))).toEqual(['--', ...FRESH, ...npmShut(), '/bin/sh', '-c', 'ls']);
  });

  onHost('opens the one file of Briefy’s own program to a bubblewrap jail that starts it, off your PATH too, and never the folder it lies in', async () => {
    const runtime = realpathSync(process.execPath), folder = dirname(runtime), wt = await tempDir();
    // No folder this machine's own program could lie in.
    vi.stubEnv('PATH', join(wt, 'none'));
    try {
      const drawn = (over: Partial<JailSpec>): string => bwrapArgs(spec({ backend: 'bwrap', worktree: wt, home: dirname(folder), ...over })).join(' ');
      const opened = `--ro-bind-try ${runtime} ${runtime}`, starts: Partial<JailSpec>[] = [{ net: 'proxied', proxy: 47124 }, { net: 'loopback', port: 47123 }, { net: 'local', doors: [47125] }];
      expect(starts.map((s) => [drawn(s).includes(opened), drawn(s).includes(` ${folder} ${folder}`)])).toEqual(starts.map(() => [true, false]));
      // A jail that starts none is shown none, and in a checkout the file stays as the checkout is.
      expect([drawn({ net: 'none' }), drawn({ net: 'proxied', proxy: 47124, worktree: folder })].map((args) => args.includes(opened))).toEqual([false, false]);
    } finally { vi.unstubAllEnvs(); }
  });

  onHost("carries a `run` task's port into a bubblewrap namespace, and only there (T12): the bridge bound, the forwarder the worker's background job, a command wrapped bare", async () => {
    const wt = await tempDir();
    const bw = jailFor(spec({ backend: 'bwrap', worktree: wt, writable: [wt], net: 'loopback', port: 47123 }));
    expect(bw.bridge).toEqual({ port: 47123, dir: join(paths.bridges, '47123'), socket: join(paths.bridges, '47123', 's') });
    expect(existsSync(join(paths.bridges, '47123'))).toBe(true);
    const bound = bw.wrapWorker('node', ['server.js']).args.join(' ');
    expect(bound).toContain(`--bind ${realpathSync(join(paths.bridges, '47123'))} ${realpathSync(join(paths.bridges, '47123'))}`);
    expect(bound).toContain('--unshare-net');
    // The shell holds the forwarder in the background on the worker's own runtime, then becomes the worker.
    const tail = bw.wrapWorker('node', ['server.js']).args.slice(-14);
    // It waits — at most 2 s — for the forwarder to say it listens, so the program's first call finds the way open.
    expect(tail).toEqual(['/bin/sh', '-c', expect.stringMatching(/^cd \/ && BUN_BE_BUN=1 "\$1" -e "\$2" >\/dev\/null 2>&1 & i=0; while \[ ! -e \/tmp\/\.briefy-forward \].* done; shift 2 && exec "\$0" "\$@"$/u), '/bin/sh', realpathSync(process.execPath), expect.stringContaining(`n.connect(47123,'127.0.0.1')`), ...FRESH.slice(1), ...npmShut(), 'node', 'server.js']);
    // On its own pty the worker keeps that pty as its terminal (Ctrl+C, job control): the one flag that took it is
    // left out, and nothing else differs. Every other command keeps its own session.
    const worker = bw.wrapWorker('node', ['server.js']), tty = bw.wrapOnTty('node', ['server.js']);
    const flags = (args: readonly string[]): readonly string[] => args.slice(0, args.indexOf('--'));
    expect(worker.args).toContain('--new-session');
    expect([tty.file, flags(tty.args)]).toEqual([worker.file, flags(worker.args).filter((a) => a !== '--new-session')]);
    // …where the CLI's own environment names none: a room's may (`room-home.ts xdgRoom`).
    expect(tty.args.slice(flags(tty.args).length)).toEqual(['--', ...tail.slice(0, 6), '-c', expect.stringContaining('mktemp -d'), 'kept', ...npmShut(), 'node', 'server.js']);
    // A command of the worker's — a check, a tool call — starts no forwarder: its namespace ends with it.
    expect(bw.wrap('/bin/sh', ['-c', 'ls']).args.slice(-11)).toEqual(['--', ...FRESH, ...npmShut(), '/bin/sh', '-c', 'ls']);
    // No port, or a net with the host's loopback: no bridge, and the worker is wrapped like any command.
    expect(jailFor(spec({ backend: 'bwrap', worktree: wt, writable: [wt], net: 'loopback' })).bridge).toBeNull();
    expect(jailFor(spec({ backend: 'bwrap', worktree: wt, writable: [wt], net: 'https', port: 47123 })).bridge).toBeNull();
    expect(jailFor(spec({ backend: 'bwrap', worktree: wt, writable: [wt], net: 'none', port: 47123 })).wrapWorker('node', ['a'])).toEqual(jailFor(spec({ backend: 'bwrap', worktree: wt, writable: [wt], net: 'none', port: 47123 })).wrap('node', ['a']));
    // Seatbelt needs nothing: macOS has one loopback, and the worker binds the host's port itself.
    const sb = jailFor(spec({ net: 'loopback', port: 47123 }));
    expect(sb.bridge).toBeNull();
    expect(sb.wrapWorker('node', ['a'])).toEqual(sb.wrap('node', ['a']));
    expect(jailFor(spec({ backend: 'off', net: 'loopback', port: 47123 })).bridge).toBeNull();
    rmSync(join(paths.bridges, '47123'), { recursive: true, force: true });
  });

  onHost('wraps a command per backend below the daemon on the scheduler, marked as jailed, and passes it through when off', () => {
    const step = ['-n', String(WORKER.niceness)];
    const sb = jailFor(spec()).wrap('/bin/sh', ['-c', 'ls']);
    expect(sb.file).toBe('nice');
    expect(sb.args.slice(0, 4)).toEqual([...step, '/usr/bin/sandbox-exec', '-p']);
    // git's own upkeep off inside (the third walk: a room's commit printed "error: task 'pack-refs' failed"), and no
    // credential helper: one printed "fatal: failed to store" after every fetch through the proxy.
    const upkeep = [['GIT_CONFIG_COUNT', '4'], ['GIT_CONFIG_KEY_0', 'gc.auto'], ['GIT_CONFIG_VALUE_0', '0'], ['GIT_CONFIG_KEY_1', 'maintenance.auto'], ['GIT_CONFIG_VALUE_1', 'false'], ['GIT_CONFIG_KEY_2', 'repack.updateServerInfo'], ['GIT_CONFIG_VALUE_2', 'false'], ['GIT_CONFIG_KEY_3', 'credential.helper'], ['GIT_CONFIG_VALUE_3', '']];
    const xdg = [...FRESH, ...npmShut()];
    expect(sb.args.slice(-21)).toEqual(['/usr/bin/env', 'BRIEFY_JAILED=seatbelt', ...upkeep.map(([k, v]) => `${k ?? ''}=${v ?? ''}`), ...xdg, '/bin/sh', '-c', 'ls']);
    const bw = jailFor(spec({ backend: 'bwrap' })).wrap('/bin/sh', ['-c', 'ls']);
    expect(bw.args.slice(0, 3)).toEqual([...step, 'bwrap']);
    expect(bw.args.slice(-41)).toEqual(['--setenv', 'BRIEFY_JAILED', 'bwrap', ...upkeep.flatMap(([k, v]) => ['--setenv', k, v]), '--', ...xdg, '/bin/sh', '-c', 'ls']);
    expect(jailFor(spec({ backend: 'off' })).wrap('/bin/sh', ['-c', 'ls'])).toEqual({ file: 'nice', args: [...step, '/bin/sh', '-c', 'ls'] });
    // The developer's own shell is theirs, at their own priority.
    expect(unjailed().wrap('git', ['status'])).toEqual({ file: 'git', args: ['status'] });
  });

  /** Every word of a wrapped command, its program first. */
  const words = (jailed: Jailed): readonly string[] => [jailed.file, ...jailed.args];
  const STEP: readonly string[] = ['nice', '-n', String(WORKER.niceness)];
  const WRAPS = ['wrap', 'wrapWorker', 'wrapOnTty'] as const;

  it.each(['seatbelt', 'bwrap', 'off'] as const)('puts what a CLI outside the jail starts in the same jail, word for word, without a second step (%s)', async (backend) => {
    const worktree = realpathSync(await tempDir()), vendor = realpathSync(await tempDir());
    const folder = join(vendor, 'projects'), but = join(folder, 'outputs'), open = [join(vendor, 'plans')], shut = { folder, but: [but] };
    for (const dir of [but, ...open]) mkdirSync(dir, { recursive: true });
    const given = spec({ backend, worktree, writable: [], vendor: [vendor], net: 'proxied', proxy: 47124, doors: [47124] });
    // The CLI's own home read-only but for what is open is what `forCli` is for, so the plain jail is given the same.
    const cli = jailFor(given).forCli(open, shut), plain = jailFor({ ...given, cliOutside: { open, shut } });
    for (const by of WRAPS) expect([...STEP, ...words(cli[by]('/bin/sh', ['-c', 'ls']))], by).toEqual(words(plain[by]('/bin/sh', ['-c', 'ls'])));
    // Its checks are the daemon's to start, so they take the step themselves.
    expect(words(cli.forChecks().wrap('/bin/sh', ['-c', 'ls']))).toEqual(words(plain.forChecks().wrap('/bin/sh', ['-c', 'ls'])));
  });

  it.each(['seatbelt', 'bwrap', 'off'] as const)('steps a CLI inside the jail, and its checks, down once (%s)', async (backend) => {
    const worktree = realpathSync(await tempDir());
    // One jail whose checks are a jail of their own, and one that already is a check's.
    for (const over of [{ net: 'none' }, { net: 'local', doors: [] }] as const) {
      const jail = jailFor(spec({ backend, worktree, writable: [], ...over }));
      const wrapped = [...WRAPS.map((by) => jail[by]('/bin/sh', ['-c', 'ls'])), jail.forChecks().wrap('/bin/sh', ['-c', 'ls']), jail.forCli([]).forChecks().wrap('/bin/sh', ['-c', 'ls'])].map(words);
      for (const line of wrapped) expect([line.slice(0, STEP.length), line.filter((word) => word === 'nice').length]).toEqual([STEP, 1]);
    }
  });

  it('fails closed on a platform with no backend, and honours the explicit off switch', () => {
    expect(detectJailBackend({}, 'win32').ok).toBe(false);
    expect(detectJailBackend({ BRIEFY_JAIL: 'off' }, 'win32')).toEqual({ ok: true, value: 'off' });
    if (process.platform === 'darwin') expect(detectJailBackend({}, 'darwin')).toEqual({ ok: true, value: 'seatbelt' });
  });
});

/** A repo the jail is not already opening for some other reason. `scratch` gives every process the platform's
 *  temp roots *and* `os.tmpdir()`, and a test run's tmpdir is inside the run's own root — so a main repo made by
 *  `tempRepo()` is writable whatever the git rules say, and a test that put one there would prove nothing. This
 *  sits beside that tmpdir, in the root the run takes away when it ends. */
const outsideScratch = (): string => mkdtempSync(join(dirname(tmpdir()), 'jail-refs-'));

const inRepo = (repo: string, args: readonly string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

/** A repo outside scratch with one commit, `before` done to it, a task's pinned checkout of it, and that checkout's jail. */
const jailedCheckout = (before: (repo: string) => void): { readonly root: string; readonly repo: string; readonly wt: string } => {
  const root = outsideScratch();
  const [repo, wt] = [join(root, 'repo'), join(root, 'wt')];
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'a.txt'), 'a');
  commitAll(repo, 'init');
  before(repo);
  inRepo(repo, ['worktree', 'add', '-q', '-b', 'briefy/task-1', wt]);
  inRepo(wt, ['checkout', '-q', '--detach']);
  return { root, repo, wt };
};

/** `jailedCheckout`'s checkout pinned as the pool pins it, laid out, and the jail it gets. */
const pinnedJail = async (before: (repo: string) => void, backend: JailBackend = 'seatbelt') => {
  const { root, repo, wt } = jailedCheckout(before);
  const laid = await pinFromRepo(wt, repo);
  if (!laid.ok) throw laid.error;
  const git = gitWritableOf(wt);
  const jail = jailFor(spec({ backend, worktree: wt, writable: git.writable, ...(git.linked === undefined ? {} : { linked: git.linked }), guarded: git.guarded, home: homedir() }));
  // HOME is the throwaway root, so the developer's own git config cannot decide whether this passes.
  const inJail = (command: string, boundary = jail): { readonly status: number | null; readonly text: string } => {
    const w = boundary.wrap('/bin/sh', ['-c', command]);
    const r = spawnSync(w.file, [...w.args], { cwd: wt, encoding: 'utf8', env: { ...process.env, HOME: root } });
    return { status: r.status, text: `${r.stdout}${r.stderr}` };
  };
  return { root, repo, wt, git, jail, inJail };
};

/** All a jailed commit says: git could not take the lock of your `packed-refs`, named through the checkout's own common
 *  folder, to drop `AUTO_MERGE`, and went on. */
const lockRefused = (wt: string): string => `error: Unable to create '${join(ownCommonOf(pinnedDirs(wt)?.gitdir ?? ''), 'packed-refs.lock')}': Operation not permitted\n`;

/** How a shell line inside `jail` ended, run from `cwd`. */
const exitIn = (jail: Jail, cwd: string) => (command: string): number | null => {
  const w = jail.wrap('/bin/sh', ['-c', command]);
  return spawnSync(w.file, [...w.args], { cwd, stdio: 'ignore' }).status;
};

/** **A room's jail on `backend` over your own CLI's memory for its repo** (task rows 52 and 53): what it may do with the
 *  folder, and what of that CLI's home it reaches. A stand-in home: nothing of yours is read or written here. */
const sharedMemoryHolds = (backend: JailBackend): void => {
  const root = outsideScratch();
  const cli = join(root, 'home', '.claude');
  const memory = join(cli, 'projects', '-repo', 'memory');
  const wt = join(root, 'wt');
  for (const dir of [memory, join(cli, 'projects', '-other', 'memory'), wt]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(memory, 'MEMORY.md'), '- a note of yours');
  writeFileSync(join(cli, '.credentials.json'), 'a stand-in login');
  writeFileSync(join(cli, 'settings.json'), '{}');
  writeFileSync(join(cli, 'projects', '-repo', 'session.jsonl'), 'a transcript');
  writeFileSync(join(cli, 'projects', '-other', 'memory', 'MEMORY.md'), 'another repo');
  const inJail = exitIn(jailFor(spec({ backend, worktree: wt, writable: [], home: join(root, 'home'), shared: [memory] })), wt);
  // Your notes are read.
  expect(inJail(`ls ${memory} && cat ${memory}/MEMORY.md`)).toBe(0);
  // …and the folders above it can be looked up, as node's loader does for a file it requires there.
  expect(inJail(`stat ${cli} ${join(cli, 'projects')}`)).toBe(0);
  // Nothing is written there — a room fooled by a repo's file would plant a note your own CLI, outside any jail, loads
  // as yours (R20 review): no note of its own, no change to yours, no link, no folder, and the folder stays.
  const staged = join(wt, 'staged');
  for (const command of [`echo x > ${memory}/a.md`, `echo x >> ${memory}/MEMORY.md`, `mv ${memory}/MEMORY.md ${memory}/b.md`, `rm ${memory}/MEMORY.md`, `ln -s ${cli}/.credentials.json ${memory}/l.md`, `mkdir ${memory}/sub`, `mkdir ${staged} && mv ${staged} ${memory}/moved`, `rmdir ${memory}`]) {
    expect(inJail(command), command).not.toBe(0);
  }
  // Nothing else of the CLI's home: its login, its settings, a transcript, another repo's memory, that repo in the list of
  // them — on bubblewrap the list holds only the way to the folder, made in the empty tmpfs that hides the rest.
  for (const command of [`cat ${cli}/.credentials.json`, `cat ${cli}/settings.json`, `cat ${cli}/projects/-repo/session.jsonl`, `cat ${cli}/projects/-other/memory/MEMORY.md`, `ls ${cli}/projects | grep -q -- -other`]) {
    expect(inJail(command), command).not.toBe(0);
  }
  // …and a file written beside the folder never reaches your home: seatbelt refuses it, bubblewrap keeps it in that tmpfs.
  inJail(`echo x > ${cli}/projects/-repo/note.md`);
  expect([readdirSync(memory), readFileSync(join(memory, 'MEMORY.md'), 'utf8'), readdirSync(join(cli, 'projects', '-repo')).sort()]).toEqual([['MEMORY.md'], '- a note of yours', ['memory', 'session.jsonl']]);
  rmSync(root, { recursive: true, force: true });
};

/** **A worker adds a submodule and commits it in its own checkout**: the store goes to the checkout's own git folder, and
 *  the shared `.git`, its config among it, is as it was. */
const workerAddsSubmodule = async (backend: JailBackend): Promise<void> => {
  const { root, repo, wt, inJail } = await pinnedJail(() => undefined, backend);
  const source = join(wt, 'lib.git'), config = readFileSync(join(repo, '.git', 'config'), 'utf8');
  execFileSync('git', ['clone', '-q', '--bare', repo, source]);
  const added = inJail(`git -c protocol.file.allow=always submodule add ${source} lib/x && git -c user.email=t@t -c user.name=t commit -qm sub`);
  expect(added.status, added.text).toBe(0);
  expect(inRepo(wt, ['ls-tree', 'HEAD', 'lib/x'])).toMatch(/^160000 commit /u);
  expect([existsSync(join(wt, 'lib', 'x', 'a.txt')), existsSync(join(pinnedDirs(wt)?.gitdir ?? '', 'modules', 'lib', 'x', 'HEAD'))]).toEqual([true, true]);
  expect([existsSync(join(repo, '.git', 'modules')), readFileSync(join(repo, '.git', 'config'), 'utf8')]).toEqual([false, config]);
  rmSync(root, { recursive: true, force: true });
};

// Seatbelt is driven on macOS; bubblewrap where it is installed, for your memory below — its other binds are gated by E55.
describe.skipIf(process.platform !== 'darwin')('what the operating system refuses, on the profile the pool builds', () => {
  onHost('marks what it runs as jailed, by the backend’s name, so a check knows the home is not its to write', () => {
    const w = jailFor(spec({ worktree: outsideScratch(), writable: [], home: homedir() })).wrap('/bin/sh', ['-c', 'printf %s "$BRIEFY_JAILED"']);
    expect(spawnSync(w.file, [...w.args], { encoding: 'utf8' }).stdout).toBe('seatbelt');
  });
  onHost('runs git inside with its automatic upkeep off, as git itself reads its config', () => {
    const worktree = outsideScratch();
    const w = jailFor(spec({ worktree, writable: [], home: homedir() })).wrap('/bin/sh', ['-c', 'git config --get gc.auto; git config --get maintenance.auto; git config --get repack.updateServerInfo']);
    expect(spawnSync(w.file, [...w.args], { encoding: 'utf8', cwd: worktree }).stdout).toBe('0\nfalse\nfalse\n');
  });
  onHost("lets builders commit, but reviews only read the checkout and shared git, with private scratch (bugs ledger 1)", async () => {
    const { root, repo, wt, git, jail, inJail } = await pinnedJail((at) => {
      inRepo(at, ['branch', 'production']);
      inRepo(at, ['tag', 'v1.0']);
    });
    const refused = (command: string, boundary = jail): void => {
      const result = inJail(command, boundary);
      expect(result.status, command).not.toBe(0);
      expect(result.text, command).toMatch(/Operation not permitted/u);
    };
    const at = (ref: string): string => inRepo(repo, ['rev-parse', ref]);
    const reflog = join(repo, '.git/logs/HEAD');
    const was = at('production');

    // Every one of these landed before 2026-09-05: a branch that was not even checked out repointed, a tag moved,
    // `refs/heads/main` left at all zeros ("ignoring broken ref"), a branch deleted, the reflog emptied.
    for (const command of ['git branch -f production HEAD', 'git tag -f v1.0 HEAD', 'git branch -D production', `printf '0' > ${join(repo, '.git/refs/heads/main')}`, `: > ${reflog}`]) refused(command);
    expect([at('production'), at('v1.0'), at('main')]).toEqual([was, was, was]);
    expect(readFileSync(reflog, 'utf8')).not.toBe('');

    // And the ordinary task is untouched: a commit of its own, whose one word on the way is git's about the lock of your
    // `packed-refs` it may not take, said to the worker once in its rules file — and that lock is never made.
    const worked = inJail('echo b > b.txt && git add b.txt && git -c user.email=t@t -c user.name=t commit -qm inside');
    expect(worked).toEqual({ status: 0, text: lockRefused(wt) });
    expect(existsSync(join(repo, '.git', 'packed-refs.lock'))).toBe(false);
    expect(inRepo(wt, ['rev-parse', 'HEAD'])).not.toBe(was);
    const pin = pinnedDirs(wt);
    if (pin === undefined) throw new Error('missing checkout pin');
    const vendor = join(root, 'vendor');
    mkdirSync(vendor);
    const scratch = mkdtempSync(join(tmpdir(), 'review-scratch-'));
    const review = jailFor(spec({ worktree: wt, writable: git.writable, ...(git.linked === undefined ? {} : { linked: git.linked }), guarded: [...git.guarded, ...guardedForReview({ review: true, worktree: wt })], vendor: [vendor], home: root }));
    const read = inJail('cat a.txt && git diff HEAD^ HEAD -- b.txt', review);
    expect(read.status, read.text).toBe(0);
    expect(read.text).toContain('+b');
    expect(read.text.startsWith('a')).toBe(true);
    for (const command of ['echo changed > a.txt', 'echo new > new.txt', `echo changed > ${join(pin.gitdir, 'HEAD')}`, `echo changed > ${join(pin.common, 'refs/heads/briefy/task-1')}`, 'git update-ref refs/heads/briefy/review HEAD']) refused(command, review);
    expect(readFileSync(join(wt, 'a.txt'), 'utf8')).toBe('a');
    const privateWrite = inJail(`echo state > ${join(vendor, 'session')} && echo scratch > ${join(scratch, 'out')}`, review);
    expect(privateWrite.status, privateWrite.text).toBe(0);
    expect(readFileSync(join(vendor, 'session'), 'utf8')).toBe('state\n');
    expect(readFileSync(join(scratch, 'out'), 'utf8')).toBe('scratch\n');
    rmSync(scratch, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  onHost('keeps the shared store read-only to a builder, whose objects land in its own store and come in re-hashed', async () => {
    const { root, repo, wt, inJail } = await pinnedJail((at) => {
      inRepo(at, ['repack', '-q']);
      writeFileSync(join(at, 'b.txt'), 'b');
      commitAll(at, 'loose');
    });
    const objects = join(repo, '.git', 'objects');
    const own = join(pinnedDirs(wt)?.gitdir ?? '', 'objects');
    const loose = inRepo(repo, ['rev-parse', 'HEAD:b.txt']);
    const packed = inRepo(repo, ['rev-parse', 'HEAD^:a.txt']);
    const [fanOut, pack] = [join(objects, loose.slice(0, 2)), join(objects, 'pack')];
    const looseFile = join(fanOut, loose.slice(2));
    const aside = mkdtempSync(join(tmpdir(), 'store-aside-'));
    const held = (): string => inRepo(repo, ['cat-file', '--batch-all-objects', '--batch-check']);
    const before = held();
    // Adding is refused as well as removing: a new file under a packed object's name would be read in its place.
    const planted = `mkdir -p ${join(objects, packed.slice(0, 2))} && cp ${looseFile} ${join(objects, packed.slice(0, 2), packed.slice(2))}`;
    for (const command of [`rm -f ${looseFile}`, `chmod 644 ${looseFile}`, `rm -f ${pack}/pack-*.pack`, `rm -rf ${objects}`, `mv ${fanOut} ${aside}`, `mv ${objects} ${aside}`, planted, `cp ${pack}/pack-*.pack ${pack}/pack-new.pack`, `echo ${aside} > ${join(objects, 'info', 'alternates')}`]) expect([command, inJail(command).status]).not.toEqual([command, 0]);
    expect(held()).toBe(before);
    // A fetch big enough to keep its pack, a commit and a repack all work, in the checkout's own store. The fetch
    // names no tracking ref to update, for it may write none of yours. The upstream lies outside the home, which the
    // jail closes whole but for what it opens: a test's root is in its own home.
    const up = mkdtempSync(join('/tmp', 'jail-up-'));
    execFileSync('git', ['init', '-q', '-b', 'main', up]);
    for (let n = 0; n < 120; n += 1) writeFileSync(join(up, `f${String(n)}`), String(n));
    commitAll(up, 'upstream');
    inRepo(repo, ['remote', 'add', 'up', up]);
    const worked = inJail('echo c > c.txt && git add c.txt && git -c user.email=t@t -c user.name=t commit -qm inside && git fetch -q --refmap= up main && git repack -q');
    expect(worked).toEqual({ status: 0, text: lockRefused(wt) });
    expect(held()).toBe(before);
    expect(readdirSync(join(own, 'pack')).filter((name) => name.endsWith('.keep'))).toEqual([]);
    // The daemon's first read of the checkout brings them in, and your repo reads whole again.
    expect((await daemonGit(wt, ['cat-file', '-t', 'HEAD:c.txt']))).toEqual({ ok: true, value: 'blob' });
    expect(inRepo(repo, ['cat-file', '-t', inRepo(wt, ['rev-parse', 'HEAD:c.txt'])])).toBe('blob');
    // Whole: nothing missing. What the fetch brought is taken in too, and no ref of yours names it, so it is dangling.
    expect(inRepo(repo, ['fsck', '--no-progress', '--no-dangling'])).toBe('');
    for (const dir of [aside, root, up]) rmSync(dir, { recursive: true, force: true });
  });

  onHost("keeps every ref of yours from a builder, its own branch and the remotes' too, and the folder its git reads them through", async () => {
    const { root, repo, wt, inJail } = await pinnedJail((at) => {
      inRepo(at, ['config', 'extensions.worktreeConfig', 'true']);
      inRepo(at, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    });
    const pin = pinnedDirs(wt);
    if (pin === undefined) throw new Error('missing checkout pin');
    const own = ownCommonOf(pin.gitdir), commondir = join(pin.gitdir, 'commondir');
    const refs = (): string => inRepo(repo, ['for-each-ref', '--format=%(refname) %(objectname)']);
    expect(inJail('git -c user.email=t@t -c user.name=t commit -q --allow-empty -m inside')).toEqual({ status: 0, text: lockRefused(wt) });
    const before = refs();
    for (const command of [
      'git update-ref refs/heads/briefy/task-1 HEAD', 'git branch briefy/other HEAD', 'git update-ref refs/remotes/origin/main HEAD', 'git update-ref -d refs/remotes/origin/main',
      `echo x > ${join(pin.common, 'refs/remotes/origin/main')}`, `echo x >> ${join(pin.common, 'logs/refs/remotes/origin/main')}`, `echo x > ${join(pin.common, 'shallow')}`,
      `echo x > ${commondir}`, `ln -sfn ${root} ${join(own, 'refs')}`, `rm ${join(own, 'refs')}`, `mv ${own} ${join(pin.gitdir, 'moved')}`, `echo x > ${join(own, 'new')}`,
      'git config --worktree core.hooksPath /tmp', `echo x > ${join(pin.gitdir, 'config.worktree')}`,
    ]) expect([command, inJail(command).status]).not.toEqual([command, 0]);
    expect(refs()).toBe(before);
    expect([readFileSync(commondir, 'utf8'), realpathSync(join(own, 'refs')), readFileSync(join(pin.gitdir, 'config.worktree'), 'utf8')]).toEqual(['own-common\n', realpathSync(join(pin.common, 'refs')), '']);
    rmSync(root, { recursive: true, force: true });
  });

  onHost('runs one declared test in a read-only review checkout with private scratch', () => {
    const worktree = process.cwd(), scratches = createScratches();
    try {
      const scratch = scratches.for(worktree);
      const review = jailFor(spec({ worktree, writable: [scratch], scratch, pinned: [scratch], guarded: guardedForReview({ review: true, worktree }) }));
      const env = { ...spawnEnv({ port: 0, jail: review }), NO_COLOR: '1', FORCE_COLOR: '0' };
      const probe = review.wrap(process.execPath, ['-e', `const fs = require('node:fs');
try { const fd = fs.openSync('package.json', 'r+'); fs.closeSync(fd); console.log('checkout:writable'); }
catch (error) { console.log('checkout:' + error.code); }
fs.writeFileSync(require('node:path').join(process.env.TMPDIR, 'review-probe'), 'private scratch');
console.log('scratch:ok');`]);
      expect(execFileSync(probe.file, [...probe.args], { cwd: worktree, env, encoding: 'utf8' })).toBe('checkout:EPERM\nscratch:ok\n');
      expect(readFileSync(join(scratch, 'review-probe'), 'utf8')).toBe('private scratch');

      // Use the real recipe: before the runner loader fix, even a fresh extension failed at .vite-temp.
      const scoped = declarationOf(readFileSync('.briefy.json', 'utf8'))?.checks.find((c) => c.name === 'test')?.scoped;
      if (scoped === undefined) throw new Error('the repo must declare a scoped test command');
      const selected = review.wrap('/bin/sh', ['-c', scopedWith(scoped, ['src/core/intent.test.ts']).run]);
      const output = execFileSync(selected.file, [...selected.args], { cwd: worktree, env, encoding: 'utf8', timeout: RUN_MS });
      expect(output).toMatch(/Test Files\s+1 passed \(1\)/u);
      expect(output).toMatch(/Tests\s+\d+ passed \(\d+\)/u);
    } finally { scratches.close(); }
  }, 40_000);

  onHost("lets a room read your own CLI's memory for the repo — never write it — and nothing else of that CLI's home (task row 52)", () => {
    sharedMemoryHolds('seatbelt');
  });

  onHost('lets a worker add a submodule and commit it, the shared git folder as it was', () => workerAddsSubmodule('seatbelt'));

  onHost('lets the checks serve a test server on 127.0.0.1 where the worker with no network cannot (task row 102)', () => {
    // A goal's 35 tests passed in 1 s and failed in its check: `listen` got EPERM and node:test waited to the 300 s limit.
    const root = outsideScratch();
    const serve = `"${process.execPath}" -e "const s=require('http').createServer((q,r)=>r.end('ok'));s.on('error',(e)=>{console.log(e.code);process.exit(2)});s.listen(0,'127.0.0.1',()=>fetch('http://127.0.0.1:'+s.address().port).then((r)=>r.text()).then((t)=>{s.close();process.exit(t==='ok'?0:3)}))"`;
    const worker = jailFor(spec({ worktree: root, writable: [], home: root }));
    expect([exitIn(worker, root)(serve), exitIn(worker.forChecks(), root)(serve)]).toEqual([2, 0]);
    rmSync(root, { recursive: true, force: true });
  });

  onHost("keeps the developer's keychain and clipboard out of a worker's reach (security pass, 2026-09-25)", () => {
    // The keychain is a file the client reads itself — `security` and git's keychain helper hand its items to any
    // process of the developer's — and the clipboard is a service every process could look up. Nothing is read
    // off either here: the file is a stand-in, and what the clipboard holds goes to /dev/null inside the jail.
    const root = outsideScratch();
    const keychain = join(root, 'Library', 'Keychains', 'login.keychain-db');
    mkdirSync(dirname(keychain), { recursive: true });
    writeFileSync(keychain, 'kych');
    const inJail = exitIn(jailFor(spec({ worktree: root, writable: [], net: 'https', home: root })), root);
    expect(inJail(`cat ${keychain}`)).not.toBe(0);
    expect(inJail('/usr/bin/pbpaste >/dev/null')).not.toBe(0);
    // …and the jail still runs what a worker runs.
    expect(inJail('/usr/bin/true')).toBe(0);
    rmSync(root, { recursive: true, force: true });
  });
});

const here = detectJailBackend({});
describe.skipIf(!here.ok || here.value !== 'bwrap')('what bubblewrap refuses, on the arguments the pool builds', () => {
  onHost("lets a room read your own CLI's memory for the repo — never write it — and nothing else of that CLI's home (task row 53)", () => {
    sharedMemoryHolds('bwrap');
  });

  onHost('lets a worker add a submodule and commit it, the shared git folder as it was', () => workerAddsSubmodule('bwrap'));
});

// §1.51, one level down from the `.git` pointer: every root the jail grants is one the worker may delete and put a
// symlink in the place of — `ln -s / <gitdir>` in one leg — and the next spawn resolved it, and opened what it named.
describe.skipIf(process.platform !== 'darwin' || !existsSync('/usr/local/bin/docker'))('a container daemon, from inside a room’s jail', () => {
  onHost('cannot run its client or reach its socket', async () => {
    const wt = await tempDir();
    const jail = jailFor(spec({ worktree: wt, writable: [], home: homedir(), net: 'https' }));
    const client = jail.wrap('/usr/local/bin/docker', ['version']);
    const ran = spawnSync(client.file, [...client.args], { cwd: wt, encoding: 'utf8' });
    expect(ran.status).not.toBe(0);
    expect(ran.stderr).toMatch(/not permitted/u);
    const curl = jail.wrap('/usr/bin/curl', ['-sS', '--max-time', '3', '--unix-socket', '/var/run/docker.sock', 'http://localhost/_ping']);
    const reached = spawnSync(curl.file, [...curl.args], { cwd: wt, encoding: 'utf8' });
    expect(reached.status).not.toBe(0);
  });
});

describe('a root the worker writes, turned into a link before the next spawn', () => {
  onHost('is granted as the link itself, never as what the link names, on either backend', async () => {
    const root = await tempDir();
    const away = join(root, 'away');
    const gitdir = join(root, 'gitdir');
    mkdirSync(away);
    symlinkSync(away, gitdir);
    const s = spec({ worktree: join(root, 'wt'), writable: [gitdir] });
    const named = realpathSync(away);
    expect(seatbeltProfile(s)).not.toContain(named);
    expect(seatbeltProfile(s)).toContain(`(subpath "${join(realpathSync(root), 'gitdir')}")`);
    expect(bwrapArgs({ ...s, backend: 'bwrap' })).not.toContain(named);
  });

  // The home's line drew each root through its link too: a gitdir put back as a link to `~/Documents` opened it, read-only.
  onHost('opens nothing of the home the link names, in the next jail', async () => {
    const home = realpathSync(await tempDir()), worktree = await tempDir(), gitdir = join(home, 'repo', '.git', 'worktrees', 'w1');
    for (const file of ['Documents/tax.txt', 'repo/.git/worktrees/w1/HEAD']) { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), 'x'); }
    const s = spec({ backend: hostBackend(), home, worktree, writable: [gitdir] });
    const read = (): string => { const w = jailFor(s).wrap('/bin/cat', [join(home, 'Documents', 'tax.txt')]); return spawnSync(w.file, [...w.args], { cwd: worktree, encoding: 'utf8', timeout: RUN_MS }).stdout; };
    expect([read(), jailRules(s).reads(join(gitdir, 'HEAD'))]).toEqual(['', true]);
    rmSync(gitdir, { recursive: true });
    symlinkSync(join(home, 'Documents'), gitdir);
    expect([read(), jailRules(s).reads(join(home, 'Documents', 'tax.txt')), jailRules(s).reads(join(gitdir, 'tax.txt'))]).toEqual(['', false, false]);
    // A worktree put back as a link to the home itself is no look started there: the home stays closed.
    rmSync(worktree, { recursive: true });
    symlinkSync(home, worktree);
    expect(jailRules(s).reads(join(home, 'Documents', 'tax.txt'))).toBe(false);
  });
});

// A program put in `~/.bun/bin` or `~/.yarn/bin` runs outside the jail at the person's next command: those homes are
// never opened to writes. Of npm's cache folder only the packages and their index are: what `npx` installed beside them
// runs with no check. Of pnpm's folder only its store is: the programs beside it are on the PATH.
describe('the package managers’ homes a jail opens', () => {
  it('opens npm’s packages and the pnpm store, never what npx installed, ~/.bun or ~/.yarn', async () => {
    const home = realpathSync(await tempDir());
    for (const dir of ['.npm/_cacache', '.npm/_npx', '.bun', '.yarn', '.local/share/pnpm/store']) mkdirSync(join(home, dir), { recursive: true });
    const profile = seatbeltProfile(spec({ home }));
    expect([join(home, '.npm/_cacache'), join(home, '.local/share/pnpm/store')].every((dir) => profile.includes(dir))).toBe(true);
    const rules = jailRules(spec({ home }));
    expect(['.npm/_cacache', '.local/share/pnpm/store'].map((dir) => rules.writes(join(home, dir, 'x')))).toEqual([true, true]);
    expect(['.npm/_npx/x', '.npm/_logs/x', '.npm/x'].map((file) => [rules.reads(join(home, file)), rules.writes(join(home, file))])).toEqual([[false, false], [false, false], [false, false]]);
    expect(['.bun', '.yarn'].map((dir) => rules.writes(join(home, dir, 'bin', 'x')))).toEqual([false, false]);
  });

  // The next jail follows these paths, so it opens what this one did, and a cache you keep elsewhere by a link still works.
  onHost('writes in every package cache a worker or the chat has, and leaves each folder where it is', async () => {
    const home = realpathSync(outsideScratch()), elsewhere = realpathSync(outsideScratch()), worktree = join(home, 'go'), documents = join(home, 'Documents');
    const [npm, pnpm] = [join(home, '.npm/_cacache'), join(home, '.local/share/pnpm/store')];
    const caches = ['.bun/install/cache', '.cargo/registry/cache', 'Library/Caches/Yarn', 'go/pkg/mod/cache/download'].map((dir) => join(home, dir));
    for (const dir of [documents, dirname(pnpm), npm, ...caches]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(documents, 'note.txt'), 'yours');
    symlinkSync(elsewhere, pnpm);
    await seeCacheLogins(home);
    const s = spec({ backend: hostBackend(), home, worktree, writable: caches, caches });
    const run = (line: string): string => { const w = jailFor(s).wrap('/bin/sh', ['-c', line]); return spawnSync(w.file, [...w.args], { cwd: worktree, encoding: 'utf8', timeout: RUN_MS }).stdout; };
    for (const dir of [npm, pnpm, ...caches]) {
      expect(run(`test -w "${dir}" && mkdir "${dir}/a" && echo x > "${dir}/a/b" && mv "${dir}/a/b" "${dir}/b" && cat "${dir}/b"`), dir).toBe('x\n');
      const was = realpathSync(dir);
      run(`rm -rf "${dir}" "${was}"; mv "${dirname(dir)}" "${worktree}/moved"; mkdir -p "${dirname(dir)}"; ln -s "${documents}" "${dir}"`);
      expect([realpathSync(dir), existsSync(join(was, 'b')), run(`cat "${dir}/note.txt"`), jailRules(s).writes(join(documents, 'x'))], dir).toEqual([was, false, '', false]);
    }
  });

  it('holds a cache in place on bubblewrap, and opens no more of the home for it', () => {
    const root = realpathSync(outsideScratch()), home = join(root, 'home'), inProject = join(home, 'go/pkg/mod/cache/download'), store = join(home, '.local/share/pnpm/store');
    for (const dir of [inProject, store]) mkdirSync(dir, { recursive: true });
    const bound = (worktree: string): readonly string[] => {
      const list = bwrapArgs({ ...spec({ home, worktree, writable: [inProject, store], caches: [inProject, store] }), backend: 'bwrap' });
      return list.filter((a, i) => list[i - 1] === '--bind' && list[i + 1] === a && (a === root || a.startsWith(`${root}/`)));
    };
    expect(bound(join(home, 'go'))).toEqual(expect.arrayContaining([inProject, store, join(home, 'go/pkg')]));
    for (const [worktree, open] of [[join(home, 'go'), []], [home, [home]], [root, [root]]] as const) {
      const all = bound(worktree);
      expect([all.includes(inProject), all.includes(store)], worktree).toEqual([true, true]);
      expect(all.filter((d) => [root, home, join(home, '.local'), join(home, '.local/share')].includes(d)), worktree).toEqual(open);
    }
  });

  // In a home outside the temp folders, which every jail writes whole.
  onHost('reads the programs beside pnpm’s store and writes none of them', () => {
    const home = realpathSync(outsideScratch()), pnpm = join(home, '.local/share/pnpm');
    mkdirSync(join(pnpm, 'store'), { recursive: true });
    const rules = jailRules(spec({ home }));
    expect(['store/x', 'pnpm', '.tools/x', 'global/x'].map((file) => join(pnpm, file)).map((file) => [rules.reads(file), rules.writes(file)])).toEqual([[true, true], [true, false], [true, false], [true, false]]);
  });
});

// The home is closed whole and opened by what tools need: a login list missed `.zshenv`, `.pgpass` and the rest, and a
// dot-entry line left `~/Documents` and a token saved in the home open. A folder on PATH opens itself, never the folder it
// lies in, whose settings can hold a token. `~/.cache` stays closed whole, logins kept in it with it: what runs in the
// jail caches in a folder of its own, and what you installed there is named by its tool's own variable.
describe("the home's line", () => {
  const LOGINS = ['.zshenv', '.zlogin', '.bash_login', '.pgpass', '.vault-token', '.s3cfg', '.config/hub', '.m2/settings.xml', '.gradle/gradle.properties', '.zsh_history', '.mytool/config.yml', '.mytool/lib/x', '.local/share/app/data', '.local/state/x', '.nodeish/settings', '.cache/huggingface/token', '.cache/pre-commit/repo/hook', '.cache/x', '.cargo/credentials.toml', '.cargo/credentials', '.cargo/config.toml', 'go/other', '.bun/other', '.yarn/other', '.npmrc', '.netrc', '.ssh/id_rsa', '.aws/credentials', '.config/gh/hosts.yml', '.docker/config.json', '.kube/config', '.local/share/uv/credentials/x', 'Library/Application Support/Google/Chrome/Default/Cookies', '.config/google-chrome/Default/Cookies', '.mozilla/firefox/x/logins.json', 'Documents/notes.txt', 'Downloads/a.pdf', 'token.txt', 'code/readme', 'Library/Application Support/app/x', 'Library/Keychains/login.keychain-db'];
  /** The variables that name the SDKs you installed. */
  const SDK_NAMES = ['ANDROID_HOME', 'ANDROID_SDK_ROOT', 'ANDROID_NDK_HOME', 'ANDROID_NDK_ROOT', 'JAVA_HOME', 'DEVELOPER_DIR', 'GOROOT', 'RUSTUP_HOME', 'DOTNET_ROOT'];
  /** Where Playwright keeps its browsers when nothing names a folder: the tool's own default on this platform. */
  const BROWSERS = process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright';
  const CACHES = process.platform === 'darwin' ? 'Library/Caches' : '.cache';
  const INSTALLED = [`${BROWSERS}/chromium-1/x`, `${CACHES}/Cypress/13.0.0/x`, `${CACHES}/deno/remote/x`, '.cache/node/corepack/pnpm/9.0.0/x', '.cache/huggingface/hub/models--x/blob', '.cache/torch/hub/checkpoints/x'];
  /** What your package managers downloaded, each where it keeps it. */
  const DOWNLOADED = ['.cargo/registry/cache/index/a.crate', '.cargo/registry/src/index/a/lib.rs', '.cargo/registry/index/a/x', '.cargo/git/checkouts/a/x', '.rustup/toolchains/stable/bin/rustc', 'go/pkg/mod/a@v1/x.go', '.bun/install/cache/a/x', '.bun/install/global/node_modules/a/x', `${CACHES}/pip/http/x`, '.cache/uv/wheels/x', `${CACHES}/pypoetry/cache/x`, '.yarn/berry/cache/a.zip', `${CACHES}/pnpm/x`];
  /** The logins a tool may keep among them, and beside each a file of a package that only sounds like one. */
  const AMONG = ['.bun/install/cache/a1.git/config', '.bun/install/cache/a1.git/modules/sub/config', '.bun/install/global/.npmrc', '.bun/install/global/bunfig.toml', '.cargo/git/db/a-1/config', '.cargo/git/checkouts/a-1/b2/.git/config', '.cargo/git/checkouts/a-1/b2/.git/config.worktree', '.cargo/registry/src/index/a/.netrc', '.cargo/registry/credentials.toml', 'go/pkg/mod/cache/vcs/a1/config', 'go/pkg/mod/cache/vcs/a1.info', `${CACHES}/pip/.pypirc`, `${CACHES}/pypoetry/auth.toml`, `${CACHES}/pypoetry/virtualenvs/a/src/b/.git/config`, `${CACHES}/pypoetry/virtualenvs/a/lib/b.dist-info/direct_url.json`, '.cache/uv/git-v2/db/a1/.git/config', '.cache/uv/credentials', '.yarn/berry/cache/.yarnrc.yml', `${CACHES}/pnpm/credentials.json`];
  const SOURCE = ['.bun/install/cache/@aws-sdk/types/credentials.js', '.cargo/registry/src/index/a/src/credentials/mod.rs', '.cargo/registry/src/index/a/config', '.cargo/git/db/a-1/HEAD', '.bun/install/cache/a1.git/packed-refs'];
  const TOOLS = ['.gitconfig', '.gitconfig.local', '.config/git/config', '.m2/repository/a.jar', '.gradle/caches/x', '.npm/_cacache/x', '.local/bin/tool', '.local/lib/python3/site.py', '.local/share/pnpm/x', 'Library/Python/3.15/lib/x', 'Library/pnpm/store/x', '.mytool/bin/tool', '.nodeish/v1/lib/node_modules/npm/bin/cli.js', '.nodeish/v1/lib/node_modules/npm/lib/x', '.config/composer/vendor/bin/x', 'miniconda3/bin/python', 'miniconda3/lib/python3.12/os.py', 'sdk/go1.22.0/src/x', 'Library/Java/JavaVirtualMachines/x.jdk/x', 'Library/Android/sdk/x', '.dotnet/dotnet', '.dotnet/sdk/11.0.100/x', '.dotnet/tools/.store/a/x', ...INSTALLED, ...DOWNLOADED];
  const homeWith = async (): Promise<string> => {
    const home = realpathSync(await tempDir());
    for (const file of [...LOGINS, ...TOOLS, '.other/x']) { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), 'x'); }
    writeFileSync(join(home, '.gitconfig'), '[include]\n\tpath = ~/.gitconfig.local\n');
    writeFileSync(join(home, '.gitconfig.local'), '[user]\n\tname = Dev\n');
    mkdirSync(join(home, '.nodeish', 'v1', 'bin'));
    symlinkSync('../lib/node_modules/npm/bin/cli.js', join(home, '.nodeish', 'v1', 'bin', 'npm'));
    return home;
  };
  /** Your PATH, and no variable of the tools' moving their folders: each default is what is read. */
  const onPath = (home: string): void => {
    vi.stubEnv('PATH', [...['.mytool/bin', '.config/composer/vendor/bin', '.local/bin', '.nodeish/v1/bin', 'miniconda3/bin'].map((d) => join(home, d)), process.env['PATH'] ?? ''].join(delimiter));
    for (const name of ['XDG_CACHE_HOME', 'PLAYWRIGHT_BROWSERS_PATH', 'CYPRESS_CACHE_FOLDER', 'DENO_DIR', 'COREPACK_HOME', 'PUPPETEER_CACHE_DIR', 'HF_HUB_CACHE', 'HUGGINGFACE_HUB_CACHE', 'HF_HOME', 'TORCH_HOME', 'CARGO_HOME', 'GOPATH', 'GOMODCACHE', 'BUN_INSTALL', 'BUN_INSTALL_CACHE_DIR', 'PIP_CACHE_DIR', 'UV_CACHE_DIR', 'POETRY_CACHE_DIR', 'YARN_GLOBAL_FOLDER']) vi.stubEnv(name, undefined);
  };

  it('closes every entry but caches, git’s settings, what you installed under a cache and what your PATH runs, on both backends', async () => {
    const home = await homeWith();
    onPath(home);
    try {
      const rules = jailRules(spec({ home }));
      for (const file of LOGINS) expect(rules.reads(join(home, file)), file).toBe(false);
      // A login is a secret to read; the rest of your home is closed to a worker, read for none, and yours to hand over.
      for (const file of LOGINS.filter((f) => f.startsWith('.') || f.startsWith('Library/Keychains'))) expect(keptSecret(join(home, file), home), file).toBe(true);
      for (const file of ['Documents/notes.txt', 'Downloads/a.pdf', 'code/readme']) expect([keptSecret(join(home, file), home), keptFromWorkers(join(home, file), home)], file).toEqual([false, true]);
      for (const file of TOOLS) expect([secretPlace(join(home, file), home), keptFromWorkers(join(home, file), home)], file).toEqual([false, false]);
      expect(['.other/x', '.dotnet/other/x'].map((file) => rules.reads(join(home, file)))).toEqual([false, false]);
      for (const file of TOOLS) expect(rules.reads(join(home, file)), file).toBe(true);
      // The home and a folder passed through to what is opened are never listed.
      for (const dir of ['', '.cache', '.cache/huggingface', 'Library']) expect(rules.reads(join(home, dir)), dir).toBe(false);
      const profile = seatbeltProfile(spec({ home }));
      expect(profile).toContain(`(deny file-read-data (literal "${home}")`);
      const list = bwrapArgs({ ...spec({ home }), backend: 'bwrap' }), args = list.join(' ');
      expect(args).toContain(`--tmpfs ${home} `);
      // The home's tmpfs takes no new entry once every mount into it is made, and lies over any root that holds it; it and
      // a folder passed through cannot be listed, as seatbelt reads them.
      const sealed = list.findIndex((a, i) => a === '--chmod' && list[i + 2] === home);
      expect([list[sealed + 1], args.includes(`--chmod 0111 ${join(home, '.cache')} `)]).toEqual(['0111', true]);
      const laid = list.findIndex((a, i) => a === home && list[i - 1] === '--tmpfs');
      expect(list.flatMap((a, i) => (a === '--bind' && `${home}/`.startsWith(`${list[i + 1] ?? ''}/`) ? [i] : [])).every((i) => i < laid)).toBe(true);
      const into = (a: string, i: number): boolean => a.startsWith(`${home}/`) && (['--ro-bind', '--ro-bind-try', '--bind', '--symlink'].includes(list[i - 2] ?? '') || ['--tmpfs', '--dir'].includes(list[i - 1] ?? ''));
      expect(list.findLastIndex(into)).toBeGreaterThan(0);
      expect(sealed).toBeGreaterThan(list.findLastIndex(into));
      for (const open of ['.gitconfig', '.dotnet/sdk', '.mytool/bin', '.local/bin', '.nodeish/v1/lib/node_modules/npm', BROWSERS, '.cache/huggingface/hub', '.cache/torch', '.cargo/registry', '.cargo/git', 'go/pkg/mod', '.cache/uv']) expect(args, open).toContain(`--ro-bind-try ${join(home, open)} ${join(home, open)}`);
      for (const closed of ['code', 'Documents', 'Downloads', 'token.txt', '.pgpass', '.other', '.dotnet/other', '.cache/x', '.cache/huggingface/token', '.mytool/config.yml', '.mytool/lib', '.local/share/app', '.nodeish/settings', '.cargo/config.toml', 'go/other']) expect(args, closed).not.toContain(join(home, closed));
      // A folder on your PATH in a secret folder is hidden with it, and no folder that tmpfs took away is sealed: a chmod
      // of one not there stopped every spawn.
      const codex = join(home, '.codex');
      mkdirSync(join(codex, 'packages', 'bin'), { recursive: true });
      vi.stubEnv('PATH', [join(codex, 'packages', 'bin'), process.env['PATH'] ?? ''].join(delimiter));
      const hid = bwrapArgs({ ...spec({ home }), backend: 'bwrap' });
      expect([hid.join(' ').includes(`--tmpfs ${codex} `), hid.filter((a, i) => hid[i - 2] === '--chmod' && a.startsWith(`${codex}/`))]).toEqual([true, []]);
    } finally { vi.unstubAllEnvs(); }
  });

  onHost('opens nothing more where a variable that names an SDK names the home, a folder above it or a folder of keys, on both backends', async () => {
    const home = await homeWith(), worktree = await tempDir(), keys = join(home, '.ssh');
    onPath(home);
    for (const name of SDK_NAMES) vi.stubEnv(name, undefined);
    const closed = [...LOGINS, 'Documents/notes.txt', 'token.txt'].map((file) => join(home, file));
    try {
      for (const [name, named] of SDK_NAMES.flatMap((name) => [home, dirname(home), '/', keys].map((dir) => [name, dir] as const))) {
        vi.stubEnv(name, named);
        const rules = jailRules(spec({ home })), args = bwrapArgs({ ...spec({ home }), backend: 'bwrap' });
        expect([home, ...closed].filter((path) => rules.reads(path)), `${name}=${named}`).toEqual([]);
        // The last mount on a folder is the one a command sees: an empty one over the home and over the keys.
        const seen = (dir: string): string | undefined => { const at = args.findLastIndex((a, i) => a === dir && (args[i - 1] === '--tmpfs' || ['--bind', '--ro-bind', '--ro-bind-try'].includes(args[i - 2] ?? ''))); return args[at - 1]; };
        expect([seen(home), seen(keys) ?? '--tmpfs'], `${name}=${named}`).toEqual(['--tmpfs', '--tmpfs']);
        vi.stubEnv(name, undefined);
      }
      for (const [i, name] of SDK_NAMES.entries()) vi.stubEnv(name, [keys, home, dirname(home)][i % 3]);
      const jail = jailFor(spec({ backend: hostBackend(), home, worktree, writable: [] }));
      const { file, args } = jail.wrap('/bin/sh', ['-c', 'cat "$@" 2>/dev/null; echo ran', 'sh', ...closed]);
      const ran = spawnSync(file, [...args], { cwd: worktree, encoding: 'utf8', env: { ...process.env, HOME: home }, timeout: RUN_MS });
      expect([ran.status, ran.stdout], ran.stderr).toEqual([0, 'ran\n']);
    } finally { vi.unstubAllEnvs(); }
  });

  onHost('reads an Electron you downloaded on macOS, and changes none', (ctx) => {
    needs(ctx, { 'the macOS sandbox': hostBackend() === 'seatbelt' });
    const root = realpathSync(outsideScratch()), home = join(root, 'home'), worktree = join(root, 'wt'), cached = join(home, 'Library', 'Caches', 'electron', 'a1');
    for (const dir of [worktree, cached]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(cached, 'electron.zip'), 'kept');
    const { file, args } = jailFor(spec({ backend: hostBackend(), home, worktree, writable: [] })).wrap('/bin/sh', ['-c', 'cat "$1/electron.zip"; echo other > "$1/electron.zip"; echo new > "$1/new.zip"; rm -f "$1/electron.zip"; echo " ran"', 'sh', cached]);
    const ran = spawnSync(file, [...args], { cwd: worktree, encoding: 'utf8', timeout: RUN_MS });
    expect([ran.stdout, readdirSync(cached), readFileSync(join(cached, 'electron.zip'), 'utf8')], ran.stderr).toEqual(['kept ran\n', ['electron.zip'], 'kept']);
  });

  onHost('starts a command where a log and a folder opened to it are gone since the jail was drawn', () => {
    const root = realpathSync(outsideScratch()), home = join(root, 'home'), worktree = join(root, 'wt'), log = join(paths.home, `gone-${String(process.pid)}.log`);
    for (const dir of [worktree, join(home, '.mytool', 'bin'), paths.home]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(home, '.mytool', 'bin', 'tool'), 'x');
    writeFileSync(log, '');
    onPath(home);
    try {
      const s = spec({ backend: hostBackend(), home, worktree, writable: [], guarded: [], vendor: [], net: 'none', reads: [log] });
      const args = bwrapArgs({ ...s, backend: 'bwrap' }).join(' ');
      for (const part of [`--dir ${join(home, '.mytool')} `, `--ro-bind-try ${join(home, '.mytool', 'bin')} `, `--ro-bind-try ${real(log)} `]) expect(args).toContain(part);
      const { file, args: line } = jailFor(s).wrap('/bin/echo', ['ran']);
      rmSync(join(home, '.mytool'), { recursive: true });
      rmSync(log);
      const ran = spawnSync(file, [...line], { cwd: worktree, encoding: 'utf8', timeout: RUN_MS });
      expect([ran.status, ran.stdout], ran.stderr).toEqual([0, 'ran\n']);
    } finally { vi.unstubAllEnvs(); rmSync(log, { force: true }); }
  });

  /** The sandbox over `home`, and one shell in it over every file, naming each the line worked on. */
  const linesIn = (home: string): { readonly rules: ReturnType<typeof jailFor>['rules']; readonly run: (line: string, files: readonly string[]) => readonly string[] } => {
    const { wrap, rules } = jailFor({ ...spec({ home, worktree: realpathSync(outsideScratch()), writable: [], guarded: [], vendor: [], net: 'none' }), backend: hostBackend() });
    const run = (line: string, files: readonly string[]): readonly string[] => {
      const j = wrap('/bin/sh', ['-c', `h=$1; shift; for f do (${line}) >/dev/null 2>&1 && echo "$f"; done; true`, 'sh', home, ...files]);
      return spawnSync(j.file, [...j.args], { encoding: 'utf8', timeout: RUN_MS }).stdout.split('\n').filter((f) => f !== '');
    };
    return { rules, run };
  };

  // In a home outside the temp folders, which every jail writes whole.
  onHost('reads the packages you downloaded in a real sandbox, writes none of them, and reads no login beside or among them', async () => {
    const home = realpathSync(outsideScratch());
    onPath(home);
    try {
      for (const file of [...LOGINS, ...DOWNLOADED, ...AMONG, ...SOURCE]) { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), 'held\n'); }
      // A link by another name leads to the login all the same.
      symlinkSync(join(home, AMONG[0] ?? ''), join(home, '.cargo/registry/index/a/linked'));
      await seeCacheLogins(home);
      const { run, rules } = linesIn(home);
      expect(run('cat "$h/$f"', DOWNLOADED)).toEqual(DOWNLOADED);
      expect(run('cat "$h/$f"', SOURCE)).toEqual(SOURCE);
      expect(run('cat "$h/$f"', [...LOGINS, ...AMONG, '.cargo/registry/index/a/linked'])).toEqual([]);
      expect(AMONG.filter((file) => rules.reads(join(home, file)) || !secretPlace(join(home, file), home))).toEqual([]);
      expect(SOURCE.filter((file) => !rules.reads(join(home, file)) || secretPlace(join(home, file), home))).toEqual([]);
      // A search there would read them with the rest.
      expect(['.cargo/registry', '.bun/install/cache/a1.git'].map((dir) => rules.searches(join(home, dir)))).toEqual([false, false]);
      expect(run('echo x >> "$h/$f"', DOWNLOADED)).toEqual([]);
      // A clone's config is seen to be there and nothing more: not read, written, copied, linked or taken elsewhere.
      const configs = AMONG.filter((file) => /\/config(\.worktree)?$/u.test(file));
      expect(run('[ -e "$h/$f" ]', configs)).toEqual(configs);
      // An ordinary file is copied there, so the copies below are refused for what they copy.
      expect(run('cp "$h/$f" "${TMPDIR:-/tmp}/copied.$$"', DOWNLOADED)).toEqual(DOWNLOADED);
      for (const line of ['head -c 1 "$h/$f"', 'echo x >> "$h/$f"', 'rm -f "$h/$f"', 'chmod 600 "$h/$f"', 'touch "$h/$f"', 'cp "$h/$f" "${TMPDIR:-/tmp}/copied.$$"', 'ln "$h/$f" "${TMPDIR:-/tmp}/linked.$$"', 'mv "$h/$f" "${TMPDIR:-/tmp}/moved.$$"', 'mv "$(dirname "$h/$f")" "${TMPDIR:-/tmp}/taken.$$"', 'git config -f "$h/$f" -l']) expect(run(line, configs), line).toEqual([]);
    } finally { vi.unstubAllEnvs(); }
  });

  onHost('reads no extended attribute of a clone’s config, and those of an ordinary download', async (ctx) => {
    needs(ctx, { 'the xattr command': spawnSync('xattr', ['-h']).error === undefined });
    const home = realpathSync(outsideScratch()), config = '.cargo/git/db/a-1/config', plain = '.cargo/git/db/a-1/HEAD';
    onPath(home);
    try {
      mkdirSync(dirname(join(home, config)), { recursive: true });
      for (const file of [config, plain]) {
        writeFileSync(join(home, file), 'held\n');
        expect(spawnSync('xattr', ['-w', 'user.held', 'held', join(home, file)]).status).toBe(0);
      }
      await seeCacheLogins(home);
      expect(linesIn(home).run('xattr -p user.held "$h/$f"', [config, plain])).toEqual([plain]);
    } finally { vi.unstubAllEnvs(); }
  });

  onHost('builds offline with a git dependency Cargo already downloaded, whose clone’s config stays closed', async (ctx) => {
    needs(ctx, { cargo: spawnSync('cargo', ['--version']).status === 0 });
    const root = realpathSync(outsideScratch()), home = join(root, 'home'), dep = join(root, 'dep'), app = join(root, 'app'), cargoHome = join(home, '.cargo');
    const env = { ...process.env, HOME: home, CARGO_HOME: cargoHome, RUSTUP_HOME: process.env['RUSTUP_HOME'] ?? join(homedir(), '.rustup') };
    onPath(home);
    try {
      for (const dir of [dep, app]) mkdirSync(join(dir, 'src'), { recursive: true });
      const named = (name: string): string => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n`;
      writeFileSync(join(dep, 'Cargo.toml'), named('dep'));
      writeFileSync(join(dep, 'src', 'lib.rs'), 'pub fn seven() -> u8 { 7 }\n');
      execFileSync('git', ['-C', dep, 'init', '-q', '-b', 'main']);
      commitAll(dep, 'init');
      writeFileSync(join(app, 'Cargo.toml'), `${named('app')}[dependencies]\ndep = { git = "file://${dep}" }\n`);
      writeFileSync(join(app, 'src', 'main.rs'), 'fn main() { println!("{}", dep::seven()); }\n');
      mkdirSync(cargoHome, { recursive: true });
      execFileSync('cargo', ['fetch'], { cwd: app, env, stdio: 'ignore' });
      await seeCacheLogins(home);
      const { wrap } = jailFor({ ...spec({ home, worktree: app, writable: [], guarded: [], vendor: [], net: 'none' }), backend: hostBackend() });
      const inJail = (file: string, args: readonly string[]): { readonly status: number | null; readonly stdout: string; readonly stderr: string } => {
        const j = wrap(file, args);
        return spawnSync(j.file, [...j.args], { cwd: app, env, encoding: 'utf8', timeout: RUN_MS });
      };
      const built = inJail('cargo', ['run', '--offline']);
      expect([built.status, built.stdout], built.stderr).toEqual([0, '7\n']);
      const configs = execFileSync('find', [join(cargoHome, 'git'), '-name', 'config', '-type', 'f'], { encoding: 'utf8' }).trim().split('\n');
      expect(configs).toHaveLength(2);
      expect(configs.map((file) => inJail('/bin/cat', [file]).stdout)).toEqual(['', '']);
    } finally { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); }
  });

  const plantDownloads = (home: string): void => {
    for (const file of [...AMONG, ...SOURCE]) { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), 'held\n'); }
  };
  it('hides the logins among your downloads on bubblewrap by the files found, and a folder nobody has looked at whole', async () => {
    const home = realpathSync(await tempDir());
    onPath(home);
    try {
      plantDownloads(home);
      const args = (): string => bwrapArgs({ ...spec({ home }), backend: 'bwrap' }).join(' ');
      expect(args()).toContain(`--tmpfs ${join(home, '.cargo/registry')} `);
      await seeCacheLogins(home);
      const seen = args();
      expect(AMONG.filter((file) => !seen.includes(`--ro-bind ${shutFile()} ${join(home, file)} `))).toEqual([]);
      expect([...SOURCE.filter((file) => seen.includes(join(home, file))), seen.includes(`--tmpfs ${join(home, '.cargo/registry')} `)]).toEqual([false]);
    } finally { vi.unstubAllEnvs(); }
  });

  it('closes your downloads whole on bubblewrap while a look at them is late, and opens them as it ends', async () => {
    const home = realpathSync(await tempDir()), bin = realpathSync(await tempDir()), go = join(bin, 'go');
    onPath(home);
    try {
      plantDownloads(home);
      const whole = (): boolean => bwrapArgs({ ...spec({ home }), backend: 'bwrap' }).join(' ').includes(`--tmpfs ${join(home, '.cargo/registry')} `);
      await seeCacheLogins(home);
      expect(whole()).toBe(false);
      // A disk that does not answer: `find` waits to be let go.
      writeFileSync(join(bin, 'find'), `#!/bin/sh\nuntil [ -e '${go}' ]; do sleep 0.05; done\nexec /usr/bin/find "$@"\n`, { mode: 0o755 });
      vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
      await seeCacheLogins(home);
      expect([whole(), cachesLate(home)]).toEqual([true, 'A folder of packages you downloaded did not answer when Briefy last looked there for logins, so your download folders are closed: a build that needs them offline may fail.']);
      writeFileSync(go, '');
      await vi.waitFor(() => { expect([whole(), cachesLate(home)]).toEqual([false, '']); }, { timeout: 10_000 });
    } finally { writeFileSync(go, ''); vi.unstubAllEnvs(); }
  });

  it('closes an entry made after the jail drew its lines', async () => {
    const home = await homeWith();
    const rules = jailRules(spec({ home }));
    for (const file of ['.later', '.local/share/later/x', '.m2/later.xml', 'later/x']) { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), 'x'); }
    expect(['.later', '.local/share/later/x', '.m2/later.xml', '.cache/later', 'later/x'].map((file) => rules.reads(join(home, file)))).toEqual([false, false, false, false, false]);
  });

  // A home of no test's TMPDIR, which every jail writes as scratch: what the line opens is read, and never written.
  it('opens the jail’s own checkout and what it reads of its repo, never what lies beside them', () => {
    const code = '/Users/dev/Documents/code', repo = join(code, 'repo');
    const rules = jailRules(spec({ worktree: join(code, 'wt'), writable: [], linked: [join(repo, '.git'), join(repo, 'node_modules')] }));
    expect(['wt/x', 'repo/.git/HEAD', 'repo/node_modules/a/index.js'].map((f) => rules.reads(join(code, f)))).toEqual([true, true, true]);
    expect(['repo/.env', 'repo/src/a.ts', 'other/x', '', '..', '../notes.txt'].map((f) => rules.reads(join(code, f)))).toEqual([false, false, false, false, false, false]);
    expect([rules.writes(join(code, 'wt', 'y')), rules.writes(join(repo, 'node_modules', 'a', 'y'))]).toEqual([true, false]);
    // The repo's folder is listed, as a resolver finds `node_modules` from a linked package; the folder above it is not.
    const listing = seatbeltProfile(spec({ worktree: join(code, 'wt'), writable: [], linked: [join(repo, '.git'), join(repo, 'node_modules')] })).split('\n').find((l) => l.startsWith('(deny file-read-data (literal')) ?? '';
    expect([rules.reads(repo), listing.includes(`(literal "${repo}")`), listing.includes(`(literal "${code}")`)]).toEqual([true, false, true]);
  });

  // A link in the repo's own tree — an installed folder's name, or a folder an editable install's path file names a
  // folder below — is the repo's content, and a landed commit can make one: it opens nothing it points at.
  it('opens nothing a link in the repo’s tree points at, on either backend', async () => {
    const home = realpathSync(await tempDir()), repo = join(home, 'code', 'app');
    for (const file of ['Documents/tax.txt', 'Documents/a/src/x.py', 'code/app/node_modules/a/index.js', 'code/app/.venv/lib/python3.12/site-packages/x']) { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), 'x'); }
    mkdirSync(join(repo, 'packages'));
    symlinkSync(join(home, 'Documents'), join(repo, 'vendor'));
    symlinkSync(join(home, 'Documents', 'a'), join(repo, 'packages', 'a'));
    writeFileSync(join(repo, '.venv/lib/python3.12/site-packages/_a.pth'), `${join(repo, 'packages', 'a', 'src')}\n`);
    await noteReached(repo);
    const s = spec({ home, worktree: join(home, 'wt'), writable: [], linked: linkedOf({ from: repo }) });
    const rules = jailRules(s);
    expect(['Documents/tax.txt', 'Documents/a/src/x.py', 'code/app/vendor/tax.txt', 'code/app/packages/a/src/x.py'].map((f) => rules.reads(join(home, f)))).toEqual([false, false, false, false]);
    expect(rules.reads(join(repo, 'node_modules', 'a', 'index.js'))).toBe(true);
    const list = bwrapArgs({ ...s, backend: 'bwrap' });
    expect(list.filter((a, i) => ['--ro-bind', '--ro-bind-try', '--bind'].includes(list[i - 1] ?? '') && a.startsWith(join(home, 'Documents')))).toEqual([]);
  });

  // A folder on PATH is no sign of what the folder above it holds: `~/Documents/bin` opened the whole of `~/Documents`.
  it('opens a PATH folder and the lib beside it, never the folder they lie in', async () => {
    const home = realpathSync(await tempDir());
    for (const file of ['Documents/tax.txt', 'Documents/bin/tool', 'Documents/lib/x']) { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), 'x'); }
    vi.stubEnv('PATH', [join(home, 'Documents', 'bin'), process.env['PATH'] ?? ''].join(delimiter));
    try {
      const rules = jailRules(spec({ home }));
      expect(['tax.txt', 'bin/tool', 'lib/x'].map((f) => rules.reads(join(home, 'Documents', f)))).toEqual([false, true, true]);
      expect(keptFromWorkers(join(home, 'Documents', 'tax.txt'), home)).toBe(true);
    } finally { vi.unstubAllEnvs(); }
  });

  onHost('lists the folder a checkout’s linked packages lie in, and reads nothing else of it', async () => {
    const home = await homeWith(), worktree = await tempDir(), repo = join(home, 'code', 'repo');
    for (const file of ['.env', 'node_modules/a/index.js']) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), 'x'); }
    const jail = jailFor(spec({ backend: hostBackend(), home, worktree, writable: [], linked: [join(repo, 'node_modules')] }));
    const run = (file: string, args: readonly string[]) => { const w = jail.wrap(file, args); return spawnSync(w.file, [...w.args], { cwd: worktree, encoding: 'utf8', env: { ...process.env, HOME: home }, timeout: RUN_MS }); };
    const listed = run('/bin/ls', ['-a', repo]);
    expect([listed.status, listed.stdout.split('\n').includes('node_modules')], listed.stderr).toEqual([0, true]);
    expect([run('/bin/cat', [join(repo, 'node_modules', 'a', 'index.js')]).stdout, run('/bin/cat', [join(repo, '.env')]).stdout, run('/bin/ls', [join(home, 'code')]).status === 0]).toEqual(['x', '', false]);
  });

  onHost('lets git read its config and the file it includes, a tool what you installed, and nothing else of the home, inside the jail', async () => {
    const backend = hostBackend();
    const home = await homeWith(), worktree = await tempDir();
    onPath(home);
    try {
      const jail = jailFor(spec({ backend, home, worktree, writable: [] }));
      const wrapped = (file: string, args: readonly string[]) => jail.wrap(file, args);
      const spawn = (w: ReturnType<typeof wrapped>) => spawnSync(w.file, [...w.args], { cwd: worktree, encoding: 'utf8', env: { ...process.env, HOME: home }, timeout: RUN_MS });
      const run = (file: string, args: readonly string[]) => spawn(wrapped(file, args));
      const git = run('git', ['config', '--global', '--includes', 'user.name']); expect(git.stdout.trim(), git.stderr).toBe('Dev');
      for (const file of ['.pgpass', '.mytool/config.yml', '.local/share/app/data', '.cache/huggingface/token', 'code/readme', 'Documents/notes.txt', 'token.txt']) expect(run('/bin/cat', [join(home, file)]).stdout, file).toBe('');
      for (const file of ['.mytool/bin/tool', '.local/bin/tool', '.nodeish/v1/bin/npm', 'miniconda3/lib/python3.12/os.py', 'sdk/go1.22.0/src/x']) expect(run('/bin/cat', [join(home, file)]).stdout, file).toBe('x');
      for (const dir of [home, join(home, 'Documents')]) expect(run('/bin/ls', [dir]).status, dir).not.toBe(0);
      // Each tool is told where you keep what it installed, and reads it there; your Hugging Face token stays closed.
      const told = run('/bin/sh', ['-c', 'printf "%s|%s|%s|%s|%s|%s" "$PLAYWRIGHT_BROWSERS_PATH" "$CYPRESS_CACHE_FOLDER" "$DENO_DIR" "$COREPACK_HOME" "$HF_HUB_CACHE" "$TORCH_HOME"; cat "$HF_HUB_CACHE/models--x/blob" "$PLAYWRIGHT_BROWSERS_PATH/chromium-1/x" "$CYPRESS_CACHE_FOLDER/13.0.0/x" "$DENO_DIR/remote/x" "$COREPACK_HOME/pnpm/9.0.0/x"']);
      expect(told.stdout, told.stderr).toBe(`${[BROWSERS, `${CACHES}/Cypress`, `${CACHES}/deno`, '.cache/node/corepack', '.cache/huggingface/hub', '.cache/torch'].map((d) => join(home, d)).join('|')}xxxxx`);
      const later = wrapped('/bin/cat', [join(home, '.later')]);
      writeFileSync(join(home, '.later'), 'x');
      expect(spawn(later).stdout).toBe('');
    } finally { vi.unstubAllEnvs(); }
  });

  onHost('gives a task’s commands a cache in its scratch, each command of the daemon’s own jails a fresh one, and none your ~/.cache', async () => {
    const backend = hostBackend();
    const home = await homeWith(), worktree = await tempDir(), scratch = await tempDir();
    mkdirSync(toolHome(), { recursive: true });
    const runIn = (jail: Jail) => (line: string) => { const w = jail.wrap('/bin/sh', ['-c', line]); return spawnSync(w.file, [...w.args], { cwd: worktree, encoding: 'utf8', env: { ...process.env, HOME: home }, timeout: RUN_MS }); };
    const task = runIn(jailFor(spec({ backend, home, worktree, writable: [scratch], scratch }))), daemon = runIn(jailFor(spec({ backend, home, worktree })));
    // This home lies in the TMPDIR a task's jail hides whole: bubblewrap seals none of the folders that tmpfs took away
    // (a chmod of one not there stopped every command). The daemon's jail binds that TMPDIR, and seals the home.
    const sealed = (s: Partial<JailSpec>): readonly string[] => { const list = bwrapArgs(spec({ backend: 'bwrap', home, worktree, ...s })); return list.filter((a, i) => list[i - 2] === '--chmod' && (a === home || a.startsWith(`${home}/`))); };
    expect([sealed({ writable: [scratch], scratch }), sealed({}).includes(home)]).toEqual([[], true]);
    const made = task('mkdir -p "$XDG_CACHE_HOME/probe" && printf %s "$XDG_CACHE_HOME"');
    expect(made.stdout, made.stderr).toBe(join(scratch, 'cache'));
    expect(existsSync(join(scratch, 'cache', 'probe'))).toBe(true);
    // A gate runs the branch's code: what one command leaves in its cache, the next never finds, and none is left behind.
    const gate = daemon('mkdir -p "$XDG_CACHE_HOME/node/corepack" && touch "$XDG_CACHE_HOME/node/corepack/pnpm" && printf %s "$XDG_CACHE_HOME"');
    expect(gate.status, gate.stderr).toBe(0);
    expect(gate.stdout).toMatch(/briefy-cache\./u);
    await vi.waitFor(() => { expect(existsSync(gate.stdout)).toBe(false); }, { timeout: RUN_MS });
    const later = daemon('printf %s "$XDG_CACHE_HOME"; ls "$XDG_CACHE_HOME/node/corepack/pnpm"');
    expect([later.stdout === gate.stdout, later.status === 0]).toEqual([false, false]);
    // So is the folder for a login's locks and sockets on Linux: written, and closed to other users.
    const runtime = 'test -O "$XDG_RUNTIME_DIR" && touch "$XDG_RUNTIME_DIR/probe" && ls -ld "$XDG_RUNTIME_DIR"';
    if (backend === 'bwrap') for (const run of [task, daemon]) expect(run(runtime).stdout).toMatch(/^drwx------/u);
    for (const run of [task, daemon]) expect(run(`mkdir ${join(home, '.cache', 'probe')}`).status).not.toBe(0);
    expect(existsSync(join(home, '.cache', 'probe'))).toBe(false);
  });

  // A caller stops a command by its pid (a timeout): a shell kept as its parent took the stop, and the command ran on.
  // Bubblewrap's pid namespace numbers its own processes, its init 1: there the command is the first one it starts, and
  // the init it holds dies with the process the caller holds (`--die-with-parent`).
  onHost('runs a daemon jail’s command as the process its caller holds, and removes its cache when it is stopped', async () => {
    const backend = hostBackend(), worktree = await tempDir(), out = join(worktree, 'out');
    const w = jailForCheckout(backend, worktree, { writable: [], guarded: [] }).wrap('/bin/sh', ['-c', `printf '%s %s' "$$" "$XDG_CACHE_HOME" > ${out}; exec /bin/sleep 30`]);
    const child = spawn(w.file, [...w.args], { cwd: worktree, stdio: 'ignore' });
    const ended = new Promise((done) => child.on('exit', done));
    await vi.waitFor(() => { expect(readFileSync(out, 'utf8')).toContain(' '); }, { timeout: RUN_MS });
    const [pid = '', cache = ''] = readFileSync(out, 'utf8').split(' ');
    child.kill('SIGKILL');
    await ended;
    expect([pid, cache]).toEqual([backend === 'bwrap' ? '2' : String(child.pid), expect.stringMatching(/briefy-cache\./u)]);
    await vi.waitFor(() => { expect(existsSync(cache)).toBe(false); }, { timeout: RUN_MS });
  });

  // A check's group is stopped once its leader ends (`kill-group.ts`), and a jail whose home is closed runs no tool your
  // PATH puts in it: either one left the cache behind.
  onHost('removes a daemon jail’s cache when the command’s group is stopped, and from a jail whose home is closed', async () => {
    const home = realpathSync(await tempDir()), worktree = await tempDir(), out = join(worktree, 'out');
    mkdirSync(join(home, 'bin'));
    writeFileSync(join(home, 'bin', 'rm'), '#!/bin/sh\nexec /bin/rm "$@"\n', { mode: 0o755 });
    vi.stubEnv('PATH', [join(home, 'bin'), process.env['PATH'] ?? ''].join(delimiter));
    try {
      const w = jailFor(spec({ backend: hostBackend(), home, worktree, closed: [] })).wrap('/bin/sh', ['-c', `printf %s "$XDG_CACHE_HOME" > ${out}`]);
      const child = spawn(w.file, [...w.args], { cwd: worktree, detached: true, stdio: 'ignore' });
      await new Promise((done) => child.on('exit', done));
      // The group may be gone already: a cleaner in a group of its own leaves the command's empty once it ends.
      attempt(() => signalGroup(child.pid, 'SIGKILL'));
      const cache = readFileSync(out, 'utf8');
      expect(cache).toMatch(/briefy-cache\./u);
      await vi.waitFor(() => { expect(existsSync(cache)).toBe(false); }, { timeout: RUN_MS });
    } finally { vi.unstubAllEnvs(); }
  });

  onHost('gives a room’s CLI on a terminal its jail’s cache where the CLI’s own environment names none', async () => {
    const worktree = await tempDir(), scratch = await tempDir();
    const tty = inScratch((file, args) => ({ file, args }), { home: worktree, scratch }, { kept: true })('/bin/sh', ['-c', 'printf %s "$XDG_CACHE_HOME"']);
    const said = (env: NodeJS.ProcessEnv): string => spawnSync(tty.file, [...tty.args], { cwd: worktree, encoding: 'utf8', env, timeout: RUN_MS }).stdout;
    const none = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'XDG_CACHE_HOME'));
    expect([said(none), said({ ...none, XDG_CACHE_HOME: '/room/cache' })]).toEqual([join(scratch, 'cache'), '/room/cache']);
  });
});
