// **A project Briefy made for a line, taken back with the line** (the owner, 2026-11-30: no card makes it, so `^Z` there
// takes it all back): only what Briefy made — its safety net, the ignore file it wrote, the copies, and each folder while
// empty — and only while nothing else was made there. A copy that is the only one left of a file is never taken back
// (cards2-3): its original is gone or changed, or lives in Briefy's own drops, which are cleared after a week.
import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { paths } from '../core/paths.js';
import { insidePath, repoKey } from '../core/same-path.js';
import { tryCatch } from '../core/result.js';
import { gitSaid } from '../core/sentences.js';
import { daemonGit } from '../workers/daemon-git.js';
import { gitIn } from '../workers/worktree.js';
import { emptied } from './copied-in.js';
import type { Placed } from './project-files.js';

/** What the birth said Briefy made (`repo.initialised` `made`): the folder, where it is, its copies, its ignore file. */
export type MadeHere = { readonly folder: string; readonly place: string; readonly copies: readonly { readonly at: string; readonly source: string; readonly bytes: number }[]; readonly ignore: string };

/** Whether a copy's original is still where it came from, the same size, and not in Briefy's drops. */
const originalThere = async (copy: MadeHere['copies'][number]): Promise<boolean> => {
  if (insidePath(copy.source, join(paths.home, 'drops'))) return false;
  const now = await tryCatch(() => stat(copy.source));
  return now.ok && now.value.size === copy.bytes;
};

/** The task checkouts cut from the project's safety net — given back where each is one of the line's own tasks' (`own`)
 *  and holds nothing, or false where one holds work or is another task's: those are never removed, and the net stays. */
const checkoutsGiven = async (folder: string, own: readonly string[]): Promise<boolean> => {
  const listed = await gitIn(folder, ['worktree', 'list', '--porcelain']);
  if (!listed.ok) return false;
  const others = listed.value.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length)).slice(1);
  const mine = new Set(own.map(repoKey));
  if (others.some((at) => !mine.has(repoKey(at)))) return false;
  for (const at of others) {
    const changes = await daemonGit(at, ['status', '--porcelain']);
    if (!changes.ok || changes.value.trim() !== '') return false;
  }
  for (const at of others) await gitIn(folder, ['worktree', 'remove', '--force', at]);
  return true;
};

/** Whether every copy the birth names lies inside its folder: a path that leaves it is never removed. */
const copiesInside = (made: MadeHere): boolean => made.copies.every((c) => insidePath(join(made.folder, c.at), made.folder));

/** Whether the project's own files are as Briefy's first commit left them: nothing changed, nothing added. */
const untouched = async (folder: string): Promise<boolean> => {
  const changes = await gitIn(folder, ['status', '--porcelain']);
  return changes.ok && changes.value.trim() === '';
};

/** The folder taken back, or why it stays — said in Finder's words, with the way to do it by hand. `own`: the checkouts of
 *  the line's own tasks, the only ones given back with it. */
export const madeBack = async (made: MadeHere, own: readonly string[]): Promise<string> => {
  if (!copiesInside(made)) return `${made.place} stays: its record names a file outside it, so Briefy takes nothing back there`;
  const commits = await gitIn(made.folder, ['rev-list', '--all', '--count']);
  if (!commits.ok || commits.value.trim() !== '1') return `${made.place} stays: something was made there since Briefy set it up — move it to the Trash by hand if you want it gone`;
  // **A copy you edited, or a file you added, is yours** (the review of 2026-11-30): the folder stays whole, with its net.
  if (!(await untouched(made.folder))) return `${made.place} stays, with its safety net: you changed or added files there since Briefy made it — move it to the Trash by hand if you want it gone`;
  const only = (await Promise.all(made.copies.map(originalThere))).filter((there) => !there).length;
  if (only > 0) return `${made.place} stays, with its safety net: ${String(only)} of its copies ${only === 1 ? 'is' : 'are'} the only one left — the original is gone, changed or in Briefy’s drops`;
  if (!(await checkoutsGiven(made.folder, own))) return `${made.place} stays: a task’s own copy there holds work — /diff shows it`;
  const placed: readonly Placed[] = made.copies.map((c) => ({ ...c, copy: true, keep: true }));
  return (await emptied(made.folder, placed, { copied: true, ignore: made.ignore })) ? `Briefy took back ${made.place}, with its safety net and the copies; your originals stay where they are` : `${made.place} stays: Briefy took back what it made there, and what is left in it is not Briefy’s`;
};

/** A folder Briefy set up for a line with no card (`repo.initialised` `setup`): where, and the ignore file it wrote. */
export type BornHere = { readonly folder: string; readonly ignore: string };

/** Whether the safety net holds only Briefy's first commit: no other commit, remote or stash. */
const onlyBriefys = async (folder: string): Promise<boolean> => {
  const [commits, remotes, stashed] = await Promise.all([gitIn(folder, ['rev-list', '--all', '--count']), gitIn(folder, ['remote']), gitIn(folder, ['stash', 'list'])]);
  return commits.ok && commits.value.trim() === '1' && remotes.ok && remotes.value.trim() === '' && stashed.ok && stashed.value.trim() === '';
};

/** **The safety net Briefy set up for a line, taken back with it**: its `.git`, and its `.gitignore` while it still holds
 *  Briefy's bytes — only where it holds Briefy's first commit and nothing else, and no task's checkout there holds work.
 *  Your files stay as they are. */
export const bornBack = async (born: BornHere, own: readonly string[]): Promise<string> => {
  if (!(await onlyBriefys(born.folder))) return 'the safety net stays: something else is in it now — another commit, a remote or a stash';
  if (!(await checkoutsGiven(born.folder, own))) return 'the safety net stays: a task’s own copy there holds work — /diff shows it';
  await rm(join(born.folder, '.git'), { recursive: true, force: true });
  const kept = await tryCatch(() => readFile(join(born.folder, '.gitignore'), 'utf8'));
  if (kept.ok && born.ignore !== '' && kept.value === born.ignore) await rm(join(born.folder, '.gitignore'), { force: true });
  return 'the safety net is gone: its .git folder and the .gitignore Briefy wrote; your files stay as they are';
};

/** Dropped files copied into a project Briefy made, for a line (`files.copied`): where, the commit, and each copy. */
export type CopiedHere = { readonly folder: string; readonly commit: string; readonly files: MadeHere['copies'] };

/** The branches and remotes holding `commit`, past the checkout's own branch and the line's own tasks' (`own`). */
const heldElsewhere = async (folder: string, commit: string, own: readonly string[], branches: readonly string[] = []): Promise<boolean> => {
  const listed = await gitIn(folder, ['for-each-ref', '--contains', commit, '--format=%(refname)', 'refs/heads', 'refs/remotes']);
  const here = await gitIn(folder, ['symbolic-ref', '-q', 'HEAD']);
  if (!listed.ok || !here.ok) return true;
  // The line's own task branches hold it too, and go with the line (the walk, 2026-11-30: a Short's own branch kept its copy).
  const mine = new Set([here.value.trim(), ...branches.map((b) => `refs/heads/${b}`)]);
  for (const at of own) {
    const branch = await daemonGit(at, ['symbolic-ref', '-q', 'HEAD']);
    if (branch.ok) mine.add(branch.value.trim());
  }
  return listed.value.split('\n').some((ref) => ref.trim() !== '' && !mine.has(ref.trim()));
};

/** Whether a copy is still as it was copied: its bytes those its commit keeps, and its original still there. */
const asCopied = async (c: CopiedHere, copy: MadeHere['copies'][number]): Promise<boolean> => {
  const [now, kept] = await Promise.all([gitIn(c.folder, ['--literal-pathspecs', 'hash-object', '--', copy.at]), gitIn(c.folder, ['rev-parse', `${c.commit}:${copy.at}`])]);
  return now.ok && kept.ok && now.value.trim() === kept.value.trim() && (await originalThere(copy));
};

/** Why the copy commit may not be rewound, or null where it may: on top, and no other branch or remote holds it. */
const notRewound = async (c: CopiedHere, own: readonly string[], branches: readonly string[]): Promise<string | null> => {
  const head = await gitIn(c.folder, ['rev-parse', 'HEAD']);
  if (!head.ok || head.value.trim() !== c.commit) return 'the copies stay: something was committed in the project after them — /diff shows it';
  return (await heldElsewhere(c.folder, c.commit, own, branches)) ? 'the copies stay: another branch or a remote holds the commit that keeps them' : null;
};

/** The copy commit rewound, its paths out of the index; null where it was, else why not — with the commit put back, so
 *  nothing is removed after a reset that failed. */
const rewound = async (c: CopiedHere): Promise<string | null> => {
  const paths = await gitIn(c.folder, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', c.commit]);
  if (!paths.ok) return 'the copies stay: their commit could not be read';
  const soft = await gitIn(c.folder, ['reset', '-q', '--soft', `${c.commit}~1`]);
  if (!soft.ok) return `the copies stay: their commit could not be rewound — ${gitSaid(soft.error.message)}`;
  const unstaged = await gitIn(c.folder, ['--literal-pathspecs', 'reset', '-q', `${c.commit}~1`, '--', ...paths.value.split('\0').filter((p) => p !== '')]);
  if (unstaged.ok) return null;
  await gitIn(c.folder, ['reset', '-q', '--soft', c.commit]);
  return `the copies stay: they could not be taken out of the safety net — ${gitSaid(unstaged.error.message)}`;
};

/** **The copies a line's drops made, taken back with the line** (the owner, 2026-11-30): Briefy's copy commit is undone —
 *  only while it is on top and no other branch or remote holds it — and each copy still as it was copied goes from the
 *  disk. One you changed since, or whose original is gone, stays in the folder, out of the safety net, and is said. */
export const copiedBack = async (c: CopiedHere, own: readonly string[], branches: readonly string[] = []): Promise<string> => {
  const refused = await notRewound(c, own, branches);
  if (refused !== null) return refused;
  const gone: string[] = [];
  for (const f of c.files.filter((x) => insidePath(join(c.folder, x.at), c.folder))) if (await asCopied(c, f)) gone.push(f.at);
  const failed = await rewound(c);
  if (failed !== null) return failed;
  await Promise.all(gone.map((at) => rm(join(c.folder, at), { force: true })));
  const kept = c.files.length - gone.length;
  return kept === 0 ? `Briefy took back the ${String(gone.length)} ${gone.length === 1 ? 'copy' : 'copies'} it made; your originals stay where they are` : `Briefy took back ${String(gone.length)} of the copies; ${String(kept)} you changed, or whose original is gone, ${kept === 1 ? 'stays' : 'stay'} in the folder`;
};
