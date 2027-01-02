// **A task Briefy merged leaves your branch list** (task row 107). Every merged task's branch stood in `git branch` for
// good — `test/make-test-suite-run`, `test/add-test` — though its work was in your branch and nothing of yours read it.
// Briefy reads it still: `/diff`, `/report` and `^Z` read a finished task through its branch, never its checkout (A14).
// So once a merge has landed and its checkout is reclaimed, the tip is kept in Briefy's own ref — `refs/briefy/tasks/<id>`,
// which `git branch` never lists and `git gc` keeps — and the branch goes. Those three read through the ref, and `^Z`
// puts the branch back where the work can be merged again.
import type { Result } from '../core/result.js'; import { unlessTaken } from '../workers/branch-hold.js'; import { givesNameBack } from '../workers/branch-names.js';
import { WORK_OVER } from '../memory/store.js'; import { nothingToMerge, type RowChange } from '../core/board-row.js';

type Git = (repo: string, args: readonly string[]) => Promise<Result<string, string>>;

/** Where a spent row's tip is kept, out of your branch list: a task's, or a goal's (`g1`). */
const asideRef = (id: string): string => `refs/briefy/${/^g\d+$/u.test(id) ? 'goals' : 'tasks'}/${id}`;

const has = async (git: Git, repo: string, ref: string): Promise<boolean> => (await git(repo, ['show-ref', '--verify', '--quiet', ref])).ok;

/** The tip kept, then the branch deleted — never the other way round, so the work is never out of reach. Whether both
 *  were. `/drop` keeps it in `refs/briefy/dropped/<id>` instead (`drop-work.ts`), which nothing of Briefy's reads. */
export const setAside = async (git: Git, repo: string, row: { readonly id: string; readonly branch: string }, ref: string = asideRef(row.id)): Promise<boolean> =>
  (await git(repo, ['update-ref', ref, `refs/heads/${row.branch}`])).ok && (await git(repo, ['branch', '-D', row.branch])).ok;

/** Out of your branch list once nothing can advance it again: a task merged with a commit of its own, its checkout
 *  reclaimed or never kept. */
export const setAsideMerged = async (git: Git, repo: string, row: { readonly id: string; readonly kind: string; readonly branch: string; readonly worktree: string | null }, after: { readonly reclaimed: string; readonly sha: string; readonly nothing?: true | undefined }): Promise<void> => {
  if (row.kind === 'task' && (after.sha !== '' || after.nothing === true) && (after.reclaimed === 'gone' || row.worktree === null || row.worktree === '')) await unlessTaken(repo, row.branch, () => setAside(git, repo, row));
};

/** The ref a row's work is read through: its branch, or — set aside — Briefy's ref for it, `named` by the branch it
 *  was. Any row whose branch has left the list: a merged task, a goal's, a review's (`setAsideSpent`). A row that is over
 *  is read through Briefy's ref wherever there is one: its name may be another task's branch now (`heldNames`). */
export const readThrough = async (git: Git, row: { readonly id: string; readonly kind: string; readonly state: string; readonly branch: string; readonly repo?: string | null }): Promise<{ readonly branch: string; readonly named?: string }> => {
  const repo = row.repo ?? '';
  const kept = repo === '' || (!givesNameBack(row.state) && (await has(git, repo, `refs/heads/${row.branch}`)));
  return !kept && (await has(git, repo, asideRef(row.id))) ? { branch: asideRef(row.id), named: row.branch } : { branch: row.branch };
};

/** A row as the sweep reads it. */
type Spent = { readonly id: string; readonly kind: 'task' | 'goal'; readonly state: string; readonly mode?: string; readonly change?: RowChange | undefined; readonly branch: string | null; readonly worktree: string | null; /** The branch its work lands on, where the row says one: a branch of yours, never set aside. */ readonly landsOn?: string | null };
/** Nothing can advance its branch again: its checkout is given back, and it is merged — a task, a goal's task, a goal —
 *  or it is a task that only read (`board-row.ts nothingToMerge`) and is over. Work that is unmerged and yours (a stopped task with commits, a dropped goal) is not. */
const spent = (r: Spent): boolean =>
  (r.worktree === null || r.worktree === '') && (r.state === 'merged' || (r.kind === 'task' && nothingToMerge(r) && WORK_OVER.has(r.state)));

/** **A branch stays in your list only while it carries work that is nowhere else** (the first-run walk, 2026-11-28).
 *  Task row 107 took a merged task's branch out of `git branch`; a review's, a plan's, a goal's tasks' and the merged
 *  goal's own were left, and two pieces of work left sixteen branches behind — seven named `chore/are-reviewing-change`
 *  for reviews that had committed nothing. Every spent row's branch is set aside as a merged task's is: the tip kept in
 *  Briefy's ref, where `/diff`, `/report` and the undo read it, then the branch gone. Never a branch a row still at
 *  work names too, nor one any work lands on — that one is yours — and git itself refuses one a checkout stands on.
 *  A stopped task's branch with nothing of its own (its tip on the branch it lands on) is spent too (live drive,
 *  2026-12-11: a task stopped 12 s in left `feat/delete-all-bills` behind for good). How many left the list. */
export const setAsideSpent = async (git: Git, repo: string, rows: readonly Spent[]): Promise<number> => {
  const empty = new Set((await Promise.all(rows.filter((r) => r.kind === 'task' && (r.state === 'failed' || r.state === 'dropped') && (r.worktree ?? '') === '' && (r.branch ?? '') !== '' && (r.landsOn ?? '') !== '').map(async (r) => ((await has(git, repo, `refs/heads/${r.branch ?? ''}`)) && (await git(repo, ['merge-base', '--is-ancestor', `refs/heads/${r.branch ?? ''}`, r.landsOn ?? ''])).ok ? r.id : ''))))), over = (r: Spent): boolean => spent(r) || empty.has(r.id);
  const live = new Set([...rows.filter((r) => !over(r)).map((r) => r.branch ?? ''), ...rows.map((r) => r.landsOn ?? '')]);
  let gone = 0;
  for (const row of rows.filter(over)) {
    const branch = row.branch ?? '';
    if (branch === '' || live.has(branch) || !(await has(git, repo, `refs/heads/${branch}`))) continue;
    if (await unlessTaken(repo, branch, () => setAside(git, repo, { id: row.id, branch }))) gone += 1;
  }
  return gone;
};

/** Whether a set-aside row's name is another branch now, whose work it would be read as: the one put back holds its tip. */
export const nameTaken = async (git: Git, repo: string, row: { readonly id: string; readonly branch: string | null }): Promise<boolean> =>
  (row.branch ?? '') !== '' && (await has(git, repo, asideRef(row.id))) && (await has(git, repo, `refs/heads/${row.branch ?? ''}`)) && !(await git(repo, ['merge-base', '--is-ancestor', asideRef(row.id), `refs/heads/${row.branch ?? ''}`])).ok;

/** `^Z` on a merge, or a resume: the branch back at the tip it was set aside at, so the task can go on. */
export const putBack = async (git: Git, repo: string, { id, branch = '' }: { readonly id: string; readonly branch?: string | null }): Promise<void> => {
  if (branch === null || branch === '' || (await has(git, repo, `refs/heads/${branch}`)) || !(await has(git, repo, asideRef(id)))) return;
  if ((await git(repo, ['branch', branch, asideRef(id)])).ok) await git(repo, ['update-ref', '-d', asideRef(id)]);
};
