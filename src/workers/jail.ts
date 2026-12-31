// The jail (M11-A, plan §0c): the boundary a worker cannot argue with. A regex draws the card; this refuses the
// action. One profile per worktree, applied at the one spawn Briefy controls — so every adapter, and every child a
// vendor CLI starts beneath it, is confined by us and not by whichever vendor brought its own.
//
// Measured before it was designed (2026-08-29): a seatbelt profile rooted at a worktree refused 7 of 7 escapes and
// the confinement inherited through sh → node → sh. Two backends behind one interface — seatbelt on macOS,
// bubblewrap on Linux — and no backend means no worker: the jail fails closed. `BRIEFY_JAIL=off` is the one way
// to run unconfined, and it is said out loud at boot.
import { serviceRules } from './jail-services.js';
import { existsSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { WORKER } from '../core/budgets.js';
import { paths, toolHome } from '../core/paths.js';
import { ok, type Result } from '../core/result.js';
import { existing, foldersAbove, notLink, onDiskSoFar, ownProcess, placeOnDisk, real, realBeside, reals, selfMounts, under } from './jail-paths.js';
import { blankMounts, cachesHeld, guardedAt, guardedMounts, guardFolders, guardPinMounts, guardRules, heldRule, homeMounts, readyBlanks, readOnlyMounts, readOnlyParents, readOnlyRules, staysRule } from './jail-guards.js';
export { real, realBeside, detectJailBackend, ledFolders, refusedFolders };
import { cacheLogin, cacheLoginRules, cacheLoginsHidden, downloadFolders, shutFile } from './cache-logins.js'; import { BE_BUN } from '../core/runtime.js';
import { detectJailBackend, JAILED, ownRuntime } from './jail-backend.js';
import { bridgeFor, egressBridgeFor, egressScript, insideScript, READY, type Bridge } from './forward.js';
import { withPrograms, type Program, type Programs } from './agent-homes.js';
import { ledFolders, namedFolders, refusedFolders, withNamed, type Named } from './named-folders.js'; import { shutPaths, shutRule, type ShutChats } from './jail-shut.js'; import { containerPaths } from './jail-containers.js';
import { pinnedDirs } from './daemon-git.js';
import { isTerminal, OWN_TERMINAL, TERMINALS, TTY_MARK } from './jail-tty.js';
import { othersBelow, othersTurn, trustPattern, trustThere, turnHolds, turnMounts, turnRule, turnsFolder } from './jail-turn.js';
import { chatPictures, inScratch, jailTemps, NPM_CONTENT, PNPM_STORE, readyCaches } from './scratch.js';
import { viewingOf } from './jail-view.js';
import { recordWritten } from './worker-places.js'; import type { Opened } from './sandbox-for.js';
import { carriedIn, checkWrap, literals, noDoor, sbNet, sbString, subpaths, type Through } from './jail-net.js';
import { closedBy, entryClosed, holdsClosed, homeLine, homeOnBwrap, homeRule, lineOf, listedBy, RUNTIME, secretsOf, type HomeLine } from './jail-home.js';

export type JailBackend = 'seatbelt' | 'bwrap' | 'off';

/** Reviews guard the checkout and pinned git roots, never paths learned from the worker's mutable .git.
 *  Private vendor state and scratch stay outside these read-only roots. */
export const guardedForReview = ({ review, worktree }: { readonly review: boolean; readonly worktree: string }): readonly string[] => (review ? [worktree, ...Object.values(pinnedDirs(worktree) ?? {})] : []);

/** Who makes the model calls: the daemon (a raw worker's commands go out through the proxy alone, `pool-room.ts netOf`) or the worker process itself
 *  (a vendor CLI carries its own API client, so port 443 has to stay open — and only that port). */
export type WorkerNetwork = 'daemon' | 'self';

/** `none`: nothing · `loopback`: a run task's own dev server · `https`: loopback and port 443 outbound. */
/** `proxied`: https only through the daemon's egress proxy on loopback (`egress.ts`) — the jail's one way out, by name. */
/** `local`: localhost and nothing past it, not even a name looked up — the repo's own checks (task row 102). */
export type Net = 'none' | 'local' | 'loopback' | 'https' | 'proxied';

export type JailSpec = Programs & Named & {
  readonly backend: JailBackend;
  readonly worktree: string;
  /** Writable beyond the worktree: for a linked worktree, its own gitdir, where its objects land too, and never
   *  a ref of the shared store (`gitWritableOf`). */
  readonly writable: readonly string[];
  /** **What the checkout reads of its repo and never writes** (`gitWritableOf`): the git dir it shares, and the installed
   *  folders linked in from the repo's own checkout (`deps.ts`). The rest of that checkout stays closed with the home. */
  readonly linked?: readonly string[];
  /** Chat commands keep this checkout read-only, with only ignored build folders writable. */
  readonly readOnly?: { readonly root: string; readonly writable: readonly string[] };
  /** **The chat's own** (`tools/sandbox.ts`, `harness/shell.ts`): lines run for the person in their own folder, never a
   *  worker's code, so its writable roots are not recorded as a worker's places (`worker-places.ts`). */
  readonly chat?: true; /** What runs in it may read no other process's memory, its own sandbox's included. */ readonly noTaskPort?: true | undefined;
  readonly net: Net;
  /** The home whose secrets are hidden and whose vendor state directories stay writable. */
  readonly home: string;
  /** Paths hidden from the worker, read and write, whatever hook its CLI does or does not have. */
  readonly denied: readonly string[];
  /** Readable but never writable, last: the main repo's `.git` whole, but for a root of `writable` that lies inside it
   *  (`jail-guards.ts openedIn`), a checkout's own `.git` file, its CLI's settings. On bubblewrap one not there yet cannot
   *  be bound: the folder it would be made in is guarded instead, or `blanks` holds it. */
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
   *  before (`scale.pinLocal` off). Under bubblewrap the jail's loopback is its own, so these are carried into it as the
   *  proxy is, and nothing else is there. A check's jail names none, whatever its worker's does (`forChecks`),
   *  but for the one door a single run is given (`check-door.ts`). */
  readonly doors?: readonly number[]; /** That one door may let something through, so the run can verify the TLS it speaks. */ readonly verifies?: boolean;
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
  readonly goalFiles?: string; readonly cache?: string; /** The work whose installs a check's run sees (`scratch.ts installsOf`). */ readonly installs?: string;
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
  /** The folders of yours its adapter's CLI reads (`WorkerAdapter.shares`), among `shared`, as they were found before
   *  the spawn: a respawn on this jail reads the same (`pool-shared.ts preparedOn`). */
  readonly yours?: readonly string[];
  /** **A CLI that runs outside the jail** (task row 106): its own home (`vendor`) read and never written by the commands it
   *  runs and by its own file tools — a command that rewrote the CLI's settings would take the next one out of the jail,
   *  since their `env` can name another prefix — but for these folders in it: its hooks' answers, its plans. */
  readonly cliOutside?: { readonly open: readonly string[]; readonly shut?: ShutChats | undefined };
  /** **Where the daemon answers this jail's hooks** (task row 116, `hooks.ts answersOf`): read, never written — a folder
   *  under Briefy's home, so nothing above it is the jail's to move either. On Linux it is a mount of its own, in a mount
   *  of its own: Briefy's home is a writable tmpfs there, and a folder in one can be renamed with what it holds. */
  readonly answers?: string;
  /** **Folders written in but never moved, removed or replaced** (task row 119): those from a room's home down to its
   *  CLI's held hook files (`held-hooks.ts`). A process of the jail makes and changes what lies in them; the folder itself
   *  stays where the CLI reads it. Seatbelt denies writes to the folder's own path, last; bubblewrap makes each a mount.
   *  `caches`: of `writable`, the package caches, which stay where they are too and answer a tool as writable
   *  (`jail-guards.ts cachesHeld`). */
  readonly pinned?: readonly string[]; readonly caches?: readonly string[];
  /** **What a jail reads of Briefy's own home and never writes**, a file or a folder: Briefy's logs, which the chat's shell
   *  reads as the person does (`tools/sandbox.ts`), and the pictures its own browser goals took (`scratch.ts picturesOf`).
   *  The rest of that home holds logins, keys and tokens, and what other tasks were shown. A folder is there before the
   *  jail starts, and what is put in it later is read too. */
  readonly reads?: readonly string[];
  /** **Paths never written, by pattern** (regular expressions over the path as the disk has it): what no list of paths
   *  can hold, such as a `.git` made later at any depth. Seatbelt alone; bubblewrap binds paths, never patterns, so a
   *  jail that needs these on Linux holds what they cover another way (`tools/sandbox.ts`). */
  readonly unwritten?: readonly string[];
  /** **Guarded paths bubblewrap holds by an empty read-only folder while they are not there** (task row 124,
   *  `jail-guards.ts`): a room's CLI's say in the checkout, where that CLI reads an empty folder there as nothing. Seatbelt
   *  needs none: its rule on a guarded path holds one made later. */
  readonly blanks?: readonly string[];
};

/** A command to spawn instead of the one asked for. */
export type Jailed = { readonly file: string; readonly args: readonly string[]; /** A check's command alone: the same one in the same jail with one door of Briefy's open to it (`check-door.ts`); `open`: the door may let something through; `installs`: the work whose installs it sees. */ readonly through?: Through<Jailed>; /** A check's command of an open worker alone. */ readonly opened?: Opened | undefined; /** The same command as its work stands once it starts: it may wait long for its turn, and leave for the sandbox meanwhile. */ readonly now?: () => Jailed };

/** `opened`: on the jail of an open worker's checks alone. */
export type Jail = Pick<Jailed, 'opened'> & {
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
   *  are held to. The CLI itself is spawned through `outside`, and what `wrap` starts for it keeps the CLI's priority. */
  readonly forCli: (open: readonly string[], shut?: ShutChats) => Jail;
  /** **A run outside the jail, shown `copy` at `at`** (`jail-view.ts`): bubblewrap's own namespace for it, with every place
   *  this jail writes read-only there; null where the backend draws no mounts to show it in. */
  readonly viewing: ((copy: string, at: string) => (file: string, args: readonly string[]) => Jailed) | null;
};

/** What the jail lets a path be: read, written. */
export type JailRules = { readonly reads: (path: string) => boolean; readonly writes: (path: string) => boolean; /** A search from `path` down meets nothing closed. */ readonly searches: (path: string) => boolean; /** The worker's own roots and the scratch, as the disk has them, and its worktree as written. */ readonly made?: readonly string[] };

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
/** git's runtime config variables inside the jail, in one count, since the wrapper's own variables replace any the run
 *  carried: the upkeep off, and no credential helper. The jail hides every login a helper reads, so one there could only
 *  fail aloud — `fatal: failed to store` after each fetch through the proxy — or keep the proxy's password where the
 *  person's own git reads it (an empty value clears the list, `git help credential`). */
const JAILED_GIT: readonly (readonly [string, string])[] = [['gc.auto', '0'], ['maintenance.auto', 'false'], ['repack.updateServerInfo', 'false'], ['credential.helper', '']];
const gitEnv = (): readonly (readonly [string, string])[] => JAILED_GIT.flatMap(([key, value], n, all): (readonly [string, string])[] => [...(n === 0 ? [['GIT_CONFIG_COUNT', String(all.length)] as const] : []), [`GIT_CONFIG_KEY_${String(n)}`, key], [`GIT_CONFIG_VALUE_${String(n)}`, value]]);
/** The jail's mark on what it runs (`jail-backend.ts JAILED`): sandbox-exec passes no variable, so env(1) sets it inside,
 *  with git's variables. */
const marked = (): readonly string[] => ['/usr/bin/env', `${JAILED}=seatbelt`, ...gitEnv().map(([name, value]) => `${name}=${value}`)];
/** bubblewrap's own session for the confined process: no controlling terminal, so nothing it runs can type into one. */
const NEW_SESSION = '--new-session';

/** Writable under home: the package managers' caches — a worker that cannot write its npm cache cannot run the
 *  repo's own checks. Not `~/.cache`: pre-commit's cache there runs unjailed at the developer's next commit, and what
 *  runs in the jail caches in a folder of its jail's instead (`scratch.ts cacheHome`). Not `~/.bun` or `~/.yarn`: a program
 *  put in their `bin` runs outside the jail at the person's next command; bun's and yarn's caches go to the tool home
 *  (`scratch.ts toolHomeEnv`). Of npm's, the packages and their index alone: a package is checked against the hash the
 *  index or a lockfile names, and what `npx` installed beside them runs with no check at all, so a jail's `npx` installs
 *  in the tool home (`scratch.ts readyCaches`). Of pnpm's, its store alone: on Linux
 *  the folder around it holds pnpm and the programs it installs, and is on the person's PATH. */
const VENDOR_DIRS: readonly string[] = [NPM_CONTENT, PNPM_STORE];
/** Briefy's tool home, opened as the worktree is (it lies in Briefy's own home, closed to every jail), wherever the
 *  package managers' caches are: a jail given its own `temps` (a typed chat line's) has neither. */
const toolHomeOf = (s: Pick<JailSpec, 'temps'>): readonly string[] => (s.temps === undefined ? existing([toolHome()]) : []);
/** Scratch every process needs; the platform's own tmp roots and whatever TMPDIR resolves to. */
const TMP = '/tmp', TMP_DIRS: readonly string[] = [TMP, '/private/tmp', '/private/var/folders', '/var/folders'];
/** The scratch a worker writes freely, as the jail opens it: the card (`describe.ts`) reads this one list, so a log
 *  in `/tmp` is never "OUTSIDE" what the jail itself keeps writable. */
export const scratchDirs = (): readonly string[] => [...existing(TMP_DIRS), tmpdir()];

/** What a worker may reach where no proxy carries its traffic (`pool-room.ts netOf`), from who makes its model calls and
 *  what the task is for. */
export const netFor = (network: WorkerNetwork, mode: string): Net => (network === 'self' ? 'https' : mode === 'run' ? 'loopback' : 'none');

/** Whether the jail keeps a path from every worker — `keptSecret`, and each entry of the home its line closes: `~/Documents`
 *  — by the path it really has, so a link to one is one. What the daemon reads into a page for a goal (a file uploaded,
 *  dropped, pasted: `browser/hand-run.ts`) keeps to the same line: it never reads for a caller what no worker may. */
export const keptFromWorkers = (path: string, home: string = homedir()): boolean => keptSecret(path, home) || closedBy(homeLine(home, { vouched: [paths.home, tmpdir()], exact: namedFolders() }, 'every'))(onDiskSoFar(path));
/** A secret, or Briefy's own home but its worktrees and drops: kept even from what the person hands over (`harness/
 *  dropped.ts`) and the chat's unasked edits (`tools/own.ts`). A file they drop from `~/Downloads` is no secret. */
export const keptSecret = (path: string, home: string = homedir()): boolean => secretPlace(path, home) || ownHome(path);
/** `path` is one of `dirs` or under one. A file not made yet is placed by the folders it would be in: a home under /tmp
 *  is /private/tmp's on macOS. */
export const liesIn = (path: string, dirs: readonly string[]): boolean => { const at = onDiskSoFar(path); return dirs.map(onDiskSoFar).some((dir) => at === dir || at.startsWith(`${dir}${sep}`)); };
/** A login, a key, a token or a shell rc under the home (`secretsOf`): the half of `keptSecret` that is a secret. The
 *  temp folder is none, wherever your TMPDIR puts it. `secretToRead`: the same of a read alone, to which a dot folder you
 *  named is open; a change there still asks. */
export const secretPlace = (path: string, home: string = homedir(), exact: readonly string[] = []): boolean => liesIn(path, secretsOf(home)) || cacheLogin(home)(onDiskSoFar(path)) || closedBy(homeLine(home, { vouched: [paths.home, tmpdir()], exact }, 'dots'))(onDiskSoFar(path)); export const secretToRead = (path: string): boolean => secretPlace(path, homedir(), namedFolders());
/** Briefy's own home but for its worktrees, the goals' files and what the person dropped: its settings and records. */
export const ownHome = (path: string): boolean => liesIn(path, [paths.home]) && !liesIn(path, [paths.worktrees, paths.goalFiles, ...dropsIn()]);

/** What a chat may be asked to read of Briefy's own home: its logs, and the pictures the chat's own browser goals took. The
 *  rest holds logins, keys and tokens, and what tasks were shown. */
export const chatReads = (path: string): boolean => {
  const at = onDiskSoFar(path);
  return dirname(at) === onDiskSoFar(paths.home) && at.endsWith('.log') || liesIn(path, [chatPictures()]);
};

/** The seatbelt profile (macOS). Later rules win: everything readable, Briefy's own home denied, the worktree
 *  allowed on top of that (it lives under that home) — and the developer's secrets denied last, so no writable
 *  path ever re-opens them. The one corner of them opened after is a folder a room shares (`sharedOf`), which
 *  holds no secret of its own. */
/** The paths a jail draws its lines by: the secrets hidden (as written, and as the disk has them), the worker's own paths, and
 *  the scratch every process writes — the profile's and `jailRules`' alike. */
export const linesOf = (s: JailSpec): { readonly hidden: readonly string[]; readonly secrets: readonly string[]; readonly own: readonly string[]; readonly kept: readonly string[]; readonly scratch: readonly string[]; readonly line: HomeLine } => {
  const hidden = [...secretsOf(s.home), paths.toolOwners, ...s.denied];
  // A CLI outside the jail keeps its home to read, and only the folders it names in it to write (`cliOutside`).
  const homes = s.cliOutside === undefined ? { own: s.vendor, kept: [] } : { own: s.cliOutside.open, kept: s.vendor };
  return { line: lineOf(s), hidden, secrets: reals(hidden), own: [s.worktree, ...s.writable, ...homes.own, ...toolHomeOf(s)].map(realBeside), kept: [...homes.kept, ...answersIn(s), ...dropsIn(), ...(s.reads ?? [])].map(realBeside), scratch: reals([...(s.temps ?? scratchDirs()), '/dev', ...jailTemps(s, () => existing(under(s.home, VENDOR_DIRS))).vendor]) };
};

/** **What the person dropped or pasted, read by every worker and written by none** (`ui/drop.ts`, a phone's picture): kept in
 *  Briefy's home, which is closed, so a worker asked to look at a screenshot could not open it (2026-12-13). Read as it
 *  stands at the spawn: one dropped later lands in the same folder. */
const dropsIn = (): readonly string[] => [join(paths.home, 'drops')];
/** What the person dropped, the files of Briefy's home a jail reads (`JailSpec.reads`), and the certificates its commands are
 *  told to trust, any Briefy's, bound read-only. A file gone by the start, as a log can be, is passed over (`-try`). */
const readMounts = (s: JailSpec): readonly string[] => ([['--ro-bind', dropsIn()], ['--ro-bind-try', [...(s.reads ?? []), ...trustThere()]]] as const).flatMap(([bind, places]) => reals(existing(places).filter(notLink)).flatMap((d) => [bind, d, d]));
/** The daemon's answers to this jail's hooks, where it has any: read like a kept home, and never written (task row 116). */
const answersIn = (s: JailSpec): readonly string[] => (s.answers === undefined ? [] : [s.answers]);
/** What a process of the jail never writes: the guarded paths, and the answers, spelled as the disk has them so far — a
 *  path not there yet under a link (`/tmp`, `/var`) is the place the kernel will match once it is made — and at every
 *  link on the way, so a guarded name that is a dangling link cannot be removed and made again as a folder. */
const neverWritten = (s: JailSpec): readonly string[] => [...new Set([...s.guarded, ...answersIn(s)].flatMap((path) => {
  const { at, through } = placeOnDisk(path);
  return [real(path), at, ...through];
}))];
/** The pinned folders, as the disk has them: a room's held homes' (`JailSpec.pinned`), and every folder a guarded path lies
 *  in under a writable root (`jail-guards.ts`, task row 124). */
const pinnedIn = (s: JailSpec): readonly string[] => [...reals(s.pinned ?? []), ...guardFolders(s), ...readOnlyParents(s)];

/** A debugger of the project's reads and stops what its own jail runs, as it may signal it, and nothing outside. No worker's
 *  CLI in its jail holds its login: a placeholder at most. */
const taskPort = (s: JailSpec): readonly string[] => (s.noTaskPort === true ? [] : ['(allow mach-priv-task-port (target same-sandbox))', '(allow system-debug (target same-sandbox))']);
export const seatbeltProfile = (s: JailSpec): string => {
  const { hidden, secrets, own, kept, scratch, line } = linesOf(s);
  const sockets = s.scratch === undefined ? [] : [s.scratch].filter(notLink).map(realBeside);
  const pinned = s.pinned ?? [], shut = pinnedIn({ ...s, pinned: pinned.filter((d) => d !== s.scratch) });
  return [
    '(version 1)', '(deny default)',
    // A signal to any process was allowed: a worker could kill the daemon (R20 review). Its own tree only, and so is a
    // priority: `nice` and `renice` lower its own, and the system lets none raise one.
    '(allow process-exec* process-fork sysctl-read ipc-posix-shm ipc-posix-sem)',
    // The system services a jailed process may reach, and no other (`jail-services.ts`).
    ...serviceRules(),
    '(allow signal (target same-sandbox))', '(allow system-sched (target same-sandbox))', ...taskPort(s),
    // A worker's real terminal (M17 17.2): the program sizes and reads its own tty with ioctls, and only its own —
    // `wrapOnTty` writes the name in. Every other tty the developer owns stays as it was (R20 review: an ioctl
    // allowance on all of /dev let a worker resize and lock the developer's other windows), but those its jail opened.
    ...TERMINALS,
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
    ...shutRule(s.cliOutside?.shut), ...homeRule(line), ...cacheLoginRules(s.home),
    `(deny file-read* file-write* ${subpaths(secrets)})`,
    // A folder of yours a room shares lies inside a hidden one (`sharedRules`), so it is opened after them.
    ...sharedRules(sharedOf(s, hidden, secrets, line), s.programs ?? []),
    // A turn capability is never a shared memory folder, even if an ancestor or the folder itself was granted.
    `(deny file-read* file-write* ${subpaths([real(paths.toolOwners)])})`,
    // Last word on terminals and on the folders of the chat's turns: a command has its own.
    OWN_TERMINAL, turnRule(own),
    // Readable, never writable, last: the main repo's hooks, config, HEAD, index — a hook written here runs
    // unjailed at the developer's next commit (R20 review, B2) — and the developer's own tags, `packed-refs` and
    // reflog, which stayed writable through the shared store until 2026-09-05 (bugs ledger 1).
    ...guardRules(s, neverWritten(s)),
    ...(s.unwritten ?? []).map((pattern) => `(deny file-write* (regex ${sbString(pattern)}))`), `(deny file-write* file-link (regex ${sbString(trustPattern())}))`,
    ...readOnlyRules(s),
    // A pinned folder's own path, never what is in it: a rename, a removal or a link in its place is a write to the folder.
    // The jail's own temp folder only stays where it is: Ruby and others take no TMPDIR they are told they cannot write.
    ...(shut.length === 0 ? [] : [`(deny file-write* ${shut.map((d) => `(literal ${sbString(d)})`).join(' ')})`]), ...staysRule(reals(pinned.filter((d) => d === s.scratch))),
    ...heldRule([...neverWritten(s), turnsFolder()], [...own, ...scratch]), ...cachesHeld(s, [...own, ...scratch]),
    ...sbNet(s.net, s.doors, s.verifies),
    ...sockets.flatMap((d) => [`(allow network-bind network-inbound (local unix-socket (subpath ${sbString(d)})))`, `(allow network-outbound (remote unix-socket (subpath ${sbString(d)})))`]),
    // Last, so no socket opened above reaches one: a container daemon's socket, and its clients (`jail-containers.ts`).
    ...containerRules(containerPaths(real, s.home)),
  ].join('\n');
};

/** **A folder of yours a room shares** (task row 52), resolved beside itself as every root a worker writes is — and
 *  only one that holds nothing hidden: a folder holding a secret, Briefy's home or the home itself would open it whole.
 *  Asked of each path as written and as resolved, so no spelling of one hides that it holds the other. */
export const sharedOf = (s: JailSpec, hidden: readonly string[], secrets: readonly string[], drawn: HomeLine): readonly string[] => {
  // Nothing to ask for a jail that shares nothing — every worker's: each path resolved is a call to the disk, and asking
  // these of every spawn made each profile a third slower (0.7 s to 1.0 s here, 2026-10-03).
  // A CLI you keep in a folder you moved is opened by its package, as its login beside it stays closed (`programs`).
  const asked = [...(s.shared ?? []), ...(s.programs ?? []).map((p) => p.real)];
  if (asked.length === 0) return [];
  // A folder you named beside or in one opens more, and closes nothing that was shared without it (`line`).
  const kept = [...hidden, ...secrets, ...[paths.home, s.home].flatMap((k) => [k, real(k)])], line = (s.named ?? []).length === 0 ? drawn : lineOf({ ...s, named: [] });
  const holds = (d: string): boolean => kept.some((k) => k === d || k.startsWith(d.endsWith(sep) ? d : `${d}${sep}`));
  return asked.filter((d) => [d, realBeside(d)].every((p) => !holds(p) && !entryClosed(line, p) && !holdsClosed(line, p))).map(realBeside);
};

/** No jail, no lines: `BRIEFY_JAIL=off`, and the developer's own shell. */
const OPEN: JailRules = { reads: () => true, writes: () => true, searches: () => true };

/** **The profile's own lines, asked of one path** (task row 106): the order `seatbeltProfile` writes them in — Briefy's
 *  home closed but its own worktrees and homes, the worker's own paths and the scratch written, the secrets closed last
 *  and the folder a room shares opened after them, the guarded paths never written — read on the path as the disk has it,
 *  so a link to a secret is the secret. Bubblewrap draws the same lines by mounts. Its writable roots are recorded as a
 *  worker's (`worker-places.ts`), for a run outside every jail, unless the jail is the chat's own (`JailSpec.chat`). */
export const jailRules = (s: JailSpec): JailRules => {
  const { hidden, secrets, own, kept, scratch, line } = linesOf(s);
  const shared = sharedOf(s, hidden, secrets, line), homeClosed = closedBy(line);
  const briefy = real(paths.home), closedTo = s.closed === undefined ? null : reals(s.closed);
  const guarded = guardedAt(s, neverWritten(s));
  const readOnly = s.readOnly === undefined ? null : { root: real(s.readOnly.root), writable: s.readOnly.writable.map(realBeside) };
  const pinned = new Set(pinnedIn(s));
  const patterns = [...(s.unwritten ?? []), trustPattern()].map((pattern) => new RegExp(pattern, 'u'));
  const inside = (at: string, dirs: readonly string[]): boolean => dirs.some((d) => at === d || at.startsWith(d.endsWith(sep) ? d : `${d}${sep}`));
  if (s.chat !== true) recordWritten(readOnly === null ? own : [...own.filter((o) => !inside(o, [readOnly.root])), ...readOnly.writable]);
  const owners = [real(paths.toolOwners)];
  const shut = shutPaths(s.cliOutside?.shut), login = cacheLogin(s.home), secret = (at: string): boolean => shut.shuts(at) || login(at) || inside(at, owners) || ((inside(at, secrets) || homeClosed(at)) && !inside(at, shared));
  const listed = new Set(listedBy(line));
  // A CLI outside the jail sees the machine's /proc: its own process's files, and the user's other processes', are closed,
  // by the place they lead to and by the name as written, which Linux resolves past.
  const others = (at: string): boolean => isTerminal(at) || othersTurn(at, own) || (s.cliOutside !== undefined && ownProcess(at)), spelledToo = (path: string): readonly string[] => (s.cliOutside === undefined ? [] : [path]);
  const reads = (path: string): boolean => {
    const { at, through } = placeOnDisk(path);
    if ([at, ...through].some(secret) || listed.has(at) || [at, ...through, ...spelledToo(path)].some(others)) return false;
    if (inside(at, own) || inside(at, kept) || inside(at, shared)) return true;
    if (closedTo !== null && inside(at, [real(s.home)]) && !inside(at, closedTo)) return false;
    return !inside(at, [briefy]);
  };
  const writes = (path: string): boolean => {
    const { at, through } = placeOnDisk(path);
    const checkout = readOnly === null || !inside(at, [readOnly.root]) || (inside(at, readOnly.writable) && !readOnly.writable.includes(at));
    return checkout && ![at, ...spelledToo(path)].some(others) && (inside(at, own) || (inside(at, scratch) && !inside(at, [briefy]))) && [at, ...through].every((p) => !inside(p, secrets) && !login(p) && !homeClosed(p) && !guarded(p) && !pinned.has(p) && !patterns.some((re) => re.test(p)));
  };
  // A search from a folder reads every file under it: one that holds a secret, or Briefy's home, is closed to it whole. The
  // sandbox leaves the turns' folders out of a search made in it; a CLI outside it makes its own.
  const downloads = downloadFolders(s.home), closedBelow = [...secrets.filter((d) => !inside(d, shared)), ...shut.folders, briefy, ...downloads];
  const searches = (path: string): boolean => {
    const at = onDiskSoFar(path);
    return reads(at) && !inside(at, downloads) && !holdsClosed(line, at) && !closedBelow.some((d) => d !== at && inside(d, [at]) && !inside(d, own)) && (s.cliOutside === undefined || !othersBelow(at, own));
  };
  return { reads, writes, searches, made: [s.worktree, ...own, ...scratch] };
};

/** **Read though it lies in a hidden folder, and never written** (your word, 2026-10-03): your own CLI, outside any
 *  jail, loads that folder as your own memory, so a note a room wrote there — one a repo's file fooled it into — would
 *  stand as yours in every session you open on the repo (R20 review). The secrets' denial keeps every write closed;
 *  only reads are opened, after it. Measured on the CLI 2.1.287: your notes reach the room, and a note it tries to save
 *  there is refused, "permission denied", with the session going on. */
/** **A shared folder, and the metadata of the folders above it**: node's loader `lstat`s each (a deck build requiring an
 *  agent skill's script failed on `lstat ~/.claude`, the matrix walk of 2026-11-30); nothing there is listed or read. A
 *  program's package is opened by the link that names it too. */
const sharedRules = (dirs: readonly string[], programs: readonly Program[]): readonly string[] => dirs.flatMap((d) => [`(allow file-read* ${subpaths([d])})`, ...programs.filter((p) => p.real === d && p.named !== d).map((p) => `(allow file-read* (literal ${sbString(p.named)}))`), ...foldersAbove(d).map((up) => `(allow file-read-metadata (literal ${sbString(up)}))`)]);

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

/** The bubblewrap arguments (Linux): the whole filesystem read-only, the worktree and its git directories bound
 *  writable, Briefy's home and the secrets hidden under an empty tmpfs — mounted before the binds so a worktree
 *  under Briefy's home can still be bound into it, and remounted read-only after them — secret files replaced by
 *  /dev/null, and a folder a room shares bound back read-only. `none` and `loopback` get a network namespace of
 *  their own — bubblewrap brings its loopback up — and `https` keeps the host's, since bubblewrap cannot filter by
 *  port. The allowlisting proxy (M11.2) is what tightens that.
 *  A `loopback` worker's port is reached from the host through the bridge directory, bound writable like the
 *  worktree so the forwarder inside can make its socket there (T12, `forward.ts`). */
export const bwrapArgs = (s: JailSpec, bridge: Bridge | null = null, egress: readonly Bridge[] = []): readonly string[] => {
  const temp = jailTemps(s, () => existing(under(s.home, VENDOR_DIRS)));
  const vendor = [...reals([...temp.vendor, ...(bridge === null ? [] : [bridge.dir])]).flatMap((d) => ['--bind', d, d]), ...homeMounts(s)];
  // The way out of a proxied jail, read-only: the forwarder inside only connects to the daemon's socket, and connect()
  // works on a read-only mount — it cannot replace the socket with one of its own.
  const way = reals(existing(egress.map((b) => b.dir))).flatMap((d) => ['--ro-bind', d, d]);
  // The user's runtime dir holds ssh-agent's and gpg-agent's sockets; connect() works on a read-only mount, so it
  // is hidden, not merely unwritable (R20 review, M9).
  const runtime = [`/run/user/${String(process.getuid?.() ?? 0)}`, ownRuntime(process.env)].filter((d) => d !== '');
  // …and a container runtime's sockets and clients, each made /dev/null: a socket a network namespace does not cut.
  const containers = containerPaths(real, s.home);
  const roots = existing([s.worktree, ...s.writable, ...toolHomeOf(s)]).filter(notLink).map(realBeside);
  const ownPaths = [...roots, ...reals(existing(temp.own)).filter((d) => d !== TMP && !roots.some((r) => d === r || d.startsWith(`${r}${sep}`)))];
  const home = homeOnBwrap(s, ownPaths);
  const hidden = existing([...secretsOf(s.home), ...cacheLoginsHidden(s.home), paths.toolOwners, ...s.denied, ...temp.hidden, ...runtime, ...containers.sockets, ...containers.clients]).filter(home.there);
  const dirs = reals([...existing([paths.home]), ...hidden.filter((p) => statSync(p).isDirectory())]);
  const files = reals(hidden.filter((p) => !statSync(p).isDirectory()));
  const over = existing([shutFile()])[0] ?? '/dev/null';
  // A folder of yours a room shares lies inside a hidden one (`sharedOf`), so it is bound back after every hiding and
  // every writable bind — a later mount covers an earlier one — and read-only, the bind the whole root is: the room reads
  // your notes and writes, links, makes and removes nothing there, nor can a namespace of its own unmount or remount it
  // (bubblewrap 0.8.0 in the Linux proof's container, 2026-10-03). Never a link: bubblewrap would bind what one names.
  const shared = existing(sharedOf(s, hidden, [...dirs, ...files], home.line)).filter(notLink).flatMap((d) => [d, ...(s.programs ?? []).filter((p) => p.real === d && p.named !== d).map((p) => p.named)].flatMap((at) => ['--ro-bind', d, at]));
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
  // A writable path not there is bound by nothing: bubblewrap binds only what is there, and the directory it would be
  // born in stays as the root has it, read-only. Opening that directory instead let a worker make any new name in your
  // `.git`.
  // Mount order is the whole boundary here, because a later mount covers an earlier one. A directory that has to
  // be hidden *inside* a path the worker writes — the secrets in a home it owns — must be hidden after that path
  // is bound, or the bind puts them back (E55 read a planted key straight out of `.codex` on Linux). A directory
  // that *contains* one — Briefy's own home, which is where every worktree lives — must be hidden before, or the
  // hiding takes the worktree with it. So: hide, bind what must survive, hide again inside those binds.
  const within = (p: string): boolean => ownPaths.some((o) => p === o || p.startsWith(`${o}${sep}`));
  const tmpfs = (list: readonly string[]): readonly string[] => list.flatMap((d) => ['--tmpfs', d]);
  const owners = reals(existing([paths.toolOwners]));
  // Briefy's home, a tmpfs here, is sealed last as seatbelt reads it: passed through to what is bound in it, never listed.
  // Not where another hiding holds it: bubblewrap stops the spawn on a chmod of what a tmpfs took away.
  const hiddenAfter = [...dirs.filter(within), ...owners];
  const briefySealed = reals(existing([paths.home])).filter((b) => ![...dirs, ...owners].some((h) => b.startsWith(`${h}${sep}`))).flatMap((b) => ['--chmod', '0111', b]);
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
  // correct flags"), which took every Linux worker down with it (CI, ubuntu). The home's own tmpfs is sealed last
  // instead (`home.sealed`): a write to the home is refused, as the root's bind refused it. It is told what is hidden,
  // and seals nothing a hiding after the home's mounts took away.
  const held = [
    ...home.after,
    ...readOnlyMounts(s, ownPaths), ...guardPinMounts(s, ownPaths),
    ...tmpfs(dirs.filter(within)),
    ...vendor, ...way,
    ...answersMounts(s), ...readMounts(s),
    ...pinnedMounts(s), ...guardedMounts(s), ...blankMounts(s),
    ...shared,
    ...files.flatMap((f) => ['--ro-bind', over, f]),
    ...tmpfs(owners),
  ];
  return [
    '--die-with-parent', NEW_SESSION,
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', TMP,
    // A closed home is hidden whole, and only its reads come back, read-only, before anything is bound into it.
    ...(s.closed === undefined ? [] : ['--tmpfs', real(s.home), ...reals(existing(s.closed)).flatMap((p) => ['--ro-bind', p, p])]),
    ...home.before,
    ...tmpfs(dirs.filter((d) => !within(d))),
    ...ownPaths.flatMap((d) => ['--bind', d, d]), ...turnHolds(ownPaths),
    ...held, ...turnMounts(ownPaths, held),
    ...home.sealed({ before: dirs.filter((d) => !within(d)), after: hiddenAfter }),
    ...briefySealed,
    ...isolated,
    '--setenv', JAILED, 'bwrap',
    ...gitEnv().flatMap(([name, value]) => ['--setenv', name, value]),
    '--',
  ];
};

/** A worker steps down the scheduler (`WORKER.niceness`) so the daemon and the client keep the machine: a
 *  worker's own `tsc` and test suite on every core is what the user reads as the app stopping. Every confined command
 *  goes through here — the seatbelt, the namespace and the explicit off switch alike — and `unjailed()` does not: the
 *  developer's own `!` shell runs at their priority. `nice(1)` is on the PATH on macOS and every Linux, and outside the
 *  jail so no profile has to admit it: the scheduler is asked before the sandbox is entered, and the confined process
 *  inherits the priority. */
const gentle = (j: Jailed): Jailed => ({ file: 'nice', args: ['-n', String(WORKER.niceness), j.file, ...j.args] });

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

export const jailFor = (given: JailSpec): Jail => jailOf(given, gentle);

/** `step`: how what the jail wraps takes its place on the scheduler. What a CLI outside the jail starts (`forCli`) takes none:
 *  it inherits the CLI's own (`outside`). A second one would put it at the lowest priority there is, where macOS refuses
 *  the `nice(3)` a shell gives its background jobs. */
const jailOf = (given: JailSpec, step: (j: Jailed) => Jailed): Jail => {
  // The goal's files are its workers' to write, as the worktree is.
  const spec = withPrograms(withNamed(given)), guarded = spec.shells === undefined || spec.guarded.includes(spec.shells) ? spec : { ...spec, guarded: [...spec.guarded, spec.shells] };
  const s = guarded.goalFiles === undefined || guarded.writable.includes(guarded.goalFiles) ? guarded : { ...guarded, writable: [...guarded.writable, guarded.goalFiles] };
  readyCaches(s);
  const confined = confinement(s);
  const wrap = (f: Jail['wrap'], o: { readonly kept: boolean }): Jail['wrap'] => { const run = inScratch(f, s, o); return (file, args) => step(run(file, args)); };
  const jail: Jail = { ...confined, ...(s.scratch === undefined ? {} : { scratch: s.scratch }), ...(s.shells === undefined ? {} : { shells: s.shells }), ...(s.goalFiles === undefined ? {} : { goalFiles: s.goalFiles }), ...(s.shown === undefined ? {} : { shown: s.shown }), wrap: checkWrap(s, wrap(confined.wrap, { kept: false }), (door, open, installs) => jailOf({ ...s, doors: [door], verifies: open, ...(installs === undefined ? {} : { installs }) }, step).wrap), wrapWorker: wrap(confined.wrapWorker, { kept: false }), wrapOnTty: wrap(confined.wrapOnTty, { kept: true }), forChecks: () => (step === gentle && noDoor(s) && s.noTaskPort !== true ? jail : jailFor({ ...s, net: 'local', doors: [], noTaskPort: undefined })), rules: s.backend === 'off' ? OPEN : jailRules(s), forCli: (open, shut) => jailOf({ ...s, cliOutside: { open, ...(shut === undefined ? {} : { shut }) } }, (j) => j) };
  specifications.set(jail, s); return jail;
};

/** The worker's shell line under bubblewrap: the forwarder as its background job — its own runtime, the script,
 *  nothing said on the worker's streams, which are the adapter's wire — then the worker in the shell's place.
 *  The runtime is told to be bun for that one job (T13: the compiled binary runs a script no other way); the word
 *  is the forwarder's alone, never the worker's, and node and bun themselves never read it. That job alone starts
 *  in `/`: it needs nothing of the checkout. */
/** How long the shell waits for its forwarder to say it listens, in steps of GNU sleep's: 2 s, then the program runs
 *  anyway — a forwarder that never listens is a jail with no way out, which fails closed and is said on the task
 *  (`way-out.ts`). */
const HOLD_STEPS = 200;
const HOLD_STEP_S = '0.01';
const HOLD = `cd / && ${BE_BUN}=1 "$1" -e "$2" >/dev/null 2>&1 & i=0; while [ ! -e ${READY} ] && [ $i -lt ${String(HOLD_STEPS)} ]; do sleep ${HOLD_STEP_S}; i=$((i+1)); done; shift 2 && exec "$0" "$@"`;

/** The jail under bubblewrap: its prefix, and the forwarder its spawns hold where a port or the proxy is carried across. */
const bubblewrapped = (s: JailSpec): Confined => {
  const bridge = s.net === 'loopback' && s.port !== undefined ? bridgeFor(s.port) : null;
  const egress = [...new Set(carriedIn(s))].map(egressBridgeFor);
  readyBlanks(s);
  const prefix = bwrapArgs(s, bridge, egress);
  const wrap = (file: string, args: readonly string[]): Jailed => ({ file: 'bwrap', args: [...prefix, file, ...args] });
  // One forwarder at most: a jail is `loopback` or `proxied`, never both. The way out is every process's — each
  // spawn is a namespace of its own, a check's and an install's as much as the worker's.
  const script = bridge !== null ? insideScript(bridge) : egress.length > 0 ? egressScript(egress) : null;
  const held = (w: typeof wrap) => (file: string, args: readonly string[]): Jailed => (script === null ? w(file, args) : w('/bin/sh', ['-c', HOLD, file, RUNTIME, script, ...args]));
  // A program on its own pseudo-terminal keeps it as its terminal: `--new-session` left it none, so Ctrl+C
  // reached nothing and a shell ran without job control. What that flag guards against is TIOCSTI — typing
  // into a terminal someone else reads — and this one was opened for the program alone (`pty.ts`): every byte typed
  // into it reaches only the program and what it started, all inside the namespace (2026-09-26).
  const onTty = prefix.filter((a) => a !== NEW_SESSION);
  const wrapOnTty = held((file, args) => ({ file: 'bwrap', args: [...onTty, file, ...args] }));
  return { backend: s.backend, net: s.net, bridge, wrap: egress.length === 0 ? wrap : held(wrap), wrapWorker: held(wrap), wrapOnTty, viewing: viewingOf(prefix) };
};

const confinement = (s: JailSpec): Confined => {
  switch (s.backend) {
    case 'seatbelt': {
      const profile = seatbeltProfile(s);
      const wrap = (file: string, args: readonly string[]): Jailed => ({ file: SEATBELT, args: ['-p', profile, ...marked(), file, ...args] });
      return { backend: s.backend, net: s.net, bridge: null, wrap, wrapWorker: wrap, wrapOnTty: (file, args) => onOwnTty(profile, marked(), file, args), viewing: null };
    }
    case 'bwrap':
      return bubblewrapped(s);
    case 'off': {
      const wrap = (file: string, args: readonly string[]): Jailed => ({ file, args });
      return { backend: s.backend, net: s.net, bridge: null, wrap, wrapWorker: wrap, wrapOnTty: wrap, viewing: null };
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
    ? { file: ZSH, args: ['-fc', `[[ -n $TTY ]] && own="(literal \\"$TTY\\")" && exec ${SEATBELT} -p "\${0//$1/$own}" "\${@:2}"`, profile, TTY_MARK, ...mark, file, ...args] }
    : { file: '/bin/sh', args: ['-c', `t=$(tty) && p=$(printf '%s' "$0" | sed "s|${TTY_MARK.replaceAll('"', '\\"')}|(literal \\"$t\\")|g") && exec ${SEATBELT} -p "$p" "$@"`, profile, ...mark, file, ...args] };

/** The jail this machine can build for `spec`, or why it cannot — what an eval that confines a process asks. */
export const detectedJail = (spec: Omit<JailSpec, 'backend'>): Result<Jail, string> => {
  const backend = detectJailBackend();
  return backend.ok ? ok(jailFor({ ...spec, backend: backend.value })) : backend;
};

/** No confinement, on purpose and named: the developer's own `!` shell runs in their own checkout as them. */
export const unjailed = (): Jail => ({ backend: 'off', net: 'https', bridge: null, wrap: (file, args) => ({ file, args }), wrapWorker: (file, args) => ({ file, args }), wrapOnTty: (file, args) => ({ file, args }), forChecks: unjailed, rules: OPEN, forCli: () => unjailed(), viewing: null });

/** A jail for a checkout the daemon verifies itself — a goal's integrated branch: same boundary, nothing extra. */
export const jailForCheckout = (backend: JailBackend, worktree: string, git: { readonly writable: readonly string[]; readonly guarded: readonly string[]; readonly closed?: readonly string[] } & Pick<JailSpec, 'linked'>): Jail =>
  jailFor({ backend, worktree, writable: git.writable, net: 'none', home: homedir(), denied: [], guarded: git.guarded, vendor: [], cache: tmpdir(), ...(git.closed === undefined ? {} : { closed: git.closed }), ...(git.linked === undefined ? {} : { linked: git.linked }) });
