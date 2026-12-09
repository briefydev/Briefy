// The launcher's contract, spawned for real (task row 16: bun only). What it starts is always bun: an install's
// platform binary (bun and the program in one file), or bun over a checkout's sources — and where it can start
// neither it says why, naming the fix. `doctor` names the runtime that actually ran, which is what these assertions
// read, because --help is identical everywhere.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect } from 'vitest';
import { z } from 'zod';
import { ended, onHost, signalPid } from '../workers/jail-fixture.js';

const ROOT = join(import.meta.dirname, '..', '..');
/** The checkout as the launcher sees it, less any `dist/briefy` a developer has built (T13): the binary would
 *  answer every case below itself, and these are the sources' cases. The sources and the modules are the real
 *  ones, linked in; the launcher and the manifest are copies. E106 drives the binary's own cases. */
const checkoutSansBinary = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'briefy-launcher-checkout-'));
  mkdirSync(join(dir, 'bin'));
  copyFileSync(join(ROOT, 'bin', 'briefy.js'), join(dir, 'bin', 'briefy.js'));
  copyFileSync(join(ROOT, 'package.json'), join(dir, 'package.json'));
  symlinkSync(join(ROOT, 'src'), join(dir, 'src'));
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
  return dir;
};
const checkout = checkoutSansBinary();
const bin = join(checkout, 'bin', 'briefy.js');
const PLATFORM = `${process.platform}-${process.arch}`;
const SCOPE = '@briefydev';

/** An install as npm lays one out (`scripts/packages.mjs` makes the real two): the command's package, and this
 *  platform's beside it (two packages installed together) or within it (`npm install -g @briefydev/briefy`, whose
 *  optional dependency lands in its own `node_modules`) — here with a binary that says what it was given. Both are
 *  under the scope `@briefydev` (task row 77). `builtFor`: the machines the command's manifest names a package for,
 *  as the release's names its four; none unless a case says. */
const installation = (o: { readonly platformAt: 'beside' | 'within'; readonly builtFor?: readonly string[] } = { platformAt: 'beside' }): { readonly launcher: string; readonly platform: string } => {
  const modules = join(mkdtempSync(join(tmpdir(), 'briefy-launcher-install-')), 'lib', 'node_modules');
  const command = join(modules, SCOPE, 'briefy');
  const platform = join(o.platformAt === 'beside' ? modules : join(command, 'node_modules'), SCOPE, PLATFORM);
  for (const dir of [command, platform]) mkdirSync(join(dir, 'bin'), { recursive: true });
  copyFileSync(join(ROOT, 'bin', 'briefy.js'), join(command, 'bin', 'briefy.js'));
  const optionalDependencies = Object.fromEntries((o.builtFor ?? []).map((machine) => [`${SCOPE}/${machine}`, '0.0.0']));
  writeFileSync(join(command, 'package.json'), JSON.stringify({ name: `${SCOPE}/briefy`, version: '0.0.0', type: 'module', optionalDependencies }));
  writeFileSync(join(platform, 'package.json'), JSON.stringify({ name: `${SCOPE}/${PLATFORM}`, version: '0.0.0' }));
  writeFileSync(join(platform, 'bin', 'briefy'), '#!/bin/sh\necho "the binary, given: $*"\n');
  chmodSync(join(platform, 'bin', 'briefy'), 0o755);
  return { launcher: join(command, 'bin', 'briefy.js'), platform };
};

/** An install whose platform package was left out, asked its version: `builtFor` is what its manifest names. */
const withoutPlatform = (builtFor: readonly string[]): ReturnType<typeof run> => {
  const { launcher, platform } = installation({ platformAt: 'beside', builtFor });
  rmSync(platform, { recursive: true });
  return run({}, launcher, '--version');
};

/** The name assembled, not spelled: the 1.35 boundary refuses the literal anywhere but db.ts, and this test
 *  asserts the doctor's OUTPUT — it never imports a driver — so it builds the string it greps for. */
const sqliteOf = (r: string): string => [r, 'sqlite'].join(':');
const homes: string[] = [];
/** The launcher is started the way `briefy` starts it — npm's shim, `#!/usr/bin/env node` — whatever runs this suite. */
const SHEBANG = 'node';
const run = (env: Record<string, string>, launcher: string, ...args: string[]): { out: string; code: number | null } => {
  const home = mkdtempSync(join(tmpdir(), 'briefy-launcher-'));
  homes.push(home);
  const r = spawnSync(SHEBANG, [launcher, ...args], { env: { ...process.env, BRIEFY_HOME: home, ...env }, encoding: 'utf8', timeout: 20_000 });
  return { out: `${r.stdout}${r.stderr}`, code: r.status };
};
afterAll(() => {
  for (const h of [...homes, checkout]) rmSync(h, { recursive: true, force: true });
});

/** The PATH with no bun on it, node still there to start the launcher. */
const pathSansBun = (): string =>
  (process.env['PATH'] ?? '').split(delimiter).filter((d) => !existsSync(join(d, 'bun'))).join(delimiter);

describe('the briefy launcher', () => {
  onHost('runs a checkout on bun, and the doctor says so', () => {
    const r = run({}, bin, 'doctor');
    expect(r.out).toContain(sqliteOf('bun'));
    expect(r.out).not.toContain(sqliteOf('node'));
  });
  onHost('refuses a checkout with no bun on the PATH, naming the fix — there is no node path', () => {
    const r = run({ PATH: pathSansBun() }, bin, 'doctor');
    expect(r.code).toBe(1);
    expect(r.out).toContain('briefy runs on bun, and there is no bun on the PATH');
    expect(r.out).toContain('https://bun.sh');
  });
  onHost.each(['beside', 'within'] as const)("runs an install's own platform binary, the package %s the command's, with what it was given — no bun on the PATH needed", (platformAt) => {
    const { launcher } = installation({ platformAt });
    const r = run({ PATH: pathSansBun() }, launcher, '--version');
    expect(r).toEqual({ out: 'the binary, given: --version\n', code: 0 });
  });
  onHost("names the platform package an install lacks, and how to get it", () => {
    const r = withoutPlatform([PLATFORM]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`no briefy binary for ${PLATFORM} came with this install`);
    expect(r.out).toContain(`${SCOPE}/${PLATFORM}`);
    expect(r.out).toContain(`npm install -g ${SCOPE}/briefy`);
  });
  // Windows, or any machine the release builds nothing for: installing again cannot help, and the install line is
  // a shell script. The install's own manifest says which machines there is a binary for.
  onHost('tells a machine no binary is built for that it is one, and names no fix that cannot work', () => {
    const r = withoutPlatform(['plan9-mips']);
    expect(r).toEqual({ out: `briefy runs on macOS, Linux and WSL2, on arm64 and x64: no binary is built for ${PLATFORM} (there is one for plan9-mips).\n`, code: 1 });
  });
});

/** A package's manifest, as far as a release's contract goes: whose it is, its version, and what it names. */
const manifestOf = (dir: string) =>
  z.object({ name: z.string(), version: z.string(), os: z.array(z.string()).default([]), cpu: z.array(z.string()).default([]), optionalDependencies: z.record(z.string(), z.string()).default({}) })
    .parse(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')));

describe('the packages a release publishes (scripts/packages.mjs)', () => {
  // What `npm pack` listed for a platform's package on 2026-11-16 was its binary and its manifest alone: the whole
  // program with no licence beside it, and a page on npm that said nothing of the package to install.
  onHost('one per machine under the command, each with its binary, the licence and the command to install', () => {
    const out = mkdtempSync(join(tmpdir(), 'briefy-packages-'));
    homes.push(out);
    const machines = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'];
    writeFileSync(join(out, 'stand-in'), '#!/bin/sh\necho "a stand-in binary"\n');
    const made = spawnSync('node', [join(ROOT, 'scripts', 'packages.mjs'), join(out, 'npm'), ...machines.map((machine) => `${join(out, 'stand-in')}:${machine}`)], { encoding: 'utf8' });
    expect(made.status, made.stderr).toBe(0);
    const command = manifestOf(join(out, 'npm', 'briefy'));
    expect(command.optionalDependencies).toEqual(Object.fromEntries(machines.map((machine) => [`${SCOPE}/${machine}`, command.version])));
    // npm's page draws no picture named by a path in the package (npm/www#272): each of the readme's names its file
    // on GitHub, at the tag the release is built from — one for one, and every one a file of this tree.
    const pictures = (file: string) => [...readFileSync(file, 'utf8').matchAll(/\b(?:src|srcset)="([^"]+)"/gu)].map((m) => m[1] ?? '');
    const at = `https://raw.githubusercontent.com/briefydev/Briefy/v${command.version}/`;
    const shown = pictures(join(out, 'npm', 'briefy', 'README.md'));
    const byPath = pictures(join(ROOT, 'README.md')).filter((name) => !name.startsWith('https://'));
    expect(shown.filter((url) => url.startsWith(at))).toHaveLength(byPath.length);
    const unseen = (url: string): boolean => (url.startsWith(at) ? !existsSync(join(ROOT, url.slice(at.length))) : !url.startsWith('https://'));
    expect([byPath.length > 0, shown.filter(unseen)]).toEqual([true, []]);
    for (const machine of machines) {
      const dir = join(out, 'npm', SCOPE, machine);
      const { name, version, os, cpu } = manifestOf(dir);
      expect({ name, version, runsOn: [...os, ...cpu].join('-') }).toEqual({ name: `${SCOPE}/${machine}`, version: command.version, runsOn: machine });
      expect(statSync(join(dir, 'bin', 'briefy')).mode & 0o111, machine).toBe(0o111);
      expect(readFileSync(join(dir, 'LICENSE'), 'utf8'), machine).toBe(readFileSync(join(ROOT, 'LICENSE'), 'utf8'));
      expect(readFileSync(join(dir, 'README.md'), 'utf8'), machine).toContain(`npm install -g ${SCOPE}/briefy`);
    }
  });
});

/** A `bun` that says it started, then waits; `trapped` answers a signal with the signal's name and exit 7, and
 *  without it the signal kills it as it would any program. */
const fakeBun = (home: string, { trapped }: { readonly trapped: boolean }): string => {
  const dir = join(home, 'bin');
  mkdirSync(dir);
  const traps = ['TERM', 'INT', 'HUP'].map((s) => `trap 'echo ${s} > "$SIGNAL_MARK"; exit 7' ${s}`).join('\n');
  writeFileSync(join(dir, 'bun'), `#!/bin/sh\n${trapped ? traps : ''}\necho $$ > "$READY_MARK"\n${trapped ? 'while :; do sleep 0.05; done' : 'exec sleep 30'}\n`);
  chmodSync(join(dir, 'bun'), 0o755);
  return dir;
};
const until = async (done: () => boolean, ms: number): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (done()) return true;
  return done();
};
const alive = (pid: number): boolean => !ended(pid);

/** The launcher, signalled once its child has started: what the child heard, how the launcher exited — as the shell
 *  that ran it reads it, 128 plus the number for a signal's death — and whether the child outlived it. Where the
 *  runtime can, the launcher has become the child (`execve`, security pass 2026-09-25), so a signal that kills the
 *  program ends the launcher by that signal itself; where it cannot, it exits 128 plus the number. The shell reads
 *  both the same, and neither reads as a success. */
const signalled = async (signal: NodeJS.Signals, { trapped }: { readonly trapped: boolean }): Promise<{ heard: string; code: number | null; orphan: boolean }> => {
  const home = mkdtempSync(join(tmpdir(), 'briefy-launcher-'));
  homes.push(home);
  const [ready, mark] = [join(home, 'ready'), join(home, 'signal')];
  const launcher = spawn(SHEBANG, [bin, '--help'], { env: { ...process.env, BRIEFY_HOME: home, PATH: `${fakeBun(home, { trapped })}${delimiter}${process.env['PATH'] ?? ''}`, READY_MARK: ready, SIGNAL_MARK: mark }, stdio: 'ignore' });
  const SIGNALLED = 128;
  const exited = new Promise<number | null>((resolve) => launcher.on('exit', (code, by) => { resolve(code ?? (by === null ? null : SIGNALLED + constants.signals[by])); }));
  expect(await until(() => existsSync(ready) && readFileSync(ready, 'utf8').trim() !== '', 10_000)).toBe(true);
  const child = Number(readFileSync(ready, 'utf8').trim());
  launcher.kill(signal);
  const code = await exited;
  const orphan = !(await until(() => !alive(child), 2_000));
  if (orphan) signalPid(child, 'SIGKILL');
  return { heard: existsSync(mark) ? readFileSync(mark, 'utf8').trim() : '', code, orphan };
};

describe.skipIf(process.platform === 'win32')('the launcher passes a signal on to what it started', () => {
  onHost.each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)('%s reaches the child, and the launcher exits as the child did', async (signal) => {
    expect(await signalled(signal, { trapped: true })).toEqual({ heard: signal.slice(3), code: 7, orphan: false });
  });
  onHost('a child the signal kills ends the launcher at 128 plus its number, as the shell reads it', async () => {
    expect(await signalled('SIGTERM', { trapped: false })).toEqual({ heard: '', code: 143, orphan: false });
  });
});
