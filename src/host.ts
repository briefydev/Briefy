// `briefy --host <machine>`: the client here, the daemon there (owner, 2026-10-02: Superset adds any machine as a host
// over ssh; this is Briefy's). The tasks, the jail, the worktrees and the logins stay on that machine; only the screen
// is here. One ssh master per client, in a folder `mkdtemp` makes 0700, and three steps:
//   1. `ssh <machine> briefy socket`: the first session makes the master (ControlMaster=auto, ControlPersist), so a
//      passphrase or a new host key is asked once, here, before the screen opens. There, `briefy socket` starts the
//      daemon where none answers, makes it fresh where it runs an older build (`freshen`, on its own machine), and
//      says where its socket is and which version it is, as one JSON line.
//   2. `ssh -O forward -L <folder>/briefy.sock:<its socket>`: that daemon's unix socket, here. StreamLocalBindMask
//      0177 makes it 0600; a unix socket listens on no network, and no TCP port is opened at either end.
//   3. the client connects to it as to a daemon of its own.
// The master goes with the client (`-O exit` as the process exits, every way out but -9) and on its own once nothing
// has used it for `SSH.persistS`: ControlPersist counts a live connection through the forward as use. ssh leaves its
// forwarded socket behind when it exits, so the folder goes too. (Each measured on OpenSSH 10.2p1, 2026-10-02.) Your
// ssh config is the whole of how the machine is reached — keys, agent, jump hosts; Briefy keeps no password, and no
// variable shaped like a secret (`isSecret`) is handed to ssh.
import { execFile, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { socketTooLong } from './core/paths.js';
import { attempt, err, ok, type Result } from './core/result.js';
import { KNOCK, STOPPED_ON_PURPOSE } from './core/stop-mark.js';
import { quoted } from './core/shell.js';
import { repos } from './engine/attach.js';
import { INSTALL_LINE, runningVersion } from './harness/install.js';
import { connect, type Client, type There } from './ui/client.js';
import type { Program } from './ui/handover.js';
import type { Wake } from './revive.js';
import { USAGE_EXIT } from './verbs.js';
import { isSecret } from './workers/env.js';
import { ownTemp } from './workers/own-temp.js';

/** The link's clocks. The first four are ssh options, set on the command line, which ssh reads before your config
 *  (ssh_config(5): "the first obtained value will be used"). */
const SSH = {
  persistS: 60, // ControlPersist: the master outlives the last connection through it by this much — a client killed with -9 leaks it no longer
  connectS: 10, // ConnectTimeout: a machine that has not answered in this long is not answering
  aliveS: 10, // ServerAliveInterval: a link silent this long is asked whether it is there…
  aliveCount: 3, // ServerAliveCountMax: …and after this many unanswered asks ssh ends it, the socket closes, and the client says so
  probeMs: 60_000, // `briefy socket` there: the daemon's own start gives up after 30 s (`cli.ts` CONNECT_ATTEMPTS)
  exitMs: 5_000, // `ssh -O exit` as the client leaves: a master that has not gone by then goes by ControlPersist
} as const;

/** What `briefy socket` says on that machine (`cli.ts showSocket`): one JSON line. */
const told = z.object({ socket: z.string(), version: z.string(), home: z.string(), note: z.string() });
type Told = z.infer<typeof told>;

/** `briefy` where the installer puts it (`scripts/install.sh`: ~/.local/bin), which the PATH of a session ssh opens
 *  with no terminal does not hold (measured on Debian 12: `bash: line 1: briefy: command not found`, exit 127). Run
 *  by `sh -c`, so the line means the same whatever shell the account logs in with. */
const ASK = `sh -c ${quoted('PATH="$PATH:$HOME/.local/bin"; exec briefy socket')}`;
/** The same asked by a window already open (`again`): a daemon stopped on purpose there is not started by it. */
const KNOCKS = `sh -c ${quoted(`PATH="$PATH:$HOME/.local/bin"; exec briefy socket ${KNOCK}`)}`;
/** How a link asks: with or without the questions ssh may put to you, and as a knock or as an opening. */
type Asking = { readonly ask: boolean; readonly knock?: true };
/** A terminal the far machine has no entry for is named as the one every machine knows: this one's own TERM went
 *  with `ssh -t`, and Debian 12 has no `xterm-ghostty` (measured: nano said "Error opening terminal: xterm-ghostty"). */
const TERM_KNOWN = 'if command -v infocmp >/dev/null 2>&1 && ! infocmp "$TERM" >/dev/null 2>&1; then TERM=xterm-256color; export TERM; fi;';
/** A program there, by a shell there. */
const RUN = `${TERM_KNOWN} exec "$@"`;
/** That machine's editor, read there by a shell there: its `$VISUAL`, its `$EDITOR`, else vi, else nano — and where
 *  it has none, exit 127, which the client says (`noEditorThere`); a minimal image has neither (measured: Debian 12's
 *  node image). */
const EDIT = `${TERM_KNOWN} e=\${VISUAL:-\${EDITOR:-}}; [ -n "$e" ] || e=$(command -v vi || command -v nano) || exit 127; exec $e "$@"`;
/** A shell there found no `briefy` to run. */
const NOT_FOUND = 127;
/** ssh itself failed — the connection, the key, the host key — rather than the command it ran. */
const SSH_FAILED = 255;
const SOCKET = 'briefy.sock';
const LOG = 'ssh.log';

/** A machine as ssh reads a destination: never an option (a leading `-`), never two words. */
export const targetProblem = (target: string): string =>
  target === '' || target.startsWith('-') || /[\s\p{Cc}]/u.test(target) ? `${JSON.stringify(target)} is not a machine ssh can reach — name it as ssh does: briefy --host user@machine, or a Host in ~/.ssh/config` : '';

/** This environment less everything shaped like a secret. `SSH_AUTH_SOCK` is how ssh reaches your agent — a path,
 *  never a key — so it stays. */
const sshEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([name]) => name === 'SSH_AUTH_SOCK' || !isSecret(name)));

/** Every ssh of one link: its master, the forward, a program handed this terminal. Set on the command line, which ssh
 *  reads before your config (ssh_config(5)). `ask: false` once the screen is open: nothing may prompt under it. */
const muxed = (dir: string, o: { readonly ask: boolean }): readonly string[] => [
  ...['-o', 'ControlMaster=auto', '-o', `ControlPath=${join(dir, 'ssh')}`, '-o', `ControlPersist=${String(SSH.persistS)}`],
  ...['-o', 'StreamLocalBindUnlink=yes', '-o', 'StreamLocalBindMask=0177', '-o', 'ExitOnForwardFailure=yes'],
  ...['-o', `ConnectTimeout=${String(SSH.connectS)}`, '-o', `ServerAliveInterval=${String(SSH.aliveS)}`, '-o', `ServerAliveCountMax=${String(SSH.aliveCount)}`],
  ...(o.ask ? [] : ['-o', 'BatchMode=yes']),
  // ssh's own words go to a file of the link's: never across the screen, and read back as the reason it failed.
  ...['-E', join(dir, LOG)],
];

type Ran = { readonly code: number | string; readonly out: string; readonly err: string };

const ssh = (args: readonly string[]): Promise<Ran> =>
  new Promise((resolve) => {
    execFile('ssh', [...args], { env: sshEnv(), timeout: SSH.probeMs }, (e, out, said) => {
      resolve({ code: e === null ? 0 : (e.code ?? 1), out, err: said });
    });
  });

/** Why ssh failed, in its own last line — one sentence each: "Permission denied (publickey).", "Could not resolve
 *  hostname …", "Host key verification failed." (measured). What this run said on stderr first: the log is the whole
 *  link's, and its last line may be an older outage's. */
const lastWords = async (dir: string, ran: Ran): Promise<string> => {
  const logged = (await readFile(join(dir, LOG), 'utf8').catch(() => '')).trim().split('\n').at(-1) ?? '';
  const said = [ran.err.trim().split('\n').at(-1) ?? '', logged].find((l) => l !== '') ?? `ssh exited ${String(ran.code)}`;
  return said.replace(/^ssh: /u, '');
};

/** Why `briefy socket` did not run there, by how it exited; null where it ran. */
const notRun = async (dir: string, target: string, ran: Ran): Promise<string | null> => {
  if (ran.code === 'ENOENT') return 'ssh is not installed on this machine';
  if (ran.code === SSH_FAILED) return lastWords(dir, ran);
  if (ran.code === NOT_FOUND) return `briefy is not installed on ${target} (not on the PATH ssh gets there, nor in ~/.local/bin) — install it there: ${INSTALL_LINE}`;
  if (ran.code === USAGE_EXIT) return `the briefy on ${target} is older than this one and has no \`briefy socket\` — update it there`;
  return null;
};

/** One version on both machines, or the sentence saying they differ: the build stamp (`freshen`) is a file's time,
 *  which two machines never share, so the version is what is compared across them. */
const versionProblem = (target: string, theirs: string): string => {
  const mine = runningVersion() ?? '';
  return theirs === mine ? '' : `${target} runs briefy ${theirs || 'of no version'} and this is ${mine || 'of no version'} — the two speak one protocol only when they match: update the older one`;
};

/** `briefy socket` there, through the master (made by this first session where there is none). */
const probe = async (dir: string, target: string, o: Asking): Promise<Result<Told, string>> => {
  const ran = await ssh([...muxed(dir, o), '-n', '--', target, o.knock === true ? KNOCKS : ASK]);
  const refused = await notRun(dir, target, ran);
  if (refused !== null) return err(refused);
  const line = ran.out.trim().split('\n').at(-1) ?? '';
  const json = attempt((): unknown => JSON.parse(line));
  const parsed = told.safeParse(json.ok ? json.value : null);
  const why = [ran.err.trim().split('\n').at(-1) ?? '', line].find((l) => l !== '') ?? `exit ${String(ran.code)}`;
  if (ran.code !== 0 || !parsed.success) return err(`briefy on ${target} did not answer: ${why}`);
  const problem = versionProblem(target, parsed.data.version);
  return problem === '' ? ok(parsed.data) : err(problem);
};

/** That daemon's socket, here. ssh reads `-L a:b` at the colon and expands no `~` at the far end (measured: "open
 *  failed"), so the far path must be absolute and colon-free. */
const forward = async (dir: string, target: string, far: string, o: { readonly ask: boolean }): Promise<Result<string, string>> => {
  const here = join(dir, SOCKET);
  if (!far.startsWith('/') || far.includes(':') || here.includes(':')) return err(`${far} cannot be forwarded: ssh needs an absolute path with no colon in it`);
  const ran = await ssh([...muxed(dir, o), '-O', 'forward', '-L', `${here}:${far}`, '--', target]);
  return ran.code === 0 ? ok(here) : err(`the daemon's socket could not be forwarded: ${await lastWords(dir, ran)}`);
};

const link = async (dir: string, target: string, o: Asking): Promise<Result<Told, string>> => {
  const said = await probe(dir, target, o);
  if (!said.ok) return said;
  const forwarded = await forward(dir, target, said.value.socket, o);
  return forwarded.ok ? said : forwarded;
};

/** The daemon through the link, proved by an answer: a forward whose far end has nothing listening still accepts
 *  here and closes at once (measured), so a socket that opened is not yet a daemon. */
const answering = async (socket: string): Promise<Result<Client, string>> => {
  const c = await connect(socket);
  if (!c.ok) return c;
  const s = await c.value.call('status');
  if (s.ok) return c;
  c.value.close();
  return err(s.error);
};

/** A program there, with this terminal: `ssh -t` over the link's master. `-q`: ssh's own "Shared connection to …
 *  closed." landed on the screen the client was about to take back (measured). */
const thereOf = (dir: string, target: string, home: string): There => {
  const over = (words: readonly string[]): Program => ({ command: 'ssh', args: [...muxed(dir, { ask: true }), '-q', '-t', '--', target, words.map(quoted).join(' ')] });
  return { target, home, run: (p) => over(['sh', '-c', RUN, 'sh', p.command, ...p.args]), edit: (args) => over(['sh', '-c', EDIT, 'sh', ...args]) };
};

type Host = {
  readonly there: There;
  /** What `briefy socket` said there: its home, and what `freshen` did to its daemon. */
  readonly told: Told;
  /** That daemon, through the link, answering. */
  readonly connect: () => Promise<Result<Client, string>>;
  /** The same once the link or the daemon went (`reconnect.ts`): the link made again without asking anything — the
   *  screen is open — and the daemon started again there. A failure is the sentence the client says. */
  readonly again: (o?: Wake) => Promise<Result<Client, string>>;
  /** The master told to go and the folder removed, now — what the process's exit does anyway, every way out but -9. */
  readonly close: () => void;
};

/** What ssh adds to its socket's path while it makes it: a dot and 16 characters. */
const SSH_ADDS = 17;
/** Whether both sockets of a link can have their paths in `dir`. */
export const hostFits = (dir: string): boolean => socketTooLong(join(dir, SOCKET)) === '' && socketTooLong(`${join(dir, 'ssh')}${'x'.repeat(SSH_ADDS)}`) === '';

/** The link to `target`, made — or why it could not be, in a sentence. */
export const openHost = async (target: string): Promise<Result<Host, string>> => {
  const bad = targetProblem(target);
  if (bad !== '') return err(bad);
  const dir = await ownTemp('host', { fits: hostFits });
  const socket = join(dir, SOCKET);
  const gone = (): void => {
    process.off('exit', gone);
    spawnSync('ssh', ['-o', `ControlPath=${join(dir, 'ssh')}`, '-O', 'exit', '--', target], { stdio: 'ignore', env: sshEnv(), timeout: SSH.exitMs });
    rmSync(dir, { recursive: true, force: true });
  };
  process.once('exit', gone);
  const long = socketTooLong(socket);
  const first = long === '' ? await link(dir, target, { ask: true }) : err(long);
  if (!first.ok) {
    gone();
    return first;
  }
  const again = async (o: Wake = {}): Promise<Result<Client, string>> => {
    const up = await answering(socket);
    if (up.ok) return up;
    // A knock starts no daemon that was stopped on purpose there; the window's own key asks with `now` (`engine/stopped.ts`).
    const made = await link(dir, target, { ask: false, ...(o.start === 'now' ? {} : { knock: true as const }) });
    if (!made.ok && made.error.includes(STOPPED_ON_PURPOSE)) return err(STOPPED_ON_PURPOSE);
    if (!made.ok) return err(`the link to ${target} is down: ${made.error} — reconnecting`);
    const back = await answering(socket);
    return back.ok ? back : err(`the link to ${target} is up and its daemon did not answer (${back.error}) — reconnecting`);
  };
  return ok({ there: thereOf(dir, target, first.value.home), told: first.value, connect: () => answering(socket), again, close: gone });
};

/** Where a session there opens: the project its daemon lists first — needs-you first, as its sidebar does — else its
 *  home. You are standing in no folder on that machine. */
export const folderThere = async (client: Client, home: string): Promise<string> => (await repos(client))[0]?.repo ?? home;
