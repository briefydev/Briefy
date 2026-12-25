// A worker's environment (pain 8, E8): what a shell needs to run, and nothing that unlocks an account. Vendor CLIs
// keep their own logins in their own files; a long-lived secret in the sandbox env is a leak waiting for a prompt.
import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { connect, createServer, type Server } from 'node:net';
import { constants } from 'node:fs';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { CHECKS } from '../core/limits.js';
import { log } from '../core/log.js';
import { saidBy } from '../core/git-output.js';
import { ok, err, tryCatch, type Result } from '../core/result.js';
import { quoted } from '../core/shell.js';
import { onPathAsync } from '../providers/cli-bins.js';
import type { Jail } from './jail.js';
import { BORN, OPENED, OWNER } from './owner-mark.js';
import { scratchEnv } from './scratch.js';
import { INSTALLED_NAMES } from './installed-caches.js';
import { execOff } from './spawn-off.js';
import { doorRange, PRODUCTION_DOORS } from './door-range.js';
import { doorProbes } from './door-probes.js';
import type { TerminalEnvironment } from './terminal-env.js';
const KEEP: readonly string[] = ['PATH', 'HOME', 'USER', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TMPDIR', 'TZ', 'NODE_OPTIONS', 'NVM_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'CI', 'COLUMNS', 'LINES', 'BRIEFY_OWNER', 'BRIEFY_BORN', 'BRIEFY_JAILED', 'BRIEFY_WORKER_PATH', 'BRIEFY_WORKER_SHELL', 'COPILOT_BASH_PATH', ...INSTALLED_NAMES];
const KEEP_PREFIX: readonly string[] = ['LC_', 'NVM_', 'npm_config_'];
/** Matched in any case, anywhere in a name. */
const SECRET_WORDS: readonly string[] = ['KEY', 'TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'CREDENTIAL', 'PRIVATE', 'AUTH', 'COOKIE', 'SESSION'];
const SECRET = new RegExp(`(${SECRET_WORDS.join('|')})`, 'iu');
const SECRET_PREFIX: readonly string[] = ['AWS_', 'GCP_', 'GOOGLE_', 'AZURE_', 'GH_', 'GITHUB_', 'NPM_', 'DOCKER_', 'VERCEL_', 'SUPABASE_', 'STRIPE_', 'OPENAI_', 'ANTHROPIC_'];

/** Environment names by whole name or by prefix. */
export type Names = { readonly names: readonly string[]; readonly prefixes: readonly string[] };
/** **A worker's environment, as rules**: the names it keeps, then the secret-shaped ones it drops though kept — for a
 *  shell that applies them to an environment Briefy never sees (`jail-prefix.ts`). */
export const WORKER_NAMES = { kept: { names: KEEP, prefixes: KEEP_PREFIX }, secret: { words: SECRET_WORDS, prefixes: SECRET_PREFIX } } as const;

export const isSecret = (name: string): boolean => SECRET.test(name) || SECRET_PREFIX.some((p) => name.startsWith(p));
const isKept = (name: string): boolean => KEEP.includes(name) || KEEP_PREFIX.some((p) => name.startsWith(p));

/** The whole environment but its secret-shaped names: for a program of Briefy's own that reads what a worker wrote. */
export const withoutSecrets = (base: NodeJS.ProcessEnv = process.env): Record<string, string> => Object.fromEntries(Object.entries(base).filter((e): e is [string, string] => typeof e[1] === 'string' && !isSecret(e[0])));
/** The names a worker keeps, less any that is secret-shaped. */
export const workerEnv = (base: NodeJS.ProcessEnv = process.env): Record<string, string> => Object.fromEntries(Object.entries(withoutSecrets(base)).filter(([name]) => isKept(name)));

const commandPath = (env: Readonly<Record<string, string>>): string => env['BRIEFY_WORKER_PATH'] ?? env['PATH'] ?? '/usr/bin:/bin';
const commandShell = (env: Readonly<Record<string, string>>): string => env['BRIEFY_WORKER_SHELL'] ?? env['SHELL'] ?? '/bin/zsh';

/** The installed command tool selects /bin/zsh even with a prepared SHELL. Its supported setting prevents
 *  login startup from reordering the daemon PATH; shared by SDK workers, rooms and the native owner. */
export const CODEX_SHELL_CONFIG = { allow_login_shell: false } as const;

/** macOS's path_helper reorders PATH in login startup. The installed CLIs use both login and plain shells, and
 *  two replay shell snapshots. Like the installed built-in shell that uses --norc --noprofile, start from the
 *  daemon's environment rather than profiles. Prepare before jailFor: these executables must be guarded because
 *  a CLI outside the jail uses them too. Each directory is new and belongs to this lease's scratch. */
export const prepareWorkerShells = async (scratch: string): Promise<Pick<Jail, 'shells'>> => {
  if (process.platform !== 'darwin') return {};
  const env = workerEnv(), path = commandPath(env), shell = commandShell(env);
  const dir = await mkdtemp(join(scratch, 'shell-'));
  try {
    for (const name of ['bash', 'zsh']) {
      const file = basename(shell) === name && (await tryCatch(() => access(shell, constants.X_OK))).ok ? shell : await onPathAsync(name, { PATH: path });
      if (file === null) throw new Error(`worker shell is unavailable: ${name}`);
      const flags = name === 'bash' ? '--noprofile --norc' : '-f';
      await writeFile(join(dir, name), `#!/bin/sh\nexport PATH=${quoted(`${dir}${delimiter}${path}`)}\nexec ${quoted(file)} ${flags} "$@"\n`, { mode: 0o500, flag: 'wx' });
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return { shells: dir };
};

/** Only patches the existing builder, and never writes files after the jail has guarded them.
 *  Preparation validated both launchers before guarding the directory; spawning and rotation only name them. */
const inWorkerShells = (env: Readonly<Record<string, string>>, dir?: string): Record<string, string> => {
  if (dir === undefined) return {};
  const original = commandShell(env);
  const name = basename(original) === 'bash' ? 'bash' : 'zsh';
  const shell = join(dir, name);
  return { PATH: `${dir}${delimiter}${commandPath(env)}`, SHELL: shell, BRIEFY_WORKER_PATH: commandPath(env), BRIEFY_WORKER_SHELL: original, COPILOT_BASH_PATH: join(dir, 'bash') };
};

/** Existing callers keep the string error; acquisition can distinguish an absent executable from a broken Git. */
export type WorkerGitResult = Result<{ readonly file: string; readonly version: string }, string> & { readonly missing?: 'git' };

/** How long a git asked about itself may take to answer. */
export const GIT_PROBE_MS = 5000;

/** Only an unprepared shell's spawn failure retries: installed Git failures and prepared launchers stay errors. */
const probeGitShell = async (shell: string, file: string, o: { readonly cwd: string; readonly env: Record<string, string>; readonly prepared: boolean }): ReturnType<typeof execOff> => {
  const run = process.platform === 'win32' ? { file, args: ['--version'] } : { file: shell, args: ['-lc', 'git --version && command -v git'] }, options = { cwd: o.cwd, env: o.env, timeout: GIT_PROBE_MS };
  const result = await tryCatch(() => execOff(run.file, run.args, options));
  if (result.ok) return result.value;
  if (o.prepared || process.platform === 'win32' || shell === '/bin/sh' || !('code' in result.error) || result.error.code !== 'ENOENT') throw result.error;
  return execOff('/bin/sh', run.args, options);
};

/** The same prepared environment as a worker, including login startup, without a model or an account.
 *  Doctor reports every failure; an absent Git alone does not veto a worker lease. */
export const workerGit = async (cwd: string): Promise<WorkerGitResult> => {
  const result = await tryCatch(async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'briefy-git-'));
    try {
      const prepared = await prepareWorkerShells(scratch), { shells } = prepared;
      const env = spawnEnv({ port: 0, jail: { scratch, ...prepared } });
      const file = await onPathAsync('git', { ...env, PATH: commandPath(env) });
      if (file === null) return null;
      const selected = shells === undefined ? [env['SHELL'] ?? '/bin/sh'] : ['bash', 'zsh'].map((name) => join(shells, name));
      let version = '';
      for (const shell of selected) {
        const ran = await probeGitShell(shell, file, { cwd, env, prepared: shells !== undefined });
        const lines = ran.stdout.trim().split('\n');
        if (process.platform !== 'win32' && lines.at(-1) !== file) throw new Error(`worker shell ${shell} resolves git to ${String(lines.at(-1))} instead of ${file}`);
        version = lines[0] ?? '';
      }
      return { file, version };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
  if (!result.ok) return err(`git unavailable to workers: ${saidBy(result.error).replace(/\s+/gu, ' ').trim()}`);
  return result.value === null ? { ...err('git unavailable to workers: git is not on the daemon PATH'), missing: 'git' } : ok(result.value);
};

/** What a Claude Code session marks the shells it opens with: `CLAUDECODE`, `CLAUDE_CODE_*` and the rest of `CLAUDE_*`
 *  (`CLAUDE_AGENT_SDK_VERSION` among them), and `AI_AGENT`. Not `CLAUDE_CONFIG_DIR`: a session only hands on the one
 *  you set, where your own CLI keeps its home, and the daemon reads it (`login-homes.ts claudeHome`, `sharedLogin`). */
const SESSION_MARK = /^(?:CLAUDECODE|AI_AGENT|CLAUDE_(?!CONFIG_DIR$).*)$/u;

/** `base` without a Claude Code session's marks, every other entry as it was — a copy, so `base` is not touched.
 *  **A daemon carries none of them** (S144, 2026-10-16): a client run in a terminal a session opened started daemons
 *  that `ps eww` showed carrying them, and each daemon handed them on to its update's successor, so a clean-env
 *  restart never cleared them. Not a worker's scrub: the SDK sets that env itself (`claude-code.ts cliEnv`). */
export const withoutSession = (base: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(base).filter(([name]) => !SESSION_MARK.test(name)));

/** Python's bytecode kept out of the checkout, by every process that may run the repo's Python — a check and the worker
 *  alike. A `__pycache__` is "uncommitted" to the gate that reads the tree next (measured, 2026-10-01: Homebrew's python
 *  3.14 under pytest left two `.pyc` files in a fresh repo; Apple's keeps its own elsewhere). Pytest's `.pytest_cache`
 *  ignores itself (its `.gitignore` is `*`), and turning that cache off is no answer: `pytest --lf` then exits 4,
 *  "unrecognized arguments" (measured, pytest 9.1). One spelling, so the runners cannot drift (R7). */
const NO_BYTECODE = { PYTHONDONTWRITEBYTECODE: '1' } as const;

/** **A check has no terminal** (row 41): it ran with the TERM of the terminal that started the daemon, and without the
 *  terminfo that terminal's app keeps for it — the scrub keeps no TERMINFO — so pytest's stderr said `No entry for
 *  terminal type "xterm-ghostty"` in a verdict's evidence (measured, pytest 9.1 under Ghostty). `dumb` is in every
 *  terminfo, and NO_COLOR keeps colour codes out of what a check says. A worker runs on a real terminal, and keeps its. */
const NO_TERMINAL = { TERM: 'dumb', NO_COLOR: '1' } as const;

/** **A check holds a capped heap and few threads** (S196): eslint held 650 MB beside four workers and took the owner's
 *  16 GB Mac to critical memory twice in an hour. Node's heap is capped unless the owner set a cap of their own, and
 *  each runner's pool — libuv's, vitest's, pytest-xdist's, Go's, Rayon's, OpenMP's, cargo's — runs `CHECKS.threads`. */
const THREADS = ['UV_THREADPOOL_SIZE', 'VITEST_MAX_WORKERS', 'PYTEST_XDIST_AUTO_NUM_WORKERS', 'GOMAXPROCS', 'RAYON_NUM_THREADS', 'OMP_NUM_THREADS', 'CARGO_BUILD_JOBS'] as const;
const HEAP = '--max-old-space-size';
const capped = (base: Record<string, string>): Record<string, string> => {
  const node = base['NODE_OPTIONS'] ?? '';
  return { NODE_OPTIONS: node.includes(HEAP) ? node : `${node} ${HEAP}=${String(CHECKS.heapMb)}`.trim(), ...Object.fromEntries(THREADS.map((name) => [name, String(CHECKS.threads)])) };
};

/** What every check runs with — the gate's, a room's quiet one, the row's progress watch, and detection asking whether
 *  a runner is here: the scrubbed environment, `CI` so no tool stops to ask, no bytecode in the checkout, no terminal,
 *  a capped heap and few threads. `alone`: the check has the machine to itself (`harness/check-lane.ts`), so its heap and
 *  its pools are what its own tools choose, as in your terminal. */
export const checkEnv = (alone = false): Record<string, string> => {
  const base = workerEnv();
  return { ...base, CI: '1', ...NO_BYTECODE, ...NO_TERMINAL, ...(alone ? {} : capped(base)) };
};

/** Names in `base` that a worker would have seen without the scrub — what E8 counts. */
export const leaked = (base: NodeJS.ProcessEnv): string[] => Object.keys(base).filter((k) => isSecret(k) && k in workerEnv(base));

/** A loopback port nothing holds right now, of Briefy's own range (`listenLocal`): bound, read, released. **One per worker
 *  spawn** (the owner's #74, 2026-09-16): the task's worker served its build on 5000, which macOS AirPlay holds,
 *  read AirTunes' 403 and failed three rounds on it. The port is the task's from its first leg — a rotation and a
 *  resume keep it (`pool.ts`) — and the brief says a server listens on `$PORT` (`harness/brief.ts`). */
export const freePort = async (): Promise<number> => {
  const probe = createServer();
  const port = await listenLocal(probe);
  await new Promise<void>((resolve) => { probe.close(() => { resolve(); }); });
  return port;
};

/** **Briefy's own loopback ports sit below every range an OS hands out for `listen(0)`** (task row 103, 2026-10-09):
 *  macOS gives 49152-65535 (`sysctl net.inet.ip.portrange`, read on the owner's Mac) and Linux 32768-60999 (the
 *  kernel's default). A daemon held twenty of them on 127.0.0.1; express's test server, on `[::]`, was given one of
 *  the same — on macOS the two binds stand side by side — and supertest, which calls 127.0.0.1, reached Briefy's door:
 *  express's own suite went red two runs in five, and a task's check failed a correct fix. A port from here is one
 *  no `listen(0)` is ever given. Kubernetes' NodePorts (30000-32767) are left alone too. */
const LOCAL = { first: 21256, last: 29999, tries: 64, probeMs: 250, hangUpMs: 5000 } as const;
/** **Briefy's doors** (scale step 2, the owner's 2026-10-22 choice: a reserved block): the first 256 of Briefy's own
 *  ports, kept for the listeners a jailed worker could misuse — the jail's proxies, each worker's own proxy port, the
 *  login forwarders and the jail's wall. A proxied jail is denied every port of the block but its own
 *  (`jail.ts sbNet`), and every other loopback port stays open to it as before: a CLI's own local server, a test's,
 *  a database. Seatbelt names a port at a time, never a range: 256 denies cost nothing at a start (12.1 ms vs 11.8 ms,
 *  measured 2026-10-22; the whole range, 9,000, cost 1.6 s). */
export const DOORS = doorRange(process.env);
/** Services that keep a port of their own in that range: Briefy never takes one, so their next start finds it free. */
const KNOWN = { syncthing: 22000, barrier: 24800, minecraft: 25565, minecraftRcon: 25575, steam: 27015, mongo: 27017, mongoShard: 27018, mongoConfig: 27019, rethink: 28015, mongoHttp: 28017, rethinkCluster: 29015 } as const;
const TAKEN: ReadonlySet<number> = new Set(Object.values(KNOWN));
/** One cursor a process, as the kernel keeps one, so two asks in a row never meet; a random start, so two daemons do
 *  not walk in step. */
type Range = { readonly first: number; readonly last: number };
/** A cursor through a range, as the kernel keeps one, so two asks in a row never meet; a random start, so two daemons
 *  do not walk in step. `tries`, how many ports an ask walks before it takes the kernel's pick. */
type Cursor = { readonly next: () => number; readonly tries: number };
const cursorOf = (range: Range, tries: number): Cursor => {
  let at = range.first + randomInt(range.last - range.first + 1);
  const next = (): number => {
    at = at >= range.last ? range.first : at + 1;
    return TAKEN.has(at) ? next() : at;
  };
  return { next, tries };
};
const LOCAL_WALK = cursorOf(LOCAL, LOCAL.tries);
/** Every door, not 64 of them: a daemon's doors stand side by side, and a door that began among them went past the
 *  block with ~190 free (10-29, ten queue rounds red on the jail test's "never another worker's door"). */
const DOOR_WALK = cursorOf(DOORS, DOORS.last - DOORS.first + 1);

/** Whether a port is one of Briefy's own (above) — a door kept from before them is traded for one. */
export const ownPort = (port: number): boolean => port >= PRODUCTION_DOORS.first && port <= LOCAL.last && !TAKEN.has(port);

/** Whether anything answers on 127.0.0.1 at `port`: what a bind cannot tell, since on macOS a bind beside a `[::]`
 *  holder succeeds and would take that holder's loopback callers (measured, row 103). Asked as a caller that says
 *  nothing and hangs up in turn — what it is told read, then a FIN, never a reset: a server with no error handler
 *  took a reset as an uncaught ECONNRESET (row 103's first test), and this way none did, on Node 24 or Bun 1.4. A
 *  trial bind on the wildcards would touch no one, but misses a `0.0.0.0` holder and listens on every interface,
 *  which macOS's firewall asks the person about. Slow to answer counts as busy. */
const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.on('error', () => { resolve(false); });
    socket.setTimeout(LOCAL.probeMs, () => {
      resolve(true);
      socket.destroy();
    });
    socket.once('connect', () => {
      resolve(true);
      socket.setTimeout(0);
      socket.resume();
      socket.end();
      // A server that never hangs up of its own is not kept talking to.
      setTimeout(() => { socket.destroy(); }, LOCAL.hangUpMs).unref();
    });
  });

/** `server` listening at `port` on `host`, or false where another holds the port; any other failure is thrown. The
 *  same server binds again after a refusal (measured on Node 24 and Bun 1.4, row 103), and a refusal leaves no
 *  listener on it: a full block of doors is walked again and again. */
const bindAt = (server: Server, port: number, host: string): Promise<boolean> =>
  new Promise((resolve, reject) => {
    const bound = (): void => {
      server.off('error', failed);
      resolve(true);
    };
    const failed = (e: NodeJS.ErrnoException): void => {
      server.off('listening', bound);
      if (e.code === 'EADDRINUSE') resolve(false);
      else reject(e);
    };
    server.once('error', failed);
    server.once('listening', bound);
    server.listen(port, host);
  });

/** `server` listening on a port of Briefy's own: the first nothing answers on and the kernel gives — or, every try
 *  taken, the kernel's own pick, as before row 103. The answer is the port. Every listener of the daemon's is made here.
 *  `again`, a port to take first where it is free: a listener made again where its callers were told it (scale step 2,
 *  `egress-link.ts`, the egress thread's work handed back to the daemon). */
export const listenLocal = async (server: Server, host = '127.0.0.1', again = 0): Promise<number> => {
  const port = await listenIn(LOCAL_WALK, server, host, again);
  if (port > 0) return port;
  await bindAt(server, 0, host);
  const at = server.address();
  return typeof at === 'object' && at !== null ? at.port : 0;
};

/** **A full block waits; it never falls back** (the goal of 2026-10-29): every one of the 256 doors LISTENed — this
 *  daemon's ~50 and nine orphaned daemons' ~28 each — and a door took the kernel's own port, which the jail leaves open
 *  to every worker, so each new door was another worker's to reach. A walk of the whole block finding none says once
 *  who holds it and walks again a second on; a door told before (`again`) is kept only inside. No door freed within
 *  `DOOR_GIVE_UP_MS`, or the owner's `stop` aborted, the listen is refused: thrown, for its caller to say or fail on. */
const DOOR_WAIT_MS = 1000;
const DOOR_GIVE_UP_MS = 30_000;
/** How many of this process's listeners wait on a full block now: the first to wait says it full, the last to get a
 *  door says it free, so one listener's door never frees a block another still waits on (task #2859 review). */
let waitingDoors = 0;

type DoorInventory = { readonly ports: ReadonlySet<number>; readonly holders: string };
const listenerPort = (line: string, pid: number): number => {
  const port = Number(/:(\d+)$/u.exec(line)?.[1]);
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(port) || port < DOORS.first || port > DOORS.last) throw new Error(`Invalid door listener: ${line}`);
  return port;
};
const doorInventoryOf = (stdout: string): DoorInventory => {
  const held = new Map<number, Set<number>>();
  const ports = new Set<number>();
  let pid = 0;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n')) {
      const port = listenerPort(line, pid);
      held.set(pid, (held.get(pid) ?? new Set<number>()).add(port));
      ports.add(port);
    }
  }
  if (stdout.trim() !== '' && ports.size === 0) throw new Error('Invalid door listener inventory');
  const named = [...held].sort(([, a], [, b]) => b.size - a.size).map(([p, heldPorts]) => `pid ${String(p)}${p === process.pid ? ' (this daemon)' : ''} ×${String(heldPorts.size)}`);
  return { ports, holders: named.length > 0 ? named.join(', ') : 'unread (lsof named none)' };
};
/** Reuse the holder inventory for allocation: occupied doors need neither trial binds nor TCP clients.
 *  Exit 1 without diagnostics means no matches (or partial matches); other failures use bounded probing. */
const doorInventory = (): Promise<DoorInventory> =>
  new Promise((resolve, reject) => {
    execFile('lsof', ['-nP', `-iTCP:${String(DOORS.first)}-${String(DOORS.last)}`, '-sTCP:LISTEN', '-Fpn'], { timeout: DOOR_WAIT_MS }, (error, stdout, stderr) => {
      if (error !== null && !(error.code === 1 && stderr.trim() === '')) {
        reject(new Error(`doors: listener inventory unread: ${error.message}`));
        return;
      }
      try {
        resolve(doorInventoryOf(stdout));
      } catch (e: unknown) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  });

const doorHolders = (): Promise<string> => doorInventory().then(({ holders }) => holders, (e: unknown) => `unread (${e instanceof Error ? e.message : String(e)})`);

/** Who walks the block for the daemon: its own listeners (the wall hook, the engine run in the daemon), the egress
 *  thread's (the proxy and the login forwarders, `egress-thread.ts`), which tells the daemon by message, and a start's
 *  look at it (`lookDoors`). */
export type DoorWalker = 'daemon' | 'egress thread' | 'look';
/** Who holds the block, by walker, while that walker finds it full: what a start waits on (`harness/gate.ts`). */
const fullFor = new Map<DoorWalker, string>();

/** **The daemon's word on the block**: `holders` as a walker finds it full, null as it gets a door again. The first to
 *  find it full says the one daemon line naming the holders by pid; it is free again only once every walker is. */
export const doorBlock = (walker: DoorWalker, holders: string | null): void => {
  const was = fullFor.size > 0;
  if (holders === null) fullFor.delete(walker);
  else fullFor.set(walker, holders);
  if (!was && holders !== null) log(`doors: all ${String(DOOR_WALK.tries)} of ${String(DOORS.first)}-${String(DOORS.last)} are taken, held by ${holders}; a door's start waits for one to free, never a port the jail leaves open to every worker`);
};

/** Who holds the block while it is full, else null: a start waits on it with these words on its row. */
export const doorsFull = (): string | null => fullFor.values().next().value ?? null;

/** When the block was last looked at, and the look under way. */
let lookedAt = -Infinity;
let looking: Promise<void> | null = null;

/** **A start looks at the block before it is admitted** (task #2859's review): a listener's word is said only while it
 *  waits, so a block no listener has walked yet, or one each gave up on, read free. A walk of it with a listener of its
 *  own, the door it finds let go at once, as `freePort` does for Briefy's other ports; what it finds is the `look`'s
 *  word. A look of the last `DOOR_WAIT_MS` stands, and the answer is null: no wait, so a start is admitted in the tick
 *  it asks. A look that cannot bind rejects, for its caller to say. */
export const lookDoors = (): Promise<void> | null => {
  if (looking !== null || Date.now() - lookedAt < DOOR_WAIT_MS) return looking;
  looking = (async () => {
    const probe = createServer();
    const port = await listenIn(DOOR_WALK, probe, '127.0.0.1', 0);
    if (port > 0) await new Promise<void>((resolve) => { probe.close(() => { resolve(); }); });
    doorBlock('look', port > 0 ? null : (fullFor.get('look') ?? (await doorHolders())));
    lookedAt = Date.now();
  })().finally(() => { looking = null; });
  return looking;
};

/** Where this process says its block filled or freed: the daemon's word, unless it is the egress thread's to tell. */
let sayBlock = (holders: string | null): void => { doorBlock('daemon', holders); };
/** The egress thread's own: its walks are told to the daemon (`egress-thread.ts`), whose word is the one a start reads. */
export const tellDoorBlock = (to: (holders: string | null) => void): void => { sayBlock = to; };

/** The same, on a port of Briefy's doors (`DOORS`), and only there: a full block waits for one to free, then is
 *  refused (above). */
export const listenDoor = (server: Server, host = '127.0.0.1', again = 0, stop?: AbortSignal): Promise<number> => waitDoor(server, host, again, { stop, refused: null });

/** **A refused door is walked again** (task #2859's review: a listener refused at `DOOR_GIVE_UP_MS` was left shut on port
 *  0 for good, or its rejection kept). `first` settles as `listenDoor` does — the port, or the refusal for its caller to
 *  say — and the walk goes on past a refusal: `bound` is the port a freed door gives, or the refusal `stop` ends it with. */
export const doorAgain = (server: Server, host = '127.0.0.1', again = 0, stop?: AbortSignal): { readonly first: Promise<number>; readonly bound: Promise<number> } => {
  let refuse: (e: Error) => void = () => undefined;
  const refused = new Promise<number>((_, reject) => { refuse = reject; });
  const bound = waitDoor(server, host, again, { stop, refused: refuse });
  return { first: Promise.race([bound, refused]), bound };
};

type DoorWait = { readonly stop: AbortSignal | undefined; readonly refused: ((e: Error) => void) | null };
const waitDoor = async (server: Server, host: string, again: number, { stop, refused }: DoorWait): Promise<number> => {
  let until = Date.now() + DOOR_GIVE_UP_MS;
  let port = await listenIn(DOOR_WALK, server, host, again >= DOORS.first && again <= DOORS.last ? again : 0);
  if (port > 0) return port;
  waitingDoors += 1;
  try {
    // Counted before the holders are read, so no other walker's door frees the block while they are.
    if (waitingDoors === 1) sayBlock(await doorHolders());
    while (port === 0) {
      until = refuseDoor(stop, until, refused);
      await new Promise<void>((resolve) => { setTimeout(resolve, DOOR_WAIT_MS).unref(); });
      port = await listenIn(DOOR_WALK, server, host, 0);
    }
    return port;
  } finally {
    waitingDoors -= 1;
    if (waitingDoors === 0) sayBlock(null);
  }
};

/** A wait its owner stopped, or one past `until`, is refused: thrown, naming which — or, where the walk goes on past a
 *  refusal (`refused`), told it once and walked on until its owner stops it. The answer is the wait's end now. */
const refuseDoor = (stop: AbortSignal | undefined, until: number, refused: ((e: Error) => void) | null): number => {
  if (stop?.aborted !== true && Date.now() < until) return until;
  const no = new Error(`doors: no door of ${String(DOORS.first)}-${String(DOORS.last)} was free ${refusedWhen(stop)}: refused, never a port the jail leaves open to every worker`);
  if (refused === null || stop?.aborted === true) throw no;
  refused(no);
  return Infinity;
};

const refusedWhen = (stop: AbortSignal | undefined): string => (stop?.aborted === true ? 'when its owner stopped waiting' : `within ${String(DOOR_GIVE_UP_MS)} ms`);

/** A door's listen refused where no caller waits on it (the egress's): said in the daemon's log, unless its owner
 *  stopped it, and the listener shut on port 0 — what a worker's call to it finds is nothing listening — until a door
 *  frees for it (`doorAgain`). */
export const doorRefused = (stop?: AbortSignal) => (e: unknown): number => {
  if (stop?.aborted !== true) log(e instanceof Error ? e.message : String(e));
  return 0;
};

/** Known holders are skipped before probing, including IPv6 holders beside which macOS allows an IPv4 bind.
 *  Without a readable inventory, remember answering doors across waiters and looks. Scan unseen doors once;
 *  revisit holders in rotating batches covering the block in half the give-up's retry walks. */
const DOOR_RETRY_SHARE = 2;
const unreadDoors = doorProbes(DOOR_WALK.tries, DOOR_GIVE_UP_MS / DOOR_WAIT_MS / DOOR_RETRY_SHARE);
const probesFor = async (walk: Cursor) => {
  const held = walk === DOOR_WALK ? await doorInventory().then(({ ports }) => ports, () => null) : undefined;
  const probe = walk === DOOR_WALK ? createServer() : null;
  const busy = async (port: number): Promise<boolean> => !(await trialBind(probe, port)) || answers(port);
  return { held, busy: held === null ? unreadDoors(busy) : busy };
};
const trialBind = async (probe: Server | null, port: number): Promise<boolean> => {
  if (probe === null) return true;
  if (!(await bindAt(probe, port, '127.0.0.1'))) return false;
  await new Promise<void>((resolve) => { probe.close(() => { resolve(); }); });
  return true;
};
const listenIn = async (walk: Cursor, server: Server, host: string, again: number): Promise<number> => {
  if (again > 0 && (await bindAt(server, again, host))) return again;
  const { held, busy } = await probesFor(walk);
  for (let i = 0; i < walk.tries; i += 1) {
    const port = walk.next();
    if (held?.has(port) === true) continue;
    if (await busy(port)) continue;
    if (await bindAt(server, port, host)) return port;
    if (held === null) break;
  }
  return 0;
};

/** The scrubbed environment with this worker's own port in it — what every process a worker starts reads — no bytecode
 *  in its checkout, and the jail's egress proxy, where its web traffic must go through one (`egress.ts`). A leg's mark,
 *  where the pool gave one, in place of its owner's: what the leg starts is ended with it (`owned.ts endLeg`). An open
 *  session starts from the environment of the terminal it was opened in. */
export const spawnEnv = (o: { readonly port: number; readonly environment?: TerminalEnvironment | undefined; readonly cwd?: string; readonly jail?: Pick<Jail, 'scratch' | 'goalFiles' | 'shells'> & Partial<Pick<Jail, 'backend'>>; readonly egress?: Readonly<Record<string, string>> | undefined; readonly leg?: string | undefined; readonly session?: string | undefined }): Record<string, string> => {
  // The prepared shells set the daemon's PATH, which is not the terminal's.
  const base = o.environment?.variables() ?? workerEnv(), shells = o.environment === undefined ? inWorkerShells(base, o.jail?.shells) : { [BORN]: '1' };
  return { ...base, PORT: String(o.port), ...NO_BYTECODE, ...o.egress, ...scratchEnv(o.jail ?? {}), ...shells, ...(o.leg === undefined ? {} : { [OWNER]: o.leg }), ...(o.session === undefined ? {} : { [OPENED]: o.session }) };
};
