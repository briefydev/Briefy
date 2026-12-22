// **The chat's own shell, in the workers' sandbox.** A line the person did not type runs in the OS's sandbox
// (`workers/jail.ts`) on the chat's folder: the folder and its git store written, the person's logins and keys hidden,
// and the web reached only through a proxy of Briefy's own (`workers/egress.ts`). The proxy lets every host through, as
// the person's own shell reaches them, but meets the code hosts and package registries at the code-host door
// (`workers/code-host-door.ts`): a push, a publish or any other write there is refused at the request, whatever command,
// script or alias made it, and no login rides through. A push or a publish the person allows runs outside the sandbox,
// as them, one line on their card (`shell.ts`).
import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { paths } from '../core/paths.js';
import { repoRoot } from '../core/repo.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { realOf, within } from '../harness/git-programs.js';
import { toolCaches } from '../harness/typed-reach.js';
import { egressThrough } from '../workers/egress-link.js';
import { TUNNELS_PER_WORKER, type Egress } from '../workers/egress.js';
import { detectJailBackend, jailFor, type Jail, type JailBackend } from '../workers/jail.js';
import { gitIn } from '../workers/worktree.js';

/** A line's sandbox: the jail it runs in, and what it is told past its own environment — the proxy and the door's trust. */
export type Sandbox = { readonly jail: Jail; readonly env: Readonly<Record<string, string>> };

/** The proxy's one caller: every line of the chat's, by the password only it is told. */
const CHAT = 'chat';
let proxy: Egress | null = null;
/** Every host, for the chat's lines alone: `strict` lets no caller without the password through, so a worker that
 *  reaches this port gains nothing it was not given. */
const chatProxy = (): Egress => {
  proxy ??= egressThrough(() => Promise.resolve(true), { tokens: true, tunnels: TUNNELS_PER_WORKER, strict: true });
  return proxy;
};

/** What a line writes and what git runs from there unasked. */
type Places = { readonly root: string; readonly stores: readonly string[]; readonly guarded: readonly string[]; readonly hooks: readonly string[] };

/** One path git names from the repo's root. */
const gitPath = async (root: string, args: readonly string[]): Promise<Result<string, string>> => {
  const said = await gitIn(root, ['rev-parse', ...args]);
  return said.ok ? ok(resolve(root, said.value)) : err(said.error.message);
};

/** The git folder, the shared store, and the hooks folder git runs from, wherever the config points it. */
const gitPlaces = async (root: string): Promise<Result<{ readonly gitdir: string; readonly common: string; readonly hooks: string }, string>> => {
  const [gitdir, common, hooks] = await Promise.all([gitPath(root, ['--absolute-git-dir']), gitPath(root, ['--git-common-dir']), gitPath(root, ['--git-path', 'hooks'])]);
  if (!gitdir.ok) return gitdir;
  if (!common.ok) return common;
  return hooks.ok ? ok({ gitdir: gitdir.value, common: common.value, hooks: hooks.value }) : hooks;
};

/** **The folder a line writes, and what stays the person's**: the repo's root where the chat's folder is in one, with its
 *  git folder and shared store (a linked worktree keeps them elsewhere), so a commit runs. Never written: the config,
 *  which can name a program, and the hooks, wherever the config points them — each runs as the person at their next git
 *  command outside the sandbox — and a `.git` that is a file, which names the git folder. */
const placesOf = async (cwd: string): Promise<Result<Places, string>> => {
  const top = await repoRoot(cwd);
  if (!top.ok) return top;
  if (top.value === '') return ok({ root: cwd, stores: [], guarded: [], hooks: [] });
  const root = top.value;
  const git = await gitPlaces(root);
  if (!git.ok) return git;
  const { gitdir, common, hooks } = git.value;
  const pointer = join(root, '.git'), at = await tryCatch(() => lstat(pointer));
  const file = at.ok && !at.value.isDirectory();
  const hookDirs = [...new Set([hooks, join(common, 'hooks')])];
  return ok({ root, stores: [...new Set([gitdir, common])], hooks: hookDirs, guarded: [...hookDirs, join(common, 'config'), join(gitdir, 'config.worktree'), ...(file ? [pointer] : [])] });
};

/** **Briefy's own home, read and never written**: the settings and records the person's shell reads (`JailSpec.reads`).
 *  Where the folder holds that home, it is written by nothing, though the folder is. */
const ownHomeOf = async (backend: JailBackend, root: string): Promise<{ readonly reads: readonly string[]; readonly guarded: readonly string[] }> => {
  if (backend !== 'seatbelt') return { reads: [], guarded: [] };
  const [folder, own] = await Promise.all([realOf(root), realOf(paths.home)]);
  return { reads: [paths.home], guarded: within(own, folder) ? [paths.home] : [] };
};

/** **The sandbox for one line of the chat's**, or why there is none: no backend on this machine, the sandbox turned off,
 *  or a checkout git could not read. */
export const chatSandbox = async (cwd: string): Promise<Result<Sandbox, string>> => {
  const backend = detectJailBackend();
  if (!backend.ok) return backend;
  if (backend.value === 'off') return err('Briefy’s sandbox is off on this machine (BRIEFY_JAIL=off)');
  const places = await placesOf(cwd);
  if (!places.ok) return places;
  const { root, stores, guarded, hooks } = places.value;
  const egress = chatProxy();
  const port = (await egress.listening?.()) ?? egress.port();
  const own = await ownHomeOf(backend.value, root);
  const jail = jailFor({
    backend: backend.value, worktree: root, home: homedir(), vendor: [], denied: [],
    writable: [...stores, ...toolCaches()], guarded: [...guarded, ...own.guarded], blanks: hooks, reads: own.reads,
    // The proxy is its one way out, and of Briefy's own ports the only one it reaches.
    net: 'proxied', proxy: port, doors: [port],
  });
  return ok({ jail, env: egress.env(CHAT) });
};
