// A move a kill cut between git and its rows, finished at the start from git's own record (`workers/moving.ts`): a landing
// whose commit is in its branch is merged with it, and an undo whose reverts all stand is saved. Else nothing changes.
import type { EventBus } from '../core/events.js'; import { ok, valueOr, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js'; import { taskIn } from '../memory/store.js'; import { revertedParts } from '../memory/reversal.js';
import { workBack } from '../workers/head.js';
import { cutLanding, cutSaid, moved, movesLeft, standing, type Move } from '../workers/moving.js';
import { finishedForMerge, git, label, landedOutside } from './landed.js';
import { undone, withBranch, type Branched } from './results.js';
import { brought } from './merge-into.js';
import { putBack } from './set-aside.js';

type Deps = { readonly store: Store; readonly bus: EventBus };
type Finished = { readonly line: string; readonly kept?: true };
type Left = Move & { readonly sha: string };

/** One line for each move it finished or left, for the start to say, or of the landing of `only`. One `for-each-ref` where there is none. */
export const finishMoves = async (deps: Deps, repo: string, only?: string): Promise<readonly string[]> => {
  const said: string[] = [];
  for (const m of (await movesLeft(repo)).filter((l) => only === undefined || (l.id === only && l.what === 'landing'))) {
    const done = await withBranch(deps.store, m.id, (row) => (m.what === 'landing' ? landing(deps, repo, row, m) : undo(deps, repo, row, m)));
    // A row that cannot be read moved nothing this start can finish: the ref would only be read again.
    if (!done.ok || done.value.kept !== true) await moved(repo, m);
    if (done.ok && done.value.line !== '') said.push(done.value.line);
  }
  return said;
};

/** A landing's commit in its branch, on a row not merged: marked merged with that commit where its work is there as work
 *  landed outside Briefy would be (`landed.ts landedOutside`), a fast-forward of it cut half done finished first, or said. */
const landing = async (deps: Deps, repo: string, row: Branched, m: Left): Promise<Result<Finished, string>> =>
  ok(await cutLanding(repo, m, { of: label(row), id: row.id, branch: row.branch, state: row.state, waiting: finishedForMerge(row), save: () => landedOutside(deps, repo, { ...row, vouched: true, made: m.sha }, m.on) }));

/** An undo of the landing the row names, or of none: saved where its reverts all stand one after another, its git part
 *  done where its rows were saved. */
const undo = async (deps: Deps, repo: string, row: Branched, m: Left): Promise<Result<Finished, string>> => {
  if ((row.landed ?? '') !== '' && row.landed !== m.sha) return ok({ line: '' });
  const [, ...parents] = valueOr(await git(repo, ['rev-list', '--parents', '-n', '1', m.sha]), '').trim().split(/\s+/u);
  const { commits, ...was } = await brought(repo, row, m.sha, parents), { stands, undo: made } = await standing(repo, commits, m), reverted = { ...was, revert: '', unknown: '', reverts: commits.length, ...made, landed: m.sha };
  if (row.state !== 'merged') { await afterUndo(deps.store, repo, row, { ...reverted, parts: row.kind === 'goal' ? revertedParts(deps.store, row.id) : [] }); return ok({ line: '' }); }
  const left = await cutSaid(repo, label(row), m, { commits, stands, undo: made });
  if (left !== null) return ok(left);
  const out = await undone(deps, repo, row, reverted);
  return ok(out.ok ? { line: `the last stop cut an undo: ${out.value}` } : { line: out.error, kept: true });
};

/** An undo's git part once its rows are saved, each step nothing the second time: the work's branch and a goal's tasks' back
 *  in your list under their names, as `setAsideSpent` took them out, and the branch moved up past the revert. */
export const afterUndo = async (store: Store, repo: string, row: Branched, was: Parameters<typeof workBack>[1] & { readonly parts: readonly string[] }): Promise<Result<string, Error>> => {
  for (const at of [...(row.named === undefined ? [] : [{ id: row.id, branch: row.named }]), ...was.parts.map((id) => ({ id, branch: taskIn(store, id)?.branch ?? '' }))]) await putBack(git, repo, at);
  return workBack({ path: row.worktree ?? '', branch: row.named ?? row.branch, repo }, was);
};
