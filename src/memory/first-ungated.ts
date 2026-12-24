// **A repo's first work that no declared check gated**, told apart from what follows it, so the chat says once what gates
// work there and how to get checks. Read off the verdicts the store holds, so a restart does not say it again.
import type { Stamped } from '../core/events.js';
import { EMPTY_DECLARED, NONE_DECLARED } from '../core/prefer.js';
import { UNGATED } from '../core/words.js';
import type { Store } from './store.js';

type Verdict = Pick<Extract<Stamped, { type: 'task.verified' }>, 'passed' | 'checks'>;

/** How many of the newest verdicts are read: while nothing is declared, the newest of another task is such a one. */
const READ = 200;

/** Whether a verdict let work through where no check is declared: its contract row says so (`harness/verify.ts gatedBy`). */
const undeclared = (v: Verdict): boolean =>
  v.passed && v.checks.some((c) => c.name === 'checks' && [NONE_DECLARED, EMPTY_DECLARED].some((note) => c.evidence.startsWith(`${UNGATED} · ${note}`)));

export const firstUngated = (store: Pick<Store, 'recent'>, at: { readonly repo: string; readonly taskId: string }, v: Verdict): { readonly firstUngated?: true } => {
  if (!undeclared(v)) return {};
  const read = store.recent(['task.verified'], READ, at.repo);
  return read.ok && !read.value.some((e) => e.type === 'task.verified' && e.taskId !== at.taskId && undeclared(e)) ? { firstUngated: true } : {};
};
