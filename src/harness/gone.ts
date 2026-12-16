// **A repo you took out of Briefy and off this disk takes its work with it** (tasks 2026-09-17 rows 3 and 13). Goal `g3`
// stood `running` on a folder the owner had deleted, with two tasks queued since the day before, and `config.json repos`
// kept four deleted folders and three scratch paths, because nothing pruned them. So the boot sweeps once, before the
// first attachment and before the power assertion: every open goal and task of a folder you left (`/repo archive`,
// `/repo remove`) that is not on disk is failed with the reason on the row and said on the bus, and every known repo
// whose folder was deleted leaves the list. The store keeps the rows — they are history — and only their state changes.
// **A folder that is only missing keeps its work** (`gone-away.ts`), and holds nothing for it: `keepAwake` is told which.
// Tasks left waiting on a task you removed go out of the crew here too (`crew.ts sweepWaiters`): work that never ran,
// from before they went with it. What such a folder left under Briefy's home is listed too, and asked about (`gone-left.ts`).
import { existsSync } from 'node:fs';
import type { Config } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import { sameKey } from '../core/same-path.js';
import type { Store } from '../memory/store.js';
import type { Asker } from './ask.js';
import { sweepWaiters } from './crew.js';
import { awayWork, openGoals, openTasks, setAsideKey, type Away } from './gone-away.js';
import { deleted, sweepCheckouts } from './gone-checkouts.js';
import { askLeft, leftBehind, type LeftBy } from './gone-left.js';
import { heldCheckouts } from './repo-holdings.js';
import { moveTask, rowSaved } from './task-row.js';

export { saySwept } from './gone-away.js';

const GONE = 'its repo folder is gone from this machine';

export type Swept = { readonly repos: readonly string[]; readonly goals: readonly string[]; readonly tasks: readonly string[]; /** Worktree roots removed: every checkout in them named a repo that is gone, and no row points into them (row 14). */ readonly checkouts: readonly string[]; /** Tasks out of the crew: they waited on a task you removed (`crew.ts`). */ readonly waiters: readonly string[]; /** Folders not here right now, and the open work kept for them (`gone-away.ts`). */ readonly away: readonly Away[]; /** What folders that look deleted left under Briefy's home (`gone-left.ts`): asked about on a card where the folder went by your word, said once and kept otherwise. */ readonly left: readonly LeftBy[] };

export type GoneDeps = {
  readonly store: Pick<Store, 'goals' | 'updateGoal' | 'tasks' | 'task' | 'writeRowEvent' | 'updateTask' | 'markOf' | 'recent'>;
  readonly bus: Pick<EventBus, 'emit' | 'inject'>;
  readonly config: () => Pick<Config, 'repos' | 'archived'>;
  readonly save: (patch: Pick<Config, 'repos'>) => Promise<void>;
  /** The disk, as a seam: a test names the folders that are gone. */
  readonly exists?: (path: string) => boolean;
  /** Where the checkouts live (`paths.worktrees`); absent, none are swept. */
  readonly worktrees?: string;
  /** Where goals' files live (`paths.goalFiles`); absent, or with no `worktrees`, nothing a gone folder left is listed. */
  readonly goalFiles?: string;
  /** Who is asked to keep or delete what a folder gone by your word left; absent, nobody is, and nothing is deleted. */
  readonly asker?: Pick<Asker, 'ask' | 'pending'>;
  /** **A repo of Briefy's own, retired from the list** (T35): the notebook at `$BRIEFY_HOME/sites` was attached
   *  like any repo for the module tasks it no longer files, so a daemon made before T35 lists it in the sidebar
   *  and may hold a task on it that can never end. It is swept as a gone folder is — off the list, its open rows
   *  failed — with `why` on the row instead of the folder's absence. */
  readonly retired?: { readonly path: string; readonly why: string };
};

/** Why a row's repo takes its work with it, or null: the repo was retired, or you took its folder out of Briefy and it
 *  is not on this disk. A folder that is only missing is nobody's to end here, and neither is a set-aside's key. A row
 *  with no repo — filed before A8 stamped them, or on a bare folder — names none: absence of a name is not absence of
 *  a folder. */
type Why = (repo: string | null) => string | null;
const whyOf = (d: GoneDeps, exists: (path: string) => boolean): Why => {
  const left = (repo: string): boolean => d.config().archived.some((a) => sameKey(a, repo)) && !setAsideKey(d.store, repo);
  return (repo) => {
    if (repo === null || repo === '') return null;
    if (d.retired?.path === repo) return d.retired.why;
    return !exists(repo) && left(repo) ? GONE : null;
  };
};

const sweepGoals = (d: GoneDeps, why: Why): readonly string[] => {
  const dropped: string[] = [];
  for (const g of openGoals(d.store)) {
    const reason = why(g.repo);
    if (reason === null) continue;
    if (!rowSaved(d.bus, g.id, d.store.updateGoal(g.id, { state: 'dropped', fromStates: ['planning', 'awaiting', 'running', 'dropped'], summary: `dropped at boot — ${reason} (${g.repo ?? ''})` }))) continue;
    d.bus.emit({ type: 'goal.dropped', goalId: g.id, reason });
    dropped.push(g.id);
  }
  return dropped;
};

const sweepTasks = (d: GoneDeps, why: Why): readonly string[] => {
  const failed: string[] = [];
  for (const t of openTasks(d.store)) {
    const reason = why(t.repo);
    if (reason === null) continue;
    const message = `failed at boot — ${reason} (${t.repo ?? ''})`;
    const saved = moveTask(d, t.id, { state: 'failed', fromStates: ['queued', 'running', 'verifying', 'paused'], summary: message, lastAction: '' }, { type: 'task.failed', message });
    if (rowSaved(d.bus, t.id, saved)) failed.push(t.id);
  }
  return failed;
};

/** What folders that look deleted left, read off the rows and the disk as they are now. */
const leftNow = (d: GoneDeps, exists: (path: string) => boolean, why: Why): Promise<readonly LeftBy[]> =>
  d.worktrees === undefined || d.goalFiles === undefined
    ? Promise.resolve([])
    : leftBehind({ store: d.store, exists, roots: { worktrees: d.worktrees, goalFiles: d.goalFiles }, retired: d.retired?.path ?? '', sure: (repo) => why(repo) === GONE });

export const sweepGone = async (d: GoneDeps): Promise<Swept> => {
  const exists = d.exists ?? existsSync;
  const why = whyOf(d, exists);
  const goals = sweepGoals(d, why);
  const tasks = sweepTasks(d, why);
  const waiters = sweepWaiters(d);
  const away = awayWork(d.store, exists);
  // Off the list: what you left or Briefy retired, and a deleted folder with no work to come back to. A folder on a
  // drive that is not mounted is listed when it is (`gone-checkouts.ts deleted`).
  const forgets = (repo: string): boolean => why(repo) !== null || (deleted(repo, exists) && !away.some((a) => a.repo === repo));
  const known = d.config().repos;
  const repos = known.filter(forgets);
  if (repos.length > 0) await d.save({ repos: known.filter((r) => !forgets(r)) });
  const checkouts = d.worktrees === undefined ? [] : await sweepCheckouts(d.worktrees, exists, heldCheckouts(d.store));
  const left = await leftNow(d, exists, why);
  // Asked without the boot waiting on your answer; read again before anything is deleted.
  if (d.asker !== undefined) void askLeft({ store: d.store, bus: d.bus, asker: d.asker, again: () => leftNow(d, exists, why) }, left);
  return { repos, goals, tasks, checkouts, waiters, away, left };
};

/** `dropped 2 goals (g1, g2)` — or nothing, when there were none. */
const counted = (verb: string, items: readonly string[], noun: string): readonly string[] =>
  items.length === 0 ? [] : [`${verb} ${String(items.length)} ${noun}${items.length === 1 ? '' : 's'} (${items.join(', ')})`];

/** One line for the daemon's log, or none when the sweep found nothing to do. The reason is on each row; the
 *  line says what moved and, when a repo was retired, which. */
export const sweptLine = (s: Swept, retired?: string): string | null => {
  const parts = [
    counted('dropped', s.goals, 'goal'),
    counted('failed', s.tasks.map((t) => `#${t}`), 'task'),
    counted('forgot', s.repos, 'repo'),
    counted('removed the checkouts of', s.checkouts, 'repo'),
  ].flat();
  const why = retired !== undefined && s.repos.includes(retired) ? `${retired} is Briefy's notebook now; any other — ${GONE}` : GONE;
  const said = [...(parts.length === 0 ? [] : [`${parts.join(' · ')} — ${why}`]), ...counted('let go', s.waiters.map((t) => `#${t}`), 'task').map((p) => `${p} waiting on a task you removed`)];
  return said.length === 0 ? null : `boot: ${said.join(' · ')}`;
};
