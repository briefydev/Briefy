// **The chat's own shell, in the workers' sandbox.** A line the person did not type runs in the OS's sandbox
// (`workers/jail.ts`) on the chat's folder: the folder and its git store written, the person's logins and keys hidden,
// and the web reached only through a proxy of Briefy's own (`workers/egress.ts`), on the workers' terms: a host on the
// list passes, and any other — a git host or registry of the person's own, an address by number — is the line's card.
// The code hosts and package registries on the list are met at the code-host door (`workers/code-host-door.ts`): a
// push, a publish or any other write there is refused at the request, whatever command, script or alias made it, and
// no login rides through; with the door off, they are cards too. What the person's own git runs later is never the
// line's to write: git's config, hooks and the files that point git at a store, in this repo and in any repo below, nor
// what the plan's own CLI runs from the folder: its settings and its servers. Of Briefy's own home a line reads its logs and the chat's own pictures of pages.
// A push or a publish the person allows runs outside the sandbox, as them, one line on their card (`shell.ts`), or
// through the git tool. The chat on the plan's own CLI runs its commands here too, the whole session on one caller,
// through that CLI's command prefix (`harness/own-door.ts`, `workers/jail-prefix.ts`); the Codex chat on a token
// Briefy holds runs its whole process here (`providers/codex-jail.ts`).
import { mkdir, readdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { paths, toolHome } from '../core/paths.js';
import { repoRoot } from '../core/repo.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { realOf, within } from '../harness/git-programs.js';
import { SHUT } from '../harness/git-shut.js';
import { toolCaches } from '../harness/typed-reach.js';
import { readyCacheLogins } from '../workers/cache-logins.js';
import { unguardedCodeHost } from '../workers/code-host-door.js';
import { egressThrough } from '../workers/egress-link.js';
import { onList, TUNNELS_PER_WORKER, type Egress, type EgressPolicy } from '../workers/egress.js';
import { chatReads, detectJailBackend, jailFor, type JailBackend } from '../workers/jail.js';
import { realFoldersAsync } from '../workers/jail-paths.js';
import { chatPictures } from '../workers/scratch.js';
import type { OwnSandbox, SandboxAlso } from '../providers/types.js';
import { CONFIG_DIR } from '../workers/own-config.js';
import { gitIn } from '../workers/worktree.js';
import { cliFiles, gitHeld } from './held-places.js';
import { reposThere, reposWatched, type ReposAside } from './repos-aside.js';
import type { ToolContext } from './types.js';

/** A line's sandbox: the jail it runs in, what it is told past its own environment — the proxy and the door's trust —
 *  why its folder is read-only where it is, and `done`, which ends its say on the proxy. `repos`, where the folder is
 *  written: called as the line starts, it lists the repos below the root, and what it answers moves aside each one the
 *  line made, after it (`repos-aside.ts`). */
export type Sandbox = OwnSandbox & { readonly repos?: () => Promise<() => Promise<ReposAside | null>> };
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

const GITLINK = '160000';
/** Each submodule's `.git` in the work tree, where the superproject's `status` runs git with the config it names, and
 *  every other `.git` below the root: a repo of the person's, or a linked worktree's pointer to its store. Needed on
 *  bubblewrap alone, which binds what is there: on seatbelt, a pattern holds every `.git` below the root. */
const nestedOf = async (root: string, backend: JailBackend): Promise<Result<readonly string[], string>> => {
  if (backend === 'seatbelt') return ok([]);
  const [staged, there] = await Promise.all([gitIn(root, ['ls-files', '--stage', '-z'], { closed: SHUT }), reposThere(root)]);
  if (!staged.ok) return err(staged.error.message);
  return ok([...new Set([...staged.value.split('\0').flatMap((entry) => {
    const [head = '', path = ''] = entry.split('\t');
    return head.startsWith(`${GITLINK} `) && path !== '' ? [join(root, path, '.git')] : [];
  }), ...there])]);
};

/** **What the person's own git runs, or reads to find it, kept from a line**: the config, every file it includes, the
 *  hooks wherever the config points them, a `.git` that is a file, each store's `commondir`, the submodules' stores and
 *  every `.git` in the work tree. On seatbelt, patterns hold what is made later: a repo below the root, a linked
 *  worktree's pointer. Bubblewrap binds only paths that are there, and a `commondir` made later points git at a store
 *  of the line's — so there the git store is read-only whole, and a commit goes through the git tool. Neither holds a
 *  repo a folder renamed into the root brings, nor bubblewrap one made below it: that is moved aside after the line
 *  (`repos-aside.ts`). */
const repoPlaces = async (root: string, backend: JailBackend): Promise<Result<Places, string>> => {
  const [git, nested] = await Promise.all([gitHeld(root), nestedOf(root, backend)]);
  if (!git.ok) return git;
  if (!nested.ok) return nested;
  const { gitdir, common, hooks, held } = git.value;
  const stores = [...new Set([gitdir, common])];
  const guarded = [...held, ...nested.value];
  if (backend !== 'seatbelt') return ok(placesIn(root, { guarded: [...guarded, ...stores], hooks, storeShut: STORE_SHUT }));
  const [realRoot, realCommon] = await Promise.all([realOf(root), realOf(common)]);
  return ok(placesIn(root, { stores, guarded, hooks, unwritten: [reposBelow(realRoot, { self: false }), worktreePointers(realCommon)] }));
};

/** **What the plan's own CLI runs from a folder** (`FOLDER_SETTINGS`, `FOLDER_SERVERS`): its settings' `env` and hooks,
 *  and the servers it names, each time it opens there — the chat's own session among them, whose `env` could name
 *  another command prefix, and which reaches a server on the web with headers filled from its own environment. Never a
 *  line's to write. The settings folder is held whole, its own path with it, there or not. Bubblewrap binds only what
 *  is there, so there it is held by an empty read-only one where it is not there yet (`JailSpec.blanks`), and a servers
 *  file only where it is there. */
const cliSay = (folders: readonly string[], backend: JailBackend): { readonly guarded: readonly string[]; readonly blanks: readonly string[] } => {
  const at = [...new Set(folders)];
  return { guarded: cliFiles(at), blanks: backend === 'seatbelt' ? [] : at.map((f) => join(f, CONFIG_DIR)) };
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

/** **Briefy's own home, hidden but for its logs and the pictures the chat's browser goals took** (`chatReads`), whose folder
 *  is made here, as a jail opens only what is there: the rest holds logins, keys and tokens. Where the folder
 *  holds that home, it is hidden there too, though the folder is written. */
const ownHomeOf = async (root: string): Promise<{ readonly reads: readonly string[]; readonly denied: readonly string[] }> => {
  await realFoldersAsync(paths.home, chatPictures());
  const [folder, own, names] = await Promise.all([realOf(root), realOf(paths.home), tryCatch(() => readdir(paths.home))]);
  if (!names.ok) return { reads: [], denied: [] };
  return { reads: [...names.value.map((name) => join(paths.home, name)).filter(chatReads), chatPictures()], denied: within(own, folder) ? [paths.home] : [] };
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
  // Bubblewrap hides only what is there: a login among the downloads is looked for as the line starts.
  await readyCacheLogins(backend.value);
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
  return ok({ jail, env: egress.env(caller), shut, ...(storeShut === null ? {} : { storeShut }), done, ...(shut === null ? { repos: () => reposWatched(root) } : {}) });
};

/** **The sandbox a harness's own commands run in for its whole session** (`harness/own-door.ts`): one caller on the proxy
 *  until `done`, and a card for a site asked in the turn that reaches it. */
export const sessionSandbox = async (context: () => ToolContext, also?: SandboxAlso): Promise<Result<Sandbox, string>> => {
  // The front opens its chat while it is still being made: the turn is read once it is whole.
  await Promise.resolve();
  return chatSandbox(context().cwd, siteCards(context, 'A command the chat runs'), also);
};
