// The jail (M11-A, plan §0c): the boundary a worker cannot argue with. A regex draws the card; this refuses the
// action. One profile per worktree, applied at the one spawn Briefy controls — so every adapter, and every child a
// vendor CLI starts beneath it, is confined by us and not by whichever vendor brought its own.
//
// Measured before it was designed (2026-08-29): a seatbelt profile rooted at a worktree refused 7 of 7 escapes and
// the confinement inherited through sh → node → sh. Two backends behind one interface — seatbelt on macOS,
// bubblewrap on Linux — and no backend means no worker: the jail fails closed. `BRIEFY_JAIL=off` is the one way
// to run unconfined, and it is said out loud at boot.
import { SERVICES } from './jail-services.js';
import { existsSync, lstatSync, readdirSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { WORKER } from '../core/budgets.js';
import { paths, toolHome } from '../core/paths.js';
import { err, ok, type Result } from '../core/result.js';
import { existing, foldersAbove, notLink, onDiskSoFar, placeOnDisk, real, realBeside, reals, selfMounts, under } from './jail-paths.js';
import { blankMounts, guardFolders, guardPinMounts, homeMounts, readyBlanks, readOnlyMounts, readOnlyParents, readOnlyRules, storeEnv } from './jail-guards.js';
export { real, realBeside, detectJailBackend };
import { BE_BUN } from '../core/runtime.js';
import { detectJailBackend, JAILED } from './jail-backend.js';
import { bridgeFor, egressBridgeFor, egressScript, insideScript, READY, type Bridge } from './forward.js';
import { CONTAINER_HOMES, containerPaths } from './jail-containers.js';
import { AGENT_HOMES } from './agent-homes.js'; import { NATIVE_PROFILES } from '../providers/login-homes.js';
import { pinnedDirs } from './daemon-git.js';
import { inScratch, jailTemps } from './scratch.js';
import { sbNet, sbString } from './jail-net.js';
import { closedInHome, ownedBy } from './jail-home.js';

export type JailBackend = 'seatbelt' | 'bwrap' | 'off';

/** Reviews guard the checkout and pinned git roots, never paths learned from the worker's mutable .git.
 *  Private vendor state and scratch stay outside these read-only roots. */
export const guardedForReview = ({ review, worktree }: { readonly review: boolean; readonly worktree: string }): readonly string[] => (review ? [worktree, ...Object.values(pinnedDirs(worktree) ?? {})] : []);

/** Who makes the model calls: the daemon (a raw worker's process needs no network) or the worker process itself
 *  (a vendor CLI carries its own API client, so port 443 has to stay open — and only that port). */
export type WorkerNetwork = 'daemon' | 'self';

/** `none`: nothing · `loopback`: a run task's own dev server · `https`: loopback and port 443 outbound. */
/** `proxied`: https only through the daemon's egress proxy on loopback (`egress.ts`) — the jail's one way out, by name. */
/** `local`: localhost and nothing past it, not even a name looked up — the repo's own checks (task row 102). */
export type Net = 'none' | 'local' | 'loopback' | 'https' | 'proxied';

export type JailSpec = {
  readonly backend: JailBackend;
  readonly worktree: string;
  /** Writable beyond the worktree: for a linked worktree, its own gitdir and the corner of the shared git store
   *  its own branches live in — never the whole store (`gitWritableOf`). */
  readonly writable: readonly string[];
  /** Where the checkout's git writes objects, and the shared store it reads behind them (`gitWritableOf`). */
  readonly store?: { readonly own: string; readonly shared: string };
  /** Chat commands keep this checkout read-only, with only ignored build folders writable. */
  readonly readOnly?: { readonly root: string; readonly writable: readonly string[] };
  readonly net: Net;
  /** The home whose secrets are hidden and whose vendor state directories stay writable. */
  readonly home: string;
  /** Paths a never-rule names (M11.2): denied here, so the rule holds on a worker that has no pre-tool hook. */
  readonly denied: readonly string[];
  /** Readable but never writable, last: the main repo's hooks, config, HEAD and index (R20 review, B2), and the
   *  tags, `packed-refs` and reflog a worker was found rewriting through the shared store (bugs ledger 1). */
  readonly guarded: readonly string[];
  /** This worker's own private vendor home (R20 review, B3) — the login seeded in, nothing shared. */
  readonly vendor: readonly string[];
  /** The loopback port a `run` task's server listens on (`env.ts freePort`). Under bubblewrap the worker's
   *  namespace has a loopback of its own, so the host's port is forwarded into it (T12, `forward.ts`); absent
   *  for a jail nothing serves out of — the verifier's, a checkout's, an eval's. */
  readonly port?: number;
  /** The daemon's egress proxy's port, for a `proxied` jail (`egress.ts`). Under bubblewrap the jail's network is a
   *  namespace of its own, so the proxy is carried into it over a socket (`forward.ts egressBridgeFor`); absent or 0,
   *  a proxied jail on Linux reaches nothing — it fails closed. Seatbelt needs none: the proxy is on its loopback. */
  readonly proxy?: number;
  /** **The doors a proxied jail may reach** (scale step 2): the ports of Briefy's reserved block (`env.ts DOORS`) left
   *  open to it — its own proxy port and the login forwarders — every other port of the block denied, so no worker
   *  reaches another's proxy port, whose password it could read (`ps`'s own call reads a process's environment). Every
   *  other loopback port stays open: a CLI's own local server, a test's, a database. Absent, the block is open too, as
   *  before (`scale.pinLocal` off). Seatbelt's alone: under bubblewrap the jail's loopback is its own. A check's jail
   *  names none, whatever its worker's does (`forChecks`). */
  readonly doors?: readonly number[];
  /** This lease's private temporary directory, also carried to the keeper and every wrapped command: the one place its
   *  local sockets may live. Bubblewrap isolates filesystem sockets by mounts, not its network namespace. */
  readonly scratch?: string;
  /** **The only temp places it writes**, in place of the system's temp folders whole (`scratchDirs`): a typed chat line's
   *  turn folder and what the turn made (`harness/turn-scratch.ts`), so a program written on the line cannot empty
   *  other programs' temp files (the review of #574). */
  readonly temps?: readonly string[];
  /** Prepared shell launchers, guarded before any CLI can execute them outside the jail. */
  readonly shells?: string;
  /** Its goal's files folder (`scratch.ts goalFilesFor`), named in the worker's environment; open as `writable` is.
   *  `cache`: where tool build caches go without a `scratch` — a writable temp folder (`scratch.ts scratchEnv`). */
  readonly goalFiles?: string; readonly cache?: string;
  /** A home closed to reads but these and the worktree, for a process that reads nothing of it but its own program:
   *  a site module on bun, which has no permission model — the jail alone kept it off the secrets it names, and a
   *  module read any other file of the home (the suite under bun, 2026-09-26). Absent for every other jail. */
  readonly closed?: readonly string[];
  /** Folders of the developer's own a room reads though they lie in a hidden one, and never writes: your own CLI's
   *  memory for the repo (task row 52), on either backend (task row 53). Absent for every other jail. */
  readonly shared?: readonly string[];
  /** **The kept folders a reviewer is handed** (`harness/kept-shown.ts keptFoldersFor`), among `shared`: the jail opens them
   *  to read there, and the reviewer's cards read a look into them as no reach past its checkout (`describe.ts`). Absent
   *  for every other jail: no worker is handed any. */
  readonly shown?: readonly string[];
  /** **A CLI that runs outside the jail** (task row 106): its own home (`vendor`) read and never written by the commands it
   *  runs and by its own file tools — a command that rewrote the CLI's settings would take the next one out of the jail,
   *  since their `env` can name another prefix — but for these folders in it: its hooks' answers, its plans. */
  readonly cliOutside?: { readonly open: readonly string[] };
  /** **Where the daemon answers this jail's hooks** (task row 116, `hooks.ts answersOf`): read, never written — a folder
   *  under Briefy's home, so nothing above it is the jail's to move either. On Linux it is a mount of its own, in a mount
   *  of its own: Briefy's home is a writable tmpfs there, and a folder in one can be renamed with what it holds. */
  readonly answers?: string;
  /** **Folders written in but never moved, removed or replaced** (task row 119): those from a room's home down to its
   *  CLI's held hook files (`held-hooks.ts`). A process of the jail makes and changes what lies in them; the folder itself
   *  stays where the CLI reads it. Seatbelt denies writes to the folder's own path, last; bubblewrap makes each a mount. */
  readonly pinned?: readonly string[];
  /** **Guarded paths bubblewrap holds by an empty read-only folder while they are not there** (task row 124,
   *  `jail-guards.ts`): a room's CLI's say in the checkout, where that CLI reads an empty folder there as nothing. Seatbelt
   *  needs none: its rule on a guarded path holds one made later. */
  readonly blanks?: readonly string[];
};

/** A command to spawn instead of the one asked for. */
export type Jailed = { readonly file: string; readonly args: readonly string[] };

export type Jail = {
  readonly scratch?: string;
  readonly shells?: string;
  /** The goal's files folder this worker hands on in (`scratch.ts GOAL_FILES`), writable like its worktree. */
  readonly goalFiles?: string;
  /** The kept folders a reviewer is handed (`JailSpec.shown`), as its cards read them. */
  readonly shown?: readonly string[];
  readonly backend: JailBackend;
  readonly net: Net;
  /** The port carried into the worker's namespace, or null where the host's loopback is the worker's too. */
  readonly bridge: Bridge | null;
  /** A command, wrapped: what to spawn instead of it. */
  readonly wrap: (file: string, args: readonly string[]) => Jailed;
  /** The worker's own process, wrapped: the one that holds the namespace a `run` task's server lives in, so on
   *  Linux the forward into it starts with the process — the background job of its shell — and dies with it
   *  (T12). A command a worker runs (`wrap`) holds no namespace of its own past its exit and starts none. */
  readonly wrapWorker: (file: string, args: readonly string[]) => Jailed;
  /** The command, wrapped, for a process that will run on the calling shell's own terminal (M17 17.2): the jail
   *  admits that one tty and no other — a worker on a pseudo-terminal must size and read its own, and must not
   *  reach the developer's other windows (R20 review). Learned at spawn, so the wrapper is a shell line. */
  readonly wrapOnTty: (file: string, args: readonly string[]) => Jailed;
  /** **The same boundary for the repo's own checks, at `local`** (task row 102): a test suite serves itself on 127.0.0.1,
   *  and a seatbelt `none` has no loopback — `listen` got EPERM, node:test waited on it to the 300 s limit, and a goal
   *  whose 35 tests pass in 1 s was failed twice (2026-10-09). Every check, whoever the worker: localhost, `localhost` by
   *  name (macOS answers it without the resolver, measured), no internet and no name looked up past the machine — the
   *  worker's code runs here unread, and a lookup is a way out. **So is a door** (2026-11-24): on macOS the worker's own
   *  proxy port and the login forwarders stayed open to its checks, and the proxy carries a caller with no password to
   *  every host on its list. A check's jail names no door, with `scale.pinLocal` off too, where the worker's whole block
   *  is open. The worker keeps its own `net` and `doors`. */
  readonly forChecks: () => Jail;
  /** **The same lines, asked of one path** (task row 106): what a process of the jail may read and write, for a program
   *  that runs outside it and keeps its commands inside — Claude Code's own file and web tools run in its own process. */
  readonly rules: JailRules;
  /** **The same jail for a CLI that runs outside it** (task row 106): its home read-only to its commands and its tools
   *  but for the folders `open` names in it (`cliOutside`) — the jail its commands' prefix enters, the rules its file tools
   *  are held to. The CLI itself is spawned through `outside`. */
  readonly forCli: (open: readonly string[]) => Jail;
};

/** What the jail lets a path be: read, written. */
export type JailRules = { readonly reads: (path: string) => boolean; readonly writes: (path: string) => boolean; /** A search from `path` down meets nothing closed. */ readonly searches: (path: string) => boolean };

/** A jail before `jailFor` gives it its scheduler step and its checks' twin. */
type Confined = Omit<Jail, 'forChecks' | 'rules' | 'forCli'>;

const SEATBELT = '/usr/bin/sandbox-exec';
/** **git's own upkeep is off in the jail** (the third walk, 2026-11-28: a commit in a driven room printed "fatal: unable
 *  to write new packed-refs … Operation not permitted" and "error: task 'pack-refs' failed"). After a commit git runs its
 *  automatic maintenance, which packs the refs of the shared repo — outside what the jail lets a work folder write. Off
 *  for every confined process by git's runtime config pairs (`git help git`, GIT_CONFIG_COUNT / GIT_CONFIG_KEY_<n> /
 *  GIT_CONFIG_VALUE_<n>, "added to the process's runtime configuration"): `gc.auto=0` turns `git gc --auto` off and
 *  `maintenance.auto=false` keeps commands from running `git maintenance run --auto` (`git help config`), and
 *  `repack.updateServerInfo=false` keeps a repack from rewriting the repo's dumb-HTTP indexes. Briefy's own git, outside
 *  the jail, keeps them. */
/** git's runtime config variables inside the jail: the upkeep off, then `extra`, in one count, since the wrapper's own
 *  variables replace any the run carried. */
const gitEnv = (extra: readonly (readonly [string, string])[] = []): readonly (readonly [string, string])[] => [['gc.auto', '0'], ['maintenance.auto', 'false'], ['repack.updateServerInfo', 'false'], ...extra].flatMap(([key, value], n, all): (readonly [string, string])[] => [...(n === 0 ? [['GIT_CONFIG_COUNT', String(all.length)] as const] : []), [`GIT_CONFIG_KEY_${String(n)}`, key], [`GIT_CONFIG_VALUE_${String(n)}`, value]]);
/** The jail's mark on what it runs (`jail-backend.ts JAILED`): sandbox-exec passes no variable, so env(1) sets it inside,
 *  with git's variables. */
const marked = (store?: JailSpec['store'], git?: readonly (readonly [string, string])[]): readonly string[] => ['/usr/bin/env', `${JAILED}=seatbelt`, ...[...gitEnv(git), ...storeEnv(store)].map(([name, value]) => `${name}=${value}`)];
/** bubblewrap's own session for the confined process: no controlling terminal, so nothing it runs can type into one. */
const NEW_SESSION = '--new-session';
/** Stands in the profile for the worker's own tty until the wrapper learns it (`tty(1)`) and writes it in. */
const TTY_MARK = '/dev/__briefy_tty__';
/** Reaching the process's own controlling terminal by name: the same tty, under the name every process has for it. */
const OWN_TTY = '/dev/tty';

/** Never readable by a worker, whatever the home's allow-list opens (`jail-home.ts`), and whether there yet or not: a
 *  login, a key, a token, a shell rc that exports one — the vendor CLIs' shared
 *  state too (a worker got its own private copy of the login; the other vendor's it must never see) — and
 *  Briefy's own home, where the store and the socket live (a worker that can open the daemon's socket can drive
 *  the daemon). The R20 review read `~/.codex/auth.json` and a planted key in `~/.zshrc` from inside.
 *  On macOS the login keychain too: `security` and git's keychain helper hand its items to any process of the
 *  developer's without a prompt — a jailed shell read the vendor login out of it (2026-09-25). The client reads
 *  the file itself, so the file is what is denied; the services TLS verification asks stay open, and a vendor CLI
 *  that finds no keychain keeps its login in its private home instead. Linux's keyring files likewise. */
const SECRET_DIRS: readonly string[] = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.config/gh', '.config/gcloud', ...AGENT_HOMES, '.gem', '.terraform.d', '.cache/pre-commit', 'Library/Keychains', '.local/share/keyrings', NATIVE_PROFILES, ...CONTAINER_HOMES];
/** `.config/git/credentials` is git's second credential store (`git help credential-store`), beside `.git-credentials`;
 *  the rest of `.config/git` — its config and ignore file — stays readable to the worker's own git. */
const SECRET_FILES: readonly string[] = ['.netrc', '.npmrc', '.pypirc', '.git-credentials', '.config/git/credentials', '.cargo/credentials.toml', '.cargo/credentials', '.zshrc', '.bashrc', '.bash_profile', '.profile', '.zprofile', '.claude.json'];
/** Where the secrets above are: under the home, and — where `XDG_CONFIG_HOME` names another folder — the `.config`
 *  ones under it too. git reads `$XDG_CONFIG_HOME/git/credentials` (`git help credential-store`) and gh its
 *  `$XDG_CONFIG_HOME/gh` (`gh help environment`), so a login moved there was readable to every worker. Read off the
 *  daemon's own environment, which is the developer's; unset, relative or the default adds nothing. `GH_CONFIG_DIR`
 *  names gh's folder outright, ahead of both (`gh help environment`), so where it is absolute — and not the home or the root — that folder is hidden too.
 *  And every dot entry of the home the allow-list leaves closed (`jail-home.ts`), but Briefy's own home, which has lines of
 *  its own, and one that is or holds a path the jail names as its own (`ownedBy`): a checkout in `~/.dotfiles` stays open. */
const secretsOf = (home: string, owned: readonly string[] = []): readonly string[] => {
  const named = [...SECRET_DIRS, ...SECRET_FILES], moved = process.env['XDG_CONFIG_HOME'] ?? '', gh = process.env['GH_CONFIG_DIR'] ?? '';
  return [...new Set([...under(home, named), ...(isAbsolute(moved) && resolve(moved) !== join(home, '.config') ? named.filter((n) => n.startsWith('.config/')).map((n) => join(moved, n.slice('.config/'.length))) : []), ...(isAbsolute(gh) && ![home, '/'].includes(resolve(gh)) ? [resolve(gh)] : []), ...closedInHome(home, [paths.home, ...owned])])];
};
/** Writable under home: the package managers' caches — a worker that cannot write its npm cache cannot run the
 *  repo's own checks. Not `~/.cache` wholesale: pre-commit's cache there runs unjailed at the developer's next
 *  commit (R20 review). Not `~/.bun` or `~/.yarn`: a program put in their `bin` runs outside the jail at the person's
 *  next command; bun's and yarn's caches go to the tool home (`scratch.ts toolHomeEnv`). */
const VENDOR_DIRS: readonly string[] = ['.npm', '.local/share/pnpm'];
/** Briefy's tool home, opened as the worktree is (it lies in Briefy's own home, closed to every jail), wherever the
 *  package managers' caches are: a jail given its own `temps` (a typed chat line's) has neither. */
const toolHomeOf = (s: Pick<JailSpec, 'temps'>): readonly string[] => (s.temps === undefined ? existing([toolHome()]) : []);
/** Scratch every process needs; the platform's own tmp roots and whatever TMPDIR resolves to. */
const TMP = '/tmp', TMP_DIRS: readonly string[] = [TMP, '/private/tmp', '/private/var/folders', '/var/folders'];
/** The scratch a worker writes freely, as the jail opens it: the card (`describe.ts`) reads this one list, so a log
 *  in `/tmp` is never "OUTSIDE" what the jail itself keeps writable. */
export const scratchDirs = (): readonly string[] => [...existing(TMP_DIRS), tmpdir()];

/** What a worker may reach on the network, from who makes its model calls and what the task is for. */
export const netFor = (network: WorkerNetwork, mode: string): Net => (network === 'self' ? 'https' : mode === 'run' ? 'loopback' : 'none');

/** Whether the jail keeps a path from every worker — a login, a key, a token under the home, and Briefy's own home
 *  but for its worktrees, each its own worker's to read, and what the person dropped — by the path it really has, so a link to one is one. What
 *  the daemon reads into a page for a goal (a file uploaded, dropped, pasted: `browser/hand-run.ts`) keeps to the
 *  same line: it never reads for a caller what no worker may. */
export const keptFromWorkers = (path: string, home: string = homedir()): boolean => secretPlace(path, home) || ownHome(path);
/** `path` is one of `dirs` or under one. A file not made yet is placed by the folders it would be in: a home under /tmp
 *  is /private/tmp's on macOS. */
const liesIn = (path: string, dirs: readonly string[]): boolean => {
  const at = onDiskSoFar(path);
  return dirs.map(onDiskSoFar).some((dir) => at === dir || at.startsWith(`${dir}${sep}`));
};
/** A login, a key, a token or a shell rc under the home (`secretsOf`): the half of `keptFromWorkers` that is a secret. */
export const secretPlace = (path: string, home: string = homedir()): boolean => liesIn(path, secretsOf(home));
/** Briefy's own home but for its worktrees, the goals' files and what the person dropped: its settings and records. */
export const ownHome = (path: string): boolean => liesIn(path, [paths.home]) && !liesIn(path, [paths.worktrees, paths.goalFiles, ...dropsIn()]);

/** **Briefy's own home, read-only to one command of the chat's** (the owner, 2026-12-16: a card for every `ls` and
 *  `sqlite3 -readonly` of its own records, on full-auto). A line that names a place in that home runs as the person in
 *  everything else, with the home closed to writes by the system itself: a look passes, and a change is refused whatever
 *  the line's words are — `>>`, `sqlite3 … update`, a script. What `ownHome` leaves out stays open. Seatbelt only, where
 *  it was run and read (macOS, a live WAL database); anywhere else there is no wall, and the caller asks first. */
export const ownHomeWall = (git: readonly (readonly [string, string])[] = []): Result<Jail, string> => {
  const backend = detectJailBackend();
  if (!backend.ok || backend.value !== 'seatbelt') return err('this machine has nothing to keep Briefy’s own folder read-only with');
  const open = reals(existing([paths.worktrees, paths.goalFiles, ...dropsIn()]));
  const profile = ['(version 1)', '(allow default)', `(deny file-write* ${subpaths([real(paths.home)])})`, ...(open.length === 0 ? [] : [`(allow file-write* ${subpaths(open)})`])].join('\n');
  const wrap = (file: string, args: readonly string[]): Jailed => ({ file: SEATBELT, args: ['-p', profile, ...marked(undefined, git), file, ...args] });
  return ok({ ...unjailed(), wrap, wrapWorker: wrap, wrapOnTty: wrap });
};

/** Briefy's own logs, the one thing of its home a chat may be asked to read: the rest holds logins, keys and tokens. */
export const ownLog = (path: string): boolean => {
  const at = onDiskSoFar(path);
  return dirname(at) === onDiskSoFar(paths.home) && at.endsWith('.log');
};

/** Every entry a directory already holds, bound read-only over itself: what an opened directory keeps. A symlink
 *  is left alone — bwrap would mount its target over it — and there are none in a git store. An entry gone between
 *  the listing and its look — a lock git just let go — is left out, not a crash of the spawn (CI, ubuntu). */
const covers = (dir: string): readonly string[] =>
  readdirSync(dir)
    .map((name) => join(dir, name))
    .filter((p) => lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() === false)
    .flatMap((p) => ['--ro-bind', p, p]);

const subpaths = (dirs: readonly string[]): string => dirs.map((d) => `(subpath ${sbString(d)})`).join(' ');

/** The seatbelt profile (macOS). Later rules win: everything readable, Briefy's own home denied, the worktree
 *  allowed on top of that (it lives under that home) — and the developer's secrets denied last, so no writable
 *  path ever re-opens them. The one corner of them opened after is a folder a room shares (`sharedOf`), which
 *  holds no secret of its own. */
/** The paths a jail draws its lines by: the secrets hidden (as written, and as the disk has them), the worker's own paths, and
 *  the scratch every process writes — the profile's and `jailRules`' alike. */
const linesOf = (s: JailSpec): { readonly hidden: readonly string[]; readonly secrets: readonly string[]; readonly own: readonly string[]; readonly kept: readonly string[]; readonly scratch: readonly string[] } => {
  const hidden = [...secretsOf(s.home, ownedBy(s)), paths.toolOwners, ...s.denied];
  // A CLI outside the jail keeps its home to read, and only the folders it names in it to write (`cliOutside`).
  const homes = s.cliOutside === undefined ? { own: s.vendor, kept: [] } : { own: s.cliOutside.open, kept: s.vendor };
  return { hidden, secrets: reals(hidden), own: [s.worktree, ...s.writable, ...homes.own, ...toolHomeOf(s)].map(realBeside), kept: [...homes.kept, ...answersIn(s), ...dropsIn()].map(realBeside), scratch: reals([...(s.temps ?? scratchDirs()), '/dev', ...jailTemps(s, () => existing(under(s.home, VENDOR_DIRS))).vendor]) };
};

/** **What the person dropped or pasted, read by every worker and written by none** (`ui/drop.ts`, a phone's picture): kept in
 *  Briefy's home, which is closed, so a worker asked to look at a screenshot could not open it (2026-12-13). Read as it
 *  stands at the spawn: one dropped later lands in the same folder. */
const dropsIn = (): readonly string[] => [join(paths.home, 'drops')];
/** The daemon's answers to this jail's hooks, where it has any: read like a kept home, and never written (task row 116). */
const answersIn = (s: JailSpec): readonly string[] => (s.answers === undefined ? [] : [s.answers]);
/** What a process of the jail never writes: the guarded paths, and the answers. */
const neverWritten = (s: JailSpec): readonly string[] => reals([...s.guarded, ...answersIn(s)]);
/** The pinned folders, as the disk has them: a room's held homes' (`JailSpec.pinned`), and every folder a guarded path lies
 *  in under a writable root (`jail-guards.ts`, task row 124). */
const pinnedIn = (s: JailSpec): readonly string[] => [...reals(s.pinned ?? []), ...guardFolders(s), ...readOnlyParents(s)];

export const seatbeltProfile = (s: JailSpec): string => {
  const { hidden, secrets, own, kept, scratch } = linesOf(s);
  const sockets = s.scratch === undefined ? [] : [s.scratch].filter(notLink).map(realBeside);
  return [
    '(version 1)',
    '(deny default)',
    // A signal to any process was allowed: a worker could kill the daemon (R20 review). Its own tree only.
    '(allow process-exec* process-fork sysctl-read ipc-posix-shm)',
    // The system services a jailed process may reach, and no other (`SERVICES`).
    `(allow mach-lookup ${SERVICES.map((name) => `(global-name ${sbString(name)})`).join(' ')})`,
    '(allow signal (target same-sandbox))',
    // A worker's real terminal (M17 17.2): the program sizes and reads its own tty with ioctls, and only its own —
    // `wrapOnTty` writes the name in. Every other tty the developer owns stays as it was (R20 review: an ioctl
    // allowance on all of /dev let a worker resize and lock the developer's other windows).
    `(allow file-ioctl (literal ${sbString(TTY_MARK)}) (literal ${sbString(OWN_TTY)}))`,
    '(allow file-read*)',
    // Briefy's home is unreadable — the store, the socket, the config — but a worktree lives under it, and a
    // process resolving that path lstat()s every ancestor (E9 found it): metadata stays readable, data does not.
    `(deny file-read* ${subpaths([real(paths.home)])})`,
    `(allow file-read-metadata ${subpaths([real(paths.home)])})`,
    ...(s.closed === undefined ? [] : [`(deny file-read* ${subpaths([real(s.home)])})`, `(allow file-read-metadata ${subpaths([real(s.home)])})`, `(allow file-read* ${subpaths(reals(s.closed))})`]),
    `(allow file-write* ${subpaths(scratch)})`,
    // Even where BRIEFY_HOME is under /tmp, another task's private state is never shared scratch.
    `(deny file-write* ${subpaths([real(paths.home)])})`,
    ...(kept.length === 0 ? [] : [`(allow file-read* ${subpaths(kept)})`]),
    `(allow file-read* file-write* ${subpaths(own)})`,
    `(deny file-read* file-write* ${subpaths(secrets)})`,
    // A folder of yours a room shares lies inside a hidden one (`sharedRules`), so it is opened after them.
    ...sharedRules(sharedOf(s, hidden, secrets)),
    // A turn capability is never a shared memory folder, even if an ancestor or the folder itself was granted.
    `(deny file-read* file-write* ${subpaths([real(paths.toolOwners)])})`,
    // Readable, never writable, last: the main repo's hooks, config, HEAD, index — a hook written here runs
    // unjailed at the developer's next commit (R20 review, B2) — and the developer's own tags, `packed-refs` and
    // reflog, which stayed writable through the shared store until 2026-09-05 (bugs ledger 1).
    ...(neverWritten(s).length === 0 ? [] : [`(deny file-write* ${subpaths(neverWritten(s))})`]),
    ...readOnlyRules(s),
    // A pinned folder's own path, never what is in it: a rename, a removal or a link in its place is a write to the folder.
    ...(pinnedIn(s).length === 0 ? [] : [`(deny file-write* ${pinnedIn(s).map((d) => `(literal ${sbString(d)})`).join(' ')})`]),
    ...sbNet(s.net, s.doors),
    ...sockets.flatMap((d) => [`(allow network-bind network-inbound (local unix-socket (subpath ${sbString(d)})))`, `(allow network-outbound (remote unix-socket (subpath ${sbString(d)})))`]),
    // Last, so no socket opened above reaches one: a container daemon's socket, and its clients (`jail-containers.ts`).
    ...containerRules(containerPaths(real, s.home)),
  ].join('\n');
};

const literals = (paths: readonly string[]): string => paths.map((p) => `(literal ${sbString(p)})`).join(' ');

/** **A folder of yours a room shares** (task row 52), resolved beside itself as every root a worker writes is — and
 *  only one that holds nothing hidden: a folder holding a secret, Briefy's home or the home itself would open it whole.
 *  Asked of each path as written and as resolved, so no spelling of one hides that it holds the other. */
const sharedOf = (s: JailSpec, hidden: readonly string[], secrets: readonly string[]): readonly string[] => {
  // Nothing to ask for a jail that shares nothing — every worker's: each path resolved is a call to the disk, and asking
  // these of every spawn made each profile a third slower (0.7 s to 1.0 s here, 2026-10-03).
  if (s.shared === undefined || s.shared.length === 0) return [];
  const kept = [...hidden, ...secrets, ...[paths.home, s.home].flatMap((k) => [k, real(k)])];
  const holds = (d: string): boolean => kept.some((k) => k === d || k.startsWith(d.endsWith(sep) ? d : `${d}${sep}`));
  return (s.shared ?? []).filter((d) => !holds(d) && !holds(realBeside(d))).map(realBeside);
};

/** No jail, no lines: `BRIEFY_JAIL=off`, and the developer's own shell. */
const OPEN: JailRules = { reads: () => true, writes: () => true, searches: () => true };

/** **The profile's own lines, asked of one path** (task row 106): the order `seatbeltProfile` writes them in — Briefy's
 *  home closed but its own worktrees and homes, the worker's own paths and the scratch written, the secrets closed last
 *  and the folder a room shares opened after them, the guarded paths never written — read on the path as the disk has it,
 *  so a link to a secret is the secret. Bubblewrap draws the same lines by mounts. */
export const jailRules = (s: JailSpec): JailRules => {
  const { hidden, secrets, own, kept, scratch } = linesOf(s);
  const shared = sharedOf(s, hidden, secrets);
  const briefy = real(paths.home);
  const closedTo = s.closed === undefined ? null : reals(s.closed);
  const guarded = neverWritten(s);
  const readOnly = s.readOnly === undefined ? null : { root: real(s.readOnly.root), writable: s.readOnly.writable.map(realBeside) };
  const pinned = new Set(pinnedIn(s));
  const inside = (at: string, dirs: readonly string[]): boolean => dirs.some((d) => at === d || at.startsWith(d.endsWith(sep) ? d : `${d}${sep}`));
  const owners = [real(paths.toolOwners)];
  const secret = (at: string): boolean => inside(at, owners) || (inside(at, secrets) && !inside(at, shared));
  const reads = (path: string): boolean => {
    const { at, through } = placeOnDisk(path);
    if ([at, ...through].some(secret)) return false;
    if (inside(at, own) || inside(at, kept) || inside(at, shared)) return true;
    if (closedTo !== null && inside(at, [real(s.home)]) && !inside(at, closedTo)) return false;
    return !inside(at, [briefy]);
  };
  const writes = (path: string): boolean => {
    const { at, through } = placeOnDisk(path);
    const checkout = readOnly === null || !inside(at, [readOnly.root]) || (inside(at, readOnly.writable) && !readOnly.writable.includes(at));
    return checkout && (inside(at, own) || (inside(at, scratch) && !inside(at, [briefy]))) && [at, ...through].every((p) => !inside(p, secrets) && !inside(p, guarded) && !pinned.has(p));
  };
  // A search from a folder reads every file under it: one that holds a secret, or Briefy's home, is closed to it whole.
  const closedBelow = [...secrets.filter((d) => !inside(d, shared)), briefy];
  const searches = (path: string): boolean => {
    const at = onDiskSoFar(path);
    return reads(at) && !closedBelow.some((d) => d !== at && inside(d, [at]) && !inside(d, own));
  };
  return { reads, writes, searches };
};

/** **Read though it lies in a hidden folder, and never written** (your word, 2026-10-03): your own CLI, outside any
 *  jail, loads that folder as your own memory, so a note a room wrote there — one a repo's file fooled it into — would
 *  stand as yours in every session you open on the repo (R20 review). The secrets' denial keeps every write closed;
 *  only reads are opened, after it. Measured on the CLI 2.1.287: your notes reach the room, and a note it tries to save
 *  there is refused, "permission denied", with the session going on. */
/** **A shared folder, and the metadata of the folders above it**: node's loader `lstat`s each (a deck build requiring an
 *  agent skill's script failed on `lstat ~/.claude`, the matrix walk of 2026-11-30); nothing there is listed or read. */
const sharedRules = (dirs: readonly string[]): readonly string[] => dirs.flatMap((d) => [`(allow file-read* ${subpaths([d])})`, ...foldersAbove(d).map((up) => `(allow file-read-metadata (literal ${sbString(up)}))`)]);

/** Pinned folders (`JailSpec.pinned`) as bubblewrap can hold them: each one there a mount of itself, parents first — a
 *  mount is never renamed or removed, and what lies in it is written as before. Never over a home the jail reads alone. */
const pinnedMounts = (s: JailSpec): readonly string[] =>
  s.cliOutside !== undefined ? [] : selfMounts(existing(s.pinned ?? []).filter(notLink).map(realBeside));

/** A container runtime refused by name: its sockets neither reached nor read, its clients not run. */
const containerRules = (c: ReturnType<typeof containerPaths>): readonly string[] => [
  `(deny network-outbound ${c.sockets.map((p) => `(remote unix-socket (path-literal ${sbString(p)}))`).join(' ')})`,
  `(deny file-read* file-write* ${literals(c.sockets)})`,
  `(deny process-exec* ${literals(c.clients)})`,
];

/** The daemon's answers to the hooks (task row 116), read-only, in a tmpfs of their own: each a mount, so neither the folder
 *  nor the one it lies in can be renamed from under the hooks — a folder in the tmpfs over Briefy's home can be, and
 *  carries its mounts along, leaving room for a fake where it stood. Only one that is there: bubblewrap aborts on a
 *  missing source. */
const answersMounts = (s: JailSpec): readonly string[] => {
  const at = existing(answersIn(s)).filter(notLink).map(realBeside)[0];
  return at === undefined ? [] : ['--tmpfs', dirname(at), '--ro-bind', at, at];
};

/** Readable, never writable, last (`JailSpec.guarded`), as bubblewrap can say it: each one there bound read-only over itself
 *  after every writable bind — a later mount covers an earlier one. The root is read-only wherever no bind opened it, so
 *  only a guarded path inside a writable one needs it — the chat's read-only look wrote into your folder where it lay in
 *  the jail's own TMPDIR (task row 116). One not there yet cannot be bound; seatbelt's subpath rule covers a later one, and
 *  here an empty folder holds one where its reader takes that for nothing there (`JailSpec.blanks`, task row 124). */
const guardedMounts = (s: JailSpec): readonly string[] => existing(s.guarded).filter(notLink).map(realBeside).flatMap((p) => ['--ro-bind', p, p]);

/** The bubblewrap arguments (Linux): the whole filesystem read-only, the worktree and its git directories bound
 *  writable, Briefy's home and the secrets hidden under an empty tmpfs — mounted before the binds so a worktree
 *  under Briefy's home can still be bound into it, and remounted read-only after them — secret files replaced by
 *  /dev/null, and a folder a room shares bound back read-only. `none` and `loopback` get a network namespace of
 *  their own — bubblewrap brings its loopback up — and `https` keeps the host's, since bubblewrap cannot filter by
 *  port. The allowlisting proxy (M11.2) is what tightens that.
 *  A `loopback` worker's port is reached from the host through the bridge directory, bound writable like the
 *  worktree so the forwarder inside can make its socket there (T12, `forward.ts`). */
export const bwrapArgs = (s: JailSpec, bridge: Bridge | null = null, egress: Bridge | null = null): readonly string[] => {
  const temp = jailTemps(s, () => existing(under(s.home, VENDOR_DIRS)));
  const vendor = [...reals([...temp.vendor, ...(bridge === null ? [] : [bridge.dir])]).flatMap((d) => ['--bind', d, d]), ...homeMounts(s)];
  // The way out of a proxied jail, read-only: the forwarder inside only connects to the daemon's socket, and connect()
  // works on a read-only mount — it cannot replace the socket with one of its own.
  const way = reals(existing(egress === null ? [] : [egress.dir])).flatMap((d) => ['--ro-bind', d, d]);
  // The user's runtime dir holds ssh-agent's and gpg-agent's sockets; connect() works on a read-only mount, so it
  // is hidden, not merely unwritable (R20 review, M9).
  const runtime = [`/run/user/${String(process.getuid?.() ?? 0)}`, process.env['XDG_RUNTIME_DIR'] ?? ''].filter((d) => d !== '');
  // …and a container runtime's sockets and clients, each made /dev/null: a socket a network namespace does not cut.
  const containers = containerPaths(real, s.home);
  const hidden = existing([...secretsOf(s.home, ownedBy(s)), paths.toolOwners, ...s.denied, ...temp.hidden, ...runtime, ...containers.sockets, ...containers.clients]);
  const dirs = reals([...existing([paths.home]), ...hidden.filter((p) => statSync(p).isDirectory())]);
  const files = reals(hidden.filter((p) => !statSync(p).isDirectory()));
  const hideFiles = files.flatMap((f) => ['--ro-bind', '/dev/null', f]);
  // A folder of yours a room shares lies inside a hidden one (`sharedOf`), so it is bound back after every hiding and
  // every writable bind — a later mount covers an earlier one — and read-only, the bind the whole root is: the room reads
  // your notes and writes, links, makes and removes nothing there, nor can a namespace of its own unmount or remount it
  // (bubblewrap 0.8.0 in the Linux proof's container, 2026-10-03). Never a link: bubblewrap would bind what one names.
  const shared = existing(sharedOf(s, hidden, [...dirs, ...files])).filter(notLink).flatMap((d) => ['--ro-bind', d, d]);
  // Only what is there: bwrap aborts the whole spawn on a bind whose source is missing, and `packed-refs` does
  // not exist in a fresh repo — one absent file took every worker on Linux down with it (CI, ubuntu). A path
  // that does not exist cannot be written through a bind anyway; nothing a worker does creates these (`git gc`
  // would, and a worker does not run one). Seatbelt keeps its subpath rule, which does cover a later creation.
  // Without lease scratch, the process's own TMPDIR, writable as seatbelt's scratch makes it: one that is not /tmp — a CI's, an eval's,
  // your own — was read-only under the root's bind, so every tool that made a temp file there failed (the Linux proof,
  // 2026-09-30). It is bound with the worktree, before the hiding inside them: bound after, it put back the secrets of a
  // home that lives in it (E55 read a planted key). /tmp itself is the jail's own tmpfs. A lease's private scratch is
  // mounted by homeMounts; the daemon's TMPDIR is hidden too, since even a read-only bind exposes its sockets.
  // A temp place inside a root already bound is open through that bind, and is not bound again: a file the turn made
  // in a project under /tmp, bound as a mount of its own, could not be removed ("Device or resource busy"), and the
  // line after the `rm` read it as still there (CI near, ubuntu, 2026-12-01).
  const roots = existing([s.worktree, ...s.writable, ...toolHomeOf(s)]).filter(notLink).map(realBeside);
  const ownPaths = [...roots, ...reals(existing(temp.own)).filter((d) => d !== TMP && !roots.some((r) => d === r || d.startsWith(`${r}${sep}`)))];
  // The one writable path that is a *name*, not a file: `packed-refs.lock`, which no repo has until a ref is
  // written and which git creates with O_EXCL, so it can never be bound — and without it `git branch -D` and
  // every `git commit` die on "Read-only file system" in the developer's store (CI, ubuntu; seatbelt's subpath
  // rule covers a later creation, bubblewrap binds only what is there). What bubblewrap can do is open the one
  // directory that name is born in and mount every entry already in it back read-only: a mountpoint cannot be
  // written, deleted or renamed, so all that directory gains is the missing name. The honest cost, said out
  // loud: on Linux a worker can also create *other* new names there. `gitWritableOf` makes the directories it
  // can, so in practice that directory is the common git dir and the name is the lock (section 26).
  // Never the filesystem root and never a home, whatever a caller declares writable: an opened directory is a
  // widening, and only the git store's own corners earn one.
  const openable = (d: string): boolean => d !== sep && d !== real(s.home) && d !== real(homedir());
  const openings = reals(existing([...new Set(s.writable.filter((p) => !existsSync(p)).map((p) => dirname(p)))])).filter(openable);
  const opened = openings.flatMap((d) => ['--bind', d, d, ...covers(d)]);
  // Mount order is the whole boundary here, because a later mount covers an earlier one. A directory that has to
  // be hidden *inside* a path the worker writes — the secrets in a home it owns — must be hidden after that path
  // is bound, or the bind puts them back (E55 read a planted key straight out of `.codex` on Linux). A directory
  // that *contains* one — Briefy's own home, which is where every worktree lives — must be hidden before, or the
  // hiding takes the worktree with it. So: hide, bind what must survive, hide again inside those binds.
  const within = (p: string): boolean => ownPaths.some((o) => p === o || p.startsWith(`${o}${sep}`));
  const tmpfs = (list: readonly string[]): readonly string[] => list.flatMap((d) => ['--tmpfs', d]);
  // A namespace per boundary, as far as bubblewrap can express one:
  //  · pid, always — without it a worker can signal any process on the machine, the daemon included, which is
  //    what seatbelt's `(allow signal (target same-sandbox))` says and what E55 asserts on both.
  //  · net for `none` *and* `loopback`: a fresh network namespace is exactly "its own loopback and nothing else",
  //    which is what a `run` task needs — the server it started is inside the namespace with it.
  //  · nothing for `https`: bubblewrap cannot filter by port, so on Linux that mode is unfiltered egress. Said
  //    out loud here and in the docs rather than implied — seatbelt filters to 443, this cannot (CI, ubuntu).
  //  · net for `proxied` too (the Linux proof, 2026-09-30): the proxy is carried in over a socket (`forward.ts`), so a
  //    client that reads HTTPS_PROXY goes out through it and one that does not reaches nothing — the way is forced,
  //    as seatbelt forces it. It shared the host's network before, and anything could go around.
  const isolated = ['--unshare-pid', '--unshare-ipc', ...(s.net === 'https' ? [] : ['--unshare-net'])];
  // No `--remount-ro` on the hidden directories: the root is already bound read-only, so the only writable
  // places are the binds above and these tmpfs mounts, and a write into a throwaway tmpfs reaches nothing. The
  // remount was also the one operation bubblewrap refused on the runner ("Unable to remount destination with
  // correct flags"), which took every Linux worker down with it (CI, ubuntu).
  return [
    '--die-with-parent', NEW_SESSION,
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', TMP,
    // A closed home is hidden whole, and only its reads come back, read-only, before anything is bound into it.
    ...(s.closed === undefined ? [] : ['--tmpfs', real(s.home), ...reals(existing(s.closed)).flatMap((p) => ['--ro-bind', p, p])]),
    ...tmpfs(dirs.filter((d) => !within(d))),
    ...opened,
    ...ownPaths.flatMap((d) => ['--bind', d, d]),
    ...readOnlyMounts(s, ownPaths),
    ...guardPinMounts(s),
    ...tmpfs(dirs.filter(within)),
    ...vendor,
    ...way,
    ...answersMounts(s),
    ...reals(existing(dropsIn()).filter(notLink)).flatMap((d) => ['--ro-bind', d, d]),
    ...pinnedMounts(s),
    ...guardedMounts(s),
    ...blankMounts(s),
    ...shared,
    ...hideFiles,
    ...tmpfs(reals(existing([paths.toolOwners]))),
    ...isolated,
    '--setenv', JAILED, 'bwrap',
    ...[...gitEnv(), ...storeEnv(s.store)].flatMap(([name, value]) => ['--setenv', name, value]),
    '--',
  ];
};

/** `nice(1)`, on the PATH on macOS and every Linux, and outside the jail so no profile has to admit it: the
 *  scheduler is asked before the sandbox is entered, and the confined process inherits the priority. */
const NICE = 'nice';

/** A worker steps down the scheduler (`WORKER.niceness`) so the daemon and the client keep the machine: a
 *  worker's own `tsc` and test suite on every core is what the owner reads as the app stopping (E91, 2026-09-16).
 *  Every confined command goes through here — the seatbelt, the namespace and the explicit off switch alike —
 *  and `unjailed()` does not: the developer's own `!` shell runs at their priority. */
const gentle = (j: Jailed): Jailed => ({ file: NICE, args: ['-n', String(WORKER.niceness), j.file, ...j.args] });

/** **A CLI outside the jail, its commands inside** (task row 106, `jail-prefix.ts`): the same jail's lines for the gate
 *  and its checks, but the CLI itself spawned as you would run it — a step down the scheduler, nothing more — so it can
 *  read its own login. Its commands enter the jail through the prefix written from the jail itself, before this. */
export const outside = (j: Jail): Jail => {
  const plain = (file: string, args: readonly string[]): Jailed => gentle({ file, args });
  return { ...j, bridge: null, wrap: plain, wrapWorker: plain, wrapOnTty: plain };
};

/** The jail for one worktree. Built once per spawn; `wrap` is what every adapter calls with the command it would
 *  otherwise have spawned bare. */
const specifications = new WeakMap<Jail, JailSpec>(); export const jailSpecOf = (jail: Jail): JailSpec | null => specifications.get(jail) ?? null;

export const jailFor = (spec: JailSpec): Jail => {
  // The goal's files are its workers' to write, as the worktree is.
  const guarded = spec.shells === undefined || spec.guarded.includes(spec.shells) ? spec : { ...spec, guarded: [...spec.guarded, spec.shells] };
  const s = guarded.goalFiles === undefined || guarded.writable.includes(guarded.goalFiles) ? guarded : { ...guarded, writable: [...guarded.writable, guarded.goalFiles] };
  const confined = confinement(s);
  const wrap = (f: Jail['wrap']): Jail['wrap'] => { const run = inScratch(f, s.scratch, s.goalFiles, s.cache); return (file, args) => gentle(run(file, args)); };
  const jail: Jail = { ...confined, ...(s.scratch === undefined ? {} : { scratch: s.scratch }), ...(s.shells === undefined ? {} : { shells: s.shells }), ...(s.goalFiles === undefined ? {} : { goalFiles: s.goalFiles }), ...(s.shown === undefined ? {} : { shown: s.shown }), wrap: wrap(confined.wrap), wrapWorker: wrap(confined.wrapWorker), wrapOnTty: wrap(confined.wrapOnTty), forChecks: () => (s.net === 'local' && s.doors?.length === 0 ? jail : jailFor({ ...s, net: 'local', doors: [] })), rules: s.backend === 'off' ? OPEN : jailRules(s), forCli: (open) => jailFor({ ...s, cliOutside: { open } }) };
  specifications.set(jail, s); return jail;
};

/** The worker's shell line under bubblewrap: the forwarder as its background job — its own runtime, the script,
 *  nothing said on the worker's streams, which are the adapter's wire — then the worker in the shell's place.
 *  The runtime is told to be bun for that one job (T13: the compiled binary runs a script no other way); the word
 *  is the forwarder's alone, never the worker's, and node and bun themselves never read it. */
/** How long the shell waits for its forwarder to say it listens, in steps of GNU sleep's: 2 s, then the program runs
 *  anyway — a forwarder that never listens is a jail with no way out, which fails closed. */
const HOLD_STEPS = 200;
const HOLD_STEP_S = '0.01';
const HOLD = `${BE_BUN}=1 "$1" -e "$2" >/dev/null 2>&1 & i=0; while [ ! -e ${READY} ] && [ $i -lt ${String(HOLD_STEPS)} ]; do sleep ${HOLD_STEP_S}; i=$((i+1)); done; shift 2 && exec "$0" "$@"`;

/** The jail under bubblewrap: its prefix, and the forwarder its spawns hold where a port or the proxy is carried across. */
const bubblewrapped = (s: JailSpec): Confined => {
  const bridge = s.net === 'loopback' && s.port !== undefined ? bridgeFor(s.port) : null;
  const egress = s.net === 'proxied' && s.proxy !== undefined && s.proxy > 0 ? egressBridgeFor(s.proxy) : null;
  readyBlanks(s);
  const prefix = bwrapArgs(s, bridge, egress);
  const wrap = (file: string, args: readonly string[]): Jailed => ({ file: 'bwrap', args: [...prefix, file, ...args] });
  // One forwarder at most: a jail is `loopback` or `proxied`, never both. The way out is every process's — each
  // spawn is a namespace of its own, a check's and an install's as much as the worker's.
  const script = bridge !== null ? insideScript(bridge) : egress !== null ? egressScript(egress) : null;
  const held = (w: typeof wrap) => (file: string, args: readonly string[]): Jailed => (script === null ? w(file, args) : w('/bin/sh', ['-c', HOLD, file, process.execPath, script, ...args]));
  // A program on its own pseudo-terminal keeps it as its terminal: `--new-session` left it none, so Ctrl+C
  // reached nothing and a shell ran without job control. What that flag guards against is TIOCSTI — typing
  // into a terminal someone else reads — and this one was opened for the program alone (`pty.ts`): every byte typed
  // into it reaches only the program and what it started, all inside the namespace (2026-09-26).
  const onTty = prefix.filter((a) => a !== NEW_SESSION);
  const wrapOnTty = held((file, args) => ({ file: 'bwrap', args: [...onTty, file, ...args] }));
  return { backend: s.backend, net: s.net, bridge, wrap: egress === null ? wrap : held(wrap), wrapWorker: held(wrap), wrapOnTty };
};

const confinement = (s: JailSpec): Confined => {
  switch (s.backend) {
    case 'seatbelt': {
      const profile = seatbeltProfile(s);
      const wrap = (file: string, args: readonly string[]): Jailed => ({ file: SEATBELT, args: ['-p', profile, ...marked(s.store), file, ...args] });
      return { backend: s.backend, net: s.net, bridge: null, wrap, wrapWorker: wrap, wrapOnTty: (file, args) => onOwnTty(profile, marked(s.store), file, args) };
    }
    case 'bwrap':
      return bubblewrapped(s);
    case 'off': {
      const wrap = (file: string, args: readonly string[]): Jailed => ({ file, args });
      return { backend: s.backend, net: s.net, bridge: null, wrap, wrapWorker: wrap, wrapOnTty: wrap };
    }
  }
};

/** zsh, which says its own tty (`$TTY`) — on every Mac since 10.15. */
const ZSH = '/bin/zsh';

/** The seatbelt entered from inside a shell on the tty: the shell writes the tty's name into the profile where the mark
 *  stands, then execs the sandbox — and runs nothing where it is on no tty. zsh names its tty itself and swaps it in
 *  with no other process: 2.8 ms where sh, `tty(1)` and sed took 8.5 (task row 128); the mark comes as an argument, so it
 *  is matched as it is spelled. Where there is no zsh, sh asks `tty(1)` and sed swaps it (the profile carries no `|`). */
const onOwnTty = (profile: string, mark: readonly string[], file: string, args: readonly string[]): Jailed =>
  existsSync(ZSH)
    ? { file: ZSH, args: ['-fc', `[[ -n $TTY ]] && exec ${SEATBELT} -p "\${0//$1/$TTY}" "\${@:2}"`, profile, TTY_MARK, ...mark, file, ...args] }
    : { file: '/bin/sh', args: ['-c', `t=$(tty) && p=$(printf '%s' "$0" | sed "s|${TTY_MARK}|$t|g") && exec ${SEATBELT} -p "$p" "$@"`, profile, ...mark, file, ...args] };

/** The jail this machine can build for `spec`, or why it cannot — what an eval that confines a process asks. */
export const detectedJail = (spec: Omit<JailSpec, 'backend'>): Result<Jail, string> => {
  const backend = detectJailBackend();
  return backend.ok ? ok(jailFor({ ...spec, backend: backend.value })) : backend;
};

/** No confinement, on purpose and named: the developer's own `!` shell runs in their own checkout as them. */
export const unjailed = (): Jail => ({ backend: 'off', net: 'https', bridge: null, wrap: (file, args) => ({ file, args }), wrapWorker: (file, args) => ({ file, args }), wrapOnTty: (file, args) => ({ file, args }), forChecks: unjailed, rules: OPEN, forCli: () => unjailed() });

/** A jail for a checkout the daemon verifies itself — a goal's integrated branch: same boundary, nothing extra. */
export const jailForCheckout = (backend: JailBackend, worktree: string, git: { readonly writable: readonly string[]; readonly guarded: readonly string[]; readonly closed?: readonly string[]; readonly store?: JailSpec['store'] }): Jail =>
  jailFor({ backend, worktree, writable: git.writable, net: 'none', home: homedir(), denied: [], guarded: git.guarded, vendor: [], cache: tmpdir(), ...(git.closed === undefined ? {} : { closed: git.closed }), ...(git.store === undefined ? {} : { store: git.store }) });
