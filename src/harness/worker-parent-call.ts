// Bind the accounting parent before prompt building or model I/O can suspend. This grants no execution authority.
import { err, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { OWN_CALLS_ROUTED } from './goal-doors.js';
import { accountingParent } from './accounting-parent.js';
import type { Once } from './answerer.js';
import type { Bill } from './ladder.js';

export type OnceFor = (bill: Bill) => Once;
type Source = { readonly store: Store; readonly repo: string; readonly source: OnceFor; readonly ownCalls?: () => boolean; readonly held?: () => string };
const rootFor = (o: Source, bill: Bill): Result<RequestIdentity, Error> => {
  if ((bill.taskId !== undefined && bill.taskAt === undefined) || (bill.goalId !== undefined && bill.goalAt === undefined)) return err(new Error('worker accounting creation identity is unavailable'));
  return accountingParent(o.store, o.repo, bill);
};
const same = (left: RequestIdentity, right: RequestIdentity): boolean => left.repo === right.repo && left.ref === right.ref && left.at === right.at;
export const capturedWorkerOnce = (o: Source, bill: Bill): Once => {
  const parent = rootFor(o, bill);
  return Object.assign((prompt: string, tokens: number, ms?: number) => {
    if (o.ownCalls?.() === true) return Promise.resolve(err(OWN_CALLS_ROUTED));
    if (!parent.ok) return Promise.resolve(err(parent.error.message));
    const current = rootFor(o, bill.taskId === undefined && bill.goalId === undefined ? { ...bill, request: parent.value } : bill);
    if (!current.ok) return Promise.resolve(err(current.error.message));
    if (!same(parent.value, current.value)) return Promise.resolve(err('worker accounting parent changed before dispatch'));
    return o.source({ ...bill, request: parent.value })(prompt, tokens, ms);
  }, o.held === undefined ? {} : { held: o.held });
};
