// **Which files a report's work changed is its commits' to say, never the worker's to count** (2026-11-16). A worker
// that ended on a structured report wrote its own file list, kinds and `+a −d`, and on 11 recorded agent legs 5 spent
// a whole turn reading their own commit back to fill those numbers in; only a lean final message had its list read
// from git. Now every report's list is read from `base..HEAD` here, and the worker's few words ride along by path.
// A path the worker named that no commit touched is kept apart as `unheld`: the verifier says so. Where the commits come
// to no change at all, every path it named is, and the verifier counts it as claimed (`harness/verify.ts`).
import { numstatOf } from '../core/changes.js';
import { err, ok, type Result } from '../core/result.js';
import { daemonGit } from './daemon-git.js';
import { uncommittedWork } from './worktree.js';
import type { Report, WorkerOutput } from './report.js';

type Tree = { readonly path: string; readonly base: string };
type Change = Report['changes'][number];
type Kind = Change['kind'];
type Committed = { readonly changes: readonly Change[]; readonly unheld: readonly string[] };

const STATUS_FIELDS = 2;
const KINDS: Readonly<Record<string, Kind>> = { A: 'added', M: 'modified', D: 'deleted', T: 'modified' };
const kindsOf = (names: string): Result<ReadonlyMap<string, Kind>, string> => {
  const parts = names.split('\0');
  const kinds = new Map<string, Kind>();
  for (let i = 0; i < parts.length - 1; i += STATUS_FIELDS) {
    const kind = KINDS[parts[i] ?? ''], path = parts[i + 1];
    if (path === undefined || kind === undefined) return err('cannot read report commits: invalid file status');
    kinds.set(path, kind);
  }
  return ok(kinds);
};

/** A worker's path and git's are one file when equal or when one ends in the other at a folder: workers name files
 *  from the folder they stand in as often as from the repo root (`Briefy/src/a.ts` for `src/a.ts`). */
const samePath = (a: string, b: string): boolean => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
/** Whether a path the worker named is the file, or a folder it is in, each spelt as `samePath` lets it be. */
const covers = (named: string, file: string): boolean => {
  const parts = file.split('/'), path = named.endsWith('/') ? named.slice(0, -1) : named;
  return parts.some((_, i) => samePath(path, parts.slice(0, i + 1).join('/')));
};

const changesOf = (stats: string, names: string, notes: readonly Change[]): Result<Committed, string> => {
  const kinds = kindsOf(names);
  if (!kinds.ok) return kinds;
  const files = numstatOf(stats);
  if (files.length !== kinds.value.size || files.some(({ file }) => !kinds.value.has(file))) return err('cannot read report commits: inconsistent file list');
  const said = (path: string): number => notes.findIndex((n) => samePath(n.path, path));
  const changes = files.map(({ file, added, removed }) => ({ path: file, kind: kinds.value.get(file) ?? 'modified', added, removed, note: notes[said(file)]?.note ?? '' }));
  // The files the worker wrote about first, in its own order, then the rest in git's: the few the PR body shows are
  // the ones it said most of, not the first five of the alphabet.
  const rank = (c: Change): number => (said(c.path) < 0 ? notes.length : said(c.path));
  return ok({ changes: changes.sort((a, b) => rank(a) - rank(b)), unheld: notes.map((n) => n.path).filter((path) => !files.some(({ file }) => covers(path, file))) });
};

/** Every file the range's commits touched, one they put back included. A merge counts only for the files it holds as
 *  neither parent does, so what it brought in is not taken for its own edit. */
const touchedBy = async (path: string, range: string): Promise<Result<readonly string[], string>> => {
  const listed = await daemonGit(path, ['log', '--no-show-signature', '--format=', '--name-only', '--no-renames', '-c', '-z', range], { raw: true });
  return listed.ok ? ok(listed.value.split('\0').filter((file) => file !== '')) : err(`cannot read report commits: ${listed.error.message}`);
};

const committedChanges = async (tree: Tree, notes: readonly Change[]): Promise<Result<Committed, string>> => {
  const head = await daemonGit(tree.path, ['rev-parse', '--verify', 'HEAD']);
  if (!head.ok) return err(`cannot read report commits: ${head.error.message}`);
  const range = `${tree.base}..${head.value}`;
  const [stats, names] = await Promise.all([
    daemonGit(tree.path, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--numstat', '-z', range], { raw: true }),
    daemonGit(tree.path, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-status', '-z', range], { raw: true }),
  ]);
  if (!stats.ok) return err(`cannot read report commits: ${stats.error.message}`);
  if (!names.ok) return err(`cannot read report commits: ${names.error.message}`);
  const net = changesOf(stats.value, names.value, notes);
  // A branch that comes to no change is refused while its report still names files, so those stay named there.
  if (!net.ok || net.value.unheld.length === 0 || net.value.changes.length === 0) return net;
  const touched = await touchedBy(tree.path, range);
  return touched.ok ? ok({ ...net.value, unheld: net.value.unheld.filter((path) => !touched.value.some((file) => covers(path, file))) }) : touched;
};

/** A report with its changes as its commits hold them, the worker's words kept by path and what it named that they did
 *  not touch in `unheld`. A commit read that fails is said, never taken for an empty change. */
const withCommits = async (report: Report, tree: Tree): Promise<Result<Report, string>> => {
  const read = await committedChanges(tree, report.changes);
  if (!read.ok) return read;
  const filled: Report = { ...report, changes: [...read.value.changes], unheld: [...read.value.unheld] };
  if (read.value.unheld.length === 0) delete filled.unheld;
  return ok(filled);
};

/** The same reading for a report that came structured — an SDK's or a report tool's: its words are already its own, so
 *  where there is no base to read from, or git cannot be read, the worker's list stands, as it did before. */
export const keptWithCommits = async (output: WorkerOutput, tree: Tree): Promise<WorkerOutput> => {
  if (output.kind !== 'report' || tree.base === '') return output;
  const filled = await withCommits(output, tree);
  return filled.ok ? filled.value : output;
};

/** **Whether a leg left work to judge**: commits past its base, or the worker's own uncommitted edits. A report written
 *  from an implement worker's words stands only on work, as one written from git does (`harness/salvage.ts`): with none
 *  there is nothing to judge, and the leg ends unreported. A leg whose answer is its product needs none (`report.ts answersOnly`). */
export const workLeft = async (tree: Tree): Promise<boolean> => {
  const edits = await uncommittedWork(tree.path);
  if (edits.ok && edits.value.trim() !== '') return true;
  const count = tree.base === '' ? null : await daemonGit(tree.path, ['rev-list', '--count', `${tree.base}..HEAD`]);
  return count?.ok === true && Number(count.value) > 0;
};
