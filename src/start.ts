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
import { lockWatch } from './core/flock.js';
import { daemonBehind } from './pid.js';
import { connect, type Client } from './ui/client.js';
import { shellEnvOf, shellKeysIn } from './providers/shell-keys.js';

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
type Booting = { readonly to: BootStream; /** How many looks the wait is, where a test shortens it. */ readonly attempts?: number };

/** The one sentence and the log's tail, when the daemon never answered. */
const didNotStart = async (reason: string): Promise<string> => {
  const tail = (await readFile(paths.log, 'utf8').catch(() => '')).slice(-LOG_TAIL_CHARS);
  return `the daemon did not start\n--- ${paths.log} ---\n${tail.trim() === '' ? reason : tail}`;
};

/** Whether a daemon owns this home, asked of the kernel (`core/flock.ts`): the home's lock is held for exactly as long
 *  as its daemon lives. Null where no daemon holds it now, or this machine cannot ask. */
let asked: Promise<(() => boolean) | null> | null = null;
const ownerLives = async (): Promise<(() => boolean) | null> => {
  // One open file for the client's whole life, however often it asks.
  asked ??= lockWatch(paths.lock);
  const held = await asked;
  // No home yet, so no file to ask on: asked again once a daemon has made it.
  if (held === null) asked = null;
  return held?.() === true ? held : null;
};

/** This machine's daemon, on a socket that looks at whether the home is still owned: killed, the socket is gone within
 *  a second; running but answering nothing, it is busy (`ui/client.ts connect`). A daemon from before the lock is
 *  looked at through its pid file instead. Reached, it is handed this shell's API keys first
 *  (`providers/shell-keys.ts`), so a key exported after the daemon started is the one it uses — no restart — and this
 *  shell's environment, so a secret in it that no worker is given is followed as one (`workers/kept-out.ts
 *  takeShellEnv`) and the work asked for here is known by where it was typed (`workers/terminal-env.ts`). A daemon older than a call answers that it does not know it, and nothing else changes. */
export const connectHere = async (): Promise<Result<Client, string>> => {
  const reached = await connect(paths.socket, CLIENT, (await ownerLives()) ?? daemonBehind(paths.pid));
  const keys = shellKeysIn(process.env);
  if (reached.ok && Object.keys(keys).length > 0) await reached.value.call('keys.shell', keys);
  if (reached.ok) await reached.value.call('env.shell', shellEnvOf(process.env));
  return reached;
};

/** What is said of a daemon that owns the home and never answered: nothing was started beside it. */
const ownerSilent = async (reason: string): Promise<string> => {
  const pid = (await readFile(paths.pid, 'utf8').catch(() => '')).trim();
  return `a daemon${pid === '' ? '' : ` (${pid} by ${paths.pid})`} holds ${paths.lock} and does not answer (${reason}) — stop that process, and the next briefy starts a new one`;
};

/** What the wait for a daemon reads between looks. */
type Wait = { child: ChildProcess | null; reason: string; readonly logged: number };

/** One look: a daemon started where nobody owns the home, then the socket tried. The client once reached; an error
 *  where no daemon could be started; null to look again. A daemon that owns the home is waited on, never joined. */
const look = async (w: Wait): Promise<Result<Client, string> | null> => {
  if (w.child === null && (await ownerLives()) === null) {
    const started = await startDaemon();
    if (!started.ok) return started;
    w.child = started.value;
  }
  await sleep(CONNECT_INTERVAL_MS);
  const attempt = await connectHere();
  if (!attempt.ok) w.reason = attempt.error;
  return attempt.ok ? attempt : null;
};

/** A boot that has already failed is not a slow one: the daemon wrote why it could not start in its first second. */
const bootFailed = async (w: Wait): Promise<boolean> =>
  w.child !== null && (w.child.exitCode !== null || BOOT_FAILED.test((await readFile(paths.log, 'utf8').catch(() => '')).slice(w.logged)));

/** Looks until a daemon is reached or could not be started; null once the looks ran out or its boot failed. */
const waited = async (w: Wait, attempts: number, tick: (t: number) => void): Promise<Result<Client, string> | null> => {
  for (let i = 0; i < attempts; i += 1) {
    const settled = await look(w);
    if (settled !== null) return settled;
    if (await bootFailed(w)) return null;
    tick(i + 1);
  }
  return null;
};

export const connectOrStart = async (b: Booting = { to: process.stdout }): Promise<Result<Client, string>> => {
  // A home no daemon can be started in is not a daemon that is slow to start, and the wait, the boot line and
  // the log tail are all the wrong answer to it: one sentence about BRIEFY_HOME, before any of them.
  const unusable = homeUnusable(paths.home);
  if (unusable !== '') return err(unusable);
  const first = await connectHere();
  if (first.ok) return first;
  const w: Wait = { child: null, reason: first.error, logged: (await readFile(paths.log, 'utf8').catch(() => '')).length };
  const line = bootWriter(b.to, process.env);
  line.start();
  const settled = await waited(w, b.attempts ?? CONNECT_ATTEMPTS, line.tick);
  line.done();
  return settled ?? err(w.child === null ? await ownerSilent(w.reason) : await didNotStart(w.reason));
};
