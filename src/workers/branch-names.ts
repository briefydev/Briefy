// The branch names taken in a repo, as this process knows them (`worktree.ts untilFree`).
import type { Store } from '../memory/store.js';
import { daemonGit } from './daemon-git.js';

/** The names this process has already claimed in a repo. Not a substitute for git's answer — a *hint*, read
 *  without a round trip: a hundred tasks that all say `edit a file` would otherwise each collide and each pay
 *  for the branch list (E6's scale case: 42 s against 30 s with it). A name in here that git no longer has only
 *  pushes the next one to `-2`, which is cosmetic; what can actually be cut is decided by git and nothing else. */
const cutNames = new Map<string, Set<string>>();
export const cutHere = (repo: string): ReadonlySet<string> => cutNames.get(repo) ?? new Set<string>();
export const keep = (repo: string, branch: string): string => {
  const mine = cutNames.get(repo) ?? new Set<string>();
  mine.add(branch);
  cutNames.set(repo, mine);
  return branch;
};

/** The states after which a row is never read by its branch's name again: its work is merged, or you dropped it. */
const OVER: ReadonlySet<string> = new Set(['merged', 'dropped']);
/** Whether a row in this state gives its branch's name back once git has no branch of it (`heldNames`). */
export const givesNameBack = (state: string): boolean => OVER.has(state);

/** `refs/remotes/<remote>/`: the parts of a remote branch's ref before its own name. */
const REMOTE_PARTS = 3;
/** Every branch name git knows here — a local branch's, or one a remote holds as git last heard (`origin/<name>`). */
const namesInGit = async (repo: string): Promise<ReadonlySet<string> | null> => {
  const refs = await daemonGit(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']);
  if (!refs.ok) return null;
  return new Set(refs.value.split('\n').map((ref) => (ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref.split('/').slice(REMOTE_PARTS).join('/'))));
};

/** **A name a row holds is taken while the row may still be read by it** (2026-11-24): a task or goal keeps its branch's
 *  name, and a new one cut under it was read as the old one's work (`landed.ts holdsOwn`). Every row's name is kept here
 *  before the first await. **A row that is over gives its name back once git has no branch of it** (wave 5), here or on a
 *  remote: a task filed again after its first had merged was cut `-2`, `-3` for good. Never a name a row still at work, or
 *  waiting to resume, holds. Read at attach and again whenever branches go (`reclaim.ts`, `pr-merge-landed.ts`). */
export const heldNames = async (repo: string, store: Pick<Store, 'tasks' | 'goals'>): Promise<void> => {
  const [tasks, goals] = [store.tasks(), store.goals()];
  const rows = [...(tasks.ok ? tasks.value : []), ...(goals.ok ? goals.value : [])].flatMap((r) => (r.branch === null || r.branch === '' ? [] : [{ branch: r.branch, state: r.state }]));
  for (const r of rows) keep(repo, r.branch);
  const live = new Set(rows.filter((r) => !givesNameBack(r.state)).map((r) => r.branch));
  const over = rows.filter((r) => givesNameBack(r.state) && !live.has(r.branch));
  const known = over.length === 0 || repo === '' ? null : await namesInGit(repo);
  for (const r of over) if (known !== null && !known.has(r.branch)) cutNames.get(repo)?.delete(r.branch);
};
