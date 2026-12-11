// The daemon reached, or started where none answers: every verb that talks to the daemon comes here, and only those
// verbs load it (task row 128: `briefy --version` loaded all of this, and the client, before it read its own word).
import type { ChildProcess } from 'node:child_process';
import { openSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { bootWriter, type BootStream } from './boot-line.js';
import { CLIENT } from './core/budgets.js';
import { homeUnusable, makeHome, paths } from './core/paths.js';
import { err, ok, tryCatch, type Result } from './core/result.js';
import { spawnDaemon } from './core/runtime.js';
import { sleep } from './core/time.js';
import { daemonBehind } from './pid.js';
import { connect, type Client } from './ui/client.js';
import { shellKeysIn } from './providers/shell-keys.js';

const CONNECT_ATTEMPTS = 120;
const CONNECT_INTERVAL_MS = 250;
const LOG_TAIL_CHARS = 2000;

/** What a daemon writes when it could not start — its stderr goes to the log, so "no front available" is read there
 *  instead of vanishing: the client stops waiting the moment one of these appears. */
const BOOT_FAILED = /cannot listen|no jail backend|no front available|another daemon|server error/u;

/** The two calls that touch the disk before anything of Briefy's is running — making the home, opening the log —
 *  threw straight out of the process, so an unusable BRIEFY_HOME answered with a V8 stack full of node's own
 *  internals (bugs #9, 2026-09-05). `homeUnusable` names the ways a home is wrong before we ever get here; this
 *  is the net under whatever else the filesystem can say, so nothing raw reaches the screen (R17). */
export const startDaemon = async (): Promise<Result<ChildProcess, string>> => {
  const opened = await tryCatch(async () => {
    await makeHome();
    return openSync(paths.log, 'a');
  });
  if (!opened.ok) return err(`${paths.home} cannot hold Briefy's socket and its log (${opened.error.message}) — set BRIEFY_HOME to a directory you can write to, or unset it to use ~/.briefy`);
  // The daemon is this program's own verb (T13): on the compiled binary there is no `daemon.ts` on disk to run.
  return ok(spawnDaemon(opened.value));
};

/** Where the boot line is drawn (`boot-line.ts`, which that stream decides how): the terminal the client opens on —
 *  or, for a verb whose stdout is another program's to read (`say --json`, T26), stderr, so stdout stays the answer
 *  alone. */
type Booting = { readonly to: BootStream };

/** The one sentence and the log's tail, when the daemon never answered. */
const didNotStart = async (reason: string): Promise<string> => {
  const tail = (await readFile(paths.log, 'utf8').catch(() => '')).slice(-LOG_TAIL_CHARS);
  return `the daemon did not start\n--- ${paths.log} ---\n${tail.trim() === '' ? reason : tail}`;
};

/** This machine's daemon, on a socket that looks at the process its pid file names: killed or replaced, the socket is
 *  gone within a second; running but answering nothing, it is busy (`ui/client.ts connect`). Reached, it is handed this
 *  shell's API keys first (`providers/shell-keys.ts`), so a key exported after the daemon started is the one it uses —
 *  no restart. A daemon older than the call answers that it does not know it, and nothing else changes. */
export const connectHere = async (): Promise<Result<Client, string>> => {
  const reached = await connect(paths.socket, CLIENT, daemonBehind(paths.pid));
  const keys = shellKeysIn(process.env);
  if (reached.ok && Object.keys(keys).length > 0) await reached.value.call('keys.shell', keys);
  return reached;
};

export const connectOrStart = async (b: Booting = { to: process.stdout }): Promise<Result<Client, string>> => {
  // A home no daemon can be started in is not a daemon that is slow to start, and the wait, the boot line and
  // the log tail are all the wrong answer to it: one sentence about BRIEFY_HOME, before any of them (bugs #9).
  const unusable = homeUnusable(paths.home);
  if (unusable !== '') return err(unusable);
  const first = await connectHere();
  if (first.ok) return first;
  const already = (await readFile(paths.log, 'utf8').catch(() => '')).length;
  const child = await startDaemon();
  if (!child.ok) return child;
  const line = bootWriter(b.to, process.env);
  line.start();
  let reason = first.error;
  for (let i = 0; i < CONNECT_ATTEMPTS; i += 1) {
    await sleep(CONNECT_INTERVAL_MS);
    const attempt = await connectHere();
    if (attempt.ok) {
      line.done();
      return attempt;
    }
    reason = attempt.error;
    // A boot that has already failed is not a slow one: thirty silent seconds were the wait for a daemon that
    // had written why it could not start in its first (M11.5, §13 "the first five minutes").
    const fresh = (await readFile(paths.log, 'utf8').catch(() => '')).slice(already);
    if (child.value.exitCode !== null || BOOT_FAILED.test(fresh)) break;
    line.tick(i + 1);
  }
  line.done();
  return err(await didNotStart(reason));
};
