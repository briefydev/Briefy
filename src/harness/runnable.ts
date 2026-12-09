// What this machine can run (row 41, 2026-10-01). Detection names a check only where its runner answers here: a
// check whose runner is missing fails every task for a tool no worker may install, so it is said as the miss it is
// (`detect.ts`). A runner found is kept for the process's life — a check runs on the daemon's own PATH (`checkEnv`),
// which does not move under a running daemon — and a miss is asked again after a while, since what that PATH holds
// does move. Never asked from a checkout: from `/`, where no repo's own `pytest.py` is imported ahead of the real one,
// and where nothing a worker wrote is run outside its jail.
//
// **Never a stub.** On a Mac without the command-line developer tools, `/usr/bin/python3`, `make` and `swift` are
// xcode-select's shims, and running one opens Apple's dialog to install the tools: Briefy popped a system dialog just
// by looking at a repo. A shim is run, or named as a check's runner, only where the tools it hands itself to are here.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { DETECT } from '../core/budgets.js';
import { attempt, tryCatch } from '../core/result.js';
import { whereOn } from '../engine/picker.js';
import { checkEnv } from '../workers/env.js';

const run = promisify(execFile);

/** The runners detection names, by the program a person installs. */
export type Runner = 'pytest' | 'npm' | 'pnpm' | 'yarn' | 'bun' | 'go' | 'cargo' | 'mvn' | 'gradle' | 'java' | 'dotnet' | 'bundle' | 'composer' | 'php' | 'mix' | 'swift' | 'deno' | 'zig' | 'make' | 'just' | 'task';

/** How this machine runs `runner` — the words its check starts with — or null where it cannot. */
export type Can = (runner: Runner) => Promise<string | null>;

/** The machine a runner is asked of: where a tool is on the check's PATH, whether one exits 0 when run, whether a
 *  path is xcode-select's shim, and whether the developer tools a shim hands itself to are here. */
type Machine = {
  readonly where: (file: string) => string | null;
  readonly answers: (file: string, args: readonly string[]) => Promise<boolean>;
  readonly shim: (path: string) => boolean;
  readonly developerTools: () => Promise<boolean>;
};

/** A tool this machine can run by name: on the PATH, and — where that is a shim — with the tools behind it. */
const usable = async (m: Machine, file: string): Promise<boolean> => {
  const path = m.where(file);
  return path !== null && (!m.shim(path) || (await m.developerTools()));
};

/** Pytest through the python that imports it, its own command last (a pipx install). Pytest because plain asserts in
 *  `test_*.py` are tests to it and nothing to the rest: unittest loads only `TestCase`s ("Ran 0 tests", exit 0), and
 *  `python test_x.py` with no `__main__` block runs nothing and exits 0 (measured, 2026-10-01). */
const pytest = async (m: Machine): Promise<string | null> => {
  for (const python of ['python3', 'python']) if ((await usable(m, python)) && (await m.answers(python, ['-c', 'import pytest']))) return `${python} -m pytest`;
  return (await usable(m, 'pytest')) ? 'pytest' : null;
};

/** The two a PATH entry cannot vouch for: pytest is a module of some python, and macOS ships a `java` whose only
 *  answer, with no JDK installed, is that there is none. */
const ASKED: Partial<Record<Runner, (m: Machine) => Promise<string | null>>> = {
  pytest,
  java: async (m) => ((await usable(m, 'java')) && (await m.answers('java', ['-version'])) ? 'java' : null),
};

const ask = (runner: Runner, m: Machine): Promise<string | null> => (ASKED[runner] ?? (async (on: Machine) => ((await usable(on, runner)) ? runner : null)))(m);

/** `runnable` on a machine of the caller's: a test's by hand. A miss is believed for `DETECT.missMs` from the moment it
 *  was found, then asked again: its own line asks the person to install the runner, and believing it for the daemon's
 *  life said "not installed" over the pytest they had just installed. A find is kept. */
export const runnableOn = (m: Machine): Can => {
  const asked = new Map<Runner, Promise<string | null>>();
  const missedAt = new Map<Runner, number>();
  return (runner) => {
    const known = asked.get(runner);
    const missed = missedAt.get(runner);
    if (known !== undefined && (missed === undefined || Date.now() - missed < DETECT.missMs)) return known;
    missedAt.delete(runner);
    const answer = ask(runner, m).then((via) => {
      if (via === null) missedAt.set(runner, Date.now());
      return via;
    });
    asked.set(runner, answer);
    return answer;
  };
};

/** Where xcode-select's shims live, and the library each loads to hand itself on — measured on macOS 26.5: 78 tools
 *  in `/usr/bin` are one shim (python3, make, swift and git among them), 29 more load it (xcrun, xcodebuild…), and
 *  java's stub and ruby's tools do not. A file that cannot be read is taken for one: it is then run only with the
 *  tools here, which is never a dialog. */
const SHIMS = '/usr/bin';
const XCSELECT = '/usr/lib/libxcselect.dylib';
export const xcodeShim = (path: string): boolean => {
  if (process.platform !== 'darwin' || dirname(path) !== SHIMS) return false;
  const bytes = attempt(() => readFileSync(path));
  return !bytes.ok || bytes.value.includes(XCSELECT);
};

const probe = (file: string, args: readonly string[]) => tryCatch(() => run(file, [...args], { cwd: '/', env: checkEnv(), timeout: DETECT.probeMs }));

/** `xcode-select -p` names a folder, and the folder is there: it exits 0 naming one that is not, too
 *  (`DEVELOPER_DIR=/nonexistent xcode-select -p` printed `/nonexistent`, measured) — the selector itself, never a shim. */
const developerTools = async (): Promise<boolean> => {
  const said = await probe(`${SHIMS}/xcode-select`, ['-p']);
  return said.ok && existsSync(said.value.stdout.trim());
};

const HERE: Machine = {
  where: (file) => whereOn(file, checkEnv()),
  answers: async (file, args) => (await probe(file, args)).ok,
  shim: xcodeShim,
  developerTools,
};

export const runnable: Can = runnableOn(HERE);
