// **What the person's git config runs, read for Briefy's git outside the jail** (the second review of #594). The config
// itself may be the person's own and trusted (`git-shut.ts plantedConfig` checks where it lives), and still name a
// program a shell line can rewrite: `filter.strip.clean=./tools/strip.sh`, a `python -m …` or `npx …` that loads what
// lies in the work tree, `core.sshCommand=!./ssh.sh`. A jail-written `.gitattributes` hangs any configured driver on any
// file, so every driver counts, whatever the attributes say now. Measured on git 2.55: with each untrusted driver
// overridden below, `status`, `diff` and `add` ran none of them; without, a plain `diff` ran all four kinds.
// Work-tree attributes are kept (`--attr-source` would drop `eol`/`text` and Git LFS's own `filter=lfs`): the drivers they
// name are what is shut. And a push or fetch to a folder a line can write runs that folder's own `pre-receive` or
// `upload-pack` hooks as the person, unjailed, whatever `-c` says (a local transport ignores it): refused.
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, resolve, sep } from 'node:path';
import { tryCatch } from '../core/result.js';
import { CLOSED } from '../workers/daemon-git.js';
import { gitIn } from '../workers/worktree.js';
import { toolCaches } from '../workers/jail-paths.js';

export const realOf = async (path: string): Promise<string> => {
  const r = await tryCatch(() => realpath(path));
  return r.ok ? r.value : resolve(path);
};
export const within = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
/** The places past the work tree a jailed line may write: the temp folders (the system's, whatever TMPDIR says) and the
 *  tool caches (`workers/jail-paths.ts toolCaches`). */
export const writablePlaces = (): Promise<readonly string[]> => Promise.all([tmpdir(), '/tmp', '/private/tmp', ...toolCaches()].map(realOf));

type Where = { readonly tree: string; readonly places: readonly string[] };
/** A path no jailed line writes: absolute, and past the work tree and the writable places. */
const outside = async (path: string, w: Where): Promise<boolean> => {
  const real = await realOf(path);
  return !within(real, w.tree) && !w.places.some((place) => within(real, place));
};

/** **A program value Briefy may let git run**: git-lfs as it installs itself, or an absolute program outside every place a
 *  line writes whose arguments name none either. `bare`: a name looked up on PATH counts too (`ssh`, a credential
 *  helper's `osxkeychain`) — never for a driver, which runs in the work tree, where an interpreter loads what lies there. */
const gitLfs = (head: string, args: readonly string[]): boolean => head === 'git-lfs' || (head === 'git' && args[0] === 'lfs');
const headTrusted = async (head: string, w: Where, o: { readonly bare: boolean }): Promise<boolean> => (isAbsolute(head) ? outside(head, w) : o.bare && !head.includes('/'));
const trusted = async (value: string, w: Where, o: { readonly bare: boolean }): Promise<boolean> => {
  const [head = '', ...args] = value.replace(/^!/u, '').trim().split(/\s+/u);
  if (gitLfs(head, args)) return true;
  if (!(await headTrusted(head, w, o))) return false;
  for (const a of args.filter((x) => x.includes('/'))) if (!isAbsolute(a) || !(await outside(a, w))) return false;
  return true;
};

/** Drivers a file's attributes pick, and what each is overridden to: content passed through, a plain `diff -u` of the two
 *  sides git hands an external diff (`$2` and `$5`, GIT_EXTERNAL_DIFF), no merge; a hook or listing of git's own, nothing. */
const DRIVER = /^(filter\..+\.(?:clean|smudge|process)|diff\..+\.(?:textconv|command)|merge\..+\.driver|diff\.external)$|^(?:hook\..+\.command|core\.alternaterefscommand)$/iu;
const DIFF_U = 'sh -c \'diff -u "$2" "$5" || true\' --';
const overrideOf = (key: string): readonly string[] => {
  const filter = /^filter\.(.+)\.process$/iu.exec(key);
  if (filter !== null) return [`${key}=`, `filter.${filter[1] ?? ''}.required=false`, `filter.${filter[1] ?? ''}.clean=cat`, `filter.${filter[1] ?? ''}.smudge=cat`];
  if (/\.(?:clean|smudge|textconv)$/iu.test(key)) return [`${key}=cat`];
  if (/^(?:hook|core)\./iu.test(key)) return [`${key}=true`];
  return /\.driver$/iu.test(key) ? [`${key}=false`] : [`${key}=${DIFF_U}`];
};
/** Programs a push or fetch runs: who you are to the remote, and how it is reached. */
const REACHER = /^(?:credential(?:\..+)?\.helper|core\.sshcommand|core\.askpass|core\.gitproxy|remote\..+\.(?:uploadpack|receivepack))$/iu;
/** A credential helper with no `!` and no `/` is `git credential-<name>`, from git's own programs. */
const helperValue = (key: string, value: string): string => (/\.helper$/iu.test(key) && !value.startsWith('!') && !value.includes('/') ? `git credential-${value}` : value);

/** What git config runs here: the `-c` overrides that shut the untrusted drivers, the first such driver or null, the first
 *  untrusted program a push or fetch would run, and the remotes' URLs, by name. `file`: that config alone, not all of `repo`'s. */
export type Programs = { readonly overrides: readonly string[]; readonly driver: string | null; readonly reacher: string | null; readonly urls: ReadonlyMap<string, readonly string[]> };
const NONE: Programs = { overrides: [], driver: null, reacher: null, urls: new Map() };

const entriesOf = (listed: string): readonly (readonly [string, string])[] =>
  listed.split('\0').filter((e) => e !== '').map((e) => [e.slice(0, Math.max(0, e.indexOf('\n'))) || e, e.includes('\n') ? e.slice(e.indexOf('\n') + 1) : ''] as const);
const said = (key: string, value: string, what: string): string => `this repo's git config runs ${key} = ${value}, a program a shell line can change, so Briefy's git ${what}: run that git yourself`;

export const programsOf = async (repo: string, o: { readonly tree?: string; readonly file?: readonly string[] } = {}): Promise<Programs> => {
  const [listed, top] = await Promise.all([gitIn(repo, ['config', ...(o.file ?? []), '--list', '-z'], { closed: CLOSED }), gitIn(repo, ['rev-parse', '--show-toplevel'], { closed: CLOSED })]);
  if (!listed.ok) return NONE;
  const w: Where = { tree: await realOf(o.tree ?? (top.ok ? top.value : repo)), places: await writablePlaces() };
  const read: Read = { overrides: [], urls: new Map(), driver: null, reacher: null };
  for (const [key, value] of entriesOf(listed.value)) await readOne(read, w, key, value);
  return read;
};
type Read = { overrides: string[]; urls: Map<string, string[]>; driver: string | null; reacher: string | null };
const urlOf = (read: Read, key: string, value: string): void => {
  const name = /^remote\.(.+)\.(?:url|pushurl)$/iu.exec(key)?.[1];
  if (name !== undefined) read.urls.set(name, [...(read.urls.get(name) ?? []), value]);
};
/** One config value, into what is read so far: a remote's URL, a driver to shut, a program a reach would run. */
const readOne = async (read: Read, w: Where, key: string, value: string): Promise<void> => {
  urlOf(read, key, value);
  if (value === '') return;
  if (DRIVER.test(key) && !(await trusted(value, w, { bare: false }))) {
    read.overrides.push(...overrideOf(key).flatMap((kv) => ['-c', kv]));
    if (!/^(?:hook|core)\./iu.test(key)) read.driver ??= said(key, value, 'stages nothing through it');
  } else if (REACHER.test(key) && !(await trusted(helperValue(key, value), w, { bare: true }))) read.reacher ??= said(key, value, 'reaches no remote with it');
};

/** A remote that is a folder on this machine: a path, `~`, or `file://` — not `host:path` or `scheme://`. */
const localPath = (url: string, repo: string): string | null => {
  if (url.startsWith('file://')) return url.slice('file://'.length);
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(url) || /^[^/]+:/u.test(url)) return null;
  return resolve(repo, url);
};
/** **Why a push or fetch to these remotes may not go, or null**: a folder a line could write, whose hooks would run. */
export const writableRemote = async (repo: string, remotes: readonly string[], p: Programs): Promise<string | null> => {
  const w: Where = { tree: await realOf(repo), places: await writablePlaces() };
  for (const remote of remotes) {
    for (const url of p.urls.get(remote) ?? [remote]) {
      const path = localPath(url, repo);
      if (path !== null && !(await outside(path, w))) return `not done: ${url} is a folder a shell line can write, and git would run its hooks as you, outside the jail`;
    }
  }
  return null;
};
