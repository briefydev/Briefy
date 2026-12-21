// **A declared check's own files** (`.briefy.json` `own`): the scripts, config and specs that make the check what the
// project approved. The project names them; Briefy never reads them out of a command. A task's verifier runs a check
// whose own files the task changed with those files as the landing branch has them, so a worker cannot pass it by
// rewriting the check or weakening a spec, and the change itself is named on the verdict, on the merge line and to
// the reviewer.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { daemonGit } from './daemon-git.js';

/** A glob as a pattern: `**` across folders, `*` and `?` inside one. */
export const globOf = (glob: string): RegExp => {
  const source = glob.replace(/[.+^${}()|[\]\\]/gu, String.raw`\$&`).replace(/\*\*\/|\*\*|\*|\?/gu, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m] ?? m);
  return new RegExp(`^${source}$`, 'u');
};

/** The paths of `touched` that a check's `own` globs name: what a task changed of that check's own files. */
export const ownOf = (own: readonly string[] | undefined, touched: readonly string[]): readonly string[] => {
  const globs = (own ?? []).map(globOf);
  return touched.filter((path) => globs.some((g) => g.test(path)));
};

/** The most paths of one check its words name; the rest are counted, and the verdict's row keeps every one. */
const NAMED = 5;
const named = (paths: readonly string[]): string => `${paths.slice(0, NAMED).join(', ')}${paths.length > NAMED ? ` and ${String(paths.length - NAMED)} more` : ''}`;

/** A file's name is never read as a pathspec pattern. */
const LITERAL = '--literal-pathspecs';

/** Each path back as HEAD has it; one HEAD lacks, laid only for the run, is cleaned away. */
const putBack = async (cwd: string, atHead: readonly string[], gone: readonly string[]): Promise<Result<string, Error>> => {
  const restored = atHead.length === 0 ? ok('') : await daemonGit(cwd, [LITERAL, 'restore', '--source=HEAD', '--worktree', '--', ...atHead]);
  return !restored.ok || gone.length === 0 ? restored : daemonGit(cwd, [LITERAL, 'clean', '-fqx', '--', ...gone]);
};

/** **`run` with `paths` as the commit `from` has them**, then each put back as HEAD has it, whatever the run did. Only
 *  the checkout's files change, never its index or commits, and only through git, which writes nothing past a
 *  symbolic link: a path `from` lacks is gone for the run. Git's own words where it could not lay the files, and then
 *  nothing ran, or could not put them back. */
const pinnedRun = async <T>(cwd: string, o: { readonly from: string; readonly paths: readonly string[] }, run: () => Promise<T>): Promise<Result<T, string>> => {
  const held = await daemonGit(cwd, [LITERAL, 'ls-files', '-z', '--', ...o.paths], { raw: true });
  if (!held.ok) return err(held.error.message);
  const atHead = held.value.split('\0').filter((p) => p !== ''), gone = o.paths.filter((p) => !atHead.includes(p));
  // A file HEAD lacks is cleaned away after the run: one already on disk there is not the commit's, and is left alone.
  const kept = (await Promise.all(gone.map(async (p) => (await lstat(join(cwd, p)).then(() => [p], () => []))))).flat();
  if (kept.length > 0) return err(`${named(kept)} ${kept.length === 1 ? 'is' : 'are'} on disk but not committed`);
  const laid = await daemonGit(cwd, [LITERAL, 'restore', `--source=${o.from}`, '--worktree', '--', ...o.paths]);
  const ran = laid.ok ? await tryCatch(run) : err(laid.error);
  const put = await putBack(cwd, atHead, gone);
  if (!laid.ok) return err(laid.error.message);
  if (!put.ok) return err(`ran, but the files were not put back as the branch has them: ${put.error.message}`);
  if (!ran.ok) throw ran.error;
  return ok(ran.value);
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

/** **A check run with the own files a task changed, `paths`, as `from` has them**: its row, or why it could not be run
 *  so — null where git did not say what the task changed. */
export const pinnedCheck = async <C extends Row>(cwd: string, o: { readonly name: string; readonly from: string; readonly paths: readonly string[] | null }, run: () => Promise<C>): Promise<Pinned<C> | Unlaid> => {
  if (o.paths === null) return unlaid(o.name, 'git did not say what the task changed');
  const r = await pinnedRun(cwd, { from: o.from, paths: o.paths }, run);
  return r.ok ? pinnedRow(r.value, o.paths) : unlaid(o.name, r.error);
};

/** What a verdict's rows say of check files the task changed, as the merge line's note and the reviewer read it: '' for none. */
export const pinnedNote = (checks: readonly { readonly name: string; readonly pinned?: readonly string[] | undefined }[]): string => {
  const said = checks.flatMap((c) => (c.pinned === undefined || c.pinned.length === 0 ? [] : [`${c.name}: ${named(c.pinned)}`]));
  return said.length === 0 ? '' : `this task changed files its declared checks run, and they ran as the base has them — ${said.join(' · ')}`;
};
