// How this program starts another process of its own (T13). Briefy runs on bun alone (task row 16): bun over the
// sources, or one compiled binary (`bun build --compile`, `scripts/binary.sh`) where nothing of Briefy's is on disk —
// its modules live on Bun's embedded filesystem and the binary is the program and the runtime at once. Everything
// that spawns "this runtime" or "this program" asks here, so no caller spells `process.execPath` and hopes.
import { spawn, type ChildProcess } from 'node:child_process';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { built } from './build-info.js';
import { paths } from './paths.js';
import { attempt } from './result.js';
import { withoutSession } from '../workers/terminal-env.js';
import { asOpened } from '../workers/owner-mark.js';
import { launcherOf } from './versions.js';
import { SAMPLE_INTERVAL } from './held-by.js';

/** The embedded filesystem a compiled binary's modules live on — the one thing `--compile` leaves that a source
 *  checkout has not (`$bunfs` is Bun's own name for it). */
const EMBEDDED = 'file:///$bunfs/';
export const compiled = import.meta.url.startsWith(EMBEDDED);

/** Set, a compiled binary is the `bun` CLI for that one process — how it runs a script it did not embed. */
export const BE_BUN = 'BUN_BE_BUN';

/** Where this runtime starts for a program of Briefy's: files in the folder Briefy is started in do not configure it. */
const FROM_ROOT = '--cwd=/';

export type Command = { readonly file: string; readonly args: readonly string[]; readonly env: NodeJS.ProcessEnv };

/** `script` on bun, as `bun script` would run it, with the flags this bun was started with; the binary is told to be
 *  bun for this child. That word would make any other bun-built tool the child ran act as bun too, so this is for a
 *  child that runs no tools of the user's — the jail scopes it to its own forwarder, and codex is reached as a
 *  binary, never as a script. */
export const onRuntime = (script: string, args: readonly string[] = []): Command =>
  compiled ? { file: process.execPath, args: [FROM_ROOT, script, ...args], env: { ...process.env, [BE_BUN]: '1' } } : { file: process.execPath, args: [...process.execArgv, FROM_ROOT, script, ...args], env: process.env };

/** One of Briefy's own modules as a thread's entry (rooms task row 3), by its path under the sources —
 *  `workers/vt-thread` — with the extension the modules have here: `.ts` over the sources, `.js` in the binary, which
 *  carries it as an entry of its own at that same path (`binary.mjs`; every module of the binary's one bundle has the
 *  bundle's own URL, at the root). Bun reads TypeScript itself. */
export const threadOf = (path: string): URL => {
  // A room holder's bundle keeps every entry flat beside its own (`workers/keeper-snapshot.ts`).
  if (built.bundle !== null) return new URL(`./${basename(path)}.js`, import.meta.url);
  return new URL(`${compiled ? './' : '../'}${path}${compiled ? '.js' : extname(fileURLToPath(import.meta.url))}`, import.meta.url);
};

/** `code` on this runtime, as `bun -e` runs it, with `args` from `process.argv[1]` on. It runs in `/`: code that starts
 *  a program in the caller's folder is given that folder (`WITH_FOLDER`). */
export const codeOnRuntime = (code: string, args: readonly string[] = []): Command => ({ file: process.execPath, args: [FROM_ROOT, '-e', code, '--', ...args], env: { ...process.env, [BE_BUN]: '1' } });

/** What a shell script hands such code after the arguments it knows: its own, then the folder it was started in. */
export const WITH_FOLDER = '"$@" "$(pwd -P)"';

/** The program's entry beside this file: `cli.ts` over the sources. Not `process.argv[1]` — an eval or a test that
 *  reaches here was started on its own script. */
const entry = (): string => {
  if (built.bundle !== null) return join(built.bundle, 'src', 'cli.ts');
  const here = fileURLToPath(import.meta.url);
  return fileURLToPath(new URL(`../cli${extname(here)}`, import.meta.url));
};

/** This same program with a verb: the binary itself — through the install's link, which names the newest copy after
 *  an update (`core/versions.ts`) — or bun over the entry. `self('daemon')` is how the client starts the daemon. */
export const self = (verb: string, args: readonly string[] = []): Command =>
  compiled ? { file: launcherOf(process.execPath), args: [verb, ...args], env: process.env } : { file: process.execPath, args: [...process.execArgv, entry(), verb, ...args], env: process.env };

/** **What an outside CLI is told to start as a turn's own bridge**: this program's `mcp` verb, and the two things it
 *  cannot find by itself — the turn's owner file, and the home. A CLI starts a server with a short variable list of
 *  its own, so a bridge left to inherit its home looked in `~/.briefy`: on 2026-11-15 a bench Briefy on a home of its
 *  own had eight bridges attach its folders to the daemon there. Every launcher of the bridge builds its launch here,
 *  so none can leave the home out; the bridge refuses a file from another home either way (`clients/mcp.ts`). */
export const turnBridge = (ownerFile: string, o: { /** The CLI holds its own files, search, shell and git: Briefy's twins of them are not served. */ readonly ownTools?: true } = {}): { readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> } => {
  const { file, args } = self('mcp');
  return { command: file, args, env: { BRIEFY_HOME: paths.home, BRIEFY_TOOL_OWNER_FILE: ownerFile, ...(o.ownTools === true ? { BRIEFY_OWN_TOOLS: '1' } : {}) } };
};

let startedIn: string | null = null;
/** Moves this daemon to `home` and gives the folder it was started in, which its successor is started in too: a daemon
 *  serves the folder it starts in, and its home is no project of yours. */
export const moveHome = (home: string): string => {
  const cwd = process.cwd();
  startedIn = cwd;
  process.chdir(home);
  return cwd;
};

/** The daemon started, detached, its output into `log` (an open file): the client's start (`start.ts`, which a
 *  revive starts through too), and an update's successor, started as the old daemon's process ends
 *  (`harness/safe-update.ts`). Every daemon launch is this one, so its environment is scrubbed here (R7, S144): no
 *  agent session's marks, every other entry as it was (`workers/terminal-env.ts withoutSession`), and the mark its starter was
 *  launched with, so a successor is never its predecessor's stray (`workers/owner-mark.ts asOpened`). */
export const spawnDaemon = (log: number, daemon: Command = self('daemon')): ChildProcess => {
  const back = startedIn;
  // One that is gone leaves the successor in the home, as it left this daemon.
  if (back !== null) attempt(() => { process.chdir(back); });
  const child = spawn(daemon.file, [...daemon.args], { detached: true, stdio: ['ignore', log, log], cwd: process.cwd(), env: withoutSession(asOpened({ ...SAMPLE_INTERVAL, ...daemon.env })) });
  child.unref();
  return child;
};

/** The runtime by its own name, for the doctor's row: the binary, or bun over the sources. */
export const runtimeName = (): string => (compiled ? `briefy ${built.version ?? '?'} compiled on bun ${process.versions['bun'] ?? '?'}` : `bun ${process.versions['bun'] ?? '?'}`);
