// A request's allowance, on the request's own row (the architecture plan, "Budget and context": "Define the stopping
// policy before work starts; a worker cannot increase it"). It is fixed once, at the request's first admission, from
// its kind (a goal bound to it, or not); only the owner's "carry on" raises it, and only from the level it was asked at.
import { attempt, type Result } from '../core/result.js';
import { transact, type Db } from './db.js';
import type { RequestIdentity } from './invocation-usage.js';

/** v67: the weighted tokens the request may spend, NULL until its first admission fixes it. */
export const REQUEST_ALLOWANCE_V67: readonly string[] = ['ALTER TABLE requests ADD COLUMN allowance INTEGER CHECK (allowance IS NULL OR allowance > 0)'];

export type RequestAllowanceStore = {
  /** The request's allowance, fixed once (the stored one, or `tokens` of its kind stored now), and its kind's own amount:
   *  what one "carry on" adds. Its kind is a goal bound to it. */
  readonly fixRequestAllowance: (request: RequestIdentity, tokens: (kind: 'task' | 'goal') => number) => Result<{ readonly allowance: number; readonly step: number }, Error>;
  /** The allowance as stored, or null where none is fixed yet. A request row that is gone is the error. */
  readonly requestAllowance: (request: RequestIdentity) => Result<number | null, Error>;
  /** Raise it from `from` to `to`: true where it stood at `from`, false where another answer already moved it. */
  readonly grantRequestAllowance: (request: RequestIdentity, level: { readonly from: number; readonly to: number }) => Result<boolean, Error>;
};

export const requestAllowanceStore = (db: Db): RequestAllowanceStore => {
  const read = db.prepare('SELECT allowance FROM requests WHERE repo = ? AND ref = ? AND at = ?');
  const goal = db.prepare('SELECT 1 AS found FROM goals WHERE request_repo = ? AND request_ref = ? AND request_at = ? LIMIT 1');
  const fix = db.prepare('UPDATE requests SET allowance = ? WHERE repo = ? AND ref = ? AND at = ? AND allowance IS NULL');
  const grant = db.prepare('UPDATE requests SET allowance = ? WHERE repo = ? AND ref = ? AND at = ? AND allowance = ?');
  const current = ({ repo, ref, at }: RequestIdentity): number | null => {
    const row = read.get(repo, ref, at);
    if (row === undefined) throw new Error('the request is missing or replaced');
    return typeof row['allowance'] === 'number' ? row['allowance'] : null;
  };
  return {
    fixRequestAllowance: (request, tokens) => attempt(() => transact(db, () => {
      const held = current(request);
      const step = Math.floor(tokens(goal.get(request.repo, request.ref, request.at) === undefined ? 'task' : 'goal'));
      if (held !== null) return { allowance: held, step };
      fix.run(step, request.repo, request.ref, request.at);
      return { allowance: step, step };
    })),
    requestAllowance: (request) => attempt(() => current(request)),
    grantRequestAllowance: ({ repo, ref, at }, level) => attempt(() => Number(grant.run(level.to, repo, ref, at, level.from).changes) === 1),
  };
};
