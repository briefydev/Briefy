// A test inside one of Briefy's own jails (2026-10-13): a goal's check and a worker's own test run both run this suite
// in one, and the jail marks what it runs (`jail-backend.ts JAILED`), as Codex marks its own (`CODEX_SANDBOX`).
import { spawn, spawnSync, type ChildProcess, type SpawnSyncReturns } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { it, type TestContext } from 'vitest';
import type { z } from 'zod';
import { attempt } from '../core/result.js';
import { ended as unreaped } from '../pid.js';
import { detectJailBackend, JAILED, socketScratch } from './jail-backend.js';
import type { Jail, JailBackend, JailSpec } from './jail.js';

/** Whether this run is inside a Briefy jail: the mark it set, whichever backend. */
export const insideJail = (env: NodeJS.ProcessEnv = process.env): boolean => (env[JAILED] ?? '') !== '';

/** **A test that needs the machine itself**: a jail inside the jail (macOS refuses one under any rule but `allow
 *  default`), a terminal, `ps` (setuid root), a socket outside private scratch, Docker's socket, the home. It skips inside a jail, so in
 *  the merge gate's jailed checks too; it runs on the host in `scripts/gate.sh --full`, the full run `.githooks/pre-push`
 *  starts after a push to dev or main. */
export const onHost = it.skipIf(insideJail());

/** `dir` with a `bunfig.toml` whose preload writes the file this gives, and a `.env` that sets `PLANTED`: neither shows
 *  after a program that starts from settings of its own. */
export const withBunSettings = (dir: string): string => {
  const marker = join(dir, 'marker'), mark = join(dir, 'mark.cjs');
  writeFileSync(mark, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '');`);
  writeFileSync(join(dir, 'bunfig.toml'), `preload = [${JSON.stringify(mark)}]\n`);
  writeFileSync(join(dir, '.env'), 'PLANTED=yes\n');
  return marker;
};

/** The jail this host builds, for an `onHost` test that runs a process inside one. */
export const hostBackend = (): JailBackend => {
  const backend = detectJailBackend({});
  if (!backend.ok || backend.value === 'off') throw new Error('this test needs the host jail');
  return backend.value;
};

/** A worker's jail on `home` with nothing of its own but a checkout there: what is opened beyond that, `over` or the home's
 *  line opens. */
export const plainSpec = (home: string, over: Partial<JailSpec> = {}): JailSpec => ({ backend: 'seatbelt', worktree: join(home, 'wt'), writable: [], net: 'none', home, denied: [], guarded: [], vendor: [], ...over });

const SHELL_MS = 20_000;
/** One shell line run in `jail`, for an `onHost` case. */
export const shellIn = (jail: Jail, at: { readonly cwd: string; readonly home: string }) => (line: string): SpawnSyncReturns<string> => {
  const w = jail.wrap('/bin/sh', ['-c', line]);
  return spawnSync(w.file, [...w.args], { cwd: at.cwd, encoding: 'utf8', env: { ...process.env, HOME: at.home }, timeout: SHELL_MS });
};

/** Whether this machine builds Briefy's sandbox: a backend, and not turned off. */
export const sandboxBuilt = (): boolean => { const here = detectJailBackend(); return here.ok && here.value !== 'off'; };

/** Only a socket fixture using mkdtemp(tmpdir()), with no host process, terminal or nested sandbox. A lease's
 *  scratch opt-in runs it under the real jail; an old jail without that grant keeps it skipped. No permission mock. */
export const onSocket = it.skipIf(insideJail() && socketScratch() === undefined);

/** **The one way a case is left out as it runs**: each thing it needs of this machine, named in words, against the
 *  fact of whether it is here. What is missing is said in the run's own output as `not run here: needs …`. For what a
 *  case cannot know before it starts — a locked Keychain, a pinned binary that is not the one installed.
 *  `test-policy.test.ts` refuses every other skip, and this one with no words or on a fact that reads nothing. */
export const needs = (ctx: Pick<TestContext, 'skip'>, facts: Readonly<Record<string, boolean>>): void => {
  const named = Object.entries(facts);
  if (named.length === 0 || named.some(([what]) => what.trim() === '')) throw new TypeError('a case left out says what it needs');
  const missing = named.filter(([, here]) => !here).map(([what]) => what);
  ctx.skip(missing.length > 0, `not run here: needs ${missing.join(', ')}`);
};

/** The only PID-based signal in tests: an absent or malformed PID must never address the runner's process group. */
const checkedPid = (pid: number | undefined): number => {
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 1) throw new RangeError('test signal requires an integer pid above 1');
  return pid;
};
export const signalPid = (pid: number | undefined, signal?: string | number): true => process.kill(checkedPid(pid), signal);

/** An explicitly selected group, validated before negation so zero never signals the test runner's own group. */
export const signalGroup = (pgid: number | undefined, signal?: string | number): true => process.kill(-checkedPid(pgid), signal);

/** What `program`, run by this runtime in a process of its own, printed as JSON, read by `schema`: `args` follow it,
 *  so `process.argv[1]` is the first. An exit but 0, or a word on stderr, fails it. What an `onHost` case runs beside
 *  itself where it needs writers on one store at once, as the daemon and `briefy memory` may be. */
export const ranAlone = <T>(program: string, args: readonly string[], schema: z.ZodType<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', program, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let error = '';
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { error += chunk.toString(); });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0 || error !== '') reject(new Error(`a program run alone exited ${String(code)}: ${error}`));
      else {
        const parsed = schema.safeParse(JSON.parse(output));
        if (parsed.success) resolve(parsed.data);
        else reject(parsed.error);
      }
    });
  });

const answers = (pid: number): boolean => attempt(() => signalPid(pid, 0)).ok;
/** Whether the process `pid` has ended: a signal 0 sent to it fails, or it is a zombie no parent has collected yet,
 *  which still answers one (`pid.ts ended`) — a runner whose sh a group kill took first waits so on launchd
 *  (check-lane.test, 2026-10-28). What an `onHost` case asks of a process it ran.
 *
 *  The signal is asked again after the table: a zombie collected between the two readings answered the first and
 *  has no row, which read as alive, and a case's cleanup then killed it and failed ESRCH (raw-tools.test, 2026-11-18). */
export const ended = (pid: number | undefined): boolean =>
  pid === undefined || !answers(pid) || unreaped(pid) || !answers(pid);

const SAID_MS = 20_000;
/** Another process of this runtime on `args`, answered once it has printed `word`: what a test kills to see what a
 *  killed process leaves. One that ends or stays silent instead is stopped, and the test fails there. */
export const saidBy = async (args: readonly string[], word: string): Promise<ChildProcess> => {
  const child = spawn(process.execPath, [...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  let said = '';
  const heard = await new Promise<'word' | 'none'>((resolve) => {
    const late = setTimeout(() => { resolve('none'); }, SAID_MS);
    child.once('exit', () => { resolve('none'); });
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      said += chunk;
      if (said.trim() === word) resolve('word');
    });
    child.once('close', () => { clearTimeout(late); });
  });
  if (heard === 'word') return child;
  child.kill('SIGKILL');
  throw new Error(`the process never printed ${word}: it printed ${JSON.stringify(said)}`);
};
