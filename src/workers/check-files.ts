// **A declared check's own files**: the scripts, config and specs that make the check what the project approved —
// the `own` globs `.briefy.json` lists, and the program its command runs where that is a file in the checkout, which
// the shell names exactly. A check whose own files a task changed runs with them as the landing branch has them, in a
// throwaway checkout, so a worker cannot pass it by rewriting the check or weakening a spec, and the change itself is
// named on the verdict, on the merge line and to the reviewer.
import { posix } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import { daemonGit } from './daemon-git.js';

/** A glob as a pattern: `**` across folders, `*` and `?` inside one. */
export const globOf = (glob: string): RegExp => {
  const source = glob.replace(/[.+^${}()|[\]\\]/gu, String.raw`\$&`).replace(/\*\*\/|\*\*|\*|\?/gu, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m] ?? m);
  return new RegExp(`^${source}$`, 'u');
};

/** The repo path a command line runs as its program: its first word where the shell reads it as a file — a `/` in it,
 *  never a name looked up on PATH — inside the checkout. None for anything else: a name, an assignment, a quote. */
const programOf = (line: string | undefined): readonly string[] => {
  const first = line?.trimStart().split(/\s/u, 1)[0] ?? '', path = posix.normalize(first);
  return /^[\w./-]+$/u.test(first) && first.includes('/') && !path.startsWith('/') && !path.startsWith('..') && !path.endsWith('/') ? [path] : [];
};

/** What a check's own files are read from: its `own` globs and its command lines. */
type Made = { readonly own?: readonly string[] | undefined; readonly run: string; readonly full?: string | undefined; readonly scoped?: string | undefined; readonly wider?: string | undefined; readonly select?: string | undefined };

/** A check's own files, as globs: its `own`, and the program each of its command lines runs where that is a file in the
 *  checkout — `scripts/tsc.sh --noEmit` owns `scripts/tsc.sh` though `own` does not list it. */
export const ownGlobs = (c: Made): readonly string[] => [...(c.own ?? []), ...[c.run, c.full, c.scoped, c.wider, c.select].flatMap(programOf)];

/** The paths of `touched` that are a check's own files: what a task changed of them. Null where git did not say what
 *  changed, `touched` null, and the check has own files. */
export const ownOf = (c: Made, touched: readonly string[] | null): readonly string[] | null => {
  const globs = ownGlobs(c).map(globOf);
  if (globs.length === 0) return [];
  return touched === null ? null : touched.filter((path) => globs.some((g) => g.test(path)));
};

/** `ownOf`, git asked what changed only for a check that has own files. */
export const ownChanged = async (c: Made, touched: () => Promise<readonly string[] | null>): Promise<readonly string[] | null> => (ownGlobs(c).length === 0 ? [] : ownOf(c, await touched()));

/** The most paths of one check its words name; the rest are counted, and the verdict's row keeps every one. */
const NAMED = 5;
const named = (paths: readonly string[]): string => `${paths.slice(0, NAMED).join(', ')}${paths.length > NAMED ? ` and ${String(paths.length - NAMED)} more` : ''}`;

/** A checkout made for one run and removed after (`harness/throwaway.ts checkoutAt`). */
export type Throwaway = { readonly dir: string; readonly drop: () => Promise<void> };

/** **`run` in a throwaway checkout, `cut`, with `paths` as the commit `from` has them**: laid there through git — a
 *  path `from` lacks is gone for the run — then run, then dropped. No checkout anyone works in is written, so however
 *  the run ends, the daemon dying in it too, none is left changed. Git's own words where it could not cut or lay the
 *  files, and then nothing ran. */
const pinnedRun = async <T>(cut: () => Promise<Result<Throwaway, string>>, o: { readonly from: string; readonly paths: readonly string[] }, run: (dir: string) => Promise<T>): Promise<Result<T, string>> => {
  const out = await cut();
  if (!out.ok) return out;
  try {
    // A file's name is never read as a pathspec pattern.
    const laid = await daemonGit(out.value.dir, ['--literal-pathspecs', 'restore', `--source=${o.from}`, '--worktree', '--', ...o.paths]);
    return laid.ok ? ok(await run(out.value.dir)) : err(laid.error.message);
  } finally {
    await out.value.drop();
  }
};

type Row = { readonly name: string; readonly ok: boolean; readonly evidence: string };
type Pinned<C extends Row> = C & { readonly pinned: readonly string[]; readonly warning?: true };
/** A check whose own files could not be laid: no result, and nothing it vouches for (`verify-scope.ts unselected`). */
type Unlaid = { readonly name: string; readonly ok: false; readonly unrun: true; readonly notChecked: true; readonly evidence: string };
const unlaid = (name: string, why: string): Unlaid => ({ name, ok: false, unrun: true, notChecked: true, evidence: `not run: its own files, which this task changed, could not be laid as the base has them — ${why}` });

/** **A check's row once it ran with its own files pinned**: the files named first. Its pass is a note, never proof of
 *  the tree as committed: it vouches for the check the project approved, and the change the task made to it is for a
 *  person to read. A red stays red. */
const pinnedRow = <C extends Row>(ran: C, paths: readonly string[]): Pinned<C> => {
  const said = `this task changed ${ran.name}'s own files (${named(paths)}), so it ran whole with them as the base has them`;
  return { ...ran, pinned: paths, ...(ran.ok ? { warning: true as const, evidence: `warning: ${said}\n${ran.evidence}` } : { evidence: `${said}\n${ran.evidence}` }) };
};

/** **A check run with the own files a task changed, `paths`, as `from` has them**, in the throwaway checkout `cut`
 *  makes of `ref` as `cwd` reads it: its row, or why it could not be run so — null where git did not say what the task
 *  changed. */
export const pinnedCheck = async <C extends Row>(o: { readonly name: string; readonly cwd: string; readonly ref: string; readonly from: string; readonly paths: readonly string[] | null; readonly cut: (sha: string) => Promise<Result<Throwaway, string>> }, run: (dir: string) => Promise<C>): Promise<Pinned<C> | Unlaid> => {
  if (o.paths === null) return unlaid(o.name, 'git did not say what the task changed');
  const at = await daemonGit(o.cwd, ['rev-parse', '--verify', '--end-of-options', `${o.ref}^{commit}`]);
  const r = at.ok ? await pinnedRun(() => o.cut(at.value), { from: o.from, paths: o.paths }, run) : err(at.error.message);
  return r.ok ? pinnedRow(r.value, o.paths) : unlaid(o.name, r.error);
};

/** What a verdict's rows say of check files the task changed, as the merge line's note and the reviewer read it: '' for none. */
export const pinnedNote = (checks: readonly { readonly name: string; readonly pinned?: readonly string[] | undefined }[]): string => {
  const said = checks.flatMap((c) => (c.pinned === undefined || c.pinned.length === 0 ? [] : [`${c.name}: ${named(c.pinned)}`]));
  return said.length === 0 ? '' : `this task changed files its declared checks run, and they ran as the base has them — ${said.join(' · ')}`;
};
