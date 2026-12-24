// What stood behind a task's change, for every line in the conversation that says so.
import type { Stamped } from '../core/events.js';
import { NOT_CHECKED, redAsBefore, UNGATED, UNGATED_OWN } from '../core/words.js';
import { verdictGate } from '../harness/nothing-ran.js';

/** By task: null where the project's own check ran and passed, else what to say instead. A task not here is unknown,
 *  and a line about it claims nothing. Kept past the finish, since the merge comes after it. */
export type Proved = Readonly<Record<string, string | null>>;

/** A finish carries its own proof, for a chat that never heard the verdict. */
const BY_DISPOSITION: Proved = { passing: null, ungated: UNGATED, accepted: 'its checks did not pass' };

const provedBy = (was: Proved, e: Stamped): readonly [string, string | null] | null => {
  if (e.type === 'task.verified') return [e.taskId, e.passed && e.checks.length === 0 ? NOT_CHECKED : verdictGate(e)];
  if (e.type === 'task.alert' && e.onBase !== undefined) return [e.taskId, redAsBefore(e.onBase)];
  if (e.type !== 'task.done' || e.completion === undefined || was[e.taskId] !== undefined) return null;
  const said = BY_DISPOSITION[e.completion.disposition];
  return said === undefined ? null : [e.taskId, said];
};

export const provedAfter = (was: Proved, e: Stamped): Proved => {
  const now = provedBy(was, e);
  return now === null || was[now[0]] === now[1] ? was : { ...was, [now[0]]: now[1] };
};

/** The finish's word, in its trace. '' where nothing is known. */
export const provedSaid = (proved: Proved, taskId: string): string => {
  const said = proved[taskId];
  return said === undefined ? '' : said ?? 'verified';
};

/** On a merged card, in the words the report's Checks line uses. */
const ON_CARD: Readonly<Record<string, string>> = { [NOT_CHECKED]: 'not checked', [UNGATED]: 'checks not run', [UNGATED_OWN]: 'the project’s checks not run' };
export const provedOnCard = (proved: Proved, taskId: string): string => {
  const said = provedSaid(proved, taskId);
  return ON_CARD[said] ?? said;
};

/** A merge the project's checks held back, in the words every surface says it with. */
export const redSaid = (red: { readonly into: string; readonly checks: readonly string[] }): string => `${red.checks.join(', ')} red on the merge into ${red.into}`;

/** The checks each task's last merge found red on the merged tree, until it lands, runs again or is checked again. */
export type RedOnMerge = Readonly<Record<string, { readonly into: string; readonly checks: readonly string[] }>>;

export const redAfter = (was: RedOnMerge, e: Stamped): RedOnMerge => {
  if (e.type === 'merge.red') return { ...was, [e.taskId]: { into: e.into, checks: e.checks } };
  if ((e.type !== 'task.merged' && e.type !== 'task.verified' && e.type !== 'task.resumed') || was[e.taskId] === undefined) return was;
  return Object.fromEntries(Object.entries(was).filter(([id]) => id !== e.taskId));
};
