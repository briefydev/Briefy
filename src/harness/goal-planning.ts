// A goal's row, filed with the pieces the chat listed (wave 7: the chat plans, Briefy files).
import { fileParentGoal } from './accounting-parent.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { PLAN } from '../core/budgets.js';
import { type Plan } from '../core/goal.js';
import { err, ok, type Result } from '../core/result.js';
import { log } from '../core/log.js';
import { WORK_OVER, type Store } from '../memory/store.js';
import { clip } from './landing.js';

/** A card already up cannot be stopped; its answer cannot revive a goal that is over (S240). */
export const discardGoalPlan = (store: Pick<Store, 'goals'>, goalId: string): boolean => {
  const rows = store.goals();
  const goal = rows.ok ? rows.value.find((g) => g.id === goalId) : undefined;
  if (goal === undefined || !WORK_OVER.has(goal.state)) return false;
  log(`goal ${goalId} is ${goal.state}: dropped late plan`);
  return true;
};

export { filePlanTasks } from './goal-plan-filing.js';

/** **A goal is filed with the pieces the chat listed** (wave 7): its row keeps them, so a restart before its card puts
 *  the same list up again, and nothing is planned behind the ack. */
export const planParentGoal = (store: Store, input: { readonly line: string; readonly plan: Plan; readonly owner: string; readonly parent?: RequestIdentity }, start: (id: string) => void, o: { readonly unattended?: boolean } = {}): Result<{ readonly goalId: string; readonly ack: string }, string> => {
  const filed = store.transaction(() => {
    const made = fileParentGoal(store, input);
    if (!made.ok) return made;
    const kept = store.updateGoal(made.value, { plan: JSON.stringify(input.plan) });
    return kept.ok ? made : kept;
  });
  if (!filed.ok) return err(filed.error.message);
  start(filed.value);
  const tasks = `${String(input.plan.tasks.length)} linked tasks`;
  return ok({ goalId: filed.value, ack: `→ goal ${filed.value}: ${tasks} for "${clip(input.line, PLAN.predecessorChars)}" — ${o.unattended === true ? 'full-auto runs them with no card' : 'the plan card follows'}` });
};
