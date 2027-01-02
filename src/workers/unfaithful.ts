// **Paths git cannot write to this disk as the commit holds them**, read once, the moment a checkout is cut and before
// anyone works in it. The Linux kernel on a Mac taught this: 13 pairs of its file names differ only by letter case, the
// disk keeps one file for each pair, and `git status` reads the other name as edited in a checkout nobody has touched
// (2026-11-12). A line-ending setting over a file committed with other endings does the same to one name, on any disk.
//
// Reproduced 2026-11-16, git 2.55, `core.ignorecase=true`, in a fixture of two case-only names made with `update-index
// --cacheinfo`: a fresh `git worktree add` reads ` M Foo.c`. With `Inc/same.h` and `inc/same.h`, `git add -A` and
// `git commit -a` both die (`will not add file alias`), and `git rebase` always refuses (`You have unstaged changes`).
//
// One owner for what follows:
//  1. Git is told to leave every such name alone (skip-worktree: "this entry is not in the working tree as the index
//     holds it"), so the checkout reads clean to every git command, Briefy's and the worker's: on the same fixture
//     `git add -A`, `git commit -a` and `git rebase` then work and pass these names by.
//  2. The names are recorded where no worker can write (Briefy's home), with the bytes their file held at the cut: the
//     verifier's guard against edits hidden behind an index bit asks here which bits are Briefy's (`unfaithfulNames`).
//  3. A change to such a file is named as uncommitted work (`withUnfaithfulEdits`) and refused in plain words
//     (`unfaithfulSaid`): no commit made here can hold it. The worker is told before it starts (`rulesFor`), and you
//     on the task's start line (`unfaithfulNotice`).
// What it gives up (measured, same fixture): git refuses to move this checkout's HEAD across a commit that changes the
// name whose file is not on disk (`Your local changes … would be overwritten`), as it refused every rebase before.
import { changesOf } from '../core/changes.js';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readlink, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { paths, writeOwnerOnly } from '../core/paths.js';
import { attempt, ok, tryCatch, type Result } from '../core/result.js';
import type { Compiled } from '../memory/compile.js';
import { daemonGit } from './daemon-git.js';
import { withShared, type Installed } from './deps.js';
import { unreachedRules } from './unreached.js';
import { wholeWritten } from './jail-written.js';

/** The names that are one file on this disk — one name alone where none shares its file — and that file's bytes at
 *  the cut. `at`: the commit the checkout was cut at, whose tree its index then held. */
const group = z.object({ names: z.array(z.string()).min(1), raw: z.string() });
const held = z.object({ at: z.string(), groups: z.array(group).min(1) });
type Group = z.infer<typeof group>;
type Held = z.infer<typeof held>;

/** Git in the checkout as its caller runs it, stdout as git wrote it; `input` is written to its stdin. */
type GitIn = (args: readonly string[], input?: string) => Promise<Result<string, Error>>;

/** What each checkout was cut with, by its real folder: read from Briefy's home once, then kept here. Every read and
 *  write of the record is asynchronous: this runs on the daemon's loop (`daemon-loop.test.ts`, design §4.1). */
const known = new Map<string, Held | null>();
const KEY_CHARS = 32;
/** The checkout by its real folder: one caller names it through `/tmp`, the next through `/private/tmp`. */
const keyOf = async (dir: string): Promise<string> => {
  const real = await tryCatch(() => realpath(dir));
  return real.ok ? real.value : resolve(dir);
};
const fileIn = (folder: string, key: string): string => join(folder, `${createHash('sha256').update(key).digest('hex').slice(0, KEY_CHARS)}.json`);
const fileOf = (key: string): string => fileIn(paths.unfaithful, key);
/** One small file per checkout in `folder`, named by its real folder, as this record is: what git ignored at its cut
 *  is kept so too (`ignored-aside.ts`). */
export const checkoutFile = async (folder: string, dir: string): Promise<string> => fileIn(folder, await keyOf(dir));

/** Such a file read in its `shape`; null where there is none, or it is not in that shape. */
export const checkoutRecord = async <T>(file: string, shape: z.ZodType<T>): Promise<T | null> => {
  const text = await tryCatch(() => readFile(file, 'utf8'));
  const parsed = text.ok ? attempt(() => shape.safeParse(JSON.parse(text.value))) : text;
  return parsed.ok && parsed.value.success ? parsed.value.data : null;
};
const read = (key: string): Promise<Held | null> => checkoutRecord(fileOf(key), held);

const heldIn = async (dir: string): Promise<Held | null> => {
  const key = await keyOf(dir);
  if (!known.has(key)) known.set(key, await read(key));
  return known.get(key) ?? null;
};

/** The record kept — or, with none, one an earlier checkout left at this folder dropped. */
const keep = async (key: string, record: Held | null): Promise<void> => {
  if (record === null) await rm(fileOf(key), { force: true });
  else {
    await mkdir(paths.unfaithful, { recursive: true });
    await writeOwnerOnly(fileOf(key), JSON.stringify(record));
  }
  known.set(key, record);
};

/** Asked before a checkout is removed, while its folder still resolves; what it answers forgets the record. */
export const unfaithfulForgetter = async (dir: string): Promise<() => Promise<void>> => {
  const key = await keyOf(dir);
  return async () => { toldIn.delete(dir); await tryCatch(() => keep(key, null)); };
};

const GONE = 'gone';
/** What a path holds on disk, as bytes: no git filter read, so a change to `.gitattributes` is not a change here. A
 *  link is its target's name, never followed. */
const rawOf = async (file: string): Promise<string> => {
  const at = await tryCatch(() => lstat(file));
  if (!at.ok) return GONE;
  if (at.value.isSymbolicLink()) {
    const to = await tryCatch(() => readlink(file));
    return to.ok ? `link:${to.value}` : GONE;
  }
  const bytes = await tryCatch(() => wholeWritten(file));
  return bytes.ok ? createHash('sha256').update(bytes.value).digest('hex') : GONE;
};

/** `git status --porcelain -z`: two status letters, a space, the path, NUL. Nothing is staged in a checkout just cut,
 *  so no entry carries a second path. */
const STATUS: readonly string[] = ['status', '--porcelain', '-z'];
const PATH_AT = 3;
const UNTRACKED = '??';
type Entry = { readonly xy: string; readonly path: string };
const differing = async (git: GitIn): Promise<Result<readonly Entry[], Error>> => {
  const said = await git(STATUS);
  return said.ok ? ok(said.value.split('\0').filter((l) => l !== '').map((l) => ({ xy: l.slice(0, PATH_AT - 1), path: l.slice(PATH_AT) }))) : said;
};

/** Git's own case folding, which is ASCII's: what `:(icase)` matches by. */
const folded = (path: string): string => path.replace(/[A-Z]/gu, (c) => c.toLowerCase());

/** Past this many paths the repo's trouble is a setting, not a pair of names, and git is not asked for twins: each
 *  name asked is matched against every file of the index. */
const TWINS_ASKED = 200;

/** Every tracked name that reads the same as one of `unfaithful` once letter case is ignored, those included. */
const sameButCase = async (git: GitIn, unfaithful: readonly string[]): Promise<readonly string[]> => {
  if (unfaithful.length > TWINS_ASKED) return unfaithful;
  const listed = await git(['ls-files', '-z', '--', ...unfaithful.map((p) => `:(icase,literal)${p}`)]);
  return listed.ok ? listed.value.split('\0').filter((p) => p !== '') : unfaithful;
};

/** Whether two names are one file here. The disk is asked, never a rule about letter case: one disk folds case,
 *  another folds accents too, and a third folds nothing. */
const oneFile = async (a: string, b: string): Promise<boolean> => {
  const [x, y] = await Promise.all([tryCatch(() => lstat(a)), tryCatch(() => lstat(b))]);
  return x.ok && y.ok && x.value.ino === y.value.ino && x.value.dev === y.value.dev;
};

/** Each unfaithful path with the names that share its file, once per file, and the bytes that file holds now. */
const groupsOf = async (dir: string, git: GitIn, unfaithful: readonly string[]): Promise<readonly Group[]> => {
  const candidates = await sameButCase(git, unfaithful);
  const groups = new Map<string, Group>();
  for (const path of unfaithful) {
    const alike = candidates.filter((c) => c !== path && folded(c) === folded(path));
    const twins = (await Promise.all(alike.map(async (c) => ((await oneFile(join(dir, path), join(dir, c))) ? [c] : [])))).flat();
    const names = [path, ...twins].sort();
    groups.set(names.join('\0'), { names, raw: await rawOf(join(dir, path)) });
  }
  return [...groups.values()];
};

/** Git told to leave `names` alone, and what the checkout still differs by after that. */
const leftAlone = async (git: GitIn, names: readonly string[]): Promise<Result<readonly Entry[], Error>> => {
  const marked = await git(['update-index', '--skip-worktree', '-z', '--stdin'], names.map((n) => `${n}\0`).join(''));
  return marked.ok ? differing(git) : marked;
};

/** **What a checkout just cut cannot hold, set aside before anyone works in it.** Every tracked path that already
 *  differs from its commit, and every name sharing its file, is left alone by git from here on and kept on record.
 *  What comes back is what still differs — nothing, where the checkout now reads clean. Something is left where a file
 *  is untracked (a hook wrote it at checkout, or the disk hands a name back in another Unicode form) or where git will
 *  not keep the mark: under a sparse checkout git clears it from a file it finds on disk (measured, git 2.55). The
 *  caller refuses that checkout, and its record is dropped. */
export const settle = async (dir: string, git: GitIn): Promise<Result<readonly string[], Error>> => {
  const first = await differing(git);
  if (!first.ok) return first;
  const tracked = first.value.filter((e) => e.xy !== UNTRACKED).map((e) => e.path);
  const groups = tracked.length === 0 ? [] : await groupsOf(dir, git, tracked);
  const [left, at] = groups.length === 0 ? [first, ok('')] : [await leftAlone(git, groups.flatMap((g) => g.names)), await git(['rev-parse', 'HEAD'])];
  if (!left.ok) return left;
  if (!at.ok) return at;
  const record = left.value.length > 0 || groups.length === 0 ? null : { at: at.value.trim(), groups: [...groups] };
  const kept = await tryCatch(async () => { await keep(await keyOf(dir), record); });
  return kept.ok ? ok(left.value.map((e) => e.path)) : kept;
};

const namesOf = (record: Held | null): readonly string[] => (record?.groups ?? []).flatMap((g) => g.names);

/** The names git leaves alone on Briefy's word, given when the checkout was cut — never a bit a worker set. */
export const unfaithfulNames = async (dir: string): Promise<ReadonlySet<string>> => new Set(namesOf(await heldIn(dir)));

/** Whether a checkout has such paths: one that has is cut anew, never made a warm slot (`slots.ts slotFrom`), whose
 *  index is written again from the tree without the marks. */
export const hasUnfaithful = async (dir: string): Promise<boolean> => (await heldIn(dir)) !== null;

const literal = (names: readonly string[]): readonly string[] => names.map((n) => `:(literal)${n}`);
/** `git ls-files -s` and `git ls-tree`: mode, a word, the blob, a tab, the path — the word is the stage or the type. */
const LISTED = /^\d+ \S+ ([0-9a-f]+)\t(.+)$/su;
const LISTED_STAGE = /^\d+ ([0-9a-f]+) \d+\t(.+)$/su;
const blobs = (said: Result<string, Error>, line: RegExp): ReadonlyMap<string, string> =>
  new Map((said.ok ? said.value.split('\0') : []).flatMap((l) => { const m = line.exec(l); return m === null ? [] : [[m[2] ?? '', m[1] ?? ''] as const]; }));

/** **Git itself wrote the file**: since the cut, HEAD moved onto a commit that changed one of its names, and the disk
 *  holds exactly that name's new blob. Git writes through the mark then (measured, git 2.55: a fast-forward across a
 *  change to the name whose file is on disk), and that is nobody's edit. A worker writing the other name's text is not
 *  this: that name's blob never moved. */
const gitWrote = async (dir: string, at: string, names: readonly string[]): Promise<boolean> => {
  const git = (args: readonly string[]): Promise<Result<string, Error>> => daemonGit(dir, args, { raw: true });
  const [was, now, disk] = await Promise.all([
    git(['ls-tree', '-z', at, '--', ...literal(names)]), git(['ls-files', '-s', '-z', '--', ...literal(names)]),
    daemonGit(dir, ['hash-object', '--no-filters', '--', names[0] ?? '']),
  ]);
  const [then, index] = [blobs(was, LISTED), blobs(now, LISTED_STAGE)];
  return disk.ok && names.some((n) => index.get(n) !== then.get(n) && index.get(n) === disk.value);
};

/** The recorded names whose file no longer holds what it did at the cut — a worker's edit `git status` cannot show,
 *  because git is told to leave those names alone. */
const changedIn = async (dir: string): Promise<readonly string[]> => {
  const record = await heldIn(dir);
  if (record === null) return [];
  const asCut = async (g: Group): Promise<boolean> => (await rawOf(join(dir, g.names[0] ?? ''))) === g.raw || (await gitWrote(dir, record.at, g.names));
  return (await Promise.all(record.groups.map(async (g) => ((await asCut(g)) ? [] : g.names)))).flat();
};

/** **The checkout's uncommitted work, with what git cannot show of it**: a changed file of these names, and each `hidden`
 *  one (a rules file git could not be given to hold), is named as `git status` would name it, so every reader of that
 *  list — the verifier, a reclaim, a recycle — counts it. */
export const withUnfaithfulEdits = async (dir: string, status: Result<string, Error>, hidden: readonly string[] = []): Promise<Result<string, Error>> => {
  if (!status.ok) return status;
  const changed = await unshownEdits(dir, new Set(status.value.split('\n').map((l) => l.slice(PATH_AT))), hidden);
  return changed.length === 0 ? status : ok(`${status.value}${changed.map((p) => ` M ${p}\n`).join('')}`);
};
/** The same for `status --porcelain -z`, as paths: each whole, a rename by its new name. */
export const withUnfaithfulPaths = async (dir: string, status: Result<string, Error>, hidden: readonly string[] = []): Promise<Result<readonly string[], Error>> => {
  if (!status.ok) return status;
  const paths = changesOf(status.value).map((c) => c.path);
  return ok([...paths, ...(await unshownEdits(dir, new Set(paths), hidden))]);
};
/** The edits git is told to leave alone, and `hidden`, that are not among the paths status `shown`. */
const unshownEdits = async (dir: string, shown: ReadonlySet<string>, hidden: readonly string[] = []): Promise<readonly string[]> =>
  [...new Set([...(await changedIn(dir)), ...hidden])].filter((p) => !shown.has(p));

const NAMED = 12;
/** The first `most` names of a line, and how many more there are. */
export const listed = (names: readonly string[], most: number = NAMED): string => (names.length <= most ? names.join(', ') : `${names.slice(0, most).join(', ')} and ${String(names.length - most)} more`);
const quoted = (path: string): string => (/^[\w./+-]+$/u.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);

/** How every sentence about these files says it: one spelling for the notice, the rule, the refusal and the tests. */
export const UNFAITHFUL = 'cannot be changed here';
const WHY = 'git cannot write them on this disk as the repository holds them: names that differ only by letter case are one file on a disk that ignores case, and a line-ending setting can rewrite a file the same way';

/** What the verifier says before its list of uncommitted paths where one of them is such a name: that the change
 *  cannot be kept, and the one command that puts the file back. '' where none is. */
export const unfaithfulSaid = async (dir: string, uncommitted: string): Promise<string> => {
  const own = await unfaithfulNames(dir);
  const changed = [...new Set(uncommitted.split('\n').map((l) => l.slice(PATH_AT)).filter((p) => own.has(p)))];
  if (changed.length === 0) return '';
  return `${listed(changed)} ${UNFAITHFUL}: ${WHY}. No commit made here can hold the change. Put them back with \`git checkout --ignore-skip-worktree-bits -- ${changed.slice(0, NAMED).map(quoted).join(' ')}\` and leave them alone.\n`;
};

/** What each checkout's rules say its sandbox could not look at (`unreached.ts`), as they were last written. */
const toldIn = new Map<string, string>();
const unreachedLines = (): string => unreachedRules().map((said) => `\n- ${said}`).join('');
/** Whether a look ended or came late since a checkout's rules were written: they are written before the looks its worker's
 *  sandbox is drawn from. */
export const rulesBehind = (dir: string): boolean => (toldIn.get(dir) ?? '') !== unreachedLines();

/** The rules one checkout gets: the compiled ones, what is installed in it (`deps.ts withShared`), where a look at your
 *  folders stopped short, and the files only this checkout knows it cannot change. */
export const rulesFor = async (c: Compiled, dir: string, installed: Installed): Promise<Compiled> => {
  const names = namesOf(await heldIn(dir)), given = withShared(c, installed), unreached = unreachedLines();
  toldIn.set(dir, unreached);
  const shared = unreached === '' ? given : { ...given, rules: `${given.rules}${unreached}` };
  return names.length === 0 ? shared : { ...shared, rules: `${shared.rules}\n- These files ${UNFAITHFUL}: ${listed(names)}. ${WHY}. Leave them exactly as they are, and leave git’s skip-worktree mark on them: a change to one is refused.` };
};

/** What the task's start line says where its checkout has such paths, the way it says a worker runs with no jail
 *  (`reopen.ts startSaid`): which files, and why. '' where it has none. Read from what this process already holds for
 *  that folder — its cut, and the rules written at every claim (`rulesFor`), come first — so no file is read on the
 *  start line; a checkout kept across a restart says nothing here until its record is read again. */
export const unfaithfulNotice = (dir: string): string => {
  const names = namesOf(known.get(dir) ?? null);
  return names.length === 0 ? '' : `${listed(names)} ${UNFAITHFUL} (git cannot write them on this disk as the repository holds them: names that differ only by letter case, or a line-ending setting), so git leaves them alone and a change to one is refused`;
};
