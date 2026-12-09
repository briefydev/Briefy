// The branch names taken in a repo, as this process knows them (`worktree.ts untilFree`).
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
/** **A name a row holds is taken, whether or not git still has it** (2026-11-24): a task or goal keeps its branch's name
 *  for good, and a new one cut under it was read as the old one's work (`landed.ts holdsOwn`). Said once at boot: every
 *  name this process cuts is kept above. */
export const heldNames = (repo: string, branches: readonly (string | null)[]): void => {
  for (const branch of branches) if (branch !== null && branch !== '') keep(repo, branch);
};
