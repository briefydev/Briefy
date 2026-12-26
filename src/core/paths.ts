// Where the resident daemon keeps its socket and state; one place so every client agrees.
import { accessSync, constants, existsSync, statSync, type Stats } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, open, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { HOST } from './budgets.js';
import { attempt } from './result.js';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

/** BRIEFY_HOME moves everything (socket, store, worktrees) — a second daemon, an eval, a throwaway. */
const HOME_DIR = process.env['BRIEFY_HOME'] ?? join(homedir(), '.briefy');

/** Does something answer on the socket? The daemon asks before taking it; `briefy doctor` asks to report it. */
export const socketAnswers = (socket: string): Promise<{ readonly answering: boolean; readonly reason: string }> =>
  new Promise((resolve) => {
    const probe = createConnection(socket);
    probe.once('connect', () => {
      probe.end();
      resolve({ answering: true, reason: '' });
    });
    probe.once('error', (e: Error) => {
      resolve({ answering: false, reason: e.message });
    });
  });

/** A socket path past the platform's `sun_path` cannot be bound, and macOS says "address already in use" —
 *  which sends you hunting for a daemon that does not exist. Says so instead, in bytes (R27 session §11o). The one
 *  sentence for a home too long, with its fix and an example of it: the worker check (`scratch.ts homeSocketTooLong`)
 *  used to add a second fix of its own, so the daemon's socket and its workers' said the same fault two ways. */
export const socketTooLong = (socket: string): string =>
  Buffer.byteLength(socket) > HOST.socketPathBytes ? `${socket} is ${String(Buffer.byteLength(socket))} bytes; a unix socket path must stay under ${String(HOST.socketPathBytes)} — set BRIEFY_HOME to a shorter directory, such as BRIEFY_HOME=/tmp/briefy` : '';

const kindOf = (s: Stats): string => (s.isFile() ? 'a file' : s.isFIFO() ? 'a named pipe' : s.isSocket() ? 'a socket' : 'a device');

/** What the first run actually has to write into: the home, or the nearest directory above it that is there. */
export const nearestExisting = (dir: string): string => {
  const up = dirname(dir);
  return existsSync(dir) || up === dir ? dir : nearestExisting(up);
};

/** Every way BRIEFY_HOME can name a home Briefy cannot live in, said before anything tries to live in it. Three
 *  of them ended in a raw V8 stack out of `mkdir` or `open`, node's own internals on screen, exit 1 — the
 *  variable set but empty (`??` never catches `''`), a home that is a regular file, and a read-only one — while
 *  `doctor` had just said the daemon "starts itself when you run briefy", the one thing it could not do
 *  (bugs #9, 2026-09-05). The relative case never crashed and is worse for it: the path is resolved against the
 *  directory you are standing in, so the socket is a different socket in every folder — driven with one
 *  BRIEFY_HOME from two directories, one saw the daemon answering and the other saw nothing and would have
 *  started a second. One sentence each, in the shape `socketTooLong` already answers in (R17). */
export const homeUnusable = (home: string): string => {
  if (home.trim() === '') return 'BRIEFY_HOME is set to an empty string; Briefy keeps its socket, its store and its worktrees in one directory — set it to a path, or unset it to use ~/.briefy';
  if (!isAbsolute(home)) return `BRIEFY_HOME is ${home}, a relative path; it is read from the directory you run briefy in, so every directory gets a daemon of its own — set it to an absolute path`;
  const here = attempt(() => statSync(home));
  if (here.ok && !here.value.isDirectory()) return `${home} is ${kindOf(here.value)}, not a directory; Briefy keeps its socket, its store and its worktrees in it — set BRIEFY_HOME to a directory, or move that out of the way`;
  const owner = here.ok ? home : nearestExisting(home);
  const canWrite = attempt(() => {
    accessSync(owner, constants.W_OK);
  });
  if (canWrite.ok) return '';
  return owner === home
    ? `${home} is not writable; Briefy keeps its socket, its store and its worktrees in it — set BRIEFY_HOME to a directory you can write to`
    : `${home} cannot be created: ${owner} is not writable — set BRIEFY_HOME to a directory you can write to`;
};

/** **The home is the owner's alone** (security pass 2026-09-25). It holds the browser's key, the relay's tokens, a
 *  copy of each worker's login, the store and a checkout of every repo — and was made under the umask, 0755 with its
 *  files 0644, so another account on the machine read `browser-key.json` and took a seat at the /front door. Made
 *  0700, and a home an older build made is closed on every start. `mode` covers only what `mkdir` creates, hence the
 *  chmod; one that fails (a home on a volume with no modes) leaves Briefy running, as it ran before. */
export const OWNER_ONLY_DIR = 0o700;
export const makeHome = async (home: string = HOME_DIR): Promise<void> => {
  await mkdir(home, { recursive: true, mode: OWNER_ONLY_DIR });
  await chmod(home, OWNER_ONLY_DIR).catch(() => undefined);
};

/** **The one way Briefy writes a file it will read again.** Written beside its name, flushed to the disk, then renamed
 *  onto it: a reader, a crash or a full disk finds the old file or the new one, never half of one. Through a link, the
 *  file it names is the one replaced. `mode` null keeps the mode the file has, or the umask's for a new one. A folder
 *  that is not there yet is made, for the owner alone where the file is. */
const replaced = async (file: string, data: string | Uint8Array, mode: number | null, still: () => boolean = () => true): Promise<boolean> => {
  const target = await realpath(file).catch(() => file);
  const temp = `${target}.${String(process.pid)}.${randomUUID()}.tmp`;
  const kept = mode ?? (await stat(target).then((s) => s.mode & MODE_BITS, () => null));
  await mkdir(dirname(target), { recursive: true, ...(mode === null ? {} : { mode: OWNER_ONLY_DIR }) });
  try {
    await writeFile(temp, data, kept === null ? {} : { mode: kept });
    if (kept !== null) await chmod(temp, kept);
    await flushed(temp);
    if (!still()) return false;
    await rename(temp, target);
    return true;
  } finally {
    await rm(temp, { force: true });
  }
};
const MODE_BITS = 0o777;

/** The file's bytes on the disk, not only in the system's memory: a rename is durable before what it names is. */
const flushed = async (file: string): Promise<void> => {
  const handle = await open(file, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

/** A file of Briefy's own state, for its owner alone: it may carry a token. */
export const OWNER_ONLY = 0o600;
export const writeOwnerOnly = (file: string, text: string): Promise<void> => replaced(file, text, OWNER_ONLY).then(() => undefined);

/** A file other programs or people read too (a repo's declaration, an export, a pack): replaced whole, its mode kept. */
export const writeWhole = (file: string, data: string | Uint8Array): Promise<void> => replaced(file, data, null).then(() => undefined);
/** The same of a file another program may be writing: only where `still` says, right before, that it is as it was read.
 *  Whether it was replaced. */
export const writeWholeWhile = (file: string, text: string, still: () => boolean): Promise<boolean> => replaced(file, text, null, still);

/** The mark that a home took a one-time step, holding when. One that cannot be written leaves the step to be taken
 *  again at the next boot. */
export const markTaken = (file: string): Promise<void> => replaced(file, `${new Date().toISOString()}\n`, null).then(() => undefined, () => undefined);

export const paths = {
  home: HOME_DIR,
  socket: join(HOME_DIR, 'briefy.sock'),
  db: join(HOME_DIR, 'briefy.sqlite'),
  /** Held locked by the daemon for its whole life (`claim.ts`): who owns this home. Never removed. */
  lock: join(HOME_DIR, 'daemon.lock'),
  /** The owner's pid, for people and for `stop`: information, never the decision. */
  pid: join(HOME_DIR, 'daemon.pid'),
  /** There while Briefy is stopped because you said so (`stop-mark.ts`): no open window starts it by itself. */
  stopped: join(HOME_DIR, 'daemon.stopped'),
  log: join(HOME_DIR, 'daemon.log'),
  /** The client's own log, beside the daemon's: one line per stall the detector saw (`engine/stalls.ts`), and
   *  nothing else — what `briefy doctor` counts and what a person pastes when "it stopped" (2026-09-16). */
  clientLog: join(HOME_DIR, 'client.log'),
  /** Sixty seconds of the client's input bytes and frame timings, written on `BRIEFY_TRACE_INPUT=1`
   *  (`engine/trace.ts`, T21): what E77 replays when the owner says the scroll fluctuates and the stand does not. */
  inputTrace: join(HOME_DIR, 'input.trace'),
  worktrees: join(HOME_DIR, 'worktrees'),
  /** The throwaway checkouts checks run in (`harness/throwaway.ts`): each open to its own jail alone, as a worktree is. */
  checks: join(HOME_DIR, 'checks'),
  /** The packs a repo's workers are handed, laid out as their CLI reads one (`workers/packs.ts`): Briefy's own shipped
   *  files, copied here. Read by the jail of every worker handed one, and written by none (`workers/pool.ts sharedWith`). */
  packs: join(HOME_DIR, 'packs'),
  /** The files checks made and Briefy kept (`harness/kept.ts`): each under the SHA-256 of its own bytes, so one file is
   *  stored once and a verdict's fingerprint finds exactly it. Outside every checkout: a worktree is removed, these stay. */
  artifacts: join(HOME_DIR, 'artifacts'),
  /** One small file per checkout whose files git could not write as its commit holds them (`workers/unfaithful.ts`):
   *  which paths, read when it was cut. Outside every checkout, so no worker's jail can write it. */
  unfaithful: join(HOME_DIR, 'unfaithful'),
  /** One small file per checkout: what git ignored in it when it was cut (`workers/ignored-aside.ts`). Outside every
   *  checkout, so no worker's jail can write it. */
  ignoredAtCut: join(HOME_DIR, 'ignored-at-cut'),
  /** What Briefy moved out of a checkout rather than delete it, one folder per move, for its owner alone: a room's say
   *  files (`workers/set-aside.ts`), and the files git ignores that a task made (`workers/ignored-aside.ts`). */
  setAside: join(HOME_DIR, 'set-aside'),
  /** One folder per goal its tasks hand files on in (`workers/scratch.ts goalFilesOf`): open to that goal's workers. */
  goalFiles: join(HOME_DIR, 'goal-files'),
  /** One directory per forwarded port (T12, `workers/forward.ts`): the socket a jailed worker's server is reached
   *  through on Linux, bound into its namespace; made at spawn, gone with the worker. */
  bridges: join(HOME_DIR, 'bridge'),
  /** One directory per worker whose hooks wait on the daemon (task row 116, `workers/hooks.ts answersOf`): each answer and
   *  the request it judged, written here alone — the worker's jail reads it and never writes it. Emptied at every boot. */
  answers: join(HOME_DIR, 'answers'),
  /** Hooks folders git is pointed at for a run whose pushes ask (`tools/push-hooks.ts`), where it runs no hook set in config. */
  pushHooks: join(HOME_DIR, 'push-hooks'),
  /** Turn capabilities for outside CLIs' MCP bridges. Hidden even when a jail opens a parent directory. */
  toolOwners: join(HOME_DIR, 'tool-owners'),
  config: join(HOME_DIR, 'config.json'),
  /** Keys rebound (`ui/keymap-config.ts`): read by the client at start. */
  keys: join(HOME_DIR, 'keys.json'),
  /** Plan documents, one per goal: what `^G` opens and what approving reads back (§12 phase 3). */
  plans: join(HOME_DIR, 'plans'),
  /** This install's own key, made on first use: what signs a brief so a worker cannot claim to have answered a
   *  different one (§5). Never leaves the machine and never travels in a brief — only what it signs does. */
  installKey: join(HOME_DIR, 'install.key'),
} as const;

/** What else in the home holds a key or a token: the browser extension's key, a token for each running tool server, the
 *  Android helper's, and the user's tool servers as a CLI is given them. */
export const TOKEN_FILES = { browser: 'browser-key.json', tools: 'mcp', device: join('device', 'helper.token'), servers: 'mcp-servers' } as const;

/** Briefy's one tool home: what jailed commands' package managers and build tools write, kept between tasks
 *  (`scratch.ts toolHomeEnv`). Read through `paths.home` when asked, so it is always beneath the home a test moved it to;
 *  a function, not a getter on `paths`, so a test that saves and puts back `paths` can write every field of it. */
export const toolHome = (): string => join(paths.home, 'tool-home');
