// The rest of a standalone task stopped at its cap: filed as a fresh task of no goal and started from its commit
// (`goal-planning.ts handOnAlone`). Its filing and hand-off words are a goal's capped task's own, handed in.
import { log } from '../core/log.js';
import { singlePlan, type Plan } from '../core/goal.js';
import { asMode } from '../core/intent.js';
import type { Result } from '../core/result.js';
import { taskIn, taskRows, type TaskRow } from '../memory/store.js';
import { gitIn } from '../workers/worktree.js';
import { CARRIES_ON, handedOn } from './goal-block.js';
import type { GoalsOptions } from './goals.js';

/** What a standalone capped task's remainder is told above its hand-off. */
const CONTINUE_REST = 'Continue only the remaining work in the checkpoint below; preserve completed work.';

type Filing = Pick<GoalsOptions, 'store' | 'bus' | 'pin'> & { readonly starting?: Pick<TaskRow, 'base'> };
type AloneDeps = Filing & Pick<GoalsOptions, 'repo' | 'start'> & {
  readonly file: (o: Filing, goalId: string | null, plan: Plan, handed?: string) => Result<readonly string[], string>;
  readonly handoff: (repo: string, row: TaskRow) => Promise<string>;
};

/** Its own brief without the hand-off it carried: the new row names only this task (`carriesOn` reads the first), and
 *  the chain stays countable, so a remainder near its cap hands on again until `KILL.handOns` ends it (`mayHandOn`). */
const restPlan = (row: TaskRow): Plan => {
  const own = row.brief.split(`\n\n${CARRIES_ON}`)[0] ?? row.brief;
  return singlePlan(own.includes(CONTINUE_REST) ? own : `${own}\n${CONTINUE_REST}`, asMode(row.mode));
};
/** A row of no goal has no `advance` to launch it: started here, from the commit it carries on, as a goal's rest is. */
const startAll = (o: Pick<AloneDeps, 'store' | 'start'>, ids: readonly string[], from: string): void => {
  for (const id of ids) {
    const next = taskIn(o.store, id);
    if (next !== undefined) o.start(id, next.brief, asMode(next.mode), { from });
  }
};
export const fileAloneRemainder = async (o: AloneDeps, row: TaskRow): Promise<void> => {
  const repo = o.repo === '' ? row.worktree ?? '' : o.repo;
  const head = await gitIn(repo, ['rev-parse', '--verify', `${row.branch ?? ''}^{commit}`]);
  if (!head.ok) { log(`task #${row.id}: its rest could not be filed (${head.error.message})`); return; }
  const handed = await o.handoff(o.repo, row);
  // Re-read after git: another attachment may have filed the same remainder while we waited.
  if (handedOn(taskRows(o.store), row.id)) return;
  const filed = o.file({ ...o, starting: { base: head.value } }, null, restPlan(row), handed);
  if (!filed.ok) { log(`task #${row.id}: its rest could not be filed (${filed.error})`); return; }
  startAll(o, filed.value, head.value);
};
