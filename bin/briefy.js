#!/usr/bin/env node
// The `briefy` command. Briefy runs on bun alone (task row 16; the owner, 2026-09-27: "lets make briefy bun only"):
// what this starts is always bun — the compiled binary, which is bun and the program in one file, or bun over a
// checkout's sources. Node only starts this file, because npm's shim runs it; it runs nothing of Briefy's itself.
//
// **An install carries its binary**, as esbuild ships its own: the package names one package per platform as an
// optional dependency, each holding one compiled binary and saying which machine it runs on, so npm fetches the one
// this machine can run (`scripts/packages.mjs`). A checkout runs the binary a developer built
// (`npm run build:binary` → `dist/briefy`), else its own sources on bun — `npm run build` used to leave a `dist/`
// that silently shadowed every edit, so the sources are what a checkout runs (R27 pass). `briefy doctor` names the
// runtime that actually ran.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, '..', 'src', 'cli.ts');
const built = join(here, '..', 'dist', 'briefy');
/** Briefy starts from its own settings: files in the folder it is started in do not configure its runtime. One file of
 *  comments is both kinds. `self` (`src/core/runtime.ts`) hands these flags on to what Briefy starts of itself. */
const settings = join(here, 'bunfig.toml');
const OWN = [`--config=${settings}`, `--env-file=${settings}`];
const args = process.argv.slice(2);
/** This machine as the platform packages name it (`scripts/packages.mjs`): `darwin-arm64`, `linux-x64`, … */
const platform = `${process.platform}-${process.arch}`;
/** The npm scope both packages are under: the command `@briefydev/briefy` and each `@briefydev/<os>-<arch>`. */
const SCOPE = '@briefydev';
const INSTALL ='curl -fsSL https://briefy.sh/install.sh | sh';

const binary = existsSync(built) ? built : installed();
if (binary !== null) {
  run(binary, args);
} else if (existsSync(source)) {
  if (process.versions.bun !== undefined) {
    // Already under bun (`bun bin/briefy.js`): run in place.
    await import(pathToFileURL(source).href);
  } else {
    const bun = onPath('bun');
    if (bun === null) refuse(`briefy runs on bun, and there is no bun on the PATH.\nfix: install it (https://bun.sh) and run briefy again — or build this checkout's binary once: npm run build:binary`);
    else run(bun, [...OWN, source, ...args]);
  }
} else {
  refuse(missing());
}

/** Why an install has no binary to start. A machine no binary is built for is told so, and nothing else: on
 *  Windows the two fixes below were both dead ends (2026-11-16) — there is no package to install again, and the
 *  install line is a shell script. Any other machine lacks its package because npm was told to leave it out. */
function missing() {
  const machines = builtFor();
  if (machines.length > 0 && !machines.includes(platform)) return `briefy runs on macOS, Linux and WSL2, on arm64 and x64: no binary is built for ${platform} (there is one for ${machines.join(', ')}).`;
  return `no briefy binary for ${platform} came with this install: npm leaves out ${SCOPE}/${platform} when optional packages are omitted, and briefy is built for darwin and linux on arm64 and x64.\nfix: install it again with its optional packages (npm install -g ${SCOPE}/briefy), or: ${INSTALL}`;
}

/** Every machine a binary is built for, as this install's own manifest names their packages
 *  (`scripts/packages.mjs`): one list, the release's. None where the manifest names none. */
function builtFor() {
  try {
    const { optionalDependencies = {} } = createRequire(import.meta.url)('../package.json');
    return Object.keys(optionalDependencies).filter((name) => name.startsWith(`${SCOPE}/`)).map((name) => name.slice(SCOPE.length + 1));
  } catch {
    return [];
  }
}

/** The binary npm installed for this machine, beside this package or above it; null where there is none. */
function installed() {
  try {
    const manifest = createRequire(import.meta.url).resolve(`${SCOPE}/${platform}/package.json`);
    const file = join(dirname(manifest), 'bin', 'briefy');
    return existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

/** Said, and the launcher exits 1: nothing could be started. */
function refuse(why) {
  process.stderr.write(`${why}\n`);
  process.exit(1);
}

/** `file` started with `args`: the launcher becomes it where it can, and otherwise starts it and follows it. */
function run(file, argv) {
  if (become(file, argv)) return;
  void import('node:child_process').then(({ spawn }) => {
    const child = spawn(file, argv, { stdio: 'inherit', cwd: process.cwd(), env: launched() });
    follow(child);
    child.on('error', (e) => {
      refuse(`briefy could not start ${file}: ${e.message}`);
    });
    child.on('exit', exitAs);
  });
}

/** **The launcher becomes what it starts**, where the runtime can (`process.execve`): a launcher left waiting was one
 *  more process holding every key the shell exported, readable by any process of the user's for as long as the client
 *  ran (`src/core/env-handoff.ts`, security pass 2026-09-25) — and signals now reach the program itself. Returns only
 *  where it could not, and the spawn after it stays the way. */
function become(file, argv) {
  if (typeof process.execve !== 'function') return false;
  try {
    process.execve(file, [file, ...argv], launched());
  } catch {
    // Not started (a file that is not there, a runtime that refuses): the spawn is the way, as before.
  }
  return false;
}

/** **The environment what it starts runs in**: this one, and the engine's sampler at one stack every 10 ms rather than
 *  every 1 ms (`src/core/held-by.ts SAMPLE_INTERVAL`: what names a held loop cost 8.7% of a busy client's CPU at 1 ms,
 *  2026-10-23). Read by the engine as it starts, so it is set here, before; one set in the shell is kept. */
function launched() {
  return { BUN_JSC_sampleInterval: '10000', ...process.env };
}

/** A program on PATH by its full path: `execve` searches nothing. */
function onPath(name) {
  for (const dir of (process.env['PATH'] ?? '').split(delimiter)) if (dir !== '' && existsSync(join(dir, name))) return join(dir, name);
  return null;
}

/** **What is sent to `briefy` is sent on to what it started.** The launcher only starts the process that does the
 *  work, so a SIGTERM from a service manager, a `kill` or a closed terminal reached the launcher alone: it died, and
 *  the child it started ran on with nobody to stop it (PPID 1). Each of the three is passed on instead, and the
 *  launcher waits for the child to answer it. A Ctrl+C at the terminal reaches the child twice — once from the
 *  terminal and once from here — and its handler ends it on the first. */
function follow(child) {
  const PASSED_ON = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  const pass = (signal) => {
    child.kill(signal);
  };
  for (const signal of PASSED_ON) process.on(signal, pass);
  child.on('exit', () => {
    for (const signal of PASSED_ON) process.off(signal, pass);
  });
}

/** The launcher exits as its child did: its code, or — killed by a signal — 128 plus the signal's number, as a shell
 *  reports it. Exiting 0 there told whatever ran `briefy` that a killed run had succeeded. */
function exitAs(code, signal) {
  const SIGNALLED = 128;
  process.exit(code ?? (signal === null ? 0 : SIGNALLED + (constants.signals[signal] ?? 0)));
}
