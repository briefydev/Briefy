// Files inside one root (R3): resolve safely, read, list, search — shared by the front's read-only tools and
// the raw worker's tools. Nothing here writes.
import { mkdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { cutAt, pageOf } from './fit.js';
import { attempt, err, ok, toError, tryCatch, type Result } from './result.js';
import { log } from './log.js';
import { git } from './git-output.js';
import { paths } from './paths.js';
import { walkFiles } from './walk.js';

const SKIP_DIRS: ReadonlySet<string> = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', 'target', '.next', 'vendor']);
const SEARCH_LINE_CHARS = 200;
const MAX_DEPTH = 12;

/** The endings a picture's file has, for a pattern to be made of. */
export const PICTURE_ENDS = String.raw`\.(?:png|jpe?g|webp|gif|heic)`;

/** Whether `path` is `dir` or lies in it — as written, never resolved. */
export const within = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}${sep}`);

/** A path is used only inside the root; anything else is refused before it reaches the disk. */
export const inside = (root: string, path: string): Result<string, string> => {
  const full = resolve(root, path);
  const rel = relative(root, full);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? ok(full) : err(`path leaves the repo: ${path}`);
};

/** The real directory a path names when it is one under `root`, and '' when it is not — the same shape
 *  `repoRoot` answers a question about a directory in. `inside` is lexical: it normalises `..`, it does not
 *  follow a link, so `rules.write`'s "only under <worktrees>" guard let a symlink planted at
 *  `<worktrees>/escape` through and the three rules files landed on whatever it pointed at (bugs.md, driven
 *  2026-09-05). A file that is not there yet has no real path, so the kernel is asked about the *directory* it
 *  lands in; the answer is that resolved directory, and writing into it is what makes the path that was checked
 *  the path that is written to rather than the string the caller handed over (R17). */
export const realDirIn = async (root: string, dir: string): Promise<string> => {
  const real = await tryCatch(async () => ({ top: await realpath(root), full: await realpath(dir) }));
  if (!real.ok) return '';
  const at = inside(real.value.top, real.value.full);
  return at.ok ? at.value : '';
};

/** Run `then` on a path inside the root, or say why not. */
export const withInside = <T>(root: string, path: string, then: (full: string) => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const full = inside(root, path);
  return full.ok ? then(full.value) : Promise.resolve(err(full.error));
};

export const readText = async (full: string): Promise<Result<string, string>> => {
  const r = await tryCatch(() => readFile(full, 'utf8'));
  return r.ok ? ok(r.value) : err(r.error.message);
};

/** At most this many whole lines, and this many characters of them, in one read. */
const READ_LINES = 2000;
const READ_CHARS = 40_000;

/** A file's lines; a final line break ends the last line, it does not open another. */
const linesOf = (text: string): readonly string[] => {
  const lines = text.split('\n');
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines;
};

/** One read of a text from line `from` (and its character `char`), numbered, as many whole lines as fit. A line too
 *  long to fit alone gives its first part, and `nextChar` is where in it the following read goes on, so nothing is out of
 *  reach. `next` is the line the following read starts on, absent at the end. */
export type ReadWindow = { readonly lines: number; readonly from: number; readonly to: number; readonly text: string; readonly next?: number; readonly nextChar?: number };
export const readWindow = (text: string, from: number, char = 0): ReadWindow => {
  const lines = linesOf(text), out: string[] = [];
  let used = 0;
  for (const [i, whole] of lines.slice(from - 1, from - 1 + READ_LINES).entries()) {
    const head = `${String(from + i)}: `, line = i === 0 ? whole.slice(char) : whole;
    if (used + head.length + line.length > READ_CHARS) {
      const cut = cutAt(line, READ_CHARS - head.length);
      if (out.length === 0) return { lines: lines.length, from, to: from, text: `${head}${line.slice(0, cut)}`, next: from, nextChar: char + cut };
      break;
    }
    out.push(`${head}${line}`);
    used += head.length + line.length + 1;
  }
  const to = from + out.length - 1;
  return { lines: lines.length, from, to, text: out.join('\n'), ...(to < lines.length ? { next: to + 1 } : {}) };
};

/** Relative paths of files under `dir`, at most `limit`. */
export const listFiles = async (root: string, dir: string, limit: number): Promise<string[]> => {
  const out: string[] = [];
  await walkFiles(dir, { ...WALK, limit }, (e) => {
    if (!e.isDirectory) out.push(relative(root, e.path));
  });
  // The walk takes the shallow files first so the budget is shared; the list is a tree, so it reads in path order.
  return out.sort();
};

/** A whole listing's bytes: about a hundred a file, so some two million files. */
export const LIST_BYTES = 256_000_000;

/** git's listing of a folder, as every reader asks it: tracked and untracked, its ignore files heeded, NUL between paths. */
export const LIST_ARGS: readonly string[] = ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate', '--'];
/** What a walk leaves out where there is no git to ask (`walk.ts` leaves out every dot name too), and how deep it goes. */
export const WALK = { skip: SKIP_DIRS, maxDepth: MAX_DEPTH } as const;

/** A NUL-separated listing as paths, in the order git gave them. */
export const nulPaths = (listing: string): readonly string[] => listing.split('\0').filter((path) => path !== '');
/** A NUL-separated listing as paths, in path order. */
export const listedPaths = (listing: string): readonly string[] => [...nulPaths(listing)].sort();

/** What runs git's listing in `root`. The developer's own folder takes the plain runner; a tree a worker writes is
 *  listed by the caller's own (`workers/raw-tools.ts`), never by this one. */
type Lister = (root: string, args: readonly string[], maxBuffer: number) => Promise<Result<string, unknown>>;

/** The files under `dir`, relative to `root`, in path order: what git shows (tracked and untracked, its ignore files
 *  heeded) inside a repo, else every file the walk finds. */
export const filesUnder = async (root: string, dir: string, lister: Lister = git): Promise<readonly string[]> => {
  const listed = await lister(root, [...LIST_ARGS, relative(root, dir) || '.'], LIST_BYTES);
  return listed.ok ? listedPaths(listed.value) : listFiles(root, dir, Number.POSITIVE_INFINITY);
};

/** One page of `all`; `next` is where the following page starts, absent on the last. */
export type FilePage = { readonly files: readonly string[]; readonly total: number; readonly next?: number };
/** One page of file paths: the shared page (`fit.ts`), its items under `files`. */
export const filePage = (all: readonly string[], from: number, size: number): FilePage => {
  const { items: files, ...rest } = pageOf(all, from, size);
  return { files, ...rest };
};

/** One page of the files under `dir`. */
export const listPage = async (root: string, dir: string, from: number, size: number): Promise<FilePage> => filePage(await filesUnder(root, dir), from, size);

/** `nextChar`: where in its line a hit's text goes on, when the line is longer than a hit shows: a read of that line
 *  from that character has the rest. */
type Hit = { readonly path: string; readonly line: number; readonly text: string; readonly nextChar?: number };

/** A matching line as a hit shows it: without the space around it, `SEARCH_LINE_CHARS` of it at most. */
const hitOf = (path: string, line: number, whole: string): Hit => {
  const text = whole.trim();
  const cut = cutAt(text, SEARCH_LINE_CHARS);
  return { path, line, text: text.slice(0, cut), ...(cut < text.length ? { nextChar: whole.indexOf(text) + cut } : {}) };
};

/** Inline flags as ripgrep and Python read them — `(?i)`, `(?is)` — which a JavaScript RegExp refuses (task row 95): a
 *  model writes them out of habit, and `(?i)upload|max.?size` fell through to a plain-text search that found nothing in
 *  a runbook saying "max upload size". Taken out, with the flags JavaScript has kept; `x` it has not, and goes. */
const INLINE_FLAGS = /\(\?([imsx]+)\)/gu;
const KEPT_FLAGS = new Set(['m', 's']);

/** The search as a RegExp, case blind; a pattern that is still no RegExp is searched as plain text, and says so. */
const matcherOf = (pattern: string): { readonly re: RegExp; readonly plain: boolean } => {
  const flags = new Set(['i', 'u']);
  const bare = pattern.replace(INLINE_FLAGS, (_: string, said: string) => {
    for (const f of said) if (KEPT_FLAGS.has(f)) flags.add(f);
    return '';
  });
  const re = attempt((): RegExp => new RegExp(bare, [...flags].join('')));
  return re.ok ? { re: re.value, plain: false } : { re: new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'iu'), plain: true };
};

/** What a search found, whether its pattern was read as plain text for want of a RegExp, and where the next page of
 *  hits starts when there are more. */
export type Searched = { readonly hits: readonly Hit[]; readonly plain: boolean; readonly next?: number };
export type SearchScope = { readonly dir: string; readonly from: number; readonly limit: number };

/** Lines matching a regex (or a plain substring) across the files under `dir`: `limit` hits after the first `from`. */
export const searchFiles = async (root: string, pattern: string, scope: SearchScope): Promise<Result<Searched, string>> => {
  const { re: matcher, plain } = matcherOf(pattern);
  const hits: Hit[] = [];
  let seen = 0;
  for (const path of await filesUnder(root, scope.dir)) {
    const text = await readText(resolve(root, path));
    if (!text.ok || text.value.includes('\u0000')) continue;
    for (const [i, line] of text.value.split('\n').entries()) {
      if (!matcher.test(line)) continue;
      seen += 1;
      if (seen <= scope.from) continue;
      if (hits.length === scope.limit) return ok({ hits, plain, next: scope.from + scope.limit });
      hits.push(hitOf(path, i + 1, line));
    }
  }
  return ok({ hits, plain });
};

/** A program that writes as it exits — a shell's history, a server's cache — can land a file while its folder is
 *  taken away, and node's recursive removal then fails ENOTEMPTY (a film's home, 2026-09-26). Tried again, a beat
 *  longer each time, before it is given up. */
const REMOVE_RETRIES = 5;
const REMOVE_RETRY_MS = 50;
export const removeTree = (path: string): Promise<void> => rm(path, { recursive: true, force: true, maxRetries: REMOVE_RETRIES, retryDelay: REMOVE_RETRY_MS });
const saidLeft = (path: string, e: unknown): void => { attempt(() => { log(`could not remove ${path}, which Briefy had set aside: ${toError(e).message}`); }); };
/** **A folder Briefy set aside, removed behind the work that set it aside.** Nobody waits for it, so it never rejects:
 *  one that cannot be removed stays, the daemon's log names it and the reason, and the next start clears it
 *  (`earlier-life.ts afterBoot`). */
export const removeBehind = (path: string): void => { void removeTree(path).catch((e: unknown) => { saidLeft(path, e); }); };

/** Briefy's own trash under `home`, and when something was set aside, as the end of its name says. */
export const trashOf = (home: string): string => join(home, 'trash');
export const asideName = (label: string): string => `${label}-${String(Date.now())}`;
export const setAsideAt = (name: string): number => Number(/-(\d+)$/u.exec(name)?.[1] ?? Number.NaN);
/** **A folder out of the way at once** — renamed into Briefy's own trash, same disk — and removed behind the work; where
 *  the rename cannot be made, removed where it stands. Whether its place is clear: it never rejects, since what waits for
 *  it is a task's start, its checks or its end, and a folder that will not go is no reason to stop one. */
export const outOfTheWay = async (dir: string, label: string): Promise<boolean> => {
  const trash = trashOf(paths.home), moved = join(trash, asideName(label));
  const aside = await tryCatch(async () => { await mkdir(trash, { recursive: true }); await rename(dir, moved); });
  if (aside.ok) removeBehind(moved);
  const gone = aside.ok ? aside : await tryCatch(() => removeTree(dir));
  if (!gone.ok) saidLeft(dir, gone.error);
  return gone.ok;
};
