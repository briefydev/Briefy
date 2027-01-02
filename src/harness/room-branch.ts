// A room's branch and folder. A room opens before anything names its work, so it opens in the folder of its number on the
// branch of its number. The first prompt of yours that names the work names the branch the way a task's is named
// (`core/branch.ts`), in place: the checkout is detached, so its CLI, its folder and its session never move. A room that
// ends with nothing of its own takes its checkout and its branch with it.
import type { EventBus } from '../core/events.js';
import { branchOf } from '../core/branch.js';
import { namesWork, untitled } from '../core/task-name.js';
import type { Store, TaskRow } from '../memory/store.js';
import type { AdapterId } from '../workers/adapter.js';
import { daemonGit } from '../workers/daemon-git.js'; import { refusedSaid } from '../core/sentences.js';
import { advanceBranch, awayOf, followedTip, followHead, renamedBranch } from '../workers/head.js';
import type { Leased, Pool } from '../workers/pool.js';
import { untilFree } from '../workers/worktree.js';
import { git, reclaim } from './results.js';
import { briefysLine } from './room-handover.js';
import { sayLanding } from './lands-on.js';
import { readTurns, sweepLedgers, type TurnLedger } from './room-ledger.js';
import { titled } from './rooms-api.js';

/** Where a room opens: the folder of its number, and the branch of its number until your words name the work — or, for a
 *  room that carries on another's (a hand-over), that room's title and the branch it names. */
export const roomCut = (taskId: string, brief: string): { readonly branch: string; readonly dir: string } => ({ branch: untitled(brief) ? `feat/${taskId}` : branchOf({ mode: 'implement', line: brief }), dir: taskId });

/** The title a room opens on: the one of the room it carries on, where that one has been named, or its CLI's own. */
export const titleOf = (cli: AdapterId, carried: TaskRow | undefined): string => (carried === undefined || untitled(carried.brief) ? titled(cli) : carried.brief);

/** What a held room keeps that its branch's name is in: its lease, the follow that keeps the branch on its commits, and
 *  its turns. */
type Naming = { lease: Leased | null; follow: { readonly stop: () => Promise<void> } | null; away?: string | null; readonly ledger: TurnLedger | null };
type NameDeps = { readonly store: Pick<Store, 'updateTask' | 'prsOf' | 'task' | 'byKind'>; readonly bus: EventBus; readonly pool: Pick<Pool, 'renamed'>; readonly repo: string; /** Its row is to be said again. */ readonly told: () => void; /** The room is still held and open. */ readonly still: () => boolean };

/** Whether this first line of a prompt names a room still untitled: it asks for something — no `hi` (task row 66) — and
 *  is yours, not Briefy's words a switch opened it on (`room-handover.ts briefysLine`). */
export const namesRoom = (brief: string, line: string): boolean => untitled(brief) && namesWork(line) && !briefysLine(line);

/** Your first prompt that asks for something names the room (task row 66) — its title, and its branch, unless a pull
 *  request already carries that one. */
export const named = async (d: NameDeps, taskId: string, h: Naming | undefined, line: string): Promise<void> => {
  d.store.updateTask(taskId, { brief: line });
  d.bus.emit({ type: 'task.created', taskId, brief: line, compiled: null });
  const l = h?.lease ?? null;
  if (h !== undefined && l !== null && h.ledger !== null && !pulled(d, l.worktree.branch)) await rebranched(d, taskId, { h, l, ledger: h.ledger }, branchOf({ mode: 'implement', line }));
};

/** The branch moved to `want` with its turns, in one ref transaction (`room-ledger.ts renamed`), its follow stopped
 *  meanwhile so the tip it moves from is the one there; a name taken gets the next free one. */
const rebranched = async (d: NameDeps, taskId: string, at: { readonly h: Naming; readonly l: Leased; readonly ledger: TurnLedger }, want: string): Promise<void> => {
  const { h, l } = at;
  await h.follow?.stop();
  h.follow = null;
  const to = await at.ledger.renamed((moves) => moved(d.repo, l, want, moves));
  if (to !== null) {
    d.store.updateTask(taskId, { branch: to });
    if (h.lease !== null) h.lease = d.pool.renamed(h.lease, to);
    // Its new name said where its CLI reads it and to every client (task row 123); its next prompt tells the CLI.
    await sayLanding(d, taskId, { path: l.worktree.path, branch: to });
  }
  await followAgain(d, h);
};

/** Its branch kept on its commits again, under the name it has now — where the room is still held, and nothing started
 *  a follow of its own meanwhile. */
const followAgain = async (d: Pick<NameDeps, 'still' | 'told'>, h: Naming): Promise<void> => {
  if (!d.still() || h.follow !== null || h.lease === null) return;
  h.follow = followed(h, h.lease.worktree, d.told);
  await advanceBranch(h.lease.worktree);
};
/** A room's branch kept on its commits, and its row told while its checkout is on other work. */
export const followed = (h: Pick<Naming, 'away'>, w: Leased['worktree'], told: () => void): ReturnType<typeof followHead> => followHead(w, (away) => {
  h.away = away;
  told();
});

/** A pull request was opened from this branch: its name is on the remote now, and stays. */
const pulled = (d: Pick<NameDeps, 'store' | 'repo'>, branch: string): boolean => {
  const prs = d.store.prsOf(d.repo);
  return prs.ok && prs.value.some((p) => p.branch === branch);
};

/** The branch at `want` — or the first free name after it — with its turns, in one `update-ref --stdin`: the new name is
 *  made where the old one stands and the old one goes only if it still stands there. The name taken, or null. */
const moved = async (repo: string, l: Leased, want: string, moves: (to: string) => string): Promise<string | null> => {
  const from = l.worktree.branch;
  const tip = await daemonGit(l.worktree.path, ['rev-parse', `refs/heads/${from}`]);
  if (!tip.ok) return null;
  const at = tip.value.trim();
  // Told to the movers first (`head.ts renamedBranch`): one that read the old name moves the new one, never makes the old one again.
  return renamedBranch(l.worktree, async () => {
    const got = await untilFree(repo, want, (to) => daemonGit(l.worktree.path, ['update-ref', '--stdin'], { input: `create refs/heads/${to} ${at}\ndelete refs/heads/${from} ${at}\n${moves(to)}` }));
    return got.ok ? got.value : null;
  });
};

/** A room ended — closed for good, or found so at boot — with nothing of its own: no commit past where it began, no turn
 *  `/undo` took back and keeps, nothing left uncommitted (`results.ts reclaim` keeps a checkout that holds any). Its checkout and its branch go — an
 *  empty branch is a name in your `git branch` and nothing more — and its turns with them (`sweepLedgers`). Whether they went. */
export const dropEmpty = async (d: { readonly store: Store; readonly repo: string; readonly bus: Pick<EventBus, 'emit'> }, row: TaskRow): Promise<string | null> => {
  const tip = await emptyTip(d.repo, row), branch = row.branch ?? '';
  if (tip === null || (await reclaim(d.store, d.repo, { id: row.id, kind: 'task', worktree: row.worktree, branch: row.branch }, { bus: d.bus })) !== 'gone') return null;
  const kept = refusedSaid(await daemonGit(d.repo, ['update-ref', '-d', `refs/heads/${branch}`, tip]), (why) => `its branch ${branch} stays, as git did not delete it (${why}) — \`git branch -D ${branch}\` does`);
  if (kept !== '') return `it changed nothing, so its checkout is gone; ${kept}`;
  // '' and not null, which the store reads as "leave it": a row with no branch has no work (`results.ts withBranch`).
  d.store.updateTask(row.id, { branch: '' });
  await sweepLedgers(d.repo);
  return 'it changed nothing, so its checkout and branch are gone';
};

/** Whether a room holds an undone turn, or turns git could not list: either keeps its branch. */
const keepsTurns = async (room: { readonly branch: string; readonly repo: string }): Promise<boolean> => (await readTurns(room))?.some((t) => t.undone !== null) ?? true;

/** The tip of a room's branch where it holds no commit of its own — it is where the room began, or behind it — or null. */
const emptyTip = async (repo: string, row: TaskRow): Promise<string | null> => {
  const branch = row.branch ?? '', at = { path: row.worktree ?? '', branch, repo };
  if (branch === '' || at.path === '' || row.base === null) return null;
  if ((await keepsTurns(at)) || (await awayOf(at)) !== null) return null;
  // A branch that did not take the room's last commits would read as empty: not known, so kept.
  const began = await followedTip(at);
  if (began === null) return null;
  return (await git(repo, ['merge-base', '--is-ancestor', began, row.base])).ok ? began : null;
};
