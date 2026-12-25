// A worktree is a fresh checkout, and a fresh checkout has none of the repo's installed dependencies.
//
// Both models found that out the hard way in the same session (R27): the implementer ran `npm install` and kept
// it as a lesson, and the reviewer spent ninety seconds of a two-and-a-half minute review discovering it,
// installing, and re-checking — and still reported that it could not run the tests it was reviewing. That is
// real money for a weaker review, on every task, forever.
//
// So link what the repo already has, which is what a developer with a second checkout does by hand. The link is
// a read: the jail matches the path a write really lands on, and the developer's checkout is not in the writable
// set, so a worker writing *through* the link is refused by the kernel (E55, M11.1) — the link never punctures it.
//
// **A spare gets a clone instead** (task row 7, 2026-09-26). A link is read-only to the worker, and more writes
// into an installed folder than `npm install`: Vite keeps its cache in `node_modules/.vite`, and through a link
// every one of them is refused (the films measured it: Vite 8 answered 504 for every dependency,
// `harness/throwaway.ts`). A copy-on-write clone — APFS's clonefile, a reflink on Linux — is the
// checkout's own and costs no disk until something is written into it; it costs time, seconds for a large
// `node_modules`, so it is made for a spare, in the background, and a checkout made on the path of a task still
// links. Where the disk cannot clone, a spare links too. A clone is a snapshot: one the developer has installed
// past since it was made is traded for a link when the spare is claimed (`freshenInstalled`).
//
// **`node_modules` is linked a package at a time** (2026-10-13): linked whole, a task's own check could write nothing in
// it — vitest's config bundle (`.vite-temp`) and tsc's incremental cache were refused, and every task on a checkout cut
// on the path of a task read `test ✗` and `typecheck ✗` whatever it did. A folder of its own, each package a
// link and the caches its own, is what `harness/throwaway.ts` already made for a check's checkout; it is made here once.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync, type Dirent } from 'node:fs';
import { lstat, mkdir, readdir, readFile, readlink, stat, symlink, writeFile } from 'node:fs/promises';
import { platform } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { LOCK_FILES } from '../core/changes.js';
import { reached } from './git-pins.js';
import { real } from './jail-paths.js';
import { paths } from '../core/paths.js';
import { attempt, tryCatch, type Result } from '../core/result.js';
import type { Compiled } from '../memory/compile.js';
import { shortWritten, wholeWritten } from './jail-written.js';
import { outOfTheWay } from './left-behind.js';

const run = promisify(execFile);

/** Where a package manager puts what it installed. Only names, never globs: a link is cheap, a wrong link is a
 *  worker editing the wrong tree. **cargo's `target` is not one** (2026-12-10): it is what a build writes, every
 *  time, and a build through a link is refused in the jail — a goal's checkout got the repo's as a link, its own
 *  `cargo test` could not open the build lock, and finished work read as `cargo test ✗`. A checkout builds its own. */
const INSTALLED = new Set(['node_modules', '.venv', 'venv', 'vendor', '.bundle', '.tox', '.gradle']);

/** Whether git ignores this name. A directory git already ignores is one git cannot see through the link
 *  either, so a worker's `git add -A` can never commit it and a diff can never contain it. Anything git tracks
 *  is left alone: it belongs to the branch. Injected, so this module does not have to import the module that
 *  imports it. */
export type Ignored = (name: string) => Promise<boolean>;

/** A folder, or a link to one: a second checkout's install is often a link to the first's (2026-10-14, the bench's own).
 *  Read as nothing, the sibling clone copied the link, and the worker's checks wrote into the owner's install. */
const aFolder = (dir: string, e: Dirent): boolean => {
  if (!e.isSymbolicLink()) return e.isDirectory();
  const target = attempt(() => statSync(join(dir, e.name)));
  return target.ok && target.value.isDirectory();
};

/** What this repo has installed, that a checkout of it would be missing. */
export const installedDirs = async (repo: string, ignored: Ignored): Promise<readonly string[]> => {
  const found = await tryCatch(() => readdir(repo, { withFileTypes: true }));
  if (!found.ok) return [];
  const candidates = found.value.filter((e) => aFolder(repo, e) && INSTALLED.has(e.name)).map((e) => e.name);
  const keep = await Promise.all(candidates.map(async (name) => ((await ignored(name)) && (await holdsPackages(repo, name)) ? name : '')));
  return keep.filter((name) => name !== '');
};

/** Linked a package at a time into a folder of the checkout's own, never as one link: what runs there writes into
 *  it — Vite's `.vite`, a bundler's `.cache` — and in the jail a write through a link into the owner's own packages
 *  is refused (measured: Vite 8 answered 504 for every dependency). So the owner's caches are not linked either —
 *  the checkout makes its own, and never reads theirs — only the packages, and the `.bin` and `.pnpm` they run from. */
export const SPREAD = 'node_modules';
/** What a folder of package links carries, naming where its packages are: how it is read back as linked, empty or not. */
const LINKS_MARK = '.briefy-links';
const RUN_FROM: ReadonlySet<string> = new Set(['.bin', '.pnpm']);
const aPackage = (entry: string): boolean => !entry.startsWith('.') || RUN_FROM.has(entry);

/** **A `node_modules` holding no package is not an install** (the first-run walk, 2026-11-28): one with only a tool's
 *  caches in it — Briefy's own look had made it (`harness/shell.ts buildFolder`) — was linked into every checkout as the
 *  repo's packages. Its worker was told they were installed and not to install, its checks said `tsc: command not
 *  found`, and a sibling's finished install was never taken, because the folder was there (`fromSibling`). Only the
 *  folder read a package at a time; any other installed folder is linked whole, as it is. */
const holdsPackages = async (repo: string, name: string): Promise<boolean> => {
  if (name !== SPREAD) return true;
  const entries = await tryCatch(() => readdir(join(repo, name)));
  return entries.ok && entries.value.some(aPackage);
};

export const within = (dir: string, at: string): boolean => at === dir || at.startsWith(`${dir}${sep}`);

/** **A link of the install points where it points from the checkout**: what it names in the repo's tree is the
 *  checkout's own. A workspace package (`node_modules/@app/ui -> ../../packages/ui`) is the checkout's `packages/ui`,
 *  as an install in the checkout would link it, never the repo's checkout, which is closed to the jail; a link out of
 *  the repo names the same place. Made relative, so the checkout can move. */
const linkAgain = async (from: string, to: string, link: string, place: string): Promise<void> => {
  const at = resolve(dirname(link), await readlink(link));
  await symlink(within(from, at) ? relative(dirname(place), join(to, relative(from, at))) : at, place);
};

/** An entry made in `to` as the repo has it: a link made again (`linkAgain`), anything else linked to the repo's own. */
const placeEntry = async (from: string, to: string, rel: string): Promise<void> => {
  const source = join(from, rel);
  return (await lstat(source)).isSymbolicLink() ? linkAgain(from, to, source, join(to, rel)) : symlink(source, join(to, rel));
};

/** A package of the spread placed (`placeEntry`), or a folder holding links — a scope (`@app`), `.bin` — spread once more. */
const spreadEntry = async (from: string, to: string, rel: string): Promise<void> => {
  const source = join(from, rel), entry = await lstat(source);
  const inside = entry.isDirectory() ? await readdir(source, { withFileTypes: true }) : [];
  if (!inside.some((e) => e.isSymbolicLink())) return placeEntry(from, to, rel);
  await mkdir(join(to, rel));
  await Promise.all(inside.map((child) => placeEntry(from, to, join(rel, child.name))));
};

/** One installed folder linked from `from` into `to`: `node_modules` a package at a time, any other one whole. False
 *  where it could not be made — not an error: the worker installs, as it did before, and says so. */
export const linkInto = async (from: string, to: string, name: string): Promise<boolean> => {
  if (name !== SPREAD) {
    await noteReached(from);
    return (await tryCatch(() => symlink(join(from, name), join(to, name), 'dir'))).ok;
  }
  const made = await tryCatch(async () => {
    await mkdir(join(to, name));
    const entries = (await readdir(join(from, name))).filter(aPackage);
    await Promise.all(entries.map((entry) => spreadEntry(from, to, join(name, entry))));
    await writeFile(join(to, name, LINKS_MARK), join(from, name));
  });
  return made.ok;
};

/** A folder of package links (`linkInto`): linked, though it is a folder — never a clone to trade or to install into. */
const spreadAt = (dir: string): boolean => existsSync(join(dir, LINKS_MARK));

/** Link them into the checkout. Returns what was linked, for the rule that tells the worker not to reinstall. */
export const linkInstalled = async (repo: string, worktree: string, ignored: Ignored): Promise<readonly string[]> => {
  const names = await installedDirs(repo, ignored);
  const made = await Promise.all(names.map(async (name) => ((await linkInto(repo, worktree, name)) ? name : '')));
  return made.filter((name) => name !== '');
};

/** What a checkout holds of the repo's installed folders, and how: linked from the main checkout, or its own clone. */
export type Installed = { readonly linked: readonly string[]; readonly cloned: readonly string[] };

const are = (names: readonly string[]): string => `${names.join(' and ')} ${names.length === 1 ? 'is' : 'are'}`;

/** Said in the worktree's rules, because a worker that does not know they are there will install them again — and
 *  one that does not know a link is shared will install into the developer's own. */
export const sharedRule = (i: Installed): string =>
  [
    ...(i.linked.length === 0 ? [] : [`${are(i.linked)} linked from the main checkout and already installed: use them, and do not install or modify them.`]),
    ...(i.cloned.length === 0 ? [] : [`${are(i.cloned)} this checkout's own copy, already installed from its lockfile: use them; a package you add goes into this copy and nowhere else.`]),
  ].join(' ');

/** Which of them are linked into this checkout right now. A warm slot is made once and claimed later, and the
 *  claim rewrites the rules files from the rules as they are *then* — so the fact was written at slot creation
 *  and deleted at task start, leaving a worker with a symlink into the developer's own checkout and nothing
 *  telling it not to install through it (R20 review). Read from the checkout, so every path that writes rules
 *  can say the same true thing. */
export const linkedIn = async (worktree: string): Promise<readonly string[]> => (await installedIn(worktree)).linked;

/** Both, read from the checkout: a link is linked, a folder of one of those names is the checkout's own. */
export const installedIn = async (worktree: string): Promise<Installed> => {
  const found = await tryCatch(() => readdir(worktree, { withFileTypes: true }));
  const named = found.ok ? found.value.filter((e) => INSTALLED.has(e.name)) : [];
  const linked = named.map((e) => e.isSymbolicLink() || (e.isDirectory() && spreadAt(join(worktree, e.name))));
  return { linked: named.filter((_, i) => linked[i] === true).map((e) => e.name), cloned: named.filter((e, i) => e.isDirectory() && linked[i] !== true).map((e) => e.name) };
};

/** **Which install a checkout's checks would run on**: each installed folder's packages
 *  with when each was last written, followed through links, so a checkout linked to the developer's install and the
 *  developer's own read alike, and a package reinstalled reads as a new install. The caches a run writes (`.vite`)
 *  are left out, as a link leaves them out (`aPackage`): a check that writes one has not changed what it ran on. */
export const installStamp = async (worktree: string): Promise<readonly string[]> => {
  const { linked, cloned } = await installedIn(worktree);
  const stamped = await Promise.all([...linked, ...cloned].sort().map(async (name) => {
    const entries = await tryCatch(() => readdir(join(worktree, name)));
    const kept = (entries.ok ? entries.value : []).filter(aPackage).sort();
    return Promise.all(kept.map(async (entry) => {
      const at = await tryCatch(() => stat(join(worktree, name, entry)));
      return `${name}/${entry}:${at.ok ? String(at.value.mtimeMs) : 'gone'}`;
    }));
  }));
  return stamped.flat();
};

/** **What a checkout reads of the repo it was cut from** (`JailSpec.linked`): the git dir it shares — refs, packs and
 *  config its git reads past the corners it writes — the installed folders linked in from that repo's checkout, and the
 *  folders of its tree those name by a path file (`noteReached`). The rest of the repo's checkout is no part of the
 *  work, and stays closed with the home. Spelled as the disk has them below the repo's folder, which is resolved and
 *  nothing under it: a name of its tree a landed commit made a link stays that link, and opens nothing it names. */
export const linkedOf = ({ common, from }: { readonly common?: string; readonly from?: string | undefined }): readonly string[] => {
  const git = common === undefined ? [] : [real(common)];
  if (from === undefined) return git;
  const at = resolve(from), root = real(at);
  return [...git, ...[...[...INSTALLED].map((name) => join(at, name)), ...(reached.get(at) ?? [])].map((p) => join(root, relative(at, p)))];
};

/** A path file holds a folder a line; a line that starts `import` is code, and `#` a comment (`site` module). A larger
 *  file is no path file. */
const PTH_BYTES = 65_536;
const pthFolders = async (site: string, name: string): Promise<readonly string[]> => {
  const file = join(site, name), size = await stat(file).then((f) => f.size, () => PTH_BYTES + 1);
  if (!name.endsWith('.pth') || size > PTH_BYTES) return [];
  const text = await readFile(file, 'utf8').catch(() => '');
  return text.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#') && !/^import[ \t]/u.test(line)).map((line) => resolve(site, line));
};
/** The site folders of a Python environment: `lib/python3.x/site-packages`. */
const sitesOf = async (env: string): Promise<readonly string[]> =>
  (await readdir(join(env, 'lib')).catch(() => [])).map((version) => join(env, 'lib', version, 'site-packages'));

/** A file that makes its folder a Python project's own, where a flat layout keeps its packages beside everything else. */
const PROJECT: ReadonlySet<string> = new Set(['pyproject.toml', 'setup.py', 'setup.cfg']);
/** What an import finds in a folder: a package's folder, a module's file, an install's metadata (`importlib`). */
const PACKAGE = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const MODULE = /^[\p{L}_][\p{L}\p{N}_]*(?:\.[\w-]+)?\.(?:py|pyc|so|pyd)$/u;
const METADATA = /\.(?:egg|dist)-info$/u;
const imported = (e: Dirent): boolean => PROJECT.has(e.name) || METADATA.test(e.name) || MODULE.test(e.name) || (!e.isFile() && PACKAGE.test(e.name));
/** **What an editable install's folder is opened as**: a source folder (`src`) whole; a project's own folder, or the
 *  repo's, only what an import could find in it: a folder or a module by a name Python can import, whatever it holds, and
 *  not the other files that lie beside, `.env` among them. */
const importedFrom = async (repo: string, folder: string): Promise<readonly string[]> => {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const flat = folder === repo || entries.some((e) => PROJECT.has(e.name));
  return flat ? entries.filter(imported).map((e) => join(folder, e.name)) : [folder];
};

/** **What the repo's installed folders name in its own tree, recorded for its checkouts' jails** (`linkedOf`): an
 *  editable install — uv's, poetry's, `pip install -e` — puts a path file in the environment naming the repo's source
 *  (`repo/src`, or the repo's root for a flat layout, `importedFrom`), which the jail closes with the home. Each folder
 *  is read from the path files themselves, never guessed; one inside an installed folder is opened with it already. Read
 *  as the repo's installs are placed in a checkout, and for a checkout pinned again after a restart (`daemon-git.ts pinFromRepo`). */
export const noteReached = async (repo: string): Promise<void> => {
  const at = resolve(repo), envs = [...INSTALLED].filter((name) => name !== SPREAD).map((name) => join(at, name));
  const sites = (await Promise.all(envs.map(sitesOf))).flat();
  const named = (await Promise.all(sites.map(async (site) => (await Promise.all((await readdir(site).catch(() => [])).map((name) => pthFolders(site, name)))).flat()))).flat();
  const folders = [...new Set(named)].filter((f) => within(at, f) && !envs.some((e) => within(e, f)));
  reached.set(at, [...new Set((await Promise.all(folders.map((f) => importedFrom(at, f)))).flat())]);
};

/** Whether a name is one of the installed folders a checkout holds as Briefy's copy of the repo's own. */
export const isInstalledName = (name: string): boolean => INSTALLED.has(name);

/** The rules this worktree gets, with the one fact only this worktree knows. */
export const withShared = (c: Compiled, installed: Installed): Compiled => {
  const said = sharedRule(installed);
  return said === '' ? c : { ...c, rules: `${c.rules}\n- ${said}` };
};

/** The folder cloned, copy-on-write, or false where this disk (or this platform's `cp`) cannot: nothing half made
 *  is left behind for a link to trip over. A link given is followed (`-H`): a copy of the link is the owner's folder.
 *  `full`: copied whole where it cannot be cloned, as macOS's `cp` does anyway, and a folder alone, never a link. */
export const cloned = async (from: string, to: string, o: { readonly full?: true } = {}): Promise<boolean> => {
  const full = o.full === true, follow = full ? [] : ['-H'];
  const args = platform() === 'darwin' ? ['-c', ...follow, '-R', from, to] : [...follow, '-R', `--reflink=${full ? 'auto' : 'always'}`, from, to];
  const made = await tryCatch(async () => { await run('cp', args); return !full || (await lstat(to)).isDirectory(); });
  if (made.ok && made.value) return true;
  await outOfTheWay(to, basename(to));
  return false;
};

/** One installed folder into a spare: cloned, else linked, else neither — a link that cannot be made is not an
 *  error, as on the cold path. */
const placed = async (repo: string, worktree: string, name: string): Promise<keyof Installed | null> => {
  if (await cloned(join(repo, name), join(worktree, name))) return 'cloned';
  return (await linkInto(repo, worktree, name)) ? 'linked' : null;
};

/** A new checkout's installed folders: cloned for a spare, linked on the path of a task (see the file comment). */
export const installInto = async (repo: string, worktree: string, ignored: Ignored, o: { readonly clone?: true }): Promise<Installed> => {
  await noteReached(repo);
  return o.clone === true ? cloneInstalled(repo, worktree, ignored) : { linked: await linkInstalled(repo, worktree, ignored), cloned: [] };
};

/** For a spare: each installed folder cloned where the disk can, linked where it cannot. */
const cloneInstalled = async (repo: string, worktree: string, ignored: Ignored): Promise<Installed> => {
  const names = await installedDirs(repo, ignored);
  const how = await Promise.all(names.map((name) => placed(repo, worktree, name)));
  return { linked: names.filter((_, i) => how[i] === 'linked'), cloned: names.filter((_, i) => how[i] === 'cloned') };
};

/** **An install that finished**, by the file each manager writes last (`harness/throwaway.ts`, which learnt it). */
const DONE_MARKS: Readonly<Record<string, readonly string[]>> = { node_modules: ['.package-lock.json', '.modules.yaml', '.yarn-state.yml', '.yarn-integrity'], '.venv': ['pyvenv.cfg'] };

/** When the install in `dir/name` last finished, by its manager's own mark; 0 where there is none to read. */
const finishedAt = async (dir: string, name: string): Promise<number> => {
  const at = await Promise.all((DONE_MARKS[name] ?? []).map(async (m) => {
    const read = await tryCatch(() => lstat(join(dir, name, m)));
    return read.ok ? read.value.mtimeMs : 0;
  }));
  return Math.max(0, ...at);
};

/** **A finished task's installed folders, out of its checkout** before it is made a slot (`slots.ts slotFrom`): its
 *  worker may have patched a package, or installed one without saving it, and the lockfile says nothing of either —
 *  so the next task gets the repo's own again, as any new spare does, never the last worker's (review of #933). */
export const vacateInstalled = async (worktree: string): Promise<void> => {
  const { linked, cloned: own } = await installedIn(worktree);
  await Promise.all([...linked, ...own].map((name) => outOfTheWay(join(worktree, name), `${basename(worktree)}-${name}`)));
};

/** A spare being claimed: a clone the developer has installed past since it was made — their own install finished
 *  after the copy was taken — is traded for a link, which is current, and costs the claim nothing: the clone is
 *  moved out of the checkout at once and removed behind it. A folder no manager marks is kept as it is. */
export const freshenInstalled = async (repo: string, worktree: string): Promise<void> => {
  for (const name of (await installedIn(worktree)).cloned) {
    const theirs = await finishedAt(repo, name);
    if (theirs === 0 || theirs <= (await finishedAt(worktree, name))) continue;
    const here = join(worktree, name);
    await outOfTheWay(here, `${basename(worktree)}-${name}`);
    await linkInto(repo, worktree, name);
  }
};


/** **An install that finished**, by the file each manager writes last — a folder alone was a failed `npm ci`'s `.tmp`
 *  (the demo of 2026-09-26: the film's checkout got an empty node_modules and `vite: command not found`). Not `.bin`:
 *  npm makes it early, and proof run 10 copied a heal task's install still under way — no `vite`, main called red. */
const complete = (dir: string, name: string): boolean => (DONE_MARKS[name] ?? []).some((m) => existsSync(join(dir, name, m)));

/** When the install's own mark was written, or null where there is none. */
export const markOf = (dir: string, name: string): number | null => {
  const at = (DONE_MARKS[name] ?? []).map((m) => join(dir, name, m)).find((p) => existsSync(p));
  const stat = at === undefined ? null : attempt(() => statSync(at).mtimeMs);
  return stat?.ok === true ? stat.value : null;
};

/** **The installs a clean install makes again from a lockfile in the same folder**, and those lockfiles: npm's, pnpm's,
 *  yarn's and bun's into `node_modules` (`kept-install.ts FRESH` names each); uv's into the `.venv` beside it, and
 *  poetry's where it keeps the environment in the project, which it names `.venv` too. No other installed folder has
 *  one lockfile that makes it again. */
export const INSTALLED_FROM: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([[SPREAD, LOCK_FILES], ['.venv', ['uv.lock', 'poetry.lock']]]);
export const LOCKS: readonly string[] = [...INSTALLED_FROM.values()].flat();

/** A checkout's lockfile: where it is, and its text. Two installs from the same bytes are the same install. */
export type Lock = { readonly file: string; readonly text: string };
/** The lockfile a checkout holds, the first of `names`; null where it holds none. */
export const lockOf = (dir: string, names: readonly string[] = LOCKS): Lock | null => {
  const file = names.map((l) => join(dir, l)).find((p) => existsSync(p));
  if (file === undefined) return null;
  const text = shortWritten(file);
  return text === null ? null : { file, text: String(text) };
};

/** The main checkout's own install of `name`, where `dir` may be given a copy of it: made from the lockfile `dir` holds, or
 *  neither has one. `none`: nothing is installed there. `other`: it is another lockfile's, or a link into a task's folder. */
export const installOfMain = async (repo: string, dir: string, name: string): Promise<{ readonly from: string } | 'none' | 'other'> => {
  if (!complete(repo, name)) return 'none';
  const lock = lockOf(dir), from = real(join(repo, name));
  const same = lock === null ? lockOf(repo) === null : await madeFor(repo, name, lock);
  return same && !within(real(paths.home), from) ? { from } : 'other';
};

/** What an install Briefy placed carries (`kept-install.ts`): the key of the lockfile it was made from, so it is known
 *  without a guess — a clone keeps the time its install first finished, older than the lockfile of the checkout it is in. */
export const MADE_FROM = '.briefy-lock';
const KEY_CHARS = 16;
/** The most a mark is read: a key, and room for a line's end. */
const MARK_BYTES = 64;
/** A lockfile as the name its install is kept under: which manager's, and its bytes. */
export const keyOf = (lock: Lock): string => createHash('sha256').update(`${basename(lock.file)}\n${lock.text}`).digest('hex').slice(0, KEY_CHARS);
/** The key Briefy marked the install in `dir/name` with; '' where nothing stands in the mark's place. Null where what stands
 *  there is not a short plain file with a key in it, or cannot be looked at: no lockfile is taken to name that install. */
export const madeFrom = async (dir: string, name: string): Promise<string | null> => {
  const mark = join(dir, name, MADE_FROM);
  const there = await tryCatch(() => lstat(mark));
  if (!there.ok) return 'code' in there.error && there.error.code === 'ENOENT' ? '' : null;
  const read = await tryCatch(async () => String(await wholeWritten(mark, MARK_BYTES)).trim());
  return read.ok && read.value !== '' ? read.value : null;
};

/** **Whether the install in `dir/name` is the one `lock` names**: Briefy's own placing for it, else one beside the same
 *  lockfile text that finished after that lockfile was last written. Every manager writes its mark last, and npm trusts
 *  its own (`node_modules/.package-lock.json`) only where nothing it describes is newer, so a lockfile newer than the mark
 *  is one nobody has installed: main fast-forwarded to a lockfile naming `string-width`, nobody installed, and the same
 *  text read as the same install — every recheck linked the packages from before it and did not load (2026-12-14, #25
 *  and #35). An install no manager marks is taken as it is. */
export const madeFor = async (dir: string, name: string, lock: Lock): Promise<boolean> => {
  const from = await madeFrom(dir, name);
  if (from !== '') return from === keyOf(lock);
  const theirs = lockOf(dir, INSTALLED_FROM.get(name));
  if (theirs?.text !== lock.text) return false;
  const mark = markOf(dir, name);
  const written = await tryCatch(() => stat(theirs.file));
  return mark === null || !written.ok || mark >= written.value.mtimeMs;
};

/** Git, as the caller runs it: the gate's runner, or the pool's queue (`worktree.ts gitIn`). */
export type Git<E = unknown> = (cwd: string, args: readonly string[]) => Promise<Result<string, E>>;

const LISTED = 'worktree ';

/** **Where the repo's packages are installed**: its own checkout, or a checkout of it that has them — a task's, whose
 *  worker installed them. Work that lands on GitHub leaves the owner's checkout with none, and every film of the
 *  owner's run of 2026-09-26 died "the app exited before it answered". `exact` is an install made from this checkout's
 *  lockfile (`madeFor`); `any` is any complete one, the owner's own first. */
export const installsFor = async (git: Git, repo: string, o: { readonly name: string; readonly dir: string }): Promise<{ readonly exact: string | null; readonly any: string | null }> => {
  const listed = await git(repo, ['worktree', 'list', '--porcelain']);
  const trees = listed.ok ? listed.value.split('\n').filter((l) => l.startsWith(LISTED)).map((l) => l.slice(LISTED.length)) : [];
  const candidates = [repo, ...trees.filter((d) => d !== repo)].filter((d) => complete(d, o.name));
  const folders = await Promise.all(candidates.map((d) => tryCatch(() => lstat(join(d, o.name)))));
  const dirs = candidates.filter((_, i) => {
    const folder = folders[i];
    return folder?.ok === true && folder.value.isDirectory();
  });
  const lock = lockOf(o.dir);
  const made = lock === null ? [] : await Promise.all(dirs.map((d) => madeFor(d, o.name, lock)));
  return { exact: dirs.find((_, i) => made[i] === true) ?? null, any: dirs[0] ?? null };
};

const PACKAGES = 'node_modules';

/** **A task on a new project starts with the install its sibling made** (task row 35, 2026-10-01). A checkout takes its
 *  packages from the main checkout, and a project a goal made has none there: across twenty proof runs the workers
 *  restored an unchanged lockfile 229 times — about six seconds each, and the turns spent finding the folder missing —
 *  and wrote "the worktree had no node_modules; run npm ci first" into memory twice in one run. The goal's first task
 *  installs; a checkout cut later from the same lockfile is handed a copy-on-write clone of that install.
 *
 *  Only an identical lockfile and an install that finished, never the nearest one: proof run 9 borrowed an install that
 *  lacked `recharts` and two good PRs were called red (`harness/throwaway.ts`). Only the mark that held still across the
 *  copy (proof run 19: npm empties the folder before it installs again). Only `node_modules`: a virtualenv writes its own
 *  absolute path into its config and scripts, so a copy at another path runs the first one's interpreter. Where the
 *  disk cannot clone, nothing is copied and the worker installs, as before. True when the checkout got the clone. */
const fromSibling = async (git: Git, repo: string, worktree: string): Promise<boolean> => {
  if (existsSync(join(worktree, PACKAGES))) return false;
  const { exact } = await installsFor(git, repo, { name: PACKAGES, dir: worktree });
  if (exact === null) return false;
  const before = markOf(exact, PACKAGES);
  if ((await cloned(join(exact, PACKAGES), join(worktree, PACKAGES))) && before !== null && markOf(exact, PACKAGES) === before) return true;
  await outOfTheWay(join(worktree, PACKAGES), `${basename(worktree)}-${PACKAGES}`);
  return false;
};

/** What the main checkout gave, or — where it gave no packages — the install a sibling made from the same lockfile. */
export const siblingOr = async (git: Git, repo: string, worktree: string, given: Installed): Promise<Installed> => ((await fromSibling(git, repo, worktree)) ? installedIn(worktree) : given);
