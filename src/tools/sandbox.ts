// **The chat's own shell, in the workers' sandbox.** A line the person did not type runs in the OS's sandbox
// (`workers/jail.ts`) on the chat's folder: the folder and its git store written, the person's logins and keys hidden,
// and the web reached only through a proxy of Briefy's own (`workers/egress.ts`), on the workers' terms: a host on the
// list passes, and any other — a git host or registry of the person's own, an address by number — is the line's card.
// The code hosts and package registries on the list are met at the code-host door (`workers/code-host-door.ts`): a
// push, a publish or any other write there is refused at the request, whatever command, script or alias made it, and
// no login rides through; with the door off, they are cards too. What the person's own git runs later is never the
// line's to write: git's config, hooks and the files that point git at a store, in this repo and in any repo below, nor
// what the plan's own CLI runs from the folder: its settings and its servers. Of Briefy's own home a line reads its logs alone.
// A push or a publish the person allows runs outside the sandbox, as them, one line on their card (`shell.ts`), or
// through the git tool. The chat on the plan's own CLI runs its commands here too, the whole session on one caller,
// through that CLI's command prefix (`harness/own-door.ts`, `workers/jail-prefix.ts`); the Codex chat on a token
// Briefy holds runs its whole process here (`providers/codex-jail.ts`).
import { lstat, mkdir, readdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { paths, toolHome } from '../core/paths.js';
import { repoRoot } from '../core/repo.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { realOf, within } from '../harness/git-programs.js';
import { configFiles, SHUT } from '../harness/git-shut.js';
import { toolCaches } from '../harness/typed-reach.js';
import { unguardedCodeHost } from '../workers/code-host-door.js';
import { egressThrough } from '../workers/egress-link.js';
import { onList, TUNNELS_PER_WORKER, type Egress, type EgressPolicy } from '../workers/egress.js';
import { detectJailBackend, jailFor, ownLog, type JailBackend } from '../workers/jail.js';
import { realFoldersAsync } from '../workers/jail-paths.js';
import type { OwnSandbox, SandboxAlso } from '../providers/types.js';
import { CONFIG_DIR, FOLDER_SERVERS } from '../workers/own-config.js';
import { gitIn } from '../workers/worktree.js';
import type { ToolContext } from './types.js';

/** A line's sandbox: the jail it runs in, what it is told past its own environment — the proxy and the door's trust —
 *  why its folder is read-only where it is, and `done`, which ends its say on the proxy. */
export type Sandbox = OwnSandbox;
/** A line's answer on a site off the list, `host:port`: its card. */
export type Reach = (site: string) => Promise<boolean>;

/** **A site off the list is a card**, as a worker's is (`harness/egress-policy.ts`), asked once a site in a turn. Nothing
 *  reads what passes there, so the card says a yes lets the line write there too: a code host reached by its address,
 *  or one of the person's own, takes a push on that yes. `who`: what reaches it, as the card names it. */
export const siteCards = (context: () => ToolContext, who: string): Reach => {
  const said = new Map<string, Promise<boolean>>();
  let turn = '';
  return (site) => {
    const ctx = context();
    if (ctx.turnId !== turn) { said.clear(); turn = ctx.turnId; }
    const asked = said.get(site) ?? ctx.ask(`${who} reaches ${site}, a site off Briefy’s list. Briefy does not read what it sends there, so a yes lets it write there too: a push, a post, a publish. Allow it?`, ['y', 'n']).then((answer) => answer === 'y');
    said.set(site, asked);
    return asked;
  };
};

/** Each running line's own caller on the proxy, by the password only it is told, and its card for a site. */
const lines = new Map<string, Reach>();
let callers = 0;
const HTTPS = 443;
const siteOf = (host: string, port = HTTPS): string => `${host.includes(':') ? `[${host}]` : host}:${String(port)}`;
/** The workers' terms (`harness/egress-policy.ts`): the list passes, but a code host no door meets; any other site is
 *  the line's card, and a caller no line holds reaches nothing. */
const policy: EgressPolicy = ({ host, workerId, port }) =>
  (onList(host, port) && !unguardedCodeHost(host) ? Promise.resolve(true) : lines.get(workerId)?.(siteOf(host, port)) ?? Promise.resolve(false));
let proxy: Egress | null = null;
/** `strict`: no caller without a line's password gets through, so a worker that reaches this port gains nothing. */
const chatProxy = (): Egress => {
  proxy ??= egressThrough(policy, { tokens: true, tunnels: TUNNELS_PER_WORKER, strict: true });
  return proxy;
};

/** What a line writes and what git runs from there unasked. `unwritten`: patterns no line writes (`JailSpec.unwritten`);
 *  `shut`: why the folder is read-only, or null; `storeShut`: why its git store is, where the folder is written. */
type Places = { readonly root: string; readonly stores: readonly string[]; readonly guarded: readonly string[]; readonly hooks: readonly string[]; readonly unwritten: readonly string[]; readonly shut: string | null; readonly storeShut: string | null };
const placesIn = (root: string, o: Partial<Omit<Places, 'root'>>): Places => ({ root, stores: [], guarded: [], hooks: [], unwritten: [], shut: null, storeShut: null, ...o });
const readOnly = (root: string, why: string): Places => placesIn(root, { shut: why });
/** Why the git store is read-only on bubblewrap, which holds only what is there (`repoPlaces`). */
export const STORE_SHUT = 'this machine’s sandbox (bubblewrap) cannot keep what git would run as the user from a line written there';

/** A path as a pattern matches it literally. */
const literally = (path: string): string => path.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/** Every `.git` below `folder`, a folder or a file, there or made later: a repo of its own, whose config the person's
 *  git reads when they work there, and the superproject's `status` when it is a submodule. `self`: the folder's own too. */
const reposBelow = (folder: string, o: { readonly self: boolean }): string => `^${literally(folder)}/${o.self ? '(.+/)?' : '.+/'}\\.git(/|$)`;
/** Each linked worktree's pointer to its store and its own config, there or made later. */
const worktreePointers = (common: string): string => `^${literally(common)}/worktrees/[^/]+/(commondir|config\\.worktree)$`;

/** The git folder, the shared store, and the hooks folder git runs from, wherever the config points it: three paths
 *  git names from the repo's root, in one call. */
const gitPlaces = async (root: string): Promise<Result<{ readonly gitdir: string; readonly common: string; readonly hooks: string }, string>> => {
  const said = await gitIn(root, ['rev-parse', '--absolute-git-dir', '--git-common-dir', '--git-path', 'hooks']);
  if (!said.ok) return err(said.error.message);
  const [gitdir, common, hooks] = said.value.split('\n').map((line) => resolve(root, line.trim()));
  return gitdir === undefined || common === undefined || hooks === undefined ? err(`git named no store: ${said.value}`) : ok({ gitdir, common, hooks });
};

/** Every config file the person's git reads here, and every file its includes name, there yet or not. */
const configsOf = async (root: string): Promise<Result<readonly string[], string>> => {
  const listed = await gitIn(root, ['config', '--list', '--show-origin', '-z'], { closed: SHUT });
  return listed.ok ? ok(configFiles(listed.value, root)) : err(listed.error.message);
};

const GITLINK = '160000';
/** Each submodule's `.git` in the work tree: the superproject's `status` runs git there, with the config it names.
 *  Needed on bubblewrap alone, which binds what is there: on seatbelt, a pattern holds every `.git` below the root. */
const submodulesOf = async (root: string, backend: JailBackend): Promise<Result<readonly string[], string>> => {
  if (backend === 'seatbelt') return ok([]);
  const staged = await gitIn(root, ['ls-files', '--stage', '-z'], { closed: SHUT });
  if (!staged.ok) return err(staged.error.message);
  return ok(staged.value.split('\0').flatMap((entry) => {
    const [head = '', path = ''] = entry.split('\t');
    return head.startsWith(`${GITLINK} `) && path !== '' ? [join(root, path, '.git')] : [];
  }));
};

/** **What the person's own git runs, or reads to find it, kept from a line**: the config, every file it includes, the
 *  hooks wherever the config points them, a `.git` that is a file, each store's `commondir`, the submodules' stores and
 *  their `.git` in the work tree. On seatbelt, patterns hold what is made later: a repo below the root, a linked
 *  worktree's pointer. Bubblewrap binds only paths that are there, and a `commondir` made later points git at a store
 *  of the line's — so there the git store is read-only whole, and a commit goes through the git tool. */
const repoPlaces = async (root: string, backend: JailBackend): Promise<Result<Places, string>> => {
  const [git, configs, submodules] = await Promise.all([gitPlaces(root), configsOf(root), submodulesOf(root, backend)]);
  if (!git.ok) return git;
  if (!configs.ok) return configs;
  if (!submodules.ok) return submodules;
  const { gitdir, common, hooks } = git.value;
  const pointer = join(root, '.git'), at = await tryCatch(() => lstat(pointer));
  const file = at.ok && !at.value.isDirectory();
  const hookDirs = [...new Set([hooks, join(common, 'hooks')])];
  const stores = [...new Set([gitdir, common])];
  const own = [...configs.value, join(gitdir, 'config.worktree'), join(gitdir, 'commondir'), join(common, 'commondir'), join(common, 'modules'), ...submodules.value];
  const guarded = [...hookDirs, ...own, ...(file ? [pointer] : [])];
  if (backend !== 'seatbelt') return ok(placesIn(root, { guarded: [...guarded, ...stores], hooks: hookDirs, storeShut: STORE_SHUT }));
  const [realRoot, realCommon] = await Promise.all([realOf(root), realOf(common)]);
  return ok(placesIn(root, { stores, guarded, hooks: hookDirs, unwritten: [reposBelow(realRoot, { self: false }), worktreePointers(realCommon)] }));
};

/** **What the plan's own CLI runs from a folder** (`FOLDER_SETTINGS`, `FOLDER_SERVERS`): its settings' `env` and hooks,
 *  and the servers it names, each time it opens there — the chat's own session among them, whose `env` could name
 *  another command prefix, and which reaches a server on the web with headers filled from its own environment. Never a
 *  line's to write. The settings folder is held whole, its own path with it, there or not. Bubblewrap binds only what
 *  is there, so there it is held by an empty read-only one where it is not there yet (`JailSpec.blanks`), and a servers
 *  file only where it is there. */
const cliSay = (folders: readonly string[], backend: JailBackend): { readonly guarded: readonly string[]; readonly blanks: readonly string[] } => {
  const at = [...new Set(folders)];
  const held = at.map((f) => join(f, CONFIG_DIR));
  return { guarded: [...held, ...at.map((f) => join(f, FOLDER_SERVERS))], blanks: backend === 'seatbelt' ? [] : held };
};

const HOME_SHUT = 'it holds your home, whose settings run programs as you';
const NO_PATTERNS = 'it is no git repo, and this machine’s sandbox cannot keep the repos below it from a line';
/** **The folder a line writes, and what stays the person's**: the repo's root where the chat's folder is in one. A
 *  folder that holds the home is read-only: its dot-files and settings run as the person. One that is no repo is
 *  written but for every repo below it, where patterns can hold them. One git could not read is read-only, with why. */
const placesOf = async (cwd: string, backend: JailBackend): Promise<Places> => {
  const top = await repoRoot(cwd);
  if (!top.ok) return readOnly(cwd, top.error);
  const root = top.value === '' ? cwd : top.value;
  const [home, folder] = await Promise.all([realOf(homedir()), realOf(root)]);
  if (within(home, folder)) return readOnly(root, HOME_SHUT);
  if (top.value === '') return backend === 'seatbelt' ? placesIn(root, { unwritten: [reposBelow(folder, { self: true })] }) : readOnly(root, NO_PATTERNS);
  const repo = await repoPlaces(root, backend);
  return repo.ok ? repo.value : readOnly(root, `git could not read it: ${repo.error}`);
};

/** **Briefy's own home, hidden but for its logs** (`ownLog`): the rest holds logins, keys and tokens. Where the folder
 *  holds that home, it is hidden there too, though the folder is written. */
const ownHomeOf = async (root: string): Promise<{ readonly reads: readonly string[]; readonly denied: readonly string[] }> => {
  const [folder, own, names] = await Promise.all([realOf(root), realOf(paths.home), tryCatch(() => readdir(paths.home))]);
  if (!names.ok) return { reads: [], denied: [] };
  return { reads: names.value.map((name) => join(paths.home, name)).filter(ownLog), denied: within(own, folder) ? [paths.home] : [] };
};

/** Why a harness that needs Briefy's ports cannot run whole in the sandbox here: bubblewrap gives a jail a loopback of
 *  its own, and carries only the proxy into it (`workers/forward.ts`). */
const NO_DOORS = 'this machine’s sandbox (bubblewrap) gives it a network of its own, where Briefy’s login forwarder and tool bridge cannot be reached';

/** The backend a sandbox is drawn on, or why there is none for what it is asked to hold. */
const backendFor = (also: Required<SandboxAlso>): Result<JailBackend, string> => {
  const backend = detectJailBackend();
  if (!backend.ok) return backend;
  if (backend.value === 'off') return err('Briefy’s sandbox is off on this machine (BRIEFY_JAIL=off)');
  return backend.value === 'bwrap' && also.doors.length > 0 ? err(NO_DOORS) : backend;
};
const NOTHING_ELSE: Required<SandboxAlso> = { vendor: [], doors: [], reads: [], programs: [] };

/** **The CLI's settings folder made, empty, before the line** (bubblewrap): bubblewrap makes a blank's mount point on the
 *  disk as the line starts, after its undo snapshot, which then counted that empty folder as the line's change. Made
 *  here it is there before, and held read-only over itself as a guarded path. Never where the folder is read-only. */
const madeBefore = async (blanks: readonly string[]): Promise<void> => { for (const blank of blanks) await tryCatch(() => mkdir(blank)); };

/** **The download caches a chat's line writes**: the package managers' own, but none in `~/.cache`, which stays hidden
 *  whole since tools keep logins there too. A line's tools find their cache there in the folder of its own the jail
 *  names in `XDG_CACHE_HOME` (`workers/scratch.ts`). */
export const chatCaches = (home: string = homedir()): readonly string[] => toolCaches(home).filter((cache) => !within(cache, join(home, '.cache')));

/** **The sandbox for one line of the chat's**, or why there is none: no backend on this machine, or the sandbox turned
 *  off. `reach`: the line's card for a site off the list. `given`: what a harness run in it whole needs there. */
export const chatSandbox = async (cwd: string, reach: Reach, given: SandboxAlso = {}): Promise<Result<Sandbox, string>> => {
  const also = { ...NOTHING_ELSE, ...given };
  const backend = backendFor(also);
  if (!backend.ok) return backend;
  const { root, stores, guarded, hooks, unwritten, shut, storeShut } = await placesOf(cwd, backend.value);
  const egress = chatProxy();
  const port = (await egress.listening?.()) ?? egress.port();
  const own = await ownHomeOf(root);
  const say = cliSay([cwd, root], backend.value);
  if (shut === null) await madeBefore(say.blanks);
  const caches = chatCaches();
  // The tool home is opened only where it is there; named in `cache`, its tools build there as a worker's do.
  await realFoldersAsync(paths.home, toolHome());
  const jail = jailFor({
    backend: backend.value, chat: true, worktree: root, home: homedir(), cache: tmpdir(), vendor: also.vendor, pinned: also.vendor, denied: own.denied,
    writable: [...stores, ...caches], guarded: [...guarded, ...say.guarded], blanks: [...hooks, ...say.blanks], reads: [...own.reads, ...also.reads], unwritten,
    ...(shut === null ? {} : { readOnly: { root, writable: caches.filter((cache) => within(cache, root)) } }),
    ...(also.programs.length === 0 ? {} : { shared: also.programs }),
    // The proxy is its one way out, and of Briefy's own ports the only one it reaches but those a harness needs.
    net: 'proxied', proxy: port, doors: [port, ...also.doors],
  });
  callers += 1;
  const caller = `chat-${String(callers)}`;
  lines.set(caller, reach);
  const done = (): void => { lines.delete(caller); egress.release?.(caller); };
  return ok({ jail, env: egress.env(caller), shut, ...(storeShut === null ? {} : { storeShut }), done });
};

/** **The sandbox a harness's own commands run in for its whole session** (`harness/own-door.ts`): one caller on the proxy
 *  until `done`, and a card for a site asked in the turn that reaches it. */
export const sessionSandbox = (context: () => ToolContext, also?: SandboxAlso): Promise<Result<Sandbox, string>> => chatSandbox(context().cwd, siteCards(context, 'A command the chat runs'), also);
