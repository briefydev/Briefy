// What a task changed, told whole and read in pieces. One blob cut at a length would fall inside a React app's
// `package-lock.json`, 112 KB alone, and `package.json`, `vite.config.js` and all of `src/` would never reach the pane,
// which counts what arrives, nor the one-call review, which would say clean about code it never saw.
//
// Two rules. **The list is git's own and never cut**: `--numstat` names every file with its counts, whatever
// the size. **The bodies are read in pieces**: whole files, up to a budget, and any one file on request. And a
// lock file, which nobody reads, is not in either.
import { basename, extname } from 'node:path';
import { ok, type Result } from './result.js';
import { plural } from './words.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

/** One changed file, as git counts it. A binary file counts `-` on both sides, which is 0 here. */
export type Changed = { readonly file: string; readonly added: number; readonly removed: number };

/** The extensions of source code. Docs, media, data and settings are not here: a change to them alone is not code. */
const CODE: ReadonlySet<string> = new Set([
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'scala',
  'swift', 'm', 'mm', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'fs', 'vb', 'php', 'ex', 'exs', 'erl', 'zig', 'dart', 'lua', 'clj', 'hs', 'ml', 'sh',
]);
export const isCode = (path: string): boolean => CODE.has(extname(path).slice(1).toLowerCase());

/** The lock files a package manager writes and nobody reads: one list, for what a diff leaves out here and for the
 *  installs kept by lockfile (`workers/kept-install.ts`). */
export const LOCK_FILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock'] as const;

/** What no diff here shows: the lock file is written by `npm install`, reviewed by nobody, and was the whole
 *  budget of the change it came with. It stays in the commit — it pins what `npm ci` installs — just not on
 *  screen or in a review. Glob, so a workspace's every package drops its own. Every manager's, not npm's alone: a
 *  pnpm or yarn lock is as long and as unread. */
const QUIET: readonly string[] = LOCK_FILES.map((name) => `:(exclude,glob)**/${name}`);
/** Whether a path is one of them. */
export const isQuiet = (path: string): boolean => LOCK_FILES.some((name) => basename(path) === name);
/** The same files, asked for alone. */
const QUIET_ONLY: readonly string[] = LOCK_FILES.map((name) => `:(glob)**/${name}`);

/** The paths a diff reads: the repo, or one file, and never the quiet ones. */
export const pathsOf = (only?: string): readonly string[] => ['--', only === undefined ? '.' : `:(literal)${only}`, ...QUIET];
/** The paths a diff reads when it reads some files of a change, never the quiet ones. */
export const pathsIn = (files: readonly string[]): readonly string[] => ['--', ...files.map((f) => `:(literal)${f}`), ...QUIET];

/** A rename's counts are followed by two paths, where it was and where it went. */
const RENAME_PATHS = 2;

const count = (n: string | undefined): number => (n === undefined || n === '-' ? 0 : Number(n));

/** `git diff --numstat -z`: `added\tremoved\tpath\0`, or for a rename `added\tremoved\t\0old\0new\0` — the file
 *  is where it went, and `from` where it was. */
const entriesOf = (out: string): readonly (Changed & { readonly from: string })[] => {
  const parts = out.split('\0');
  const files: (Changed & { readonly from: string })[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const [added, removed, ...name] = (parts[i] ?? '').split('\t');
    const path = name.length === 0 ? undefined : name.join('\t');
    if (path === undefined) continue;
    const from = path === '' ? (parts[i + 1] ?? '') : '';
    const file = path === '' ? (parts[(i += RENAME_PATHS)] ?? '') : path;
    if (file !== '') files.push({ file, added: count(added), removed: count(removed), from });
  }
  return files;
};
export const numstatOf = (out: string): readonly Changed[] => entriesOf(out).map(({ file, added, removed }) => ({ file, added, removed }));

/** Every file the range changed, with its counts: the list the pane, its summary line and the review read. */
export const changedIn = async (git: Git, repo: string, range: string): Promise<Result<readonly Changed[], string>> => {
  const r = await git(repo, ['diff', '--numstat', '-z', range, ...pathsOf()]);
  return r.ok ? ok(numstatOf(r.value)) : r;
};

/** **The quiet files a range changed, with their counts** (the first-run walk, 2026-11-28). Left out of the list as
 *  well as the bodies, a lock file that was committed read as one that was not: a reviewer held to "a lockfile for the
 *  new dependency is committed" answered that the change's nine files held none, and filed it as a finding. What is not
 *  shown still exists, and whoever judges the change is told so (`quietSaid`). */
export const quietIn = async (git: Git, repo: string, range: string): Promise<readonly Changed[]> => {
  const r = await git(repo, ['diff', '--numstat', '-z', range, '--', ...QUIET_ONLY]);
  return r.ok ? numstatOf(r.value) : [];
};

/** Is this path a lock file (`LOCK_FILES`), wherever it stands in the tree? */
export const isLockFile = (path: string): boolean => LOCK_FILES.some((name) => path === name || path.endsWith(`/${name}`));

/** **The one short line every surface that counts or lists a change says of its lock files** (walk 2, 2026-11-28: the
 *  offer and the board said "11 files · +63 −28", the merge line "12 files landed", and the review listed 11 with no
 *  word of the twelfth): they are part of the change, and left out of the counts and the lists. '' where none changed. */
export const lockSaid = (files: readonly { readonly file: string }[]): string => {
  const [one] = files;
  if (one === undefined) return '';
  return files.length === 1 ? `and ${one.file} — a lock file, not shown` : `and ${String(files.length)} lock files, not shown: ${files.map((f) => f.file).join(', ')}`;
};

/** Paths as `git diff|log --name-only -z` or `ls-tree -z` give them: each whole, with no quoting to undo, whatever
 *  characters it holds. */
export const namesOf = (z: string): readonly string[] => z.split('\0').filter((name) => name !== '');
/** One change `git status --porcelain -z` names: its two status letters, its path, and where a rename or copy came from. */
export type Change = { readonly mark: string; readonly path: string; readonly from?: string };
/** Porcelain puts two status letters and a space before the path. */
const NAME_AT = 3;
/** `status --porcelain -z` read as data: a rename or copy is its new path, then the old one as the next field. */
export const changesOf = (z: string): readonly Change[] => {
  const fields = namesOf(z), out: Change[] = [];
  for (let at = 0; at < fields.length; at += 1) {
    const field = fields[at] ?? '', mark = field.slice(0, NAME_AT - 1), from = /[RC]/u.test(mark) ? fields[(at += 1)] : undefined;
    out.push({ mark, path: field.slice(NAME_AT), ...(from === undefined ? {} : { from }) });
  }
  return out;
};
/** A path as a line of text shows it: one holding a control character, a newline above all, is written escaped and
 *  quoted, so it stays one entry on its line. */
export const shownPath = (path: string): string => (/[\u0000-\u001f\u007f]/u.test(path) ? JSON.stringify(path) : path);

const NAMED = 20;
/** The first `most` files by name, the rest counted. */
export const filesNamed = (files: readonly string[], most = NAMED): string => `${files.slice(0, most).map(shownPath).join(', ')}${files.length > most ? ` and ${String(files.length - most)} more` : ''}`;
/** **What a change's worktree holds that no commit has**, so no merge takes it: '' where nothing. */
export const leftSaid = (files: readonly string[]): string =>
  files.length === 0 ? '' : `${plural(files.length, 'file')} uncommitted in its worktree, so a merge leaves ${files.length === 1 ? 'it' : 'them'} out: ${filesNamed(files)}`;

/** Those files as a judge of the change reads them: in the diff's own form, a header each, so every reader that lists
 *  a change by its `diff --git` lines (`within`, a review read in parts) names them — and one line where a body would be. */
export const quietSaid = (files: readonly Changed[]): string =>
  files.map((f) => `diff --git a/${f.file} b/${f.file}\n(a generated lock file, part of this change: +${String(f.added)} −${String(f.removed)}; its body is left out of every diff here)\n`).join('');

/** A unified diff split where each file's own part begins. */
const partsOf = (diff: string): readonly string[] => diff.split(/^(?=diff --git )/mu).filter((part) => part !== '');

/** Whole files from the front of a diff until the next would pass `budget` — never half a file, which would
 *  read as that file's whole change. The first file always comes, so a diff of one huge file still shows it. */
export const within = (diff: string, budget: number): { readonly text: string; readonly files: number; readonly whole: boolean } => {
  const parts = partsOf(diff);
  let used = 0;
  let files = 0;
  for (const part of parts) {
    if (files > 0 && used + part.length > budget) break;
    used += part.length;
    files += 1;
  }
  return { text: parts.slice(0, files).join(''), files, whole: files === parts.length };
};
