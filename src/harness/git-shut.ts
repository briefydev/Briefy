// **The git tool runs no program a shell line could have put there** (2026-12-03). The git tool's git runs as the
// person, outside the jail; the chat's shell lines run in a jail that, at auto-edits and above, writes the project's
// work tree (`harness/shell.ts shellJail`). Its git store stays closed to them, but three ways led from a file the jail
// writes to a program the git tool then ran unjailed, each reproduced before this change on git 2.55:
//  · a hook: `core.hooksPath=.husky` (Husky's own setting) and a line that wrote `.husky/pre-commit` — the git tool's
//    `commit -m` ran it. Any hook, `.git/hooks` too, also runs the project's own scripts (`npm test`, lint-staged),
//    which the jail writes as well;
//  · an include: a repo config with `include.path=../.gitconfig` and a line that wrote that file with a
//    `core.fsmonitor` or a `filter.<name>.clean` (and a `.gitattributes` naming it) — `status` and `add` ran both;
//  · a nested repo: a submodule whose `.git` a line replaced with a folder of its own config — the superproject's
//    `status` ran `git status` inside it (`GIT_TRACE`: `cd sub; GIT_DIR=.git git status --porcelain=2`), and with it
//    that config's programs.
// So the hooks and the fsmonitor are off (`daemon-git.ts CLOSED`, the daemon's own closure for a worker's checkout:
// `git help config`, core.hooksPath: "Git will try to find your hooks in that directory"), git never enters a nested
// repo's work tree, and a config that reads a file the jail can write is refused before any git runs.
// **No hook runs for the chat's own commit or push.** Running one in the jail was not possible: the jail keeps the git
// store closed, and a commit writes it. The repo's checks still run where its PR is checked. The person's own config
// (`credential.helper`, `core.sshCommand`, `gpg.program`) is left as it is: it lives where no jail writes, and a
// push needs it.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { err, tryCatch } from '../core/result.js';
import { CLOSED } from '../workers/daemon-git.js';
import { gitIn } from '../workers/worktree.js';
import { programsOf, realOf, within, writableRemote, writablePlaces } from './git-programs.js';

/** git's own options before every verb the git tool runs. `diff.ignoreSubmodules=dirty` keeps a submodule's moved commit
 *  in view and never looks into its work tree, which is what ran git there (measured: `status`, `status --porcelain=v2`
 *  and `commit` started no git in the submodule with it, and did with `none`); the recursions that fetch, push or walk
 *  submodules are off. `-c` wins over every config file and is handed on to any git that git starts. */
const NESTED_SHUT: readonly string[] = [
  '-c', 'diff.ignoreSubmodules=dirty',
  '-c', 'diff.submodule=short',
  '-c', 'status.submoduleSummary=false',
  '-c', 'submodule.recurse=false',
  '-c', 'fetch.recurseSubmodules=false',
  '-c', 'push.recurseSubmodules=no',
];
export const SHUT: readonly string[] = [...CLOSED, ...NESTED_SHUT];
/** What `daemon-git.ts daemonGit` adds to its own `CLOSED` for a read of the person's checkout (`checkout-now.ts`). */
export const SHUT_PAST_CLOSED: readonly string[] = NESTED_SHUT;

/** **The same settings for a program that starts git itself** (`gh pr create --fill`): git reads `GIT_CONFIG_COUNT`,
 *  `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>` as if each were a `-c` (`git help config`, ENVIRONMENT). */
export const shutEnv = (): Readonly<Record<string, string>> => {
  const pairs = SHUT.filter((a) => a !== '-c').map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)] as const);
  const entries: [string, string][] = [['GIT_CONFIG_COUNT', String(pairs.length)], ...pairs.flatMap(([key, value], n): [string, string][] => [[`GIT_CONFIG_KEY_${String(n)}`, key], [`GIT_CONFIG_VALUE_${String(n)}`, value]])];
  return Object.fromEntries(entries);
};

/** A flag that would send git into a nested repo anyway: `--recurse-submodules`, a weaker `--ignore-submodules`, or a
 *  submodule's change shown inline (`--submodule=diff`, `=log`, bare `--submodule`): git diffs inside it, with the
 *  config a line put there (the review of #594: its `diff.external` ran). A `diff.submodule` handed in by `-c` too: the
 *  command line beats `SHUT`'s own `diff.submodule=short`. */
export const NESTED = /^(?:--(?:recurse-submodules(?!=(?:no|false)$)|ignore-submodules=(?!(?:dirty|all)$)|submodule(?!=short$))|diff\.submodule\b)/iu;

/** git with the closed options and nothing read past them: what this file's own reads of the repo use. */
const closedGit = (repo: string, args: readonly string[]): ReturnType<typeof gitIn> => gitIn(repo, args, { closed: SHUT });

/** The verbs that reach a remote, with the programs that does (`git-programs.ts REACHER`) and its hooks. */
const REACHES: ReadonlySet<string> = new Set(['push', 'fetch', 'pull', 'ls-remote', 'lfs', 'remote']);
/** A verb and its words, past `-c k=v` and the other options before it. */
const verbAndRest = (args: readonly string[]): { readonly verb: string; readonly rest: readonly string[] } => {
  let at = 0;
  while (at < args.length && (args[at] ?? '').startsWith('-')) at += args[at] === '-c' || args[at] === '-C' ? PAIR : 1;
  return { verb: args[at] ?? '', rest: args.slice(at + 1) };
};
/** The remotes a reaching line names — the first word that is no flag (past `lfs push`), or every configured one. */
const remotesOf = (verb: string, rest: readonly string[], all: readonly string[]): readonly string[] => {
  const words = rest.filter((a) => !a.startsWith('-')).slice(verb === 'lfs' || verb === 'remote' ? 1 : 0);
  return words[0] === undefined ? all : [words[0]];
};

/** **The git tool's one run** (`git-programs.ts`): the closed options, and every driver the config names that a line
 *  could change overridden; `add` is refused where one is, since a shut filter would stage other content than the
 *  repo's own; a push or fetch is refused where its own programs or the remote's folder are a line's to write. */
export const shutGit = async (repo: string, args: readonly string[]): ReturnType<typeof gitIn> => {
  const p = await programsOf(repo);
  const { verb, rest } = verbAndRest(args);
  const refused = verb === 'add' ? p.driver : REACHES.has(verb) ? p.reacher ?? (await writableRemote(repo, remotesOf(verb, rest, [...p.urls.keys()]), p)) : null;
  return refused === null ? gitIn(repo, args, { closed: [...SHUT, ...p.overrides] }) : err(new Error(refused));
};

/** `include.path` and `includeIf.<condition>.path`: the files a config reads in, wherever they are or will be. */
const INCLUDE = /^include(?:if\..*)?\.path$/iu;
/** One value as `config --list --show-origin -z` gives it: `<origin>\0<key>\n<value>\0`. */
type Listed = { readonly origin: string; readonly key: string; readonly value: string };
const listedOf = (listed: string): readonly Listed[] => {
  const fields = listed.split('\0');
  return fields.flatMap((origin, at) => {
    if (at % PAIR !== 0 || at + 1 >= fields.length) return [];
    const [key = '', value = ''] = (fields[at + 1] ?? '').split('\n');
    return [{ origin, key, value }];
  });
};
const PAIR = 2;
/** The file an include names, as git finds it: `~/` is the home, and a relative path is beside the file naming it. */
const included = (value: string, from: string): string => (value.startsWith('~/') ? join(homedir(), value.slice('~/'.length)) : isAbsolute(value) ? value : resolve(dirname(from), value));
/** The config files git read, and the files their includes name (`git help config`, "Includes"). A relative origin is
 *  the top folder's: git moves there before it reads its config, wherever it was started. */
const configFiles = (listed: string, repo: string): readonly string[] =>
  listedOf(listed).flatMap(({ origin, key, value }) => {
    if (!origin.startsWith('file:')) return [];
    const from = resolve(repo, origin.slice('file:'.length));
    return INCLUDE.test(key) && value !== '' ? [from, included(value, from)] : [from];
  });

/** Where git could not say where the store is: no repo here, most often, and so no repo config to read. */
export const UNREAD_STORE = 'git could not say where this repo keeps its store';

/** Said where the repo git finds is not the one the chat started in. */
export const NOT_SESSIONS = 'this git repo is not the one this chat started in, and a shell line may have made it, so Briefy runs no git outside the jail in it — /init adopts a repo';

/** **A store a shell line could have made or written** (the review of #594): one in the temp folders or the tool caches
 *  (a bare store there, named by a `.git` file a line wrote), or anywhere in the work tree but the session repo's own
 *  `.git`, which the jail keeps closed (`shell-checkout.ts`). */
const madeStore = (store: string, o: { readonly tree: string; readonly own: string; readonly writable: readonly string[] }): boolean =>
  !within(store, o.own) && (within(store, o.tree) || o.writable.some((place) => within(store, place)));

/** **Only the repo the chat started in** (`front.ts`, fixed for the session): a `git init` a line ran in a folder that had
 *  none, or a `.git` it wrote in a subfolder, is another repo — its store and config are the line's own. */
const notSessions = async (o: { readonly top: string; readonly tree: string; readonly stores: readonly string[]; readonly writable: readonly string[] }, session: string): Promise<string | null> => {
  if (session === '' || o.tree !== (await realOf(session))) return `${NOT_SESSIONS} (${o.top})`;
  const own = await realOf(join(o.tree, '.git'));
  return o.stores.some((store) => madeStore(store, { tree: o.tree, own, writable: o.writable })) ? `${NOT_SESSIONS}: its store lies where a shell line writes` : null;
};

/** **Why git may not run here, or null**: a config file — read now, or named by an include, there yet or not — in a
 *  place the jail writes: the work tree past its git store, the temp folders, the tool caches. */
export const plantedConfig = async (repo: string, session: string = repo): Promise<string | null> => {
  const [listed, dirs] = await Promise.all([
    closedGit(repo, ['config', '--list', '--show-origin', '-z']),
    closedGit(repo, ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir']),
  ]);
  // Unread is refused: a config nobody read could be any.
  if (!dirs.ok) return `${UNREAD_STORE}: ${dirs.error.message}`;
  if (!listed.ok) return `git could not list this repo's config: ${listed.error.message}`;
  const [top = repo, ...stores] = dirs.value.split('\n').map((line) => resolve(repo, line.trim()));
  const [tree, trusted, writable] = await Promise.all([realOf(top), Promise.all(stores.map(realOf)), writablePlaces()]);
  const strange = await notSessions({ top, tree, stores: trusted, writable }, session);
  if (strange !== null) return strange;
  for (const file of configFiles(listed.value, top)) {
    const real = await realOf(file);
    if (trusted.some((store) => within(real, store))) continue;
    if (within(real, tree) || writable.some((place) => within(real, place))) return `git runs nothing a shell line could have written, and this repo's git config reads ${file}, where a shell line writes: move that include out of the project and the temp folders, or run git yourself`;
  }
  return null;
};

/** The fsmonitor values that name no program (`git help config`, core.fsmonitor: "If set to true…"; else a hook path). */
const NO_MONITOR = /^(?:|true|false|yes|no|on|off|1|0)$/iu;
/** A gitlink in the index, as `ls-files --stage -z` gives it: a submodule, whose work tree a shell line can replace. */
const GITLINK = /(?:^|\0)160000 /u;

/** **Why a git read the model's own harness runs may not run here, or null** (`tools/own.ts`). That harness runs git
 *  itself, as the person, outside the jail, with the repo's config and none of `SHUT`: Briefy cannot hand it a `-c`.
 *  So a read goes to Briefy's git tool where it could run a program a shell line can reach: a planted config, an
 *  fsmonitor that names a program (it may sit in the tree), or a submodule (`git status` runs git inside it). */
export const unshutRead = async (repo: string, session: string): Promise<string | null> => {
  const planted = await plantedConfig(repo, session);
  // Where git finds no repo at all, the harness's git reads no repo config either; a store it finds but cannot place —
  // a bare one a `.git` file names, say — is refused.
  if (planted?.startsWith(UNREAD_STORE) === true) return (await closedGit(repo, ['rev-parse', '--git-dir'])).ok ? planted : null;
  if (planted !== null) return planted;
  // Read as the config says it, without `SHUT`'s own `core.fsmonitor=false` over it; a read of config runs nothing.
  const [monitor, staged, programs] = await Promise.all([gitIn(repo, ['config', '--get', 'core.fsmonitor']), closedGit(repo, ['ls-files', '--stage', '-z']), programsOf(repo)]);
  // The harness takes no `-c`: a driver a line could change is one it would run (`git-programs.ts`).
  if (programs.driver !== null) return programs.driver;
  if (monitor.ok && !NO_MONITOR.test(monitor.value.trim())) return 'this repo’s core.fsmonitor names a program, which a git read outside Briefy’s git tool would run';
  if (!staged.ok || GITLINK.test(staged.value)) return 'this repo has a submodule, whose work tree a shell line can replace, and a git read outside Briefy’s git tool would run git inside it';
  return null;
};

/** The push flags whose value is the next word, so the remote and the refs are read past them. */
const PUSH_VALUES: ReadonlySet<string> = new Set(['--repo', '--receive-pack', '--exec', '-o', '--push-option']);
/** The remote and the local refs a `push` line names: `[-u] origin a +b:c` is origin, a and b. */
const pushed = (rest: readonly string[]): readonly string[] =>
  rest.filter((a, at) => !a.startsWith('-') && !PUSH_VALUES.has(rest[at - 1] ?? '')).map((a, at) => (at === 0 ? a : a.replace(/^\+/u, '').split(':')[0] ?? ''));
/** A repo that keeps files in Git LFS: a tracked `.gitattributes` names its filter. */
const usesLfs = async (repo: string): Promise<boolean> => {
  const files = await closedGit(repo, ['ls-files', '-z', '--', ':(glob)**/.gitattributes']);
  for (const file of files.ok ? files.value.split('\0').filter((f) => f !== '') : []) {
    const text = await tryCatch(() => readFile(join(repo, file), 'utf8'));
    if (text.ok && /\bfilter=lfs\b/u.test(text.value)) return true;
  }
  return false;
};

/** **What a push sends first where the repo keeps files in Git LFS, or why it does not go** (the review of #594): with no
 *  hook running (`SHUT`), git-lfs's own pre-push hook never uploads the files, and the push would land pointers to
 *  objects nobody can fetch. So `git lfs push <remote> <refs>` runs first, with the same settings; a push that names no
 *  remote and branch, or a machine with no git-lfs, is refused with the reason. Null where the push may go. */
export const lfsFirst = async (repo: string, verb: string, rest: readonly string[]): Promise<string | null> => {
  if (verb !== 'push' || !(await usesLfs(repo))) return null;
  const [remote, ...refs] = pushed(rest);
  if (remote === undefined || refs.length === 0 || refs.includes('')) return 'not pushed: this repo keeps files in Git LFS — name the remote and the branch (`push origin <branch>`), so Briefy sends those files first';
  const sent = await shutGit(repo, ['lfs', 'push', remote, ...refs]);
  return sent.ok ? null : `not pushed: this repo keeps files in Git LFS, and sending them first failed (git-lfs must be installed): ${sent.error.message}`;
};
